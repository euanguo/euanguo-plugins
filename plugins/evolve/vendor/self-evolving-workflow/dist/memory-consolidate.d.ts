import type { KnowledgeLayerScope } from './kb.js';
import type { MemoryStore, MemorySynthesisMode } from './memory.js';
import { type LlmClient } from './upstream/llm.js';
export type ConsolidationMode = 'auto' | 'extractive' | 'llm';
export interface ConsolidateMemoriesOptions {
    mode?: ConsolidationMode;
    dryRun?: boolean;
    minClusterSize?: number;
    maxFuzzyParents?: number;
    clusterThreshold?: number;
    absorbThreshold?: number;
    multiAssignThreshold?: number;
    warmThreshold?: number;
    foldThreshold?: number;
    forceFold?: boolean;
    upgradeExtractiveWithLlm?: boolean;
    llm?: LlmClient;
    telemetryRoot?: string;
    scope?: KnowledgeLayerScope;
    nowMs?: number;
}
export interface ConsolidatedFuzzyAction {
    action: 'create' | 'absorb' | 'upgrade_llm';
    fuzzyId: string;
    topic: string;
    tags: string[];
    synthesisMode: MemorySynthesisMode;
    memberIds: string[];
    addedMemberIds: string[];
    summaryPreview: string;
    fallbackReason?: string;
}
export interface ConsolidateMemoriesReport {
    schema_version: 'evolve-memory-consolidate/1.0';
    mode: ConsolidationMode;
    effective_mode: MemorySynthesisMode | 'mixed';
    dry_run: boolean;
    generated_at: string;
    summary: {
        scanned_atomic: number;
        classified_updated: number;
        demoted_to_warm: number;
        fold_candidates: number;
        skipped_conflicts: number;
        fuzzy_created: number;
        fuzzy_updated: number;
        fuzzy_upgraded_llm: number;
        members_folded: number;
        multi_assigned_members: number;
    };
    actions: ConsolidatedFuzzyAction[];
    demoted_ids: string[];
    skipped_conflict_ids: string[];
    llm_conflicts_detected: Array<{
        fuzzy_topic: string;
        member_ids: string[];
    }>;
}
export interface AutoConsolidateOptions {
    autoThreshold?: number;
    minClusterSize?: number;
    minIntervalMs?: number;
    telemetryRoot?: string;
    scope?: KnowledgeLayerScope;
    nowMs?: number;
    throttleKey?: string;
}
export interface AutoConsolidateResult {
    triggered: boolean;
    reason?: string;
    report?: ConsolidateMemoriesReport;
}
/** 统一加载已有活跃集群与非通用主题词典（cluster 优先），供 kb.add / consolidate / observations 共用。 */
export declare function loadKnownTaxonomy(memory: MemoryStore): Array<{
    name: string;
    keywords: string[];
}>;
/**
 * 在线轻量动态分类（零 LLM 成本）：优先匹配已有活跃主题簇，否则从正文和代码锚点自底向上提炼主题与标签。
 */
export declare function classifyMemoryDynamic(input: {
    content: string;
    scene?: string;
    type?: string;
    exactValues?: readonly string[];
}, existingClusters?: ReadonlyArray<{
    name: string;
    keywords: readonly string[];
}>): {
    topic: string;
    tags: string[];
};
/**
 * 执行动态分类、非冲突降温、多归属聚类与双模式（非 LLM / LLM）模糊记忆生成。
 */
export declare function consolidateMemories(memory: MemoryStore, options?: ConsolidateMemoriesOptions): Promise<ConsolidateMemoriesReport>;
/**
 * 轻量自动触发入口：当活跃原子记忆数达到阈值且超过节流间隔时，自动以非 LLM 模式执行降温与模糊记忆聚合。
 */
export declare function maybeAutoConsolidate(memory: MemoryStore, options?: AutoConsolidateOptions): Promise<AutoConsolidateResult>;
export declare function renderConsolidateCompact(report: ConsolidateMemoriesReport): string;
