import type { PluginRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export function defineRpcContract<const Contract extends PluginRpcContract>(
  contract: Contract,
): Contract {
  return contract;
}

export const scannedSkillSchema = z.object({
  id: z.string(),
  description: z.string(),
  disableModelInvocation: z.boolean(),
});

export const catalogStatusOutputSchema = z.object({
  status: z.enum(["ok", "not-found", "unavailable"]),
  checkedAt: z.string(),
  snapshotFound: z.boolean(),
  totalSkillsInSnapshot: z.number().int().nonnegative(),
  installedSkills: z.array(scannedSkillSchema),
  installedPlaybooks: z.array(z.string()),
  installedPrinciples: z.array(z.string()),
  extraPstackSkills: z.array(scannedSkillSchema),
  pstackModelsState: z.enum(["configured", "not-found", "unreadable"]),
  note: z.string().nullable(),
});

export const guideTabSchema = z.enum([
  "favorites",
  "all",
  "start",
  "frame",
  "understand",
  "build",
  "verify",
  "ship",
]);

export const guidePrefsSchema = z.object({
  lastTab: guideTabSchema,
  favorites: z.array(z.string().max(120)).max(200),
});

export const prefsGetOutputSchema = z.object({
  prefs: guidePrefsSchema,
  hasSaved: z.boolean(),
});

export type ScannedSkill = z.infer<typeof scannedSkillSchema>;
export type CatalogStatusOutput = z.infer<typeof catalogStatusOutputSchema>;
export type GuidePrefsPayload = z.infer<typeof guidePrefsSchema>;
export type PrefsGetOutput = z.infer<typeof prefsGetOutputSchema>;

export const potetoGuideRpcContract = defineRpcContract({
  catalog_status: {
    input: z.null(),
    output: catalogStatusOutputSchema,
    tags: () => ["poteto-guide-status"],
  },
  prefs_get: {
    input: z.null(),
    output: prefsGetOutputSchema,
    tags: () => ["poteto-guide-prefs"],
  },
  prefs_set: {
    input: guidePrefsSchema,
    output: guidePrefsSchema,
  },
});

export type PotetoGuideRpcContract = typeof potetoGuideRpcContract;
