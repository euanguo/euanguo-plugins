import { z } from "zod";
import {
  CheckLedgerEntrySchema, EpochMsSchema, GateTierSchema, GitObjectIdSchema, GitRefSchema,
  RepoScopePatternSchema, Sha256HexSchema, WorkspaceModeSchema, WorktreeStateSchema,
} from "./domain-types.ts";
import {
  OpaqueIdSchema, PresetIdSchema, RunIdSchema,
} from "./ids.ts";
/**
 * Host RPC contract: every filesystem, git, worktree, gate, and long-job
 * operation the server may request from the machine that owns the workspace.
 *
 * The server never reads a disk directly. Long work runs through
 * `hostJobStart`/`hostJobPoll`/`hostJobCancel` plus progress signals so a jumbo
 * build cannot hit the 30-minute RPC ceiling.
 */
export interface HostMethodContract {
  readonly input: z.ZodType;
  readonly output: z.ZodType;
  readonly experimental_description?: string;
  readonly experimental_retryable?: boolean;
}
/**
 * Host RPC schemas.
 *
 * Split from the contract table so each file stays well under the structural
 * wall. Every input is strict: an unknown host parameter is a bug, not a
 * silently ignored field.
 */
export const RepoPathSchema = z.string().trim().min(1).max(4096);
export const RelativePathSchema = z.string().trim().min(1).max(1024);
export const BranchSchema = z
  .string()
  .trim()
  .min(1)
  .max(180)
  .regex(/^[A-Za-z0-9._/-]+$/u, "branch name")
  .refine(
    (branch) =>
      !branch.includes("..") &&
      !branch.startsWith("/") &&
      !branch.endsWith("/") &&
      !branch.endsWith(".lock"),
    "unsafe branch name",
  );
export const CommandSchema = z.string().trim().min(1).max(1000);
export const CommandListSchema = z.array(CommandSchema).min(1).max(32);
export const WorktreePathSchema = z.string().trim().min(1).max(4096);
export const JobIdSchema = z.string().min(1).max(120);
export const OutputTailSchema = z.string().max(200_000);
export const JobStatusSchema = z.enum(["running", "succeeded", "failed", "cancelled"]);
export const readDataDirectoryInputSchema = z.strictObject({});
export const readDataDirectoryOutputSchema = z.strictObject({ dataDir: z.string().min(1) });
export const inspectWorkspaceInputSchema = z.strictObject({
  repoPath: RepoPathSchema,
  diffBaseRef: GitRefSchema.optional(),
  baseBranch: BranchSchema.optional(),
});
export const inspectWorkspaceOutputSchema = z.strictObject({
  path: RepoPathSchema, exists: z.boolean(), isGitRepo: z.boolean(),
  repositoryRoot: z.string().nullable(), commonDir: z.string().nullable(),
  branch: z.string().nullable(), headSha: GitObjectIdSchema.nullable(), remoteUrl: z.string().nullable(),
  dirtyPaths: z.array(RelativePathSchema).max(10_000), hasUnmergedPaths: z.boolean(),
  resolvedDiffBaseSha: GitObjectIdSchema.nullable().optional(),
});
export const captureWorkspaceFingerprintInputSchema = z.strictObject({ repoPath: RepoPathSchema, workspaceMode: WorkspaceModeSchema, scopes: z.array(RepoScopePatternSchema).max(64).optional() });
export const captureScopedFileHashesInputSchema = z.strictObject({ repoPath: RepoPathSchema, scopes: z.array(RepoScopePatternSchema).min(1).max(64), includeUntracked: z.boolean() });
export const scopedFileHashSchema = z.strictObject({ path: RelativePathSchema, sha256: Sha256HexSchema, sizeBytes: z.number().int().nonnegative() });
export const captureScopedFileHashesOutputSchema = z.strictObject({ files: z.array(scopedFileHashSchema).max(100_000), digest: Sha256HexSchema });
export const snapshotFileSchema = z.strictObject({ path: RelativePathSchema, sha256: Sha256HexSchema, contentBase64: z.string().max(20_000_000) });
export const restoreScopedFilesInputSchema = z.strictObject({ repoPath: RepoPathSchema, snapshot: z.array(snapshotFileSchema).max(100_000) });
export const restoreScopedFilesOutputSchema = z.strictObject({ restored: z.array(RelativePathSchema).max(100_000), skipped: z.array(RelativePathSchema).max(100_000) });
export const createCheckpointInputSchema = z.strictObject({ repoPath: RepoPathSchema, runId: RunIdSchema, label: z.string().trim().min(1).max(120) });
export const createCheckpointOutputSchema = z.strictObject({ sha: GitObjectIdSchema });
export const rollbackCheckpointInputSchema = z.strictObject({ repoPath: RepoPathSchema, sha: GitObjectIdSchema });
export const rollbackCheckpointOutputSchema = z.strictObject({ headSha: GitObjectIdSchema });
export const localCommitOnlyInputSchema = z.strictObject({
  repoPath: RepoPathSchema,
  runId: RunIdSchema,
  message: z.string().trim().min(1).max(4000),
  /** Paths allowed into the commit; omit for no scope filter, [] is rejected. */
  allowPaths: z.array(RepoScopePatternSchema).max(100_000).optional(),
  expectedHeadSha: GitObjectIdSchema.optional(),
});
        export const localCommitOnlyOutputSchema = z.strictObject({ sha: GitObjectIdSchema });
export const diffBaseSchema = z.union([
  z.enum(["run_base", "last_checkpoint", "head"]),
  z.strictObject({
    kind: z.literal("commit"),
    sha: GitObjectIdSchema })]);
export const readDiffInputSchema = z.strictObject({
  repoPath: RepoPathSchema,
  base: diffBaseSchema,
  baseSha: GitObjectIdSchema.optional(),
  mode: z.enum(["stat", "indexed", "inline"]),
  scopes: z.array(RepoScopePatternSchema).max(64).optional(),
});
        export const readDiffOutputSchema = z.strictObject({ stat: z.string().max(200_000), patch: z.string().max(4_000_000), filesChanged: z.array(RelativePathSchema).max(100_000), truncated: z.boolean() });
export const createWorktreeInputSchema = z.strictObject({
  repoPath: RepoPathSchema,
  runId: RunIdSchema,
  nodeExecId: OpaqueIdSchema,
  itemKey: z.string().trim().min(1).max(120),
  branch: BranchSchema,
  baseRef: z.string().trim().min(1).max(200),
  seedMode: z.enum(["head", "working_tree_snapshot"]),
});
        export const createWorktreeOutputSchema = z.strictObject({ worktreePath: WorktreePathSchema, branch: BranchSchema, headSha: GitObjectIdSchema });
        export const prepareAndReverseMergeInputSchema = z.strictObject({ repoPath: RepoPathSchema, worktreePath: WorktreePathSchema, targetBranch: BranchSchema });
        export const prepareAndReverseMergeOutputSchema = z.strictObject({ ok: z.boolean(), conflicts: z.array(RelativePathSchema).max(10_000), headSha: GitObjectIdSchema });
export const mergeWorktreeInputSchema = z.strictObject({
  repoPath: RepoPathSchema,
  worktreePath: WorktreePathSchema,
  selectionKey: z.string().trim().min(1).max(200),
  strategy: z.enum(["reverse_merge_self_heal", "fail_fast"]),
  message: z.string().trim().min(1).max(4000),
});
        export const mergeWorktreeOutputSchema = z.strictObject({ merged: z.boolean(), headSha: GitObjectIdSchema.nullable(), conflicts: z.array(RelativePathSchema).max(10_000) });
        export const cleanupWorktreeInputSchema = z.strictObject({ repoPath: RepoPathSchema, worktreePath: WorktreePathSchema, deleteBranch: z.boolean() });
        export const cleanupWorktreeOutputSchema = z.strictObject({ cleaned: z.boolean(), branchDeleted: z.boolean() });
        export const runWorktreeRecordSchema = z.strictObject({ path: WorktreePathSchema, branch: BranchSchema, state: WorktreeStateSchema, runId: RunIdSchema.optional(), nodeExecId: OpaqueIdSchema.optional(), itemKey: z.string().trim().min(1).max(120).optional(), headSha: GitObjectIdSchema.optional() });
        export const listPluginWorktreesInputSchema = z.strictObject({ repoPath: RepoPathSchema, runId: RunIdSchema.optional() });
        export const listPluginWorktreesOutputSchema = z.strictObject({ worktrees: z.array(runWorktreeRecordSchema).max(10_000) });
export const antiGoodhartViolationSchema = z.strictObject({
  path: RelativePathSchema,
  ruleId: z.string().trim().min(1).max(120),
  severity: z.enum(["P0", "P1", "P2"]),
  message: z.string().min(1).max(4000),
});
export const evaluateAntiGoodhartInputSchema = z.strictObject({
  repoPath: RepoPathSchema,
  base: z.enum(["run_base", "last_checkpoint"]),
  baseSha: GitObjectIdSchema.optional(),
  scopeGlobs: z.array(RepoScopePatternSchema).max(64),
  justifications: z.array(z.string().max(8000)).max(128),
  protectedGlobs: z.array(RepoScopePatternSchema).max(256).optional(),
});
        export const evaluateAntiGoodhartOutputSchema = z.strictObject({ ok: z.boolean(), violations: z.array(antiGoodhartViolationSchema).max(10_000), scannedFiles: z.number().int().nonnegative() });
        export const detectedGateSchema = z.strictObject({ tier: GateTierSchema, commands: CommandListSchema, source: z.string().trim().min(1).max(120) });
        export const detectProjectGatesInputSchema = z.strictObject({ repoPath: RepoPathSchema });
        export const detectProjectGatesOutputSchema = z.strictObject({ gates: z.array(detectedGateSchema).max(16) });
        export const executeProjectGatesInputSchema = z.strictObject({ repoPath: RepoPathSchema, runId: RunIdSchema, nodeExecId: OpaqueIdSchema, tier: GateTierSchema, commands: CommandListSchema, timeoutSec: z.number().int().positive().max(86_400) });
        export const executeProjectGatesOutputSchema = z.strictObject({ ledger: CheckLedgerEntrySchema, outputTail: OutputTailSchema });
        export const readOnlyProbeSchema = z.strictObject({ probeKey: z.string().trim().min(1).max(120), command: CommandSchema, timeoutSec: z.number().int().positive().max(3600).optional() });
        export const probeResultSchema = z.strictObject({ probeKey: z.string().trim().min(1).max(120), exitCode: z.number().int(), durationMs: z.number().int().nonnegative(), timedOut: z.boolean(), outputDigest: Sha256HexSchema, outputTail: OutputTailSchema, error: z.string().trim().min(1).max(200).optional() });
        export const executeReadOnlyProbesInputSchema = z.strictObject({ repoPath: RepoPathSchema, worktreePath: WorktreePathSchema, probes: z.array(readOnlyProbeSchema).min(1).max(64) });
        export const executeReadOnlyProbesOutputSchema = z.strictObject({ probes: z.array(probeResultSchema).max(64) });
export const hostJobStartInputSchema = z.strictObject({
  repoPath: RepoPathSchema,
  runId: RunIdSchema,
  nodeExecId: OpaqueIdSchema,
  kind: z.enum(["project_gates", "openspec", "custom"]),
  payload: z.record(z.string(), z.unknown()),
});
        export const hostJobStartOutputSchema = z.strictObject({ jobId: JobIdSchema });
        export const hostJobPollInputSchema = z.strictObject({ jobId: JobIdSchema });
        export const hostJobPollOutputSchema = z.strictObject({ jobId: JobIdSchema, status: JobStatusSchema, progressPct: z.number().int().min(0).max(100).optional(), exitCode: z.number().int().nullable(), outputTail: OutputTailSchema, logPath: z.string().min(1).max(4096).optional(), startedAt: EpochMsSchema, finishedAt: EpochMsSchema.optional() });
        export const hostJobCancelInputSchema = z.strictObject({ jobId: JobIdSchema });
        export const hostJobCancelOutputSchema = z.strictObject({ cancelled: z.boolean() });
        export const repoPresetEntrySchema = z.strictObject({ id: PresetIdSchema, path: z.string().min(1).max(4096), json: z.string().max(2_000_000) });
        /** Which `.bb/` directory a repository-scoped document lives in. */
        export const repoPresetSubdirSchema = z.enum(["playbooks", "node-packs"]);
        export const readRepoPresetsInputSchema = z.strictObject({ repoPath: RepoPathSchema, subdir: repoPresetSubdirSchema.optional() });
        export const readRepoPresetsOutputSchema = z.strictObject({ presets: z.array(repoPresetEntrySchema).max(256) });
        export const writeRepoPresetInputSchema = z.strictObject({ repoPath: RepoPathSchema, id: PresetIdSchema, json: z.string().max(2_000_000), subdir: repoPresetSubdirSchema.optional() });
        export const writeRepoPresetOutputSchema = z.strictObject({ path: z.string().min(1).max(4096), created: z.boolean() });
        export const deleteRepoPresetInputSchema = z.strictObject({ repoPath: RepoPathSchema, id: PresetIdSchema, subdir: repoPresetSubdirSchema.optional() });
        export const deleteRepoPresetOutputSchema = z.strictObject({ deleted: z.boolean() });
const OpenSpecChangeId = z.string().trim().min(1).max(200);
export const openspecOpInputSchema = z.discriminatedUnion("op", [
  z.strictObject({ repoPath: RepoPathSchema, op: z.literal("validate"), changeId: OpenSpecChangeId }),
  z.strictObject({ repoPath: RepoPathSchema, op: z.literal("archive"), changeId: OpenSpecChangeId }),
  z.strictObject({ repoPath: RepoPathSchema, op: z.literal("list") }),
  z.strictObject({ repoPath: RepoPathSchema, op: z.literal("read"), changeId: OpenSpecChangeId }),
  z.strictObject({
    repoPath: RepoPathSchema, op: z.literal("create"), changeId: OpenSpecChangeId,
    title: z.string().trim().min(1).max(240).optional(),
    files: z.record(z.string().max(256), z.string().max(512 * 1024)).optional(),
    overwrite: z.boolean().optional() }),
  z.strictObject({
    repoPath: RepoPathSchema, op: z.literal("update"), changeId: OpenSpecChangeId,
    relativePath: z.string().trim().min(1).max(256), content: z.string().max(512 * 1024) })]);
export const openspecTaskProgressSchema = z.strictObject({
  total: z.number().int().nonnegative(), completed: z.number().int().nonnegative(), open: z.number().int().nonnegative(),
});
export const openspecChangeSummarySchema = z.strictObject({
  id: z.string().min(1).max(200), path: z.string().min(1).max(4096), archived: z.boolean(),
  hasProposal: z.boolean(), hasDesign: z.boolean(), hasTasks: z.boolean(),
  specFiles: z.array(z.string().min(1).max(512)).max(256), tasks: openspecTaskProgressSchema,
});
const OpenspecText = z.string().max(512 * 1024);
export const openspecChangeReadSchema = z.strictObject({
  changeId: z.string().min(1).max(200), changePath: z.string().min(1).max(4096), exists: z.boolean(),
  files: z.strictObject({
    proposal: OpenspecText.nullable(), design: OpenspecText.nullable(), tasks: OpenspecText.nullable(),
    specs: z.record(z.string().max(512), OpenspecText) }),
  truncated: z.boolean(),
});
export const openspecOpOutputSchema = z.strictObject({
  ok: z.boolean(), op: z.enum(["validate", "archive", "list", "read", "create", "update"]),
  outputDigest: Sha256HexSchema.optional(), archivedPath: z.string().min(1).max(4096).nullable(),
  /** The external spec root this operation resolved, so a caller can display it. */
  openspecRoot: z.string().min(1).max(4096).optional(),
  changes: z.array(openspecChangeSummarySchema).max(256).optional(),
  change: openspecChangeReadSchema.optional(),
  create: z.strictObject({
    changePath: z.string().min(1).max(4096), created: z.boolean(),
    written: z.array(z.string().min(1).max(512)).max(256) }).optional(),
  update: z.strictObject({
    filePath: z.string().min(1).max(4096), relativePath: z.string().min(1).max(512),
    bytesWritten: z.number().int().nonnegative(), created: z.boolean() }).optional(),
  });
/** Progress signals emitted by long host jobs and gate command runs. */
export const jobProgressSignalSchema = z.strictObject({
  jobId: JobIdSchema,
  runId: RunIdSchema,
  nodeExecId: OpaqueIdSchema.optional(),
  phase: z.enum(["started", "output", "finished"]),
  outputTail: OutputTailSchema.optional(),
  exitCode: z.number().int().nullable().optional(),
  at: EpochMsSchema,
});
export const gateProgressSignalSchema = z.strictObject({
  runId: RunIdSchema,
  nodeExecId: OpaqueIdSchema,
  tier: GateTierSchema,
  phase: z.enum(["started", "command", "finished"]),
  commandIndex: z.number().int().nonnegative(),
  commandCount: z.number().int().positive(),
  command: CommandSchema.optional(),
  exitCode: z.number().int().optional(),
  at: EpochMsSchema,
});
export const workflowHarnessHostSignals = {
  jobProgress: { payload: jobProgressSignalSchema },
  gateProgress: { payload: gateProgressSignalSchema } } as const;
export type WorkflowHarnessHostSignals = typeof workflowHarnessHostSignals;
