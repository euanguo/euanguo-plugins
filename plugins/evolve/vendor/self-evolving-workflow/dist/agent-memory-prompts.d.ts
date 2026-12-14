export declare const AGENT_MEMORY_PROMPT_VERSION = "agent-memory/2.0";
export type AgentMemoryPromptKind = 'memory-extract' | 'session-signal' | 'closeout-harvest' | 'wiki-relation' | 'wiki-analysis' | 'wiki-generate' | 'wiki-merge' | 'wiki-append' | 'fuzzy-consolidate' | 'living-observation';
export interface AgentMemoryPrompt {
    kind: AgentMemoryPromptKind;
    version: string;
    label: string;
    system: string;
}
export declare function createAgentMemoryPrompt(kind: AgentMemoryPromptKind, instructions: string): AgentMemoryPrompt;
export declare function buildSessionSignalPrompt(): AgentMemoryPrompt;
export declare function buildCloseoutHarvestPrompt(): AgentMemoryPrompt;
export declare function buildWikiRelationPrompt(): AgentMemoryPrompt;
export declare function buildWikiBatchRelationPrompt(): AgentMemoryPrompt;
export declare function buildWikiMergePrompt(kind: 'wiki-merge' | 'wiki-append', instructions: string): AgentMemoryPrompt;
export declare function buildFuzzyConsolidatePrompt(): AgentMemoryPrompt;
export declare function buildLivingObservationPrompt(): AgentMemoryPrompt;
