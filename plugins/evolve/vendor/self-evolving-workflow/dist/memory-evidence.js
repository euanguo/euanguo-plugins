import { createHash } from 'node:crypto';
export function extractedMemoryId(session, type, content, sourceMessageIds) {
    return createHash('sha256').update(JSON.stringify([session, type, content, sourceMessageIds])).digest('hex');
}
// 保留大小写、前导零、符号和连接符，避免把两个不同的机器标识归并成同一个词。
export function exactMemoryValues(text) {
    const values = new Set();
    for (const { 0: token } of text.matchAll(/[+-]?[A-Za-z0-9]+(?:[._:/+-][A-Za-z0-9]+|,\d{3}(?!\d))*%?/g)) {
        if (/\d/.test(token) || /^[a-f]{7,}$/i.test(token) || token.length >= 20 ||
            (token.length >= 12 && /[_:/.-]/.test(token)))
            values.add(token);
    }
    return [...values];
}
function deriveOccurredAt(messages) {
    let earliest = Number.POSITIVE_INFINITY;
    for (const message of messages) {
        const ms = typeof message.timestamp === 'number' ? message.timestamp : Date.parse(message.timestamp);
        if (Number.isFinite(ms) && ms < earliest)
            earliest = ms;
    }
    return Number.isFinite(earliest) ? new Date(earliest).toISOString() : undefined;
}
export function groundMemories(inputs, messages) {
    const byId = new Map(messages.map(message => [message.id, message]));
    const users = messages.filter(message => message.role === 'user');
    const userValues = users.filter(message => exactMemoryValues(message.content).length);
    const grounded = new Map();
    for (const input of inputs) {
        const cited = (input.sourceMessageIds ?? []).flatMap(id => {
            const message = byId.get(id);
            return message ? [message] : [];
        });
        // 有原始用户标识的消息也需保留，哪怕模型只引用了没有复述标识的助手回复。
        const sources = cited.length ? [...new Set([...cited, ...userValues])] : userValues.length ? users : messages;
        const exact = new Set(sources.flatMap(message => exactMemoryValues(message.content)));
        const unverified = exactMemoryValues(input.content).some(value => !exact.has(value));
        const quotes = sources.filter(message => message.role === 'user');
        const content = unverified ? (quotes.length ? quotes : sources).map(message => message.content).join('\n\n') : input.content;
        const sourceMessageIds = sources.map(message => message.id).sort();
        const occurredAt = input.occurredAt ?? deriveOccurredAt(cited.length ? cited : sources);
        // 相同摘要来自不同回合时独立入库，防止新的来源覆盖旧标识。
        const id = extractedMemoryId(input.session, input.type, content, sourceMessageIds);
        if (!grounded.has(id))
            grounded.set(id, { ...input, id, content, sourceMessageIds,
                ...(occurredAt ? { occurredAt } : {}),
                evidence: { messages: sources, scope: cited.length === sources.length ? 'messages' : 'turn' },
            });
    }
    return [...grounded.values()];
}
