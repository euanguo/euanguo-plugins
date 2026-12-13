export interface ResolvedCliCommand {
    command: string;
    args: string[];
    shell: boolean;
    rawExecutable: string;
}
export interface StreamingExecOptions {
    cwd: string;
    stdin?: string;
    env?: Record<string, string | undefined>;
    signal?: AbortSignal;
    timeoutMs?: number;
    maxBufferBytes?: number;
    inheritStderr?: boolean;
    onStdoutLine?: (line: string) => void;
    onStderrLine?: (line: string) => void;
}
export interface StreamingExecResult {
    stdout: string;
    stderr: string;
    exitCode: number | null;
    signal: NodeJS.Signals | null;
    interrupted: boolean;
    timedOut: boolean;
}
export declare function findCommandInPath(name: string, envPath?: string): string | undefined;
export declare function resolveExecutablePath(name: string, envVar?: string, env?: Record<string, string | undefined>): string;
export declare function isCliAvailable(name: string, envVar?: string, env?: Record<string, string | undefined>): boolean;
export declare function resolveCliCommand(executable: string, childArgs: string[], options?: {
    envVar?: string;
    env?: Record<string, string | undefined>;
}): ResolvedCliCommand;
export declare function spawnStreamingCommand(resolved: ResolvedCliCommand, options: StreamingExecOptions): Promise<StreamingExecResult>;
