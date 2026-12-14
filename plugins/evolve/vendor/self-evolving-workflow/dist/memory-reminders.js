import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { evolvePath, InputError, openDb, stripBom, writeJsonAtomic } from './common.js';
import { memoryModelSettings } from './memory-config.js';
import { withMemoryFileTransaction } from './memory-file-lock.js';
import { readMemoryHookJobs } from './memory-hook-jobs.js';
import { closeoutDbPath } from './wiki-change.js';
import { evolveSessionReceipt, nativeCloseoutProject, readEvolveSessions, readNativeCloseoutJobs, sessionEvolveSignals } from './runtime/session-queries.js';
const MAX_ACTIVE_REMINDERS = 20;
export const CORRECTION_PATTERN = /(?:不对|不是这样|搞错了|做错了|不要再|别再|重新来|为什么还是|没生效|漏掉了|你忘了|\b(?:wrong|incorrect|stop doing|instead|still failing|not working|forgot to|missed)\b)/i;
export const ERROR_PATTERN = /(?:SyntaxError|TypeError|ReferenceError|ENOENT|SQLITE_|unable to open database|timed out|HTTP 5\d\d|\bexit(?:ed)? with code [1-9]|\bError:\s|\bfatal:\s)/i;
const CLOSEOUT_PATTERN = /(?:修复了|已解决|根因|真正原因|最佳实践|约束|规范|教训|踩坑|\b(?:root cause|workaround|invariant|fixed the|lesson learned)\b)/i;
const INJECTED_WRAPPER_TAGS = [
    'INSTRUCTIONS',
    'environment_context',
    'recommended_plugins',
    'permissions instructions',
    'collaboration_mode',
    'skills_instructions',
    'user_instructions',
    'turn_aborted',
    'system-reminder',
    'system_instruction',
    'local-command-caveat',
];
const INJECTED_TAG_GROUP = INJECTED_WRAPPER_TAGS.join('|');
const CLOSED_INJECTED_BLOCK_RE = new RegExp(`(?:^|\\r?\\n)[ \\t]*(?:# AGENTS\\.md instructions(?:\\s+for\\b[^\\r\\n]*)?\\s*)?<(${INJECTED_TAG_GROUP})>[\\s\\S]*?<\\/\\1>[ \\t]*(?=\\r?\\n|$)`, 'g');
const INJECTED_HEAD_RE = new RegExp(`^(?:# AGENTS\\.md instructions(?:\\s+for\\s|\\s*(?:\\r?\\n\\s*)?<INSTRUCTIONS>|\\s*\\r?\\n\\s*These AGENTS\\.md instructions\\b|\\s*$)|<(?:${INJECTED_TAG_GROUP})>)`);
const STANDALONE_EVOLVE_REMINDER_RE = /^\[Evolve Knowledge & Self-Evolution Reminder\](?:\r?\n[ \t]*-[^\r\n]*)*\s*$/;
const EMBEDDED_EVOLVE_REMINDER_RE = /(?:^|\r?\n)\[Evolve Knowledge & Self-Evolution Reminder\](?:\r?\n[ \t]*-[^\r\n]*)*/g;
const EVOLVE_REMINDER_HEAD_RE = /^\[Evolve Knowledge & Self-Evolution Reminder\](?:\s|$)/;
/**
 * 识别宿主在用户消息通道注入的系统指令、环境上下文或 Evolve 会话启动提醒，避免误判为真实用户输入。
 */
export function isInjectedHostPromptText(text) {
    const trimmed = text.trimStart();
    if (!trimmed)
        return false;
    return INJECTED_HEAD_RE.test(trimmed) || EVOLVE_REMINDER_HEAD_RE.test(trimmed);
}
/**
 * 从用户输入文本中剥离 Codex / Claude / Agy 注入的 AGENTS.md、环境块及独立会话提醒，保留真实用户输入。
 */
export function stripInjectedHostContext(text) {
    if (!text)
        return '';
    let result = text.replace(CLOSED_INJECTED_BLOCK_RE, '');
    const modified = result !== text;
    if (modified)
        result = result.trim();
    const trimmed = result.trimStart();
    if (!trimmed)
        return '';
    if (INJECTED_HEAD_RE.test(trimmed) || STANDALONE_EVOLVE_REMINDER_RE.test(trimmed))
        return '';
    return modified ? result : text;
}
function stripSignalNoise(text, isUser) {
    const base = isUser ? stripInjectedHostContext(text) : text;
    if (!base)
        return '';
    const cleaned = base.replace(EMBEDDED_EVOLVE_REMINDER_RE, '').trim();
    return cleaned;
}
/** 对单条消息或工具输出执行确定性信号标签识别；不对 assistant 文本、tool_call 入参或宿主注入上下文误报。 */
export function detectEntrySignals(role, content, explicitError = false, kind) {
    const signals = [];
    if (role === 'user') {
        const cleaned = stripSignalNoise(content, true);
        if (cleaned && CORRECTION_PATTERN.test(cleaned))
            signals.push('user_correction');
    }
    const isToolOutput = kind === 'tool_result' || (kind === undefined && role === 'tool');
    if (explicitError || role === 'error' || (isToolOutput && ERROR_PATTERN.test(content))) {
        signals.push('tool_or_runtime_error');
    }
    return signals;
}
export function remindersPath(root) {
    return evolvePath(root, 'pending-reminders.json');
}
function loadStore(root) {
    const path = remindersPath(root);
    if (!existsSync(path))
        return { schema_version: 'evolve-reminders/1.0', items: [] };
    try {
        const parsed = JSON.parse(stripBom(readFileSync(path, 'utf8')));
        if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.items)) {
            throw new InputError(`Invalid reminders file: ${path}`);
        }
        return {
            schema_version: 'evolve-reminders/1.0',
            items: parsed.items.filter(item => !isInjectedHostPromptText(String(item?.summary ?? ''))),
        };
    }
    catch (error) {
        console.warn(`[memory-reminders] Resetting unreadable reminders file (${path}): ${error instanceof Error ? error.message : String(error)}`);
        return { schema_version: 'evolve-reminders/1.0', items: [] };
    }
}
function saveStore(root, store) {
    writeJsonAtomic(remindersPath(root), store);
}
function summarize(text) {
    const singleLine = text.replace(/\s+/g, ' ').trim();
    return singleLine.length > 120 ? singleLine.slice(0, 117) + '...' : singleLine;
}
function stableId(parts) {
    return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 16);
}
/**
 * 确定性扫描单批对话中的纠正、重复失败与沉淀候选信号，不依赖 LLM 响应。
 */
export function recordConversationSignals(root, params) {
    const { host, session, messages, errorCount = 0 } = params;
    const cleanedMessages = messages
        .map(item => ({
        ...item,
        content: item.role === 'tool' ? item.content : stripSignalNoise(item.content, item.role === 'user'),
    }))
        .filter(item => item.content.trim().length > 0);
    if (!cleanedMessages.length && errorCount < 2)
        return [];
    const corrections = cleanedMessages.filter(item => item.role === 'user' && CORRECTION_PATTERN.test(item.content));
    const errors = cleanedMessages.filter(item => item.role === 'tool' && ERROR_PATTERN.test(item.content));
    const closeouts = cleanedMessages.filter(item => item.content.trim().length >= 25 && CLOSEOUT_PATTERN.test(item.content));
    const created = [];
    const now = new Date().toISOString();
    const projectFlag = '--project <project-id>';
    if (corrections.length > 0 || errorCount >= 2 || (errors.length > 0 && cleanedMessages.length >= 2)) {
        const signals = [
            ...(corrections.length > 0 ? ['user_correction'] : []),
            ...(errorCount >= 2 || errors.length > 0 ? ['tool_or_runtime_error'] : []),
        ];
        const evidence = [...corrections, ...errors].slice(0, 4);
        const id = stableId(['evolve_signal', host, session, ...signals, ...evidence.map(item => item.id)]);
        const anchor = evidence[0]?.content ?? `${errorCount} error steps recorded`;
        created.push({
            id,
            kind: 'evolve_signal',
            session_id: session,
            host,
            summary: summarize(anchor),
            signals,
            evidence_ids: evidence.map(item => item.id),
            recommended_command: `evolve kb harvest conversation ${session} --host ${host} ${projectFlag}`,
            created_at: now,
        });
    }
    if (closeouts.length > 0) {
        const evidence = closeouts.slice(0, 4);
        const id = stableId(['closeout_candidate', host, session, ...evidence.map(item => item.id)]);
        created.push({
            id,
            kind: 'closeout_candidate',
            session_id: session,
            host,
            summary: summarize(evidence[0].content),
            signals: ['reusable_finding'],
            evidence_ids: evidence.map(item => item.id),
            recommended_command: `evolve kb harvest conversation ${session} --host ${host} ${projectFlag}`,
            created_at: now,
        });
    }
    if (!created.length)
        return [];
    return withMemoryFileTransaction(remindersPath(root), () => {
        const store = loadStore(root);
        const existingIds = new Set(store.items.map(item => item.id));
        const fresh = created.filter(item => !existingIds.has(item.id));
        if (!fresh.length)
            return [];
        const merged = [...store.items, ...fresh];
        const active = merged.filter(item => !item.acknowledged).slice(-MAX_ACTIVE_REMINDERS);
        const acked = merged.filter(item => item.acknowledged).slice(-MAX_ACTIVE_REMINDERS);
        saveStore(root, { schema_version: 'evolve-reminders/1.0', items: [...acked, ...active] });
        return fresh;
    });
}
export function readReminders(root, includeAcked = false) {
    const { items } = loadStore(root);
    return (includeAcked ? items : items.filter(item => !item.acknowledged)).map(item => ({
        ...item,
        recommended_command: item.recommended_command.replace(/^evolve closeout conversation /, 'evolve kb harvest conversation '),
    }));
}
export function acknowledgeReminders(root, id) {
    return withMemoryFileTransaction(remindersPath(root), () => {
        const store = loadStore(root);
        let acknowledged = 0;
        for (const item of store.items) {
            if (!item.acknowledged && (id === undefined || item.id === id)) {
                item.acknowledged = true;
                acknowledged++;
            }
        }
        if (acknowledged > 0)
            saveStore(root, store);
        return {
            acknowledged,
            remaining: store.items.filter(item => !item.acknowledged).length,
        };
    });
}
/**
 * 以只读方式扫描已完成但尚未进入 closeout.db 收获账本的 Evolve Session。
 */
export function findUnharvestedSessions(root) {
    const completed = readEvolveSessions(root).filter(session => session.status === 'completed');
    if (!completed.length)
        return [];
    const harvestedReceipts = new Set();
    const harvestedSessions = new Set();
    const ledger = closeoutDbPath(root);
    if (existsSync(ledger)) {
        const db = openDb(ledger, true);
        try {
            const hasTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'closeouts'").get();
            if (hasTable) {
                const columns = new Set(db.prepare('PRAGMA table_info(closeouts)').all().map(col => col.name));
                if (columns.has('session_id') && columns.has('receipt_id')) {
                    const rows = db.prepare('SELECT session_id, receipt_id FROM closeouts').all();
                    for (const row of rows) {
                        if (row.session_id)
                            harvestedSessions.add(row.session_id);
                        if (row.receipt_id)
                            harvestedReceipts.add(row.receipt_id);
                    }
                }
            }
        }
        finally {
            db.close();
        }
    }
    return completed.flatMap(session => {
        const receipt = evolveSessionReceipt(session);
        if (harvestedSessions.has(session.id) || harvestedReceipts.has(receipt.id))
            return [];
        const evolveSignals = sessionEvolveSignals(session);
        return [{
                id: session.id,
                completed_at: session.completed_at ?? session.created_at,
                has_evolve_signals: evolveSignals.length > 0,
                evolve_signals: evolveSignals,
                closeout_command: `evolve kb harvest session ${session.id} --project ${JSON.stringify(readNativeCloseoutJobs(root, session.id)[0]?.project ?? nativeCloseoutProject(root))}`,
                review_command: `evolve session review ${session.id}`,
            }];
    });
}
export function buildSessionStartNotice(root, host, currentSession) {
    const reminders = readReminders(root).filter(item => !currentSession || item.session_id !== currentSession);
    const unharvested = findUnharvestedSessions(root);
    const model = memoryModelSettings(root);
    const hasModel = Boolean(model.baseUrl && model.model);
    const lines = [];
    const jobs = readMemoryHookJobs(root);
    const failedJobs = jobs.filter(job => job.state === 'failed');
    const activeJobs = jobs.filter(job => job.state === 'pending' || job.state === 'running');
    const closeouts = readNativeCloseoutJobs(root);
    const failedCloseouts = closeouts.filter(job => job.state === 'failed');
    if (failedCloseouts.length)
        lines.push(`- Knowledge closeout failed (${failedCloseouts.length}): ${failedCloseouts.slice(-3).map(job => job.session_id).join(', ')}. Inspect \`evolve kb closeouts\` and retry with \`evolve kb harvest pending\` after resolving the cause.`);
    if (failedJobs.length > 0) {
        const summary = failedJobs.slice(-3).map(job => `[${job.session}] ${summarize(job.last_error ?? 'Extraction failed')}`).join(' | ');
        lines.push(`- Memory extraction failed (${failedJobs.length}): ${summary}. Inspect \`evolve kb hook-jobs\`, then retry with \`evolve kb hook-jobs retry\`.`);
    }
    if (activeJobs.length > 0) {
        lines.push(`- Memory extraction pending or running (${activeJobs.length}). Inspect progress with \`evolve kb hook-jobs\`.`);
    }
    const evolveReminders = reminders.filter(item => item.kind === 'evolve_signal').slice(-3);
    const closeoutReminders = reminders.filter(item => item.kind === 'closeout_candidate').slice(-3);
    if (unharvested.length > 0) {
        const first = unharvested[0];
        const summary = unharvested.slice(0, 3).map(item => item.has_evolve_signals ? `${item.id} (${item.evolve_signals.join(', ')})` : item.id).join('; ');
        const flagged = unharvested.find(s => s.has_evolve_signals);
        lines.push(`- Pending Evolve session closeout (${unharvested.length}): ${summary}. Defer \`${first.closeout_command}\`${flagged ? ` and \`${flagged.review_command}\` (\`workflow-evolve\`)` : ''} until explicit closeout or after task completion (never mid-task).`);
    }
    if (evolveReminders.length > 0) {
        lines.push(`- Self-evolution signals (${evolveReminders.length}): ${evolveReminders.map(item => `[${item.session_id}] ${item.summary}`).join(' | ')}. Consider invoking \`/workflow-evolve\` explicitly at closeout if a Skill defect is confirmed.`);
    }
    if (closeoutReminders.length > 0) {
        const candidates = closeoutReminders.map(item => `[${item.session_id}] ${item.summary} (\`${item.recommended_command}\`)`).join(' | ');
        lines.push(`- Knowledge closeout candidates (${closeoutReminders.length}): ${candidates}. Defer \`kb harvest\` until explicit closeout or confirmed final wrap-up (never during task execution); record active lessons via \`evolve kb add --kind episodic\` or dismiss with \`evolve kb reminders ack\`.`);
    }
    if (!hasModel && (reminders.length > 0 || existsSync(evolvePath(root)) || existsSync(join(root, 'wiki')))) {
        lines.push(`- Memory extraction LLM is unconfigured (\`baseUrl\` / \`model\`). Run \`evolve kb config --scope global --host ${host}\` (interactive TUI), edit \`~/.evolve/config.json\`, or set \`AGENT_MEMORY_LLM_*\`.`);
    }
    if (!lines.length)
        return undefined;
    return ['[Evolve Knowledge & Self-Evolution Reminder]', ...lines].join('\n');
}
