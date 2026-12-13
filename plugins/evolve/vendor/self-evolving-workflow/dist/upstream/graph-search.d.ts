/**
 * Graph multi-hop search — BFS expansion over the wiki graph.
 *
 * Starting from BM25 seed hits, walks `[[wikilink]]` edges up to `hop` levels,
 * decaying score per hop. Seeds keep their original BM25 score and hop=0
 * regardless of incoming decayed paths (PRD AC-1). For non-seed nodes reached
 * via multiple paths, the highest score wins (PRD AC-5); BFS layer order
 * guarantees that first arrival fixes the min-hop value, so later, lower-hop
 * arrivals cannot occur and we only need to compare scores.
 *
 * Sized for thousands of pages — plain layer BFS, hard cap on visited count
 * to bound DoS risk on dense graphs.
 */
import type { UndirectedGraph } from "graphology";
export interface GraphSearchSeed {
    id: string;
    score: number;
}
export interface GraphSearchHit {
    id: string;
    score: number;
    hop: number;
    /** Title of the previous-hop node on the best-scoring path. Absent for hop=0. */
    via?: string;
}
export interface GraphSearchOptions {
    hop: number;
    decay: number;
    minScore: number;
    /** Hard cap on total visited nodes (PRD §5.1). */
    maxNodes?: number;
}
export declare function graphMultiHopSearch(graph: UndirectedGraph, seeds: GraphSearchSeed[], opts: GraphSearchOptions): GraphSearchHit[];
