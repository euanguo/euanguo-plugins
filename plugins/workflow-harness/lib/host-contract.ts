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
  readDataDirectory: {
    input: hostSchemas.readDataDirectoryInputSchema,
    output: hostSchemas.readDataDirectoryOutputSchema,
    experimental_retryable: true,
    experimental_description:
      "Return the BB data directory owned by the host that runs this workspace.",
  },
  inspectWorkspace: {
    input: hostSchemas.inspectWorkspaceInputSchema,
    output: hostSchemas.inspectWorkspaceOutputSchema,
    experimental_retryable: true,
    experimental_description: "Inspect repository identity, HEAD, and dirtiness.",
  },
  captureWorkspaceFingerprint: {
    input: hostSchemas.captureWorkspaceFingerprintInputSchema,
    output: TreeFingerprintSchema,
    experimental_retryable: true,
    experimental_description:
      "Fingerprint tree status, ignored entries, untracked content, and .git metadata.",
  },
  captureScopedFileHashes: {
    input: hostSchemas.captureScopedFileHashesInputSchema,
    output: hostSchemas.captureScopedFileHashesOutputSchema,
    experimental_retryable: true,
    experimental_description: "Hash every file inside the given scopes.",
  },
  restoreScopedFiles: {
    input: hostSchemas.restoreScopedFilesInputSchema,
    output: hostSchemas.restoreScopedFilesOutputSchema,
    experimental_retryable: false,
    experimental_description: "Restore scoped files from a frozen snapshot.",
  },
  createCheckpoint: {
    input: hostSchemas.createCheckpointInputSchema,
    output: hostSchemas.createCheckpointOutputSchema,
    experimental_retryable: false,
    experimental_description: "Create a rollback checkpoint commit.",
  },
  rollbackCheckpoint: {
    input: hostSchemas.rollbackCheckpointInputSchema,
    output: hostSchemas.rollbackCheckpointOutputSchema,
    experimental_retryable: false,
    experimental_description: "Reset the worktree to a checkpoint.",
  },
  localCommitOnly: {
    input: hostSchemas.localCommitOnlyInputSchema,
    output: hostSchemas.localCommitOnlyOutputSchema,
    experimental_retryable: false,
    experimental_description:
      "Commit locally with no hooks, signing, or push; the MutationGate caller.",
  },
  readDiff: {
    input: hostSchemas.readDiffInputSchema,
    output: hostSchemas.readDiffOutputSchema,
    experimental_retryable: true,
    experimental_description: "Read a bounded diff from the repository.",
  },
  createWorktree: {
    input: hostSchemas.createWorktreeInputSchema,
    output: hostSchemas.createWorktreeOutputSchema,
    experimental_retryable: false,
    experimental_description: "Create an isolated git worktree for one fan-out item.",
  },
  prepareAndReverseMerge: {
    input: hostSchemas.prepareAndReverseMergeInputSchema,
    output: hostSchemas.prepareAndReverseMergeOutputSchema,
    experimental_retryable: false,
    experimental_description:
      "Reverse-merge the target branch into a worktree and report conflicts.",
  },
  mergeWorktree: {
    input: hostSchemas.mergeWorktreeInputSchema,
    output: hostSchemas.mergeWorktreeOutputSchema,
    experimental_retryable: false,
    experimental_description: "Merge a selected worktree through the write lock.",
  },
  cleanupWorktree: {
    input: hostSchemas.cleanupWorktreeInputSchema,
    output: hostSchemas.cleanupWorktreeOutputSchema,
    experimental_retryable: false,
    experimental_description: "Remove a worktree and optionally its branch.",
  },
  listPluginWorktrees: {
    input: hostSchemas.listPluginWorktreesInputSchema,
    output: hostSchemas.listPluginWorktreesOutputSchema,
    experimental_retryable: true,
    experimental_description: "List registered worktrees for crash reconciliation.",
  },
  evaluateAntiGoodhart: {
    input: hostSchemas.evaluateAntiGoodhartInputSchema,
    output: hostSchemas.evaluateAntiGoodhartOutputSchema,
    experimental_retryable: true,
    experimental_description:
      "Scan a diff for out-of-scope edits and unjustified rewrites.",
  },
  detectProjectGates: {
    input: hostSchemas.detectProjectGatesInputSchema,
    output: hostSchemas.detectProjectGatesOutputSchema,
    experimental_retryable: true,
    experimental_description: "Detect project gate commands from repository metadata.",
  },
  executeProjectGates: {
    input: hostSchemas.executeProjectGatesInputSchema,
    output: hostSchemas.executeProjectGatesOutputSchema,
    experimental_retryable: false,
    experimental_description:
      "Execute a gate command set and return a host-owned check ledger.",
  },
  executeReadOnlyProbes: {
    input: hostSchemas.executeReadOnlyProbesInputSchema,
    output: hostSchemas.executeReadOnlyProbesOutputSchema,
    experimental_retryable: true,
    experimental_description: "Re-run reproduction probes in a read-only tree.",
  },
  hostJobStart: {
    input: hostSchemas.hostJobStartInputSchema,
    output: hostSchemas.hostJobStartOutputSchema,
    experimental_retryable: false,
    experimental_description: "Start a long host job that outlives one RPC.",
  },
  hostJobPoll: {
    input: hostSchemas.hostJobPollInputSchema,
    output: hostSchemas.hostJobPollOutputSchema,
    experimental_retryable: true,
    experimental_description: "Poll a long host job.",
  },
  hostJobCancel: {
    input: hostSchemas.hostJobCancelInputSchema,
    output: hostSchemas.hostJobCancelOutputSchema,
    experimental_retryable: true,
    experimental_description: "Cancel a long host job.",
  },
  readRepoPresets: {
    input: hostSchemas.readRepoPresetsInputSchema,
    output: hostSchemas.readRepoPresetsOutputSchema,
    experimental_retryable: true,
    experimental_description: "Read repository-scoped workflow presets.",
  },
  writeRepoPreset: {
    input: hostSchemas.writeRepoPresetInputSchema,
    output: hostSchemas.writeRepoPresetOutputSchema,
    experimental_retryable: false,
    experimental_description: "Write one repository-scoped workflow preset.",
  },
  deleteRepoPreset: {
    input: hostSchemas.deleteRepoPresetInputSchema,
    output: hostSchemas.deleteRepoPresetOutputSchema,
    experimental_retryable: false,
    experimental_description: "Delete one repository-scoped workflow preset.",
  },
  openspecOp: {
    input: hostSchemas.openspecOpInputSchema,
    output: hostSchemas.openspecOpOutputSchema,
    experimental_retryable: false,
    experimental_description: "Validate or archive one OpenSpec change.",
  },
} as const satisfies Readonly<Record<string, HostMethodContract>>;

export type WorkflowHarnessHostContract = typeof workflowHarnessHostContract;

export type ReadDataDirectoryInput = z.infer<
  typeof hostSchemas.readDataDirectoryInputSchema
>;
export type ReadDataDirectoryOutput = z.infer<
  typeof hostSchemas.readDataDirectoryOutputSchema
>;
export type InspectWorkspaceOutput = z.infer<
  typeof hostSchemas.inspectWorkspaceOutputSchema
>;
export type CapturedScopedFileHashes = z.infer<
  typeof hostSchemas.captureScopedFileHashesOutputSchema
>;
export type ExecutedProjectGates = z.infer<
  typeof hostSchemas.executeProjectGatesOutputSchema
>;
export type HostJobStatus = z.infer<typeof hostSchemas.hostJobPollOutputSchema>;
