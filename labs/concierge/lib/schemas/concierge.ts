import { z } from "zod";

export const localeSettingSchema = z.enum(["auto", "zh", "en"]);
export type LocaleSetting = z.infer<typeof localeSettingSchema>;

export const resolvedLocaleSchema = z.enum(["zh", "en"]);
export type ResolvedLocale = z.infer<typeof resolvedLocaleSchema>;

export const autonomyLevelSchema = z.enum(["L0", "L1", "L2", "L3"]);
export type AutonomyLevel = z.infer<typeof autonomyLevelSchema>;

export const permissionModeSchema = z.enum(["accept-edits", "auto", "full"]);
export type PermissionMode = z.infer<typeof permissionModeSchema>;

export const chatViewModeSchema = z.enum(["im", "native"]);
export type ChatViewMode = z.infer<typeof chatViewModeSchema>;

export const agentActivitySchema = z.enum([
  "idle",
  "working",
  "waiting",
  "error",
  "paused",
]);
export type AgentActivity = z.infer<typeof agentActivitySchema>;

export const humanTaskKindSchema = z.enum([
  "access",
  "setup",
  "payment",
  "review",
  "communicate",
  "physical",
]);
export type HumanTaskKind = z.infer<typeof humanTaskKindSchema>;

export const humanTaskStatusSchema = z.enum([
  "pending",
  "snoozed",
  "delegated_to_agent",
  "done",
  "returned",
]);
export type HumanTaskStatus = z.infer<typeof humanTaskStatusSchema>;

export const briefingHorizonSchema = z.enum([
  "now",
  "next",
  "later",
  "nice_to_know",
]);
export type BriefingHorizon = z.infer<typeof briefingHorizonSchema>;

export const briefingStatusSchema = z.enum([
  "open",
  "snoozed",
  "done",
  "dismissed",
]);
export type BriefingStatus = z.infer<typeof briefingStatusSchema>;

export const dataSourceKindSchema = z.enum([
  "rss",
  "calendar",
  "email",
  "notion",
  "local_vault",
  "mcp_cli",
]);
export type DataSourceKind = z.infer<typeof dataSourceKindSchema>;

export const preflightStatusSchema = z.enum([
  "untested",
  "passed",
  "failed",
]);
export type PreflightStatus = z.infer<typeof preflightStatusSchema>;

export const approvalStatusSchema = z.enum([
  "pending",
  "approved",
  "denied",
  "expired",
]);
export type ApprovalStatus = z.infer<typeof approvalStatusSchema>;

export const agentSectionSchema = z.object({
  id: z.string(),
  name: z.string(),
  sortOrder: z.number().int(),
  collapsed: z.boolean(),
});
export type AgentSectionDto = z.infer<typeof agentSectionSchema>;

export const avatarBotMaterialSchema = z.enum(["flat", "glass", "fluffy"]);
export type AvatarBotMaterial = z.infer<typeof avatarBotMaterialSchema>;

export const avatarDicebearStyleSchema = z.enum([
  "notionists",
  "lorelei",
  "open-peeps",
]);
export type AvatarDicebearStyle = z.infer<typeof avatarDicebearStyleSchema>;

export const avatarConfigSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("bot"),
    shape: z.string().min(1).max(32),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    material: avatarBotMaterialSchema,
  }),
  z.object({
    kind: z.literal("dicebear"),
    style: avatarDicebearStyleSchema,
    seed: z.string().min(1).max(80),
    bg: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable(),
  }),
  z.object({
    kind: z.literal("upload"),
    dataUrl: z.string().min(1).max(360_000),
  }),
  z.object({
    kind: z.literal("emoji"),
    emoji: z.string().min(1).max(16),
    color: z.string().min(1).max(32),
  }),
]);
export type AvatarConfigDto = z.infer<typeof avatarConfigSchema>;

export const hostSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  status: z.string(),
  phase: z.string(),
  routeLabel: z.string(),
  isLocal: z.boolean(),
  icon: z.string().optional(),
});
export type HostSummaryDto = z.infer<typeof hostSummarySchema>;

export const agentSummarySchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  roleTitle: z.string(),
  avatarColor: z.string(),
  avatarEmoji: z.string(),
  avatarConfig: avatarConfigSchema.nullable(),
  sectionId: z.string().nullable(),
  hostId: z.string().nullable(),
  hostName: z.string().nullable(),
  hostOnline: z.boolean().nullable(),
  pinned: z.boolean(),
  archived: z.boolean(),
  paused: z.boolean(),
  autonomyLevel: autonomyLevelSchema,
  frontDeskProvider: z.string().nullable(),
  frontDeskModel: z.string().nullable(),
  frontDeskReasoning: z.string().nullable(),
  workerProvider: z.string().nullable(),
  workerModel: z.string().nullable(),
  workerReasoning: z.string().nullable(),
  rootThreadId: z.string().nullable(),
  preferredChatMode: chatViewModeSchema,
  activity: agentActivitySchema,
  unreadCount: z.number().int().nonnegative(),
  pendingApprovals: z.number().int().nonnegative(),
  pendingHumanTasks: z.number().int().nonnegative(),
  activeWorkers: z.number().int().nonnegative(),
  lastMessagePreview: z.string().nullable(),
  lastActivityAt: z.number().int(),
  revision: z.number().int().nonnegative(),
});
export type AgentSummaryDto = z.infer<typeof agentSummarySchema>;

export const soulRevisionSchema = z.object({
  id: z.string(),
  agentId: z.string(),
  version: z.number().int().positive(),
  title: z.string(),
  instructions: z.string(),
  sourceKind: z.enum(["template", "interview", "manual", "rollback", "lesson"]),
  diffNote: z.string().nullable(),
  isActive: z.boolean(),
  createdAt: z.number().int(),
});
export type SoulRevisionDto = z.infer<typeof soulRevisionSchema>;

export const memoryBlockSchema = z.object({
  id: z.string(),
  agentId: z.string(),
  key: z.string(),
  title: z.string(),
  body: z.string(),
  pinned: z.boolean(),
  active: z.boolean(),
  localOnly: z.boolean(),
  source: z.enum(["user", "assistant", "interview", "lesson"]),
  revision: z.number().int().nonnegative(),
  updatedAt: z.number().int(),
});
export type MemoryBlockDto = z.infer<typeof memoryBlockSchema>;

export const chatEntryKindSchema = z.enum([
  "user",
  "assistant",
  "worker_result",
  "approval_card",
  "human_task_card",
  "exchange_stack",
  "briefing_card",
  "system_notice",
]);
export type ChatEntryKind = z.infer<typeof chatEntryKindSchema>;

export const chatEntrySchema = z.object({
  id: z.string(),
  agentId: z.string(),
  seq: z.number().int().positive(),
  kind: chatEntryKindSchema,
  senderLabel: z.string(),
  body: z.string(),
  payloadJson: z.string().nullable(),
  linkedThreadId: z.string().nullable(),
  starred: z.boolean(),
  createdAt: z.number().int(),
});
export type ChatEntryDto = z.infer<typeof chatEntrySchema>;

export const workerTaskSchema = z.object({
  id: z.string(),
  agentId: z.string(),
  title: z.string(),
  kind: z.string(),
  prompt: z.string(),
  status: z.enum(["queued", "running", "waiting", "done", "failed", "stopped"]),
  providerId: z.string().nullable(),
  model: z.string().nullable(),
  reasoning: z.string().nullable(),
  permissionMode: permissionModeSchema.nullable(),
  cwd: z.string().nullable(),
  threadId: z.string().nullable(),
  summary: z.string().nullable(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
});
export type WorkerTaskDto = z.infer<typeof workerTaskSchema>;

export const agentExchangeSchema = z.object({
  id: z.string(),
  fromAgentId: z.string(),
  fromAgentName: z.string(),
  toAgentId: z.string(),
  toAgentName: z.string(),
  question: z.string(),
  answer: z.string().nullable(),
  depth: z.number().int().positive(),
  tainted: z.boolean(),
  status: z.enum(["open", "answered", "escalated", "expired"]),
  threadId: z.string().nullable(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
});
export type AgentExchangeDto = z.infer<typeof agentExchangeSchema>;

export const approvalRequestSchema = z.object({
  id: z.string(),
  agentId: z.string(),
  agentName: z.string(),
  taskId: z.string().nullable(),
  threadId: z.string().nullable(),
  interactionId: z.string().nullable(),
  autonomyLevel: autonomyLevelSchema,
  title: z.string(),
  actionSummary: z.string(),
  riskSummary: z.string(),
  reviewerVerdict: z.string().nullable(),
  status: approvalStatusSchema,
  decisionNote: z.string().nullable(),
  expiresAt: z.number().int(),
  createdAt: z.number().int(),
  decidedAt: z.number().int().nullable(),
  revision: z.number().int().nonnegative(),
});
export type ApprovalRequestDto = z.infer<typeof approvalRequestSchema>;

export const autonomyPolicySchema = z.object({
  agentId: z.string(),
  alwaysAllow: z.array(z.string()),
  denyUnlessAsked: z.array(z.string()),
  alwaysDeny: z.array(z.string()),
  dailyBudgetOverride: z.number().int().positive().nullable(),
  updatedAt: z.number().int(),
});
export type AutonomyPolicyDto = z.infer<typeof autonomyPolicySchema>;

export const decisionLogSchema = z.object({
  id: z.string(),
  agentId: z.string(),
  agentName: z.string(),
  approvalId: z.string().nullable(),
  autonomyLevel: autonomyLevelSchema,
  outcome: z.enum(["allowed", "approved", "denied", "expired", "blocked"]),
  title: z.string(),
  reason: z.string(),
  createdAt: z.number().int(),
});
export type DecisionLogDto = z.infer<typeof decisionLogSchema>;

export const humanTaskSchema = z.object({
  id: z.string(),
  agentId: z.string().nullable(),
  agentName: z.string().nullable(),
  threadId: z.string().nullable(),
  workerTaskId: z.string().nullable(),
  kind: humanTaskKindSchema,
  blocking: z.boolean(),
  title: z.string(),
  stepsMarkdown: z.string(),
  actionUrl: z.string().nullable(),
  expectedEnvVars: z.array(z.string()),
  agentCapabilityHint: z.string().nullable(),
  status: humanTaskStatusSchema,
  snoozedUntil: z.number().int().nullable(),
  resolutionNote: z.string().nullable(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
  revision: z.number().int().nonnegative(),
});
export type HumanTaskDto = z.infer<typeof humanTaskSchema>;

export const routineScheduleKindSchema = z.enum(["cron", "once"]);
export type RoutineScheduleKind = z.infer<typeof routineScheduleKindSchema>;

export const routineSchema = z.object({
  id: z.string(),
  agentId: z.string(),
  agentName: z.string(),
  title: z.string(),
  cron: z.string(),
  timezone: z.string(),
  scheduleKind: routineScheduleKindSchema,
  runOnceAt: z.number().int().nullable(),
  quietWhenOk: z.boolean(),
  prompt: z.string(),
  enabled: z.boolean(),
  lastStatus: z.enum(["idle", "running", "ok", "quiet", "failed"]),
  lastRunAt: z.number().int().nullable(),
  nextRunAt: z.number().int().nullable(),
  consecutiveFailures: z.number().int().nonnegative(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
});
export type RoutineDto = z.infer<typeof routineSchema>;

export const dataSourceSchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: dataSourceKindSchema,
  target: z.string(),
  agentId: z.string().nullable(),
  pollMinutes: z.number().int().min(5).max(1440),
  enabled: z.boolean(),
  readOnly: z.boolean(),
  preflightStatus: preflightStatusSchema,
  preflightMessage: z.string().nullable(),
  lastSyncAt: z.number().int().nullable(),
  lastError: z.string().nullable(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
});
export type DataSourceDto = z.infer<typeof dataSourceSchema>;

export const briefingActionSchema = z.object({
  label: z.string(),
  kind: z.enum(["delegate_agent", "open_url", "copy_draft", "mark_done"]),
  payload: z.string(),
});
export type BriefingActionDto = z.infer<typeof briefingActionSchema>;

export const briefingItemSchema = z.object({
  id: z.string(),
  sourceId: z.string().nullable(),
  sourceKind: dataSourceKindSchema.or(z.literal("system")),
  agentId: z.string().nullable(),
  horizon: briefingHorizonSchema,
  status: briefingStatusSchema,
  dedupeKey: z.string(),
  title: z.string(),
  summary: z.string(),
  sourceUrl: z.string().nullable(),
  draftReply: z.string().nullable(),
  actions: z.array(briefingActionSchema),
  snoozedUntil: z.number().int().nullable(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
});
export type BriefingItemDto = z.infer<typeof briefingItemSchema>;

export const conciergeSettingsSchema = z.object({
  locale: localeSettingSchema,
  defaultHostId: z.string().nullable(),
  defaultFrontDeskProvider: z.string().nullable(),
  defaultFrontDeskModel: z.string().nullable(),
  defaultFrontDeskReasoning: z.string().nullable(),
  defaultWorkerProvider: z.string().nullable(),
  defaultWorkerModel: z.string().nullable(),
  defaultWorkerReasoning: z.string().nullable(),
  respectQuietHours: z.boolean(),
  quietStartMinute: z.number().int().min(0).max(1439),
  quietEndMinute: z.number().int().min(0).max(1439),
  timezone: z.string(),
  dailyAutonomyBudget: z.number().int().min(1).max(500),
  globalPaused: z.boolean(),
  costGuardedProviders: z.array(z.string()),
  fallbackChain: z.array(
    z.object({
      providerId: z.string(),
      model: z.string(),
      reasoning: z.string().nullable(),
    }),
  ),
  resetAtTokens: z.number().int().min(16_000).max(512_000),
  ownerName: z.string(),
});
export type ConciergeSettingsDto = z.infer<typeof conciergeSettingsSchema>;

export const providerModelOptionSchema = z.object({
  id: z.string(),
  model: z.string(),
  displayName: z.string(),
  description: z.string(),
  isDefault: z.boolean(),
  defaultReasoningEffort: z.string(),
});
export type ProviderModelOptionDto = z.infer<typeof providerModelOptionSchema>;

export const providerCatalogItemSchema = z.object({
  id: z.string(),
  displayName: z.string(),
  available: z.boolean(),
  permissionModes: z.array(permissionModeSchema),
  reasoningLevels: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
    }),
  ),
  models: z.array(providerModelOptionSchema),
  modelLoadError: z.string().nullable(),
});
export type ProviderCatalogItemDto = z.infer<typeof providerCatalogItemSchema>;

export const agentBlueprintSchema = z.object({
  name: z.string(),
  roleTitle: z.string(),
  autonomyLevel: autonomyLevelSchema,
  avatarConfig: avatarConfigSchema,
  instructions: z.string(),
  starterMemories: z.array(
    z.object({
      key: z.string(),
      title: z.string(),
      body: z.string(),
      pinned: z.boolean(),
    }),
  ),
  suggestedRoutine: z
    .object({
      title: z.string(),
      cron: z.string(),
      prompt: z.string(),
    })
    .nullable(),
});
export type AgentBlueprintDto = z.infer<typeof agentBlueprintSchema>;

export const teamPackMemberSchema = z.object({
  name: z.string(),
  roleTitle: z.string(),
  autonomyLevel: autonomyLevelSchema,
  avatarConfig: avatarConfigSchema,
});
export type TeamPackMemberDto = z.infer<typeof teamPackMemberSchema>;

export const teamPackSchema = z.object({
  id: z.string(),
  name: z.string(),
  tagline: z.string(),
  channelName: z.string(),
  channelTopic: z.string(),
  members: z.array(teamPackMemberSchema),
});
export type TeamPackDto = z.infer<typeof teamPackSchema>;

export const channelMemberSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  roleTitle: z.string(),
  avatarConfig: avatarConfigSchema.nullable(),
  avatarColor: z.string(),
  avatarEmoji: z.string(),
  activity: agentActivitySchema,
  role: z.enum(["lead", "member"]),
});
export type ChannelMemberSummaryDto = z.infer<typeof channelMemberSummarySchema>;

export const channelTaskStatusSchema = z.enum([
  "todo",
  "running",
  "needs_you",
  "done",
  "cancelled",
]);
export type ChannelTaskStatus = z.infer<typeof channelTaskStatusSchema>;

export const channelTaskSchema = z.object({
  id: z.string(),
  channelId: z.string(),
  assigneeAgentId: z.string().nullable(),
  assigneeAgentName: z.string().nullable(),
  assigneeAvatarConfig: avatarConfigSchema.nullable(),
  createdByAgentId: z.string().nullable(),
  title: z.string(),
  prompt: z.string(),
  status: channelTaskStatusSchema,
  summary: z.string().nullable(),
  projectionThreadId: z.string().nullable(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
});
export type ChannelTaskDto = z.infer<typeof channelTaskSchema>;

export const channelMessageSchema = z.object({
  id: z.string(),
  channelId: z.string(),
  seq: z.number().int().positive(),
  senderKind: z.enum(["user", "agent", "system", "task_card"]),
  senderAgentId: z.string().nullable(),
  senderLabel: z.string(),
  senderAvatarConfig: avatarConfigSchema.nullable(),
  body: z.string(),
  taskId: z.string().nullable(),
  createdAt: z.number().int(),
});
export type ChannelMessageDto = z.infer<typeof channelMessageSchema>;

export const channelTopologySchema = z.enum([
  "free",
  "sequential",
  "review",
  "debate",
]);
export type ChannelTopology = z.infer<typeof channelTopologySchema>;

export const channelTopologyStepSchema = z.object({
  agentId: z.string(),
  agentName: z.string(),
  roleLabel: z.string(),
  status: z.enum(["pending", "running", "done", "failed", "cancelled"]),
  summary: z.string().nullable(),
});
export type ChannelTopologyStepDto = z.infer<typeof channelTopologyStepSchema>;

export const channelTopologyRunSchema = z.object({
  id: z.string(),
  channelId: z.string(),
  topology: z.enum(["sequential", "review", "debate"]),
  topic: z.string(),
  steps: z.array(channelTopologyStepSchema),
  currentStepIndex: z.number().int().nonnegative(),
  status: z.enum(["running", "done", "failed", "cancelled"]),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
});
export type ChannelTopologyRunDto = z.infer<typeof channelTopologyRunSchema>;

export const channelSummarySchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  topic: z.string(),
  leadAgentId: z.string().nullable(),
  leadAgentName: z.string().nullable(),
  coverSeed: z.string(),
  defaultTopology: channelTopologySchema,
  archived: z.boolean(),
  memberCount: z.number().int().nonnegative(),
  openTasksCount: z.number().int().nonnegative(),
  members: z.array(channelMemberSummarySchema),
  lastMessagePreview: z.string().nullable(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
});
export type ChannelSummaryDto = z.infer<typeof channelSummarySchema>;

export const channelDetailSchema = z.object({
  channel: channelSummarySchema,
  messages: z.array(channelMessageSchema),
  tasks: z.array(channelTaskSchema),
  activeTopologyRun: channelTopologyRunSchema.nullable(),
});
export type ChannelDetailDto = z.infer<typeof channelDetailSchema>;

export const lessonProposalSchema = z.object({
  id: z.string(),
  agentId: z.string(),
  agentName: z.string(),
  sourceKind: z.enum([
    "approval_denial",
    "approval_note",
    "manual_feedback",
    "worker_review",
    "memory_review",
  ]),
  sourceRefId: z.string().nullable(),
  targetKind: z.enum(["soul_append", "memory_block"]),
  title: z.string(),
  rationale: z.string(),
  proposedContent: z.string(),
  status: z.enum(["pending", "accepted", "dismissed"]),
  createdAt: z.number().int(),
  decidedAt: z.number().int().nullable(),
});
export type LessonProposalDto = z.infer<typeof lessonProposalSchema>;

export const tasksInboxSchema = z.object({
  approvals: z.array(approvalRequestSchema),
  humanTasks: z.array(humanTaskSchema),
  workerTasks: z.array(
    workerTaskSchema.extend({
      agentName: z.string(),
      agentAvatarConfig: avatarConfigSchema.nullable(),
    }),
  ),
  channelTasks: z.array(
    channelTaskSchema.extend({
      channelName: z.string(),
    }),
  ),
  lessonProposals: z.array(lessonProposalSchema),
  counts: z.object({
    needsYou: z.number().int().nonnegative(),
    inProgress: z.number().int().nonnegative(),
    todo: z.number().int().nonnegative(),
    completed: z.number().int().nonnegative(),
  }),
});
export type TasksInboxDto = z.infer<typeof tasksInboxSchema>;

export const usageOverviewSchema = z.object({
  days: z.number().int(),
  totals: z.object({
    tokens: z.number().int().nonnegative(),
    turns: z.number().int().nonnegative(),
    costUsdCents: z.number().nonnegative(),
  }),
  dailySeries: z.array(
    z.object({
      day: z.string(),
      tokens: z.number().int().nonnegative(),
      turns: z.number().int().nonnegative(),
    }),
  ),
  byAgent: z.array(
    z.object({
      agentId: z.string(),
      agentName: z.string(),
      avatarConfig: avatarConfigSchema.nullable(),
      avatarColor: z.string(),
      avatarEmoji: z.string(),
      tokens: z.number().int().nonnegative(),
      turns: z.number().int().nonnegative(),
      runsToday: z.number().int().nonnegative(),
      dailyBudget: z.number().int().nonnegative(),
    }),
  ),
  byProviderModel: z.array(
    z.object({
      providerId: z.string(),
      model: z.string(),
      tokens: z.number().int().nonnegative(),
      turns: z.number().int().nonnegative(),
    }),
  ),
  autonomyBudget: z.object({
    usedToday: z.number().int().nonnegative(),
    dailyLimit: z.number().int().nonnegative(),
    percent: z.number().min(0).max(100),
  }),
  providerLimits: z.array(
    z.object({
      providerId: z.string(),
      planLabel: z.string().nullable(),
      windows: z.array(
        z.object({
          label: z.string(),
          usedPercent: z.number(),
          resetsAt: z.string().nullable(),
        }),
      ),
    }),
  ),
});
export type UsageOverviewDto = z.infer<typeof usageOverviewSchema>;

export const todaySnapshotSchema = z.object({
  globalPaused: z.boolean(),
  approvals: z.array(approvalRequestSchema),
  humanTasks: z.array(humanTaskSchema),
  briefings: z.array(briefingItemSchema),
  recentDecisions: z.array(decisionLogSchema),
  counts: z.object({
    pendingApprovals: z.number().int().nonnegative(),
    blockingHumanTasks: z.number().int().nonnegative(),
    openHumanTasks: z.number().int().nonnegative(),
    nowBriefings: z.number().int().nonnegative(),
    activeAgents: z.number().int().nonnegative(),
    runningWorkers: z.number().int().nonnegative(),
    pendingLessons: z.number().int().nonnegative(),
    tasksNeedsYouCount: z.number().int().nonnegative(),
  }),
});
export type TodaySnapshotDto = z.infer<typeof todaySnapshotSchema>;

export const agentDetailSchema = z.object({
  agent: agentSummarySchema,
  activeSoul: soulRevisionSchema.nullable(),
  soulRevisions: z.array(soulRevisionSchema),
  memoryBlocks: z.array(memoryBlockSchema),
  chatEntries: z.array(chatEntrySchema),
  workerTasks: z.array(workerTaskSchema),
  routines: z.array(routineSchema),
  approvals: z.array(approvalRequestSchema),
  humanTasks: z.array(humanTaskSchema),
  exchanges: z.array(agentExchangeSchema),
  autonomyPolicy: autonomyPolicySchema,
  lessonProposals: z.array(lessonProposalSchema),
  briefings: z.array(briefingItemSchema),
});
export type AgentDetailDto = z.infer<typeof agentDetailSchema>;

export const workspaceOverviewSchema = z.object({
  sections: z.array(agentSectionSchema),
  agents: z.array(agentSummarySchema),
  channels: z.array(channelSummarySchema),
  hosts: z.array(hostSummarySchema),
  settings: conciergeSettingsSchema,
  todayCounts: todaySnapshotSchema.shape.counts,
});
export type WorkspaceOverviewDto = z.infer<typeof workspaceOverviewSchema>;
