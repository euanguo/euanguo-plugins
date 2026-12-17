import { z } from "zod";
import { defineRpcContract } from "./rpc-contract.ts";
import {
  antiGoodhartConfigSchema,
  antiGoodhartReportSchema,
  detectedGateSuggestionSchema,
  gateCommandSchema,
  gateProgressPayloadSchema,
  gateRunSummarySchema,
  holdoutSlotSchema,
  openspecChangeInfoSchema,
  outOfScopeJustificationSchema,
  specLocationSchema,
  specStorageModeSchema,
  treeFingerprintSchema,
} from "./schemas.ts";

export const specHarnessHostSignals = {
  gateProgress: {
    payload: gateProgressPayloadSchema,
  },
} as const;

export const specHarnessHostContract = defineRpcContract({
  inspectWorkspace: {
    input: z.object({
      cwd: z.string().min(1),
      projectKey: z.string().nullable().optional(),
      openspecRoot: z.string().nullable().optional(),
      specStorageMode: specStorageModeSchema.optional(),
      externalSpecsBaseDir: z.string().nullable().optional(),
      expectedBranch: z.string().nullable().optional(),
    }),
    output: z.object({
      exists: z.boolean(),
      isGit: z.boolean(),
      repositoryRoot: z.string().nullable(),
      commonDir: z.string().nullable(),
      remoteUrl: z.string().nullable(),
      branch: z.string().nullable(),
      headSha: z.string().nullable(),
      branchMatches: z.boolean().optional(),
      dirtyFiles: z.array(z.string()).optional(),
      openspecDetected: z.boolean(),
      openspecCliAvailable: z.boolean(),
      openspecRoot: z.string().nullable(),
      specLocation: specLocationSchema.default("external_managed"),
      isExternalSpec: z.boolean().default(true),
    }),
    experimental_retryable: true,
  },
  listOpenSpecChanges: {
    input: z.object({
      cwd: z.string().min(1),
      projectKey: z.string().nullable().optional(),
      openspecRoot: z.string().nullable().optional(),
      specStorageMode: specStorageModeSchema.optional(),
      externalSpecsBaseDir: z.string().nullable().optional(),
    }),
    output: z.object({
      openspecRoot: z.string().nullable(),
      specLocation: specLocationSchema.default("external_managed"),
      isExternalSpec: z.boolean().default(true),
      openspecExists: z.boolean().default(false),
      changes: z.array(openspecChangeInfoSchema),
    }),
    experimental_retryable: true,
  },
  createOpenSpecChange: {
    input: z.object({
      cwd: z.string().min(1),
      projectKey: z.string().min(1),
      openspecRoot: z.string().nullable().optional(),
      specStorageMode: specStorageModeSchema.optional(),
      externalSpecsBaseDir: z.string().nullable().optional(),
      changeId: z.string().min(1),
      title: z.string().optional(),
      proposal: z.string().optional(),
      design: z.string().optional(),
      tasks: z.string().optional(),
      specFiles: z.record(z.string(), z.string()).optional(),
      overwrite: z.boolean().optional(),
    }),
    output: z.object({
      openspecRoot: z.string(),
      changePath: z.string(),
      specLocation: specLocationSchema,
      isExternalSpec: z.boolean(),
      createdFiles: z.array(z.string()),
    }),
  },
  readOpenSpecChange: {
    input: z.object({
      cwd: z.string().min(1),
      projectKey: z.string().nullable().optional(),
      openspecRoot: z.string().nullable().optional(),
      specStorageMode: specStorageModeSchema.optional(),
      externalSpecsBaseDir: z.string().nullable().optional(),
      changeId: z.string().min(1),
    }),
    output: z.object({
      openspecRoot: z.string(),
      changePath: z.string(),
      specLocation: specLocationSchema,
      isExternalSpec: z.boolean(),
      exists: z.boolean(),
      files: z.object({
        proposal: z.string().nullable(),
        design: z.string().nullable(),
        tasks: z.string().nullable(),
        specs: z.record(z.string(), z.string()),
      }),
      truncated: z.boolean().default(false),
    }),
    experimental_retryable: true,
  },
  updateOpenSpecFile: {
    input: z.object({
      cwd: z.string().min(1),
      projectKey: z.string().min(1),
      openspecRoot: z.string().nullable().optional(),
      specStorageMode: specStorageModeSchema.optional(),
      externalSpecsBaseDir: z.string().nullable().optional(),
      changeId: z.string().min(1),
      relativePath: z.string().min(1),
      content: z.string(),
    }),
    output: z.object({
      openspecRoot: z.string(),
      filePath: z.string(),
      specLocation: specLocationSchema,
      isExternalSpec: z.boolean(),
      bytesWritten: z.number().int().nonnegative(),
    }),
  },
  validateOpenSpec: {
    input: z.object({
      cwd: z.string().min(1),
      projectKey: z.string().nullable().optional(),
      openspecRoot: z.string().nullable().optional(),
      specStorageMode: specStorageModeSchema.optional(),
      externalSpecsBaseDir: z.string().nullable().optional(),
      changeId: z.string().min(1),
    }),
    output: z.object({
      passed: z.boolean(),
      exitCode: z.number().int(),
      output: z.string(),
      openspecRoot: z.string().nullable().default(null),
      isExternalSpec: z.boolean().default(false),
    }),
  },
  archiveOpenSpec: {
    input: z.object({
      cwd: z.string().min(1),
      projectKey: z.string().nullable().optional(),
      openspecRoot: z.string().nullable().optional(),
      specStorageMode: specStorageModeSchema.optional(),
      externalSpecsBaseDir: z.string().nullable().optional(),
      changeId: z.string().min(1),
      allowAlreadyArchived: z.boolean().optional(),
    }),
    output: z.object({
      passed: z.boolean(),
      exitCode: z.number().int(),
      output: z.string(),
      openspecRoot: z.string().nullable().default(null),
      archivePath: z.string().nullable().default(null),
      isExternalSpec: z.boolean().default(false),
      alreadyArchived: z.boolean().default(false),
    }),
  },
  captureTreeFingerprint: {
    input: z.object({
      cwd: z.string().min(1),
    }),
    output: treeFingerprintSchema,
    experimental_retryable: true,
  },
  captureScopedFileHashes: {
    input: z.object({
      cwd: z.string().min(1),
      baseSha: z.string().nullable().optional(),
      scopeFilter: z.array(z.string().min(1)).min(1),
      ignoreUntrackedHashes: z.record(z.string(), z.string()).optional(),
    }),
    output: z.object({
      combinedHash: z.string(),
      fileHashes: z.record(z.string(), z.string()),
    }),
    experimental_retryable: true,
  },
  createCheckpoint: {
    input: z.object({
      cwd: z.string().min(1),
    }),
    output: z.object({
      ok: z.boolean(),
      headSha: z.string(),
      stashTreeSha: z.string().nullable(),
      branchName: z.string().nullable(),
      untrackedFiles: z.array(z.string()).default([]),
      untrackedHashes: z.record(z.string(), z.string()).default({}),
      error: z.string().nullable().default(null),
    }),
  },
  rollbackCheckpoint: {
    input: z.object({
      cwd: z.string().min(1),
      headSha: z.string().min(1),
      stashTreeSha: z.string().nullable(),
      preserveUntrackedFiles: z.array(z.string()).default([]),
    }),
    output: z.object({
      ok: z.boolean(),
      restoredHeadSha: z.string().nullable(),
      error: z.string().nullable().default(null),
    }),
  },
  readDiff: {
    input: z.object({
      cwd: z.string().min(1),
      baseSha: z.string().nullable().optional(),
      maxBytes: z.number().int().min(1_024).max(512_000).default(120_000),
      scopeFilter: z.array(z.string()).optional(),
      ignoreUntrackedHashes: z.record(z.string(), z.string()).optional(),
    }),
    output: z.object({
      baseSha: z.string().nullable(),
      headSha: z.string().nullable(),
      stat: z.string(),
      statusShort: z.string(),
      changedFiles: z.array(z.string()),
      deletedFiles: z.array(z.string()),
      untrackedFiles: z.array(z.string()).default([]),
      addedLines: z.number().int().nonnegative().default(0),
      deletedLines: z.number().int().nonnegative().default(0),
      baseRefInvalid: z.boolean().default(false),
      lineMetricsIncomplete: z.boolean().default(false),
      unifiedDiff: z.string(),
      truncated: z.boolean(),
    }),
    experimental_retryable: true,
  },
  localCommit: {
    input: z.object({
      cwd: z.string().min(1),
      message: z.string().min(1),
      squashToBaseSha: z.string().nullable().optional(),
      expectedBranch: z.string().nullable().optional(),
      runId: z.string().nullable().optional(),
    }),
    output: z.object({
      ok: z.boolean(),
      commitSha: z.string().nullable(),
      nothingToCommit: z.boolean().default(false),
      squashed: z.boolean().default(false),
      error: z.string().nullable().default(null),
    }),
  },
  checkCommitReady: {
    input: z.object({
      cwd: z.string().min(1),
      squashToBaseSha: z.string().nullable().optional(),
      expectedBranch: z.string().nullable().optional(),
      runId: z.string().nullable().optional(),
    }),
    output: z.object({
      ok: z.boolean(),
      error: z.string().nullable().default(null),
    }),
  },
  unwindWipCommits: {
    input: z.object({
      cwd: z.string().min(1),
      baseSha: z.string().min(1),
      expectedBranch: z.string().nullable().optional(),
      runId: z.string().nullable().optional(),
    }),
    output: z.object({
      ok: z.boolean(),
      restoredSha: z.string().nullable(),
      unwound: z.boolean().default(false),
      error: z.string().nullable().default(null),
    }),
  },
  restoreScopedFiles: {
    input: z.object({
      cwd: z.string().min(1),
      baseRef: z.string().nullable().optional(),
      allowedScope: z.array(z.string().min(1)).min(1),
      preserveUntrackedFiles: z.array(z.string()).default([]),
    }),
    output: z.object({
      ok: z.boolean(),
      restoredFiles: z.array(z.string()),
      removedUntrackedFiles: z.array(z.string()),
      error: z.string().nullable().default(null),
    }),
  },
  runGates: {
    input: z.object({
      runId: z.string().min(1),
      cwd: z.string().min(1),
      kind: z.enum(["fast", "milestone"]),
      commands: z.array(gateCommandSchema),
      verifyCleanTree: z.boolean().default(true),
    }),
    output: gateRunSummarySchema,
  },
  scanAntiGoodhart: {
    input: z.object({
      cwd: z.string().min(1),
      baseSha: z.string().nullable().optional(),
      allowedScope: z.array(z.string()).default([]),
      scopeFilter: z.array(z.string()).optional(),
      frontierAllowedScope: z.array(z.string()).optional(),
      outOfScopeJustifications: z.array(outOfScopeJustificationSchema).optional(),
      activeSiblingScopes: z.array(z.string()).optional(),
      enforceSiblingScopeIsolation: z.boolean().optional(),
      frozenSiblingScopes: z
        .array(
          z.object({
            waveKey: z.string().min(1),
            allowedScope: z.array(z.string().min(1)),
            expectedHashes: z.record(z.string(), z.string()),
          }),
        )
        .optional(),
      ignoreUntrackedHashes: z.record(z.string(), z.string()).optional(),
      config: antiGoodhartConfigSchema,
    }),
    output: antiGoodhartReportSchema,
  },
  listHoldouts: {
    input: z.object({
      projectKey: z.string().min(1),
    }),
    output: z.object({
      slots: z.array(holdoutSlotSchema),
    }),
    experimental_retryable: true,
  },
  saveHoldout: {
    input: z.object({
      projectKey: z.string().min(1),
      slot: holdoutSlotSchema.omit({ updatedAt: true }),
    }),
    output: z.object({
      slot: holdoutSlotSchema,
    }),
  },
  deleteHoldout: {
    input: z.object({
      projectKey: z.string().min(1),
      holdoutId: z.string().min(1),
    }),
    output: z.object({
      ok: z.boolean(),
    }),
  },
  runHoldouts: {
    input: z.object({
      runId: z.string().min(1),
      projectKey: z.string().min(1),
      cwd: z.string().min(1),
    }),
    output: gateRunSummarySchema,
  },
  detectProjectGates: {
    input: z.object({
      cwd: z.string().min(1),
    }),
    output: z.object({
      suggestions: z.array(detectedGateSuggestionSchema),
    }),
    experimental_retryable: true,
  },
  createSliceWorktree: {
    input: z.object({
      cwd: z.string().min(1),
      runId: z.string().min(1),
      waveKey: z.string().min(1),
      baseRef: z.string().nullable().optional(),
    }),
    output: z.object({
      ok: z.boolean(),
      worktreePath: z.string().nullable(),
      branchName: z.string().nullable(),
      baseSha: z.string().nullable(),
      error: z.string().nullable().default(null),
    }),
  },
  inspectSliceWorktree: {
    input: z.object({
      worktreePath: z.string().min(1),
      baseSha: z.string().nullable().optional(),
    }),
    output: z.object({
      exists: z.boolean(),
      branch: z.string().nullable(),
      headSha: z.string().nullable(),
      dirtyCount: z.number().int().nonnegative(),
      statusShort: z.string(),
      commitsAhead: z.number().int().nonnegative(),
      sideEffectHash: z.string(),
      changedFiles: z.array(z.string()),
      error: z.string().nullable().default(null),
    }),
    experimental_retryable: true,
  },
  prepareAndReverseMergeSlice: {
    input: z.object({
      cwd: z.string().min(1),
      worktreePath: z.string().min(1),
      commitMessage: z.string().min(1),
      runId: z.string().nullable().optional(),
    }),
    output: z.object({
      ok: z.boolean(),
      sliceHeadSha: z.string().nullable(),
      integrationHeadSha: z.string().nullable(),
      reverseMerged: z.boolean(),
      hasConflicts: z.boolean(),
      conflictFiles: z.array(z.string()),
      error: z.string().nullable().default(null),
    }),
  },
  mergeSliceIntoIntegration: {
    input: z.object({
      cwd: z.string().min(1),
      sliceRef: z.string().min(1),
      waveKey: z.string().min(1),
      runId: z.string().nullable().optional(),
    }),
    output: z.object({
      ok: z.boolean(),
      beforeSha: z.string().nullable(),
      mergedSha: z.string().nullable(),
      conflictFiles: z.array(z.string()),
      error: z.string().nullable().default(null),
    }),
  },
  rollbackIntegrationMerge: {
    input: z.object({
      cwd: z.string().min(1),
      beforeSha: z.string().min(1),
    }),
    output: z.object({
      ok: z.boolean(),
      restoredSha: z.string().nullable(),
      error: z.string().nullable().default(null),
    }),
  },
  cleanupSliceWorktree: {
    input: z.object({
      cwd: z.string().min(1),
      worktreePath: z.string().min(1),
      branchName: z.string().nullable().optional(),
      force: z.boolean().optional(),
    }),
    output: z.object({
      ok: z.boolean(),
      removed: z.boolean(),
      retainedReason: z.string().nullable().default(null),
    }),
  },
});

export type SpecHarnessHostContract = typeof specHarnessHostContract;
