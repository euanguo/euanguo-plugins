import { InputError } from '../common.js';
import { AgyAgentClient } from './providers/agy.js';
import { ClaudeAgentClient } from './providers/claude.js';
import { CodexAgentClient } from './providers/codex.js';
import { CustomCliAgentClient } from './providers/custom-cli.js';
class DerivedAgentClient {
    base;
    defaults;
    id;
    displayName;
    capabilities;
    constructor(aliasId, base, defaults) {
        this.base = base;
        this.defaults = defaults;
        this.id = aliasId;
        this.displayName = defaults.displayName ?? `${base.displayName} (${aliasId})`;
        this.capabilities = base.capabilities;
    }
    isAvailable() {
        return this.base.isAvailable();
    }
    createSession(config) {
        return this.base.createSession({
            ...config,
            provider: this.base.id,
            model: config.model ?? this.defaults.model,
            mode: config.mode ?? this.defaults.mode ?? 'analysis',
            env: this.defaults.env || config.env ? { ...(this.defaults.env ?? {}), ...(config.env ?? {}) } : undefined,
            providerOptions: this.defaults.providerOptions || config.providerOptions
                ? { ...(this.defaults.providerOptions ?? {}), ...(config.providerOptions ?? {}) }
                : undefined,
        });
    }
    resumeSession(record, overrides = {}) {
        return this.base.resumeSession(record, {
            ...overrides,
            model: overrides.model ?? this.defaults.model,
            env: this.defaults.env || overrides.env ? { ...(this.defaults.env ?? {}), ...(overrides.env ?? {}) } : undefined,
            providerOptions: this.defaults.providerOptions || overrides.providerOptions
                ? { ...(this.defaults.providerOptions ?? {}), ...(overrides.providerOptions ?? {}) }
                : undefined,
        });
    }
}
export class ProviderRegistry {
    entries = new Map();
    constructor(options = {}) {
        if (options.registerBuiltins !== false) {
            this.register(new CodexAgentClient());
            this.register(new AgyAgentClient());
            this.register(new ClaudeAgentClient());
        }
    }
    register(client) {
        this.entries.set(client.id, { client });
        return this;
    }
    registerCustomCli(definition) {
        return this.register(new CustomCliAgentClient(definition));
    }
    registerAlias(aliasId, targetId, defaults = {}) {
        const base = this.get(targetId);
        this.entries.set(aliasId, {
            client: new DerivedAgentClient(aliasId, base, defaults),
            derivedFrom: targetId,
        });
        return this;
    }
    unregister(id) {
        return this.entries.delete(id);
    }
    has(id) {
        return this.entries.has(id);
    }
    get(id) {
        const entry = this.entries.get(id);
        if (!entry) {
            const supported = [...this.entries.keys()].join(', ');
            throw new InputError(`executor must be one of: ${supported}`);
        }
        return entry.client;
    }
    list() {
        return [...this.entries.values()].map(({ client, derivedFrom }) => ({
            id: client.id,
            displayName: client.displayName,
            available: client.isAvailable(),
            capabilities: client.capabilities,
            ...(derivedFrom ? { derivedFrom } : {}),
        }));
    }
}
