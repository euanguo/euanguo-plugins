import { type WorktreeLinkState } from './link-git.js';
import type { LinkHost, SkillLinkEntry } from './links.js';
export interface ManifestMutationContext {
    root: string;
    worktreeState: WorktreeLinkState;
    nextExcludes: Set<string>;
    getOtherWorktrees: () => readonly string[];
    entries: SkillLinkEntry[];
    warnings: string[];
    appliedHosts: Set<LinkHost>;
    removedHosts: Set<LinkHost>;
    markExcludesDirty: () => void;
    markStateDirty: () => void;
}
export declare function normalizeManifestPath(raw: string): string;
/**
 * 为支持声明式 `skills.json` 的宿主（如 Antigravity / AGY）维护 `.agents/skills.json`，
 * 使宿主直接扫描 `.evolve/skills` 下的真实目录，避免 Windows/Go 遍历子目录 Junction/Symlink 时被跳过。
 */
export declare function applyHostSkillsManifest(ctx: ManifestMutationContext, host: LinkHost, manifestRel: string, sourceRel: string, deleteExcludeIfUnused: (pattern: string) => void): void;
export declare function statusHostSkillsManifest(ctx: ManifestMutationContext, host: LinkHost, manifestRel: string, targetDirRel: string): void;
export declare function removeHostSkillsManifest(ctx: ManifestMutationContext, host: LinkHost, manifestRel: string, deleteExcludeIfUnused: (pattern: string) => void, emitRemoved?: boolean): void;
export declare function hasManagedManifestInWorktree(root: string, manifestRel: string): boolean;
export declare function otherWorktreeUsesManifestExclude(otherWorktrees: readonly string[], manifestRel: string): boolean;
