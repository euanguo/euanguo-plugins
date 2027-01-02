/**
 * Experimental Harbor Captain settings card for `AgentFeaturesPanel`.
 *
 * Uses `@bb-ui/*` primitives exclusively (zero raw `<input>`, `<select>`, or
 * `<label>`). Matches Wave 1's `CAPTAIN_WAKE_MODES` (`coalesced` | `manual`).
 */
import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";

import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import { Switch } from "@bb-ui/switch";
import { useCaptainMutations, useCaptainState } from "@/hooks/use-captain";
import type { AgentAccessTier } from "@/lib/domain/constants";
import {
  MAX_CAPTAIN_CONCURRENCY,
  MIN_CAPTAIN_CONCURRENCY,
  type CaptainSettings,
  type CaptainWakeMode,
} from "@/lib/domain/captain";
import { errorMessage } from "@/lib/domain/rpc-error";

export const CAPTAIN_WAKE_MODE_OPTIONS: readonly {
  readonly value: CaptainWakeMode;
  readonly label: string;
  readonly hint: string;
}[] = [
  {
    value: "coalesced",
    label: "Coalesced",
    hint: "Batches routine crew updates briefly; wakes right away for approvals and failures.",
  },
  {
    value: "manual",
    label: "Manual",
    hint: "Records crew updates in the Captain inbox without waking the Captain automatically.",
  },
];

export function shouldShowCaptainTuningControls(settings: CaptainSettings): boolean {
  return settings.enabled;
}

export function parseBoundedCaptainInt(
  raw: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return fallback;
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function CaptainNumberField({
  id,
  label,
  hint,
  value,
  min,
  max,
  disabled,
  onCommit,
}: {
  readonly id: string;
  readonly label: string;
  readonly hint: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly disabled: boolean;
  readonly onCommit: (next: number) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState(String(value));

  useEffect(() => {
    setDraft(String(value));
  }, [value]);

  const commit = (raw: string) => {
    const next = parseBoundedCaptainInt(raw, value, min, max);
    if (next === value) {
      setDraft(String(value));
      return;
    }
    setDraft(String(next));
    void onCommit(next).then((ok) => {
      if (!ok) setDraft(String(value));
    });
  };

  return (
    <div className="flex flex-wrap items-start justify-between gap-3 py-2.5">
      <div className="min-w-0 flex-1">
        <Label htmlFor={id} className="block text-sm font-medium text-foreground">
          {label}
        </Label>
        <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>
      </div>
      <Input
        id={id}
        type="number"
        min={min}
        max={max}
        disabled={disabled}
        value={draft}
        onChange={(e) => setDraft(e.currentTarget.value)}
        onBlur={(e) => commit(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit(e.currentTarget.value);
        }}
        className="w-28 font-mono tabular-nums"
      />
    </div>
  );
}

export function CaptainSettingsSectionView({
  settings,
  agentTier,
  busy,
  error,
  onPatch,
}: {
  readonly settings: CaptainSettings;
  readonly agentTier: AgentAccessTier;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onPatch: (patch: Partial<CaptainSettings>) => Promise<boolean>;
}) {
  const switchId = useId();
  const maxConcurrencyId = useId();
  const moveSettleId = useId();
  const turnCoalesceId = useId();
  const breakerMaxWakesId = useId();

  return (
    <section
      data-harbor-captain-settings=""
      className="space-y-4 border-t border-border/60 pt-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Label
              htmlFor={switchId}
              className="text-xs font-semibold uppercase tracking-wider text-muted-foreground"
            >
              Captain mode
            </Label>
            <Badge variant="outline" className="harbor-captain-badge">
              Experimental
            </Badge>
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">
            Let a designated Captain thread coordinate spawned and adopted crew threads.
            When off, Harbor registers zero Captain subscriptions, zero Captain tools,
            and zero Captain UI.
          </p>
        </div>

        <Switch
          id={switchId}
          checked={settings.enabled}
          disabled={busy}
          aria-label="Captain mode (Experimental)"
          onCheckedChange={(enabled) => void onPatch({ enabled })}
        />
      </div>

      {agentTier === "read-only" ? (
        <p className="rounded-md border border-border/70 bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
          Agent Sidebar Access is set to Read-only. Captain read-only tools (roster and
          status) are available; dispatch and control require Full control.
        </p>
      ) : agentTier === "off" ? (
        <p className="rounded-md border border-border/70 bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
          Agent Sidebar Access is Off. Captain agent tools stay inactive until you choose
          Read-only or Full control above.
        </p>
      ) : null}

      {shouldShowCaptainTuningControls(settings) ? (
        <div className="space-y-3 rounded-lg border border-border/70 bg-muted/15 p-3">
          <div className="space-y-2">
            <div>
              <p className="text-sm font-medium text-foreground">Wake mode</p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Controls when crew activity wakes the Captain thread.
              </p>
            </div>
            <fieldset
              aria-label="Captain wake mode"
              className="m-0 flex flex-wrap gap-1.5 border-0 p-0"
            >
              {CAPTAIN_WAKE_MODE_OPTIONS.map((option) => {
                const selected = settings.wakeMode === option.value;
                return (
                  <Button
                    key={option.value}
                    type="button"
                    size="sm"
                    disabled={busy}
                    variant={selected ? "default" : "outline"}
                    aria-pressed={selected}
                    onClick={() => {
                      if (!selected) void onPatch({ wakeMode: option.value });
                    }}
                  >
                    {option.label}
                  </Button>
                );
              })}
            </fieldset>
            <p className="text-[11px] text-muted-foreground">
              {
                CAPTAIN_WAKE_MODE_OPTIONS.find((opt) => opt.value === settings.wakeMode)
                  ?.hint
              }
            </p>
          </div>

          <div className="divide-y divide-border/40 border-t border-border/50 pt-1">
            <CaptainNumberField
              id={maxConcurrencyId}
              label="Max concurrent crew"
              hint={`Maximum active crew threads per Captain (${MIN_CAPTAIN_CONCURRENCY}–${MAX_CAPTAIN_CONCURRENCY}).`}
              value={settings.maxConcurrency}
              min={MIN_CAPTAIN_CONCURRENCY}
              max={MAX_CAPTAIN_CONCURRENCY}
              disabled={busy}
              onCommit={(maxConcurrency) => onPatch({ maxConcurrency })}
            />
            <CaptainNumberField
              id={moveSettleId}
              label="Move settle delay (ms)"
              hint="Debounce window after adopting or releasing crew threads (0–60000)."
              value={settings.moveSettleMs}
              min={0}
              max={60_000}
              disabled={busy}
              onCommit={(moveSettleMs) => onPatch({ moveSettleMs })}
            />
            <CaptainNumberField
              id={turnCoalesceId}
              label="Turn coalesce window (ms)"
              hint="Batching delay for routine crew updates and completions (0–120000)."
              value={settings.turnCoalesceMs}
              min={0}
              max={120_000}
              disabled={busy}
              onCommit={(turnCoalesceMs) => onPatch({ turnCoalesceMs })}
            />
            <CaptainNumberField
              id={breakerMaxWakesId}
              label="Breaker max wakes"
              hint="Maximum automatic wakes per window before pausing the Captain (1–100)."
              value={settings.breakerMaxWakes}
              min={1}
              max={100}
              disabled={busy}
              onCommit={(breakerMaxWakes) => onPatch({ breakerMaxWakes })}
            />
          </div>
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </section>
  );
}

export function CaptainSettingsSection({
  agentTier,
}: {
  readonly agentTier: AgentAccessTier;
}) {
  const captainState = useCaptainState();
  const mutations = useCaptainMutations();
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState<string | null>(null);

  const handlePatch = async (patch: Partial<CaptainSettings>): Promise<boolean> => {
    if (busyRef.current) return false;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      await mutations.setSettings(patch);
      return true;
    } catch (caught: unknown) {
      const msg = errorMessage(caught, "Could not update Captain settings.");
      setError(msg);
      toast.error(msg);
      return false;
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  return (
    <CaptainSettingsSectionView
      settings={captainState.settings}
      agentTier={agentTier}
      busy={busy}
      error={error}
      onPatch={handlePatch}
    />
  );
}
