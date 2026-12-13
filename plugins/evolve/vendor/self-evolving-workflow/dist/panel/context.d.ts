import { KnowledgeStore, type KnowledgeScope } from '../kb.js';
import { MemoryStore } from '../memory.js';
import { AgentManager } from '../orchestrator/agent-manager.js';
import { Wiki } from '../wiki.js';
import type { PanelWorkspaceEntry } from './types.js';
export interface OpenedKnowledgeContext {
    root: string;
    globalRoot: string;
    scope: KnowledgeScope;
    kb: KnowledgeStore;
    projectWiki: Wiki;
    globalWiki?: Wiki;
    projectMemory: MemoryStore;
    globalMemory?: MemoryStore;
    writable: boolean;
    close: () => void;
}
export interface PanelServerOptions {
    globalRoot?: string;
    workspaces?: readonly string[];
    allowWorkspaceSwitch?: boolean;
}
export declare function normalizeKnowledgeScope(value: unknown, fallback?: KnowledgeScope): KnowledgeScope;
export declare function resolveSafeProjectPath(root: string, targetPath: string): string;
export declare function openKnowledgeContext(root: string, globalRoot: string, options?: {
    writable?: boolean;
    scope?: KnowledgeScope;
}): OpenedKnowledgeContext;
export declare function describeWorkspace(root: string): PanelWorkspaceEntry;
export declare class PanelContextManager {
    readonly globalRoot: string;
    readonly version: string;
    private currentRoot;
    private readonly knownWorkspaces;
    private readonly agentManagers;
    private readonly allowSwitch;
    constructor(initialRoot: string, options?: PanelServerOptions);
    private registerWorkspace;
    getRoot(): string;
    resolveWorkspace(requestedRoot?: string): string;
    selectWorkspace(requestedRoot: string): string;
    listWorkspaces(): PanelWorkspaceEntry[];
    openKnowledge(options?: {
        root?: string;
        writable?: boolean;
        scope?: KnowledgeScope;
    }): OpenedKnowledgeContext;
    getAgentManager(requestedRoot?: string): AgentManager;
    storageSummary(requestedRoot?: string): {
        mode: string;
        hasEvolveDir: boolean;
        hasWiki: boolean;
        hasMemoryDb: boolean;
        hasTelemetryDb: boolean;
        hasCodeGraph: boolean;
        hasWorkflowDb: boolean;
        hasCloseoutDb: boolean;
    };
    close(): Promise<void>;
}
