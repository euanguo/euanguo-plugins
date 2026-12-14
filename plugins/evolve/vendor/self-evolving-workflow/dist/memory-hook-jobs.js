import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, readFileSync, readdirSync, realpathSync, statSync, } from 'node:fs';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { evolvePath, InputError, writeJsonAtomic } from './common.js';
import { releaseMemoryFileLock, tryMemoryFileLock } from './memory-file-lock.js';
function errorCode(error) {
    return error && typeof error === 'object' && 'code' in error ? String(error.code) : undefined;
}
/** 单个完整 JSON 对象足够确认输入边界，不等待宿主关闭管道。 */
export function readMemoryHookInput(input = process.stdin, options = {}) {
    const { timeoutMs = 5_000, maxBytes = 4 * 1024 * 1024 } = options;
    return new Promise((accept, reject) => {
        const decoder = new StringDecoder('utf8');
        let text = '';
        let size = 0;
        const cleanup = () => {
            clearTimeout(timer);
            input.removeListener('data', onData);
            input.removeListener('end', onEnd);
            input.removeListener('error', onError);
            input.pause();
            // 每次 hook 仅消费一个事件；关闭本进程读端，释放宿主仍开启的管道句柄。
            input.destroy();
        };
        const fail = (error) => { cleanup(); reject(error); };
        const parse = (ended) => {
            let value;
            try {
                value = JSON.parse(text.replace(/^\uFEFF/, ''));
            }
            catch (error) {
                if (!(error instanceof SyntaxError)) {
                    fail(error instanceof Error ? error : new Error(String(error)));
                    return;
                }
                if (ended)
                    fail(new InputError('Hook stdin must contain one complete JSON object'));
                return;
            }
            if (!value || typeof value !== 'object' || Array.isArray(value)) {
                fail(new InputError('Hook stdin must contain a JSON object'));
                return;
            }
            cleanup();
            accept(value);
        };
        const onData = (chunk) => {
            const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
            size += bytes.length;
            if (size > maxBytes) {
                fail(new InputError(`Hook input exceeds ${maxBytes} bytes`));
                return;
            }
            text += decoder.write(bytes);
            parse(false);
        };
        const onEnd = () => { text += decoder.end(); parse(true); };
        const onError = (error) => fail(error);
        const timer = setTimeout(() => fail(new InputError(`Hook input did not contain complete JSON within ${timeoutMs} ms`)), timeoutMs);
        input.on('data', onData);
        input.once('end', onEnd);
        input.once('error', onError);
        input.resume();
    });
}
export function memoryHookJobsPath(root) {
    return evolvePath(root, 'hook-jobs');
}
function readText(path) {
    try {
        return readFileSync(path, 'utf8');
    }
    catch (error) {
        if (errorCode(error) === 'ENOENT')
            return;
        throw error;
    }
}
function readJob(path) {
    const text = readText(path);
    if (text === undefined)
        return;
    let job;
    try {
        job = JSON.parse(text);
    }
    catch (error) {
        throw new InputError(`Invalid hook job ${path}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (job?.schema_version !== 'memory-hook-job/1.0' || !/^[a-f0-9]{64}$/.test(job.id) ||
        !['pending', 'running', 'done', 'failed', 'dismissed'].includes(job.state) ||
        !['codex', 'claude', 'agy'].includes(job.host) || typeof job.session !== 'string' ||
        !Number.isSafeInteger(job.generation) || job.generation < 1) {
        throw new InputError(`Invalid hook job metadata: ${path}`);
    }
    return job;
}
export function readMemoryHookJobs(root) {
    const directory = memoryHookJobsPath(root);
    let names;
    try {
        names = readdirSync(directory);
    }
    catch (error) {
        if (errorCode(error) === 'ENOENT')
            return [];
        throw error;
    }
    return names.filter(name => /^[a-f0-9]{64}\.json$/.test(name)).flatMap(name => {
        try {
            const job = readJob(join(directory, name));
            return job ? [job] : [];
        }
        catch (error) {
            console.warn(`[memory-hook-jobs] Skipping corrupt hook job (${name}): ${error instanceof Error ? error.message : String(error)}`);
            return [];
        }
    }).sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
}
export function hasPendingMemoryHookJobs(root) {
    return readMemoryHookJobs(root).some(job => job.state === 'pending' || job.state === 'running');
}
function writeJob(root, job) {
    const directory = memoryHookJobsPath(root);
    mkdirSync(directory, { recursive: true });
    writeJsonAtomic(join(directory, `${job.id}.json`), job);
}
async function withJobLock(root, id, action) {
    const path = join(memoryHookJobsPath(root), `${id}.lock`);
    const deadline = Date.now() + 2_000;
    let lock;
    while (!(lock = tryMemoryFileLock(path))) {
        if (Date.now() >= deadline)
            throw new InputError(`Hook job is busy: ${id}`);
        await delay(10);
    }
    try {
        return action();
    }
    finally {
        releaseMemoryFileLock(lock);
    }
}
export async function enqueueMemoryHook(root, host, event, target, storage = {}) {
    root = realpathSync(root);
    const id = createHash('sha256').update(JSON.stringify([root, host, target.session])).digest('hex');
    const info = statSync(target.path, { throwIfNoEntry: false });
    const fingerprint = createHash('sha256').update(JSON.stringify({
        event, path: target.path, size: info?.size, mtime: info?.mtimeMs, ...storage,
    })).digest('hex');
    return withJobLock(root, id, () => {
        let previous;
        try {
            previous = readJob(join(memoryHookJobsPath(root), `${id}.json`));
        }
        catch (error) {
            console.warn(`[memory-hook-jobs] Replacing unreadable hook job (${id}): ${error instanceof Error ? error.message : String(error)}`);
        }
        if (previous?.fingerprint === fingerprint && previous.state !== 'failed')
            return { job: previous, queued: false };
        const now = new Date().toISOString();
        const job = {
            schema_version: 'memory-hook-job/1.0', id, root, host, session: target.session,
            transcript_path: target.path, event, fingerprint, generation: (previous?.generation ?? 0) + 1,
            state: 'pending', attempts: previous?.attempts ?? 0,
            created_at: previous?.created_at ?? now, updated_at: now, ...storage,
        };
        writeJob(root, job);
        return { job, queued: true };
    });
}
export async function retryMemoryHookJobs(root, id) {
    if (id !== undefined && !/^[a-f0-9]{64}$/.test(id))
        throw new InputError('Expected an exact hook job ID');
    const jobs = readMemoryHookJobs(root).filter(job => job.state === 'failed' && (id === undefined || job.id === id));
    let retried = 0;
    for (const job of jobs)
        await withJobLock(root, job.id, () => {
            const current = readJob(join(memoryHookJobsPath(root), `${job.id}.json`));
            if (current?.state !== 'failed')
                return;
            writeJob(root, { ...current, state: 'pending', generation: current.generation + 1, updated_at: new Date().toISOString() });
            retried++;
        });
    return retried;
}
export async function dismissMemoryHookJobs(root, id) {
    if (id !== undefined && !/^[a-f0-9]{64}$/.test(id))
        throw new InputError('Expected an exact hook job ID');
    const jobs = readMemoryHookJobs(root).filter(job => (job.state === 'pending' || job.state === 'running' || job.state === 'failed') && (id === undefined || job.id === id));
    let dismissed = 0;
    for (const job of jobs)
        await withJobLock(root, job.id, () => {
            const current = readJob(join(memoryHookJobsPath(root), `${job.id}.json`));
            if (!current || (current.state !== 'pending' && current.state !== 'running' && current.state !== 'failed'))
                return;
            const now = new Date().toISOString();
            writeJob(root, { ...current, state: 'dismissed', dismissed_at: now, generation: current.generation + 1, updated_at: now });
            dismissed++;
        });
    return dismissed;
}
export async function restoreMemoryHookJobs(root, id) {
    if (id !== undefined && !/^[a-f0-9]{64}$/.test(id))
        throw new InputError('Expected an exact hook job ID');
    const jobs = readMemoryHookJobs(root).filter(job => job.state === 'dismissed' && (id === undefined || job.id === id));
    let restored = 0;
    for (const job of jobs)
        await withJobLock(root, job.id, () => {
            const current = readJob(join(memoryHookJobsPath(root), `${job.id}.json`));
            if (current?.state !== 'dismissed')
                return;
            const { last_error: _omitErr, dismissed_at: _dismissedAt, ...rest } = current;
            writeJob(root, { ...rest, state: 'pending', generation: current.generation + 1, updated_at: new Date().toISOString() });
            restored++;
        });
    return restored;
}
export async function startMemoryHookWorker(root, hasCloseouts = false) {
    if (!hasPendingMemoryHookJobs(root) && !hasCloseouts)
        return { started: false };
    const child = spawn(process.execPath, [fileURLToPath(new URL('./workflow-cli.js', import.meta.url)),
        'kb', 'hook-worker', '--root', realpathSync(root)], {
        cwd: root, detached: true, windowsHide: true, stdio: 'ignore',
    });
    await once(child, 'spawn');
    child.unref();
    return { started: true, pid: child.pid };
}
export async function drainMemoryHookJobs(root, processJob) {
    root = realpathSync(root);
    let processed = 0;
    let failed = 0;
    const lockPath = join(memoryHookJobsPath(root), 'worker.lock');
    do {
        const lock = tryMemoryFileLock(lockPath);
        if (!lock)
            return { processed, failed, already_running: true };
        try {
            let pending = readMemoryHookJobs(root).filter(job => job.state === 'pending' || job.state === 'running');
            while (pending.length) {
                for (const entry of pending) {
                    const job = await withJobLock(root, entry.id, () => {
                        const current = readJob(join(memoryHookJobsPath(root), `${entry.id}.json`));
                        if (!current || (current.state !== 'pending' && current.state !== 'running'))
                            return;
                        const next = { ...current, state: 'running', attempts: current.attempts + 1, updated_at: new Date().toISOString() };
                        writeJob(root, next);
                        return next;
                    });
                    if (!job)
                        continue;
                    let lastError;
                    try {
                        await processJob(job);
                        processed++;
                    }
                    catch (error) {
                        lastError = error instanceof Error ? error.message : String(error);
                        failed++;
                    }
                    await withJobLock(root, job.id, () => {
                        const current = readJob(join(memoryHookJobsPath(root), `${job.id}.json`));
                        if (!current || current.generation !== job.generation)
                            return;
                        const { last_error: previousError, dismissed_at: _dismissedAt, ...rest } = current;
                        writeJob(root, { ...rest, state: lastError === undefined ? 'done' : 'failed',
                            ...(lastError === undefined ? {} : { last_error: lastError }), updated_at: new Date().toISOString() });
                    });
                }
                pending = readMemoryHookJobs(root).filter(job => job.state === 'pending' || job.state === 'running');
            }
        }
        finally {
            releaseMemoryFileLock(lock);
        }
        // 新事件可能在最后一次扫描与释放锁之间到达，释放后必须再检查一次。
    } while (hasPendingMemoryHookJobs(root));
    return { processed, failed, already_running: false };
}
