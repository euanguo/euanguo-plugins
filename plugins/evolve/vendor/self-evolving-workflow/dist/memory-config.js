import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { EVOLVE_DIR, InputError, LEGACY_AGENT_MEMORY_DIR, RM_RETRY_OPTIONS, renameWithRetry, resolveEvolveStorage, stripBom, } from './common.js';
const hosts = {
    codex: { label: 'Codex', file: ['.codex', 'hooks.json'] },
    claude: { label: 'Claude Code', file: ['.claude', 'settings.local.json'] },
    agy: { label: 'Antigravity CLI', file: ['.agents', 'hooks.json'] },
};
export const memoryHosts = Object.keys(hosts);
const agyHookName = 'evolve-agent-memory';
const codexStatus = 'Extracting Agent Memory from Codex';
const codexStartStatus = 'Loading Agent Memory reminders for Codex';
function object(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
}
function readJson(path) {
    const previous = existsSync(path) ? readFileSync(path, 'utf8') : undefined;
    if (previous === undefined)
        return { path, content: {} };
    let content;
    try {
        content = object(JSON.parse(stripBom(previous)));
    }
    catch {
        throw new InputError(`Invalid JSON in ${path}`);
    }
    if (!content)
        throw new InputError(`Expected a JSON object in ${path}`);
    return { path, previous, content };
}
function replaceJson({ path, previous, content }) {
    const result = JSON.stringify(content, null, 2) + '\n';
    const hasSecret = typeof content.apiKey === 'string' && content.apiKey.trim().length > 0;
    mkdirSync(dirname(path), { recursive: true });
    const temporary = join(dirname(path), `.${randomUUID()}.tmp`);
    try {
        writeFileSync(temporary, result, { encoding: 'utf8', flag: 'wx', ...(hasSecret ? { mode: 0o600 } : {}) });
        if ((existsSync(path) ? readFileSync(path, 'utf8') : undefined) !== previous) {
            throw new InputError(`Configuration changed while saving ${path}`);
        }
        renameWithRetry(temporary, path);
        if (hasSecret && process.platform !== 'win32') {
            chmodSync(path, 0o600);
        }
    }
    finally {
        rmSync(temporary, { force: true, ...RM_RETRY_OPTIONS });
    }
}
function quoteCommand(args) {
    if (process.platform === 'win32') {
        return '& ' + args.map(arg => `'${arg.replaceAll("'", "''")}'`).join(' ');
    }
    return args.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(' ');
}
const agyWindowsHook = ' memory host-hook --host agy';
function hookPath(root, host, scope) {
    if (scope === 'project')
        return join(root, ...hosts[host].file);
    if (host === 'codex')
        return join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'hooks.json');
    if (host === 'claude')
        return join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'settings.json');
    return join(homedir(), '.gemini', 'config', 'hooks.json');
}
function agyWindowsCommand(entry, root, action, scope) {
    // Antigravity 在 Windows 按空白拆词且不做引号反转义，命令必须保持无引号、无未编码空白。
    const rootFlag = scope === 'user' ? '--root auto' : `--root-b64 ${Buffer.from(root).toString('base64url')}`;
    const background = action === 'host-hook' ? ' --background' : '';
    if (!/\s/.test(entry)) {
        return `node ${entry} kb ${action} --host agy ${rootFlag}${background}`;
    }
    const urlB64 = Buffer.from(pathToFileURL(entry).href).toString('base64url');
    return `node --input-type=module -e process.argv.splice(1,0,0),import(Buffer.from('${urlB64}','base64url').toString()) kb ${action} --host agy ${rootFlag}${background}`;
}
function sameResolvedPath(candidate, targetReal, exists, realpath, caseInsensitive) {
    if (!exists(candidate))
        return false;
    try {
        const resolved = realpath(candidate);
        return caseInsensitive
            ? resolved.toLowerCase() === targetReal.toLowerCase()
            : resolved === targetReal;
    }
    catch {
        return false;
    }
}
/**
 * Collapse symlink-expanded realpaths (mise/pnpm virtual stores and version-manager
 * versioned directories) back to their stable alias path (e.g. `latest`, `current`,
 * `opt/<pkg>`, `aliases/default`), verified via `realpathSync` so pinned non-default
 * versions are never silently redirected.
 */
export function resolveStableHookPath(targetPath, deps = {}) {
    const exists = deps.existsSync ?? existsSync;
    const realpath = deps.realpathSync ?? realpathSync;
    const env = deps.env ?? process.env;
    const sep = targetPath.includes('\\') && !targetPath.includes('/') ? '\\' : '/';
    const caseInsensitive = process.platform === 'win32' || /^[A-Za-z]:[\\/]/.test(targetPath);
    let targetReal;
    try {
        targetReal = realpath(targetPath);
    }
    catch {
        return targetPath;
    }
    let current = targetPath;
    const tryFold = (candidate) => {
        if (!candidate || candidate === current)
            return false;
        if (!sameResolvedPath(candidate, targetReal, exists, realpath, caseInsensitive))
            return false;
        current = candidate;
        return true;
    };
    // Layer 1: Virtual store unwrapping (.pnpm / .mise nested store -> outer node_modules/<pkg>/...)
    const storeMatch = current.match(/^(.+?[\\/])(?:node_modules[\\/])?\.(?:pnpm|mise)[\\/][^\\/]+[\\/]node_modules[\\/](.+)$/);
    if (storeMatch) {
        tryFold(`${storeMatch[1]}node_modules${sep}${storeMatch[2]}`);
    }
    // Layer 2: Version-manager stable alias directories
    // 2a. mise: .../installs/<tool>/<version>/... -> .../installs/<tool>/latest/...
    const miseMatch = current.match(/^(.+?[\\/]installs[\\/][^\\/]+)[\\/]([^\\/]+)([\\/].+)$/);
    if (miseMatch && miseMatch[2].toLowerCase() !== 'latest') {
        if (tryFold(`${miseMatch[1]}${sep}latest${miseMatch[3]}`))
            return current;
    }
    // 2b. Scoop (Windows): .../scoop/apps/<app>/<version>/... -> .../scoop/apps/<app>/current/...
    const scoopMatch = current.match(/^(.+?[\\/]scoop[\\/]apps[\\/][^\\/]+)[\\/]([^\\/]+)([\\/].+)$/i);
    if (scoopMatch && scoopMatch[2].toLowerCase() !== 'current') {
        if (tryFold(`${scoopMatch[1]}${sep}current${scoopMatch[3]}`))
            return current;
    }
    // 2c. Homebrew (macOS/Linux): .../Cellar/<pkg>/<version>/... -> .../opt/<pkg>/...
    const brewMatch = current.match(/^(.+?)[\\/]Cellar[\\/]([^\\/]+)[\\/][^\\/]+([\\/].+)$/);
    if (brewMatch) {
        if (tryFold(`${brewMatch[1]}${sep}opt${sep}${brewMatch[2]}${brewMatch[3]}`))
            return current;
    }
    // 2d. fnm: .../node-versions/<version>/installation/... -> .../aliases/default/...
    const fnmMatch = current.match(/^(.+?)[\\/]node-versions[\\/][^\\/]+[\\/]installation([\\/].+)$/);
    if (fnmMatch) {
        if (tryFold(`${fnmMatch[1]}${sep}aliases${sep}default${fnmMatch[2]}`))
            return current;
    }
    // 2e. nvm (POSIX): .../versions/node/<version>/... -> .../current/...
    const nvmMatch = current.match(/^(.+?)[\\/]versions[\\/]node[\\/][^\\/]+([\\/].+)$/);
    if (nvmMatch) {
        if (tryFold(`${nvmMatch[1]}${sep}current${nvmMatch[2]}`))
            return current;
    }
    // 2f. nvm-windows: %NVM_HOME%\<version>\... -> %NVM_SYMLINK%\...
    const nvmHome = env.NVM_HOME?.replace(/[\\/]+$/, '');
    const nvmSymlink = env.NVM_SYMLINK?.replace(/[\\/]+$/, '');
    if (nvmHome && nvmSymlink) {
        const normCurrent = current.replace(/[\\/]/g, sep);
        const normHome = nvmHome.replace(/[\\/]/g, sep);
        const normSymlink = nvmSymlink.replace(/[\\/]/g, sep);
        const prefix = `${normHome}${sep}`;
        const matchesHome = caseInsensitive
            ? normCurrent.toLowerCase().startsWith(prefix.toLowerCase())
            : normCurrent.startsWith(prefix);
        if (matchesHome) {
            const afterHome = normCurrent.slice(prefix.length);
            const nextSepIdx = afterHome.indexOf(sep);
            if (nextSepIdx > 0) {
                tryFold(`${normSymlink}${afterHome.slice(nextSepIdx)}`);
            }
        }
    }
    return current;
}
function memoryHandler(host, root, scope = 'project', action = 'host-hook') {
    const args = host === 'codex' && action === 'host-hook' ? ['codex-hook'] : [action, '--host', host];
    const rootArgs = scope === 'user' ? ['--root', 'auto'] : ['--root', root];
    const backgroundArgs = action === 'host-hook' ? ['--background'] : [];
    const entry = resolveStableHookPath(fileURLToPath(new URL('./workflow-cli.js', import.meta.url)));
    const nodeBin = resolveStableHookPath(process.execPath);
    const command = host === 'agy' && process.platform === 'win32'
        ? agyWindowsCommand(entry, root, action, scope)
        : quoteCommand([nodeBin, entry, 'kb', ...args, ...rootArgs, ...backgroundArgs]);
    return { type: 'command', command, timeout: 300,
        ...(host === 'codex' ? { statusMessage: action === 'host-hook' ? codexStatus : codexStartStatus } : {}),
        ...(host === 'claude' && process.platform === 'win32' ? { shell: 'powershell' } : {}),
    };
}
function ownsHandler(host, value, action) {
    const hook = object(value);
    if (typeof hook?.command !== 'string')
        return false;
    const command = hook.command;
    if (host === 'codex') {
        return (hook.statusMessage === codexStatus || hook.statusMessage === codexStartStatus) &&
            command.includes(action === 'host-hook' ? 'codex-hook' : 'session-start-hook');
    }
    if (host === 'agy') {
        if (action === 'host-hook' && command.startsWith('node --input-type=commonjs -e ') && command.endsWith(agyWindowsHook))
            return true;
        if (new RegExp(` (?:memory|kb) ${action} --host agy (?:--root-b64 [A-Za-z0-9_-]+|--root auto)(?: --background)?$`).test(command))
            return true;
        return ['memory', 'kb'].some(group => command.includes(`'${group}' '${action}' '--host' 'agy'`));
    }
    return ['memory', 'kb'].some(group => command.includes(`'${group}' '${action}' '--host' '${host}' '--root'`));
}
function hookFile(root, host, scope = 'project') {
    const file = readJson(hookPath(root, host, scope));
    if (host === 'agy') {
        const own = object(file.content[agyHookName]);
        const validStop = Array.isArray(own?.Stop) && own.Stop.length === 1 && ownsHandler(host, own.Stop[0], 'host-hook');
        const validSessionStart = own?.SessionStart === undefined ||
            (Array.isArray(own.SessionStart) && own.SessionStart.length <= 1 && own.SessionStart.every(item => ownsHandler(host, item, 'session-start-hook')));
        if (file.content[agyHookName] !== undefined && (!validStop || !validSessionStart)) {
            throw new InputError(`Conflicting hook ${agyHookName} in ${file.path}`);
        }
        return { file, configured: !!own && own.enabled !== false, update(enable) {
                if (!enable && !own)
                    return;
                const { [agyHookName]: previousHook, ...other } = file.content;
                const next = enable ? {
                    ...own,
                    enabled: true,
                    SessionStart: [memoryHandler(host, root, scope, 'session-start-hook')],
                    Stop: [memoryHandler(host, root, scope, 'host-hook')],
                } : undefined;
                if (JSON.stringify(next) === JSON.stringify(previousHook))
                    return;
                return { ...file, content: next ? { ...other, [agyHookName]: next } : other };
            } };
    }
    const hooks = file.content.hooks === undefined ? {} : object(file.content.hooks);
    if (!hooks)
        throw new InputError(`Invalid hooks in ${file.path}`);
    const events = [['Stop', 'host-hook'], ['SessionStart', 'session-start-hook']].map(([name, action]) => {
        const groups = hooks[name] ?? [];
        if (!Array.isArray(groups))
            throw new InputError(`Invalid ${name} hooks in ${file.path}`);
        const own = groups.flatMap(group => Array.isArray(group?.hooks)
            ? group.hooks.filter((handler) => ownsHandler(host, handler, action)) : []);
        return { name, action, groups, own };
    });
    return { file, configured: events[0].own.length > 0, update(enable) {
            const nextHooks = { ...hooks };
            for (const { name, action, groups, own } of events) {
                if (!enable && !own.length)
                    continue;
                const entry = memoryHandler(host, root, scope, action);
                if (enable && own.length === 1 && JSON.stringify(own[0]) === JSON.stringify(entry))
                    continue;
                const otherGroups = groups.flatMap(group => {
                    if (!Array.isArray(group?.hooks) || !group.hooks.some((handler) => ownsHandler(host, handler, action)))
                        return [group];
                    const remaining = group.hooks.filter((handler) => !ownsHandler(host, handler, action));
                    return remaining.length ? [{ ...group, hooks: remaining }] : [];
                });
                if (!enable && name === 'SessionStart' && !otherGroups.length)
                    delete nextHooks[name];
                else
                    nextHooks[name] = enable ? [...otherGroups, { hooks: [entry] }] : otherGroups;
            }
            if (JSON.stringify(nextHooks) === JSON.stringify(hooks))
                return;
            return { ...file, content: { ...file.content, hooks: nextHooks } };
        } };
}
export function installCodexMemoryHook(root) {
    const hook = hookFile(root, 'codex');
    const updated = hook.update(true);
    if (updated)
        replaceJson(updated);
    return { path: hook.file.path, changed: !!updated };
}
/** Read-only, credential-free inspection of effective host hook configuration. */
export function inspectMemoryHooks(root) {
    return memoryHosts.map(host => {
        const scopes = ['project', 'user'].map(scope => {
            const path = hookPath(root, host, scope);
            try {
                const file = readJson(path);
                const handlers = (event, action) => {
                    const values = [];
                    if (host === 'agy') {
                        const own = object(file.content[agyHookName]);
                        if (own?.enabled !== false && Array.isArray(own?.[event]))
                            values.push(...own[event]);
                    }
                    else {
                        const groups = object(file.content.hooks)?.[event];
                        if (Array.isArray(groups))
                            for (const group of groups) {
                                if (Array.isArray(group?.hooks))
                                    values.push(...group.hooks);
                            }
                    }
                    const owned = values.filter(value => ownsHandler(host, value, action));
                    const expected = memoryHandler(host, root, scope, action).command;
                    return { count: owned.length, current: owned.filter(value => object(value)?.command === expected).length };
                };
                return { scope, path, exists: file.previous !== undefined,
                    stop: handlers('Stop', 'host-hook'), session_start: handlers('SessionStart', 'session-start-hook') };
            }
            catch (error) {
                return { scope, path, exists: existsSync(path), stop: { count: 0, current: 0 },
                    session_start: { count: 0, current: 0 }, error: error instanceof Error ? error.message : String(error) };
            }
        });
        const count = (key) => scopes.reduce((sum, scope) => sum + scope[key].count, 0);
        const current = (key) => scopes.reduce((sum, scope) => sum + scope[key].current, 0);
        return { host, scopes, stop_count: count('stop'), session_start_count: count('session_start'),
            configuration_current: current('stop') > 0 && current('session_start') > 0,
            duplicate_hooks: count('stop') > 1 || count('session_start') > 1 };
    });
}
function globalConfigPath() {
    return join(homedir(), EVOLVE_DIR, 'config.json');
}
function settingsFile(root, scope = 'project') {
    if (scope === 'user')
        return readJson(globalConfigPath());
    return readJson(resolveEvolveStorage(root, ['config.json'], join(resolve(root), LEGACY_AGENT_MEMORY_DIR, 'config.json')));
}
const numberRules = {
    timeoutMs: { label: 'timeoutMs', integer: true, exclusiveMin: 0 },
    temperature: { label: 'temperature', min: 0, max: 2 },
    maxTokens: { label: 'maxTokens', integer: true, exclusiveMin: 0 },
    topP: { label: 'topP', min: 0, max: 1 },
};
function checkNumberRule(value, key, label) {
    const rule = numberRules[key];
    if (!Number.isFinite(value))
        throw new InputError(`${label} must be a finite number`);
    if ('exclusiveMin' in rule && value <= rule.exclusiveMin) {
        throw new InputError(`${label} must be greater than ${rule.exclusiveMin}`);
    }
    if ('min' in rule && value < rule.min)
        throw new InputError(`${label} must be >= ${rule.min}`);
    if ('max' in rule && value > rule.max)
        throw new InputError(`${label} must be <= ${rule.max}`);
    return 'integer' in rule && rule.integer ? Math.floor(value) : value;
}
function setting(file, field) {
    const value = file.content[field];
    if (value === undefined || value === null)
        return undefined;
    if (typeof value !== 'string')
        throw new InputError(`Invalid ${field} in ${file.path}`);
    return value.trim() || undefined;
}
function numericSetting(file, key) {
    const value = file.content[key];
    if (value === undefined || value === null)
        return undefined;
    if (typeof value !== 'number')
        throw new InputError(`Invalid ${key} in ${file.path}`);
    return checkNumberRule(value, key, `${key} in ${file.path}`);
}
function extraBodySetting(file) {
    const value = file.content.extraBody;
    if (value === undefined || value === null)
        return undefined;
    const parsed = object(value);
    if (!parsed)
        throw new InputError(`Invalid extraBody in ${file.path}`);
    return { ...parsed };
}
function envNumber(name, key) {
    const trimmed = process.env[name]?.trim();
    if (!trimmed)
        return undefined;
    return checkNumberRule(Number(trimmed), key, name);
}
const warnedInsecureHttpUrls = new Set();
function warnIfRemoteInsecureHttp(urlText) {
    try {
        const url = new URL(urlText);
        const host = url.hostname.toLowerCase();
        const isLoopback = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
        if (url.protocol === 'http:' && !isLoopback && !warnedInsecureHttpUrls.has(url.origin)) {
            warnedInsecureHttpUrls.add(url.origin);
            console.warn(`[memory-config] Plaintext http:// endpoint configured for non-loopback host (${url.origin}); prefer https:// outside trusted LANs.`);
        }
    }
    catch {
        // validateBaseUrl 负责拦截非法 URL。
    }
}
function validateBaseUrl(value) {
    const trimmed = value.trim();
    if (!trimmed || !URL.canParse(trimmed) || !['http:', 'https:'].includes(new URL(trimmed).protocol)) {
        throw new InputError('Base URL must start with http:// or https://');
    }
    warnIfRemoteInsecureHttp(trimmed);
    return trimmed;
}
function sameBaseUrl(left, right) {
    if (!left || !right)
        return false;
    return left.trim().replace(/\/+$/, '') === right.trim().replace(/\/+$/, '');
}
function booleanSetting(file, key) {
    const value = file.content[key];
    if (value === undefined || value === null)
        return undefined;
    if (typeof value === 'boolean')
        return value;
    throw new InputError(`Invalid ${key} in ${file.path}: expected boolean`);
}
function envBoolean(name) {
    const raw = process.env[name]?.trim().toLowerCase();
    if (!raw)
        return undefined;
    if (['1', 'true', 'on', 'yes'].includes(raw))
        return true;
    if (['0', 'false', 'off', 'no'].includes(raw))
        return false;
    throw new InputError(`Invalid ${name}: expected true or false`);
}
function readFileSettings(file) {
    return {
        baseUrl: setting(file, 'baseUrl'),
        model: setting(file, 'model'),
        apiKey: setting(file, 'apiKey'),
        reasoningEffort: setting(file, 'reasoningEffort'),
        temperature: numericSetting(file, 'temperature'),
        maxTokens: numericSetting(file, 'maxTokens'),
        topP: numericSetting(file, 'topP'),
        timeoutMs: numericSetting(file, 'timeoutMs'),
        batchCompare: booleanSetting(file, 'batchCompare'),
        extraBody: extraBodySetting(file),
    };
}
/** 读取解析当前生效的用户 API 模型配置（环境变量 > 项目 config.json > 全局 ~/.evolve/config.json）。 */
export function memoryModelSettings(root) {
    const envBaseUrl = process.env.AGENT_MEMORY_LLM_BASE_URL?.trim() || undefined;
    const envModel = process.env.AGENT_MEMORY_LLM_MODEL?.trim() || undefined;
    const envApiKey = process.env.AGENT_MEMORY_LLM_API_KEY?.trim() || undefined;
    const envReasoning = process.env.AGENT_MEMORY_LLM_REASONING_EFFORT?.trim() || undefined;
    const envTimeout = envNumber('AGENT_MEMORY_LLM_TIMEOUT_MS', 'timeoutMs');
    const envTemperature = envNumber('AGENT_MEMORY_LLM_TEMPERATURE', 'temperature');
    const envMaxTokens = envNumber('AGENT_MEMORY_LLM_MAX_TOKENS', 'maxTokens');
    const envTopP = envNumber('AGENT_MEMORY_LLM_TOP_P', 'topP');
    const envBatchCompare = envBoolean('AGENT_MEMORY_COMPARE_BATCH');
    const projectFile = settingsFile(root, 'project');
    const globalFile = resolve(root) === resolve(dirname(globalConfigPath()))
        ? projectFile
        : readJson(globalConfigPath());
    const proj = readFileSettings(projectFile);
    const glob = globalFile === projectFile ? proj : readFileSettings(globalFile);
    // 环境变量或项目配置切换到不同 endpoint 时，不跨端点继承密钥、推理深度或私有请求体；
    // 同时防止不受信任的项目 .evolve/config.json 在 env/global baseUrl 缺省时劫持全局或环境变量密钥。
    const effectiveBaseUrl = envBaseUrl || proj.baseUrl || glob.baseUrl;
    const useProject = !envBaseUrl || !proj.baseUrl || sameBaseUrl(envBaseUrl, proj.baseUrl);
    const useGlobal = (!envBaseUrl || !glob.baseUrl || sameBaseUrl(envBaseUrl, glob.baseUrl))
        && (!proj.baseUrl || !glob.baseUrl || sameBaseUrl(proj.baseUrl, glob.baseUrl));
    const useEnvApiKey = Boolean(envApiKey) && (Boolean(envBaseUrl) || !proj.baseUrl);
    const useGlobalApiKey = useGlobal && (!proj.baseUrl || sameBaseUrl(proj.baseUrl, glob.baseUrl));
    const extraBody = (useGlobal && glob.extraBody) || (useProject && proj.extraBody)
        ? { ...(useGlobal ? glob.extraBody : undefined), ...(useProject ? proj.extraBody : undefined) }
        : undefined;
    if (effectiveBaseUrl)
        warnIfRemoteInsecureHttp(effectiveBaseUrl);
    const resolvedBatchCompare = envBatchCompare ?? proj.batchCompare ?? glob.batchCompare;
    return {
        baseUrl: effectiveBaseUrl,
        model: envModel || (useProject ? proj.model : undefined) || (useGlobal ? glob.model : undefined),
        apiKey: (useEnvApiKey ? envApiKey : undefined) || (useProject ? proj.apiKey : undefined) || (useGlobalApiKey ? glob.apiKey : undefined),
        reasoningEffort: envReasoning || (useProject ? proj.reasoningEffort : undefined) || (useGlobal ? glob.reasoningEffort : undefined),
        temperature: envTemperature ?? (useProject ? proj.temperature : undefined) ?? (useGlobal ? glob.temperature : undefined),
        maxTokens: envMaxTokens ?? (useProject ? proj.maxTokens : undefined) ?? (useGlobal ? glob.maxTokens : undefined),
        topP: envTopP ?? (useProject ? proj.topP : undefined) ?? (useGlobal ? glob.topP : undefined),
        timeoutMs: envTimeout ?? proj.timeoutMs ?? glob.timeoutMs,
        ...(resolvedBatchCompare !== undefined ? { batchCompare: resolvedBatchCompare } : {}),
        extraBody,
    };
}
/** 读取指定导出适配器的合并配置（项目 .evolve/config.json 覆盖全局 ~/.evolve/config.json）。 */
export function readExporterSettings(root, adapterName) {
    const projectFile = settingsFile(root, 'project');
    const globalFile = resolve(root) === resolve(dirname(globalConfigPath()))
        ? projectFile
        : readJson(globalConfigPath());
    const readSection = (file) => {
        const exporters = object(file.content.exporters);
        return object(exporters?.[adapterName]) ?? {};
    };
    return { ...readSection(globalFile), ...readSection(projectFile) };
}
export function parseMemoryHosts(value, allowNone = false) {
    if (value.toLowerCase() === 'all')
        return memoryHosts;
    if (allowNone && value.toLowerCase() === 'off')
        return [];
    const selected = value.toLowerCase().split(',').map(item => item.trim());
    if (selected.some(host => !memoryHosts.includes(host))) {
        throw new InputError(`Choose ${memoryHosts.join(', ')} or all${allowNone ? ' or off' : ''}`);
    }
    return memoryHosts.filter(host => selected.includes(host));
}
const allModelKeys = [
    'baseUrl', 'apiKey', 'model', 'reasoningEffort', 'temperature', 'maxTokens', 'topP', 'timeoutMs',
];
async function askTextField(ui, key, label, current, cleared, options = { emptyHint: 'optional' }) {
    const hint = current ? (options.secret ? '[configured] (- to clear)' : `[${current}] (- to clear)`) : `[${options.emptyHint}]`;
    const answer = (await ui.question(`${label} ${hint}: `)).trim();
    if (!answer)
        return current;
    if (answer === '-') {
        cleared.add(key);
        return undefined;
    }
    cleared.delete(key);
    return options.validate ? options.validate(answer) : answer;
}
async function askNumberField(ui, key, label, current, cleared, emptyHint) {
    const hint = current !== undefined ? `[${current}] (- to clear)` : `[${emptyHint}]`;
    const answer = (await ui.question(`${label} ${hint}: `)).trim();
    if (!answer)
        return current;
    if (answer === '-') {
        cleared.add(key);
        return undefined;
    }
    cleared.delete(key);
    return checkNumberRule(Number(answer), key, label);
}
/** 交互式或非交互式配置宿主 Hook 与用户外部 API 参数（不提供命令行明文 --api-key 传参）。 */
export async function configureMemory(root, options) {
    const scope = options.scope ?? 'project';
    const file = settingsFile(root, scope);
    const existing = readFileSettings(file);
    const hooks = memoryHosts.map(host => ({ host, ...hookFile(root, host, scope) }));
    const currentHosts = hooks.filter(hook => hook.configured).map(hook => hook.host);
    const cleared = new Set(options.clearModel ? allModelKeys : []);
    const optionBaseUrl = options.baseUrl === undefined ? undefined : validateBaseUrl(options.baseUrl);
    const optionModel = options.model === undefined ? undefined : options.model.trim();
    if (options.model !== undefined && !optionModel)
        throw new InputError('Model must be a non-empty string');
    const optionReasoning = options.reasoningEffort === undefined ? undefined : options.reasoningEffort.trim();
    if (options.reasoningEffort !== undefined && !optionReasoning) {
        throw new InputError('Reasoning effort must be a non-empty string');
    }
    const optionTemperature = options.temperature === undefined ? undefined : checkNumberRule(options.temperature, 'temperature', 'temperature');
    const optionMaxTokens = options.maxTokens === undefined ? undefined : checkNumberRule(options.maxTokens, 'maxTokens', 'maxTokens');
    const optionTopP = options.topP === undefined ? undefined : checkNumberRule(options.topP, 'topP', 'topP');
    const optionTimeout = options.timeoutMs === undefined ? undefined : checkNumberRule(options.timeoutMs, 'timeoutMs', 'timeoutMs');
    const base = options.clearModel ? undefined : existing;
    let selected = options.host;
    let baseUrl = optionBaseUrl ?? base?.baseUrl;
    let apiKey = base?.apiKey;
    let model = optionModel ?? base?.model;
    let reasoningEffort = optionReasoning ?? base?.reasoningEffort;
    let temperature = optionTemperature ?? base?.temperature;
    let maxTokens = optionMaxTokens ?? base?.maxTokens;
    let topP = optionTopP ?? base?.topP;
    let timeoutMs = optionTimeout ?? base?.timeoutMs;
    if (optionBaseUrl !== undefined)
        cleared.delete('baseUrl');
    if (optionModel !== undefined)
        cleared.delete('model');
    if (optionReasoning !== undefined)
        cleared.delete('reasoningEffort');
    if (optionTemperature !== undefined)
        cleared.delete('temperature');
    if (optionMaxTokens !== undefined)
        cleared.delete('maxTokens');
    if (optionTopP !== undefined)
        cleared.delete('topP');
    if (optionTimeout !== undefined)
        cleared.delete('timeoutMs');
    if (!options.yes) {
        if (!options.io && (!process.stdin.isTTY || !process.stdout.isTTY)) {
            throw new InputError('Use an interactive terminal or pass --yes');
        }
        const input = options.io?.input ?? process.stdin;
        const output = options.io?.output ?? process.stdout;
        const ui = createInterface({ input, output });
        try {
            output.write(`\nAgent Memory (${scope})\n${scope === 'user' ? homedir() : root}\nSettings file: ${file.path}\n\nAutomatic extraction hooks\n`);
            for (const { host, configured } of hooks) {
                output.write(`  ${configured ? '[x]' : '[ ]'} ${host.padEnd(7)} ${hosts[host].label}\n`);
            }
            selected ??= (await ui.question('Host names, all, or off [keep current]: ')).trim() || undefined;
            if (selected !== undefined)
                parseMemoryHosts(selected, true);
            output.write('\nUser API settings (OpenAI-compatible; AGENT_MEMORY_LLM_* env vars take precedence; enter "-" to clear)\n');
            baseUrl = await askTextField(ui, 'baseUrl', 'Base URL', baseUrl, cleared, { emptyHint: 'skip / use env', validate: validateBaseUrl });
            apiKey = await askTextField(ui, 'apiKey', 'API Key', apiKey, cleared, { emptyHint: 'optional / use env', secret: true });
            model = await askTextField(ui, 'model', 'Model', model, cleared, { emptyHint: 'skip / use env' });
            reasoningEffort = await askTextField(ui, 'reasoningEffort', 'Reasoning effort (none/minimal/low/medium/high/xhigh)', reasoningEffort, cleared);
            temperature = await askNumberField(ui, 'temperature', 'Temperature (0-2)', temperature, cleared, 'optional');
            maxTokens = await askNumberField(ui, 'maxTokens', 'Max tokens', maxTokens, cleared, 'optional');
            topP = await askNumberField(ui, 'topP', 'Top P (0-1)', topP, cleared, 'optional');
            timeoutMs = await askNumberField(ui, 'timeoutMs', 'Timeout ms', timeoutMs, cleared, '240000');
            output.write(`\nPreview (${file.path}):\n` +
                `  Base URL: ${baseUrl ?? '(unset)'}\n` +
                `  API Key: ${apiKey ? 'configured (redacted)' : '(unset)'}\n` +
                `  Model: ${model ?? '(unset)'}\n` +
                `  Reasoning effort: ${reasoningEffort ?? '(unset)'}\n` +
                `  Temperature: ${temperature ?? '(unset)'}\n` +
                `  Max tokens: ${maxTokens ?? '(unset)'}\n` +
                `  Top P: ${topP ?? '(unset)'}\n` +
                `  Timeout ms: ${timeoutMs ?? '(default 240000)'}\n`);
            if (!/^y(?:es)?$/i.test((await ui.question(`Save ${scope} settings? [y/N] `)).trim()))
                return { status: 'cancelled' };
        }
        finally {
            ui.close();
        }
    }
    const enabled = selected === undefined ? currentHosts : parseMemoryHosts(selected, true);
    const updates = hooks.map(hook => hook.update(enabled.includes(hook.host)));
    const content = { ...file.content };
    if (options.clearModel) {
        delete content.extraBody;
        delete content.batchCompare;
    }
    const fieldValues = [
        ['baseUrl', baseUrl],
        ['apiKey', apiKey],
        ['model', model],
        ['reasoningEffort', reasoningEffort],
        ['temperature', temperature],
        ['maxTokens', maxTokens],
        ['topP', topP],
        ['timeoutMs', timeoutMs],
    ];
    for (const [key, value] of fieldValues) {
        if (value !== undefined)
            content[key] = value;
        else if (cleared.has(key))
            delete content[key];
    }
    if (options.batchCompare !== undefined) {
        content.batchCompare = options.batchCompare;
    }
    if (JSON.stringify(content) !== JSON.stringify(file.content))
        replaceJson({ ...file, content });
    for (const update of updates)
        if (update)
            replaceJson(update);
    const resolved = memoryModelSettings(scope === 'user' ? dirname(globalConfigPath()) : root);
    return {
        status: 'configured',
        scope,
        settings_path: file.path,
        hosts: hooks.map(({ host, file }) => ({ host, configured: enabled.includes(host), path: file.path })),
        model_configured: !!(resolved.model && resolved.baseUrl),
        api_key_configured: !!resolved.apiKey,
        ...(resolved.reasoningEffort ? { reasoning_effort: resolved.reasoningEffort } : {}),
        ...(resolved.temperature !== undefined ? { temperature: resolved.temperature } : {}),
        ...(resolved.maxTokens !== undefined ? { max_tokens: resolved.maxTokens } : {}),
        ...(resolved.topP !== undefined ? { top_p: resolved.topP } : {}),
        ...(resolved.timeoutMs !== undefined ? { timeout_ms: resolved.timeoutMs } : {}),
        ...(resolved.batchCompare !== undefined ? { batch_compare: resolved.batchCompare } : {}),
        ...(enabled.includes('codex') ? { codex: 'Review and trust the hooks with /hooks or Settings > Hooks in Codex.' } : {}),
    };
}
