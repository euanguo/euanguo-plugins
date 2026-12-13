import type { DatabaseSync } from 'node:sqlite';
import type { KnowledgePriorReuse, KnowledgeReadsReceipt } from '../knowledge-reads.js';
import type { ConversationMessage } from '../memory.js';
import type { WikiPrior } from '../workflow-knowledge.js';
import { type ArtifactType, type WorkflowSkill } from '../workflow-skills.js';
export type StepStatus = 'pending' | 'running' | 'completed' | 'skipped';
export type RunStatus = 'running' | 'blocked' | 'failed' | 'cancelled' | 'sealed';
export interface BoundaryContract {
    in_scope?: string[];
    out_of_scope?: string[];
    constraints?: string[];
    definition_of_done?: string;
}
export interface SessionGoal {
    id: string;
    goal: string;
    boundary?: string;
    done_when?: string;
    evidence?: string;
    lifecycle?: string[];
    status?: string;
}
export interface SessionAmendment {
    id: string;
    recorded_at: string;
    previous_objective: string;
    objective: string;
    definition_of_done?: string;
    evidence: string[];
    reason?: string;
}
export interface SessionPolicy {
    auto_mode?: boolean;
    goal_mode?: boolean;
}
export interface WorkflowStep {
    id: string;
    command: string;
    args: string[];
    kind?: 'step' | 'decision';
    retry_max?: number;
    decision_ref?: string;
    stage?: string;
    goal_ref?: string;
}
export interface Step extends WorkflowStep {
    status: StepStatus;
    run_id?: string;
    decision?: 'proceed' | 'fix' | 'escalate';
    confidence?: number;
}
export interface Assignment {
    id: string;
    role: string;
    path: string;
    result?: {
        summary: string;
        sha256: string;
    };
    cancellation?: string;
}
export interface Artifact extends ArtifactType {
    id: string;
    path: string;
    run_id: string;
    sha256: string;
    derived_from: string[];
    status: 'sealed';
    wiki_priors?: true;
}
export interface Run {
    id: string;
    owner: string;
    step_id: string;
    status: RunStatus;
    revision: number;
    skill: WorkflowSkill;
    task: {
        command: string;
        args: string[];
        goal: string;
    };
    inputs: string[];
    input_aliases: Record<string, string>;
    reads: Record<string, string>;
    retry_of_run_id?: string;
    started_at?: string;
    summary?: string;
    finished_at?: string;
    verdict?: 'done' | 'done_with_concerns';
    knowledge_reads?: KnowledgeReadsReceipt;
    closeout_evidence?: string;
    wiki_priors?: WikiPrior[];
    priors_reuse?: KnowledgePriorReuse[];
    assignments?: Record<string, Assignment>;
}
export interface Session {
    schema_version: 'evolve-session/1.0';
    id: string;
    objective: string;
    definition_of_done: string;
    boundary_contract?: BoundaryContract;
    goals?: SessionGoal[];
    amendments?: SessionAmendment[];
    policy?: SessionPolicy;
    status: 'open' | 'completed';
    revision: number;
    created_at: string;
    completed_at?: string;
    steps: Step[];
    runs: Run[];
    aliases: Record<string, string>;
    artifacts: Record<string, Artifact>;
}
export interface Mutation {
    actor: string;
    requestId?: string;
    revision?: number;
    runRevision?: number;
    evidence?: string[];
    reason?: string;
}
export interface Publication {
    artifact: Artifact;
    bytes: Buffer;
}
export interface NativeCloseoutJob {
    receipt_id: string;
    session_id: string;
    project: string;
    receipt: ReturnType<typeof evolveSessionReceipt>;
    state: 'pending' | 'running' | 'failed' | 'done';
    attempts: number;
    last_error: string | null;
    updated_at: string;
}
export declare const MAX_ARTIFACT_BYTES: number;
export declare function workflowId(value: unknown, label: string): string;
export declare function changed(id: string, expected: number | undefined, actual: number): void;
export declare function findRun(session: Session, runId: string): Run;
/** 生成 Session 内递增的 Run 编号（run-001 起），兼容历史 run-<uuid> 记录与已有目录。 */
export declare function nextRunId(session: Session, dirExists: (runId: string) => boolean): string;
export declare function findStep(session: Session, id: string): Step;
export declare function isDecisionOnlyStep(step: Pick<WorkflowStep, 'kind' | 'command' | 'decision_ref'>): boolean;
export declare function activeDecision(session: Session): Step | undefined;
export declare function nextAction(session: Session): {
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
export declare function safeFile(root: string, path: string): Buffer | undefined;
export declare function hasFiles(dir: string): boolean;
export declare function expandSlot(directory: string, slot: string): string[];
export declare function artifactMetadata(path: string, bytes: Buffer): ArtifactType;
export declare function workflowDbPath(root: string): string;
export declare function readEvolveSessions(root: string, id?: string): Session[];
export declare function listEvolveSessionSummaries(db: DatabaseSync, filter?: {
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
    steps: Step[];
}[];
/** Run 结局：被重试、失败、阻塞、取消或带顾虑完成均视为非干净结局。 */
export declare function runOutcome(session: Session, run: Run): 'clean' | 'non_clean' | 'pending';
/** Session 完成后提示自进化的信号，供完成回执与提醒共用。 */
export declare function sessionEvolveSignals(session: Session): string[];
export declare function evolveSessionReceipt(session: Session, excludedRunIds?: ReadonlySet<string>): {
    schema_version: 'evolve-session-completion/1.0';
    id: string;
    session_id: string;
    recorded_at: string;
    messages: ConversationMessage[];
};
export declare function ensureNativeCloseouts(db: DatabaseSync): void;
export declare function readNativeCloseoutJobs(root: string, session?: string): NativeCloseoutJob[];
/** The completion receipt is immutable; only the processing state changes. */
export declare function updateNativeCloseoutJob(root: string, receiptId: string, state: NativeCloseoutJob['state'], error?: string): void;
export declare function nativeCloseoutProject(root: string): string;
