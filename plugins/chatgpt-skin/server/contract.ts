import type {
  defineRpcContract as SdkDefineRpcContract,
  PluginRpcHandlers,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import { MAX_CUSTOM_THEMES } from "../lib/constants.ts";

const defineRpcContract: typeof SdkDefineRpcContract = ((
  contract: Parameters<typeof SdkDefineRpcContract>[0],
) => contract) as typeof SdkDefineRpcContract;

const hexColorSchema = z
  .string()
  .trim()
  .regex(/^#[0-9a-fA-F]{6}$/, "Expected #rrggbb hex color")
  .transform((value) => value.toLowerCase());

export const themeVariantSchema = z.enum(["light", "dark"]);

export const accountAccentIdSchema = z.enum([
  "default",
  "blue",
  "green",
  "yellow",
  "pink",
  "orange",
  "purple",
  "black",
]);

export const themeSemanticColorsSchema = z.object({
  diffAdded: hexColorSchema,
  diffRemoved: hexColorSchema,
  skill: hexColorSchema,
});

export const themeFontsSchema = z.object({
  ui: z.string().max(160).nullable(),
  code: z.string().max(160).nullable(),
});

export const themePalette6Schema = z.object({
  blue: hexColorSchema,
  green: hexColorSchema,
  orange: hexColorSchema,
  purple: hexColorSchema,
  red: hexColorSchema,
  yellow: hexColorSchema,
});

export const variantThemeConfigSchema = z.object({
  presetId: z.string().min(1).max(64),
  accentSource: z.enum(["chatgpt", "custom"]),
  accountAccent: accountAccentIdSchema,
  surface: hexColorSchema,
  ink: hexColorSchema,
  accent: hexColorSchema,
  contrast: z.number().int().min(0).max(100),
  opaqueWindows: z.boolean(),
  semanticColors: themeSemanticColorsSchema,
  fonts: themeFontsSchema,
  palette: themePalette6Schema.optional(),
});

export const savedCustomThemeSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().trim().min(1).max(64),
  variant: themeVariantSchema,
  theme: variantThemeConfigSchema,
  updatedAt: z.number().int().nonnegative(),
});

export const chatgptSkinConfigSchema = z.object({
  version: z.literal(1),
  light: variantThemeConfigSchema,
  dark: variantThemeConfigSchema,
  customThemes: z.array(savedCustomThemeSchema).max(MAX_CUSTOM_THEMES),
  updatedAt: z.number().int().nonnegative(),
});

export const saveConfigInputSchema = z.object({
  light: variantThemeConfigSchema,
  dark: variantThemeConfigSchema,
  customThemes: z.array(savedCustomThemeSchema).max(MAX_CUSTOM_THEMES),
});

export const chatgptSkinRpcContract = defineRpcContract({
  getConfig: {
    input: z.object({}).optional(),
    output: chatgptSkinConfigSchema,
  },
  saveConfig: {
    input: saveConfigInputSchema,
    output: chatgptSkinConfigSchema,
  },
  resetConfig: {
    input: z.object({
      preserveCustomThemes: z.boolean().optional(),
    }).optional(),
    output: chatgptSkinConfigSchema,
  },
  activateTheme: {
    input: z.object({}).optional(),
    output: z.object({
      activeThemeId: z.string(),
    }),
  },
  syncActiveTheme: {
    input: z.object({}).optional(),
    output: z.object({
      synced: z.boolean(),
      activeThemeId: z.string().nullable(),
      error: z.string().optional(),
    }),
  },
});

export type ChatgptSkinRpcHandlers = PluginRpcHandlers<
  typeof chatgptSkinRpcContract
>;
