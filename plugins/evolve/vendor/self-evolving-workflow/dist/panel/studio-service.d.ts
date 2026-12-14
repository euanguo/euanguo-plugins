import type { PanelContextManager } from './context.js';
import { type ReadRunFileInput, type ReadRunFileResponse, type ResolvedWorkspaceFile, type WorkflowExecutionProgressInput, type WorkflowExecutionProgressResponse } from './workflow-progress.js';
export type PanelCliAction = {
    action: 'harvest-pending';
    timeoutMs?: number;
    batchCompare?: boolean;
} | {
    action: 'harvest-session';
    sessionId: string;
    timeoutMs?: number;
    batchCompare?: boolean;
} | {
    action: 'kb-config';
    scope?: 'project' | 'global';
    baseUrl?: string;
    model?: string;
    apiKey?: string;
    reasoningEffort?: string;
    temperature?: number;
    maxTokens?: number;
    topP?: number;
    timeoutMs?: number;
    batchCompare?: boolean;
    clearModel?: boolean;
} | {
    action: 'kb-doctor-llm';
} | {
    action: 'kb-consolidate';
    scope?: 'project' | 'global';
    mode?: 'auto' | 'extractive' | 'llm';
    dryRun?: boolean;
    forceFold?: boolean;
    minCluster?: number;
    maxFuzzyParents?: number;
} | {
    action: 'kb-topics';
    scope?: 'local' | 'project' | 'global';
    force?: boolean;
} | {
    action: 'skill-status';
    force?: boolean;
} | {
    action: 'skill-link-status';
    force?: boolean;
} | {
    action: 'skill-link-apply';
} | {
    action: 'skill-update';
    scope?: 'project' | 'user';
    force?: boolean;
} | {
    action: 'skill-validate';
    force?: boolean;
} | {
    action: 'skill-learnings';
    entry: string;
    force?: boolean;
};
export interface PanelActionResult {
    ok: boolean;
    exitCode: number | null;
    stdout: string;
    stderr: string;
    cached?: boolean;
}
export interface TaskResultSummary {
    kind: 'harvest-pending' | 'harvest-session' | 'kb-consolidate';
    processed?: number;
    total?: number;
    candidates?: number;
    errors?: number;
    alreadyRunning?: boolean;
    skipped?: boolean;
    sessionId?: string;
    dryRun?: boolean;
    mode?: string;
    fuzzyCreated?: number;
    fuzzyUpdated?: number;
    foldedMembers?: number;
    demotedToWarm?: number;
    skippedConflicts?: number;
}
export interface TaskSnapshot {
    id: string;
    kind: 'cli' | 'http';
    action: string;
    command: string;
    cwd: string;
    pid?: number;
    context?: string;
    status: 'running' | 'ok' | 'error' | 'cancelled';
    startedAt: number;
    finishedAt?: number;
    exitCode?: number | null;
    cached?: boolean;
    error?: string;
    result?: TaskResultSummary;
    logs: string[];
    cancellable: boolean;
}
export interface ExternalLockSnapshot {
    id: 'closeout-worker' | 'memory-hook-worker';
    file: string;
    pid: number | null;
    alive: boolean;
    startedAt: number;
}
export interface ModelContextSummary {
    model?: string;
    baseUrl?: string;
    reasoningEffort?: string;
    timeoutMs?: number;
    batchCompare?: boolean;
}
export interface PanelTasksSnapshot {
    tasks: TaskSnapshot[];
    externalLocks: ExternalLockSnapshot[];
    modelContext?: ModelContextSummary | null;
}
export interface TranslateTextInput {
    text: string;
    targetLang: string;
    title?: string;
}
export interface TranslateTextResponse {
    translated: boolean;
    text?: string;
    targetLang: string;
    model?: string;
    cached?: boolean;
    error?: string;
}
export interface StudioStatusDto {
    state: 'connected' | 'disconnected' | 'error';
    version: string;
    apiVersion: number;
    capabilities: string[];
    transport: 'local';
    workspace: {
        workspaceId: string;
        kind: 'folder';
        project: string;
        name: string;
        branch: string | null;
        path: string;
        hostId: 'local';
        hostKind: 'local';
        hostName: 'local';
        remoteReason: null;
    };
    workspaces: ReturnType<PanelContextManager['listWorkspaces']>;
    error: null;
}
export declare function buildCliActionArgs(input: PanelCliAction, root: string): string[];
export declare class PanelStudioService {
    private readonly manager;
    private readonly tasks;
    private readonly runningCancels;
    private readonly runningDedup;
    private readonly listeners;
    private readonly translationCache;
    private taskSeq;
    constructor(manager: PanelContextManager);
    onEvent(listener: (event: string, data: unknown) => void): () => void;
    private emit;
    private prefsFilePath;
    getPrefs(): Record<string, unknown>;
    setPref(key: string, value: unknown): {
        saved: boolean;
        key: string;
    };
    getStatus(apiVersion: number, capabilities: readonly string[], workspace?: string): Promise<StudioStatusDto>;
    getTasksSnapshot(workspace?: string): PanelTasksSnapshot;
    private emitTasks;
    private recordTask;
    private appendLog;
    private execCliProcess;
    runAction(input: PanelCliAction, workspace?: string): Promise<PanelActionResult>;
    startAction(input: PanelCliAction, workspace?: string): {
        taskId: string;
        started: boolean;
    };
    cancelTask(taskId: string, workspace?: string): {
        cancelled: boolean;
    };
    clearTasks(workspace?: string): {
        ok: true;
    };
    getWorkflowProgress(input: WorkflowExecutionProgressInput, workspace?: string): Promise<WorkflowExecutionProgressResponse>;
    readRunFile(input: ReadRunFileInput, workspace?: string): Promise<ReadRunFileResponse>;
    resolveFile(rawPath: string, basePath?: string, workspace?: string): ResolvedWorkspaceFile;
    translateText(input: TranslateTextInput, workspace?: string): Promise<TranslateTextResponse>;
    close(): void;
}
