import type { KnowledgeRecord } from './kb.js';
import type { UnifiedCodeHit, UnifiedContextResults, UnifiedMergedResults } from './search.js';
export type OutputFormat = 'json' | 'compact';
export declare const INLINE_CONTENT_LIMIT = 300;
/**
 * 为十六进制长 ID 生成无状态最短唯一前缀；语义化 slug（如 entries/preflight）原样保留。
 */
export declare function shortenEntityId(id: string, siblings?: readonly string[]): string;
export declare function projectBody(content: string, snippet: string): {
    content: string;
} | {
    snippet: string;
    truncated: true;
};
export interface CompactHitOptions {
    idx?: number;
    omitKind?: boolean;
    allIds?: readonly string[];
}
export declare function projectKnowledgeHit(hit: KnowledgeRecord, options?: CompactHitOptions): {
    content: string;
    expandedMembers?: ({
        content: string;
        id: string;
        tier: import("./knowledge-decay.js").MemoryTier | undefined;
        type: string | undefined;
    } | {
        snippet: string;
        truncated: true;
        id: string;
        tier: import("./knowledge-decay.js").MemoryTier | undefined;
        type: string | undefined;
    })[] | undefined;
    related?: {
        id: string;
        title: string;
        direction: "in" | "out" | "both";
    }[] | undefined;
    via?: string | undefined;
    hop?: number | undefined;
    path?: string | undefined;
    entryScope?: string[] | undefined;
    categories?: string[] | undefined;
    validUntil?: string | undefined;
    occurredAt?: string | undefined;
    scene?: string | undefined;
    conflictsWith?: string[] | undefined;
    confidence?: "contested" | "low" | undefined;
    status?: "deprecated" | "needs_review" | undefined;
    scope: import("./kb.js").KnowledgeLayerScope;
    title?: string | undefined;
    parentFuzzyIds?: string[] | undefined;
    drilldownHint?: string | undefined;
    fuzzyMemberCount?: number | undefined;
    synthesisMode?: import("./memory.js").MemorySynthesisMode | undefined;
    tags?: string[] | undefined;
    topic?: string | undefined;
    recordKind?: "fuzzy" | undefined;
    tier?: "fuzzy" | "warm" | "deep" | undefined;
    type?: string | undefined;
    kind?: import("./kb.js").KnowledgeKind | undefined;
    id: string;
    idx?: number | undefined;
} | {
    snippet: string;
    truncated: true;
    expandedMembers?: ({
        content: string;
        id: string;
        tier: import("./knowledge-decay.js").MemoryTier | undefined;
        type: string | undefined;
    } | {
        snippet: string;
        truncated: true;
        id: string;
        tier: import("./knowledge-decay.js").MemoryTier | undefined;
        type: string | undefined;
    })[] | undefined;
    related?: {
        id: string;
        title: string;
        direction: "in" | "out" | "both";
    }[] | undefined;
    via?: string | undefined;
    hop?: number | undefined;
    path?: string | undefined;
    entryScope?: string[] | undefined;
    categories?: string[] | undefined;
    validUntil?: string | undefined;
    occurredAt?: string | undefined;
    scene?: string | undefined;
    conflictsWith?: string[] | undefined;
    confidence?: "contested" | "low" | undefined;
    status?: "deprecated" | "needs_review" | undefined;
    scope: import("./kb.js").KnowledgeLayerScope;
    title?: string | undefined;
    parentFuzzyIds?: string[] | undefined;
    drilldownHint?: string | undefined;
    fuzzyMemberCount?: number | undefined;
    synthesisMode?: import("./memory.js").MemorySynthesisMode | undefined;
    tags?: string[] | undefined;
    topic?: string | undefined;
    recordKind?: "fuzzy" | undefined;
    tier?: "fuzzy" | "warm" | "deep" | undefined;
    type?: string | undefined;
    kind?: import("./kb.js").KnowledgeKind | undefined;
    id: string;
    idx?: number | undefined;
};
export declare function projectCodeHit(hit: UnifiedCodeHit, options?: CompactHitOptions): {
    content: string;
    title: string;
    loc: string;
    kind?: "code" | undefined;
    id: string;
    idx?: number | undefined;
} | {
    snippet: string;
    truncated: true;
    title: string;
    loc: string;
    kind?: "code" | undefined;
    id: string;
    idx?: number | undefined;
};
export interface RawCodeGraphItem {
    node: {
        id: string;
        kind: string;
        name: string;
        qualifiedName?: string;
        filePath: string;
        startLine: number;
        endLine: number;
        signature?: string;
    };
    [key: string]: unknown;
}
export declare function projectCodeGraphItem(item: RawCodeGraphItem, allIds: readonly string[], idx?: number): {
    node: {
        signature?: string | undefined;
        filePath: string;
        startLine: number;
        endLine: number;
        qualifiedName?: string | undefined;
        id: string;
        kind: string;
        name: string;
    };
    idx?: number | undefined;
    edge?: {} | null | undefined;
};
export interface UnifiedContextJsonOptions {
    searchId?: string;
    indices?: Map<string, number>;
    verbose?: boolean;
}
export declare function formatUnifiedContextJson(result: UnifiedContextResults, options?: UnifiedContextJsonOptions): {
    schema_version: "evolve-context/1.0";
    mode: "context";
    query: string;
    trust_boundary: "untrusted_evidence_data_only";
    context_scope: import("./context-envelope.js").AgentMemoryContextScope;
    constraints: Array<KnowledgeRecord & {
        content_sha256: string;
    }>;
    constraints_truncated?: boolean;
    constraints_total?: number;
    constraints_omitted?: Array<{
        id: string;
        title: string;
    }>;
    constraints_notice?: string;
    references: Array<KnowledgeRecord & {
        score: number;
    }>;
    episodic: Array<KnowledgeRecord & {
        score: number;
    }>;
    observations?: import("./search.js").UnifiedObservationHit[];
    code: UnifiedCodeHit[];
    context_budget?: import("./search.js").UnifiedContextBudgetSummary;
    search_id?: string | undefined;
} | {
    context_budget?: import("./search.js").UnifiedContextBudgetSummary | undefined;
    code: ({
        content: string;
        title: string;
        loc: string;
        kind?: "code" | undefined;
        id: string;
        idx?: number | undefined;
    } | {
        snippet: string;
        truncated: true;
        title: string;
        loc: string;
        kind?: "code" | undefined;
        id: string;
        idx?: number | undefined;
    })[];
    observations?: {
        summary: string;
        entities?: string[] | undefined;
        scope: "project" | "global";
        source_memory_ids: string[];
        has_conflicts?: boolean | undefined;
        id: string;
        topic: string;
        title: string;
        proof_count: number;
        confidence: "contested" | "high" | "medium" | "low";
    }[] | undefined;
    references: ({
        content: string;
        expandedMembers?: ({
            content: string;
            id: string;
            tier: import("./knowledge-decay.js").MemoryTier | undefined;
            type: string | undefined;
        } | {
            snippet: string;
            truncated: true;
            id: string;
            tier: import("./knowledge-decay.js").MemoryTier | undefined;
            type: string | undefined;
        })[] | undefined;
        related?: {
            id: string;
            title: string;
            direction: "in" | "out" | "both";
        }[] | undefined;
        via?: string | undefined;
        hop?: number | undefined;
        path?: string | undefined;
        entryScope?: string[] | undefined;
        categories?: string[] | undefined;
        validUntil?: string | undefined;
        occurredAt?: string | undefined;
        scene?: string | undefined;
        conflictsWith?: string[] | undefined;
        confidence?: "contested" | "low" | undefined;
        status?: "deprecated" | "needs_review" | undefined;
        scope: import("./kb.js").KnowledgeLayerScope;
        title?: string | undefined;
        parentFuzzyIds?: string[] | undefined;
        drilldownHint?: string | undefined;
        fuzzyMemberCount?: number | undefined;
        synthesisMode?: import("./memory.js").MemorySynthesisMode | undefined;
        tags?: string[] | undefined;
        topic?: string | undefined;
        recordKind?: "fuzzy" | undefined;
        tier?: "fuzzy" | "warm" | "deep" | undefined;
        type?: string | undefined;
        kind?: import("./kb.js").KnowledgeKind | undefined;
        id: string;
        idx?: number | undefined;
    } | {
        snippet: string;
        truncated: true;
        expandedMembers?: ({
            content: string;
            id: string;
            tier: import("./knowledge-decay.js").MemoryTier | undefined;
            type: string | undefined;
        } | {
            snippet: string;
            truncated: true;
            id: string;
            tier: import("./knowledge-decay.js").MemoryTier | undefined;
            type: string | undefined;
        })[] | undefined;
        related?: {
            id: string;
            title: string;
            direction: "in" | "out" | "both";
        }[] | undefined;
        via?: string | undefined;
        hop?: number | undefined;
        path?: string | undefined;
        entryScope?: string[] | undefined;
        categories?: string[] | undefined;
        validUntil?: string | undefined;
        occurredAt?: string | undefined;
        scene?: string | undefined;
        conflictsWith?: string[] | undefined;
        confidence?: "contested" | "low" | undefined;
        status?: "deprecated" | "needs_review" | undefined;
        scope: import("./kb.js").KnowledgeLayerScope;
        title?: string | undefined;
        parentFuzzyIds?: string[] | undefined;
        drilldownHint?: string | undefined;
        fuzzyMemberCount?: number | undefined;
        synthesisMode?: import("./memory.js").MemorySynthesisMode | undefined;
        tags?: string[] | undefined;
        topic?: string | undefined;
        recordKind?: "fuzzy" | undefined;
        tier?: "fuzzy" | "warm" | "deep" | undefined;
        type?: string | undefined;
        kind?: import("./kb.js").KnowledgeKind | undefined;
        id: string;
        idx?: number | undefined;
    })[];
    episodic: ({
        content: string;
        expandedMembers?: ({
            content: string;
            id: string;
            tier: import("./knowledge-decay.js").MemoryTier | undefined;
            type: string | undefined;
        } | {
            snippet: string;
            truncated: true;
            id: string;
            tier: import("./knowledge-decay.js").MemoryTier | undefined;
            type: string | undefined;
        })[] | undefined;
        related?: {
            id: string;
            title: string;
            direction: "in" | "out" | "both";
        }[] | undefined;
        via?: string | undefined;
        hop?: number | undefined;
        path?: string | undefined;
        entryScope?: string[] | undefined;
        categories?: string[] | undefined;
        validUntil?: string | undefined;
        occurredAt?: string | undefined;
        scene?: string | undefined;
        conflictsWith?: string[] | undefined;
        confidence?: "contested" | "low" | undefined;
        status?: "deprecated" | "needs_review" | undefined;
        scope: import("./kb.js").KnowledgeLayerScope;
        title?: string | undefined;
        parentFuzzyIds?: string[] | undefined;
        drilldownHint?: string | undefined;
        fuzzyMemberCount?: number | undefined;
        synthesisMode?: import("./memory.js").MemorySynthesisMode | undefined;
        tags?: string[] | undefined;
        topic?: string | undefined;
        recordKind?: "fuzzy" | undefined;
        tier?: "fuzzy" | "warm" | "deep" | undefined;
        type?: string | undefined;
        kind?: import("./kb.js").KnowledgeKind | undefined;
        id: string;
        idx?: number | undefined;
    } | {
        snippet: string;
        truncated: true;
        expandedMembers?: ({
            content: string;
            id: string;
            tier: import("./knowledge-decay.js").MemoryTier | undefined;
            type: string | undefined;
        } | {
            snippet: string;
            truncated: true;
            id: string;
            tier: import("./knowledge-decay.js").MemoryTier | undefined;
            type: string | undefined;
        })[] | undefined;
        related?: {
            id: string;
            title: string;
            direction: "in" | "out" | "both";
        }[] | undefined;
        via?: string | undefined;
        hop?: number | undefined;
        path?: string | undefined;
        entryScope?: string[] | undefined;
        categories?: string[] | undefined;
        validUntil?: string | undefined;
        occurredAt?: string | undefined;
        scene?: string | undefined;
        conflictsWith?: string[] | undefined;
        confidence?: "contested" | "low" | undefined;
        status?: "deprecated" | "needs_review" | undefined;
        scope: import("./kb.js").KnowledgeLayerScope;
        title?: string | undefined;
        parentFuzzyIds?: string[] | undefined;
        drilldownHint?: string | undefined;
        fuzzyMemberCount?: number | undefined;
        synthesisMode?: import("./memory.js").MemorySynthesisMode | undefined;
        tags?: string[] | undefined;
        topic?: string | undefined;
        recordKind?: "fuzzy" | undefined;
        tier?: "fuzzy" | "warm" | "deep" | undefined;
        type?: string | undefined;
        kind?: import("./kb.js").KnowledgeKind | undefined;
        id: string;
        idx?: number | undefined;
    })[];
    constraints_truncated?: boolean | undefined;
    constraints_total?: number | undefined;
    constraints_omitted?: {
        id: string;
        title: string;
    }[] | undefined;
    constraints_notice?: string | undefined;
    trust_boundary: "untrusted_evidence_data_only";
    context_scope: import("./context-envelope.js").AgentMemoryContextScope;
    constraints: ({
        content: string;
        expandedMembers?: ({
            content: string;
            id: string;
            tier: import("./knowledge-decay.js").MemoryTier | undefined;
            type: string | undefined;
        } | {
            snippet: string;
            truncated: true;
            id: string;
            tier: import("./knowledge-decay.js").MemoryTier | undefined;
            type: string | undefined;
        })[] | undefined;
        related?: {
            id: string;
            title: string;
            direction: "in" | "out" | "both";
        }[] | undefined;
        via?: string | undefined;
        hop?: number | undefined;
        path?: string | undefined;
        entryScope?: string[] | undefined;
        categories?: string[] | undefined;
        validUntil?: string | undefined;
        occurredAt?: string | undefined;
        scene?: string | undefined;
        conflictsWith?: string[] | undefined;
        confidence?: "contested" | "low" | undefined;
        status?: "deprecated" | "needs_review" | undefined;
        scope: import("./kb.js").KnowledgeLayerScope;
        title?: string | undefined;
        parentFuzzyIds?: string[] | undefined;
        drilldownHint?: string | undefined;
        fuzzyMemberCount?: number | undefined;
        synthesisMode?: import("./memory.js").MemorySynthesisMode | undefined;
        tags?: string[] | undefined;
        topic?: string | undefined;
        recordKind?: "fuzzy" | undefined;
        tier?: "fuzzy" | "warm" | "deep" | undefined;
        type?: string | undefined;
        kind?: import("./kb.js").KnowledgeKind | undefined;
        id: string;
        idx?: number | undefined;
    } | {
        snippet: string;
        truncated: true;
        expandedMembers?: ({
            content: string;
            id: string;
            tier: import("./knowledge-decay.js").MemoryTier | undefined;
            type: string | undefined;
        } | {
            snippet: string;
            truncated: true;
            id: string;
            tier: import("./knowledge-decay.js").MemoryTier | undefined;
            type: string | undefined;
        })[] | undefined;
        related?: {
            id: string;
            title: string;
            direction: "in" | "out" | "both";
        }[] | undefined;
        via?: string | undefined;
        hop?: number | undefined;
        path?: string | undefined;
        entryScope?: string[] | undefined;
        categories?: string[] | undefined;
        validUntil?: string | undefined;
        occurredAt?: string | undefined;
        scene?: string | undefined;
        conflictsWith?: string[] | undefined;
        confidence?: "contested" | "low" | undefined;
        status?: "deprecated" | "needs_review" | undefined;
        scope: import("./kb.js").KnowledgeLayerScope;
        title?: string | undefined;
        parentFuzzyIds?: string[] | undefined;
        drilldownHint?: string | undefined;
        fuzzyMemberCount?: number | undefined;
        synthesisMode?: import("./memory.js").MemorySynthesisMode | undefined;
        tags?: string[] | undefined;
        topic?: string | undefined;
        recordKind?: "fuzzy" | undefined;
        tier?: "fuzzy" | "warm" | "deep" | undefined;
        type?: string | undefined;
        kind?: import("./kb.js").KnowledgeKind | undefined;
        id: string;
        idx?: number | undefined;
    })[];
    search_id?: string | undefined;
    schema_version: "evolve-context/1.0";
    mode: "context";
    query: string;
};
export declare function formatUnifiedMergedJson(result: UnifiedMergedResults, options?: UnifiedContextJsonOptions): {
    schema_version: "evolve-search/1.0";
    mode: "merged";
    query: string;
    results: import("./search.js").UnifiedSearchHit[];
    pagination: ReturnType<typeof import("./common.js").pagination>;
    search_id?: string | undefined;
} | {
    results: ({
        content: string;
        expandedMembers?: ({
            content: string;
            id: string;
            tier: import("./knowledge-decay.js").MemoryTier | undefined;
            type: string | undefined;
        } | {
            snippet: string;
            truncated: true;
            id: string;
            tier: import("./knowledge-decay.js").MemoryTier | undefined;
            type: string | undefined;
        })[] | undefined;
        related?: {
            id: string;
            title: string;
            direction: "in" | "out" | "both";
        }[] | undefined;
        via?: string | undefined;
        hop?: number | undefined;
        path?: string | undefined;
        entryScope?: string[] | undefined;
        categories?: string[] | undefined;
        validUntil?: string | undefined;
        occurredAt?: string | undefined;
        scene?: string | undefined;
        conflictsWith?: string[] | undefined;
        confidence?: "contested" | "low" | undefined;
        status?: "deprecated" | "needs_review" | undefined;
        scope: import("./kb.js").KnowledgeLayerScope;
        title?: string | undefined;
        parentFuzzyIds?: string[] | undefined;
        drilldownHint?: string | undefined;
        fuzzyMemberCount?: number | undefined;
        synthesisMode?: import("./memory.js").MemorySynthesisMode | undefined;
        tags?: string[] | undefined;
        topic?: string | undefined;
        recordKind?: "fuzzy" | undefined;
        tier?: "fuzzy" | "warm" | "deep" | undefined;
        type?: string | undefined;
        kind?: import("./kb.js").KnowledgeKind | undefined;
        id: string;
        idx?: number | undefined;
    } | {
        snippet: string;
        truncated: true;
        expandedMembers?: ({
            content: string;
            id: string;
            tier: import("./knowledge-decay.js").MemoryTier | undefined;
            type: string | undefined;
        } | {
            snippet: string;
            truncated: true;
            id: string;
            tier: import("./knowledge-decay.js").MemoryTier | undefined;
            type: string | undefined;
        })[] | undefined;
        related?: {
            id: string;
            title: string;
            direction: "in" | "out" | "both";
        }[] | undefined;
        via?: string | undefined;
        hop?: number | undefined;
        path?: string | undefined;
        entryScope?: string[] | undefined;
        categories?: string[] | undefined;
        validUntil?: string | undefined;
        occurredAt?: string | undefined;
        scene?: string | undefined;
        conflictsWith?: string[] | undefined;
        confidence?: "contested" | "low" | undefined;
        status?: "deprecated" | "needs_review" | undefined;
        scope: import("./kb.js").KnowledgeLayerScope;
        title?: string | undefined;
        parentFuzzyIds?: string[] | undefined;
        drilldownHint?: string | undefined;
        fuzzyMemberCount?: number | undefined;
        synthesisMode?: import("./memory.js").MemorySynthesisMode | undefined;
        tags?: string[] | undefined;
        topic?: string | undefined;
        recordKind?: "fuzzy" | undefined;
        tier?: "fuzzy" | "warm" | "deep" | undefined;
        type?: string | undefined;
        kind?: import("./kb.js").KnowledgeKind | undefined;
        id: string;
        idx?: number | undefined;
    } | {
        content: string;
        title: string;
        loc: string;
        kind?: "code" | undefined;
        id: string;
        idx?: number | undefined;
    } | {
        snippet: string;
        truncated: true;
        title: string;
        loc: string;
        kind?: "code" | undefined;
        id: string;
        idx?: number | undefined;
    })[];
    pagination: {
        page: number;
        limit: number;
        previousPage: number | null;
        nextPage: number | null;
    };
    search_id?: string | undefined;
    schema_version: "evolve-search/1.0";
    mode: "merged";
    query: string;
};
export declare function renderUnifiedContextCompact(result: ReturnType<typeof formatUnifiedContextJson>): string;
export declare function renderUnifiedMergedCompact(result: ReturnType<typeof formatUnifiedMergedJson>): string;
export declare function renderKbSearchCompact(payload: {
    search_id?: string;
    results: Array<Record<string, unknown>>;
    pagination?: {
        page: number;
        nextPage: number | null;
    };
}): string;
export declare function renderCodeSearchCompact(payload: {
    search_id?: string;
    results: Array<Record<string, unknown>>;
}): string;
export declare function renderKbGetCompact(value: unknown): string;
export declare function renderHistoryListCompact(items: Array<Record<string, unknown>>): string;
export declare function renderHistorySearchCompact(payload: {
    total: number;
    results: ReadonlyArray<object>;
}): string;
export declare function renderHistoryShowCompact(payload: {
    host: string;
    session: string;
    entries: Array<Record<string, unknown>>;
}): string;
