export type KnowledgeDecayKind = 'constraint' | 'reference' | 'episodic' | 'fuzzy';
export type MemoryTier = 'hot' | 'warm' | 'fuzzy' | 'deep';
export interface MemoryTierConfig {
    warmThreshold: number;
    foldThreshold: number;
    promotionCooldownDays: number;
    hotReadThreshold: number;
    tierWeights: Record<MemoryTier, number>;
}
export declare const DEFAULT_TIER_CONFIG: MemoryTierConfig;
export interface KnowledgeUsageRecord {
    contentHash: string;
    contentChangedAt: string;
    searchHits: number;
    readCount: number;
    helpfulCount?: number;
    ineffectiveCount?: number;
    conflictCount?: number;
    lastHitAt?: string;
    lastReadAt?: string;
    lastFeedbackAt?: string;
}
export interface KnowledgeDecayConfig {
    floor: number;
    warningThreshold: number;
    readRejuvenationAlpha: number;
    halfLives: Record<KnowledgeDecayKind, number>;
}
export declare const DEFAULT_DECAY_CONFIG: KnowledgeDecayConfig;
export declare function computeUsageContentHash(content: string): string;
/**
 * 计算带下界的渐近时间衰减系数，显式消费与正向反馈可延长有效半衰期；
 * 负向反馈（ineffective / conflict）会抵消阅读续命、加速衰减并直接降权。
 */
export declare function computeDecayFactor(input: {
    kind: KnowledgeDecayKind;
    contentChangedAt: string | number;
    readCount?: number;
    helpfulCount?: number;
    ineffectiveCount?: number;
    conflictCount?: number;
    nowMs?: number;
}, config?: KnowledgeDecayConfig): number;
export declare function isStaleDecayFactor(factor: number, config?: KnowledgeDecayConfig): boolean;
export declare function isTierCooldownActive(cooldownUntil: string | undefined, nowMs?: number): boolean;
export declare function computeTierCooldownUntil(nowMs?: number, days?: number): string;
export declare function computeTierWeight(tier: MemoryTier, config?: MemoryTierConfig): number;
export type AtomicTierAction = 'keep' | 'demote_warm' | 'fold_candidate';
/**
 * 评估原子记忆在当前时刻的降温/折叠动作；置顶（priority === -1）与冷却期内的记忆不被折叠。
 */
export declare function evaluateAtomicTierAction(input: {
    tier: MemoryTier;
    priority: number;
    freshness: number;
    cooldownUntil?: string;
    hasConflict?: boolean;
    nowMs?: number;
    forceFold?: boolean;
}, config?: MemoryTierConfig): AtomicTierAction;
/**
 * 有界探索槽：仅在首页且候选充足时，用满足相关性下限的最低曝光候选与第 limit 位交换位置，
 * 既打破高曝光反馈闭环，又保持全量分页不重不漏。
 */
export declare function applyBoundedExploration<T>(items: readonly T[], options: {
    limit: number;
    page?: number;
    getId: (item: T) => string;
    getScore: (item: T) => number;
    searchHits: ReadonlyMap<string, number>;
    minRelevanceRatio?: number;
    isEligible?: (item: T) => boolean;
}): T[];
export interface UsageConcentration {
    positiveCount: number;
    totalEvents: number;
    top5Share: number;
    top10Share: number;
    gini: number;
    hhi: number;
}
export declare function computeUsageConcentration(values: readonly number[]): UsageConcentration;
