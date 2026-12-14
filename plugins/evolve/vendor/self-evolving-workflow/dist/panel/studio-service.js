import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { InputError, writeJsonAtomic } from '../common.js';
import { memoryModelSettings } from '../memory-config.js';
import { detectGitBranch, inspectWorkflowExecutionProgress, readRunFileWithWorktreeFallback, resolveWorkspaceFilePath, } from './workflow-progress.js';
const SAFE_ID_RE = /^[A-Za-z0-9._:@/-]{1,160}$/;
const SAFE_SKILL_ENTRY_RE = /^[A-Za-z0-9._/-]{1,180}$/;
const VALID_REASONING_EFFORTS = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'off']);
const MAX_TASK_HISTORY = 30;
const MAX_TASK_LOG_LINES = 240;
const TRANSLATE_MAX_CHARS = 48_000;
const TRANSLATE_CACHE_MAX = 40;
const TRANSLATE_LANG_NAMES = {
    'zh-CN': 'Simplified Chinese (简体中文)',
    en: 'English',
    ja: 'Japanese (日本語)',
    ko: 'Korean (한국어)',
};
function resolveCliScriptPath() {
    const candidates = [
        fileURLToPath(new URL('../workflow-cli.js', import.meta.url)),
        fileURLToPath(new URL('../../dist/workflow-cli.js', import.meta.url)),
    ];
    const found = candidates.find(p => existsSync(p));
    if (!found) {
        throw new Error('Compiled workflow-cli.js not found. Run `npm run build` first.');
    }
    return found;
}
export function buildCliActionArgs(input, root) {
    if (!input || typeof input !== 'object') {
        throw new InputError('Invalid action payload');
    }
    if (input.action === 'harvest-pending') {
        const args = ['kb', 'harvest', 'pending', '--root', root];
        if (input.timeoutMs !== undefined) {
            if (typeof input.timeoutMs !== 'number' || !Number.isInteger(input.timeoutMs) || input.timeoutMs < 1000 || input.timeoutMs > 3_600_000) {
                throw new InputError('timeoutMs must be an integer between 1000 and 3600000');
            }
            args.push('--timeout-ms', String(input.timeoutMs));
        }
        if (input.batchCompare === true)
            args.push('--batch-compare');
        else if (input.batchCompare === false)
            args.push('--no-batch-compare');
        return args;
    }
    if (input.action === 'harvest-session') {
        const id = typeof input.sessionId === 'string' ? input.sessionId.trim() : '';
        if (!id || id.startsWith('-') || !SAFE_ID_RE.test(id)) {
            throw new InputError(`Invalid sessionId: ${String(input.sessionId)}`);
        }
        const args = ['kb', 'harvest', 'session', id, '--root', root];
        if (input.timeoutMs !== undefined) {
            if (typeof input.timeoutMs !== 'number' || !Number.isInteger(input.timeoutMs) || input.timeoutMs < 1000 || input.timeoutMs > 3_600_000) {
                throw new InputError('timeoutMs must be an integer between 1000 and 3600000');
            }
            args.push('--timeout-ms', String(input.timeoutMs));
        }
        if (input.batchCompare === true)
            args.push('--batch-compare');
        else if (input.batchCompare === false)
            args.push('--no-batch-compare');
        return args;
    }
    if (input.action === 'kb-config') {
        const scope = input.scope === 'global' ? 'global' : 'project';
        const args = ['kb', 'config', '--scope', scope, '--root', root, '--yes'];
        if (input.clearModel === true)
            args.push('--clear-model');
        if (typeof input.baseUrl === 'string' && input.baseUrl.trim()) {
            const url = input.baseUrl.trim();
            if (!/^https?:\/\/\S+$/i.test(url)) {
                throw new InputError('Invalid baseUrl: must start with http:// or https://');
            }
            args.push('--base-url', url);
        }
        if (typeof input.model === 'string' && input.model.trim()) {
            const model = input.model.trim();
            if (model.startsWith('-') || /[\r\n]/.test(model) || model.length > 200) {
                throw new InputError('Invalid model name');
            }
            args.push('--model', model);
        }
        if (typeof input.reasoningEffort === 'string' && input.reasoningEffort.trim()) {
            const effort = input.reasoningEffort.trim().toLowerCase();
            if (!VALID_REASONING_EFFORTS.has(effort)) {
                throw new InputError(`Invalid reasoningEffort: ${effort}`);
            }
            args.push('--reasoning-effort', effort);
        }
        if (input.temperature !== undefined) {
            if (typeof input.temperature !== 'number' || !Number.isFinite(input.temperature) || input.temperature < 0 || input.temperature > 2) {
                throw new InputError('temperature must be a number between 0 and 2');
            }
            args.push('--temperature', String(input.temperature));
        }
        if (input.maxTokens !== undefined) {
            if (typeof input.maxTokens !== 'number' || !Number.isInteger(input.maxTokens) || input.maxTokens < 1 || input.maxTokens > 1_000_000) {
                throw new InputError('maxTokens must be an integer between 1 and 1000000');
            }
            args.push('--max-tokens', String(input.maxTokens));
        }
        if (input.topP !== undefined) {
            if (typeof input.topP !== 'number' || !Number.isFinite(input.topP) || input.topP < 0 || input.topP > 1) {
                throw new InputError('topP must be a number between 0 and 1');
            }
            args.push('--top-p', String(input.topP));
        }
        if (input.timeoutMs !== undefined) {
            if (typeof input.timeoutMs !== 'number' || !Number.isInteger(input.timeoutMs) || input.timeoutMs < 1000 || input.timeoutMs > 3_600_000) {
                throw new InputError('timeoutMs must be an integer between 1000 and 3600000');
            }
            args.push('--timeout-ms', String(input.timeoutMs));
        }
        if (input.batchCompare === true)
            args.push('--batch-compare');
        else if (input.batchCompare === false)
            args.push('--no-batch-compare');
        return args;
    }
    if (input.action === 'kb-doctor-llm') {
        return ['kb', 'doctor', '--llm', '--root', root, '--format', 'json'];
    }
    if (input.action === 'kb-consolidate') {
        const scope = input.scope === 'global' ? 'global' : 'project';
        const mode = input.mode ?? 'auto';
        if (mode !== 'auto' && mode !== 'extractive' && mode !== 'llm') {
            throw new InputError(`Invalid consolidate mode: ${String(mode)}`);
        }
        const args = ['kb', 'consolidate', '--root', root, '--scope', scope, '--mode', mode, '--format', 'json'];
        if (input.dryRun === true)
            args.push('--dry-run');
        if (input.forceFold === true)
            args.push('--force-fold');
        if (input.minCluster !== undefined) {
            if (typeof input.minCluster !== 'number' || !Number.isInteger(input.minCluster) || input.minCluster < 2 || input.minCluster > 50) {
                throw new InputError('minCluster must be an integer between 2 and 50');
            }
            args.push('--min-cluster', String(input.minCluster));
        }
        if (input.maxFuzzyParents !== undefined) {
            if (typeof input.maxFuzzyParents !== 'number' || !Number.isInteger(input.maxFuzzyParents) || input.maxFuzzyParents < 1 || input.maxFuzzyParents > 10) {
                throw new InputError('maxFuzzyParents must be an integer between 1 and 10');
            }
            args.push('--max-fuzzy-parents', String(input.maxFuzzyParents));
        }
        return args;
    }
    if (input.action === 'kb-topics') {
        const scope = input.scope === 'project' || input.scope === 'global' ? input.scope : 'local';
        return ['kb', 'topics', '--root', root, '--scope', scope, '--format', 'json'];
    }
    if (input.action === 'skill-status') {
        return ['skill', 'status', '--root', root, '--format', 'json'];
    }
    if (input.action === 'skill-link-status') {
        return ['skill', 'link', 'status', '--root', root, '--format', 'json'];
    }
    if (input.action === 'skill-link-apply') {
        return ['skill', 'link', 'apply', '--root', root, '--format', 'json'];
    }
    if (input.action === 'skill-update') {
        if (input.scope !== undefined && input.scope !== 'project' && input.scope !== 'user') {
            throw new InputError(`Invalid skill-update scope: ${String(input.scope)}`);
        }
        const scope = input.scope ?? 'project';
        const args = ['skill', 'update', '--scope', scope, '--root', root, '--format', 'json'];
        if (input.force === true)
            args.push('--force');
        return args;
    }
    if (input.action === 'skill-validate') {
        return ['skill', 'validate', '--all', '--working-tree', '--root', root, '--format', 'json'];
    }
    if (input.action === 'skill-learnings') {
        const entry = typeof input.entry === 'string' ? input.entry.trim().replace(/\\/g, '/') : '';
        if (!entry || entry.startsWith('-') || entry.startsWith('/') || entry.includes('..') || !SAFE_SKILL_ENTRY_RE.test(entry)) {
            throw new InputError(`Invalid skill entry path: ${String(input.entry)}`);
        }
        return ['skill', 'learnings', entry, '--root', root, '--format', 'json'];
    }
    throw new InputError(`Unsupported action: ${String(input.action)}`);
}
function writeModelApiKeySafely(root, globalRoot, scope, rawApiKey) {
    const apiKey = rawApiKey.trim();
    if (!apiKey || /[\r\n]/.test(apiKey)) {
        throw new InputError('Invalid API key format');
    }
    const configPath = scope === 'global'
        ? resolve(globalRoot, 'config.json')
        : resolve(root, '.evolve', 'config.json');
    mkdirSync(dirname(configPath), { recursive: true });
    let existing = {};
    if (existsSync(configPath)) {
        try {
            const parsed = JSON.parse(readFileSync(configPath, 'utf8'));
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                existing = parsed;
            }
        }
        catch {
            existing = {};
        }
    }
    existing.apiKey = apiKey;
    writeFileSync(configPath, `${JSON.stringify(existing, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
}
function stripLlmThinkingBlocks(text) {
    return String(text || '')
        .replace(/<think>[\s\S]*?<\/think>/gi, '')
        .trim();
}
function isProcessAlive(pid) {
    if (!Number.isInteger(pid) || pid <= 0)
        return false;
    try {
        process.kill(pid, 0);
        return true;
    }
    catch {
        return false;
    }
}
function inspectExternalLocks(root) {
    const candidates = [
        { id: 'closeout-worker', file: join(root, '.evolve', 'closeout.lock') },
        { id: 'memory-hook-worker', file: join(root, '.evolve', 'memory-hook-worker.lock') },
    ];
    const out = [];
    for (const item of candidates) {
        if (!existsSync(item.file))
            continue;
        try {
            const raw = readFileSync(item.file, 'utf8').trim();
            const st = statSync(item.file);
            let pid = null;
            let startedAt = st.mtimeMs;
            if (raw.startsWith('{')) {
                const parsed = JSON.parse(raw);
                if (typeof parsed.pid === 'number')
                    pid = parsed.pid;
                if (typeof parsed.startedAt === 'number')
                    startedAt = parsed.startedAt;
                else if (typeof parsed.createdAt === 'string') {
                    const ts = Date.parse(parsed.createdAt);
                    if (Number.isFinite(ts))
                        startedAt = ts;
                }
            }
            else {
                const n = Number(raw);
                if (Number.isInteger(n) && n > 0)
                    pid = n;
            }
            out.push({
                id: item.id,
                file: item.file,
                pid,
                alive: pid !== null ? isProcessAlive(pid) : false,
                startedAt,
            });
        }
        catch {
            // ignore stale/unreadable lock
        }
    }
    return out;
}
function parseTaskSummary(action, stdout) {
    const trimmed = stdout.trim();
    const objIdx = trimmed.indexOf('{');
    if (objIdx === -1)
        return undefined;
    try {
        const data = JSON.parse(trimmed.slice(objIdx));
        if (action.action === 'kb-consolidate') {
            const s = (data.summary && typeof data.summary === 'object' ? data.summary : {});
            return {
                kind: 'kb-consolidate',
                dryRun: data.dry_run === true,
                mode: typeof data.mode === 'string' ? data.mode : undefined,
                fuzzyCreated: typeof s.fuzzy_created === 'number' ? s.fuzzy_created : undefined,
                fuzzyUpdated: typeof s.fuzzy_updated === 'number' ? s.fuzzy_updated : undefined,
                foldedMembers: typeof s.members_folded === 'number' ? s.members_folded : undefined,
                demotedToWarm: typeof s.demoted_to_warm === 'number' ? s.demoted_to_warm : undefined,
                skippedConflicts: typeof s.skipped_conflicts === 'number' ? s.skipped_conflicts : undefined,
            };
        }
        if (action.action === 'harvest-pending' || action.action === 'harvest-session') {
            return {
                kind: action.action,
                processed: typeof data.processed === 'number' ? data.processed : undefined,
                total: typeof data.total === 'number' ? data.total : undefined,
                candidates: Array.isArray(data.candidates)
                    ? data.candidates.length
                    : (typeof data.candidates === 'number' ? data.candidates : undefined),
                errors: typeof data.errors === 'number' ? data.errors : undefined,
                alreadyRunning: data.already_running === true,
                skipped: data.skipped === true,
                ...(action.action === 'harvest-session' ? { sessionId: action.sessionId } : {}),
            };
        }
    }
    catch {
        // ignore non-JSON output
    }
    return undefined;
}
export class PanelStudioService {
    manager;
    tasks = [];
    runningCancels = new Map();
    runningDedup = new Map();
    listeners = new Set();
    translationCache = new Map();
    taskSeq = 0;
    constructor(manager) {
        this.manager = manager;
    }
    onEvent(listener) {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }
    emit(event, data) {
        for (const listener of this.listeners) {
            try {
                listener(event, data);
            }
            catch {
                // isolate listener errors
            }
        }
    }
    prefsFilePath() {
        return join(this.manager.globalRoot, 'studio-prefs.json');
    }
    getPrefs() {
        const file = this.prefsFilePath();
        if (!existsSync(file))
            return {};
        try {
            const parsed = JSON.parse(readFileSync(file, 'utf8'));
            return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
                ? parsed
                : {};
        }
        catch {
            return {};
        }
    }
    setPref(key, value) {
        const cleanKey = String(key || '').trim();
        if (!cleanKey || cleanKey.length > 80 || !/^[A-Za-z0-9._-]+$/.test(cleanKey)) {
            throw new InputError(`Invalid preference key: ${key}`);
        }
        const current = this.getPrefs();
        if (value === undefined) {
            delete current[cleanKey];
        }
        else {
            current[cleanKey] = value;
        }
        mkdirSync(dirname(this.prefsFilePath()), { recursive: true });
        writeJsonAtomic(this.prefsFilePath(), current);
        return { saved: true, key: cleanKey };
    }
    async getStatus(apiVersion, capabilities, workspace) {
        const root = this.manager.resolveWorkspace(workspace);
        const branch = await detectGitBranch(root).catch(() => null);
        const name = basename(root) || root;
        return {
            state: 'connected',
            version: this.manager.version,
            apiVersion,
            capabilities: [...capabilities],
            transport: 'local',
            workspace: {
                workspaceId: root,
                kind: 'folder',
                project: name,
                name,
                branch,
                path: root,
                hostId: 'local',
                hostKind: 'local',
                hostName: 'local',
                remoteReason: null,
            },
            workspaces: this.manager.listWorkspaces(),
            error: null,
        };
    }
    getTasksSnapshot(workspace) {
        const root = this.manager.resolveWorkspace(workspace);
        const model = memoryModelSettings(root);
        return {
            tasks: this.tasks.map(t => ({ ...t, logs: [...t.logs] })),
            externalLocks: inspectExternalLocks(root),
            modelContext: model.baseUrl || model.model
                ? {
                    ...(model.model ? { model: model.model } : {}),
                    ...(model.baseUrl ? { baseUrl: model.baseUrl } : {}),
                    ...(model.reasoningEffort ? { reasoningEffort: model.reasoningEffort } : {}),
                    ...(model.timeoutMs !== undefined ? { timeoutMs: model.timeoutMs } : {}),
                    ...(model.batchCompare !== undefined ? { batchCompare: model.batchCompare } : {}),
                }
                : null,
        };
    }
    emitTasks(workspace) {
        this.emit('task', this.getTasksSnapshot(workspace));
    }
    recordTask(init) {
        const task = {
            ...init,
            id: `task-${Date.now()}-${++this.taskSeq}`,
            status: 'running',
            startedAt: Date.now(),
            logs: [],
        };
        this.tasks.unshift(task);
        if (this.tasks.length > MAX_TASK_HISTORY) {
            this.tasks.length = MAX_TASK_HISTORY;
        }
        return task;
    }
    appendLog(task, chunk) {
        for (const line of chunk.replace(/\r\n/g, '\n').split('\n')) {
            const trimmed = line.trimEnd();
            if (!trimmed)
                continue;
            task.logs.push(trimmed.slice(0, 600));
            if (task.logs.length > MAX_TASK_LOG_LINES) {
                task.logs.shift();
            }
        }
    }
    execCliProcess(cliArgs, root, task, timeoutMs) {
        const cliScript = resolveCliScriptPath();
        return new Promise(resolveDone => {
            const child = spawn(process.execPath, [cliScript, ...cliArgs], {
                cwd: root,
                env: { ...process.env },
                stdio: ['ignore', 'pipe', 'pipe'],
                windowsHide: true,
            });
            if (task && child.pid)
                task.pid = child.pid;
            let stdout = '';
            let stderr = '';
            let settled = false;
            let cancelled = false;
            let timer = setTimeout(onTimeout, timeoutMs);
            function resetTimer() {
                clearTimeout(timer);
                timer = setTimeout(onTimeout, timeoutMs);
            }
            function onTimeout() {
                if (settled)
                    return;
                stderr += `\nTimed out after ${Math.round(timeoutMs / 1000)}s`;
                try {
                    child.kill();
                }
                catch {
                    // ignore
                }
            }
            if (task) {
                this.runningCancels.set(task.id, () => {
                    cancelled = true;
                    clearTimeout(timer);
                    try {
                        child.kill();
                    }
                    catch {
                        // ignore
                    }
                });
            }
            child.stdout?.on('data', chunk => {
                const text = chunk.toString('utf8');
                stdout += text;
                if (task) {
                    resetTimer();
                    this.appendLog(task, text);
                    this.emitTasks(root);
                }
            });
            child.stderr?.on('data', chunk => {
                const text = chunk.toString('utf8');
                stderr += text;
                if (task) {
                    resetTimer();
                    this.appendLog(task, text);
                    this.emitTasks(root);
                }
            });
            child.on('error', err => {
                if (settled)
                    return;
                settled = true;
                clearTimeout(timer);
                if (task)
                    this.runningCancels.delete(task.id);
                resolveDone({ ok: false, exitCode: null, stdout, stderr: err.message });
            });
            child.on('exit', code => {
                if (settled)
                    return;
                settled = true;
                clearTimeout(timer);
                if (task)
                    this.runningCancels.delete(task.id);
                resolveDone({
                    ok: !cancelled && code === 0,
                    exitCode: code,
                    stdout,
                    stderr: cancelled ? 'Cancelled by user' : stderr,
                });
            });
        });
    }
    async runAction(input, workspace) {
        const root = this.manager.resolveWorkspace(workspace);
        const cliArgs = buildCliActionArgs(input, root);
        // Write API key directly with 0o600 permissions; never pass secret via CLI arguments
        if (input.action === 'kb-config' && typeof input.apiKey === 'string' && input.apiKey.trim()) {
            const scope = input.scope === 'global' ? 'global' : 'project';
            writeModelApiKeySafely(root, this.manager.globalRoot, scope, input.apiKey);
        }
        const res = await this.execCliProcess(cliArgs, root, null, 115_000);
        if (res.ok && ['kb-config', 'kb-consolidate', 'skill-link-apply', 'skill-update', 'harvest-pending', 'harvest-session'].includes(input.action)) {
            this.emit('mutation', { action: input.action, workspace: root });
        }
        return res;
    }
    startAction(input, workspace) {
        const root = this.manager.resolveWorkspace(workspace);
        const cliArgs = buildCliActionArgs(input, root);
        const dedupKey = `${root}|${input.action}|${input.action === 'harvest-session' ? input.sessionId : ''}`;
        const existingId = this.runningDedup.get(dedupKey);
        if (existingId && this.runningCancels.has(existingId)) {
            return { taskId: existingId, started: false };
        }
        if (input.action === 'kb-config' && typeof input.apiKey === 'string' && input.apiKey.trim()) {
            const scope = input.scope === 'global' ? 'global' : 'project';
            writeModelApiKeySafely(root, this.manager.globalRoot, scope, input.apiKey);
        }
        const context = input.action === 'harvest-session'
            ? `session=${input.sessionId}`
            : input.action === 'skill-learnings'
                ? `entry=${input.entry}`
                : input.action === 'kb-consolidate'
                    ? `scope=${input.scope ?? 'project'} · mode=${input.mode ?? 'auto'}${input.dryRun ? ' · dry-run' : ''}${input.forceFold ? ' · force-fold' : ''}`
                    : undefined;
        const task = this.recordTask({
            kind: 'cli',
            action: input.action,
            command: `evolve ${cliArgs.join(' ')}`,
            cwd: root,
            ...(context ? { context } : {}),
            cancellable: true,
        });
        this.runningDedup.set(dedupKey, task.id);
        this.emitTasks(root);
        const timeoutMs = (input.action === 'harvest-pending' || input.action === 'harvest-session') && input.timeoutMs
            ? Math.max(input.timeoutMs, 30_000)
            : 300_000;
        void this.execCliProcess(cliArgs, root, task, timeoutMs).then(res => {
            if (this.runningDedup.get(dedupKey) === task.id) {
                this.runningDedup.delete(dedupKey);
            }
            task.finishedAt = Date.now();
            task.exitCode = res.exitCode;
            task.cancellable = false;
            const summary = parseTaskSummary(input, res.stdout);
            if (summary)
                task.result = summary;
            if (res.stderr === 'Cancelled by user') {
                task.status = 'cancelled';
                task.error = res.stderr;
            }
            else if (res.ok) {
                task.status = 'ok';
            }
            else {
                task.status = 'error';
                task.error = (res.stderr || res.stdout || `Exit code ${res.exitCode}`).trim().slice(0, 400);
            }
            this.emitTasks(root);
            if (res.ok) {
                this.emit('mutation', { action: input.action, workspace: root });
            }
        });
        return { taskId: task.id, started: true };
    }
    cancelTask(taskId, workspace) {
        const cancel = this.runningCancels.get(taskId);
        if (!cancel)
            return { cancelled: false };
        cancel();
        const task = this.tasks.find(t => t.id === taskId);
        if (task && task.status === 'running') {
            task.status = 'cancelled';
            task.finishedAt = Date.now();
            task.cancellable = false;
            task.error = 'Cancelled by user';
        }
        this.emitTasks(workspace);
        return { cancelled: true };
    }
    clearTasks(workspace) {
        for (let i = this.tasks.length - 1; i >= 0; i -= 1) {
            if (this.tasks[i].status !== 'running') {
                this.tasks.splice(i, 1);
            }
        }
        this.emitTasks(workspace);
        return { ok: true };
    }
    getWorkflowProgress(input, workspace) {
        const root = this.manager.resolveWorkspace(workspace);
        return inspectWorkflowExecutionProgress(root, input);
    }
    readRunFile(input, workspace) {
        const root = this.manager.resolveWorkspace(workspace);
        return readRunFileWithWorktreeFallback(root, input);
    }
    resolveFile(rawPath, basePath, workspace) {
        const root = this.manager.resolveWorkspace(workspace);
        return resolveWorkspaceFilePath(root, rawPath, basePath);
    }
    async translateText(input, workspace) {
        const root = this.manager.resolveWorkspace(workspace);
        const rawLang = typeof input?.targetLang === 'string' ? input.targetLang.trim() : '';
        const targetLang = Object.prototype.hasOwnProperty.call(TRANSLATE_LANG_NAMES, rawLang) ? rawLang : 'zh-CN';
        const text = typeof input?.text === 'string' ? input.text : '';
        if (!text.trim()) {
            return { translated: false, targetLang, error: 'Nothing to translate.' };
        }
        if (text.length > TRANSLATE_MAX_CHARS) {
            return {
                translated: false,
                targetLang,
                error: `Content too large to translate in one pass (${text.length} > ${TRANSLATE_MAX_CHARS} chars).`,
            };
        }
        const cacheKey = createHash('sha256').update(`${targetLang}\0${text}`).digest('hex');
        const cached = this.translationCache.get(cacheKey);
        if (cached) {
            return { translated: true, text: cached.text, targetLang, model: cached.model, cached: true };
        }
        const cfg = memoryModelSettings(root);
        if (!cfg.baseUrl || !cfg.model) {
            return {
                translated: false,
                targetLang,
                error: 'External LLM model is not configured. Configure it in Doctor -> Extraction Model.',
            };
        }
        const endpoint = `${cfg.baseUrl.replace(/\/+$/, '')}/chat/completions`;
        const timeoutMs = Math.min(Math.max(cfg.timeoutMs ?? 60_000, 15_000), 120_000);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const payload = {
                model: cfg.model,
                temperature: 0.2,
                messages: [
                    {
                        role: 'system',
                        content: [
                            `You are a precise technical documentation translator. Translate the user's Markdown/YAML document into natural, accurate ${TRANSLATE_LANG_NAMES[targetLang]}.`,
                            'Rules:',
                            '- Preserve all Markdown formatting (headings, lists, tables, bold, blockquotes, links) and YAML frontmatter keys.',
                            '- Keep code blocks, inline code, file paths, CLI commands, identifiers, and IDs untranslated.',
                            '- Output ONLY the translated document with no preamble or outer code fences.',
                        ].join('\n'),
                    },
                    {
                        role: 'user',
                        content: input.title ? `Document: ${input.title}\n\n${text}` : text,
                    },
                ],
            };
            if (cfg.reasoningEffort && VALID_REASONING_EFFORTS.has(cfg.reasoningEffort.toLowerCase())) {
                payload.reasoning_effort = cfg.reasoningEffort.toLowerCase();
            }
            const headers = { 'Content-Type': 'application/json' };
            if (cfg.apiKey)
                headers.Authorization = `Bearer ${cfg.apiKey}`;
            const res = await fetch(endpoint, {
                method: 'POST',
                headers,
                body: JSON.stringify(payload),
                signal: controller.signal,
            });
            const rawBody = await res.text();
            if (!res.ok) {
                let errMsg = `HTTP ${res.status}`;
                try {
                    const parsedErr = JSON.parse(rawBody);
                    if (typeof parsedErr?.error === 'string' && parsedErr.error.trim())
                        errMsg = parsedErr.error.trim();
                    else if (parsedErr?.error && typeof parsedErr.error === 'object' && typeof parsedErr.error.message === 'string') {
                        errMsg = parsedErr.error.message.trim();
                    }
                }
                catch {
                    if (rawBody.trim())
                        errMsg = `${errMsg}: ${rawBody.trim().slice(0, 220)}`;
                }
                return { translated: false, targetLang, model: cfg.model, error: errMsg };
            }
            const parsed = JSON.parse(rawBody);
            const rawContent = parsed?.choices?.[0]?.message?.content;
            const joined = Array.isArray(rawContent)
                ? rawContent.map(part => (typeof part?.text === 'string' ? part.text : '')).join('')
                : (typeof rawContent === 'string' ? rawContent : '');
            const cleaned = stripLlmThinkingBlocks(joined);
            if (!cleaned) {
                return { translated: false, targetLang, model: cfg.model, error: 'Model returned empty translation.' };
            }
            if (this.translationCache.size >= TRANSLATE_CACHE_MAX) {
                const oldest = this.translationCache.keys().next().value;
                if (oldest !== undefined)
                    this.translationCache.delete(oldest);
            }
            this.translationCache.set(cacheKey, { text: cleaned, model: cfg.model });
            return { translated: true, text: cleaned, targetLang, model: cfg.model, cached: false };
        }
        catch (err) {
            return {
                translated: false,
                targetLang,
                model: cfg.model,
                error: err instanceof Error ? err.message : String(err),
            };
        }
        finally {
            clearTimeout(timer);
        }
    }
    close() {
        for (const cancel of this.runningCancels.values()) {
            try {
                cancel();
            }
            catch {
                // ignore
            }
        }
        this.runningCancels.clear();
        this.runningDedup.clear();
        this.listeners.clear();
    }
}
