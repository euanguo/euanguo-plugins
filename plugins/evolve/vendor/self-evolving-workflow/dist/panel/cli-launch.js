import { spawn } from 'node:child_process';
import { InputError } from '../common.js';
import { createPanelServer, PANEL_API_VERSION, PANEL_TOKEN_ENV, } from './http-server.js';
function parsePortOption(raw) {
    if (raw === undefined || raw === false || raw === '')
        return 0;
    const text = String(raw).trim();
    if (!/^\d+$/.test(text)) {
        throw new InputError(`--port must be an integer between 0 and 65535 (received: ${text})`);
    }
    const port = Number(text);
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
        throw new InputError(`--port must be between 0 and 65535 (received: ${port})`);
    }
    return port;
}
function openExternalUrl(url) {
    try {
        if (process.platform === 'win32') {
            const child = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], {
                detached: true,
                stdio: 'ignore',
            });
            child.unref();
            return;
        }
        const opener = process.platform === 'darwin' ? 'open' : 'xdg-open';
        const child = spawn(opener, [url], {
            detached: true,
            stdio: 'ignore',
        });
        child.unref();
    }
    catch {
        // 无法拉起默认浏览器时仅在终端输出 URL，不中断服务启动
    }
}
export async function launchPanelCli(root, globalRoot, values, print) {
    const host = typeof values.host === 'string' && values.host.trim() ? values.host.trim() : '127.0.0.1';
    const port = parsePortOption(values.port);
    const envToken = process.env[PANEL_TOKEN_ENV];
    const handle = createPanelServer(root, {
        host,
        port,
        globalRoot,
        ...(envToken !== undefined && envToken !== '' ? { token: envToken } : {}),
    });
    const info = await handle.start();
    const summary = {
        schema_version: 'evolve-panel-server/1.0',
        apiVersion: PANEL_API_VERSION,
        status: 'listening',
        url: info.url,
        host: info.host,
        port: info.port,
        root: handle.services.manager.getRoot(),
    };
    if (print && values.format === 'json') {
        print(summary);
    }
    else {
        process.stdout.write(`Evolve Studio listening on ${info.url} (workspace: ${summary.root})\nPress Ctrl+C to stop.\n`);
    }
    if (values.open === true) {
        openExternalUrl(info.url);
    }
    await new Promise(resolveWait => {
        let stopping = false;
        const shutdown = async () => {
            if (stopping)
                return;
            stopping = true;
            process.off('SIGINT', onSigint);
            process.off('SIGTERM', onSigterm);
            await handle.close().catch(() => undefined);
            resolveWait();
        };
        const onSigint = () => void shutdown();
        const onSigterm = () => void shutdown();
        process.once('SIGINT', onSigint);
        process.once('SIGTERM', onSigterm);
        handle.server.once('close', () => {
            if (!stopping) {
                process.off('SIGINT', onSigint);
                process.off('SIGTERM', onSigterm);
                resolveWait();
            }
        });
    });
}
