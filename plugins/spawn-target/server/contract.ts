import type { PluginRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export function defineRpcContract<const Contract extends PluginRpcContract>(
  contract: Contract,
): Contract {
  return contract;
}

export const spawnTargetSpecSchema = z.object({
  providerId: z.string().trim().min(1),
  providerName: z.string().trim().optional(),
  model: z.string().trim().min(1),
  modelDisplayName: z.string().trim().optional(),
  reasoningLevel: z.string().nullable().optional(),
  serviceTier: z.string().nullable().optional(),
});

export const spawnPresetSchema = z.object({
  id: z.string().min(1),
  alias: z.string().optional(),
  label: z.string().optional(),
  spec: spawnTargetSpecSchema,
  pinnedAt: z.string(),
});

export const recentSpawnTargetSchema = z.object({
  spec: spawnTargetSpecSchema,
  usedAt: z.string(),
  count: z.number().int().nonnegative(),
});

export const catalogReasoningOptionSchema = z.object({
  id: z.string(),
  label: z.string().optional(),
  description: z.string().optional(),
});

export const catalogServiceTierOptionSchema = z.object({
  id: z.string(),
  label: z.string().optional(),
  description: z.string().optional(),
});

export const catalogModelEntrySchema = z.object({
  id: z.string(),
  model: z.string(),
  displayName: z.string(),
  description: z.string(),
  isDefault: z.boolean(),
  defaultReasoningEffort: z.string().nullable(),
  supportedReasoningEfforts: z.array(catalogReasoningOptionSchema),
  supportedServiceTiers: z.array(catalogServiceTierOptionSchema),
});

export const catalogProviderEntrySchema = z.object({
  id: z.string(),
  displayName: z.string(),
  available: z.boolean(),
  supportsServiceTier: z.boolean(),
  fallbackReasoningLevels: z.array(catalogReasoningOptionSchema),
  fallbackServiceTiers: z.array(catalogServiceTierOptionSchema),
  models: z.array(catalogModelEntrySchema),
  modelLoadError: z.string().nullable(),
});

export const settingsSnapshotSchema = z.object({
  mentionTrigger: z.enum(["!", "~", "both"]),
  enableSpawnTool: z.boolean(),
  defaultToolPermissionMode: z.enum([
    "inherit",
    "accept-edits",
    "auto",
    "full",
  ]),
  enforceStrictChildSpawn: z.boolean(),
});

export const stateSnapshotSchema = z.object({
  presets: z.array(spawnPresetSchema),
  recents: z.array(recentSpawnTargetSchema),
  settings: settingsSnapshotSchema,
});

export const spawnTargetRpcContract = defineRpcContract({
  state_get: {
    input: z.null(),
    output: stateSnapshotSchema,
    tags: () => ["spawn-target-state"],
  },
  catalog_get: {
    input: z.object({
      threadId: z.string().nullable().optional(),
      projectId: z.string().nullable().optional(),
      environmentId: z.string().nullable().optional(),
      forceRefresh: z.boolean().optional(),
    }),
    output: z.object({
      providers: z.array(catalogProviderEntrySchema),
      fetchedAt: z.string(),
      scopeKey: z.string(),
      stale: z.boolean().optional(),
    }),
    tags: (input: {
      projectId?: string | null;
      environmentId?: string | null;
    }) => [
      "spawn-target-catalog",
      input.environmentId
        ? `spawn-target-catalog:env:${input.environmentId}`
        : input.projectId
          ? `spawn-target-catalog:proj:${input.projectId}`
          : "spawn-target-catalog:default",
    ],
  },
  record_recent: {
    input: z.object({
      spec: spawnTargetSpecSchema,
    }),
    output: z.object({
      recents: z.array(recentSpawnTargetSchema),
    }),
  },
  preset_upsert: {
    input: z.object({
      id: z.string().optional(),
      alias: z.string().trim().max(40).optional(),
      label: z.string().trim().max(80).optional(),
      spec: spawnTargetSpecSchema,
    }),
    output: z.object({
      presets: z.array(spawnPresetSchema),
      preset: spawnPresetSchema,
    }),
  },
  preset_remove: {
    input: z.object({
      id: z.string().min(1),
    }),
    output: z.object({
      presets: z.array(spawnPresetSchema),
      removed: z.boolean(),
    }),
  },
  preset_toggle: {
    input: z.object({
      spec: spawnTargetSpecSchema,
      alias: z.string().trim().max(40).optional(),
      label: z.string().trim().max(80).optional(),
    }),
    output: z.object({
      presets: z.array(spawnPresetSchema),
      pinned: z.boolean(),
    }),
  },
  recent_clear: {
    input: z.null(),
    output: z.object({
      recents: z.array(recentSpawnTargetSchema),
    }),
  },
});

export type SpawnTargetRpcContract = typeof spawnTargetRpcContract;
