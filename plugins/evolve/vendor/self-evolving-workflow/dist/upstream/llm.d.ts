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
 * 从模型响应文本中稳健提取 JSON 对象数组：跳过思维链与非 JSON 括号文本，
 * 优先解析 Markdown 代码块，再通过括号平衡扫描提取，并兼容常见外层对象包装。
 */
export declare function extractJsonArray(raw: string, wrapperKeys?: readonly string[]): unknown[] | undefined;
/** 在解析失败时附带格式纠偏提示重试一次，不吞掉模型通信错误。 */
export declare function chatWithFormatRetry<T>(llm: LlmClient, params: ChatParams, parse: (raw: string) => T, formatHint: string): Promise<T>;
