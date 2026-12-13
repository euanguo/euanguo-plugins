import { z } from "zod";
import {
  agentBlueprintSchema,
  agentDetailSchema,
  agentExchangeSchema,
  agentSectionSchema,
  agentSummarySchema,
  approvalRequestSchema,
  autonomyLevelSchema,
  autonomyPolicySchema,
  avatarConfigSchema,
  briefingHorizonSchema,
  briefingItemSchema,
  briefingStatusSchema,
  channelDetailSchema,
  channelSummarySchema,
  channelTaskSchema,
  channelTopologyRunSchema,
  chatEntrySchema,
  chatViewModeSchema,
  conciergeSettingsSchema,
  dataSourceKindSchema,
  dataSourceSchema,
  hostSummarySchema,
  humanTaskKindSchema,
  humanTaskSchema,
  humanTaskStatusSchema,
  lessonProposalSchema,
  localeSettingSchema,
  memoryBlockSchema,
  providerCatalogItemSchema,
  routineScheduleKindSchema,
  routineSchema,
  soulRevisionSchema,
  tasksInboxSchema,
  teamPackSchema,
  todaySnapshotSchema,
  usageOverviewSchema,
  workerTaskSchema,
  workspaceOverviewSchema,
} from "../lib/schemas/concierge.ts";
import { defineRpcContract } from "../lib/schemas/rpc-contract.ts";

export const conciergeRpcContract = defineRpcContract({
  getWorkspace: {
    input: z.object({}),
    output: workspaceOverviewSchema,
    experimental_retryable: true,
  },

  getToday: {
    input: z.object({}),
    output: todaySnapshotSchema,
    experimental_retryable: true,
  },

  getAgentDetail: {
    input: z.object({
      agentId: z.string().min(1),
    }),
    output: agentDetailSchema,
    experimental_retryable: true,
  },

  markAgentRead: {
    input: z.object({
      agentId: z.string().min(1),
    }),
    output: z.object({ ok: z.literal(true) }),
  },

  saveSection: {
    input: z.object({
      id: z.string().optional(),
      name: z.string().min(1).max(60),
      sortOrder: z.number().int().optional(),
      collapsed: z.boolean().optional(),
    }),
    output: agentSectionSchema,
  },

  createAgent: {
    input: z.object({
      name: z.string().min(1).max(60),
      roleTitle: z.string().min(1).max(120),
      avatarEmoji: z.string().max(16).optional(),
      avatarColor: z.string().max(32).optional(),
      avatarConfig: avatarConfigSchema.nullable().optional(),
      sectionId: z.string().nullable().optional(),
      hostId: z.string().nullable().optional(),
      autonomyLevel: autonomyLevelSchema.optional(),
      frontDeskProvider: z.string().nullable().optional(),
      frontDeskModel: z.string().nullable().optional(),
      frontDeskReasoning: z.string().nullable().optional(),
      workerProvider: z.string().nullable().optional(),
      workerModel: z.string().nullable().optional(),
      workerReasoning: z.string().nullable().optional(),
      preferredChatMode: chatViewModeSchema.optional(),
      instructions: z.string().min(1).max(16000),
      templateId: z.string().optional(),
      suggestedRoutine: z
        .object({
          title: z.string().min(1).max(100),
          cron: z.string().min(5).max(80),
          prompt: z.string().min(1).max(4000),
        })
        .nullable()
        .optional(),
      starterMemories: z
        .array(
          z.object({
            key: z.string().min(1).max(60),
            title: z.string().min(1).max(80),
            body: z.string().min(1).max(500),
            pinned: z.boolean().optional(),
          }),
        )
        .optional(),
    }),
    output: agentSummarySchema,
  },

  updateAgent: {
    input: z.object({
      agentId: z.string().min(1),
      name: z.string().min(1).max(60).optional(),
      roleTitle: z.string().min(1).max(120).optional(),
      avatarEmoji: z.string().max(16).optional(),
      avatarColor: z.string().max(32).optional(),
      avatarConfig: avatarConfigSchema.nullable().optional(),
      sectionId: z.string().nullable().optional(),
      hostId: z.string().nullable().optional(),
      pinned: z.boolean().optional(),
      archived: z.boolean().optional(),
      paused: z.boolean().optional(),
      autonomyLevel: autonomyLevelSchema.optional(),
      frontDeskProvider: z.string().nullable().optional(),
      frontDeskModel: z.string().nullable().optional(),
      frontDeskReasoning: z.string().nullable().optional(),
      workerProvider: z.string().nullable().optional(),
      workerModel: z.string().nullable().optional(),
      workerReasoning: z.string().nullable().optional(),
      preferredChatMode: chatViewModeSchema.optional(),
    }),
    output: agentSummarySchema,
  },

  deleteAgent: {
    input: z.object({
      agentId: z.string().min(1),
    }),
    output: z.object({ ok: z.literal(true) }),
  },

  sendChatMessage: {
    input: z.object({
      agentId: z.string().min(1),
      text: z.string().min(1).max(20000),
      providerId: z.string().nullable().optional(),
      model: z.string().nullable().optional(),
      reasoning: z.string().nullable().optional(),
    }),
    output: z.object({
      entry: chatEntrySchema,
      rootThreadId: z.string().nullable(),
      dispatchNote: z.string().nullable(),
    }),
  },

  switchChatMode: {
    input: z.object({
      agentId: z.string().min(1),
      mode: chatViewModeSchema,
    }),
    output: agentSummarySchema,
  },

  saveSoulRevision: {
    input: z.object({
      agentId: z.string().min(1),
      title: z.string().min(1).max(80),
      instructions: z.string().min(1).max(16000),
      sourceKind: z.enum(["template", "interview", "manual", "rollback"]).default("manual"),
      diffNote: z.string().max(200).nullable().optional(),
    }),
    output: soulRevisionSchema,
  },

  rollbackSoulRevision: {
    input: z.object({
      agentId: z.string().min(1),
      revisionId: z.string().min(1),
    }),
    output: soulRevisionSchema,
  },

  saveMemoryBlock: {
    input: z.object({
      agentId: z.string().min(1),
      key: z.string().max(60).optional(),
      title: z.string().min(1).max(80),
      body: z.string().min(1).max(500),
      pinned: z.boolean().optional(),
      active: z.boolean().optional(),
      source: z.enum(["user", "assistant", "interview"]).optional(),
    }),
    output: memoryBlockSchema,
  },

  deleteMemoryBlock: {
    input: z.object({
      agentId: z.string().min(1),
      memoryId: z.string().min(1),
    }),
    output: z.object({ ok: z.literal(true) }),
  },

  decideApproval: {
    input: z.object({
      approvalId: z.string().min(1),
      expectedRevision: z.number().int().nonnegative(),
      choice: z.enum(["approved", "denied"]),
      note: z.string().max(1000).nullable().optional(),
    }),
    output: approvalRequestSchema,
  },

  createHumanTask: {
    input: z.object({
      agentId: z.string().nullable().optional(),
      kind: humanTaskKindSchema,
      blocking: z.boolean().optional(),
      title: z.string().min(1).max(160),
      stepsMarkdown: z.string().max(4000).optional(),
      actionUrl: z.string().max(500).nullable().optional(),
      expectedEnvVars: z.array(z.string()).optional(),
      agentCapabilityHint: z.string().max(300).nullable().optional(),
    }),
    output: humanTaskSchema,
  },

  resolveHumanTask: {
    input: z.object({
      taskId: z.string().min(1),
      expectedRevision: z.number().int().nonnegative(),
      status: humanTaskStatusSchema,
      snoozedUntil: z.number().int().nullable().optional(),
      resolutionNote: z.string().max(1000).nullable().optional(),
    }),
    output: humanTaskSchema,
  },

  listBriefings: {
    input: z.object({
      horizon: briefingHorizonSchema.optional(),
    }),
    output: z.object({
      items: z.array(briefingItemSchema),
      sources: z.array(dataSourceSchema),
    }),
    experimental_retryable: true,
  },

  updateBriefingStatus: {
    input: z.object({
      itemId: z.string().min(1),
      status: briefingStatusSchema,
      snoozedUntil: z.number().int().nullable().optional(),
    }),
    output: z.object({ ok: z.literal(true) }),
  },

  saveDataSource: {
    input: z.object({
      id: z.string().optional(),
      name: z.string().min(1).max(80),
      kind: dataSourceKindSchema,
      target: z.string().min(1).max(500),
      agentId: z.string().nullable().optional(),
      pollMinutes: z.number().int().min(5).max(1440).optional(),
      enabled: z.boolean().optional(),
      readOnly: z.boolean().optional(),
    }),
    output: dataSourceSchema,
  },

  deleteDataSource: {
    input: z.object({
      sourceId: z.string().min(1),
    }),
    output: z.object({ ok: z.literal(true) }),
  },

  listRoutines: {
    input: z.object({
      agentId: z.string().optional(),
    }),
    output: z.object({
      routines: z.array(routineSchema),
    }),
    experimental_retryable: true,
  },

  saveRoutine: {
    input: z.object({
      id: z.string().optional(),
      agentId: z.string().min(1),
      title: z.string().min(1).max(100),
      cron: z.string().min(1).max(80),
      scheduleKind: routineScheduleKindSchema.optional(),
      runOnceAt: z.number().int().nullable().optional(),
      quietWhenOk: z.boolean().optional(),
      prompt: z.string().min(1).max(4000),
      enabled: z.boolean().optional(),
    }),
    output: routineSchema,
  },

  toggleRoutine: {
    input: z.object({
      routineId: z.string().min(1),
      enabled: z.boolean(),
    }),
    output: routineSchema,
  },

  listHosts: {
    input: z.object({}),
    output: z.object({
      hosts: z.array(hostSummarySchema),
    }),
    experimental_retryable: true,
  },

  switchAgentHost: {
    input: z.object({
      agentId: z.string().min(1),
      hostId: z.string().nullable(),
      carrySummary: z.boolean().optional(),
    }),
    output: z.object({
      agent: agentSummarySchema,
      rolledThreadId: z.string().nullable(),
      carrySummarySaved: z.boolean(),
    }),
  },

  listProvidersCatalog: {
    input: z.object({
      hostId: z.string().nullable().optional(),
    }),
    output: z.object({
      providers: z.array(providerCatalogItemSchema),
    }),
    experimental_retryable: true,
  },

  updateSettings: {
    input: z.object({
      locale: localeSettingSchema.optional(),
      defaultHostId: z.string().nullable().optional(),
      defaultFrontDeskProvider: z.string().nullable().optional(),
      defaultFrontDeskModel: z.string().nullable().optional(),
      defaultFrontDeskReasoning: z.string().nullable().optional(),
      defaultWorkerProvider: z.string().nullable().optional(),
      defaultWorkerModel: z.string().nullable().optional(),
      defaultWorkerReasoning: z.string().nullable().optional(),
      respectQuietHours: z.boolean().optional(),
      quietStartMinute: z.number().int().min(0).max(1439).optional(),
      quietEndMinute: z.number().int().min(0).max(1439).optional(),
      dailyAutonomyBudget: z.number().int().min(1).max(500).optional(),
      costGuardedProviders: z.array(z.string()).optional(),
      resetAtTokens: z.number().int().min(16_000).max(512_000).optional(),
      ownerName: z.string().max(80).optional(),
    }),
    output: conciergeSettingsSchema,
  },

  setEmergencyPause: {
    input: z.object({
      paused: z.boolean(),
    }),
    output: conciergeSettingsSchema,
  },

  startWorkerTask: {
    input: z.object({
      agentId: z.string().min(1),
      title: z.string().min(1).max(120),
      prompt: z.string().min(1).max(20000),
      kind: z
        .enum(["general", "code", "research", "writing", "judge", "routine"])
        .optional(),
      providerId: z.string().nullable().optional(),
      model: z.string().nullable().optional(),
      reasoning: z.string().nullable().optional(),
      cwd: z.string().nullable().optional(),
    }),
    output: workerTaskSchema,
  },

  tellWorkerTask: {
    input: z.object({
      taskId: z.string().min(1),
      message: z.string().min(1).max(20000),
    }),
    output: workerTaskSchema,
  },

  stopWorkerTask: {
    input: z.object({
      taskId: z.string().min(1),
    }),
    output: workerTaskSchema,
  },

  readWorkerTask: {
    input: z.object({
      taskId: z.string().min(1),
    }),
    output: z.object({
      task: workerTaskSchema,
      outputExcerpt: z.string().nullable(),
    }),
    experimental_retryable: true,
  },

  askPeerAgent: {
    input: z.object({
      fromAgentId: z.string().min(1),
      toAgent: z.string().min(1),
      question: z.string().min(1).max(10000),
    }),
    output: agentExchangeSchema,
  },

  rollAgentContext: {
    input: z.object({
      agentId: z.string().min(1),
    }),
    output: z.object({
      ok: z.literal(true),
      previousThreadId: z.string().nullable(),
    }),
  },

  runSoulInterview: {
    input: z.object({
      agentId: z.string().min(1),
      answers: z.object({
        roleFocus: z.string().min(1).max(1000),
        communicationStyle: z.enum(["concise", "structured", "warm", "analytical"]),
        boundaries: z.string().max(1000).default(""),
        cadence: z.string().max(500).default(""),
        extraPreferences: z.string().max(500).optional(),
      }),
      applyImmediately: z.boolean().optional(),
    }),
    output: z.object({
      title: z.string(),
      instructions: z.string(),
      suggestedMemories: z.array(
        z.object({
          key: z.string(),
          title: z.string(),
          body: z.string(),
          pinned: z.boolean(),
        }),
      ),
      revision: soulRevisionSchema.nullable(),
    }),
  },

  saveAutonomyPolicy: {
    input: z.object({
      agentId: z.string().min(1),
      alwaysAllow: z.array(z.string()).optional(),
      denyUnlessAsked: z.array(z.string()).optional(),
      alwaysDeny: z.array(z.string()).optional(),
      dailyBudgetOverride: z.number().int().positive().nullable().optional(),
    }),
    output: autonomyPolicySchema,
  },

  runRoutineNow: {
    input: z.object({
      routineId: z.string().min(1),
    }),
    output: z.object({
      executed: z.boolean(),
      reason: z.string().nullable(),
      routine: routineSchema,
    }),
  },

  deleteRoutine: {
    input: z.object({
      routineId: z.string().min(1),
    }),
    output: z.object({ ok: z.literal(true) }),
  },

  runSourcePreflight: {
    input: z.object({
      sourceId: z.string().min(1),
    }),
    output: dataSourceSchema,
  },

  syncDataSource: {
    input: z.object({
      sourceId: z.string().min(1),
    }),
    output: z.object({
      source: dataSourceSchema,
      syncedCount: z.number().int().nonnegative(),
      auditNote: z.string().nullable(),
    }),
  },

  syncAllDataSources: {
    input: z.object({}),
    output: z.object({
      syncedSources: z.number().int().nonnegative(),
      syncedItems: z.number().int().nonnegative(),
    }),
  },

  delegateBriefing: {
    input: z.object({
      itemId: z.string().min(1),
      agentId: z.string().min(1),
    }),
    output: z.object({ ok: z.literal(true) }),
  },

  previewQuickHire: {
    input: z.object({
      prompt: z.string().min(1).max(2000),
    }),
    output: agentBlueprintSchema,
  },

  listTeamPacks: {
    input: z.object({}),
    output: z.object({
      packs: z.array(teamPackSchema),
    }),
    experimental_retryable: true,
  },

  hireTeamPack: {
    input: z.object({
      packId: z.string().min(1),
      createChannel: z.boolean().optional(),
      sectionId: z.string().nullable().optional(),
    }),
    output: z.object({
      agents: z.array(agentSummarySchema),
      channel: channelSummarySchema.nullable(),
    }),
  },

  getTasksInbox: {
    input: z.object({}),
    output: tasksInboxSchema,
    experimental_retryable: true,
  },

  getUsageOverview: {
    input: z.object({
      days: z.number().int().min(1).max(90).optional(),
    }),
    output: usageOverviewSchema,
    experimental_retryable: true,
  },

  listChannels: {
    input: z.object({
      includeArchived: z.boolean().optional(),
    }),
    output: z.object({
      channels: z.array(channelSummarySchema),
    }),
    experimental_retryable: true,
  },

  createChannel: {
    input: z.object({
      name: z.string().min(1).max(60),
      topic: z.string().max(300).optional(),
      leadAgentId: z.string().nullable().optional(),
      memberAgentIds: z.array(z.string().min(1)).min(1).max(12),
    }),
    output: channelSummarySchema,
  },

  getChannelDetail: {
    input: z.object({
      channelId: z.string().min(1),
    }),
    output: channelDetailSchema,
    experimental_retryable: true,
  },

  sendChannelMessage: {
    input: z.object({
      channelId: z.string().min(1),
      text: z.string().min(1).max(20000),
    }),
    output: channelDetailSchema,
  },

  assignChannelTask: {
    input: z.object({
      channelId: z.string().min(1),
      assigneeAgentId: z.string().min(1),
      title: z.string().min(1).max(140),
      prompt: z.string().min(1).max(20000),
    }),
    output: channelTaskSchema,
  },

  updateChannelTaskStatus: {
    input: z.object({
      taskId: z.string().min(1),
      action: z.enum(["continue", "reassign", "cancel", "done"]),
      newAssigneeAgentId: z.string().nullable().optional(),
      note: z.string().max(2000).nullable().optional(),
    }),
    output: channelTaskSchema,
  },

  archiveChannel: {
    input: z.object({
      channelId: z.string().min(1),
    }),
    output: z.object({ ok: z.literal(true) }),
  },

  listLessonProposals: {
    input: z.object({
      agentId: z.string().optional(),
      status: z.enum(["pending", "all"]).optional(),
    }),
    output: z.object({
      proposals: z.array(lessonProposalSchema),
    }),
    experimental_retryable: true,
  },

  createLessonProposal: {
    input: z.object({
      agentId: z.string().min(1),
      targetKind: z.enum(["soul_append", "memory_block"]),
      title: z.string().min(1).max(120),
      rationale: z.string().min(1).max(600),
      proposedContent: z.string().min(1).max(2000),
    }),
    output: lessonProposalSchema,
  },

  acceptLessonProposal: {
    input: z.object({
      proposalId: z.string().min(1),
    }),
    output: lessonProposalSchema,
  },

  dismissLessonProposal: {
    input: z.object({
      proposalId: z.string().min(1),
    }),
    output: lessonProposalSchema,
  },

  triggerMemoryReview: {
    input: z.object({
      agentId: z.string().min(1),
    }),
    output: z.object({
      createdCount: z.number().int().nonnegative(),
      proposals: z.array(lessonProposalSchema),
    }),
  },

  startChannelTopologyRun: {
    input: z.object({
      channelId: z.string().min(1),
      topology: z.enum(["sequential", "review", "debate"]),
      prompt: z.string().min(1).max(4000),
    }),
    output: channelTopologyRunSchema,
  },

  cancelChannelTopologyRun: {
    input: z.object({
      runId: z.string().min(1),
    }),
    output: channelTopologyRunSchema,
  },

  forwardMessageToChannel: {
    input: z.object({
      channelId: z.string().min(1),
      fromAgentId: z.string().nullable().optional(),
      quoteText: z.string().min(1).max(16000),
      note: z.string().max(1000).nullable().optional(),
    }),
    output: channelDetailSchema,
  },
});

export type ConciergeRpcContract = typeof conciergeRpcContract;
