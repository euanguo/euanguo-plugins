import type { LlmClient } from './upstream/llm.js';
import { type WikiEntryMetadata } from './wiki-entry.js';
export interface WikiPage {
    id: string;
    title: string;
    type: string;
    path: string;
    snippet: string;
    sources: string[];
    entry?: WikiEntryMetadata;
}
export interface WikiPageFile extends WikiPage {
    body: string;
    tags: string[];
    links: string[];
    updatedAt: string;
    hasExplicitTimestamp: boolean;
}
export interface WikiIngestOptions {
    llm: LlmClient;
    mode?: 'two-stage' | 'single-stage';
    propose?: boolean;
}
/** `wiki-change` 与 `wiki-ingest` 依赖的最小索引仓储接口，避免循环依赖 `Wiki` 实现。 */
export interface WikiIndexTarget {
    readonly root: string;
    build(): {
        pages: number;
        edges: number;
    };
    getEntriesByExactBody(body: string): ReadonlyArray<{
        id: string;
    }>;
    getEntry(id: string): {
        id: string;
        body: string;
        entry?: WikiEntryMetadata;
    } | null;
}
export declare const structuralPages: Set<string>;
export declare function readWikiPages(root: string, entriesOnly?: boolean): WikiPageFile[];
