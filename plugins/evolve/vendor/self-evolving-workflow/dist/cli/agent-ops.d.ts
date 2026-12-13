export declare const agentHelp: string;
export declare function runAgentExecCommand(root: string, values: Record<string, unknown>, args: string[]): Promise<{
    worktree?: import("../orchestrator.js").WorktreeInfo | undefined;
    external_session_id?: string | undefined;
    session_id?: string | undefined;
    executor: string;
    output: string;
} | undefined>;
export declare function runAgentSubcommand(root: string, action: string | undefined, args: string[], values: Record<string, unknown>, print: (value: unknown) => void): Promise<void>;
