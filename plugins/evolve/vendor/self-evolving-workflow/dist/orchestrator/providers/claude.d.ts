import { type AgentClient, type AgentSessionConfig, type AgentSessionRecord, type AgentTurnOptions, type ProviderCapabilities, type WorktreeInfo } from '../types.js';
import { BaseCliSession, type PreparedTurnExecution } from './base-cli-session.js';
export declare class ClaudeAgentSession extends BaseCliSession {
    constructor(config: AgentSessionConfig & {
        sessionId: string;
        effectiveCwd: string;
        worktree?: WorktreeInfo;
    });
    protected prepareTurn(options: AgentTurnOptions): PreparedTurnExecution;
}
export declare class ClaudeAgentClient implements AgentClient {
    readonly id = "claude";
    readonly displayName = "Claude Code CLI";
    readonly capabilities: ProviderCapabilities;
    isAvailable(): boolean;
    createSession(config: AgentSessionConfig & {
        sessionId: string;
        effectiveCwd: string;
        worktree?: WorktreeInfo;
    }): Promise<ClaudeAgentSession>;
    resumeSession(record: AgentSessionRecord, overrides?: Partial<AgentSessionConfig>): Promise<ClaudeAgentSession>;
}
