import { useId } from "react";

import { Button } from "@bb-ui/button";
import { Checkbox } from "@bb-ui/checkbox";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import type {
  ModelOption,
  ProviderOption,
} from "@/components/feature-hub/use-provider-catalog";
import { Z_DIALOG_POPOVER } from "@/components/ui/overlay-layers";

const DEFAULT_VALUE = "__default__";
const REASONING_FALLBACK_LEVELS = ["low", "medium", "high", "max"] as const;

export function formatEffectiveModelChip(input: {
  readonly providerId: string;
  readonly model: string;
  readonly reasoning: string;
  readonly providers?: readonly ProviderOption[];
}): string {
  const parts: string[] = [];
  if (input.providerId.trim().length > 0) {
    const providerName =
      input.providers?.find((p) => p.id === input.providerId)?.name ??
      input.providerId;
    parts.push(providerName);
  }
  if (input.model.trim().length > 0) {
    parts.push(input.model.trim());
  }
  if (input.reasoning.trim().length > 0) {
    parts.push(input.reasoning.trim());
  }
  return parts.length === 0 ? "Model: Default" : parts.join(" · ");
}

/**
 * Compact 2-row provider/reasoning/model selector for Feature Hub dispatch.
 *
 * Uses `@bb-ui/select` so styling matches BB host & third-party skins, disables
 * model selection when Provider is Default (preventing mismatched provider/model
 * pairs), and includes one-click "Save as feature default".
 */
export function DispatchModelFields({
  providerId,
  model,
  reasoning,
  providers,
  models,
  parentSelf,
  canParentSelf,
  policyDirty,
  savingPolicy,
  onProviderChange,
  onModelChange,
  onReasoningChange,
  onParentSelfChange,
  onSaveAsDefault,
}: {
  readonly providerId: string;
  readonly model: string;
  readonly reasoning: string;
  readonly providers: readonly ProviderOption[];
  readonly models: readonly ModelOption[];
  readonly parentSelf: boolean;
  readonly canParentSelf: boolean;
  readonly policyDirty: boolean;
  readonly savingPolicy: boolean;
  readonly onProviderChange: (next: string) => void;
  readonly onModelChange: (next: string) => void;
  readonly onReasoningChange: (next: string) => void;
  readonly onParentSelfChange: (next: boolean) => void;
  readonly onSaveAsDefault: () => void;
}) {
  const modelControlId = useId();
  const hasProvider = providerId.trim().length > 0;
  const selectedModelMeta = models.find((m) => m.id === model);
  const reasoningOptions =
    selectedModelMeta && selectedModelMeta.reasoningLevels.length > 0
      ? selectedModelMeta.reasoningLevels
      : REASONING_FALLBACK_LEVELS;

  return (
    <div className="grid gap-1.5 rounded-md border border-border/70 bg-background/60 p-2">
      <div className="grid grid-cols-2 gap-1.5">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-[10px] text-muted-foreground">Provider</span>
          <Select
            value={hasProvider ? providerId : DEFAULT_VALUE}
            onValueChange={(value) => {
              const next = value === DEFAULT_VALUE ? "" : value;
              onProviderChange(next);
              onModelChange("");
            }}
          >
            <SelectTrigger aria-label="Dispatch provider" className="h-6 px-2 text-2xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent
              data-harbor-overlay="dialog-popover"
              data-radix-select-content=""
              className={Z_DIALOG_POPOVER}
            >
              <SelectItem value={DEFAULT_VALUE} className="text-xs">
                BB default
              </SelectItem>
              {providers.map((p) => (
                <SelectItem key={p.id} value={p.id} className="text-xs">
                  {p.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-[10px] text-muted-foreground">Reasoning</span>
          <Select
            value={reasoning.trim().length > 0 ? reasoning : DEFAULT_VALUE}
            onValueChange={(value) =>
              onReasoningChange(value === DEFAULT_VALUE ? "" : value)
            }
          >
            <SelectTrigger aria-label="Dispatch reasoning level" className="h-6 px-2 text-2xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent
              data-harbor-overlay="dialog-popover"
              data-radix-select-content=""
              className={Z_DIALOG_POPOVER}
            >
              <SelectItem value={DEFAULT_VALUE} className="text-xs">
                Default
              </SelectItem>
              {reasoningOptions.map((level) => (
                <SelectItem key={level} value={level} className="text-xs">
                  {level}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="flex min-w-0 flex-col gap-0.5">
        <Label htmlFor={modelControlId} className="text-[10px] font-normal text-muted-foreground">
          Model
        </Label>
        {!hasProvider ? (
          <Input
            id={modelControlId}
            value=""
            disabled
            placeholder="Uses BB default provider model"
            className="h-6 text-2xs"
          />
        ) : models.length > 0 ? (
          <Select
            value={model.trim().length > 0 ? model : DEFAULT_VALUE}
            onValueChange={(value) => onModelChange(value === DEFAULT_VALUE ? "" : value)}
          >
            <SelectTrigger
              id={modelControlId}
              aria-label="Dispatch model"
              className="h-6 px-2 text-2xs"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent
              data-harbor-overlay="dialog-popover"
              data-radix-select-content=""
              className={Z_DIALOG_POPOVER}
            >
              <SelectItem value={DEFAULT_VALUE} className="text-xs">
                Provider default
              </SelectItem>
              {models.map((m) => (
                <SelectItem key={m.id} value={m.id} className="text-xs">
                  {m.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <Input
            id={modelControlId}
            value={model}
            onChange={(e) => onModelChange(e.currentTarget.value)}
            placeholder="Provider default"
            className="h-6 text-2xs"
          />
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
        {canParentSelf ? (
          <Label className="inline-flex cursor-pointer items-center gap-1.5 text-2xs font-normal text-muted-foreground">
            <Checkbox
              checked={parentSelf}
              onCheckedChange={(checked) => onParentSelfChange(checked === true)}
            />
            <span>Child of current thread</span>
          </Label>
        ) : (
          <span />
        )}
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-6 px-2 text-[10.5px]"
          disabled={savingPolicy || !policyDirty}
          onClick={onSaveAsDefault}
        >
          {savingPolicy
            ? "Saving…"
            : policyDirty
              ? "Save as feature default"
              : "Matches default"}
        </Button>
      </div>
    </div>
  );
}
