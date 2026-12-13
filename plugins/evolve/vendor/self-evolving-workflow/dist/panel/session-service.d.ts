import type { HistoryEntryRole } from '../history/transcript-adapters.js';
import type { MemoryHost } from '../memory-config.js';
import type { AgentMode, AgentSessionStatus, WorktreeSpec } from '../orchestrator/types.js';
import type { PanelContextManager } from './context.js';
import type { PanelArtifactDto, PanelHistoryEntriesDto, PanelSessionsOverviewDto } from './types.js';
export declare class PanelSessionService {
    private readonly manager;
    constructor(manager: PanelContextManager);
    getOverview(options?: {
        selectedWorkflowId?: string;
        allProjects?: boolean;
        limit?: number;
    }, workspace?: string): Promise<PanelSessionsOverviewDto>;
    getWorkflowSession(sessionId: string, workspace?: string): {
        orchestration_revision: number;
        continuation: {
            action: string;
            authority: string;
            run_id?: undefined;
            decision_ref?: undefined;
        } | {
            action: string;
            run_id: string;
            authority: string;
            decision_ref?: undefined;
        } | {
            action: string;
            decision_ref: string | undefined;
            authority: string;
            run_id?: undefined;
        };
        schema_version: "evolve-session/1.0";
        id: string;
        objective: string;
        definition_of_done: string;
        boundary_contract?: import("../workflow-runtime.js").BoundaryContract;
        goals?: import("../workflow-runtime.js").SessionGoal[];
        amendments?: import("../workflow-runtime.js").SessionAmendment[];
        policy?: import("../workflow-runtime.js").SessionPolicy;
        status: "open" | "completed";
        revision: number;
        created_at: string;
        completed_at?: string;
        steps: import("../runtime/session-queries.js").Step[];
        runs: import("../runtime/session-queries.js").Run[];
        aliases: Record<string, string>;
        artifacts: Record<string, import("../runtime/session-queries.js").Artifact>;
    };
    readWorkflowArtifact(sessionId: string, artifactId: string, workspace?: string): PanelArtifactDto;
    decideWorkflowStep(sessionId: string, input: {
        decisionId: string;
        verdict: 'proceed' | 'fix' | 'escalate';
        summary: string;
        actor?: string;
        revision?: number;
        evidence?: string[];
        targetStepId?: string;
        confidence?: number;
    }, workspace?: string): {
        confidence?: number | undefined;
        decision_ref: string;
        verdict: "proceed" | "fix" | "escalate";
        summary: string;
    } & {
        session_id: string;
        orchestration_revision: number;
        continuation: {
            action: string;
            authority: string;
            run_id?: undefined;
            decision_ref?: undefined;
        } | {
            action: string;
            run_id: string;
            authority: string;
            decision_ref?: undefined;
        } | {
            action: string;
            decision_ref: string | undefined;
            authority: string;
            run_id?: undefined;
        };
    } & {
        receipt: {
            request_id: string;
            action: string;
            actor: string;
            recorded_at: string;
            evidence: string[];
            reason?: string;
        };
    };
    transitionWorkflowRun(sessionId: string, runId: string, input: {
        status: 'running' | 'blocked' | 'failed' | 'cancelled';
        reason: string;
        actor?: string;
        revision?: number;
        runRevision?: number;
        evidence?: string[];
    }, workspace?: string): {
        knowledge_reads?: import("../knowledge-reads.js").KnowledgeReadsReceipt | undefined;
        policy?: import("../workflow-runtime.js").SessionPolicy | undefined;
        amendments?: import("../workflow-runtime.js").SessionAmendment[] | undefined;
        goals?: import("../workflow-runtime.js").SessionGoal[] | undefined;
        boundary_contract?: import("../workflow-runtime.js").BoundaryContract | undefined;
        session_id: string;
        run_id: string;
        run_dir: string;
        status: import("../runtime/session-queries.js").RunStatus;
        revision: number;
        orchestration_revision: number;
        task: {
            input_refs: string[];
            command: string;
            args: string[];
            goal: string;
        };
        skill_ref: import("../workflow-skills.js").WorkflowSkill;
        skill_entry_path: string;
        gates: {
            entry: string[];
            exit: string[];
        };
        upstream_aliases: Record<string, string>;
        knowledge_profile: {
            memory_types?: string[] | undefined;
            wiki?: string[] | undefined;
            categories?: ("coding" | "arch" | "debug" | "test" | "review" | "learning" | "ui")[] | undefined;
            task: string;
        };
        upstream: {
            [k: string]: import("../runtime/session-queries.js").Artifact;
        };
        skill_reads: {
            reference: import("../workflow-skills.js").WorkflowSkill;
            reads: {
                path: string;
                sha256: string;
            }[];
            missing: string[];
        };
        retry_of_run_id: string | undefined;
    } & {
        session_id: string;
        orchestration_revision: number;
        continuation: {
            action: string;
            authority: string;
            run_id?: undefined;
            decision_ref?: undefined;
        } | {
            action: string;
            run_id: string;
            authority: string;
            decision_ref?: undefined;
        } | {
            action: string;
            decision_ref: string | undefined;
            authority: string;
            run_id?: undefined;
        };
    } & {
        receipt: {
            request_id: string;
            action: string;
            actor: string;
            recorded_at: string;
            evidence: string[];
            reason?: string;
        };
    };
    completeWorkflowSession(sessionId: string, input: {
        actor?: string;
        revision?: number;
        evidence?: string[];
        project?: string;
    }, workspace?: string): {
        recommended_actions: string[];
        evolve_signals?: string[] | undefined;
        review_command?: string | undefined;
        status: "completed";
        completed_at: string;
        completion_id: string;
        closeout_state: "pending";
        closeout_project: string;
        closeout_command: string;
        evolve_reminder: boolean;
    } & {
        session_id: string;
        orchestration_revision: number;
        continuation: {
            action: string;
            authority: string;
            run_id?: undefined;
            decision_ref?: undefined;
        } | {
            action: string;
            run_id: string;
            authority: string;
            decision_ref?: undefined;
        } | {
            action: string;
            decision_ref: string | undefined;
            authority: string;
            run_id?: undefined;
        };
    } & {
        receipt: {
            request_id: string;
            action: string;
            actor: string;
            recorded_at: string;
            evidence: string[];
            reason?: string;
        };
    };
    listManagedAgents(filter?: {
        provider?: string;
        status?: AgentSessionStatus;
    }, workspace?: string): {
        providers: import("../orchestrator/types.js").ProviderSummary[];
        sessions: import("../orchestrator/types.js").AgentSessionRecord[];
    };
    getManagedAgent(sessionId: string, workspace?: string): import("../orchestrator/types.js").AgentSessionRecord;
    createManagedAgent(input: {
        provider: string;
        mode?: AgentMode;
        model?: string;
        worktree?: WorktreeSpec | boolean;
        cwd?: string;
    }, workspace?: string): Promise<import("../orchestrator/types.js").AgentSessionRecord>;
    sendManagedAgentTurn(sessionId: string, input: {
        prompt: string;
        timeoutMs?: number;
    }, workspace?: string): Promise<import("../orchestrator/types.js").AgentTurnResult>;
    interruptManagedAgent(sessionId: string, reason?: string, workspace?: string): Promise<{
        interrupted: boolean;
        sessionId: string;
    }>;
    closeManagedAgent(sessionId: string, options?: {
        removeWorktree?: boolean;
        forceWorktree?: boolean;
        deleteBranch?: boolean;
    }, workspace?: string): Promise<{
        closed: boolean;
        worktreeRemoved?: boolean;
        branchDeleted?: string;
    }>;
    listHostSessions(options?: {
        hosts?: readonly MemoryHost[];
        session?: string;
        since?: string;
        signalsOnly?: boolean;
        allProjects?: boolean;
        limit?: number;
    }, workspace?: string): Promise<import("../memory-history.js").HistorySessionSummary[]>;
    searchHostSessions(options?: {
        query?: string;
        regex?: boolean;
        hosts?: readonly MemoryHost[];
        session?: string;
        roles?: readonly HistoryEntryRole[];
        skill?: string;
        signalsOnly?: boolean;
        since?: string;
        allProjects?: boolean;
        includeTools?: boolean;
        limit?: number;
        page?: number;
    }, workspace?: string): Promise<{
        total: number;
        results: import("../memory-history.js").HistorySearchHit[];
        pagination: ReturnType<typeof import("../common.js").pagination>;
    }>;
    showHostSession(options: {
        session: string;
        host?: MemoryHost;
        anchor?: string;
        context?: number;
        includeTools?: boolean;
        allProjects?: boolean;
        page?: number;
        limit?: number;
    }, workspace?: string): Promise<PanelHistoryEntriesDto>;
    syncHost(hostInput?: string, session?: string, workspace?: string): Promise<{
        root: string;
        results: {
            sessions: number;
            processed: number;
            remembered: number;
            failures: {
                path: string;
                error: string;
            }[];
            host: "codex" | "claude" | "agy";
        }[];
    }>;
    harvestHostSession(sessionId: string, host?: MemoryHost, workspace?: string): Promise<{
        id: string;
        replayed?: boolean;
        candidates: Array<Record<string, unknown>>;
        [key: string]: unknown;
    }>;
}
