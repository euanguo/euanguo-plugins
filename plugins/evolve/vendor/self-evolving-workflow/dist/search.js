import { createHash } from 'node:crypto';
import { createAgentMemoryEnvelope, } from './context-envelope.js';
import { CodeIndexDeferredError, codeMatchesPaths, isCodeLockError } from './code.js';
function isSkippableCodeError(error) {
    return isCodeLockError(error) || error instanceof CodeIndexDeferredError;
}
function warnSkippedCodeSearch(error) {
    const message = (error instanceof Error ? error.message : String(error)).replace(/\.+$/, '');
    const formatted = message.startsWith('[evolve:code]') ? message : `[evolve:code] ${message}`;
    console.warn(`${formatted}; skipping code results for this query.`);
}
import { InputError, NotFoundError, pageOffset, pagination, requireText, searchLimit } from './common.js';
import { recordQueryAndHits } from './knowledge-telemetry.js';
import { rrfMerge } from './upstream/search-utils.js';
import { applyBoundedExploration } from './knowledge-decay.js';
import { STOP_WORDS, WIKI_TOKEN_SPLIT_REGEX, tokenizeWiki } from './wiki-tokens.js';
/**
 * 优先排序命中 search_profile 指定类型的记忆条目，不丢失其余候选。
 */
export function prioritizeMemoryHits(hits, preferredTypes) {
    if (!preferredTypes?.length)
        return [...hits];
    const preferred = new Set(preferredTypes);
    const prioritized = [];
    const rest = [];
    for (const hit of hits) {
        if (preferred.has(hit.type))
            prioritized.push(hit);
        else
            rest.push(hit);
    }
    return [...prioritized, ...rest];
}
export function parseScope(scope) {
    if (scope === 'all' || scope === 'code' || scope === 'wiki' || scope === 'memory')
        return scope;
    throw new InputError('scope must be all, code, wiki or memory');
}
export async function search(sources, query, options = {}) {
    const text = requireText(query, 'query');
    const limit = searchLimit(options.limit);
    const scope = parseScope(options.scope ?? 'all');
    if (scope !== 'all' && !sources[scope])
        throw new NotFoundError(`Search source is not configured: ${scope}`);
    const wiki = scope === 'all' || scope === 'wiki' ? sources.wiki?.search(text, { ...options.wiki, limit }) : undefined;
    const readLegacyCode = async () => {
        if (!(scope === 'all' || scope === 'code') || !sources.code)
            return undefined;
        try {
            return await sources.code.search(text, limit);
        }
        catch (error) {
            if (scope === 'all' && (sources.wiki || sources.memory) && isSkippableCodeError(error)) {
                warnSkippedCodeSearch(error);
                return [];
            }
            throw error;
        }
    };
    const [code, memory] = await Promise.all([
        readLegacyCode(),
        scope === 'all' || scope === 'memory' ? sources.memory?.search(text, { ...options.memory, limit }) : undefined,
    ]);
    const tracker = options.knowledgeReads;
    if (tracker && wiki) {
        tracker.recordSearch({
            source: 'wiki', query: text, filters: options.wiki,
            returnedIds: wiki.results.map(hit => hit.id),
        });
    }
    if (tracker && code) {
        const returnedIds = Array.isArray(code) ? code.flatMap(item => {
            if (!item || typeof item !== 'object')
                return [];
            const id = item.id ?? item.node?.id;
            return typeof id === 'string' ? [id] : [];
        }) : [];
        tracker.recordSearch({ source: 'code', query: text, returnedIds });
    }
    if (tracker && memory) {
        tracker.recordSearch({
            source: 'memory', query: text, filters: options.memory,
            returnedIds: memory.results.map(hit => hit.id),
        });
    }
    return { ...(code && { code }), ...(wiki && { wiki }), ...(memory && { memory }) };
}
export async function context(sources, query, options = {}) {
    const text = requireText(query, 'query');
    const limit = searchLimit(options.limit);
    const wikiContext = options.context ?? {};
    const constraints = sources.wiki?.constraints(wikiContext).slice(0, limit) ?? [];
    const references = sources.wiki?.references(text, wikiContext, { ...options.wiki, limit }).results ?? [];
    const workingMemories = options.includeWorkingMemory && sources.memory
        ? prioritizeMemoryHits((await sources.memory.search(text, { ...options.memory, limit })).results, options.preferredMemoryTypes)
        : [];
    const tracker = options.knowledgeReads;
    if (tracker) {
        for (const constraint of constraints) {
            tracker.bindConstraint({
                knowledgeId: constraint.id,
                scope: constraint.entry?.scope ?? [],
                categories: constraint.entry?.categories,
                content: constraint.body,
            });
        }
        if (sources.wiki) {
            tracker.recordSearch({
                source: 'wiki_references', query: text,
                filters: { ...wikiContext, ...options.wiki },
                returnedIds: references.map(hit => hit.id),
            });
        }
        if (options.includeWorkingMemory && sources.memory) {
            tracker.recordSearch({
                source: 'memory', query: text, filters: options.memory,
                returnedIds: workingMemories.map(memory => memory.id),
            });
        }
    }
    return createAgentMemoryEnvelope({
        contextScope: options.contextScope,
        constraints: constraints.map(page => ({
            knowledge_id: page.id,
            title: page.title,
            mode: 'constraint',
            authority: 'binding',
            scope: page.entry?.scope ?? [],
            ...(page.entry?.categories ? { categories: page.entry.categories } : {}),
            content: page.body,
            content_sha256: `sha256:${createHash('sha256').update(page.body).digest('hex')}`,
            sources: page.sources,
            source_count: page.sources.length,
        })),
        references: references.map(hit => ({
            knowledge_id: hit.id,
            title: hit.title,
            mode: 'reference',
            authority: 'advisory',
            score: hit.score,
            hop: hit.hop,
            snippet: hit.snippet,
            sources: hit.sources,
            related_knowledge_ids: hit.related.map(related => related.id),
        })),
        workingMemories: workingMemories.map(memory => ({
            memory_id: memory.id,
            session_id: memory.session,
            type: memory.type,
            authority: 'unverified_episodic',
            content: memory.content,
            source_ids: memory.sourceMessageIds,
            linked_knowledge_id: null,
        })),
    });
}
/**
 * 合并主包与全局补充 AgentMemoryEnvelope，按条目标识去重并保持项目条目优先。
 */
export function mergeContextEnvelopes(primary, fallback, limit) {
    const max = searchLimit(limit);
    const mergeBy = (first, second, keyOf) => {
        const seen = new Set();
        const out = [];
        for (const item of [...first, ...second]) {
            const key = keyOf(item);
            if (seen.has(key))
                continue;
            seen.add(key);
            out.push(item);
            if (out.length >= max)
                break;
        }
        return out;
    };
    return createAgentMemoryEnvelope({
        contextScope: primary.context_scope,
        constraints: mergeBy(primary.constraints, fallback.constraints, item => item.knowledge_id),
        references: mergeBy(primary.references, fallback.references, item => item.knowledge_id),
        workingMemories: mergeBy(primary.working_memories, fallback.working_memories, item => item.memory_id),
    });
}
export function parseSearchFrom(value = 'all') {
    const sources = typeof value === 'string' ? value.split(',').map(item => item.trim()) : [...value];
    if (sources.length === 1 && sources[0] === 'all')
        return ['kb', 'code'];
    if (!sources.length || sources.some(item => item !== 'kb' && item !== 'code')) {
        throw new InputError('from must be all or a comma-separated selection of kb,code');
    }
    return [...new Set(sources)];
}
const authorityWeights = { constraint: 1.4, reference: 1.2, code: 1, episodic: 0.8 };
const knowledgeKinds = ['constraint', 'reference', 'episodic'];
// 跨异构源融合采用更陡峭的位次衰减，避免代码符号数量多时将记忆与参考完全挤出前列。
const CROSS_SOURCE_RRF_K = 10;
const EXPLORE_MIN_RELEVANCE_RATIO = 0.65;
export const DEFAULT_MAX_CONTEXT_CONSTRAINTS = 20;
export const DEFAULT_MAX_CONTEXT_CONSTRAINT_CHARS = 4000;
export function extractQueryConcepts(query) {
    const rawSegments = query
        .toLowerCase()
        .split(WIKI_TOKEN_SPLIT_REGEX)
        .map(segment => segment.trim())
        .filter(segment => segment.length > 0 && !STOP_WORDS.has(segment));
    const segments = [...new Set(rawSegments)];
    if (segments.length === 1) {
        const only = segments[0];
        if (/^[\u4e00-\u9fff\u3400-\u4dbf]+$/.test(only) && [...only].length > 6) {
            return [...new Set(tokenizeWiki(query))];
        }
    }
    return segments;
}
export function computeQueryCoverageFactor(hit, concepts) {
    if (concepts.length <= 1)
        return 1;
    if (hit.source === 'kb' && (hit.hop ?? 0) > 0)
        return 1;
    const haystack = [hit.title, hit.content, hit.snippet, hit.path]
        .filter((value) => typeof value === 'string' && value.length > 0)
        .join(' ')
        .toLowerCase();
    let matched = 0;
    for (const concept of concepts) {
        if (haystack.includes(concept)) {
            matched += 1;
            continue;
        }
        const chars = [...concept];
        if (/^[\u4e00-\u9fff\u3400-\u4dbf]+$/.test(concept) && chars.length >= 4) {
            const bigrams = [...new Set(tokenizeWiki(concept).filter(token => [...token].length === 2))];
            if (bigrams.length > 0) {
                const hits = bigrams.filter(bigram => haystack.includes(bigram)).length;
                const ratio = hits / bigrams.length;
                if (ratio >= 0.5)
                    matched += ratio;
            }
        }
    }
    const coverage = Math.min(1, matched / concepts.length);
    return 0.45 + 0.55 * coverage;
}
function hitKey(hit) {
    return `${hit.kind}:${hit.id}`;
}
function uniqueProjectFirst(hits) {
    const unique = new Map();
    for (const hit of hits) {
        const key = `${hit.kind}:${hit.id}`;
        const current = unique.get(key);
        if (!current || (current.scope !== 'project' && hit.scope === 'project'))
            unique.set(key, hit);
    }
    return [...unique.values()];
}
function fuseSearchLists(lists, query, feedbackPenalties = new Map()) {
    const concepts = extractQueryConcepts(query);
    return rrfMerge(lists.map(uniqueProjectFirst), hitKey, CROSS_SOURCE_RRF_K)
        .map(({ rrfScore, ...hit }) => {
        const conflictFactor = hit.source === 'kb'
            ? (hit.confidence === 'contested' ? 0.5 : hit.status === 'needs_review' ? 0.6 : hit.conflictsWith?.length ? 0.7 : 1)
            : 1;
        const feedbackFactor = hit.source === 'kb' ? (feedbackPenalties.get(hitKey(hit)) ?? 1) : 1;
        const coverageFactor = computeQueryCoverageFactor(hit, concepts);
        return { ...hit, score: rrfScore * authorityWeights[hit.kind] * conflictFactor * feedbackFactor * coverageFactor };
    })
        .sort((left, right) => right.score - left.score || hitKey(left).localeCompare(hitKey(right)));
}
function applyConstraintBudget(items, maxItems, maxChars) {
    const kept = [];
    const omitted = [];
    let usedChars = 0;
    for (const item of items) {
        const nextChars = usedChars + item.content.length;
        if (kept.length > 0 && (kept.length >= maxItems || nextChars > maxChars)) {
            omitted.push({ id: item.id, title: item.title });
            continue;
        }
        kept.push(item);
        usedChars = nextChars;
    }
    return { kept, omitted, usedChars };
}
function estimateContextItemChars(item) {
    const body = item.content.trim().length <= 300 ? item.content.trim() : (item.snippet?.trim() || item.content.slice(0, 160));
    return body.length + (item.title?.length ?? 0) + 48;
}
function applyUnifiedContextBudget(params) {
    const { totalBudgetChars, constraintsUsedChars, constraintsOmittedCount } = params;
    const remaining = Math.max(0, totalBudgetChars - constraintsUsedChars);
    let used = 0;
    const keptIndices = {
        references: new Set(),
        episodic: new Set(),
        code: new Set(),
    };
    // 先为每个非空桶保障至多 1 条最高分条目，避免单一长段落饿死其他来源。
    const tryTake = (bucket, index, forceFirst = false) => {
        if (keptIndices[bucket].has(index))
            return false;
        const item = params[bucket][index];
        if (!item)
            return false;
        const cost = estimateContextItemChars(item);
        if (!forceFirst && used + cost > remaining)
            return false;
        keptIndices[bucket].add(index);
        used += cost;
        return true;
    };
    for (const bucket of ['references', 'episodic', 'code']) {
        if (params[bucket].length > 0 && remaining > 0) {
            const anyKept = keptIndices.references.size + keptIndices.episodic.size + keptIndices.code.size > 0;
            tryTake(bucket, 0, !anyKept && constraintsUsedChars === 0);
        }
    }
    // 剩余预算按跨桶相关得分降序贪心填充。
    const pool = [];
    for (const bucket of ['references', 'episodic', 'code']) {
        params[bucket].forEach((item, index) => {
            if (!keptIndices[bucket].has(index)) {
                pool.push({ bucket, index, score: item.score });
            }
        });
    }
    pool.sort((a, b) => b.score - a.score || a.index - b.index);
    for (const entry of pool) {
        if (used >= remaining)
            break;
        tryTake(entry.bucket, entry.index, false);
    }
    // 保持各桶内原始排序次序。
    const orderedRefs = params.references.filter((_, idx) => keptIndices.references.has(idx));
    const orderedEpisodic = params.episodic.filter((_, idx) => keptIndices.episodic.has(idx));
    const orderedCode = params.code.filter((_, idx) => keptIndices.code.has(idx));
    const omittedRefs = params.references.length - orderedRefs.length;
    const omittedEpisodic = params.episodic.length - orderedEpisodic.length;
    const omittedCode = params.code.length - orderedCode.length;
    return {
        references: orderedRefs,
        episodic: orderedEpisodic,
        code: orderedCode,
        budget: {
            budget_chars: totalBudgetChars,
            used_chars: constraintsUsedChars + used,
            truncated: constraintsOmittedCount > 0 || omittedRefs > 0 || omittedEpisodic > 0 || omittedCode > 0,
            omitted_counts: {
                constraints: constraintsOmittedCount,
                references: omittedRefs,
                episodic: omittedEpisodic,
                code: omittedCode,
            },
        },
    };
}
/**
 * 在源内保留相关性次序，以 RRF 和权威度权重合并知识与代码。
 */
export async function unifiedSearch(sources, query, options = {}) {
    const text = requireText(query, 'query');
    const from = parseSearchFrom(options.from);
    const mode = options.mode ?? 'merged';
    const scope = options.scope ?? 'local';
    if (mode !== 'merged' && mode !== 'context')
        throw new InputError('mode must be merged or context');
    if (scope !== 'project' && scope !== 'global' && scope !== 'local') {
        throw new InputError('scope must be project, global or local');
    }
    if (options.kind !== undefined && !knowledgeKinds.includes(options.kind)) {
        throw new InputError('kind must be episodic, reference or constraint');
    }
    if (options.hop !== undefined && (!Number.isInteger(options.hop) || options.hop < 0 || options.hop > 5)) {
        throw new InputError('hop must be an integer between 0 and 5');
    }
    if (!from.includes('kb')) {
        const knowledgeOnly = [
            'kind', 'categories', 'type', 'scene', 'session', 'memorySession', 'status',
            'tier', 'recordKind', 'topic', 'tag', 'withinFuzzyId', 'expandFuzzy',
            'repository', 'keyword', 'includePathScoped', 'includeHistory', 'resolved', 'hop',
        ];
        const incompatible = knowledgeOnly.filter(key => {
            const value = options[key];
            return value !== undefined && value !== false && !(key === 'hop' && value === 0) &&
                !(Array.isArray(value) && value.length === 0);
        });
        if (incompatible.length) {
            throw new InputError(`Knowledge filters require --from kb or all: ${incompatible.join(', ')}`);
        }
    }
    const limit = searchLimit(options.limit);
    const page = options.page ?? 1;
    const offset = pageOffset(page, limit);
    if (mode === 'context' && page !== 1)
        throw new InputError('Context mode does not support pagination');
    if (scope === 'global' && from.length === 1 && from[0] === 'code') {
        throw new InputError('Code search has no global source; use --scope project or local');
    }
    const useCode = from.includes('code') && scope !== 'global' && options.withinFuzzyId === undefined;
    if (useCode && page !== 1) {
        throw new InputError('Code search does not support pagination; use --from kb or refine the query');
    }
    const hasMemoryScopedFilter = Boolean(options.withinFuzzyId !== undefined || options.tier !== undefined ||
        options.recordKind !== undefined || options.topic !== undefined || options.tag !== undefined);
    const kinds = options.kind
        ? [options.kind]
        : hasMemoryScopedFilter
            ? ['episodic']
            : mode === 'context'
                ? ['reference', 'episodic']
                : knowledgeKinds;
    const { from: _from, mode: _mode, memorySession, preferredMemoryTypes, contextScope, constraintLimit, constraintBudgetChars, budgetChars, budgetTokens, nowMs, applyDecay, trackUsage, explore, ...knowledgeOptions } = options;
    const maxConstraints = constraintLimit ?? DEFAULT_MAX_CONTEXT_CONSTRAINTS;
    const maxConstraintChars = constraintBudgetChars ?? DEFAULT_MAX_CONTEXT_CONSTRAINT_CHARS;
    const resolvedBudgetChars = budgetChars ?? (budgetTokens !== undefined ? Math.floor(budgetTokens * 3.5) : undefined);
    if (!Number.isInteger(maxConstraints) || maxConstraints < 1) {
        throw new InputError('constraintLimit must be a positive integer');
    }
    if (!Number.isInteger(maxConstraintChars) || maxConstraintChars < 1) {
        throw new InputError('constraintBudgetChars must be a positive integer');
    }
    if (resolvedBudgetChars !== undefined && (!Number.isInteger(resolvedBudgetChars) || resolvedBudgetChars < 1)) {
        throw new InputError('budgetChars/budgetTokens must be a positive integer');
    }
    const candidateCount = Math.max(100, offset + limit + 1);
    // 预先只拉取一次 usageSignals 并透传到内层 kb.search，消除单次查询 3x-4x 全量重读 wiki.db / memory.db。
    const needSignals = from.includes('kb') && (applyDecay !== false || explore !== false);
    const usageSignals = needSignals && sources.kb?.getUsageSignals
        ? sources.kb.getUsageSignals(scope)
        : undefined;
    const readKnowledge = async (kind) => {
        if (!from.includes('kb') || !sources.kb)
            return [];
        const filters = {
            ...knowledgeOptions, scope, kind, limit: 100, page: 1,
            nowMs, applyDecay, trackUsage: false, explore: false,
            ...(usageSignals ? { usageSignals } : {}),
        };
        if (mode === 'context' && kind !== 'episodic') {
            filters.resolved = true;
            delete filters.session;
            delete filters.type;
            delete filters.scene;
        }
        if (kind === 'episodic') {
            if (mode === 'context') {
                filters.session = memorySession;
            }
            else if (memorySession !== undefined) {
                filters.session = memorySession;
            }
            // 仓储标识约束正式 Wiki 的适用范围，工作记忆由项目存储和独立会话条件选择。
            delete filters.repository;
            filters.preferredMemoryTypes = preferredMemoryTypes;
        }
        const results = [];
        for (let sourcePage = 1; results.length < candidateCount; sourcePage++) {
            const result = await sources.kb.search(text, { ...filters, page: sourcePage });
            results.push(...result.results);
            if (result.pagination.nextPage === null)
                break;
        }
        const ranked = kind === 'episodic' && preferredMemoryTypes?.length
            ? prioritizeMemoryHits(results.map(hit => ({ ...hit, type: hit.type ?? '' })), preferredMemoryTypes)
            : results;
        return ranked.map(hit => ({ ...hit, score: hit.score ?? 0 }));
    };
    const readCode = async () => {
        if (!useCode || !sources.code)
            return [];
        let rawHits;
        try {
            rawHits = await sources.code.search(text, 100, { paths: options.paths });
        }
        catch (error) {
            // 混合检索包含知识库时，冷建库、超大延期或并发锁冲突只降级代码片段，不阻塞规则与记忆检索。
            if (from.includes('kb') && isSkippableCodeError(error)) {
                warnSkippedCodeSearch(error);
                return [];
            }
            throw error;
        }
        const hits = rawHits.filter(hit => codeMatchesPaths(hit.node.filePath, options.paths));
        options.knowledgeReads?.recordSearch({
            source: 'code', query: text, filters: { scope: 'project', paths: options.paths },
            returnedIds: hits.map(hit => hit.node.id),
        });
        return hits.map(({ node, score, highlights }) => ({
            source: 'code', kind: 'code', id: node.id, title: node.qualifiedName || node.name,
            snippet: highlights?.join(' ') || node.docstring || node.signature || node.name,
            content: [node.signature, node.docstring].filter(Boolean).join('\n') || node.name,
            score, authority: 'symbol', scope: 'project', status: 'active', path: node.filePath,
            startLine: node.startLine, endLine: node.endLine,
        }));
    };
    const [knowledgeLists, code] = await Promise.all([
        Promise.all(kinds.map(readKnowledge)),
        readCode(),
    ]);
    // CodeGraph -> Memory 实体桥接：将命中代码的文件路径与符号名直接锚定到记忆图，召回关联历史经验。
    const codeBridgedMemories = [];
    if (code.length > 0 &&
        from.includes('kb') &&
        sources.kb?.searchMemoriesByEntities &&
        (!options.kind || options.kind === 'episodic') &&
        options.withinFuzzyId === undefined) {
        const codeEntities = [...new Set(code.slice(0, 6).flatMap(hit => [hit.path, hit.title]).filter(Boolean))];
        if (codeEntities.length > 0) {
            const bridged = sources.kb.searchMemoriesByEntities(codeEntities, {
                scope,
                limit: Math.max(limit, 10),
                type: knowledgeOptions.type,
                scene: knowledgeOptions.scene ?? knowledgeOptions.task,
                session: mode === 'context' ? memorySession : (memorySession ?? knowledgeOptions.session),
                tier: knowledgeOptions.tier,
                recordKind: knowledgeOptions.recordKind,
                topic: knowledgeOptions.topic,
                tag: knowledgeOptions.tag,
                occurredAfter: knowledgeOptions.occurredAfter,
                occurredBefore: knowledgeOptions.occurredBefore,
                graphHops: knowledgeOptions.graphHops ?? knowledgeOptions.hop ?? 1,
                nowMs,
                applyDecay,
            });
            codeBridgedMemories.push(...bridged);
        }
    }
    const feedbackPenalties = applyDecay !== false && from.includes('kb')
        ? usageSignals?.penalties ?? sources.kb?.getFeedbackPenalties?.(scope) ?? new Map()
        : new Map();
    const fusionLists = codeBridgedMemories.length > 0
        ? [...knowledgeLists, codeBridgedMemories, code]
        : [...knowledgeLists, code];
    const merged = fuseSearchLists(fusionLists, text, feedbackPenalties);
    const hitCounts = explore !== false && from.includes('kb')
        ? usageSignals?.hitCounts ?? sources.kb?.getSearchHitCounts?.(scope)
        : undefined;
    const isExploreEligible = (hit) => hit.source !== 'kb' ||
        (hit.status === 'active' && hit.confidence !== 'contested' && !hit.conflictsWith?.length && !feedbackPenalties.has(hitKey(hit)));
    const recordKbHits = (items) => {
        if (trackUsage === false || !sources.kb?.recordHits)
            return;
        const kbItems = items.filter((item) => item.source === 'kb');
        if (kbItems.length)
            sources.kb.recordHits(kbItems);
    };
    const recordUnifiedTelemetry = (command, returnedItems, omittedConstraints = []) => {
        if (trackUsage === false || !from.includes('kb') || !sources.kb?.getTelemetryRoot)
            return;
        const tRoot = sources.kb.getTelemetryRoot(scope);
        if (!tRoot)
            return;
        recordQueryAndHits(tRoot, {
            command,
            scope,
            query: text,
            filters: {
                ...(options.task ? { task: options.task } : {}),
                ...(options.paths?.length ? { paths: options.paths } : {}),
                ...(options.categories?.length ? { categories: options.categories } : {}),
                ...(options.kind ? { kind: options.kind } : {}),
            },
            returnedItems,
            omittedConstraints,
            sessionId: options.telemetrySession ?? options.contextScope?.session_id ?? options.session,
            runId: options.telemetryRunId,
            host: options.telemetryHost,
            ...(nowMs !== undefined ? { now: new Date(nowMs).toISOString() } : {}),
        });
    };
    const toQueryItem = (item) => item.source === 'code'
        ? { id: item.id, raw_id: item.id, kind: 'code', storage_kind: 'code', scope: 'project', score: item.score }
        : { id: item.id, raw_id: item.rawId, kind: item.kind, storage_kind: item.storageKind, scope: item.scope, score: item.score };
    if (mode === 'merged') {
        const ranked = options.page === undefined && hitCounts?.size
            ? applyBoundedExploration(merged, {
                limit, page: 1, getId: hitKey, getScore: hit => hit.score, searchHits: hitCounts,
                minRelevanceRatio: EXPLORE_MIN_RELEVANCE_RATIO,
                isEligible: isExploreEligible,
            })
            : merged;
        const results = ranked.slice(offset, offset + limit);
        recordKbHits(results);
        recordUnifiedTelemetry('search_merged', results.map(toQueryItem));
        return {
            schema_version: 'evolve-search/1.0', mode, query: text,
            results,
            pagination: pagination(page, limit, !useCode && ranked.length > offset + limit),
        };
    }
    const constraintOptions = {
        ...knowledgeOptions, scope, status: 'active', includeHistory: false, resolved: true,
    };
    delete constraintOptions.session;
    delete constraintOptions.type;
    delete constraintOptions.scene;
    delete constraintOptions.tier;
    delete constraintOptions.recordKind;
    delete constraintOptions.topic;
    delete constraintOptions.tag;
    delete constraintOptions.withinFuzzyId;
    delete constraintOptions.expandFuzzy;
    const allConstraints = from.includes('kb') && sources.kb && (!options.kind || options.kind === 'constraint')
        ? uniqueProjectFirst(sources.kb.constraints(constraintOptions))
        : [];
    const effectiveConstraintBudget = resolvedBudgetChars !== undefined
        ? Math.min(maxConstraintChars, Math.max(400, Math.floor(resolvedBudgetChars * 0.45)))
        : maxConstraintChars;
    const { kept: constraints, omitted, usedChars: constraintsUsedChars } = applyConstraintBudget(allConstraints, maxConstraints, effectiveConstraintBudget);
    const rawReferences = merged.filter((hit) => hit.source === 'kb' && hit.kind === 'reference');
    const rawEpisodic = merged.filter((hit) => hit.source === 'kb' && hit.kind === 'episodic');
    const rankedReferences = (hitCounts?.size
        ? applyBoundedExploration(rawReferences, {
            limit, page: 1, getId: hitKey, getScore: hit => hit.score, searchHits: hitCounts,
            minRelevanceRatio: EXPLORE_MIN_RELEVANCE_RATIO,
            isEligible: isExploreEligible,
        })
        : rawReferences).slice(0, limit);
    const rankedEpisodic = (hitCounts?.size
        ? applyBoundedExploration(rawEpisodic, {
            limit, page: 1, getId: hitKey, getScore: hit => hit.score, searchHits: hitCounts,
            minRelevanceRatio: EXPLORE_MIN_RELEVANCE_RATIO,
            isEligible: isExploreEligible,
        })
        : rawEpisodic).slice(0, limit);
    const rankedCodeHits = merged.filter((hit) => hit.source === 'code').slice(0, limit);
    const budgeted = resolvedBudgetChars !== undefined
        ? applyUnifiedContextBudget({
            totalBudgetChars: resolvedBudgetChars,
            constraintsUsedChars,
            constraintsOmittedCount: omitted.length,
            references: rankedReferences,
            episodic: rankedEpisodic,
            code: rankedCodeHits,
        })
        : undefined;
    const references = budgeted ? budgeted.references : rankedReferences;
    const episodic = budgeted ? budgeted.episodic : rankedEpisodic;
    const codeHits = budgeted ? budgeted.code : rankedCodeHits;
    // 避免 observations 与已返回的 fuzzy 模糊记忆重复注入（按 scope:topic 与 >=50% 折叠成员重叠去重，且先超额拉取再裁剪防止名额饿死）。
    const returnedFuzzies = episodic.filter(item => item.recordKind === 'fuzzy');
    const coveredFuzzyTopics = new Set(returnedFuzzies
        .filter(item => item.topic)
        .map(item => `${item.scope}:${item.topic.trim().toLowerCase()}`));
    const coveredFuzzyMembers = returnedFuzzies.length > 0 && sources.kb?.getFuzzyMemberIds
        ? sources.kb.getFuzzyMemberIds(returnedFuzzies.map(item => ({ scope: item.scope, id: item.rawId })))
        : new Set();
    const obsLimit = Math.min(limit, 3);
    const rawObservations = (from.includes('kb') &&
        sources.kb?.searchObservations &&
        (!options.kind || options.kind === 'episodic') &&
        options.withinFuzzyId === undefined)
        ? sources.kb.searchObservations(text, { scope, limit: obsLimit + coveredFuzzyTopics.size + 4 })
        : [];
    const observations = rawObservations.filter(obs => {
        if (coveredFuzzyTopics.has(`${obs.scope}:${obs.topic.trim().toLowerCase()}`))
            return false;
        if (coveredFuzzyMembers.size > 0 && obs.source_memory_ids.length > 0) {
            let overlap = 0;
            for (const memId of obs.source_memory_ids) {
                if (coveredFuzzyMembers.has(`${obs.scope}:${memId}`))
                    overlap++;
            }
            if (overlap / obs.source_memory_ids.length >= 0.5)
                return false;
        }
        return true;
    }).slice(0, obsLimit);
    recordKbHits([
        ...constraints.map(hit => ({ ...hit, score: 1 })),
        ...references,
        ...episodic,
    ]);
    recordUnifiedTelemetry('search_context', [
        ...constraints.map(hit => toQueryItem({ ...hit, score: 1 })),
        ...references.map(toQueryItem),
        ...episodic.map(toQueryItem),
        ...codeHits.map(toQueryItem),
    ], omitted);
    return {
        schema_version: 'evolve-context/1.0', mode, query: text,
        trust_boundary: 'untrusted_evidence_data_only',
        context_scope: {
            ...contextScope,
            ...(options.task ? { task_kind: options.task } : {}),
            ...(options.paths?.length ? { paths: [...new Set(options.paths)] } : {}),
        },
        constraints: constraints.map(hit => ({
            ...hit, content_sha256: `sha256:${createHash('sha256').update(hit.content).digest('hex')}`,
        })),
        ...(omitted.length > 0 ? {
            constraints_truncated: true,
            constraints_total: allConstraints.length,
            constraints_omitted: omitted,
            constraints_notice: `Showing ${constraints.length} of ${allConstraints.length} applicable constraints (budget reached); narrow with --task/--path/--category or inspect omitted IDs via evolve kb get.`,
        } : {}),
        references,
        episodic,
        ...(observations.length > 0 ? { observations } : {}),
        code: codeHits,
        ...(budgeted ? { context_budget: budgeted.budget } : {}),
    };
}
