import type { MemoryHost } from './memory-config.js';
import type { LlmClient } from './upstream/llm.js';
export type SignalSourceKind = 'transcript' | 'memory' | 'wiki' | 'llm';
export interface CollectedSignalRecord {
    id: string;
    source_kind: SignalSourceKind;
    host: string;
    session: string;
    anchor: string;
    signal_type: string;
    summary: string;
    snippet: string;
    skill_id?: string;
    timestamp: string;
    evidence: string[];
    created_at: string;
}
export interface HistoryCursorRecord {
    host: string;
    session: string;
    path: string;
    byte_offset: number;
    file_size: number;
    mtime_ms: number;
    updated_at: string;
    signal_count: number;
}
export declare function historySignalsDbPath(root: string): string;
export declare function collectHistorySignals(options: {
    root: string;
    hosts?: readonly MemoryHost[];
    session?: string;
    sources?: readonly SignalSourceKind[];
    allProjects?: boolean;
    llm?: () => LlmClient;
}): Promise<{
    sessions_checked: number;
    sessions_incremental: number;
    sessions_skipped: number;
    new_signals: number;
    by_source: {
        transcript: number;
        memory: number;
        wiki: number;
        llm: number;
    };
    failures: Array<{
        host: string;
        session: string;
        error: string;
    }>;
}>;
export declare function readHistoryCursorMap(root: string): Map<string, HistoryCursorRecord>;
export declare function queryCollectedSignals(root: string, options?: {
    query?: string;
    regex?: boolean;
    hosts?: readonly string[];
    session?: string;
    sourceKinds?: readonly SignalSourceKind[];
    signalTypes?: readonly string[];
    roles?: readonly string[];
    skill?: string;
    since?: string;
    limit?: number;
    page?: number;
}): {
    total: number;
    results: CollectedSignalRecord[];
    pagination: {
        page: number;
        limit: number;
        previousPage: number | null;
        nextPage: number | null;
    };
};
