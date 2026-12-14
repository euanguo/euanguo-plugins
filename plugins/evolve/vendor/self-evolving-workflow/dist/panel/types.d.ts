import type { KnowledgeAuthority, KnowledgeKind, KnowledgeLayerScope, KnowledgeScope, KnowledgeStatus, KnowledgeStorageKind } from '../kb.js';
import type { KnowledgeLintReport } from '../knowledge-lint.js';
import type { ConflictRecord, ConflictStatus, KnowledgeAnalyticsReport, LineageRecord } from '../knowledge-telemetry.js';
import type { MemoryHistoryRecord, MemoryRecordKind, MemorySource, MemorySynthesisMode, MemoryTier, MemoryTopicSummary } from '../memory.js';
import type { ConsolidateMemoriesReport } from '../memory-consolidate.js';
import type { MemoryHookJob } from '../memory-hook-jobs.js';
import type { MemoryHost } from '../memory-config.js';
import type { MemoryReminder, UnharvestedSession } from '../memory-reminders.js';
import type { NativeCloseoutJob, Session as WorkflowSession } from '../runtime/session-queries.js';
import type { AgentSessionRecord, ProviderSummary } from '../orchestrator/types.js';
import type { CollectedSignalRecord, HistoryCursorRecord } from '../history-signals.js';
import type { HistoryEntry, HistorySessionSummary } from '../history/transcript-adapters.js';
export type PanelTabId = 'triage' | 'kb' | 'telemetry' | 'sessions' | 'codegraph' | 'doctor' | 'plugins';
export interface PanelWorkspaceEntry {
    id: string;
    name: string;
    root: string;
    hasWiki: boolean;
    hasMemory: boolean;
    hasWorkflow: boolean;
    hasCodeGraph: boolean;
}
export interface PanelOverviewDto {
    schema_version: 'evolve-panel-overview/1.0';
    root: string;
    globalRoot: string;
    version: string;
    scope: KnowledgeScope;
    projectId: string;
    workspaces: PanelWorkspaceEntry[];
    counts: {
        constraints: number;
        references: number;
        episodic: number;
        episodicByTier?: {
            hot: number;
            warm: number;
            fuzzy: number;
            deep: number;
        };
        pendingChanges: number;
        openConflicts: number;
        openReminders: number;
        unharvestedSessions: number;
        pendingCloseouts: number;
        workflowSessionsOpen: number;
        managedAgentsActive: number;
        hostSessions: number;
        lintP0: number;
        lintP1: number;
        lintP2: number;
        codeIndexed: boolean;
        codeLocked: boolean;
    };
    closeoutCommand?: string;
}
export interface PanelKnowledgeItemDto {
    id: string;
    rawId: string;
    kind: KnowledgeKind;
    storageKind: KnowledgeStorageKind;
    authority: KnowledgeAuthority;
    scope: KnowledgeLayerScope;
    status: KnowledgeStatus;
    title: string;
    snippet: string;
    content: string;
    sources: string[];
    categories?: string[];
    repositories?: string[];
    keywords?: string[];
    entryScope?: string[];
    confidence?: string;
    conflictsWith?: string[];
    supersedes?: string[];
    promotedFrom?: string[];
    mergedFrom?: string[];
    supersededBy?: string;
    type?: string;
    scene?: string;
    session?: string;
    priority?: number;
    tier?: MemoryTier;
    recordKind?: MemoryRecordKind;
    topic?: string;
    tags?: string[];
    synthesisMode?: MemorySynthesisMode;
    tierUpdatedAt?: string;
    cooldownUntil?: string;
    fuzzyMemberCount?: number;
    fuzzyTotalMemberCount?: number;
    parentFuzzyIds?: string[];
    expandedMembers?: PanelKnowledgeItemDto[];
    fuzzyMembers?: Array<{
        memberId: string;
        state: 'folded' | 'promoted' | 'detached';
        addedAt: string;
        promotedAt?: string;
        member?: PanelKnowledgeItemDto;
    }>;
    version?: number;
    createdAt?: string;
    updatedAt?: string;
    score?: number;
}
export type PanelMemoryTopicDto = MemoryTopicSummary & {
    scope: KnowledgeLayerScope;
};
export type PanelConsolidateResultDto = ConsolidateMemoriesReport;
export interface PanelKnowledgeDetailDto {
    record: PanelKnowledgeItemDto;
    sources: MemorySource[];
    history: MemoryHistoryRecord[];
    backlinks: string[];
    lineage: {
        id: string;
        supersedes: LineageRecord[];
        superseded_by: LineageRecord[];
        merges: LineageRecord[];
        merged_into: LineageRecord[];
        promotes_to: LineageRecord[];
        promoted_from: LineageRecord[];
        consolidates: LineageRecord[];
        consolidated_into: LineageRecord[];
        tier_promotions: LineageRecord[];
        conflicts: ConflictRecord[];
    };
}
export interface PanelWikiChangeDto {
    id: string;
    entry: string;
    operation: 'create' | 'update' | 'promote' | 'retire';
    state: 'pending' | 'applied';
    before: string | null;
    after: string;
    beforeSha256: string | null;
    afterSha256: string;
    sources: string[];
    review?: {
        relationship: 'overlap' | 'conflict' | 'independent';
        rationale: string;
        related: string[];
    };
    candidate?: {
        closeout: string;
        id: string;
    };
    createdAt?: string;
    appliedAt?: string;
    warnings?: string[];
}
export interface PanelTriageDto {
    reminders: MemoryReminder[];
    unharvested: UnharvestedSession[];
    closeoutJobs: NativeCloseoutJob[];
    hookJobs: MemoryHookJob[];
    pendingChanges: PanelWikiChangeDto[];
    conflicts: ConflictRecord[];
    harvests: Array<{
        closeoutId: string;
        projectId: string;
        receiptId?: string;
        sessionId?: string;
        createdAt: string;
        candidates: Array<Record<string, unknown>>;
    }>;
}
export interface PanelWorkflowSummaryDto {
    id: string;
    status: string;
    objective: string;
    current_step?: string;
    active_run?: string;
    pending_decision?: string;
    step_count: number;
    completed_steps: number;
    created_at: string;
    updated_at: string;
}
export interface PanelSessionsOverviewDto {
    workflow: {
        sessions: PanelWorkflowSummaryDto[];
        selected?: WorkflowSession & {
            orchestration_revision: number;
            continuation: unknown;
        };
    };
    managed: {
        providers: ProviderSummary[];
        sessions: AgentSessionRecord[];
    };
    host: {
        sessions: HistorySessionSummary[];
        cursors: Record<string, HistoryCursorRecord>;
        signals: CollectedSignalRecord[];
    };
}
export interface PanelDoctorDto {
    root: string;
    globalRoot: string;
    storage: {
        mode: string;
        hasEvolveDir: boolean;
        hasWiki: boolean;
        hasMemoryDb: boolean;
        hasTelemetryDb: boolean;
        hasCodeGraph: boolean;
        hasWorkflowDb: boolean;
    };
    model: {
        baseUrl?: string;
        model?: string;
        reasoningEffort?: string;
        modelConfigured: boolean;
        apiKeyConfigured: boolean;
        temperature?: number;
        maxTokens?: number;
        topP?: number;
        timeoutMs?: number;
        batchCompare?: boolean;
    };
    hooks: Array<{
        host: MemoryHost;
        stop_count: number;
        session_start_count: number;
        configuration_current: boolean;
        duplicate_hooks: boolean;
        scopes: Array<{
            scope: 'project' | 'user';
            path: string;
            exists: boolean;
            stop: {
                count: number;
                current: number;
            };
            session_start: {
                count: number;
                current: number;
            };
            error?: string;
        }>;
    }>;
    exporters: Array<{
        name: string;
        description?: string;
    }>;
    backlog: {
        openReminders: number;
        pendingHookJobs: number;
        failedHookJobs: number;
        dismissedHookJobs: number;
        unharvestedSessions: number;
        pendingCloseouts: number;
    };
}
export interface PanelTelemetryDto {
    analytics: KnowledgeAnalyticsReport;
    lint: KnowledgeLintReport;
    conflicts: ConflictRecord[];
    lineage: LineageRecord[];
}
export interface PanelHistoryEntriesDto {
    host: MemoryHost;
    session: string;
    path: string;
    anchor?: string;
    total: number;
    entries: HistoryEntry[];
}
export interface PanelCodeSymbolResult {
    id: string;
    name: string;
    qualifiedName: string;
    kind: string;
    filePath: string;
    startLine: number;
    endLine: number;
    signature?: string;
    docstring?: string;
    score: number;
    content?: string;
}
export interface PanelArtifactDto {
    sessionId: string;
    artifactId: string;
    path?: string;
    sha256?: string;
    sizeBytes?: number;
    content: string;
    truncated?: boolean;
}
export interface PanelConflictResolutionInput {
    conflictId: string;
    status: Extract<ConflictStatus, 'resolved_superseded' | 'resolved_merged' | 'dismissed'>;
    rationale?: string;
    changeId?: string;
}
