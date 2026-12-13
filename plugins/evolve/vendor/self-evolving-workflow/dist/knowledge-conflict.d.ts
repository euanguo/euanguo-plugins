export type ConflictRelation = 'same_content' | 'conflict' | 'overlap';
export type ConflictReason = 'exact_duplicate' | 'opposite_stance' | 'value_divergence' | 'high_overlap' | 'subset_containment';
export type KnowledgeStance = 'positive' | 'negative' | 'unknown';
export interface ConflictTarget {
    id: string;
    title?: string;
    content: string;
    scope?: readonly string[];
    sources?: readonly string[];
}
export interface ConflictMatch {
    id: string;
    relation: ConflictRelation;
    reason: ConflictReason;
    score: number;
    sources?: string[];
}
export declare function textSimilarity(left: string, right: string): number;
export declare function detectStance(value: string): KnowledgeStance;
export declare function scopesOverlap(left?: readonly string[], right?: readonly string[]): boolean;
export declare function classifyKnowledgeRelation(candidateText: string, targetText: string, options?: {
    candidateTitle?: string;
    targetTitle?: string;
}): {
    relation: ConflictRelation;
    reason: ConflictReason;
    score: number;
} | null;
export declare function findHeuristicConflicts(candidate: {
    id?: string;
    title?: string;
    content: string;
    scope?: readonly string[];
}, targets: readonly ConflictTarget[], options?: {
    maxResults?: number;
}): ConflictMatch[];
export declare function findCorpusConflicts(records: readonly ConflictTarget[], options?: {
    maxPairs?: number;
    includeContainment?: boolean;
}): Array<{
    leftId: string;
    rightId: string;
    relation: ConflictRelation;
    reason: ConflictReason;
    score: number;
}>;
