import { createReadStream, existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { InputError, NotFoundError, openDb } from '../common.js';
import { memoryHosts } from '../memory-config.js';
import { detectEntrySignals, stripInjectedHostContext } from '../memory-reminders.js';
export function objectRecord(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
}
export function readableText(value) {
    return typeof value === 'string' && value.trim().length > 0;
}
export function projectContains(root, cwd) {
    if (typeof cwd !== 'string' || !isAbsolute(cwd))
        return false;
    const path = relative(root, existsSync(cwd) ? realpathSync(cwd) : cwd);
    return path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}
export function workspacePath(uri) {
    if (!uri.startsWith('file:'))
        return;
    try {
        return fileURLToPath(uri);
    }
    catch (error) {
        if (!(error instanceof TypeError))
            throw error;
        // 宿主可能保留其他平台上的路径，当前系统只能导入能解析的工作区。
        return;
    }
}
export function resolveAgyTranscriptPath(path) {
    if (basename(path) !== 'transcript.jsonl')
        return path;
    const fullPath = join(dirname(path), 'transcript_full.jsonl');
    return existsSync(fullPath) ? fullPath : path;
}
export function warnTranscriptError(context, path, error) {
    const detail = error instanceof Error ? error.message : String(error);
    console.warn(`[memory-history] ${context} (${path}): ${detail}`);
}
export async function* transcriptRows(path, from, size) {
    if (from >= size)
        return;
    let offset = from;
    let parts = [];
    const stream = createReadStream(path, { start: from, end: size - 1 });
    for await (const chunk of stream) {
        let start = 0;
        for (let end = chunk.indexOf(10, start); end >= 0; end = chunk.indexOf(10, start)) {
            parts.push(chunk.subarray(start, end));
            const line = Buffer.concat(parts);
            const text = line.toString('utf8').replace(/^\uFEFF/, '');
            const rowOffset = offset;
            offset += line.length + 1;
            parts = [];
            start = end + 1;
            if (!text.trim())
                continue;
            let row;
            try {
                row = objectRecord(JSON.parse(text));
            }
            catch {
                throw new InputError(`Invalid transcript JSON at byte ${rowOffset}`);
            }
            yield { row, start: rowOffset, end: offset };
        }
        if (start < chunk.length)
            parts.push(chunk.subarray(start));
    }
    // 活跃会话可能还在写入最后一行，下一次从已提交的位置重新读取。
}
export function messageText(parts, kind, stripHostContext = kind === 'input_text') {
    if (!Array.isArray(parts))
        return '';
    return parts.flatMap(part => {
        if (part?.type !== kind || !readableText(part.text))
            return [];
        const text = stripHostContext ? stripInjectedHostContext(part.text) : part.text;
        return readableText(text) ? [text] : [];
    }).join('\n');
}
export async function codexSession({ path, session }, root, size) {
    for await (const { row } of transcriptRows(path, 0, size)) {
        const header = row?.type === 'session_meta' ? objectRecord(row.payload) : undefined;
        if (header && readableText(header.id) && (session === undefined || session === header.id) &&
            projectContains(root, header.cwd) && objectRecord(header.source)?.subagent === undefined)
            return header.id;
        return;
    }
}
export function codexMessage({ row, start }, session, path) {
    const payload = objectRecord(row?.payload);
    if (row?.type !== 'response_item' || payload?.type !== 'message' || !readableText(row.timestamp))
        return;
    const role = payload.role;
    if (role !== 'user' && role !== 'assistant')
        return;
    const content = messageText(payload.content, role === 'user' ? 'input_text' : 'output_text');
    if (content)
        return { id: `codex:${session}:${start}`, role, timestamp: row.timestamp, content, location: { path, byteOffset: start } };
}
export function codexCompletedMessage({ row, start }, session, path) {
    const payload = objectRecord(row?.payload);
    if (row?.type === 'event_msg' && payload?.type === 'task_complete' && !payload.error &&
        readableText(payload.last_agent_message) && readableText(row.timestamp)) {
        return {
            id: `codex:${session}:${start}`,
            role: 'assistant',
            timestamp: row.timestamp,
            content: payload.last_agent_message,
            location: { path, byteOffset: start },
        };
    }
}
export async function* codexTurns({ path, lastAssistant }, session, offset, size) {
    let messages = [];
    for await (const entry of transcriptRows(path, offset, size)) {
        const payload = objectRecord(entry.row?.payload);
        if (entry.row?.type === 'event_msg' && (payload?.type === 'task_started' || payload?.type === 'turn_aborted'))
            messages = [];
        const item = codexMessage(entry, session, path);
        if (item?.role === 'user') {
            messages.push(item);
            continue;
        }
        const final = item && payload?.phase !== 'commentary' && (payload?.phase === 'final_answer' || item.content === lastAssistant)
            ? item : codexCompletedMessage(entry, session, path);
        if (!final || !messages.length)
            continue;
        messages.push(final);
        yield { end: entry.end, messages };
        messages = [];
    }
}
export function claudeChat(row) {
    if (!row || (row.type !== 'user' && row.type !== 'assistant') ||
        row.isSidechain || row.isMeta || row.isCompactSummary || row.isApiErrorMessage)
        return;
    const message = objectRecord(row.message);
    if (message?.role === row.type)
        return { role: row.type, message };
}
export async function claudeSession({ path, session }, root, size) {
    for await (const { row } of transcriptRows(path, 0, size)) {
        if (!row || !claudeChat(row) || !readableText(row.sessionId) || !readableText(row.cwd))
            continue;
        if ((session === undefined || row.sessionId === session) && projectContains(root, row.cwd))
            return row.sessionId;
        return;
    }
}
export function claudeMessage({ row, start }, session, path) {
    const chat = row?.sessionId === session ? claudeChat(row) : undefined;
    if (!chat || !readableText(row?.timestamp))
        return;
    const parts = chat.message.content;
    const isUser = chat.role === 'user';
    const raw = typeof parts === 'string'
        ? (isUser ? stripInjectedHostContext(parts) : parts)
        : messageText(parts, 'text', isUser);
    const content = raw;
    const hasToolData = Array.isArray(parts) && parts.some(part => ['tool_result', 'tool_use', 'server_tool_use'].includes(part?.type));
    if (isUser && (hasToolData || !content.trim()))
        return;
    const id = `claude:${session}:${readableText(row.uuid) ? row.uuid : start}`;
    return {
        item: { id, role: chat.role, timestamp: row.timestamp, content, location: { path, byteOffset: start } },
        key: chat.message.id,
        stopReason: chat.message.stop_reason,
        hasToolData,
    };
}
export async function* claudeTurns({ path, lastAssistant }, session, offset, size) {
    let users = [];
    let reply;
    const ready = () => reply?.complete || (reply && reply.messages.map(message => message.content).join('\n') === lastAssistant);
    for await (const entry of transcriptRows(path, offset, size)) {
        const chat = claudeMessage(entry, session, path);
        if (!chat)
            continue;
        const { item, key, stopReason, hasToolData } = chat;
        if (item.role === 'user' || (reply && reply.key !== key)) {
            if (reply && users.length && ready()) {
                yield { end: reply.end, messages: [...users, ...reply.messages] };
                users = [];
            }
            reply = undefined;
        }
        if (item.role === 'user') {
            users.push(item);
            continue;
        }
        if (hasToolData || stopReason === 'tool_use') {
            reply = undefined;
            continue;
        }
        if (!item.content.trim() || !users.length)
            continue;
        reply ??= { key, messages: [], end: entry.end, complete: false };
        reply.messages.push(item);
        reply.end = entry.end;
        reply.complete ||= ['end_turn', 'stop_sequence'].includes(String(stopReason));
    }
    if (reply && users.length && ready())
        yield { end: reply.end, messages: [...users, ...reply.messages] };
}
export function agyMessage({ row, start }, session, path) {
    if (!row || typeof row.step_index !== 'number' || !Number.isSafeInteger(row.step_index) ||
        row.status !== 'DONE' || !readableText(row.created_at) || !readableText(row.content))
        return;
    const id = `agy:${session}:${row.step_index}`;
    const location = { path, byteOffset: start };
    if (row.type === 'USER_INPUT' && row.source === 'USER_EXPLICIT') {
        // Antigravity 的完整日志会把宿主附加说明拼在用户正文之外。
        const wrapped = /^<USER_REQUEST>\r?\n([\s\S]*?)\r?\n<\/USER_REQUEST>(?=\s*(?:<[A-Z][A-Z0-9_]*>|$))/.exec(row.content);
        const content = stripInjectedHostContext(wrapped?.[1] ?? row.content);
        if (readableText(content)) {
            return {
                step: row.step_index,
                hasToolData: false,
                item: { id, role: 'user', timestamp: row.created_at, content, location },
            };
        }
    }
    else if (row.type === 'PLANNER_RESPONSE' && row.source === 'MODEL') {
        return {
            step: row.step_index,
            hasToolData: Array.isArray(row.tool_calls) && row.tool_calls.length > 0,
            item: { id, role: 'assistant', timestamp: row.created_at, content: row.content, location },
        };
    }
}
/** 单次扫描 Agy 完整日志，同时统计自 offset 起的 ERROR 步数与可用对话轮次。 */
export async function readAgyTurnsAndErrorCount(path, session, offset, size) {
    const turns = [];
    let messages = [];
    let errorCount = 0;
    for await (const entry of transcriptRows(path, 0, size)) {
        const row = entry.row;
        if (row && typeof row.step_index === 'number' && row.step_index >= offset && row.status === 'ERROR') {
            errorCount++;
        }
        const chat = agyMessage(entry, session, path);
        if (!chat || chat.step < offset)
            continue;
        if (chat.item.role === 'user')
            messages.push(chat.item);
        else if (messages.length && !chat.hasToolData) {
            messages.push(chat.item);
            turns.push({ end: chat.step + 1, messages });
            messages = [];
        }
    }
    return { turns, errorCount };
}
function* agyTranscripts(root, session, allProjects = false) {
    const seen = new Set();
    for (const dirName of ['antigravity-cli', 'antigravity']) {
        const home = join(homedir(), '.gemini', dirName);
        const index = join(home, 'conversation_summaries.db');
        if (!existsSync(index))
            continue;
        const db = openDb(index, true);
        try {
            const select = db.prepare(`SELECT conversation_id, workspace_uris FROM conversation_summaries
        WHERE coalesce(parent_conversation_id, '') = ''${session === undefined ? '' : ' AND conversation_id = ?'}`);
            for (const row of select.iterate(...(session === undefined ? [] : [session]))) {
                const { conversation_id: id, workspace_uris: raw } = row;
                if (typeof id !== 'string' || !/^[\w-]+$/.test(id) || seen.has(id) || !readableText(raw))
                    continue;
                const uris = JSON.parse(raw);
                const firstUri = Array.isArray(uris) && typeof uris[0] === 'string' ? workspacePath(uris[0]) : undefined;
                if (!allProjects && !projectContains(root, firstUri))
                    continue;
                const directory = join(home, 'brain', id, '.system_generated', 'logs');
                const names = ['transcript_full.jsonl', 'transcript.jsonl'];
                const path = names.map(name => join(directory, name)).find(existsSync);
                if (path) {
                    seen.add(id);
                    yield { path, session: id, ...(firstUri ? { cwd: firstUri } : {}) };
                }
            }
        }
        finally {
            db.close();
        }
    }
}
export function* savedTranscripts(host, root, session, allProjects = false) {
    if (host === 'agy')
        return yield* agyTranscripts(root, session, allProjects);
    if (host === 'claude') {
        const projects = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects');
        if (!existsSync(projects))
            return;
        for (const project of readdirSync(projects, { withFileTypes: true })) {
            if (!project.isDirectory())
                continue;
            const directory = join(projects, project.name);
            for (const entry of readdirSync(directory, { withFileTypes: true })) {
                if (entry.isFile() && entry.name.endsWith('.jsonl') && (!session || basename(entry.name, '.jsonl') === session)) {
                    yield { path: join(directory, entry.name), session: session ?? basename(entry.name, '.jsonl') };
                }
            }
        }
        return;
    }
    const home = resolve(process.env.CODEX_HOME || join(homedir(), '.codex'));
    for (const name of ['sessions', 'archived_sessions']) {
        const directory = join(home, name);
        if (!existsSync(directory))
            continue;
        for (const entry of readdirSync(directory, { recursive: true, withFileTypes: true })) {
            if (entry.isFile() && /^rollout-.*\.jsonl$/.test(entry.name) && (!session || entry.name.endsWith(`-${session}.jsonl`))) {
                yield { path: join(entry.parentPath, entry.name), session };
            }
        }
    }
}
export function parseSinceMs(since) {
    if (!since)
        return undefined;
    const relativeMatch = /^(\d+)([mhdw])$/i.exec(since.trim());
    if (relativeMatch) {
        const count = Number(relativeMatch[1]);
        const unit = relativeMatch[2].toLowerCase();
        const mult = unit === 'm' ? 60_000 : unit === 'h' ? 3_600_000 : unit === 'd' ? 86_400_000 : 604_800_000;
        return Date.now() - count * mult;
    }
    const parsed = Date.parse(since);
    if (!Number.isFinite(parsed))
        throw new InputError(`Invalid --since value: ${since}`);
    return parsed;
}
export function serializeCompact(value) {
    if (typeof value === 'string')
        return value;
    try {
        return JSON.stringify(value);
    }
    catch {
        return String(value);
    }
}
export function clipText(text, max = 300, matchIndex = 0) {
    const normalized = text.replace(/\s+/g, ' ').trim();
    if (normalized.length <= max)
        return { snippet: normalized, truncated: false };
    const start = matchIndex > 60 ? Math.max(0, Math.min(matchIndex - 60, normalized.length - max)) : 0;
    const slice = normalized.slice(start, start + max);
    const snippet = (start > 0 ? '…' : '') + slice + (start + max < normalized.length ? '…' : '');
    return { snippet, truncated: true };
}
async function inspectHostTranscript(host, transcript, root, size, allProjects, requireClaudeChat = false) {
    if (host === 'agy') {
        return transcript.session ? { session: transcript.session, cwd: transcript.cwd } : undefined;
    }
    if (host === 'codex') {
        for await (const { row } of transcriptRows(transcript.path, 0, size)) {
            const header = row?.type === 'session_meta' ? objectRecord(row.payload) : undefined;
            if (header && readableText(header.id) &&
                (transcript.session === undefined || transcript.session === header.id) &&
                (allProjects || projectContains(root, header.cwd)) &&
                objectRecord(header.source)?.subagent === undefined) {
                return { session: header.id, cwd: readableText(header.cwd) ? header.cwd : undefined };
            }
            return undefined;
        }
        return undefined;
    }
    for await (const { row } of transcriptRows(transcript.path, 0, size)) {
        if (!row || (requireClaudeChat && !claudeChat(row)) || !readableText(row.sessionId) || !readableText(row.cwd))
            continue;
        if ((transcript.session === undefined || row.sessionId === transcript.session) &&
            (allProjects || projectContains(root, row.cwd))) {
            return { session: row.sessionId, cwd: row.cwd };
        }
        return undefined;
    }
    return undefined;
}
export async function discoverHostTranscripts(root, options = {}) {
    const resolvedRoot = realpathSync(root);
    const hosts = options.hosts?.length ? options.hosts : memoryHosts;
    const allProjects = Boolean(options.allProjects);
    const refs = [];
    for (const host of hosts) {
        for (const transcript of savedTranscripts(host, resolvedRoot, options.session, allProjects)) {
            const info = statSync(transcript.path, { throwIfNoEntry: false });
            if (!info?.isFile())
                continue;
            let matched;
            try {
                matched = await inspectHostTranscript(host, transcript, resolvedRoot, info.size, allProjects, Boolean(options.requireClaudeChat));
            }
            catch (error) {
                if (options.onError === 'throw')
                    throw error;
                warnTranscriptError('Skipping unreadable transcript header', transcript.path, error);
                continue;
            }
            if (!matched)
                continue;
            refs.push({
                host,
                session: matched.session,
                ...(matched.cwd ? { cwd: matched.cwd } : {}),
                path: transcript.path,
                size: info.size,
                mtimeMs: info.mtimeMs,
            });
        }
    }
    return refs;
}
export async function locateHostConversation(root, session, hosts) {
    const matches = await discoverHostTranscripts(root, {
        hosts,
        session,
        onError: 'throw',
        requireClaudeChat: true,
    });
    const byHost = new Map();
    for (const ref of matches) {
        if (!byHost.has(ref.host))
            byHost.set(ref.host, ref);
    }
    const unique = [...byHost.values()];
    if (!unique.length)
        throw new NotFoundError(`Conversation is unavailable in this project: ${session}`);
    if (unique.length > 1)
        throw new InputError('Conversation exists in more than one host; specify --host');
    return unique[0];
}
/** 遍历单条宿主对话消息，并在同一处处理 Codex 回合完成事件的重复去重。 */
export async function* iterHostConversationMessages(host, path, session, size) {
    let previous;
    for await (const entry of transcriptRows(path, 0, size)) {
        const completed = host === 'codex' ? codexCompletedMessage(entry, session, path) : undefined;
        const item = host === 'codex' ? completed ?? codexMessage(entry, session, path)
            : host === 'claude' ? claudeMessage(entry, session, path)?.item : agyMessage(entry, session, path)?.item;
        if (!item?.content.trim())
            continue;
        const repeated = Boolean(completed && previous?.role === 'assistant' && previous.content === completed.content);
        if (!repeated)
            previous = item;
        yield { item, completed: Boolean(completed), repeated };
    }
}
function makeHistoryEntry(partial, explicitError = false) {
    return {
        ...partial,
        signals: detectEntrySignals(partial.role, partial.content, explicitError, partial.kind),
    };
}
function parseCodexRow(entry, session, path, includeTools, previousAssistant) {
    const { row, start } = entry;
    const timestamp = readableText(row?.timestamp) ? row.timestamp : new Date(0).toISOString();
    const completed = codexCompletedMessage(entry, session, path);
    if (completed) {
        if (previousAssistant === completed.content)
            return { items: [], nextAssistant: previousAssistant };
        return {
            items: [makeHistoryEntry({
                    id: completed.id, host: 'codex', session, role: 'assistant', kind: 'message',
                    timestamp: String(completed.timestamp), content: completed.content, location: { path, byteOffset: start },
                })],
            nextAssistant: completed.content,
        };
    }
    const msg = codexMessage(entry, session, path);
    if (msg) {
        return {
            items: [makeHistoryEntry({
                    id: msg.id, host: 'codex', session, role: msg.role === 'user' ? 'user' : 'assistant', kind: 'message',
                    timestamp: String(msg.timestamp), content: msg.content, location: { path, byteOffset: start },
                })],
            nextAssistant: msg.role === 'assistant' ? msg.content : previousAssistant,
        };
    }
    if (!includeTools)
        return { items: [], nextAssistant: previousAssistant };
    const payload = objectRecord(row?.payload);
    if (row?.type === 'response_item' && (payload?.type === 'function_call' || payload?.type === 'custom_tool_call')) {
        const toolName = readableText(payload.name) ? payload.name : 'tool';
        const argsText = payload.arguments !== undefined ? serializeCompact(payload.arguments)
            : payload.input !== undefined ? serializeCompact(payload.input) : '';
        const content = [toolName, argsText].filter(Boolean).join(' ');
        return {
            items: [makeHistoryEntry({
                    id: `codex:${session}:${start}:call`, host: 'codex', session, role: 'tool', kind: 'tool_call',
                    timestamp, content, toolName, location: { path, byteOffset: start },
                })],
            nextAssistant: previousAssistant,
        };
    }
    if (row?.type === 'response_item' && (payload?.type === 'function_call_output' || payload?.type === 'custom_tool_call_output')) {
        const outText = payload.output !== undefined ? serializeCompact(payload.output) : '';
        if (!outText.trim())
            return { items: [], nextAssistant: previousAssistant };
        const signals = detectEntrySignals('tool', outText);
        const isErr = signals.includes('tool_or_runtime_error');
        return {
            items: [makeHistoryEntry({
                    id: `codex:${session}:${start}:out`, host: 'codex', session,
                    role: isErr ? 'error' : 'tool', kind: isErr ? 'error' : 'tool_result',
                    timestamp, content: outText, location: { path, byteOffset: start },
                }, isErr)],
            nextAssistant: previousAssistant,
        };
    }
    if (row?.type === 'event_msg' && payload?.type === 'turn_aborted') {
        const reason = readableText(payload.reason) ? payload.reason : 'Turn aborted';
        return {
            items: [makeHistoryEntry({
                    id: `codex:${session}:${start}:abort`, host: 'codex', session, role: 'error', kind: 'error',
                    timestamp, content: reason, location: { path, byteOffset: start },
                }, true)],
            nextAssistant: previousAssistant,
        };
    }
    return { items: [], nextAssistant: previousAssistant };
}
function parseClaudeRow(entry, session, path, includeTools) {
    const { row, start } = entry;
    if (!row || row.sessionId !== session || row.isSidechain || row.isMeta || row.isCompactSummary)
        return [];
    const timestamp = readableText(row.timestamp) ? row.timestamp : new Date(0).toISOString();
    const baseId = `claude:${session}:${readableText(row.uuid) ? row.uuid : start}`;
    if (row.isApiErrorMessage) {
        const message = objectRecord(row.message);
        const text = typeof message?.content === 'string' ? message.content : serializeCompact(row.error ?? message ?? 'API error');
        return [makeHistoryEntry({
                id: `${baseId}:api-error`, host: 'claude', session, role: 'error', kind: 'error',
                timestamp, content: text, location: { path, byteOffset: start },
            }, true)];
    }
    if (row.type !== 'user' && row.type !== 'assistant')
        return [];
    const message = objectRecord(row.message);
    if (message?.role !== row.type)
        return [];
    const parts = message.content;
    const isUser = row.type === 'user';
    if (typeof parts === 'string') {
        const content = isUser ? stripInjectedHostContext(parts) : parts;
        if (!content.trim())
            return [];
        return [makeHistoryEntry({
                id: baseId, host: 'claude', session, role: row.type, kind: 'message',
                timestamp, content, location: { path, byteOffset: start },
            })];
    }
    if (!Array.isArray(parts))
        return [];
    const items = [];
    const textContent = messageText(parts, 'text', isUser);
    if (textContent.trim()) {
        items.push(makeHistoryEntry({
            id: baseId, host: 'claude', session, role: row.type, kind: 'message',
            timestamp, content: textContent, location: { path, byteOffset: start },
        }));
    }
    if (!includeTools)
        return items;
    parts.forEach((part, index) => {
        if (!part || typeof part !== 'object')
            return;
        if (part.type === 'tool_use') {
            const toolName = readableText(part.name) ? part.name : 'tool';
            const content = [toolName, part.input !== undefined ? serializeCompact(part.input) : ''].filter(Boolean).join(' ');
            items.push(makeHistoryEntry({
                id: `${baseId}:tool:${index}`, host: 'claude', session, role: 'tool', kind: 'tool_call',
                timestamp, content, toolName, location: { path, byteOffset: start },
            }));
        }
        else if (part.type === 'tool_result') {
            const text = typeof part.content === 'string' ? part.content : serializeCompact(part.content ?? '');
            if (!text.trim())
                return;
            const isErr = part.is_error === true || detectEntrySignals('tool', text).includes('tool_or_runtime_error');
            items.push(makeHistoryEntry({
                id: `${baseId}:result:${index}`, host: 'claude', session,
                role: isErr ? 'error' : 'tool', kind: isErr ? 'error' : 'tool_result',
                timestamp, content: text, location: { path, byteOffset: start },
            }, isErr));
        }
    });
    return items;
}
function parseAgyRow(entry, session, path, includeTools) {
    const { row, start } = entry;
    if (!row || typeof row.step_index !== 'number' || !Number.isSafeInteger(row.step_index))
        return [];
    const timestamp = readableText(row.created_at) ? row.created_at : new Date(0).toISOString();
    const baseId = `agy:${session}:${row.step_index}`;
    const items = [];
    if (row.status === 'ERROR') {
        const errText = readableText(row.content) ? row.content
            : row.error !== undefined ? serializeCompact(row.error) : `Step ${row.step_index} ERROR`;
        items.push(makeHistoryEntry({
            id: `${baseId}:error`, host: 'agy', session, role: 'error', kind: 'error',
            timestamp, content: errText, location: { path, byteOffset: start },
        }, true));
        return items;
    }
    const msg = agyMessage(entry, session, path)?.item;
    if (msg) {
        items.push(makeHistoryEntry({
            id: msg.id, host: 'agy', session, role: msg.role === 'user' ? 'user' : 'assistant', kind: 'message',
            timestamp: msg.timestamp, content: msg.content, location: { path, byteOffset: start },
        }));
    }
    if (includeTools && Array.isArray(row.tool_calls)) {
        row.tool_calls.forEach((call, index) => {
            if (!call || typeof call !== 'object')
                return;
            const record = call;
            const toolName = readableText(record.name) ? record.name
                : readableText(record.tool_name) ? record.tool_name : 'tool';
            const argsVal = record.arguments ?? record.args ?? record.input;
            const content = [toolName, argsVal !== undefined ? serializeCompact(argsVal) : ''].filter(Boolean).join(' ');
            items.push(makeHistoryEntry({
                id: `${baseId}:tool:${index}`, host: 'agy', session, role: 'tool', kind: 'tool_call',
                timestamp, content, toolName, location: { path, byteOffset: start },
            }));
        });
    }
    if (includeTools && (row.type === 'TOOL_RESPONSE' || row.source === 'TOOL') && readableText(row.content)) {
        const isErr = detectEntrySignals('tool', row.content).includes('tool_or_runtime_error');
        items.push(makeHistoryEntry({
            id: `${baseId}:result`, host: 'agy', session,
            role: isErr ? 'error' : 'tool', kind: isErr ? 'error' : 'tool_result',
            timestamp, content: row.content, location: { path, byteOffset: start },
        }, isErr));
    }
    return items;
}
export async function readHostHistoryEntries(ref, options = {}) {
    const fromOffset = options.fromOffset ?? 0;
    const includeTools = options.includeTools ?? true;
    const entries = [];
    let lastOffset = fromOffset;
    let previousAssistant;
    for await (const row of transcriptRows(ref.path, fromOffset, ref.size)) {
        lastOffset = row.end;
        if (ref.host === 'codex') {
            const parsed = parseCodexRow(row, ref.session, ref.path, includeTools, previousAssistant);
            previousAssistant = parsed.nextAssistant;
            entries.push(...parsed.items);
        }
        else if (ref.host === 'claude') {
            entries.push(...parseClaudeRow(row, ref.session, ref.path, includeTools));
        }
        else {
            entries.push(...parseAgyRow(row, ref.session, ref.path, includeTools));
        }
    }
    return { entries, lastOffset };
}
