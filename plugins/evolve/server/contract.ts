import { z } from "zod";
import {
  backlogCleanupModeSchema,
  backlogCleanupResultSchema,
  candidateItemSchema,
  captureRecordSchema,
  codeNeighborSchema,
  codeSymbolHitSchema,
  codegraphOverviewSchema,
  consolidateReportSchema,
  consolidationModeSchema,
  contextGatePreviewSchema,
  effectiveInjectionPreviewSchema,
  episodicByTierSchema,
  evolveSettingsSchema,
  extractorProbeResultSchema,
  governanceThreadSpawnResultSchema,
  knowledgeConflictSchema,
  knowledgeHealthSnapshotSchema,
  memoryDetailSchema,
  memoryItemSchema,
  memoryRecordKindSchema,
  memoryTierPromotionEventSchema,
  memoryTierSchema,
  memoryTopicSummarySchema,
  projectActivationModeSchema,
  projectStorageUpdateResultSchema,
  projectSummarySchema,
  ruleOverlaySchema,
  runtimeDiagnosticsSchema,
  skillHealthSummarySchema,
  skillItemSchema,
  threadContextSnapshotSchema,
  wikiChangeItemSchema,
  wikiPageDetailSchema,
  wikiPageSummarySchema,
  workflowArtifactContentSchema,
  workflowSessionDetailSchema,
  workflowSessionSchema,
  workspaceMemberRecordSchema,
  workspaceMemberRoleSchema,
  worktreeRecordSchema,
} from "../lib/schemas/evolve.ts";
import { defineRpcContract } from "../lib/schemas/rpc-contract.ts";

export const evolveRpcContract = defineRpcContract({
  getDashboard: {
    input: z.object({}),
    output: z.object({
      diagnostics: runtimeDiagnosticsSchema,
      settings: evolveSettingsSchema,
      projects: z.array(projectSummarySchema),
      totalPendingCandidates: z.number().int().nonnegative(),
    }),
    experimental_retryable: true,
  },

  syncBbProjects: {
    input: z.object({}),
    output: z.object({
      projects: z.array(projectSummarySchema),
      syncedEnvironments: z.number().int().nonnegative(),
    }),
  },

  getProjectDetail: {
    input: z.object({
      projectKey: z.string(),
    }),
    output: z.object({
      project: projectSummarySchema,
      worktrees: z.array(worktreeRecordSchema),
      memories: z.array(memoryItemSchema),
      topics: z.array(memoryTopicSummarySchema).default([]),
      episodicByTier: episodicByTierSchema.optional(),
      pendingCandidates: z.array(candidateItemSchema),
      resolvedCandidates: z.array(candidateItemSchema),
      wikiPages: z.array(wikiPageSummarySchema),
      overlays: z.array(ruleOverlaySchema),
      skills: z.array(skillItemSchema),
      sessions: z.array(workflowSessionSchema),
      captures: z.array(captureRecordSchema),
      effectivePreview: effectiveInjectionPreviewSchema,
      pendingWikiChangesCount: z.number().int().nonnegative(),
      unresolvedConflictsCount: z.number().int().nonnegative(),
    }),
    experimental_retryable: true,
  },

  searchMemory: {
    input: z.object({
      projectKey: z.string(),
      query: z.string(),
      limit: z.number().int().min(1).max(100).optional(),
      type: z.string().optional(),
      status: z
        .enum(["active", "superseded", "archived", "all", "non_active"])
        .optional(),
      tier: memoryTierSchema.or(z.enum(["top", "all"])).optional(),
      recordKind: memoryRecordKindSchema.or(z.literal("all")).optional(),
      topic: z.string().optional(),
      tag: z.string().optional(),
      withinFuzzyId: z.string().optional(),
      expandFuzzy: z.boolean().optional(),
    }),
    output: z.object({
      strategy: z.string(),
      results: z.array(memoryItemSchema),
    }),
    experimental_retryable: true,
  },

  getMemoryDetail: {
    input: z.object({
      projectKey: z.string(),
      id: z.string().min(1),
      trackUsage: z.boolean().optional(),
    }),
    output: memoryDetailSchema.nullable(),
    experimental_retryable: true,
  },

  listMemoryTopics: {
    input: z.object({
      projectKey: z.string(),
    }),
    output: z.object({
      topics: z.array(memoryTopicSummarySchema),
    }),
    experimental_retryable: true,
  },

  consolidateMemories: {
    input: z.object({
      projectKey: z.string(),
      mode: consolidationModeSchema.default("auto"),
      dryRun: z.boolean().default(false),
      forceFold: z.boolean().optional(),
      upgradeExtractiveWithLlm: z.boolean().optional(),
      minClusterSize: z.number().int().min(2).max(20).optional(),
    }),
    output: consolidateReportSchema,
  },

  addMemory: {
    input: z.object({
      projectKey: z.string(),
      content: z.string().min(1),
      type: z.string().default("fact"),
      priority: z.number().int().min(1).max(10).default(7),
      scene: z.string().default("manual"),
      session: z.string().optional(),
      topic: z.string().optional(),
      tags: z.array(z.string()).optional(),
      tier: memoryTierSchema.optional(),
    }),
    output: z.object({
      record: memoryItemSchema,
    }),
  },

  updateMemoryStatus: {
    input: z.object({
      projectKey: z.string(),
      id: z.string(),
      status: z.enum(["active", "archived", "deleted"]),
    }),
    output: z.object({
      ok: z.boolean(),
    }),
  },

  updateMemory: {
    input: z.object({
      projectKey: z.string(),
      id: z.string(),
      content: z.string().min(1).optional(),
      type: z.string().min(1).optional(),
      priority: z.number().int().min(1).max(10).optional(),
      status: z.enum(["active", "archived"]).optional(),
      topic: z.string().optional(),
      tags: z.array(z.string()).optional(),
      tier: memoryTierSchema.optional(),
    }),
    output: z.object({
      record: memoryItemSchema.nullable(),
    }),
  },

  updateMemoryClassification: {
    input: z.object({
      projectKey: z.string(),
      id: z.string().min(1),
      topic: z.string().optional(),
      tags: z.array(z.string()).optional(),
    }),
    output: z.object({
      record: memoryItemSchema.nullable(),
    }),
  },

  setMemoryTier: {
    input: z.object({
      projectKey: z.string(),
      id: z.string().min(1),
      tier: memoryTierSchema,
      cooldownDays: z.number().int().min(0).max(365).optional(),
    }),
    output: z.object({
      record: memoryItemSchema.nullable(),
    }),
  },

  recordMemoryFeedback: {
    input: z.object({
      projectKey: z.string(),
      id: z.string().min(1),
      outcome: z.enum([
        "adopted",
        "helpful",
        "ineffective",
        "not_applicable",
        "conflict",
      ]),
      evidence: z.array(z.string()).optional(),
    }),
    output: z.object({
      ok: z.boolean(),
      promotion: memoryTierPromotionEventSchema.nullable(),
      record: memoryItemSchema.nullable(),
    }),
  },

  promoteMemory: {
    input: z.object({
      projectKey: z.string(),
      id: z.string(),
      target: z.enum(["overlay", "wiki"]),
      title: z.string().min(1).optional(),
    }),
    output: z.object({
      ok: z.boolean(),
      detail: z.string(),
    }),
  },

  batchResolveCandidates: {
    input: z.object({
      projectKey: z.string(),
      candidateIds: z.array(z.string().min(1)).min(1).max(100),
      action: z.enum([
        "approve_memory",
        "promote_overlay",
        "promote_wiki",
        "reject",
      ]),
      targetProjectKey: z.string().optional(),
    }),
    output: z.object({
      resolvedCount: z.number().int().nonnegative(),
      failedIds: z.array(z.string()),
    }),
  },

  resolveCandidate: {
    input: z.object({
      projectKey: z.string(),
      candidateId: z.string(),
      action: z.enum([
        "approve_memory",
        "promote_overlay",
        "promote_wiki",
        "reject",
      ]),
      overrideTitle: z.string().optional(),
      overrideContent: z.string().optional(),
      targetProjectKey: z.string().optional(),
    }),
    output: z.object({
      candidate: candidateItemSchema,
    }),
  },

  setWorkspaceMemberRole: {
    input: z.object({
      workspaceProjectKey: z.string(),
      dirName: z.string().min(1),
      roleOverride: workspaceMemberRoleSchema.nullable(),
    }),
    output: z.object({
      members: z.array(workspaceMemberRecordSchema),
    }),
  },

  renameProjectDisplayName: {
    input: z.object({
      projectKey: z.string(),
      customDisplayName: z.string().max(80).nullable(),
    }),
    output: z.object({
      project: projectSummarySchema,
    }),
  },

  clearPendingCandidates: {
    input: z.object({
      projectKey: z.string(),
    }),
    output: z.object({
      clearedCount: z.number().int().nonnegative(),
    }),
  },

  cleanupPendingBacklog: {
    input: z.object({
      projectKey: z.string().optional(),
      mode: backlogCleanupModeSchema.default("dedupe"),
    }),
    output: backlogCleanupResultSchema,
  },

  getWikiPage: {
    input: z.object({
      projectKey: z.string(),
      id: z.string(),
    }),
    output: z.object({
      page: wikiPageDetailSchema.nullable(),
    }),
    experimental_retryable: true,
  },

  upsertWikiPage: {
    input: z.object({
      projectKey: z.string(),
      title: z.string().min(1),
      content: z.string().min(1),
      kind: z.enum(["reference", "constraint"]).default("reference"),
      categories: z.array(z.string()).optional(),
    }),
    output: z.object({
      ok: z.boolean(),
      pages: z.array(wikiPageSummarySchema),
    }),
  },

  rebuildWikiIndex: {
    input: z.object({
      projectKey: z.string(),
    }),
    output: z.object({
      pages: z.number().int().nonnegative(),
      edges: z.number().int().nonnegative(),
      lintFindingsCount: z.number().int().nonnegative(),
      lintReportText: z.string(),
    }),
  },

  proposeWikiChange: {
    input: z.object({
      projectKey: z.string(),
      operation: z.enum(["create", "update", "promote", "retire"]),
      entry: z.string().min(1),
      title: z.string().optional(),
      mode: z.enum(["reference", "constraint"]).optional(),
      body: z.string().optional(),
      evidence: z.array(z.string()).default(["manual:bb-workbench"]),
    }),
    output: z.object({
      change: wikiChangeItemSchema,
    }),
  },

  applyWikiChange: {
    input: z.object({
      projectKey: z.string(),
      changeId: z.string().min(1),
      expectedBaselineSha256: z.string().nullable().optional(),
    }),
    output: z.object({
      change: wikiChangeItemSchema,
      replayed: z.boolean(),
    }),
  },

  getKnowledgeHealth: {
    input: z.object({
      projectKey: z.string(),
      syncLint: z.boolean().default(false),
    }),
    output: knowledgeHealthSnapshotSchema,
    experimental_retryable: true,
  },

  resolveConflict: {
    input: z.object({
      projectKey: z.string(),
      conflictId: z.string().min(1),
      status: z.enum(["resolved_superseded", "resolved_merged", "dismissed"]),
      rationale: z.string().optional(),
    }),
    output: z.object({
      conflict: knowledgeConflictSchema,
    }),
  },

  exportKnowledge: {
    input: z.object({
      projectKey: z.string(),
      target: z.string().default("json"),
      dryRun: z.boolean().default(true),
      includeDeprecated: z.boolean().default(false),
    }),
    output: z.object({
      dryRun: z.boolean(),
      target: z.string(),
      outputPath: z.string().nullable(),
      entryCount: z.number().int().nonnegative(),
      summary: z.string(),
      previewText: z.string(),
    }),
  },

  upsertOverlay: {
    input: z.object({
      projectKey: z.string(),
      id: z.string().optional(),
      title: z.string().min(1),
      content: z.string().min(1),
      enabled: z.boolean().optional(),
      priority: z.number().int().min(0).max(100).optional(),
      scopePaths: z.array(z.string()).optional(),
    }),
    output: z.object({
      overlays: z.array(ruleOverlaySchema),
      commit: z.string(),
    }),
  },

  deleteOverlay: {
    input: z.object({
      projectKey: z.string(),
      id: z.string(),
    }),
    output: z.object({
      overlays: z.array(ruleOverlaySchema),
      deleted: z.boolean(),
    }),
  },

  createSession: {
    input: z.object({
      projectKey: z.string(),
      objective: z.string().min(1),
      definitionOfDone: z.string().min(1),
      command: z.string().default("ew-orchestrate"),
    }),
    output: z.object({
      session: workflowSessionSchema,
    }),
  },

  completeSession: {
    input: z.object({
      projectKey: z.string(),
      sessionId: z.string().min(1),
      reason: z.string().optional(),
    }),
    output: z.object({
      session: workflowSessionSchema,
    }),
  },

  quickRecallUnified: {
    input: z.object({
      projectKey: z.string(),
      query: z.string().min(1),
      worktreeKey: z.string().nullable().optional(),
      limit: z.number().int().min(1).max(20).default(8),
      tier: memoryTierSchema.or(z.enum(["top", "all"])).optional(),
      topic: z.string().optional(),
      tag: z.string().optional(),
      withinFuzzyId: z.string().optional(),
      expandFuzzy: z.boolean().default(true),
    }),
    output: z.object({
      memories: z.array(memoryItemSchema),
      wiki: z.array(wikiPageSummarySchema),
      code: z.array(codeSymbolHitSchema),
    }),
    experimental_retryable: true,
  },

  indexCodegraph: {
    input: z.object({
      projectKey: z.string(),
      worktreeKey: z.string().optional(),
      mode: z.enum(["sync", "rebuild"]).default("sync"),
    }),
    output: z.object({
      ok: z.boolean(),
      nodeCount: z.number().int().nonnegative(),
      edgeCount: z.number().int().nonnegative(),
      fileCount: z.number().int().nonnegative(),
      error: z.string().nullable(),
    }),
  },

  searchCodegraph: {
    input: z.object({
      projectKey: z.string(),
      worktreeKey: z.string().optional(),
      query: z.string().min(1),
      limit: z.number().int().min(1).max(50).optional(),
    }),
    output: z.object({
      hits: z.array(codeSymbolHitSchema),
    }),
    experimental_retryable: true,
  },

  inspectCodeSymbol: {
    input: z.object({
      projectKey: z.string(),
      worktreeKey: z.string(),
      symbolId: z.string(),
      direction: z.enum(["callers", "callees"]).default("callees"),
      depth: z.number().int().min(1).max(3).default(1),
      includeOpposite: z.boolean().default(false),
    }),
    output: z.object({
      symbol: codeSymbolHitSchema.extend({ content: z.string() }),
      neighbors: z.array(codeNeighborSchema),
      oppositeNeighbors: z.array(codeNeighborSchema).optional(),
    }),
    experimental_retryable: true,
  },

  setProjectStorageRoot: {
    input: z.object({
      projectKey: z.string(),
      customEvolveRoot: z.string().nullable(),
      migrateExisting: z.boolean().default(true),
    }),
    output: projectStorageUpdateResultSchema,
  },

  spawnGovernanceThread: {
    input: z.object({
      projectKey: z.string(),
      title: z.string().min(1).max(160),
      prompt: z.string().min(1),
      providerId: z.string().nullable().optional(),
      model: z.string().nullable().optional(),
      reasoningLevel: z.string().nullable().optional(),
    }),
    output: governanceThreadSpawnResultSchema,
  },

  testExtractorModel: {
    input: z.object({
      projectKey: z.string().optional(),
      providerId: z.string().nullable().optional(),
      model: z.string().nullable().optional(),
      reasoningLevel: z.string().nullable().optional(),
    }),
    output: extractorProbeResultSchema,
  },

  getWorkflowSessionDetail: {
    input: z.object({
      projectKey: z.string(),
      sessionId: z.string().min(1),
    }),
    output: workflowSessionDetailSchema.nullable(),
    experimental_retryable: true,
  },

  readWorkflowArtifact: {
    input: z.object({
      projectKey: z.string(),
      sessionId: z.string().min(1),
      runId: z.string().min(1),
      artifactId: z.string().min(1),
      scope: z.enum(["project", "global", "local"]).optional(),
    }),
    output: workflowArtifactContentSchema,
    experimental_retryable: true,
  },

  translateArtifactText: {
    input: z.object({
      projectKey: z.string(),
      text: z.string().min(1),
      targetLang: z.enum(["zh-CN", "en", "ja"]),
      title: z.string().optional(),
    }),
    output: z.object({
      translatedText: z.string(),
      modelLabel: z.string().nullable(),
    }),
  },

  inspectSkillLearnings: {
    input: z.object({
      projectKey: z.string(),
      validateContracts: z.boolean().default(false),
    }),
    output: z.object({
      skills: z.array(skillHealthSummarySchema),
    }),
    experimental_retryable: true,
  },

  simulateContextGate: {
    input: z.object({
      projectKey: z.string(),
      query: z.string().min(1),
      tier: memoryTierSchema.or(z.enum(["top", "all"])).optional(),
      topic: z.string().optional(),
      expandFuzzy: z.boolean().default(true),
    }),
    output: contextGatePreviewSchema,
    experimental_retryable: true,
  },

  getCodegraphOverview: {
    input: z.object({
      projectKey: z.string(),
      worktreeKey: z.string().optional(),
      hubLimit: z.number().int().min(1).max(30).optional(),
      fileLimit: z.number().int().min(1).max(40).optional(),
      edgeLimit: z.number().int().min(1).max(50).optional(),
    }),
    output: codegraphOverviewSchema,
    experimental_retryable: true,
  },

  cleanCodegraph: {
    input: z.object({
      projectKey: z.string(),
      worktreeKey: z.string().nullable(),
    }),
    output: z.object({
      removedCount: z.number().int().nonnegative(),
    }),
  },

  getThreadContext: {
    input: z.object({
      threadId: z.string(),
      environmentId: z.string().nullable().optional(),
      environmentPath: z.string().nullable().optional(),
      projectId: z.string().nullable().optional(),
    }),
    output: threadContextSnapshotSchema,
    experimental_retryable: true,
  },

  triggerCloseout: {
    input: z.object({
      threadId: z.string(),
      forceModel: z.boolean().default(true),
    }),
    output: z.object({
      capture: captureRecordSchema,
      candidates: z.array(candidateItemSchema),
      autoSettledCount: z.number().int().nonnegative().default(0),
    }),
  },

  updateSettings: {
    input: evolveSettingsSchema.partial(),
    output: evolveSettingsSchema,
  },

  setProjectActivation: {
    input: z.object({
      projectKey: z.string(),
      enabled: z.boolean(),
    }),
    output: evolveSettingsSchema,
  },

  batchSetProjectActivation: {
    input: z.object({
      action: z.enum(["enable_all", "disable_all", "switch_mode"]),
      mode: projectActivationModeSchema.optional(),
    }),
    output: evolveSettingsSchema,
  },

  setupNativeRuntime: {
    input: z.object({
      hostId: z.string().optional(),
    }),
    output: z.object({
      serverOk: z.boolean(),
      hostOk: z.boolean(),
      error: z.string().nullable(),
      diagnostics: runtimeDiagnosticsSchema,
    }),
  },
});

export type EvolveRpcContract = typeof evolveRpcContract;
