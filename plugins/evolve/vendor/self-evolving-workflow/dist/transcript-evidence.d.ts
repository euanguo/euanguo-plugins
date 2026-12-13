import type { ConversationMessage } from './memory.js';
export declare function readCompletionTranscriptRefs(refs: unknown): string[];
export declare function readTranscriptSnapshots(sessionDirectory: string, refs?: readonly string[]): ConversationMessage[];
