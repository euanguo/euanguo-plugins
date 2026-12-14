import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { InputError, NotFoundError, pageOffset, pagination, requireText, searchLimit } from './common.js';
import { contentSha256 } from './knowledge-reads.js';
import { recordLineageEdge, recordQueryAndHits, recordUsageEvent, resolveConflictsForTargets, upsertConflict, } from './knowledge-telemetry.js';
import { classifyMemoryDynamic, loadKnownTaxonomy, maybeAutoConsolidate } from './memory-consolidate.js';
import { rrfMerge } from './upstream/search-utils.js';
import { slugify } from './upstream/slug.js';
import { applyWikiChange, detectAndRecordWikiProposalConflicts, proposeWikiChange } from './wiki-change.js';
import { computeQueryCoverageFactor, extractQueryConcepts } from './search.js';
import { appliesToContext, contextSpecificity, isRepositoryId, isWikiCategory } from './wiki-entry.js';
import { readWikiPages, Wiki } from './wiki.js';
import { applyBoundedExploration } from './knowledge-decay.js';
import { findHeuristicConflicts } from './knowledge-conflict.js';
const authorityByKind = {
    episodic: 'unverified_episodic',
    reference: 'advisory',
    constraint: 'binding',
};
const authorityWeights = {
    constraint: 1.4,
    reference: 1.2,
    episodic: 0.8,
};
function makeSnippet(content) {
    return content.replace(/^#+\s+.*$/gm, '').trim().replace(/\s+/g, ' ').slice(0, 160);
}
function normalizeFormalEntryId(rawId, title, content) {
    if (rawId !== undefined) {
        const trimmed = requireText(rawId, 'knowledge entry ID');
        return trimmed.startsWith('entries/') ? trimmed : `entries/${trimmed}`;
    }
    const base = slugify(title?.trim() || content.slice(0, 48)).replace(/^-+|-+$/g, '');
    const fallback = createHash('sha256').update(content).digest('hex').slice(0, 10);
    const slug = /^[a-z0-9][a-z0-9_-]*$/.test(base) ? base : `entry-${fallback}`;
    return `entries/${slug}`;
}
function memoryToRecord(record, scope, score) {
    return {
        id: record.id,
        rawId: record.id,
        source: 'kb',
        kind: 'episodic',
        storageKind: 'memory',
        authority: 'unverified_episodic',
        scope,
        status: record.status === 'active' ? 'active' : 'deprecated',
        title: record.recordKind === 'fuzzy'
            ? (record.topic ? `fuzzy:${record.topic}` : 'fuzzy_summary')
            : (record.type || 'episodic'),
        snippet: makeSnippet(record.content),
        content: record.content,
        sources: record.sourceMessageIds,
        type: record.type,
        scene: record.scene,
        session: record.session,
        priority: record.priority,
        tier: record.tier,
        recordKind: record.recordKind,
        ...(record.topic ? { topic: record.topic } : {}),
        ...(record.tags?.length ? { tags: record.tags } : {}),
        ...(record.synthesisMode ? { synthesisMode: record.synthesisMode } : {}),
        ...(record.tierUpdatedAt ? { tierUpdatedAt: record.tierUpdatedAt } : {}),
        ...(record.cooldownUntil ? { cooldownUntil: record.cooldownUntil } : {}),
        ...(record.fuzzyMemberCount !== undefined ? { fuzzyMemberCount: record.fuzzyMemberCount } : {}),
        ...(record.fuzzyTotalMemberCount !== undefined ? { fuzzyTotalMemberCount: record.fuzzyTotalMemberCount } : {}),
        ...(record.parentFuzzyIds?.length ? { parentFuzzyIds: record.parentFuzzyIds } : {}),
        ...(record.expandedMembers?.length ? {
            expandedMembers: record.expandedMembers.map(member => memoryToRecord(member, scope, member.score)),
        } : {}),
        ...(record.supersededBy ? { supersededBy: record.supersededBy } : {}),
        ...(record.exactValues ? { exactValues: record.exactValues } : {}),
        ...(record.sourceMessageScope ? { sourceMessageScope: record.sourceMessageScope } : {}),
        ...(record.occurredAt ? { occurredAt: record.occurredAt } : {}),
        ...(record.validUntil ? { validUntil: record.validUntil } : {}),
        ...(record.hop !== undefined ? { hop: record.hop } : {}),
        ...(record.via ? { via: record.via } : {}),
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
        version: record.version,
        ...(score !== undefined ? { score } : {}),
    };
}
function wikiEntryToRecord(page, scope, extras) {
    const kind = page.entry?.mode ?? 'reference';
    return {
        id: page.id,
        rawId: page.id,
        source: 'kb',
        kind,
        storageKind: 'wiki',
        authority: authorityByKind[kind],
        scope,
        status: page.entry?.status ?? 'active',
        title: page.title,
        snippet: page.snippet,
        content: page.body,
        sources: page.sources,
        ...(page.entry?.categories ? { categories: page.entry.categories } : {}),
        ...(page.entry?.repositories ? { repositories: page.entry.repositories } : {}),
        ...(page.entry?.keywords ? { keywords: page.entry.keywords } : {}),
        ...(page.entry?.scope ? { entryScope: page.entry.scope } : {}),
        ...(page.entry?.confidence ? { confidence: page.entry.confidence } : {}),
        ...(page.entry?.conflictsWith?.length ? { conflictsWith: page.entry.conflictsWith } : {}),
        ...(page.entry?.supersedes?.length ? { supersedes: page.entry.supersedes } : {}),
        ...(page.entry?.supersededBy ? { supersededBy: page.entry.supersededBy } : {}),
        ...(page.entry?.promotedFrom?.length ? { promotedFrom: page.entry.promotedFrom } : {}),
        ...(page.entry?.mergedFrom?.length ? { mergedFrom: page.entry.mergedFrom } : {}),
        path: page.path,
        ...(extras?.score !== undefined ? { score: extras.score } : {}),
        ...(extras?.hop !== undefined ? { hop: extras.hop } : {}),
        ...(extras?.via !== undefined ? { via: extras.via } : {}),
        ...(extras?.related ? { related: extras.related } : {}),
    };
}
function validateFilters(filters) {
    const limit = searchLimit(filters.limit);
    const page = filters.page ?? 1;
    if (!Number.isInteger(page) || page < 1) {
        throw new InputError('page must be a positive integer');
    }
    if (filters.hop !== undefined && (!Number.isInteger(filters.hop) || filters.hop < 0 || filters.hop > 5)) {
        throw new InputError('hop must be an integer between 0 and 5');
    }
    if (filters.categories && !filters.categories.every(isWikiCategory)) {
        throw new InputError('Unknown knowledge category');
    }
    if (filters.repository !== undefined && !isRepositoryId(filters.repository)) {
        throw new InputError('Expected a persisted repository UUID');
    }
    if (filters.task !== undefined && filters.scene !== undefined && filters.task !== filters.scene) {
        throw new InputError('task and scene filters must agree');
    }
    return {
        limit,
        page,
        hop: filters.hop,
        episodicScene: filters.scene ?? filters.task,
        wikiContext: {
            task: filters.task,
            paths: filters.paths,
            categories: filters.categories,
            repository: filters.repository,
            keyword: filters.keyword,
            includePathScoped: filters.includePathScoped,
        },
    };
}
function assertNoEpisodicWikiMetadata(input) {
    if (input.categories?.length || input.repositories?.length || input.keywords?.length || input.scope?.length) {
        throw new InputError('Episodic records do not support formal Wiki scope, categories, repositories, or keywords');
    }
}
function lookupScopeRecord(filters) {
    return {
        ...(filters.repository ? { repository: filters.repository } : {}),
        ...(filters.task ? { task: filters.task } : {}),
        ...(filters.paths?.length ? { paths: filters.paths } : {}),
        ...(filters.categories?.length ? { categories: filters.categories } : {}),
    };
}
function toMemoryStatus(value) {
    if (value === undefined)
        return undefined;
    if (value === 'deprecated')
        return 'superseded';
    if (value === 'active' || value === 'superseded' || value === 'archived')
        return value;
    throw new InputError(`Unsupported episodic status: ${value}`);
}
function classifyKnowledgeFilterTargets(filters) {
    const statusFilter = filters.status ?? (filters.includeHistory ? 'all' : 'active');
    const hasMemoryOnlyFilters = Boolean(filters.type !== undefined || filters.scene !== undefined || filters.session !== undefined ||
        filters.tier !== undefined || filters.recordKind !== undefined || filters.topic !== undefined ||
        filters.tag !== undefined || filters.withinFuzzyId !== undefined ||
        filters.occurredAfter !== undefined || filters.occurredBefore !== undefined);
    const includeWiki = filters.kind !== 'episodic' && !hasMemoryOnlyFilters;
    const hasWikiOnlyFilters = Boolean(filters.categories?.length || filters.keyword ||
        filters.paths?.length || filters.includePathScoped);
    const includeMemory = (!filters.kind || filters.kind === 'episodic') &&
        (statusFilter === 'active' || statusFilter === 'deprecated' || statusFilter === 'all') &&
        !hasWikiOnlyFilters;
    const memoryStatusFilter = statusFilter === 'all' ? 'all' : statusFilter === 'deprecated' ? 'non_active' : 'active';
    return { statusFilter, includeWiki, includeMemory, memoryStatusFilter };
}
async function applyEpisodicSupersedes(layer, tRoot, replacement, supersedes) {
    const supersededIds = new Set();
    if (!layer.memory || !supersedes?.length)
        return supersededIds;
    for (const target of supersedes) {
        const resolved = layer.memory.get(target, { trackUsage: false });
        if (!resolved || resolved.id === replacement.id)
            continue;
        await layer.memory.update(resolved.id, {
            status: 'superseded',
            supersededBy: replacement.id,
            validUntil: replacement.occurredAt ?? new Date().toISOString(),
        });
        supersededIds.add(resolved.id);
        if (tRoot) {
            recordLineageEdge(tRoot, {
                fromId: replacement.id,
                fromKind: 'memory',
                toId: resolved.id,
                toKind: 'memory',
                relation: 'supersedes',
                scope: layer.scope,
                evidence: replacement.sourceMessageIds,
            });
            resolveConflictsForTargets(tRoot, {
                entryIds: [resolved.id],
                status: 'resolved_superseded',
                rationale: `Superseded by ${replacement.id}`,
            });
        }
    }
    return supersededIds;
}
/**
 * 统一知识库存储门面：合并 SQLite episodic 记忆与 Markdown Wiki 条目为单一 CRUD 模型。
 */
export class KnowledgeStore {
    layers;
    constructor(layers) {
        this.layers = [...layers];
    }
    getLayers() {
        return this.layers;
    }
    layerRoot(layer) {
        return layer.root ?? layer.wiki?.root;
    }
    getTelemetryRoot(scope = 'local') {
        for (const layer of this.layersForScope(scope)) {
            const root = this.layerRoot(layer);
            if (root)
                return root;
        }
        return undefined;
    }
    layersForScope(scope = 'local') {
        if (scope === 'project')
            return this.layers.filter(layer => layer.scope === 'project');
        if (scope === 'global')
            return this.layers.filter(layer => layer.scope === 'global');
        const project = this.layers.filter(layer => layer.scope === 'project');
        const global = this.layers.filter(layer => layer.scope === 'global');
        return [...project, ...global];
    }
    writableLayer(scope = 'project') {
        const layer = this.layers.find(item => item.scope === scope) ?? this.layers[0];
        if (!layer)
            throw new NotFoundError(`No knowledge layer configured for scope: ${scope}`);
        return layer;
    }
    async add(input, options = {}) {
        const kind = options.kind ?? input.kind ?? 'episodic';
        const layer = this.writableLayer(options.scope ?? 'project');
        if (kind === 'episodic') {
            assertNoEpisodicWikiMetadata(input);
            if (options.candidate) {
                throw new InputError('--closeout/--candidate only applies to formal Wiki writes (--kind reference|constraint or existing Wiki ID)');
            }
            if (!layer.memory)
                throw new NotFoundError(`Episodic store not configured for scope: ${layer.scope}`);
            if (input.id && layer.memory.get(input.id, { trackUsage: false })) {
                throw new InputError(`Knowledge record already exists: ${input.id}`);
            }
            const content = requireText(input.content, 'content');
            const recent = layer.memory.list({ limit: 100, page: 1 }).results;
            let matched = [];
            try {
                matched = (await layer.memory.search(content.slice(0, 200), {
                    limit: 100, trackUsage: false, applyDecay: false,
                })).results;
            }
            catch {
                // 仅含停用词或符号时跳过检索补集，保留最新 100 条比对。
            }
            const existingMap = new Map();
            for (const item of [...recent, ...matched]) {
                if (!existingMap.has(item.id))
                    existingMap.set(item.id, item);
            }
            const needsAutoTax = (!input.topic || !input.tags?.length) && input.recordKind !== 'fuzzy';
            const knownTaxonomy = !input.topic && input.recordKind !== 'fuzzy'
                ? loadKnownTaxonomy(layer.memory)
                : [];
            const autoTax = needsAutoTax
                ? classifyMemoryDynamic({ content, scene: input.scene, type: input.type }, knownTaxonomy)
                : undefined;
            const saved = await layer.memory.create({
                id: input.id,
                content,
                type: input.type,
                scene: input.scene,
                session: input.session,
                priority: input.priority,
                status: toMemoryStatus(input.status),
                tier: input.tier,
                recordKind: input.recordKind,
                topic: input.topic ?? autoTax?.topic,
                tags: input.tags ?? autoTax?.tags,
                synthesisMode: input.synthesisMode,
                occurredAt: input.occurredAt,
                validUntil: input.validUntil,
                supersededBy: input.supersededBy,
                sourceMessageIds: input.sourceMessageIds ?? input.sources,
            });
            const tRoot = this.layerRoot(layer);
            const supersededIds = await applyEpisodicSupersedes(layer, tRoot, saved, input.supersedes);
            const conflicts = findHeuristicConflicts({ id: saved.id, content }, [...existingMap.values()]
                .filter(item => !supersededIds.has(item.id))
                .map(item => ({ id: item.id, content: item.content, sources: item.sourceMessageIds })), { maxResults: 5 }).filter(item => item.relation !== 'overlap');
            if (tRoot) {
                for (const conflict of conflicts) {
                    upsertConflict(tRoot, {
                        leftId: saved.id,
                        rightId: conflict.id,
                        leftKind: 'memory',
                        rightKind: 'memory',
                        scope: layer.scope,
                        relation: conflict.relation,
                        reason: conflict.reason,
                        score: conflict.score,
                        detectedBy: 'kb_add',
                        evidence: [...saved.sourceMessageIds, ...(conflict.sources ?? [])],
                    });
                }
            }
            try {
                await maybeAutoConsolidate(layer.memory, {
                    telemetryRoot: tRoot,
                    scope: layer.scope,
                    throttleKey: tRoot ? `${tRoot}:${layer.scope}` : layer.scope,
                });
            }
            catch (error) {
                console.warn(`[evolve:kb] Auto-consolidation skipped: ${error instanceof Error ? error.message : String(error)}`);
            }
            const record = memoryToRecord(saved, layer.scope);
            return conflicts.length ? { ...record, conflicts } : record;
        }
        if (!layer.wiki)
            throw new NotFoundError(`Wiki store not configured for scope: ${layer.scope}`);
        const content = requireText(input.content, 'content');
        const entry = normalizeFormalEntryId(input.id, input.title, content);
        const title = input.title ?? entry.replace(/^entries\//, '').replace(/[-_]+/g, ' ');
        const evidence = options.evidence ?? input.sources ?? [];
        const draft = {
            operation: 'create',
            entry,
            title,
            mode: kind,
            scope: input.scope ?? ['project'],
            ...(input.categories !== undefined ? { categories: input.categories } : {}),
            ...(input.repositories !== undefined ? { repositories: input.repositories } : {}),
            ...(input.keywords !== undefined ? { keywords: input.keywords } : {}),
            ...(input.supersedes !== undefined ? { supersedes: input.supersedes } : {}),
            ...(input.supersededBy !== undefined ? { superseded_by: input.supersededBy } : {}),
            ...(input.promotedFrom !== undefined ? { promoted_from: input.promotedFrom } : {}),
            ...(input.mergedFrom !== undefined ? { merged_from: input.mergedFrom } : {}),
            ...(input.review !== undefined ? { review: input.review } : {}),
            body: content,
        };
        const proposed = proposeWikiChange(layer.wiki, draft, evidence, options.candidate);
        const conflicts = detectAndRecordWikiProposalConflicts(layer.wiki, proposed, {
            detectedBy: 'kb_add',
            scope: layer.scope,
        });
        const result = options.apply ? applyWikiChange(layer.wiki, proposed.id) : proposed;
        return conflicts.length ? { ...result, conflicts } : result;
    }
    get(id, filters = {}) {
        const key = requireText(id, 'record ID');
        const { wikiContext } = validateFilters(filters);
        const trackUsage = filters.trackUsage ?? true;
        const readOpts = { knowledgeReads: filters.knowledgeReads, fromSearchId: filters.fromSearchId, trackUsage };
        const wantWiki = filters.kind !== 'episodic' && filters.storageKind !== 'memory';
        const wantMemory = (filters.kind === undefined || filters.kind === 'episodic') && filters.storageKind !== 'wiki';
        for (const layer of this.layersForScope(filters.scope ?? 'local')) {
            let wikiRecord;
            if (wantWiki && layer.wiki?.hasWiki()) {
                if (filters.resolved) {
                    const ref = layer.wiki.getReference(key, wikiContext, readOpts);
                    if (ref) {
                        const mode = ref.entry?.mode ?? 'reference';
                        if (!filters.kind || filters.kind === mode) {
                            wikiRecord = wikiEntryToRecord(ref, layer.scope);
                        }
                    }
                    else {
                        const raw = layer.wiki.getEntry(key);
                        if (raw?.entry?.mode === 'constraint' && raw.entry.status === 'active' &&
                            appliesToContext(raw.entry, wikiContext, raw.body) &&
                            (!filters.kind || filters.kind === 'constraint')) {
                            if (filters.knowledgeReads) {
                                filters.knowledgeReads.recordRead({
                                    kind: 'wiki', id: raw.id, fromSearchId: filters.fromSearchId, content: raw.body,
                                });
                            }
                            if (trackUsage) {
                                layer.wiki.recordRead(raw.id, raw.body, raw.updatedAt);
                            }
                            wikiRecord = wikiEntryToRecord(raw, layer.scope);
                        }
                    }
                }
                else {
                    const entry = layer.wiki.getEntry(key, readOpts);
                    if (entry) {
                        const mode = entry.entry?.mode ?? 'reference';
                        const status = entry.entry?.status ?? 'active';
                        const kindMatch = !filters.kind || filters.kind === mode;
                        const statusMatch = !filters.status || filters.status === 'all' || filters.status === status;
                        if (kindMatch && statusMatch) {
                            wikiRecord = wikiEntryToRecord(entry, layer.scope);
                        }
                    }
                }
            }
            let memoryRecord;
            let promotionEvent;
            if (wantMemory && layer.memory) {
                const found = layer.memory.get(key, { trackUsage: false });
                if (found) {
                    const memoryAsKnowledgeStatus = found.status === 'active' ? 'active' : 'deprecated';
                    const statusAllowsMemory = !filters.status || filters.status === 'all' || filters.status === memoryAsKnowledgeStatus;
                    if (statusAllowsMemory) {
                        const tracked = trackUsage || filters.knowledgeReads
                            ? layer.memory.get(found.id, {
                                ...readOpts,
                                nowMs: filters.nowMs,
                                onPromote: event => { promotionEvent = event; },
                            })
                            : found;
                        if (tracked) {
                            memoryRecord = memoryToRecord(tracked, layer.scope);
                            if (filters.includeMembers && tracked.recordKind === 'fuzzy') {
                                memoryRecord.fuzzyMembers = layer.memory.getFuzzyMembers(tracked.id, { state: 'all', includeRecords: true })
                                    .map(item => ({
                                    memberId: item.memberId,
                                    state: item.state,
                                    addedAt: item.addedAt,
                                    ...(item.promotedAt ? { promotedAt: item.promotedAt } : {}),
                                    ...(item.member ? { member: memoryToRecord(item.member, layer.scope) } : {}),
                                }));
                            }
                        }
                    }
                }
            }
            if (wikiRecord && memoryRecord) {
                const exactWiki = wikiRecord.id.toLowerCase() === key.toLowerCase();
                if (!exactWiki && filters.kind === undefined) {
                    wikiRecord = undefined;
                }
                else {
                    throw new InputError(`Knowledge ID "${key}" is ambiguous across wiki and memory; specify --kind`);
                }
            }
            if (wikiRecord) {
                const tRoot = this.layerRoot(layer);
                if (trackUsage && tRoot) {
                    recordUsageEvent(tRoot, {
                        eventType: 'read',
                        knowledgeId: wikiRecord.rawId,
                        storageKind: 'wiki',
                        storageScope: layer.scope,
                        knowledgeKind: wikiRecord.kind,
                        contentSha256: contentSha256(wikiRecord.content),
                        fromSearchId: filters.fromSearchId,
                        sessionId: filters.telemetrySession ?? filters.session,
                        runId: filters.telemetryRunId,
                    });
                }
                return wikiRecord;
            }
            if (memoryRecord) {
                const tRoot = this.layerRoot(layer);
                if (trackUsage && tRoot) {
                    recordUsageEvent(tRoot, {
                        eventType: 'read',
                        knowledgeId: memoryRecord.rawId,
                        storageKind: 'memory',
                        storageScope: layer.scope,
                        knowledgeKind: 'episodic',
                        contentSha256: contentSha256(memoryRecord.content),
                        fromSearchId: filters.fromSearchId,
                        sessionId: filters.telemetrySession ?? filters.session,
                        runId: filters.telemetryRunId,
                    });
                    if (promotionEvent) {
                        for (const parentId of promotionEvent.parentFuzzyIds) {
                            if (parentId === memoryRecord.rawId)
                                continue;
                            recordLineageEdge(tRoot, {
                                fromId: parentId,
                                fromKind: 'memory',
                                toId: memoryRecord.rawId,
                                toKind: 'memory',
                                relation: 'promotes_tier',
                                scope: layer.scope,
                                rationale: `Promoted ${promotionEvent.fromTier} -> ${promotionEvent.toTier} on ${promotionEvent.reason}`,
                            });
                        }
                    }
                }
                return memoryRecord;
            }
        }
        return undefined;
    }
    async update(id, input, options = {}) {
        const key = requireText(id, 'record ID');
        const explicitKind = options.kind ?? input.kind;
        const layers = options.scope ? this.layersForScope(options.scope) : this.layersForScope('local');
        for (const layer of layers) {
            const existingWiki = explicitKind !== 'episodic' && layer.wiki?.hasWiki()
                ? layer.wiki.getEntry(key)
                : null;
            const existingMemory = (explicitKind === undefined || explicitKind === 'episodic') && layer.memory
                ? layer.memory.get(key, { trackUsage: false })
                : undefined;
            const exactWiki = existingWiki?.id.toLowerCase() === key.toLowerCase();
            if (existingWiki && existingMemory && explicitKind === undefined) {
                if (exactWiki)
                    throw new InputError(`Knowledge ID "${key}" is ambiguous across wiki and memory; specify --kind`);
            }
            if (existingWiki && layer.wiki && (!existingMemory || explicitKind !== undefined || exactWiki)) {
                const currentMode = existingWiki.entry?.mode ?? 'reference';
                if (currentMode === 'constraint' && explicitKind === 'reference') {
                    throw new InputError('Formal constraint cannot be downgraded to a reference');
                }
                const operation = explicitKind === 'constraint' && currentMode === 'reference' ? 'promote' : 'update';
                const evidence = options.evidence ?? input.sources ?? [];
                const draft = {
                    operation,
                    entry: existingWiki.id,
                    ...(input.title !== undefined ? { title: input.title } : {}),
                    ...(input.content !== undefined ? { body: input.content } : {}),
                    ...(input.scope !== undefined ? { scope: input.scope } : {}),
                    ...(input.categories !== undefined ? { categories: input.categories } : {}),
                    ...(input.repositories !== undefined ? { repositories: input.repositories } : {}),
                    ...(input.keywords !== undefined ? { keywords: input.keywords } : {}),
                    ...(input.supersedes !== undefined ? { supersedes: input.supersedes } : {}),
                    ...(input.supersededBy !== undefined ? { superseded_by: input.supersededBy } : {}),
                    ...(input.promotedFrom !== undefined ? { promoted_from: input.promotedFrom } : {}),
                    ...(input.mergedFrom !== undefined ? { merged_from: input.mergedFrom } : {}),
                    ...(input.review !== undefined ? { review: input.review } : {}),
                };
                const proposed = proposeWikiChange(layer.wiki, draft, evidence, options.candidate);
                const conflicts = detectAndRecordWikiProposalConflicts(layer.wiki, proposed, {
                    detectedBy: 'wiki_change',
                    scope: layer.scope,
                });
                const result = options.apply ? applyWikiChange(layer.wiki, proposed.id) : proposed;
                return conflicts.length ? { ...result, conflicts } : result;
            }
            if (existingMemory && layer.memory) {
                assertNoEpisodicWikiMetadata(input);
                if (options.candidate) {
                    throw new InputError('--closeout/--candidate only applies to formal Wiki writes (--kind reference|constraint or existing Wiki ID)');
                }
                const sourceMessageIds = input.sourceMessageIds ?? input.sources;
                const nextStatus = toMemoryStatus(input.status);
                const updated = await layer.memory.update(existingMemory.id, {
                    ...(input.content !== undefined ? { content: input.content } : {}),
                    ...(input.type !== undefined ? { type: input.type } : {}),
                    ...(input.scene !== undefined ? { scene: input.scene } : {}),
                    ...(input.session !== undefined ? { session: input.session } : {}),
                    ...(input.priority !== undefined ? { priority: input.priority } : {}),
                    ...(nextStatus !== undefined ? { status: nextStatus } : {}),
                    ...(input.tier !== undefined ? { tier: input.tier } : {}),
                    ...(input.topic !== undefined ? { topic: input.topic } : {}),
                    ...(input.tags !== undefined ? { tags: input.tags } : {}),
                    ...(input.occurredAt !== undefined ? { occurredAt: input.occurredAt } : {}),
                    ...(input.validUntil !== undefined ? { validUntil: input.validUntil } : {}),
                    ...(input.supersededBy !== undefined ? { supersededBy: input.supersededBy } : {}),
                    ...(sourceMessageIds !== undefined ? { sourceMessageIds } : {}),
                });
                if (!updated)
                    throw new NotFoundError(`Knowledge record not found: ${key}`);
                await applyEpisodicSupersedes(layer, this.layerRoot(layer), updated, input.supersedes);
                return memoryToRecord(updated, layer.scope);
            }
        }
        throw new NotFoundError(`Knowledge record not found: ${key}`);
    }
    async delete(id, options = {}) {
        const key = requireText(id, 'record ID');
        const layers = options.scope ? this.layersForScope(options.scope) : this.layersForScope('local');
        for (const layer of layers) {
            const existingWiki = options.kind !== 'episodic' && layer.wiki?.hasWiki()
                ? layer.wiki.getEntry(key)
                : null;
            const existingMemory = (options.kind === undefined || options.kind === 'episodic') && layer.memory
                ? layer.memory.get(key, { trackUsage: false })
                : undefined;
            const exactWiki = existingWiki?.id.toLowerCase() === key.toLowerCase();
            if (existingWiki && existingMemory && options.kind === undefined && exactWiki) {
                throw new InputError(`Knowledge ID "${key}" is ambiguous across wiki and memory; specify --kind`);
            }
            if (existingWiki && layer.wiki && (options.kind === undefined || (existingWiki.entry?.mode ?? 'reference') === options.kind)
                && (!existingMemory || options.kind !== undefined || exactWiki)) {
                const evidence = options.evidence ?? [];
                const proposed = proposeWikiChange(layer.wiki, {
                    operation: 'retire',
                    entry: existingWiki.id,
                    ...(options.supersededBy ? { superseded_by: options.supersededBy } : {}),
                }, evidence);
                return options.apply ? applyWikiChange(layer.wiki, proposed.id) : proposed;
            }
            if (existingMemory && layer.memory) {
                return { deleted: layer.memory.delete(existingMemory.id) };
            }
        }
        return { deleted: false };
    }
    constraints(filters = {}) {
        const { wikiContext } = validateFilters(filters);
        const matched = [];
        const seen = new Set();
        const lookupScope = lookupScopeRecord(filters);
        for (const layer of this.layersForScope(filters.scope ?? 'local')) {
            if (!layer.wiki?.hasWiki())
                continue;
            for (const page of layer.wiki.constraints(wikiContext)) {
                if (seen.has(page.id))
                    continue;
                seen.add(page.id);
                matched.push({
                    page,
                    scope: layer.scope,
                    specificity: page.entry ? contextSpecificity(page.entry, wikiContext) : 0,
                });
            }
        }
        matched.sort((left, right) => right.specificity - left.specificity ||
            Number(right.scope === 'project') - Number(left.scope === 'project') ||
            left.page.id.localeCompare(right.page.id));
        const results = [];
        for (const { page, scope } of matched) {
            if (filters.knowledgeReads) {
                filters.knowledgeReads.bindConstraint({
                    knowledgeId: page.id,
                    scope: page.entry?.scope ?? [],
                    categories: page.entry?.categories,
                    content: page.body,
                    storageScope: scope,
                    lookupScope,
                });
            }
            results.push(wikiEntryToRecord(page, scope));
        }
        return results;
    }
    async list(filters = {}) {
        const { limit, page, episodicScene, wikiContext } = validateFilters(filters);
        const offset = pageOffset(page, limit);
        const { statusFilter, includeWiki, includeMemory, memoryStatusFilter } = classifyKnowledgeFilterTargets(filters);
        const wikiRecords = [];
        const memoryRecords = [];
        const seenWiki = new Set();
        const seenMemory = new Set();
        const hasContextFilters = Boolean(filters.resolved || filters.task || filters.paths?.length || filters.categories?.length ||
            filters.repository || filters.keyword || filters.includePathScoped);
        for (const layer of this.layersForScope(filters.scope ?? 'local')) {
            if (includeWiki && layer.wiki && existsSync(join(layer.wiki.root, 'wiki'))) {
                for (const page of readWikiPages(layer.wiki.root)) {
                    const mode = page.entry?.mode ?? 'reference';
                    const status = page.entry?.status ?? 'active';
                    if (filters.kind && mode !== filters.kind)
                        continue;
                    if (statusFilter !== 'all' && status !== statusFilter)
                        continue;
                    if (page.entry) {
                        if (hasContextFilters && !appliesToContext(page.entry, wikiContext, page.body))
                            continue;
                    }
                    else if (filters.kind === 'constraint' || filters.categories?.length || filters.repository || filters.keyword) {
                        continue;
                    }
                    const key = `${mode}:${page.id}`;
                    if (seenWiki.has(key))
                        continue;
                    seenWiki.add(key);
                    wikiRecords.push(wikiEntryToRecord(page, layer.scope));
                }
            }
            if (includeMemory && layer.memory) {
                for (let memPage = 1;; memPage++) {
                    const batch = layer.memory.list({
                        limit: 100,
                        page: memPage,
                        type: filters.type,
                        scene: episodicScene,
                        session: filters.session,
                        status: memoryStatusFilter,
                        tier: filters.tier,
                        recordKind: filters.recordKind,
                        topic: filters.topic,
                        tag: filters.tag,
                        withinFuzzyId: filters.withinFuzzyId,
                        occurredAfter: filters.occurredAfter,
                        occurredBefore: filters.occurredBefore,
                    });
                    for (const rec of batch.results) {
                        if (seenMemory.has(rec.id))
                            continue;
                        seenMemory.add(rec.id);
                        memoryRecords.push(memoryToRecord(rec, layer.scope));
                    }
                    if (!batch.pagination || batch.pagination.nextPage === null)
                        break;
                }
            }
        }
        const combined = [...wikiRecords, ...memoryRecords];
        return {
            results: combined.slice(offset, offset + limit),
            pagination: pagination(page, limit, combined.length > offset + limit),
        };
    }
    recordHits(records) {
        for (const layer of this.layers) {
            const wikiIds = records
                .filter(item => item.scope === layer.scope && item.storageKind === 'wiki')
                .map(item => item.rawId);
            if (wikiIds.length && layer.wiki)
                layer.wiki.recordHits(wikiIds);
            const memoryIds = records
                .filter(item => item.scope === layer.scope && item.storageKind === 'memory')
                .map(item => item.rawId);
            if (memoryIds.length && layer.memory)
                layer.memory.recordHits(memoryIds);
        }
    }
    recordFeedback(id, outcome, scope = 'local', details) {
        for (const layer of this.layersForScope(scope)) {
            const tRoot = this.layerRoot(layer);
            const wikiEntry = layer.wiki?.hasWiki() ? layer.wiki.getEntry(id, { trackUsage: false }) : null;
            if (wikiEntry && layer.wiki) {
                layer.wiki.recordFeedback(wikiEntry.id, outcome, wikiEntry.body, wikiEntry.updatedAt);
                if (tRoot) {
                    recordUsageEvent(tRoot, {
                        eventType: 'feedback',
                        knowledgeId: wikiEntry.id,
                        storageKind: 'wiki',
                        storageScope: layer.scope,
                        knowledgeKind: wikiEntry.entry?.mode ?? 'reference',
                        contentSha256: details?.contentSha256 ?? contentSha256(wikiEntry.body),
                        fromSearchId: details?.fromSearchId,
                        outcome,
                        evidence: details?.evidence,
                        sessionId: details?.sessionId,
                        runId: details?.runId,
                    });
                    if (outcome === 'conflict') {
                        upsertConflict(tRoot, {
                            leftId: wikiEntry.id,
                            rightId: '',
                            leftKind: 'wiki',
                            rightKind: 'evidence',
                            scope: layer.scope,
                            relation: 'feedback_conflict',
                            reason: details?.evidence?.length
                                ? `Feedback conflict: ${details.evidence.join('; ')}`
                                : 'Reported conflict feedback during execution',
                            detectedBy: 'kb_feedback',
                            status: 'open',
                            evidence: details?.evidence,
                        });
                    }
                }
                return true;
            }
            const memRecord = layer.memory?.get(id, { trackUsage: false });
            if (memRecord && layer.memory) {
                const promotion = layer.memory.recordFeedback(memRecord.id, outcome, details?.now);
                if (tRoot) {
                    if (promotion) {
                        for (const parentId of promotion.parentFuzzyIds) {
                            if (parentId === memRecord.id)
                                continue;
                            recordLineageEdge(tRoot, {
                                fromId: parentId,
                                fromKind: 'memory',
                                toId: memRecord.id,
                                toKind: 'memory',
                                relation: 'promotes_tier',
                                scope: layer.scope,
                                rationale: `Promoted ${promotion.fromTier} -> ${promotion.toTier} on feedback:${outcome}`,
                            });
                        }
                    }
                    recordUsageEvent(tRoot, {
                        eventType: 'feedback',
                        knowledgeId: memRecord.id,
                        storageKind: 'memory',
                        storageScope: layer.scope,
                        knowledgeKind: 'episodic',
                        contentSha256: details?.contentSha256 ?? contentSha256(memRecord.content),
                        fromSearchId: details?.fromSearchId,
                        outcome,
                        evidence: details?.evidence,
                        sessionId: details?.sessionId,
                        runId: details?.runId,
                    });
                    if (outcome === 'conflict') {
                        upsertConflict(tRoot, {
                            leftId: memRecord.id,
                            rightId: '',
                            leftKind: 'memory',
                            rightKind: 'evidence',
                            scope: layer.scope,
                            relation: 'feedback_conflict',
                            reason: details?.evidence?.length
                                ? `Feedback conflict: ${details.evidence.join('; ')}`
                                : 'Reported conflict feedback during execution',
                            detectedBy: 'kb_feedback',
                            status: 'open',
                            evidence: details?.evidence,
                        });
                    }
                }
                return true;
            }
        }
        return false;
    }
    getUsageSignals(scope = 'local') {
        const penalties = new Map();
        const hitCounts = new Map();
        const penaltyOf = (ineffective = 0, conflict = 0) => ineffective > 0 || conflict > 0 ? 1 / (1 + 0.6 * ineffective + 1.2 * conflict) : 1;
        for (const layer of this.layersForScope(scope)) {
            if (layer.wiki) {
                const entryModes = layer.wiki.readEntryModes();
                for (const [id, usage] of layer.wiki.getUsageMap()) {
                    const kind = entryModes.get(id) ?? 'reference';
                    const key = `${kind}:${id}`;
                    if (!hitCounts.has(key))
                        hitCounts.set(key, usage.searchHits);
                    const factor = penaltyOf(usage.ineffectiveCount, usage.conflictCount);
                    if (factor < 1 && !penalties.has(key))
                        penalties.set(key, factor);
                }
            }
            if (layer.memory) {
                for (const [id, usage] of layer.memory.getUsageMap()) {
                    const key = `episodic:${id}`;
                    if (!hitCounts.has(key))
                        hitCounts.set(key, usage.searchHits);
                    const factor = penaltyOf(usage.ineffectiveCount, usage.conflictCount);
                    if (factor < 1 && !penalties.has(key))
                        penalties.set(key, factor);
                }
            }
        }
        return { penalties, hitCounts };
    }
    getFeedbackPenalties(scope = 'local') {
        return this.getUsageSignals(scope).penalties;
    }
    getSearchHitCounts(scope = 'local') {
        return this.getUsageSignals(scope).hitCounts;
    }
    async search(query, filters = {}) {
        const text = requireText(query, 'query');
        const { limit, page, hop, episodicScene, wikiContext } = validateFilters(filters);
        const offset = pageOffset(page, limit);
        const { statusFilter, includeWiki, includeMemory, memoryStatusFilter } = classifyKnowledgeFilterTargets(filters);
        const includeHistory = Boolean(filters.includeHistory) || statusFilter !== 'active';
        const wikiBuckets = [];
        const memoryBuckets = [];
        const seenWiki = new Set();
        const seenMemory = new Set();
        const lookupFilters = lookupScopeRecord(filters);
        for (const layer of this.layersForScope(filters.scope ?? 'local')) {
            if (includeWiki && layer.wiki && (Boolean(layer.wiki.readableIndexPath()) || layer.wiki.hasWiki())) {
                const rawHits = layer.wiki.searchAll(text, {
                    hop,
                    includeHistory,
                    entryMode: filters.kind === 'constraint' ? 'constraint' : filters.kind === 'reference' ? 'reference' : undefined,
                    nowMs: filters.nowMs,
                    applyDecay: filters.applyDecay,
                    trackUsage: false,
                }).results;
                const pagesById = rawHits.length ? new Map(readWikiPages(layer.wiki.root).map(item => [item.id, item])) : new Map();
                const layerWikiHits = [];
                const hasContextFilters = Boolean(wikiContext.task || wikiContext.paths?.length || wikiContext.categories?.length ||
                    wikiContext.repository || wikiContext.keyword || wikiContext.includePathScoped);
                for (const hit of rawHits) {
                    const full = pagesById.get(hit.id);
                    const mode = full?.entry?.mode ?? hit.entry?.mode ?? 'reference';
                    const status = full?.entry?.status ?? hit.entry?.status ?? 'active';
                    if (filters.kind && mode !== filters.kind)
                        continue;
                    if (statusFilter !== 'all' && status !== statusFilter)
                        continue;
                    if (full?.entry) {
                        if (!appliesToContext(full.entry, wikiContext, full.body))
                            continue;
                    }
                    else if (filters.kind === 'constraint' || filters.categories?.length || filters.repository || filters.keyword) {
                        continue;
                    }
                    const specificity = full?.entry && hasContextFilters ? contextSpecificity(full.entry, wikiContext) / 100 : 0;
                    const record = full
                        ? wikiEntryToRecord(full, layer.scope, {
                            score: hit.score + specificity, hop: hit.hop, via: hit.via, related: hit.related,
                        })
                        : {
                            id: hit.id, rawId: hit.id, source: 'kb', kind: mode, storageKind: 'wiki',
                            authority: authorityByKind[mode], scope: layer.scope, status,
                            title: hit.title, snippet: hit.snippet, content: hit.snippet, sources: hit.sources,
                            path: hit.path, score: hit.score + specificity, hop: hit.hop, via: hit.via, related: hit.related,
                        };
                    layerWikiHits.push(record);
                }
                // 叠加上下文专属性加分后重新排序，确保高匹配条目在 RRF 融合时占据更靠前名次。
                layerWikiHits.sort((left, right) => (right.score ?? 0) - (left.score ?? 0) || left.id.localeCompare(right.id));
                if (filters.knowledgeReads) {
                    filters.knowledgeReads.recordSearch({
                        source: 'wiki',
                        query: text,
                        filters: {
                            scope: layer.scope,
                            ...lookupFilters,
                            page,
                            limit,
                            ...(hop !== undefined ? { hop } : {}),
                        },
                        returnedIds: layerWikiHits.map(item => item.rawId),
                    });
                }
                for (const item of layerWikiHits) {
                    const key = `${item.kind}:${item.id}`;
                    if (seenWiki.has(key))
                        continue;
                    seenWiki.add(key);
                    wikiBuckets.push(item);
                }
            }
            if (includeMemory && layer.memory) {
                const layerMemHits = [];
                for (let memPage = 1;; memPage++) {
                    const batch = await layer.memory.search(text, {
                        limit: 100,
                        page: memPage,
                        type: filters.type,
                        scene: episodicScene,
                        session: filters.session,
                        status: memoryStatusFilter,
                        tier: filters.tier,
                        recordKind: filters.recordKind,
                        topic: filters.topic,
                        tag: filters.tag,
                        withinFuzzyId: filters.withinFuzzyId,
                        expandFuzzy: filters.expandFuzzy,
                        occurredAfter: filters.occurredAfter,
                        occurredBefore: filters.occurredBefore,
                        seedEntities: filters.seedEntities,
                        graphHops: filters.graphHops ?? hop,
                        nowMs: filters.nowMs,
                        applyDecay: filters.applyDecay,
                        trackUsage: false,
                    });
                    for (const hit of batch.results) {
                        layerMemHits.push(memoryToRecord(hit, layer.scope, hit.score));
                    }
                    if (!batch.pagination || batch.pagination.nextPage === null)
                        break;
                }
                if (filters.preferredMemoryTypes?.length) {
                    const preferred = new Set(filters.preferredMemoryTypes);
                    layerMemHits.sort((left, right) => Number(preferred.has(right.type ?? '')) - Number(preferred.has(left.type ?? '')));
                }
                if (filters.knowledgeReads) {
                    filters.knowledgeReads.recordSearch({
                        source: 'memory',
                        query: text,
                        filters: {
                            scope: layer.scope,
                            page,
                            limit,
                            ...(filters.type !== undefined ? { type: filters.type } : {}),
                            ...(episodicScene !== undefined ? { scene: episodicScene } : {}),
                            ...(filters.session !== undefined ? { session: filters.session } : {}),
                        },
                        returnedIds: layerMemHits.map(item => item.rawId),
                    });
                }
                for (const item of layerMemHits) {
                    if (seenMemory.has(item.id))
                        continue;
                    seenMemory.add(item.id);
                    memoryBuckets.push(item);
                }
            }
        }
        // 同一存储域在跨层（project/global）去重后再融合，避免全局重复条目抬高自身排名，并对齐统一检索的多概念覆盖度加权。
        if (wikiBuckets.length === 0 && memoryBuckets.length === 0) {
            if (filters.trackUsage !== false) {
                const tRoot = this.getTelemetryRoot(filters.scope ?? 'local');
                if (tRoot) {
                    recordQueryAndHits(tRoot, {
                        command: 'kb_search',
                        scope: filters.scope ?? 'local',
                        query: text,
                        filters: {
                            ...lookupFilters,
                            ...(filters.kind ? { kind: filters.kind } : {}),
                            ...(filters.type ? { type: filters.type } : {}),
                            ...(episodicScene ? { scene: episodicScene } : {}),
                            ...(filters.session ? { session: filters.session } : {}),
                            page,
                            limit,
                        },
                        returnedItems: [],
                        sessionId: filters.telemetrySession ?? filters.session,
                        runId: filters.telemetryRunId,
                        host: filters.telemetryHost,
                        ...(filters.nowMs !== undefined ? { now: new Date(filters.nowMs).toISOString() } : {}),
                    });
                }
            }
            return { results: [], pagination: pagination(page, limit, false) };
        }
        const queryConcepts = extractQueryConcepts(text);
        const needPenalties = filters.applyDecay !== false;
        const needExplore = filters.explore !== false && filters.page === undefined;
        const signals = filters.usageSignals ?? ((needPenalties || needExplore) ? this.getUsageSignals(filters.scope ?? 'local') : undefined);
        const feedbackPenalties = needPenalties ? (signals?.penalties ?? new Map()) : new Map();
        const fused = rrfMerge([wikiBuckets, memoryBuckets].filter(bucket => bucket.length > 0), item => `${item.kind}:${item.id}`).map(({ rrfScore, ...item }) => {
            const conflictFactor = item.confidence === 'contested'
                ? 0.5
                : item.status === 'needs_review'
                    ? 0.6
                    : item.conflictsWith?.length
                        ? 0.7
                        : 1;
            const feedbackFactor = feedbackPenalties.get(`${item.kind}:${item.id}`) ?? 1;
            const coverageFactor = computeQueryCoverageFactor(item, queryConcepts);
            return {
                ...item,
                score: rrfScore * authorityWeights[item.kind] * conflictFactor * feedbackFactor * coverageFactor,
            };
        }).sort((left, right) => right.score - left.score || `${left.kind}:${left.id}`.localeCompare(`${right.kind}:${right.id}`));
        const ranked = needExplore && signals?.hitCounts.size
            ? applyBoundedExploration(fused, {
                limit,
                page: 1,
                getId: item => `${item.kind}:${item.id}`,
                getScore: item => item.score,
                searchHits: signals.hitCounts,
                minRelevanceRatio: 0.65,
                isEligible: item => item.status === 'active' &&
                    item.confidence !== 'contested' &&
                    !item.conflictsWith?.length &&
                    !feedbackPenalties.has(`${item.kind}:${item.id}`),
            })
            : fused;
        const results = ranked.slice(offset, offset + limit);
        if (filters.trackUsage !== false) {
            if (results.length > 0)
                this.recordHits(results);
            const tRoot = this.getTelemetryRoot(filters.scope ?? 'local');
            if (tRoot) {
                recordQueryAndHits(tRoot, {
                    command: 'kb_search',
                    scope: filters.scope ?? 'local',
                    query: text,
                    filters: {
                        ...lookupFilters,
                        ...(filters.kind ? { kind: filters.kind } : {}),
                        ...(filters.type ? { type: filters.type } : {}),
                        ...(episodicScene ? { scene: episodicScene } : {}),
                        ...(filters.session ? { session: filters.session } : {}),
                        page,
                        limit,
                    },
                    returnedItems: results.map(item => ({
                        id: item.id,
                        raw_id: item.rawId,
                        kind: item.kind,
                        storage_kind: item.storageKind,
                        scope: item.scope,
                        score: item.score,
                    })),
                    sessionId: filters.telemetrySession ?? filters.session,
                    runId: filters.telemetryRunId,
                    host: filters.telemetryHost,
                    ...(filters.nowMs !== undefined ? { now: new Date(filters.nowMs).toISOString() } : {}),
                });
            }
        }
        return {
            results,
            pagination: pagination(page, limit, ranked.length > offset + limit),
        };
    }
    listTopics(scope = 'local') {
        const out = [];
        for (const layer of this.layersForScope(scope)) {
            if (!layer.memory)
                continue;
            for (const item of layer.memory.listTopics()) {
                out.push({ ...item, scope: layer.scope });
            }
        }
        return out.sort((a, b) => b.total - a.total || a.topic.localeCompare(b.topic));
    }
    /**
     * 通过外部实体锚点（如 CodeGraph 命中的文件路径或符号名）跨层检索关联记忆。
     */
    searchMemoriesByEntities(rawEntities, filters = {}) {
        if (!rawEntities.length)
            return [];
        const seen = new Set();
        const out = [];
        for (const layer of this.layersForScope(filters.scope ?? 'local')) {
            if (!layer.memory)
                continue;
            const hits = layer.memory.searchByEntities(rawEntities, {
                limit: filters.limit ?? 10,
                type: filters.type,
                scene: filters.scene,
                session: filters.session,
                tier: filters.tier,
                recordKind: filters.recordKind,
                topic: filters.topic,
                tag: filters.tag,
                occurredAfter: filters.occurredAfter,
                occurredBefore: filters.occurredBefore,
                graphHops: filters.graphHops ?? 1,
                nowMs: filters.nowMs,
                applyDecay: filters.applyDecay,
            });
            for (const hit of hits) {
                if (seen.has(hit.id))
                    continue;
                seen.add(hit.id);
                out.push({ ...memoryToRecord(hit, layer.scope, hit.score), score: hit.score });
            }
        }
        return out.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
    }
    listObservations(scope = 'local', options = {}) {
        const seen = new Set();
        const out = [];
        for (const layer of this.layersForScope(scope)) {
            if (!layer.memory)
                continue;
            for (const item of layer.memory.listObservations(options)) {
                if (seen.has(item.id))
                    continue;
                seen.add(item.id);
                out.push({ ...item, scope: layer.scope });
            }
        }
        return out.sort((a, b) => b.hotQueryScore - a.hotQueryScore || b.proofCount - a.proofCount || a.id.localeCompare(b.id));
    }
    getObservation(idOrTopic, scope = 'local') {
        for (const layer of this.layersForScope(scope)) {
            if (!layer.memory)
                continue;
            const found = layer.memory.getObservation(idOrTopic);
            if (found)
                return { ...found, scope: layer.scope };
        }
        return undefined;
    }
    getFuzzyMemberIds(fuzzyRefs) {
        const covered = new Set();
        if (!fuzzyRefs.length)
            return covered;
        for (const layer of this.layers) {
            if (!layer.memory)
                continue;
            for (const ref of fuzzyRefs) {
                if (ref.scope !== layer.scope)
                    continue;
                for (const member of layer.memory.getFuzzyMembers(ref.id, { state: 'folded', includeRecords: false })) {
                    covered.add(`${layer.scope}:${member.memberId}`);
                }
            }
        }
        return covered;
    }
    searchObservations(query, options = {}) {
        const limit = Math.max(1, options.limit ?? 3);
        const seen = new Set();
        const hits = [];
        for (const layer of this.layersForScope(options.scope ?? 'local')) {
            if (!layer.memory)
                continue;
            for (const item of layer.memory.searchObservations(query, limit)) {
                if (seen.has(item.id))
                    continue;
                seen.add(item.id);
                hits.push({ ...item, scope: layer.scope });
            }
        }
        return hits
            .sort((a, b) => b.score - a.score || b.proofCount - a.proofCount || a.id.localeCompare(b.id))
            .slice(0, limit)
            .map(item => ({
            id: item.id,
            topic: item.topic,
            title: item.title,
            summary: item.summary,
            proof_count: item.proofCount,
            source_memory_ids: item.sourceMemoryIds,
            entities: item.entities,
            confidence: item.confidence,
            has_conflicts: item.hasConflicts,
            scope: item.scope,
            updated_at: item.updatedAt,
        }));
    }
}
