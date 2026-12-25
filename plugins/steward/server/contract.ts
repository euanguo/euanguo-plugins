import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  STEWARD_ASSIGNEE_KINDS,
  STEWARD_CHAT_KINDS,
  STEWARD_CHAT_STATUSES,
  STEWARD_FIRST_RUN_STATES,
  STEWARD_FOLLOW_UP_MODES,
  STEWARD_ITEM_STATES,
  STEWARD_PERMISSION_MODES,
  STEWARD_SCHEDULE_KINDS,
} from "../lib/domain/types.ts";

const avatarSchema = z.object({
  kind: z.enum(["initials", "symbol", "preset"]).optional(),
  glyph: z.string().max(8).optional(),
  tone: z.string().max(32).optional(),
  seed: z.string().max(64).optional(),
});

const stewardRecordSchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  tagline: z.string(),
  folderName: z.string().nullable(),
  sortOrder: z.number(),
  avatar: avatarSchema,
  hostId: z.string().nullable(),
  homeEnvironmentId: z.string().nullable(),
  homePath: z.string().nullable(),
  projectId: z.string().nullable(),
  boundProjectId: z.string().nullable(),
  providerId: z.string(),
  model: z.string(),
  reasoningLevel: z.string(),
  serviceTier: z.string().nullable(),
  permissionMode: z.enum(STEWARD_PERMISSION_MODES),
  followUpMode: z.enum(STEWARD_FOLLOW_UP_MODES),
  firstRunState: z.enum(STEWARD_FIRST_RUN_STATES),
  paused: z.boolean(),
  createdAt: z.number(),
  updatedAt: z.number(),
});

const nowSummarySchema = z.object({
  needsYouCount: z.number().int().nonnegative(),
  workingCount: z.number().int().nonnegative(),
  waitingCount: z.number().int().nonnegative(),
  plannedCount: z.number().int().nonnegative(),
  activeChatCount: z.number().int().nonnegative(),
  unseenCount: z.number().int().nonnegative(),
  headline: z.string(),
});

const stewardSummarySchema = z.object({
  steward: stewardRecordSchema,
  now: nowSummarySchema,
  homeChatId: z.string().nullable(),
});

const chatRecordSchema = z.object({
  id: z.string(),
  stewardId: z.string(),
  kind: z.enum(STEWARD_CHAT_KINDS),
  title: z.string(),
  threadId: z.string().nullable(),
  parentChatId: z.string().nullable(),
  projectId: z.string().nullable(),
  itemUid: z.string().nullable(),
  scheduleId: z.string().nullable(),
  worktreeEnvId: z.string().nullable(),
  branchName: z.string().nullable(),
  prUrl: z.string().nullable(),
  status: z.enum(STEWARD_CHAT_STATUSES),
  isOwnerOnly: z.boolean(),
  lastActiveAt: z.number(),
  createdAt: z.number(),
  updatedAt: z.number(),
});

const homeFileEntrySchema = z.object({
  path: z.string(),
  content: z.string(),
  sha256: z.string().nullable(),
});

const homeFilesSnapshotSchema = z.object({
  homePath: z.string(),
  soul: homeFileEntrySchema,
  memory: homeFileEntrySchema,
  topics: z.array(homeFileEntrySchema),
  journalMonths: z.array(z.string()),
  skills: z.array(z.string()),
});

const templateSchema = z.object({
  id: z.string(),
  name: z.string(),
  tagline: z.string(),
  folderName: z.string(),
  avatar: avatarSchema,
  soul: z.string(),
  memory: z.string(),
  skills: z.array(
    z.object({
      name: z.string(),
      content: z.string(),
    }),
  ),
});

const quickOptionSchema = z.object({
  id: z.string().min(1).max(64),
  label: z.string().min(1).max(120),
  value: z.string().min(1).max(240),
  description: z.string().max(400).optional(),
  recommended: z.boolean().optional(),
  style: z.enum(["default", "primary", "destructive"]).optional(),
});

const itemDecisionSchema = z.object({
  id: z.string().min(1).max(64),
  prompt: z.string().min(1).max(1_000),
  resolvedValue: z.string().nullable(),
  resolvedBy: z.string().nullable(),
  resolvedAt: z.number().nullable(),
  allowFreeText: z.boolean().optional(),
  options: z.array(quickOptionSchema).readonly(),
});

const itemDecisionInputSchema = z.object({
  id: z.string().min(1).max(64).optional(),
  prompt: z.string().min(1).max(1_000),
  allowFreeText: z.boolean().optional(),
  options: z
    .array(
      z.object({
        id: z.string().min(1).max(64).optional(),
        label: z.string().min(1).max(120),
        value: z.string().min(1).max(240).optional(),
        description: z.string().max(400).optional(),
        recommended: z.boolean().optional(),
        style: z.enum(["default", "primary", "destructive"]).optional(),
      }),
    )
    .max(12)
    .optional(),
});

const itemLinkSchema = z.object({
  kind: z.enum(["pr", "issue", "branch", "commit", "thread", "url", "file"]),
  label: z.string().min(1).max(160),
  target: z.string().min(1).max(500),
});

const itemRecordSchema = z.object({
  uid: z.string(),
  stewardId: z.string(),
  title: z.string(),
  description: z.string(),
  state: z.enum(STEWARD_ITEM_STATES),
  statusNote: z.string(),
  waitReason: z.string().nullable(),
  waitTarget: z.record(z.string(), z.unknown()).nullable(),
  decisions: z.array(itemDecisionSchema).readonly(),
  pendingInteractionId: z.string().nullable(),
  assigneeKind: z.enum(STEWARD_ASSIGNEE_KINDS),
  assigneeStewardId: z.string().nullable(),
  snoozedUntil: z.number().nullable(),
  originChatId: z.string().nullable(),
  links: z.array(itemLinkSchema).readonly(),
  askedBy: z.string().nullable(),
  version: z.number().int().positive(),
  seenEventId: z.string().nullable(),
  latestEventId: z.string().nullable(),
  hasUnseen: z.boolean(),
  closedAt: z.number().nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
});

const itemEventSchema = z.object({
  id: z.string(),
  itemUid: z.string(),
  stewardId: z.string(),
  kind: z.string(),
  actor: z.string(),
  body: z.string(),
  meta: z.record(z.string(), z.unknown()),
  createdAt: z.number(),
});

const itemAnswerInputSchema = z.object({
  decisionId: z.string().min(1).max(64),
  value: z.string().trim().min(1).max(4_000),
});

const scheduleRecordSchema = z.object({
  id: z.string(),
  stewardId: z.string(),
  kind: z.enum(STEWARD_SCHEDULE_KINDS),
  name: z.string(),
  prompt: z.string(),
  cronExpr: z.string().nullable(),
  timezone: z.string().nullable(),
  runAt: z.number().nullable(),
  itemUid: z.string().nullable(),
  runningChatId: z.string().nullable(),
  eventSpec: z.record(z.string(), z.unknown()).nullable(),
  enabled: z.boolean(),
  lastRunAt: z.number().nullable(),
  nextRunAt: z.number().nullable(),
  lastStatus: z.string().nullable(),
  lastError: z.string().nullable(),
  state: z.record(z.string(), z.unknown()),
  createdAt: z.number(),
  updatedAt: z.number(),
});

export function stewardTag(stewardId: string): string {
  return `steward:${stewardId}`;
}

export function stewardChatsTag(stewardId: string): string {
  return `steward:${stewardId}:chats`;
}

export function stewardHomeTag(stewardId: string): string {
  return `steward:${stewardId}:home`;
}

export function stewardItemsTag(stewardId: string): string {
  return `steward:${stewardId}:items`;
}

export function stewardSchedulesTag(stewardId: string): string {
  return `steward:${stewardId}:schedules`;
}

export const stewardRpcContract = defineRpcContract({
  listStewards: {
    input: z.object({}).default({}),
    output: z.object({ stewards: z.array(stewardSummarySchema) }),
    tags: () => ["stewards:list"],
  },
  getSteward: {
    input: z.object({ stewardId: z.string().min(1) }),
    output: z.object({
      steward: stewardRecordSchema,
      now: nowSummarySchema,
      homeChat: chatRecordSchema.nullable(),
    }),
    tags: (input) => [stewardTag(input.stewardId)],
  },
  createSteward: {
    input: z.object({
      name: z.string().trim().min(1).max(80),
      tagline: z.string().max(240).optional(),
      folderName: z.string().trim().max(64).nullable().optional(),
      avatar: avatarSchema.optional(),
      hostId: z.string().min(1).nullable().optional(),
      boundProjectId: z.string().min(1).nullable().optional(),
      providerId: z.string().min(1),
      model: z.string().min(1),
      reasoningLevel: z.string().min(1).optional(),
      serviceTier: z.string().min(1).nullable().optional(),
      permissionMode: z.enum(STEWARD_PERMISSION_MODES).optional(),
      followUpMode: z.enum(STEWARD_FOLLOW_UP_MODES).optional(),
      templateId: z.string().min(1).optional(),
    }),
    output: z.object({
      steward: stewardRecordSchema,
      homeChat: chatRecordSchema,
    }),
  },
  updateSteward: {
    input: z.object({
      stewardId: z.string().min(1),
      name: z.string().trim().min(1).max(80).optional(),
      tagline: z.string().max(240).optional(),
      folderName: z.string().trim().max(64).nullable().optional(),
      sortOrder: z.number().optional(),
      avatar: avatarSchema.optional(),
      boundProjectId: z.string().min(1).nullable().optional(),
      followUpMode: z.enum(STEWARD_FOLLOW_UP_MODES).optional(),
      paused: z.boolean().optional(),
    }),
    output: z.object({ steward: stewardRecordSchema }),
  },
  switchStewardRuntime: {
    input: z.object({
      stewardId: z.string().min(1),
      hostId: z.string().min(1).nullable().optional(),
      providerId: z.string().min(1).optional(),
      model: z.string().min(1).optional(),
      reasoningLevel: z.string().min(1).optional(),
      serviceTier: z.string().min(1).nullable().optional(),
      permissionMode: z.enum(STEWARD_PERMISSION_MODES).optional(),
    }),
    output: z.object({
      steward: stewardRecordSchema,
      homeChat: chatRecordSchema.nullable(),
      handoffMode: z.enum(["in-place", "recreated"]),
      previousThreadId: z.string().nullable(),
      newThreadId: z.string().nullable(),
    }),
  },
  deleteSteward: {
    input: z.object({ stewardId: z.string().min(1) }),
    output: z.object({ deleted: z.boolean() }),
  },
  listChats: {
    input: z.object({
      stewardId: z.string().min(1),
      kind: z.enum(STEWARD_CHAT_KINDS).optional(),
    }),
    output: z.object({ chats: z.array(chatRecordSchema) }),
    tags: (input) => [stewardChatsTag(input.stewardId)],
  },
  createTopicChat: {
    input: z.object({
      stewardId: z.string().min(1),
      title: z.string().trim().min(1).max(120),
      firstMessage: z.string().max(20_000).optional(),
    }),
    output: z.object({ chat: chatRecordSchema }),
  },
  sendChatMessage: {
    input: z.object({
      stewardId: z.string().min(1),
      chatId: z.string().min(1),
      text: z.string().trim().min(1).max(40_000),
      askedBy: z.string().trim().max(120).nullable().optional(),
    }),
    output: z.object({
      chat: chatRecordSchema,
      delivery: z.enum(["sent", "queued", "spawned"]),
      threadId: z.string(),
    }),
  },
  getHomeFiles: {
    input: z.object({ stewardId: z.string().min(1) }),
    output: homeFilesSnapshotSchema,
    tags: (input) => [stewardHomeTag(input.stewardId)],
  },
  readHomeFile: {
    input: z.object({
      stewardId: z.string().min(1),
      relativePath: z.string().min(1).max(200),
    }),
    output: homeFileEntrySchema,
    tags: (input) => [stewardHomeTag(input.stewardId)],
  },
  renameChat: {
    input: z.object({
      chatId: z.string().min(1),
      title: z.string().trim().min(1).max(120),
    }),
    output: z.object({ chat: chatRecordSchema }),
  },
  archiveChat: {
    input: z.object({ chatId: z.string().min(1) }),
    output: z.object({ chat: chatRecordSchema }),
  },
  saveHomeFile: {
    input: z.object({
      stewardId: z.string().min(1),
      path: z.string().min(1).max(200),
      content: z.string().max(256_000),
      expectedSha256: z.string().nullable(),
    }),
    output: homeFileEntrySchema,
  },
  forgetMemoryFact: {
    input: z.object({
      stewardId: z.string().min(1),
      queryOrLine: z.string().trim().min(3).max(500),
    }),
    output: z.object({
      removedCount: z.number().int().nonnegative(),
      touchedFiles: z.array(z.string()),
    }),
  },
  listTemplates: {
    input: z.object({}).default({}),
    output: z.object({ templates: z.array(templateSchema) }),
    tags: () => ["stewards:list"],
  },
  listItems: {
    input: z.object({
      stewardId: z.string().min(1),
      state: z.enum(STEWARD_ITEM_STATES).optional(),
      query: z.string().max(200).optional(),
      limit: z.number().int().min(1).max(200).optional(),
    }),
    output: z.object({ items: z.array(itemRecordSchema) }),
    tags: (input) => [stewardItemsTag(input.stewardId)],
  },
  getItem: {
    input: z.object({ uid: z.string().min(1) }),
    output: z.object({
      item: itemRecordSchema,
      events: z.array(itemEventSchema),
    }),
    tags: (_input, output) => [stewardItemsTag(output.item.stewardId)],
  },
  createItem: {
    input: z.object({
      stewardId: z.string().min(1),
      title: z.string().trim().min(1).max(200),
      description: z.string().max(20_000).optional(),
      state: z.enum(STEWARD_ITEM_STATES).optional(),
      statusNote: z.string().max(2_000).optional(),
      waitReason: z.string().max(500).nullable().optional(),
      waitTarget: z.record(z.string(), z.unknown()).nullable().optional(),
      decisions: z.array(itemDecisionInputSchema).max(8).optional(),
      assigneeKind: z.enum(STEWARD_ASSIGNEE_KINDS).optional(),
      originChatId: z.string().min(1).nullable().optional(),
      links: z.array(itemLinkSchema).max(20).optional(),
      askedBy: z.string().max(120).nullable().optional(),
    }),
    output: z.object({ item: itemRecordSchema }),
  },
  updateItem: {
    input: z.object({
      uid: z.string().min(1),
      expectedVersion: z.number().int().positive(),
      title: z.string().trim().min(1).max(200).optional(),
      description: z.string().max(20_000).optional(),
      state: z.enum(STEWARD_ITEM_STATES).optional(),
      statusNote: z.string().max(2_000).optional(),
      waitReason: z.string().max(500).nullable().optional(),
      waitTarget: z.record(z.string(), z.unknown()).nullable().optional(),
      links: z.array(itemLinkSchema).max(40).optional(),
      appendLinks: z.array(itemLinkSchema).max(20).optional(),
    }),
    output: z.object({ item: itemRecordSchema }),
  },
  answerItem: {
    input: z.object({
      uid: z.string().min(1),
      expectedVersion: z.number().int().positive(),
      answers: z.array(itemAnswerInputSchema).max(16),
      comment: z.string().max(4_000).optional(),
    }),
    output: z.object({
      item: itemRecordSchema,
      wokeSteward: z.boolean(),
    }),
  },
  commentOnItem: {
    input: z.object({
      uid: z.string().min(1),
      body: z.string().trim().min(1).max(4_000),
    }),
    output: z.object({
      item: itemRecordSchema,
      event: itemEventSchema,
    }),
  },
  snoozeItem: {
    input: z.object({
      uid: z.string().min(1),
      expectedVersion: z.number().int().positive().optional(),
      snoozedUntil: z.number().nullable(),
    }),
    output: z.object({ item: itemRecordSchema }),
  },
  reassignItem: {
    input: z.object({
      uid: z.string().min(1),
      expectedVersion: z.number().int().positive().optional(),
      target: z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("owner") }),
        z.object({ kind: z.literal("steward"), targetStewardId: z.string().min(1) }),
      ]),
    }),
    output: z.object({
      item: itemRecordSchema,
      wokeTarget: z.boolean(),
    }),
  },
  markItemsSeen: {
    input: z.object({
      stewardId: z.string().min(1),
      itemUids: z.array(z.string().min(1)).max(200).optional(),
    }),
    output: z.object({ updatedCount: z.number().int().nonnegative() }),
  },
  listSchedules: {
    input: z.object({
      stewardId: z.string().min(1),
      kind: z.enum(STEWARD_SCHEDULE_KINDS).optional(),
    }),
    output: z.object({ schedules: z.array(scheduleRecordSchema) }),
    tags: (input) => [stewardSchedulesTag(input.stewardId)],
  },
  createSchedule: {
    input: z.object({
      stewardId: z.string().min(1),
      kind: z.enum(STEWARD_SCHEDULE_KINDS),
      name: z.string().trim().min(1).max(160),
      prompt: z.string().max(20_000).optional(),
      cronExpr: z.string().max(120).nullable().optional(),
      timezone: z.string().max(64).nullable().optional(),
      runAt: z.number().nullable().optional(),
      itemUid: z.string().min(1).nullable().optional(),
      eventSpec: z.record(z.string(), z.unknown()).nullable().optional(),
      enabled: z.boolean().optional(),
    }),
    output: z.object({ schedule: scheduleRecordSchema }),
  },
  updateSchedule: {
    input: z.object({
      scheduleId: z.string().min(1),
      name: z.string().trim().min(1).max(160).optional(),
      prompt: z.string().max(20_000).optional(),
      cronExpr: z.string().max(120).nullable().optional(),
      timezone: z.string().max(64).nullable().optional(),
      runAt: z.number().nullable().optional(),
      enabled: z.boolean().optional(),
      eventSpec: z.record(z.string(), z.unknown()).nullable().optional(),
    }),
    output: z.object({ schedule: scheduleRecordSchema }),
  },
  deleteSchedule: {
    input: z.object({ scheduleId: z.string().min(1) }),
    output: z.object({ deleted: z.boolean() }),
  },
  spawnWorker: {
    input: z.object({
      stewardId: z.string().min(1),
      title: z.string().trim().min(1).max(160),
      prompt: z.string().trim().min(1).max(20_000),
      projectId: z.string().min(1).nullable().optional(),
      baseBranch: z.string().trim().max(160).optional(),
      itemUid: z.string().min(1).nullable().optional(),
      parentChatId: z.string().min(1).nullable().optional(),
    }),
    output: z.object({ worker: chatRecordSchema }),
  },
  closeWorker: {
    input: z.object({
      stewardId: z.string().min(1),
      workerChatId: z.string().min(1),
    }),
    output: z.object({ worker: chatRecordSchema }),
  },
  triggerScheduleNow: {
    input: z.object({ scheduleId: z.string().min(1) }),
    output: z.object({
      schedule: scheduleRecordSchema,
      triggered: z.boolean(),
      skippedReason: z.string().nullable(),
    }),
  },
});

export type StewardRpcContract = typeof stewardRpcContract;
