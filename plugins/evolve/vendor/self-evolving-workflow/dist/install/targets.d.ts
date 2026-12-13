export declare const bundle: string;
export declare const source: string;
export declare const agentsSource: string;
export declare const assetsSource: string;
export declare const PLUGIN_NAME = "self-evolving-workflow";
export declare const PLUGIN_DISPLAY_NAME = "Self-Evolving Workflow";
export declare const PLUGIN_AUTHOR = "catlog22";
export declare const PLUGIN_REPOSITORY = "https://github.com/catlog22/self-evolving-workflow";
export declare const PLUGIN_DESCRIPTION = "Self-Evolving Workflow: Session/Run orchestration, local code graph, Markdown wiki, episodic memory, and skill evolution.";
export declare const PLUGIN_SHORT_DESCRIPTION = "Self-evolving agent workflow";
export declare const PLUGIN_LONG_DESCRIPTION = "Orchestrate tasks with recoverable Session/Run chains, local code graph, Markdown wiki, episodic memory, and sandboxed skill evolution.";
export declare const PLUGIN_SUGGESTED_PROMPTS: string[];
export declare const FALLBACK_LOGO_SVG = "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 128 128\" fill=\"none\"><rect x=\"12\" y=\"12\" width=\"104\" height=\"104\" rx=\"24\" fill=\"#111827\"/><circle cx=\"64\" cy=\"64\" r=\"14\" fill=\"#38BDF8\"/></svg>\n";
export declare const hosts: {
    readonly codex: {
        readonly project: {
            readonly path: readonly [".codex"];
            readonly instructions: readonly ["AGENTS.md"];
        };
        readonly user: {
            readonly path: readonly [".codex"];
            readonly instructions: readonly [".codex", "AGENTS.md"];
        };
    };
    readonly claude: {
        readonly project: {
            readonly path: readonly [".claude"];
            readonly instructions: readonly ["CLAUDE.md"];
        };
        readonly user: {
            readonly path: readonly [".claude"];
            readonly instructions: readonly [".claude", "CLAUDE.md"];
        };
    };
    readonly agy: {
        readonly project: {
            readonly path: readonly [".agents"];
            readonly instructions: readonly ["AGENTS.md"];
        };
        readonly user: {
            readonly path: readonly [".gemini", "config"];
            readonly instructions: readonly [".gemini", "AGENTS.md"];
        };
    };
};
export declare const workflowTitle = "Self-Evolving Workflow";
export declare const INSTALL_MANIFEST_VERSION = "evolve-install-manifest/1.0";
export declare const retiredShippedSkills: Set<string>;
export declare const instructionStartMarker = "<!-- evolve:instructions:start -->";
export declare const instructionEndMarker = "<!-- evolve:instructions:end -->";
export type InstallScope = 'project' | 'user';
export type InstallHost = keyof typeof hosts;
export type ProjectInstallHost = InstallHost | 'evolve';
export declare const installHosts: InstallHost[];
export interface InstallOptions {
    scope?: InstallScope;
    host?: string;
    skill?: string[];
    yes?: boolean;
    upgrade?: boolean;
    prune?: boolean;
    force?: boolean;
    plugin?: boolean;
    path?: string;
}
export interface InstallSkillsOptions {
    upgrade?: boolean;
    prune?: boolean;
    force?: boolean;
}
export interface PluginInstallOptions {
    scope?: InstallScope;
    host?: string;
    skill?: string[];
    yes?: boolean;
    upgrade?: boolean;
    force?: boolean;
    path?: string;
}
export interface UpdateOptions {
    scope?: InstallScope;
    host?: string;
    skill?: string[];
    force?: boolean;
    plugin?: boolean;
}
export type SkillRecordSource = 'bundle' | 'project_sync';
export interface SkillInstallStatus {
    name: string;
    status: 'up_to_date' | 'outdated' | 'not_installed' | 'retired' | 'locally_modified';
    on_disk: boolean;
    tracked_in_manifest: boolean;
    source?: SkillRecordSource;
    local_evolution_reason?: string;
    installed_version?: string;
    bundle_version?: string;
    installed_sha256?: string;
    bundle_sha256?: string;
    changed_files?: string[];
}
export interface InstalledSkillRecord {
    version: string;
    sha256: string;
    installed_at: string;
    updated_at: string;
    source?: SkillRecordSource;
}
export interface TargetManifestRecord {
    scope: InstallScope;
    host: ProjectInstallHost | null;
    skills_dir: string;
    agents_dir?: string;
    instructions: string;
    updated_at: string;
    package_version: string;
    skills: Record<string, InstalledSkillRecord>;
    agents?: Record<string, InstalledSkillRecord>;
}
export interface PluginManifestRecord {
    scope: InstallScope;
    host: InstallHost;
    plugin_dir: string;
    marketplace_path?: string;
    instructions?: string;
    version: string;
    sha256: string;
    skills: string[];
    agents: string[];
    installed_at: string;
    updated_at: string;
}
export interface InstallManifest {
    schema_version: typeof INSTALL_MANIFEST_VERSION;
    targets: Record<string, TargetManifestRecord>;
    plugins?: Record<string, PluginManifestRecord>;
}
export interface InstallTarget {
    host: ProjectInstallHost | undefined;
    target: string;
    skillsDir: string;
    agentsDir: string;
    instructions: string;
    skillsLabel: string;
    installBase: string;
}
export interface WorkflowDocument {
    id: string;
    path: string;
}
export declare function bundlePackageVersion(): string;
export declare function claudeConfigRoot(): string;
export declare function codexConfigRoot(): string;
export declare function resolveHostUserBase(host: InstallHost): string;
export declare function manifestPath(root: string, scope: InstallScope): string;
export declare function workflowDocuments(root?: string): WorkflowDocument[];
export declare function workflowDocument(id: string, root?: string): string;
export declare function shippedSkills(): string[];
export declare function shippedAgents(): string[];
export declare function selectSkills(shipped: string[], requested: string[]): string[];
export declare function parseInstallHosts(value: string): InstallHost[];
export declare function parseInstallTargets(value: string, scope: InstallScope): ProjectInstallHost[];
export declare function projectRootTarget(root: string): InstallTarget;
export declare function projectDefaultTarget(root: string): InstallTarget;
export declare function projectEvolveTarget(root: string): InstallTarget;
export declare function scopeAndHost(root: string, scope: InstallScope, host: InstallHost): InstallTarget;
export declare function resolveScopeTarget(root: string, scope: InstallScope, host: ProjectInstallHost): InstallTarget;
export declare function hasEvolveSkillFiles(skillsDir: string, root?: string): boolean;
