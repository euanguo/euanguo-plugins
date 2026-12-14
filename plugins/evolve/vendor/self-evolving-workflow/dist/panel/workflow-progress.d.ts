export interface GitWorktreeEntry {
    path: string;
    branch: string | null;
}
export interface WorkflowExecuteRunRef {
    runId: string;
    stepId?: string;
    planRunId?: string;
    status?: string;
    startedAt?: string;
}
export interface WorkflowExecutionProgressInput {
    sessionId: string;
    planRunId?: string;
    planRunIds?: string[];
    executeRunId?: string;
    executeRunIds?: string[];
    executeRuns?: WorkflowExecuteRunRef[];
    executeRunStatus?: string;
    executeStartedAt?: string;
}
export interface WorkflowTaskProgressItem {
    id: string;
    title: string;
    waveId: string;
    phase?: string;
    status: 'completed' | 'active' | 'blocked' | 'failed' | 'pending';
    source: 'task-results' | 'execution' | 'progress' | 'evidence-summary' | 'worktree-diff' | 'frontier' | 'plan';
    dependsOn: string[];
    files: string[];
    matchedFiles?: string[];
    summaryPath?: string;
    completedInRunId?: string;
    worktreeName?: string;
    worktreeBranch?: string;
    verification?: string;
}
export interface WorkflowWaveProgressItem {
    id: string;
    order: number;
    name: string;
    phase?: string;
    status: 'completed' | 'running' | 'blocked' | 'pending';
    dependsOnWaves: string[];
    completedCount: number;
    totalCount: number;
    tasks: WorkflowTaskProgressItem[];
}
export interface WorkflowPhaseProgressItem {
    phase: string;
    status: 'completed' | 'partial' | 'running' | 'blocked' | 'pending';
    completedCount: number;
    totalCount: number;
    waveCount: number;
}
export interface WorkflowRunProgressSummary {
    runId: string;
    executionStatus?: 'completed' | 'partial' | 'blocked';
    completedTaskIds: string[];
    cumulativeCompleted: number;
    totalTasks: number;
}
export interface WorkflowWorktreeActivity {
    path: string;
    name: string;
    branch: string | null;
    isCurrent: boolean;
    dirtyCount: number;
    recentCommitCount: number;
    matchedTasks: string[];
    evidenceTasks: string[];
    matchedFiles: string[];
    mentionedInPlan: boolean;
}
export interface WorkflowPlanProgressGroup {
    planRunId: string;
    executeRunId: string | null;
    stepIds: string[];
    executionStatus?: 'completed' | 'partial' | 'blocked' | 'running' | 'pending';
    totalTasks: number;
    completedTasks: number;
    activeWaveId: string | null;
    waves: WorkflowWaveProgressItem[];
    phases?: WorkflowPhaseProgressItem[];
    runs?: WorkflowRunProgressSummary[];
    worktrees: WorkflowWorktreeActivity[];
}
export interface WorkflowExecutionProgressResponse {
    available: boolean;
    sessionId: string;
    planRunId: string | null;
    executeRunId: string | null;
    executionStatus?: 'completed' | 'partial' | 'blocked' | 'running' | 'pending';
    totalTasks: number;
    completedTasks: number;
    activeWaveId: string | null;
    waves: WorkflowWaveProgressItem[];
    phases?: WorkflowPhaseProgressItem[];
    runs?: WorkflowRunProgressSummary[];
    groups?: WorkflowPlanProgressGroup[];
    worktrees: WorkflowWorktreeActivity[];
    scannedAt: number;
    reason?: string;
}
export interface ReadRunFileInput {
    sessionId: string;
    runId: string;
    relativePath: string;
}
export interface ReadRunFileResponse {
    found: boolean;
    content?: string;
    path?: string;
    filePath?: string;
    sizeBytes?: number;
    sha256?: string;
    truncated?: boolean;
    error?: string;
}
export interface ResolvedWorkspaceFile {
    ok: boolean;
    resolvedPath?: string;
    fileUri?: string;
    line?: number;
    reason?: string;
}
export declare function detectGitBranch(root: string, signal?: AbortSignal): Promise<string | null>;
export declare function parseGitWorktreeListPorcelain(stdout: string): GitWorktreeEntry[];
export declare function parseGitStatusPorcelain(stdout: string): string[];
export declare function readLocalRunFile(roots: string[], input: ReadRunFileInput): ReadRunFileResponse;
export declare function readRunFileWithWorktreeFallback(root: string, input: ReadRunFileInput, signal?: AbortSignal): Promise<ReadRunFileResponse>;
export declare function resolveWorkspaceFilePath(root: string, rawInput: string, basePath?: string): ResolvedWorkspaceFile;
export declare function inspectWorkflowExecutionProgress(root: string, input: WorkflowExecutionProgressInput, signal?: AbortSignal): Promise<WorkflowExecutionProgressResponse>;
