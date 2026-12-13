import type { ConversationMessage, MemoryInput } from './memory.js';
export interface MemorySource extends ConversationMessage {
    session: string;
}
export interface GroundedMemory extends MemoryInput {
    evidence: {
        messages: ConversationMessage[];
        scope: 'messages' | 'turn';
    };
}
export declare function extractedMemoryId(session: string | undefined, type: string | undefined, content: string, sourceMessageIds: string[]): string;
export declare function exactMemoryValues(text: string): string[];
export declare function groundMemories(inputs: MemoryInput[], messages: ConversationMessage[]): GroundedMemory[];
