import { type InstallHost, type InstallScope, type PluginInstallOptions } from './targets.js';
export type PluginBundleKind = InstallHost | 'universal';
export interface ResolvedPluginTarget {
    host: InstallHost;
    pluginDir: string;
    installBase: string;
    marketplaceDir?: string;
    marketplacePath?: string;
    marketplaceRelPath?: string;
    instructions?: string;
    skillsLabel?: string;
    nextCommands: string[];
}
export declare function buildClaudePluginManifest(selectedSkills: string[], version: string): {
    name: string;
    version: string;
    description: string;
    author: {
        name: string;
    };
    repository: string;
    license: string;
    keywords: string[];
    skills: string[];
    mcpServers: string;
};
export declare function buildClaudeMarketplaceManifest(sourcePath: string, version: string): {
    $schema: string;
    name: string;
    description: string;
    owner: {
        name: string;
    };
    plugins: {
        name: string;
        source: string;
        description: string;
        version: string;
        category: string;
    }[];
};
export declare function buildCodexCompatManifest(version: string): {
    name: string;
    version: string;
    description: string;
    author: {
        name: string;
    };
    repository: string;
    license: string;
    keywords: string[];
    skills: string;
    mcpServers: string;
    interface: {
        displayName: string;
        shortDescription: string;
        longDescription: string;
        developerName: string;
        category: string;
        capabilities: string[];
        defaultPrompt: string[];
        logo: string;
    };
};
export declare function buildPortablePluginManifest(version: string): {
    $schema: string;
    name: string;
    version: string;
    description: string;
    author: {
        name: string;
    };
    repository: string;
    license: string;
    keywords: string[];
    extensions: {
        'com.openai': {
            interface: {
                displayName: string;
                shortDescription: string;
                longDescription: string;
                developerName: string;
                category: string;
                capabilities: string[];
                defaultPrompt: string[];
                logo: string;
            };
        };
    };
};
export declare function buildAgyPluginManifest(version: string): {
    name: string;
    displayName: string;
    description: string;
    version: string;
    author: string;
    repository: string;
    logo: string;
    suggestedPrompts: string[];
};
export declare function buildCodexMarketplaceEntry(pluginRelPath: string): {
    name: string;
    source: {
        source: string;
        path: string;
    };
    policy: {
        installation: string;
        authentication: string;
    };
    category: string;
};
export declare function stagePluginContents(stageDir: string, kind: PluginBundleKind, selectedSkills: string[], agents: string[]): void;
export declare function hasPluginManifest(dir: string): boolean;
export declare function pluginBundleSha256(kind: PluginBundleKind, selectedSkills: string[], agents: string[]): string;
export declare function resolvePluginTarget(root: string, scope: InstallScope, host: InstallHost): ResolvedPluginTarget;
export declare function exportPlugins(root: string, outDir: string, options?: PluginInstallOptions): {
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
};
export declare function applyPluginTargets(root: string, scope: InstallScope, hostsToInstall: InstallHost[], selectedSkills: string[], options: {
    upgrade?: boolean;
    force?: boolean;
    preserveExistingSkills?: boolean;
}): {
    filePath: string;
    targetResults: {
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
};
export declare function installPlugins(root: string, options?: PluginInstallOptions): Promise<{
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
}>;
export declare function pluginStatus(root: string, options?: {
    scope?: InstallScope;
    host?: string;
}): {
    bundle_version: string;
    summary: {
        up_to_date: number;
        outdated: number;
        locally_modified: number;
        not_installed: number;
    };
    targets: {
        bundle_sha256: string;
        installed_sha256?: string | undefined;
        installed_version?: string | undefined;
        on_disk: boolean;
        manifest_recorded: boolean;
        bundle_version: string;
        local_evolution_reason?: string | undefined;
        status: "up_to_date" | "outdated" | "not_installed" | "locally_modified";
        marketplace_path?: string | undefined;
        host: "codex" | "claude" | "agy";
        plugin_dir: string;
    }[];
    manifest_error?: string | undefined;
    schema_version: string;
    scope: InstallScope;
    manifest_path: string;
    manifest_exists: boolean;
};
