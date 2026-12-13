import type { AgentSessionRecord, AgentSessionStatus } from './types.js';
export declare function orchestratorDbPath(root: string): string;
export declare class AgentSessionStore {
    private db?;
    readonly dbPath: string;
    constructor(rootOrDbPath: string, options?: {
        isFilePath?: boolean;
    });
    private ensureDb;
    private withReadDb;
    save(record: AgentSessionRecord): AgentSessionRecord;
    get(id: string): AgentSessionRecord | undefined;
    list(filter?: {
        provider?: string;
        status?: AgentSessionStatus;
    }): AgentSessionRecord[];
    delete(id: string): boolean;
    close(): void;
}
