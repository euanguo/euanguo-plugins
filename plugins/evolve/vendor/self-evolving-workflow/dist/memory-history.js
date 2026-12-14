import { realpathSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { InputError, NotFoundError, pageOffset, pagination, searchLimit } from './common.js';
import { memoryHosts, memoryModelSettings } from './memory-config.js';
import { buildSessionStartNotice, recordConversationSignals } from './memory-reminders.js';
import { maybeAutoConsolidate } from './memory-consolidate.js';
import { readWikiPurpose } from './wiki.js';
import { claudeSession, claudeTurns, clipText, codexSession, codexTurns, discoverHostTranscripts, iterHostConversationMessages, locateHostConversation, objectRecord, parseSinceMs, projectContains, readableText, readAgyTurnsAndErrorCount, readHostHistoryEntries, resolveAgyTranscriptPath, savedTranscripts, warnTranscriptError, workspacePath, } from './history/transcript-adapters.js';
export { discoverHostTranscripts, parseSinceMs, readHostHistoryEntries };
const nonAgyTurnReaders = { codex: codexTurns, claude: claudeTurns };
async function importTranscript(host, transcript, { root, memory, model, allowUnconfiguredModel }) {
    const path = host === 'agy' ? resolveAgyTranscriptPath(transcript.path) : transcript.path;
    const target = { ...transcript, path };
    const info = statSync(path);
    if (!info.isFile())
        throw new InputError('Transcript must be a file');
    const session = host === 'codex' ? await codexSession(target, root, info.size)
        : host === 'claude' ? await claudeSession(target, root, info.size) : target.session;
    if (!session)
        return;
    let offset = memory.extractionOffset(host, session);
    if (host !== 'agy' && offset > info.size)
        throw new InputError('Transcript is shorter than its saved extraction offset');
    const settings = allowUnconfiguredModel ? memoryModelSettings(root) : undefined;
    const skipModel = Boolean(allowUnconfiguredModel && (!settings?.baseUrl || !settings?.model));
    let remembered = 0;
    let processed = 0;
    let errorCount = 0;
    let turns;
    if (host === 'agy') {
        const scanned = await readAgyTurnsAndErrorCount(path, session, offset, info.size);
        errorCount = scanned.errorCount;
        turns = scanned.turns;
    }
    else {
        turns = nonAgyTurnReaders[host](target, session, offset, info.size);
    }
    const mission = readWikiPurpose(root);
    for await (const turn of turns) {
        recordConversationSignals(root, { host, session, messages: turn.messages, errorCount });
        if (!skipModel && memory.extractionOffset(host, session) === offset) {
            const records = await memory.extractIncremental(turn.messages, {
                source: host, from: offset, to: turn.end, llm: model(), session, mode: 'code',
                ...(mission ? { mission } : {}),
            });
            if (records) {
                remembered += records.length;
                processed++;
            }
        }
        offset = turn.end;
    }
    if (remembered > 0) {
        try {
            await maybeAutoConsolidate(memory, {
                telemetryRoot: root,
                scope: 'project',
                throttleKey: `${root}:hook`,
            });
        }
        catch (error) {
            console.warn(`[evolve:memory] Auto-consolidation after hook skipped: ${error instanceof Error ? error.message : String(error)}`);
        }
    }
    return { session, processed, remembered };
}
export function memoryHookTarget(host, input, projectRoot) {
    const event = objectRecord(input);
    const root = realpathSync(projectRoot);
    const candidateCwd = event?.cwd ?? (Array.isArray(event?.workspacePaths) ? event.workspacePaths[0] : undefined);
    const cwd = typeof candidateCwd === 'string' ? workspacePath(candidateCwd) ?? candidateCwd : candidateCwd;
    if (!projectContains(root, cwd))
        return;
    if (host === 'agy') {
        if (readableText(event?.conversationId) && readableText(event.transcriptPath) && !event.error) {
            return { session: event.conversationId, path: resolveAgyTranscriptPath(resolve(root, event.transcriptPath)) };
        }
        return;
    }
    if (event?.hook_event_name === 'Stop' && readableText(event.transcript_path) && readableText(event.session_id)) {
        return {
            session: event.session_id,
            path: resolve(root, event.transcript_path),
            ...(readableText(event.last_assistant_message) ? { lastAssistant: event.last_assistant_message } : {}),
        };
    }
}
export async function handleMemoryHook(host, input, options) {
    const root = realpathSync(options.root);
    const target = memoryHookTarget(host, input, root);
    if (target)
        await importTranscript(host, target, { ...options, root });
    return host === 'agy' ? { decision: 'stop' } : {};
}
export function handleSessionStartHook(host, input, options) {
    const event = objectRecord(input);
    const root = realpathSync(options.root);
    const candidateCwd = event?.cwd ?? (Array.isArray(event?.workspacePaths) ? event.workspacePaths[0] : undefined);
    if (candidateCwd !== undefined && !projectContains(root, workspacePath(String(candidateCwd)) ?? candidateCwd)) {
        return {};
    }
    const currentSession = readableText(event?.conversationId) ? event.conversationId
        : readableText(event?.session_id) ? event.session_id : undefined;
    const notice = buildSessionStartNotice(root, host, currentSession);
    if (!notice)
        return {};
    if (host === 'agy') {
        return { injectSteps: [{ systemMessage: { systemMessage: notice } }] };
    }
    return {
        systemMessage: notice,
        hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: notice },
    };
}
export async function listAgentHistory(options) {
    const limit = searchLimit(options.limit ?? 20);
    const sinceMs = parseSinceMs(options.since);
    const refs = await discoverHostTranscripts(options.root, {
        hosts: options.hosts,
        session: options.session,
        allProjects: options.allProjects,
    });
    const summaries = [];
    for (const ref of refs) {
        const fallbackTime = new Date(ref.mtimeMs).toISOString();
        if (sinceMs !== undefined && ref.mtimeMs < sinceMs)
            continue;
        let entries;
        try {
            ({ entries } = await readHostHistoryEntries(ref, { includeTools: true }));
        }
        catch (error) {
            warnTranscriptError('Failed to summarize transcript', ref.path, error);
            continue;
        }
        if (!entries.length)
            continue;
        const signals = [...new Set(entries.flatMap(item => item.signals))];
        if (options.signalsOnly && !signals.length)
            continue;
        const firstUser = entries.find(item => item.role === 'user' && item.kind === 'message');
        const startedAt = entries[0]?.timestamp;
        const updatedAt = entries.at(-1)?.timestamp ?? fallbackTime;
        const updatedMs = Date.parse(updatedAt);
        if (sinceMs !== undefined && Number.isFinite(updatedMs) && updatedMs < sinceMs)
            continue;
        summaries.push({
            host: ref.host,
            session: ref.session,
            ...(ref.cwd ? { cwd: ref.cwd } : {}),
            path: ref.path,
            ...(startedAt ? { started_at: startedAt } : {}),
            updated_at: updatedAt,
            ...(firstUser ? { title: clipText(firstUser.content, 100).snippet } : {}),
            message_count: entries.filter(item => item.kind === 'message').length,
            tool_count: entries.filter(item => item.kind === 'tool_call' || item.kind === 'tool_result').length,
            error_count: entries.filter(item => item.role === 'error').length,
            signals,
        });
    }
    summaries.sort((left, right) => right.updated_at.localeCompare(left.updated_at));
    return summaries.slice(0, limit);
}
export async function searchAgentHistory(options) {
    const limit = searchLimit(options.limit ?? 20);
    const page = options.page ?? 1;
    const offset = pageOffset(page, limit);
    const sinceMs = parseSinceMs(options.since);
    const includeTools = options.includeTools ?? true;
    const queryText = options.query?.trim() ?? '';
    if (!queryText && !options.signalsOnly && !options.skill && !options.session && !options.roles?.length) {
        throw new InputError('Provide a search query, --signals-only, --role, --skill, or --session');
    }
    let regex;
    if (queryText && options.regex) {
        try {
            regex = new RegExp(queryText, 'i');
        }
        catch {
            throw new InputError(`Invalid search regex: ${queryText}`);
        }
    }
    const needle = queryText.toLowerCase();
    const skillNeedle = options.skill?.trim().toLowerCase();
    const refs = await discoverHostTranscripts(options.root, {
        hosts: options.hosts,
        session: options.session,
        allProjects: options.allProjects,
    });
    const hits = [];
    for (const ref of refs) {
        let entries;
        try {
            ({ entries } = await readHostHistoryEntries(ref, { includeTools }));
        }
        catch (error) {
            warnTranscriptError('Skipping corrupt transcript during history search', ref.path, error);
            continue;
        }
        for (const entry of entries) {
            if (options.roles?.length && !options.roles.includes(entry.role))
                continue;
            if (sinceMs !== undefined) {
                const ts = Date.parse(entry.timestamp);
                if (Number.isFinite(ts) && ts < sinceMs)
                    continue;
            }
            if (options.signalsOnly && entry.signals.length === 0 && entry.role !== 'error')
                continue;
            if (skillNeedle && !entry.content.toLowerCase().includes(skillNeedle))
                continue;
            let matchIdx = 0;
            if (queryText) {
                if (regex) {
                    const found = regex.exec(entry.content);
                    if (!found)
                        continue;
                    matchIdx = found.index;
                }
                else {
                    const idx = entry.content.toLowerCase().indexOf(needle);
                    if (idx < 0)
                        continue;
                    matchIdx = idx;
                }
            }
            const { snippet, truncated } = clipText(entry.content, 300, matchIdx);
            hits.push({
                host: entry.host,
                session: entry.session,
                anchor: entry.id,
                role: entry.role,
                kind: entry.kind,
                timestamp: entry.timestamp,
                ...(entry.toolName ? { toolName: entry.toolName } : {}),
                ...(entry.signals.length ? { signals: entry.signals } : {}),
                snippet,
                truncated,
            });
        }
    }
    hits.sort((left, right) => right.timestamp.localeCompare(left.timestamp));
    const paged = hits.slice(offset, offset + limit);
    return {
        total: hits.length,
        results: paged,
        pagination: pagination(page, limit, offset + limit < hits.length),
    };
}
export async function showAgentHistory(options) {
    const limit = searchLimit(options.limit ?? 20);
    const refs = await discoverHostTranscripts(options.root, {
        hosts: options.host ? [options.host] : memoryHosts,
        session: options.session,
        allProjects: options.allProjects,
    });
    if (!refs.length)
        throw new NotFoundError(`Conversation is unavailable in this project: ${options.session}`);
    if (refs.length > 1)
        throw new InputError('Conversation exists in more than one host; specify --host');
    const ref = refs[0];
    const { entries } = await readHostHistoryEntries(ref, { includeTools: options.includeTools ?? true });
    if (options.anchor) {
        const context = options.context ?? 5;
        if (!Number.isInteger(context) || context < 0 || context > 50) {
            throw new InputError('context must be an integer between 0 and 50');
        }
        const idx = entries.findIndex(item => item.id === options.anchor || item.id.startsWith(options.anchor));
        if (idx < 0)
            throw new NotFoundError(`History anchor not found in session ${options.session}: ${options.anchor}`);
        const start = Math.max(0, idx - context);
        const end = Math.min(entries.length, idx + context + 1);
        return {
            host: ref.host,
            session: ref.session,
            path: ref.path,
            anchor: entries[idx].id,
            total: entries.length,
            range: { start, end },
            entries: entries.slice(start, end),
        };
    }
    const page = options.page ?? 1;
    const offset = pageOffset(page, limit);
    return {
        host: ref.host,
        session: ref.session,
        path: ref.path,
        total: entries.length,
        pagination: pagination(page, limit, offset + limit < entries.length),
        entries: entries.slice(offset, offset + limit),
    };
}
export async function readMemoryConversation(target, options) {
    const limit = searchLimit(options.limit);
    if (options.page !== undefined)
        pageOffset(options.page, limit);
    const memory = options.memory.get(target);
    const session = memory?.session ?? target;
    if (!session)
        throw new NotFoundError('Memory has no conversation session');
    const sources = memory ? options.memory.sources(memory.id) : [];
    const anchor = sources.find(source => source.role === 'user')?.id ?? sources[0]?.id ?? memory?.sourceMessageIds[0];
    const hint = memoryHosts.find(host => anchor?.startsWith(`${host}:`));
    const selected = options.host ?? hint;
    const { host, path, size } = await locateHostConversation(realpathSync(options.root), session, selected ? [selected] : memoryHosts);
    let page = options.page ?? (anchor ? undefined : 1);
    let anchorPage;
    let messages = [];
    const firstPage = [];
    let count = 0;
    let hasNext = false;
    for await (const { item, repeated } of iterHostConversationMessages(host, path, session, size)) {
        // Codex 的回合完成事件有时复述上一条回复；其来源 ID 仍可锚定到同一页。
        const position = repeated ? count - 1 : count;
        const currentPage = Math.floor(position / limit) + 1;
        if (!repeated && page === undefined && position % limit === 0)
            messages = [];
        if (item.id === anchor) {
            anchorPage = currentPage;
            page ??= currentPage;
        }
        if (repeated)
            continue;
        if (page !== undefined && currentPage > page) {
            hasNext = true;
            break;
        }
        count++;
        if (count <= limit)
            firstPage.push(item);
        if (page === undefined || currentPage === page)
            messages.push(item);
    }
    if (page === undefined) {
        page = 1;
        messages = firstPage;
        hasNext = count > limit;
    }
    return {
        host,
        session,
        ...(memory && { memoryId: memory.id }),
        ...(anchor && { anchor: { messageId: anchor, page: anchorPage ?? null } }),
        pagination: pagination(page, limit, hasNext),
        messages,
    };
}
export async function readHostConversationMessages(root, session, host) {
    const located = await locateHostConversation(realpathSync(root), session, host ? [host] : memoryHosts);
    const messages = [];
    for await (const { item, repeated } of iterHostConversationMessages(located.host, located.path, session, located.size)) {
        if (!repeated)
            messages.push(item);
    }
    return { host: located.host, session, path: located.path, messages };
}
export async function syncMemoryHost(host, options, session) {
    const root = realpathSync(options.root);
    const sessions = new Set();
    const failures = [];
    let processed = 0;
    let remembered = 0;
    try {
        for (const transcript of savedTranscripts(host, root, session)) {
            try {
                const result = await importTranscript(host, transcript, { ...options, root });
                if (!result)
                    continue;
                sessions.add(result.session);
                processed += result.processed;
                remembered += result.remembered;
            }
            catch (error) {
                failures.push({ path: transcript.path, error: error instanceof Error ? error.message : String(error) });
            }
        }
    }
    catch (error) {
        failures.push({ path: host, error: error instanceof Error ? error.message : String(error) });
    }
    return { sessions: sessions.size, processed, remembered, failures };
}
