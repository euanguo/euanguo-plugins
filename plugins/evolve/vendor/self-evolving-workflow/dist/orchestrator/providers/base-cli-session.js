import { randomUUID } from 'node:crypto';
import { InputError, requireText } from '../../common.js';
import { resolveCliCommand, spawnStreamingCommand } from '../command-resolver.js';
import { nowIso, } from '../types.js';
export function validateExternalSessionId(id) {
    const trimmed = id.trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(trimmed)) {
        throw new InputError(`Invalid external CLI session ID: ${id}`);
    }
    return trimmed;
}
export function validateCliModelName(model) {
    const trimmed = model.trim();
    if (!trimmed || trimmed.startsWith('-') || /[\s\0]/.test(trimmed)) {
        throw new InputError(`Invalid model identifier: ${model}`);
    }
    return trimmed;
}
export class BaseCliSession {
    id;
    provider;
    _externalSessionId;
    config;
    listeners = new Set();
    activeAbort;
    closed = false;
    constructor(config, provider) {
        this.id = config.sessionId;
        this.provider = provider;
        this.config = config;
        this._externalSessionId = config.resumeExternalSessionId
            ? validateExternalSessionId(config.resumeExternalSessionId)
            : undefined;
    }
    get externalSessionId() {
        return this._externalSessionId;
    }
    onEvent(listener) {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }
    emit(event, perTurn, collector) {
        if (collector)
            collector.push(event);
        if (perTurn)
            perTurn(event);
        for (const listener of this.listeners) {
            listener(event);
        }
    }
    effectiveMode(options) {
        return options.mode ?? this.config.mode;
    }
    effectiveModel(options) {
        const raw = options.model ?? this.config.model;
        return raw === undefined ? undefined : validateCliModelName(raw);
    }
    async startTurn(options) {
        if (this.closed)
            throw new InputError(`Agent session is closed: ${this.id}`);
        if (this.activeAbort)
            throw new InputError(`Agent session already has an active turn: ${this.id}`);
        const prompt = requireText(options.prompt, 'prompt');
        const turnId = randomUUID();
        const events = [];
        const controller = new AbortController();
        this.activeAbort = controller;
        let lastAssistantText;
        const ctx = {
            sessionId: this.id,
            turnId,
            emit: event => this.emit(event, options.onEvent, events),
            setExternalSessionId: id => {
                if (!id)
                    return;
                this._externalSessionId = validateExternalSessionId(id);
            },
            setLastAssistantText: text => {
                lastAssistantText = text;
            },
            getLastAssistantText: () => lastAssistantText,
        };
        this.emit({
            type: 'turn_started',
            sessionId: this.id,
            turnId,
            prompt,
            timestamp: nowIso(),
        }, options.onEvent, events);
        let prepared;
        try {
            const current = this.prepareTurn({ ...options, prompt });
            prepared = current;
            const resolved = resolveCliCommand(current.executable, current.args, {
                envVar: current.envVar,
                env: this.config.env ? { ...process.env, ...this.config.env } : process.env,
            });
            const execResult = await spawnStreamingCommand(resolved, {
                cwd: this.config.effectiveCwd,
                stdin: current.stdin,
                env: this.config.env,
                signal: controller.signal,
                timeoutMs: options.timeoutMs ?? this.config.timeoutMs,
                inheritStderr: this.config.inheritStderr,
                onStdoutLine: current.onStdoutLine
                    ? line => current.onStdoutLine(line, ctx)
                    : line => {
                        if (line) {
                            this.emit({
                                type: 'text_delta',
                                sessionId: this.id,
                                turnId,
                                text: line + '\n',
                                timestamp: nowIso(),
                            }, options.onEvent, events);
                        }
                    },
            });
            const output = current.resolveOutput
                ? current.resolveOutput(execResult.stdout, ctx)
                : (lastAssistantText ?? execResult.stdout);
            const status = execResult.interrupted
                ? 'interrupted'
                : execResult.timedOut || execResult.exitCode !== 0
                    ? 'failed'
                    : 'completed';
            const error = execResult.interrupted
                ? 'Turn interrupted'
                : execResult.timedOut
                    ? 'Turn timed out'
                    : execResult.exitCode !== 0
                        ? `${this.provider} exited with status ${execResult.exitCode}`
                        : undefined;
            if (output && !events.some(event => event.type === 'message')) {
                this.emit({
                    type: 'message',
                    sessionId: this.id,
                    turnId,
                    role: 'assistant',
                    text: output,
                    timestamp: nowIso(),
                }, options.onEvent, events);
            }
            this.emit({
                type: 'turn_completed',
                sessionId: this.id,
                turnId,
                output,
                status,
                ...(error ? { error } : {}),
                exitCode: execResult.exitCode,
                timestamp: nowIso(),
            }, options.onEvent, events);
            return {
                sessionId: this.id,
                turnId,
                provider: this.provider,
                output,
                events,
                exitCode: execResult.exitCode,
                status,
                externalSessionId: this._externalSessionId,
                worktree: this.config.worktree,
                ...(execResult.stderr ? { stderr: execResult.stderr } : {}),
            };
        }
        catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.emit({
                type: 'turn_completed',
                sessionId: this.id,
                turnId,
                output: '',
                status: controller.signal.aborted ? 'interrupted' : 'failed',
                error: message,
                exitCode: null,
                timestamp: nowIso(),
            }, options.onEvent, events);
            throw error;
        }
        finally {
            this.activeAbort = undefined;
            if (prepared?.cleanup)
                prepared.cleanup();
        }
    }
    async interrupt(_reason) {
        if (this.activeAbort && !this.activeAbort.signal.aborted) {
            this.activeAbort.abort();
        }
    }
    async close() {
        if (this.closed)
            return;
        await this.interrupt('session_closed');
        this.closed = true;
        this.emit({
            type: 'session_closed',
            sessionId: this.id,
            timestamp: nowIso(),
        });
    }
}
