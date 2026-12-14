import type { KnowledgeInput, KnowledgeKind, KnowledgeRecord, KnowledgeScope, KnowledgeStatus } from '../kb.js';
import { type ConflictRecord } from '../knowledge-telemetry.js';
import type { KnowledgeOutcome } from '../knowledge-reads.js';
import { type ConsolidationMode } from '../memory-consolidate.js';
import type { MemoryRecordKind, MemoryTier } from '../memory.js';
import { listWikiChanges } from '../wiki-change.js';
import type { PanelContextManager } from './context.js';
import type { PanelConflictResolutionInput, PanelConsolidateResultDto, PanelKnowledgeDetailDto, PanelKnowledgeItemDto, PanelMemoryTopicDto, PanelTelemetryDto, PanelWikiChangeDto } from './types.js';
export declare function normalizeMemoryTierFilter(raw: string | undefined): MemoryTier | 'top' | 'all' | undefined;
export declare function normalizeRecordKindFilter(raw: string | undefined): MemoryRecordKind | 'all' | undefined;
export interface SearchKnowledgeInput {
    query: string;
    mode?: 'merged' | 'context';
    from?: string;
    scope?: KnowledgeScope;
    kind?: KnowledgeKind;
    tier?: MemoryTier | 'top' | 'all';
    recordKind?: MemoryRecordKind | 'all';
    topic?: string;
    tag?: string;
    withinFuzzyId?: string;
    expandFuzzy?: boolean;
    task?: string;
    paths?: string[];
    categories?: string[];
    limit?: number;
    page?: number;
    hop?: number;
    trackUsage?: boolean;
}
export interface ListKnowledgeInput {
    scope?: KnowledgeScope;
    kind?: KnowledgeKind;
    status?: KnowledgeStatus | 'all';
    tier?: MemoryTier | 'top' | 'all';
    recordKind?: MemoryRecordKind | 'all';
    topic?: string;
    tag?: string;
    withinFuzzyId?: string;
    limit?: number;
    page?: number;
    includeHistory?: boolean;
}
export interface ProposeWikiChangeInput {
    scope?: 'project' | 'global';
    operation: 'create' | 'update' | 'promote' | 'retire';
    entry: string;
    title?: string;
    mode?: 'constraint' | 'reference';
    entryScope?: string[];
    categories?: string[];
    repositories?: string[];
    keywords?: string[];
    confidence?: string;
    supersedes?: string[];
    supersededBy?: string;
    promotedFrom?: string[];
    mergedFrom?: string[];
    body?: string;
    evidence: string[];
    review?: {
        relationship: 'overlap' | 'conflict' | 'independent';
        rationale: string;
        related?: string[];
    };
    candidate?: {
        closeout: string;
        id: string;
        sources?: string[];
        related?: string[];
    };
}
export declare function mapKnowledgeRecord(record: KnowledgeRecord): PanelKnowledgeItemDto;
export declare function mapWikiChange(raw: ReturnType<typeof listWikiChanges>[number] & {
    warnings?: string[];
}): PanelWikiChangeDto;
export declare class PanelKbService {
    private readonly manager;
    constructor(manager: PanelContextManager);
    listRecords(input?: ListKnowledgeInput, workspace?: string): Promise<{
        results: PanelKnowledgeItemDto[];
        pagination: {
            page: number;
            limit: number;
            previousPage: number | null;
            nextPage: number | null;
        };
    }>;
    searchKnowledge(input: SearchKnowledgeInput, workspace?: string): Promise<import("../search.js").UnifiedMergedResults | import("../search.js").UnifiedContextResults>;
    getDetail(id: string, options?: {
        scope?: KnowledgeScope;
        kind?: KnowledgeKind;
        resolved?: boolean;
        includeMembers?: boolean;
    }, workspace?: string): PanelKnowledgeDetailDto;
    addEpisodic(input: Omit<KnowledgeInput, 'scope'> & {
        layerScope?: 'project' | 'global';
    }, workspace?: string): Promise<{
        warnings?: string[] | undefined;
        applied_at?: string | undefined;
        review?: {
            relationship: "overlap" | "conflict" | "independent";
            rationale: string;
            related: string[];
        } | undefined;
        candidate?: {
            closeout: string;
            id: string;
        } | undefined;
        id: string;
        entry: string;
        operation: "create" | "update" | "promote" | "retire";
        state: "pending" | "applying" | "applied";
        sources: string[];
        baseline_sha256: string | null;
        result_sha256: string;
        before: string | null;
        after: string;
    } | KnowledgeRecord | {
        conflicts: import("../knowledge-conflict.js").ConflictMatch[];
        id: string;
        rawId: string;
        source: "kb";
        kind: KnowledgeKind;
        storageKind: import("../kb.js").KnowledgeStorageKind;
        authority: import("../kb.js").KnowledgeAuthority;
        scope: import("../kb.js").KnowledgeLayerScope;
        status: KnowledgeStatus;
        title: string;
        snippet: string;
        content: string;
        sources: string[];
        categories?: string[];
        repositories?: string[];
        keywords?: string[];
        entryScope?: string[];
        confidence?: import("../wiki-entry.js").WikiConfidence;
        conflictsWith?: string[];
        supersedes?: string[];
        promotedFrom?: string[];
        mergedFrom?: string[];
        path?: string;
        type?: string;
        scene?: string;
        session?: string;
        priority?: number;
        tier?: MemoryTier;
        recordKind?: MemoryRecordKind;
        topic?: string;
        tags?: string[];
        synthesisMode?: import("../memory.js").MemorySynthesisMode;
        tierUpdatedAt?: string;
        cooldownUntil?: string;
        fuzzyMemberCount?: number;
        fuzzyTotalMemberCount?: number;
        parentFuzzyIds?: string[];
        expandedMembers?: KnowledgeRecord[];
        fuzzyMembers?: Array<{
            memberId: string;
            state: "folded" | "promoted" | "detached";
            addedAt: string;
            promotedAt?: string;
            member?: KnowledgeRecord;
        }>;
        supersededBy?: string;
        exactValues?: string[];
        sourceMessageScope?: "messages" | "turn";
        occurredAt?: string;
        validUntil?: string;
        createdAt?: string;
        updatedAt?: string;
        version?: number;
        score?: number;
        hop?: number;
        via?: string;
        related?: import("../wiki.js").WikiHit["related"];
    } | {
        conflicts: import("../knowledge-conflict.js").ConflictMatch[];
        warnings?: string[] | undefined;
        applied_at?: string | undefined;
        review?: {
            relationship: "overlap" | "conflict" | "independent";
            rationale: string;
            related: string[];
        } | undefined;
        candidate?: {
            closeout: string;
            id: string;
        } | undefined;
        id: string;
        entry: string;
        operation: "create" | "update" | "promote" | "retire";
        state: "pending" | "applying" | "applied";
        sources: string[];
        baseline_sha256: string | null;
        result_sha256: string;
        before: string | null;
        after: string;
    }>;
    updateEpisodic(id: string, input: KnowledgeInput & {
        layerScope?: 'project' | 'global';
    }, workspace?: string): Promise<{
        warnings?: string[] | undefined;
        applied_at?: string | undefined;
        review?: {
            relationship: "overlap" | "conflict" | "independent";
            rationale: string;
            related: string[];
        } | undefined;
        candidate?: {
            closeout: string;
            id: string;
        } | undefined;
        id: string;
        entry: string;
        operation: "create" | "update" | "promote" | "retire";
        state: "pending" | "applying" | "applied";
        sources: string[];
        baseline_sha256: string | null;
        result_sha256: string;
        before: string | null;
        after: string;
    } | KnowledgeRecord | {
        conflicts: import("../knowledge-conflict.js").ConflictMatch[];
        warnings?: string[] | undefined;
        applied_at?: string | undefined;
        review?: {
            relationship: "overlap" | "conflict" | "independent";
            rationale: string;
            related: string[];
        } | undefined;
        candidate?: {
            closeout: string;
            id: string;
        } | undefined;
        id: string;
        entry: string;
        operation: "create" | "update" | "promote" | "retire";
        state: "pending" | "applying" | "applied";
        sources: string[];
        baseline_sha256: string | null;
        result_sha256: string;
        before: string | null;
        after: string;
    }>;
    deleteEpisodic(id: string, layerScope?: 'project' | 'global', workspace?: string): Promise<{
        warnings?: string[] | undefined;
        applied_at?: string | undefined;
        review?: {
            relationship: "overlap" | "conflict" | "independent";
            rationale: string;
            related: string[];
        } | undefined;
        candidate?: {
            closeout: string;
            id: string;
        } | undefined;
        id: string;
        entry: string;
        operation: "create" | "update" | "promote" | "retire";
        state: "pending" | "applying" | "applied";
        sources: string[];
        baseline_sha256: string | null;
        result_sha256: string;
        before: string | null;
        after: string;
    } | {
        deleted: boolean;
    }>;
    recordFeedback(id: string, outcome: KnowledgeOutcome, scope?: KnowledgeScope, workspace?: string): {
        recorded: boolean;
        id: string;
        outcome: KnowledgeOutcome;
    };
    listTopics(scope?: KnowledgeScope, workspace?: string): {
        scope: KnowledgeScope;
        total: number;
        topics: PanelMemoryTopicDto[];
    };
    consolidate(options?: {
        scope?: 'project' | 'global';
        mode?: ConsolidationMode;
        dryRun?: boolean;
        minClusterSize?: number;
        maxFuzzyParents?: number;
        forceFold?: boolean;
    }, workspace?: string): Promise<PanelConsolidateResultDto>;
    listChanges(options?: {
        scope?: 'project' | 'global';
        entry?: string;
        id?: string;
    }, workspace?: string): PanelWikiChangeDto[];
    proposeChange(input: ProposeWikiChangeInput, workspace?: string): PanelWikiChangeDto;
    applyChange(changeId: string, options?: {
        scope?: 'project' | 'global';
        expectedBaselineSha256?: string | null;
    }, workspace?: string): PanelWikiChangeDto & {
        replayed: boolean;
    };
    telemetry(options?: {
        scope?: KnowledgeScope;
        since?: string;
        syncLint?: boolean;
    }, workspace?: string): PanelTelemetryDto;
    resolveConflict(input: PanelConflictResolutionInput, workspace?: string): ConflictRecord;
    listExporters(workspace?: string): Promise<{
        name: string;
        description: string | undefined;
    }[]>;
    exportKnowledge(options: {
        target?: string;
        scope?: KnowledgeScope;
        kind?: KnowledgeKind;
        categories?: string[];
        since?: string;
        includeDeprecated?: boolean;
        dryRun?: boolean;
        targetProfile?: string;
        out?: string;
    }, workspace?: string): Promise<{
        dry_run: boolean;
        bundle: import("../knowledge-export.js").KnowledgeExportBundle;
        report?: undefined;
    } | {
        dry_run: boolean;
        report: import("../knowledge-export.js").ExportRunReport;
        bundle?: undefined;
    }>;
}
