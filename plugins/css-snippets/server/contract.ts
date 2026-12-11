import type {
  defineRpcContract as SdkDefineRpcContract,
  PluginRpcHandlers,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  MAX_SNIPPETS,
  MAX_SNIPPET_CSS_LENGTH,
  MAX_SNIPPET_NAME_LENGTH,
} from "../lib/constants.ts";

const defineRpcContract: typeof SdkDefineRpcContract = ((
  contract: Parameters<typeof SdkDefineRpcContract>[0],
) => contract) as typeof SdkDefineRpcContract;

export const cssSnippetDraftSchema = z.object({
  id: z.string().trim().min(1).max(80),
  name: z.string().trim().min(1).max(MAX_SNIPPET_NAME_LENGTH),
  css: z.string().max(MAX_SNIPPET_CSS_LENGTH),
  enabled: z.boolean(),
});

export const cssSnippetSchema = cssSnippetDraftSchema.extend({
  order: z.number().int().nonnegative(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
});

export const cssSnippetsConfigSchema = z.object({
  version: z.literal(1),
  enabled: z.boolean(),
  snippets: z.array(cssSnippetSchema).max(MAX_SNIPPETS),
  updatedAt: z.number().int().nonnegative(),
});

export const saveConfigInputSchema = z.object({
  enabled: z.boolean(),
  snippets: z.array(cssSnippetDraftSchema).max(MAX_SNIPPETS),
});

export const cssSnippetsRpcContract = defineRpcContract({
  getConfig: {
    input: z.object({}).optional(),
    output: cssSnippetsConfigSchema,
  },
  saveConfig: {
    input: saveConfigInputSchema,
    output: cssSnippetsConfigSchema,
  },
  importConfig: {
    input: z.object({ json: z.string().min(2).max(1_000_000) }),
    output: cssSnippetsConfigSchema,
  },
});

export type CssSnippetsRpcHandlers = PluginRpcHandlers<
  typeof cssSnippetsRpcContract
>;
