import type { z } from "zod";
import type { ModelCandidate } from "../lib/domain-types.ts";
import type { workflowHarnessHostSignals } from "../lib/host-contract.ts";
import type * as HostSchemas from "../lib/host-schemas.ts";
import type { ResolvedSkillText } from "../lib/skill-pack.ts";
/** Runtime-agnostic ports between server services and BB/host adapters. */
type In<S extends z.ZodType> = z.infer<S>;
export type ResolvedSkill = ResolvedSkillText;
export interface WorkflowHostPort {
  inspectWorkspace(input: In<typeof HostSchemas.inspectWorkspaceInputSchema>):
    Promise<In<typeof HostSchemas.inspectWorkspaceOutputSchema>>;
  captureWorkspaceFingerprint(input: In<typeof HostSchemas.captureWorkspaceFingerprintInputSchema>):
    Promise<In<typeof HostSchemas.captureWorkspaceFingerprintInputSchema> extends never ? never : import("../lib/domain-types.ts").TreeFingerprint>;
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
  prepareNativeWorktree(input: In<typeof HostSchemas.prepareNativeWorktreeInputSchema>):
    Promise<In<typeof HostSchemas.prepareNativeWorktreeOutputSchema>>;
  deleteWorktreeBranch(input: In<typeof HostSchemas.deleteWorktreeBranchInputSchema>):
    Promise<In<typeof HostSchemas.deleteWorktreeBranchOutputSchema>>;
  createReviewSnapshot(input: In<typeof HostSchemas.createReviewSnapshotInputSchema>):
    Promise<In<typeof HostSchemas.createReviewSnapshotOutputSchema>>;
  cleanupReviewSnapshot(input: In<typeof HostSchemas.cleanupReviewSnapshotInputSchema>):
    Promise<In<typeof HostSchemas.cleanupReviewSnapshotOutputSchema>>;
  pruneReviewSnapshots(input: In<typeof HostSchemas.pruneReviewSnapshotsInputSchema>):
    Promise<In<typeof HostSchemas.pruneReviewSnapshotsOutputSchema>>;
  readTreeDiff(input: In<typeof HostSchemas.readTreeDiffInputSchema>):
    Promise<In<typeof HostSchemas.readDiffOutputSchema>>;
  extractSymbolAnchors(input: In<typeof HostSchemas.extractSymbolAnchorsInputSchema>):
    Promise<In<typeof HostSchemas.extractSymbolAnchorsOutputSchema>>;
  listPluginWorktrees(input: In<typeof HostSchemas.listPluginWorktreesInputSchema>):
    Promise<In<typeof HostSchemas.listPluginWorktreesOutputSchema>>;
  evaluateAntiGoodhart(input: In<typeof HostSchemas.evaluateAntiGoodhartInputSchema>):
    Promise<In<typeof HostSchemas.evaluateAntiGoodhartOutputSchema>>;
  detectProjectGates(input: In<typeof HostSchemas.detectProjectGatesInputSchema>):
    Promise<In<typeof HostSchemas.detectProjectGatesOutputSchema>>;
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
export interface WorkflowHostRouter {
  /** Return a pure host port bound to `hostId`; never mutates global state. */
  forHost(hostId: string): WorkflowHostPort;
  /** Explicit preference wins; otherwise fail-closed unless exactly one active host exists. */
  resolveDefaultHostId(preferredHostId?: string | null): Promise<string>;
  /** Subscribe to validated host signals from any host daemon. */
  onSignal<K extends keyof typeof workflowHarnessHostSignals>(
    signal: K,
    handler: (event: {
      readonly hostId: string;
      readonly payload: z.infer<(typeof workflowHarnessHostSignals)[K]["payload"]>;
    }) => void | Promise<void>,
  ): () => void;
  /** Subscribe to unexpected plugin worker exits on any host daemon. */
  onWorkerExit(handler: (event: { readonly hostId: string }) => void | Promise<void>): () => void;
}
export interface ReviewSeatSpawnRequest {
  readonly sessionId: string;
  readonly roundId: string;
  readonly seatKey: string;
  readonly fence: number;
  readonly title: string;
  readonly prompt: string;
  readonly providerId: string;
  readonly model: string;
  readonly reasoningLevel?: ModelCandidate["reasoningLevel"];
  readonly parentThreadId: string | null;
  readonly projectId: string;
  readonly environmentId: string;
  readonly hostId: string;
  readonly repoPath: string;
  readonly nonce: string;
}
export interface ThreadHandle {
  readonly threadId: string;
  readonly providerId: string;
  readonly model: string;
}
export interface ThreadSnapshot {
  readonly threadId: string;
  readonly status: "running" | "idle" | "error" | "missing";
  readonly output: string | null;
}
export interface ReviewThreadPort {
  spawnSeat(request: ReviewSeatSpawnRequest): Promise<ThreadHandle>;
  send(threadId: string, prompt: string): Promise<void>;
  get(threadId: string): Promise<ThreadSnapshot>;
  stop(threadId: string): Promise<void>;
  resolveCandidate?(candidate: ModelCandidate, hostId?: string): Promise<ModelCandidate | null>;
  resolveEnvironmentId?(projectId: string, repoPath: string): Promise<string>;
}
export interface SkillResolutionRequest {
  readonly projectId: string;
  readonly environmentId: string | null;
  readonly names: readonly string[];
}
export interface WorkflowSkillPort {
  resolveSkills(request: SkillResolutionRequest): Promise<readonly ResolvedSkill[]>;
}
export interface ClockPort {
  nowMs(): number;
  nowIso(): string;
  sleep(ms: number): Promise<void>;
}
export interface HashPort {
  sha256Hex(value: string): string;
  randomNonce(): string;
}
export interface LoggerPort {
  debug(message: string, fields?: Readonly<Record<string, unknown>>): void;
  info(message: string, fields?: Readonly<Record<string, unknown>>): void;
  warn(message: string, fields?: Readonly<Record<string, unknown>>): void;
  error(message: string, fields?: Readonly<Record<string, unknown>>): void;
}
export const NULL_LOGGER: LoggerPort = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};
