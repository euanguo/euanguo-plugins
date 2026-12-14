import type { Edge, IndexProgress, Node } from '@colbymchenry/codegraph';
import { NotFoundError } from './common.js';
export declare const AUTO_REFRESH_MAX_DB_BYTES: number;
export declare const AUTO_REFRESH_MAX_FILES = 5000;
export declare const AUTO_REFRESH_MAX_DIRTY_PATHS = 500;
export declare const EVOLVE_INTERNAL_CODE_PREFIXES: readonly [".evolve/", ".agent-memory/", ".workflow/"];
export interface CodeGraphOverview {
    indexed: boolean;
    stats: {
        files: number;
        symbols: number;
        edges: number;
    };
    kindCounts: Array<{
        kind: string;
        count: number;
    }>;
    hubs: Array<{
        id: string;
        name: string;
        qualifiedName: string;
        kind: string;
        filePath: string;
        startLine: number;
        endLine: number;
        callers: number;
    }>;
    files: Array<{
        path: string;
        language: string;
        symbols: number;
    }>;
    fileEdges: Array<{
        from: string;
        to: string;
        weight: number;
    }>;
}
export declare class CodeIndexLockedError extends Error {
}
export declare class CodeIndexDeferredError extends NotFoundError {
}
export declare function isCodeLockError(error: unknown): boolean;
export declare function isInternalEvolveCodePath(path: string): boolean;
export declare function codeMatchesPaths(path: string, paths?: readonly string[]): boolean;
export interface CodeGraphOptions {
    autoRefresh?: boolean;
    onProgress?: (progress: IndexProgress) => void;
    autoRefreshMaxDbBytes?: number;
    autoRefreshMaxFiles?: number;
    autoRefreshMaxDirtyPaths?: number;
}
export declare class CodeGraph {
    readonly root: string;
    private readonly autoRefresh;
    private readonly onProgress?;
    private readonly autoRefreshMaxDbBytes;
    private readonly autoRefreshMaxFiles;
    private readonly autoRefreshMaxDirtyPaths;
    constructor(root: string, { autoRefresh, onProgress, autoRefreshMaxDbBytes, autoRefreshMaxFiles, autoRefreshMaxDirtyPaths, }?: CodeGraphOptions);
    static hasIndex(root: string): boolean;
    static hasReadyIndex(root: string): boolean;
    static hasActiveLock(root: string): boolean;
    /**
     * 判断未建库仓库在会话开启/检索前是否应跳过自动建库（如超大或超脏仓库）。
     */
    static shouldDeferInitialAutoBuild(root: string): boolean;
    build(): Promise<{
        filesErrored: number;
        errors: import("@colbymchenry/codegraph").ExtractionError[];
        nodeCount: number;
        edgeCount: number;
        fileCount: number;
        nodesByKind: Record<import("@colbymchenry/codegraph").NodeKind, number>;
        edgesByKind: Record<import("@colbymchenry/codegraph").EdgeKind, number>;
        filesByLanguage: Record<import("@colbymchenry/codegraph").Language, number>;
        dbSizeBytes: number;
        walSizeBytes: number;
        lastUpdated: number;
    }>;
    sync(): Promise<import("@colbymchenry/codegraph").SyncResult>;
    /**
     * 在自动刷新阈值与锁退避保护内增量刷新代码图（不再无条件全量扫描）。
     */
    refresh(): Promise<void>;
    search(query: string, limit?: number, options?: {
        paths?: readonly string[];
    }): Promise<import("@colbymchenry/codegraph").SearchResult[]>;
    neighbors(id: string, direction: 'callers' | 'callees', depth?: number): Promise<{
        node: Node;
        edge: Edge;
    }[]>;
    trace(from: string, to: string, edgeKinds?: Edge['kind'][]): Promise<{
        node: Node;
        edge: Edge | null;
    }[] | null>;
    getSymbol(id: string): Promise<{
        content: string;
        signature?: string | undefined;
        id: string;
        kind: "function" | "file" | "method" | "module" | "namespace" | "class" | "struct" | "interface" | "trait" | "protocol" | "property" | "field" | "variable" | "constant" | "enum" | "enum_member" | "type_alias" | "parameter" | "import" | "export" | "route" | "component" | "union";
        title: string;
        path: string;
        startLine: number;
        endLine: number;
    }>;
    getOverview(options?: {
        hubLimit?: number;
        fileLimit?: number;
        edgeLimit?: number;
    }): CodeGraphOverview;
    private resolveNodeId;
    private findNodeIdsByPrefix;
    private countNodes;
    private codeGraphDir;
    private writeBuildState;
    private hasIncompleteMarker;
    private isIncompleteBuild;
    private gitSnapshot;
    private gitDirtyStatus;
    private saveSyncState;
    private canSkipCleanSync;
    private completeFullIndex;
    private indexAll;
    private syncGraph;
    private isActivelyBuilding;
    private openReadOnlyGraph;
    private autoRefreshDeferralReason;
    private read;
    private runAutoRefreshed;
    private withReadOnlyGraph;
    private openOrInitWritable;
    private recreateOrKeep;
    private withFreshGraphLocked;
    private withCrossProcessWriteLock;
    private write;
}
