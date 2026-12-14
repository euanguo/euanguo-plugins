import { type MemoryHost } from './memory-config.js';
import type { ConversationMessage } from './memory.js';
export type ReminderKind = 'evolve_signal' | 'closeout_candidate';
export interface MemoryReminder {
    id: string;
    kind: ReminderKind;
    session_id: string;
    host?: MemoryHost;
    summary: string;
    signals: string[];
    evidence_ids: string[];
    recommended_command: string;
    created_at: string;
    acknowledged?: boolean;
}
export interface UnharvestedSession {
    id: string;
    completed_at: string;
    has_evolve_signals: boolean;
    evolve_signals: string[];
    closeout_command: string;
    review_command: string;
}
export declare const CORRECTION_PATTERN: RegExp;
export declare const ERROR_PATTERN: RegExp;
/**
 * 识别宿主在用户消息通道注入的系统指令、环境上下文或 Evolve 会话启动提醒，避免误判为真实用户输入。
 */
export declare function isInjectedHostPromptText(text: string): boolean;
/**
 * 从用户输入文本中剥离 Codex / Claude / Agy 注入的 AGENTS.md、环境块及独立会话提醒，保留真实用户输入。
 */
export declare function stripInjectedHostContext(text: string): string;
/** 对单条消息或工具输出执行确定性信号标签识别；不对 assistant 文本、tool_call 入参或宿主注入上下文误报。 */
export declare function detectEntrySignals(role: string, content: string, explicitError?: boolean, kind?: string): string[];
export declare function remindersPath(root: string): string;
/**
 * 确定性扫描单批对话中的纠正、重复失败与沉淀候选信号，不依赖 LLM 响应。
 */
export declare function recordConversationSignals(root: string, params: {
    host: MemoryHost;
    session: string;
    messages: ConversationMessage[];
    errorCount?: number;
}): MemoryReminder[];
export declare function readReminders(root: string, includeAcked?: boolean): MemoryReminder[];
export declare function acknowledgeReminders(root: string, id?: string): {
    acknowledged: number;
    remaining: number;
};
/**
 * 以只读方式扫描已完成但尚未进入 closeout.db 收获账本的 Evolve Session。
 */
export declare function findUnharvestedSessions(root: string): UnharvestedSession[];
export declare function buildSessionStartNotice(root: string, host: MemoryHost, currentSession?: string): string | undefined;
