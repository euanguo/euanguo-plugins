import { type SkillLinkHookResult } from './link-hooks.js';
export type LinkHost = 'codex' | 'claude' | 'agy';
export type SkillLinkAction = 'apply' | 'status' | 'remove';
export type SkillLinkMode = 'entries' | 'dir';
export type AgentFallbackMode = 'skip' | 'hardlink';
export type SkillLinkType = 'symlink' | 'junction' | 'hardlink' | 'manifest';
export type SkillLinkStatus = 'linked' | 'kept' | 'replaced' | 'removed' | 'pruned' | 'missing' | 'conflict' | 'skipped' | 'detached';
export interface SkillLinkOptions {
    host?: string;
    mode?: SkillLinkMode;
    agentFallback?: AgentFallbackMode;
    ifConfigured?: boolean;
    allWorktrees?: boolean;
    installHook?: boolean;
    quiet?: boolean;
}
export interface SkillLinkEntry {
    host: LinkHost;
    kind: 'skills' | 'agents';
    link_path: string;
    target_path: string;
    status: SkillLinkStatus;
    link_type?: SkillLinkType;
    replaced_leftover?: boolean;
    detail?: string;
}
export interface SkillLinkResult {
    schema_version: 'evolve-skill-link/1.0';
    action: SkillLinkAction;
    mode: SkillLinkMode;
    root: string;
    source_skills: string | null;
    source_agents: string | null;
    exclude_path: string;
    excluded: string[];
    entries: SkillLinkEntry[];
    warnings: string[];
    hook?: SkillLinkHookResult;
    worktrees?: SkillLinkResult[];
}
export declare const linkHostTargets: Readonly<Record<LinkHost, {
    skills: string;
    skillsManifest?: string;
    agents?: string;
    agentsNote?: string;
}>>;
export declare const linkHosts: LinkHost[];
export declare const linkHelp: string;
export declare function parseLinkHosts(value: string): LinkHost[];
/** 管理当前（或全部活跃 worktree）中 `.evolve/` 到各宿主目录的受管软链接与 `.git/info/exclude`。 */
export declare function manageSkillLinks(cwd: string, action?: SkillLinkAction, options?: SkillLinkOptions): SkillLinkResult;
export declare function isManagedLinkContainer(dirAbs: string, root: string, kind: 'skills' | 'agents'): boolean;
export declare function isManagedLinkEntry(entryAbs: string, root: string, kind: 'skills' | 'agents'): boolean;
export declare function hasManagedLinksInHost(root: string, host: LinkHost): boolean;
/** 为新创建的 worktree 按仓库共享偏好自动补齐受管链接；异常转为告警返回而非静默吞掉。 */
export declare function syncConfiguredSkillLinks(cwd: string): SkillLinkResult | null;
/** 在 `evolve update` 或 `evolve skill sync` 更新项目源布局后，按各自保存的模式自动刷新已激活的受管宿主链接（含其余活跃 worktree 及已安装的本机 Git Hook）。 */
export declare function refreshManagedSkillLinksAfterUpdate(root: string): SkillLinkResult | null;
