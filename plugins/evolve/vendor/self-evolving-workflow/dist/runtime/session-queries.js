import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { InputError, LEGACY_AGENT_MEMORY_DIR, openDb, requireText, resolveEvolveStorage, stripBom, } from '../common.js';
import { workflowHash, workflowHeader, workflowMeta, workflowPath, workflowRecord, } from '../workflow-skills.js';
export const MAX_ARTIFACT_BYTES = 5 * 1024 * 1024;
export function workflowId(value, label) {
    const id = requireText(value, label);
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(id) ||
        /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9]|constructor|prototype)$/i.test(id)) {
        throw new InputError('Invalid ' + label + ': ' + id);
    }
    return id;
}
export function changed(id, expected, actual) {
    if (expected !== undefined && expected !== actual) {
        throw new InputError('REVISION_CONFLICT ' + id + ': expected ' + expected + ', current ' + actual);
    }
}
export function findRun(session, runId) {
    const run = session.runs.find(item => item.id === runId);
    if (!run)
        throw new InputError('Run not found: ' + runId);
    return run;
}
/** 生成 Session 内递增的 Run 编号（run-001 起），兼容历史 run-<uuid> 记录与已有目录。 */
export function nextRunId(session, dirExists) {
    let max = 0;
    for (const run of session.runs) {
        const match = /^run-(\d+)$/.exec(run.id);
        if (match) {
            const n = Number(match[1]);
            if (Number.isSafeInteger(n) && n > max)
                max = n;
        }
    }
    let next = max + 1;
    let candidate = `run-${String(next).padStart(3, '0')}`;
    while (session.runs.some(run => run.id === candidate) || dirExists(candidate)) {
        next++;
        candidate = `run-${String(next).padStart(3, '0')}`;
    }
    return candidate;
}
export function findStep(session, id) {
    const step = session.steps.find(item => item.id === id);
    if (!step)
        throw new InputError('Step not found: ' + id);
    return step;
}
export function isDecisionOnlyStep(step) {
    return step.kind === 'decision' || (!step.command && Boolean(step.decision_ref));
}
export function activeDecision(session) {
    const gated = session.steps.find(step => step.status === 'completed' && step.decision_ref &&
        (step.decision === undefined || step.decision === 'escalate'));
    if (gated)
        return gated;
    const firstPending = session.steps.find(step => step.status === 'pending');
    return firstPending && isDecisionOnlyStep(firstPending) ? firstPending : undefined;
}
export function nextAction(session) {
    const authority = session.policy?.auto_mode ? 'automatic' : 'manual';
    const active = session.runs.find(run => run.status === 'running' || run.status === 'blocked');
    const decision = activeDecision(session);
    if (session.status === 'completed')
        return { action: 'end', authority };
    if (active)
        return { action: active.status === 'running' ? 'execute' : 'recover', run_id: active.id, authority };
    if (decision)
        return { action: 'decide', decision_ref: decision.decision_ref, authority };
    if (session.steps.some(step => step.status === 'pending'))
        return { action: 'next', authority };
    return { action: 'complete', authority };
}
export function safeFile(root, path) {
    let file = root;
    for (const part of workflowPath(path).split('/')) {
        file = join(file, part);
        const info = lstatSync(file, { throwIfNoEntry: false });
        if (!info)
            return;
        if (info.isSymbolicLink())
            throw new InputError('Workflow files must be regular entries: ' + path);
    }
    const info = lstatSync(file);
    if (!info.isFile() || info.size > MAX_ARTIFACT_BYTES)
        throw new InputError('Expected a regular file at most 5 MiB: ' + path);
    const bytes = readFileSync(file);
    if (bytes.length > MAX_ARTIFACT_BYTES)
        throw new InputError('Workflow file exceeds 5 MiB: ' + path);
    return bytes;
}
export function hasFiles(dir) {
    const rootInfo = lstatSync(dir, { throwIfNoEntry: false });
    if (!rootInfo || !rootInfo.isDirectory())
        return Boolean(rootInfo);
    for (const name of readdirSync(dir)) {
        const child = join(dir, name);
        const info = lstatSync(child, { throwIfNoEntry: false });
        if (!info)
            continue;
        if (info.isSymbolicLink() || !info.isDirectory())
            return true;
        if (hasFiles(child))
            return true;
    }
    return false;
}
export function expandSlot(directory, slot) {
    if (!slot.includes('{'))
        return [slot];
    const parent = slot.slice(0, slot.lastIndexOf('/'));
    const dir = join(directory, workflowPath(parent));
    const info = lstatSync(dir, { throwIfNoEntry: false });
    if (!info)
        return [];
    if (!info.isDirectory())
        throw new InputError('Invalid output directory: ' + parent);
    const pattern = slot.slice(parent.length + 1).split(/(\{[a-zA-Z_]+\})/).map(part => part.startsWith('{') ? '[A-Za-z0-9_-]+' : part.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&')).join('');
    return readdirSync(dir).filter(path => new RegExp('^' + pattern + '$').test(path)).map(path => parent + '/' + path);
}
export function artifactMetadata(path, bytes) {
    const text = stripBom(bytes.toString('utf8'));
    if (path.endsWith('.json') || path.endsWith('.ndjson')) {
        const records = path.endsWith('.ndjson') ? text.trim().split(/\r?\n/).map(line => JSON.parse(line)) : [JSON.parse(text)];
        return workflowMeta(workflowRecord(records[0], 'artifact body')._meta);
    }
    return workflowMeta(workflowHeader(text));
}
export function workflowDbPath(root) {
    return resolveEvolveStorage(root, ['workflow.db'], join(resolve(root), LEGACY_AGENT_MEMORY_DIR, 'workflow.db'));
}
export function readEvolveSessions(root, id) {
    const path = workflowDbPath(root);
    if (!existsSync(path))
        return [];
    const db = openDb(path, true);
    try {
        const rows = id ? db.prepare('SELECT body FROM sessions WHERE id = ?').all(id)
            : db.prepare('SELECT body FROM sessions ORDER BY id').all();
        return rows.map(row => JSON.parse(String(row.body)));
    }
    finally {
        db.close();
    }
}
export function listEvolveSessionSummaries(db, filter) {
    const query = filter?.query?.trim().toLowerCase();
    const sql = filter?.status
        ? "SELECT body FROM sessions WHERE json_extract(body, '$.status') = ? ORDER BY id"
        : 'SELECT body FROM sessions ORDER BY id';
    const rows = (filter?.status ? db.prepare(sql).all(filter.status) : db.prepare(sql).all());
    return rows.map(row => {
        const session = JSON.parse(String(row.body));
        return {
            id: session.id,
            objective: session.objective,
            status: session.status,
            orchestration_revision: session.revision,
            steps: session.steps,
            ...(session.goals ? { goals: session.goals } : {}),
            ...(session.policy ? { policy: session.policy } : {}),
            continuation: nextAction(session),
        };
    }).filter(item => !query || item.id.toLowerCase().includes(query) || item.objective.toLowerCase().includes(query));
}
/** Run 结局：被重试、失败、阻塞、取消或带顾虑完成均视为非干净结局。 */
export function runOutcome(session, run) {
    if (run.status === 'failed' || run.status === 'blocked' || run.status === 'cancelled' ||
        run.verdict === 'done_with_concerns' || session.runs.some(other => other.retry_of_run_id === run.id)) {
        return 'non_clean';
    }
    return run.status === 'sealed' ? 'clean' : 'pending';
}
/** Session 完成后提示自进化的信号，供完成回执与提醒共用。 */
export function sessionEvolveSignals(session) {
    const signals = [];
    if (session.runs.some(run => Boolean(run.retry_of_run_id)))
        signals.push('run_retry');
    if (session.runs.some(run => run.status === 'failed' || run.status === 'blocked' || run.status === 'cancelled')) {
        signals.push('non_clean_run');
    }
    if (session.runs.some(run => run.verdict === 'done_with_concerns'))
        signals.push('done_with_concerns');
    if (session.runs.length > 0 && session.runs.every(run => !run.knowledge_reads?.reads.length && !run.knowledge_reads?.searches.length)) {
        signals.push('empty_knowledge_reads');
    }
    return signals;
}
export function evolveSessionReceipt(session, excludedRunIds = new Set()) {
    if (session.status !== 'completed' || !session.completed_at) {
        throw new InputError('Complete the Evolve Session before harvesting its evidence');
    }
    return {
        schema_version: 'evolve-session-completion/1.0',
        id: workflowHash(JSON.stringify([session.id, session.created_at, session.completed_at, session.revision])).slice(7),
        session_id: session.id,
        recorded_at: session.completed_at,
        messages: session.runs.filter(run => !excludedRunIds.has(run.id)).flatMap(run => {
            const timestamp = run.finished_at ?? session.completed_at;
            return [
                {
                    id: run.id + ':outcome',
                    role: 'tool',
                    timestamp,
                    content: [run.task.command + ' ' + run.status, run.summary, run.retry_of_run_id && 'retries ' + run.retry_of_run_id]
                        .filter(Boolean).join('. '),
                },
                ...(run.knowledge_reads ? [{
                        id: run.id + ':knowledge-reads',
                        role: 'tool',
                        timestamp,
                        content: JSON.stringify(run.knowledge_reads),
                    }] : []),
            ];
        }),
    };
}
export function ensureNativeCloseouts(db) {
    db.exec(`CREATE TABLE IF NOT EXISTS native_closeouts (
    receipt_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, project TEXT NOT NULL,
    receipt TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('pending','running','failed','done')),
    attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT, updated_at TEXT NOT NULL,
    FOREIGN KEY(session_id) REFERENCES sessions(id)
  ) STRICT;`);
}
export function readNativeCloseoutJobs(root, session) {
    const path = workflowDbPath(root);
    if (!existsSync(path))
        return [];
    const db = openDb(path, true);
    try {
        if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'native_closeouts'").get())
            return [];
        const rows = session === undefined
            ? db.prepare('SELECT * FROM native_closeouts ORDER BY updated_at, receipt_id').all()
            : db.prepare('SELECT * FROM native_closeouts WHERE session_id = ? ORDER BY updated_at, receipt_id').all(session);
        return rows.map(row => ({ ...row, receipt: JSON.parse(String(row.receipt)) }));
    }
    finally {
        db.close();
    }
}
/** The completion receipt is immutable; only the processing state changes. */
export function updateNativeCloseoutJob(root, receiptId, state, error) {
    const db = openDb(workflowDbPath(root));
    try {
        db.prepare(`UPDATE native_closeouts SET state = ?, last_error = ?, updated_at = ?,
      attempts = attempts + ? WHERE receipt_id = ? AND state != 'done'`)
            .run(state, error ?? null, new Date().toISOString(), state === 'running' ? 1 : 0, receiptId);
    }
    finally {
        db.close();
    }
}
export function nativeCloseoutProject(root) {
    return basename(resolve(root));
}
