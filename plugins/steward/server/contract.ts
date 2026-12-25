import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  STEWARD_CHAT_KINDS,
  STEWARD_CHAT_STATUSES,
  STEWARD_FIRST_RUN_STATES,
  STEWARD_FOLLOW_UP_MODES,
  STEWARD_PERMISSION_MODES,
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
});

export type StewardRpcContract = typeof stewardRpcContract;
