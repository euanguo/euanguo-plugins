import type { MemoryStore } from './memory.js';
import type { LlmClient } from './upstream/llm.js';
export declare function installCodexMemoryHook(root: string): {
    path: string;
    changed: boolean;
};
interface ImportOptions {
    root: string;
    memory: MemoryStore;
    model: () => LlmClient;
    session?: string;
    lastAssistant?: string;
}
export declare function handleCodexMemoryHook(input: unknown, options: ImportOptions): Promise<void>;
export declare function syncCodexMemory(options: ImportOptions): Promise<{
    sessions: number;
    processed: number;
    remembered: number;
    failures: {
        path: string;
        error: string;
    }[];
}>;
export {};
