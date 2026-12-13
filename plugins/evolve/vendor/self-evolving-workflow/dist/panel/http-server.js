import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { InputError, NotFoundError } from '../common.js';
import { normalizeCloseoutStateFilter } from '../native-closeout.js';
import { normalizeKnowledgeScope } from './context.js';
import { createPanelServices } from './index.js';
import { normalizeMemoryTierFilter, normalizeRecordKindFilter, } from './kb-service.js';
export const PANEL_API_VERSION = 1;
export const PANEL_TOKEN_ENV = 'EVOLVE_PANEL_TOKEN';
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
];
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const PANEL_CSP = [
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    "connect-src 'self'",
    "img-src 'self' data:",
    "font-src 'self' data:",
    "frame-ancestors 'none'",
].join('; ');
function isLoopbackHostHeader(value) {
    if (!value)
        return true;
    return /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i.test(value.trim());
}
function isAllowedOrigin(origin) {
    try {
        const parsed = new URL(origin);
        return (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
            (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]' || parsed.hostname === '::1');
    }
    catch {
        return false;
    }
}
export function assertLoopbackBindHost(host) {
    const normalized = (host ?? '127.0.0.1').trim();
    if (!normalized || !/^(?:127\.0\.0\.1|localhost|::1|\[::1\])$/i.test(normalized)) {
        throw new InputError(`Panel server only binds to loopback hosts (received: ${host})`);
    }
    return normalized === '[::1]' ? '::1' : normalized;
}
const PANEL_TOKEN_RE = /^[A-Za-z0-9._~-]{32,256}$/;
export function validatePanelToken(raw) {
    if (typeof raw !== 'string' || !PANEL_TOKEN_RE.test(raw)) {
        throw new InputError('Panel token must be 32-256 URL-safe ASCII characters (A-Za-z0-9._~-)');
    }
    return raw;
}
function tokensEqual(expected, candidate) {
    if (!candidate)
        return false;
    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(candidate, 'utf8');
    return a.length === b.length && timingSafeEqual(a, b);
}
function json(res, status, body, extraHeaders) {
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        ...extraHeaders,
    });
    res.end(JSON.stringify(body));
}
function safeHtmlAttribute(value) {
    return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function resolveDefaultHtmlPath() {
    const candidates = [
        fileURLToPath(new URL('../app-panel.html', import.meta.url)),
        fileURLToPath(new URL('../../dist/app-panel.html', import.meta.url)),
    ];
    return candidates.find(candidate => existsSync(candidate));
}
function loadPanelHtml(options, token) {
    let html = options.html;
    if (!html) {
        const targetPath = options.htmlPath ?? resolveDefaultHtmlPath();
        if (!targetPath || !existsSync(targetPath)) {
            throw new NotFoundError('Compiled Evolve Studio bundle (dist/app-panel.html) not found. Run `npm run build` first.');
        }
        html = readFileSync(targetPath, 'utf8');
    }
    const metaTag = `<meta name="evolve-token" content="${safeHtmlAttribute(token)}">\n<meta name="evolve-api-base" content="/api/v1">`;
    if (html.includes('</head>')) {
        return html.replace('</head>', `${metaTag}\n</head>`);
    }
    return `${metaTag}\n${html}`;
}
async function readJsonBody(req) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += buf.length;
        if (size > MAX_BODY_BYTES) {
            throw new InputError('Request body exceeds 2 MiB limit');
        }
        chunks.push(buf);
    }
    const text = Buffer.concat(chunks).toString('utf8').trim();
    if (!text)
        return {};
    let parsed;
    try {
        parsed = JSON.parse(text);
    }
    catch {
        throw new InputError('Invalid JSON request body');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new InputError('JSON body must be an object');
    }
    return parsed;
}
function qStr(url, key) {
    const value = url.searchParams.get(key);
    return value !== null && value !== '' ? value : undefined;
}
function qInt(url, key) {
    const raw = qStr(url, key);
    if (raw === undefined)
        return undefined;
    const num = Number(raw);
    if (!Number.isInteger(num))
        throw new InputError(`${key} must be an integer`);
    return num;
}
function qList(url, key) {
    const all = url.searchParams.getAll(key).flatMap(item => item.split(',')).map(item => item.trim()).filter(Boolean);
    return all.length ? all : undefined;
}
function qBool(url, key) {
    const raw = qStr(url, key);
    if (raw === undefined)
        return undefined;
    return raw === '1' || raw === 'true';
}
function asString(value) {
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}
function asStringArray(value) {
    if (!Array.isArray(value))
        return undefined;
    return value.filter((item) => typeof item === 'string');
}
export function createPanelServer(root, options = {}) {
    const bindHost = assertLoopbackBindHost(options.host);
    const requestedPort = options.port ?? 0;
    if (!Number.isInteger(requestedPort) || requestedPort < 0 || requestedPort > 65535) {
        throw new InputError(`Invalid port: ${requestedPort}`);
    }
    const token = options.token !== undefined
        ? validatePanelToken(options.token)
        : randomBytes(24).toString('hex');
    const services = createPanelServices(root, options);
    const sseClients = new Map();
    let activeUrl = `http://${bindHost === '::1' ? '[::1]' : bindHost}:${requestedPort}`;
    let activePort = requestedPort;
    const broadcastEvent = (eventName, data) => {
        const payload = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
        for (const [client, timer] of [...sseClients.entries()]) {
            try {
                client.write(payload);
            }
            catch {
                clearInterval(timer);
                sseClients.delete(client);
            }
        }
    };
    const unsubscribeAgent = services.manager.getAgentManager().onEvent(event => {
        broadcastEvent('agent', event);
    });
    const getRoutes = new Map([
        ['/api/v1/health', () => ({
                ok: true,
                version: services.manager.version,
                apiVersion: PANEL_API_VERSION,
                capabilities: [...PANEL_API_CAPABILITIES],
            })],
        ['/api/v1/overview', (url, ws) => services.triage.getOverview(normalizeKnowledgeScope(qStr(url, 'scope')), ws)],
        ['/api/v1/workspaces', () => ({ current: services.manager.getRoot(), workspaces: services.manager.listWorkspaces() })],
        ['/api/v1/triage', (url, ws) => services.triage.getTriage(ws, {
                closeoutState: normalizeCloseoutStateFilter(qStr(url, 'closeoutState')),
            })],
        ['/api/v1/kb/list', (url, ws) => services.kb.listRecords({
                scope: normalizeKnowledgeScope(qStr(url, 'scope')),
                kind: qStr(url, 'kind'),
                status: qStr(url, 'status'),
                tier: normalizeMemoryTierFilter(qStr(url, 'tier')),
                recordKind: normalizeRecordKindFilter(qStr(url, 'recordKind')),
                topic: qStr(url, 'topic'),
                tag: qStr(url, 'tag'),
                withinFuzzyId: qStr(url, 'withinFuzzyId'),
                limit: qInt(url, 'limit'),
                page: qInt(url, 'page'),
                includeHistory: qBool(url, 'includeHistory'),
            }, ws)],
        ['/api/v1/kb/search', (url, ws) => services.kb.searchKnowledge({
                query: qStr(url, 'q') ?? '',
                mode: qStr(url, 'mode') ?? 'merged',
                from: qStr(url, 'from'),
                scope: normalizeKnowledgeScope(qStr(url, 'scope')),
                kind: qStr(url, 'kind'),
                tier: normalizeMemoryTierFilter(qStr(url, 'tier')),
                recordKind: normalizeRecordKindFilter(qStr(url, 'recordKind')),
                topic: qStr(url, 'topic'),
                tag: qStr(url, 'tag'),
                withinFuzzyId: qStr(url, 'withinFuzzyId'),
                expandFuzzy: qBool(url, 'expandFuzzy'),
                task: qStr(url, 'task'),
                paths: qList(url, 'path'),
                categories: qList(url, 'category'),
                limit: qInt(url, 'limit'),
                page: qInt(url, 'page'),
                hop: qInt(url, 'hop'),
                trackUsage: qBool(url, 'trackUsage'),
            }, ws)],
        ['/api/v1/kb/item', (url, ws) => services.kb.getDetail(qStr(url, 'id') ?? '', {
                scope: normalizeKnowledgeScope(qStr(url, 'scope')),
                kind: qStr(url, 'kind'),
                resolved: qBool(url, 'resolved'),
                includeMembers: qBool(url, 'includeMembers'),
            }, ws)],
        ['/api/v1/kb/topics', (url, ws) => services.kb.listTopics(normalizeKnowledgeScope(qStr(url, 'scope')), ws)],
        ['/api/v1/wiki/changes', (url, ws) => services.kb.listChanges({
                scope: qStr(url, 'scope') === 'global' ? 'global' : 'project',
                entry: qStr(url, 'entry'),
                id: qStr(url, 'id'),
            }, ws)],
        ['/api/v1/telemetry', (url, ws) => services.kb.telemetry({
                scope: normalizeKnowledgeScope(qStr(url, 'scope')),
                since: qStr(url, 'since'),
                syncLint: qBool(url, 'syncLint'),
            }, ws)],
        ['/api/v1/exporters', (_url, ws) => services.kb.listExporters(ws)],
        ['/api/v1/sessions', (url, ws) => services.sessions.getOverview({
                selectedWorkflowId: qStr(url, 'selectedWorkflowId'),
                allProjects: qBool(url, 'allProjects'),
                limit: qInt(url, 'limit'),
            }, ws)],
        ['/api/v1/sessions/workflow', (url, ws) => services.sessions.getWorkflowSession(qStr(url, 'id') ?? '', ws)],
        ['/api/v1/sessions/artifact', (url, ws) => services.sessions.readWorkflowArtifact(qStr(url, 'sessionId') ?? '', qStr(url, 'artifactId') ?? '', ws)],
        ['/api/v1/sessions/managed', (url, ws) => services.sessions.listManagedAgents({
                provider: qStr(url, 'provider'),
                status: qStr(url, 'status'),
            }, ws)],
        ['/api/v1/sessions/host', (url, ws) => services.sessions.listHostSessions({
                hosts: qList(url, 'host'),
                session: qStr(url, 'session'),
                since: qStr(url, 'since'),
                signalsOnly: qBool(url, 'signalsOnly'),
                allProjects: qBool(url, 'allProjects'),
                limit: qInt(url, 'limit'),
            }, ws)],
        ['/api/v1/sessions/host/search', (url, ws) => services.sessions.searchHostSessions({
                query: qStr(url, 'q'),
                regex: qBool(url, 'regex'),
                hosts: qList(url, 'host'),
                session: qStr(url, 'session'),
                roles: qList(url, 'role'),
                skill: qStr(url, 'skill'),
                signalsOnly: qBool(url, 'signalsOnly'),
                since: qStr(url, 'since'),
                allProjects: qBool(url, 'allProjects'),
                includeTools: qBool(url, 'includeTools'),
                limit: qInt(url, 'limit'),
                page: qInt(url, 'page'),
            }, ws)],
        ['/api/v1/sessions/host/show', (url, ws) => services.sessions.showHostSession({
                session: qStr(url, 'session') ?? '',
                host: qStr(url, 'host'),
                anchor: qStr(url, 'anchor'),
                context: qInt(url, 'context'),
                includeTools: qBool(url, 'includeTools'),
                allProjects: qBool(url, 'allProjects'),
                page: qInt(url, 'page'),
                limit: qInt(url, 'limit'),
            }, ws)],
        ['/api/v1/code/overview', (url, ws) => services.triage.getCodeOverview({
                hubLimit: qInt(url, 'hubLimit'),
                fileLimit: qInt(url, 'fileLimit'),
                edgeLimit: qInt(url, 'edgeLimit'),
            }, ws)],
        ['/api/v1/code/search', (url, ws) => services.triage.searchCode(qStr(url, 'q') ?? '', qInt(url, 'limit') ?? 30, qList(url, 'path'), ws)],
        ['/api/v1/code/symbol', (url, ws) => services.triage.getCodeSymbol(qStr(url, 'id') ?? '', ws)],
        ['/api/v1/code/neighbors', (url, ws) => services.triage.getCodeNeighbors(qStr(url, 'id') ?? '', qStr(url, 'direction') ?? 'callers', qInt(url, 'depth') ?? 1, ws)],
        ['/api/v1/doctor', (_url, ws) => services.triage.doctor(ws)],
    ]);
    const postRoutes = new Map([
        ['/api/v1/workspaces/select', body => ({ current: services.manager.selectWorkspace(asString(body.root) ?? '') })],
        ['/api/v1/reminders/ack', (body, _url, ws) => services.triage.ackReminder(asString(body.id), ws)],
        ['/api/v1/hook-jobs/retry', (body, _url, ws) => services.triage.retryHookJobs(asString(body.id), ws)],
        ['/api/v1/candidates/publish', (body, _url, ws) => services.triage.publishCandidate({
                closeoutId: asString(body.closeoutId) ?? '',
                candidateId: asString(body.candidateId) ?? '',
                title: asString(body.title) ?? '',
                entry: asString(body.entry),
                scope: body.scope === 'global' ? 'global' : 'project',
            }, ws)],
        ['/api/v1/candidates/route', (body, _url, ws) => services.triage.routeCandidate({
                closeoutId: asString(body.closeoutId) ?? '',
                candidateId: asString(body.candidateId) ?? '',
                route: (asString(body.route) ?? 'wiki'),
                status: (asString(body.status) ?? 'routed'),
                skillId: asString(body.skillId),
                designTaskId: asString(body.designTaskId),
                designReceiptId: asString(body.designReceiptId),
                scope: body.scope === 'global' ? 'global' : 'project',
            }, ws)],
        ['/api/v1/kb/episodic', (body, _url, ws) => {
                const { scope: rawScope, ...rest } = body;
                return services.kb.addEpisodic({
                    ...rest,
                    layerScope: rawScope === 'global' ? 'global' : 'project',
                }, ws);
            }],
        ['/api/v1/kb/episodic/update', (body, _url, ws) => services.kb.updateEpisodic(asString(body.id) ?? '', body, ws)],
        ['/api/v1/kb/episodic/delete', (body, _url, ws) => services.kb.deleteEpisodic(asString(body.id) ?? '', body.layerScope === 'global' ? 'global' : body.layerScope === 'project' ? 'project' : undefined, ws)],
        ['/api/v1/kb/feedback', (body, _url, ws) => services.kb.recordFeedback(asString(body.id) ?? '', (asString(body.outcome) ?? 'helpful'), normalizeKnowledgeScope(body.scope), ws)],
        ['/api/v1/kb/consolidate', (body, _url, ws) => {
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
        ['/api/v1/wiki/propose', (body, _url, ws) => services.kb.proposeChange(body, ws)],
        ['/api/v1/wiki/apply', (body, _url, ws) => services.kb.applyChange(asString(body.id) ?? '', {
                scope: body.scope === 'global' ? 'global' : 'project',
                ...(Object.hasOwn(body, 'expectedBaselineSha256')
                    ? { expectedBaselineSha256: body.expectedBaselineSha256 === null ? null : asString(body.expectedBaselineSha256) }
                    : {}),
            }, ws)],
        ['/api/v1/conflicts/resolve', (body, _url, ws) => services.kb.resolveConflict({
                conflictId: asString(body.conflictId) ?? '',
                status: (asString(body.status) ?? 'dismissed'),
                rationale: asString(body.rationale),
                changeId: asString(body.changeId),
            }, ws)],
        ['/api/v1/export', (body, _url, ws) => services.kb.exportKnowledge({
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
        ['/api/v1/sessions/workflow/decide', (body, _url, ws) => services.sessions.decideWorkflowStep(asString(body.sessionId) ?? '', {
                decisionId: asString(body.decisionId) ?? '',
                verdict: (asString(body.verdict) ?? 'proceed'),
                summary: asString(body.summary) ?? '',
                actor: asString(body.actor),
                revision: typeof body.revision === 'number' ? body.revision : undefined,
                evidence: asStringArray(body.evidence),
                targetStepId: asString(body.targetStepId),
                confidence: typeof body.confidence === 'number' ? body.confidence : undefined,
            }, ws)],
        ['/api/v1/sessions/workflow/transition', (body, _url, ws) => services.sessions.transitionWorkflowRun(asString(body.sessionId) ?? '', asString(body.runId) ?? '', {
                status: (asString(body.status) ?? 'cancelled'),
                reason: asString(body.reason) ?? '',
                actor: asString(body.actor),
                revision: typeof body.revision === 'number' ? body.revision : undefined,
                runRevision: typeof body.runRevision === 'number' ? body.runRevision : undefined,
                evidence: asStringArray(body.evidence),
            }, ws)],
        ['/api/v1/sessions/workflow/complete', (body, _url, ws) => services.sessions.completeWorkflowSession(asString(body.sessionId) ?? '', {
                actor: asString(body.actor),
                revision: typeof body.revision === 'number' ? body.revision : undefined,
                evidence: asStringArray(body.evidence),
                project: asString(body.project),
            }, ws)],
        ['/api/v1/sessions/managed', (body, _url, ws) => services.sessions.createManagedAgent({
                provider: asString(body.provider) ?? '',
                mode: asString(body.mode) ?? 'analysis',
                model: asString(body.model),
                worktree: typeof body.worktree === 'boolean' || (body.worktree && typeof body.worktree === 'object')
                    ? body.worktree
                    : undefined,
                cwd: asString(body.cwd),
            }, ws)],
        ['/api/v1/sessions/managed/turn', (body, _url, ws) => services.sessions.sendManagedAgentTurn(asString(body.sessionId) ?? '', {
                prompt: asString(body.prompt) ?? '',
                timeoutMs: typeof body.timeoutMs === 'number' ? body.timeoutMs : undefined,
            }, ws)],
        ['/api/v1/sessions/managed/interrupt', (body, _url, ws) => services.sessions.interruptManagedAgent(asString(body.sessionId) ?? '', asString(body.reason), ws)],
        ['/api/v1/sessions/managed/close', (body, _url, ws) => services.sessions.closeManagedAgent(asString(body.sessionId) ?? '', {
                removeWorktree: body.removeWorktree === true,
                forceWorktree: body.forceWorktree === true,
                deleteBranch: body.deleteBranch !== false,
            }, ws)],
        ['/api/v1/sessions/host/sync', (body, _url, ws) => services.sessions.syncHost(asString(body.host) ?? 'all', asString(body.session), ws)],
        ['/api/v1/sessions/host/harvest', (body, _url, ws) => services.sessions.harvestHostSession(asString(body.sessionId) ?? '', asString(body.host), ws)],
        ['/api/v1/code/rebuild', (body, _url, ws) => services.triage.rebuildCodeGraph(body.mode === 'build' ? 'build' : 'sync', ws)],
        ['/api/v1/hooks/configure', (body, _url, ws) => services.triage.configureHooks({
                host: asString(body.host) ?? 'off',
                scope: body.scope === 'user' ? 'user' : 'project',
            }, ws)],
    ]);
    const server = createServer(async (req, res) => {
        try {
            if (!isLoopbackHostHeader(req.headers.host)) {
                return json(res, 403, { error: 'Non-loopback Host header rejected' });
            }
            const fetchSite = req.headers['sec-fetch-site'];
            if (typeof fetchSite === 'string' && !['same-origin', 'same-site', 'none'].includes(fetchSite)) {
                return json(res, 403, { error: 'Cross-site request rejected' });
            }
            const origin = req.headers.origin;
            if (origin && !isAllowedOrigin(origin)) {
                return json(res, 403, { error: 'Cross-origin request rejected' });
            }
            const url = new URL(req.url ?? '/', 'http://127.0.0.1');
            if (req.method === 'GET' && url.pathname === '/favicon.ico') {
                res.writeHead(204, { 'Cache-Control': 'public, max-age=3600' });
                res.end();
                return;
            }
            if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
                const html = loadPanelHtml(options, token);
                res.writeHead(200, {
                    'Content-Type': 'text/html; charset=utf-8',
                    'Cache-Control': 'no-store',
                    'Content-Security-Policy': PANEL_CSP,
                    'X-Content-Type-Options': 'nosniff',
                });
                res.end(html);
                return;
            }
            if (!url.pathname.startsWith('/api/v1/')) {
                return json(res, 404, { error: 'Not found' });
            }
            const headerToken = typeof req.headers['x-evolve-token'] === 'string' ? req.headers['x-evolve-token'] : undefined;
            const sseToken = url.pathname === '/api/v1/events' ? qStr(url, 'token') : undefined;
            if (!tokensEqual(token, headerToken ?? sseToken)) {
                return json(res, 401, { error: 'Missing or invalid X-Evolve-Token' });
            }
            if (req.method === 'GET' && url.pathname === '/api/v1/events') {
                res.writeHead(200, {
                    'Content-Type': 'text/event-stream; charset=utf-8',
                    'Cache-Control': 'no-cache, no-transform',
                    'Connection': 'keep-alive',
                });
                res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, workspace: services.manager.getRoot() })}\n\n`);
                const timer = setInterval(() => {
                    try {
                        res.write(': keepalive\n\n');
                    }
                    catch {
                        clearInterval(timer);
                        sseClients.delete(res);
                    }
                }, 25_000);
                sseClients.set(res, timer);
                req.on('close', () => {
                    clearInterval(timer);
                    sseClients.delete(res);
                });
                return;
            }
            const workspace = qStr(url, 'workspace');
            if (req.method === 'GET') {
                const handler = getRoutes.get(url.pathname);
                if (!handler)
                    return json(res, 404, { error: 'Not found' });
                const result = await handler(url, workspace);
                return json(res, 200, result);
            }
            if (req.method === 'POST') {
                const handler = postRoutes.get(url.pathname);
                if (!handler)
                    return json(res, 404, { error: 'Not found' });
                const body = await readJsonBody(req);
                const bodyWorkspace = asString(body.workspace) ?? workspace;
                const result = await handler(body, url, bodyWorkspace);
                broadcastEvent('mutation', { path: url.pathname, workspace: services.manager.getRoot() });
                return json(res, 200, result);
            }
            return json(res, 405, { error: 'Method not allowed' });
        }
        catch (error) {
            if (error instanceof InputError) {
                return json(res, 400, { error: error.message });
            }
            if (error instanceof NotFoundError) {
                return json(res, 404, { error: error.message });
            }
            return json(res, 500, { error: error instanceof Error ? error.message : String(error) });
        }
    });
    const handle = {
        server,
        token,
        host: bindHost,
        get port() {
            return activePort;
        },
        get url() {
            return activeUrl;
        },
        services,
        start: () => new Promise((resolveStart, rejectStart) => {
            const onError = (error) => {
                server.off('error', onError);
                rejectStart(error);
            };
            server.once('error', onError);
            server.listen(requestedPort, bindHost, () => {
                server.off('error', onError);
                const addr = server.address();
                activePort = typeof addr === 'object' && addr ? addr.port : requestedPort;
                const hostLabel = bindHost === '::1' ? '[::1]' : bindHost;
                activeUrl = `http://${hostLabel}:${activePort}`;
                resolveStart({ url: activeUrl, host: bindHost, port: activePort, token });
            });
        }),
        close: async () => {
            unsubscribeAgent();
            for (const [client, timer] of sseClients.entries()) {
                clearInterval(timer);
                try {
                    client.destroy();
                }
                catch {
                    // ignore
                }
            }
            sseClients.clear();
            await services.close();
            if (server.listening) {
                server.closeAllConnections?.();
                await new Promise(resolveClose => server.close(() => resolveClose()));
            }
        },
    };
    return handle;
}
