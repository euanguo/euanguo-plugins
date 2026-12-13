import { KnowledgeReads, type KnowledgeReadsReceipt } from './knowledge-reads.js';
import { type WikiLookupScope, type WikiPrior } from './workflow-knowledge.js';
import { evolveSessionReceipt, nativeCloseoutProject, readEvolveSessions, readNativeCloseoutJobs, runOutcome, sessionEvolveSignals, updateNativeCloseoutJob, workflowDbPath, workflowId, type Artifact, type Assignment, type BoundaryContract, type Mutation, type NativeCloseoutJob, type Run, type Session, type SessionAmendment, type SessionGoal, type SessionPolicy, type WorkflowStep } from './runtime/session-queries.js';
export type { Assignment, BoundaryContract, Mutation, NativeCloseoutJob, SessionAmendment, SessionGoal, SessionPolicy, WorkflowStep, };
export { evolveSessionReceipt, nativeCloseoutProject, readEvolveSessions, readNativeCloseoutJobs, runOutcome, sessionEvolveSignals, updateNativeCloseoutJob, workflowDbPath, workflowId, };
export declare class WorkflowStore {
    readonly root: string;
    private readonly db;
    constructor(root: string);
    close(): void;
    find(id: string): Session | undefined;
    status(id: string): {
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
        boundary_contract?: BoundaryContract;
        goals?: SessionGoal[];
        amendments?: SessionAmendment[];
        policy?: SessionPolicy;
        status: "open" | "completed";
        revision: number;
        created_at: string;
        completed_at?: string;
        steps: import("./runtime/session-queries.js").Step[];
        runs: Run[];
        aliases: Record<string, string>;
        artifacts: Record<string, Artifact>;
    };
    list(filter?: {
        status?: 'open' | 'completed';
        query?: string;
    }): {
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
        policy?: SessionPolicy | undefined;
        goals?: SessionGoal[] | undefined;
        id: string;
        objective: string;
        status: "open" | "completed";
        orchestration_revision: number;
        steps: import("./runtime/session-queries.js").Step[];
    }[];
    private save;
    private change;
    private mutate;
    open(id: string, objective: string, definition: string, steps: WorkflowStep[], change: Mutation, options?: {
        boundaryContract?: BoundaryContract;
        goals?: SessionGoal[];
        policy?: SessionPolicy;
    }): {
        session_id: string;
        status: string;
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
    private validateStep;
    amend(id: string, objective: string, definition: string | undefined, change: Mutation): {
        amendment_id: string;
        previous_objective: string;
        objective: string;
        definition_of_done: string;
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
    chain(id: string, action: 'insert' | 'replace' | 'skip', step: WorkflowStep, after: string | undefined, change: Mutation): {
        step_id: string;
        status: string;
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
    private runDir;
    private packet;
    next(id: string, change: Mutation, gates?: string[], stepId?: string): {
        knowledge_reads?: KnowledgeReadsReceipt | undefined;
        policy?: SessionPolicy | undefined;
        amendments?: SessionAmendment[] | undefined;
        goals?: SessionGoal[] | undefined;
        boundary_contract?: BoundaryContract | undefined;
        session_id: string;
        run_id: string;
        run_dir: string;
        status: import("./runtime/session-queries.js").RunStatus;
        revision: number;
        orchestration_revision: number;
        task: {
            input_refs: string[];
            command: string;
            args: string[];
            goal: string;
        };
        skill_ref: import("./workflow-skills.js").WorkflowSkill;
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
            [k: string]: Artifact;
        };
        skill_reads: {
            reference: import("./workflow-skills.js").WorkflowSkill;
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
    brief(id: string, runId: string): {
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
        knowledge_reads?: KnowledgeReadsReceipt | undefined;
        policy?: SessionPolicy | undefined;
        amendments?: SessionAmendment[] | undefined;
        goals?: SessionGoal[] | undefined;
        boundary_contract?: BoundaryContract | undefined;
        session_id: string;
        run_id: string;
        run_dir: string;
        status: import("./runtime/session-queries.js").RunStatus;
        revision: number;
        orchestration_revision: number;
        task: {
            input_refs: string[];
            command: string;
            args: string[];
            goal: string;
        };
        skill_ref: import("./workflow-skills.js").WorkflowSkill;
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
            [k: string]: Artifact;
        };
        skill_reads: {
            reference: import("./workflow-skills.js").WorkflowSkill;
            reads: {
                path: string;
                sha256: string;
            }[];
            missing: string[];
        };
        retry_of_run_id: string | undefined;
    };
    readSkill(id: string, runId: string, from?: string, destination?: string): {
        recorded: boolean;
        path: string;
        markdown: string;
        sha256: string;
    };
    readArtifact(id: string, runId: string, artifactId: string, scope?: WikiLookupScope): {
        content: string;
        id: string;
        path: string;
        run_id: string;
        sha256: string;
        derived_from: string[];
        status: "sealed";
        wiki_priors?: true;
        kind: string;
        schema: string;
        role: string;
        alias?: string;
    };
    private readProof;
    private cliWikiPriors;
    private outputs;
    check(id: string, runId: string, gates: string[]): {
        completion_preflight: {
            ready: boolean;
            errors: string[];
        };
        knowledge_reads: KnowledgeReadsReceipt | undefined;
        policy?: SessionPolicy | undefined;
        amendments?: SessionAmendment[] | undefined;
        goals?: SessionGoal[] | undefined;
        boundary_contract?: BoundaryContract | undefined;
        session_id: string;
        run_id: string;
        run_dir: string;
        status: import("./runtime/session-queries.js").RunStatus;
        revision: number;
        orchestration_revision: number;
        task: {
            input_refs: string[];
            command: string;
            args: string[];
            goal: string;
        };
        skill_ref: import("./workflow-skills.js").WorkflowSkill;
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
            [k: string]: Artifact;
        };
        skill_reads: {
            reference: import("./workflow-skills.js").WorkflowSkill;
            reads: {
                path: string;
                sha256: string;
            }[];
            missing: string[];
        };
        retry_of_run_id: string | undefined;
    };
    completeRun(id: string, runId: string, summary: string, verdict: 'done' | 'done_with_concerns', gates: string[], change: Mutation): {
        artifact_publication: {
            artifacts: Record<string, Artifact>;
            aliases: Record<string, string>;
        };
        knowledge_reads: KnowledgeReadsReceipt | undefined;
        policy?: SessionPolicy | undefined;
        amendments?: SessionAmendment[] | undefined;
        goals?: SessionGoal[] | undefined;
        boundary_contract?: BoundaryContract | undefined;
        session_id: string;
        run_id: string;
        run_dir: string;
        status: import("./runtime/session-queries.js").RunStatus;
        revision: number;
        orchestration_revision: number;
        task: {
            input_refs: string[];
            command: string;
            args: string[];
            goal: string;
        };
        skill_ref: import("./workflow-skills.js").WorkflowSkill;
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
            [k: string]: Artifact;
        };
        skill_reads: {
            reference: import("./workflow-skills.js").WorkflowSkill;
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
    transition(id: string, runId: string, status: 'running' | 'blocked' | 'failed' | 'cancelled', reason: string, change: Mutation): {
        knowledge_reads?: KnowledgeReadsReceipt | undefined;
        policy?: SessionPolicy | undefined;
        amendments?: SessionAmendment[] | undefined;
        goals?: SessionGoal[] | undefined;
        boundary_contract?: BoundaryContract | undefined;
        session_id: string;
        run_id: string;
        run_dir: string;
        status: import("./runtime/session-queries.js").RunStatus;
        revision: number;
        orchestration_revision: number;
        task: {
            input_refs: string[];
            command: string;
            args: string[];
            goal: string;
        };
        skill_ref: import("./workflow-skills.js").WorkflowSkill;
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
            [k: string]: Artifact;
        };
        skill_reads: {
            reference: import("./workflow-skills.js").WorkflowSkill;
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
    decide(id: string, decisionId: string, verdict: 'proceed' | 'fix' | 'escalate', summary: string, change: Mutation, options?: {
        targetStepId?: string;
        confidence?: number;
    }): {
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
    completeSession(id: string, change: Mutation, project?: string): {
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
    team(id: string, runId: string, action: 'assign' | 'report' | 'cancel', assignment: Assignment, change: Mutation): {
        run_id: string;
        assignment: Assignment;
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
    teamList(id: string, runId: string): Assignment[];
    swarmController(id: string, runId: string): {
        controller_dir: string;
        script: string;
        config_template: string;
    };
    recordKnowledge(id: string, runId: string, update: (trace: KnowledgeReads, pin: (prior: Omit<WikiPrior, 'content_sha256'>) => void) => void): KnowledgeReadsReceipt;
}
