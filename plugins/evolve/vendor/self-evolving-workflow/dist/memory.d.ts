import type { AgentMemoryPrompt } from './agent-memory-prompts.js';
import { type MemorySource } from './memory-evidence.js';
import { type LlmClient } from './upstream/llm.js';
import type { KnowledgeOutcome, KnowledgeReads } from './knowledge-reads.js';
import { type KnowledgeUsageRecord, type MemoryTier } from './knowledge-decay.js';
import { type MemoryLinkType } from './memory-graph.js';
import { type LivingObservationRecord } from './living-observations.js';
export type { MemorySource } from './memory-evidence.js';
export type { MemoryTier } from './knowledge-decay.js';
export type MemoryLifecycleStatus = 'active' | 'superseded' | 'archived';
export type MemoryRecordKind = 'atomic' | 'fuzzy';
export type MemorySynthesisMode = 'extractive' | 'llm';
export type MemoryFuzzyMemberState = 'folded' | 'promoted' | 'detached';
export interface MemoryFuzzyMemberRecord {
    fuzzyId: string;
    memberId: string;
    state: MemoryFuzzyMemberState;
    addedAt: string;
    promotedAt?: string;
    member?: MemoryRecord;
}
export interface MemoryClusterRecord {
    id: string;
    name: string;
    keywords: string[];
    status: 'active' | 'archived';
    createdAt: string;
    updatedAt: string;
}
export interface MemoryTopicSummary {
    topic: string;
    total: number;
    hot: number;
    warm: number;
    fuzzy: number;
    deep: number;
    keywords: string[];
    fuzzyIds: string[];
}
export interface MemoryTierPromotionEvent {
    id: string;
    fromTier: MemoryTier;
    toTier: MemoryTier;
    reason: 'read' | 'feedback';
    parentFuzzyIds: string[];
    archivedFuzzyIds: string[];
    releasedMemberIds: string[];
}
export interface ConversationMessage {
    id: string;
    role: 'user' | 'assistant' | 'system' | 'tool';
    timestamp: number | string;
    content: string;
    location?: {
        path: string;
        byteOffset: number;
    };
}
export interface MemoryInput {
    id?: string;
    content: string;
    type?: string;
    scene?: string;
    session?: string;
    priority?: number;
    status?: MemoryLifecycleStatus;
    tier?: MemoryTier;
    recordKind?: MemoryRecordKind;
    topic?: string;
    tags?: string[];
    synthesisMode?: MemorySynthesisMode;
    cooldownUntil?: string;
    supersededBy?: string;
    occurredAt?: string;
    validUntil?: string;
    sourceMessageIds?: string[];
    exactValues?: string[];
    embedding?: ArrayLike<number>;
}
export interface MemoryRecord {
    id: string;
    content: string;
    type: string;
    scene: string;
    session: string;
    priority: number;
    status: MemoryLifecycleStatus;
    tier: MemoryTier;
    recordKind: MemoryRecordKind;
    topic?: string;
    tags?: string[];
    synthesisMode?: MemorySynthesisMode;
    tierUpdatedAt?: string;
    cooldownUntil?: string;
    occurredAt?: string;
    validUntil?: string;
    hop?: number;
    via?: string;
    linkType?: MemoryLinkType | 'direct_entity';
    fuzzyMemberCount?: number;
    fuzzyTotalMemberCount?: number;
    parentFuzzyIds?: string[];
    expandedMembers?: Array<MemoryRecord & {
        score: number;
    }>;
    supersededBy?: string;
    sourceMessageIds: string[];
    exactValues?: string[];
    sourceMessageScope?: 'messages' | 'turn';
    createdAt: string;
    updatedAt: string;
    version: number;
}
/** memory_history 中被覆盖或删除前的旧版本。 */
export interface MemoryHistoryRecord {
    id: string;
    version: number;
    content: string;
    type: string;
    scene: string;
    session: string;
    priority: number;
    sourceMessageIds: string[];
    updatedAt: string;
    archivedAt: string;
    reason: 'update' | 'delete';
}
export interface MemorySearchOptions {
    limit?: number;
    page?: number;
    type?: string;
    scene?: string;
    session?: string;
    status?: MemoryLifecycleStatus | 'all' | 'non_active';
    tier?: MemoryTier | 'top' | 'all';
    tiers?: readonly MemoryTier[];
    recordKind?: MemoryRecordKind | 'all';
    topic?: string;
    tag?: string;
    withinFuzzyId?: string;
    expandFuzzy?: boolean;
    expandLimit?: number;
    occurredAfter?: string;
    occurredBefore?: string;
    seedEntities?: readonly string[];
    graphHops?: number;
    enableGraph?: boolean;
    embedding?: ArrayLike<number>;
    nowMs?: number;
    applyDecay?: boolean;
    trackUsage?: boolean;
}
export type MemoryListOptions = Pick<MemorySearchOptions, 'limit' | 'page' | 'type' | 'scene' | 'session' | 'status' | 'tier' | 'tiers' | 'recordKind' | 'topic' | 'tag' | 'withinFuzzyId' | 'occurredAfter' | 'occurredBefore'>;
export interface MemoryStoreOptions {
    namespace?: string;
    embed?: (text: string) => Promise<ArrayLike<number>>;
    readOnly?: boolean;
}
export interface ExpectedFuzzyRecordSnapshot {
    id: string;
    version: number;
    content: string;
    topic: string;
    tags: readonly string[];
    createdAt: string;
    creationToken?: string | null;
    foldedMemberIds?: readonly string[];
}
export interface FuzzyCommitSnapshot {
    record: MemoryRecord;
    expectedFuzzy: ExpectedFuzzyRecordSnapshot;
    foldedMemberIds: string[];
}
export interface ExpectedMemberSnapshot {
    id: string;
    version: number;
    content: string;
    tier: MemoryTier;
    topic?: string;
    cooldownUntil?: string;
}
export interface FuzzyConsolidationCommitInput {
    fuzzyInput: MemoryInput;
    expectedFuzzy?: ExpectedFuzzyRecordSnapshot;
    expectNewFuzzy?: boolean;
    expectedMembers: readonly ExpectedMemberSnapshot[];
    linkMemberIds?: readonly string[];
    foldMembers?: boolean;
    cluster?: {
        id: string;
        name: string;
        keywords: readonly string[];
        centroidVector?: readonly number[];
        status?: 'active' | 'archived';
    };
    now?: string;
}
export interface FuzzyConsolidationCommitResult {
    committed: boolean;
    record?: MemoryRecord;
    reason?: 'fuzzy_missing_or_changed' | 'fuzzy_membership_changed' | 'members_changed';
    changedMemberIds?: string[];
}
export interface ExtractionProgress {
    phase: 'extract';
    batch: number;
    totalBatches: number;
    messages: number;
    promptChars: number;
    status: 'start' | 'done';
    extracted?: number;
    durationMs?: number;
}
interface ExtractionOptions {
    llm: LlmClient;
    session: string;
    mode?: 'chat' | 'code';
    mission?: string;
    agentMemoryPrompt?: AgentMemoryPrompt;
    systemPrompt?: string;
    onProgress?: (event: ExtractionProgress) => void;
}
type Hit = MemoryRecord & {
    score: number;
};
export declare function defaultMemoryDbPath(root: string): string;
export declare class MemoryStore {
    private readonly db?;
    private readonly filePath;
    private readonly namespace;
    private readonly embed?;
    private readonly readOnly;
    private tableNames?;
    private readonly columnCache;
    private closed;
    constructor(path: string, options?: MemoryStoreOptions);
    private writableDb;
    private hasTables;
    private tableColumns;
    private get selectRecordFields();
    close(): void;
    put(input: MemoryInput): Promise<MemoryRecord>;
    create(input: MemoryInput): Promise<MemoryRecord>;
    update(id: string, patch: Partial<Omit<MemoryInput, 'id'>>): Promise<MemoryRecord | undefined>;
    putMany(inputs: MemoryInput[]): Promise<MemoryRecord[]>;
    /**
     * 精确按 ID 读取单条记录（不执行前缀回退、不记录使用轨迹），供并发校验与重读使用。
     */
    getExact(id: string): MemoryRecord | undefined;
    /**
     * 精确按 ID 读取活跃模糊记录及其提交守卫快照（不做前缀回退），包含创建令牌与当前活跃 folded 成员集合。
     */
    getFuzzyCommitSnapshot(fuzzyId: string): FuzzyCommitSnapshot | undefined;
    /**
     * 在单一 SQLite 写事务内完成模糊记忆提交前的乐观并发校验、模糊记录写入、成员折叠与簇元数据更新。
     * 避免异步 LLM/embedding 等待期间的并发删除被复活、同 ID 替换覆盖、分类编辑丢失或成员并发变动导致旧摘要漏成员。
     */
    commitFuzzyConsolidation(input: FuzzyConsolidationCommitInput): Promise<FuzzyConsolidationCommitResult>;
    private writeMany;
    private warnUsageFailure;
    private withUsageWriter;
    private ensureUsageRow;
    private reconcileFuzzyShellsInDb;
    private applyPromotionInDb;
    recordHits(ids: readonly string[], now?: string): void;
    recordRead(id: string, now?: string): MemoryTierPromotionEvent | undefined;
    recordFeedback(id: string, outcome: KnowledgeOutcome, now?: string): MemoryTierPromotionEvent | undefined;
    getUsage(id: string): KnowledgeUsageRecord | undefined;
    getUsageMap(ids?: readonly string[]): Map<string, KnowledgeUsageRecord>;
    private resolveRecordKey;
    get(id: string, options?: {
        knowledgeReads?: KnowledgeReads;
        fromSearchId?: string;
        trackUsage?: boolean;
        nowMs?: number;
        onPromote?: (event: MemoryTierPromotionEvent) => void;
    }): MemoryRecord | undefined;
    getFuzzyMembers(fuzzyId: string, options?: {
        state?: MemoryFuzzyMemberState | 'all';
        includeRecords?: boolean;
    }): MemoryFuzzyMemberRecord[];
    getParentFuzzyIds(memberId: string, state?: MemoryFuzzyMemberState | 'all'): string[];
    private linkFuzzyMembersInDb;
    /**
     * 建立模糊记忆与底层成员的多对多关联，按需将成员下沉到 deep 层。
     */
    linkFuzzyMembers(fuzzyId: string, memberIds: readonly string[], options?: {
        foldMembers?: boolean;
        now?: string;
    }): number;
    setTier(id: string, tier: MemoryTier, options?: {
        cooldownDays?: number;
        now?: string;
    }): MemoryRecord | undefined;
    updateClassification(id: string, input: {
        topic?: string;
        tags?: readonly string[];
    }): MemoryRecord | undefined;
    private upsertClusterInDb;
    upsertCluster(input: {
        id: string;
        name: string;
        keywords: readonly string[];
        centroidVector?: readonly number[];
        status?: 'active' | 'archived';
        now?: string;
    }): void;
    listClusters(status?: 'active' | 'archived' | 'all'): MemoryClusterRecord[];
    listTopics(): MemoryTopicSummary[];
    getVectorsByIds(ids: readonly string[]): Map<string, number[]>;
    sources(id: string): MemorySource[];
    delete(id: string): boolean;
    /** 把当前版本复制到 memory_history（自增键，重建后的同号版本也不会互相覆盖）。 */
    private archive;
    /** 按归档时间倒序返回旧版本（含已删除记录）。 */
    history(id: string): MemoryHistoryRecord[];
    private filterWhere;
    /**
     * 列出当前命名空间下满足过滤条件的工作记忆，按优先级和更新时间倒序排列。
     */
    list(options?: MemoryListOptions): {
        pagination?: {
            page: number;
            limit: number;
            previousPage: number | null;
            nextPage: number | null;
        } | undefined;
        results: MemoryRecord[];
    };
    search(query: string, options?: MemorySearchOptions): Promise<{
        pagination?: {
            page: number;
            limit: number;
            previousPage: number | null;
            nextPage: number | null;
        } | undefined;
        strategy: "exact" | "temporal" | "embedding" | "fts" | "graph" | "hybrid";
        results: Hit[];
    }>;
    /**
     * 幂等补建存量记忆的实体与图边索引。
     */
    backfillGraph(): {
        indexed: number;
    };
    /**
     * 读取单条记忆在内存图中的直接关联邻居（因果、实体、时序、替代边）。
     */
    getGraphNeighbors(id: string): Array<{
        id: string;
        type: string;
        linkType: MemoryLinkType;
        weight: number;
        via?: string;
        content: string;
    }>;
    /**
     * 通过外部实体锚点（如 CodeGraph 命中的文件路径或符号名）直接检索关联记忆并支持 1–2 跳扩散。
     */
    searchByEntities(rawEntities: readonly string[], options?: Pick<MemorySearchOptions, 'limit' | 'type' | 'scene' | 'session' | 'status' | 'tier' | 'tiers' | 'recordKind' | 'topic' | 'tag' | 'occurredAfter' | 'occurredBefore' | 'graphHops' | 'nowMs' | 'applyDecay'>): Hit[];
    upsertObservation(record: LivingObservationRecord): void;
    listObservations(options?: {
        status?: 'active' | 'archived' | 'all';
        topic?: string;
        limit?: number;
    }): LivingObservationRecord[];
    getObservation(idOrTopic: string): LivingObservationRecord | undefined;
    searchObservations(query: string, limit?: number): Array<LivingObservationRecord & {
        score: number;
    }>;
    extract(messages: ConversationMessage[], options: ExtractionOptions): Promise<MemoryRecord[]>;
    extractionOffset(source: string, session: string): number;
    extractIncremental(messages: ConversationMessage[], options: ExtractionOptions & {
        source: string;
        from: number;
        to: number;
    }): Promise<MemoryRecord[] | undefined>;
}
export declare function extractMemoryInputs(messages: ConversationMessage[], options: ExtractionOptions): Promise<MemoryInput[]>;
export declare function validateConversationMessages(messages: readonly ConversationMessage[]): Set<string>;
