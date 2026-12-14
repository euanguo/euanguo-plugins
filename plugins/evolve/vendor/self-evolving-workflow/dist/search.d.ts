import { type AgentMemoryContextScope, type AgentMemoryEnvelope } from './context-envelope.js';
import { type CodeGraph } from './code.js';
import { pagination } from './common.js';
import type { KnowledgeFilters, KnowledgeRecord, KnowledgeStore } from './kb.js';
import type { MemorySearchOptions, MemoryStore } from './memory.js';
import type { Wiki, WikiSearchOptions } from './wiki.js';
import type { WikiContext } from './wiki-entry.js';
import type { KnowledgeReads } from './knowledge-reads.js';
export interface SearchSources {
    code?: CodeGraph;
    wiki?: Wiki;
    memory?: MemoryStore;
}
export type SearchScope = keyof SearchSources | 'all';
export interface SearchOptions {
    scope?: SearchScope;
    limit?: number;
    wiki?: Omit<WikiSearchOptions, 'limit'>;
    memory?: Omit<MemorySearchOptions, 'limit'>;
    knowledgeReads?: KnowledgeReads;
}
export interface ContextOptions {
    limit?: number;
    context?: WikiContext;
    wiki?: Omit<WikiSearchOptions, 'limit'>;
    memory?: Omit<MemorySearchOptions, 'limit'>;
    contextScope?: AgentMemoryContextScope;
    includeWorkingMemory?: boolean;
    preferredMemoryTypes?: readonly string[];
    knowledgeReads?: KnowledgeReads;
}
/**
 * 优先排序命中 search_profile 指定类型的记忆条目，不丢失其余候选。
 */
export declare function prioritizeMemoryHits<T extends {
    type: string;
}>(hits: readonly T[], preferredTypes?: readonly string[]): T[];
export interface SearchResults {
    code?: Awaited<ReturnType<CodeGraph['search']>>;
    wiki?: ReturnType<Wiki['search']>;
    memory?: Awaited<ReturnType<MemoryStore['search']>>;
}
export declare function parseScope(scope: string): SearchScope;
export declare function search(sources: SearchSources, query: string, options?: SearchOptions): Promise<SearchResults>;
export declare function context(sources: SearchSources, query: string, options?: ContextOptions): Promise<AgentMemoryEnvelope>;
/**
 * 合并主包与全局补充 AgentMemoryEnvelope，按条目标识去重并保持项目条目优先。
 */
export declare function mergeContextEnvelopes(primary: AgentMemoryEnvelope, fallback: AgentMemoryEnvelope, limit?: number): AgentMemoryEnvelope;
export type UnifiedSearchSource = 'kb' | 'code';
export interface UnifiedSearchOptions extends KnowledgeFilters {
    from?: string | readonly UnifiedSearchSource[];
    mode?: 'merged' | 'context';
    memorySession?: string;
    preferredMemoryTypes?: readonly string[];
    contextScope?: AgentMemoryContextScope;
    constraintLimit?: number;
    constraintBudgetChars?: number;
    budgetChars?: number;
    budgetTokens?: number;
    nowMs?: number;
    applyDecay?: boolean;
    trackUsage?: boolean;
    explore?: boolean;
}
export interface UnifiedCodeHit {
    source: 'code';
    kind: 'code';
    id: string;
    title: string;
    snippet: string;
    content: string;
    score: number;
    authority: 'symbol';
    scope: 'project';
    status: 'active';
    path: string;
    startLine: number;
    endLine: number;
}
export type UnifiedSearchHit = (KnowledgeRecord & {
    score: number;
}) | UnifiedCodeHit;
export interface UnifiedSearchSources {
    kb?: Pick<KnowledgeStore, 'search' | 'constraints'> & Partial<Pick<KnowledgeStore, 'recordHits' | 'getSearchHitCounts' | 'getFeedbackPenalties' | 'getUsageSignals' | 'getTelemetryRoot' | 'searchMemoriesByEntities' | 'searchObservations' | 'getFuzzyMemberIds'>>;
    code?: Pick<CodeGraph, 'search'>;
}
export interface UnifiedContextBudgetSummary {
    budget_chars: number;
    used_chars: number;
    truncated: boolean;
    omitted_counts: {
        constraints: number;
        references: number;
        episodic: number;
        code: number;
    };
}
export interface UnifiedObservationHit {
    id: string;
    topic: string;
    title: string;
    summary: string;
    proof_count: number;
    source_memory_ids: string[];
    entities: string[];
    confidence: 'high' | 'medium' | 'low' | 'contested';
    has_conflicts: boolean;
    scope: 'project' | 'global';
    updated_at: string;
}
export interface UnifiedMergedResults {
    schema_version: 'evolve-search/1.0';
    mode: 'merged';
    query: string;
    results: UnifiedSearchHit[];
    pagination: ReturnType<typeof pagination>;
}
export interface UnifiedContextResults {
    schema_version: 'evolve-context/1.0';
    mode: 'context';
    query: string;
    trust_boundary: 'untrusted_evidence_data_only';
    context_scope: AgentMemoryContextScope;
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
    observations?: UnifiedObservationHit[];
    code: UnifiedCodeHit[];
    context_budget?: UnifiedContextBudgetSummary;
}
export declare function parseSearchFrom(value?: string | readonly UnifiedSearchSource[]): UnifiedSearchSource[];
export declare const DEFAULT_MAX_CONTEXT_CONSTRAINTS = 20;
export declare const DEFAULT_MAX_CONTEXT_CONSTRAINT_CHARS = 4000;
export declare function extractQueryConcepts(query: string): string[];
export declare function computeQueryCoverageFactor(hit: Pick<UnifiedSearchHit, 'source' | 'title' | 'content' | 'snippet' | 'path'> & {
    hop?: number;
}, concepts: readonly string[]): number;
/**
 * 在源内保留相关性次序，以 RRF 和权威度权重合并知识与代码。
 */
export declare function unifiedSearch(sources: UnifiedSearchSources, query: string, options?: UnifiedSearchOptions): Promise<UnifiedMergedResults | UnifiedContextResults>;
