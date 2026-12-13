/**
 * file-protocol.ts — 解析 LLM 输出的 FILE 块协议并校验落盘路径。
 *
 * LLM 不能自由写文件；它输出带边界标记的文本协议，由我们解析后落盘：
 *
 *   <<<FILE path="wiki/sources/redis.md">>>
 *   ---
 *   type: source
 *   ...
 *   ---
 *   正文...
 *   <<<END>>>
 *
 * 一次响应可含多个 FILE 块。解析要容错（INTERFACE §5.1 / §7）：
 *   - 丢弃未闭合块（截断/超 token 时常见）。
 *   - 非法 path（非 wiki/ 内、含 ..、绝对路径）跳过并记录，不抛错。
 */
export interface ParsedFile {
    /** 规范化后的相对路径，保证位于 wiki/ 内（如 "wiki/entities/redis.md"）。 */
    path: string;
    /** 文件完整内容（含 frontmatter）。 */
    content: string;
}
export interface ParseResult {
    files: ParsedFile[];
    /** 被跳过/丢弃的块的原因，用于日志与调试。 */
    warnings: string[];
}
/**
 * 校验并规范化 FILE 块声明的 path。
 * 返回规范化路径（POSIX 风格、wiki/ 前缀）或 null（非法，应跳过）。
 *
 * 规则：
 *   - 必须是相对路径（拒绝绝对路径 / 盘符）。
 *   - 拆分后任一段不得为 ".." 或 "."（防穿越）。
 *   - 规范化后必须以 "wiki/" 开头（只允许写 wiki/**）。
 */
export declare function normalizeWikiPath(raw: string): string | null;
/**
 * 解析一段 LLM 输出文本，提取所有合法的 FILE 块。
 *
 * @param text LLM 原始响应文本
 * @returns 合法文件列表 + 警告（被跳过的块）
 */
export declare function parseFileBlocks(text: string): ParseResult;
