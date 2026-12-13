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
/** 对单条消息或工具输出执行确定性信号标签识别；不对 assistant 文本或 tool_call 入参误报错误。 */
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
