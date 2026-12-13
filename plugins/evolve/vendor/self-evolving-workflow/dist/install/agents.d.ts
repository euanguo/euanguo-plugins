import { type InstallScope, type InstallSkillsOptions, type InstallTarget, type InstalledSkillRecord, type ProjectInstallHost, type SkillInstallStatus, type TargetManifestRecord } from './targets.js';
export declare function agentFileExtension(host: ProjectInstallHost | undefined): '.toml' | '.md';
export declare function escapeTomlString(value: string): string;
export declare function escapeTomlMultilineString(value: string): string;
export declare function parseAgentMarkdown(raw: string, sourceLabel?: string): {
    frontmatter: Record<string, unknown>;
    tools: string[];
    body: string;
};
export declare function renderAgentForHost(name: string, host: ProjectInstallHost | undefined): {
    fileName: string;
    content: string;
    version: string;
    sha256: string;
};
export declare function installAgentsToTarget(target: InstallTarget, installBase: string, existingAgents: Record<string, InstalledSkillRecord>, now: string, options: InstallSkillsOptions, scope?: InstallScope, projectRoot?: string): {
    agents: string[];
    agents_dir: string;
    installed: string[];
    upgraded: string[];
    kept: string[];
    preserved: string[];
    pruned: string[];
    warnings: string[];
    records: Record<string, InstalledSkillRecord>;
};
export declare function targetAgentStatuses(target: InstallTarget, record: TargetManifestRecord | undefined, scope?: InstallScope, root?: string): SkillInstallStatus[];
export declare function hasEvolveAgentFiles(agentsDir: string, host: ProjectInstallHost | undefined, root?: string): boolean;
export declare function summarizeAgentResults(targets: Array<{
    agents: {
        names: string[];
        installed: string[];
        upgraded: string[];
        kept: string[];
        preserved?: string[];
        pruned: string[];
    };
}>): {
    names: string[];
    installed: string[];
    upgraded: string[];
    kept: string[];
    preserved: string[];
    pruned: string[];
};
