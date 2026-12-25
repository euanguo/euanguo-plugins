import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  MAX_PINNED_RECENT,
  MAX_RECENT_LIMIT,
  MIN_PINNED_RECENT,
  MIN_RECENT_LIMIT,
  STATE_TAG,
  pickerProStateSchema,
} from "../lib/types.ts";

export const configPatchInputSchema = z
  .object({
    enabled: z.boolean().optional(),
    favoritesEnabled: z.boolean().optional(),
    recentFirstEnabled: z.boolean().optional(),
    autoOpenTab: z.boolean().optional(),
    maxRecentModels: z
      .number()
      .int()
      .min(MIN_RECENT_LIMIT)
      .max(MAX_RECENT_LIMIT)
      .optional(),
    maxPinnedRecent: z
      .number()
      .int()
      .min(MIN_PINNED_RECENT)
      .max(MAX_PINNED_RECENT)
      .optional(),
  })
  .strict();
export type ConfigPatchInput = z.infer<typeof configPatchInputSchema>;

export const modelIdentityInputSchema = z
  .object({
    providerId: z.string().trim().min(1).max(100),
    model: z.string().trim().min(1).max(300),
  })
  .strict();

export const toggleFavoriteInputSchema = z
  .object({
    providerId: z.string().trim().min(1).max(100),
    model: z.string().trim().min(1).max(300),
    reasoningLevel: z.string().trim().max(100).default(""),
    serviceTier: z.string().trim().max(100).optional(),
  })
  .strict();

export const recordRecentInputSchema = z
  .object({
    providerId: z.string().trim().min(1).max(100),
    model: z.string().trim().min(1).max(300),
    reasoningLevel: z.string().trim().max(100).default(""),
    serviceTier: z.string().trim().max(100).optional(),
    usedAt: z.number().int().nonnegative().optional(),
  })
  .strict();

export const modelPickerProRpcContract = defineRpcContract({
  getState: {
    input: z.object({ refreshModels: z.boolean().optional() }).strict(),
    output: pickerProStateSchema,
    tags: () => [STATE_TAG],
  },
  saveConfig: {
    input: configPatchInputSchema,
    output: pickerProStateSchema,
  },
  toggleFavorite: {
    input: toggleFavoriteInputSchema,
    output: pickerProStateSchema,
  },
  removeFavorite: {
    input: modelIdentityInputSchema,
    output: pickerProStateSchema,
  },
  clearFavorites: {
    input: z.object({}).strict(),
    output: pickerProStateSchema,
  },
  recordRecent: {
    input: recordRecentInputSchema,
    output: pickerProStateSchema,
  },
  removeRecent: {
    input: modelIdentityInputSchema,
    output: pickerProStateSchema,
  },
  clearRecent: {
    input: z.object({}).strict(),
    output: pickerProStateSchema,
  },
  resetAll: {
    input: z.object({}).strict(),
    output: pickerProStateSchema,
  },
});
