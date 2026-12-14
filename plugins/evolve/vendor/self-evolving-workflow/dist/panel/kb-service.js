import { InputError, NotFoundError } from '../common.js';
import { lintKnowledge } from '../knowledge-lint.js';
import { computeKnowledgeAnalytics, getMergedKnowledgeLineage, listLineageEdges, listMergedConflicts, resolveConflictById, syncLintConflictsByScope, telemetryRootsForScope, } from '../knowledge-telemetry.js';
import { buildKnowledgeExportBundle, discoverExporterAdapters, runKnowledgeExport, } from '../knowledge-export.js';
import { memoryModelSettings } from '../memory-config.js';
import { consolidateMemories } from '../memory-consolidate.js';
import { unifiedSearch } from '../search.js';
import { createModelClient } from '../upstream/llm.js';
import { readWikiPages } from '../wiki.js';
import { applyWikiChange, detectAndRecordWikiProposalConflicts, listWikiChanges, proposeWikiChange, } from '../wiki-change.js';
import { resolveSafeProjectPath } from './context.js';
const VALID_TIER_FILTERS = new Set(['hot', 'warm', 'fuzzy', 'deep', 'top', 'all']);
const VALID_RECORD_KINDS = new Set(['atomic', 'fuzzy', 'all']);
export function normalizeMemoryTierFilter(raw) {
    if (!raw)
        return undefined;
    const v = raw.trim().toLowerCase();
    if (!VALID_TIER_FILTERS.has(v)) {
        throw new InputError(`Invalid tier filter: ${raw} (expected hot, warm, fuzzy, deep, top or all)`);
    }
    return v;
}
export function normalizeRecordKindFilter(raw) {
    if (!raw)
        return undefined;
    const v = raw.trim().toLowerCase();
    if (!VALID_RECORD_KINDS.has(v)) {
        throw new InputError(`Invalid recordKind filter: ${raw} (expected atomic, fuzzy or all)`);
    }
    return v;
}
export function mapKnowledgeRecord(record) {
    return {
        id: record.id,
        rawId: record.rawId,
        kind: record.kind,
        storageKind: record.storageKind,
        authority: record.authority,
        scope: record.scope,
        status: record.status,
        title: record.title,
        snippet: record.snippet,
        content: record.content,
        sources: record.sources ?? [],
        ...(record.categories ? { categories: record.categories } : {}),
        ...(record.repositories ? { repositories: record.repositories } : {}),
        ...(record.keywords ? { keywords: record.keywords } : {}),
        ...(record.entryScope ? { entryScope: record.entryScope } : {}),
        ...(record.confidence ? { confidence: record.confidence } : {}),
        ...(record.conflictsWith ? { conflictsWith: record.conflictsWith } : {}),
        ...(record.supersedes ? { supersedes: record.supersedes } : {}),
        ...(record.promotedFrom ? { promotedFrom: record.promotedFrom } : {}),
        ...(record.mergedFrom ? { mergedFrom: record.mergedFrom } : {}),
        ...(record.supersededBy ? { supersededBy: record.supersededBy } : {}),
        ...(record.type ? { type: record.type } : {}),
        ...(record.scene ? { scene: record.scene } : {}),
        ...(record.session ? { session: record.session } : {}),
        ...(record.priority !== undefined ? { priority: record.priority } : {}),
        ...(record.tier ? { tier: record.tier } : {}),
        ...(record.recordKind ? { recordKind: record.recordKind } : {}),
        ...(record.topic ? { topic: record.topic } : {}),
        ...(record.tags?.length ? { tags: record.tags } : {}),
        ...(record.synthesisMode ? { synthesisMode: record.synthesisMode } : {}),
        ...(record.tierUpdatedAt ? { tierUpdatedAt: record.tierUpdatedAt } : {}),
        ...(record.cooldownUntil ? { cooldownUntil: record.cooldownUntil } : {}),
        ...(record.fuzzyMemberCount !== undefined ? { fuzzyMemberCount: record.fuzzyMemberCount } : {}),
        ...(record.fuzzyTotalMemberCount !== undefined ? { fuzzyTotalMemberCount: record.fuzzyTotalMemberCount } : {}),
        ...(record.parentFuzzyIds?.length ? { parentFuzzyIds: record.parentFuzzyIds } : {}),
        ...(record.expandedMembers?.length ? { expandedMembers: record.expandedMembers.map(mapKnowledgeRecord) } : {}),
        ...(record.fuzzyMembers?.length
            ? {
                fuzzyMembers: record.fuzzyMembers.map(item => ({
                    memberId: item.memberId,
                    state: item.state,
                    addedAt: item.addedAt,
                    ...(item.promotedAt ? { promotedAt: item.promotedAt } : {}),
                    ...(item.member ? { member: mapKnowledgeRecord(item.member) } : {}),
                })),
            }
            : {}),
        ...(record.version !== undefined ? { version: record.version } : {}),
        ...(record.createdAt ? { createdAt: record.createdAt } : {}),
        ...(record.updatedAt ? { updatedAt: record.updatedAt } : {}),
        ...(record.score !== undefined ? { score: record.score } : {}),
    };
}
export function mapWikiChange(raw) {
    return {
        id: raw.id,
        entry: raw.entry,
        operation: raw.operation,
        state: raw.state === 'applied' ? 'applied' : 'pending',
        before: raw.before,
        after: raw.after,
        beforeSha256: raw.baseline_sha256,
        afterSha256: raw.result_sha256,
        sources: raw.sources,
        ...(raw.review ? { review: raw.review } : {}),
        ...(raw.candidate ? { candidate: raw.candidate } : {}),
        ...(raw.applied_at ? { appliedAt: raw.applied_at } : {}),
        ...(raw.warnings?.length ? { warnings: raw.warnings } : {}),
    };
}
function wikiForLayer(ctx, scope = 'project') {
    if (scope === 'global') {
        return ctx.globalWiki ?? ctx.projectWiki;
    }
    return ctx.projectWiki;
}
export class PanelKbService {
    manager;
    constructor(manager) {
        this.manager = manager;
    }
    async listRecords(input = {}, workspace) {
        const ctx = this.manager.openKnowledge({ root: workspace, writable: false, scope: input.scope ?? 'local' });
        try {
            const result = await ctx.kb.list({
                scope: input.scope ?? 'local',
                kind: input.kind,
                status: input.status ?? 'active',
                tier: input.tier,
                recordKind: input.recordKind,
                topic: input.topic,
                tag: input.tag,
                withinFuzzyId: input.withinFuzzyId,
                limit: input.limit ?? 50,
                page: input.page ?? 1,
                includeHistory: input.includeHistory,
            });
            return {
                results: result.results.map(mapKnowledgeRecord),
                pagination: result.pagination,
            };
        }
        finally {
            ctx.close();
        }
    }
    async searchKnowledge(input, workspace) {
        const { CodeGraph } = await import('../code.js');
        const ctx = this.manager.openKnowledge({ root: workspace, writable: Boolean(input.trackUsage), scope: input.scope ?? 'local' });
        try {
            const hasMemoryScopedFilter = Boolean(input.tier !== undefined || input.recordKind !== undefined ||
                input.topic !== undefined || input.tag !== undefined || input.withinFuzzyId !== undefined);
            const wantCode = (input.from !== undefined ? input.from !== 'kb' : !hasMemoryScopedFilter)
                && (input.scope ?? 'local') !== 'global';
            const code = wantCode && CodeGraph.hasReadyIndex(ctx.root) ? new CodeGraph(ctx.root) : undefined;
            return await unifiedSearch({ kb: ctx.kb, code }, input.query, {
                mode: input.mode ?? 'merged',
                from: input.from ?? (code ? 'all' : 'kb'),
                scope: input.scope ?? 'local',
                kind: input.kind,
                tier: input.tier,
                recordKind: input.recordKind,
                topic: input.topic,
                tag: input.tag,
                withinFuzzyId: input.withinFuzzyId,
                expandFuzzy: input.expandFuzzy,
                task: input.task,
                paths: input.paths,
                categories: input.categories,
                limit: input.limit ?? 20,
                page: input.page ?? 1,
                hop: input.hop,
                trackUsage: input.trackUsage ?? false,
            });
        }
        finally {
            ctx.close();
        }
    }
    getDetail(id, options = {}, workspace) {
        const ctx = this.manager.openKnowledge({ root: workspace, writable: false, scope: options.scope ?? 'local' });
        try {
            const record = ctx.kb.get(id, {
                scope: options.scope ?? 'local',
                kind: options.kind,
                status: 'all',
                resolved: options.resolved,
                includeMembers: options.includeMembers ?? true,
                trackUsage: false,
            });
            if (!record) {
                throw new NotFoundError(`Knowledge record not found: ${id}`);
            }
            const isGlobalScope = record.scope === 'global';
            const memoryStore = isGlobalScope ? ctx.globalMemory : ctx.projectMemory;
            const lineageRoots = telemetryRootsForScope(ctx.root, ctx.globalRoot, options.scope ?? 'local');
            const sources = record.storageKind === 'memory' && memoryStore ? memoryStore.sources(record.rawId) : [];
            const history = record.storageKind === 'memory' && memoryStore ? memoryStore.history(record.rawId) : [];
            const backlinks = [];
            if (record.storageKind === 'wiki') {
                const wikiRoot = isGlobalScope ? ctx.globalRoot : ctx.root;
                try {
                    for (const page of readWikiPages(wikiRoot)) {
                        if (page.id === record.rawId)
                            continue;
                        if (page.links?.some(link => link === record.rawId || link === `wiki/${record.rawId}.md`)) {
                            backlinks.push(page.id);
                        }
                    }
                }
                catch {
                    // 忽略无 wiki 目录场景的反向链接读取
                }
            }
            const lineage = getMergedKnowledgeLineage(lineageRoots, record.rawId);
            return {
                record: mapKnowledgeRecord(record),
                sources,
                history,
                backlinks,
                lineage,
            };
        }
        finally {
            ctx.close();
        }
    }
    async addEpisodic(input, workspace) {
        const scope = input.layerScope ?? 'project';
        const ctx = this.manager.openKnowledge({ root: workspace, writable: true, scope });
        try {
            const { layerScope: _ignored, ...payload } = input;
            const saved = await ctx.kb.add({ ...payload, kind: 'episodic' }, { kind: 'episodic', scope });
            return saved;
        }
        finally {
            ctx.close();
        }
    }
    async updateEpisodic(id, input, workspace) {
        const ctx = this.manager.openKnowledge({ root: workspace, writable: true, scope: input.layerScope ?? 'local' });
        try {
            return await ctx.kb.update(id, input, {
                kind: 'episodic',
                scope: input.layerScope,
            });
        }
        finally {
            ctx.close();
        }
    }
    async deleteEpisodic(id, layerScope, workspace) {
        const ctx = this.manager.openKnowledge({ root: workspace, writable: true, scope: layerScope ?? 'local' });
        try {
            return await ctx.kb.delete(id, { kind: 'episodic', scope: layerScope });
        }
        finally {
            ctx.close();
        }
    }
    recordFeedback(id, outcome, scope = 'local', workspace) {
        const ctx = this.manager.openKnowledge({ root: workspace, writable: true, scope });
        try {
            const record = ctx.kb.get(id, { scope, status: 'all', trackUsage: false });
            if (!record)
                throw new NotFoundError(`Knowledge record not found: ${id}`);
            ctx.kb.recordFeedback(record.id, outcome, scope);
            return {
                recorded: true,
                id: record.id,
                outcome,
            };
        }
        finally {
            ctx.close();
        }
    }
    listTopics(scope = 'local', workspace) {
        const ctx = this.manager.openKnowledge({ root: workspace, writable: false, scope });
        try {
            const topics = ctx.kb.listTopics(scope);
            return { scope, total: topics.length, topics };
        }
        finally {
            ctx.close();
        }
    }
    async consolidate(options = {}, workspace) {
        const scope = options.scope === 'global' ? 'global' : 'project';
        const mode = options.mode ?? 'auto';
        if (mode !== 'auto' && mode !== 'extractive' && mode !== 'llm') {
            throw new InputError(`Invalid consolidate mode: ${String(mode)} (expected auto, extractive or llm)`);
        }
        if (options.minClusterSize !== undefined && (!Number.isInteger(options.minClusterSize) || options.minClusterSize < 2 || options.minClusterSize > 50)) {
            throw new InputError('minClusterSize must be an integer between 2 and 50');
        }
        if (options.maxFuzzyParents !== undefined && (!Number.isInteger(options.maxFuzzyParents) || options.maxFuzzyParents < 1 || options.maxFuzzyParents > 10)) {
            throw new InputError('maxFuzzyParents must be an integer between 1 and 10');
        }
        const dryRun = Boolean(options.dryRun);
        const ctx = this.manager.openKnowledge({ root: workspace, writable: !dryRun, scope });
        try {
            const memory = scope === 'global' && ctx.globalMemory ? ctx.globalMemory : ctx.projectMemory;
            const telemetryRoot = scope === 'global' ? ctx.globalRoot : ctx.root;
            const settings = memoryModelSettings(ctx.root);
            const hasModel = Boolean(settings.baseUrl && settings.model);
            const llm = mode === 'extractive'
                ? undefined
                : (mode === 'llm' || hasModel ? createModelClient(ctx.root) : undefined);
            if (!dryRun) {
                memory.backfillGraph();
            }
            return await consolidateMemories(memory, {
                mode,
                dryRun,
                minClusterSize: options.minClusterSize,
                maxFuzzyParents: options.maxFuzzyParents,
                forceFold: Boolean(options.forceFold),
                llm,
                telemetryRoot,
                scope,
            });
        }
        finally {
            ctx.close();
        }
    }
    listChanges(options = {}, workspace) {
        const scope = options.scope ?? 'project';
        const ctx = this.manager.openKnowledge({ root: workspace, writable: false, scope });
        try {
            const wiki = wikiForLayer(ctx, scope);
            return listWikiChanges(wiki, {
                ...(options.id ? { id: options.id } : {}),
                ...(options.entry ? { entry: options.entry } : {}),
            }).map(mapWikiChange);
        }
        finally {
            ctx.close();
        }
    }
    proposeChange(input, workspace) {
        const scope = input.scope ?? 'project';
        const ctx = this.manager.openKnowledge({ root: workspace, writable: true, scope });
        try {
            const wiki = wikiForLayer(ctx, scope);
            const draft = {
                operation: input.operation,
                entry: input.entry,
                ...(input.title !== undefined ? { title: input.title } : {}),
                ...(input.mode !== undefined ? { mode: input.mode } : {}),
                ...(input.entryScope !== undefined ? { scope: input.entryScope } : {}),
                ...(input.categories !== undefined ? { categories: input.categories } : {}),
                ...(input.repositories !== undefined ? { repositories: input.repositories } : {}),
                ...(input.keywords !== undefined ? { keywords: input.keywords } : {}),
                ...(input.confidence !== undefined ? { confidence: input.confidence } : {}),
                ...(input.supersedes !== undefined ? { supersedes: input.supersedes } : {}),
                ...(input.supersededBy !== undefined ? { superseded_by: input.supersededBy } : {}),
                ...(input.promotedFrom !== undefined ? { promoted_from: input.promotedFrom } : {}),
                ...(input.mergedFrom !== undefined ? { merged_from: input.mergedFrom } : {}),
                ...(input.body !== undefined ? { body: input.body } : {}),
                ...(input.review ? { review: input.review } : {}),
            };
            const result = proposeWikiChange(wiki, draft, input.evidence ?? [], input.candidate
                ? {
                    closeout: input.candidate.closeout,
                    id: input.candidate.id,
                    sources: input.candidate.sources ?? [],
                    related: input.candidate.related ?? [],
                }
                : undefined);
            detectAndRecordWikiProposalConflicts(wiki, result, { detectedBy: 'wiki_change', scope });
            return mapWikiChange(result);
        }
        finally {
            ctx.close();
        }
    }
    applyChange(changeId, options = {}, workspace) {
        const scope = options.scope ?? 'project';
        const ctx = this.manager.openKnowledge({ root: workspace, writable: true, scope });
        try {
            const wiki = wikiForLayer(ctx, scope);
            if (options.expectedBaselineSha256 !== undefined) {
                const current = listWikiChanges(wiki, { id: changeId })[0];
                if (!current)
                    throw new NotFoundError(`Wiki change not found: ${changeId}`);
                if (current.baseline_sha256 !== options.expectedBaselineSha256) {
                    throw new InputError(`Baseline digest mismatch for Wiki change ${changeId}`);
                }
            }
            const applied = applyWikiChange(wiki, changeId);
            return { ...mapWikiChange(applied), replayed: applied.replayed };
        }
        finally {
            ctx.close();
        }
    }
    telemetry(options = {}, workspace) {
        const scope = options.scope ?? 'local';
        const ctx = this.manager.openKnowledge({ root: workspace, writable: false, scope });
        try {
            const layers = ctx.kb.getLayers();
            const lint = lintKnowledge({
                root: ctx.root,
                scope,
                layers,
            });
            const telemetryRoots = telemetryRootsForScope(ctx.root, ctx.globalRoot, scope);
            if (options.syncLint) {
                syncLintConflictsByScope(ctx.root, ctx.globalRoot, scope, lint);
            }
            const analytics = computeKnowledgeAnalytics({
                root: ctx.root,
                globalRoot: ctx.globalRoot,
                scope,
                layers,
                since: options.since,
            });
            const conflicts = listMergedConflicts(telemetryRoots, { status: 'all', limit: 200 });
            const lineage = [];
            const seenLineage = new Set();
            for (const tRoot of telemetryRoots) {
                for (const edge of listLineageEdges(tRoot)) {
                    if (!seenLineage.has(edge.id)) {
                        seenLineage.add(edge.id);
                        lineage.push(edge);
                    }
                }
            }
            return { analytics, lint, conflicts, lineage };
        }
        finally {
            ctx.close();
        }
    }
    resolveConflict(input, workspace) {
        const root = this.manager.resolveWorkspace(workspace);
        const roots = telemetryRootsForScope(root, this.manager.globalRoot, 'local');
        for (const tRoot of roots) {
            const updated = resolveConflictById(tRoot, input.conflictId, {
                status: input.status,
                rationale: input.rationale,
                changeId: input.changeId,
            });
            if (updated)
                return updated;
        }
        throw new NotFoundError(`Conflict not found: ${input.conflictId}`);
    }
    async listExporters(workspace) {
        const root = this.manager.resolveWorkspace(workspace);
        const adapters = await discoverExporterAdapters(root, this.manager.globalRoot);
        return [...adapters.values()].map(adapter => ({
            name: adapter.name,
            description: adapter.description,
        }));
    }
    async exportKnowledge(options, workspace) {
        const scope = options.scope ?? 'local';
        const ctx = this.manager.openKnowledge({ root: workspace, writable: false, scope });
        try {
            const bundle = buildKnowledgeExportBundle({
                root: ctx.root,
                globalRoot: ctx.globalRoot,
                scope,
                layers: ctx.kb.getLayers(),
                kind: options.kind,
                categories: options.categories,
                since: options.since,
                includeDeprecated: options.includeDeprecated,
            });
            if (options.dryRun || !options.target || options.target === 'json') {
                return {
                    dry_run: Boolean(options.dryRun),
                    bundle,
                };
            }
            const safeOut = options.out ? resolveSafeProjectPath(ctx.root, options.out) : undefined;
            const report = await runKnowledgeExport(bundle, {
                root: ctx.root,
                globalRoot: ctx.globalRoot,
                target: options.target,
                targetProfile: options.targetProfile ?? options.target,
                out: safeOut,
                dryRun: Boolean(options.dryRun),
                force: false,
                includeDeprecated: Boolean(options.includeDeprecated),
            });
            return {
                dry_run: Boolean(options.dryRun),
                report,
            };
        }
        finally {
            ctx.close();
        }
    }
}
