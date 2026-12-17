import { z } from "zod";
import { defineRpcContract } from "./rpc-contract.ts";
import {
  antiGoodhartConfigSchema,
  availableSkillItemSchema,
  dashboardDataSchema,
  detectedGateSuggestionSchema,
  efficiencyPatchSchema,
  entryModeSchema,
  ephemeralRunProfileInputSchema,
  findingDimensionSchema,
  gateCommandSchema,
  gateRunSummarySchema,
  globalSettingsSchema,
  holdoutSlotSchema,
  modelCandidateSchema,
  modelStageSchema,
  openspecChangeInfoSchema,
  parallelIsolationModeSchema,
  planPreflightInputSchema,
  projectConfigSchema,
  providerCatalogEntrySchema,
  runDetailSchema,
  runOptionsOverrideSchema,
  runWorkspacePreviewSchema,
  settledDecisionInputSchema,
  specLocationSchema,
  stageModelCascadesSchema,
  stageSkillsSchema,
  threadHarnessSnapshotSchema,
  trackSchema,
  waveExecutionModeSchema,
  waveWorkerTierSchema,
} from "./schemas.ts";

const rpcPlannedWaveItemSchema = z.object({
  waveKey: z
    .string()
    .trim()
    .min(1)
    .max(48)
    .regex(
      /^[a-zA-Z0-9_-]+$/,
      "waveKey must contain only letters, digits, '-' or '_'",
    )
    .optional(),
  title: z.string().min(1),
  dependsOn: z.array(z.string()).default([]),
  executionMode: waveExecutionModeSchema.default("serial"),
  isolationHint: parallelIsolationModeSchema.optional(),
  maxConcurrency: z.number().int().min(1).max(4).default(1),
  taskItems: z.array(z.string()).default([]),
  allowedScope: z.array(z.string()).default([]),
  exemplars: z.array(z.string()).default([]),
  negativeCases: z.array(z.string()).default([]),
  verifyCommands: z.array(z.string()).default([]),
  workerTier: waveWorkerTierSchema.optional(),
  shapeReason: z.string().trim().max(240).optional(),
});

export const specHarnessRpcContract = defineRpcContract({
  getDashboard: {
    input: z.object({}),
    output: dashboardDataSchema,
  },
  getRunDetail: {
    input: z.object({
      runId: z.string().min(1),
    }),
    output: runDetailSchema,
  },
  getThreadSnapshot: {
    input: z.object({
      threadId: z.string().min(1),
      projectId: z.string().nullable().optional(),
    }),
    output: threadHarnessSnapshotSchema,
  },
  listProjectChanges: {
    input: z.object({
      bbProjectId: z.string().min(1),
      environmentId: z.string().nullable().optional(),
    }),
    output: z.object({
      projectKey: z.string(),
      environmentId: z.string().nullable(),
      environmentPath: z.string(),
      hostId: z.string(),
      openspecDetected: z.boolean(),
      openspecCliAvailable: z.boolean(),
      openspecRoot: z.string().nullable().default(null),
      specLocation: specLocationSchema.default("external_managed"),
      isExternalSpec: z.boolean().default(true),
      changes: z.array(openspecChangeInfoSchema),
    }),
  },
  createOpenSpecChange: {
    input: z.object({
      bbProjectId: z.string().min(1),
      environmentId: z.string().nullable().optional(),
      changeId: z.string().min(1),
      title: z.string().optional(),
      proposal: z.string().optional(),
      design: z.string().optional(),
      tasks: z.string().optional(),
      specFiles: z.record(z.string(), z.string()).optional(),
      overwrite: z.boolean().optional(),
    }),
    output: z.object({
      projectKey: z.string(),
      openspecRoot: z.string(),
      changePath: z.string(),
      specLocation: specLocationSchema,
      isExternalSpec: z.boolean(),
      createdFiles: z.array(z.string()),
    }),
  },
  readOpenSpecChange: {
    input: z.object({
      bbProjectId: z.string().min(1),
      environmentId: z.string().nullable().optional(),
      changeId: z.string().min(1),
    }),
    output: z.object({
      projectKey: z.string(),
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
  },
  updateOpenSpecFile: {
    input: z.object({
      bbProjectId: z.string().min(1),
      environmentId: z.string().nullable().optional(),
      changeId: z.string().min(1),
      relativePath: z.string().min(1),
      content: z.string(),
    }),
    output: z.object({
      projectKey: z.string(),
      openspecRoot: z.string(),
      filePath: z.string(),
      specLocation: specLocationSchema,
      isExternalSpec: z.boolean(),
      bytesWritten: z.number().int().nonnegative(),
    }),
  },
  validateOpenSpecChange: {
    input: z.object({
      bbProjectId: z.string().min(1),
      environmentId: z.string().nullable().optional(),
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
  archiveOpenSpecChange: {
    input: z.object({
      bbProjectId: z.string().min(1),
      environmentId: z.string().nullable().optional(),
      changeId: z.string().min(1),
    }),
    output: z.object({
      passed: z.boolean(),
      exitCode: z.number().int(),
      output: z.string(),
      openspecRoot: z.string().nullable().default(null),
      archivePath: z.string().nullable().default(null),
      isExternalSpec: z.boolean().default(false),
    }),
  },
  listProviderCatalog: {
    input: z.object({
      hostId: z.string().nullable().optional(),
    }),
    output: z.object({
      hostId: z.string().nullable(),
      providers: z.array(providerCatalogEntrySchema),
    }),
  },
  startRun: {
    input: z.object({
      bbProjectId: z.string().min(1),
      environmentId: z.string().nullable().optional(),
      changeId: z.string().min(1),
      title: z.string().min(1).optional(),
      track: trackSchema.optional(),
      entryMode: entryModeSchema.optional(),
      ephemeralProfile: ephemeralRunProfileInputSchema.optional(),
      autoDispatch: z.boolean().optional(),
      autoApprovePlan: z.boolean().optional(),
      skipPlan: z.boolean().optional(),
      initialPlanDraft: z.boolean().optional(),
      planSummary: z.string().trim().max(2000).optional(),
      settledDecisions: z.array(settledDecisionInputSchema).max(30).optional(),
      originThreadId: z.string().nullable().optional(),
      bindParentThread: z.boolean().optional(),
      optionsOverride: runOptionsOverrideSchema.optional(),
      preflight: planPreflightInputSchema.optional(),
      waves: z.array(rpcPlannedWaveItemSchema).optional(),
    }),
    output: runDetailSchema,
  },
  advanceRun: {
    input: z.object({
      runId: z.string().min(1),
      forceDispatch: z.boolean().optional(),
    }),
    output: runDetailSchema,
  },
  pauseRun: {
    input: z.object({
      runId: z.string().min(1),
      reason: z.string().optional(),
    }),
    output: runDetailSchema,
  },
  resumeRun: {
    input: z.object({
      runId: z.string().min(1),
      resetPremiseStrikes: z.boolean().optional(),
    }),
    output: runDetailSchema,
  },
  rollbackWave: {
    input: z.object({
      runId: z.string().min(1),
      checkpointId: z.string().min(1),
    }),
    output: runDetailSchema,
  },
  approveAmendment: {
    input: z.object({
      runId: z.string().min(1),
      amendmentId: z.string().min(1),
      note: z.string().optional(),
      applyScopeAdditions: z.array(z.string().min(1)).optional(),
      targetWaveKey: z.string().optional(),
    }),
    output: runDetailSchema,
  },
  expandWaveScope: {
    input: z.object({
      runId: z.string().min(1),
      waveKey: z.string().min(1),
      paths: z.array(z.string().min(1)).min(1),
      reason: z.string().optional(),
    }),
    output: runDetailSchema,
  },
  updateRunOptions: {
    input: z.object({
      runId: z.string().min(1),
      options: runOptionsOverrideSchema,
    }),
    output: runDetailSchema,
  },
  rejectAmendment: {
    input: z.object({
      runId: z.string().min(1),
      amendmentId: z.string().min(1),
      note: z.string().optional(),
    }),
    output: runDetailSchema,
  },
  approvePlan: {
    input: z.object({
      runId: z.string().min(1),
      note: z.string().optional(),
      waves: z
        .array(
          rpcPlannedWaveItemSchema.extend({
            waveKey: z.string().trim().min(1).max(48),
          }),
        )
        .optional(),
      ephemeralProfile: ephemeralRunProfileInputSchema.optional(),
    }),
    output: runDetailSchema,
  },
  updatePlanDraft: {
    input: z.object({
      runId: z.string().min(1),
      summary: z.string().trim().min(1).max(2000).optional(),
      waves: z
        .array(
          rpcPlannedWaveItemSchema.extend({
            waveKey: z.string().trim().min(1).max(48),
          }),
        )
        .min(1)
        .optional(),
      ephemeralProfile: ephemeralRunProfileInputSchema.optional(),
      preflight: planPreflightInputSchema.optional(),
    }),
    output: runDetailSchema,
  },
  rejectPlan: {
    input: z.object({
      runId: z.string().min(1),
      feedback: z.string().min(2),
    }),
    output: runDetailSchema,
  },
  answerClarification: {
    input: z.object({
      runId: z.string().min(1),
      clarificationId: z.string().min(1),
      answer: z.string().min(1),
      lockAsSettledDecision: z.boolean().optional(),
      topic: z.string().optional(),
    }),
    output: runDetailSchema,
  },
  dismissClarification: {
    input: z.object({
      runId: z.string().min(1),
      clarificationId: z.string().min(1),
      note: z.string().optional(),
    }),
    output: runDetailSchema,
  },
  addSettledDecision: {
    input: z.object({
      runId: z.string().min(1),
      topic: z.string().min(1),
      decision: z.string().min(1),
      rationale: z.string().optional(),
    }),
    output: runDetailSchema,
  },
  listAvailableSkills: {
    input: z.object({
      bbProjectId: z.string().nullable().optional(),
      environmentId: z.string().nullable().optional(),
    }),
    output: z.object({
      skills: z.array(availableSkillItemSchema),
    }),
  },
  waiveFinding: {
    input: z.object({
      runId: z.string().min(1),
      findingId: z.string().min(1),
      reason: z.string().min(1),
    }),
    output: runDetailSchema,
  },
  upholdFinding: {
    input: z.object({
      runId: z.string().min(1),
      findingId: z.string().min(1),
      guidance: z.string().optional(),
    }),
    output: runDetailSchema,
  },
  approveP0Waiver: {
    input: z.object({
      runId: z.string().min(1),
      findingId: z.string().min(1),
      note: z.string().optional(),
    }),
    output: runDetailSchema,
  },
  rejectP0Waiver: {
    input: z.object({
      runId: z.string().min(1),
      findingId: z.string().min(1),
      guidance: z.string().optional(),
    }),
    output: runDetailSchema,
  },
  reopenFinding: {
    input: z.object({
      runId: z.string().min(1),
      findingId: z.string().min(1),
      note: z.string().optional(),
    }),
    output: runDetailSchema,
  },
  addParentReviewFocus: {
    input: z.object({
      runId: z.string().min(1),
      items: z.array(z.string().min(4)).min(1),
      note: z.string().optional(),
    }),
    output: runDetailSchema,
  },
  approveParentMilestone: {
    input: z.object({
      runId: z.string().min(1),
      note: z.string().optional(),
      reviewFocus: z.array(z.string().min(4)).optional(),
    }),
    output: runDetailSchema,
  },
  approveParentDelivery: {
    input: z.object({
      runId: z.string().min(1),
      note: z.string().optional(),
      p2Dispositions: z
        .array(
          z.object({
            findingId: z.string().min(1),
            action: z.enum(["waive", "defer"]),
            reason: z.string().trim().min(3),
          }),
        )
        .optional(),
      deferAllOpenP2Reason: z.string().trim().min(3).optional(),
    }),
    output: runDetailSchema,
  },
  requestParentRemediation: {
    input: z.object({
      runId: z.string().min(1),
      findings: z
        .array(
          z.object({
            severity: z.enum(["P0", "P1"]),
            dimension: findingDimensionSchema.optional(),
            file: z.string().nullable().optional(),
            line: z.number().int().positive().nullable().optional(),
            title: z.string().min(1),
            detail: z.string().min(1),
            fix: z.string().optional(),
          }),
        )
        .min(1),
      summary: z.string().optional(),
    }),
    output: runDetailSchema,
  },
  runGatesNow: {
    input: z.object({
      runId: z.string().min(1),
      kind: z.enum(["fast", "milestone", "holdout"]),
    }),
    output: z.object({
      summary: gateRunSummarySchema,
      detail: runDetailSchema,
    }),
  },
  updateSettings: {
    input: z.object({
      settings: globalSettingsSchema,
    }),
    output: z.object({
      settings: globalSettingsSchema,
    }),
  },
  updateProjectConfig: {
    input: z.object({
      projectKey: z.string().min(1),
      defaultEntryMode: entryModeSchema.nullable().optional(),
      defaultTrack: trackSchema.nullable().optional(),
      parallelIsolationOverride: parallelIsolationModeSchema.nullable().optional(),
      efficiencyOverride: efficiencyPatchSchema.nullable().optional(),
      openspecRoot: z.string().nullable().optional(),
      fastGates: z.array(gateCommandSchema).optional(),
      milestoneGates: z.array(gateCommandSchema).optional(),
      antiGoodhartOverride: antiGoodhartConfigSchema.nullable().optional(),
      stageSkillsOverrides: z
        .partialRecord(modelStageSchema, z.array(z.string().min(1)))
        .optional(),
    }),
    output: z.object({
      project: projectConfigSchema,
    }),
  },
  reorderModelCascade: {
    input: z.object({
      stage: modelStageSchema,
      orderedIds: z.array(z.string().min(1)),
      projectKey: z.string().nullable().optional(),
    }),
    output: z.object({
      settings: globalSettingsSchema,
      project: projectConfigSchema.nullable(),
    }),
  },
  upsertModelCandidate: {
    input: z.object({
      stage: modelStageSchema,
      candidate: modelCandidateSchema,
      projectKey: z.string().nullable().optional(),
    }),
    output: z.object({
      settings: globalSettingsSchema,
      project: projectConfigSchema.nullable(),
    }),
  },
  toggleModelCandidate: {
    input: z.object({
      stage: modelStageSchema,
      candidateId: z.string().min(1),
      enabled: z.boolean(),
      projectKey: z.string().nullable().optional(),
    }),
    output: z.object({
      settings: globalSettingsSchema,
      project: projectConfigSchema.nullable(),
    }),
  },
  removeModelCandidate: {
    input: z.object({
      stage: modelStageSchema,
      candidateId: z.string().min(1),
      projectKey: z.string().nullable().optional(),
    }),
    output: z.object({
      settings: globalSettingsSchema,
      project: projectConfigSchema.nullable(),
    }),
  },
  resetModelCooldown: {
    input: z.object({
      key: z.string().nullable().optional(),
    }),
    output: z.object({
      cleared: z.number().int().nonnegative(),
    }),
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
  deleteRun: {
    input: z.object({
      runId: z.string().min(1),
    }),
    output: z.object({
      ok: z.boolean(),
    }),
  },
  switchNextModel: {
    input: z.object({
      runId: z.string().min(1),
      reason: z.string().optional(),
    }),
    output: runDetailSchema,
  },
  copyModelCascade: {
    input: z.object({
      fromStage: modelStageSchema,
      toStage: modelStageSchema,
      projectKey: z.string().nullable().optional(),
    }),
    output: z.object({
      settings: globalSettingsSchema,
      project: projectConfigSchema.nullable(),
    }),
  },
  resetProjectCascadeOverride: {
    input: z.object({
      projectKey: z.string().min(1),
      stage: modelStageSchema.nullable().optional(),
    }),
    output: z.object({
      settings: globalSettingsSchema,
      project: projectConfigSchema,
    }),
  },
  seedRecommendedCascades: {
    input: z.object({
      hostId: z.string().nullable().optional(),
      projectKey: z.string().nullable().optional(),
      overwrite: z.boolean().optional(),
    }),
    output: z.object({
      settings: globalSettingsSchema,
      project: projectConfigSchema.nullable(),
      seededCount: z.number().int().nonnegative(),
      summary: z.string(),
    }),
  },
  getProjectWorkspaceInfo: {
    input: z.object({
      bbProjectId: z.string().nullable().optional(),
      projectKey: z.string().nullable().optional(),
    }),
    output: z.object({
      project: projectConfigSchema,
      holdouts: z.array(holdoutSlotSchema),
      effectiveCascades: stageModelCascadesSchema,
      effectiveStageSkills: stageSkillsSchema.default({
        plan: [],
        spec_review: [],
        preflight: [],
        worker: [],
        worker_strong: [],
        diff_review: [],
        simplify: [],
        remediation: [],
      }),
      detectedGates: z.array(detectedGateSuggestionSchema),
      openspecDetected: z.boolean(),
      openspecCliAvailable: z.boolean(),
      openspecRoot: z.string().nullable().default(null),
      specLocation: specLocationSchema.default("external_managed"),
      isExternalSpec: z.boolean().default(true),
      changes: z.array(openspecChangeInfoSchema),
    }),
  },
  getRunWorkspacePreview: {
    input: z.object({
      runId: z.string().min(1),
    }),
    output: runWorkspacePreviewSchema,
  },
  probeWaveLiveness: {
    input: z.object({
      runId: z.string().min(1),
    }),
    output: z.object({
      checked: z.number().int().nonnegative(),
      stalledWaveIds: z.array(z.string()),
      detail: runDetailSchema,
    }),
  },
  cleanupWaveWorktree: {
    input: z.object({
      runId: z.string().min(1),
      waveId: z.string().min(1),
      force: z.boolean().optional(),
    }),
    output: z.object({
      removed: z.boolean(),
      retainedReason: z.string().nullable(),
      detail: runDetailSchema,
    }),
  },
  retryFailedWave: {
    input: z.object({
      runId: z.string().min(1),
      waveId: z.string().min(1),
    }),
    output: runDetailSchema,
  },
  replanWaveSlice: {
    input: z.object({
      runId: z.string().min(1),
      waveId: z.string().min(1).optional(),
      waveKey: z.string().min(1).optional(),
      diagnosis: z.string().trim().min(10).max(2000),
      title: z.string().trim().min(2).max(160).optional(),
      taskItems: z.array(z.string().trim().min(1)).optional(),
      allowedScope: z.array(z.string().trim().min(1)).optional(),
      exemplars: z.array(z.string().trim().min(1)).optional(),
      negativeCases: z.array(z.string().trim().min(1)).optional(),
      verifyCommands: z.array(z.string().trim().min(1)).optional(),
      workerTier: waveWorkerTierSchema.optional(),
      shapeReason: z.string().trim().max(240).nullable().optional(),
      isolationHint: parallelIsolationModeSchema.optional(),
      splitIntoWaves: z
        .array(
          z.object({
            waveKey: z.string().trim().min(1).max(48),
            title: z.string().trim().min(2).max(160),
            dependsOn: z.array(z.string()).default([]),
            executionMode: waveExecutionModeSchema.default("serial"),
            isolationHint: parallelIsolationModeSchema.optional(),
            maxConcurrency: z.number().int().min(1).max(4).default(1),
            taskItems: z.array(z.string()).default([]),
            allowedScope: z.array(z.string()).default([]),
            exemplars: z.array(z.string()).default([]),
            negativeCases: z.array(z.string()).default([]),
            verifyCommands: z.array(z.string()).default([]),
            workerTier: waveWorkerTierSchema.optional(),
            shapeReason: z.string().trim().max(240).optional(),
          }),
        )
        .min(2)
        .max(3)
        .optional(),
      autoDispatch: z.boolean().optional(),
    }),
    output: runDetailSchema,
  },
});

export type SpecHarnessRpcContract = typeof specHarnessRpcContract;
