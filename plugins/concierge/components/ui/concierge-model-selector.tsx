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
import { Switch } from "@bb-ui/switch";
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
 * Formats a concise "provider · model" summary for fallback badges.
 */
export function formatModelFallbackSummary(
  providerId: string | null | undefined,
  model?: string | null,
): string | undefined {
  if (!providerId) return undefined;
  return model ? `${providerId} · ${model}` : providerId;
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
  const matchedProvider = providers.find((p) => p.id === target.providerId);
  const matchedModel = matchedProvider?.models.find(
    (m) => m.model === target.model,
  );
  const friendly = matchedModel?.displayName?.split("·")[0]?.trim();
  if (friendly) {
    return friendly;
  }
  return (
    target.model
      .replace(/^(?:[^/]+\/)*(?:group|tokenshop|auto)\//iu, "")
      .replace(/\[1m\]/giu, "")
      .trim() || target.model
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
  costGuardedProviders = ["antigravity-cli"],
  autoLabel,
  fallbackSummary,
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
            <Icon name="Sparkles" className="size-3 text-primary" />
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
          "flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/70 bg-muted/20 px-2.5 py-1.5",
          fullWidth ? "w-full" : "sm:justify-start",
        )}
      >
        <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs">
          <span className="shrink-0 text-muted-foreground">
            {isCustom ? t("modelModeCustom") : autoLabel ?? t("modelModeAuto")}
          </span>
          {!isCustom && fallbackSummary ? (
            <Pill variant="secondary" size="sm" className="max-w-full break-all">
              {fallbackSummary}
            </Pill>
          ) : null}
        </div>
        <Switch
          checked={isCustom}
          disabled={disabled || (!isCustom && providers.length === 0)}
          aria-label={isCustom ? t("modelModeCustom") : t("modelModeAuto")}
          onCheckedChange={(checked) => {
            if (!checked) {
              onChange({ providerId: null, model: null, reasoning: null });
              return;
            }
            const next = pickInitialCustomSelection(
              providers,
              costGuardedProviders,
            );
            if (next) onChange(next);
          }}
        />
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
                "w-full justify-between rounded-md border border-border/70 bg-background/60",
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
              <Pill variant="outline" className="gap-1.5">
                <ConciergeProviderIcon
                  providerId={value.providerId}
                  className="size-3.5 shrink-0"
                />
                <span>{value.providerId}</span>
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
