import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import { evaluateAntiGoodhartDiff } from "./host/anti-goodhart.ts";
import {
  deleteHostHoldout,
  detectProjectGates,
  executeHostGates,
  executeHostHoldouts,
  listHostHoldouts,
  saveHostHoldout,
} from "./host/gate-runner.ts";
import {
  captureTreeFingerprint,
  createCheckpoint,
  inspectGitWorkspace,
  localCommitOnly,
  readWorkspaceDiff,
  rollbackCheckpoint,
} from "./host/git-ops.ts";
import {
  listOpenSpecChangesUnified,
  probeOpenSpecCli,
  resolveOpenSpecRoot,
  runOpenSpecArchive,
  runOpenSpecValidate,
} from "./host/openspec-bridge.ts";
import {
  cleanupSliceWorktree,
  createSliceWorktree,
  inspectSliceWorktree,
  mergeSliceIntoIntegration,
  prepareAndReverseMergeSlice,
  rollbackIntegrationMerge,
} from "./host/worktree-ops.ts";
import {
  specHarnessHostContract,
  specHarnessHostSignals,
} from "./lib/host-contract.ts";

export default experimental_defineHostEntry({
  contract: specHarnessHostContract,
  experimental_signals: specHarnessHostSignals,
  handlers: {
    async inspectWorkspace(input) {
      const git = await inspectGitWorkspace(input.cwd);
      const openspecRoot = git.exists ? resolveOpenSpecRoot(input.cwd) : null;
      const openspecCliAvailable = git.exists ? await probeOpenSpecCli(input.cwd) : false;
      return {
        ...git,
        openspecDetected: openspecRoot !== null,
        openspecCliAvailable,
        openspecRoot,
      };
    },
    async listOpenSpecChanges(input) {
      return listOpenSpecChangesUnified(input.cwd, input.openspecRoot);
    },
    async validateOpenSpec(input) {
      return runOpenSpecValidate(input.cwd, input.changeId);
    },
    async archiveOpenSpec(input) {
      return runOpenSpecArchive(input.cwd, input.changeId);
    },
    async captureTreeFingerprint(input) {
      return captureTreeFingerprint(input.cwd);
    },
    async createCheckpoint(input) {
      return createCheckpoint(input.cwd);
    },
    async rollbackCheckpoint(input) {
      return rollbackCheckpoint({
        cwd: input.cwd,
        headSha: input.headSha,
        stashTreeSha: input.stashTreeSha,
        preserveUntrackedFiles: input.preserveUntrackedFiles,
      });
    },
    async readDiff(input) {
      return readWorkspaceDiff({
        cwd: input.cwd,
        baseSha: input.baseSha,
        maxBytes: input.maxBytes,
      });
    },
    async localCommit(input) {
      return localCommitOnly({
        cwd: input.cwd,
        message: input.message,
      });
    },
    async runGates(input, context) {
      return executeHostGates({
        runId: input.runId,
        cwd: input.cwd,
        kind: input.kind,
        commands: input.commands,
        verifyCleanTree: input.verifyCleanTree,
        onProgress(progress) {
          void context
            .experimental_emitSignal("gateProgress", {
              runId: input.runId,
              kind: input.kind,
              ...progress,
            })
            .catch(() => {});
        },
      });
    },
    async scanAntiGoodhart(input) {
      const diff = await readWorkspaceDiff({
        cwd: input.cwd,
        baseSha: input.baseSha,
        maxBytes: 1_048_576,
      });
      return evaluateAntiGoodhartDiff({
        unifiedDiff: diff.unifiedDiff,
        changedFiles: diff.changedFiles,
        deletedFiles: diff.deletedFiles,
        allowedScope: input.allowedScope,
        truncated: diff.truncated,
        config: input.config,
      });
    },
    async listHoldouts(input, context) {
      return {
        slots: listHostHoldouts(
          context.experimental_paths.dataDir,
          input.projectKey,
        ),
      };
    },
    async saveHoldout(input, context) {
      return {
        slot: saveHostHoldout(
          context.experimental_paths.dataDir,
          input.projectKey,
          input.slot,
        ),
      };
    },
    async deleteHoldout(input, context) {
      return {
        ok: deleteHostHoldout(
          context.experimental_paths.dataDir,
          input.projectKey,
          input.holdoutId,
        ),
      };
    },
    async runHoldouts(input, context) {
      return executeHostHoldouts({
        hostDataDir: context.experimental_paths.dataDir,
        runId: input.runId,
        projectKey: input.projectKey,
        cwd: input.cwd,
        onProgress(progress) {
          void context
            .experimental_emitSignal("gateProgress", {
              runId: input.runId,
              kind: "holdout",
              ...progress,
            })
            .catch(() => {});
        },
      });
    },
    async detectProjectGates(input) {
      return {
        suggestions: detectProjectGates(input.cwd),
      };
    },
    async createSliceWorktree(input, context) {
      return createSliceWorktree({
        hostDataDir: context.experimental_paths.dataDir,
        cwd: input.cwd,
        runId: input.runId,
        waveKey: input.waveKey,
        baseRef: input.baseRef,
      });
    },
    async inspectSliceWorktree(input) {
      return inspectSliceWorktree({
        worktreePath: input.worktreePath,
        baseSha: input.baseSha,
      });
    },
    async prepareAndReverseMergeSlice(input) {
      return prepareAndReverseMergeSlice({
        cwd: input.cwd,
        worktreePath: input.worktreePath,
        commitMessage: input.commitMessage,
      });
    },
    async mergeSliceIntoIntegration(input) {
      return mergeSliceIntoIntegration({
        cwd: input.cwd,
        sliceRef: input.sliceRef,
        waveKey: input.waveKey,
      });
    },
    async rollbackIntegrationMerge(input) {
      return rollbackIntegrationMerge({
        cwd: input.cwd,
        beforeSha: input.beforeSha,
      });
    },
    async cleanupSliceWorktree(input, context) {
      return cleanupSliceWorktree({
        hostDataDir: context.experimental_paths.dataDir,
        cwd: input.cwd,
        worktreePath: input.worktreePath,
        branchName: input.branchName,
        force: input.force,
      });
    },
  },
});
