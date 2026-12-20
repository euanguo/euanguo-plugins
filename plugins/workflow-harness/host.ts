import { experimental_defineHostEntry, type ExperimentalHostRpcContext } from "@get-bb/plugin-sdk/host";
import {
  workflowHarnessHostContract,
  workflowHarnessHostSignals } from "./lib/host-contract.ts";
import { captureScopedFileHashes, captureWorkspaceFingerprint, restoreScopedFiles } from "./host/git/fingerprint.ts";
import { createCheckpoint, localCommitOnly, rollbackCheckpoint } from "./host/git/commit-checkpoint.ts";
import { inspectWorkspace } from "./host/git/inspect.ts";
import { readDiff } from "./host/git/read-diff.ts";
import { createWorktree, cleanupWorktree, listPluginWorktrees } from "./host/worktree/lifecycle.ts";
import { mergeWorktree, prepareAndReverseMerge } from "./host/worktree/seed-and-merge.ts";
import { evaluateAntiGoodhart } from "./host/gates/anti-goodhart.ts";
import {
  detectProjectGates,
  executeProjectGates,
  executeReadOnlyProbes,
  fingerprintForGate,
  toCheckLedgerEntry } from "./host/gates/gate-runner.ts";
import {
  disposeAllJobs, hostJobCancel, hostJobPoll, hostJobStart, type HostJobProgressEvent,
} from "./host/gates/host-job-manager.ts";
import { deleteRepoPreset, readRepoPresets, writeRepoPreset } from "./host/presets/repo-presets.ts";
import { executeOpenSpecOp } from "./host/openspec/index.ts";

/**
 * The machine side of Workflow Harness.
 *
 * This file is wiring only: every handler forwards to a module under `host/`,
 * which owns the physics. `openspecOp` forwards to `host/openspec/`, whose
 * default external root keeps a delivery run from ever writing `openspec/`
 * into the checkout it is delivering.
 */

function emitJobProgress(
  context: ExperimentalHostRpcContext<typeof workflowHarnessHostSignals>,
  event: HostJobProgressEvent,
): void {
  void context
    .experimental_emitSignal("jobProgress", {
      jobId: event.jobId,
      runId: event.runId,
      nodeExecId: event.nodeExecId,
      phase: event.phase,
      at: event.at,
      ...(event.outputTail === undefined ? {} : { outputTail: event.outputTail }),
      ...(event.exitCode === undefined ? {} : { exitCode: event.exitCode }),
      ...(event.status === undefined ? {} : { status: event.status }),
      ...(event.timedOut === undefined ? {} : { timedOut: event.timedOut }),
      ...(event.commandResults === undefined ? {} : { commandResults: [...event.commandResults] }),
      ...(event.logPath === undefined ? {} : { logPath: event.logPath }),
    })
    .catch(() => undefined);
}

export default experimental_defineHostEntry({
  contract: workflowHarnessHostContract,
  experimental_signals: workflowHarnessHostSignals,
  handlers: {
    inspectWorkspace: (input) => inspectWorkspace(input),
    captureWorkspaceFingerprint: (input) =>
      captureWorkspaceFingerprint({
        repoPath: input.repoPath,
        workspaceMode: input.workspaceMode,
        ...(input.scopes === undefined ? {} : { scopes: input.scopes }) }),
    captureScopedFileHashes: (input) => captureScopedFileHashes(input),
    restoreScopedFiles: (input) => restoreScopedFiles(input),
    createCheckpoint: (input, context) =>
      createCheckpoint(input, {
        hostDataDir: context.experimental_paths.dataDir }),
    rollbackCheckpoint: (input) => rollbackCheckpoint(input),
    localCommitOnly: (input) =>
      localCommitOnly({
        repoPath: input.repoPath,
        runId: input.runId,
        message: input.message,
        allowPaths: input.allowPaths,
        ...(input.expectedHeadSha === undefined
          ? {}
          : { expectedHeadSha: input.expectedHeadSha }) }),
    readDiff: (input, context) =>
      readDiff({
        repoPath: input.repoPath,
        base: input.base,
        mode: input.mode,
        ...(input.baseSha === undefined ? {} : { baseSha: input.baseSha }),
        ...(input.scopes === undefined ? {} : { scopes: input.scopes }),
        hostDataDir: context.experimental_paths.dataDir }),
    createWorktree: (input, context) =>
      createWorktree(input, {
        hostDataDir: context.experimental_paths.dataDir }),
    prepareAndReverseMerge: (input) => prepareAndReverseMerge(input),
    mergeWorktree: (input) => mergeWorktree(input),
    cleanupWorktree: (input, context) =>
      cleanupWorktree(input, {
        hostDataDir: context.experimental_paths.dataDir }),
    listPluginWorktrees: (input, context) =>
      listPluginWorktrees(
        {
          repoPath: input.repoPath,
          ...(input.runId === undefined ? {} : { runId: input.runId }) },
        { hostDataDir: context.experimental_paths.dataDir },
      ),
    evaluateAntiGoodhart: (input, context) =>
      evaluateAntiGoodhart({
        repoPath: input.repoPath,
        base: input.base,
        ...(input.baseSha === undefined ? {} : { baseSha: input.baseSha }),
        scopeGlobs: input.scopeGlobs,
        justifications: input.justifications,
        ...(input.protectedGlobs === undefined ? {} : { protectedGlobs: input.protectedGlobs }),
        hostDataDir: context.experimental_paths.dataDir }),
    detectProjectGates: (input) => detectProjectGates(input),
    executeProjectGates: async (input, context) => {
      const ledgerInput = {
        repoPath: input.repoPath,
        tier: input.tier,
        commands: input.commands };
      const treeFingerprint = await fingerprintForGate(ledgerInput);
      const outcome = await executeProjectGates({
        ...ledgerInput,
        runId: input.runId,
        nodeExecId: input.nodeExecId,
        timeoutSec: input.timeoutSec,
        signal: context.signal,
        onCommand: (event) => {
          void context
            .experimental_emitSignal("gateProgress", {
              runId: input.runId,
              nodeExecId: input.nodeExecId,
              tier: input.tier,
              phase: "command",
              commandIndex: event.index,
              commandCount: event.count,
              command: event.command,
              exitCode: event.exitCode,
              at: Date.now() })
            .catch(() => undefined);
        } });
      return {
        ledger: toCheckLedgerEntry(outcome, ledgerInput, treeFingerprint),
        outputTail: outcome.outputTail };
    },
    executeReadOnlyProbes: (input, context) =>
      executeReadOnlyProbes({
        repoPath: input.repoPath,
        worktreePath: input.worktreePath,
        probes: input.probes,
        hostDataDir: context.experimental_paths.dataDir,
        signal: context.signal }),
    hostJobStart: (input, context) =>
      hostJobStart(input, {
        hostDataDir: context.experimental_paths.dataDir,
        retainWorker: () => context.experimental_retainWorker(),
        onProgress: (event) => emitJobProgress(context, event) }),
    hostJobPoll: (input, context) =>
      hostJobPoll(input, {
        hostDataDir: context.experimental_paths.dataDir,
        retainWorker: () => context.experimental_retainWorker(),
        onProgress: (event) => emitJobProgress(context, event) }),
    hostJobCancel: (input, context) =>
      hostJobCancel(input, { hostDataDir: context.experimental_paths.dataDir }),
    readRepoPresets: (input) => readRepoPresets(input),
    writeRepoPreset: (input) => writeRepoPreset(input),
    deleteRepoPreset: (input) => deleteRepoPreset(input),
    openspecOp: (input, context) =>
      executeOpenSpecOp(input, {
        hostDataDir: context.experimental_paths.dataDir }) },
  dispose: () => disposeAllJobs() });
