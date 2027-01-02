/**
 * Consolidated `captain` RPC contract, split out of `server/contract.ts` so
 * `contract.ts` stays well below Harbor's 900-line ceiling.
 */
import { z } from "zod";
import { MAX_CAPTAIN_PROMPT_LENGTH, MAX_CAPTAIN_STATUS_LENGTH } from "../lib/domain/captain.ts";
import {
  captainAdoptInputFields,
  captainPausedReasonSchema,
  captainPendingInteractionSummarySchema,
  captainPromoteInputFields,
  captainRecordSchema,
  captainResolutionPayloadSchema,
  captainSettingsPatchSchema,
  captainSettingsSchema,
  captainSnapshotSchema,
} from "../lib/schemas/captain.ts";

export const captainContract = {
  input: z.discriminatedUnion("action", [
    z.object({ action: z.literal("snapshot") }),
    z.object({ action: z.literal("getSettings") }),
    z.object({
      action: z.literal("setSettings"),
      patch: captainSettingsPatchSchema,
    }),
    z.object({ action: z.literal("promote"), ...captainPromoteInputFields }),
    z.object({ action: z.literal("demote"), threadId: z.string().trim().min(1).max(200) }),
    z.object({
      action: z.literal("pause"),
      threadId: z.string().trim().min(1).max(200),
      reason: captainPausedReasonSchema.nullable().optional(),
    }),
    z.object({ action: z.literal("resume"), threadId: z.string().trim().min(1).max(200) }),
    z.object({ action: z.literal("adopt"), ...captainAdoptInputFields }),
    z.object({
      action: z.literal("release"),
      captainThreadId: z.string().trim().min(1).max(200),
      crewThreadId: z.string().trim().min(1).max(200),
    }),
    z.object({
      action: z.literal("dispatch"),
      captainThreadId: z.string().trim().min(1).max(200),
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
    }),
    z.object({
      action: z.literal("stopAll"),
      captainThreadId: z.string().trim().min(1).max(200),
    }),
    z.object({
      action: z.literal("handoff"),
      oldCaptainId: z.string().trim().min(1).max(200),
      newCaptainId: z.string().trim().min(1).max(200),
    }),
    z.object({
      action: z.literal("listPendingInteractions"),
      captainThreadId: z.string().trim().min(1).max(200),
    }),
    z.object({
      action: z.literal("resolveInteraction"),
      captainThreadId: z.string().trim().min(1).max(200),
      crewThreadId: z.string().trim().min(1).max(200),
      interactionId: z.string().trim().min(1).max(200),
      resolution: captainResolutionPayloadSchema,
    }),
    z.object({
      action: z.literal("setStatus"),
      captainThreadId: z.string().trim().min(1).max(200),
      statusText: z.string().trim().max(MAX_CAPTAIN_STATUS_LENGTH),
    }),
  ]),
  output: z.union([
    captainSnapshotSchema,
    z.object({ settings: captainSettingsSchema }),
    z.object({ captain: captainRecordSchema }),
    z.object({
      ok: z.boolean(),
      captain: captainRecordSchema.optional(),
      warnings: z.array(z.string()).readonly().optional(),
    }),
    z.object({
      adopted: z.array(z.string()).readonly(),
      skipped: z.array(z.object({ threadId: z.string(), reason: z.string() })).readonly(),
    }),
    z.object({
      threadId: z.string().nullable(),
      delivery: z.enum(["spawned", "sent", "queued"]),
    }),
    z.object({
      stopped: z.array(z.string()).readonly(),
      failed: z.array(z.object({ threadId: z.string(), message: z.string() })).readonly(),
    }),
    z.object({
      newCaptain: captainRecordSchema,
      reparented: z.array(z.string()).readonly(),
      downgradedToAdopted: z.array(z.string()).readonly(),
      warnings: z.array(z.string()).readonly(),
    }),
    z.object({
      interactions: z.array(captainPendingInteractionSummarySchema).readonly(),
    }),
    z.object({
      ok: z.boolean(),
      interactionId: z.string(),
    }),
  ]),
};
