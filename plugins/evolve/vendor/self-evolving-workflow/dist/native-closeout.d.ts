import { harvestCompletion, type HarvestOptions } from './closeout.js';
import { type NativeCloseoutJob } from './runtime/session-queries.js';
import type { LlmClient } from './upstream/llm.js';
export type CloseoutJobStateFilter = NativeCloseoutJob['state'] | 'open' | 'all';
export declare function normalizeCloseoutStateFilter(raw: string | undefined): CloseoutJobStateFilter | undefined;
export declare function matchesCloseoutStateFilter(job: Pick<NativeCloseoutJob, 'state'>, stateFilter?: CloseoutJobStateFilter): boolean;
export declare function nativeCloseoutStatus(root: string, stateFilter?: CloseoutJobStateFilter): {
    evidence_count: number;
    receipt_id: string;
    session_id: string;
    project: string;
    state: "pending" | "running" | "failed" | "done";
    attempts: number;
    last_error: string | null;
    updated_at: string;
}[];
export declare function hasPendingNativeCloseouts(root: string): boolean;
export declare function processNativeCloseout(root: string, session: string, model: () => LlmClient, options?: HarvestOptions): Promise<Awaited<ReturnType<typeof harvestCompletion>>>;
export declare function drainNativeCloseouts(root: string, model: () => LlmClient, retryFailed?: boolean, options?: HarvestOptions): Promise<{
    results: {
        session_id: string;
        receipt_id: string;
        candidates: number;
        replayed: boolean;
    }[];
    errors: {
        session_id: string;
        receipt_id: string;
        error: string;
    }[];
    already_running: boolean;
}>;
