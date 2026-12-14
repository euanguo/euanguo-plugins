import { type MemoryHost } from '../memory-config.js';
import type { ConversationMessage } from '../memory.js';
export type HistoryEntryRole = 'user' | 'assistant' | 'tool' | 'error';
export type HistoryEntryKind = 'message' | 'tool_call' | 'tool_result' | 'error';
export interface HistoryEntry {
    id: string;
    host: MemoryHost;
    session: string;
    role: HistoryEntryRole;
    kind: HistoryEntryKind;
    timestamp: string;
    content: string;
    toolName?: string;
    signals: string[];
    location: {
        path: string;
        byteOffset: number;
    };
}
export interface HostTranscriptRef {
    host: MemoryHost;
    session: string;
    cwd?: string;
    path: string;
    size: number;
    mtimeMs: number;
}
export interface HistorySessionSummary {
    host: MemoryHost;
    session: string;
    cwd?: string;
    path: string;
    started_at?: string;
    updated_at: string;
    title?: string;
    message_count: number;
    tool_count: number;
    error_count: number;
    signals: string[];
}
export interface HistorySearchHit {
    host: MemoryHost;
    session: string;
    anchor: string;
    role: HistoryEntryRole;
    kind: HistoryEntryKind;
    timestamp: string;
    toolName?: string;
    signals?: string[];
    snippet: string;
    truncated: boolean;
}
export interface Transcript {
    path: string;
    session?: string;
    lastAssistant?: string;
}
export interface TranscriptRow {
    row: Record<string, unknown> | undefined;
    start: number;
    end: number;
}
export declare function objectRecord(value: unknown): Record<string, unknown> | undefined;
export declare function readableText(value: unknown): value is string;
export declare function projectContains(root: string, cwd: unknown): boolean;
export declare function workspacePath(uri: string): string | undefined;
export declare function resolveAgyTranscriptPath(path: string): string;
export declare function warnTranscriptError(context: string, path: string, error: unknown): void;
export declare function transcriptRows(path: string, from: number, size: number): AsyncGenerator<TranscriptRow>;
export declare function messageText(parts: unknown, kind: string, stripHostContext?: boolean): string;
export declare function codexSession({ path, session }: Transcript, root: string, size: number): Promise<string | undefined>;
export declare function codexMessage({ row, start }: TranscriptRow, session: string, path: string): ConversationMessage | undefined;
export declare function codexCompletedMessage({ row, start }: TranscriptRow, session: string, path: string): ConversationMessage | undefined;
export declare function codexTurns({ path, lastAssistant }: Transcript, session: string, offset: number, size: number): AsyncGenerator<{
    end: number;
    messages: ConversationMessage[];
}, void, unknown>;
export declare function claudeChat(row: Record<string, unknown> | undefined): {
    readonly role: "user" | "assistant";
    readonly message: Record<string, unknown>;
} | undefined;
export declare function claudeSession({ path, session }: Transcript, root: string, size: number): Promise<string | undefined>;
export declare function claudeMessage({ row, start }: TranscriptRow, session: string, path: string): {
    item: {
        id: string;
        role: "user" | "assistant";
        timestamp: string;
        content: string;
        location: {
            path: string;
            byteOffset: number;
        };
    };
    key: unknown;
    stopReason: unknown;
    hasToolData: boolean;
} | undefined;
export declare function claudeTurns({ path, lastAssistant }: Transcript, session: string, offset: number, size: number): AsyncGenerator<{
    end: number;
    messages: ConversationMessage[];
}, void, unknown>;
export declare function agyMessage({ row, start }: TranscriptRow, session: string, path: string): {
    step: number;
    hasToolData: boolean;
    item: {
        id: string;
        role: "user";
        timestamp: string;
        content: string;
        location: {
            path: string;
            byteOffset: number;
        };
    };
} | {
    step: number;
    hasToolData: boolean;
    item: {
        id: string;
        role: "assistant";
        timestamp: string;
        content: string;
        location: {
            path: string;
            byteOffset: number;
        };
    };
} | undefined;
/** 单次扫描 Agy 完整日志，同时统计自 offset 起的 ERROR 步数与可用对话轮次。 */
export declare function readAgyTurnsAndErrorCount(path: string, session: string, offset: number, size: number): Promise<{
    turns: Array<{
        end: number;
        messages: ConversationMessage[];
    }>;
    errorCount: number;
}>;
export declare function savedTranscripts(host: MemoryHost, root: string, session?: string, allProjects?: boolean): Generator<Transcript & {
    cwd?: string;
}>;
export declare function parseSinceMs(since?: string): number | undefined;
export declare function serializeCompact(value: unknown): string;
export declare function clipText(text: string, max?: number, matchIndex?: number): {
    snippet: string;
    truncated: boolean;
};
export declare function discoverHostTranscripts(root: string, options?: {
    hosts?: readonly MemoryHost[];
    session?: string;
    allProjects?: boolean;
    onError?: 'warn' | 'throw';
    requireClaudeChat?: boolean;
}): Promise<HostTranscriptRef[]>;
export declare function locateHostConversation(root: string, session: string, hosts: readonly MemoryHost[]): Promise<HostTranscriptRef>;
/** 遍历单条宿主对话消息，并在同一处处理 Codex 回合完成事件的重复去重。 */
export declare function iterHostConversationMessages(host: MemoryHost, path: string, session: string, size: number): AsyncGenerator<{
    item: ConversationMessage;
    completed: boolean;
    repeated: boolean;
}>;
export declare function readHostHistoryEntries(ref: Pick<HostTranscriptRef, 'host' | 'session' | 'path' | 'size'>, options?: {
    fromOffset?: number;
    includeTools?: boolean;
}): Promise<{
    entries: HistoryEntry[];
    lastOffset: number;
}>;
