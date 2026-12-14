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
function createWorkBudget(textLength) {
    return {
        remainingChars: Math.max(64_000, textLength * 4),
        remainingCandidates: 16,
    };
}
function skipWhitespace(text, index) {
    while (index < text.length && /\s/.test(text[index]))
        index++;
    return index;
}
function looksLikeClosingFollow(text, afterBracketIndex, allowNewlineStop = false) {
    let i = afterBracketIndex;
    while (i < text.length && (text[i] === ' ' || text[i] === '\t'))
        i++;
    if (i >= text.length)
        return true;
    if (allowNewlineStop && (text[i] === '\n' || text[i] === '\r'))
        return true;
    const nextIdx = skipWhitespace(text, i);
    if (nextIdx >= text.length)
        return true;
    const ch = text[nextIdx];
    return ch === ',' || ch === '}' || ch === ']';
}
function looksLikeValueStart(text, index) {
    if (index >= text.length)
        return false;
    const ch = text[index];
    if (ch === '"' || ch === '{' || ch === '[' || ch === '-' || (ch >= '0' && ch <= '9'))
        return true;
    const rest = text.slice(index);
    return /^(?:true|false|null)(?=$|[\s,\]}])/.test(rest);
}
/** 若逗号后紧跟形如 `"key" :` 的 JSON 对象键，则返回键名；否则返回 undefined。 */
function readJsonKeyAfterComma(text, quoteIndex) {
    if (text[quoteIndex] !== '"')
        return undefined;
    let escaped = false;
    let rawKey = '';
    for (let i = quoteIndex + 1; i < text.length; i++) {
        const ch = text[i];
        if (escaped) {
            rawKey += '\\' + ch;
            escaped = false;
            continue;
        }
        if (ch === '\\') {
            escaped = true;
            continue;
        }
        if (ch === '\n' || ch === '\r')
            return undefined;
        if (ch === '"') {
            const nextIdx = skipWhitespace(text, i + 1);
            if (text[nextIdx] !== ':')
                return undefined;
            try {
                return JSON.parse(`"${rawKey}"`);
            }
            catch {
                return rawKey;
            }
        }
        rawKey += ch;
    }
    return undefined;
}
function isValidJsonEscape(text, slashIndex) {
    const next = text[slashIndex + 1];
    if (!next)
        return false;
    if ('"\\/bfnrt'.includes(next))
        return true;
    if (next === 'u') {
        return /^[0-9a-fA-F]{4}$/.test(text.slice(slashIndex + 2, slashIndex + 6));
    }
    return false;
}
/** 扫描合法 JSON 文本中是否存在同对象重复键（用于拦截引号修复导致的静默键覆盖）。 */
function hasDuplicateJsonKey(jsonText) {
    const stack = [];
    let i = 0;
    while (i < jsonText.length) {
        const ch = jsonText[i];
        if (ch === '"') {
            const start = i;
            i++;
            let escaped = false;
            while (i < jsonText.length) {
                const c = jsonText[i];
                if (escaped)
                    escaped = false;
                else if (c === '\\')
                    escaped = true;
                else if (c === '"')
                    break;
                i++;
            }
            const token = jsonText.slice(start, i + 1);
            i++;
            const top = stack[stack.length - 1];
            if (top?.kind === '{' && top.expectingKey) {
                let key;
                try {
                    key = JSON.parse(token);
                }
                catch {
                    return true;
                }
                if (top.seenKeys.has(key))
                    return true;
                top.seenKeys.add(key);
                top.expectingKey = false;
            }
            continue;
        }
        if (ch === '{') {
            stack.push({ kind: '{', expectingKey: true, seenKeys: new Set() });
        }
        else if (ch === '[') {
            stack.push({ kind: '[', expectingKey: false });
        }
        else if (ch === '}' || ch === ']') {
            stack.pop();
        }
        else if (ch === ',') {
            const top = stack[stack.length - 1];
            if (top?.kind === '{')
                top.expectingKey = true;
        }
        else if (ch === ':') {
            const top = stack[stack.length - 1];
            if (top?.kind === '{')
                top.expectingKey = false;
        }
        i++;
    }
    return false;
}
function repairJsonInternal(text, start, stopAtRootClose, budget) {
    const stack = [];
    let inString = false;
    let stringIsKey = false;
    let keyBuf = '';
    let escaped = false;
    let startedRoot = false;
    let out = '';
    const markParentHasItem = () => {
        const top = stack[stack.length - 1];
        if (!top)
            return;
        if (top.kind === '[' || !top.expectingKey) {
            top.hasItem = true;
            top.afterComma = false;
        }
    };
    for (let i = start; i < text.length; i++) {
        if (budget) {
            if (budget.remainingChars <= 0) {
                return { text: out, endIndex: Math.max(start, i - 1), closedRoot: false, exhausted: true };
            }
            budget.remainingChars--;
        }
        const ch = text[i];
        if (inString) {
            if (escaped) {
                out += ch;
                if (stringIsKey)
                    keyBuf += '\\' + ch;
                escaped = false;
                continue;
            }
            if (ch === '\\') {
                if (isValidJsonEscape(text, i)) {
                    out += '\\';
                    escaped = true;
                }
                else {
                    out += '\\\\';
                    if (stringIsKey)
                        keyBuf += '\\\\';
                }
                continue;
            }
            if (ch === '\n') {
                out += '\\n';
                if (stringIsKey)
                    keyBuf += '\\n';
                continue;
            }
            if (ch === '\r') {
                if (text[i + 1] !== '\n') {
                    out += '\\r';
                    if (stringIsKey)
                        keyBuf += '\\r';
                }
                continue;
            }
            if (ch === '\t') {
                out += '\\t';
                if (stringIsKey)
                    keyBuf += '\\t';
                continue;
            }
            if (ch === '"') {
                const nextIdx = skipWhitespace(text, i + 1);
                const nextChar = text[nextIdx];
                const top = stack[stack.length - 1];
                let isClosing = false;
                if (stringIsKey) {
                    isClosing = nextChar === ':';
                }
                else if (top === undefined) {
                    isClosing = nextChar === undefined;
                }
                else if (top.kind === '{') {
                    if (nextChar === '}') {
                        isClosing = looksLikeClosingFollow(text, nextIdx + 1, stopAtRootClose && stack.length === 1);
                    }
                    else if (nextChar === ',') {
                        const afterIdx = skipWhitespace(text, nextIdx + 1);
                        const afterChar = text[afterIdx];
                        if (afterChar === '}') {
                            isClosing = true;
                        }
                        else if (afterChar === '"') {
                            const nextKey = readJsonKeyAfterComma(text, afterIdx);
                            isClosing = nextKey !== undefined && !top.seenKeys?.has(nextKey);
                        }
                    }
                }
                else if (top.kind === '[') {
                    if (nextChar === ']') {
                        isClosing = looksLikeClosingFollow(text, nextIdx + 1, stopAtRootClose && stack.length === 1);
                    }
                    else if (nextChar === ',') {
                        const afterIdx = skipWhitespace(text, nextIdx + 1);
                        const afterChar = text[afterIdx];
                        isClosing = afterChar === ']' || looksLikeValueStart(text, afterIdx);
                    }
                }
                if (isClosing) {
                    out += '"';
                    inString = false;
                    if (stringIsKey && top?.kind === '{') {
                        let decodedKey = keyBuf;
                        try {
                            decodedKey = JSON.parse(`"${keyBuf}"`);
                        }
                        catch {
                            // keep raw keyBuf fallback
                        }
                        top.seenKeys?.add(decodedKey);
                        top.expectingKey = false;
                    }
                    else {
                        markParentHasItem();
                    }
                    keyBuf = '';
                }
                else {
                    out += '\\"';
                    if (stringIsKey)
                        keyBuf += '\\"';
                }
                continue;
            }
            out += ch;
            if (stringIsKey)
                keyBuf += ch;
            continue;
        }
        if (ch === '"') {
            const top = stack[stack.length - 1];
            inString = true;
            stringIsKey = top?.kind === '{' && top.expectingKey;
            keyBuf = '';
            out += '"';
        }
        else if (ch === '{') {
            markParentHasItem();
            stack.push({ kind: '{', expectingKey: true, hasItem: false, afterComma: false, seenKeys: new Set() });
            startedRoot = true;
            out += '{';
        }
        else if (ch === '[') {
            markParentHasItem();
            stack.push({ kind: '[', expectingKey: false, hasItem: false, afterComma: false });
            startedRoot = true;
            out += '[';
        }
        else if (ch === '}' || ch === ']') {
            const expected = stack[stack.length - 1];
            if ((ch === '}' && expected?.kind === '{') || (ch === ']' && expected?.kind === '[')) {
                stack.pop();
            }
            out += ch;
            if (stopAtRootClose && startedRoot && stack.length === 0) {
                return { text: out, endIndex: i, closedRoot: true, exhausted: false };
            }
        }
        else if (ch === ':') {
            const top = stack[stack.length - 1];
            if (top?.kind === '{')
                top.expectingKey = false;
            out += ':';
        }
        else if (ch === ',') {
            const top = stack[stack.length - 1];
            const nextIdx = skipWhitespace(text, i + 1);
            const nextChar = text[nextIdx];
            if ((nextChar === '}' || nextChar === ']') && top && top.hasItem && !top.afterComma) {
                // 仅在已有完整元素或成员之后丢弃尾逗号，避免把 [,] 误修成 []。
                continue;
            }
            if (top) {
                top.afterComma = true;
                if (top.kind === '{')
                    top.expectingKey = true;
            }
            out += ',';
        }
        else {
            if (!/\s/.test(ch)) {
                markParentHasItem();
            }
            out += ch;
        }
    }
    return { text: out, endIndex: Math.max(start, text.length - 1), closedRoot: false, exhausted: false };
}
/**
 * 对模型输出中常见的轻量 JSON 语法缺陷做上下文感知容错修复：
 * - 字符串值或键内部的未转义英文双引号（如中文句子中的 "术语"）自动转义为 \"
 * - 字符串内部的裸换行/制表符以及非法单反斜杠（如 Windows 路径）自动转义
 * - 对象/数组完整成员末尾多余尾逗号自动剔除（保留 [,] 等无效结构触发重试）
 */
export function repairJsonText(text) {
    return repairJsonInternal(text, 0, false).text;
}
function findBalancedJsonEnd(text, start, budget) {
    const stack = [];
    let inString = false;
    let escaped = false;
    for (let i = start; i < text.length; i++) {
        if (budget) {
            if (budget.remainingChars <= 0)
                return -1;
            budget.remainingChars--;
        }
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
/** 脱敏 JSON 语法错误信息：只保留经校验的数字位置，不透传 Node JSON.parse 中可能夹带的模型原文。 */
function sanitizeJsonSyntaxError(error) {
    const message = error instanceof Error ? error.message : String(error);
    const lineCol = message.match(/\bline\s+(\d+)\s+column\s+(\d+)\b/i);
    if (lineCol)
        return `invalid JSON syntax at line ${lineCol[1]} column ${lineCol[2]}`;
    const pos = message.match(/\bposition\s+(\d+)\b/i);
    if (pos)
        return `invalid JSON syntax at position ${pos[1]}`;
    return 'invalid JSON syntax';
}
function tryParseJsonDetailed(text) {
    try {
        return { ok: true, value: JSON.parse(text) };
    }
    catch (error) {
        return { ok: false, error: sanitizeJsonSyntaxError(error) };
    }
}
function tryParseRepairedSafe(repairedText) {
    const attempt = tryParseJsonDetailed(repairedText);
    if (!attempt.ok)
        return attempt;
    if (hasDuplicateJsonKey(repairedText)) {
        return { ok: false, error: 'invalid JSON syntax (duplicate key after repair)' };
    }
    return attempt;
}
function looksLikeJsonContainerStart(text, index) {
    const ch = text[index];
    const nextIdx = skipWhitespace(text, index + 1);
    const next = text[nextIdx];
    if (ch === '[')
        return next === '{' || next === ']' || next === '[';
    if (ch === '{')
        return next === '"' || next === '}';
    return false;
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
 * 从模型响应文本中稳健提取 JSON 对象数组，并区分「非数组」与「JSON 语法错误」：
 * 1. 先执行严格 JSON 解析（整体、Markdown 代码块、顶层括号平衡扫描）；
 * 2. 若严格解析失败，对同边界候选片段按预算做未转义引号/裸换行/尾逗号容错修复，并拒绝引入重复键的修复；
 * 3. 若仍失败，返回明确的 errorKind（empty / syntax / not_array）与脱敏后的 syntaxError 供纠偏重试。
 */
export function extractJsonArrayDetailed(raw, wrapperKeys = ['items', 'results', 'data']) {
    const text = stripThinkingBlocks(raw);
    if (!text)
        return { errorKind: 'empty' };
    const budget = createWorkBudget(text.length);
    let directSyntaxError;
    let containerSyntaxError;
    let sawValidJsonContainer = false;
    const recordContainerSyntax = (candidate, attempt) => {
        if (attempt.ok || !attempt.error || containerSyntaxError)
            return;
        const trimmed = candidate.trim();
        if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
            containerSyntaxError = attempt.error;
        }
    };
    // 1. 整体解析（先严格，若像 JSON 根容器且失败则直接容错修复）
    const directAttempt = tryParseJsonDetailed(text);
    if (directAttempt.ok) {
        const direct = unwrapObjectArray(directAttempt.value, wrapperKeys);
        if (direct)
            return { items: direct, repaired: false };
        sawValidJsonContainer = true;
    }
    else if (text.startsWith('[') || text.startsWith('{')) {
        directSyntaxError = directAttempt.error;
    }
    const fencedBlocks = [];
    for (const match of text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) {
        const block = (match[1] ?? '').trim();
        if (block)
            fencedBlocks.push(block);
    }
    if (!directAttempt.ok && (text.startsWith('[') || text.startsWith('{')) && !fencedBlocks.length) {
        const repaired = repairJsonInternal(text, 0, false, budget);
        const repairedAttempt = tryParseRepairedSafe(repaired.text);
        const repairedDirect = repairedAttempt.ok ? unwrapObjectArray(repairedAttempt.value, wrapperKeys) : undefined;
        if (repairedDirect)
            return { items: repairedDirect, repaired: true };
    }
    // 2. Markdown 代码块（先严格，再同块容错修复）
    if (fencedBlocks.length) {
        const strictFenced = [];
        const repairedFenced = [];
        for (const block of fencedBlocks) {
            const attempt = tryParseJsonDetailed(block);
            if (attempt.ok) {
                sawValidJsonContainer = true;
                const parsed = unwrapObjectArray(attempt.value, wrapperKeys);
                if (parsed)
                    strictFenced.push(parsed);
                continue;
            }
            recordContainerSyntax(block, attempt);
            if ((block.startsWith('[') || block.startsWith('{')) && budget.remainingCandidates > 0 && budget.remainingChars > 0) {
                budget.remainingCandidates--;
                const repaired = repairJsonInternal(block, 0, false, budget);
                const repairedAttempt = tryParseRepairedSafe(repaired.text);
                const parsed = repairedAttempt.ok ? unwrapObjectArray(repairedAttempt.value, wrapperKeys) : undefined;
                if (parsed)
                    repairedFenced.push(parsed);
            }
        }
        if (strictFenced.length)
            return { items: pickPreferredArray(strictFenced), repaired: false };
        if (repairedFenced.length)
            return { items: pickPreferredArray(repairedFenced), repaired: true };
    }
    // 3. 带前后说明文字的顶层容器流式扫描（严格优先，有界切片失败则先就地修复，绝不钻进损坏根容器内部）
    const strictScanned = [];
    const repairedScanned = [];
    for (let i = 0; i < text.length; i++) {
        if (budget.remainingCandidates <= 0 || budget.remainingChars <= 0)
            break;
        const ch = text[i];
        if ((ch !== '[' && ch !== '{') || !looksLikeJsonContainerStart(text, i))
            continue;
        budget.remainingCandidates--;
        const end = findBalancedJsonEnd(text, i, budget);
        if (end !== -1) {
            const slice = text.slice(i, end + 1);
            const attempt = tryParseJsonDetailed(slice);
            if (attempt.ok) {
                sawValidJsonContainer = true;
                const parsed = unwrapObjectArray(attempt.value, wrapperKeys);
                if (parsed)
                    strictScanned.push(parsed);
                i = end;
                continue;
            }
            recordContainerSyntax(slice, attempt);
            const repaired = repairJsonInternal(slice, 0, false, budget);
            const repairedAttempt = tryParseRepairedSafe(repaired.text);
            const parsed = repairedAttempt.ok ? unwrapObjectArray(repairedAttempt.value, wrapperKeys) : undefined;
            if (parsed)
                repairedScanned.push(parsed);
            i = end;
            continue;
        }
        const scan = repairJsonInternal(text, i, true, budget);
        const rawSlice = text.slice(i, scan.endIndex + 1);
        const rawAttempt = tryParseJsonDetailed(rawSlice);
        if (rawAttempt.ok) {
            sawValidJsonContainer = true;
            const parsed = unwrapObjectArray(rawAttempt.value, wrapperKeys);
            if (parsed)
                strictScanned.push(parsed);
        }
        else {
            recordContainerSyntax(rawSlice, rawAttempt);
            if (scan.closedRoot) {
                const repairedAttempt = tryParseRepairedSafe(scan.text);
                const parsed = repairedAttempt.ok ? unwrapObjectArray(repairedAttempt.value, wrapperKeys) : undefined;
                if (parsed)
                    repairedScanned.push(parsed);
            }
        }
        if (!scan.closedRoot || scan.exhausted)
            break;
        i = scan.endIndex;
    }
    if (strictScanned.length)
        return { items: pickPreferredArray(strictScanned), repaired: false };
    if (repairedScanned.length)
        return { items: pickPreferredArray(repairedScanned), repaired: true };
    const syntaxError = containerSyntaxError ?? (!sawValidJsonContainer ? directSyntaxError : undefined);
    if (syntaxError) {
        return { errorKind: 'syntax', syntaxError };
    }
    return { errorKind: 'not_array' };
}
/**
 * 从模型响应文本中稳健提取 JSON 对象数组：跳过思维链与非 JSON 括号文本，
 * 优先解析 Markdown 代码块，再通过括号平衡扫描与轻量语法容错提取，并兼容常见外层对象包装。
 */
export function extractJsonArray(raw, wrapperKeys = ['items', 'results', 'data']) {
    return extractJsonArrayDetailed(raw, wrapperKeys).items;
}
function asPlainObject(value) {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? value
        : undefined;
}
/** 从模型响应文本中稳健提取 JSON 对象，支持未转义引号容错修复并区分语法错误（不将嵌套子对象顶替损坏的根对象）。 */
export function extractJsonObjectDetailed(raw) {
    const text = stripThinkingBlocks(raw);
    if (!text)
        return { errorKind: 'empty' };
    const budget = createWorkBudget(text.length);
    let directSyntaxError;
    let containerSyntaxError;
    let sawValidJsonContainer = false;
    const recordContainerSyntax = (candidate, attempt) => {
        if (attempt.ok || !attempt.error || containerSyntaxError)
            return;
        if (candidate.trim().startsWith('{'))
            containerSyntaxError = attempt.error;
    };
    // 1. 整体解析（裸根对象失败时先尝试修复该根对象，再交由顶层有界扫描处理带尾部文本的情形，绝不钻取嵌套子对象）
    const directAttempt = tryParseJsonDetailed(text);
    if (directAttempt.ok) {
        const direct = asPlainObject(directAttempt.value);
        if (direct)
            return { object: direct, repaired: false };
        sawValidJsonContainer = true;
    }
    else if (text.startsWith('{')) {
        directSyntaxError = directAttempt.error;
    }
    const fencedBlocks = [];
    for (const match of text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) {
        const block = (match[1] ?? '').trim();
        if (block)
            fencedBlocks.push(block);
    }
    if (!directAttempt.ok && text.startsWith('{') && !fencedBlocks.length) {
        const repaired = repairJsonInternal(text, 0, false, budget);
        const repairedAttempt = tryParseRepairedSafe(repaired.text);
        const repairedDirect = repairedAttempt.ok ? asPlainObject(repairedAttempt.value) : undefined;
        if (repairedDirect)
            return { object: repairedDirect, repaired: true };
    }
    // 2. Markdown 代码块（先严格，再同块修复）
    if (fencedBlocks.length) {
        let repairedFallback;
        for (const block of fencedBlocks) {
            const attempt = tryParseJsonDetailed(block);
            if (attempt.ok) {
                sawValidJsonContainer = true;
                const parsed = asPlainObject(attempt.value);
                if (parsed)
                    return { object: parsed, repaired: false };
                continue;
            }
            recordContainerSyntax(block, attempt);
            if (!repairedFallback && block.startsWith('{') && budget.remainingCandidates > 0 && budget.remainingChars > 0) {
                budget.remainingCandidates--;
                const repaired = repairJsonInternal(block, 0, false, budget);
                const repairedAttempt = tryParseRepairedSafe(repaired.text);
                const parsed = repairedAttempt.ok ? asPlainObject(repairedAttempt.value) : undefined;
                if (parsed)
                    repairedFallback = parsed;
            }
        }
        if (repairedFallback)
            return { object: repairedFallback, repaired: true };
    }
    // 3. 带前后说明文字的顶层对象流式扫描（先对有界平衡片段就地修复，跳过已扫对象，绝不捡取损坏根对象的嵌套子对象）
    for (let i = 0; i < text.length; i++) {
        if (budget.remainingCandidates <= 0 || budget.remainingChars <= 0)
            break;
        if (text[i] !== '{' || !looksLikeJsonContainerStart(text, i))
            continue;
        budget.remainingCandidates--;
        const end = findBalancedJsonEnd(text, i, budget);
        if (end !== -1) {
            const slice = text.slice(i, end + 1);
            const attempt = tryParseJsonDetailed(slice);
            if (attempt.ok) {
                sawValidJsonContainer = true;
                const parsed = asPlainObject(attempt.value);
                if (parsed)
                    return { object: parsed, repaired: false };
                i = end;
                continue;
            }
            recordContainerSyntax(slice, attempt);
            const repaired = repairJsonInternal(slice, 0, false, budget);
            const repairedAttempt = tryParseRepairedSafe(repaired.text);
            const parsed = repairedAttempt.ok ? asPlainObject(repairedAttempt.value) : undefined;
            if (parsed)
                return { object: parsed, repaired: true };
            i = end;
            continue;
        }
        const scan = repairJsonInternal(text, i, true, budget);
        const rawSlice = text.slice(i, scan.endIndex + 1);
        const rawAttempt = tryParseJsonDetailed(rawSlice);
        if (rawAttempt.ok) {
            sawValidJsonContainer = true;
            const parsed = asPlainObject(rawAttempt.value);
            if (parsed)
                return { object: parsed, repaired: false };
        }
        else {
            recordContainerSyntax(rawSlice, rawAttempt);
            if (scan.closedRoot) {
                const repairedAttempt = tryParseRepairedSafe(scan.text);
                const parsed = repairedAttempt.ok ? asPlainObject(repairedAttempt.value) : undefined;
                if (parsed)
                    return { object: parsed, repaired: true };
            }
        }
        if (!scan.closedRoot || scan.exhausted)
            break;
        i = scan.endIndex;
    }
    const syntaxError = containerSyntaxError ?? (!sawValidJsonContainer ? directSyntaxError : undefined);
    if (syntaxError) {
        return { errorKind: 'syntax', syntaxError };
    }
    return { errorKind: 'not_object' };
}
export function extractJsonObject(raw) {
    return extractJsonObjectDetailed(raw).object;
}
const JSON_SYNTAX_CORRECTION_HINT = 'JSON syntax error (escape inner double quotes as \\" or use Chinese quotes).';
function isJsonSyntaxError(error) {
    if (error instanceof SyntaxError)
        return true;
    if (!(error instanceof Error))
        return false;
    return /JSON syntax/i.test(error.message);
}
/** 在解析失败时附带格式纠偏提示重试一次，不吞掉模型通信错误。 */
export async function chatWithFormatRetry(llm, params, parse, formatHint) {
    const first = await llm.chat(params);
    try {
        return parse(first);
    }
    catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        const syntaxHint = isJsonSyntaxError(error) ? ` ${JSON_SYNTAX_CORRECTION_HINT}` : '';
        const prompt = `${params.prompt}\n\n[Format correction] Your previous response could not be parsed (${reason}).${syntaxHint} ${formatHint}`;
        return parse(await llm.chat({ ...params, prompt }));
    }
}
