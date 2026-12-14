declare const hosts: {
    readonly codex: {
        readonly label: "Codex";
        readonly file: readonly [".codex", "hooks.json"];
    };
    readonly claude: {
        readonly label: "Claude Code";
        readonly file: readonly [".claude", "settings.local.json"];
    };
    readonly agy: {
        readonly label: "Antigravity CLI";
        readonly file: readonly [".agents", "hooks.json"];
    };
};
export type MemoryHost = keyof typeof hosts;
export type MemoryConfigScope = 'project' | 'user';
export type MemoryHookAction = 'host-hook' | 'session-start-hook';
export declare const memoryHosts: MemoryHost[];
export interface StableHookPathDeps {
    existsSync?: (path: string) => boolean;
    realpathSync?: (path: string) => string;
    env?: NodeJS.ProcessEnv;
}
/**
 * Collapse symlink-expanded realpaths (mise/pnpm virtual stores and version-manager
 * versioned directories) back to their stable alias path (e.g. `latest`, `current`,
 * `opt/<pkg>`, `aliases/default`), verified via `realpathSync` so pinned non-default
 * versions are never silently redirected.
 */
export declare function resolveStableHookPath(targetPath: string, deps?: StableHookPathDeps): string;
export declare function installCodexMemoryHook(root: string): {
    path: string;
    changed: boolean;
};
/** Read-only, credential-free inspection of effective host hook configuration. */
export declare function inspectMemoryHooks(root: string): {
    host: "codex" | "claude" | "agy";
    scopes: ({
        scope: "project" | "user";
        path: string;
        exists: boolean;
        stop: {
            count: number;
            current: number;
        };
        session_start: {
            count: number;
            current: number;
        };
        error?: undefined;
    } | {
        scope: "project" | "user";
        path: string;
        exists: boolean;
        stop: {
            count: number;
            current: number;
        };
        session_start: {
            count: number;
            current: number;
        };
        error: string;
    })[];
    stop_count: number;
    session_start_count: number;
    configuration_current: boolean;
    duplicate_hooks: boolean;
}[];
/** 读取解析当前生效的用户 API 模型配置（环境变量 > 项目 config.json > 全局 ~/.evolve/config.json）。 */
export declare function memoryModelSettings(root: string): {
    extraBody: {
        [x: string]: unknown;
    } | undefined;
    batchCompare?: boolean | undefined;
    baseUrl: string | undefined;
    model: string | undefined;
    apiKey: string | undefined;
    reasoningEffort: string | undefined;
    temperature: number | undefined;
    maxTokens: number | undefined;
    topP: number | undefined;
    timeoutMs: number | undefined;
};
/** 读取指定导出适配器的合并配置（项目 .evolve/config.json 覆盖全局 ~/.evolve/config.json）。 */
export declare function readExporterSettings(root: string, adapterName: string): Record<string, unknown>;
export declare function parseMemoryHosts(value: string, allowNone?: boolean): MemoryHost[];
interface ConfigIo {
    input: NodeJS.ReadableStream;
    output: NodeJS.WritableStream;
}
export interface ConfigOptions {
    scope?: MemoryConfigScope;
    host?: string;
    baseUrl?: string;
    model?: string;
    reasoningEffort?: string;
    temperature?: number;
    maxTokens?: number;
    topP?: number;
    timeoutMs?: number;
    batchCompare?: boolean;
    clearModel?: boolean;
    yes?: boolean;
    io?: ConfigIo;
}
/** 交互式或非交互式配置宿主 Hook 与用户外部 API 参数（不提供命令行明文 --api-key 传参）。 */
export declare function configureMemory(root: string, options: ConfigOptions): Promise<{
    status: string;
} | {
    codex?: string | undefined;
    batch_compare?: boolean | undefined;
    timeout_ms?: number | undefined;
    top_p?: number | undefined;
    max_tokens?: number | undefined;
    temperature?: number | undefined;
    reasoning_effort?: string | undefined;
    status: string;
    scope: MemoryConfigScope;
    settings_path: string;
    hosts: {
        host: "codex" | "claude" | "agy";
        configured: boolean;
        path: string;
    }[];
    model_configured: boolean;
    api_key_configured: boolean;
}>;
export {};
