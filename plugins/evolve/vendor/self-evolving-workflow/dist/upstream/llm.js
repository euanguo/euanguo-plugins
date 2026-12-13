import { InputError, requireText } from '../common.js';
import { memoryModelSettings } from '../memory-config.js';
function extractMessageText(value) {
    if (typeof value === 'string')
        return value.trim() || undefined;
    if (!Array.isArray(value))
        return undefined;
    const text = value
        .map(part => (part && typeof part === 'object' && typeof part.text === 'string')
        ? part.text
        : '')
        .join('\n')
        .trim();
    return text || undefined;
}
const DEFAULT_LLM_TIMEOUT_MS = 240_000;
const TRANSIENT_HTTP_STATUSES = new Set([429, 502, 504]);
const TRANSIENT_RETRY_DELAY_MS = 1_500;
function isTransientTimeoutError(error) {
    if (!(error instanceof Error))
        return false;
    return error.name === 'TimeoutError' || error.name === 'AbortError';
}
/** 根据项目与全局配置构建 OpenAI 兼容聊天客户端。 */
export function createModelClient(root, overrides) {
    const settings = memoryModelSettings(root);
    const url = new URL(requireText(settings.baseUrl, 'LLM base URL (kb config, config.json, or AGENT_MEMORY_LLM_BASE_URL)'));
    if (!['http:', 'https:'].includes(url.protocol))
        throw new InputError('LLM endpoint must use HTTP or HTTPS');
    if (!url.pathname.endsWith('/chat/completions')) {
        url.pathname = url.pathname.replace(/\/$/, '') + '/chat/completions';
    }
    const model = requireText(settings.model, 'LLM model (kb config, config.json, or AGENT_MEMORY_LLM_MODEL)');
    const key = settings.apiKey;
    const timeoutMs = overrides?.timeoutMs ?? settings.timeoutMs ?? DEFAULT_LLM_TIMEOUT_MS;
    const payloadBase = {
        ...(settings.extraBody ?? {}),
        model,
        ...(settings.reasoningEffort !== undefined ? { reasoning_effort: settings.reasoningEffort } : {}),
        ...(settings.temperature !== undefined ? { temperature: settings.temperature } : {}),
        ...(settings.maxTokens !== undefined ? { max_tokens: settings.maxTokens } : {}),
        ...(settings.topP !== undefined ? { top_p: settings.topP } : {}),
    };
    const sendOnce = async (system, prompt) => {
        const response = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...(key && { Authorization: `Bearer ${key}` }) },
            body: JSON.stringify({
                ...payloadBase,
                messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }],
            }),
            signal: AbortSignal.timeout(timeoutMs),
        });
        if (!response.ok && !TRANSIENT_HTTP_STATUSES.has(response.status)) {
            let rawBody = '';
            try {
                rawBody = await response.text();
            }
            catch {
                throw new Error(`LLM request failed (HTTP ${response.status})`);
            }
            return { response, rawBody };
        }
        const rawBody = await response.text();
        return { response, rawBody };
    };
    return {
        async chat({ system, prompt }) {
            let result;
            for (let attempt = 0; attempt < 2; attempt++) {
                try {
                    const next = await sendOnce(system, prompt);
                    if (attempt === 0 && !next.response.ok && TRANSIENT_HTTP_STATUSES.has(next.response.status)) {
                        await new Promise(resolve => setTimeout(resolve, TRANSIENT_RETRY_DELAY_MS));
                        continue;
                    }
                    result = next;
                    break;
                }
                catch (error) {
                    if (attempt === 0 && isTransientTimeoutError(error)) {
                        await new Promise(resolve => setTimeout(resolve, TRANSIENT_RETRY_DELAY_MS));
                        continue;
                    }
                    throw error;
                }
            }
            const { response, rawBody } = result;
            if (!response.ok) {
                const detail = rawBody.trim().slice(0, 200);
                throw new Error(`LLM request failed (HTTP ${response.status})${detail ? `: ${detail}` : ''}`);
            }
            let data;
            try {
                data = JSON.parse(rawBody);
            }
            catch {
                throw new Error(`LLM endpoint returned non-JSON response (HTTP ${response.status}): ${rawBody.trim().slice(0, 160)}`);
            }
            if (!data.choices?.length && data.error !== undefined) {
                const message = data.error && typeof data.error === 'object' && typeof data.error.message === 'string'
                    ? data.error.message
                    : typeof data.error === 'string' ? data.error : JSON.stringify(data.error);
                throw new Error(`LLM request failed: ${message.trim().slice(0, 200)}`);
            }
            const choice = data.choices?.[0];
            const content = extractMessageText(choice?.message?.content);
            if (choice?.finish_reason === 'length') {
                throw new InputError(content
                    ? 'LLM response truncated (finish_reason=length)'
                    : 'LLM response truncated (finish_reason=length) before emitting content');
            }
            if (content)
                return content;
            if (extractMessageText(choice?.message?.reasoning_content) || extractMessageText(choice?.message?.reasoning)) {
                throw new InputError('LLM response content was empty (only reasoning output was returned)');
            }
            return requireText(choice?.message?.content, 'LLM response content');
        },
    };
}
/** 剥离推理模型输出的思维链标签块，兼容缺失开标签仅保留闭合标签的模板。 */
export function stripThinkingBlocks(raw) {
    const closed = raw.replace(/<(think|thought)>[\s\S]*?<\/\1>\s*/gi, '').trim();
    if (!closed || /^[\[{`]/.test(closed))
        return closed;
    const leadingClose = closed.match(/^[\s\S]*?<\/(?:think|thought)>\s*/i);
    if (leadingClose && !/<(?:think|thought)>/i.test(leadingClose[0])) {
        return closed.slice(leadingClose[0].length).trim();
    }
    return closed.replace(/<(?:think|thought)>[\s\S]*$/i, '').trim();
}
function findBalancedJsonEnd(text, start) {
    const stack = [];
    let inString = false;
    let escaped = false;
    for (let i = start; i < text.length; i++) {
        const ch = text[i];
        if (inString) {
            if (escaped)
                escaped = false;
            else if (ch === '\\')
                escaped = true;
            else if (ch === '"')
                inString = false;
            continue;
        }
        if (ch === '"')
            inString = true;
        else if (ch === '[')
            stack.push(']');
        else if (ch === '{')
            stack.push('}');
        else if (ch === ']' || ch === '}') {
            if (stack.pop() !== ch)
                return -1;
            if (stack.length === 0)
                return i;
        }
    }
    return -1;
}
function tryParseJson(text) {
    try {
        return JSON.parse(text);
    }
    catch {
        return undefined;
    }
}
function unwrapObjectArray(value, wrapperKeys) {
    if (Array.isArray(value)) {
        return value.every(item => item !== null && typeof item === 'object' && !Array.isArray(item)) ? value : undefined;
    }
    if (!value || typeof value !== 'object')
        return undefined;
    const record = value;
    for (const key of wrapperKeys) {
        if (Array.isArray(record[key]))
            return unwrapObjectArray(record[key], wrapperKeys);
    }
    return undefined;
}
function pickPreferredArray(candidates) {
    return candidates.find(items => items.length > 0) ?? candidates[0];
}
/**
 * 从模型响应文本中稳健提取 JSON 对象数组：跳过思维链与非 JSON 括号文本，
 * 优先解析 Markdown 代码块，再通过括号平衡扫描提取，并兼容常见外层对象包装。
 */
export function extractJsonArray(raw, wrapperKeys = ['items', 'results', 'data']) {
    const text = stripThinkingBlocks(raw);
    if (!text)
        return undefined;
    const direct = unwrapObjectArray(tryParseJson(text), wrapperKeys);
    if (direct)
        return direct;
    const fenced = [];
    for (const match of text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) {
        const parsed = unwrapObjectArray(tryParseJson(match[1].trim()), wrapperKeys);
        if (parsed)
            fenced.push(parsed);
    }
    if (fenced.length)
        return pickPreferredArray(fenced);
    const scanned = [];
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (ch !== '[' && ch !== '{')
            continue;
        const end = findBalancedJsonEnd(text, i);
        if (end === -1)
            continue;
        const parsed = unwrapObjectArray(tryParseJson(text.slice(i, end + 1)), wrapperKeys);
        if (parsed) {
            scanned.push(parsed);
            i = end;
        }
    }
    return pickPreferredArray(scanned);
}
/** 在解析失败时附带格式纠偏提示重试一次，不吞掉模型通信错误。 */
export async function chatWithFormatRetry(llm, params, parse, formatHint) {
    const first = await llm.chat(params);
    try {
        return parse(first);
    }
    catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        const prompt = `${params.prompt}\n\n[Format correction] Your previous response could not be parsed (${reason}). ${formatHint}`;
        return parse(await llm.chat({ ...params, prompt }));
    }
}
