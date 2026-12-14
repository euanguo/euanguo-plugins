import { type CandidateRouteState } from '../closeout.js';
import { type MemoryConfigScope } from '../memory-config.js';
import { type CloseoutJobStateFilter } from '../native-closeout.js';
import type { PanelContextManager } from './context.js';
import type { PanelCodeSymbolResult, PanelDoctorDto, PanelOverviewDto, PanelTriageDto } from './types.js';
export declare class PanelTriageService {
    private readonly manager;
    constructor(manager: PanelContextManager);
    getOverview(scopeInput?: 'project' | 'global' | 'local', workspace?: string): Promise<PanelOverviewDto>;
    getTriage(workspace?: string, options?: {
        closeoutState?: CloseoutJobStateFilter;
    }): PanelTriageDto;
    ackReminder(id?: string, workspace?: string): {
        acknowledged: number;
        remaining: number;
    };
    retryHookJobs(id?: string, workspace?: string): Promise<{
        retried: number;
    }>;
    dismissHookJobs(id?: string, workspace?: string): Promise<{
        dismissed: number;
    }>;
    restoreHookJobs(id?: string, workspace?: string, options?: {
        startWorker?: boolean;
    }): Promise<{
        restored: number;
    }>;
    publishCandidate(input: {
        closeoutId: string;
        candidateId: string;
        title: string;
        entry?: string;
        scope?: 'project' | 'global';
    }, workspace?: string): {
        id: string;
        replayed: boolean;
    };
    routeCandidate(input: {
        closeoutId: string;
        candidateId: string;
        route: CandidateRouteState['route'];
        status: CandidateRouteState['status'];
        skillId?: string;
        designTaskId?: string;
        designReceiptId?: string;
        reason?: string;
        scope?: 'project' | 'global';
    }, workspace?: string): CandidateRouteState;
    dismissCandidates(input: {
        closeoutId: string;
        candidateId?: string;
        candidateIds?: string[];
        all?: boolean;
        reason?: string;
        scope?: 'project' | 'global';
    }, workspace?: string): {
        closeout_id: string;
        dismissed: number;
        candidate_ids: string[];
        route: "dismissed";
        status: "dismissed";
        reason?: string;
        updated_at: string;
    } | {
        route_state: CandidateRouteState;
        closeout_id: string;
        dismissed: number;
        candidate_ids: string[];
        route: "dismissed";
        status: "dismissed";
        reason?: string;
        updated_at: string;
    };
    restoreCandidates(input: {
        closeoutId: string;
        candidateId?: string;
        candidateIds?: string[];
        all?: boolean;
        scope?: 'project' | 'global';
    }, workspace?: string): {
        closeout_id: string;
        restored: number;
        candidate_ids: string[];
    };
    dismissCandidate(input: {
        closeoutId: string;
        candidateId: string;
        reason?: string;
        scope?: 'project' | 'global';
    }, workspace?: string): {
        closeout_id: string;
        dismissed: number;
        candidate_ids: string[];
        route: "dismissed";
        status: "dismissed";
        reason?: string;
        updated_at: string;
    } | {
        route_state: CandidateRouteState;
        closeout_id: string;
        dismissed: number;
        candidate_ids: string[];
        route: "dismissed";
        status: "dismissed";
        reason?: string;
        updated_at: string;
    };
    restoreCandidate(input: {
        closeoutId: string;
        candidateId: string;
        scope?: 'project' | 'global';
    }, workspace?: string): {
        closeout_id: string;
        restored: number;
        candidate_ids: string[];
    };
    doctor(workspace?: string): Promise<PanelDoctorDto>;
    configureHooks(input: {
        host: string;
        scope?: MemoryConfigScope;
    }, workspace?: string): Promise<{
        status: string;
    } | {
        codex?: string | undefined;
        batch_compare?: boolean | undefined;
        timeout_ms?: number | undefined;
        top_p?: number | undefined;
        max_tokens?: number | undefined;
        temperature?: number | undefined;
        reasoning_effort?: string | undefined;
        status: string;
        scope: MemoryConfigScope;
        settings_path: string;
        hosts: {
            host: "codex" | "claude" | "agy";
            configured: boolean;
            path: string;
        }[];
        model_configured: boolean;
        api_key_configured: boolean;
    }>;
    getCodeOverview(options?: {
        hubLimit?: number;
        fileLimit?: number;
        edgeLimit?: number;
    }, workspace?: string): import("../code.js").CodeGraphOverview;
    searchCode(query: string, limit?: number, paths?: string[], workspace?: string): Promise<PanelCodeSymbolResult[]>;
    getCodeSymbol(id: string, workspace?: string): Promise<{
        content: string;
        signature?: string | undefined;
        id: string;
        kind: "function" | "file" | "method" | "module" | "namespace" | "class" | "struct" | "interface" | "trait" | "protocol" | "property" | "field" | "variable" | "constant" | "enum" | "enum_member" | "type_alias" | "parameter" | "import" | "export" | "route" | "component" | "union";
        title: string;
        path: string;
        startLine: number;
        endLine: number;
    }>;
    getCodeNeighbors(id: string, direction: 'callers' | 'callees', depth?: number, workspace?: string): Promise<{
        node: import("@colbymchenry/codegraph").Node;
        edge: import("@colbymchenry/codegraph").Edge;
    }[]>;
    rebuildCodeGraph(mode?: 'sync' | 'build', workspace?: string): Promise<import("@colbymchenry/codegraph").SyncResult | {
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
}
