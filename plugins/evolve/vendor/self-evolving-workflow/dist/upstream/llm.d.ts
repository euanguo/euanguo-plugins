export interface ChatParams {
    system: string;
    prompt: string;
    label?: string;
}
export interface LlmClient {
    chat(params: ChatParams): Promise<string>;
}
export interface ModelClientOverrides {
    timeoutMs?: number;
}
/** 根据项目与全局配置构建 OpenAI 兼容聊天客户端。 */
export declare function createModelClient(root: string, overrides?: ModelClientOverrides): LlmClient;
/** 剥离推理模型输出的思维链标签块，兼容缺失开标签仅保留闭合标签的模板。 */
export declare function stripThinkingBlocks(raw: string): string;
/**
 * 对模型输出中常见的轻量 JSON 语法缺陷做上下文感知容错修复：
 * - 字符串值或键内部的未转义英文双引号（如中文句子中的 "术语"）自动转义为 \"
 * - 字符串内部的裸换行/制表符以及非法单反斜杠（如 Windows 路径）自动转义
 * - 对象/数组完整成员末尾多余尾逗号自动剔除（保留 [,] 等无效结构触发重试）
 */
export declare function repairJsonText(text: string): string;
export interface JsonArrayExtractionResult {
    items?: unknown[];
    errorKind?: 'empty' | 'syntax' | 'not_array';
    syntaxError?: string;
    repaired?: boolean;
}
export interface JsonObjectExtractionResult {
    object?: Record<string, unknown>;
    errorKind?: 'empty' | 'syntax' | 'not_object';
    syntaxError?: string;
    repaired?: boolean;
}
/**
 * 从模型响应文本中稳健提取 JSON 对象数组，并区分「非数组」与「JSON 语法错误」：
 * 1. 先执行严格 JSON 解析（整体、Markdown 代码块、顶层括号平衡扫描）；
 * 2. 若严格解析失败，对同边界候选片段按预算做未转义引号/裸换行/尾逗号容错修复，并拒绝引入重复键的修复；
 * 3. 若仍失败，返回明确的 errorKind（empty / syntax / not_array）与脱敏后的 syntaxError 供纠偏重试。
 */
export declare function extractJsonArrayDetailed(raw: string, wrapperKeys?: readonly string[]): JsonArrayExtractionResult;
/**
 * 从模型响应文本中稳健提取 JSON 对象数组：跳过思维链与非 JSON 括号文本，
 * 优先解析 Markdown 代码块，再通过括号平衡扫描与轻量语法容错提取，并兼容常见外层对象包装。
 */
export declare function extractJsonArray(raw: string, wrapperKeys?: readonly string[]): unknown[] | undefined;
/** 从模型响应文本中稳健提取 JSON 对象，支持未转义引号容错修复并区分语法错误（不将嵌套子对象顶替损坏的根对象）。 */
export declare function extractJsonObjectDetailed(raw: string): JsonObjectExtractionResult;
export declare function extractJsonObject(raw: string): Record<string, unknown> | undefined;
/** 在解析失败时附带格式纠偏提示重试一次，不吞掉模型通信错误。 */
export declare function chatWithFormatRetry<T>(llm: LlmClient, params: ChatParams, parse: (raw: string) => T, formatHint: string): Promise<T>;
