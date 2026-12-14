import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE, } from '@modelcontextprotocol/ext-apps/server';
import { z } from 'zod';
import { EVOLVE_DIR } from './common.js';
import { readCliPackageVersion } from './cli/options.js';
import { createPanelApiDispatcher } from './panel/api-router.js';
import { normalizeKnowledgeScope } from './panel/context.js';
import { createPanelServer } from './panel/http-server.js';
import { createPanelServices } from './panel/index.js';
export const PANEL_RESOURCE_URI = 'ui://evolve/panel.html';
export const MODEL_VISIBLE_TOOLS = [
    'evolve_open_workspace',
    'evolve_open_knowledge_item',
    'evolve_open_session',
];
function resolveDefaultHtmlPath() {
    const envPath = process.env.EVOLVE_APP_HTML?.trim();
    if (envPath && existsSync(envPath))
        return envPath;
    const candidates = [
        fileURLToPath(new URL('./app-panel.html', import.meta.url)),
        fileURLToPath(new URL('../dist/app-panel.html', import.meta.url)),
    ];
    return candidates.find(candidate => existsSync(candidate));
}
function readAppHtml(options) {
    if (options.html)
        return options.html;
    const targetPath = options.htmlPath ?? resolveDefaultHtmlPath();
    if (!targetPath || !existsSync(targetPath)) {
        throw new Error('Compiled Evolve Studio bundle (dist/app-panel.html) not found. Run `npm run build` first.');
    }
    return readFileSync(targetPath, 'utf8');
}
function openExternalBrowser(url) {
    if (process.env.EVOLVE_NO_BROWSER === '1')
        return;
    try {
        if (process.platform === 'win32') {
            const child = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], {
                detached: true,
                stdio: 'ignore',
            });
            child.unref();
            return;
        }
        const opener = process.platform === 'darwin' ? 'open' : 'xdg-open';
        const child = spawn(opener, [url], {
            detached: true,
            stdio: 'ignore',
        });
        child.unref();
    }
    catch {
        // Non-fatal: still return the loopback URL in tool output
    }
}
function toToolSuccess(data) {
    const payload = data === undefined ? { ok: true } : data;
    const isPlainObject = payload !== null && typeof payload === 'object' && !Array.isArray(payload);
    return {
        content: [{ type: 'text', text: JSON.stringify(payload) }],
        ...(isPlainObject ? { structuredContent: payload } : {}),
    };
}
function toToolError(error) {
    return {
        isError: true,
        content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }],
    };
}
export function createEvolveMcpServer(options = {}) {
    const root = options.root ?? process.env.EVOLVE_WORKSPACE ?? process.cwd();
    const globalRoot = options.globalRoot ?? join(homedir(), EVOLVE_DIR);
    const version = readCliPackageVersion();
    const services = createPanelServices(root, { ...options, globalRoot });
    const dispatcher = createPanelApiDispatcher(services);
    // Lazy loopback web workbench fallback for non-UI MCP hosts (Claude Code CLI, Codex CLI, etc.)
    let webFallbackHandle = null;
    let webFallbackStartPromise = null;
    async function ensureWebFallbackUrl(queryParams) {
        if (!webFallbackStartPromise) {
            webFallbackStartPromise = (async () => {
                const handle = createPanelServer(services.manager.getRoot(), {
                    host: '127.0.0.1',
                    port: 0,
                    globalRoot,
                    html: options.html,
                    htmlPath: options.htmlPath,
                    services,
                });
                webFallbackHandle = handle;
                const started = await handle.start();
                return started.url;
            })();
        }
        const baseUrl = await webFallbackStartPromise;
        const params = new URLSearchParams();
        for (const [k, v] of Object.entries(queryParams ?? {})) {
            if (v)
                params.set(k, v);
        }
        const qs = params.toString();
        return qs ? `${baseUrl}/?${qs}` : `${baseUrl}/`;
    }
    const server = new McpServer({ name: 'evolve-studio', version }, { capabilities: { tools: {}, resources: {} } });
    const resourceUiMeta = {
        prefersBorder: false,
        csp: {
            connectDomains: [],
            resourceDomains: [],
        },
    };
    registerAppResource(server, 'Evolve Studio', PANEL_RESOURCE_URI, {
        description: 'Evolve knowledge governance, telemetry, CodeGraph, and unified session workbench',
        mimeType: RESOURCE_MIME_TYPE,
        _meta: {
            ui: resourceUiMeta,
        },
    }, async () => ({
        contents: [{
                uri: PANEL_RESOURCE_URI,
                mimeType: RESOURCE_MIME_TYPE,
                text: readAppHtml(options),
                _meta: {
                    ui: resourceUiMeta,
                },
            }],
    }));
    // 1. Minimal Model-Visible Entrypoints (strictly 3 lightweight open_* tools exposed to the LLM)
    registerAppTool(server, 'evolve_open_workspace', {
        title: 'Open Evolve Studio',
        description: 'Open Evolve Studio workbench (Antigravity MCP App side pane/global view, or loopback browser fallback for Claude Code/Codex via openBrowser=true) for triage, KB, telemetry, sessions, CodeGraph, and doctor.',
        inputSchema: {
            tab: z.enum(['triage', 'kb', 'telemetry', 'sessions', 'codegraph', 'doctor', 'plugins']).optional(),
            workspace: z.string().optional(),
            openBrowser: z.boolean().optional(),
        },
        annotations: { readOnlyHint: true, openWorldHint: false },
        _meta: {
            ui: {
                resourceUri: PANEL_RESOURCE_URI,
                visibility: ['model', 'app'],
            },
            'com.google.antigravity/ui': {
                entrypoints: [
                    { type: 'aux_pane', title: 'Evolve Studio' },
                    { type: 'global', title: 'Evolve Studio' },
                ],
            },
        },
    }, async (args) => {
        try {
            const ws = args?.workspace ? services.manager.selectWorkspace(args.workspace) : services.manager.getRoot();
            const overview = await services.triage.getOverview('local', ws);
            const rawTab = args?.tab ?? 'triage';
            const tab = rawTab === 'plugins' ? 'doctor' : rawTab;
            const launchWeb = args?.openBrowser === true || process.env.EVOLVE_MCP_WEB_FALLBACK === '1';
            let webUrl;
            if (launchWeb) {
                webUrl = await ensureWebFallbackUrl({ tab });
                if (args?.openBrowser === true)
                    openExternalBrowser(webUrl);
            }
            const summaryText = [
                `Opened Evolve Studio (${tab}) for workspace ${overview.root}`,
                `pending changes: ${overview.counts.pendingChanges}, open conflicts: ${overview.counts.openConflicts}, open reminders: ${overview.counts.openReminders}, KB: ${overview.counts.constraints}C/${overview.counts.references}R/${overview.counts.episodic}E`,
                webUrl ? `Loopback web workbench: ${webUrl}` : 'Tip: For non-UI CLI hosts (Claude Code / Codex), pass openBrowser=true or run `evolve kb ui --open`.',
            ].join(' — ');
            return {
                content: [{ type: 'text', text: summaryText }],
                structuredContent: {
                    tab,
                    workspace: overview.root,
                    counts: overview.counts,
                    ...(webUrl ? { webUrl } : {}),
                },
            };
        }
        catch (err) {
            return toToolError(err);
        }
    });
    registerAppTool(server, 'evolve_open_knowledge_item', {
        title: 'Open Knowledge Item in Evolve Studio',
        description: 'Open Evolve Studio focused on a specific knowledge entry or memory ID (supports Antigravity MCP App and optional browser fallback via openBrowser=true).',
        inputSchema: {
            id: z.string().optional(),
            kind: z.enum(['episodic', 'reference', 'constraint']).optional(),
            scope: z.enum(['project', 'global', 'local']).optional(),
            workspace: z.string().optional(),
            openBrowser: z.boolean().optional(),
        },
        annotations: { readOnlyHint: true, openWorldHint: false },
        _meta: {
            ui: {
                resourceUri: PANEL_RESOURCE_URI,
                visibility: ['model', 'app'],
            },
        },
    }, async (args) => {
        try {
            const ws = args?.workspace ? services.manager.selectWorkspace(args.workspace) : services.manager.getRoot();
            const launchWeb = args?.openBrowser === true || process.env.EVOLVE_MCP_WEB_FALLBACK === '1';
            if (args?.id) {
                const detail = services.kb.getDetail(args.id, { scope: args.scope ?? 'local', kind: args.kind }, ws);
                let webUrl;
                if (launchWeb) {
                    webUrl = await ensureWebFallbackUrl({ tab: 'kb', itemId: detail.record.id });
                    if (args?.openBrowser === true)
                        openExternalBrowser(webUrl);
                }
                return {
                    content: [{
                            type: 'text',
                            text: `Opened knowledge item ${detail.record.id} (${detail.record.title}) in Evolve Studio.${webUrl ? ` Web UI: ${webUrl}` : ''}`,
                        }],
                    structuredContent: {
                        tab: 'kb',
                        workspace: ws,
                        itemId: detail.record.id,
                        ...(webUrl ? { webUrl } : {}),
                    },
                };
            }
            let webUrl;
            if (launchWeb) {
                webUrl = await ensureWebFallbackUrl({ tab: 'kb' });
                if (args?.openBrowser === true)
                    openExternalBrowser(webUrl);
            }
            return {
                content: [{ type: 'text', text: `Opened Knowledge Base view in Evolve Studio (${ws}).${webUrl ? ` Web UI: ${webUrl}` : ''}` }],
                structuredContent: { tab: 'kb', workspace: ws, ...(webUrl ? { webUrl } : {}) },
            };
        }
        catch (err) {
            return toToolError(err);
        }
    });
    registerAppTool(server, 'evolve_open_session', {
        title: 'Open Session in Evolve Studio',
        description: 'Open Evolve Studio focused on a Workflow Session, Managed Agent session, or Host Transcript (supports Antigravity MCP App and optional browser fallback via openBrowser=true).',
        inputSchema: {
            sessionId: z.string().optional(),
            tier: z.enum(['workflow', 'managed', 'host']).optional(),
            workspace: z.string().optional(),
            openBrowser: z.boolean().optional(),
        },
        annotations: { readOnlyHint: true, openWorldHint: false },
        _meta: {
            ui: {
                resourceUri: PANEL_RESOURCE_URI,
                visibility: ['model', 'app'],
            },
        },
    }, async (args) => {
        try {
            const ws = args?.workspace ? services.manager.selectWorkspace(args.workspace) : services.manager.getRoot();
            const launchWeb = args?.openBrowser === true || process.env.EVOLVE_MCP_WEB_FALLBACK === '1';
            let webUrl;
            if (launchWeb) {
                webUrl = await ensureWebFallbackUrl({
                    tab: 'sessions',
                    sessionId: args?.sessionId,
                    tier: args?.tier,
                });
                if (args?.openBrowser === true)
                    openExternalBrowser(webUrl);
            }
            return {
                content: [{
                        type: 'text',
                        text: (args?.sessionId
                            ? `Opened ${args.tier ?? 'workflow'} session ${args.sessionId} in Evolve Studio.`
                            : `Opened Sessions view in Evolve Studio (${ws}).`) + (webUrl ? ` Web UI: ${webUrl}` : ''),
                    }],
                structuredContent: {
                    tab: 'sessions',
                    workspace: ws,
                    ...(args?.sessionId ? { sessionId: args.sessionId } : {}),
                    ...(args?.tier ? { sessionTier: args.tier } : {}),
                    ...(webUrl ? { webUrl } : {}),
                },
            };
        }
        catch (err) {
            return toToolError(err);
        }
    });
    // 2. App-Only Unified Proxy + Legacy Governance Tools (hidden from model)
    function registerAppOnly(name, description, inputSchema, handler, readOnly = false) {
        const concreteSchema = inputSchema;
        registerAppTool(server, name, {
            description,
            inputSchema: concreteSchema,
            annotations: { readOnlyHint: readOnly, openWorldHint: false },
            _meta: {
                ui: {
                    resourceUri: PANEL_RESOURCE_URI,
                    visibility: ['app'],
                },
            },
        }, async (args) => {
            try {
                const parsed = z.object(inputSchema).parse(args ?? {});
                const data = await handler(parsed);
                return toToolSuccess(data);
            }
            catch (err) {
                return toToolError(err);
            }
        });
    }
    // Unified in-process proxy giving MCP App UI 100% parity with /api/v1/* and /api/v1/studio/*
    registerAppOnly('evolve_app_http_proxy', 'Dispatch whitelisted /api/v1/* panel request in-process', {
        method: z.enum(['GET', 'POST']),
        path: z.string(),
        query: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.array(z.string())])).optional(),
        body: z.record(z.string(), z.unknown()).optional(),
        workspace: z.string().optional(),
    }, async (args) => dispatcher.dispatch({
        method: args.method,
        path: args.path,
        query: args.query,
        body: args.body,
        workspace: args.workspace,
    }));
    // Preserve full suite of explicit app-only tools for backward compatibility
    registerAppOnly('evolve_app_overview', 'Load workspace overview and counts', {
        scope: z.enum(['project', 'global', 'local']).optional(),
        workspace: z.string().optional(),
    }, args => services.triage.getOverview(normalizeKnowledgeScope(args.scope), args.workspace), true);
    registerAppOnly('evolve_app_workspace_select', 'Switch active workspace', {
        root: z.string(),
    }, args => ({ current: services.manager.selectWorkspace(args.root) }));
    registerAppOnly('evolve_app_triage', 'Load triage inbox', {
        closeoutState: z.enum(['all', 'open', 'pending', 'running', 'failed', 'done']).optional(),
        workspace: z.string().optional(),
    }, args => services.triage.getTriage(args.workspace, { closeoutState: args.closeoutState }), true);
    registerAppOnly('evolve_app_reminder_ack', 'Acknowledge reminder', {
        id: z.string().optional(),
        workspace: z.string().optional(),
    }, args => services.triage.ackReminder(args.id, args.workspace));
    registerAppOnly('evolve_app_hook_retry', 'Retry failed hook jobs', {
        id: z.string().optional(),
        workspace: z.string().optional(),
    }, args => services.triage.retryHookJobs(args.id, args.workspace));
    registerAppOnly('evolve_app_hook_dismiss', 'Dismiss pending or failed hook jobs', {
        id: z.string().optional(),
        workspace: z.string().optional(),
    }, args => services.triage.dismissHookJobs(args.id, args.workspace));
    registerAppOnly('evolve_app_hook_restore', 'Restore dismissed hook jobs and re-queue them', {
        id: z.string().optional(),
        run: z.boolean().optional(),
        workspace: z.string().optional(),
    }, args => services.triage.restoreHookJobs(args.id, args.workspace, { startWorker: args.run !== false }));
    registerAppOnly('evolve_app_candidate_publish', 'Publish closeout candidate as reference', {
        closeoutId: z.string(),
        candidateId: z.string(),
        title: z.string(),
        entry: z.string().optional(),
        scope: z.enum(['project', 'global']).optional(),
        workspace: z.string().optional(),
    }, args => services.triage.publishCandidate(args, args.workspace));
    registerAppOnly('evolve_app_candidate_route', 'Record closeout candidate route decision', {
        closeoutId: z.string(),
        candidateId: z.string(),
        route: z.enum(['wiki', 'skill-addition', 'skill-design', 'deterministic-check', 'dismissed']),
        status: z.enum(['routed', 'applied', 'rolled_back', 'dismissed']),
        skillId: z.string().optional(),
        designTaskId: z.string().optional(),
        designReceiptId: z.string().optional(),
        reason: z.string().optional(),
        scope: z.enum(['project', 'global']).optional(),
        workspace: z.string().optional(),
    }, args => services.triage.routeCandidate(args, args.workspace));
    registerAppOnly('evolve_app_candidate_dismiss', 'Dismiss one or more closeout candidates', {
        closeoutId: z.string(),
        candidateId: z.string().optional(),
        candidateIds: z.array(z.string()).optional(),
        all: z.boolean().optional(),
        reason: z.string().optional(),
        scope: z.enum(['project', 'global']).optional(),
        workspace: z.string().optional(),
    }, args => services.triage.dismissCandidates(args, args.workspace));
    registerAppOnly('evolve_app_candidate_restore', 'Restore dismissed closeout candidates back to pending', {
        closeoutId: z.string(),
        candidateId: z.string().optional(),
        candidateIds: z.array(z.string()).optional(),
        all: z.boolean().optional(),
        scope: z.enum(['project', 'global']).optional(),
        workspace: z.string().optional(),
    }, args => services.triage.restoreCandidates(args, args.workspace));
    registerAppOnly('evolve_app_kb_list', 'List knowledge items', {
        scope: z.enum(['project', 'global', 'local']).optional(),
        kind: z.enum(['episodic', 'reference', 'constraint']).optional(),
        status: z.enum(['active', 'deprecated', 'needs_review', 'all']).optional(),
        tier: z.enum(['hot', 'warm', 'fuzzy', 'deep', 'top', 'all']).optional(),
        recordKind: z.enum(['atomic', 'fuzzy']).optional(),
        topic: z.string().optional(),
        tag: z.string().optional(),
        withinFuzzyId: z.string().optional(),
        limit: z.number().optional(),
        page: z.number().optional(),
        includeHistory: z.boolean().optional(),
        workspace: z.string().optional(),
    }, args => services.kb.listRecords(args, args.workspace), true);
    registerAppOnly('evolve_app_kb_search', 'Search knowledge items', {
        query: z.string(),
        mode: z.enum(['merged', 'context']).optional(),
        from: z.string().optional(),
        scope: z.enum(['project', 'global', 'local']).optional(),
        kind: z.enum(['episodic', 'reference', 'constraint']).optional(),
        tier: z.enum(['hot', 'warm', 'fuzzy', 'deep', 'top', 'all']).optional(),
        recordKind: z.enum(['atomic', 'fuzzy']).optional(),
        topic: z.string().optional(),
        tag: z.string().optional(),
        withinFuzzyId: z.string().optional(),
        expandFuzzy: z.boolean().optional(),
        task: z.string().optional(),
        paths: z.array(z.string()).optional(),
        categories: z.array(z.string()).optional(),
        limit: z.number().optional(),
        page: z.number().optional(),
        hop: z.number().optional(),
        workspace: z.string().optional(),
    }, args => services.kb.searchKnowledge(args, args.workspace), true);
    registerAppOnly('evolve_app_kb_get', 'Get full knowledge record with sources, history, backlinks, and lineage', {
        id: z.string(),
        scope: z.enum(['project', 'global', 'local']).optional(),
        kind: z.enum(['episodic', 'reference', 'constraint']).optional(),
        resolved: z.boolean().optional(),
        includeMembers: z.boolean().optional(),
        workspace: z.string().optional(),
    }, args => services.kb.getDetail(args.id, args, args.workspace), true);
    registerAppOnly('evolve_app_episodic_add', 'Add episodic memory record', {
        content: z.string(),
        type: z.string().optional(),
        scene: z.string().optional(),
        session: z.string().optional(),
        topic: z.string().optional(),
        tags: z.array(z.string()).optional(),
        priority: z.number().optional(),
        sources: z.array(z.string()).optional(),
        scope: z.enum(['project', 'global']).optional(),
        workspace: z.string().optional(),
    }, ({ scope: layerScope, workspace, ...rest }) => services.kb.addEpisodic({ ...rest, layerScope }, workspace));
    registerAppOnly('evolve_app_episodic_update', 'Update episodic memory record', {
        id: z.string(),
        content: z.string().optional(),
        type: z.string().optional(),
        scene: z.string().optional(),
        topic: z.string().optional(),
        tags: z.array(z.string()).optional(),
        status: z.string().optional(),
        supersededBy: z.string().optional(),
        sources: z.array(z.string()).optional(),
        layerScope: z.enum(['project', 'global']).optional(),
        workspace: z.string().optional(),
    }, ({ id, workspace, ...rest }) => services.kb.updateEpisodic(id, rest, workspace));
    registerAppOnly('evolve_app_episodic_delete', 'Delete episodic memory record', {
        id: z.string(),
        layerScope: z.enum(['project', 'global']).optional(),
        workspace: z.string().optional(),
    }, args => services.kb.deleteEpisodic(args.id, args.layerScope, args.workspace));
    registerAppOnly('evolve_app_kb_feedback', 'Record knowledge feedback', {
        id: z.string(),
        outcome: z.enum(['adopted', 'helpful', 'ineffective', 'not_applicable', 'conflict']),
        scope: z.enum(['project', 'global', 'local']).optional(),
        workspace: z.string().optional(),
    }, args => services.kb.recordFeedback(args.id, args.outcome, args.scope ?? 'local', args.workspace));
    registerAppOnly('evolve_app_wiki_changes', 'List staged and applied Wiki changes', {
        scope: z.enum(['project', 'global']).optional(),
        entry: z.string().optional(),
        id: z.string().optional(),
        workspace: z.string().optional(),
    }, args => services.kb.listChanges(args, args.workspace), true);
    registerAppOnly('evolve_app_wiki_propose', 'Stage a governed Wiki change with diff preview', {
        scope: z.enum(['project', 'global']).optional(),
        operation: z.enum(['create', 'update', 'promote', 'retire']),
        entry: z.string(),
        title: z.string().optional(),
        mode: z.enum(['constraint', 'reference']).optional(),
        entryScope: z.array(z.string()).optional(),
        categories: z.array(z.string()).optional(),
        supersedes: z.array(z.string()).optional(),
        supersededBy: z.string().optional(),
        promotedFrom: z.array(z.string()).optional(),
        mergedFrom: z.array(z.string()).optional(),
        body: z.string().optional(),
        evidence: z.array(z.string()),
        workspace: z.string().optional(),
    }, args => services.kb.proposeChange(args, args.workspace));
    registerAppOnly('evolve_app_wiki_apply', 'Apply a reviewed Wiki change with CAS baseline SHA check', {
        id: z.string(),
        scope: z.enum(['project', 'global']).optional(),
        expectedBaselineSha256: z.string().nullable().optional(),
        workspace: z.string().optional(),
    }, args => services.kb.applyChange(args.id, args, args.workspace));
    registerAppOnly('evolve_app_telemetry', 'Load telemetry analytics, lint findings, conflicts, and lineage', {
        scope: z.enum(['project', 'global', 'local']).optional(),
        since: z.string().optional(),
        syncLint: z.boolean().optional(),
        workspace: z.string().optional(),
    }, args => services.kb.telemetry(args, args.workspace));
    registerAppOnly('evolve_app_conflict_resolve', 'Resolve knowledge conflict', {
        conflictId: z.string(),
        status: z.enum(['resolved_superseded', 'resolved_merged', 'dismissed']),
        rationale: z.string().optional(),
        changeId: z.string().optional(),
        workspace: z.string().optional(),
    }, args => services.kb.resolveConflict(args, args.workspace));
    registerAppOnly('evolve_app_exporters', 'List available knowledge exporters', {
        workspace: z.string().optional(),
    }, args => services.kb.listExporters(args.workspace), true);
    registerAppOnly('evolve_app_export', 'Run or dry-run knowledge export', {
        target: z.string(),
        scope: z.enum(['project', 'global', 'local']).optional(),
        kind: z.enum(['episodic', 'reference', 'constraint']).optional(),
        dryRun: z.boolean().optional(),
        out: z.string().optional(),
        includeDeprecated: z.boolean().optional(),
        workspace: z.string().optional(),
    }, args => services.kb.exportKnowledge(args, args.workspace));
    registerAppOnly('evolve_app_sessions', 'Load unified 3-tier sessions overview', {
        selectedWorkflowId: z.string().optional(),
        allProjects: z.boolean().optional(),
        limit: z.number().optional(),
        workspace: z.string().optional(),
    }, args => services.sessions.getOverview(args, args.workspace), true);
    registerAppOnly('evolve_app_workflow_get', 'Get Workflow Session detail', {
        id: z.string(),
        workspace: z.string().optional(),
    }, args => services.sessions.getWorkflowSession(args.id, args.workspace), true);
    registerAppOnly('evolve_app_artifact_read', 'Read sealed or active Run artifact', {
        sessionId: z.string(),
        artifactId: z.string(),
        workspace: z.string().optional(),
    }, args => services.sessions.readWorkflowArtifact(args.sessionId, args.artifactId, args.workspace), true);
    registerAppOnly('evolve_app_workflow_decide', 'Submit Workflow decision verdict', {
        sessionId: z.string(),
        decisionId: z.string(),
        verdict: z.enum(['proceed', 'fix', 'escalate']),
        summary: z.string(),
        revision: z.number().optional(),
        targetStepId: z.string().optional(),
        confidence: z.number().optional(),
        workspace: z.string().optional(),
    }, ({ sessionId, workspace, ...rest }) => services.sessions.decideWorkflowStep(sessionId, rest, workspace));
    registerAppOnly('evolve_app_workflow_transition', 'Transition active Workflow Run status', {
        sessionId: z.string(),
        runId: z.string(),
        status: z.enum(['running', 'blocked', 'failed', 'cancelled']),
        reason: z.string(),
        revision: z.number().optional(),
        runRevision: z.number().optional(),
        workspace: z.string().optional(),
    }, ({ sessionId, runId, workspace, ...rest }) => services.sessions.transitionWorkflowRun(sessionId, runId, rest, workspace));
    registerAppOnly('evolve_app_workflow_complete', 'Complete Workflow Session and queue closeout', {
        sessionId: z.string(),
        revision: z.number().optional(),
        workspace: z.string().optional(),
    }, ({ sessionId, workspace, ...rest }) => services.sessions.completeWorkflowSession(sessionId, rest, workspace));
    registerAppOnly('evolve_app_agent_create', 'Create Managed Agent session', {
        provider: z.string(),
        mode: z.enum(['analysis', 'write']).optional(),
        model: z.string().optional(),
        worktree: z.boolean().optional(),
        workspace: z.string().optional(),
    }, args => services.sessions.createManagedAgent(args, args.workspace));
    registerAppOnly('evolve_app_agent_turn', 'Send turn prompt to Managed Agent session', {
        sessionId: z.string(),
        prompt: z.string(),
        workspace: z.string().optional(),
    }, ({ sessionId, workspace, prompt }) => services.sessions.sendManagedAgentTurn(sessionId, { prompt }, workspace));
    registerAppOnly('evolve_app_agent_interrupt', 'Interrupt active Managed Agent session', {
        sessionId: z.string(),
        workspace: z.string().optional(),
    }, args => services.sessions.interruptManagedAgent(args.sessionId, undefined, args.workspace));
    registerAppOnly('evolve_app_agent_close', 'Close Managed Agent session and optional worktree', {
        sessionId: z.string(),
        removeWorktree: z.boolean().optional(),
        workspace: z.string().optional(),
    }, ({ sessionId, workspace, ...rest }) => services.sessions.closeManagedAgent(sessionId, rest, workspace));
    registerAppOnly('evolve_app_host_show', 'Inspect host conversation entries', {
        session: z.string(),
        host: z.enum(['codex', 'claude', 'agy']).optional(),
        anchor: z.string().optional(),
        allProjects: z.boolean().optional(),
        limit: z.number().optional(),
        workspace: z.string().optional(),
    }, args => services.sessions.showHostSession(args, args.workspace), true);
    registerAppOnly('evolve_app_host_search', 'Search across host conversations', {
        query: z.string().optional(),
        host: z.enum(['codex', 'claude', 'agy']).optional(),
        allProjects: z.boolean().optional(),
        limit: z.number().optional(),
        workspace: z.string().optional(),
    }, args => services.sessions.searchHostSessions({
        query: args.query,
        hosts: args.host ? [args.host] : undefined,
        allProjects: args.allProjects,
        limit: args.limit,
    }, args.workspace), true);
    registerAppOnly('evolve_app_host_sync', 'Sync host conversation transcripts into episodic memory', {
        host: z.string().optional(),
        session: z.string().optional(),
        workspace: z.string().optional(),
    }, args => services.sessions.syncHost(args.host, args.session, args.workspace));
    registerAppOnly('evolve_app_host_harvest', 'Harvest host conversation into closeout triage queue', {
        sessionId: z.string(),
        host: z.enum(['codex', 'claude', 'agy']).optional(),
        workspace: z.string().optional(),
    }, args => services.sessions.harvestHostSession(args.sessionId, args.host, args.workspace));
    registerAppOnly('evolve_app_code_search', 'Search CodeGraph AST symbols', {
        query: z.string(),
        limit: z.number().optional(),
        workspace: z.string().optional(),
    }, args => services.triage.searchCode(args.query, args.limit, undefined, args.workspace), true);
    registerAppOnly('evolve_app_code_symbol', 'Inspect CodeGraph symbol snippet', {
        id: z.string(),
        workspace: z.string().optional(),
    }, args => services.triage.getCodeSymbol(args.id, args.workspace), true);
    registerAppOnly('evolve_app_code_neighbors', 'Inspect CodeGraph callers or callees', {
        id: z.string(),
        direction: z.enum(['callers', 'callees']),
        depth: z.number().optional(),
        workspace: z.string().optional(),
    }, args => services.triage.getCodeNeighbors(args.id, args.direction, args.depth, args.workspace), true);
    registerAppOnly('evolve_app_code_rebuild', 'Sync or rebuild CodeGraph index', {
        mode: z.enum(['sync', 'build']).optional(),
        workspace: z.string().optional(),
    }, args => services.triage.rebuildCodeGraph(args.mode, args.workspace));
    registerAppOnly('evolve_app_doctor', 'Run secret-redacted diagnostics on hooks, model, storage, and exporters', {
        workspace: z.string().optional(),
    }, args => services.triage.doctor(args.workspace), true);
    registerAppOnly('evolve_app_hooks_configure', 'Configure project or user memory hooks', {
        host: z.string(),
        scope: z.enum(['project', 'user']).optional(),
        workspace: z.string().optional(),
    }, args => services.triage.configureHooks({ host: args.host, scope: args.scope }, args.workspace));
    return {
        server,
        services,
        close: async () => {
            if (webFallbackHandle) {
                await webFallbackHandle.close().catch(() => undefined);
                webFallbackHandle = null;
            }
            await server.close().catch(() => undefined);
            await services.close();
        },
    };
}
export async function runMcpAppServer(options = {}) {
    const handle = createEvolveMcpServer(options);
    const transport = new StdioServerTransport();
    await new Promise(async (resolveDone, rejectDone) => {
        let closed = false;
        const shutdown = async () => {
            if (closed)
                return;
            closed = true;
            process.off('SIGINT', onSigint);
            process.off('SIGTERM', onSigterm);
            process.stdin.off('end', onStdinEnd);
            await handle.close();
            resolveDone();
        };
        const onSigint = () => void shutdown();
        const onSigterm = () => void shutdown();
        const onStdinEnd = () => void shutdown();
        transport.onclose = () => void shutdown();
        process.once('SIGINT', onSigint);
        process.once('SIGTERM', onSigterm);
        process.stdin.once('end', onStdinEnd);
        try {
            await handle.server.connect(transport);
        }
        catch (err) {
            rejectDone(err);
        }
    });
}
