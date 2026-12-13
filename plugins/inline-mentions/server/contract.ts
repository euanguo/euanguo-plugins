import type {
  defineRpcContract as SdkDefineRpcContract,
  PluginRpcHandlers,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import { MENTION_CATEGORY_IDS } from "../lib/constants.ts";

const defineRpcContract: typeof SdkDefineRpcContract = ((
  contract: Parameters<typeof SdkDefineRpcContract>[0],
) => contract) as typeof SdkDefineRpcContract;

const hexColorSchema = z
  .string()
  .trim()
  .regex(/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/u);

const stylePresetSchema = z.enum([
  "inline",
  "soft-tint",
  "outline-tint",
  "native",
]);

const colorModeSchema = z.enum(["semantic", "accent"]);

const colorPairSchema = z.object({
  light: hexColorSchema,
  dark: hexColorSchema,
});

const colorMapShape = Object.fromEntries(
  MENTION_CATEGORY_IDS.map((id) => [id, colorPairSchema]),
) as Record<(typeof MENTION_CATEGORY_IDS)[number], typeof colorPairSchema>;

export const mentionColorMapSchema = z.object(colorMapShape);

export const saveInlineMentionsConfigSchema = z.object({
  enabled: z.boolean(),
  timelineStyle: stylePresetSchema,
  composerStyle: stylePresetSchema,
  coloredIcons: z.boolean(),
  wrapTimelineLongMentions: z.boolean(),
  colorMode: colorModeSchema,
  colors: mentionColorMapSchema,
});

export const inlineMentionsConfigSchema = saveInlineMentionsConfigSchema.extend({
  version: z.literal(1),
  updatedAt: z.number().int().nonnegative(),
});

export const inlineMentionsRpcContract = defineRpcContract({
  getConfig: {
    input: z.object({}).optional(),
    output: inlineMentionsConfigSchema,
  },
  saveConfig: {
    input: saveInlineMentionsConfigSchema,
    output: inlineMentionsConfigSchema,
  },
  resetConfig: {
    input: z.object({}).optional(),
    output: inlineMentionsConfigSchema,
  },
});

export type InlineMentionsRpcHandlers = PluginRpcHandlers<
  typeof inlineMentionsRpcContract
>;
