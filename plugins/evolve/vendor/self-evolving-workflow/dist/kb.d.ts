import { type KnowledgeOutcome, type KnowledgeReads } from './knowledge-reads.js';
import type { MemoryLifecycleStatus, MemoryRecordKind, MemoryStore, MemorySynthesisMode, MemoryTier, MemoryTopicSummary } from './memory.js';
import { type WikiConfidence } from './wiki-entry.js';
import { Wiki, type WikiHit } from './wiki.js';
export type KnowledgeKind = 'episodic' | 'reference' | 'constraint';
export type KnowledgeScope = 'project' | 'global' | 'local';
export type KnowledgeLayerScope = 'project' | 'global';
export type KnowledgeStorageKind = 'memory' | 'wiki';
export type KnowledgeAuthority = 'unverified_episodic' | 'advisory' | 'binding';
export type KnowledgeStatus = 'active' | 'deprecated' | 'needs_review';
export interface KnowledgeLayer {
    scope: KnowledgeLayerScope;
    root?: string;
    wiki?: Wiki;
    memory?: MemoryStore;
}
export interface KnowledgeInput {
    id?: string;
    kind?: KnowledgeKind;
    title?: string;
    content?: string;
    type?: string;
    scene?: string;
    session?: string;
    priority?: number;
    status?: KnowledgeStatus | MemoryLifecycleStatus;
    tier?: MemoryTier;
    recordKind?: MemoryRecordKind;
    topic?: string;
    tags?: string[];
    synthesisMode?: MemorySynthesisMode;
    supersededBy?: string;
    supersedes?: string[];
    promotedFrom?: string[];
    mergedFrom?: string[];
    sourceMessageIds?: string[];
    scope?: string[];
    categories?: string[];
    repositories?: string[];
    keywords?: string[];
    sources?: string[];
}
export interface KnowledgeMutationOptions {
    scope?: KnowledgeLayerScope;
    kind?: KnowledgeKind;
    evidence?: string[];
    apply?: boolean;
    supersededBy?: string;
    knowledgeReads?: KnowledgeReads;
    fromSearchId?: string;
}
export interface KnowledgeFilters {
    scope?: KnowledgeScope;
    kind?: KnowledgeKind;
    storageKind?: KnowledgeStorageKind;
    status?: KnowledgeStatus | 'all';
    task?: string;
    paths?: string[];
    categories?: string[];
    repository?: string;
    keyword?: string;
    includePathScoped?: boolean;
    includeHistory?: boolean;
    resolved?: boolean;
    type?: string;
    scene?: string;
    session?: string;
    tier?: MemoryTier | 'top' | 'all';
    recordKind?: MemoryRecordKind | 'all';
    topic?: string;
    tag?: string;
    withinFuzzyId?: string;
    expandFuzzy?: boolean;
    includeMembers?: boolean;
    limit?: number;
    page?: number;
    hop?: number;
    preferredMemoryTypes?: readonly string[];
    knowledgeReads?: KnowledgeReads;
    fromSearchId?: string;
    nowMs?: number;
    applyDecay?: boolean;
    trackUsage?: boolean;
    explore?: boolean;
    telemetrySession?: string;
    telemetryRunId?: string;
    telemetryHost?: string;
}
export interface KnowledgeRecord {
    id: string;
    rawId: string;
    source: 'kb';
    kind: KnowledgeKind;
    storageKind: KnowledgeStorageKind;
    authority: KnowledgeAuthority;
    scope: KnowledgeLayerScope;
    status: KnowledgeStatus;
    title: string;
    snippet: string;
    content: string;
    sources: string[];
    categories?: string[];
    repositories?: string[];
    keywords?: string[];
    entryScope?: string[];
    confidence?: WikiConfidence;
    conflictsWith?: string[];
    supersedes?: string[];
    promotedFrom?: string[];
    mergedFrom?: string[];
    path?: string;
    type?: string;
    scene?: string;
    session?: string;
    priority?: number;
    tier?: MemoryTier;
    recordKind?: MemoryRecordKind;
    topic?: string;
    tags?: string[];
    synthesisMode?: MemorySynthesisMode;
    tierUpdatedAt?: string;
    cooldownUntil?: string;
    fuzzyMemberCount?: number;
    fuzzyTotalMemberCount?: number;
    parentFuzzyIds?: string[];
    expandedMembers?: KnowledgeRecord[];
    fuzzyMembers?: Array<{
        memberId: string;
        state: 'folded' | 'promoted' | 'detached';
        addedAt: string;
        promotedAt?: string;
        member?: KnowledgeRecord;
    }>;
    supersededBy?: string;
    exactValues?: string[];
    sourceMessageScope?: 'messages' | 'turn';
    createdAt?: string;
    updatedAt?: string;
    version?: number;
    score?: number;
    hop?: number;
    via?: string;
    related?: WikiHit['related'];
}
/**
 * 统一知识库存储门面：合并 SQLite episodic 记忆与 Markdown Wiki 条目为单一 CRUD 模型。
 */
export declare class KnowledgeStore {
    private readonly layers;
    constructor(layers: readonly KnowledgeLayer[]);
    getLayers(): readonly KnowledgeLayer[];
    private layerRoot;
    getTelemetryRoot(scope?: KnowledgeScope): string | undefined;
    private layersForScope;
    private writableLayer;
    add(input: KnowledgeInput, options?: KnowledgeMutationOptions): Promise<{
        applied_at?: string | undefined;
        review?: {
            relationship: "overlap" | "conflict" | "independent";
            rationale: string;
            related: string[];
        } | undefined;
        candidate?: {
            closeout: string;
            id: string;
        } | undefined;
        id: string;
        entry: string;
        operation: "update" | "create" | "promote" | "retire";
        state: "pending" | "applying" | "applied";
        sources: string[];
        baseline_sha256: string | null;
        result_sha256: string;
        before: string | null;
        after: string;
    } | KnowledgeRecord | {
        conflicts: import("./knowledge-conflict.js").ConflictMatch[];
        id: string;
        rawId: string;
        source: "kb";
        kind: KnowledgeKind;
        storageKind: KnowledgeStorageKind;
        authority: KnowledgeAuthority;
        scope: KnowledgeLayerScope;
        status: KnowledgeStatus;
        title: string;
        snippet: string;
        content: string;
        sources: string[];
        categories?: string[];
        repositories?: string[];
        keywords?: string[];
        entryScope?: string[];
        confidence?: WikiConfidence;
        conflictsWith?: string[];
        supersedes?: string[];
        promotedFrom?: string[];
        mergedFrom?: string[];
        path?: string;
        type?: string;
        scene?: string;
        session?: string;
        priority?: number;
        tier?: MemoryTier;
        recordKind?: MemoryRecordKind;
        topic?: string;
        tags?: string[];
        synthesisMode?: MemorySynthesisMode;
        tierUpdatedAt?: string;
        cooldownUntil?: string;
        fuzzyMemberCount?: number;
        fuzzyTotalMemberCount?: number;
        parentFuzzyIds?: string[];
        expandedMembers?: KnowledgeRecord[];
        fuzzyMembers?: Array<{
            memberId: string;
            state: "folded" | "promoted" | "detached";
            addedAt: string;
            promotedAt?: string;
            member?: KnowledgeRecord;
        }>;
        supersededBy?: string;
        exactValues?: string[];
        sourceMessageScope?: "messages" | "turn";
        createdAt?: string;
        updatedAt?: string;
        version?: number;
        score?: number;
        hop?: number;
        via?: string;
        related?: WikiHit["related"];
    } | {
        conflicts: import("./knowledge-conflict.js").ConflictMatch[];
        applied_at?: string | undefined;
        review?: {
            relationship: "overlap" | "conflict" | "independent";
            rationale: string;
            related: string[];
        } | undefined;
        candidate?: {
            closeout: string;
            id: string;
        } | undefined;
        id: string;
        entry: string;
        operation: "update" | "create" | "promote" | "retire";
        state: "pending" | "applying" | "applied";
        sources: string[];
        baseline_sha256: string | null;
        result_sha256: string;
        before: string | null;
        after: string;
    }>;
    get(id: string, filters?: KnowledgeFilters): KnowledgeRecord | undefined;
    update(id: string, input: KnowledgeInput, options?: KnowledgeMutationOptions): Promise<{
        applied_at?: string | undefined;
        review?: {
            relationship: "overlap" | "conflict" | "independent";
            rationale: string;
            related: string[];
        } | undefined;
        candidate?: {
            closeout: string;
            id: string;
        } | undefined;
        id: string;
        entry: string;
        operation: "update" | "create" | "promote" | "retire";
        state: "pending" | "applying" | "applied";
        sources: string[];
        baseline_sha256: string | null;
        result_sha256: string;
        before: string | null;
        after: string;
    } | KnowledgeRecord>;
    delete(id: string, options?: KnowledgeMutationOptions): Promise<{
        applied_at?: string | undefined;
        review?: {
            relationship: "overlap" | "conflict" | "independent";
            rationale: string;
            related: string[];
        } | undefined;
        candidate?: {
            closeout: string;
            id: string;
        } | undefined;
        id: string;
        entry: string;
        operation: "update" | "create" | "promote" | "retire";
        state: "pending" | "applying" | "applied";
        sources: string[];
        baseline_sha256: string | null;
        result_sha256: string;
        before: string | null;
        after: string;
    } | {
        deleted: boolean;
    }>;
    constraints(filters?: KnowledgeFilters): KnowledgeRecord[];
    list(filters?: KnowledgeFilters): Promise<{
        results: KnowledgeRecord[];
        pagination: {
            page: number;
            limit: number;
            previousPage: number | null;
            nextPage: number | null;
        };
    }>;
    recordHits(records: ReadonlyArray<{
        scope: KnowledgeLayerScope;
        storageKind: KnowledgeStorageKind;
        rawId: string;
    }>): void;
    recordFeedback(id: string, outcome: KnowledgeOutcome, scope?: KnowledgeScope, details?: {
        contentSha256?: string;
        evidence?: readonly string[];
        sessionId?: string;
        runId?: string;
        fromSearchId?: string;
        now?: string;
    }): boolean;
    getUsageSignals(scope?: KnowledgeScope): {
        penalties: Map<string, number>;
        hitCounts: Map<string, number>;
    };
    getFeedbackPenalties(scope?: KnowledgeScope): Map<string, number>;
    getSearchHitCounts(scope?: KnowledgeScope): Map<string, number>;
    search(query: string, filters?: KnowledgeFilters): Promise<{
        results: {
            score: number;
            id: string;
            rawId: string;
            source: "kb";
            kind: KnowledgeKind;
            storageKind: KnowledgeStorageKind;
            authority: KnowledgeAuthority;
            scope: KnowledgeLayerScope;
            status: KnowledgeStatus;
            title: string;
            snippet: string;
            content: string;
            sources: string[];
            categories?: string[];
            repositories?: string[];
            keywords?: string[];
            entryScope?: string[];
            confidence?: WikiConfidence;
            conflictsWith?: string[];
            supersedes?: string[];
            promotedFrom?: string[];
            mergedFrom?: string[];
            path?: string;
            type?: string;
            scene?: string;
            session?: string;
            priority?: number;
            tier?: MemoryTier;
            recordKind?: MemoryRecordKind;
            topic?: string;
            tags?: string[];
            synthesisMode?: MemorySynthesisMode;
            tierUpdatedAt?: string;
            cooldownUntil?: string;
            fuzzyMemberCount?: number;
            fuzzyTotalMemberCount?: number;
            parentFuzzyIds?: string[];
            expandedMembers?: KnowledgeRecord[];
            fuzzyMembers?: Array<{
                memberId: string;
                state: "folded" | "promoted" | "detached";
                addedAt: string;
                promotedAt?: string;
                member?: KnowledgeRecord;
            }>;
            supersededBy?: string;
            exactValues?: string[];
            sourceMessageScope?: "messages" | "turn";
            createdAt?: string;
            updatedAt?: string;
            version?: number;
            hop?: number;
            via?: string;
            related?: WikiHit["related"];
        }[];
        pagination: {
            page: number;
            limit: number;
            previousPage: number | null;
            nextPage: number | null;
        };
    }>;
    listTopics(scope?: KnowledgeScope): Array<MemoryTopicSummary & {
        scope: KnowledgeLayerScope;
    }>;
}
