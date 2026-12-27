import type {
  defineRpcContract as SdkDefineRpcContract,
  PluginRpcHandlers,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  MAX_SNIPPETS,
  MAX_SNIPPET_CSS_LENGTH,
  MAX_SNIPPET_DESCRIPTION_LENGTH,
  MAX_SNIPPET_NAME_LENGTH,
  MAX_SOURCES,
  MAX_SOURCE_LABEL_LENGTH,
  MAX_SOURCE_PATH_LENGTH,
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

export const cssSnippetSourceDraftSchema = z.object({
  id: z.string().trim().min(1).max(80),
  path: z.string().trim().min(1).max(MAX_SOURCE_PATH_LENGTH),
  label: z.string().trim().max(MAX_SOURCE_LABEL_LENGTH),
  enabled: z.boolean(),
  watch: z.boolean(),
});

export const cssSnippetSourceSchema = cssSnippetSourceDraftSchema.extend({
  order: z.number().int().nonnegative(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
});

export const cssSourceOverridesSchema = z.record(z.string(), z.boolean());

export const cssSnippetsConfigSchema = z.object({
  version: z.literal(1),
  enabled: z.boolean(),
  snippets: z.array(cssSnippetSchema).max(MAX_SNIPPETS),
  sources: z.array(cssSnippetSourceSchema).max(MAX_SOURCES).optional(),
  sourceOverrides: cssSourceOverridesSchema.optional(),
  updatedAt: z.number().int().nonnegative(),
});

export const resolvedExternalSnippetSchema = z.object({
  key: z.string(),
  sourceId: z.string(),
  sourceLabel: z.string(),
  manifestPath: z.string(),
  cssFilePath: z.string().nullable(),
  id: z.string(),
  name: z.string(),
  description: z.string().max(MAX_SNIPPET_DESCRIPTION_LENGTH),
  css: z.string(),
  defaultEnabled: z.boolean(),
  enabled: z.boolean(),
  error: z.string().nullable(),
});

export const resolvedCssSourceSchema = z.object({
  id: z.string(),
  path: z.string(),
  resolvedPath: z.string(),
  label: z.string(),
  kind: z.enum(["file", "directory", "url", "missing", "invalid"]),
  enabled: z.boolean(),
  watch: z.boolean(),
  order: z.number().int().nonnegative(),
  manifests: z.array(z.string()),
  snippets: z.array(resolvedExternalSnippetSchema),
  warnings: z.array(z.string()),
  error: z.string().nullable(),
  fetchedAt: z.number().int().nonnegative().optional(),
  fromCache: z.boolean().optional(),
});

export const cssSnippetsSnapshotSchema = z.object({
  config: cssSnippetsConfigSchema,
  sources: z.array(resolvedCssSourceSchema),
  loadedAt: z.number().int().nonnegative(),
});

export const saveConfigInputSchema = z.object({
  enabled: z.boolean(),
  snippets: z.array(cssSnippetDraftSchema).max(MAX_SNIPPETS),
  sources: z.array(cssSnippetSourceDraftSchema).max(MAX_SOURCES).optional(),
  sourceOverrides: cssSourceOverridesSchema.optional(),
});

export const saveSourcesInputSchema = z.object({
  sources: z.array(cssSnippetSourceDraftSchema).max(MAX_SOURCES),
  sourceOverrides: cssSourceOverridesSchema,
});

export const cssSnippetsRpcContract = defineRpcContract({
  getConfig: {
    input: z.object({}).optional(),
    output: cssSnippetsConfigSchema,
  },
  getSnapshot: {
    input: z.object({}).optional(),
    output: cssSnippetsSnapshotSchema,
  },
  saveConfig: {
    input: saveConfigInputSchema,
    output: cssSnippetsConfigSchema,
  },
  saveSources: {
    input: saveSourcesInputSchema,
    output: cssSnippetsSnapshotSchema,
  },
  refreshSources: {
    input: z.object({}).optional(),
    output: cssSnippetsSnapshotSchema,
  },
  importConfig: {
    input: z.object({ json: z.string().min(2).max(1_000_000) }),
    output: cssSnippetsConfigSchema,
  },
});

export type CssSnippetsRpcHandlers = PluginRpcHandlers<
  typeof cssSnippetsRpcContract
>;
