import { evolvePath, InputError } from './common.js';
import { harvestCompletion, readHarvest } from './closeout.js';
import { tryMemoryFileLock, releaseMemoryFileLock } from './memory-file-lock.js';
import { readNativeCloseoutJobs, updateNativeCloseoutJob } from './runtime/session-queries.js';
import { Wiki } from './wiki.js';
const MAX_AUTO_CLOSEOUT_ATTEMPTS = 5;
const VALID_CLOSEOUT_STATE_FILTERS = new Set(['pending', 'running', 'failed', 'done', 'open', 'all']);
export function normalizeCloseoutStateFilter(raw) {
    if (!raw)
        return undefined;
    const v = raw.trim().toLowerCase();
    if (!VALID_CLOSEOUT_STATE_FILTERS.has(v)) {
        throw new InputError(`Invalid closeout state filter: ${raw} (expected open, pending, running, failed, done or all)`);
    }
    return v;
}
export function matchesCloseoutStateFilter(job, stateFilter) {
    if (!stateFilter || stateFilter === 'all')
        return true;
    if (stateFilter === 'open')
        return job.state !== 'done';
    return job.state === stateFilter;
}
export function nativeCloseoutStatus(root, stateFilter) {
    return readNativeCloseoutJobs(root)
        .filter(job => matchesCloseoutStateFilter(job, stateFilter))
        .map(({ receipt, ...job }) => ({
        ...job, evidence_count: receipt.messages.length,
    }));
}
export function hasPendingNativeCloseouts(root) {
    return readNativeCloseoutJobs(root).some(job => (job.state === 'pending' || job.state === 'running') && job.attempts < MAX_AUTO_CLOSEOUT_ATTEMPTS);
}
/** Same receipt and same destination for every retry. The worker never approves a Wiki/Skill change. */
async function processJob(root, wiki, job, model, options) {
    if (job.state === 'done')
        return { ...readHarvest(wiki, job.project, job.receipt_id), replayed: true, session_id: job.session_id, receipt_id: job.receipt_id };
    updateNativeCloseoutJob(root, job.receipt_id, 'running');
    try {
        const result = await harvestCompletion(wiki, job.project, job.receipt, model, undefined, options);
        updateNativeCloseoutJob(root, job.receipt_id, 'done');
        return result;
    }
    catch (error) {
        updateNativeCloseoutJob(root, job.receipt_id, 'failed', error instanceof Error ? error.message : String(error));
        throw error;
    }
}
export async function processNativeCloseout(root, session, model, options) {
    const lock = tryMemoryFileLock(evolvePath(root, 'closeout-worker.lock'));
    if (!lock)
        throw new InputError('Knowledge closeout is processing; inspect evolve kb closeouts and retry.');
    try {
        const [job] = readNativeCloseoutJobs(root, session);
        if (!job)
            throw new InputError('No frozen Session closeout receipt: ' + session);
        return await processJob(root, new Wiki(root), job, model, options);
    }
    finally {
        releaseMemoryFileLock(lock);
    }
}
export async function drainNativeCloseouts(root, model, retryFailed = false, options) {
    const eligible = (job) => retryFailed
        ? job.state === 'pending' || job.state === 'running' || job.state === 'failed'
        : (job.state === 'pending' || job.state === 'running') && job.attempts < MAX_AUTO_CLOSEOUT_ATTEMPTS;
    const results = [];
    const errors = [];
    if (!readNativeCloseoutJobs(root).some(eligible))
        return { results, errors, already_running: false };
    const lock = tryMemoryFileLock(evolvePath(root, 'closeout-worker.lock'));
    if (!lock)
        return { results, errors, already_running: true };
    try {
        const wiki = new Wiki(root);
        const seen = new Set();
        while (true) {
            const jobs = readNativeCloseoutJobs(root).filter(job => eligible(job) && !seen.has(job.receipt_id));
            if (!jobs.length)
                break;
            for (let index = 0; index < jobs.length; index++) {
                const job = jobs[index];
                seen.add(job.receipt_id);
                const startedAt = Date.now();
                options?.onProgress?.({
                    phase: 'session',
                    session: job.session_id,
                    index: index + 1,
                    total: jobs.length,
                    status: 'start',
                });
                try {
                    const result = await processJob(root, wiki, job, model, options);
                    options?.onProgress?.({
                        phase: 'session',
                        session: job.session_id,
                        index: index + 1,
                        total: jobs.length,
                        status: 'done',
                        candidates: result.candidates.length,
                        replayed: result.replayed,
                        durationMs: Date.now() - startedAt,
                    });
                    results.push({ session_id: job.session_id, receipt_id: job.receipt_id, candidates: result.candidates.length, replayed: result.replayed });
                }
                catch (error) {
                    const message = error instanceof Error ? error.message : String(error);
                    options?.onProgress?.({
                        phase: 'session',
                        session: job.session_id,
                        index: index + 1,
                        total: jobs.length,
                        status: 'error',
                        durationMs: Date.now() - startedAt,
                        error: message,
                    });
                    errors.push({ session_id: job.session_id, receipt_id: job.receipt_id, error: message });
                }
            }
        }
    }
    finally {
        releaseMemoryFileLock(lock);
    }
    return { results, errors, already_running: false };
}
