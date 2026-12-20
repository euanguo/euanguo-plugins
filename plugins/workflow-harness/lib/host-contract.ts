import type { z } from "zod";
import { TreeFingerprintSchema } from "./domain-types.ts";
import * as hostSchemas from "./host-schemas.ts";
import type { HostMethodContract } from "./host-schemas.ts";
/**
 * Host RPC contract: every filesystem, git, worktree, gate, and long-job
 * operation the server may request from the machine that owns the workspace.
 *
 * The server never reads a disk directly. Long work runs through
 * `hostJobStart`/`hostJobPoll`/`hostJobCancel` plus progress signals so a jumbo
 * build cannot hit the 30-minute RPC ceiling.
 */
export { workflowHarnessHostSignals } from "./host-schemas.ts";
export type { HostMethodContract } from "./host-schemas.ts";
export const workflowHarnessHostContract = {
  inspectWorkspace: {
    input: hostSchemas.inspectWorkspaceInputSchema,
    output: hostSchemas.inspectWorkspaceOutputSchema,
    experimental_retryable: true,
    experimental_description: "Inspect repository identity, HEAD, and dirtiness." },
  captureWorkspaceFingerprint: {
    input: hostSchemas.captureWorkspaceFingerprintInputSchema,
    output: TreeFingerprintSchema,
    experimental_retryable: true,
    experimental_description:
      "Fingerprint tree status, ignored entries, untracked content, and .git metadata." },
  captureScopedFileHashes: {
    input: hostSchemas.captureScopedFileHashesInputSchema,
    output: hostSchemas.captureScopedFileHashesOutputSchema,
    experimental_retryable: true,
    experimental_description: "Hash every file inside the given scopes." },
  createCheckpoint: {
    input: hostSchemas.createCheckpointInputSchema,
    output: hostSchemas.createCheckpointOutputSchema,
    experimental_retryable: false,
    experimental_description: "Create a rollback checkpoint commit." },
  rollbackCheckpoint: {
    input: hostSchemas.rollbackCheckpointInputSchema,
    output: hostSchemas.rollbackCheckpointOutputSchema,
    experimental_retryable: false,
    experimental_description: "Reset the worktree to a checkpoint." },
  localCommitOnly: {
    input: hostSchemas.localCommitOnlyInputSchema,
    output: hostSchemas.localCommitOnlyOutputSchema,
    experimental_retryable: false,
    experimental_description:
      "Commit locally with no hooks, signing, or push; the MutationGate caller." },
  readDiff: { input: hostSchemas.readDiffInputSchema, output: hostSchemas.readDiffOutputSchema, experimental_retryable: true, experimental_description: "Read a bounded diff from the repository." },
  createWorktree: {
    input: hostSchemas.createWorktreeInputSchema,
    output: hostSchemas.createWorktreeOutputSchema,
    experimental_retryable: false,
    experimental_description: "Create an isolated git worktree for one fan-out item." },
  prepareAndReverseMerge: {
    input: hostSchemas.prepareAndReverseMergeInputSchema,
    output: hostSchemas.prepareAndReverseMergeOutputSchema,
    experimental_retryable: false,
    experimental_description:
      "Reverse-merge the target branch into a worktree and report conflicts." },
  mergeWorktree: {
    input: hostSchemas.mergeWorktreeInputSchema,
    output: hostSchemas.mergeWorktreeOutputSchema,
    experimental_retryable: false,
    experimental_description: "Merge a selected worktree through the write lock." },
  cleanupWorktree: {
    input: hostSchemas.cleanupWorktreeInputSchema,
    output: hostSchemas.cleanupWorktreeOutputSchema,
    experimental_retryable: false,
    experimental_description: "Remove a worktree and optionally its branch." },
  prepareNativeWorktree: {
    input: hostSchemas.prepareNativeWorktreeInputSchema,
    output: hostSchemas.prepareNativeWorktreeOutputSchema,
    experimental_retryable: false,
    experimental_description: "Seed a BB-owned native git-worktree environment in place." },
  deleteWorktreeBranch: {
    input: hostSchemas.deleteWorktreeBranchInputSchema,
    output: hostSchemas.deleteWorktreeBranchOutputSchema,
    experimental_retryable: false,
    experimental_description: "Delete a dedicated worktree branch unless protected or checked out." },
  createReviewSnapshot: {
    input: hostSchemas.createReviewSnapshotInputSchema,
    output: hostSchemas.createReviewSnapshotOutputSchema,
    experimental_retryable: false,
    experimental_description: "Create a detached read-only review snapshot worktree." },
  cleanupReviewSnapshot: {
    input: hostSchemas.cleanupReviewSnapshotInputSchema,
    output: hostSchemas.cleanupReviewSnapshotOutputSchema,
    experimental_retryable: false,
    experimental_description: "Remove a review snapshot worktree and optional ref." },
  pruneReviewSnapshots: {
    input: hostSchemas.pruneReviewSnapshotsInputSchema,
    output: hostSchemas.pruneReviewSnapshotsOutputSchema,
    experimental_retryable: false,
    experimental_description: "Prune stale orphan review snapshot directories." },
  readTreeDiff: {
    input: hostSchemas.readTreeDiffInputSchema,
    output: hostSchemas.readDiffOutputSchema,
    experimental_retryable: true,
    experimental_description: "Read a bounded diff between two content tree SHAs." },
  extractSymbolAnchors: {
    input: hostSchemas.extractSymbolAnchorsInputSchema,
    output: hostSchemas.extractSymbolAnchorsOutputSchema,
    experimental_retryable: true,
    experimental_description: "Extract nearest enclosing symbol names for finding locations." },
  listPluginWorktrees: {
    input: hostSchemas.listPluginWorktreesInputSchema,
    output: hostSchemas.listPluginWorktreesOutputSchema,
    experimental_retryable: true,
    experimental_description: "List registered worktrees for crash reconciliation." },
  evaluateAntiGoodhart: {
    input: hostSchemas.evaluateAntiGoodhartInputSchema,
    output: hostSchemas.evaluateAntiGoodhartOutputSchema,
    experimental_retryable: true,
    experimental_description:
      "Scan a diff for out-of-scope edits and unjustified rewrites." },
  detectProjectGates: {
    input: hostSchemas.detectProjectGatesInputSchema,
    output: hostSchemas.detectProjectGatesOutputSchema,
    experimental_retryable: true,
    experimental_description: "Detect project gate commands from repository metadata." },
  hostJobStart: {
    input: hostSchemas.hostJobStartInputSchema,
    output: hostSchemas.hostJobStartOutputSchema,
    experimental_retryable: false,
    experimental_description: "Start a long host job that outlives one RPC." },
  hostJobPoll: { input: hostSchemas.hostJobPollInputSchema, output: hostSchemas.hostJobPollOutputSchema, experimental_retryable: true, experimental_description: "Poll a long host job." },
  hostJobCancel: { input: hostSchemas.hostJobCancelInputSchema, output: hostSchemas.hostJobCancelOutputSchema, experimental_retryable: false, experimental_description: "Cancel a long host job." },
  readRepoPresets: {
    input: hostSchemas.readRepoPresetsInputSchema,
    output: hostSchemas.readRepoPresetsOutputSchema,
    experimental_retryable: true,
    experimental_description: "Read repository-scoped workflow presets." },
  writeRepoPreset: {
    input: hostSchemas.writeRepoPresetInputSchema,
    output: hostSchemas.writeRepoPresetOutputSchema,
    experimental_retryable: false,
    experimental_description: "Write one repository-scoped workflow preset." },
  deleteRepoPreset: {
    input: hostSchemas.deleteRepoPresetInputSchema,
    output: hostSchemas.deleteRepoPresetOutputSchema,
    experimental_retryable: false,
    experimental_description: "Delete one repository-scoped workflow preset." },
  openspecOp: {
    input: hostSchemas.openspecOpInputSchema,
    output: hostSchemas.openspecOpOutputSchema,
    experimental_retryable: false,
    experimental_description: "Validate or archive one OpenSpec change." } } as const satisfies Readonly<Record<string, HostMethodContract>>;
export type WorkflowHarnessHostContract = typeof workflowHarnessHostContract;
export type InspectWorkspaceOutput = z.infer<
  typeof hostSchemas.inspectWorkspaceOutputSchema
>;
export type CapturedScopedFileHashes = z.infer<
  typeof hostSchemas.captureScopedFileHashesOutputSchema
>;
export type HostJobStatus = z.infer<typeof hostSchemas.hostJobPollOutputSchema>;
