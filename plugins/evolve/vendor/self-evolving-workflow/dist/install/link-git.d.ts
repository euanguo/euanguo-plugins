import type { AgentFallbackMode, LinkHost, SkillLinkMode } from './links.js';
export declare const excludeStartMarker = "# evolve:local-links:start";
export declare const excludeEndMarker = "# evolve:local-links:end";
export interface RepoLinkPrefs {
    schema_version: 'evolve-link-prefs/1.0';
    hosts: LinkHost[];
    mode: SkillLinkMode;
    host_modes?: Partial<Record<LinkHost, SkillLinkMode>>;
    agent_fallback: Partial<Record<LinkHost, AgentFallbackMode>>;
    updated_at: string;
}
export interface ManagedHardlinkRecord {
    target: string;
    sha256: string;
    host: LinkHost;
    kind: 'agents';
    created_at: string;
}
export interface ManagedManifestRecord {
    path: string;
    host: LinkHost;
    created_file: boolean;
    created_at: string;
}
export interface WorktreeLinkState {
    schema_version: 'evolve-local-links/1.0';
    hardlinks: Record<string, ManagedHardlinkRecord>;
    manifests: Record<string, ManagedManifestRecord>;
}
export interface ManifestSnapshot {
    targets?: Record<string, {
        skills?: Record<string, {
            sha256?: string;
        }>;
        agents?: Record<string, {
            sha256?: string;
        }>;
    }>;
}
export interface ResolvedGitPaths {
    root: string;
    gitDir: string;
    gitCommonDir: string;
    excludePath: string;
}
export declare function toPosix(path: string): string;
export declare function isRegularDirectory(path: string): boolean;
export declare function realPathSafe(path: string): string;
export declare function normalizePathForCompare(path: string): string;
export declare function normalizeExistingPathForCompare(path: string): string;
export declare function runGit(cwd: string, args: string[]): string;
export declare function tryRunGit(cwd: string, args: string[]): string | null;
/** 一次 `git rev-parse` 调用同时解析仓库根目录、gitDir、gitCommonDir 与 `info/exclude` 路径。 */
export declare function resolveGitPaths(cwd: string): ResolvedGitPaths;
export declare function tryResolveGitPaths(cwd: string): ResolvedGitPaths | null;
export declare function resolveGitDirFast(root: string): string | null;
export declare function readRepoPrefs(gitCommonDir: string, validHosts: readonly LinkHost[]): RepoLinkPrefs | null;
export declare function writeRepoPrefs(gitCommonDir: string, prefs: RepoLinkPrefs): void;
export declare function readWorktreeState(gitDir: string): WorktreeLinkState;
export declare function readWorktreeStateFast(root: string): WorktreeLinkState;
export declare function writeWorktreeState(gitDir: string, state: WorktreeLinkState): void;
export declare function readManifestHashes(root: string): ManifestSnapshot | null;
export declare function recordedManifestHash(manifest: ManifestSnapshot | null, containerAbs: string, kind: 'skills' | 'agents', entryName: string): string | undefined;
export declare function listTrackedFilesUnder(root: string, relDir: string): Set<string>;
export declare function listTrackedFilesUnderStrict(root: string, relDir: string): Set<string>;
export declare function isPathTracked(trackedFiles: ReadonlySet<string>, relPath: string): boolean;
export declare function listActiveWorktreeRoots(root: string): string[];
export declare function readManagedExcludes(excludePath: string): string[];
export declare function writeManagedExcludes(excludePath: string, patterns: string[]): string[];
