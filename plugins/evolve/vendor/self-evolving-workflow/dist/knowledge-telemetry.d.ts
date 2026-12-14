import type { KnowledgeLayer, KnowledgeLayerScope, KnowledgeScope, KnowledgeStorageKind } from './kb.js';
import type { KnowledgeLintReport } from './knowledge-lint.js';
import type { KnowledgeOutcome } from './knowledge-reads.js';
export type TelemetryCommand = 'search_context' | 'search_merged' | 'kb_search';
export type UsageEventType = 'hit' | 'read' | 'feedback';
export type ConflictStatus = 'open' | 'contested' | 'resolved_superseded' | 'resolved_merged' | 'dismissed';
export type LineageRelation = 'supersedes' | 'merges' | 'splits' | 'promotes_to' | 'consolidates' | 'promotes_tier';
/** 统一规范化血缘目标引用：区分 Wiki `entries/*` 与 Episodic（去除 `memory:`/`episodic:` 前缀与 `@version` 后缀）。 */
export declare function normalizeLineageRef(raw: string): {
    id: string;
    kind: 'wiki' | 'memory';
};
export interface QueryReturnedItem {
    id: string;
    raw_id: string;
    kind: string;
    storage_kind: KnowledgeStorageKind | 'code';
    scope: string;
    score?: number;
}
export interface QueryOmittedConstraint {
    id: string;
    title: string;
}
export interface QueryTelemetryInput {
    command: TelemetryCommand;
    scope: KnowledgeScope;
    query: string;
    filters?: Record<string, unknown>;
    returnedItems: readonly QueryReturnedItem[];
    omittedConstraints?: readonly QueryOmittedConstraint[];
    sessionId?: string;
    runId?: string;
    host?: string;
    now?: string;
}
export interface UsageEventInput {
    eventType: UsageEventType;
    knowledgeId: string;
    storageKind: KnowledgeStorageKind | 'code';
    storageScope: KnowledgeLayerScope;
    knowledgeKind?: string;
    contentSha256?: string;
    queryEventId?: string;
    fromSearchId?: string;
    outcome?: KnowledgeOutcome;
    evidence?: readonly string[];
    sessionId?: string;
    runId?: string;
    now?: string;
}
export interface ConflictUpsertInput {
    leftId: string;
    rightId: string;
    leftKind?: string;
    rightKind?: string;
    scope: KnowledgeLayerScope;
    relation: string;
    reason: string;
    score?: number;
    detectedBy: 'kb_add' | 'kb_lint' | 'kb_harvest' | 'kb_feedback' | 'wiki_change' | 'kb_consolidate' | 'manual';
    status?: ConflictStatus;
    evidence?: readonly string[];
    now?: string;
}
export interface ConflictRecord {
    conflict_id: string;
    left_id: string;
    right_id: string;
    left_kind: string;
    right_kind: string;
    scope: KnowledgeLayerScope;
    relation: string;
    reason: string;
    score: number;
    detected_by: string;
    status: ConflictStatus;
    evidence: string[];
    resolution_change_id?: string;
    resolution_rationale?: string;
    detected_at: string;
    updated_at: string;
    resolved_at?: string;
}
export interface LineageInput {
    fromId: string;
    fromKind: KnowledgeStorageKind;
    toId: string;
    toKind: KnowledgeStorageKind;
    relation: LineageRelation;
    scope: KnowledgeLayerScope;
    changeId?: string;
    rationale?: string;
    evidence?: readonly string[];
    now?: string;
}
export interface LineageRecord {
    id: string;
    from_id: string;
    from_kind: KnowledgeStorageKind;
    to_id: string;
    to_kind: KnowledgeStorageKind;
    relation: LineageRelation;
    scope: KnowledgeLayerScope;
    change_id?: string;
    rationale?: string;
    evidence: string[];
    created_at: string;
}
export interface ExportSyncStateRecord {
    target_profile: string;
    adapter: string;
    local_id: string;
    external_id: string;
    external_url?: string;
    content_sha256: string;
    telemetry_sha256: string;
    metadata_sha256: string;
    remote_revision?: string;
    sync_status: 'synced' | 'archived' | 'error';
    last_error?: string;
    last_synced_at: string;
}
export interface ItemTelemetrySummary {
    search_hits: number;
    read_count: number;
    helpful_count: number;
    adopted_count: number;
    ineffective_count: number;
    not_applicable_count: number;
    conflict_count: number;
    window_hits: number;
    window_reads: number;
    last_hit_at?: string;
    last_read_at?: string;
    last_feedback_at?: string;
    top_queries: Array<{
        query: string;
        count: number;
    }>;
}
export interface KnowledgeAnalyticsReport {
    schema_version: 'evolve-kb-analytics/1.0';
    scope: KnowledgeScope;
    generated_at: string;
    window: {
        since?: string;
        until: string;
    };
    queries: {
        total: number;
        zero_hit_total: number;
        truncated_total: number;
        top_queries: Array<{
            query: string;
            count: number;
            avg_hits: number;
            zero_hits: number;
            last_seen: string;
        }>;
        zero_hit_queries: Array<{
            query: string;
            count: number;
            last_seen: string;
            scopes: string[];
        }>;
        truncated_queries: Array<{
            query: string;
            count: number;
            omitted_count: number;
            last_seen: string;
        }>;
    };
    feedback: {
        total: number;
        adopted: number;
        helpful: number;
        ineffective: number;
        not_applicable: number;
        conflict: number;
    };
    items: {
        hotspots: Array<{
            id: string;
            kind: string;
            storage_kind: KnowledgeStorageKind;
            scope: KnowledgeLayerScope;
            title: string;
            search_hits: number;
            read_count: number;
            helpful_count: number;
            adopted_count: number;
            ineffective_count: number;
            conflict_count: number;
            freshness: number;
            top_queries: string[];
        }>;
        high_hit_low_read: Array<{
            id: string;
            kind: string;
            scope: KnowledgeLayerScope;
            title: string;
            search_hits: number;
            read_count: number;
            read_ratio: number;
        }>;
        high_negative_feedback: Array<{
            id: string;
            kind: string;
            scope: KnowledgeLayerScope;
            title: string;
            ineffective_count: number;
            conflict_count: number;
            freshness: number;
        }>;
        promotion_candidates: Array<{
            id: string;
            scope: KnowledgeLayerScope;
            type: string;
            scene: string;
            snippet: string;
            search_hits: number;
            read_count: number;
            helpful_count: number;
            adopted_count: number;
        }>;
        stale_or_cold: Array<{
            id: string;
            kind: string;
            scope: KnowledgeLayerScope;
            title: string;
            search_hits: number;
            read_count: number;
            freshness: number;
        }>;
    };
    conflicts: {
        total: number;
        open: number;
        contested: number;
        resolved: number;
        items: ConflictRecord[];
    };
    lineage: {
        total_edges: number;
        by_relation: Record<LineageRelation, number>;
        recent: LineageRecord[];
    };
}
export declare function telemetryDbPath(root: string): string;
export declare function stableConflictId(scope: KnowledgeLayerScope, leftId: string, rightId: string, relation: string): string;
/** 记录单次检索事件及其命中的条目事件流水。 */
export declare function recordQueryAndHits(root: string, input: QueryTelemetryInput): string | undefined;
/** 记录单条知识的读取或反馈事件。 */
export declare function recordUsageEvent(root: string, input: UsageEventInput): void;
export declare function upsertConflict(root: string, input: ConflictUpsertInput): string | undefined;
export declare function resolveConflictById(root: string, conflictId: string, options: {
    status: Extract<ConflictStatus, 'resolved_superseded' | 'resolved_merged' | 'dismissed'>;
    rationale?: string;
    changeId?: string;
    now?: string;
}): ConflictRecord | undefined;
/** 当知识被取代、合并或归档时，自动闭环相关的待审冲突。 */
export declare function resolveConflictsForTargets(root: string, input: {
    entryIds: readonly string[];
    counterpartId?: string;
    status: Extract<ConflictStatus, 'resolved_superseded' | 'resolved_merged' | 'dismissed'>;
    changeId?: string;
    rationale?: string;
    now?: string;
}): number;
export declare function listConflicts(root: string, filters?: {
    status?: ConflictStatus | 'unresolved' | 'all';
    entryId?: string;
    limit?: number;
}): ConflictRecord[];
/** 将 `kb lint` 报告中的冲突与重复发现同步到冲突账本（支持按 scope 过滤，防止跨层污染）。 */
export declare function syncLintConflicts(root: string, report: KnowledgeLintReport, nowOrOptions?: string | {
    now?: string;
    scopeFilter?: KnowledgeLayerScope;
}): number;
/** 按项目/全局作用域分别同步 Lint 冲突发现，避免 local 模式下将项目冲突写入全局库或反之。 */
export declare function syncLintConflictsByScope(root: string, globalRoot: string, scope: KnowledgeScope, report: KnowledgeLintReport, now?: string): number;
/** 跨多遥测根查询冲突并去重，合并后再应用最终 limit 截断。 */
export declare function listMergedConflicts(roots: readonly string[], filters?: {
    status?: ConflictStatus | 'unresolved' | 'all';
    entryId?: string;
    limit?: number;
}): ConflictRecord[];
export declare function recordLineageEdge(root: string, input: LineageInput): string | undefined;
export declare function listLineageEdges(root: string, entryId?: string): LineageRecord[];
/** 汇总单条知识的全生命周期血缘图（前置、后继、合并与晋升来源）。 */
export declare function getKnowledgeLineage(root: string, entryId: string): {
    id: string;
    supersedes: LineageRecord[];
    superseded_by: LineageRecord[];
    merges: LineageRecord[];
    merged_into: LineageRecord[];
    promotes_to: LineageRecord[];
    promoted_from: LineageRecord[];
    consolidates: LineageRecord[];
    consolidated_into: LineageRecord[];
    tier_promotions: LineageRecord[];
    conflicts: ConflictRecord[];
};
export type KnowledgeLineageGraph = ReturnType<typeof getKnowledgeLineage>;
/** 跨多遥测根动态合并单条知识的完整血缘边与冲突记录。 */
export declare function getMergedKnowledgeLineage(roots: readonly string[], entryId: string): KnowledgeLineageGraph;
export declare function readSyncStateMap(root: string, targetProfile: string): Map<string, ExportSyncStateRecord>;
export declare function upsertSyncState(root: string, record: ExportSyncStateRecord): void;
export declare function parseSinceOption(since: string | undefined, nowMs?: number): string | undefined;
export declare function readItemTelemetryMap(root: string, options?: {
    sinceIso?: string;
    storageScope?: KnowledgeLayerScope;
}): Map<string, ItemTelemetrySummary>;
export declare function telemetryRootsForScope(root: string, globalRoot: string | undefined, scope: KnowledgeScope): string[];
/** 生成面向知识整理 Skill 的查询热点、使用健康度、冲突与替换血缘分析报告。 */
export declare function computeKnowledgeAnalytics(options: {
    root: string;
    globalRoot?: string;
    scope?: KnowledgeScope;
    layers: readonly KnowledgeLayer[];
    since?: string;
    limit?: number;
    nowMs?: number;
}): KnowledgeAnalyticsReport;
export declare function renderKbAnalyticsCompact(report: KnowledgeAnalyticsReport): string;
