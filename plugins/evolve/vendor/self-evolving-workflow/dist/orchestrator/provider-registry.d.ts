import { type CustomCliProviderDefinition } from './providers/custom-cli.js';
import type { AgentClient, AgentSessionConfig, ProviderSummary } from './types.js';
export interface ProviderAliasOptions {
    displayName?: string;
    model?: string;
    mode?: AgentSessionConfig['mode'];
    env?: Record<string, string>;
    providerOptions?: Record<string, unknown>;
}
export declare class ProviderRegistry {
    private readonly entries;
    constructor(options?: {
        registerBuiltins?: boolean;
    });
    register(client: AgentClient): this;
    registerCustomCli(definition: CustomCliProviderDefinition): this;
    registerAlias(aliasId: string, targetId: string, defaults?: ProviderAliasOptions): this;
    unregister(id: string): boolean;
    has(id: string): boolean;
    get(id: string): AgentClient;
    list(): ProviderSummary[];
}
