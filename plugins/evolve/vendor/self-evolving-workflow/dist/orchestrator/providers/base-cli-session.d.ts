import { type AgentMode, type AgentSession, type AgentSessionConfig, type AgentStreamEvent, type AgentTurnOptions, type AgentTurnResult, type WorktreeInfo } from '../types.js';
export interface TurnExecutionContext {
    sessionId: string;
    turnId: string;
    emit: (event: AgentStreamEvent) => void;
    setExternalSessionId: (id: string) => void;
    setLastAssistantText: (text: string) => void;
    getLastAssistantText: () => string | undefined;
}
export interface PreparedTurnExecution {
    executable: string;
    envVar?: string;
    args: string[];
    stdin?: string;
    onStdoutLine?: (line: string, ctx: TurnExecutionContext) => void;
    resolveOutput?: (stdout: string, ctx: TurnExecutionContext) => string;
    cleanup?: () => void;
}
export declare function validateExternalSessionId(id: string): string;
export declare function validateCliModelName(model: string): string;
export declare abstract class BaseCliSession implements AgentSession {
    readonly id: string;
    readonly provider: string;
    protected _externalSessionId?: string;
    protected readonly config: AgentSessionConfig & {
        sessionId: string;
        effectiveCwd: string;
        worktree?: WorktreeInfo;
    };
    private readonly listeners;
    private activeAbort?;
    private closed;
    constructor(config: AgentSessionConfig & {
        sessionId: string;
        effectiveCwd: string;
        worktree?: WorktreeInfo;
    }, provider: string);
    get externalSessionId(): string | undefined;
    onEvent(listener: (event: AgentStreamEvent) => void): () => void;
    protected emit(event: AgentStreamEvent, perTurn?: (event: AgentStreamEvent) => void, collector?: AgentStreamEvent[]): void;
    protected effectiveMode(options: AgentTurnOptions): AgentMode;
    protected effectiveModel(options: AgentTurnOptions): string | undefined;
    protected abstract prepareTurn(options: AgentTurnOptions): PreparedTurnExecution;
    startTurn(options: AgentTurnOptions): Promise<AgentTurnResult>;
    interrupt(_reason?: string): Promise<void>;
    close(): Promise<void>;
}
