import type { MemoryStore } from '../memory.js';
import type { KnowledgeFilters, KnowledgeLayer, KnowledgeStore } from '../kb.js';
import { KnowledgeReads, type KnowledgeReadsReceipt } from '../knowledge-reads.js';
import type { LlmClient } from '../upstream/llm.js';
import { type WikiContext } from '../wiki-entry.js';
import type { Wiki } from '../wiki.js';
import type { OutputFormat } from '../search-format.js';
export type KnowledgeScope = 'project' | 'global' | 'local';
export type WriteScope = 'project' | 'global';
export interface CliWikiContext extends WikiContext {
    repositoryExplicit?: boolean;
}
interface RawContextFile {
    task?: string;
    paths?: string[];
    categories?: string[];
    repository?: string;
    keyword?: string;
    includePathScoped?: boolean;
}
export interface KnowledgeCliEnv {
    invocation: 'evolve';
    command: string;
    action: string | undefined;
    args: string[];
    values: Record<string, unknown>;
    root: string;
    globalRoot: string;
    scope: KnowledgeScope;
    writeScope: WriteScope;
    writeRoot: string;
    format: OutputFormat;
    verbose: boolean;
    limit?: number;
    page?: number;
    hop?: number;
    kind?: 'episodic' | 'reference' | 'constraint';
    status?: string;
    contextValues: CliWikiContext;
    filters: KnowledgeFilters;
    wiki: Wiki;
    modelClient: () => LlmClient;
    traceFile?: string;
    initialTrace?: KnowledgeReadsReceipt;
    knowledgeReads?: KnowledgeReads;
    hookInput?: unknown;
    print: (result: unknown, pretty?: boolean) => void;
    persistTrace: () => void;
    withTrace: (result: unknown) => unknown;
    openMemory: (layerRoot: string, readOnly: boolean, projectLayer: boolean) => MemoryStore;
    openKnowledge: (writable?: boolean) => KnowledgeStore;
    prefix: () => Array<string>;
}
export declare function readJsonWithBom(path: string): unknown;
export declare function readContextFile(path: string): RawContextFile;
export declare function cliWikiContext(values: Record<string, unknown>, root: string): CliWikiContext;
export declare function resolveHookRoot(rawRoot: string, input: unknown): string | undefined;
export declare function commandFlags(flags: Record<string, string | number | boolean | undefined>): string[];
export declare function hasOtherPage(pagination: {
    previousPage: number | null;
    nextPage: number | null;
}): boolean;
export declare function numberOption(value: unknown, label: string): number | undefined;
export declare function floatOption(value: unknown, label: string): number | undefined;
export declare function revisionOption(value: string | undefined): number | undefined;
export declare function selectOption<T extends string>(value: string | undefined, choices: readonly T[], label: string): T;
export declare function initTraceTracker(traceFile: string | undefined, traceFlag: unknown): {
    initialTrace: KnowledgeReadsReceipt | undefined;
    knowledgeReads: KnowledgeReads | undefined;
    persistTrace: () => void;
    withTrace: (result: unknown) => unknown;
};
export type LayerFactory = (layerScope: 'project' | 'global', layerRoot: string) => KnowledgeLayer;
export {};
