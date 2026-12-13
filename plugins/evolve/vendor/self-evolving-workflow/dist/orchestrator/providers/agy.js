import { InputError } from '../../common.js';
import { isCliAvailable } from '../command-resolver.js';
import { nowIso, } from '../types.js';
import { BaseCliSession } from './base-cli-session.js';
function parseAgyStreamLine(line, ctx) {
    const trimmed = line.trim();
    if (!trimmed)
        return;
    try {
        const parsed = JSON.parse(trimmed);
        if (typeof parsed.session_id === 'string')
            ctx.setExternalSessionId(parsed.session_id);
        const text = typeof parsed.text === 'string'
            ? parsed.text
            : typeof parsed.delta === 'string'
                ? parsed.delta
                : typeof parsed.result === 'string'
                    ? parsed.result
                    : undefined;
        if (text !== undefined) {
            if (parsed.type === 'result' || parsed.type === 'message') {
                ctx.setLastAssistantText(text);
                ctx.emit({
                    type: 'message',
                    sessionId: ctx.sessionId,
                    turnId: ctx.turnId,
                    role: 'assistant',
                    text,
                    timestamp: nowIso(),
                });
            }
            else {
                ctx.emit({
                    type: 'text_delta',
                    sessionId: ctx.sessionId,
                    turnId: ctx.turnId,
                    text,
                    timestamp: nowIso(),
                });
            }
            return;
        }
    }
    catch {
        // 回退到纯文本流事件
    }
    ctx.emit({
        type: 'text_delta',
        sessionId: ctx.sessionId,
        turnId: ctx.turnId,
        text: line + '\n',
        timestamp: nowIso(),
    });
}
export class AgyAgentSession extends BaseCliSession {
    constructor(config) {
        super(config, 'agy');
    }
    prepareTurn(options) {
        const mode = this.effectiveMode(options);
        const model = this.effectiveModel(options);
        if (options.prompt.includes('\0')) {
            throw new InputError('Prompt cannot contain NUL bytes');
        }
        const modelArgs = model ? ['--model', model] : [];
        const jsonEvents = this.config.providerOptions?.jsonEvents === true;
        return {
            executable: 'agy',
            envVar: 'AGY_EXECUTABLE',
            args: [
                '--mode', mode === 'analysis' ? 'plan' : 'accept-edits',
                '--output-format', jsonEvents ? 'stream-json' : 'text',
                ...modelArgs,
                '--print=' + options.prompt,
            ],
            ...(jsonEvents
                ? {
                    onStdoutLine: parseAgyStreamLine,
                    resolveOutput: (stdout, ctx) => ctx.getLastAssistantText() ?? stdout,
                }
                : {}),
        };
    }
}
export class AgyAgentClient {
    id = 'agy';
    displayName = 'Antigravity CLI';
    capabilities = {
        supportsResume: false,
        supportsStreaming: true,
        supportsWriteMode: true,
        supportsInterrupt: true,
    };
    isAvailable() {
        return isCliAvailable('agy', 'AGY_EXECUTABLE');
    }
    async createSession(config) {
        return new AgyAgentSession(config);
    }
    async resumeSession(record, overrides = {}) {
        return new AgyAgentSession({
            provider: this.id,
            cwd: record.cwd,
            effectiveCwd: record.effectiveCwd,
            worktree: record.worktree,
            mode: overrides.mode ?? record.mode,
            model: overrides.model ?? record.model,
            env: overrides.env,
            providerOptions: { ...(record.providerOptions ?? {}), ...(overrides.providerOptions ?? {}) },
            timeoutMs: overrides.timeoutMs,
            persistent: true,
            inheritStderr: overrides.inheritStderr,
            sessionId: record.id,
        });
    }
}
