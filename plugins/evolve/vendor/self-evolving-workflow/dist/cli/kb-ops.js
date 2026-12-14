import { createHash } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { dismissCandidates, formatHarvestProgress, harvestCompletion, harvestConversation, parseCandidateRouteStatus, publishReference, readCloseoutCandidate, readCompletionReceipts, readHarvest, readSkillCompletions, recordCandidateRoute, recordSkillCompletion, restoreCandidates, } from '../closeout.js';
import { CodeGraph } from '../code.js';
import { InputError, NotFoundError, evolvePath, requireText } from '../common.js';
import { collectHistorySignals } from '../history-signals.js';
import {} from '../kb.js';
import { buildKnowledgeExportBundle, discoverExporterAdapters, runKnowledgeExport, } from '../knowledge-export.js';
import { lintKnowledge, renderKbLintCompact } from '../knowledge-lint.js';
import { validateKnowledgeReads } from '../knowledge-reads.js';
import { computeKnowledgeAnalytics, getMergedKnowledgeLineage, listMergedConflicts, renderKbAnalyticsCompact, resolveConflictById, syncLintConflictsByScope, telemetryRootsForScope, } from '../knowledge-telemetry.js';
import { configureMemory, inspectMemoryHooks, installCodexMemoryHook, memoryModelSettings, parseMemoryHosts, } from '../memory-config.js';
import { handleMemoryHook, handleSessionStartHook, memoryHookTarget, readHostConversationMessages, readMemoryConversation, syncMemoryHost } from '../memory-history.js';
import { dismissMemoryHookJobs, drainMemoryHookJobs, enqueueMemoryHook, hasPendingMemoryHookJobs, readMemoryHookJobs, restoreMemoryHookJobs, retryMemoryHookJobs, startMemoryHookWorker, } from '../memory-hook-jobs.js';
import { acknowledgeReminders, findUnharvestedSessions, readReminders } from '../memory-reminders.js';
import { defaultMemoryDbPath, MemoryStore } from '../memory.js';
import { consolidateMemories, renderConsolidateCompact, } from '../memory-consolidate.js';
import { proposeObservationToWiki, refreshLivingObservations, renderObservationsCompact, } from '../living-observations.js';
import { createModelClient } from '../upstream/llm.js';
import { drainNativeCloseouts, hasPendingNativeCloseouts, matchesCloseoutStateFilter, nativeCloseoutStatus, normalizeCloseoutStateFilter, processNativeCloseout, } from '../native-closeout.js';
import { evolveSessionReceipt, readEvolveSessions, readNativeCloseoutJobs, workflowDbPath, } from '../runtime/session-queries.js';
import { projectKnowledgeHit, renderKbGetCompact, renderKbSearchCompact, } from '../search-format.js';
import { createSkillDesignTask, resolveSkillEntry } from '../skill-design.js';
import { learningBloat, readSkillLearnings } from '../skill-learnings.js';
import { decideSkillRoute } from '../skill-route.js';
import { migrateKnowledgeStorage } from '../storage-migration.js';
import { applyWikiChange, detectAndRecordWikiProposalConflicts, listWikiChanges, proposeWikiChange } from '../wiki-change.js';
import { migrateLegacyWiki } from '../wiki-migration.js';
import { initWiki, readWikiPurpose } from '../wiki.js';
import { commandFlags, floatOption, hasOtherPage, numberOption, readJsonWithBom, } from './context.js';
function resolveLinkedCandidate(wiki, values) {
    if (values.closeout === undefined && values.candidate === undefined)
        return undefined;
    const closeout = requireText(values.closeout, 'candidate receipt ID');
    const candidate = readCloseoutCandidate(wiki, closeout, requireText(values.candidate, 'candidate ID'));
    return {
        closeout,
        id: candidate.id,
        sources: candidate.sources,
        related: [...(candidate.matched_entry ? [candidate.matched_entry] : []), ...(candidate.related_entries ?? []).map(entry => entry.id)],
    };
}
function resolveMemorySourcesFallback(memory, record) {
    const msgs = record.storageKind === 'memory' && memory ? memory.sources(record.rawId) : [];
    return msgs.length ? msgs : record.sources.map(ref => ({ id: ref, kind: 'evidence_ref' }));
}
function resolveSynthesisModeAndLlm(values, root, modelClient, label) {
    if (values['no-llm'] && values.mode === 'llm') {
        throw new InputError(`Cannot combine ${label} --mode llm with --no-llm`);
    }
    const rawMode = typeof values.mode === 'string' ? values.mode : (values['no-llm'] ? 'extractive' : 'auto');
    if (rawMode !== 'auto' && rawMode !== 'extractive' && rawMode !== 'llm') {
        throw new InputError(`${label} --mode must be auto, extractive or llm`);
    }
    const mode = values['no-llm'] ? 'extractive' : rawMode;
    const settings = memoryModelSettings(root);
    const hasModel = Boolean(settings.baseUrl && settings.model);
    const llm = mode === 'extractive' ? undefined : (mode === 'llm' || hasModel ? modelClient() : undefined);
    return { mode, llm };
}
function resolveGetTargets(args, pick, fromSearch, knowledgeReads) {
    if (pick !== undefined) {
        if (!knowledgeReads)
            throw new InputError('--pick requires --reads <path> or --trace');
        if (args.length)
            throw new InputError('Do not combine positional record IDs with --pick');
        const rawIndices = pick.split(',').map(item => item.trim()).filter(Boolean);
        if (!rawIndices.length)
            throw new InputError('--pick must specify at least one positive integer');
        return rawIndices.map(raw => {
            if (!/^\d+$/.test(raw) || Number(raw) < 1)
                throw new InputError(`Invalid pick index: ${raw}`);
            return { picked: knowledgeReads.resolvePick(fromSearch, Number(raw)) };
        });
    }
    if (!args.length)
        throw new InputError('record ID must be a non-empty string');
    return args.map(raw => {
        const id = requireText(raw, 'record ID');
        const ref = /^(q-\d+|search-\d+):(\d+)$/.exec(id);
        if (ref) {
            if (!knowledgeReads)
                throw new InputError(`${id} requires --reads <path> or --trace`);
            return { picked: knowledgeReads.resolvePick(ref[1], Number(ref[2])) };
        }
        return { directId: id };
    });
}
async function executeGetTargets(targets, context) {
    const { kb, root, globalRoot, wikiRoot, filters, knowledgeReads, fromSearch, includeArchivedHistory, includeSources, includeLineage, } = context;
    let codeGraph;
    const getCodeGraph = () => (codeGraph ??= new CodeGraph(root));
    const memoryForScope = (layerScope) => kb.getLayers().find(layer => layer.scope === layerScope)?.memory;
    const enrichRecord = (record) => {
        if (!record)
            return null;
        const extras = {};
        if (includeArchivedHistory && record.storageKind === 'memory') {
            const memStore = memoryForScope(record.scope);
            if (memStore)
                extras.history = memStore.history(record.rawId);
        }
        if (includeSources) {
            extras.source_messages = resolveMemorySourcesFallback(memoryForScope(record.scope), record);
        }
        if (includeLineage) {
            const roots = telemetryRootsForScope(root, globalRoot, filters.scope ?? 'local');
            if (wikiRoot && !roots.includes(wikiRoot))
                roots.push(wikiRoot);
            extras.lineage = getMergedKnowledgeLineage(roots, record.rawId);
        }
        return Object.keys(extras).length ? { ...record, ...extras } : record;
    };
    const recordCodeSymbol = (symbol, resolvedFromSearch) => {
        if (knowledgeReads) {
            knowledgeReads.recordRead({
                kind: 'code', id: symbol.id, fromSearchId: resolvedFromSearch, content: symbol.content,
            });
        }
        return symbol;
    };
    const results = [];
    for (const target of targets) {
        if ('picked' in target) {
            const picked = target.picked;
            if (picked.kind === 'code') {
                const symbol = await getCodeGraph().getSymbol(picked.id);
                results.push(recordCodeSymbol(symbol, picked.from_search_id));
                continue;
            }
            const storageKind = picked.kind === 'memory' ? 'memory' : picked.kind === 'wiki' ? 'wiki' : filters.storageKind;
            const resolvedFromSearch = picked.from_search_id ??
                knowledgeReads?.resolveFromSearch(fromSearch, picked.kind, picked.id, picked.scope);
            const record = kb.get(picked.id, {
                ...filters,
                ...(picked.scope ? { scope: picked.scope } : {}),
                ...(storageKind ? { storageKind } : {}),
                fromSearchId: resolvedFromSearch,
            });
            results.push(enrichRecord(record));
            continue;
        }
        if (!knowledgeReads) {
            const direct = kb.get(target.directId, filters);
            if (direct) {
                results.push(enrichRecord(direct));
                continue;
            }
            if (filters.kind === undefined && filters.scope !== 'global' && CodeGraph.hasIndex(root)) {
                try {
                    const symbol = await getCodeGraph().getSymbol(target.directId);
                    results.push(recordCodeSymbol(symbol, undefined));
                    continue;
                }
                catch (error) {
                    if (!(error instanceof NotFoundError))
                        throw error;
                }
            }
            results.push(null);
            continue;
        }
        const peek = kb.get(target.directId, { ...filters, knowledgeReads: undefined, trackUsage: false });
        if (!peek) {
            if (filters.kind === undefined && filters.scope !== 'global' && CodeGraph.hasIndex(root)) {
                try {
                    const symbol = await getCodeGraph().getSymbol(target.directId);
                    const resolvedFromSearch = knowledgeReads.resolveFromSearch(fromSearch, 'code', symbol.id, 'project');
                    results.push(recordCodeSymbol(symbol, resolvedFromSearch));
                    continue;
                }
                catch (error) {
                    if (!(error instanceof NotFoundError))
                        throw error;
                }
            }
            results.push(null);
            continue;
        }
        const resolvedFromSearch = knowledgeReads.resolveFromSearch(fromSearch, peek.storageKind, peek.rawId, peek.scope);
        const record = kb.get(peek.rawId, {
            ...filters,
            storageKind: peek.storageKind,
            scope: peek.scope,
            fromSearchId: resolvedFromSearch,
        });
        results.push(enrichRecord(record));
    }
    if (targets.length === 1)
        return results[0];
    return {
        results: results.map((item, index) => {
            if (item !== null)
                return item;
            const target = targets[index];
            return { id: 'directId' in target ? target.directId : target.picked.id, not_found: true };
        }),
    };
}
async function handleKbCrud(env) {
    const { action, args, values, root, globalRoot, writeScope, wiki, kind, format, verbose, filters, traceFile, knowledgeReads, print, persistTrace, withTrace, openKnowledge, prefix } = env;
    const kb = openKnowledge(['add', 'update', 'delete'].includes(action));
    const evidence = values.evidence;
    const fromSearch = typeof values['from-search'] === 'string' ? values['from-search'] : undefined;
    const linkedCandidate = (action === 'add' || action === 'update')
        ? resolveLinkedCandidate(wiki, values)
        : undefined;
    let reviewDecision;
    if (typeof values.relationship === 'string') {
        if (values.relationship !== 'overlap' && values.relationship !== 'conflict' && values.relationship !== 'independent') {
            throw new InputError('relationship must be overlap, conflict or independent');
        }
        reviewDecision = {
            relationship: values.relationship,
            rationale: requireText(values.reason, 'Wiki relationship rationale (--reason)'),
        };
    }
    const mutationOptions = {
        scope: writeScope,
        kind,
        evidence,
        apply: Boolean(values.apply),
        supersededBy: typeof values['superseded-by'] === 'string' ? values['superseded-by'] : undefined,
        ...(linkedCandidate ? { candidate: linkedCandidate } : {}),
        knowledgeReads,
        fromSearchId: fromSearch,
    };
    const input = (content) => ({
        kind,
        id: typeof values.id === 'string' ? values.id : undefined,
        title: typeof values.title === 'string' ? values.title : undefined,
        content,
        type: typeof values.type === 'string' ? values.type : undefined,
        scene: typeof values.scene === 'string' ? values.scene : (typeof values.task === 'string' ? values.task : undefined),
        session: typeof values.session === 'string' ? values.session : undefined,
        priority: numberOption(values.priority, 'priority'),
        status: values.status,
        tier: (values.tier === 'hot' || values.tier === 'warm' || values.tier === 'fuzzy' || values.tier === 'deep')
            ? values.tier
            : undefined,
        topic: typeof values.topic === 'string' ? values.topic : undefined,
        tags: Array.isArray(values.tag) ? values.tag : undefined,
        occurredAt: typeof values['occurred-at'] === 'string' ? values['occurred-at'] : undefined,
        validUntil: typeof values['valid-until'] === 'string' ? values['valid-until'] : undefined,
        supersedes: values.supersedes,
        supersededBy: typeof values['superseded-by'] === 'string' ? values['superseded-by'] : undefined,
        promotedFrom: values['promoted-from'],
        mergedFrom: values['merged-from'],
        scope: values['entry-scope'],
        categories: values.category,
        sources: evidence,
        ...(reviewDecision ? { review: reviewDecision } : {}),
    });
    if (action === 'add')
        return print(withTrace(await kb.add(input(typeof values.content === 'string' ? values.content : args.join(' ')), mutationOptions)));
    if (action === 'get') {
        const targets = resolveGetTargets(args, typeof values.pick === 'string' ? values.pick : undefined, fromSearch, knowledgeReads);
        const payload = await executeGetTargets(targets, {
            kb, root, globalRoot, wikiRoot: typeof values['wiki-root'] === 'string' ? wiki.root : undefined,
            filters, knowledgeReads, fromSearch,
            includeArchivedHistory: Boolean(values.history),
            includeSources: Boolean(values.sources),
            includeLineage: Boolean(values.lineage),
        });
        if (format === 'compact') {
            persistTrace();
            process.stdout.write(renderKbGetCompact(payload));
            return;
        }
        return print(withTrace(payload));
    }
    if (action === 'update') {
        const id = requireText(args[0], 'record ID');
        const content = typeof values.content === 'string' ? values.content : (args.length > 1 ? args.slice(1).join(' ') : undefined);
        return print(withTrace(await kb.update(id, input(content), mutationOptions)));
    }
    if (action === 'delete')
        return print(withTrace(await kb.delete(requireText(args[0], 'record ID'), mutationOptions)));
    const result = action === 'list' ? await kb.list(filters) : await kb.search(requireText(args.join(' '), 'query'), filters);
    const queryLabel = action === 'list' ? 'kb:list' : args.join(' ');
    let searchId;
    if (knowledgeReads) {
        const items = result.results.map((record, index) => ({
            idx: index + 1,
            kind: record.storageKind,
            id: record.rawId,
            scope: record.scope,
            ...(action === 'search' ? { from_search_id: knowledgeReads.findSearchId(record.storageKind, record.rawId, record.scope) } : {}),
        }));
        searchId = knowledgeReads.recordQuery(queryLabel, items);
    }
    if (verbose) {
        const results = result.results.map((record, index) => {
            const itemSearchId = format === 'compact' ? undefined : knowledgeReads?.findSearchId(record.storageKind, record.rawId, record.scope);
            return { ...record, ...(searchId ? { idx: index + 1 } : {}), ...(itemSearchId ? { search_id: itemSearchId } : {}) };
        });
        if (format === 'compact') {
            persistTrace();
            process.stdout.write(renderKbSearchCompact({ ...(searchId ? { search_id: searchId } : {}), results, pagination: result.pagination }));
            return;
        }
        const commands = {
            prefix: prefix(),
            get: ['get', '--kind', { arg: 'kind' }, ...commandFlags({ reads: traceFile, trace: Boolean(values.trace) }),
                ...(traceFile && action === 'search' ? ['--from-search', { arg: 'search_id' }] : []), '--', { arg: 'id' }],
            sources: ['sources', '--', { arg: 'id' }],
            ...(hasOtherPage(result.pagination) ? { page: [action, ...commandFlags({
                        kind, status: values.status, task: values.task,
                        session: values.session, type: values.type,
                        scene: values.scene, limit: result.pagination.limit,
                        reads: traceFile, trace: Boolean(values.trace),
                    }), ...((values.path ?? []).flatMap(value => ['--path', value])),
                    ...((values.category ?? []).flatMap(value => ['--category', value])),
                    '--verbose', '--page', { arg: 'page' }, ...(action === 'search' ? ['--', args.join(' ')] : [])] } : {}),
        };
        const payload = { ...(searchId ? { search_id: searchId } : {}), ...result, results, commands };
        return print(withTrace(payload));
    }
    const allIds = result.results.map(record => record.id);
    const compactResults = result.results.map((record, index) => projectKnowledgeHit(record, { idx: searchId ? index + 1 : undefined, allIds }));
    const payload = {
        ...(searchId ? { search_id: searchId } : {}),
        results: compactResults,
        pagination: result.pagination,
    };
    if (format === 'compact') {
        persistTrace();
        process.stdout.write(renderKbSearchCompact(payload));
        return;
    }
    print(withTrace(payload));
}
async function handleKbDoctor(env) {
    const { values, root, modelClient, openMemory, print } = env;
    const settings = memoryModelSettings(root);
    const configured = Boolean(settings.baseUrl && settings.model);
    let probe;
    if (values.llm) {
        try {
            await modelClient().chat({ system: 'Reply with a JSON empty array only.', prompt: '[]', label: 'doctor' });
            probe = { ok: true };
        }
        catch (error) {
            probe = { ok: false, error: error instanceof Error ? error.message : String(error) };
        }
    }
    const hookJobs = readMemoryHookJobs(root);
    const sessions = readEvolveSessions(root);
    const memory = openMemory(root, true, true);
    const traces = sessions.flatMap(session => session.runs.filter(run => run.status === 'sealed' && run.knowledge_reads).map(run => run.knowledge_reads));
    const feedback = traces.flatMap(trace => trace.feedback ?? []);
    const latest = memory.list({ limit: 1 }).results[0];
    print({
        model: {
            configured,
            api_key_configured: Boolean(settings.apiKey),
            ...(settings.baseUrl ? { base_url: settings.baseUrl } : {}),
            ...(settings.model ? { model: settings.model } : {}),
            ...(settings.reasoningEffort ? { reasoning_effort: settings.reasoningEffort } : {}),
            ...(settings.temperature !== undefined ? { temperature: settings.temperature } : {}),
            ...(settings.maxTokens !== undefined ? { max_tokens: settings.maxTokens } : {}),
            ...(settings.topP !== undefined ? { top_p: settings.topP } : {}),
            ...(settings.timeoutMs !== undefined ? { timeout_ms: settings.timeoutMs } : {}),
            ...(settings.batchCompare !== undefined ? { batch_compare: settings.batchCompare } : {}),
            ...(probe ? { probe } : {}),
        },
        hosts: inspectMemoryHooks(root).map(host => ({
            ...host, last_job: hookJobs.filter(job => job.host === host.host)
                .sort((a, b) => b.updated_at.localeCompare(a.updated_at)).map(job => ({
                state: job.state, updated_at: job.updated_at, attempts: job.attempts,
            }))[0] ?? null,
        })),
        memory: {
            top_ranked_record_updated: latest?.updatedAt ?? null,
            pending_hook_jobs: hookJobs.filter(job => job.state === 'pending' || job.state === 'running').length,
            failed_hook_jobs: hookJobs.filter(job => job.state === 'failed').length,
            dismissed_hook_jobs: hookJobs.filter(job => job.state === 'dismissed').length,
        },
        closeouts: nativeCloseoutStatus(root),
        unharvested: findUnharvestedSessions(root),
        sessions: { total: sessions.length, completed: sessions.filter(session => session.status === 'completed').length },
        knowledge_use: {
            sealed_run_receipts: traces.length,
            searches: traces.reduce((n, trace) => n + trace.searches.length, 0),
            read_records: traces.reduce((n, trace) => n + trace.reads.length, 0),
            feedback_records: feedback.length,
            adopted: feedback.filter(item => ['adopted', 'helpful'].includes(item.outcome)).length,
            helpful: feedback.filter(item => item.outcome === 'helpful').length,
            ineffective: feedback.filter(item => item.outcome === 'ineffective').length,
            conflict: feedback.filter(item => item.outcome === 'conflict').length,
            not_applicable: feedback.filter(item => item.outcome === 'not_applicable').length,
        },
        history_index_present: existsSync(evolvePath(root, 'history-signals.db')),
        storage: migrateKnowledgeStorage(root),
        reminders: readReminders(root).length,
    });
}
async function handleKbMemoryAndHooks(env) {
    const { action, args, values, root, writeScope, writeRoot, filters, page, limit, modelClient, hookInput, openMemory, openKnowledge, prefix, print } = env;
    if (!action || !['sources', 'history', 'conversation', 'extract', 'codex-hook', 'host-hook', 'codex-sync', 'sync'].includes(action)) {
        return false;
    }
    if (action === 'history') {
        const id = requireText(args[0], 'record ID');
        const kb = openKnowledge(false);
        const selected = kb.get(id, { ...filters, kind: 'episodic', status: 'all', trackUsage: false });
        const layers = kb.getLayers();
        const matchedStore = selected ? layers.find(l => l.scope === selected.scope)?.memory : undefined;
        const history = matchedStore
            ? matchedStore.history(selected.rawId)
            : layers.flatMap(l => l.memory ? l.memory.history(id) : []);
        print({ id, current: selected ?? null, history });
        return true;
    }
    if (action === 'sources') {
        const id = requireText(args[0], 'record ID');
        const kb = openKnowledge(false);
        const selected = kb.get(id, { ...filters, kind: 'episodic', status: 'all', trackUsage: false });
        if (!selected) {
            print([]);
            return true;
        }
        const store = kb.getLayers().find(l => l.scope === selected.scope)?.memory;
        print(resolveMemorySourcesFallback(store, selected));
        return true;
    }
    if (action === 'conversation') {
        const hosts = values.host === undefined ? [] : parseMemoryHosts(values.host);
        if (hosts.length > 1)
            throw new InputError('Choose one host for the conversation');
        const target = requireText(args[0], 'session or record ID');
        const kb = openKnowledge(false);
        const selected = kb.get(target, { ...filters, kind: 'episodic', status: 'all', trackUsage: false });
        const selectedMemory = (selected ? kb.getLayers().find(l => l.scope === selected.scope)?.memory : undefined)
            ?? kb.getLayers().find(l => l.scope === writeScope)?.memory
            ?? openMemory(writeRoot, true, writeScope === 'project');
        const result = await readMemoryConversation(selected?.rawId ?? target, { root, memory: selectedMemory, host: hosts[0], page, limit });
        const commands = hasOtherPage(result.pagination) ? {
            prefix: prefix(), page: ['conversation', '--host', result.host, '--limit', String(result.pagination.limit), '--page', { arg: 'page' }, '--', target],
        } : undefined;
        print({ ...result, ...(commands ? { commands } : {}) });
        return true;
    }
    const memory = openMemory(writeRoot, false, writeScope === 'project');
    if (action === 'extract') {
        const messages = readJsonWithBom(requireText(args[0], 'messages file'));
        if (!Array.isArray(messages))
            throw new InputError('Messages file must contain a JSON array');
        const mode = typeof values.mode === 'string' ? values.mode : 'chat';
        if (mode !== 'chat' && mode !== 'code')
            throw new InputError('mode must be chat or code');
        const mission = readWikiPurpose(writeRoot);
        print(await memory.extract(messages, {
            session: requireText(values.session, 'session'), mode, llm: modelClient(),
            ...(mission ? { mission } : {}),
        }));
        return true;
    }
    if (action === 'codex-hook' || action === 'host-hook') {
        const hosts = parseMemoryHosts(action === 'codex-hook' ? 'codex' : requireText(values.host, 'host'));
        if (hosts.length !== 1)
            throw new InputError('Choose one host for the hook');
        print(await handleMemoryHook(hosts[0], hookInput, { root, memory, model: modelClient, allowUnconfiguredModel: true }));
        return true;
    }
    const hosts = parseMemoryHosts(action === 'codex-sync' ? 'codex' : values.host ?? 'all');
    const results = [];
    for (const host of hosts) {
        const result = await syncMemoryHost(host, { root, memory, model: modelClient }, values.session);
        if (result.failures.length)
            process.exitCode = 1;
        results.push({ host, ...result });
    }
    print(action === 'codex-sync' ? results[0] : { hosts: results });
    return true;
}
async function handleKbHarvestAndCandidates(env) {
    const { action, args, values, root, writeScope, wiki, modelClient, print } = env;
    const [operation, ...targets] = args;
    const allowed = action === 'harvest'
        ? ['receipt', 'session', 'conversation', 'skill', 'scan', 'pending']
        : ['show', 'route', 'publish', 'dismiss', 'restore'];
    if (!operation || !allowed.includes(operation))
        throw new InputError('Unknown kb ' + action + ' operation');
    if (operation === 'dismiss') {
        const closeoutId = requireText(targets[0], 'closeout ID');
        return print(dismissCandidates(wiki, {
            closeoutId,
            candidateIds: targets.slice(1),
            all: Boolean(values.all),
            reason: values.reason,
        }));
    }
    if (operation === 'restore') {
        const closeoutId = requireText(targets[0], 'closeout ID');
        return print(restoreCandidates(wiki, {
            closeoutId,
            candidateIds: targets.slice(1),
            all: Boolean(values.all),
        }));
    }
    if (operation === 'publish') {
        return print(publishReference(wiki, requireText(targets[0], 'closeout ID'), requireText(targets[1], 'candidate ID'), targets.slice(2).join(' '), values.entry));
    }
    if (operation === 'route') {
        const closeoutId = requireText(targets[0], 'closeout ID');
        const candidateId = requireText(targets[1], 'candidate ID');
        const routeStatus = values.status === undefined ? 'routed' : parseCandidateRouteStatus(values.status);
        const reason = typeof values.reason === 'string' && values.reason.trim() ? values.reason.trim() : undefined;
        const candidate = readCloseoutCandidate(wiki, closeoutId, candidateId);
        if (routeStatus === 'dismissed') {
            recordCandidateRoute(wiki, { closeoutId, candidateId, route: 'dismissed', status: 'dismissed', ...(reason ? { reason } : {}) });
            return print({
                route: 'dismissed',
                status: 'dismissed',
                ...(reason ? { reason } : {}),
                confidence: 'high',
                reasons: [reason ?? 'Candidate dismissed during review'],
                invoke_meta_skill: false,
            });
        }
        if (candidate.candidate_kind === 'deterministic_check') {
            recordCandidateRoute(wiki, { closeoutId, candidateId, route: 'deterministic-check', status: routeStatus, ...(reason ? { reason } : {}) });
            return print({ route: 'deterministic-check', confidence: 'medium', reasons: ['Review reproducible rule for code, lint, test or hook; do not add Skill prose'], invoke_meta_skill: false });
        }
        if (candidate.candidate_kind === 'constraint') {
            recordCandidateRoute(wiki, { closeoutId, candidateId, route: 'wiki', status: routeStatus, ...(reason ? { reason } : {}) });
            return print({ route: 'wiki', confidence: 'medium', reasons: ['Durable constraint requires governed proposal and explicit approval'], invoke_meta_skill: false });
        }
        if (candidate.candidate_kind === 'workflow_issue' && !values.skill && !values['skill-intent']) {
            return print({ route: 'review-required', confidence: 'low', reasons: ['Select the responsible Skill/version or confirm deterministic code remediation before routing'], invoke_meta_skill: false });
        }
        const skillId = typeof values.skill === 'string' ? values.skill : undefined;
        const skillEntry = skillId ? resolve(root, resolveSkillEntry(root, skillId)) : undefined;
        const decision = decideSkillRoute({
            content: candidate.content,
            sources: candidate.sources,
            matchedEntry: candidate.matched_entry,
            relatedEntries: candidate.related_entries?.map(entry => entry.id),
            skillId,
            skillVersion: values['skill-version'],
            signalKinds: [...(values['signal-kind'] ?? []), ...(candidate.candidate_kind === 'workflow_issue' ? ['workflow_issue'] : [])],
            repeatCount: values['repeat-count'] === undefined ? undefined : Number(values['repeat-count']),
            stepCount: values['step-count'] === undefined ? undefined : Number(values['step-count']),
            crossSkill: Boolean(values['cross-skill']),
            requiresNewContract: Boolean(values['new-contract']),
            requiresNewArtifacts: Boolean(values['new-artifacts']),
            requiresRouting: Boolean(values['requires-routing']),
            explicitSkillIntent: Boolean(values['skill-intent']),
            ...(skillEntry && existsSync(skillEntry) ? { learnings: learningBloat(readSkillLearnings(skillEntry)) } : {}),
        });
        if (decision.route !== 'skill-design') {
            recordCandidateRoute(wiki, {
                closeoutId, candidateId, route: decision.route, status: routeStatus, ...(skillId ? { skillId } : {}), ...(reason ? { reason } : {}),
            });
            return print(decision);
        }
        const task = createSkillDesignTask(root, {
            closeoutId, candidateId, content: candidate.content, sources: candidate.sources,
            decision, skillId, skillVersion: values['skill-version'],
        });
        recordCandidateRoute(wiki, {
            closeoutId, candidateId, route: 'skill-design', status: routeStatus, ...(skillId ? { skillId } : {}), designTaskId: task.id, ...(reason ? { reason } : {}),
        });
        return print({ ...decision, design_task: task });
    }
    if (values['batch-compare'] && values['no-batch-compare']) {
        throw new InputError('Cannot specify both --batch-compare and --no-batch-compare');
    }
    const batchCompareOverride = values['no-batch-compare']
        ? false
        : values['batch-compare']
            ? true
            : undefined;
    const harvestTimeoutMs = numberOption(values['timeout-ms'], 'timeout-ms');
    if (harvestTimeoutMs !== undefined && (harvestTimeoutMs < 1_000 || harvestTimeoutMs > 3_600_000)) {
        throw new InputError('timeout-ms must be an integer between 1000 and 3600000');
    }
    const effectiveModelClient = harvestTimeoutMs !== undefined
        ? () => createModelClient(root, { timeoutMs: harvestTimeoutMs })
        : modelClient;
    const harvestOptions = {
        ...(batchCompareOverride !== undefined ? { batchCompare: batchCompareOverride } : {}),
        onProgress: event => {
            process.stderr.write(`${formatHarvestProgress(event)}\n`);
        },
    };
    if (operation === 'pending') {
        if (writeScope !== 'project' || values['wiki-root'] !== undefined)
            throw new InputError('Pending closeouts belong to the source project Wiki');
        const result = await drainNativeCloseouts(root, effectiveModelClient, true, harvestOptions);
        if (result.errors.length)
            process.exitCode = 1;
        return print(result);
    }
    if (operation === 'session' && writeScope === 'project' && values['wiki-root'] === undefined) {
        const session = requireText(targets[0], 'Session ID');
        const [job] = readNativeCloseoutJobs(root, session);
        if (job) {
            if (values.receipt && values.receipt !== job.receipt_id)
                throw new InputError('Evolve Session receipt ID mismatch');
            if (values.project && values.project !== job.project) {
                throw new InputError('Frozen closeout uses project ID ' + job.project + '; use that ID or omit --project');
            }
            return print(await processNativeCloseout(root, session, effectiveModelClient, harvestOptions));
        }
    }
    const project = requireText(values.project, 'source project ID');
    if (operation === 'receipt') {
        const source = requireText(targets[0], 'receipt path or ID');
        if (existsSync(source))
            return print(await harvestCompletion(wiki, project, readJsonWithBom(source), effectiveModelClient, undefined, harvestOptions));
        const saved = readSkillCompletions(wiki, project, source)[0];
        if (!saved)
            throw new InputError(`Standalone Skill completion receipt not found: ${source}`);
        return print(await harvestCompletion(wiki, project, saved.receipt, effectiveModelClient, undefined, harvestOptions));
    }
    if (operation === 'show')
        return print(readHarvest(wiki, project, requireText(targets[0], 'completion receipt ID')));
    if (operation === 'session') {
        const session = requireText(targets[0], 'Session ID');
        const [native] = readEvolveSessions(root, session);
        if (native) {
            const receipt = readNativeCloseoutJobs(root, session)[0]?.receipt ?? evolveSessionReceipt(native);
            if (values.receipt && values.receipt !== receipt.id)
                throw new InputError('Evolve Session receipt ID mismatch');
            return print(await harvestCompletion(wiki, project, receipt, effectiveModelClient, undefined, harvestOptions));
        }
        const receipts = [...readCompletionReceipts(root, session, values.receipt)];
        if (receipts.length !== 1) {
            throw new InputError(`Expected one committed completion receipt for ${session}, found ${receipts.length}`);
        }
        const [{ receipt, directory }] = receipts;
        return print(await harvestCompletion(wiki, project, receipt, effectiveModelClient, directory, harvestOptions));
    }
    if (operation === 'conversation') {
        const hosts = values.host === undefined ? undefined : parseMemoryHosts(values.host);
        if (hosts && hosts.length > 1)
            throw new InputError('Choose one host for conversation closeout');
        const conversation = await readHostConversationMessages(root, requireText(targets[0], 'conversation session ID'), hosts?.[0]);
        return print(await harvestConversation(wiki, project, conversation, effectiveModelClient, harvestOptions));
    }
    if (operation === 'skill') {
        const transcript = typeof values.transcript === 'string' ? readJsonWithBom(values.transcript) : [];
        if (!Array.isArray(transcript))
            throw new InputError('Transcript must be a JSON message array');
        const knowledgeReads = typeof values['knowledge-receipt'] === 'string'
            ? validateKnowledgeReads(readJsonWithBom(values['knowledge-receipt']))
            : undefined;
        const recorded = recordSkillCompletion(wiki, project, {
            execution: requireText(targets[0], 'Skill execution ID'),
            skill: requireText(values.skill, 'Skill ID'),
            version: requireText(values['skill-version'], 'Skill version'),
            status: requireText(values.status, 'Skill status'),
            messages: transcript,
            session: values.session,
            knowledgeReads,
        });
        if (!('receipt' in recorded))
            return print(recorded);
        if (values['record-only'])
            return print({ receipt: recorded.receipt.id });
        return print({ receipt: recorded.receipt.id, ...await harvestCompletion(wiki, project, recorded.receipt, effectiveModelClient, undefined, harvestOptions) });
    }
    if (operation === 'scan') {
        const results = [];
        const errors = [];
        const sessionSource = targets[0] ?? root;
        const hasHistoricalSessions = existsSync(join(sessionSource, '.workflow', 'sessions'));
        if (targets[0] && !hasHistoricalSessions && !existsSync(workflowDbPath(sessionSource))) {
            throw new InputError('Cannot locate Evolve or historical Sessions in the source project');
        }
        const sessionReceipts = hasHistoricalSessions ? readCompletionReceipts(sessionSource) : [];
        const consume = async (id, receipt, directory) => {
            try {
                results.push(await harvestCompletion(wiki, project, receipt, effectiveModelClient, directory, harvestOptions));
            }
            catch (error) {
                errors.push({ receipt: id, error: error instanceof Error ? error.message : String(error) });
            }
        };
        for (const { receipt, directory } of sessionReceipts) {
            await consume(requireText(receipt.transition_id, 'transition ID'), receipt, directory);
        }
        for (const session of readEvolveSessions(sessionSource).filter(item => item.status === 'completed')) {
            const [job] = readNativeCloseoutJobs(sessionSource, session.id);
            const receipt = job?.receipt ?? evolveSessionReceipt(session);
            if (job && resolve(sessionSource) === root && writeScope === 'project' && values['wiki-root'] === undefined) {
                try {
                    results.push(await processNativeCloseout(root, session.id, effectiveModelClient, harvestOptions));
                }
                catch (error) {
                    errors.push({ receipt: receipt.id, error: error instanceof Error ? error.message : String(error) });
                }
            }
            else
                await consume(receipt.id, receipt);
        }
        for (const { id, receipt } of readSkillCompletions(wiki, project))
            await consume(id, receipt);
        if (errors.length > 0) {
            process.exitCode = 1;
            return print({ results, errors });
        }
        return print(results);
    }
}
export async function handleKbCommand(env) {
    const { action, args, values, root, globalRoot, scope, writeScope, writeRoot, format, filters, wiki, modelClient, hookInput, traceFile, initialTrace, knowledgeReads, print, persistTrace, withTrace, openKnowledge } = env;
    if (!action)
        return false;
    if (['add', 'get', 'list', 'search', 'update', 'delete'].includes(action)) {
        await handleKbCrud(env);
        return true;
    }
    if (action === 'config') {
        if (values['batch-compare'] && values['no-batch-compare']) {
            throw new InputError('Cannot specify both --batch-compare and --no-batch-compare');
        }
        print(await configureMemory(root, {
            scope: writeScope === 'global' ? 'user' : 'project',
            host: values.host,
            baseUrl: values['base-url'],
            model: values.model,
            reasoningEffort: values['reasoning-effort'],
            temperature: floatOption(values.temperature, 'temperature'),
            maxTokens: numberOption(values['max-tokens'], 'max-tokens'),
            topP: floatOption(values['top-p'], 'top-p'),
            timeoutMs: numberOption(values['timeout-ms'], 'timeout-ms'),
            batchCompare: values['no-batch-compare'] ? false : values['batch-compare'] ? true : undefined,
            clearModel: Boolean(values['clear-model']),
            yes: Boolean(values.yes),
        }));
        return true;
    }
    if (action === 'closeouts') {
        const stateOpt = normalizeCloseoutStateFilter(typeof values.state === 'string' ? values.state : undefined);
        const statusOpt = normalizeCloseoutStateFilter(typeof values.status === 'string' ? values.status : undefined);
        if (stateOpt && statusOpt && stateOpt !== statusOpt) {
            throw new InputError(`Conflicting closeout state filters: --state=${stateOpt} vs --status=${statusOpt}`);
        }
        const stateFilter = stateOpt ?? statusOpt;
        if (args[0] && values.verbose) {
            print(readNativeCloseoutJobs(root, args[0]).filter(job => matchesCloseoutStateFilter(job, stateFilter)));
            return true;
        }
        print({
            jobs: nativeCloseoutStatus(root, stateFilter).filter(job => !args[0] || job.session_id === args[0]),
            unharvested: findUnharvestedSessions(root).filter(job => !args[0] || job.id === args[0]),
        });
        return true;
    }
    if (action === 'feedback') {
        if (!traceFile || !initialTrace || !knowledgeReads)
            throw new InputError('Feedback requires an existing --reads receipt');
        const result = knowledgeReads.recordFeedback(requireText(args[0], 'full knowledge ID'), requireText(values.outcome, 'outcome'), values.evidence ?? [], values['content-hash']);
        if (result.kind !== 'code') {
            openKnowledge(false).recordFeedback(result.id, result.outcome, scope, {
                contentSha256: result.content_sha256,
                evidence: result.evidence,
                fromSearchId: values['from-search'],
            });
        }
        persistTrace();
        print(withTrace(result));
        return true;
    }
    if (action === 'storage') {
        if (scope === 'global' || values.db || values['wiki-root'])
            throw new InputError('Storage migration targets the project root');
        print(migrateKnowledgeStorage(root, Boolean(values.apply)));
        return true;
    }
    if (action === 'doctor') {
        await handleKbDoctor(env);
        return true;
    }
    if (action === 'reminders') {
        if (args[0] === 'ack') {
            print(acknowledgeReminders(writeRoot, args[1]));
            return true;
        }
        const hookJobs = readMemoryHookJobs(root).map(({ event, ...job }) => job);
        print({ reminders: readReminders(writeRoot, Boolean(values.history)), hook_jobs: hookJobs, closeouts: nativeCloseoutStatus(root) });
        return true;
    }
    if (action === 'hook-jobs') {
        const sub = args[0];
        if (args.length > 2 || (sub !== undefined && sub !== 'retry' && sub !== 'dismiss' && sub !== 'restore')) {
            throw new InputError('Usage: evolve kb hook-jobs [retry|dismiss|restore [id]]');
        }
        const retried = sub === 'retry' ? await retryMemoryHookJobs(root, args[1]) : undefined;
        const dismissed = sub === 'dismiss' ? await dismissMemoryHookJobs(root, args[1]) : undefined;
        const restored = sub === 'restore' ? await restoreMemoryHookJobs(root, args[1]) : undefined;
        if (retried || restored)
            await startMemoryHookWorker(root);
        print({
            jobs: readMemoryHookJobs(root).map(({ event, ...job }) => job),
            ...(retried === undefined ? {} : { retried }),
            ...(dismissed === undefined ? {} : { dismissed }),
            ...(restored === undefined ? {} : { restored }),
        });
        return true;
    }
    if (action === 'hook-worker') {
        const result = await drainMemoryHookJobs(root, async (job) => {
            const memory = new MemoryStore(job.db ?? defaultMemoryDbPath(root), { namespace: job.namespace });
            try {
                try {
                    const signals = await collectHistorySignals({ root, hosts: [job.host], session: job.session, sources: ['transcript'] });
                    if (signals.failures.length) {
                        console.warn(`[hook-worker] Transcript signal collection partial failures for ${job.session}: ${JSON.stringify(signals.failures)}`);
                    }
                }
                catch (signalError) {
                    console.warn(`[hook-worker] Transcript signal collection skipped for ${job.session}: ${signalError instanceof Error ? signalError.message : String(signalError)}`);
                }
                return await handleMemoryHook(job.host, job.event, { root, memory, model: modelClient });
            }
            finally {
                memory.close();
            }
        });
        const closeouts = hasPendingNativeCloseouts(root) ? await drainNativeCloseouts(root, modelClient) : undefined;
        if (result.failed || closeouts?.errors.length)
            process.exitCode = 1;
        print(closeouts ? { ...result, closeouts } : result);
        return true;
    }
    if (action === 'session-start-hook') {
        const hosts = parseMemoryHosts(requireText(values.host, 'host'));
        if (hosts.length !== 1)
            throw new InputError('Choose one host for the hook');
        const result = handleSessionStartHook(hosts[0], hookInput, { root });
        const settings = memoryModelSettings(root);
        const closeouts = Boolean(settings.baseUrl && settings.model && hasPendingNativeCloseouts(root));
        if (hasPendingMemoryHookJobs(root) || closeouts)
            await startMemoryHookWorker(root, closeouts);
        print(result);
        return true;
    }
    if (action === 'codex-install') {
        print(installCodexMemoryHook(root));
        return true;
    }
    if (values.background && (action === 'codex-hook' || action === 'host-hook')) {
        const hosts = parseMemoryHosts(action === 'codex-hook' ? 'codex' : requireText(values.host, 'host'));
        if (hosts.length !== 1)
            throw new InputError('Choose one host for the hook');
        const host = hosts[0];
        const target = memoryHookTarget(host, hookInput, root);
        if (target) {
            await enqueueMemoryHook(root, host, hookInput, target, {
                db: resolve(values.db ?? defaultMemoryDbPath(writeRoot)),
                namespace: values.namespace,
            });
            await startMemoryHookWorker(root);
        }
        print(host === 'agy' ? { decision: 'stop' } : {});
        return true;
    }
    if (await handleKbMemoryAndHooks(env))
        return true;
    if (action === 'init') {
        print(initWiki(values['wiki-root'] ?? writeRoot, { purpose: values.purpose, schema: values.schema, force: Boolean(values.force) }));
        return true;
    }
    if (action === 'build') {
        print(wiki.build());
        return true;
    }
    if (action === 'lint') {
        const kb = openKnowledge(false);
        const report = lintKnowledge({ root, scope, layers: kb.getLayers() });
        if (values['sync-conflicts']) {
            syncLintConflictsByScope(root, globalRoot, scope, report);
        }
        if (format === 'compact') {
            process.stdout.write(renderKbLintCompact(report));
            return true;
        }
        print(report);
        return true;
    }
    if (action === 'consolidate') {
        const { mode, llm } = resolveSynthesisModeAndLlm(values, root, modelClient, 'consolidate');
        const dryRun = Boolean(values['dry-run']);
        const memory = env.openMemory(writeRoot, dryRun, writeScope === 'project');
        if (!dryRun) {
            memory.backfillGraph();
        }
        const report = await consolidateMemories(memory, {
            mode,
            dryRun,
            minClusterSize: numberOption(values['min-cluster'], 'min-cluster'),
            maxFuzzyParents: numberOption(values['max-fuzzy-parents'], 'max-fuzzy-parents'),
            forceFold: Boolean(values['force-fold']),
            llm,
            telemetryRoot: writeRoot,
            scope: writeScope,
        });
        if (format === 'compact') {
            process.stdout.write(renderConsolidateCompact(report));
            return true;
        }
        print(report);
        return true;
    }
    if (action === 'observations') {
        const sub = args[0] ?? 'list';
        if (!['list', 'refresh', 'get', 'propose'].includes(sub)) {
            throw new InputError('kb observations expects list, refresh, get or propose');
        }
        if (sub === 'refresh') {
            const { mode, llm } = resolveSynthesisModeAndLlm(values, root, modelClient, 'observations refresh');
            const dryRun = Boolean(values['dry-run']);
            const memory = env.openMemory(writeRoot, dryRun, writeScope === 'project');
            const report = await refreshLivingObservations(memory, {
                mode,
                dryRun,
                minProofCount: numberOption(values['min-proof'], 'min-proof'),
                maxObservations: env.limit,
                llm,
                telemetryRoot: writeRoot,
                globalRoot,
                scope: writeScope,
            });
            if (format === 'compact') {
                process.stdout.write(renderObservationsCompact(report.observations));
                return true;
            }
            print(report);
            return true;
        }
        if (sub === 'get') {
            const target = requireText(args[1], 'observation ID or topic');
            const kb = openKnowledge(false);
            const obs = kb.getObservation(target, scope);
            if (!obs)
                throw new NotFoundError(`Observation not found: ${target}`);
            if (format === 'compact') {
                process.stdout.write(renderObservationsCompact([obs]));
                return true;
            }
            print(obs);
            return true;
        }
        if (sub === 'propose') {
            const target = requireText(args[1], 'observation ID or topic');
            const kb = openKnowledge(false);
            const obs = kb.getObservation(target, scope);
            if (!obs)
                throw new NotFoundError(`Observation not found: ${target}`);
            const proposed = proposeObservationToWiki(wiki, obs, {
                scope: values['entry-scope'],
                categories: values.category,
            });
            print(values.apply ? applyWikiChange(wiki, proposed.id) : proposed);
            return true;
        }
        const kb = openKnowledge(false);
        const observations = kb.listObservations(scope, {
            topic: typeof values.topic === 'string' ? values.topic : undefined,
            limit: env.limit,
        });
        if (format === 'compact') {
            process.stdout.write(renderObservationsCompact(observations));
            return true;
        }
        print({ scope, total: observations.length, observations });
        return true;
    }
    if (action === 'topics') {
        const kb = openKnowledge(false);
        const topics = kb.listTopics(scope);
        if (format === 'compact') {
            if (!topics.length) {
                process.stdout.write('(no topics)\n');
            }
            else {
                const lines = topics.map(item => `- ${item.topic} (${item.scope}) | total=${item.total} (hot=${item.hot}, warm=${item.warm}, fuzzy=${item.fuzzy}, deep=${item.deep})${item.keywords.length ? ` | keywords: ${item.keywords.join(', ')}` : ''}`);
                process.stdout.write(lines.join('\n') + '\n');
            }
            return true;
        }
        print({ scope, total: topics.length, topics });
        return true;
    }
    if (action === 'analytics') {
        const kb = openKnowledge(false);
        const report = computeKnowledgeAnalytics({
            root,
            globalRoot,
            scope,
            layers: kb.getLayers(),
            since: typeof values.since === 'string' ? values.since : undefined,
            limit: env.limit,
        });
        if (format === 'compact') {
            process.stdout.write(renderKbAnalyticsCompact(report));
            return true;
        }
        print(report);
        return true;
    }
    if (action === 'conflicts') {
        if (args[0] === 'resolve') {
            const conflictId = requireText(args[1], 'conflict ID');
            const status = (typeof values.status === 'string' ? values.status : 'resolved_superseded');
            if (!['resolved_superseded', 'resolved_merged', 'dismissed'].includes(status)) {
                throw new InputError('Conflict resolution status must be resolved_superseded, resolved_merged, or dismissed');
            }
            const targetRoot = scope === 'global' ? globalRoot : root;
            const updated = resolveConflictById(targetRoot, conflictId, {
                status,
                rationale: typeof values.reason === 'string' ? values.reason : undefined,
            });
            if (!updated)
                throw new NotFoundError(`Conflict not found: ${conflictId}`);
            print(updated);
            return true;
        }
        const statusFilter = (typeof values.status === 'string' ? values.status : 'unresolved');
        if (!['open', 'contested', 'resolved_superseded', 'resolved_merged', 'dismissed', 'unresolved', 'all'].includes(statusFilter)) {
            throw new InputError('Invalid conflict status filter');
        }
        const entryFilter = typeof values.entry === 'string' ? values.entry : undefined;
        const items = listMergedConflicts(telemetryRootsForScope(root, globalRoot, scope), {
            status: statusFilter,
            entryId: entryFilter,
            limit: env.limit,
        });
        print({ scope, status: statusFilter, total: items.length, conflicts: items });
        return true;
    }
    if (action === 'lineage') {
        const rawId = requireText(args[0], 'record ID');
        const kb = openKnowledge(false);
        const resolved = kb.get(rawId, { ...filters, status: 'all', trackUsage: false });
        const targetId = resolved?.rawId ?? rawId;
        const roots = telemetryRootsForScope(root, globalRoot, scope);
        if (typeof values['wiki-root'] === 'string' && !roots.includes(wiki.root))
            roots.push(wiki.root);
        const graph = getMergedKnowledgeLineage(roots, targetId);
        print({
            ...graph,
            ...(resolved ? { kind: resolved.kind, scope: resolved.scope, status: resolved.status, title: resolved.title } : {}),
        });
        return true;
    }
    if (action === 'export') {
        const exporterPath = typeof values.exporter === 'string' ? values.exporter : undefined;
        if (values['list-targets']) {
            const adapters = await discoverExporterAdapters(root, globalRoot, exporterPath);
            print({
                targets: [...adapters.values()].map(item => ({
                    name: item.name,
                    source: item.source ?? 'builtin',
                    ...(item.description ? { description: item.description } : {}),
                })),
            });
            return true;
        }
        const kb = openKnowledge(false);
        const target = typeof values.target === 'string' ? values.target : 'json';
        const includeDeprecated = Boolean(values['include-deprecated']);
        const bundle = buildKnowledgeExportBundle({
            root,
            globalRoot,
            scope,
            layers: kb.getLayers(),
            kind: env.kind,
            categories: env.contextValues.categories,
            since: typeof values.since === 'string' ? values.since : undefined,
            includeDeprecated,
        });
        const report = await runKnowledgeExport(bundle, {
            root,
            globalRoot,
            target,
            targetProfile: typeof values['target-profile'] === 'string' ? values['target-profile'] : '',
            out: typeof values.out === 'string' ? values.out : undefined,
            databaseId: typeof values['database-id'] === 'string' ? values['database-id'] : undefined,
            parentPageId: typeof values['parent-page-id'] === 'string' ? values['parent-page-id'] : undefined,
            dryRun: Boolean(values['dry-run']),
            force: Boolean(values.force),
            includeDeprecated,
            exporterPath,
        });
        if (report.summary.errors > 0)
            process.exitCode = 1;
        if (target === 'json' && !values.out && !values['dry-run'] && report.bundle) {
            print(report.bundle);
            return true;
        }
        const { bundle: _omitBundle, ...summaryReport } = report;
        print(summaryReport);
        return true;
    }
    if (action === 'import') {
        if (args.length > 1)
            throw new InputError('Usage: evolve kb import [source] [--scope project|global] [--apply]');
        const source = realpathSync(args[0] ?? (scope === 'global' ? join(homedir(), '.maestro') : root));
        const project = values.project ?? (scope === 'global' && !args[0] ? 'maestro-global' : 'legacy-' + createHash('sha256').update(source).digest('hex').slice(0, 16));
        const entries = migrateLegacyWiki(wiki, source, project, Boolean(values.apply), { scope: writeScope, knowhowOnly: Boolean(values['knowhow-only']) });
        print({
            source, destination: wiki.root, project, scope: writeScope, applied: values.apply ?? false,
            new_entries: entries.filter(entry => !entry.existing).length,
            existing_entries: entries.filter(entry => entry.existing).length,
            needs_review: entries.filter(entry => entry.status === 'needs_review').length,
            entries,
        });
        return true;
    }
    if (action === 'propose') {
        const change = readJsonWithBom(requireText(args[0], 'change file'));
        const evidenceList = values.evidence ?? [];
        const linked = resolveLinkedCandidate(wiki, values);
        const proposed = proposeWikiChange(wiki, change, evidenceList, linked);
        const conflicts = detectAndRecordWikiProposalConflicts(wiki, proposed, {
            detectedBy: 'wiki_change',
            scope: writeScope,
        });
        print(conflicts.length ? { ...proposed, conflicts } : proposed);
        return true;
    }
    if (action === 'changes') {
        print(listWikiChanges(wiki, { id: args[0], entry: values.entry }));
        return true;
    }
    if (action === 'apply') {
        print(applyWikiChange(wiki, requireText(args[0], 'change ID')));
        return true;
    }
    if (action === 'ingest') {
        print(await wiki.ingest(requireText(args[0], 'source file'), { llm: modelClient(), propose: Boolean(values.propose) }));
        return true;
    }
    if (action === 'harvest' || action === 'candidates') {
        await handleKbHarvestAndCandidates(env);
        return true;
    }
    if (action === 'ui') {
        const { launchPanelCli } = await import('../panel/cli-launch.js');
        await launchPanelCli(root, globalRoot, values, result => print(result));
        return true;
    }
    if (action === 'mcp') {
        const { runMcpAppServer } = await import('../mcp-app-server.js');
        await runMcpAppServer({ root, globalRoot });
        return true;
    }
    return false;
}
