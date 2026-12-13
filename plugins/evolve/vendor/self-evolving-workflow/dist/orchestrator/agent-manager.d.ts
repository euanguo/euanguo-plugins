import { ProviderRegistry } from './provider-registry.js';
import { AgentSessionStore } from './session-store.js';
import { type AgentMode, type AgentSessionConfig, type AgentSessionRecord, type AgentSessionStatus, type AgentStreamEvent, type AgentTurnOptions, type AgentTurnResult, type ParallelAgentResult, type ParallelAgentTask, type ProviderSummary, type WorktreeInfo, type WorktreeSpec } from './types.js';
import { WorktreeManager } from './worktree.js';
export interface AgentManagerOptions {
    root?: string;
    registry?: ProviderRegistry;
    worktrees?: WorktreeManager;
    store?: AgentSessionStore | false;
}
export interface CreateAgentSessionOptions extends AgentSessionConfig {
    sessionId?: string;
}
export interface DelegateOptions {
    provider: string;
    prompt: string;
    cwd: string;
    mode?: AgentMode;
    model?: string;
    worktree?: WorktreeSpec | boolean;
    keepWorktree?: boolean;
    env?: Record<string, string>;
    providerOptions?: Record<string, unknown>;
    timeoutMs?: number;
    agentSessionId?: string;
    inheritStderr?: boolean;
    onEvent?: (event: AgentStreamEvent) => void;
}
export interface DelegateResult {
    executor: string;
    output: string;
    sessionId?: string;
    externalSessionId?: string;
    worktree?: WorktreeInfo;
    events: AgentStreamEvent[];
}
export declare class AgentManager {
    readonly registry: ProviderRegistry;
    readonly worktrees: WorktreeManager;
    private readonly store?;
    private readonly active;
    private readonly lanes;
    private readonly listeners;
    constructor(options?: AgentManagerOptions);
    onEvent(listener: (event: AgentStreamEvent) => void): () => void;
    private emit;
    private enqueueOnLane;
    listProviders(): ProviderSummary[];
    createSession(options: CreateAgentSessionOptions): Promise<AgentSessionRecord>;
    private resumeSessionUnlocked;
    resumeSession(sessionId: string, overrides?: Partial<AgentSessionConfig>): Promise<AgentSessionRecord>;
    runTurn(sessionId: string, options: AgentTurnOptions): Promise<AgentTurnResult>;
    interrupt(sessionId: string, reason?: string): Promise<void>;
    closeSession(sessionId: string, options?: {
        removeWorktree?: boolean;
        forceWorktree?: boolean;
        deleteBranch?: boolean;
    }): Promise<{
        closed: boolean;
        worktreeRemoved?: boolean;
        branchDeleted?: string;
    }>;
    getSession(sessionId: string): AgentSessionRecord | undefined;
    listSessions(filter?: {
        provider?: string;
        status?: AgentSessionStatus;
    }): AgentSessionRecord[];
    delegate(options: DelegateOptions): Promise<DelegateResult>;
    runParallel(tasks: ParallelAgentTask[], options?: {
        concurrency?: number;
        isolateWorktrees?: boolean;
        signal?: AbortSignal;
    }): Promise<ParallelAgentResult[]>;
    close(): Promise<void>;
}
