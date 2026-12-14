import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { evolveDir, evolvePath, InputError, LEGACY_AGENT_MEMORY_DIR, openDb, requireText, RM_RETRY_OPTIONS, stripBom, transaction, } from './common.js';
import { contentSha256, KnowledgeReads, validateKnowledgeReads } from './knowledge-reads.js';
import { Wiki } from './wiki.js';
import { appliesToContext } from './wiki-entry.js';
import { buildWikiPrior, wikiLookupScope } from './workflow-knowledge.js';
import { workflowName } from './workflow-names.js';
import { bindWorkflowSkill, readWorkflowLink, readWorkflowMarkdown, workflowHash, workflowHeader, workflowRecord, workflowSkillEntryPath, } from './workflow-skills.js';
import { boundedEvidence, buildAndQueueSessionCloseout } from './runtime/closeout-receipt.js';
import { applySwarmTeamMutation, materializeSwarmController } from './runtime/swarm-coordinator.js';
import { activeDecision, artifactMetadata, changed, ensureNativeCloseouts, evolveSessionReceipt, expandSlot, findRun, findStep, hasFiles, isDecisionOnlyStep, listEvolveSessionSummaries, MAX_ARTIFACT_BYTES, nativeCloseoutProject, nextAction, nextRunId, readEvolveSessions, readNativeCloseoutJobs, runOutcome, safeFile, sessionEvolveSignals, updateNativeCloseoutJob, workflowDbPath, workflowId, } from './runtime/session-queries.js';
export { evolveSessionReceipt, nativeCloseoutProject, readEvolveSessions, readNativeCloseoutJobs, runOutcome, sessionEvolveSignals, updateNativeCloseoutJob, workflowDbPath, workflowId, };
export class WorkflowStore {
    root;
    db;
    constructor(root) {
        this.root = root;
        const path = workflowDbPath(root);
        mkdirSync(dirname(path), { recursive: true });
        this.db = openDb(path);
        try {
            this.db.exec('PRAGMA foreign_keys = ON');
            this.db.exec([
                'CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, body TEXT NOT NULL) STRICT;',
                'CREATE TABLE IF NOT EXISTS requests (session TEXT NOT NULL, id TEXT NOT NULL, fingerprint TEXT NOT NULL, receipt TEXT NOT NULL, PRIMARY KEY (session, id), FOREIGN KEY (session) REFERENCES sessions(id)) STRICT;',
                'CREATE TABLE IF NOT EXISTS artifacts (session TEXT NOT NULL, id TEXT NOT NULL, body BLOB NOT NULL, PRIMARY KEY (session, id), FOREIGN KEY (session) REFERENCES sessions(id)) STRICT;',
            ].join('\n'));
            ensureNativeCloseouts(this.db);
        }
        catch (error) {
            this.db.close();
            throw error;
        }
    }
    close() { this.db.close(); }
    find(id) {
        const row = this.db.prepare('SELECT body FROM sessions WHERE id = ?').get(id);
        return row ? JSON.parse(String(row.body)) : undefined;
    }
    status(id) {
        const session = this.find(id);
        if (!session) {
            if (existsSync(join(this.root, '.workflow', 'sessions', workflowId(id, 'Session ID')))) {
                throw new InputError('Historical Session: use evolve session review or evolve kb harvest session to inspect pre-Evolve Sessions');
            }
            throw new InputError('Evolve Session not found: ' + id);
        }
        return { ...session, orchestration_revision: session.revision, continuation: nextAction(session) };
    }
    list(filter) {
        return listEvolveSessionSummaries(this.db, filter);
    }
    save(session) {
        this.db.prepare('INSERT INTO sessions VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET body=excluded.body')
            .run(session.id, JSON.stringify(session));
    }
    change(id, operation, mutation, input, apply) {
        const actor = workflowId(mutation.actor, 'actor');
        const fingerprint = workflowHash(JSON.stringify([operation, actor, mutation.revision, mutation.runRevision, mutation.evidence, mutation.reason, input]));
        const requestId = mutation.requestId ? workflowId(mutation.requestId, 'request ID')
            : (mutation.revision === undefined && operation !== 'session.open' ? 'req-' + randomUUID() : fingerprint.slice(7));
        return transaction(this.db, () => {
            const saved = this.db.prepare('SELECT fingerprint, receipt FROM requests WHERE session = ? AND id = ?').get(id, requestId);
            if (saved) {
                if (saved.fingerprint !== fingerprint)
                    throw new InputError('IDEMPOTENCY_PAYLOAD_MISMATCH ' + requestId);
                return JSON.parse(String(saved.receipt));
            }
            const receipt = { ...apply(), receipt: { request_id: requestId, action: operation, actor,
                    recorded_at: new Date().toISOString(), evidence: mutation.evidence ?? [], reason: mutation.reason } };
            this.db.prepare('INSERT INTO requests VALUES (?, ?, ?, ?)').run(id, requestId, fingerprint, JSON.stringify(receipt));
            return receipt;
        });
    }
    mutate(id, operation, change, input, apply) {
        return this.change(id, operation, change, input, () => {
            const session = this.status(id);
            if (session.status !== 'open')
                throw new InputError('Session is completed: ' + id);
            changed(id, change.revision, session.revision);
            const result = apply(session);
            session.revision++;
            // 续步由已持久化的状态计算。
            const { continuation: _continuation, orchestration_revision: _revision, ...saved } = session;
            this.save(saved);
            return { ...result, session_id: id, orchestration_revision: session.revision, continuation: nextAction(session) };
        });
    }
    open(id, objective, definition, steps, change, options) {
        workflowId(id, 'Session ID');
        return this.change(id, 'session.open', change, { objective, definition, steps, ...options }, () => {
            if (this.find(id) || existsSync(join(this.root, '.workflow', 'sessions', id)))
                throw new InputError('Session ID already exists: ' + id);
            const existing = new Set();
            const chain = steps.map(step => {
                this.validateStep(step);
                if (existing.has(step.id) || (step.decision_ref && steps.filter(item => item.decision_ref === step.decision_ref).length > 1)) {
                    throw new InputError('Duplicate chain step or decision: ' + step.id);
                }
                existing.add(step.id);
                return { ...step, command: step.command ? workflowName(step.command) : '', status: 'pending' };
            });
            const session = {
                schema_version: 'evolve-session/1.0', id, objective: requireText(objective, 'objective'), definition_of_done: definition,
                ...(options?.boundaryContract ? { boundary_contract: options.boundaryContract } : {}),
                ...(options?.goals ? { goals: options.goals } : {}),
                ...(options?.policy ? { policy: options.policy } : {}),
                created_at: new Date().toISOString(), revision: 0, status: 'open', steps: chain, runs: [], aliases: {}, artifacts: {},
            };
            this.save(session);
            return { session_id: id, status: 'open', orchestration_revision: 0, continuation: nextAction(session) };
        });
    }
    validateStep(step) {
        workflowId(step.id, 'step ID');
        if (step.decision_ref)
            workflowId(step.decision_ref, 'decision ID');
        if (step.retry_max !== undefined && (!Number.isSafeInteger(step.retry_max) || step.retry_max < 1)) {
            throw new InputError('retry_max must be a positive integer');
        }
        if (isDecisionOnlyStep(step)) {
            if (!step.decision_ref)
                throw new InputError('Decision-only steps require a decision ID');
            if (step.command)
                throw new InputError('Decision-only steps cannot bind a Skill command');
            return;
        }
        bindWorkflowSkill(this.root, step.command);
        if (/^ew-odyssey-(security|defensive)$/.test(workflowName(step.command)) && step.args.includes('--fix')) {
            throw new InputError('This Odyssey mode uses a read-only audit');
        }
    }
    amend(id, objective, definition, change) {
        return this.mutate(id, 'session.amend', change, { objective, definition }, session => {
            if (session.runs.some(run => run.status === 'blocked' || run.status === 'running')) {
                throw new InputError('Resolve the active Run before amending the Session');
            }
            if (!change.evidence?.length)
                throw new InputError('Supply evidence for the approved amendment');
            const previous = session.objective;
            session.objective = requireText(objective, 'amended objective');
            if (definition !== undefined)
                session.definition_of_done = requireText(definition, 'definition of done');
            const amendments = (session.amendments ??= []);
            const amendment = {
                id: 'CHG-' + String(amendments.length + 1).padStart(3, '0'),
                recorded_at: new Date().toISOString(), previous_objective: previous, objective: session.objective,
                ...(definition !== undefined ? { definition_of_done: session.definition_of_done } : {}),
                evidence: change.evidence, ...(change.reason ? { reason: change.reason } : {}),
            };
            amendments.push(amendment);
            return { amendment_id: amendment.id, previous_objective: previous, objective: session.objective, definition_of_done: session.definition_of_done };
        });
    }
    chain(id, action, step, after, change) {
        return this.mutate(id, 'chain.' + action, change, { step, after }, session => {
            const current = session.steps.findIndex(item => item.id === step.id);
            if (action === 'insert') {
                if (current >= 0)
                    throw new InputError('Step already exists: ' + step.id);
                this.validateStep(step);
                if (step.decision_ref && session.steps.some(item => item.decision_ref === step.decision_ref))
                    throw new InputError('Decision already exists');
                const index = after ? session.steps.findIndex(item => item.id === after) + 1 : session.steps.length;
                const firstPending = session.steps.findIndex(item => item.status === 'pending');
                if ((after && index === 0) || index < (firstPending < 0 ? session.steps.length : firstPending)) {
                    throw new InputError('Insert the step in the pending chain');
                }
                session.steps.splice(index, 0, { ...step, command: step.command ? workflowName(step.command) : '', status: 'pending' });
            }
            else {
                const original = findStep(session, step.id);
                if (original.status !== 'pending')
                    throw new InputError('Select a pending step');
                if (action === 'replace') {
                    const replacement = { ...original, ...step, decision_ref: step.decision_ref ?? original.decision_ref };
                    this.validateStep(replacement);
                    if (replacement.decision_ref && session.steps.some(item => item.id !== step.id && item.decision_ref === replacement.decision_ref)) {
                        throw new InputError('Decision already exists');
                    }
                    session.steps[current] = { ...replacement, command: replacement.command ? workflowName(replacement.command) : '' };
                }
                else {
                    if (!change.evidence?.length)
                        throw new InputError('Supply evidence for a skipped step');
                    original.status = 'skipped';
                }
            }
            return { step_id: step.id, status: action === 'skip' ? 'skipped' : 'pending' };
        });
    }
    runDir(id, runId) {
        const target = evolvePath(this.root, 'runs', id, runId);
        if (existsSync(target))
            return target;
        const legacy = join(resolve(this.root), LEGACY_AGENT_MEMORY_DIR, 'workflow', 'runs', id, runId);
        return existsSync(legacy) ? legacy : target;
    }
    packet(session, run) {
        const knowledgeProfile = {
            task: workflowName(run.task.command).replace(/^ew-/, ''),
            ...(run.skill.wiki_categories?.length ? { categories: run.skill.wiki_categories } : {}),
            ...(run.skill.search_profile?.wiki?.length ? { wiki: run.skill.search_profile.wiki } : {}),
            ...(run.skill.search_profile?.memory?.length ? { memory_types: run.skill.search_profile.memory } : {}),
        };
        return {
            session_id: session.id, run_id: run.id, run_dir: this.runDir(session.id, run.id),
            status: run.status, revision: run.revision, orchestration_revision: session.revision,
            task: { ...run.task, input_refs: run.inputs },
            skill_ref: run.skill, skill_entry_path: workflowSkillEntryPath(this.root, run.skill),
            gates: run.skill.gates, upstream_aliases: run.input_aliases,
            knowledge_profile: knowledgeProfile,
            upstream: Object.fromEntries(run.inputs.map(id => [id, session.artifacts[id]])),
            skill_reads: this.readProof(run), retry_of_run_id: run.retry_of_run_id,
            ...(session.boundary_contract ? { boundary_contract: session.boundary_contract } : {}),
            ...(session.goals ? { goals: session.goals } : {}),
            ...(session.amendments ? { amendments: session.amendments } : {}),
            ...(session.policy ? { policy: session.policy } : {}),
            ...(run.knowledge_reads ? { knowledge_reads: run.knowledge_reads } : {}),
        };
    }
    next(id, change, gates = [], stepId) {
        const packet = this.mutate(id, 'run.next', change, { gates, stepId }, session => {
            if (nextAction(session).action !== 'next')
                throw new InputError('Workflow continuation does not dispatch a Run');
            const step = session.steps.find(item => item.status === 'pending');
            if (stepId && step.id !== stepId)
                throw new InputError('Run creation must follow the pending chain');
            const attempts = session.runs.filter(item => item.step_id === step.id && item.status !== 'running').length;
            if (step.retry_max !== undefined && attempts >= step.retry_max) {
                throw new InputError('Retry limit exceeded for step: ' + step.id);
            }
            const command = workflowName(step.command);
            const skill = bindWorkflowSkill(this.root, command);
            const missing = skill.gates.entry.filter(gate => !gates.includes(gate));
            if (missing.length)
                throw new InputError('Missing entry gates: ' + missing.join(', '));
            const args = step.args.map(arg => arg.replaceAll('{session}', session.id).replaceAll('{intent}', session.objective));
            const runId = nextRunId(session, candidate => existsSync(this.runDir(session.id, candidate)));
            const run = {
                id: runId, owner: change.actor, step_id: step.id, status: 'running', revision: 0, skill,
                task: { command, args, goal: session.objective },
                inputs: [], input_aliases: {}, reads: {},
                started_at: new Date().toISOString(),
                ...(step.run_id ? { retry_of_run_id: step.run_id } : {}),
            };
            for (const slot of skill.consumes) {
                const artifact = slot.alias ? session.artifacts[session.aliases[slot.alias]] :
                    Object.values(session.artifacts).findLast(item => item.kind === slot.kind && item.schema === slot.schema && item.role === slot.role);
                if (!artifact || artifact.kind !== slot.kind || artifact.schema !== slot.schema || artifact.role !== slot.role ||
                    (!slot.accepts_negative_evidence && findRun(session, artifact.run_id).verdict === 'done_with_concerns')) {
                    if (slot.required)
                        throw new InputError('Required upstream artifact: ' + (slot.alias ?? slot.kind));
                    continue;
                }
                run.inputs.push(artifact.id);
                if (slot.alias)
                    run.input_aliases[slot.alias] = artifact.id;
                if (slot.role === 'primary') {
                    run.inputs.push(...Object.values(session.artifacts)
                        .filter(item => item.run_id === artifact.run_id && (item.role === 'attachment' || item.role === 'evidence'))
                        .map(item => item.id));
                }
            }
            run.inputs = [...new Set(run.inputs)];
            session.runs.push(run);
            step.status = 'running';
            step.run_id = run.id;
            return this.packet(session, run);
        });
        if (packet.skill_ref.produces.some(slot => slot.required)) {
            mkdirSync(join(packet.run_dir, 'outputs'), { recursive: true });
        }
        return packet;
    }
    brief(id, runId) {
        const session = this.status(id);
        const packet = this.packet(session, findRun(session, runId));
        if (packet.status !== 'sealed' && packet.skill_ref.produces.some(slot => slot.required)) {
            mkdirSync(join(packet.run_dir, 'outputs'), { recursive: true });
        }
        return { ...packet, continuation: nextAction(session) };
    }
    readSkill(id, runId, from, destination) {
        return transaction(this.db, () => {
            const session = this.find(id);
            if (!session)
                throw new InputError('Evolve Session not found: ' + id);
            const run = findRun(session, runId);
            if ((from === undefined) !== (destination === undefined))
                throw new InputError('Supply both --from and a Markdown destination');
            if (from && !Object.hasOwn(run.reads, from))
                throw new InputError('Read the source document first: ' + from);
            const read = from && destination ? readWorkflowLink(this.root, run.skill, from, destination)
                : readWorkflowMarkdown(this.root, run.skill, run.skill.entry);
            if (run.status === 'running' || run.status === 'blocked') {
                run.reads[read.path] = read.sha256;
                this.save(session);
            }
            return { ...read, recorded: Object.hasOwn(run.reads, read.path) };
        });
    }
    readArtifact(id, runId, artifactId, scope = {}) {
        const session = this.status(id);
        const run = findRun(session, runId);
        const resolved = run.input_aliases[artifactId] ?? artifactId;
        if (!run.inputs.includes(resolved))
            throw new InputError('Artifact is outside the Run input binding: ' + artifactId);
        const artifact = session.artifacts[resolved];
        const bytes = this.db.prepare('SELECT body FROM artifacts WHERE session = ? AND id = ?').get(id, resolved)?.body;
        if (!(bytes instanceof Uint8Array) || workflowHash(Buffer.from(bytes)) !== artifact.sha256) {
            throw new InputError('Sealed artifact bytes are unavailable or changed: ' + resolved);
        }
        const content = Buffer.from(bytes).toString('utf8');
        if (artifact.wiki_priors) {
            const scopes = workflowRecord(JSON.parse(stripBom(content)), 'session-priors').lookup_scopes;
            const expected = JSON.stringify(wikiLookupScope(scope));
            if (!Array.isArray(scopes) || !scopes.some(item => JSON.stringify(wikiLookupScope(item)) === expected)) {
                throw new InputError('Wiki scope is outside session-priors; use evolve search --mode context in this Run');
            }
            transaction(this.db, () => {
                const latest = this.status(id);
                const consumer = findRun(latest, runId);
                if (consumer.status !== 'running' || consumer.priors_reuse?.some(item => item.artifact_id === artifact.id))
                    return;
                (consumer.priors_reuse ??= []).push({ artifact_id: artifact.id, producer_run_id: artifact.run_id, content_sha256: artifact.sha256 });
                const { continuation: _continuation, orchestration_revision: _revision, ...saved } = latest;
                this.save(saved);
            });
        }
        return { ...artifact, content };
    }
    readProof(run) {
        return {
            reference: run.skill, reads: Object.entries(run.reads).map(([path, sha256]) => ({ path, sha256 })),
            missing: run.skill.required_links.filter(path => !Object.hasOwn(run.reads, path)),
        };
    }
    cliWikiPriors(knowledge) {
        if (!knowledge || (!knowledge.constraints_bound.length && !knowledge.reads.some(item => item.kind === 'wiki')))
            return;
        const project = new Wiki(this.root);
        const global = new Wiki(evolveDir(homedir()));
        const priors = [];
        const scopeFrom = (filters = {}) => wikiLookupScope(Object.fromEntries(Object.entries(filters).filter(([key]) => ['repository', 'task', 'paths', 'categories'].includes(key))));
        const pin = (id, hash, lookup, storageScope, checkScope = true, searchId = '') => {
            const layers = storageScope === 'global' ? [global] : storageScope === 'project' ? [project] : [project, global];
            const pages = layers.map(wiki => ({ page: wiki.getEntry(id), wiki })).filter(item => item.page);
            const selected = pages.find(item => !hash || contentSha256(item.page.body) === hash);
            if (!selected)
                throw new InputError('Wiki evidence changed or disappeared during this Run: ' + id);
            const page = selected.page;
            if (checkScope && page.entry && (page.entry.status !== 'active' || !appliesToContext(page.entry, lookup, page.body))) {
                throw new InputError('Wiki evidence is no longer available in the recorded scope: ' + id);
            }
            const prior = buildWikiPrior(page, page.entry?.mode === 'constraint' ? 'constraint' : 'reference', lookup, searchId);
            return { ...prior, storage_scope: selected.wiki === global ? 'global' : 'project' };
        };
        for (const bound of knowledge.constraints_bound) {
            priors.push(pin(bound.knowledge_id, bound.content_sha256, scopeFrom(bound.lookup_scope), bound.storage_scope, bound.lookup_scope !== undefined));
        }
        for (const read of knowledge.reads) {
            if (read.kind !== 'wiki' || priors.some(item => item.id === read.id))
                continue;
            const search = knowledge.searches.find(item => item.search_id === read.from_search_id);
            if (search && (!['wiki', 'wiki_references', 'context'].includes(search.source) || !search.returned_ids.includes(read.id))) {
                throw new InputError('Wiki read was not returned by its recorded search: ' + read.id);
            }
            const storageScope = search?.filters?.scope === 'project' || search?.filters?.scope === 'global'
                ? search.filters.scope : undefined;
            priors.push(pin(read.id, read.content_sha256, scopeFrom(search?.filters), storageScope, search !== undefined, read.from_search_id ?? ''));
        }
        return priors.length ? priors : undefined;
    }
    outputs(session, run, gates) {
        const directory = this.runDir(session.id, run.id);
        const errors = [];
        errors.push(...run.skill.gates.exit.filter(gate => !gates.includes(gate)).map(gate => 'Required exit gate: ' + gate));
        if (run.status !== 'running')
            errors.push('Complete a running Run');
        for (const item of Object.values(run.assignments ?? {})) {
            if (item.cancellation)
                continue;
            const bytes = item.result && safeFile(directory, item.path);
            if (!item.result || !bytes || workflowHash(bytes) !== item.result.sha256)
                errors.push('Swarm assignment evidence: ' + item.id);
        }
        const trace = safeFile(directory, 'knowledge-reads.json');
        if (trace && run.knowledge_reads)
            errors.push('Select a single Run knowledge receipt source');
        const knowledge = trace ? validateKnowledgeReads(JSON.parse(stripBom(trace.toString('utf8')))) : run.knowledge_reads;
        if (trace && knowledge?.priors_reuse)
            errors.push('Run reuse evidence comes from bound artifact reads');
        const receipt = run.priors_reuse?.length
            ? { ...(knowledge ?? new KnowledgeReads().toJSON()), priors_reuse: run.priors_reuse } : knowledge;
        const reportBytes = safeFile(directory, 'report.md');
        if (reportBytes) {
            const reportMeta = workflowHeader(reportBytes.toString('utf8'));
            if (Array.isArray(reportMeta.next)) {
                for (const item of reportMeta.next) {
                    if (item && typeof item === 'object' && typeof item.command === 'string') {
                        const cmd = item.command;
                        try {
                            bindWorkflowSkill(this.root, cmd);
                        }
                        catch {
                            errors.push('Invalid report.md next command: ' + cmd);
                        }
                    }
                }
            }
        }
        const publications = [];
        for (const slot of run.skill.produces) {
            const isPriorsSlot = slot.alias === 'session-priors' && slot.kind === 'priors' && slot.schema === 'priors/1.0'
                && slot.path === 'outputs/priors.json';
            const priors = isPriorsSlot ? (run.wiki_priors?.length ? run.wiki_priors : this.cliWikiPriors(knowledge)) : undefined;
            const generated = priors?.length ? Buffer.from(JSON.stringify({
                _meta: { alias: slot.alias, kind: slot.kind, schema: slot.schema, role: slot.role },
                source_run_id: run.id,
                lookup_scopes: [...new Map(priors.map(item => [JSON.stringify(item.lookup_scope), item.lookup_scope])).values()],
                wiki: priors,
            })) : undefined;
            let discovered = 0;
            for (const path of generated ? [slot.path] : expandSlot(directory, slot.path)) {
                const bytes = generated ?? safeFile(directory, path);
                if (!bytes)
                    continue;
                discovered++;
                if (bytes.length > MAX_ARTIFACT_BYTES)
                    errors.push('Artifact exceeds the size limit: ' + path);
                const meta = artifactMetadata(path, bytes);
                if (meta.kind !== slot.kind || meta.schema !== slot.schema || meta.role !== slot.role || meta.alias !== slot.alias) {
                    errors.push('Artifact metadata does not match the Skill contract: ' + path);
                }
                if (workflowName(run.task.command).startsWith('ew-odyssey-') && path === 'outputs/session.json' &&
                    workflowRecord(JSON.parse(stripBom(bytes.toString('utf8'))), 'Odyssey checkpoint').current_state !== 'END') {
                    errors.push('Finish the Odyssey domain checkpoint before sealing');
                }
                const artifact = { ...meta, id: 'art-' + randomUUID(), path, run_id: run.id,
                    sha256: workflowHash(bytes), derived_from: run.inputs, status: 'sealed', ...(generated ? { wiki_priors: true } : {}) };
                publications.push({ artifact, bytes });
            }
            if (!discovered && slot.required)
                errors.push('Required artifact: ' + slot.path);
        }
        return { errors, publications, knowledge: receipt };
    }
    check(id, runId, gates) {
        const session = this.status(id);
        const run = findRun(session, runId);
        if (run.status === 'sealed')
            return {
                ...this.packet(session, run), completion_preflight: { ready: false, errors: ['Run is sealed'] },
                knowledge_reads: run.knowledge_reads,
            };
        const { errors, knowledge } = this.outputs(session, run, gates);
        return { ...this.packet(session, run), completion_preflight: { ready: errors.length === 0, errors }, knowledge_reads: knowledge };
    }
    completeRun(id, runId, summary, verdict, gates, change) {
        return this.mutate(id, 'run.complete', change, { runId, summary, verdict, gates }, session => {
            const run = findRun(session, runId);
            changed(runId, change.runRevision, run.revision);
            const { errors, publications, knowledge } = this.outputs(session, run, gates);
            if (errors.length)
                throw new InputError(errors.join('\n'));
            const artifacts = {};
            const aliases = {};
            for (const { artifact, bytes } of publications) {
                this.db.prepare('INSERT INTO artifacts VALUES (?, ?, ?)').run(id, artifact.id, bytes);
                artifacts[artifact.id] = artifact;
                if (artifact.alias)
                    aliases[artifact.alias] = artifact.id;
            }
            Object.assign(session.artifacts, artifacts);
            session.aliases = { ...session.aliases, ...aliases };
            run.status = 'sealed';
            run.revision++;
            run.finished_at = new Date().toISOString();
            run.verdict = verdict;
            run.summary = requireText(summary, 'Run summary');
            const report = safeFile(this.runDir(id, run.id), 'report.md');
            if (report)
                run.closeout_evidence = boundedEvidence(report.toString('utf8'));
            run.knowledge_reads = knowledge;
            delete run.wiki_priors;
            delete run.priors_reuse;
            findStep(session, run.step_id).status = 'completed';
            return { ...this.packet(session, run), artifact_publication: { artifacts, aliases }, knowledge_reads: knowledge };
        });
    }
    transition(id, runId, status, reason, change) {
        const packet = this.mutate(id, 'run.transition', change, { runId, status, reason }, session => {
            const run = findRun(session, runId);
            changed(runId, change.runRevision, run.revision);
            if ((run.status !== 'blocked' && run.status !== 'running') || run.status === status)
                throw new InputError('Invalid Run transition');
            run.status = status;
            run.revision++;
            run.summary = requireText(reason, 'transition reason');
            if (status === 'failed' || status === 'cancelled') {
                run.finished_at = new Date().toISOString();
                findStep(session, run.step_id).status = 'pending';
            }
            return this.packet(session, run);
        });
        if (status === 'cancelled' && !packet.knowledge_reads) {
            const dir = this.runDir(id, runId);
            if (existsSync(dir) && !hasFiles(dir)) {
                rmSync(dir, { recursive: true, force: true, ...RM_RETRY_OPTIONS });
            }
        }
        return packet;
    }
    decide(id, decisionId, verdict, summary, change, options) {
        return this.mutate(id, 'run.decide', change, { decisionId, verdict, summary, ...options }, session => {
            const step = activeDecision(session);
            if (step?.decision_ref !== decisionId)
                throw new InputError('Select the pending decision');
            if (options?.confidence !== undefined && (options.confidence < 0 || options.confidence > 100 || !Number.isFinite(options.confidence))) {
                throw new InputError('Confidence score must be between 0 and 100');
            }
            if (session.policy?.auto_mode && verdict === 'proceed' && options?.confidence !== undefined && options.confidence < 60 && !change.evidence?.length) {
                throw new InputError('Confidence below 60 requires explicit evidence or escalation');
            }
            if (verdict === 'fix' && step.command && /^ew-odyssey-(security|defensive)$/.test(workflowName(step.command))) {
                throw new InputError('Route read-only audit findings to a separate remediation step');
            }
            step.decision = verdict;
            if (options?.confidence !== undefined)
                step.confidence = options.confidence;
            if (verdict === 'proceed' && isDecisionOnlyStep(step)) {
                step.status = 'completed';
            }
            else if (verdict === 'escalate' && isDecisionOnlyStep(step)) {
                step.status = 'completed';
            }
            else if (verdict === 'fix') {
                const decisionIdx = session.steps.indexOf(step);
                if (options?.targetStepId) {
                    const targetIdx = session.steps.findIndex(item => item.id === options.targetStepId);
                    if (targetIdx < 0 || targetIdx > decisionIdx || isDecisionOnlyStep(session.steps[targetIdx])) {
                        throw new InputError('Select a prior executable step to reopen for fixes: ' + options.targetStepId);
                    }
                    for (let i = targetIdx; i <= decisionIdx; i++) {
                        session.steps[i].status = 'pending';
                        delete session.steps[i].decision;
                        delete session.steps[i].confidence;
                    }
                }
                else {
                    if (isDecisionOnlyStep(step)) {
                        throw new InputError('Specify --target-step <step-id> when returning fix from a decision-only step');
                    }
                    step.status = 'pending';
                    delete step.decision;
                    delete step.confidence;
                }
            }
            return { decision_ref: decisionId, verdict, summary, ...(options?.confidence !== undefined ? { confidence: options.confidence } : {}) };
        });
    }
    completeSession(id, change, project = nativeCloseoutProject(this.root)) {
        project = requireText(project, 'source project ID');
        return this.mutate(id, 'session.complete', change, { project }, session => buildAndQueueSessionCloseout(this.db, this.root, session, project));
    }
    team(id, runId, action, assignment, change) {
        return this.mutate(id, 'team.' + action, change, { runId, assignment }, session => applySwarmTeamMutation(session, runId, this.runDir(id, runId), action, assignment, change));
    }
    teamList(id, runId) {
        return Object.values(findRun(this.status(id), runId).assignments ?? {});
    }
    swarmController(id, runId) {
        return materializeSwarmController(this.root, this.brief(id, runId));
    }
    recordKnowledge(id, runId, update) {
        return transaction(this.db, () => {
            const session = this.status(id);
            const run = findRun(session, runId);
            if (run.status !== 'running')
                throw new InputError('Select a running Run for knowledge reads');
            const trace = new KnowledgeReads(run.knowledge_reads);
            update(trace, prior => {
                const hash = contentSha256(prior.content);
                const snapshots = (run.wiki_priors ??= []);
                const existing = snapshots.find(item => item.id === prior.id);
                if (existing && (existing.content_sha256 !== hash || JSON.stringify([existing.mode, existing.scope, existing.categories, existing.repositories]) !==
                    JSON.stringify([prior.mode, prior.scope, prior.categories, prior.repositories]))) {
                    throw new InputError('Wiki evidence changed during this Run: ' + prior.id);
                }
                if (!snapshots.some(item => item.id === prior.id && JSON.stringify(item.lookup_scope) === JSON.stringify(prior.lookup_scope))) {
                    snapshots.push({ ...prior, content_sha256: hash });
                }
            });
            if (run.wiki_priors && Buffer.byteLength(JSON.stringify(run.wiki_priors)) > MAX_ARTIFACT_BYTES) {
                throw new InputError('Wiki snapshot exceeds the Run artifact size limit');
            }
            run.knowledge_reads = trace.toJSON();
            const { continuation: _continuation, orchestration_revision: _revision, ...saved } = session;
            this.save(saved);
            return run.knowledge_reads;
        });
    }
}
