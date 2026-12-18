import type { z } from "zod";
import type {
  ArtifactStatus, HumanGateKind, ModelCandidate,
  NodeExecStatus, PresetScope, RunStatus, TreeFingerprint, WorkspaceMode, WorktreeState,
} from "../lib/domain-types.ts";
import type { WorkflowGraph } from "../lib/graph-ir.ts";
import type * as HostSchemas from "../lib/host-schemas.ts";
import type { GlobalPolicy } from "../lib/policy.ts";
/**
 * Runtime-agnostic ports: the only way the kernel touches the outside world.
 *
 * `kernel/` may import `lib/` and nothing else that does IO, so every side
 * effect — SQLite rows, BB threads, git, skills, time, hashing — arrives as one
 * of these narrow interfaces. Tests bind them to in-memory fakes; `server/`
 * binds them to BB and the host RPC. Host methods are typed straight from the
 * Layer-0 RPC schemas so the port cannot drift from the contract.
 */
type In<S extends z.ZodType> = z.infer<S>;
/* ------------------------------------------------------------------ rows --- */
/** `wh_runs` — one frozen graph + policy snapshot per run. */
export interface WorkflowRunRecord {
  readonly id: string; readonly projectId: string; readonly projectKey: string;
  readonly hostId: string; readonly environmentId: string; readonly environmentPath: string;
  readonly baseBranch: string; readonly originThreadId: string | null; readonly title: string;
  readonly presetId: string | null; readonly presetScope: PresetScope | null;
  readonly graphVersion: number; readonly graphHash: string; readonly graph: WorkflowGraph;
  readonly policy: GlobalPolicy; readonly runInput: Readonly<Record<string, unknown>>;
  readonly status: RunStatus; readonly baseSha: string | null; readonly activeCheckpointSha: string | null;
  /** Accumulated running time; human gate waiting is deliberately excluded. */
  readonly activeDurationMs: number;
  /** Non-null while the run is actively consuming the duration budget. */
  readonly activeSince: number | null;
  readonly spentUsd: number; readonly approvedGraphHash: string | null;
  readonly createdAt: number; readonly updatedAt: number;
}
/** `wh_node_executions` — one row per node visit and attempt. */
export interface WorkflowNodeExecutionRecord {
  readonly id: string; readonly runId: string; readonly nodeId: string;
  readonly parentExecId: string | null; readonly itemKey: string | null;
  readonly visitIndex: number; readonly attempt: number;
  /** Monotonic dispatch fence: a stale submission never lands. */
  readonly fence: number;
  readonly status: NodeExecStatus;
  /** Router selection, so flow tokens are derivable from persisted rows. */
  readonly routeTo: string | null;
  readonly threadId: string | null;
  /** One-time spawn nonce binding a managed thread to this execution. */
  readonly spawnNonce: string | null;
  readonly providerId: string | null; readonly model: string | null;
  readonly vendorFamily: string | null; readonly quotaPoolKey: string | null;
  readonly workspaceMode: WorkspaceMode | null; readonly workspacePath: string | null;
  readonly allowedScope: readonly string[];
  readonly beforeFingerprint: TreeFingerprint | null; readonly afterFingerprint: TreeFingerprint | null;
  /** Frozen per-file hashes at submission, the `scoped_inplace` frontier. */
  readonly postSubmitHashes: Readonly<Record<string, string>> | null;
  readonly snapshotSha: string | null; readonly reuseCount: number;
  readonly output: unknown; readonly error: string | null;
  readonly startedAt: number | null; readonly finishedAt: number | null;
}
/** `wh_artifacts` — typed payloads; findings live here, reduced by the kernel. */
export interface WorkflowArtifactRecord {
  readonly id: string; readonly runId: string; readonly nodeExecId: string | null;
  readonly kind: string; readonly artifactKey: string; readonly status: ArtifactStatus;
  readonly payload: unknown; readonly createdAt: number; readonly updatedAt: number;
}
/** `wh_events` — append-only audit stream, unique by `(runId, eventKey)`. */
export interface WorkflowEventRecord {
  readonly runId: string; readonly nodeExecId: string | null; readonly eventKey: string;
  readonly eventType: string; readonly actor: string; readonly payload: unknown;
  readonly createdAt: number;
}
/** `wh_run_worktrees` — registered before creation so leftovers stay findable. */
export interface WorkflowWorktreeRecord {
  readonly id: string; readonly runId: string; readonly nodeExecId: string | null;
  readonly itemKey: string | null; readonly path: string; readonly branch: string;
  readonly state: WorktreeState; readonly headSha: string | null;
  readonly createdAt: number; readonly updatedAt: number;
}
/* ----------------------------------------------------------------- store --- */
export interface WorkflowStorePort {
  getRun(runId: string): Promise<WorkflowRunRecord | null>;
  listRuns(): Promise<readonly WorkflowRunRecord[]>;
  putRun(run: WorkflowRunRecord): Promise<void>;
  listNodeExecutions(runId: string): Promise<readonly WorkflowNodeExecutionRecord[]>;
  insertNodeExecution(record: WorkflowNodeExecutionRecord): Promise<void>;
  putNodeExecution(record: WorkflowNodeExecutionRecord): Promise<void>;
  listArtifacts(runId: string): Promise<readonly WorkflowArtifactRecord[]>;
  putArtifact(record: WorkflowArtifactRecord): Promise<void>;
  /** False when `(runId, eventKey)` already exists; writes stay idempotent. */
  appendEvent(event: WorkflowEventRecord): Promise<boolean>;
  listEvents(runId: string): Promise<readonly WorkflowEventRecord[]>;
  listWorktrees(runId: string): Promise<readonly WorkflowWorktreeRecord[]>;
  putWorktree(record: WorkflowWorktreeRecord): Promise<void>;
  getConfig(key: string): Promise<unknown>;
  setConfig(key: string, value: unknown): Promise<void>;
  /** Optional key scan for crash reconciliation (e.g. orphaned checkout locks). */
  listConfigKeys?(): Promise<readonly string[]>;
  /** Run a unit of store work atomically; sync or Promise-returning callback. */
  transaction<T>(fn: () => T): T;
}
/* ------------------------------------------------------------------ host --- */
/** Machine physics, one method per host RPC the kernel actually calls. */
export interface WorkflowHostPort {
  inspectWorkspace(input: In<typeof HostSchemas.inspectWorkspaceInputSchema>):
    Promise<In<typeof HostSchemas.inspectWorkspaceOutputSchema>>;
  captureWorkspaceFingerprint(input: In<typeof HostSchemas.captureWorkspaceFingerprintInputSchema>):
    Promise<TreeFingerprint>;
  captureScopedFileHashes(input: In<typeof HostSchemas.captureScopedFileHashesInputSchema>):
    Promise<In<typeof HostSchemas.captureScopedFileHashesOutputSchema>>;
  readDiff(input: In<typeof HostSchemas.readDiffInputSchema>):
    Promise<In<typeof HostSchemas.readDiffOutputSchema>>;
  createCheckpoint(input: { readonly repoPath: string; readonly runId: string; readonly label: string }):
    Promise<In<typeof HostSchemas.createCheckpointOutputSchema>>;
  rollbackCheckpoint(input: In<typeof HostSchemas.rollbackCheckpointInputSchema>):
    Promise<In<typeof HostSchemas.rollbackCheckpointOutputSchema>>;
  localCommitOnly(input: In<typeof HostSchemas.localCommitOnlyInputSchema>):
    Promise<In<typeof HostSchemas.localCommitOnlyOutputSchema>>;
  createWorktree(input: In<typeof HostSchemas.createWorktreeInputSchema>):
    Promise<In<typeof HostSchemas.createWorktreeOutputSchema>>;
  prepareAndReverseMerge(input: In<typeof HostSchemas.prepareAndReverseMergeInputSchema>):
    Promise<In<typeof HostSchemas.prepareAndReverseMergeOutputSchema>>;
  mergeWorktree(input: In<typeof HostSchemas.mergeWorktreeInputSchema>):
    Promise<In<typeof HostSchemas.mergeWorktreeOutputSchema>>;
  cleanupWorktree(input: In<typeof HostSchemas.cleanupWorktreeInputSchema>):
    Promise<In<typeof HostSchemas.cleanupWorktreeOutputSchema>>;
  listPluginWorktrees(input: In<typeof HostSchemas.listPluginWorktreesInputSchema>):
    Promise<In<typeof HostSchemas.listPluginWorktreesOutputSchema>>;
  evaluateAntiGoodhart(input: In<typeof HostSchemas.evaluateAntiGoodhartInputSchema>):
    Promise<In<typeof HostSchemas.evaluateAntiGoodhartOutputSchema>>;
  detectProjectGates(input: In<typeof HostSchemas.detectProjectGatesInputSchema>):
    Promise<In<typeof HostSchemas.detectProjectGatesOutputSchema>>;
  executeProjectGates(input: In<typeof HostSchemas.executeProjectGatesInputSchema>):
    Promise<In<typeof HostSchemas.executeProjectGatesOutputSchema>>;
  executeReadOnlyProbes(input: In<typeof HostSchemas.executeReadOnlyProbesInputSchema>):
    Promise<In<typeof HostSchemas.executeReadOnlyProbesOutputSchema>>;
  hostJobStart(input: In<typeof HostSchemas.hostJobStartInputSchema>):
    Promise<In<typeof HostSchemas.hostJobStartOutputSchema>>;
  hostJobPoll(input: In<typeof HostSchemas.hostJobPollInputSchema>):
    Promise<In<typeof HostSchemas.hostJobPollOutputSchema>>;
  hostJobCancel(input: In<typeof HostSchemas.hostJobCancelInputSchema>):
    Promise<In<typeof HostSchemas.hostJobCancelOutputSchema>>;
  openspecOp(input: In<typeof HostSchemas.openspecOpInputSchema>):
    Promise<In<typeof HostSchemas.openspecOpOutputSchema>>;
  readRepoPresets(input: In<typeof HostSchemas.readRepoPresetsInputSchema>):
    Promise<In<typeof HostSchemas.readRepoPresetsOutputSchema>>;
  writeRepoPreset(input: In<typeof HostSchemas.writeRepoPresetInputSchema>):
    Promise<In<typeof HostSchemas.writeRepoPresetOutputSchema>>;
  deleteRepoPreset(input: In<typeof HostSchemas.deleteRepoPresetInputSchema>):
    Promise<In<typeof HostSchemas.deleteRepoPresetOutputSchema>>;
}
/* ---------------------------------------------------------------- thread --- */
export interface ResolvedSkill {
  readonly name: string; readonly path: string; readonly body: string;
}
export interface ThreadSpawnRequest {
  readonly runId: string; readonly nodeExecId: string; readonly title: string;
  readonly prompt: string; readonly providerId: string; readonly model: string;
  readonly reasoningLevel?: ModelCandidate["reasoningLevel"];
  readonly skills: readonly ResolvedSkill[]; readonly nonce: string;
  readonly parentThreadId: string | null;
  readonly projectId: string; readonly environmentId: string; readonly hostId: string;
  readonly workspaceMode: WorkspaceMode; readonly workspacePath: string;
  readonly visitIndex: number; readonly attempt: number;
}
export interface ThreadHandle {
  readonly threadId: string; readonly providerId: string; readonly model: string;
  /** In-memory drivers may close a seat inline; real threads settle later. */
  readonly output?: string;
}
export interface ThreadSnapshot {
  readonly threadId: string; readonly status: "running" | "idle" | "error" | "missing";
  readonly output: string | null;
}
export interface HumanInputRequest {
  readonly runId: string; readonly nodeExecId: string; readonly threadId: string | null;
  readonly gateKind: HumanGateKind; readonly title: string; readonly body: string;
  readonly formSchema?: Readonly<Record<string, unknown>>;
}
export interface HumanInputResult {
  readonly answered: boolean; readonly answers: Readonly<Record<string, unknown>>;
}
export interface WorkflowThreadPort {
  spawn(request: ThreadSpawnRequest): Promise<ThreadHandle>;
  send(threadId: string, prompt: string): Promise<void>;
  get(threadId: string): Promise<ThreadSnapshot>;
  stop(threadId: string): Promise<void>;
  output(threadId: string): Promise<string>;
  /** Thread-bound UI gate; BB maps this to `bb.ui.requestInput()`. */
  requestHumanInput(request: HumanInputRequest): Promise<HumanInputResult>;
  /**
   * Map a profile candidate onto the live host catalog before a spawn, so a
   * vendor-prefixed or renamed model is resolved instead of failing (#P0-3).
   * `null` means this host cannot run the candidate at all.
   */
  resolveCandidate?(candidate: ModelCandidate, hostId?: string): Promise<ModelCandidate | null>;
}
/* ------------------------------------------------------- skills + clocks --- */
export interface SkillResolutionRequest {
  readonly projectId: string; readonly environmentId: string | null; readonly names: readonly string[];
}
export interface WorkflowSkillPort {
  resolveSkills(request: SkillResolutionRequest): Promise<readonly ResolvedSkill[]>;
}
export interface ClockPort {
  nowMs(): number;
  nowIso(): string;
  /** Injected so tests never wait on real time. */
  sleep(ms: number): Promise<void>;
}
export interface HashPort {
  sha256Hex(value: string): string;
  /** One-time spawn nonce; never derived from user-writable metadata. */
  randomNonce(): string;
}
export interface LoggerPort {
  debug(message: string, fields?: Readonly<Record<string, unknown>>): void;
  info(message: string, fields?: Readonly<Record<string, unknown>>): void;
  warn(message: string, fields?: Readonly<Record<string, unknown>>): void;
  error(message: string, fields?: Readonly<Record<string, unknown>>): void;
}
export interface KernelPorts {
  readonly store: WorkflowStorePort;
  readonly host: WorkflowHostPort;
  readonly threads: WorkflowThreadPort;
  readonly skills: WorkflowSkillPort;
  readonly clock: ClockPort;
  readonly hash: HashPort;
  readonly logger: LoggerPort;
}
/** Default logger for tests and CLI paths that deliberately stay quiet. */
export const NULL_LOGGER: LoggerPort = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };
