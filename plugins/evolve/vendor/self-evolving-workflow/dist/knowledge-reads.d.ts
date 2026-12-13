export declare const KNOWLEDGE_READS_VERSION = "knowledge-reads/1.0";
export type KnowledgeSearchSource = 'code' | 'wiki' | 'wiki_references' | 'memory' | 'context' | 'kb' | 'search';
export type KnowledgeReadKind = 'code' | 'wiki' | 'memory' | 'kb';
export interface KnowledgeSearchRecord {
    search_id: string;
    source: KnowledgeSearchSource;
    query: string;
    filters?: Record<string, unknown>;
    returned_ids: string[];
    total_hits: number;
}
export interface KnowledgeReadRecord {
    kind: KnowledgeReadKind;
    id: string;
    from_search_id?: string;
    content_sha256?: string;
    version?: number;
}
export interface KnowledgeConstraintRecord {
    knowledge_id: string;
    content_sha256?: string;
    scope: string[];
    categories?: string[];
    storage_scope?: 'project' | 'global';
    lookup_scope?: Record<string, unknown>;
}
export interface KnowledgePriorReuse {
    artifact_id: string;
    producer_run_id: string;
    content_sha256: string;
}
export interface KnowledgeQueryItem {
    idx: number;
    kind: KnowledgeReadKind;
    id: string;
    scope?: 'project' | 'global';
    from_search_id?: string;
}
export interface KnowledgeQueryRecord {
    query_id: string;
    query: string;
    items: KnowledgeQueryItem[];
}
export type KnowledgeOutcome = 'adopted' | 'helpful' | 'ineffective' | 'not_applicable' | 'conflict';
export interface KnowledgeFeedback {
    id: string;
    kind: KnowledgeReadKind;
    content_sha256: string;
    outcome: KnowledgeOutcome;
    evidence: string[];
}
export interface KnowledgeReadsReceipt {
    schema_version: typeof KNOWLEDGE_READS_VERSION;
    searches: KnowledgeSearchRecord[];
    reads: KnowledgeReadRecord[];
    constraints_bound: KnowledgeConstraintRecord[];
    priors_reuse?: KnowledgePriorReuse[];
    queries?: KnowledgeQueryRecord[];
    feedback?: KnowledgeFeedback[];
}
export interface KnowledgeSearchInput {
    source: KnowledgeSearchSource;
    query: string;
    filters?: Record<string, unknown>;
    returnedIds: string[];
}
export interface KnowledgeReadInput {
    kind: KnowledgeReadKind;
    id: string;
    fromSearchId?: string;
    content?: string;
    contentSha256?: string;
    version?: number;
}
export interface KnowledgeConstraintInput {
    knowledgeId: string;
    scope: string[];
    categories?: string[];
    content?: string;
    contentSha256?: string;
    storageScope?: 'project' | 'global';
    lookupScope?: Record<string, unknown>;
}
export declare function contentSha256(content: string): string;
export declare function validateKnowledgeReads(value: unknown): KnowledgeReadsReceipt;
export declare class KnowledgeReads {
    private sequence;
    private querySequence;
    private readonly searches;
    private readonly reads;
    private readonly constraints;
    private readonly priorReuse?;
    private readonly queries;
    private readonly feedback;
    constructor(initial?: KnowledgeReadsReceipt);
    recordSearch(input: KnowledgeSearchInput): string;
    recordRead(input: KnowledgeReadInput): void;
    bindConstraint(input: KnowledgeConstraintInput): void;
    recordQuery(query: string, items: readonly KnowledgeQueryItem[]): string;
    findSearchId(kind: KnowledgeReadKind, id: string, scope?: 'project' | 'global'): string | undefined;
    resolvePick(queryId: string | undefined, idx: number): KnowledgeQueryItem;
    resolveFromSearch(fromSearchId: string | undefined, kind: KnowledgeReadKind, id: string, scope?: 'project' | 'global'): string | undefined;
    recordFeedback(id: string, outcome: string, evidence: string[], contentHash?: string): KnowledgeFeedback;
    toJSON(): KnowledgeReadsReceipt;
}
export declare function formatKnowledgeReadsMessage(receipt: KnowledgeReadsReceipt): string;
