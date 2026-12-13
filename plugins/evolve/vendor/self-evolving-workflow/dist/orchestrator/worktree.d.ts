import { type WorktreeInfo, type WorktreeSpec } from './types.js';
export interface GitWorktreeEntry {
    path: string;
    head: string;
    branch?: string;
    bare?: boolean;
    detached?: boolean;
}
export interface WorktreeStatus {
    path: string;
    dirty: boolean;
    files: string[];
    diffStat: string;
}
export declare class WorktreeManager {
    resolveRepoRoot(cwd: string): string;
    create(cwd: string, spec?: WorktreeSpec): WorktreeInfo;
    list(cwd: string): GitWorktreeEntry[];
    status(worktreePath: string): WorktreeStatus;
    remove(worktreePath: string, options?: {
        force?: boolean;
        deleteBranch?: boolean;
        repoRoot?: string;
    }): {
        removed: boolean;
        branchDeleted?: string;
    };
}
