import { z } from "zod";
import {
  candidateItemSchema,
  captureRecordSchema,
  codeNeighborSchema,
  codeSymbolHitSchema,
  evolveSettingsSchema,
  memoryItemSchema,
  projectActivationModeSchema,
  projectSummarySchema,
  ruleOverlaySchema,
  runtimeDiagnosticsSchema,
  skillItemSchema,
  threadContextSnapshotSchema,
  wikiPageDetailSchema,
  wikiPageSummarySchema,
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
      pendingCandidates: z.array(candidateItemSchema),
      resolvedCandidates: z.array(candidateItemSchema),
      wikiPages: z.array(wikiPageSummarySchema),
      overlays: z.array(ruleOverlaySchema),
      skills: z.array(skillItemSchema),
      sessions: z.array(workflowSessionSchema),
      captures: z.array(captureRecordSchema),
    }),
    experimental_retryable: true,
  },

  searchMemory: {
    input: z.object({
      projectKey: z.string(),
      query: z.string(),
      limit: z.number().int().min(1).max(100).optional(),
      type: z.string().optional(),
    }),
    output: z.object({
      strategy: z.string(),
      results: z.array(memoryItemSchema),
    }),
    experimental_retryable: true,
  },

  addMemory: {
    input: z.object({
      projectKey: z.string(),
      content: z.string().min(1),
      type: z.string().default("fact"),
      priority: z.number().int().min(1).max(10).default(7),
      scene: z.string().default("manual"),
      session: z.string().optional(),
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
    }),
    output: z.object({
      symbol: codeSymbolHitSchema.extend({ content: z.string() }),
      neighbors: z.array(codeNeighborSchema),
    }),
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
