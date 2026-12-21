import type {
  defineRpcContract as SdkDefineRpcContract,
  PluginRpcHandlers,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  CROSS_THREAD_POLICIES,
  DEFAULT_DHASH_THRESHOLD,
  DEFAULT_MAX_ASSETS,
  MAX_ANNOTATION_ITEMS,
  OUTPUT_MODES,
} from "./constants.ts";

const defineRpcContract: typeof SdkDefineRpcContract = ((
  contract: Parameters<typeof SdkDefineRpcContract>[0],
) => contract) as typeof SdkDefineRpcContract;

const trimmedIdSchema = z.string().trim().min(1).max(256);
const trimmedNullableIdSchema = z
  .string()
  .trim()
  .max(256)
  .nullable()
  .transform((value) => (value && value.length > 0 ? value : null));
const trimmedScopeKeySchema = z.string().trim().min(1).max(512);

export const outputModeSchema = z.enum(OUTPUT_MODES);
export const crossThreadPolicySchema = z.enum(CROSS_THREAD_POLICIES);
export const saveScopeSchema = z.enum(["auto", "project", "thread"]);

export const sourceKindSchema = z.enum([
  "markdown",
  "attachment",
  "file-preview",
  "git-diff",
  "tool-output",
  "gallery",
  "unknown",
]);

export const imageFingerprintInputSchema = z.object({
  contentHash: z
    .string()
    .regex(/^[a-f0-9]{64}$/u)
    .nullable(),
  dHash: z
    .string()
    .regex(/^[a-f0-9]{16}$/u)
    .nullable(),
  canonicalPath: z.string().max(2048).nullable(),
  weakUrlKey: z.string().max(2048).nullable(),
  fileName: z.string().max(512).nullable(),
  width: z.number().int().positive().max(32768).nullable(),
  height: z.number().int().positive().max(32768).nullable(),
  frameTimestampMs: z.number().nonnegative().nullable(),
  mimeType: z.string().max(128).nullable(),
  isCorsTainted: z.boolean(),
});

export const imageOriginRefSchema = z.object({
  threadId: z.string().max(256).nullable(),
  sourceKind: sourceKindSchema,
  pathOrUrl: z.string().max(2048).nullable(),
  fileName: z.string().max(512).nullable(),
  seenAt: z.number().int().nonnegative(),
});

export const normalizedAnnotationItemSchema = z.object({
  id: z.string().min(1).max(128),
  order: z.number().int().nonnegative(),
  kind: z.enum([
    "step",
    "comment",
    "text",
    "circle",
    "rectangle",
    "arrow",
    "line",
    "draw",
    "redact",
    "other",
  ]),
  x: z.number().finite(),
  y: z.number().finite(),
  w: z.number().finite(),
  h: z.number().finite(),
  color: z.string().max(64).nullable(),
  text: z.string().max(4000).nullable(),
});

export const imageAnnotationAssetSchema = z.object({
  assetKey: trimmedIdSchema,
  scopeKey: trimmedScopeKeySchema,
  projectId: trimmedIdSchema,
  threadId: trimmedNullableIdSchema,
  contentHash: z.string().max(128).nullable(),
  dHash: z.string().max(32).nullable(),
  aspectRatio: z.number().positive().nullable(),
  sceneAspectRatio: z.number().positive().nullable().optional(),
  width: z.number().int().positive().nullable(),
  height: z.number().int().positive().nullable(),
  mimeType: z.string().max(128).nullable(),
  frameTimestampMs: z.number().nonnegative().nullable(),
  canonicalPath: z.string().max(2048).nullable(),
  weakUrlKey: z.string().max(2048).nullable(),
  isWeakBinding: z.boolean(),
  fileName: z.string().max(512).nullable(),
  aliases: z.array(z.string().max(2048)),
  originRefs: z.array(imageOriginRefSchema),
  editorStateJson: z.record(z.string(), z.unknown()),
  items: z.array(normalizedAnnotationItemSchema).max(MAX_ANNOTATION_ITEMS),
  revision: z.number().int().nonnegative(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
});

export const imageMatchResultSchema = z.object({
  kind: z.enum(["exact", "similar", "path_overwritten", "weak_url", "none"]),
  asset: imageAnnotationAssetSchema.nullable(),
  hammingDistance: z.number().int().min(0).max(64).nullable(),
  isCrossThread: z.boolean(),
  reason: z.string(),
});

export const settingsSchema = z.object({
  version: z.literal(1),
  defaultOutputMode: outputModeSchema,
  crossThreadPolicy: crossThreadPolicySchema,
  dHashThreshold: z.number().int().min(0).max(16).default(DEFAULT_DHASH_THRESHOLD),
  maxAssets: z.number().int().min(20).max(2000).default(DEFAULT_MAX_ASSETS),
  retainUnsentDrafts: z.boolean(),
  includeTextQuote: z.boolean().default(false),
  degraded: z.boolean().optional(),
  updatedAt: z.number().int().nonnegative(),
});

export const updateSettingsInputSchema = z.object({
  defaultOutputMode: outputModeSchema.optional(),
  crossThreadPolicy: crossThreadPolicySchema.optional(),
  dHashThreshold: z.number().int().min(0).max(16).optional(),
  maxAssets: z.number().int().min(20).max(2000).optional(),
  retainUnsentDrafts: z.boolean().optional(),
  includeTextQuote: z.boolean().optional(),
});

export const matchInputSchema = z.object({
  projectId: trimmedIdSchema,
  threadId: trimmedNullableIdSchema,
  fingerprint: imageFingerprintInputSchema,
  sourceKind: sourceKindSchema.optional(),
});

export const saveInputSchema = z.object({
  projectId: trimmedIdSchema,
  threadId: trimmedNullableIdSchema,
  fingerprint: imageFingerprintInputSchema,
  sourceKind: sourceKindSchema.optional(),
  scope: saveScopeSchema.optional(),
  scopeKey: trimmedScopeKeySchema.optional(),
  sceneAspectRatio: z.number().positive().nullable().optional(),
  editorStateJson: z.record(z.string(), z.unknown()),
  items: z.array(normalizedAnnotationItemSchema).max(MAX_ANNOTATION_ITEMS),
  expectedRevision: z.number().int().nonnegative().optional(),
});

export const migrateInputSchema = z.object({
  projectId: trimmedIdSchema,
  threadId: trimmedNullableIdSchema,
  sourceAssetKey: trimmedIdSchema,
  sourceScopeKey: trimmedScopeKeySchema.optional(),
  targetFingerprint: imageFingerprintInputSchema,
  targetScope: saveScopeSchema.optional(),
  sourceKind: sourceKindSchema.optional(),
  expectedRevision: z.number().int().nonnegative().optional(),
});

export const listInputSchema = z.object({
  projectId: trimmedIdSchema.optional(),
  query: z.string().max(256).optional(),
  limit: z.number().int().min(1).max(200).optional(),
});

export const deleteInputSchema = z.object({
  projectId: trimmedIdSchema,
  assetKey: trimmedIdSchema,
  scopeKey: trimmedScopeKeySchema.optional(),
});

export const proxyImageInputSchema = z.object({
  url: z.string().url().max(4096),
});

export const proxyImageOutputSchema = z.object({
  ok: z.boolean(),
  contentType: z.string().nullable(),
  contentHash: z.string().nullable(),
  base64: z.string().nullable(),
  byteLength: z.number().int().nonnegative(),
  error: z.string().nullable(),
});

export const imageMarkupRpcContract = defineRpcContract({
  getSettings: {
    input: z.object({}).optional(),
    output: settingsSchema,
  },
  updateSettings: {
    input: updateSettingsInputSchema,
    output: settingsSchema,
  },
  matchImage: {
    input: matchInputSchema,
    output: imageMatchResultSchema,
  },
  saveAnnotation: {
    input: saveInputSchema,
    output: imageAnnotationAssetSchema,
  },
  migrateAnnotation: {
    input: migrateInputSchema,
    output: imageAnnotationAssetSchema,
  },
  listAssets: {
    input: listInputSchema.optional(),
    output: z.object({
      assets: z.array(imageAnnotationAssetSchema),
      totalCount: z.number().int().nonnegative(),
    }),
  },
  deleteAsset: {
    input: deleteInputSchema,
    output: z.object({ deleted: z.boolean() }),
  },
  clearProjectAssets: {
    input: z.object({ projectId: trimmedIdSchema }),
    output: z.object({ deletedCount: z.number().int().nonnegative() }),
  },
  clearAllAssets: {
    input: z.object({ confirmAll: z.literal(true) }),
    output: z.object({ deletedCount: z.number().int().nonnegative() }),
  },
  proxyImage: {
    input: proxyImageInputSchema,
    output: proxyImageOutputSchema,
  },
});

export type ImageMarkupRpcHandlers = PluginRpcHandlers<
  typeof imageMarkupRpcContract
>;
