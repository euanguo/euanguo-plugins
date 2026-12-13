import { pagination } from './common.js';
import { type MemoryHost } from './memory-config.js';
import type { ConversationMessage, MemoryStore } from './memory.js';
import type { LlmClient } from './upstream/llm.js';
import { discoverHostTranscripts, parseSinceMs, readHostHistoryEntries, type HistoryEntry, type HistoryEntryKind, type HistoryEntryRole, type HistorySearchHit, type HistorySessionSummary, type HostTranscriptRef } from './history/transcript-adapters.js';
export type { HistoryEntry, HistoryEntryKind, HistoryEntryRole, HistorySearchHit, HistorySessionSummary, HostTranscriptRef, };
export { discoverHostTranscripts, parseSinceMs, readHostHistoryEntries };
interface ImportOptions {
    root: string;
    memory: MemoryStore;
    model: () => LlmClient;
    allowUnconfiguredModel?: boolean;
}
export declare function memoryHookTarget(host: MemoryHost, input: unknown, projectRoot: string): {
    session: string;
    path: string;
    lastAssistant?: string;
} | undefined;
export declare function handleMemoryHook(host: MemoryHost, input: unknown, options: ImportOptions): Promise<{
    decision: string;
} | {
    decision?: undefined;
}>;
export declare function handleSessionStartHook(host: MemoryHost, input: unknown, options: {
    root: string;
}): {
    injectSteps?: undefined;
    systemMessage?: undefined;
    hookSpecificOutput?: undefined;
} | {
    injectSteps: {
        systemMessage: {
            systemMessage: string;
        };
    }[];
    systemMessage?: undefined;
    hookSpecificOutput?: undefined;
} | {
    systemMessage: string;
    hookSpecificOutput: {
        hookEventName: string;
        additionalContext: string;
    };
    injectSteps?: undefined;
};
export declare function listAgentHistory(options: {
    root: string;
    hosts?: readonly MemoryHost[];
    session?: string;
    since?: string;
    signalsOnly?: boolean;
    allProjects?: boolean;
    limit?: number;
}): Promise<HistorySessionSummary[]>;
export declare function searchAgentHistory(options: {
    root: string;
    query?: string;
    regex?: boolean;
    hosts?: readonly MemoryHost[];
    session?: string;
    roles?: readonly HistoryEntryRole[];
    skill?: string;
    signalsOnly?: boolean;
    since?: string;
    allProjects?: boolean;
    includeTools?: boolean;
    limit?: number;
    page?: number;
}): Promise<{
    total: number;
    results: HistorySearchHit[];
    pagination: ReturnType<typeof pagination>;
}>;
export declare function showAgentHistory(options: {
    root: string;
    session: string;
    host?: MemoryHost;
    anchor?: string;
    context?: number;
    includeTools?: boolean;
    allProjects?: boolean;
    page?: number;
    limit?: number;
}): Promise<{
    host: "codex" | "claude" | "agy";
    session: string;
    path: string;
    anchor: string;
    total: number;
    range: {
        start: number;
        end: number;
    };
    entries: HistoryEntry[];
    pagination?: undefined;
} | {
    host: "codex" | "claude" | "agy";
    session: string;
    path: string;
    total: number;
    pagination: {
        page: number;
        limit: number;
        previousPage: number | null;
        nextPage: number | null;
    };
    entries: HistoryEntry[];
    anchor?: undefined;
    range?: undefined;
}>;
interface ConversationOptions {
    root: string;
    memory: MemoryStore;
    host?: MemoryHost;
    page?: number;
    limit?: number;
}
export declare function readMemoryConversation(target: string, options: ConversationOptions): Promise<{
    pagination: {
        page: number;
        limit: number;
        previousPage: number | null;
        nextPage: number | null;
    };
    messages: ConversationMessage[];
    anchor?: {
        messageId: string;
        page: number | null;
    } | undefined;
    memoryId?: string | undefined;
    host: "codex" | "claude" | "agy";
    session: string;
}>;
export declare function readHostConversationMessages(root: string, session: string, host?: MemoryHost): Promise<{
    host: "codex" | "claude" | "agy";
    session: string;
    path: string;
    messages: ConversationMessage[];
}>;
export declare function syncMemoryHost(host: MemoryHost, options: ImportOptions, session?: string): Promise<{
    sessions: number;
    processed: number;
    remembered: number;
    failures: {
        path: string;
        error: string;
    }[];
}>;
