import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import {
  workflowHarnessHostContract,
  workflowHarnessHostSignals,
} from "./lib/host-contract.ts";

/**
 * The machine side of Workflow Harness.
 *
 * M1-A locks the full RPC contract and the signal channels; M1-B2 replaces
 * every stub below with the hardened git, worktree, gate, and job
 * implementations. Only `readDataDirectory` is live today.
 */

function unimplemented(method: string): never {
  throw new Error(
    `workflow-harness host.${method} is not implemented in M1-A`,
  );
}

export default experimental_defineHostEntry({
  contract: workflowHarnessHostContract,
  experimental_signals: workflowHarnessHostSignals,
  handlers: {
    readDataDirectory: (_input, context) => ({
      dataDir: context.experimental_paths.dataDir,
    }),
    inspectWorkspace: () => unimplemented("inspectWorkspace"),
    captureWorkspaceFingerprint: () =>
      unimplemented("captureWorkspaceFingerprint"),
    captureScopedFileHashes: () => unimplemented("captureScopedFileHashes"),
    restoreScopedFiles: () => unimplemented("restoreScopedFiles"),
    createCheckpoint: () => unimplemented("createCheckpoint"),
    rollbackCheckpoint: () => unimplemented("rollbackCheckpoint"),
    localCommitOnly: () => unimplemented("localCommitOnly"),
    readDiff: () => unimplemented("readDiff"),
    createWorktree: () => unimplemented("createWorktree"),
    prepareAndReverseMerge: () => unimplemented("prepareAndReverseMerge"),
    mergeWorktree: () => unimplemented("mergeWorktree"),
    cleanupWorktree: () => unimplemented("cleanupWorktree"),
    listPluginWorktrees: () => unimplemented("listPluginWorktrees"),
    evaluateAntiGoodhart: () => unimplemented("evaluateAntiGoodhart"),
    detectProjectGates: () => unimplemented("detectProjectGates"),
    executeProjectGates: () => unimplemented("executeProjectGates"),
    executeReadOnlyProbes: () => unimplemented("executeReadOnlyProbes"),
    hostJobStart: () => unimplemented("hostJobStart"),
    hostJobPoll: () => unimplemented("hostJobPoll"),
    hostJobCancel: () => unimplemented("hostJobCancel"),
    readRepoPresets: () => unimplemented("readRepoPresets"),
    writeRepoPreset: () => unimplemented("writeRepoPreset"),
    openspecOp: () => unimplemented("openspecOp"),
  },
});
