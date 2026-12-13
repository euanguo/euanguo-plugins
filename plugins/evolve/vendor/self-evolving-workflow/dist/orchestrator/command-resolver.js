import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { InputError } from '../common.js';
const DEFAULT_MAX_BUFFER = 8 * 1024 * 1024;
export function findCommandInPath(name, envPath = process.env.PATH ?? '') {
    if (isAbsolute(name) || name.includes('/') || name.includes('\\')) {
        return existsSync(name) ? name : undefined;
    }
    const dirs = envPath.split(delimiter).filter(Boolean);
    const extensions = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
    for (const dir of dirs) {
        for (const ext of extensions) {
            const candidate = join(dir, name.endsWith(ext) ? name : name + ext);
            if (existsSync(candidate))
                return candidate;
        }
    }
    return undefined;
}
export function resolveExecutablePath(name, envVar, env = process.env) {
    const override = envVar ? env[envVar] : undefined;
    if (override && override.trim())
        return override.trim();
    const found = findCommandInPath(name, env.PATH ?? '');
    if (found)
        return found;
    return process.platform === 'win32' && !/\.[a-z0-9]+$/i.test(name) ? `${name}.exe` : name;
}
export function isCliAvailable(name, envVar, env = process.env) {
    const override = envVar ? env[envVar] : undefined;
    if (override && override.trim()) {
        return Boolean(findCommandInPath(override.trim(), env.PATH ?? ''));
    }
    return Boolean(findCommandInPath(name, env.PATH ?? ''));
}
function quoteCmdExeValue(value, label) {
    // cmd.exe 不会把 \" 视作转义；遇到换行、空字节、引号或百分号/感叹号变量扩展字符时直接拒绝。
    if (/[\r\n\0"%!]/.test(value)) {
        throw new InputError(`Unsafe character in ${label} for Windows batch execution`);
    }
    return `"${value}"`;
}
export function resolveCliCommand(executable, childArgs, options) {
    const raw = resolveExecutablePath(executable, options?.envVar, options?.env);
    if (/\.[cm]?js$/i.test(raw)) {
        return { command: process.execPath, args: [resolve(raw), ...childArgs], shell: false, rawExecutable: raw };
    }
    if (process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(raw)) {
        if (existsSync(raw)) {
            const shim = readFileSync(raw, 'utf8');
            const match = /%(?:~?dp0|dp0%)[\\/]([^"\r\n]+\.[cm]?js)/i.exec(shim);
            if (match) {
                const script = resolve(dirname(raw), match[1]);
                if (existsSync(script)) {
                    return { command: process.execPath, args: [script, ...childArgs], shell: false, rawExecutable: raw };
                }
            }
        }
        return {
            command: quoteCmdExeValue(raw, 'batch executable'),
            args: childArgs.map(arg => quoteCmdExeValue(arg, 'command argument')),
            shell: true,
            rawExecutable: raw,
        };
    }
    return { command: raw, args: childArgs, shell: false, rawExecutable: raw };
}
function terminateChildProcess(pid, child) {
    if (!pid) {
        child.kill('SIGTERM');
        return;
    }
    if (process.platform === 'win32') {
        // Windows 下若子进程通过 cmd/shim 启动，使用 taskkill /T 确保整棵子进程树退出。
        const killer = spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], {
            windowsHide: true,
            stdio: 'ignore',
        });
        if (killer.status !== 0) {
            try {
                child.kill();
            }
            catch {
                // 进程可能已先一步退出
            }
        }
        return;
    }
    try {
        child.kill('SIGTERM');
    }
    catch {
        // 忽略已退出进程
    }
}
export function spawnStreamingCommand(resolved, options) {
    const maxBuffer = options.maxBufferBytes ?? DEFAULT_MAX_BUFFER;
    return new Promise((resolvePromise, rejectPromise) => {
        const child = spawn(resolved.command, resolved.args, {
            cwd: options.cwd,
            env: options.env ? { ...process.env, ...options.env } : process.env,
            shell: resolved.shell,
            windowsHide: true,
            stdio: ['pipe', 'pipe', 'pipe'],
        });
        let stdout = '';
        let stderr = '';
        let stdoutBytes = 0;
        let stderrBytes = 0;
        let stdoutPartial = '';
        let stderrPartial = '';
        const stdoutDecoder = new StringDecoder('utf8');
        const stderrDecoder = new StringDecoder('utf8');
        let interrupted = false;
        let timedOut = false;
        let overflowed = false;
        let settled = false;
        let forceKillTimer;
        let timeoutTimer;
        const cleanup = () => {
            if (timeoutTimer)
                clearTimeout(timeoutTimer);
            if (forceKillTimer)
                clearTimeout(forceKillTimer);
            if (options.signal)
                options.signal.removeEventListener('abort', onAbort);
        };
        const stopProcess = () => {
            terminateChildProcess(child.pid, child);
            if (process.platform !== 'win32') {
                forceKillTimer = setTimeout(() => {
                    try {
                        child.kill('SIGKILL');
                    }
                    catch {
                        // 忽略已退出进程
                    }
                }, 1500);
                forceKillTimer.unref();
            }
        };
        const onAbort = () => {
            interrupted = true;
            stopProcess();
        };
        if (options.signal) {
            if (options.signal.aborted) {
                interrupted = true;
                stopProcess();
            }
            else {
                options.signal.addEventListener('abort', onAbort, { once: true });
            }
        }
        if (options.timeoutMs && options.timeoutMs > 0) {
            timeoutTimer = setTimeout(() => {
                timedOut = true;
                stopProcess();
            }, options.timeoutMs);
            timeoutTimer.unref();
        }
        const flushLines = (chunkText, partial, emit) => {
            const combined = partial + chunkText;
            const lines = combined.split(/\r?\n/);
            const remainder = lines.pop() ?? '';
            if (emit) {
                for (const line of lines)
                    emit(line);
            }
            return remainder;
        };
        child.stdout.on('data', (chunk) => {
            if (overflowed || settled)
                return;
            const chunkBytes = typeof chunk === 'string' ? Buffer.byteLength(chunk, 'utf8') : chunk.length;
            if (stdoutBytes + chunkBytes > maxBuffer) {
                overflowed = true;
                cleanup();
                stopProcess();
                settled = true;
                rejectPromise(new Error(`Process stdout exceeded ${maxBuffer} bytes`));
                return;
            }
            stdoutBytes += chunkBytes;
            const text = typeof chunk === 'string' ? chunk : stdoutDecoder.write(chunk);
            stdout += text;
            stdoutPartial = flushLines(text, stdoutPartial, options.onStdoutLine);
        });
        child.stderr.on('data', (chunk) => {
            const chunkBytes = typeof chunk === 'string' ? Buffer.byteLength(chunk, 'utf8') : chunk.length;
            const text = typeof chunk === 'string' ? chunk : stderrDecoder.write(chunk);
            if (options.inheritStderr)
                process.stderr.write(text);
            if (stderrBytes + chunkBytes <= maxBuffer) {
                stderrBytes += chunkBytes;
                stderr += text;
            }
            stderrPartial = flushLines(text, stderrPartial, options.onStderrLine);
        });
        child.on('error', error => {
            cleanup();
            if (!settled) {
                settled = true;
                rejectPromise(error);
            }
        });
        child.on('close', (exitCode, signal) => {
            cleanup();
            const tailOut = stdoutDecoder.end();
            if (tailOut && !overflowed) {
                stdout += tailOut;
                stdoutPartial = flushLines(tailOut, stdoutPartial, options.onStdoutLine);
            }
            const tailErr = stderrDecoder.end();
            if (tailErr) {
                if (options.inheritStderr)
                    process.stderr.write(tailErr);
                stderrPartial = flushLines(tailErr, stderrPartial, options.onStderrLine);
            }
            if (stdoutPartial && options.onStdoutLine)
                options.onStdoutLine(stdoutPartial);
            if (stderrPartial && options.onStderrLine)
                options.onStderrLine(stderrPartial);
            if (!settled) {
                settled = true;
                resolvePromise({ stdout, stderr, exitCode, signal, interrupted, timedOut });
            }
        });
        // 子进程在写入 stdin 完成前提前退出时吞掉 EPIPE，避免未捕获异常使宿主崩溃。
        child.stdin.on('error', () => undefined);
        if (options.stdin !== undefined) {
            child.stdin.write(options.stdin);
        }
        child.stdin.end();
    });
}
