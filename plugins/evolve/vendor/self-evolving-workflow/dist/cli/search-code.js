import { existsSync } from 'node:fs';
import { CodeGraph } from '../code.js';
import { codeGraphBackend } from '../codegraph-sdk.js';
import { InputError, requireText } from '../common.js';
import { readEvolveSessions, workflowDbPath } from '../runtime/session-queries.js';
import { formatUnifiedContextJson, formatUnifiedMergedJson, projectCodeGraphItem, renderCodeSearchCompact, renderUnifiedContextCompact, renderUnifiedMergedCompact, } from '../search-format.js';
import { unifiedSearch } from '../search.js';
import { numberOption } from './context.js';
function buildQueryItemsForContext(result, knowledgeReads) {
    const items = [];
    const indices = new Map();
    let idx = 0;
    for (const item of result.constraints) {
        idx++;
        indices.set(`${item.kind}:${item.id}`, idx);
        items.push({ idx, kind: 'wiki', id: item.rawId, scope: item.scope });
    }
    for (const item of result.references) {
        idx++;
        indices.set(`${item.kind}:${item.id}`, idx);
        items.push({
            idx, kind: 'wiki', id: item.rawId, scope: item.scope,
            from_search_id: knowledgeReads.findSearchId('wiki', item.rawId, item.scope),
        });
    }
    for (const item of result.episodic) {
        idx++;
        indices.set(`${item.kind}:${item.id}`, idx);
        items.push({
            idx, kind: 'memory', id: item.rawId, scope: item.scope,
            from_search_id: knowledgeReads.findSearchId('memory', item.rawId, item.scope),
        });
    }
    for (const item of result.code) {
        idx++;
        indices.set(`code:${item.id}`, idx);
        items.push({
            idx, kind: 'code', id: item.id, scope: 'project',
            from_search_id: knowledgeReads.findSearchId('code', item.id, 'project'),
        });
    }
    return { items, indices };
}
function buildQueryItemsForMerged(result, knowledgeReads) {
    const items = [];
    const indices = new Map();
    result.results.forEach((item, index) => {
        const idx = index + 1;
        if (item.source === 'code') {
            indices.set(`code:${item.id}`, idx);
            items.push({
                idx, kind: 'code', id: item.id, scope: 'project',
                from_search_id: knowledgeReads.findSearchId('code', item.id, 'project'),
            });
        }
        else {
            indices.set(`${item.kind}:${item.id}`, idx);
            items.push({
                idx, kind: item.storageKind, id: item.rawId, scope: item.scope,
                from_search_id: knowledgeReads.findSearchId(item.storageKind, item.rawId, item.scope),
            });
        }
    });
    return { items, indices };
}
export async function handleUnifiedSearchCommand(env) {
    const { action, args, values, root, scope, format, verbose, filters, contextValues, knowledgeReads, print, persistTrace, withTrace, openKnowledge } = env;
    const from = typeof values.from === 'string' ? values.from : 'all';
    const selected = from.split(',').map(item => item.trim());
    if (!selected.length || selected.some(item => !['kb', 'code', 'all'].includes(item))) {
        throw new InputError('from must select kb, code or all');
    }
    const mode = typeof values.mode === 'string' ? values.mode : 'merged';
    if (mode !== 'merged' && mode !== 'context')
        throw new InputError('mode must be merged or context');
    const useKb = selected.some(item => item === 'kb' || item === 'all');
    const hasCode = scope !== 'global' && selected.some(item => item === 'code' || item === 'all');
    let preferredMemoryTypes;
    const sessionId = typeof values.session === 'string' ? values.session : undefined;
    if (mode === 'context' && sessionId && existsSync(workflowDbPath(root))) {
        const activeSession = readEvolveSessions(root, sessionId)[0];
        preferredMemoryTypes = activeSession?.runs.findLast(item => item.status === 'running')?.skill.search_profile?.memory;
    }
    const queryText = requireText([action, ...args].filter(Boolean).join(' '), 'query');
    const result = await unifiedSearch({
        kb: useKb ? openKnowledge() : undefined,
        code: hasCode ? new CodeGraph(root, { autoRefresh: true }) : undefined,
    }, queryText, {
        ...filters,
        repository: useKb || contextValues.repositoryExplicit ? filters.repository : undefined,
        from, mode, preferredMemoryTypes,
        budgetChars: numberOption(values['budget-chars'], 'budget-chars'),
        budgetTokens: numberOption(values['budget-tokens'], 'budget-tokens'),
        session: mode === 'context' ? undefined : filters.session,
        memorySession: typeof values['memory-session'] === 'string' ? values['memory-session'] : undefined,
        contextScope: {
            ...(sessionId ? { session_id: sessionId } : {}),
            ...(contextValues.task ? { task_kind: contextValues.task } : {}),
            ...(contextValues.paths?.length ? { paths: contextValues.paths } : {}),
        },
    });
    let searchId;
    let indices;
    if (knowledgeReads) {
        const mapped = result.mode === 'context'
            ? buildQueryItemsForContext(result, knowledgeReads)
            : buildQueryItemsForMerged(result, knowledgeReads);
        indices = mapped.indices;
        searchId = knowledgeReads.recordQuery(result.query, mapped.items);
    }
    const formatted = result.mode === 'context'
        ? formatUnifiedContextJson(result, { searchId, indices, verbose })
        : formatUnifiedMergedJson(result, { searchId, indices, verbose });
    if (format === 'compact') {
        persistTrace();
        const text = result.mode === 'context'
            ? renderUnifiedContextCompact(formatted)
            : renderUnifiedMergedCompact(formatted);
        process.stdout.write(text);
        return;
    }
    print(withTrace(formatted));
}
export async function handleCodeCommand(env) {
    const { action, args, values, root, format, verbose, limit, knowledgeReads, print, persistTrace, withTrace } = env;
    const code = new CodeGraph(root, { autoRefresh: true });
    const formatGraphList = (items) => {
        if (verbose)
            return items;
        const allIds = items.map(item => item.node.id);
        return items.map(item => projectCodeGraphItem(item, allIds));
    };
    const outputGraphList = (items) => {
        if (items === null) {
            if (format === 'compact') {
                process.stdout.write('(no path)\n');
                return;
            }
            return print(null);
        }
        const formatted = formatGraphList(items);
        if (format === 'compact') {
            process.stdout.write(renderCodeSearchCompact({ results: formatted }));
            return;
        }
        return print(formatted);
    };
    switch (action) {
        case 'backend': return print(codeGraphBackend(root));
        case 'build': return print(await code.build());
        case 'sync': return print(await code.sync());
        case 'search': {
            const query = args.join(' ');
            const result = await code.search(query, limit);
            let searchId;
            if (knowledgeReads) {
                const subSearchId = knowledgeReads.recordSearch({
                    source: 'code', query,
                    returnedIds: result.flatMap(item => typeof item.node?.id === 'string' ? [item.node.id] : []),
                });
                const queryItems = result.flatMap((item, index) => typeof item.node?.id === 'string'
                    ? [{ idx: index + 1, kind: 'code', id: item.node.id, scope: 'project', from_search_id: subSearchId }]
                    : []);
                searchId = knowledgeReads.recordQuery(query, queryItems);
            }
            const allIds = result.map(item => item.node.id);
            const projected = verbose
                ? result.map((item, index) => ({ ...(searchId ? { idx: index + 1 } : {}), ...item }))
                : result.map((item, index) => projectCodeGraphItem(item, allIds, searchId ? index + 1 : undefined));
            if (format === 'compact') {
                persistTrace();
                process.stdout.write(renderCodeSearchCompact({
                    search_id: searchId,
                    results: projected,
                }));
                return;
            }
            if (knowledgeReads)
                return print(withTrace({ ...(searchId ? { search_id: searchId } : {}), results: projected }));
            return print(projected);
        }
        case 'graph': {
            const raw = args.length > 1
                ? await code.trace(requireText(args[0], 'from id'), requireText(args[1], 'to id'))
                : await (async () => {
                    const direction = typeof values.direction === 'string' ? values.direction : 'callers';
                    if (direction !== 'callers' && direction !== 'callees')
                        throw new InputError('direction must be callers or callees');
                    const { numberOption } = await import('./context.js');
                    return code.neighbors(requireText(args[0], 'symbol id'), direction, numberOption(values.depth, 'depth') ?? 1);
                })();
            return outputGraphList(raw);
        }
        case 'callers':
        case 'callees': {
            const { numberOption } = await import('./context.js');
            const depth = numberOption(values.depth, 'depth') ?? 1;
            const raw = await code.neighbors(requireText(args[0], 'symbol id'), action, depth);
            return outputGraphList(raw);
        }
        case 'trace': {
            const raw = await code.trace(requireText(args[0], 'from id'), requireText(args[1], 'to id'));
            return outputGraphList(raw);
        }
        default:
            throw new InputError(`Unknown code command: ${action ?? ''}. Expected backend, build, sync, search, graph, callers, callees or trace`);
    }
}
