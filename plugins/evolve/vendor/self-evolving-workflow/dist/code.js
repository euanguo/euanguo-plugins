// Adapts TencentDB Agent Memory's MemoryKnowledge code graph bridge (MIT).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync, } from 'node:fs';
import { codeGraphSdk as sdk } from './codegraph-sdk.js';
import { isAbsolute, join, posix, resolve } from 'node:path';
import { DatabaseSync, InputError, NotFoundError, RM_RETRY_OPTIONS, requireText, searchLimit, stripBom, writeTextAtomic, } from './common.js';
const writes = new Map();
const PROGRESS_DELAY_MS = 2_000;
const PROGRESS_INTERVAL_MS = 5_000;
const PROGRESS_HEARTBEAT_MS = 15_000;
const LOCK_HEARTBEAT_MS = 30_000;
const LOCK_STALE_MS = 2 * 60 * 1000;
const LOCK_EMPTY_GRACE_MS = 1_000;
const WRITE_LOCK_WAIT_MS = 5_000;
const READ_LOCK_WAIT_MS = 200;
const PATH_SEARCH_INITIAL_LIMIT = 500;
export const AUTO_REFRESH_MAX_DB_BYTES = 100 * 1024 * 1024;
export const AUTO_REFRESH_MAX_FILES = 5_000;
export const AUTO_REFRESH_MAX_DIRTY_PATHS = 500;
export const EVOLVE_INTERNAL_CODE_PREFIXES = ['.evolve/', '.agent-memory/', '.workflow/'];
const GIT_EXCLUDE_START = '# evolve:codegraph-ignore:start';
const GIT_EXCLUDE_END = '# evolve:codegraph-ignore:end';
const LOCK_ERROR_PATTERN = /file lock|locked by another|database is locked|SQLITE_BUSY|SQLITE_LOCKED|EBUSY|EPERM|resource busy/i;
const TRANSIENT_DB_PATTERN = /CodeGraph not initialized|Database not found|Invalid CodeGraph directory|unable to open database/i;
export class CodeIndexLockedError extends Error {
}
export class CodeIndexDeferredError extends NotFoundError {
}
export function isCodeLockError(error) {
    if (error instanceof CodeIndexLockedError)
        return true;
    if (error instanceof Error && error.name === 'LockUnavailableError')
        return true;
    const message = error instanceof Error ? error.message : String(error);
    return LOCK_ERROR_PATTERN.test(message);
}
function isProcessAlive(pid) {
    if (!Number.isInteger(pid) || pid <= 0)
        return false;
    try {
        process.kill(pid, 0);
        return true;
    }
    catch (error) {
        return error?.code === 'EPERM';
    }
}
function readJsonFile(filePath) {
    if (!existsSync(filePath))
        return null;
    try {
        return JSON.parse(stripBom(readFileSync(filePath, 'utf8')));
    }
    catch (error) {
        if (error instanceof SyntaxError) {
            console.warn(`[evolve:code] Ignoring corrupt state JSON (${filePath}): ${error.message}`);
        }
        return null;
    }
}
function parseLockPid(raw) {
    const trimmed = raw.trim();
    if (!trimmed)
        return null;
    // SDK codegraph.lock 直接写十进制 PID（如 "12345"），JSON.parse 不会抛错但也没有 .pid 字段。
    if (/^\d+$/.test(trimmed)) {
        const direct = Number.parseInt(trimmed, 10);
        return Number.isSafeInteger(direct) && direct > 0 ? direct : null;
    }
    try {
        const parsed = JSON.parse(trimmed);
        if (typeof parsed?.pid === 'number' && Number.isInteger(parsed.pid) && parsed.pid > 0)
            return parsed.pid;
    }
    catch {
        /* ignore */
    }
    return null;
}
function readActiveLockHolder(lockPath, excludeSelf = false) {
    if (!existsSync(lockPath))
        return null;
    let lockAge;
    try {
        lockAge = Date.now() - statSync(lockPath).mtimeMs;
    }
    catch {
        return null;
    }
    if (lockAge >= LOCK_STALE_MS)
        return null;
    let raw;
    try {
        raw = readFileSync(lockPath, 'utf8');
    }
    catch {
        return null;
    }
    const pid = parseLockPid(raw);
    if (pid === null) {
        // 刚通过 wx 创建锁文件、尚未写入 PID 的极短窗口内，避免误删他人的新锁。
        return lockAge < LOCK_EMPTY_GRACE_MS ? { pid: null, emptyFresh: true } : null;
    }
    if (excludeSelf && pid === process.pid)
        return null;
    if (!isProcessAlive(pid))
        return null;
    return { pid, emptyFresh: false };
}
function toCodeIndexLockedError(error, dir) {
    if (error instanceof CodeIndexLockedError)
        return error;
    const message = error instanceof Error ? error.message : String(error);
    if (isCodeLockError(error))
        return new CodeIndexLockedError(message);
    if (dir && TRANSIENT_DB_PATTERN.test(message)) {
        const active = readActiveLockHolder(join(dir, 'evolve-write.lock'))
            ?? readActiveLockHolder(join(dir, 'codegraph.lock'), true);
        if (active) {
            return new CodeIndexLockedError(active.pid
                ? `CodeGraph index is being updated by another process (PID ${active.pid})`
                : 'CodeGraph index is being updated by another process');
        }
    }
    return null;
}
function createStderrProgress(label, custom) {
    const startTime = Date.now();
    let active = false;
    let activePhase = '';
    let lastLoggedPhase = '';
    let lastLogAt = 0;
    const emit = (line) => {
        process.stderr.write(`[evolve:code] ${line}\n`);
    };
    // 长耗时 scanning / SQLite 阶段 SDK 不会重复回调 onProgress，心跳提示当前阶段仍在进行。
    const heartbeat = setInterval(() => {
        if (!activePhase)
            return;
        const now = Date.now();
        if (now - Math.max(startTime, lastLogAt) < PROGRESS_HEARTBEAT_MS)
            return;
        active = true;
        lastLoggedPhase = activePhase;
        lastLogAt = now;
        const elapsedSec = Math.floor((now - startTime) / 1000);
        emit(`${label}: ${activePhase} still running (${elapsedSec}s)...`);
    }, PROGRESS_INTERVAL_MS);
    heartbeat.unref?.();
    return {
        onProgress: (progress) => {
            custom?.(progress);
            activePhase = progress.phase;
            const now = Date.now();
            if (!active && now - startTime < PROGRESS_DELAY_MS)
                return;
            active = true;
            const phaseChanged = progress.phase !== lastLoggedPhase;
            if (!phaseChanged && now - lastLogAt < PROGRESS_INTERVAL_MS)
                return;
            lastLoggedPhase = progress.phase;
            lastLogAt = now;
            if (progress.total > 0) {
                const pct = Math.min(100, Math.floor((progress.current / progress.total) * 100));
                emit(`${label}: ${progress.phase} ${progress.current}/${progress.total} (${pct}%)`);
            }
            else if (progress.current > 0) {
                emit(`${label}: ${progress.phase} (${progress.current} files)`);
            }
            else {
                emit(`${label}: ${progress.phase}...`);
            }
        },
        finish: () => {
            clearInterval(heartbeat);
            if (!active)
                return;
            emit(`${label}: completed in ${((Date.now() - startTime) / 1000).toFixed(1)}s`);
        },
    };
}
function readGitLines(root, args, label, timeout) {
    try {
        const output = execFileSync('git', args, {
            cwd: root,
            encoding: 'utf8',
            timeout,
            maxBuffer: 10 * 1024 * 1024,
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true,
        });
        return {
            ok: true,
            lines: output.split(/\r?\n/).filter(line => line.trim().length > 0),
            errorReason: null,
        };
    }
    catch (error) {
        const err = error;
        const message = error instanceof Error ? error.message : String(error);
        if (err.killed || err.code === 'ETIMEDOUT' || err.signal) {
            return { ok: false, lines: [], errorReason: `${label} timed out` };
        }
        if (err.code === 'ENOBUFS' || err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' || /maxBuffer/i.test(message)) {
            return { ok: false, lines: [], errorReason: `${label} exceeded buffer limit` };
        }
        return { ok: false, lines: [], errorReason: null };
    }
}
export function isInternalEvolveCodePath(path) {
    const normalized = path.replaceAll('\\', '/').replace(/^\.\//, '');
    return EVOLVE_INTERNAL_CODE_PREFIXES.some(prefix => normalized === prefix.slice(0, -1) || normalized.startsWith(prefix));
}
function resolveGitDirForExcludes(root) {
    const dotGit = join(root, '.git');
    if (!existsSync(dotGit))
        return null;
    const stat = statSync(dotGit);
    if (stat.isDirectory())
        return dotGit;
    if (!stat.isFile())
        return null;
    const match = /^gitdir:\s*(.+)$/im.exec(readFileSync(dotGit, 'utf8'));
    if (!match)
        return null;
    const target = match[1].trim();
    const gitDir = isAbsolute(target) ? target : resolve(root, target);
    return existsSync(gitDir) ? gitDir : null;
}
function gitLocalExcludePatterns(root) {
    const hasIsolatedLayout = existsSync(join(root, '.evolve', 'skills')) || existsSync(join(root, '.evolve', 'agents'));
    return hasIsolatedLayout
        ? ['.evolve/*', '!.evolve/skills/', '!.evolve/agents/', '.agent-memory/', '.workflow/']
        : [...EVOLVE_INTERNAL_CODE_PREFIXES];
}
function ensureGitLocalExcludes(root) {
    try {
        const gitDir = resolveGitDirForExcludes(root);
        if (!gitDir)
            return;
        const infoDir = join(gitDir, 'info');
        mkdirSync(infoDir, { recursive: true });
        const excludePath = join(infoDir, 'exclude');
        const existing = existsSync(excludePath) ? readFileSync(excludePath, 'utf8') : '';
        const block = [GIT_EXCLUDE_START, ...gitLocalExcludePatterns(root), GIT_EXCLUDE_END].join('\n');
        const startIdx = existing.indexOf(GIT_EXCLUDE_START);
        const endIdx = startIdx >= 0 ? existing.indexOf(GIT_EXCLUDE_END, startIdx + GIT_EXCLUDE_START.length) : -1;
        let next;
        if (startIdx >= 0 && endIdx >= 0) {
            const currentBlock = existing.slice(startIdx, endIdx + GIT_EXCLUDE_END.length);
            if (currentBlock.replaceAll('\r\n', '\n') === block)
                return;
            next = `${existing.slice(0, startIdx)}${block}${existing.slice(endIdx + GIT_EXCLUDE_END.length)}`;
            if (!next.endsWith('\n'))
                next += '\n';
        }
        else if (existing.length === 0) {
            next = `${block}\n`;
        }
        else {
            const separator = existing.endsWith('\n') ? '' : '\n';
            next = `${existing}${separator}${block}\n`;
        }
        writeFileSync(excludePath, next, 'utf8');
    }
    catch {
        /* ignore */
    }
}
export function codeMatchesPaths(path, paths) {
    if (!paths?.length)
        return true;
    const normalized = path.replaceAll('\\', '/').replace(/^\.\//, '');
    return paths.some(value => {
        const pattern = requireText(value, 'path').replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/$/, '');
        return normalized === pattern || normalized.startsWith(`${pattern}/`) || posix.matchesGlob(normalized, pattern);
    });
}
export class CodeGraph {
    root;
    autoRefresh;
    onProgress;
    autoRefreshMaxDbBytes;
    autoRefreshMaxFiles;
    autoRefreshMaxDirtyPaths;
    constructor(root, { autoRefresh = false, onProgress, autoRefreshMaxDbBytes = AUTO_REFRESH_MAX_DB_BYTES, autoRefreshMaxFiles = AUTO_REFRESH_MAX_FILES, autoRefreshMaxDirtyPaths = AUTO_REFRESH_MAX_DIRTY_PATHS, } = {}) {
        this.root = realpathSync(root);
        if (!statSync(this.root).isDirectory())
            throw new InputError('Code root must be a directory');
        this.autoRefresh = autoRefresh;
        this.onProgress = onProgress;
        this.autoRefreshMaxDbBytes = autoRefreshMaxDbBytes;
        this.autoRefreshMaxFiles = autoRefreshMaxFiles;
        this.autoRefreshMaxDirtyPaths = autoRefreshMaxDirtyPaths;
    }
    static hasIndex(root) {
        const resolved = existsSync(root) ? realpathSync(root) : root;
        return sdk(resolved).isInitialized(resolved);
    }
    static hasReadyIndex(root) {
        const resolved = existsSync(root) ? realpathSync(root) : root;
        if (!sdk(resolved).isInitialized(resolved))
            return false;
        const state = readJsonFile(join(sdk(resolved).getCodeGraphDir(resolved), 'evolve-build.json'));
        return state?.state !== 'building';
    }
    static hasActiveLock(root) {
        try {
            const resolved = existsSync(root) ? realpathSync(root) : root;
            const dir = sdk(resolved).getCodeGraphDir(resolved);
            if (!existsSync(dir))
                return false;
            return Boolean(readActiveLockHolder(join(dir, 'evolve-write.lock'))
                ?? readActiveLockHolder(join(dir, 'codegraph.lock'), true));
        }
        catch {
            return false;
        }
    }
    /**
     * 判断未建库仓库在会话开启/检索前是否应跳过自动建库（如超大或超脏仓库）。
     */
    static shouldDeferInitialAutoBuild(root) {
        try {
            const resolved = existsSync(root) ? realpathSync(root) : root;
            if (!existsSync(resolved) || !statSync(resolved).isDirectory())
                return false;
            if (sdk(resolved).isInitialized(resolved))
                return false;
            const graph = new CodeGraph(resolved);
            if (graph.hasIncompleteMarker())
                return false;
            return graph.autoRefreshDeferralReason({ includeWorkspaceFiles: true }) !== null;
        }
        catch {
            return false;
        }
    }
    async build() {
        return this.write(() => this.withCrossProcessWriteLock(WRITE_LOCK_WAIT_MS, async () => {
            const { CodeGraph: SdkGraph, isInitialized } = sdk(this.root);
            let recreated = false;
            let graph;
            if (isInitialized(this.root)) {
                try {
                    graph = await SdkGraph.recreate(this.root);
                    recreated = true;
                }
                catch (error) {
                    const message = error instanceof Error ? error.message : String(error);
                    if (!/in use|EBUSY|EPERM/i.test(message))
                        throw error;
                    graph = await SdkGraph.open(this.root);
                }
            }
            else {
                graph = SdkGraph.initSync(this.root);
                recreated = true;
            }
            try {
                const result = await this.completeFullIndex(graph, 'build');
                // Windows 下若因并发只读占用未能重建 DB，回退走增量扫描清理已删除文件。
                if (!recreated)
                    await this.syncGraph(graph, 'sync');
                return { ...graph.getStats(), filesErrored: result.filesErrored, errors: result.errors };
            }
            finally {
                graph.close();
            }
        }));
    }
    async sync() {
        return this.write(() => this.withCrossProcessWriteLock(WRITE_LOCK_WAIT_MS, async () => {
            const { graph, created } = await this.openOrInitWritable();
            let active = graph;
            try {
                if (created || this.isIncompleteBuild(graph)) {
                    if (!created)
                        active = await this.recreateOrKeep(graph);
                    const result = await this.completeFullIndex(active, 'build');
                    return {
                        filesChecked: result.filesIndexed + result.filesSkipped + result.filesErrored,
                        filesAdded: result.filesIndexed,
                        filesModified: 0,
                        filesRemoved: 0,
                        nodesUpdated: result.nodesCreated,
                        durationMs: result.durationMs,
                    };
                }
                return await this.syncGraph(active, 'sync');
            }
            finally {
                active.close();
            }
        }));
    }
    /**
     * 在自动刷新阈值与锁退避保护内增量刷新代码图（不再无条件全量扫描）。
     */
    async refresh() {
        await this.runAutoRefreshed(() => undefined, 'refresh');
    }
    async search(query, limit, options = {}) {
        const text = requireText(query, 'query');
        const maxResults = searchLimit(limit);
        const allowInternal = Boolean(options.paths?.some(path => isInternalEvolveCodePath(path)));
        const keepHit = (filePath) => (allowInternal || !isInternalEvolveCodePath(filePath)) && codeMatchesPaths(filePath, options.paths);
        return this.read(graph => {
            if (!options.paths?.length) {
                const batchLimit = Math.min(Math.max(maxResults * 4, 40), PATH_SEARCH_INITIAL_LIMIT);
                const initial = graph.searchNodes(text, { limit: batchLimit });
                return initial.filter(hit => keepHit(hit.node.filePath)).slice(0, maxResults);
            }
            // SDK 在候选截断后才筛路径；先做轻量批量召回，仅在结果被上限截断时按全表规模重召回。
            if (!/\b(?:path|name):/i.test(text)) {
                const batchLimit = Math.max(maxResults * 10, PATH_SEARCH_INITIAL_LIMIT);
                const initial = graph.searchNodes(text, { limit: batchLimit });
                if (initial.length < batchLimit) {
                    return initial.filter(hit => keepHit(hit.node.filePath)).slice(0, maxResults);
                }
            }
            const candidates = graph.searchNodes(text, { limit: Math.max(1, this.countNodes()) });
            return candidates.filter(hit => keepHit(hit.node.filePath)).slice(0, maxResults);
        });
    }
    async neighbors(id, direction, depth = 1) {
        if (direction !== 'callers' && direction !== 'callees') {
            throw new InputError('direction must be callers or callees');
        }
        if (!Number.isInteger(depth) || depth < 1 || depth > 5) {
            throw new InputError('depth must be an integer between 1 and 5');
        }
        return this.read(graph => {
            const resolved = this.resolveNodeId(graph, id);
            return direction === 'callers' ? graph.getCallers(resolved, depth) : graph.getCallees(resolved, depth);
        });
    }
    async trace(from, to, edgeKinds) {
        return this.read(graph => {
            const resolvedFrom = this.resolveNodeId(graph, from);
            const resolvedTo = this.resolveNodeId(graph, to);
            return graph.findPath(resolvedFrom, resolvedTo, edgeKinds);
        });
    }
    async getSymbol(id) {
        return this.read(graph => {
            const resolved = this.resolveNodeId(graph, id);
            const node = graph.getNode(resolved);
            const file = join(this.root, node.filePath);
            let content = [node.signature, node.docstring].filter(Boolean).join('\n') || node.name;
            if (existsSync(file)) {
                const lines = readFileSync(file, 'utf8').split(/\r?\n/);
                const start = Math.max(0, node.startLine - 1);
                const end = Math.max(start + 1, node.endLine);
                const snippet = lines.slice(start, end).join('\n');
                if (snippet)
                    content = snippet;
            }
            return {
                id: node.id,
                kind: node.kind,
                title: node.qualifiedName || node.name,
                path: node.filePath,
                startLine: node.startLine,
                endLine: node.endLine,
                ...(node.signature ? { signature: node.signature } : {}),
                content,
            };
        });
    }
    getOverview(options) {
        const empty = {
            indexed: false,
            stats: { files: 0, symbols: 0, edges: 0 },
            kindCounts: [],
            hubs: [],
            files: [],
            fileEdges: [],
        };
        if (!CodeGraph.hasReadyIndex(this.root))
            return empty;
        const dbPath = sdk(this.root).getDatabasePath(this.root);
        if (!existsSync(dbPath))
            return empty;
        const hubLimit = Math.max(1, Math.min(20, options?.hubLimit ?? 10));
        const fileLimit = Math.max(1, Math.min(30, options?.fileLimit ?? 16));
        const edgeLimit = Math.max(1, Math.min(40, options?.edgeLimit ?? 24));
        const internalFilter = "file_path NOT LIKE '.evolve/%' AND file_path NOT LIKE '.agent-memory/%' AND file_path NOT LIKE '.workflow/%'";
        const filePathFilter = "path NOT LIKE '.evolve/%' AND path NOT LIKE '.agent-memory/%' AND path NOT LIKE '.workflow/%'";
        const db = new DatabaseSync(dbPath, { readOnly: true });
        try {
            const fileCountRow = db.prepare(`SELECT COUNT(*) AS c FROM files WHERE ${filePathFilter}`).get();
            const symbolCountRow = db
                .prepare(`SELECT COUNT(*) AS c FROM nodes WHERE kind != 'file' AND ${internalFilter}`)
                .get();
            const edgeCountRow = db
                .prepare(`SELECT COUNT(*) AS c FROM edges e
           JOIN nodes ns ON ns.id = e.source
           JOIN nodes nt ON nt.id = e.target
           WHERE ns.file_path NOT LIKE '.evolve/%' AND ns.file_path NOT LIKE '.agent-memory/%' AND ns.file_path NOT LIKE '.workflow/%'
             AND nt.file_path NOT LIKE '.evolve/%' AND nt.file_path NOT LIKE '.agent-memory/%' AND nt.file_path NOT LIKE '.workflow/%'`)
                .get();
            const kindRows = db
                .prepare(`SELECT kind, COUNT(*) AS count FROM nodes
           WHERE kind != 'file' AND ${internalFilter}
           GROUP BY kind ORDER BY count DESC LIMIT 10`)
                .all();
            const hubRows = db
                .prepare(`SELECT n.id, n.name, n.qualified_name AS qualifiedName, n.kind, n.file_path AS filePath,
                  n.start_line AS startLine, n.end_line AS endLine, COUNT(e.source) AS callers
           FROM nodes n
           JOIN edges e ON e.target = n.id
           JOIN nodes ns ON ns.id = e.source
           WHERE n.kind != 'file'
             AND e.kind IN ('calls', 'instantiates')
             AND ns.file_path NOT LIKE '.evolve/%' AND ns.file_path NOT LIKE '.agent-memory/%' AND ns.file_path NOT LIKE '.workflow/%'
             AND n.file_path NOT LIKE '.evolve/%' AND n.file_path NOT LIKE '.agent-memory/%' AND n.file_path NOT LIKE '.workflow/%'
           GROUP BY n.id
           ORDER BY callers DESC, n.name ASC
           LIMIT ?`)
                .all(hubLimit);
            const fileRows = db
                .prepare(`SELECT f.path, f.language, COUNT(n.id) AS symbols
           FROM files f
           LEFT JOIN nodes n ON n.file_path = f.path AND n.kind != 'file'
           WHERE f.path NOT LIKE '.evolve/%' AND f.path NOT LIKE '.agent-memory/%' AND f.path NOT LIKE '.workflow/%'
           GROUP BY f.path, f.language
           ORDER BY symbols DESC, f.path ASC
           LIMIT ?`)
                .all(fileLimit);
            const fileEdgeRows = db
                .prepare(`SELECT ns.file_path AS "from", nt.file_path AS "to", COUNT(*) AS weight
           FROM edges e
           JOIN nodes ns ON ns.id = e.source
           JOIN nodes nt ON nt.id = e.target
           WHERE ns.file_path != nt.file_path
             AND ns.file_path NOT LIKE '.evolve/%' AND ns.file_path NOT LIKE '.agent-memory/%' AND ns.file_path NOT LIKE '.workflow/%'
             AND nt.file_path NOT LIKE '.evolve/%' AND nt.file_path NOT LIKE '.agent-memory/%' AND nt.file_path NOT LIKE '.workflow/%'
           GROUP BY ns.file_path, nt.file_path
           ORDER BY weight DESC
           LIMIT ?`)
                .all(edgeLimit);
            return {
                indexed: true,
                stats: {
                    files: Number(fileCountRow?.c ?? 0),
                    symbols: Number(symbolCountRow?.c ?? 0),
                    edges: Number(edgeCountRow?.c ?? 0),
                },
                kindCounts: kindRows.map(r => ({ kind: r.kind, count: Number(r.count) })),
                hubs: hubRows.map(r => ({ ...r, callers: Number(r.callers) })),
                files: fileRows.map(r => ({ ...r, symbols: Number(r.symbols) })),
                fileEdges: fileEdgeRows.map(r => ({ ...r, weight: Number(r.weight) })),
            };
        }
        finally {
            db.close();
        }
    }
    resolveNodeId(graph, id) {
        if (graph.getNode(id))
            return id;
        const prefix = /^([a-z_]+):([a-f0-9]{8,})$/i.exec(id);
        if (prefix) {
            const matches = this.findNodeIdsByPrefix(prefix[1], id.toLowerCase());
            if (matches.length > 1)
                throw new InputError(`Ambiguous code symbol ID prefix: ${id}`);
            if (matches.length === 1)
                return matches[0];
        }
        throw new NotFoundError(`Code symbol not found: ${id}`);
    }
    findNodeIdsByPrefix(kind, lowerPrefix) {
        const db = new DatabaseSync(sdk(this.root).getDatabasePath(this.root), { readOnly: true });
        try {
            const last = lowerPrefix.charCodeAt(lowerPrefix.length - 1);
            const upper = lowerPrefix.slice(0, -1) + String.fromCharCode(last + 1);
            const rows = db.prepare('SELECT id FROM nodes WHERE id >= ? AND id < ? LIMIT 2')
                .all(lowerPrefix, upper);
            if (rows.length > 0)
                return rows.map(row => row.id);
            const escaped = lowerPrefix.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_');
            const fallback = db.prepare("SELECT id FROM nodes WHERE kind = ? AND lower(id) LIKE ? ESCAPE '\\' LIMIT 2")
                .all(kind, `${escaped}%`);
            return fallback.map(row => row.id);
        }
        finally {
            db.close();
        }
    }
    countNodes() {
        const db = new DatabaseSync(sdk(this.root).getDatabasePath(this.root), { readOnly: true });
        try {
            const row = db.prepare('SELECT COUNT(*) AS count FROM nodes').get();
            return Number(row?.count ?? 0);
        }
        finally {
            db.close();
        }
    }
    codeGraphDir() {
        return sdk(this.root).getCodeGraphDir(this.root);
    }
    writeBuildState(record) {
        writeTextAtomic(join(this.codeGraphDir(), 'evolve-build.json'), JSON.stringify(record));
    }
    hasIncompleteMarker() {
        const state = readJsonFile(join(this.codeGraphDir(), 'evolve-build.json'));
        return state?.state === 'building';
    }
    isIncompleteBuild(graph) {
        if (this.hasIncompleteMarker())
            return true;
        const { version } = graph.getIndexBuildInfo();
        return version === null && graph.getStats().fileCount > 0;
    }
    gitSnapshot() {
        if (!existsSync(join(this.root, '.git')))
            return null;
        if (existsSync(join(this.root, 'codegraph.json')) || existsSync(join(this.root, '.gitmodules')))
            return null;
        try {
            const head = execFileSync('git', ['rev-parse', '--verify', 'HEAD'], {
                cwd: this.root,
                encoding: 'utf8',
                timeout: 5000,
                stdio: ['pipe', 'pipe', 'pipe'],
                windowsHide: true,
            }).trim();
            if (!head)
                return null;
            const dirty = this.gitDirtyStatus();
            if (!dirty.ok)
                return null;
            return { head, clean: dirty.count === 0, dirtyCount: dirty.count };
        }
        catch {
            return null;
        }
    }
    gitDirtyStatus() {
        if (!existsSync(join(this.root, '.git')))
            return { ok: true, count: 0, errorReason: null };
        const result = readGitLines(this.root, ['status', '--porcelain'], 'git status', 10_000);
        return { ok: result.ok, count: result.lines.length, errorReason: result.errorReason };
    }
    saveSyncState(before) {
        const after = before ? this.gitSnapshot() : null;
        const clean = Boolean(before?.clean && after?.clean && before.head === after.head);
        const head = after?.head ?? before?.head;
        if (!head) {
            rmSync(join(this.codeGraphDir(), 'evolve-sync.json'), { force: true, ...RM_RETRY_OPTIONS });
            return;
        }
        const record = { head, clean, updatedAt: Date.now() };
        writeTextAtomic(join(this.codeGraphDir(), 'evolve-sync.json'), JSON.stringify(record));
    }
    canSkipCleanSync() {
        if (this.hasIncompleteMarker())
            return false;
        const saved = readJsonFile(join(this.codeGraphDir(), 'evolve-sync.json'));
        if (!saved?.clean || !saved.head)
            return false;
        const current = this.gitSnapshot();
        return Boolean(current?.clean && current.head === saved.head);
    }
    async completeFullIndex(graph, label) {
        ensureGitLocalExcludes(this.root);
        const before = this.gitSnapshot();
        this.writeBuildState({ state: 'building', pid: process.pid, startedAt: Date.now() });
        const result = await this.indexAll(graph, label);
        this.writeBuildState({ state: 'ready', completedAt: Date.now() });
        this.saveSyncState(before);
        return result;
    }
    async indexAll(graph, label = 'build') {
        const reporter = createStderrProgress(label, this.onProgress);
        let result;
        try {
            result = await graph.indexAll({ onProgress: reporter.onProgress });
        }
        finally {
            reporter.finish();
        }
        if (!result.success) {
            const message = result.errors.map(error => error.message).join('\n') || 'Code indexing failed';
            if (/file lock|locked by another/i.test(message))
                throw new CodeIndexLockedError(message);
            throw new Error(message);
        }
        return result;
    }
    async syncGraph(graph, label = 'sync') {
        ensureGitLocalExcludes(this.root);
        const before = this.gitSnapshot();
        const reporter = createStderrProgress(label, this.onProgress);
        // SDK 拿不到文件锁时会直接返回空结果，扫描回调用于区分正常空项目。
        let started = false;
        let result;
        try {
            result = await graph.sync({
                onProgress: progress => {
                    started = true;
                    reporter.onProgress(progress);
                },
            });
        }
        finally {
            reporter.finish();
        }
        if (!started)
            throw new CodeIndexLockedError('CodeGraph index is locked by another process');
        this.saveSyncState(before);
        return result;
    }
    isActivelyBuilding(dir) {
        const state = readJsonFile(join(dir, 'evolve-build.json'));
        if (state?.state !== 'building' || typeof state.pid !== 'number' || !isProcessAlive(state.pid))
            return false;
        return readActiveLockHolder(join(dir, 'evolve-write.lock')) !== null
            || (typeof state.startedAt === 'number' && Date.now() - state.startedAt < LOCK_STALE_MS);
    }
    openReadOnlyGraph() {
        const { CodeGraph: SdkGraph } = sdk(this.root);
        try {
            return SdkGraph.openSync(this.root, { readOnly: true });
        }
        catch (error) {
            if (toCodeIndexLockedError(error, this.codeGraphDir()))
                throw error;
            const message = error instanceof Error ? error.message : String(error);
            if (existsSync(sdk(this.root).getDatabasePath(this.root))
                && /SQLITE_CANTOPEN|SQLITE_READONLY|readonly|unable to open database/i.test(message)) {
                return SdkGraph.openSync(this.root);
            }
            throw error;
        }
    }
    autoRefreshDeferralReason(options = {}) {
        try {
            const dbBytes = statSync(sdk(this.root).getDatabasePath(this.root)).size;
            if (dbBytes >= this.autoRefreshMaxDbBytes) {
                return `index size ${(dbBytes / (1024 * 1024)).toFixed(0)} MB >= ${(this.autoRefreshMaxDbBytes / (1024 * 1024)).toFixed(0)} MB`;
            }
        }
        catch { /* ignore */ }
        const dirty = this.gitDirtyStatus();
        if (dirty.errorReason)
            return dirty.errorReason;
        if (dirty.count > 0 && dirty.count >= this.autoRefreshMaxDirtyPaths) {
            return `${dirty.count} uncommitted paths >= ${this.autoRefreshMaxDirtyPaths}`;
        }
        if (options.includeWorkspaceFiles && this.autoRefreshMaxFiles > 0 && existsSync(join(this.root, '.git'))) {
            const listing = readGitLines(this.root, ['ls-files', '--cached', '--others', '--exclude-standard'], 'git file listing', 5_000);
            if (listing.errorReason)
                return listing.errorReason;
            const fileCount = listing.lines.filter(path => !isInternalEvolveCodePath(path)).length;
            if (listing.ok && fileCount >= this.autoRefreshMaxFiles) {
                return `${fileCount} workspace files >= ${this.autoRefreshMaxFiles}`;
            }
        }
        return null;
    }
    async read(run) {
        if (!this.autoRefresh)
            return this.withReadOnlyGraph(run);
        return this.runAutoRefreshed(run, 'query');
    }
    async runAutoRefreshed(run, mode) {
        const snapshotAction = mode === 'refresh' ? 'keeping' : 'querying';
        const incompleteMarker = this.hasIncompleteMarker();
        if (process.env.EVOLVE_SKIP_CODEGRAPH_REFRESH === '1') {
            if (mode === 'refresh')
                return undefined;
            if (sdk(this.root).isInitialized(this.root) && !incompleteMarker) {
                let graph = null;
                let usable = false;
                try {
                    graph = this.openReadOnlyGraph();
                    usable = !this.isIncompleteBuild(graph);
                    if (usable) {
                        return await run(graph);
                    }
                }
                catch (error) {
                    if (toCodeIndexLockedError(error, this.codeGraphDir()))
                        throw error;
                    if (usable)
                        throw error;
                }
                finally {
                    graph?.close();
                }
            }
            throw new CodeIndexDeferredError('CodeGraph auto-refresh disabled via EVOLVE_SKIP_CODEGRAPH_REFRESH');
        }
        if (sdk(this.root).isInitialized(this.root) && !incompleteMarker) {
            const cleanSkip = this.canSkipCleanSync();
            let deferReason = cleanSkip ? null : this.autoRefreshDeferralReason();
            if (cleanSkip || deferReason !== null || this.autoRefreshMaxFiles > 0) {
                let graph = null;
                let ready = false;
                try {
                    graph = this.openReadOnlyGraph();
                    const incomplete = this.isIncompleteBuild(graph);
                    const fileCount = incomplete ? 0 : graph.getStats().fileCount;
                    if (!incomplete && (cleanSkip || fileCount > 0)) {
                        if (!cleanSkip && deferReason === null && this.autoRefreshMaxFiles > 0 && fileCount >= this.autoRefreshMaxFiles) {
                            deferReason = `${fileCount} indexed files >= ${this.autoRefreshMaxFiles}`;
                        }
                        ready = cleanSkip || deferReason !== null;
                    }
                }
                catch (error) {
                    if (cleanSkip)
                        throw toCodeIndexLockedError(error, this.codeGraphDir()) ?? error;
                    // 快路径/降级检查失败时回退到受锁同步路径（含锁冲突快照降级）。
                }
                if (graph && ready) {
                    if (!cleanSkip && deferReason) {
                        console.warn(`[evolve:code] Skipping auto-refresh (${deferReason}); ${snapshotAction} existing snapshot. Run "evolve code sync" to refresh.`);
                    }
                    try {
                        return await run(graph);
                    }
                    catch (error) {
                        throw toCodeIndexLockedError(error, this.codeGraphDir()) ?? error;
                    }
                    finally {
                        graph.close();
                    }
                }
                graph?.close();
            }
        }
        else if (!incompleteMarker) {
            const deferReason = this.autoRefreshDeferralReason({ includeWorkspaceFiles: true });
            if (deferReason !== null) {
                const message = `[evolve:code] Skipping auto-refresh (${deferReason}); run "evolve code build" to initialize.`;
                if (mode === 'refresh') {
                    console.warn(message);
                    return undefined;
                }
                throw new CodeIndexDeferredError(message);
            }
        }
        return this.write(() => this.withFreshGraphLocked(run, {
            waitMs: READ_LOCK_WAIT_MS,
            allowReadFallback: true,
            snapshotAction,
        }));
    }
    async withReadOnlyGraph(run) {
        const { isInitialized } = sdk(this.root);
        if (!isInitialized(this.root)) {
            throw new NotFoundError('Code index missing. Run code build first.');
        }
        let graph;
        try {
            graph = this.openReadOnlyGraph();
        }
        catch (error) {
            throw toCodeIndexLockedError(error, this.codeGraphDir()) ?? error;
        }
        try {
            return await run(graph);
        }
        catch (error) {
            throw toCodeIndexLockedError(error, this.codeGraphDir()) ?? error;
        }
        finally {
            graph.close();
        }
    }
    async openOrInitWritable() {
        const { CodeGraph: SdkGraph, isInitialized } = sdk(this.root);
        if (!isInitialized(this.root)) {
            mkdirSync(this.codeGraphDir(), { recursive: true });
            return { graph: SdkGraph.initSync(this.root), created: true };
        }
        return { graph: await SdkGraph.open(this.root), created: false };
    }
    async recreateOrKeep(existing) {
        existing.close();
        const { CodeGraph: SdkGraph } = sdk(this.root);
        try {
            return await SdkGraph.recreate(this.root);
        }
        catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            if (!/in use|EBUSY|EPERM/i.test(message))
                throw error;
            return await SdkGraph.open(this.root);
        }
    }
    async withFreshGraphLocked(run, options) {
        const dir = this.codeGraphDir();
        const snapshotAction = options.snapshotAction ?? 'querying';
        const fallbackReadOnly = async (reason) => {
            if (!options.allowReadFallback || !sdk(this.root).isInitialized(this.root))
                throw reason;
            let graph;
            try {
                graph = this.openReadOnlyGraph();
            }
            catch (error) {
                throw toCodeIndexLockedError(error, dir) ?? error;
            }
            try {
                if (graph.getStats().fileCount <= 0)
                    throw reason;
                console.warn(`[evolve:code] ${reason.message}; ${snapshotAction} existing snapshot.`);
                return await run(graph);
            }
            catch (error) {
                throw toCodeIndexLockedError(error, dir) ?? error;
            }
            finally {
                graph.close();
            }
        };
        if (options.allowReadFallback && existsSync(dir)) {
            const sdkHolder = readActiveLockHolder(join(dir, 'codegraph.lock'), true);
            if (sdkHolder) {
                return fallbackReadOnly(new CodeIndexLockedError(sdkHolder.pid
                    ? `CodeGraph index is locked by another process (PID ${sdkHolder.pid})`
                    : 'CodeGraph index is locked by another process'));
            }
            if (this.isActivelyBuilding(dir)) {
                const writeHolder = readActiveLockHolder(join(dir, 'evolve-write.lock'));
                return fallbackReadOnly(new CodeIndexLockedError(writeHolder?.pid
                    ? `CodeGraph index is being built by another process (PID ${writeHolder.pid})`
                    : 'CodeGraph index is being built by another process'));
            }
        }
        try {
            return await this.withCrossProcessWriteLock(options.waitMs, async () => {
                const { graph, created } = await this.openOrInitWritable();
                let active = graph;
                try {
                    if (created || this.isIncompleteBuild(graph)) {
                        if (!created)
                            active = await this.recreateOrKeep(graph);
                        await this.completeFullIndex(active, 'build');
                    }
                    else {
                        await this.syncGraph(active, 'sync');
                    }
                    return await run(active);
                }
                catch (error) {
                    const lockError = toCodeIndexLockedError(error, dir);
                    if (lockError && options.allowReadFallback && active.getStats().fileCount > 0) {
                        console.warn(`[evolve:code] ${lockError.message}; ${snapshotAction} existing snapshot.`);
                        return await run(active);
                    }
                    throw lockError ?? error;
                }
                finally {
                    active.close();
                }
            });
        }
        catch (error) {
            const lockError = toCodeIndexLockedError(error, dir);
            if (lockError)
                return fallbackReadOnly(lockError);
            throw error;
        }
    }
    async withCrossProcessWriteLock(waitMs, run) {
        const dir = this.codeGraphDir();
        mkdirSync(dir, { recursive: true });
        const lockPath = join(dir, 'evolve-write.lock');
        const sdkLockPath = join(dir, 'codegraph.lock');
        const deadline = Date.now() + waitMs;
        let acquired = false;
        while (!acquired) {
            const sdkHolder = readActiveLockHolder(sdkLockPath, true);
            if (sdkHolder) {
                const remaining = deadline - Date.now();
                if (remaining <= 0) {
                    throw new CodeIndexLockedError(sdkHolder.pid
                        ? `CodeGraph index is locked by another process (PID ${sdkHolder.pid})`
                        : 'CodeGraph index is locked by another process');
                }
                await new Promise(resolve => setTimeout(resolve, Math.min(100, remaining)));
                continue;
            }
            try {
                writeFileSync(lockPath, JSON.stringify({ pid: process.pid, startedAt: Date.now() }), { flag: 'wx' });
                acquired = true;
            }
            catch (error) {
                if (error?.code !== 'EEXIST')
                    throw error;
                const writeHolder = readActiveLockHolder(lockPath);
                if (!writeHolder) {
                    try {
                        rmSync(lockPath, { force: true });
                    }
                    catch { /* ignore */ }
                    continue;
                }
                const remaining = deadline - Date.now();
                if (remaining <= 0) {
                    throw new CodeIndexLockedError(writeHolder.pid
                        ? `CodeGraph index is locked by another process (PID ${writeHolder.pid})`
                        : 'CodeGraph index is locked by another process');
                }
                await new Promise(resolve => setTimeout(resolve, Math.min(100, remaining)));
            }
        }
        // 长耗时建库期间定期续期锁文件 mtime，避免外部 CodeGraph FileLock 超过 2 分钟误抢锁。
        let heartbeatWarned = false;
        const warnLock = (action, error) => {
            const code = error?.code;
            if (code === 'ENOENT' || heartbeatWarned)
                return;
            heartbeatWarned = true;
            console.warn(`[evolve:code] Write lock ${action} failed: ${error instanceof Error ? error.message : String(error)}`);
        };
        const heartbeat = setInterval(() => {
            const now = new Date();
            try {
                utimesSync(lockPath, now, now);
            }
            catch (error) {
                warnLock('heartbeat', error);
            }
            try {
                if (existsSync(sdkLockPath) && readFileSync(sdkLockPath, 'utf8').trim() === String(process.pid)) {
                    utimesSync(sdkLockPath, now, now);
                }
            }
            catch (error) {
                warnLock('sdk heartbeat', error);
            }
        }, LOCK_HEARTBEAT_MS);
        heartbeat.unref?.();
        try {
            const sdkHolder = readActiveLockHolder(sdkLockPath, true);
            if (sdkHolder) {
                throw new CodeIndexLockedError(sdkHolder.pid
                    ? `CodeGraph index is locked by another process (PID ${sdkHolder.pid})`
                    : 'CodeGraph index is locked by another process');
            }
            return await run();
        }
        finally {
            clearInterval(heartbeat);
            try {
                if (existsSync(lockPath) && parseLockPid(readFileSync(lockPath, 'utf8')) === process.pid) {
                    rmSync(lockPath, { force: true, ...RM_RETRY_OPTIONS });
                }
            }
            catch (error) {
                warnLock('cleanup', error);
            }
        }
    }
    async write(run) {
        const previous = writes.get(this.root) ?? Promise.resolve();
        const current = previous.then(run, run);
        writes.set(this.root, current);
        try {
            return await current;
        }
        finally {
            if (writes.get(this.root) === current)
                writes.delete(this.root);
        }
    }
}
