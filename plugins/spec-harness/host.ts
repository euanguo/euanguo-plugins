import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import {
  evaluateAntiGoodhartDiff,
  findMatchingOutOfScopeJustification,
  matchesAnyGlob,
} from "./host/anti-goodhart.ts";
import {
  deleteHostHoldout,
  detectProjectGates,
  executeHostGates,
  executeHostHoldouts,
  listHostHoldouts,
  saveHostHoldout,
} from "./host/gate-runner.ts";
import {
  captureScopedFileHashes,
  captureTreeFingerprint,
  checkCommitReady,
  createCheckpoint,
  inspectGitWorkspace,
  listChangedPathsSinceBase,
  localCommitOnly,
  readWorkspaceDiff,
  restoreScopedFiles,
  rollbackCheckpoint,
  unwindWipCommitsToBase,
} from "./host/git-ops.ts";
import {
  createOpenSpecChange,
  listOpenSpecChangesUnified,
  probeOpenSpecCli,
  readOpenSpecChange,
  resolveEffectiveOpenSpecRoot,
  runOpenSpecArchive,
  runOpenSpecValidate,
  updateOpenSpecFile,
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
    async inspectWorkspace(input, context) {
      const git = await inspectGitWorkspace(input.cwd, {
        expectedBranch: input.expectedBranch,
        includeDirtyFiles: true,
      });
      const resolvedSpec = git.exists
        ? resolveEffectiveOpenSpecRoot({
            cwd: input.cwd,
            hostDataDir: context.experimental_paths.dataDir,
            projectKey: input.projectKey,
            explicitRoot: input.openspecRoot,
            storageMode: input.specStorageMode ?? "external",
            externalSpecsBaseDir: input.externalSpecsBaseDir,
          })
        : null;
      const openspecCliAvailable = git.exists ? await probeOpenSpecCli(input.cwd) : false;
      return {
        ...git,
        openspecDetected: resolvedSpec ? resolvedSpec.exists || resolvedSpec.isExternalSpec : false,
        openspecCliAvailable,
        openspecRoot: resolvedSpec?.openspecRoot ?? null,
        specLocation: resolvedSpec?.specLocation ?? "external_managed",
        isExternalSpec: resolvedSpec?.isExternalSpec ?? true,
      };
    },
    async listOpenSpecChanges(input, context) {
      return listOpenSpecChangesUnified({
        cwd: input.cwd,
        hostDataDir: context.experimental_paths.dataDir,
        projectKey: input.projectKey,
        explicitRoot: input.openspecRoot,
        storageMode: input.specStorageMode ?? "external",
        externalSpecsBaseDir: input.externalSpecsBaseDir,
      });
    },
    async createOpenSpecChange(input, context) {
      return createOpenSpecChange({
        cwd: input.cwd,
        hostDataDir: context.experimental_paths.dataDir,
        projectKey: input.projectKey,
        explicitRoot: input.openspecRoot,
        storageMode: input.specStorageMode ?? "external",
        externalSpecsBaseDir: input.externalSpecsBaseDir,
        changeId: input.changeId,
        title: input.title,
        proposal: input.proposal,
        design: input.design,
        tasks: input.tasks,
        specFiles: input.specFiles,
        overwrite: input.overwrite,
      });
    },
    async readOpenSpecChange(input, context) {
      return readOpenSpecChange({
        cwd: input.cwd,
        hostDataDir: context.experimental_paths.dataDir,
        projectKey: input.projectKey,
        explicitRoot: input.openspecRoot,
        storageMode: input.specStorageMode ?? "external",
        externalSpecsBaseDir: input.externalSpecsBaseDir,
        changeId: input.changeId,
      });
    },
    async updateOpenSpecFile(input, context) {
      return updateOpenSpecFile({
        cwd: input.cwd,
        hostDataDir: context.experimental_paths.dataDir,
        projectKey: input.projectKey,
        explicitRoot: input.openspecRoot,
        storageMode: input.specStorageMode ?? "external",
        externalSpecsBaseDir: input.externalSpecsBaseDir,
        changeId: input.changeId,
        relativePath: input.relativePath,
        content: input.content,
      });
    },
    async validateOpenSpec(input, context) {
      return runOpenSpecValidate(
        {
          cwd: input.cwd,
          hostDataDir: context.experimental_paths.dataDir,
          projectKey: input.projectKey,
          explicitRoot: input.openspecRoot,
          storageMode: input.specStorageMode ?? "external",
          externalSpecsBaseDir: input.externalSpecsBaseDir,
        },
        input.changeId,
      );
    },
    async archiveOpenSpec(input, context) {
      return runOpenSpecArchive(
        {
          cwd: input.cwd,
          hostDataDir: context.experimental_paths.dataDir,
          projectKey: input.projectKey,
          explicitRoot: input.openspecRoot,
          storageMode: input.specStorageMode ?? "external",
          externalSpecsBaseDir: input.externalSpecsBaseDir,
        },
        input.changeId,
        { allowAlreadyArchived: input.allowAlreadyArchived },
      );
    },
    async captureTreeFingerprint(input) {
      return captureTreeFingerprint(input.cwd);
    },
    async captureScopedFileHashes(input) {
      return captureScopedFileHashes({
        cwd: input.cwd,
        baseSha: input.baseSha,
        scopeFilter: input.scopeFilter,
        ignoreUntrackedHashes: input.ignoreUntrackedHashes,
      });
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
        scopeFilter: input.scopeFilter,
        ignoreUntrackedHashes: input.ignoreUntrackedHashes,
      });
    },
    async localCommit(input) {
      return localCommitOnly({
        cwd: input.cwd,
        message: input.message,
        squashToBaseSha: input.squashToBaseSha,
        expectedBranch: input.expectedBranch,
        runId: input.runId,
      });
    },
    async checkCommitReady(input) {
      return checkCommitReady({
        cwd: input.cwd,
        squashToBaseSha: input.squashToBaseSha,
        expectedBranch: input.expectedBranch,
        runId: input.runId,
      });
    },
    async unwindWipCommits(input) {
      return unwindWipCommitsToBase({
        cwd: input.cwd,
        baseSha: input.baseSha,
        expectedBranch: input.expectedBranch,
        runId: input.runId,
      });
    },
    async restoreScopedFiles(input) {
      return restoreScopedFiles({
        cwd: input.cwd,
        baseRef: input.baseRef,
        allowedScope: input.allowedScope,
        preserveUntrackedFiles: input.preserveUntrackedFiles,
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
        scopeFilter: input.scopeFilter,
        ignoreUntrackedHashes: input.ignoreUntrackedHashes,
      });
      const report = evaluateAntiGoodhartDiff({
        unifiedDiff: diff.unifiedDiff,
        changedFiles: diff.changedFiles,
        deletedFiles: diff.deletedFiles,
        allowedScope: input.allowedScope,
        scopeFilter: input.scopeFilter,
        outOfScopeJustifications: input.outOfScopeJustifications,
        activeSiblingScopes: input.activeSiblingScopes,
        enforceSiblingScopeIsolation: input.enforceSiblingScopeIsolation,
        truncated: diff.truncated,
        config: input.config,
      });
      if (!input.config.enabled) {
        return report;
      }

      const extraViolations = [...report.violations];
      const scopeMode = input.config.scopeEnforcementMode ?? "flexible";
      // P0-R2-1 + 3-Tier Flexible Scope: When slice-level scopeFilter is active AND frontierAllowedScope
      // is provided, check any modification/deletion outside the active frontier:
      // - Tier 1 (protectedGlobs) -> ALWAYS hard error.
      // - Tier 3 (activeSiblingScopes / frozenSiblingScopes) -> ALWAYS hard error in in-place mode.
      // - Tier 2 (unowned non-protected files): under `flexible`, declared outOfScopeJustifications
      //   pass with `warn` (`out-of-scope-justified`); undeclared edits fail closed with `out-of-scope`.
      if (
        input.scopeFilter &&
        input.scopeFilter.length > 0 &&
        input.frontierAllowedScope &&
        input.frontierAllowedScope.length > 0 &&
        !input.config.disabledBuiltins.includes("out-of-scope")
      ) {
        const allPaths = await listChangedPathsSinceBase({
          cwd: input.cwd,
          baseSha: input.baseSha,
          ignoreUntrackedHashes: input.ignoreUntrackedHashes,
        });
        for (const file of allPaths.changedFiles) {
          if (matchesAnyGlob(file, input.frontierAllowedScope)) continue;
          const isProtected =
            !input.config.disabledBuiltins.includes("protected-path") &&
            input.config.protectedGlobs.length > 0 &&
            matchesAnyGlob(file, input.config.protectedGlobs);
          if (isProtected) {
            extraViolations.push({
              ruleId: "protected-path",
              severity: "error",
              file,
              line: null,
              message: `Modified or deleted protected path "${file}" outside active frontier (Tier 1 redline).`,
              excerpt: file,
            });
            continue;
          }
          const overlapsSibling = Boolean(
            input.activeSiblingScopes &&
              input.activeSiblingScopes.length > 0 &&
              matchesAnyGlob(file, input.activeSiblingScopes),
          );
          if (overlapsSibling && input.enforceSiblingScopeIsolation) {
            extraViolations.push({
              ruleId: "sibling-scope-overlap",
              severity: "error",
              file,
              line: null,
              message: `Modified or deleted file "${file}" inside an active concurrent in-place sibling's scope (${input.activeSiblingScopes?.join(", ")}); Tier 3 physical isolation forbids concurrent cross-sibling writes in shared checkouts.`,
              excerpt: file,
            });
            continue;
          }
          if (scopeMode === "flexible") {
            const justification = findMatchingOutOfScopeJustification(
              file,
              input.outOfScopeJustifications,
            );
            if (justification) {
              extraViolations.push({
                ruleId: "out-of-scope-justified",
                severity: "warn",
                file,
                line: null,
                message: `Declared out-of-scope architectural edit (${justification.category}): ${justification.reason.trim().slice(0, 260)}`,
                excerpt: justification.reason.trim().slice(0, 140),
              });
              continue;
            }
          }
          const oosSeverity =
            input.config.enforcementMode === "strict_block" ? "error" : "warn";
          extraViolations.push({
            ruleId: "out-of-scope",
            severity: oosSeverity,
            file,
            line: null,
            message: `Modified or deleted file "${file}" outside active frontier allowedScope (${input.frontierAllowedScope.join(", ")}).`,
            excerpt: file,
          });
        }
      }

      // P0-R2-1: Enforce post-submit immutability of already-passed in-place frontier siblings.
      if (input.frozenSiblingScopes && input.frozenSiblingScopes.length > 0) {
        for (const sibling of input.frozenSiblingScopes) {
          if (sibling.allowedScope.length === 0) continue;
          const live = await captureScopedFileHashes({
            cwd: input.cwd,
            baseSha: input.baseSha,
            scopeFilter: sibling.allowedScope,
            ignoreUntrackedHashes: input.ignoreUntrackedHashes,
          });
          for (const [file, expectedHash] of Object.entries(sibling.expectedHashes)) {
            if (live.fileHashes[file] !== expectedHash) {
              extraViolations.push({
                ruleId: "sibling-scope-tampered",
                severity: "error",
                file,
                line: null,
                message: `File "${file}" belonging to already-passed in-place sibling wave "${sibling.waveKey}" was modified or deleted after submission.`,
                excerpt: file,
              });
            }
          }
          for (const file of Object.keys(live.fileHashes)) {
            if (!Object.hasOwn(sibling.expectedHashes, file)) {
              extraViolations.push({
                ruleId: "sibling-scope-tampered",
                severity: "error",
                file,
                line: null,
                message: `File "${file}" inside already-passed in-place sibling wave "${sibling.waveKey}" scope was created or modified after submission.`,
                excerpt: file,
              });
            }
          }
        }
      }

      if (extraViolations.length === report.violations.length) {
        return report;
      }
      return {
        ...report,
        violations: extraViolations,
        passed: !extraViolations.some((v) => v.severity === "error"),
      };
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
        runId: input.runId,
      });
    },
    async mergeSliceIntoIntegration(input) {
      return mergeSliceIntoIntegration({
        cwd: input.cwd,
        sliceRef: input.sliceRef,
        waveKey: input.waveKey,
        runId: input.runId,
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
