import { z } from "zod";

export const STATE_CHANNEL = "model-picker-pro:state";
export const STATE_TAG = "model-picker-pro:state";
export const STATE_CHANGED_EVENT = "bb-model-picker-pro:changed";

export const MAX_FAVORITES = 200;
export const MIN_RECENT_LIMIT = 3;
export const MAX_RECENT_LIMIT = 50;
export const DEFAULT_RECENT_LIMIT = 12;
export const MIN_PINNED_RECENT = 1;
export const MAX_PINNED_RECENT = 12;
export const DEFAULT_PINNED_RECENT = 4;

export const RECENT_LIMIT_CHOICES = [5, 10, 12, 20, 30, 50] as const;
export const PINNED_RECENT_CHOICES = [2, 3, 4, 5, 6, 8, 12] as const;

export const pickerProConfigSchema = z.object({
  version: z.literal(1),
  enabled: z.boolean(),
  favoritesEnabled: z.boolean(),
  recentFirstEnabled: z.boolean(),
  autoOpenTab: z.boolean(),
  maxRecentModels: z.number().int().min(MIN_RECENT_LIMIT).max(MAX_RECENT_LIMIT),
  maxPinnedRecent: z
    .number()
    .int()
    .min(MIN_PINNED_RECENT)
    .max(MAX_PINNED_RECENT)
    .default(DEFAULT_PINNED_RECENT),
  updatedAt: z.number().int().nonnegative(),
});
export type PickerProConfig = z.infer<typeof pickerProConfigSchema>;

export const favoriteModelSchema = z.object({
  providerId: z.string().min(1).max(100),
  model: z.string().min(1).max(300),
  reasoningLevel: z.string().max(100),
  serviceTier: z.string().max(100).optional(),
  addedAt: z.number().int().nonnegative(),
});
export type FavoriteModel = z.infer<typeof favoriteModelSchema>;

export const recentModelSchema = z.object({
  providerId: z.string().min(1).max(100),
  model: z.string().min(1).max(300),
  reasoningLevel: z.string().max(100),
  serviceTier: z.string().max(100).optional(),
  lastUsedAt: z.number().int().nonnegative(),
  useCount: z.number().int().positive(),
});
export type RecentModel = z.infer<typeof recentModelSchema>;

export const reasoningOptionSchema = z.object({
  id: z.string().min(1).max(100),
  label: z.string().min(1).max(100),
});
export type ReasoningOption = z.infer<typeof reasoningOptionSchema>;

export const pickerModelSchema = z.object({
  id: z.string().min(1).max(300),
  displayName: z.string().min(1).max(300),
  routeProviderId: z.string().min(1).max(200).optional(),
  routeProviderLabel: z.string().min(1).max(200).optional(),
  defaultReasoning: z.string().max(100).optional(),
  reasoning: z.array(reasoningOptionSchema).max(50),
});
export type PickerModel = z.infer<typeof pickerModelSchema>;

export const pickerProviderSchema = z.object({
  id: z.string().min(1).max(100),
  displayName: z.string().min(1).max(200),
  brandPrefix: z.string().max(100).optional(),
  showRouteProvider: z.boolean().optional(),
  models: z.array(pickerModelSchema).max(600),
  more: z.array(pickerModelSchema).max(600),
});
export type PickerProvider = z.infer<typeof pickerProviderSchema>;

export const pickerProStateSchema = z.object({
  config: pickerProConfigSchema,
  favorites: z.array(favoriteModelSchema).max(MAX_FAVORITES),
  recentModels: z.array(recentModelSchema).max(MAX_RECENT_LIMIT),
  providers: z.array(pickerProviderSchema).max(100),
});
export type PickerProState = z.infer<typeof pickerProStateSchema>;

export function createDefaultConfig(now = Date.now()): PickerProConfig {
  return {
    version: 1,
    enabled: true,
    favoritesEnabled: true,
    recentFirstEnabled: true,
    autoOpenTab: true,
    maxRecentModels: DEFAULT_RECENT_LIMIT,
    maxPinnedRecent: DEFAULT_PINNED_RECENT,
    updatedAt: Math.max(0, Math.trunc(now)),
  };
}

export function normalizeConfig(
  raw: unknown,
  fallbackNow = Date.now(),
): PickerProConfig {
  const defaults = createDefaultConfig(fallbackNow);
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return defaults;
  }
  const obj = raw as Record<string, unknown>;
  const maxRecentRaw =
    typeof obj.maxRecentModels === "number" && Number.isFinite(obj.maxRecentModels)
      ? Math.trunc(obj.maxRecentModels)
      : defaults.maxRecentModels;
  const maxRecentModels = Math.min(
    MAX_RECENT_LIMIT,
    Math.max(MIN_RECENT_LIMIT, maxRecentRaw),
  );
  const maxPinnedRaw =
    typeof obj.maxPinnedRecent === "number" && Number.isFinite(obj.maxPinnedRecent)
      ? Math.trunc(obj.maxPinnedRecent)
      : defaults.maxPinnedRecent;
  const maxPinnedRecent = Math.min(
    MAX_PINNED_RECENT,
    Math.max(MIN_PINNED_RECENT, maxPinnedRaw),
  );
  const updatedAt =
    typeof obj.updatedAt === "number" && Number.isFinite(obj.updatedAt)
      ? Math.max(0, Math.trunc(obj.updatedAt))
      : defaults.updatedAt;

  return {
    version: 1,
    enabled: typeof obj.enabled === "boolean" ? obj.enabled : defaults.enabled,
    favoritesEnabled:
      typeof obj.favoritesEnabled === "boolean"
        ? obj.favoritesEnabled
        : defaults.favoritesEnabled,
    recentFirstEnabled:
      typeof obj.recentFirstEnabled === "boolean"
        ? obj.recentFirstEnabled
        : defaults.recentFirstEnabled,
    autoOpenTab:
      typeof obj.autoOpenTab === "boolean"
        ? obj.autoOpenTab
        : defaults.autoOpenTab,
    maxRecentModels,
    maxPinnedRecent,
    updatedAt,
  };
}

export function modelComboKey(entry: {
  providerId: string;
  model: string;
}): string {
  return `${entry.providerId}\u0000${entry.model}`;
}

export function capitalizeWord(value: string): string {
  return value.length === 0
    ? value
    : value.charAt(0).toUpperCase() + value.slice(1);
}

export function formatReasoningLabel(
  reasoningId: string,
  model?: PickerModel,
): string {
  if (!reasoningId) return "";
  const matched = model?.reasoning.find((item) => item.id === reasoningId);
  const label = matched?.label?.trim();
  if (!label) return capitalizeWord(reasoningId);
  return label === label.toLowerCase() ? capitalizeWord(label) : label;
}

export function stripBrandPrefix(
  label: string,
  brandPrefix: string | undefined,
): string {
  if (!brandPrefix) return label;
  return label.toLowerCase().startsWith(brandPrefix.toLowerCase())
    ? label.slice(brandPrefix.length).trimStart()
    : label;
}

/**
 * Split trailing parenthetical variant tags (e.g. `Model (Lite)` -> `Model` + `Lite`)
 * using BB's native model row rule.
 */
export function splitModelDisplayTag(label: string): {
  base: string;
  tag: string | null;
} {
  const match = label.match(/^(.*\S)\s*\(([^()]+)\)$/u);
  return match ? { base: match[1]!, tag: match[2]! } : { base: label, tag: null };
}

export function computeShowRouteProvider(
  models: readonly Pick<PickerModel, "routeProviderId">[],
  more: readonly Pick<PickerModel, "routeProviderId">[] = [],
): boolean {
  const firstRoute = (models[0] ?? more[0])?.routeProviderId;
  return (
    models.some((item) => item.routeProviderId !== firstRoute) ||
    more.some((item) => item.routeProviderId !== firstRoute)
  );
}

export function formatModelDisplayLabel(
  model: PickerModel,
  brandPrefix?: string,
  showRouteProvider = true,
): string {
  const base = stripBrandPrefix(model.displayName || model.id, brandPrefix);
  if (!showRouteProvider) return base;
  const qualifier = model.routeProviderLabel ?? model.routeProviderId;
  return qualifier ? `${base} · ${qualifier}` : base;
}
