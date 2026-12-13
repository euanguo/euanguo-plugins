/**
 * merge.ts — 页面合并 / 去重（dedup 的"合并内容"部分，PRD FR-4）。
 *
 * 当本次生成的页命中一个已存在的同 slug 页时：
 *   - 目标页 locked:true（用户经 page/write 手工编辑）→ 跳过，绝不覆盖（§3.7-1 硬约束）。
 *   - 未锁定 → 合并。
 *
 * 合并策略（OQ-1 token 优化，按旧页大小分档）：
 *   1. 规则判重：候选正文已被旧页覆盖（同源重复摄取）→ 不调 LLM，仅更新 sources 并集。
 *   2. 小页（旧正文 ≤ 阈值）→ 整页重写（质量最佳，旧页小，重写成本可接受）。
 *   3. 大页（旧正文 > 阈值）→ 追加模式：只让 LLM 产出"增量片段"并追加到旧页，
 *      旧页正文原样保留。省掉重新生成整页的 output token，并避免重写时丢失旧事实。
 *
 * 合并后会重算 frontmatter 的 sources 为「旧 sources ∪ 新 sources」并集，
 * 保证 raw/rm 级联清理可用（§3.7-3）。
 */
import type { LlmClient } from "./llm.js";
export type MergeDecision = {
    action: "write";
    content: string;
} | {
    action: "skip";
    reason: string;
};
export interface MergeOptions {
    /**
     * 旧页正文字符数超过此阈值则走「追加模式」（省 output token）；
     * 否则走整页重写（质量优先）。默认 4000。
     */
    fullRewriteMaxChars?: number;
}
/** 旧页正文超过此长度切到追加模式。 */
export declare const DEFAULT_FULL_REWRITE_MAX_CHARS = 4000;
/** 合并两个 sources 列表为去重并集。 */
export declare function unionSources(oldSources: string[], newSources: string[]): string[];
/**
 * 规则判重：候选正文是否已被旧页完全覆盖（无新增信息）。
 * 保守策略——仅当归一化后的候选正文非空且整体是旧页正文的子串时才判为冗余，
 * 避免误跳过真实新信息。典型命中：同一源未改动被重复摄取。
 */
export declare function isCandidateRedundant(oldBody: string, candidateBody: string): boolean;
/**
 * 决定一个生成页面对一个已存在页应如何落盘。
 *
 * @param existingContent 已存在页的磁盘内容（null = 不存在，直接写）
 * @param candidateContent LLM 本次生成的候选页内容
 * @param llm 用于合并的客户端
 * @param options 合并行为（阈值等）
 */
export declare function mergePage(existingContent: string | null, candidateContent: string, llm: LlmClient, options?: MergeOptions): Promise<MergeDecision>;
