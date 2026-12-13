/**
 * chunker.ts — 超长源的分块。
 *
 * 当源字符数超过模型上下文预算时，把文本切成若干块逐块处理，
 * 块间留少量重叠以保留上下文连续性（INTERFACE §6）。
 *
 * 切分单位（OQ-5 优化）：优先按 markdown 标题（`#`~`######`）边界切，
 * 让每个语义小节尽量完整地落在同一块里；超长小节再回退到按空行段落切，
 * 仍超长的段落最后硬切。避免在句子/小节中间生硬截断。
 */
export interface ChunkOptions {
    /** 单块目标字符数上限（默认 12000）。 */
    targetChars?: number;
    /** 块间重叠字符数（默认 400）。 */
    overlapChars?: number;
}
/**
 * 把文本聚合成若干块。每块尽量不超过 targetChars，按 markdown 小节边界聚合。
 *
 * @returns 块数组；输入为空返回 []，不超阈值返回单元素数组。
 */
export declare function chunkText(text: string, opts?: ChunkOptions): string[];
/** 粗略估算字符串的 token 数（保守 len/3）。用于判断是否需要分块。 */
export declare function estimateTokens(text: string): number;
