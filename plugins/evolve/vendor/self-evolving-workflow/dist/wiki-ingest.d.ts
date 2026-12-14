import { type WikiIndexTarget, type WikiIngestOptions } from './wiki-pages.js';
export type { WikiIngestOptions };
export declare function ingestWiki(wiki: WikiIndexTarget, source: string, options: WikiIngestOptions): Promise<{
    proposed_changes?: {
        warnings?: string[] | undefined;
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
        operation: "create" | "update" | "promote" | "retire";
        state: "pending" | "applying" | "applied";
        sources: string[];
        baseline_sha256: string | null;
        result_sha256: string;
        before: string | null;
        after: string;
    }[] | undefined;
    pages: number;
    edges: number;
    written: string[];
    warnings: string[];
}>;
