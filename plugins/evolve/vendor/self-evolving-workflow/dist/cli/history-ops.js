import { InputError, requireText } from '../common.js';
import { collectHistorySignals, queryCollectedSignals, readHistoryCursorMap, } from '../history-signals.js';
import { parseMemoryHosts } from '../memory-config.js';
import { listAgentHistory, searchAgentHistory, showAgentHistory } from '../memory-history.js';
import { renderHistoryListCompact, renderHistorySearchCompact, renderHistoryShowCompact } from '../search-format.js';
import { numberOption } from './context.js';
export async function handleHistoryCommand(env) {
    const { action, args, values, root, format, limit, page, print } = env;
    const hosts = typeof values.host === 'string' ? parseMemoryHosts(values.host) : undefined;
    const session = typeof values.session === 'string' ? values.session : undefined;
    const since = typeof values.since === 'string' ? values.since : undefined;
    const skill = typeof values.skill === 'string' ? values.skill : undefined;
    const sourceVal = typeof values.source === 'string' ? values.source : undefined;
    const roleVal = typeof values.role === 'string' ? values.role : undefined;
    if (action === 'collect') {
        const requestedSources = sourceVal
            ? sourceVal.split(',').map(item => item.trim()).filter(Boolean)
            : ['transcript', 'memory', 'wiki'];
        if (values.llm && !requestedSources.includes('llm'))
            requestedSources.push('llm');
        const validSources = new Set(['transcript', 'memory', 'wiki', 'llm']);
        if (!requestedSources.length || requestedSources.some(item => !validSources.has(item))) {
            throw new InputError('source must be transcript, memory, wiki, or llm');
        }
        const stats = await collectHistorySignals({
            root,
            hosts,
            session,
            sources: requestedSources,
            allProjects: Boolean(values['all-projects']),
            ...(requestedSources.includes('llm') ? { llm: env.modelClient } : {}),
        });
        if (stats.failures.length > 0)
            process.exitCode = 1;
        return print(stats);
    }
    if (action === 'list') {
        const summaries = await listAgentHistory({
            root,
            hosts,
            session,
            since,
            signalsOnly: Boolean(values['signals-only']),
            allProjects: Boolean(values['all-projects']),
            limit,
        });
        const cursors = readHistoryCursorMap(root);
        const enriched = summaries.map(item => {
            const cursor = cursors.get(`${item.host}:${item.session}`);
            return {
                ...item,
                collected_offset: cursor?.byte_offset ?? 0,
                collected_signals: cursor?.signal_count ?? 0,
                has_new_bytes: !cursor || cursor.path !== item.path || cursor.file_size > cursor.byte_offset,
            };
        });
        if (format === 'compact') {
            process.stdout.write(renderHistoryListCompact(enriched));
            return;
        }
        return print(enriched);
    }
    if (action === 'search') {
        const query = args.join(' ').trim() || undefined;
        const roles = roleVal
            ? roleVal.split(',').map(item => item.trim()).filter(Boolean)
            : undefined;
        if (roles?.some(role => !['user', 'assistant', 'tool', 'error'].includes(role))) {
            throw new InputError('role must be user, assistant, tool, or error');
        }
        const sourceSpec = (sourceVal ?? 'all').split(',').map(item => item.trim()).filter(Boolean);
        const validSearchSources = new Set(['all', 'signals', 'transcript', 'memory', 'wiki', 'llm']);
        if (!sourceSpec.length || sourceSpec.some(item => !validSearchSources.has(item))) {
            throw new InputError('source must be all, signals, transcript, memory, wiki, or llm');
        }
        const searchLimitValue = limit ?? 20;
        const searchPage = page ?? 1;
        const specificSignalKinds = sourceSpec.filter((item) => ['memory', 'wiki', 'llm'].includes(item));
        const onlyCollectedSignals = sourceSpec.includes('signals') ||
            (specificSignalKinds.length > 0 && !sourceSpec.includes('all') && !sourceSpec.includes('transcript'));
        const outputSearch = (result) => {
            if (format === 'compact') {
                process.stdout.write(renderHistorySearchCompact(result));
                return;
            }
            return print(result);
        };
        if (onlyCollectedSignals) {
            const sourceKinds = sourceSpec.includes('signals')
                ? (specificSignalKinds.length ? specificSignalKinds : undefined)
                : specificSignalKinds;
            return outputSearch(queryCollectedSignals(root, {
                query, regex: Boolean(values.regex), hosts: hosts,
                session, sourceKinds, roles, skill, since,
                limit: searchLimitValue, page: searchPage,
            }));
        }
        if (sourceSpec.includes('transcript') && !sourceSpec.includes('all')) {
            return outputSearch(await searchAgentHistory({
                root, query, regex: Boolean(values.regex), hosts, session, roles, skill,
                signalsOnly: Boolean(values['signals-only']), since,
                allProjects: Boolean(values['all-projects']),
                includeTools: values['include-tools'] ?? true,
                limit: searchLimitValue, page: searchPage,
            }));
        }
        // source === 'all': 合并已收集信号（transcript/memory/wiki/llm）与实时日志扫描并按事件维度去重。
        const collected = queryCollectedSignals(root, {
            query, regex: Boolean(values.regex), hosts: hosts,
            session, roles, skill, since, limit: 100, page: 1,
        });
        const live = (query || values['signals-only'] || skill || session || roles?.length)
            ? await searchAgentHistory({
                root, query, regex: Boolean(values.regex), hosts, session, roles, skill,
                signalsOnly: Boolean(values['signals-only']), since,
                allProjects: Boolean(values['all-projects']),
                includeTools: values['include-tools'] ?? true,
                limit: 100, page: 1,
            })
            : { total: 0, results: [] };
        const mergedMap = new Map();
        const transcriptSignalAnchors = new Set();
        for (const sig of collected.results) {
            if (sig.source_kind === 'transcript')
                transcriptSignalAnchors.add(sig.anchor);
            mergedMap.set(`${sig.anchor}::${sig.source_kind}::${sig.signal_type}`, { ...sig });
        }
        for (const hit of live.results) {
            if (!transcriptSignalAnchors.has(hit.anchor)) {
                mergedMap.set(`${hit.anchor}::live`, { source_kind: 'transcript', ...hit });
            }
        }
        const merged = [...mergedMap.values()].sort((left, right) => String(right.timestamp).localeCompare(String(left.timestamp)));
        const start = (searchPage - 1) * searchLimitValue;
        const paged = merged.slice(start, start + searchLimitValue);
        return outputSearch({
            total: merged.length,
            results: paged,
            pagination: {
                page: searchPage,
                limit: searchLimitValue,
                previousPage: searchPage > 1 ? searchPage - 1 : null,
                nextPage: start + searchLimitValue < merged.length ? searchPage + 1 : null,
            },
        });
    }
    if (action === 'show') {
        if (hosts && hosts.length > 1)
            throw new InputError('Choose one host for history show');
        const result = await showAgentHistory({
            root,
            session: requireText(args[0] ?? session, 'Session ID'),
            host: hosts?.[0],
            anchor: typeof values.anchor === 'string' ? values.anchor : undefined,
            context: numberOption(values.context, 'context'),
            includeTools: values['include-tools'] ?? true,
            allProjects: Boolean(values['all-projects']),
            page,
            limit,
        });
        if (format === 'compact') {
            process.stdout.write(renderHistoryShowCompact(result));
            return;
        }
        return print(result);
    }
    throw new InputError(`Unknown history command: ${action ?? ''}. Expected collect, list, search or show`);
}
