import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { buildCloseoutHarvestPrompt, buildWikiBatchRelationPrompt, buildWikiRelationPrompt } from './agent-memory-prompts.js';
import { evolveDir, InputError, NotFoundError, openDb, requireText, transaction } from './common.js';
import { upsertConflict } from './knowledge-telemetry.js';
import { memoryModelSettings } from './memory-config.js';
import { extractMemoryInputs, validateConversationMessages } from './memory.js';
import { chatWithFormatRetry, extractJsonArrayDetailed } from './upstream/llm.js';
import { readWikiPages } from './wiki.js';
import { findHeuristicConflicts } from './knowledge-conflict.js';
import { parseFrontmatter, readSources } from './upstream/frontmatter.js';
import { unionSources } from './upstream/merge.js';
import { readCompletionTranscriptRefs, readTranscriptSnapshots } from './transcript-evidence.js';
import { applyWikiChange, closeoutDbPath, proposeWikiChange } from './wiki-change.js';
import { formatKnowledgeReadsMessage, validateKnowledgeReads } from './knowledge-reads.js';
export function formatHarvestProgress(event) {
    const sec = event.durationMs === undefined ? '' : `${(event.durationMs / 1000).toFixed(1)}s`;
    if (event.phase === 'extract') {
        return event.status === 'start'
            ? `[harvest] ${event.session} extract ${event.batch}/${event.totalBatches} start (${event.messages} msgs, ${event.promptChars} chars)`
            : `[harvest] ${event.session} extract ${event.batch}/${event.totalBatches} done (${event.extracted ?? 0} items, ${sec})`;
    }
    if (event.phase === 'compare') {
        const scope = event.batchSize !== undefined
            ? `compare-batch ${event.index}/${event.total}`
            : `compare ${event.index}/${event.total}`;
        const detail = event.batchSize !== undefined
            ? `${event.batchSize} candidates${event.entriesCount !== undefined ? `, ${event.entriesCount} entries` : ''}`
            : '';
        if (event.status === 'start') {
            return detail ? `[harvest] ${event.session} ${scope} start (${detail})` : `[harvest] ${event.session} ${scope} start`;
        }
        return detail ? `[harvest] ${event.session} ${scope} done (${detail}, ${sec})` : `[harvest] ${event.session} ${scope} done (${sec})`;
    }
    if (event.status === 'start') {
        return `[harvest] session ${event.index}/${event.total} ${event.session} start`;
    }
    if (event.status === 'error') {
        return `[harvest] session ${event.index}/${event.total} ${event.session} error (${sec}): ${event.error ?? 'failed'}`;
    }
    const suffix = event.replayed ? 'replayed' : `${event.candidates ?? 0} candidates`;
    return `[harvest] session ${event.index}/${event.total} ${event.session} done (${suffix}, ${sec})`;
}
const terminalStatuses = new Set(['succeeded', 'failed', 'cancelled']);
const maintenanceSkills = new Set(['ew-knowledge', 'workflow-closeout', 'workflow-evolve']);
export const CANDIDATE_ROUTES = ['wiki', 'skill-addition', 'skill-design', 'deterministic-check', 'dismissed'];
export const CANDIDATE_ROUTE_STATUSES = ['routed', 'applied', 'rolled_back', 'dismissed'];
const CANDIDATE_ROUTE_SET = new Set(CANDIDATE_ROUTES);
const CANDIDATE_ROUTE_STATUS_SET = new Set(CANDIDATE_ROUTE_STATUSES);
const CANDIDATE_HASH_RE = /^[a-f0-9]{64}$/;
export function parseCandidateRoute(value) {
    if (typeof value !== 'string' || !CANDIDATE_ROUTE_SET.has(value)) {
        throw new InputError(`Invalid candidate route (expected ${CANDIDATE_ROUTES.join(', ')})`);
    }
    return value;
}
export function parseCandidateRouteStatus(value) {
    if (typeof value !== 'string' || !CANDIDATE_ROUTE_STATUS_SET.has(value)) {
        throw new InputError(`Invalid candidate route status (expected ${CANDIDATE_ROUTE_STATUSES.join(', ')})`);
    }
    return value;
}
function normalizeOptionalReason(value) {
    if (value === undefined || value === null)
        return undefined;
    if (typeof value !== 'string')
        throw new InputError('Candidate reason must be a string');
    const trimmed = value.trim();
    return trimmed ? trimmed : undefined;
}
const DEFAULT_COMPARE_BATCH_SIZE = 6;
const DEFAULT_COMPARE_MAX_CHARS = 12_000;
const DEFAULT_COMPARE_CONCURRENCY = 2;
function mergeRelatedEntries(llmRelated, heuristic) {
    const merged = [...llmRelated];
    for (const item of heuristic) {
        if (!merged.some(existing => existing.id === item.id)) {
            merged.push(item);
        }
    }
    return merged.length ? merged : undefined;
}
async function compareSingleWithMatches(content, matches, model) {
    const related = [];
    if (!matches.length)
        return related;
    const promptSpec = buildWikiRelationPrompt();
    const parsed = await chatWithFormatRetry(model(), {
        system: promptSpec.system,
        prompt: JSON.stringify({ content, entries: matches.map(entry => ({
                id: entry.id, body: entry.body, scope: entry.entry?.scope,
            })) }),
        label: promptSpec.label,
    }, raw => {
        const extracted = extractJsonArrayDetailed(raw, ['relations', 'items', 'results', 'data']);
        if (!extracted.items) {
            if (extracted.errorKind === 'syntax') {
                throw new InputError(`Wiki comparison response has JSON syntax error (${extracted.syntaxError ?? 'invalid JSON'}); expected a JSON array`);
            }
            throw new InputError('Wiki comparison did not return a JSON array');
        }
        return extracted.items;
    }, 'Return ONLY a JSON array of {"id":"supplied entry ID","relation":"conflict|overlap"} or [].');
    const known = new Map(matches.map(entry => [entry.id, entry]));
    for (const value of parsed) {
        if (!value || typeof value !== 'object' || Array.isArray(value))
            continue;
        const { id, relation } = value;
        if (typeof id !== 'string' || (relation !== 'conflict' && relation !== 'overlap'))
            continue;
        const entry = known.get(id);
        if (entry && !related.some(item => item.id === id))
            related.push({ id, relation, sources: entry.sources });
    }
    return related;
}
function packCompareBatches(checks, maxBatchSize, maxChars) {
    const batches = [];
    let currentItems = [];
    let currentEntries = new Map();
    let currentChars = 0;
    for (const check of checks) {
        const newEntries = check.matches.filter(entry => !currentEntries.has(entry.id));
        const deltaChars = check.content.length + 40 + newEntries.reduce((sum, entry) => sum + entry.body.length + 80, 0);
        if (currentItems.length > 0 && (currentItems.length >= maxBatchSize || currentChars + deltaChars > maxChars)) {
            batches.push({ items: currentItems, entries: [...currentEntries.values()] });
            currentItems = [];
            currentEntries = new Map();
            currentChars = 0;
        }
        currentItems.push(check);
        for (const entry of check.matches) {
            if (!currentEntries.has(entry.id)) {
                currentEntries.set(entry.id, entry);
                currentChars += entry.body.length + 80;
            }
        }
        currentChars += check.content.length + 40;
    }
    if (currentItems.length) {
        batches.push({ items: currentItems, entries: [...currentEntries.values()] });
    }
    return batches;
}
async function runWithConcurrency(items, limit, worker) {
    const concurrency = Math.max(1, Math.min(limit, items.length || 1));
    let cursor = 0;
    let hasError = false;
    let firstError;
    await Promise.all(Array.from({ length: concurrency }, async () => {
        while (!hasError) {
            const index = cursor++;
            if (index >= items.length)
                return;
            try {
                await worker(items[index], index);
            }
            catch (error) {
                if (!hasError) {
                    hasError = true;
                    firstError = error;
                }
                return;
            }
        }
    }));
    if (hasError)
        throw firstError;
}
async function compareBatchWithFallback(batch, model) {
    const byProposal = new Map();
    for (const item of batch.items)
        byProposal.set(item.proposalIndex, []);
    if (batch.items.length === 1) {
        const single = batch.items[0];
        byProposal.set(single.proposalIndex, await compareSingleWithMatches(single.content, single.matches, model));
        return byProposal;
    }
    const cidToItem = new Map();
    const cidAllowedEntries = new Map();
    const candidatesPayload = batch.items.map((item, idx) => {
        const cid = `c${idx + 1}`;
        cidToItem.set(cid, item);
        cidAllowedEntries.set(cid, new Map(item.matches.map(entry => [entry.id, entry])));
        return { cid, content: item.content };
    });
    const promptSpec = buildWikiBatchRelationPrompt();
    try {
        const parsed = await chatWithFormatRetry(model(), {
            system: promptSpec.system,
            prompt: JSON.stringify({
                candidates: candidatesPayload,
                entries: batch.entries.map(entry => ({
                    id: entry.id, body: entry.body, scope: entry.entry?.scope,
                })),
            }),
            label: promptSpec.label,
        }, raw => {
            const extracted = extractJsonArrayDetailed(raw, ['relations', 'items', 'results', 'data']);
            if (!extracted.items) {
                if (extracted.errorKind === 'syntax') {
                    throw new InputError(`Batch wiki comparison response has JSON syntax error (${extracted.syntaxError ?? 'invalid JSON'}); expected a JSON array`);
                }
                throw new InputError('Batch wiki comparison did not return a JSON array');
            }
            const array = extracted.items;
            for (const value of array) {
                if (!value || typeof value !== 'object' || Array.isArray(value)) {
                    throw new InputError('Batch wiki comparison item must be a JSON object');
                }
                const { cid, id, relation } = value;
                if (typeof cid !== 'string' || !cidToItem.has(cid)) {
                    throw new InputError('Batch wiki comparison item has missing or unknown cid');
                }
                if (relation !== 'conflict' && relation !== 'overlap') {
                    throw new InputError(`Batch wiki comparison item for ${cid} has invalid relation`);
                }
                if (typeof id !== 'string' || !cidAllowedEntries.get(cid)?.has(id)) {
                    throw new InputError(`Batch wiki comparison item for ${cid} has missing or invalid entry id`);
                }
            }
            return array;
        }, 'Return ONLY a JSON array of {"cid":"c1","id":"supplied entry ID","relation":"conflict|overlap"} or [].');
        for (const value of parsed) {
            if (!value || typeof value !== 'object' || Array.isArray(value))
                continue;
            const { cid, id, relation } = value;
            if (typeof cid !== 'string' || typeof id !== 'string' || (relation !== 'conflict' && relation !== 'overlap'))
                continue;
            const item = cidToItem.get(cid);
            const entry = cidAllowedEntries.get(cid)?.get(id);
            if (!item || !entry)
                continue;
            const list = byProposal.get(item.proposalIndex);
            if (!list.some(existing => existing.id === id)) {
                list.push({ id, relation, sources: entry.sources });
            }
        }
        return byProposal;
    }
    catch (error) {
        if (!(error instanceof InputError))
            throw error;
        // 若批量格式解析在纠偏后仍失败，则自动回退到原逐条比对保证不损召回。
        for (const item of batch.items) {
            byProposal.set(item.proposalIndex, await compareSingleWithMatches(item.content, item.matches, model));
        }
        return byProposal;
    }
}
async function compareProposals(wiki, session, proposalList, model, options) {
    const results = new Array(proposalList.length).fill(undefined);
    if (!wiki.readableIndexPath() && !wiki.hasWiki())
        return results;
    const activePages = wiki.hasWiki()
        ? readWikiPages(wiki.root).filter(page => page.entry?.status === 'active')
        : [];
    const heuristicTargets = activePages.map(page => ({
        id: page.id,
        title: page.title,
        content: page.body,
        scope: page.entry?.scope,
        sources: page.sources,
    }));
    const preparedWithLlm = [];
    for (let index = 0; index < proposalList.length; index++) {
        const proposal = proposalList[index];
        if (wiki.getEntriesByExactBody(proposal.content).length > 0)
            continue;
        const heuristic = findHeuristicConflicts({ content: proposal.content }, heuristicTargets, { maxResults: 5 })
            .filter(item => item.relation !== 'same_content')
            .map(item => ({
            id: item.id,
            relation: item.relation === 'conflict' ? 'conflict' : 'overlap',
            sources: item.sources ?? [],
        }));
        const matches = wiki.search(proposal.content, { limit: 5, trackUsage: false }).results
            .map(hit => wiki.getEntry(hit.id))
            .filter((entry) => entry?.entry?.status === 'active');
        if (matches.length) {
            preparedWithLlm.push({ proposalIndex: index, content: proposal.content, matches, heuristic });
        }
        else if (heuristic.length) {
            results[index] = heuristic;
        }
    }
    if (!preparedWithLlm.length)
        return results;
    const configuredBatch = options?.batchCompare ?? memoryModelSettings(wiki.root).batchCompare ?? false;
    const maxBatchSize = Math.max(1, Math.min(12, options?.compareBatchSize ?? DEFAULT_COMPARE_BATCH_SIZE));
    const maxChars = Math.max(2_000, options?.compareMaxChars ?? DEFAULT_COMPARE_MAX_CHARS);
    const concurrency = Math.max(1, Math.min(4, options?.compareConcurrency ?? DEFAULT_COMPARE_CONCURRENCY));
    if (!configuredBatch || maxBatchSize <= 1 || preparedWithLlm.length === 1) {
        await runWithConcurrency(preparedWithLlm, concurrency, async (item, idx) => {
            const startedAt = Date.now();
            options?.onProgress?.({
                phase: 'compare',
                session,
                index: idx + 1,
                total: preparedWithLlm.length,
                status: 'start',
            });
            const llmRelated = await compareSingleWithMatches(item.content, item.matches, model);
            results[item.proposalIndex] = mergeRelatedEntries(llmRelated, item.heuristic);
            options?.onProgress?.({
                phase: 'compare',
                session,
                index: idx + 1,
                total: preparedWithLlm.length,
                status: 'done',
                durationMs: Date.now() - startedAt,
            });
        });
        return results;
    }
    const batches = packCompareBatches(preparedWithLlm, maxBatchSize, maxChars);
    await runWithConcurrency(batches, concurrency, async (batch, idx) => {
        const startedAt = Date.now();
        options?.onProgress?.({
            phase: 'compare',
            session,
            index: idx + 1,
            total: batches.length,
            status: 'start',
            batchSize: batch.items.length,
            entriesCount: batch.entries.length,
        });
        const batchMap = await compareBatchWithFallback(batch, model);
        for (const item of batch.items) {
            results[item.proposalIndex] = mergeRelatedEntries(batchMap.get(item.proposalIndex) ?? [], item.heuristic);
        }
        options?.onProgress?.({
            phase: 'compare',
            session,
            index: idx + 1,
            total: batches.length,
            status: 'done',
            batchSize: batch.items.length,
            entriesCount: batch.entries.length,
            durationMs: Date.now() - startedAt,
        });
    });
    return results;
}
function appendReferenceSources(wiki, closeout, candidate) {
    if (!candidate.matched_entry || candidate.related_entries?.length)
        return false;
    const entry = wiki.getEntry(candidate.matched_entry);
    if (!entry || entry.entry?.mode !== 'reference' || entry.entry.status !== 'active' ||
        !entry.entry.scope.includes('project') || entry.entry.scope.some(item => item.startsWith('skill:')) ||
        entry.body.trim() !== candidate.content.trim())
        return false;
    const file = join(wiki.root, entry.path);
    if (!lstatSync(file).isFile())
        throw new InputError(`Invalid Wiki entry file: ${entry.id}`);
    const original = readFileSync(file, 'utf8');
    const { frontmatter, body, hasFrontmatter } = parseFrontmatter(original);
    if (!hasFrontmatter || frontmatter.locked === true || frontmatter.mode !== 'reference' ||
        !Array.isArray(frontmatter.scope) || !frontmatter.scope.includes('project') ||
        frontmatter.status !== 'active' || body.trim() !== candidate.content.trim())
        return false;
    const sources = readSources(original);
    const merged = unionSources(sources, candidate.sources);
    if (merged.every((source, index) => source === sources[index]) && merged.length === sources.length)
        return true;
    const proposal = proposeWikiChange(wiki, { operation: 'update', entry: entry.id }, [], {
        closeout, id: candidate.id, sources: candidate.sources, related: [],
    });
    applyWikiChange(wiki, proposal.id);
    return true;
}
function object(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        throw new InputError('Invalid completion record');
    return value;
}
function appendRunEvidence(completion, directory) {
    const known = new Set(completion.messages.map(message => message.id));
    for (const { receipt, result } of readSessionTransitions(directory)) {
        if (typeof result.run_id !== 'string' ||
            (receipt.target_type === 'orchestration' && receipt.target_id !== completion.session) ||
            (receipt.target_type === 'run' && receipt.target_id !== result.run_id) ||
            (receipt.target_type !== 'orchestration' && receipt.target_type !== 'run'))
            continue;
        const run = result.run_id;
        const timestamp = requireText(receipt.recorded_at, 'Run transition time');
        const sealed = result.status === 'sealed' &&
            ((receipt.target_type === 'orchestration' && result.operation === 'run-complete-and-seal') ||
                (receipt.target_type === 'run' && result.operation === 'run-recovery-seal'));
        if (sealed && typeof result.summary === 'string') {
            const id = `run:${run}:summary`;
            if (!known.has(id)) {
                completion.messages.push({ id, role: 'tool', timestamp, content: `Run ${run} completed. Summary: ${requireText(result.summary, 'Run summary')}.` });
                known.add(id);
            }
        }
        if (sealed && result.knowledge_reads !== undefined) {
            const knowledgeReads = validateKnowledgeReads(result.knowledge_reads);
            const id = `run:${run}:knowledge-reads`;
            if (!known.has(id)) {
                completion.messages.push({ id, role: 'tool', timestamp, content: formatKnowledgeReadsMessage(knowledgeReads) });
                known.add(id);
            }
        }
    }
}
export function parseReceipt(value) {
    const receipt = object(value);
    if (receipt.schema_version === 'evolve-session-completion/1.0') {
        if (!Array.isArray(receipt.messages))
            throw new InputError('Invalid Evolve Session completion');
        return {
            id: requireText(receipt.id, 'completion ID'), session: requireText(receipt.session_id, 'Session ID'),
            timestamp: requireText(receipt.recorded_at, 'completion time'), messages: receipt.messages,
        };
    }
    if (receipt.schema_version === 'skill-completion/1.0') {
        if (!terminalStatuses.has(receipt.status) || !Array.isArray(receipt.messages)) {
            throw new InputError('Invalid Skill completion');
        }
        const skill = receipt.skill_id === undefined && receipt.skill_version === undefined ? {} : {
            skill: {
                id: requireText(receipt.skill_id, 'Skill ID'),
                version: requireText(receipt.skill_version, 'Skill version'),
                status: receipt.status,
            },
        };
        return {
            id: requireText(receipt.id, 'completion ID'),
            session: requireText(receipt.execution_id, 'execution ID'),
            timestamp: requireText(receipt.recorded_at, 'completion time'),
            messages: receipt.messages,
            ...(receipt.knowledge_reads === undefined ? {} : { knowledgeReads: validateKnowledgeReads(receipt.knowledge_reads) }),
            ...skill,
        };
    }
    const result = object(receipt.result);
    if (receipt.schema_version !== 'transition-receipt/2.0' ||
        receipt.target_type !== 'orchestration' || result.status !== 'completed') {
        throw new InputError('Expected a Maestro Session completion receipt');
    }
    const id = requireText(receipt.transition_id, 'transition ID');
    const session = requireText(receipt.session_id, 'Session ID');
    if (receipt.target_id !== session)
        throw new InputError('Session completion target does not match');
    const timestamp = requireText(receipt.recorded_at, 'completion time');
    const messages = Array.isArray(result.evolve_evidence)
        ? result.evolve_evidence.map((value, index) => {
            const evidence = object(value);
            return {
                id: requireText(evidence.id, `evidence ID ${index}`),
                role: 'tool',
                timestamp,
                content: requireText(evidence.content, `evidence content ${index}`),
            };
        }) : [];
    return { id, session, timestamp, messages };
}
export function readSessionTransitions(directory) {
    const receipts = join(directory, 'receipts');
    const transitions = join(receipts, 'transitions');
    const requests = join(receipts, 'requests');
    for (const path of [receipts, transitions]) {
        const info = lstatSync(path, { throwIfNoEntry: false });
        if (!info)
            return [];
        if (!info.isDirectory())
            throw new InputError(`Invalid Session receipt directory: ${path}`);
    }
    const session = basename(directory);
    return readdirSync(transitions, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name)).flatMap(entry => {
        const match = /^(\d{12})-(tr_[a-z0-9-]+)\.json$/i.exec(entry.name);
        if (!match)
            return [];
        if (!entry.isFile())
            throw new InputError(`Invalid Session transition file: ${entry.name}`);
        const receipt = object(JSON.parse(readFileSync(join(transitions, entry.name), 'utf8')));
        const requestId = requireText(receipt.request_id, 'request ID');
        const participant = requireText(receipt.participant_id, 'participant ID');
        const before = receipt.revision_before;
        if (receipt.schema_version !== 'transition-receipt/2.0' || receipt.session_id !== session ||
            receipt.activity_revision !== Number(match[1]) || Number(match[1]) < 1 || receipt.transition_id !== match[2] ||
            typeof before !== 'number' || !Number.isSafeInteger(before) || before < 0 || receipt.revision_after !== before + 1 ||
            requestId !== receipt.request_id || /[\\/<>:"|?*\p{Cc}]/u.test(requestId) ||
            /[. ]$/.test(requestId) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(requestId)) {
            throw new InputError(`Session transition identity mismatch: ${entry.name}`);
        }
        const requestPath = join(requests, `${requestId}.json`);
        if (!lstatSync(requests, { throwIfNoEntry: false })?.isDirectory() ||
            !lstatSync(requestPath, { throwIfNoEntry: false })?.isFile()) {
            throw new InputError(`Session transition has no matching request receipt: ${entry.name}`);
        }
        const request = object(JSON.parse(readFileSync(requestPath, 'utf8')));
        if (request.schema_version !== 'request-receipt/2.0' || request.request_id !== requestId ||
            request.participant_id !== participant || request.transition_receipt_ref !== `receipts/transitions/${entry.name}` ||
            typeof request.payload_hash !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(request.payload_hash)) {
            throw new InputError(`Invalid Session request receipt: ${requestId}`);
        }
        return [{ receipt, result: object(receipt.result), id: match[2] }];
    });
}
export function* readCompletionReceipts(sourceRoot, session, transition) {
    const sessions = join(sourceRoot, '.workflow', 'sessions');
    if (!lstatSync(sessions, { throwIfNoEntry: false })?.isDirectory()) {
        throw new InputError('Cannot locate the Maestro Sessions directory');
    }
    for (const entry of readdirSync(sessions, { withFileTypes: true })) {
        if (!entry.isDirectory() || (session !== undefined && entry.name !== session))
            continue;
        const directory = join(sessions, entry.name);
        for (const { receipt, result } of readSessionTransitions(directory)) {
            if (receipt.target_type !== 'orchestration' || receipt.target_id !== entry.name ||
                result.status !== 'completed' || (transition !== undefined && receipt.transition_id !== transition))
                continue;
            yield { directory, receipt };
        }
    }
}
function closeoutId(project, receipt) {
    return createHash('sha256').update(JSON.stringify([project, receipt])).digest('hex');
}
function skillCompletionId(project, execution) {
    return `skill-${closeoutId(project, execution)}`;
}
function ledgerPath(wiki) {
    return closeoutDbPath(wiki.root);
}
function closeoutColumns(db) {
    return new Set(db.prepare('PRAGMA table_info(closeouts)').all().map(column => column.name));
}
function ensureCloseoutsTable(db) {
    db.exec(`CREATE TABLE IF NOT EXISTS closeouts (
    id TEXT PRIMARY KEY, payload_hash TEXT NOT NULL, candidates TEXT NOT NULL,
    session_id TEXT, receipt_id TEXT
  )`);
    const columns = closeoutColumns(db);
    if (!columns.has('session_id'))
        addCloseoutColumn(db, 'session_id');
    if (!columns.has('receipt_id'))
        addCloseoutColumn(db, 'receipt_id');
}
function addCloseoutColumn(db, column) {
    try {
        db.exec(`ALTER TABLE closeouts ADD COLUMN ${column} TEXT`);
    }
    catch (error) {
        if (!(error instanceof Error) || !/duplicate column name/i.test(error.message))
            throw error;
    }
}
function candidateRouteColumns(db) {
    return new Set(db.prepare('PRAGMA table_info(candidate_routes)').all().map(col => col.name));
}
function ensureCandidateRoutesTable(db) {
    db.exec(`CREATE TABLE IF NOT EXISTS candidate_routes (
    closeout_id TEXT NOT NULL,
    candidate_id TEXT NOT NULL,
    route TEXT NOT NULL,
    status TEXT NOT NULL,
    skill_id TEXT,
    design_task_id TEXT,
    design_receipt_id TEXT,
    reason TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (closeout_id, candidate_id)
  )`);
    if (!candidateRouteColumns(db).has('reason')) {
        db.exec('ALTER TABLE candidate_routes ADD COLUMN reason TEXT');
    }
}
export function recordCandidateRoute(wiki, input) {
    const route = parseCandidateRoute(input.route);
    const status = parseCandidateRouteStatus(input.status);
    if (route === 'dismissed' && status !== 'dismissed') {
        throw new InputError('Candidate route "dismissed" requires status "dismissed"');
    }
    const cleanReason = normalizeOptionalReason(input.reason);
    const path = ledgerPath(wiki);
    mkdirSync(dirname(path), { recursive: true });
    const db = openDb(path);
    try {
        const updatedAt = new Date().toISOString();
        transaction(db, () => {
            ensureCandidateRoutesTable(db);
            if (status === 'dismissed') {
                const existing = db.prepare('SELECT status FROM candidate_routes WHERE closeout_id = ? AND candidate_id = ?')
                    .get(input.closeoutId, input.candidateId);
                if (existing && existing.status !== 'rolled_back' && existing.status !== 'dismissed') {
                    throw new InputError(`Cannot dismiss candidate with status "${existing.status}"`);
                }
            }
            db.prepare(`
        INSERT INTO candidate_routes (
          closeout_id, candidate_id, route, status, skill_id, design_task_id, design_receipt_id, reason, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(closeout_id, candidate_id) DO UPDATE SET
          route = excluded.route,
          status = excluded.status,
          skill_id = COALESCE(excluded.skill_id, candidate_routes.skill_id),
          design_task_id = COALESCE(excluded.design_task_id, candidate_routes.design_task_id),
          design_receipt_id = COALESCE(excluded.design_receipt_id, candidate_routes.design_receipt_id),
          reason = CASE WHEN excluded.status = 'dismissed' THEN COALESCE(excluded.reason, candidate_routes.reason) ELSE excluded.reason END,
          updated_at = excluded.updated_at
      `).run(input.closeoutId, input.candidateId, route, status, input.skillId ?? null, input.designTaskId ?? null, input.designReceiptId ?? null, cleanReason ?? null, updatedAt);
        });
        return {
            route,
            status,
            ...(input.skillId ? { skill_id: input.skillId } : {}),
            ...(input.designTaskId ? { design_task_id: input.designTaskId } : {}),
            ...(input.designReceiptId ? { design_receipt_id: input.designReceiptId } : {}),
            ...(cleanReason ? { reason: cleanReason } : {}),
            updated_at: updatedAt,
        };
    }
    finally {
        db.close();
    }
}
function validateBatchCandidateTargets(input) {
    const closeoutId = requireText(input.closeoutId, 'closeout ID');
    if (!CANDIDATE_HASH_RE.test(closeoutId)) {
        throw new InputError('Expected exact closeout ID');
    }
    const all = Boolean(input.all);
    const rawIds = input.candidateIds ?? [];
    if (!Array.isArray(rawIds)) {
        throw new InputError('candidateIds must be an array of candidate IDs');
    }
    if (all && rawIds.length > 0) {
        throw new InputError('Cannot specify candidate IDs together with all');
    }
    if (!all && rawIds.length === 0) {
        throw new InputError('Specify at least one candidate ID or pass all');
    }
    const seen = new Set();
    const candidateIds = [];
    for (const raw of rawIds) {
        const id = requireText(raw, 'candidate ID');
        if (!CANDIDATE_HASH_RE.test(id)) {
            throw new InputError(`Expected exact candidate ID: ${id}`);
        }
        if (!seen.has(id)) {
            seen.add(id);
            candidateIds.push(id);
        }
    }
    return { closeoutId, candidateIds, all };
}
function withCloseoutCandidatesDb(wiki, input, run) {
    const { closeoutId, candidateIds, all } = validateBatchCandidateTargets(input);
    const path = ledgerPath(wiki);
    if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) {
        throw new NotFoundError('Closeout not found');
    }
    const db = openDb(path);
    try {
        if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'closeouts' AND type = 'table'").get()) {
            throw new NotFoundError('Closeout not found');
        }
        const row = db.prepare('SELECT candidates FROM closeouts WHERE id = ?').get(closeoutId);
        if (!row)
            throw new NotFoundError('Closeout not found');
        const candidates = JSON.parse(String(row.candidates));
        const knownIds = new Set(candidates.map(item => item.id));
        for (const id of candidateIds) {
            if (!knownIds.has(id))
                throw new InputError(`Candidate does not belong to the selected closeout: ${id}`);
        }
        return run({ db, closeoutId, candidates, candidateIds, all });
    }
    finally {
        db.close();
    }
}
export function dismissCandidates(wiki, input) {
    const reason = normalizeOptionalReason(input.reason);
    return withCloseoutCandidatesDb(wiki, input, ({ db, closeoutId, candidates, candidateIds, all }) => {
        const updatedAt = new Date().toISOString();
        const dismissedIds = transaction(db, () => {
            ensureCandidateRoutesTable(db);
            const existing = db.prepare('SELECT candidate_id, status FROM candidate_routes WHERE closeout_id = ?')
                .all(closeoutId);
            const statusById = new Map(existing.map(item => [item.candidate_id, item.status]));
            const sourceIds = all ? candidates.map(item => item.id) : candidateIds;
            const targets = sourceIds.filter(id => {
                const st = statusById.get(id);
                return !st || st === 'rolled_back';
            });
            const stmt = db.prepare(`
        INSERT INTO candidate_routes (
          closeout_id, candidate_id, route, status, skill_id, design_task_id, design_receipt_id, reason, updated_at
        ) VALUES (?, ?, 'dismissed', 'dismissed', NULL, NULL, NULL, ?, ?)
        ON CONFLICT(closeout_id, candidate_id) DO UPDATE SET
          route = 'dismissed',
          status = 'dismissed',
          reason = excluded.reason,
          updated_at = excluded.updated_at
      `);
            for (const id of targets) {
                stmt.run(closeoutId, id, reason ?? null, updatedAt);
            }
            return targets;
        });
        return {
            closeout_id: closeoutId,
            dismissed: dismissedIds.length,
            candidate_ids: dismissedIds,
            route: 'dismissed',
            status: 'dismissed',
            ...(reason ? { reason } : {}),
            updated_at: updatedAt,
        };
    });
}
export function restoreCandidates(wiki, input) {
    return withCloseoutCandidatesDb(wiki, input, ({ db, closeoutId, candidates, candidateIds, all }) => {
        const restoredIds = transaction(db, () => {
            const hasRoutes = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'candidate_routes' AND type = 'table'").get());
            if (!hasRoutes)
                return [];
            const dismissedRows = db.prepare("SELECT candidate_id FROM candidate_routes WHERE closeout_id = ? AND status = 'dismissed'")
                .all(closeoutId);
            const dismissedSet = new Set(dismissedRows.map(item => item.candidate_id));
            const targets = all
                ? candidates.map(item => item.id).filter(id => dismissedSet.has(id))
                : candidateIds.filter(id => dismissedSet.has(id));
            const del = db.prepare("DELETE FROM candidate_routes WHERE closeout_id = ? AND candidate_id = ? AND status = 'dismissed'");
            for (const id of targets) {
                del.run(closeoutId, id);
            }
            return targets;
        });
        return {
            closeout_id: closeoutId,
            restored: restoredIds.length,
            candidate_ids: restoredIds,
        };
    });
}
export function dismissCloseoutCandidate(wiki, input) {
    const result = dismissCandidates(wiki, {
        closeoutId: input.closeoutId,
        candidateIds: [input.candidateId],
        reason: input.reason,
    });
    return {
        dismissed: result.dismissed,
        ...(result.dismissed === 1 ? {
            route_state: {
                route: result.route,
                status: result.status,
                ...(result.reason ? { reason: result.reason } : {}),
                updated_at: result.updated_at,
            },
        } : {}),
    };
}
export function restoreCloseoutCandidate(wiki, input) {
    const result = restoreCandidates(wiki, {
        closeoutId: input.closeoutId,
        candidateIds: [input.candidateId],
    });
    return { restored: result.restored };
}
export function readHarvest(wiki, project, receipt) {
    const id = closeoutId(requireText(project, 'source project ID'), requireText(receipt, 'completion receipt ID'));
    const path = ledgerPath(wiki);
    if (!lstatSync(path, { throwIfNoEntry: false })?.isFile())
        throw new NotFoundError('Completion has not been harvested');
    const db = openDb(path, true);
    try {
        if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'closeouts' AND type = 'table'").get()) {
            throw new NotFoundError('Completion has not been harvested');
        }
        const columns = closeoutColumns(db);
        const metadata = columns.has('session_id') && columns.has('receipt_id') ? ', session_id, receipt_id' : '';
        const row = db.prepare(`SELECT candidates${metadata} FROM closeouts WHERE id = ?`).get(id);
        if (!row)
            throw new NotFoundError('Completion has not been harvested');
        const candidates = JSON.parse(String(row.candidates));
        const hasRoutes = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'candidate_routes' AND type = 'table'").get());
        if (hasRoutes) {
            const hasReasonCol = candidateRouteColumns(db).has('reason');
            const selectCols = hasReasonCol
                ? 'candidate_id, route, status, skill_id, design_task_id, design_receipt_id, reason, updated_at'
                : 'candidate_id, route, status, skill_id, design_task_id, design_receipt_id, updated_at';
            const routes = db.prepare(`SELECT ${selectCols} FROM candidate_routes WHERE closeout_id = ?`)
                .all(id);
            const routeMap = new Map(routes.map(item => [item.candidate_id, item]));
            for (const candidate of candidates) {
                const state = routeMap.get(candidate.id);
                if (state) {
                    candidate.route_state = {
                        route: state.route,
                        status: state.status,
                        ...(state.skill_id ? { skill_id: state.skill_id } : {}),
                        ...(state.design_task_id ? { design_task_id: state.design_task_id } : {}),
                        ...(state.design_receipt_id ? { design_receipt_id: state.design_receipt_id } : {}),
                        ...(state.reason ? { reason: state.reason } : {}),
                        updated_at: state.updated_at,
                    };
                }
            }
        }
        return {
            id,
            candidates,
            ...(row.session_id ? { session_id: row.session_id } : {}),
            ...(row.receipt_id ? { receipt_id: row.receipt_id } : {}),
        };
    }
    finally {
        db.close();
    }
}
export function recordSkillCompletion(wiki, project, input) {
    project = requireText(project, 'source project ID');
    const execution = requireText(input.execution, 'Skill execution ID');
    const skill = requireText(input.skill, 'Skill ID');
    const version = requireText(input.version, 'Skill version');
    if (!terminalStatuses.has(input.status))
        throw new InputError('Expected succeeded, failed, or cancelled Skill status');
    if (maintenanceSkills.has(skill))
        return { ignored: 'maintenance-skill' };
    if (input.session !== undefined)
        return { ignored: 'session-owned', session: requireText(input.session, 'Session ID') };
    validateConversationMessages(input.messages);
    const messages = input.messages.map(({ id, role, timestamp, content }) => ({ id, role, timestamp, content }));
    const id = skillCompletionId(project, execution);
    const payload = {
        schema_version: 'skill-completion/1.0', id, execution_id: execution, skill_id: skill,
        skill_version: version, status: input.status, messages,
        ...(input.knowledgeReads ? { knowledge_reads: validateKnowledgeReads(input.knowledgeReads) } : {}),
    };
    const normalized = JSON.stringify(payload);
    const path = ledgerPath(wiki);
    mkdirSync(dirname(path), { recursive: true });
    const db = openDb(path);
    try {
        db.exec(`CREATE TABLE IF NOT EXISTS skill_completions (
      id TEXT PRIMARY KEY, project TEXT NOT NULL, payload TEXT NOT NULL, recorded_at TEXT NOT NULL
    )`);
        return transaction(db, () => {
            const row = db.prepare('SELECT payload, recorded_at FROM skill_completions WHERE id = ?').get(id);
            if (row && row.payload !== normalized)
                throw new InputError(`Skill completion changed: ${execution}`);
            const recorded_at = row ? String(row.recorded_at) : new Date().toISOString();
            if (!row)
                db.prepare('INSERT INTO skill_completions VALUES (?, ?, ?, ?)').run(id, project, normalized, recorded_at);
            return { receipt: { ...payload, recorded_at } };
        });
    }
    finally {
        db.close();
    }
}
export function readSkillCompletions(wiki, project, id) {
    const path = ledgerPath(wiki);
    if (!lstatSync(path, { throwIfNoEntry: false })?.isFile())
        return [];
    const db = openDb(path, true);
    try {
        if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'skill_completions' AND type = 'table'").get())
            return [];
        const columns = 'SELECT id, payload, recorded_at FROM skill_completions WHERE project = ?';
        const receipts = id === undefined
            ? db.prepare(columns + ' ORDER BY recorded_at, id').all(project)
            : db.prepare(columns + ' AND id = ?').all(project, id);
        return receipts.map(row => ({ id: String(row.id), receipt: {
                ...object(JSON.parse(String(row.payload))), recorded_at: row.recorded_at,
            } }));
    }
    finally {
        db.close();
    }
}
export function readSkillExecution(wiki, project, execution) {
    const id = skillCompletionId(project, execution);
    const saved = readSkillCompletions(wiki, project, id)[0];
    if (!saved)
        throw new NotFoundError('Standalone Skill completion receipt not found');
    const completion = parseReceipt(saved.receipt);
    if (completion.id !== id || completion.session !== execution || !completion.skill) {
        throw new InputError('Standalone Skill receipt does not match the recorded execution');
    }
    return { ...completion, skill: completion.skill };
}
export async function harvestConversation(wiki, project, conversation, model, options) {
    if (!conversation.messages.length)
        throw new InputError('Conversation has no extractable messages');
    validateConversationMessages(conversation.messages);
    const hash = createHash('sha256').update(JSON.stringify(conversation.messages)).digest('hex').slice(0, 12);
    const rawTimestamp = conversation.messages.at(-1).timestamp;
    const parsedTime = new Date(rawTimestamp);
    const timestamp = Number.isFinite(parsedTime.getTime()) ? parsedTime.toISOString() : new Date().toISOString();
    const completion = {
        id: `conv-${conversation.host}-${conversation.session}-${hash}`,
        session: conversation.session,
        timestamp,
        messages: conversation.messages,
    };
    return harvestResolvedCompletion(wiki, project, completion, model, options);
}
export async function harvestCompletion(wiki, project, value, model, sessionDirectory, options) {
    const completion = parseReceipt(value);
    const receipt = object(value);
    if (receipt.schema_version === 'transition-receipt/2.0') {
        const refs = object(receipt.result).evolve_transcript_refs;
        if (refs !== undefined) {
            if (!sessionDirectory)
                throw new InputError('Use closeout session to resolve anchored transcript evidence from the Maestro project');
            completion.messages.push(...readTranscriptSnapshots(sessionDirectory, readCompletionTranscriptRefs(refs)));
        }
        if (sessionDirectory)
            appendRunEvidence(completion, sessionDirectory);
    }
    return harvestResolvedCompletion(wiki, project, completion, model, options);
}
async function harvestResolvedCompletion(wiki, project, completion, model, options) {
    project = requireText(project, 'source project ID');
    if (completion.skill && maintenanceSkills.has(completion.skill.id)) {
        throw new InputError('Maintenance Skill completions are excluded from harvesting');
    }
    if (!Number.isFinite(Date.parse(completion.timestamp)))
        throw new InputError('Invalid completion time');
    const identity = closeoutId(project, completion.id);
    const payloadHash = createHash('sha256').update(JSON.stringify(completion)).digest('hex');
    const ledger = ledgerPath(wiki);
    mkdirSync(dirname(ledger), { recursive: true });
    const db = openDb(ledger);
    try {
        ensureCloseoutsTable(db);
        const lookup = db.prepare('SELECT payload_hash, candidates FROM closeouts WHERE id = ?');
        const metadata = { session_id: completion.session, receipt_id: completion.id };
        const previous = () => {
            const row = lookup.get(identity);
            if (!row)
                return undefined;
            if (row.payload_hash !== payloadHash)
                throw new InputError(`Completion receipt changed: ${completion.id}`);
            return JSON.parse(String(row.candidates));
        };
        const saved = previous();
        if (saved)
            return { id: identity, replayed: true, candidates: saved, ...metadata };
        const extracted = completion.messages.length ? await extractMemoryInputs(completion.messages, {
            llm: model(),
            session: completion.session,
            agentMemoryPrompt: buildCloseoutHarvestPrompt(),
            onProgress: options?.onProgress ? event => options.onProgress({ ...event, session: completion.session }) : undefined,
        }) : [];
        const proposals = [];
        const grouped = new Map();
        for (const item of extracted) {
            if (!item.sourceMessageIds?.length)
                continue;
            const kind = item.type === 'constraint' || item.type === 'workflow_issue' || item.type === 'deterministic_check' ? item.type : undefined;
            const key = JSON.stringify([kind ?? 'reference', item.content.trim()]);
            const sources = item.sourceMessageIds.map(source => `receipt:${project}:${completion.id}#${source}`);
            const existing = grouped.get(key);
            if (existing)
                existing.sources = [...new Set([...existing.sources, ...sources])];
            else
                grouped.set(key, {
                    id: createHash('sha256').update(JSON.stringify([identity, item.id])).digest('hex'),
                    content: item.content,
                    ...(kind ? { candidate_kind: kind } : {}),
                    sources: [...new Set(sources)],
                });
        }
        const proposalList = [...grouped.values()];
        const relatedList = await compareProposals(wiki, completion.session, proposalList, model, options);
        for (let index = 0; index < proposalList.length; index++) {
            proposals.push({ ...proposalList[index], related: relatedList[index] });
        }
        const replay = previous();
        if (replay)
            return { id: identity, replayed: true, candidates: replay, ...metadata };
        const candidates = proposals.map(({ related, ...proposal }) => {
            const exact = wiki.getEntriesByExactBody(proposal.content);
            return {
                ...proposal,
                matched_entry: exact.length === 1 ? exact[0].id : null,
                ...(exact.length > 1 || related ? {
                    related_entries: [
                        ...(exact.length > 1 ? exact.map(({ id, sources }) => ({ id, sources, relation: 'same_content' })) : []),
                        ...(related ?? []).filter(entry => !exact.some(hit => hit.id === entry.id)),
                    ],
                } : {}),
            };
        });
        const pending = candidates.filter(candidate => candidate.candidate_kind !== undefined || !appendReferenceSources(wiki, identity, candidate));
        if (pending.length !== candidates.length && !wiki.readableIndexPath())
            wiki.build();
        const scope = resolve(wiki.root) === resolve(evolveDir(homedir())) ? 'global' : 'project';
        const result = transaction(db, () => {
            const savedReplay = previous();
            if (savedReplay)
                return { id: identity, replayed: true, candidates: savedReplay, ...metadata };
            db.prepare('INSERT INTO closeouts (id, payload_hash, candidates, session_id, receipt_id) VALUES (?, ?, ?, ?, ?)')
                .run(identity, payloadHash, JSON.stringify(pending), metadata.session_id, metadata.receipt_id);
            return { id: identity, replayed: false, candidates: pending, ...metadata };
        });
        if (!result.replayed) {
            for (const candidate of pending) {
                for (const rel of candidate.related_entries ?? []) {
                    if (rel.relation !== 'conflict' && rel.relation !== 'overlap')
                        continue;
                    upsertConflict(wiki.root, {
                        leftId: `candidate:${identity}:${candidate.id}`,
                        rightId: rel.id,
                        leftKind: 'candidate',
                        rightKind: 'wiki',
                        scope,
                        relation: rel.relation,
                        reason: `Harvest candidate (${candidate.candidate_kind ?? 'reference'}) ${rel.relation} with ${rel.id}`,
                        detectedBy: 'kb_harvest',
                        status: 'open',
                        evidence: [...candidate.sources, ...rel.sources],
                    });
                }
            }
        }
        return result;
    }
    finally {
        db.close();
    }
}
export function readCloseoutCandidate(wiki, closeoutId, candidateId) {
    if (!/^[a-f0-9]{64}$/.test(closeoutId) || !/^[a-f0-9]{64}$/.test(candidateId)) {
        throw new InputError('Expected exact closeout and candidate IDs');
    }
    const ledger = ledgerPath(wiki);
    const db = openDb(ledger, true);
    let candidate;
    try {
        const row = db.prepare('SELECT candidates FROM closeouts WHERE id = ?').get(closeoutId);
        if (row)
            candidate = JSON.parse(String(row.candidates)).find(item => item.id === candidateId);
    }
    finally {
        db.close();
    }
    if (!candidate)
        throw new InputError('Candidate does not belong to the selected closeout');
    return candidate;
}
export function publishReference(wiki, closeoutId, candidateId, title, entry) {
    title = requireText(title, 'reference title');
    const candidate = readCloseoutCandidate(wiki, closeoutId, candidateId);
    if (candidate.candidate_kind)
        throw new InputError('Classified constraint or process candidate requires explicit review and routing before publication');
    const id = entry === undefined ? `entries/${candidateId}` : requireText(entry, 'Wiki entry ID');
    if (candidate.matched_entry || candidate.related_entries?.length) {
        throw new InputError('Candidate has related Wiki entries; review the relationship and stage a Wiki change');
    }
    const proposal = proposeWikiChange(wiki, {
        operation: 'create', entry: id, title, mode: 'reference', body: candidate.content,
    }, [], { closeout: closeoutId, id: candidate.id, sources: candidate.sources, related: [] });
    const applied = applyWikiChange(wiki, proposal.id);
    recordCandidateRoute(wiki, { closeoutId, candidateId, route: 'wiki', status: 'applied' });
    return { id, replayed: applied.replayed };
}
