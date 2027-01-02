/**
 * Server-side Zod schemas for Harbor Captain settings, DTOs, RPC actions,
 * interaction resolution, and strict tool input validation.
 *
 * Browser bundles MUST use `import type` only from this module so `zod` never
 * enters `dist/app.js`.
 */
import { z } from "zod";
import {
  CAPTAIN_INBOX_KINDS,
  CAPTAIN_MEMBER_ORIGINS,
  CAPTAIN_MEMBER_STATES,
  CAPTAIN_SCOPE_KINDS,
  CAPTAIN_STATES,
  CAPTAIN_WAKE_MODES,
  CAPTAIN_WAKE_OUTCOMES,
  MAX_CAPTAIN_ADOPT_BATCH,
  MAX_CAPTAIN_CONCURRENCY,
  MAX_CAPTAIN_PAUSED_REASON_LENGTH,
  MAX_CAPTAIN_PROMPT_LENGTH,
  MAX_CAPTAIN_STATUS_LENGTH,
  MAX_CAPTAIN_WAKE_LOGS,
  MIN_CAPTAIN_CONCURRENCY,
} from "../domain/captain.ts";

export const captainScopeKindSchema = z.enum(CAPTAIN_SCOPE_KINDS);
export const captainStateSchema = z.enum(CAPTAIN_STATES);
export const captainMemberOriginSchema = z.enum(CAPTAIN_MEMBER_ORIGINS);
export const captainMemberStateSchema = z.enum(CAPTAIN_MEMBER_STATES);
export const captainInboxKindSchema = z.enum(CAPTAIN_INBOX_KINDS);
export const captainWakeModeSchema = z.enum(CAPTAIN_WAKE_MODES);
export const captainWakeOutcomeSchema = z.enum(CAPTAIN_WAKE_OUTCOMES);

export const captainSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  wakeMode: captainWakeModeSchema.default("coalesced"),
  maxConcurrency: z
    .number()
    .int()
    .min(MIN_CAPTAIN_CONCURRENCY)
    .max(MAX_CAPTAIN_CONCURRENCY)
    .default(6),
  moveSettleMs: z.number().int().min(0).max(60_000).default(1_000),
  turnCoalesceMs: z.number().int().min(0).max(120_000).default(2_500),
  breakerWindowMs: z.number().int().min(5_000).max(600_000).default(60_000),
  breakerMaxWakes: z.number().int().min(1).max(100).default(6),
});

export type CaptainSettingsInput = z.infer<typeof captainSettingsSchema>;

const CAPTAIN_SETTINGS_PATCH_SHAPE = Object.fromEntries(
  Object.entries(captainSettingsSchema.shape).map(([key, field]) => [
    key,
    (field instanceof z.ZodDefault ? field.removeDefault() : field).optional(),
  ]),
) as unknown as {
  [K in keyof CaptainSettingsInput]: z.ZodOptional<z.ZodType<CaptainSettingsInput[K]>>;
};

export const captainSettingsPatchSchema = z.object(CAPTAIN_SETTINGS_PATCH_SHAPE);

export const captainRecordSchema = z.object({
  threadId: z.string(),
  scopeKind: captainScopeKindSchema,
  featureId: z.string().nullable(),
  state: captainStateSchema,
  statusText: z.string().nullable(),
  statusUpdatedAt: z.number().nullable(),
  maxConcurrency: z.number().int().min(MIN_CAPTAIN_CONCURRENCY).max(MAX_CAPTAIN_CONCURRENCY),
  pausedReason: z.string().nullable(),
  lastStoppedAt: z.number().nullable(),
  breakerResetAt: z.number().nullable(),
  promotedAt: z.number(),
  demotedAt: z.number().nullable(),
  updatedAt: z.number(),
});

export const captainMemberRecordSchema = z.object({
  crewThreadId: z.string(),
  captainThreadId: z.string(),
  origin: captainMemberOriginSchema,
  epoch: z.number().int().positive(),
  state: captainMemberStateSchema,
  retryCount: z.number().int().nonnegative(),
  assignedAt: z.number(),
  releasedAt: z.number().nullable(),
  updatedAt: z.number(),
});

export const captainWakeLogRecordSchema = z.object({
  id: z.number().int().nonnegative(),
  captainThreadId: z.string(),
  batchSize: z.number().int().nonnegative(),
  triggeredAt: z.number(),
  outcome: captainWakeOutcomeSchema,
  detail: z.string().nullable(),
});

export const captainPendingInteractionOptionSchema = z.object({
  label: z.string(),
  value: z.string(),
  description: z.string().optional(),
});

export const captainPendingInteractionQuestionSchema = z.object({
  id: z.string(),
  prompt: z.string(),
  allowFreeText: z.boolean(),
  multiSelect: z.boolean(),
  required: z.boolean(),
  options: z.array(captainPendingInteractionOptionSchema).readonly(),
});

export const captainPendingInteractionSummarySchema = z.object({
  interactionId: z.string(),
  crewThreadId: z.string(),
  crewTitle: z.string().nullable(),
  kind: z.enum(["approval", "user_question", "unsupported"]),
  createdAt: z.number(),
  reason: z.string().nullable(),
  command: z.string().nullable(),
  subjectKind: z.string().nullable(),
  availableDecisions: z.array(z.enum(["allow_once", "allow_for_session", "deny"])).readonly(),
  questions: z.array(captainPendingInteractionQuestionSchema).readonly(),
  unsupportedReason: z.string().nullable(),
});

export const captainSnapshotSchema = z.object({
  settings: captainSettingsSchema,
  captains: z.array(captainRecordSchema).readonly(),
  members: z.array(captainMemberRecordSchema).readonly(),
  pendingCounts: z.record(z.string(), z.number().int().nonnegative()),
  recentWakeLogs: z.array(captainWakeLogRecordSchema).max(MAX_CAPTAIN_WAKE_LOGS).readonly(),
});

export const captainResolutionPayloadSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("approval"),
    decision: z.enum(["allow_once", "allow_for_session", "deny"]),
  }),
  z.object({
    kind: z.literal("user_question"),
    answers: z.record(
      z.string(),
      z.object({
        selected: z.array(z.string()).max(50),
        freeText: z.string().max(4_000).optional(),
      }),
    ),
  }),
]);

export type CaptainResolutionPayload = z.infer<typeof captainResolutionPayloadSchema>;

// Strict agent-tool schemas (ACI standard: z.strictObject + explicit enums).
export const captainRosterToolInputSchema = z.strictObject({
  mode: z.enum(["list", "read", "inbox"]).default("list"),
  crewThreadId: z.string().trim().min(1).max(200).optional(),
  onlyUndelivered: z.boolean().optional(),
  limit: z.number().int().min(1).max(50).default(20),
  format: z.enum(["concise", "detailed"]).default("concise"),
});

export const captainDispatchToolInputSchema = z.strictObject({
  mode: z.enum(["spawn", "send"]),
  prompt: z.string().trim().min(1).max(MAX_CAPTAIN_PROMPT_LENGTH),
  title: z.string().trim().min(1).max(200).optional(),
  crewThreadId: z.string().trim().min(1).max(200).optional(),
  projectId: z.string().trim().min(1).max(200).optional(),
  environmentId: z.string().trim().min(1).max(200).optional(),
  directory: z.string().trim().min(1).max(300).optional(),
  providerId: z.string().trim().min(1).max(120).optional(),
  model: z.string().trim().min(1).max(200).optional(),
  reasoningLevel: z.string().trim().min(1).max(60).optional(),
});

export const captainControlToolInputSchema = z.strictObject({
  action: z.enum(["stop", "release", "archive"]),
  crewThreadId: z.string().trim().min(1).max(200),
});

export const captainStatusToolInputSchema = z.strictObject({
  action: z.enum(["get", "set"]).default("get"),
  statusText: z.string().trim().max(MAX_CAPTAIN_STATUS_LENGTH).optional(),
  format: z.enum(["concise", "detailed"]).default("concise"),
});

export const captainPromoteInputFields = {
  threadId: z.string().trim().min(1).max(200),
  scopeKind: captainScopeKindSchema,
  featureId: z.string().trim().min(1).max(200).nullable().optional(),
  maxConcurrency: z.number().int().min(MIN_CAPTAIN_CONCURRENCY).max(MAX_CAPTAIN_CONCURRENCY).optional(),
};

export const captainAdoptInputFields = {
  captainThreadId: z.string().trim().min(1).max(200),
  crewThreadIds: z.array(z.string().trim().min(1).max(200)).min(1).max(MAX_CAPTAIN_ADOPT_BATCH),
};

export const captainPausedReasonSchema = z.string().trim().max(MAX_CAPTAIN_PAUSED_REASON_LENGTH);
