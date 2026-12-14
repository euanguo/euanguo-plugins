import { InputError, NotFoundError } from '../common.js';
import { normalizeCloseoutStateFilter } from '../native-closeout.js';
import { normalizeKnowledgeScope } from './context.js';
import { normalizeMemoryTierFilter, normalizeRecordKindFilter, } from './kb-service.js';
export const PANEL_API_VERSION = 1;
export const PANEL_API_CAPABILITIES = [
    'triage',
    'kb',
    'kb-tiers',
    'kb-consolidate',
    'telemetry',
    'sessions',
    'codegraph',
    'doctor',
    'events',
    'hook-jobs-dismiss',
    'candidates-dismiss',
    'studio-actions',
    'workflow-progress',
    'translate',
];
function toSearchParams(query) {
    if (!query)
        return new URLSearchParams();
    if (query instanceof URL)
        return query.searchParams;
    const params = new URLSearchParams();
    for (const [key, val] of Object.entries(query)) {
        if (val === undefined || val === null || val === '')
            continue;
        if (Array.isArray(val)) {
            for (const item of val) {
                if (item !== undefined && item !== null && String(item) !== '') {
                    params.append(key, String(item));
                }
            }
        }
        else {
            params.set(key, String(val));
        }
    }
    return params;
}
function qStr(params, key) {
    const value = params.get(key);
    return value !== null && value !== '' ? value : undefined;
}
function qInt(params, key) {
    const raw = qStr(params, key);
    if (raw === undefined)
        return undefined;
    const num = Number(raw);
    if (!Number.isInteger(num))
        throw new InputError(`${key} must be an integer`);
    return num;
}
function qList(params, key) {
    const all = params.getAll(key).flatMap(item => item.split(',')).map(item => item.trim()).filter(Boolean);
    return all.length ? all : undefined;
}
function qBool(params, key) {
    const raw = qStr(params, key);
    if (raw === undefined)
        return undefined;
    return raw === '1' || raw === 'true';
}
function asString(value) {
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}
function asOptionalHookJobId(body) {
    if (!Object.hasOwn(body, 'id') || body.id === undefined) {
        return undefined;
    }
    if (typeof body.id !== 'string' || !body.id.trim()) {
        throw new InputError('Expected an exact hook job ID');
    }
    return body.id.trim();
}
function parseCandidateBatchInput(body, options = {}) {
    if (body.candidateId !== undefined && typeof body.candidateId !== 'string') {
        throw new InputError('candidateId must be a string');
    }
    if (body.candidateIds !== undefined && (!Array.isArray(body.candidateIds) || body.candidateIds.some(item => typeof item !== 'string'))) {
        throw new InputError('candidateIds must be an array of candidate IDs');
    }
    if (body.all !== undefined && typeof body.all !== 'boolean') {
        throw new InputError('all must be a boolean');
    }
    if (options.withReason && body.reason !== undefined && body.reason !== null && typeof body.reason !== 'string') {
        throw new InputError('reason must be a string');
    }
    if (body.scope !== undefined && body.scope !== null && body.scope !== '' && body.scope !== 'project' && body.scope !== 'global') {
        throw new InputError('scope must be project or global');
    }
    return {
        closeoutId: asString(body.closeoutId) ?? '',
        ...(body.candidateId !== undefined ? { candidateId: body.candidateId } : {}),
        ...(body.candidateIds !== undefined ? { candidateIds: body.candidateIds } : {}),
        all: body.all === true,
        ...(options.withReason ? { reason: asString(body.reason) } : {}),
        scope: (body.scope === 'global' ? 'global' : 'project'),
    };
}
function asStringArray(value) {
    if (!Array.isArray(value))
        return undefined;
    return value.filter((item) => typeof item === 'string');
}
export function createPanelApiDispatcher(services) {
    const getRoutes = new Map([
        ['/api/v1/health', () => ({
                ok: true,
                version: services.manager.version,
                apiVersion: PANEL_API_VERSION,
                capabilities: [...PANEL_API_CAPABILITIES],
            })],
        ['/api/v1/studio/status', (_params, ws) => services.studio.getStatus(PANEL_API_VERSION, PANEL_API_CAPABILITIES, ws)],
        ['/api/v1/studio/tasks', (_params, ws) => services.studio.getTasksSnapshot(ws)],
        ['/api/v1/studio/prefs', () => services.studio.getPrefs()],
        ['/api/v1/studio/run-file', (params, ws) => services.studio.readRunFile({
                sessionId: qStr(params, 'sessionId') ?? '',
                runId: qStr(params, 'runId') ?? '',
                relativePath: qStr(params, 'relativePath') ?? '',
            }, ws)],
        ['/api/v1/overview', (params, ws) => services.triage.getOverview(normalizeKnowledgeScope(qStr(params, 'scope')), ws)],
        ['/api/v1/workspaces', () => ({ current: services.manager.getRoot(), workspaces: services.manager.listWorkspaces() })],
        ['/api/v1/triage', (params, ws) => services.triage.getTriage(ws, {
                closeoutState: normalizeCloseoutStateFilter(qStr(params, 'closeoutState')),
            })],
        ['/api/v1/kb/list', (params, ws) => services.kb.listRecords({
                scope: normalizeKnowledgeScope(qStr(params, 'scope')),
                kind: qStr(params, 'kind'),
                status: qStr(params, 'status'),
                tier: normalizeMemoryTierFilter(qStr(params, 'tier')),
                recordKind: normalizeRecordKindFilter(qStr(params, 'recordKind')),
                topic: qStr(params, 'topic'),
                tag: qStr(params, 'tag'),
                withinFuzzyId: qStr(params, 'withinFuzzyId'),
                limit: qInt(params, 'limit'),
                page: qInt(params, 'page'),
                includeHistory: qBool(params, 'includeHistory'),
            }, ws)],
        ['/api/v1/kb/search', (params, ws) => services.kb.searchKnowledge({
                query: qStr(params, 'q') ?? '',
                mode: qStr(params, 'mode') ?? 'merged',
                from: qStr(params, 'from'),
                scope: normalizeKnowledgeScope(qStr(params, 'scope')),
                kind: qStr(params, 'kind'),
                tier: normalizeMemoryTierFilter(qStr(params, 'tier')),
                recordKind: normalizeRecordKindFilter(qStr(params, 'recordKind')),
                topic: qStr(params, 'topic'),
                tag: qStr(params, 'tag'),
                withinFuzzyId: qStr(params, 'withinFuzzyId'),
                expandFuzzy: qBool(params, 'expandFuzzy'),
                task: qStr(params, 'task'),
                paths: qList(params, 'path'),
                categories: qList(params, 'category'),
                limit: qInt(params, 'limit'),
                page: qInt(params, 'page'),
                hop: qInt(params, 'hop'),
                trackUsage: qBool(params, 'trackUsage'),
            }, ws)],
        ['/api/v1/kb/item', (params, ws) => services.kb.getDetail(qStr(params, 'id') ?? '', {
                scope: normalizeKnowledgeScope(qStr(params, 'scope')),
                kind: qStr(params, 'kind'),
                resolved: qBool(params, 'resolved'),
                includeMembers: qBool(params, 'includeMembers'),
            }, ws)],
        ['/api/v1/kb/topics', (params, ws) => services.kb.listTopics(normalizeKnowledgeScope(qStr(params, 'scope')), ws)],
        ['/api/v1/wiki/changes', (params, ws) => services.kb.listChanges({
                scope: qStr(params, 'scope') === 'global' ? 'global' : 'project',
                entry: qStr(params, 'entry'),
                id: qStr(params, 'id'),
            }, ws)],
        ['/api/v1/telemetry', (params, ws) => services.kb.telemetry({
                scope: normalizeKnowledgeScope(qStr(params, 'scope')),
                since: qStr(params, 'since'),
                syncLint: qBool(params, 'syncLint'),
            }, ws)],
        ['/api/v1/exporters', (_params, ws) => services.kb.listExporters(ws)],
        ['/api/v1/sessions', (params, ws) => services.sessions.getOverview({
                selectedWorkflowId: qStr(params, 'selectedWorkflowId'),
                allProjects: qBool(params, 'allProjects'),
                limit: qInt(params, 'limit'),
            }, ws)],
        ['/api/v1/sessions/workflow', (params, ws) => services.sessions.getWorkflowSession(qStr(params, 'id') ?? '', ws)],
        ['/api/v1/sessions/artifact', (params, ws) => services.sessions.readWorkflowArtifact(qStr(params, 'sessionId') ?? '', qStr(params, 'artifactId') ?? '', ws)],
        ['/api/v1/sessions/managed', (params, ws) => services.sessions.listManagedAgents({
                provider: qStr(params, 'provider'),
                status: qStr(params, 'status'),
            }, ws)],
        ['/api/v1/sessions/host', (params, ws) => services.sessions.listHostSessions({
                hosts: qList(params, 'host'),
                session: qStr(params, 'session'),
                since: qStr(params, 'since'),
                signalsOnly: qBool(params, 'signalsOnly'),
                allProjects: qBool(params, 'allProjects'),
                limit: qInt(params, 'limit'),
            }, ws)],
        ['/api/v1/sessions/host/search', (params, ws) => services.sessions.searchHostSessions({
                query: qStr(params, 'q'),
                regex: qBool(params, 'regex'),
                hosts: qList(params, 'host'),
                session: qStr(params, 'session'),
                roles: qList(params, 'role'),
                skill: qStr(params, 'skill'),
                signalsOnly: qBool(params, 'signalsOnly'),
                since: qStr(params, 'since'),
                allProjects: qBool(params, 'allProjects'),
                includeTools: qBool(params, 'includeTools'),
                limit: qInt(params, 'limit'),
                page: qInt(params, 'page'),
            }, ws)],
        ['/api/v1/sessions/host/show', (params, ws) => services.sessions.showHostSession({
                session: qStr(params, 'session') ?? '',
                host: qStr(params, 'host'),
                anchor: qStr(params, 'anchor'),
                context: qInt(params, 'context'),
                includeTools: qBool(params, 'includeTools'),
                allProjects: qBool(params, 'allProjects'),
                page: qInt(params, 'page'),
                limit: qInt(params, 'limit'),
            }, ws)],
        ['/api/v1/code/overview', (params, ws) => services.triage.getCodeOverview({
                hubLimit: qInt(params, 'hubLimit'),
                fileLimit: qInt(params, 'fileLimit'),
                edgeLimit: qInt(params, 'edgeLimit'),
            }, ws)],
        ['/api/v1/code/search', (params, ws) => services.triage.searchCode(qStr(params, 'q') ?? '', qInt(params, 'limit') ?? 30, qList(params, 'path'), ws)],
        ['/api/v1/code/symbol', (params, ws) => services.triage.getCodeSymbol(qStr(params, 'id') ?? '', ws)],
        ['/api/v1/code/neighbors', (params, ws) => services.triage.getCodeNeighbors(qStr(params, 'id') ?? '', qStr(params, 'direction') ?? 'callers', qInt(params, 'depth') ?? 1, ws)],
        ['/api/v1/doctor', (_params, ws) => services.triage.doctor(ws)],
    ]);
    const nonMutatingPostPaths = new Set([
        '/api/v1/studio/workflow-progress',
        '/api/v1/studio/run-file',
        '/api/v1/studio/translate',
        '/api/v1/studio/resolve-file',
        '/api/v1/studio/prefs',
        '/api/v1/studio/tasks/clear',
    ]);
    const postRoutes = new Map([
        ['/api/v1/studio/action', (body, _params, ws) => services.studio.runAction(body, ws)],
        ['/api/v1/studio/action/start', (body, _params, ws) => services.studio.startAction(body, ws)],
        ['/api/v1/studio/tasks/cancel', (body, _params, ws) => services.studio.cancelTask(asString(body.taskId) ?? '', ws)],
        ['/api/v1/studio/tasks/clear', (_body, _params, ws) => services.studio.clearTasks(ws)],
        ['/api/v1/studio/prefs', body => services.studio.setPref(asString(body.key) ?? '', body.value)],
        ['/api/v1/studio/workflow-progress', (body, _params, ws) => services.studio.getWorkflowProgress(body, ws)],
        ['/api/v1/studio/run-file', (body, _params, ws) => services.studio.readRunFile({
                sessionId: asString(body.sessionId) ?? '',
                runId: asString(body.runId) ?? '',
                relativePath: asString(body.relativePath) ?? '',
            }, ws)],
        ['/api/v1/studio/translate', (body, _params, ws) => services.studio.translateText({
                text: typeof body.text === 'string' ? body.text : '',
                targetLang: asString(body.targetLang) ?? 'zh-CN',
                title: asString(body.title),
            }, ws)],
        ['/api/v1/studio/resolve-file', (body, _params, ws) => services.studio.resolveFile(asString(body.path) ?? '', asString(body.basePath), ws)],
        ['/api/v1/workspaces/select', body => ({ current: services.manager.selectWorkspace(asString(body.root) ?? '') })],
        ['/api/v1/reminders/ack', (body, _params, ws) => services.triage.ackReminder(asString(body.id), ws)],
        ['/api/v1/hook-jobs/retry', (body, _params, ws) => services.triage.retryHookJobs(asOptionalHookJobId(body), ws)],
        ['/api/v1/hook-jobs/dismiss', (body, _params, ws) => services.triage.dismissHookJobs(asOptionalHookJobId(body), ws)],
        ['/api/v1/hook-jobs/restore', (body, _params, ws) => services.triage.restoreHookJobs(asOptionalHookJobId(body), ws, { startWorker: body.run !== false })],
        ['/api/v1/candidates/publish', (body, _params, ws) => services.triage.publishCandidate({
                closeoutId: asString(body.closeoutId) ?? '',
                candidateId: asString(body.candidateId) ?? '',
                title: asString(body.title) ?? '',
                entry: asString(body.entry),
                scope: body.scope === 'global' ? 'global' : 'project',
            }, ws)],
        ['/api/v1/candidates/route', (body, _params, ws) => {
                if (body.reason !== undefined && body.reason !== null && typeof body.reason !== 'string') {
                    throw new InputError('reason must be a string');
                }
                return services.triage.routeCandidate({
                    closeoutId: asString(body.closeoutId) ?? '',
                    candidateId: asString(body.candidateId) ?? '',
                    route: (asString(body.route) ?? 'wiki'),
                    status: (asString(body.status) ?? 'routed'),
                    skillId: asString(body.skillId),
                    designTaskId: asString(body.designTaskId),
                    designReceiptId: asString(body.designReceiptId),
                    reason: asString(body.reason),
                    scope: body.scope === 'global' ? 'global' : 'project',
                }, ws);
            }],
        ['/api/v1/candidates/dismiss', (body, _params, ws) => services.triage.dismissCandidates(parseCandidateBatchInput(body, { withReason: true }), ws)],
        ['/api/v1/candidates/restore', (body, _params, ws) => services.triage.restoreCandidates(parseCandidateBatchInput(body), ws)],
        ['/api/v1/kb/episodic', (body, _params, ws) => {
                const { scope: rawScope, ...rest } = body;
                return services.kb.addEpisodic({
                    ...rest,
                    layerScope: rawScope === 'global' ? 'global' : 'project',
                }, ws);
            }],
        ['/api/v1/kb/episodic/update', (body, _params, ws) => services.kb.updateEpisodic(asString(body.id) ?? '', body, ws)],
        ['/api/v1/kb/episodic/delete', (body, _params, ws) => services.kb.deleteEpisodic(asString(body.id) ?? '', body.layerScope === 'global' ? 'global' : body.layerScope === 'project' ? 'project' : undefined, ws)],
        ['/api/v1/kb/feedback', (body, _params, ws) => services.kb.recordFeedback(asString(body.id) ?? '', (asString(body.outcome) ?? 'helpful'), normalizeKnowledgeScope(body.scope), ws)],
        ['/api/v1/kb/consolidate', (body, _params, ws) => {
                const rawScope = body.scope;
                if (rawScope !== undefined && rawScope !== null && rawScope !== '' && rawScope !== 'project' && rawScope !== 'global') {
                    throw new InputError('scope must be project or global');
                }
                if (body.mode !== undefined && (typeof body.mode !== 'string' || !body.mode.trim())) {
                    throw new InputError('Invalid consolidate mode (expected auto, extractive or llm)');
                }
                if (body.dryRun !== undefined && typeof body.dryRun !== 'boolean') {
                    throw new InputError('dryRun must be a boolean');
                }
                if (body.forceFold !== undefined && typeof body.forceFold !== 'boolean') {
                    throw new InputError('forceFold must be a boolean');
                }
                if (body.minClusterSize !== undefined && typeof body.minClusterSize !== 'number') {
                    throw new InputError('minClusterSize must be an integer between 2 and 50');
                }
                if (body.maxFuzzyParents !== undefined && typeof body.maxFuzzyParents !== 'number') {
                    throw new InputError('maxFuzzyParents must be an integer between 1 and 10');
                }
                return services.kb.consolidate({
                    scope: rawScope === 'global' ? 'global' : 'project',
                    mode: typeof body.mode === 'string' ? body.mode.trim() : undefined,
                    dryRun: body.dryRun === true,
                    minClusterSize: body.minClusterSize,
                    maxFuzzyParents: body.maxFuzzyParents,
                    forceFold: body.forceFold === true,
                }, ws);
            }],
        ['/api/v1/wiki/propose', (body, _params, ws) => services.kb.proposeChange(body, ws)],
        ['/api/v1/wiki/apply', (body, _params, ws) => services.kb.applyChange(asString(body.id) ?? '', {
                scope: body.scope === 'global' ? 'global' : 'project',
                ...(Object.hasOwn(body, 'expectedBaselineSha256')
                    ? { expectedBaselineSha256: body.expectedBaselineSha256 === null ? null : asString(body.expectedBaselineSha256) }
                    : {}),
            }, ws)],
        ['/api/v1/conflicts/resolve', (body, _params, ws) => services.kb.resolveConflict({
                conflictId: asString(body.conflictId) ?? '',
                status: (asString(body.status) ?? 'dismissed'),
                rationale: asString(body.rationale),
                changeId: asString(body.changeId),
            }, ws)],
        ['/api/v1/export', (body, _params, ws) => services.kb.exportKnowledge({
                target: asString(body.target),
                scope: normalizeKnowledgeScope(body.scope),
                kind: asString(body.kind),
                categories: asStringArray(body.categories),
                since: asString(body.since),
                includeDeprecated: body.includeDeprecated === true,
                dryRun: body.dryRun === true,
                targetProfile: asString(body.targetProfile),
                out: asString(body.out),
            }, ws)],
        ['/api/v1/sessions/workflow/decide', (body, _params, ws) => services.sessions.decideWorkflowStep(asString(body.sessionId) ?? '', {
                decisionId: asString(body.decisionId) ?? '',
                verdict: (asString(body.verdict) ?? 'proceed'),
                summary: asString(body.summary) ?? '',
                actor: asString(body.actor),
                revision: typeof body.revision === 'number' ? body.revision : undefined,
                evidence: asStringArray(body.evidence),
                targetStepId: asString(body.targetStepId),
                confidence: typeof body.confidence === 'number' ? body.confidence : undefined,
            }, ws)],
        ['/api/v1/sessions/workflow/transition', (body, _params, ws) => services.sessions.transitionWorkflowRun(asString(body.sessionId) ?? '', asString(body.runId) ?? '', {
                status: (asString(body.status) ?? 'cancelled'),
                reason: asString(body.reason) ?? '',
                actor: asString(body.actor),
                revision: typeof body.revision === 'number' ? body.revision : undefined,
                runRevision: typeof body.runRevision === 'number' ? body.runRevision : undefined,
                evidence: asStringArray(body.evidence),
            }, ws)],
        ['/api/v1/sessions/workflow/complete', (body, _params, ws) => services.sessions.completeWorkflowSession(asString(body.sessionId) ?? '', {
                actor: asString(body.actor),
                revision: typeof body.revision === 'number' ? body.revision : undefined,
                evidence: asStringArray(body.evidence),
                project: asString(body.project),
            }, ws)],
        ['/api/v1/sessions/managed', (body, _params, ws) => services.sessions.createManagedAgent({
                provider: asString(body.provider) ?? '',
                mode: asString(body.mode) ?? 'analysis',
                model: asString(body.model),
                worktree: typeof body.worktree === 'boolean' || (body.worktree && typeof body.worktree === 'object')
                    ? body.worktree
                    : undefined,
                cwd: asString(body.cwd),
            }, ws)],
        ['/api/v1/sessions/managed/turn', (body, _params, ws) => services.sessions.sendManagedAgentTurn(asString(body.sessionId) ?? '', {
                prompt: asString(body.prompt) ?? '',
                timeoutMs: typeof body.timeoutMs === 'number' ? body.timeoutMs : undefined,
            }, ws)],
        ['/api/v1/sessions/managed/interrupt', (body, _params, ws) => services.sessions.interruptManagedAgent(asString(body.sessionId) ?? '', asString(body.reason), ws)],
        ['/api/v1/sessions/managed/close', (body, _params, ws) => services.sessions.closeManagedAgent(asString(body.sessionId) ?? '', {
                removeWorktree: body.removeWorktree === true,
                forceWorktree: body.forceWorktree === true,
                deleteBranch: body.deleteBranch !== false,
            }, ws)],
        ['/api/v1/sessions/host/sync', (body, _params, ws) => services.sessions.syncHost(asString(body.host) ?? 'all', asString(body.session), ws)],
        ['/api/v1/sessions/host/harvest', (body, _params, ws) => services.sessions.harvestHostSession(asString(body.sessionId) ?? '', asString(body.host), ws)],
        ['/api/v1/code/rebuild', (body, _params, ws) => services.triage.rebuildCodeGraph(body.mode === 'build' ? 'build' : 'sync', ws)],
        ['/api/v1/hooks/configure', (body, _params, ws) => services.triage.configureHooks({
                host: asString(body.host) ?? 'off',
                scope: body.scope === 'user' ? 'user' : 'project',
            }, ws)],
    ]);
    return {
        async dispatch(input) {
            try {
                const cleanPath = String(input.path || '').split('?')[0];
                const params = toSearchParams(input.query);
                if (input.path.includes('?')) {
                    const inlineQuery = new URL(input.path, 'http://127.0.0.1').searchParams;
                    for (const [k, v] of inlineQuery.entries()) {
                        if (!params.has(k))
                            params.append(k, v);
                    }
                }
                const queryWs = qStr(params, 'workspace');
                if (input.method === 'GET') {
                    const handler = getRoutes.get(cleanPath);
                    if (!handler)
                        return { status: 404, data: { error: 'Not found' } };
                    const ws = input.workspace ?? queryWs;
                    const data = await handler(params, ws);
                    return { status: 200, data };
                }
                if (input.method === 'POST') {
                    const handler = postRoutes.get(cleanPath);
                    if (!handler)
                        return { status: 404, data: { error: 'Not found' } };
                    const body = input.body ?? {};
                    const ws = asString(body.workspace) ?? input.workspace ?? queryWs;
                    const data = await handler(body, params, ws);
                    return {
                        status: 200,
                        data,
                        mutated: !nonMutatingPostPaths.has(cleanPath),
                    };
                }
                return { status: 405, data: { error: 'Method not allowed' } };
            }
            catch (error) {
                if (error instanceof InputError) {
                    return { status: 400, data: { error: error.message } };
                }
                if (error instanceof NotFoundError) {
                    return { status: 404, data: { error: error.message } };
                }
                return { status: 500, data: { error: error instanceof Error ? error.message : String(error) } };
            }
        },
    };
}
