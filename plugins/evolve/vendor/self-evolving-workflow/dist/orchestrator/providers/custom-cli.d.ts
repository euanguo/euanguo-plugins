import { type AgentClient, type AgentMode, type AgentSessionConfig, type AgentSessionRecord, type AgentTurnOptions, type ProviderCapabilities, type WorktreeInfo } from '../types.js';
import { BaseCliSession, type PreparedTurnExecution, type TurnExecutionContext } from './base-cli-session.js';
export interface CustomCliTurnContext {
    prompt: string;
    mode: AgentMode;
    model?: string;
    cwd: string;
    externalSessionId?: string;
    providerOptions?: Record<string, unknown>;
}
export interface CustomCliProviderDefinition {
    id: string;
    displayName: string;
    executable: string;
    envVar?: string;
    capabilities?: Partial<ProviderCapabilities>;
    buildTurn: (ctx: CustomCliTurnContext) => {
        args: string[];
        stdin?: string;
        onStdoutLine?: (line: string, turnCtx: TurnExecutionContext) => void;
        resolveOutput?: (stdout: string, turnCtx: TurnExecutionContext) => string;
        cleanup?: () => void;
    };
}
declare class CustomCliSession extends BaseCliSession {
    private readonly def;
    constructor(config: AgentSessionConfig & {
        sessionId: string;
        effectiveCwd: string;
        worktree?: WorktreeInfo;
    }, def: CustomCliProviderDefinition);
    protected prepareTurn(options: AgentTurnOptions): PreparedTurnExecution;
}
export declare class CustomCliAgentClient implements AgentClient {
    private readonly def;
    readonly id: string;
    readonly displayName: string;
    readonly capabilities: ProviderCapabilities;
    constructor(def: CustomCliProviderDefinition);
    isAvailable(): boolean;
    createSession(config: AgentSessionConfig & {
        sessionId: string;
        effectiveCwd: string;
        worktree?: WorktreeInfo;
    }): Promise<CustomCliSession>;
    resumeSession(record: AgentSessionRecord, overrides?: Partial<AgentSessionConfig>): Promise<CustomCliSession>;
}
export {};
