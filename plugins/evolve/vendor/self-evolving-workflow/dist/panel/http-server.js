import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { InputError, NotFoundError } from '../common.js';
import { createPanelApiDispatcher, PANEL_API_CAPABILITIES, PANEL_API_VERSION, } from './api-router.js';
import { createPanelServices } from './index.js';
export { PANEL_API_CAPABILITIES, PANEL_API_VERSION };
export const PANEL_TOKEN_ENV = 'EVOLVE_PANEL_TOKEN';
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const PANEL_CSP = [
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    "connect-src 'self'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "frame-ancestors 'none'",
].join('; ');
function isLoopbackHostHeader(value) {
    if (!value)
        return true;
    return /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i.test(value.trim());
}
function isAllowedOrigin(origin) {
    try {
        const parsed = new URL(origin);
        return (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
            (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]' || parsed.hostname === '::1');
    }
    catch {
        return false;
    }
}
export function assertLoopbackBindHost(host) {
    const normalized = (host ?? '127.0.0.1').trim();
    if (!normalized || !/^(?:127\.0\.0\.1|localhost|::1|\[::1\])$/i.test(normalized)) {
        throw new InputError(`Panel server only binds to loopback hosts (received: ${host})`);
    }
    return normalized === '[::1]' ? '::1' : normalized;
}
const PANEL_TOKEN_RE = /^[A-Za-z0-9._~-]{32,256}$/;
export function validatePanelToken(raw) {
    if (typeof raw !== 'string' || !PANEL_TOKEN_RE.test(raw)) {
        throw new InputError('Panel token must be 32-256 URL-safe ASCII characters (A-Za-z0-9._~-)');
    }
    return raw;
}
function tokensEqual(expected, candidate) {
    if (!candidate)
        return false;
    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(candidate, 'utf8');
    return a.length === b.length && timingSafeEqual(a, b);
}
function json(res, status, body, extraHeaders) {
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        ...extraHeaders,
    });
    res.end(JSON.stringify(body));
}
function safeHtmlAttribute(value) {
    return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function resolveDefaultHtmlPath() {
    const envPath = process.env.EVOLVE_APP_HTML?.trim();
    if (envPath && existsSync(envPath))
        return envPath;
    const candidates = [
        fileURLToPath(new URL('../app-panel.html', import.meta.url)),
        fileURLToPath(new URL('../../dist/app-panel.html', import.meta.url)),
    ];
    return candidates.find(candidate => existsSync(candidate));
}
function loadPanelHtml(options, token) {
    let html = options.html;
    if (!html) {
        const targetPath = options.htmlPath ?? resolveDefaultHtmlPath();
        if (!targetPath || !existsSync(targetPath)) {
            throw new NotFoundError('Compiled Evolve Studio bundle (dist/app-panel.html) not found. Run `npm run build` first.');
        }
        html = readFileSync(targetPath, 'utf8');
    }
    const metaTag = `<meta name="evolve-token" content="${safeHtmlAttribute(token)}">\n<meta name="evolve-api-base" content="/api/v1">`;
    if (html.includes('</head>')) {
        return html.replace('</head>', `${metaTag}\n</head>`);
    }
    return `${metaTag}\n${html}`;
}
async function readJsonBody(req) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += buf.length;
        if (size > MAX_BODY_BYTES) {
            throw new InputError('Request body exceeds 2 MiB limit');
        }
        chunks.push(buf);
    }
    const text = Buffer.concat(chunks).toString('utf8').trim();
    if (!text)
        return {};
    let parsed;
    try {
        parsed = JSON.parse(text);
    }
    catch {
        throw new InputError('Invalid JSON request body');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new InputError('JSON body must be an object');
    }
    return parsed;
}
function qStr(url, key) {
    const value = url.searchParams.get(key);
    return value !== null && value !== '' ? value : undefined;
}
export function createPanelServer(root, options = {}) {
    const bindHost = assertLoopbackBindHost(options.host);
    const requestedPort = options.port ?? 0;
    if (!Number.isInteger(requestedPort) || requestedPort < 0 || requestedPort > 65535) {
        throw new InputError(`Invalid port: ${requestedPort}`);
    }
    const token = options.token !== undefined
        ? validatePanelToken(options.token)
        : randomBytes(24).toString('hex');
    const ownsServices = !options.services;
    const services = options.services ?? createPanelServices(root, options);
    const dispatcher = createPanelApiDispatcher(services);
    const sseClients = new Map();
    let activeUrl = `http://${bindHost === '::1' ? '[::1]' : bindHost}:${requestedPort}`;
    let activePort = requestedPort;
    const broadcastEvent = (eventName, data) => {
        const payload = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
        for (const [client, timer] of [...sseClients.entries()]) {
            try {
                client.write(payload);
            }
            catch {
                clearInterval(timer);
                sseClients.delete(client);
            }
        }
    };
    const unsubscribeAgent = services.manager.getAgentManager().onEvent(event => {
        broadcastEvent('agent', event);
    });
    const unsubscribeStudio = services.studio.onEvent((eventName, data) => {
        broadcastEvent(eventName, data);
    });
    const server = createServer(async (req, res) => {
        try {
            if (!isLoopbackHostHeader(req.headers.host)) {
                return json(res, 403, { error: 'Non-loopback Host header rejected' });
            }
            const fetchSite = req.headers['sec-fetch-site'];
            if (typeof fetchSite === 'string' && !['same-origin', 'same-site', 'none'].includes(fetchSite)) {
                return json(res, 403, { error: 'Cross-site request rejected' });
            }
            const origin = req.headers.origin;
            if (origin && !isAllowedOrigin(origin)) {
                return json(res, 403, { error: 'Cross-origin request rejected' });
            }
            const url = new URL(req.url ?? '/', 'http://127.0.0.1');
            if (req.method === 'GET' && url.pathname === '/favicon.ico') {
                res.writeHead(204, { 'Cache-Control': 'public, max-age=3600' });
                res.end();
                return;
            }
            if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
                const html = loadPanelHtml(options, token);
                res.writeHead(200, {
                    'Content-Type': 'text/html; charset=utf-8',
                    'Cache-Control': 'no-store',
                    'Content-Security-Policy': PANEL_CSP,
                    'X-Content-Type-Options': 'nosniff',
                });
                res.end(html);
                return;
            }
            if (!url.pathname.startsWith('/api/v1/')) {
                return json(res, 404, { error: 'Not found' });
            }
            const headerToken = typeof req.headers['x-evolve-token'] === 'string' ? req.headers['x-evolve-token'] : undefined;
            const sseToken = url.pathname === '/api/v1/events' ? qStr(url, 'token') : undefined;
            if (!tokensEqual(token, headerToken ?? sseToken)) {
                return json(res, 401, { error: 'Missing or invalid X-Evolve-Token' });
            }
            if (req.method === 'GET' && url.pathname === '/api/v1/events') {
                res.writeHead(200, {
                    'Content-Type': 'text/event-stream; charset=utf-8',
                    'Cache-Control': 'no-cache, no-transform',
                    'Connection': 'keep-alive',
                });
                res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, workspace: services.manager.getRoot() })}\n\n`);
                const timer = setInterval(() => {
                    try {
                        res.write(': keepalive\n\n');
                    }
                    catch {
                        clearInterval(timer);
                        sseClients.delete(res);
                    }
                }, 25_000);
                sseClients.set(res, timer);
                req.on('close', () => {
                    clearInterval(timer);
                    sseClients.delete(res);
                });
                return;
            }
            if (req.method !== 'GET' && req.method !== 'POST') {
                return json(res, 405, { error: 'Method not allowed' });
            }
            const body = req.method === 'POST' ? await readJsonBody(req) : undefined;
            const result = await dispatcher.dispatch({
                method: req.method,
                path: url.pathname,
                query: url,
                body,
            });
            if (result.status === 200 && result.mutated) {
                broadcastEvent('mutation', { path: url.pathname, workspace: services.manager.getRoot() });
            }
            return json(res, result.status, result.data);
        }
        catch (error) {
            if (error instanceof InputError) {
                return json(res, 400, { error: error.message });
            }
            if (error instanceof NotFoundError) {
                return json(res, 404, { error: error.message });
            }
            return json(res, 500, { error: error instanceof Error ? error.message : String(error) });
        }
    });
    const handle = {
        server,
        token,
        host: bindHost,
        get port() {
            return activePort;
        },
        get url() {
            return activeUrl;
        },
        services,
        start: () => new Promise((resolveStart, rejectStart) => {
            const onError = (error) => {
                server.off('error', onError);
                rejectStart(error);
            };
            server.once('error', onError);
            server.listen(requestedPort, bindHost, () => {
                server.off('error', onError);
                const addr = server.address();
                activePort = typeof addr === 'object' && addr ? addr.port : requestedPort;
                const hostLabel = bindHost === '::1' ? '[::1]' : bindHost;
                activeUrl = `http://${hostLabel}:${activePort}`;
                resolveStart({ url: activeUrl, host: bindHost, port: activePort, token });
            });
        }),
        close: async () => {
            unsubscribeAgent();
            unsubscribeStudio();
            for (const [client, timer] of sseClients.entries()) {
                clearInterval(timer);
                try {
                    client.destroy();
                }
                catch {
                    // ignore
                }
            }
            sseClients.clear();
            if (ownsServices) {
                await services.close();
            }
            if (server.listening) {
                server.closeAllConnections?.();
                await new Promise(resolveClose => server.close(() => resolveClose()));
            }
        },
    };
    return handle;
}
