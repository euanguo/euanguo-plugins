// From TencentDB Agent Memory 42d4cde (MIT).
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
const DEFAULT_MAX_NODES = 200;
export function graphMultiHopSearch(graph, seeds, opts) {
    const { hop: maxHop, decay, minScore } = opts;
    const maxNodes = opts.maxNodes ?? DEFAULT_MAX_NODES;
    const seedSet = new Set();
    const best = new Map();
    for (const s of seeds) {
        if (!graph.hasNode(s.id))
            continue;
        seedSet.add(s.id);
        const prev = best.get(s.id);
        if (!prev || s.score > prev.score) {
            best.set(s.id, { id: s.id, score: s.score, hop: 0 });
        }
    }
    if (maxHop > 0) {
        let frontier = [...best.values()];
        let capped = best.size >= maxNodes;
        for (let h = 1; h <= maxHop && frontier.length > 0 && !capped; h++) {
            const nextFrontier = new Map();
            outer: for (const cur of frontier) {
                const viaLabel = graph.getNodeAttribute(cur.id, "label") ?? cur.id;
                for (const nb of graph.neighbors(cur.id)) {
                    // Seeds are frozen at hop=0 with BM25 score (PRD AC-1).
                    if (seedSet.has(nb))
                        continue;
                    const nbScore = cur.score * decay;
                    if (nbScore < minScore)
                        continue;
                    const existing = best.get(nb);
                    if (existing && existing.score >= nbScore)
                        continue;
                    const hit = { id: nb, score: nbScore, hop: existing?.hop ?? h, via: viaLabel };
                    best.set(nb, hit);
                    if (!existing || nextFrontier.has(nb))
                        nextFrontier.set(nb, hit);
                    if (best.size >= maxNodes) {
                        capped = true;
                        break outer;
                    }
                }
            }
            frontier = [...nextFrontier.values()];
        }
    }
    const out = [];
    for (const hit of best.values()) {
        if (hit.score >= minScore)
            out.push(hit);
    }
    out.sort((a, b) => b.score - a.score);
    return out;
}
