export const AGENT_MEMORY_ENVELOPE_VERSION = 'agent-memory-envelope/1.0';
export const AGENT_MEMORY_TRUST_BOUNDARY = 'untrusted_evidence_data_only';
export const AGENT_MEMORY_CONTEXT_LEVEL = 'L3';
function paths(values) {
    if (!values?.length)
        return undefined;
    return [...new Set(values.map(value => value.trim()).filter(Boolean))];
}
export function createAgentMemoryEnvelope(input = {}) {
    const contextScope = input.contextScope ?? {};
    return {
        schema_version: AGENT_MEMORY_ENVELOPE_VERSION,
        trust_boundary: AGENT_MEMORY_TRUST_BOUNDARY,
        memory_level: AGENT_MEMORY_CONTEXT_LEVEL,
        context_scope: {
            ...contextScope,
            ...(paths(contextScope.paths) ? { paths: paths(contextScope.paths) } : {}),
        },
        constraints: [...(input.constraints ?? [])],
        references: [...(input.references ?? [])],
        working_memories: [...(input.workingMemories ?? [])],
    };
}
