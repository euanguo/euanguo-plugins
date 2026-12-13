import { InputError } from '../../common.js';
import { isCliAvailable } from '../command-resolver.js';
import {} from '../types.js';
import { BaseCliSession } from './base-cli-session.js';
class CustomCliSession extends BaseCliSession {
    def;
    constructor(config, def) {
        super(config, def.id);
        this.def = def;
    }
    prepareTurn(options) {
        const built = this.def.buildTurn({
            prompt: options.prompt,
            mode: this.effectiveMode(options),
            model: this.effectiveModel(options),
            cwd: this.config.effectiveCwd,
            externalSessionId: this._externalSessionId,
            providerOptions: this.config.providerOptions,
        });
        return {
            executable: this.def.executable,
            envVar: this.def.envVar,
            ...built,
        };
    }
}
export class CustomCliAgentClient {
    def;
    id;
    displayName;
    capabilities;
    constructor(def) {
        this.def = def;
        this.id = def.id;
        this.displayName = def.displayName;
        this.capabilities = {
            supportsResume: def.capabilities?.supportsResume ?? false,
            supportsStreaming: def.capabilities?.supportsStreaming ?? true,
            supportsWriteMode: def.capabilities?.supportsWriteMode ?? true,
            supportsInterrupt: def.capabilities?.supportsInterrupt ?? true,
        };
    }
    isAvailable() {
        return isCliAvailable(this.def.executable, this.def.envVar);
    }
    async createSession(config) {
        return new CustomCliSession(config, this.def);
    }
    async resumeSession(record, overrides = {}) {
        if (!this.capabilities.supportsResume) {
            throw new InputError(`Provider ${this.id} does not support session resume`);
        }
        return new CustomCliSession({
            provider: this.id,
            cwd: record.cwd,
            effectiveCwd: record.effectiveCwd,
            worktree: record.worktree,
            mode: overrides.mode ?? record.mode,
            model: overrides.model ?? record.model,
            env: overrides.env,
            providerOptions: { ...(record.providerOptions ?? {}), ...(overrides.providerOptions ?? {}) },
            resumeExternalSessionId: overrides.resumeExternalSessionId ?? record.externalSessionId,
            timeoutMs: overrides.timeoutMs,
            persistent: true,
            inheritStderr: overrides.inheritStderr,
            sessionId: record.id,
        }, this.def);
    }
}
