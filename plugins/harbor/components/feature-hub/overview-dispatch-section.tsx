import { useEffect, useId, useState } from "react";
import { toast } from "sonner";

import { useProviderCatalog } from "@/components/feature-hub/use-provider-catalog";
import { Button } from "@bb-ui/button";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import type { FeaturesApi } from "@/hooks/use-harbor-mutations";
import { errorMessage } from "@/lib/domain/rpc-error";

const REASONING_LEVELS = ["low", "medium", "high", "max"] as const;

export function OverviewDispatchSection({
  featureId,
  api,
}: {
  readonly featureId: string;
  readonly api: FeaturesApi;
}) {
  const saved = api.policyOf(featureId);
  const modelControlId = useId();
  const [expanded, setExpanded] = useState(false);
  const [provider, setProvider] = useState(saved.defaultProvider ?? "");
  const [model, setModel] = useState(saved.defaultModel ?? "");
  const [reasoning, setReasoning] = useState(saved.defaultReasoning ?? "");
  const [autoAttachBrief, setAutoAttachBrief] = useState(saved.autoAttachBrief);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setProvider(saved.defaultProvider ?? "");
    setModel(saved.defaultModel ?? "");
    setReasoning(saved.defaultReasoning ?? "");
    setAutoAttachBrief(saved.autoAttachBrief);
  }, [
    featureId,
    saved.autoAttachBrief,
    saved.defaultModel,
    saved.defaultProvider,
    saved.defaultReasoning,
  ]);

  const { providers, models } = useProviderCatalog(provider.trim() || null, expanded);
  const selectedModelMeta = models.find((m) => m.id === model);
  const reasoningOptions =
    selectedModelMeta && selectedModelMeta.reasoningLevels.length > 0
      ? selectedModelMeta.reasoningLevels
      : REASONING_LEVELS;

  const dirty =
    (provider.trim() || null) !== saved.defaultProvider ||
    (model.trim() || null) !== saved.defaultModel ||
    (reasoning.trim() || null) !== saved.defaultReasoning ||
    autoAttachBrief !== saved.autoAttachBrief;

  const summary =
    saved.defaultProvider || saved.defaultModel
      ? [saved.defaultProvider, saved.defaultModel, saved.defaultReasoning]
          .filter(Boolean)
          .join(" · ")
      : "BB default";

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    try {
      await api.saveDispatchPolicy(featureId, {
        defaultProvider: provider.trim() || null,
        defaultModel: model.trim() || null,
        defaultReasoning: reasoning.trim() || null,
        autoAttachBrief,
      });
      toast.success("Saved feature dispatch defaults.");
    } catch (caught: unknown) {
      toast.error(errorMessage(caught, "Could not save dispatch defaults."));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section
      aria-label="Dispatch defaults"
      className="rounded-md border border-border bg-muted/15"
    >
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
        className="flex w-full items-center justify-between gap-2 px-2.5 py-2 text-left hover:bg-muted/35"
      >
        <span className="flex items-center gap-1.5 text-2xs font-medium text-foreground">
          <Icon
            name={expanded ? "ChevronDown" : "ChevronRight"}
            className="size-3 text-muted-foreground"
            aria-hidden
          />
          <Icon name="SlidersHorizontal" className="size-3 text-muted-foreground" aria-hidden />
          <span>Dispatch Defaults</span>
        </span>
        <span className="max-w-[14rem] truncate font-mono text-[10px] text-muted-foreground">
          {summary}
        </span>
      </button>

      {expanded ? (
        <div className="flex flex-col gap-2 border-t border-border/80 px-2.5 py-2.5">
          <div className="grid grid-cols-2 gap-2">
            <label className="flex min-w-0 flex-col gap-1 text-[10px] text-muted-foreground">
              <span>Provider</span>
              <select
                aria-label="Default provider"
                value={provider}
                onChange={(e) => {
                  setProvider(e.target.value);
                  setModel("");
                }}
                className="h-7 min-w-0 rounded-md border border-border bg-background px-2 text-2xs text-foreground"
              >
                <option value="">Default</option>
                {providers.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.name}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex min-w-0 flex-col gap-1 text-[10px] text-muted-foreground">
              <span>Reasoning</span>
              <select
                aria-label="Default reasoning level"
                value={reasoning}
                onChange={(e) => setReasoning(e.target.value)}
                className="h-7 min-w-0 rounded-md border border-border bg-background px-2 text-2xs text-foreground"
              >
                <option value="">Default</option>
                {reasoningOptions.map((level) => (
                  <option key={level} value={level}>
                    {level}
                  </option>
                ))}
              </select>
            </label>

            <div className="col-span-2 flex min-w-0 flex-col gap-1 text-[10px] text-muted-foreground">
              <label htmlFor={modelControlId}>Model</label>
              {models.length > 0 ? (
                <select
                  id={modelControlId}
                  aria-label="Default model"
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  className="h-7 min-w-0 rounded-md border border-border bg-background px-2 text-2xs text-foreground"
                >
                  <option value="">Default</option>
                  {models.map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {entry.name}
                    </option>
                  ))}
                </select>
              ) : (
                <Input
                  id={modelControlId}
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  placeholder="Default"
                  className="h-7 text-2xs"
                />
              )}
            </div>
          </div>

          <div className="flex items-start justify-between gap-2 pt-0.5">
            <label className="inline-flex cursor-pointer items-start gap-1.5 text-2xs leading-snug text-muted-foreground">
              <input
                type="checkbox"
                checked={autoAttachBrief}
                onChange={(e) => setAutoAttachBrief(e.target.checked)}
                className="mt-0.5 size-3.5 shrink-0 rounded border-border accent-primary"
              />
              <span>Auto-attach brief &amp; confirmed decisions on dispatch</span>
            </label>

            <Button
              type="button"
              size="sm"
              className="h-6 shrink-0 px-2.5 text-2xs"
              disabled={!dirty || saving}
              onClick={() => void handleSave()}
            >
              {saving ? "Saving…" : "Save defaults"}
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
