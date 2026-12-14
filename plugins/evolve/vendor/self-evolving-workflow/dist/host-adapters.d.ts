import type { ConversationMessage } from './memory.js';
export type HostKind = 'codex' | 'agy' | 'claude';
export interface HostTranscriptAdapter {
    kind: HostKind;
    parse(value: unknown, index: number, capturedAt: string): ConversationMessage | undefined;
}
export interface HostTranscriptCapture {
    host_kind: HostKind;
    host_session_id: string;
    messages: ConversationMessage[];
    snapshots: TranscriptEvidenceSnapshot[];
    refs: string[];
}
export interface TranscriptEvidenceSnapshot {
    schema_version: 'transcript-evidence/1.0';
    sha256: string;
    normalized_sha256: string;
    host_kind: HostKind;
    host_session_id: string;
    entry_id: string;
    quote: string;
    captured_at: string;
    file_name: string;
    ref: string;
}
export declare const hostTranscriptAdapters: Record<HostKind, HostTranscriptAdapter>;
export declare function isHostKind(value: unknown): value is HostKind;
export declare function captureHostTranscript(input: {
    hostKind: HostKind;
    session: string;
    source: string;
    capturedAt?: string;
}): HostTranscriptCapture;
export declare function writeHostTranscriptEvidence(directory: string, capture: HostTranscriptCapture): string[];
