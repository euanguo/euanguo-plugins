import type {
  defineRpcContract as SdkDefineRpcContract,
  PluginRpcHandlers,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import { MAX_PACK_BYTES } from "../lib/constants.ts";
import {
  bbMarketThemePluginSchema,
  hostThemeEntrySchema,
  marketThemeEntrySchema,
  marketThemeSwatchesSchema,
  themeRepoSourceSchema,
} from "../lib/domain/catalog-types.ts";
import {
  atmosphereConfigSchema,
  atmospherePackV1Schema,
  fxSlotIdSchema,
} from "../lib/domain/pack-schema.ts";

const defineRpcContract: typeof SdkDefineRpcContract = ((
  contract: Parameters<typeof SdkDefineRpcContract>[0],
) => contract) as typeof SdkDefineRpcContract;

export const fxConflictSchema = z.object({
  pluginId: z.string(),
  pluginName: z.string(),
  slot: fxSlotIdSchema,
  severity: z.literal("warn"),
  recommendation: z.string(),
});

export const t3ImportDiagnosticsSchema = z.object({
  colorsMapped: z.number().int().nonnegative(),
  contrastAdjustments: z.array(z.string()),
  cssRulesTranslated: z.number().int().nonnegative(),
  externalUrlsBlocked: z.number().int().nonnegative(),
  unsupportedSelectorsSkipped: z.array(z.string()),
  nativeFxSuggested: z.array(z.string()),
});

export const importFormatSchema = z.enum([
  "atmosphere-share",
  "atmosphere-pack-v1",
  "t3-theme-v1",
  "codex-theme-v1",
  "raw-glsl",
  "bb-theme-css",
]);

const swatchHydrationMetaSchema = z.object({
  name: z.string().optional(),
  author: z.string().optional(),
  description: z.string().optional(),
  appearance: z.enum(["dark", "light", "dual"]).optional(),
  swatches: marketThemeSwatchesSchema.optional(),
});

export const atmosphereRpcContract = defineRpcContract({
  getConfig: {
    input: z.object({}).optional(),
    output: atmosphereConfigSchema,
  },
  applyPack: {
    input: z.object({
      packId: z.string().min(1).max(48),
      activateTheme: z.boolean().optional(),
    }),
    output: atmosphereConfigSchema,
  },
  setMuted: {
    input: z.object({
      muted: z.boolean(),
    }),
    output: atmosphereConfigSchema,
  },
  toggleYieldSlot: {
    input: z.object({
      slot: fxSlotIdSchema,
      yielded: z.boolean(),
    }),
    output: atmosphereConfigSchema,
  },
  importPack: {
    input: z.object({
      rawText: z.string().min(2).max(MAX_PACK_BYTES),
      nameOverride: z.string().trim().max(48).optional(),
      apply: z.boolean().optional(),
      activateTheme: z.boolean().optional(),
    }),
    output: z.object({
      format: importFormatSchema,
      pack: atmospherePackV1Schema,
      diagnostics: t3ImportDiagnosticsSchema,
      config: atmosphereConfigSchema,
    }),
  },
  fetchRemotePack: {
    input: z.object({
      url: z.string().trim().min(8).max(2048),
      nameOverride: z.string().trim().max(48).optional(),
      apply: z.boolean().optional(),
      activateTheme: z.boolean().optional(),
    }),
    output: z.object({
      format: importFormatSchema,
      pack: atmospherePackV1Schema,
      diagnostics: t3ImportDiagnosticsSchema,
      config: atmosphereConfigSchema,
    }),
  },
  savePack: {
    input: z.object({
      pack: atmospherePackV1Schema,
      activate: z.boolean().optional(),
    }),
    output: atmosphereConfigSchema,
  },
  deletePack: {
    input: z.object({
      packId: z.string().min(1).max(48),
    }),
    output: atmosphereConfigSchema,
  },
  exportShareCode: {
    input: z.object({
      packId: z.string().min(1).max(48),
    }),
    output: z.object({
      shareCode: z.string(),
    }),
  },
  getConflicts: {
    input: z.object({}).optional(),
    output: z.object({
      conflicts: z.array(fxConflictSchema),
      detectedThemeId: z.string().nullable(),
    }),
  },
  listHostThemes: {
    input: z.object({}).optional(),
    output: z.object({
      activeThemeId: z.string().nullable(),
      themes: z.array(hostThemeEntrySchema),
    }),
  },
  applyHostTheme: {
    input: z.object({
      themeId: z.string().min(1).max(120),
    }),
    output: z.object({
      activeThemeId: z.string().nullable(),
      config: atmosphereConfigSchema,
    }),
  },
  listRepoSources: {
    input: z.object({}).optional(),
    output: z.object({
      repos: z.array(themeRepoSourceSchema),
    }),
  },
  addRepoSource: {
    input: z.object({
      repo: z.string().trim().min(3).max(300),
      label: z.string().trim().max(64).optional(),
      kind: z.enum(["t3", "bb", "mixed"]).optional(),
    }),
    output: z.object({
      repo: themeRepoSourceSchema,
      repos: z.array(themeRepoSourceSchema),
    }),
  },
  removeRepoSource: {
    input: z.object({
      repoId: z.string().min(3).max(160),
    }),
    output: z.object({
      repos: z.array(themeRepoSourceSchema),
    }),
  },
  browseThemeMarket: {
    input: z.object({
      repoId: z.string().max(160).optional(),
      forceRefresh: z.boolean().optional(),
    }),
    output: z.object({
      entries: z.array(marketThemeEntrySchema),
      errors: z.array(z.object({ repoId: z.string(), message: z.string() })),
      stale: z.boolean(),
      repos: z.array(themeRepoSourceSchema),
    }),
  },
  hydrateMarketSwatches: {
    input: z.object({
      items: z
        .array(
          z.object({
            rawUrl: z.string().url().max(512),
            format: z.enum(["t3-json", "bb-css", "glsl"]),
          }),
        )
        .max(16),
    }),
    output: z.object({
      swatches: z.record(z.string(), swatchHydrationMetaSchema),
    }),
  },
  installMarketTheme: {
    input: z.object({
      rawUrl: z.string().url().max(1024),
      nameOverride: z.string().trim().max(48).optional(),
      repo: z.string().trim().max(120).optional(),
      previewUrl: z.string().url().max(512).optional(),
      category: z.string().trim().max(48).optional(),
      apply: z.boolean().optional(),
    }),
    output: z.object({
      format: importFormatSchema,
      pack: atmospherePackV1Schema,
      diagnostics: t3ImportDiagnosticsSchema,
      config: atmosphereConfigSchema,
    }),
  },
  listBbMarketplaceThemes: {
    input: z.object({}).optional(),
    output: z.object({
      plugins: z.array(bbMarketThemePluginSchema),
    }),
  },
  getBbPluginInstallPlan: {
    input: z.object({
      entryId: z.string().min(1).max(120),
      marketplace: z.string().max(80).optional(),
    }),
    output: z.object({
      entryId: z.string(),
      marketplace: z.string(),
      displayName: z.string(),
      author: z.string(),
      sourceSummary: z.string(),
      requiresConfirmation: z.boolean(),
      confirmedSource: z.unknown().optional(),
    }),
  },
  installBbPlugin: {
    input: z.object({
      entryId: z.string().min(1).max(120),
      marketplace: z.string().max(80).optional(),
      confirmedSource: z.unknown().optional(),
    }),
    output: z.object({
      jobId: z.string(),
      state: z.string(),
      displayName: z.string(),
    }),
  },
});

export type AtmosphereRpcHandlers = PluginRpcHandlers<typeof atmosphereRpcContract>;
