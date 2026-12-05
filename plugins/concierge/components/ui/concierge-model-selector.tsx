import {
  experimental_ProviderIcon as ProviderIcon,
  experimental_ProviderModelPicker as ProviderModelPicker,
  type ExperimentalProviderModelPickerValue,
  experimental_useProviders,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@bb-ui/button";
import { Icon } from "@bb-ui/icon";
import { Pill } from "@bb-ui/pill";
import { Skeleton } from "@bb-ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@bb-ui/toggle-group";
import { cn } from "../../bb-ui/lib/utils.ts";
import {
  MODEL_PRESET_SPECS,
  resolveModelPresetSelection,
} from "../../lib/domain/machines.ts";
import type {
  ConciergeSettingsDto,
  ProviderCatalogItemDto,
} from "../../lib/schemas/concierge.ts";
import { useConciergeLocale } from "./locale-context.tsx";

export interface ConciergeModelSelection {
  readonly providerId: string | null;
  readonly model: string | null;
  readonly reasoning: string | null;
}

/**
 * Formats a concise "provider · model" summary for fallback metadata.
 */
export function formatModelFallbackSummary(
  providerId: string | null | undefined,
  model?: string | null,
): string | undefined {
  if (!providerId) return undefined;
  return model ? `${providerId} · ${model}` : providerId;
}

const MODEL_TOKEN_CASE: Record<string, string> = {
  deepseek: "DeepSeek",
  claude: "Claude",
  gpt: "GPT",
  glm: "GLM",
  gemini: "Gemini",
  qwen: "Qwen",
  flash: "Flash",
  free: "Free",
  opus: "Opus",
  sonnet: "Sonnet",
  haiku: "Haiku",
  lite: "Lite",
  pro: "Pro",
  max: "Max",
  mini: "Mini",
  nano: "Nano",
  coder: "Coder",
  preview: "Preview",
};

function humanizeModelSlug(rawModel: string): string {
  const stripped = rawModel
    .replace(/^(?:[^/]+\/)*(?:group|tokenshop|auto)\//iu, "")
    .replace(/\[1m\]/giu, "")
    .trim();
  if (!stripped) return rawModel;
  return stripped
    .split("-")
    .filter(Boolean)
    .map((part) => {
      const lower = part.toLowerCase();
      if (MODEL_TOKEN_CASE[lower]) return MODEL_TOKEN_CASE[lower];
      if (/^v\d/iu.test(part)) return `V${part.slice(1)}`;
      return part;
    })
    .join(" ");
}

function normalizeCatalogDisplayName(raw: string | undefined): string | undefined {
  const head = raw?.split("·")[0]?.trim();
  if (!head) return undefined;
  // Normalize slug-shaped display names from provider catalogs (no whitespace, hyphen-delimited)
  if (!/\s/u.test(head) && head.includes("-")) {
    return humanizeModelSlug(head);
  }
  return head;
}

/**
 * Strips verbose routing prefixes and resolves friendly display labels from
 * the provider catalog so headers/capsules never show `provider · auto/...`.
 */
export function formatConciseModelName(
  providers: readonly ProviderCatalogItemDto[],
  providerId: string | null | undefined,
  model: string | null | undefined,
  fallbackLabel = "Auto",
): string {
  const matchedProvider = providerId
    ? providers.find((p) => p.id === providerId)
    : undefined;
  if (model) {
    const matchedModel = matchedProvider?.models.find(
      (m) => m.model === model,
    );
    const friendly = normalizeCatalogDisplayName(matchedModel?.displayName);
    if (friendly) return friendly;
    const humanized = humanizeModelSlug(model);
    if (humanized) return humanized;
  }
  const defaultModel =
    matchedProvider?.models.find((m) => m.isDefault) ??
    matchedProvider?.models[0];
  const defaultFriendly = normalizeCatalogDisplayName(defaultModel?.displayName);
  if (defaultFriendly) return defaultFriendly;
  if (defaultModel?.model) {
    const humanized = humanizeModelSlug(defaultModel.model);
    if (humanized) return humanized;
  }
  return fallbackLabel;
}

function parseFallbackParts(summary: string | undefined): {
  providerId: string | null;
  model: string | null;
} {
  if (!summary) return { providerId: null, model: null };
  const idx = summary.indexOf("·");
  if (idx === -1) {
    return { providerId: summary.trim() || null, model: null };
  }
  const providerId = summary.slice(0, idx).trim() || null;
  const model = summary.slice(idx + 1).trim() || null;
  return { providerId, model };
}

/**
 * Resolves full host provider metadata via `experimental_useProviders` so
 * `experimental_ProviderIcon` always renders real artwork (never fallback `</>`).
 */
export function ConciergeProviderIcon({
  providerId,
  className = "size-3.5 shrink-0",
}: {
  providerId: string;
  className?: string;
}) {
  const { providers: hostProviders } = experimental_useProviders();
  const matched = hostProviders.find((p) => p.id === providerId);
  return (
    <ProviderIcon
      providerKind="agent"
      provider={matched ?? { id: providerId }}
      className={className}
    />
  );
}

function pickInitialCustomSelection(
  providers: readonly ProviderCatalogItemDto[],
  costGuardedProviders: readonly string[],
): ConciergeModelSelection | null {
  const pool = providers.filter((p) => p.available);
  const preferred =
    pool.find((p) => !costGuardedProviders.includes(p.id) && p.models.length > 0) ??
    pool.find((p) => !costGuardedProviders.includes(p.id)) ??
    pool[0] ??
    providers[0];
  if (!preferred) return null;
  const defaultModel =
    preferred.models.find((m) => m.isDefault) ?? preferred.models[0];
  return {
    providerId: preferred.id,
    model: defaultModel?.model ?? null,
    reasoning:
      defaultModel?.defaultReasoningEffort ??
      preferred.reasoningLevels[0]?.id ??
      "high",
  };
}

function formatPresetModelDisplay(
  providers: readonly ProviderCatalogItemDto[],
  target: ConciergeModelSelection | null,
): string {
  if (!target?.model) return "—";
  return formatConciseModelName(
    providers,
    target.providerId,
    target.model,
    target.model,
  );
}

/**
 * Hybrid model selector: preserves Concierge's "Auto / Inherit Default" toggle
 * while delegating concrete provider/model/reasoning selection to BB's native
 * `experimental_ProviderModelPicker`.
 */
export function ConciergeModelSelector({
  value,
  providers,
  costGuardedProviders = ["antigravity-cli", "antigravity-pro"],
  autoLabel,
  fallbackSummary,
  fallbackProviderId,
  fallbackModel,
  onChange,
  disabled = false,
  align = "end",
  fullWidth = false,
  hostId = null,
  showPresets = false,
  settings,
}: {
  value: ConciergeModelSelection;
  providers: readonly ProviderCatalogItemDto[];
  costGuardedProviders?: readonly string[];
  autoLabel?: string;
  fallbackSummary?: string;
  fallbackProviderId?: string | null;
  fallbackModel?: string | null;
  onChange: (next: ConciergeModelSelection) => void;
  disabled?: boolean;
  align?: "start" | "center" | "end";
  fullWidth?: boolean;
  hostId?: string | null;
  showPresets?: boolean;
  settings?: Pick<
    ConciergeSettingsDto,
    | "costGuardedProviders"
    | "defaultFrontDeskProvider"
    | "defaultFrontDeskModel"
    | "defaultFrontDeskReasoning"
  >;
}) {
  const { locale, t } = useConciergeLocale();
  const parsedFallback = parseFallbackParts(fallbackSummary);
  const resolvedFallbackProvider =
    fallbackProviderId ?? parsedFallback.providerId;
  const resolvedFallbackModel = fallbackModel ?? parsedFallback.model;
  const friendlyFallbackLabel = resolvedFallbackProvider
    ? formatConciseModelName(
        providers,
        resolvedFallbackProvider,
        resolvedFallbackModel,
        resolvedFallbackProvider,
      )
    : null;
  const isCustom = Boolean(value.providerId);
  const matchedProvider = value.providerId
    ? providers.find((p) => p.id === value.providerId)
    : undefined;
  const resolvedModel =
    value.model ||
    matchedProvider?.models.find((m) => m.isDefault)?.model ||
    matchedProvider?.models[0]?.model ||
    "";
  const resolvedReasoning =
    value.reasoning ||
    matchedProvider?.models.find((m) => m.model === resolvedModel)
      ?.defaultReasoningEffort ||
    matchedProvider?.reasoningLevels[0]?.id ||
    "high";

  const pickerValue: ExperimentalProviderModelPickerValue | null =
    value.providerId && resolvedModel
      ? {
          providerId: value.providerId,
          model: resolvedModel,
          reasoningLevel: resolvedReasoning,
        }
      : null;

  return (
    <div
      className={cn(
        "flex w-full flex-col gap-2",
        fullWidth ? "" : "sm:w-auto sm:flex-row sm:flex-wrap sm:items-center",
      )}
    >
      {showPresets && providers.length > 0 ? (
        <div className="space-y-1">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
            <Icon name="concierge-sparkles" className="size-3 text-primary" />
            <span>{t("modelPresetsLabel")}</span>
          </div>
          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3">
            {MODEL_PRESET_SPECS.map((preset) => {
              const target = resolveModelPresetSelection({
                preset: preset.id,
                providers,
                settings: settings ?? {
                  costGuardedProviders: [...costGuardedProviders],
                  defaultFrontDeskProvider: null,
                  defaultFrontDeskModel: null,
                  defaultFrontDeskReasoning: null,
                },
              });
              const isSelected = Boolean(
                target &&
                  value.providerId === target.providerId &&
                  value.model === target.model &&
                  (value.reasoning ?? null) === (target.reasoning ?? null),
              );
              return (
                <Button
                  key={preset.id}
                  type="button"
                  size="sm"
                  variant={isSelected ? "secondary" : "outline"}
                  disabled={disabled || !target}
                  className="h-auto w-full flex-row items-center justify-between gap-2 px-2.5 py-2 text-left sm:flex-col sm:items-start sm:justify-start sm:gap-0.5 sm:px-2 sm:py-1.5"
                  onClick={() => {
                    if (target) onChange(target);
                  }}
                >
                  <span className="shrink-0 text-[11px] font-medium leading-tight">
                    {locale === "zh" ? preset.labelZh : preset.labelEn}
                  </span>
                  <span className="min-w-0 truncate text-[10px] font-normal text-muted-foreground sm:w-full">
                    {formatPresetModelDisplay(providers, target)}
                  </span>
                </Button>
              );
            })}
          </div>
        </div>
      ) : null}

      <div
        className={cn(
          "concierge-control-surface space-y-2 rounded-lg border border-border/80 bg-muted/25 px-3 py-2.5",
          fullWidth ? "w-full" : "sm:min-w-[240px]",
        )}
      >
        <ToggleGroup
          type="single"
          value={isCustom ? "custom" : "auto"}
          disabled={disabled}
          onValueChange={(nextMode) => {
            if (nextMode === "auto") {
              onChange({ providerId: null, model: null, reasoning: null });
              return;
            }
            if (nextMode === "custom" && !isCustom) {
              const next = pickInitialCustomSelection(
                providers,
                costGuardedProviders,
              );
              if (next) onChange(next);
            }
          }}
          className="concierge-segmented grid w-full grid-cols-2 rounded-lg border border-border bg-muted/30 p-0.5"
        >
          <ToggleGroupItem value="auto" className="h-8 px-2 text-xs">
            {autoLabel ?? t("modelModeAuto")}
          </ToggleGroupItem>
          <ToggleGroupItem
            value="custom"
            disabled={disabled || (!isCustom && providers.length === 0)}
            className="h-8 px-2 text-xs"
          >
            {t("modelModeCustom")}
          </ToggleGroupItem>
        </ToggleGroup>
        {!isCustom && friendlyFallbackLabel ? (
          <div className="flex min-w-0 items-center gap-1.5 px-0.5 text-xs text-muted-foreground">
            {resolvedFallbackProvider ? (
              <ConciergeProviderIcon
                providerId={resolvedFallbackProvider}
                className="size-3.5 shrink-0"
              />
            ) : null}
            <span className="min-w-0 truncate">{friendlyFallbackLabel}</span>
          </div>
        ) : null}
      </div>

      {isCustom ? (
        pickerValue ? (
          <div className={cn("w-full min-w-0", fullWidth ? "" : "sm:w-auto")}>
            <ProviderModelPicker
              value={pickerValue}
              routing={hostId ? { kind: "host", hostId } : undefined}
              align={align}
              disabled={disabled}
              className={cn(
                "w-full justify-between rounded-md border border-input bg-background/75 text-foreground",
                fullWidth ? "" : "sm:w-auto",
              )}
              onChange={(picked) =>
                onChange({
                  providerId: picked.providerId,
                  model: picked.model,
                  reasoning: picked.reasoningLevel,
                })
              }
            />
          </div>
        ) : (
          <div className="flex items-center gap-2">
            {value.providerId ? (
              <Pill variant="outline">
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <ConciergeProviderIcon
                    providerId={value.providerId}
                    className="size-3.5 shrink-0"
                  />
                  <span className="truncate">{value.providerId}</span>
                </span>
              </Pill>
            ) : (
              <Skeleton className="h-8 w-40" />
            )}
          </div>
        )
      ) : null}
    </div>
  );
}
