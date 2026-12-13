import { type InstallHost, type InstallOptions, type InstallScope, type InstallSkillsOptions, type ProjectInstallHost, type SkillInstallStatus, type UpdateOptions } from './targets.js';
export declare function installSkills(root: string, requested: string[], hostArg?: string, options?: InstallSkillsOptions): {
    skills: string[];
    installed: string[];
    upgraded: string[];
    kept: string[];
    preserved: string[];
    pruned: string[];
    warnings: string[];
    agents_dir: string;
    agents: {
        names: string[];
        installed: string[];
        upgraded: string[];
        kept: string[];
        preserved: string[];
        pruned: string[];
    };
    manifest_path: string;
} | {
    host: ProjectInstallHost | undefined;
    skills_dir: string;
    skills: string[];
    installed: string[];
    upgraded: string[];
    kept: string[];
    preserved: string[];
    pruned: string[];
    warnings: string[];
    agents_dir: string;
    agents: {
        names: string[];
        installed: string[];
        upgraded: string[];
        kept: string[];
        preserved: string[];
        pruned: string[];
    };
    manifest_path: string;
} | {
    agents: {
        names: string[];
        installed: string[];
        upgraded: string[];
        kept: string[];
        preserved: string[];
        pruned: string[];
    };
    manifest_path: string;
    targets: {
        skills: string[];
        installed: string[];
        upgraded: string[];
        kept: string[];
        preserved: string[];
        pruned: string[];
        warnings: string[];
        agents_dir: string;
        agents: {
            names: string[];
            installed: string[];
            upgraded: string[];
            kept: string[];
            preserved: string[];
            pruned: string[];
        };
        manifest_path: string;
        host: ProjectInstallHost | undefined;
        skills_dir: string;
    }[];
    warnings?: string[] | undefined;
    skills: string[];
    installed: string[];
    upgraded: string[];
    kept: string[];
    preserved: string[];
    pruned: string[];
};
export declare function installStatus(root: string, options?: {
    scope?: InstallScope;
    host?: string;
}): {
    bundle_version: string;
    targets: {
        skills: SkillInstallStatus[];
        agents: SkillInstallStatus[];
        untracked_skills?: string[] | undefined;
        synced_skills?: string[] | undefined;
        root: string;
        skills_dir: string;
        agents_dir: string;
        instructions: string;
        instructions_status: "missing" | "up_to_date" | "outdated" | "custom" | "invalid" | "unmanaged";
        manifest_recorded: boolean;
        package_version: string;
        updated_at: string;
        summary: {
            up_to_date: number;
            outdated: number;
            locally_modified: number;
            not_installed: number;
            retired: number;
            synced: number;
            untracked: number;
        };
        host?: ProjectInstallHost | undefined;
    }[];
    warnings?: string[] | undefined;
    manifest_error?: string | undefined;
    schema_version: string;
    scope: InstallScope;
    manifest_path: string;
    manifest_exists: boolean;
};
export declare function installWorkflow(root: string, options: InstallOptions): Promise<{
    version: string;
    sha256: string;
    disk_sha256: string;
    skills: string[];
    agents: string[];
    preserved?: boolean | undefined;
    warning?: string | undefined;
    action_status: "kept" | "installed" | "upgraded";
    status: string;
    mode: string;
    kind: string;
    plugin_dir: string;
    hosts?: undefined;
    out_dir?: undefined;
    targets?: undefined;
} | {
    version: string;
    sha256: string;
    disk_sha256: string;
    skills: string[];
    agents: string[];
    preserved?: boolean | undefined;
    warning?: string | undefined;
    action_status: "kept" | "installed" | "upgraded";
    status: string;
    mode: string;
    host: "codex" | "claude" | "agy";
    plugin_dir: string;
    hosts?: undefined;
    out_dir?: undefined;
    targets?: undefined;
} | {
    status: string;
    mode: string;
    hosts: ("codex" | "claude" | "agy")[];
    out_dir: string;
    skills: string[];
    targets: {
        version: string;
        sha256: string;
        disk_sha256: string;
        skills: string[];
        agents: string[];
        preserved?: boolean | undefined;
        warning?: string | undefined;
        action_status: "kept" | "installed" | "upgraded";
        host: "codex" | "claude" | "agy";
        plugin_dir: string;
    }[];
} | {
    status: string;
    mode?: undefined;
    scope?: undefined;
    hosts?: undefined;
    manifest_path?: undefined;
    targets?: undefined;
    next_commands?: undefined;
} | {
    next_commands: string[];
    version: string;
    sha256: string;
    disk_sha256: string;
    skills: string[];
    agents: string[];
    preserved?: boolean | undefined;
    warning?: string | undefined;
    action_status: "kept" | "installed" | "upgraded";
    instructions?: string | undefined;
    marketplace_path?: string | undefined;
    host: "codex" | "claude" | "agy";
    plugin_dir: string;
    status: string;
    mode: string;
    scope: InstallScope;
    manifest_path: string;
    hosts?: undefined;
    targets?: undefined;
} | {
    status: string;
    mode: string;
    scope: InstallScope;
    hosts: ("codex" | "claude" | "agy")[];
    manifest_path: string;
    targets: {
        next_commands: string[];
        version: string;
        sha256: string;
        disk_sha256: string;
        skills: string[];
        agents: string[];
        preserved?: boolean | undefined;
        warning?: string | undefined;
        action_status: "kept" | "installed" | "upgraded";
        instructions?: string | undefined;
        marketplace_path?: string | undefined;
        host: "codex" | "claude" | "agy";
        plugin_dir: string;
    }[];
    next_commands: string[];
} | {
    workflows: import("./targets.js").WorkflowDocument[];
    skills: string[];
    installed: string[];
    upgraded: string[];
    kept: string[];
    preserved: string[];
    pruned: string[];
    warnings: string[];
    agents_dir: string;
    agents: {
        names: string[];
        installed: string[];
        upgraded: string[];
        kept: string[];
        preserved: string[];
        pruned: string[];
    };
    manifest_path: string;
    root: string;
    skills_dir: string;
    instructions: string;
    host?: ProjectInstallHost | undefined;
    status: string;
    scope: InstallScope;
} | {
    agents: {
        names: string[];
        installed: string[];
        upgraded: string[];
        kept: string[];
        preserved: string[];
        pruned: string[];
    };
    manifest_path: string;
    workflows: import("./targets.js").WorkflowDocument[];
    warnings?: string[] | undefined;
    status: string;
    scope: InstallScope;
    hosts: ProjectInstallHost[];
    targets: {
        skills: string[];
        installed: string[];
        upgraded: string[];
        kept: string[];
        preserved: string[];
        pruned: string[];
        warnings: string[];
        agents_dir: string;
        agents: {
            names: string[];
            installed: string[];
            upgraded: string[];
            kept: string[];
            preserved: string[];
            pruned: string[];
        };
        manifest_path: string;
        root: string;
        skills_dir: string;
        instructions: string;
        host?: ProjectInstallHost | undefined;
    }[];
    skills: string[];
    installed: string[];
    upgraded: string[];
    kept: string[];
    preserved: string[];
    pruned: string[];
}>;
export declare function syncProjectSkills(root: string, options?: {
    scope?: InstallScope;
    host?: string;
    skill?: string[];
    force?: boolean;
}): {
    links?: import("./links.js").SkillLinkResult | undefined;
    status: string;
    scope: InstallScope;
    source_dir: string;
    skills: string[];
    manifest_path: string;
    targets: {
        host: ProjectInstallHost;
        skills_dir: string;
        installed: string[];
        upgraded: string[];
        kept: string[];
    }[];
};
/**
 * Auto-detect installed project and user Skill/Plugin targets and update them
 * non-interactively with `--upgrade --prune --yes` semantics, or quick-install
 * when no targets exist yet.
 */
export declare function updateWorkflow(root: string, options?: UpdateOptions): {
    links?: import("./links.js").SkillLinkResult | undefined;
    warnings?: string[] | undefined;
    status: "updated";
    mode: "detected" | "quick_install";
    bundle_version: string;
    cli_upgrade: string;
    scopes: InstallScope[];
    skills: {
        targets: (Record<string, unknown> & {
            scope: InstallScope;
            host?: ProjectInstallHost;
            installed: string[];
            upgraded: string[];
            kept: string[];
            preserved: string[];
            pruned: string[];
            warnings: string[];
            agents: {
                names: string[];
                installed: string[];
                upgraded: string[];
                kept: string[];
                preserved?: string[];
                pruned: string[];
            };
        })[];
        installed: string[];
        upgraded: string[];
        kept: string[];
        preserved: string[];
        pruned: string[];
        agents: {
            names: string[];
            installed: string[];
            upgraded: string[];
            kept: string[];
            preserved: string[];
            pruned: string[];
        };
    };
    plugins: {
        targets: (Record<string, unknown> & {
            scope: InstallScope;
            host: InstallHost;
            action_status: "installed" | "upgraded" | "kept";
            preserved?: boolean;
            warning?: string;
        })[];
        installed: string[];
        upgraded: string[];
        kept: string[];
        preserved: string[];
    };
};
