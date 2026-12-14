import { type WikiContext, type WikiEntryMetadata } from './wiki-entry.js';
import { readWikiPages, structuralPages, type WikiIngestOptions, type WikiPage, type WikiPageFile } from './wiki-pages.js';
import type { KnowledgeReads } from './knowledge-reads.js';
import type { KnowledgeOutcome } from './knowledge-reads.js';
import { type KnowledgeUsageRecord } from './knowledge-decay.js';
export { readWikiPages, structuralPages, type WikiIngestOptions };
type Page = WikiPage;
export interface WikiSearchOptions {
    limit?: number;
    hop?: number;
    decay?: number;
    includeHistory?: boolean;
    entryMode?: 'constraint' | 'reference';
    nowMs?: number;
    applyDecay?: boolean;
    trackUsage?: boolean;
}
export interface WikiReadOptions {
    knowledgeReads?: KnowledgeReads;
    fromSearchId?: string;
    trackUsage?: boolean;
}
export interface WikiHit extends Page {
    score: number;
    hop: number;
    via?: string;
    related: Array<{
        id: string;
        title: string;
        path: string;
        direction: 'in' | 'out' | 'both';
    }>;
}
export declare function readWikiPurpose(root: string, maxChars?: number): string | undefined;
export declare function initWiki(root: string, options?: {
    purpose?: string;
    schema?: string;
    force?: boolean;
}): {
    pages: number;
    edges: number;
    root: string;
    created: string[];
    kept: string[];
};
export declare class Wiki {
    readonly root: string;
    readonly indexPath: string;
    private readonly legacyIndexPath;
    constructor(root: string);
    hasWiki(): boolean;
    /**
     * 返回当前可读的 Wiki 索引路径，优先 `.evolve/index.db`，兼容旧版根目录 `index.db`。
     */
    readableIndexPath(): string | undefined;
    private isIndexStale;
    private warnReadonlyFallback;
    private ensureIndexPath;
    ingest(source: string, options: WikiIngestOptions): Promise<{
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
    constraints(context?: WikiContext): {
        body: string;
        updatedAt: string;
        hasExplicitTimestamp: boolean;
        id: string;
        title: string;
        type: string;
        path: string;
        snippet: string;
        sources: string[];
        entry?: WikiEntryMetadata;
    }[];
    getEntry(id: string, options?: WikiReadOptions): {
        body: string;
        updatedAt: string;
        hasExplicitTimestamp: boolean;
        id: string;
        title: string;
        type: string;
        path: string;
        snippet: string;
        sources: string[];
        entry?: WikiEntryMetadata;
    } | null;
    private visibleReferences;
    getReference(id: string, context?: WikiContext, options?: WikiReadOptions): {
        body: string;
        updatedAt: string;
        hasExplicitTimestamp: boolean;
        id: string;
        title: string;
        type: string;
        path: string;
        snippet: string;
        sources: string[];
        entry?: WikiEntryMetadata;
    } | null;
    private ensureUsageColumns;
    private withUsageWriter;
    recordHits(pageIds: readonly string[], now?: string): void;
    recordRead(pageId: string, body?: string, updatedAt?: string, now?: string): void;
    recordFeedback(pageId: string, outcome: KnowledgeOutcome, body?: string, updatedAt?: string, now?: string): void;
    getUsage(pageId: string): KnowledgeUsageRecord | undefined;
    /**
     * 快速读取受管 Wiki 条目的 `constraint`/`reference` 分类映射；优先复用索引库以免重复扫描磁盘。
     */
    readEntryModes(): Map<string, 'constraint' | 'reference'>;
    getUsageMap(pageIds?: readonly string[]): Map<string, KnowledgeUsageRecord>;
    references(query: string, context?: WikiContext, options?: WikiSearchOptions): {
        results: WikiHit[];
        links: Array<{
            source: string;
            target: string;
        }>;
    };
    getEntryByExactBody(body: string): WikiPageFile | null;
    getEntriesByExactBody(body: string): WikiPageFile[];
    build(): {
        pages: number;
        edges: number;
    };
    search(query: string, options?: WikiSearchOptions): {
        results: WikiHit[];
        links: Array<{
            source: string;
            target: string;
        }>;
    };
    searchAll(query: string, options?: Omit<WikiSearchOptions, 'limit'>): {
        results: WikiHit[];
        links: Array<{
            source: string;
            target: string;
        }>;
    };
    private searchWithLimit;
}
