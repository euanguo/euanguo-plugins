import { type ResolvedGitPaths } from './link-git.js';
export type SkillLinkHookAction = 'install' | 'status' | 'remove';
export interface SkillLinkHookItem {
    name: 'post-checkout' | 'post-merge';
    path: string;
    status: 'installed' | 'kept' | 'removed' | 'missing' | 'skipped';
    detail?: string;
}
export interface SkillLinkHookResult {
    schema_version: 'evolve-skill-link-hook/1.0';
    action: SkillLinkHookAction;
    root: string;
    hooks_dir: string;
    custom_hooks_path: string | null;
    hooks: SkillLinkHookItem[];
    warnings: string[];
}
export declare function manageSkillLinkHooksWithPaths(gitPaths: ResolvedGitPaths, action?: SkillLinkHookAction): SkillLinkHookResult;
/** 安装、查询或移除本机 `post-checkout` / `post-merge` 自动补链钩子（尊重 `core.hooksPath`）。 */
export declare function manageSkillLinkHooks(cwd: string, action?: SkillLinkHookAction): SkillLinkHookResult;
