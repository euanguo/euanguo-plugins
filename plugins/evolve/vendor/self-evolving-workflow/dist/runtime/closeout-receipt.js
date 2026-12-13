import { InputError, stripBom } from '../common.js';
import { defaultMemoryDbPath, MemoryStore } from '../memory.js';
import { workflowHash } from '../workflow-skills.js';
import { evolveSessionReceipt, nextAction, sessionEvolveSignals, } from './session-queries.js';
export function boundedEvidence(content, max = 12_000) {
    return content.length <= max ? content : content.slice(0, max) + '\n[Evidence truncated; inspect the referenced sealed source.]';
}
/** Freeze only exact-session records; never infer links from topic similarity or global memory. */
function sessionMemoryEvidence(root, session) {
    const memory = new MemoryStore(defaultMemoryDbPath(root), { readOnly: true });
    try {
        const result = [];
        for (const type of ['correction', 'verified_fix', 'work_method', 'work_fact', 'error']) {
            for (const record of memory.list({ session: session.id, type, limit: 40 }).results) {
                if (!record.sourceMessageIds.length || Date.parse(record.updatedAt) > Date.parse(session.completed_at))
                    continue;
                result.push({
                    id: `memory:${record.id}@${record.version}`,
                    role: 'tool',
                    timestamp: record.updatedAt,
                    content: boundedEvidence(`Unverified episodic record (${record.type}); validate against its sources: ${record.sourceMessageIds.join(', ')}\n${record.content}`, 4000),
                });
            }
        }
        return result;
    }
    finally {
        memory.close();
    }
}
/** 在同一事务内冻结完成状态、密封产出与原生结案任务。 */
export function buildAndQueueSessionCloseout(db, root, session, project) {
    if (!session.steps.length || nextAction(session).action !== 'complete') {
        throw new InputError('Resolve pending workflow steps and decisions');
    }
    session.status = 'completed';
    session.completed_at = new Date().toISOString();
    // Respect an explicitly read-only retrospective in the frozen receipt, not just in agent prose.
    const excludedRunIds = new Set(session.runs
        .filter(run => run.skill.skill_id === 'ew-retrospective' && run.task.args.includes('--no-route'))
        .map(run => run.id));
    const readSealed = (artifact) => {
        const row = db.prepare('SELECT body FROM artifacts WHERE session = ? AND id = ?').get(session.id, artifact.id);
        if (!row?.body || !(row.body instanceof Uint8Array))
            return;
        const bytes = Buffer.from(row.body);
        if (workflowHash(bytes) !== artifact.sha256)
            throw new InputError('Sealed evidence hash mismatch: ' + artifact.id);
        return bytes;
    };
    for (const artifact of Object.values(session.artifacts)) {
        if (artifact.kind !== 'retrospective' || artifact.schema !== 'retrospective/1.0' || !/\.json$/i.test(artifact.path))
            continue;
        const bytes = readSealed(artifact);
        if (!bytes)
            continue;
        const retrospective = JSON.parse(stripBom(bytes.toString('utf8')));
        if (retrospective.routing_skipped === true)
            excludedRunIds.add(artifact.run_id);
    }
    const completion = evolveSessionReceipt({ ...session, revision: session.revision + 1 }, excludedRunIds);
    const timestamp = session.completed_at;
    // A standalone no-route retrospective produces a valid empty closeout receipt.
    const onlyExcludedRuns = session.runs.length > 0 && session.runs.every(run => excludedRunIds.has(run.id));
    const evidence = onlyExcludedRuns ? [] : [
        {
            id: 'session:objective',
            role: 'user',
            timestamp,
            content: boundedEvidence(JSON.stringify({
                objective: session.objective,
                definition_of_done: session.definition_of_done,
                boundary_contract: session.boundary_contract,
                goals: session.goals,
                amendments: session.amendments,
                decisions: session.steps.filter(step => step.decision).map(step => ({
                    id: step.id, decision: step.decision, confidence: step.confidence,
                })),
            })),
        },
        ...session.runs.filter(run => run.closeout_evidence && !excludedRunIds.has(run.id)).map(run => ({
            id: run.id + ':sealed-report',
            role: 'tool',
            timestamp: run.finished_at ?? timestamp,
            content: run.closeout_evidence,
        })),
        ...sessionMemoryEvidence(root, session),
    ];
    // Reuse sealed outputs, never read mutable worktree files during closeout.
    let remaining = 72_000;
    for (const artifact of Object.values(session.artifacts)) {
        if (remaining <= 0 || excludedRunIds.has(artifact.run_id) || artifact.wiki_priors ||
            !/\.(md|json|txt|ndjson)$/i.test(artifact.path)) {
            continue;
        }
        const bytes = readSealed(artifact);
        if (!bytes)
            continue;
        const content = boundedEvidence(bytes.toString('utf8'), Math.min(12_000, remaining));
        remaining -= content.length;
        evidence.push({
            id: artifact.id,
            role: 'tool',
            timestamp,
            content: `Sealed artifact ${artifact.path}; SHA ${artifact.sha256}\n${content}`,
        });
    }
    const requests = db.prepare('SELECT id, receipt FROM requests WHERE session = ? ORDER BY id').all(session.id);
    for (const request of onlyExcludedRuns ? [] : requests) {
        const record = JSON.parse(String(request.receipt));
        if (record.receipt?.action === 'run.decide' || record.receipt?.action === 'session.amend') {
            evidence.push({
                id: `decision:${request.id}`,
                role: 'tool',
                timestamp: record.receipt.recorded_at,
                content: boundedEvidence(JSON.stringify({
                    verdict: record.verdict,
                    summary: record.summary,
                    reason: record.receipt.reason,
                    evidence: record.receipt.evidence,
                }), 4000),
            });
        }
    }
    completion.messages.push(...evidence);
    db.prepare(`INSERT INTO native_closeouts (receipt_id, session_id, project, receipt, state, updated_at)
    VALUES (?, ?, ?, ?, 'pending', ?)`).run(completion.id, session.id, project, JSON.stringify(completion), timestamp);
    const evolveSignals = sessionEvolveSignals(session);
    const closeoutCommand = `evolve kb harvest session ${session.id} --project ${JSON.stringify(project)}`;
    const reviewCommand = `evolve session review ${session.id}`;
    return {
        status: session.status,
        completed_at: session.completed_at,
        completion_id: completion.id,
        closeout_state: 'pending',
        closeout_project: project,
        closeout_command: closeoutCommand,
        evolve_reminder: evolveSignals.length > 0,
        ...(evolveSignals.length > 0 ? { evolve_signals: evolveSignals, review_command: reviewCommand } : {}),
        recommended_actions: [
            `evolve kb closeouts ${session.id}`,
            ...(evolveSignals.length > 0 ? [reviewCommand] : []),
        ],
    };
}
