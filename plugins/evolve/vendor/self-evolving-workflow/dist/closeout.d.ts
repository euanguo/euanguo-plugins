import { type ConversationMessage, type ExtractionProgress } from './memory.js';
import { type LlmClient } from './upstream/llm.js';
import { type Wiki } from './wiki.js';
import { type KnowledgeReadsReceipt } from './knowledge-reads.js';
export type HarvestProgress = (ExtractionProgress & {
    session: string;
}) | {
    phase: 'compare';
    session: string;
    index: number;
    total: number;
    status: 'start' | 'done';
    durationMs?: number;
    batchSize?: number;
    entriesCount?: number;
} | {
    phase: 'session';
    session: string;
    index: number;
    total: number;
    status: 'start' | 'done' | 'error';
    candidates?: number;
    replayed?: boolean;
    durationMs?: number;
    error?: string;
};
export interface HarvestOptions {
    onProgress?: (event: HarvestProgress) => void;
    batchCompare?: boolean;
    compareBatchSize?: number;
    compareMaxChars?: number;
    compareConcurrency?: number;
}
export declare function formatHarvestProgress(event: HarvestProgress): string;
export interface Completion {
    id: string;
    session: string;
    timestamp: string;
    messages: ConversationMessage[];
    skill?: {
        id: string;
        version: string;
        status: SkillCompletionStatus;
    };
    knowledgeReads?: KnowledgeReadsReceipt;
}
type SkillCompletionStatus = 'succeeded' | 'failed' | 'cancelled';
export declare const CANDIDATE_ROUTES: readonly ["wiki", "skill-addition", "skill-design", "deterministic-check", "dismissed"];
export type CandidateRoute = (typeof CANDIDATE_ROUTES)[number];
export declare const CANDIDATE_ROUTE_STATUSES: readonly ["routed", "applied", "rolled_back", "dismissed"];
export type CandidateRouteStatus = (typeof CANDIDATE_ROUTE_STATUSES)[number];
export interface CandidateRouteState {
    route: CandidateRoute;
    status: CandidateRouteStatus;
    skill_id?: string;
    design_task_id?: string;
    design_receipt_id?: string;
    reason?: string;
    updated_at: string;
}
export declare function parseCandidateRoute(value: unknown): CandidateRoute;
export declare function parseCandidateRouteStatus(value: unknown): CandidateRouteStatus;
interface Candidate {
    id: string;
    content: string;
    sources: string[];
    matched_entry: string | null;
    candidate_kind?: 'constraint' | 'workflow_issue' | 'deterministic_check';
    related_entries?: Array<{
        id: string;
        relation: 'same_content' | 'overlap' | 'conflict';
        sources: string[];
    }>;
    route_state?: CandidateRouteState;
}
export declare function parseReceipt(value: unknown): Completion;
export declare function readSessionTransitions(directory: string): {
    receipt: Record<string, unknown>;
    result: Record<string, unknown>;
    id: string;
}[];
export declare function readCompletionReceipts(sourceRoot: string, session?: string, transition?: string): Generator<{
    directory: string;
    receipt: Record<string, unknown>;
}, void, unknown>;
export declare function recordCandidateRoute(wiki: Wiki, input: {
    closeoutId: string;
    candidateId: string;
    route: CandidateRouteState['route'];
    status: CandidateRouteState['status'];
    skillId?: string;
    designTaskId?: string;
    designReceiptId?: string;
    reason?: string;
}): CandidateRouteState;
export declare function dismissCandidates(wiki: Wiki, input: {
    closeoutId: string;
    candidateIds?: string[];
    all?: boolean;
    reason?: string;
}): {
    closeout_id: string;
    dismissed: number;
    candidate_ids: string[];
    route: 'dismissed';
    status: 'dismissed';
    reason?: string;
    updated_at: string;
};
export declare function restoreCandidates(wiki: Wiki, input: {
    closeoutId: string;
    candidateIds?: string[];
    all?: boolean;
}): {
    closeout_id: string;
    restored: number;
    candidate_ids: string[];
};
export declare function dismissCloseoutCandidate(wiki: Wiki, input: {
    closeoutId: string;
    candidateId: string;
    reason?: string;
}): {
    dismissed: number;
    route_state?: CandidateRouteState;
};
export declare function restoreCloseoutCandidate(wiki: Wiki, input: {
    closeoutId: string;
    candidateId: string;
}): {
    restored: number;
};
export declare function readHarvest(wiki: Wiki, project: string, receipt: string): {
    receipt_id?: string | undefined;
    session_id?: string | undefined;
    id: string;
    candidates: Candidate[];
};
export declare function recordSkillCompletion(wiki: Wiki, project: string, input: {
    execution: string;
    skill: string;
    version: string;
    status: string;
    messages: ConversationMessage[];
    session?: string;
    knowledgeReads?: KnowledgeReadsReceipt;
}): {
    receipt: {
        recorded_at: string;
        knowledge_reads?: KnowledgeReadsReceipt | undefined;
        schema_version: string;
        id: string;
        execution_id: string;
        skill_id: string;
        skill_version: string;
        status: string;
        messages: {
            id: string;
            role: "user" | "assistant" | "system" | "tool";
            timestamp: string | number;
            content: string;
        }[];
    };
} | {
    ignored: "maintenance-skill";
    session?: undefined;
} | {
    ignored: "session-owned";
    session: string;
};
export declare function readSkillCompletions(wiki: Wiki, project: string, id?: string): {
    id: string;
    receipt: {
        recorded_at: import("node:sqlite").SQLOutputValue;
    };
}[];
export declare function readSkillExecution(wiki: Wiki, project: string, execution: string): {
    skill: {
        id: string;
        version: string;
        status: SkillCompletionStatus;
    };
    id: string;
    session: string;
    timestamp: string;
    messages: ConversationMessage[];
    knowledgeReads?: KnowledgeReadsReceipt;
};
export declare function harvestConversation(wiki: Wiki, project: string, conversation: {
    host: string;
    session: string;
    messages: ConversationMessage[];
}, model: () => LlmClient, options?: HarvestOptions): Promise<{
    session_id: string;
    receipt_id: string;
    id: string;
    replayed: boolean;
    candidates: Candidate[];
}>;
export declare function harvestCompletion(wiki: Wiki, project: string, value: unknown, model: () => LlmClient, sessionDirectory?: string, options?: HarvestOptions): Promise<{
    session_id: string;
    receipt_id: string;
    id: string;
    replayed: boolean;
    candidates: Candidate[];
}>;
export declare function readCloseoutCandidate(wiki: Wiki, closeoutId: string, candidateId: string): Candidate;
export declare function publishReference(wiki: Wiki, closeoutId: string, candidateId: string, title: string, entry?: string): {
    id: string;
    replayed: boolean;
};
export {};
