import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { evolveDir, InputError, RM_RETRY_OPTIONS, writeJsonAtomic } from '../common.js';
export const excludeStartMarker = '# evolve:local-links:start';
export const excludeEndMarker = '# evolve:local-links:end';
const prefsFileName = 'evolve-link-prefs.json';
const worktreeStateFileName = 'evolve-local-links.json';
export function toPosix(path) {
    return path.replace(/\\/g, '/');
}
export function isRegularDirectory(path) {
    const info = lstatSync(path, { throwIfNoEntry: false });
    return Boolean(info && !info.isSymbolicLink() && info.isDirectory());
}
export function realPathSafe(path) {
    try {
        return realpathSync.native(path);
    }
    catch {
        try {
            return realpathSync(path);
        }
        catch {
            return resolve(path);
        }
    }
}
export function normalizePathForCompare(path) {
    const resolved = resolve(path);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}
export function normalizeExistingPathForCompare(path) {
    const target = existsSync(path) ? realPathSafe(path) : resolve(dirname(path)) !== resolve(path) && existsSync(dirname(path))
        ? join(realPathSafe(dirname(path)), path.split(/[\\/]/).pop() ?? '')
        : resolve(path);
    return normalizePathForCompare(target);
}
export function runGit(cwd, args) {
    try {
        return execFileSync('git', args, {
            cwd,
            encoding: 'utf8',
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
        }).trim();
    }
    catch (error) {
        const stderr = error && typeof error === 'object' && 'stderr' in error
            ? String(error.stderr ?? '').trim()
            : '';
        const message = stderr || (error instanceof Error ? error.message : String(error));
        throw new InputError(`Git command failed (${args.join(' ')}): ${message}`);
    }
}
export function tryRunGit(cwd, args) {
    try {
        return runGit(cwd, args);
    }
    catch {
        return null;
    }
}
/** 一次 `git rev-parse` 调用同时解析仓库根目录、gitDir、gitCommonDir 与 `info/exclude` 路径。 */
export function resolveGitPaths(cwd) {
    const lines = runGit(cwd, [
        'rev-parse', '--show-toplevel', '--git-dir', '--git-common-dir', '--git-path', 'info/exclude',
    ]).split(/\r?\n/);
    if (lines.length < 4) {
        throw new InputError(`Unexpected git rev-parse output in ${cwd}`);
    }
    const root = resolve(lines[0].trim());
    const absFromCwd = (raw) => (isAbsolute(raw) ? resolve(raw) : resolve(cwd, raw));
    return {
        root,
        gitDir: absFromCwd(lines[1].trim()),
        gitCommonDir: absFromCwd(lines[2].trim()),
        excludePath: absFromCwd(lines[3].trim()),
    };
}
export function tryResolveGitPaths(cwd) {
    try {
        return resolveGitPaths(cwd);
    }
    catch {
        return null;
    }
}
export function resolveGitDirFast(root) {
    const dotGit = join(root, '.git');
    const info = lstatSync(dotGit, { throwIfNoEntry: false });
    if (!info)
        return null;
    if (info.isDirectory())
        return resolve(dotGit);
    if (info.isFile()) {
        try {
            const text = readFileSync(dotGit, 'utf8');
            const match = /^gitdir:\s*(.+)$/m.exec(text);
            if (match) {
                const raw = match[1].trim();
                return isAbsolute(raw) ? resolve(raw) : resolve(root, raw);
            }
        }
        catch {
            return null;
        }
    }
    return null;
}
function readJsonSafe(path) {
    if (!existsSync(path))
        return null;
    try {
        return JSON.parse(readFileSync(path, 'utf8'));
    }
    catch {
        return null;
    }
}
export function readRepoPrefs(gitCommonDir, validHosts) {
    const prefsPath = join(gitCommonDir, prefsFileName);
    const parsed = readJsonSafe(prefsPath);
    if (!parsed || parsed.schema_version !== 'evolve-link-prefs/1.0' || !Array.isArray(parsed.hosts))
        return null;
    const hosts = parsed.hosts.filter((item) => validHosts.includes(item));
    const mode = parsed.mode === 'dir' ? 'dir' : 'entries';
    const hostModes = {};
    if (parsed.host_modes && typeof parsed.host_modes === 'object') {
        for (const host of validHosts) {
            const value = parsed.host_modes[host];
            if (value === 'entries' || value === 'dir')
                hostModes[host] = value;
        }
    }
    const fallback = {};
    if (parsed.agent_fallback && typeof parsed.agent_fallback === 'object') {
        for (const host of validHosts) {
            const value = parsed.agent_fallback[host];
            if (value === 'skip' || value === 'hardlink')
                fallback[host] = value;
        }
    }
    return {
        schema_version: 'evolve-link-prefs/1.0',
        hosts: [...new Set(hosts)],
        mode,
        ...(Object.keys(hostModes).length ? { host_modes: hostModes } : {}),
        agent_fallback: fallback,
        updated_at: typeof parsed.updated_at === 'string' ? parsed.updated_at : new Date().toISOString(),
    };
}
export function writeRepoPrefs(gitCommonDir, prefs) {
    const prefsPath = join(gitCommonDir, prefsFileName);
    if (!prefs.hosts.length) {
        rmSync(prefsPath, { force: true, ...RM_RETRY_OPTIONS });
        return;
    }
    writeJsonAtomic(prefsPath, prefs);
}
export function readWorktreeState(gitDir) {
    const statePath = join(gitDir, worktreeStateFileName);
    const parsed = readJsonSafe(statePath);
    if (parsed?.schema_version === 'evolve-local-links/1.0') {
        const hardlinks = parsed.hardlinks && typeof parsed.hardlinks === 'object' ? { ...parsed.hardlinks } : {};
        const manifests = parsed.manifests && typeof parsed.manifests === 'object' ? { ...parsed.manifests } : {};
        return { schema_version: 'evolve-local-links/1.0', hardlinks, manifests };
    }
    return { schema_version: 'evolve-local-links/1.0', hardlinks: {}, manifests: {} };
}
export function readWorktreeStateFast(root) {
    const gitDir = resolveGitDirFast(root);
    if (!gitDir)
        return { schema_version: 'evolve-local-links/1.0', hardlinks: {}, manifests: {} };
    return readWorktreeState(gitDir);
}
export function writeWorktreeState(gitDir, state) {
    const statePath = join(gitDir, worktreeStateFileName);
    const hasHardlinks = Object.keys(state.hardlinks).length > 0;
    const hasManifests = Object.keys(state.manifests).length > 0;
    if (!hasHardlinks && !hasManifests) {
        rmSync(statePath, { force: true, ...RM_RETRY_OPTIONS });
        return;
    }
    writeJsonAtomic(statePath, hasManifests
        ? state
        : { schema_version: state.schema_version, hardlinks: state.hardlinks });
}
export function readManifestHashes(root) {
    return readJsonSafe(join(evolveDir(root), 'install-manifest.json'));
}
export function recordedManifestHash(manifest, containerAbs, kind, entryName) {
    if (!manifest?.targets)
        return undefined;
    const targetKey = normalizeExistingPathForCompare(containerAbs);
    for (const [recordedKey, record] of Object.entries(manifest.targets)) {
        if (kind === 'skills') {
            if (normalizeExistingPathForCompare(recordedKey) === targetKey) {
                return record?.skills?.[entryName]?.sha256;
            }
        }
        else {
            const expectedAgents = normalizeExistingPathForCompare(join(dirname(recordedKey), 'agents'));
            if (expectedAgents === targetKey) {
                const agentId = entryName.replace(/\.md$/i, '');
                return record?.agents?.[agentId]?.sha256;
            }
        }
    }
    return undefined;
}
export function listTrackedFilesUnder(root, relDir) {
    const raw = tryRunGit(root, ['ls-files', '--', relDir]);
    if (!raw)
        return new Set();
    return new Set(raw.split(/\r?\n/).map(line => toPosix(line.trim())).filter(Boolean));
}
export function listTrackedFilesUnderStrict(root, relDir) {
    const raw = runGit(root, ['ls-files', '--', relDir]);
    if (!raw)
        return new Set();
    return new Set(raw.split(/\r?\n/).map(line => toPosix(line.trim())).filter(Boolean));
}
export function isPathTracked(trackedFiles, relPath) {
    const norm = toPosix(relPath);
    if (trackedFiles.has(norm))
        return true;
    const prefix = `${norm}/`;
    for (const item of trackedFiles) {
        if (item.startsWith(prefix))
            return true;
    }
    return false;
}
export function listActiveWorktreeRoots(root) {
    const raw = tryRunGit(root, ['worktree', 'list', '--porcelain']);
    if (!raw)
        return [resolve(root)];
    const roots = [];
    for (const line of raw.split(/\r?\n/)) {
        if (line.startsWith('worktree ')) {
            const wt = resolve(line.slice('worktree '.length).trim());
            if (existsSync(wt))
                roots.push(wt);
        }
    }
    return roots.length ? roots : [resolve(root)];
}
export function readManagedExcludes(excludePath) {
    if (!existsSync(excludePath))
        return [];
    const text = readFileSync(excludePath, 'utf8');
    const start = text.indexOf(excludeStartMarker);
    if (start < 0)
        return [];
    const end = text.indexOf(excludeEndMarker, start + excludeStartMarker.length);
    if (end < 0)
        return [];
    return text
        .slice(start + excludeStartMarker.length, end)
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(Boolean);
}
export function writeManagedExcludes(excludePath, patterns) {
    const sorted = [...new Set(patterns.map(p => p.replace(/\/+$/, '')))].filter(Boolean).sort((a, b) => a.localeCompare(b, 'en'));
    const current = existsSync(excludePath) ? readFileSync(excludePath, 'utf8') : '';
    const eol = current.includes('\r\n') ? '\r\n' : '\n';
    const start = current.indexOf(excludeStartMarker);
    const end = start >= 0 ? current.indexOf(excludeEndMarker, start + excludeStartMarker.length) : -1;
    const block = sorted.length ? [excludeStartMarker, ...sorted, excludeEndMarker].join(eol) : '';
    let next;
    if (start >= 0 && end >= 0) {
        const before = current.slice(0, start).replace(/(?:\r?\n)+$/, '');
        const after = current.slice(end + excludeEndMarker.length).replace(/^(?:\r?\n)+/, '');
        const parts = [before, block, after].filter(Boolean);
        next = parts.length ? parts.join(eol + eol) + eol : '';
    }
    else if (block) {
        const trimmed = current.replace(/(?:\r?\n)+$/, '');
        next = trimmed ? `${trimmed}${eol}${eol}${block}${eol}` : `${block}${eol}`;
    }
    else {
        next = current;
    }
    if (next !== current) {
        mkdirSync(dirname(excludePath), { recursive: true });
        writeFileSync(excludePath, next, 'utf8');
    }
    return sorted;
}
