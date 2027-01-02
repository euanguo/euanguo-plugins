/**
 * Shared Captain header control strip for both `Feature Hub -> Threads` and
 * standalone `CaptainPanel`.
 *
 * Implements AI-UX Iron Law #4 (4-Step Safe-Data Failure Recovery) whenever
 * the Captain is `paused`:
 * 1. Reassure code, worktrees, and crew threads are untouched
 * 2. Show plain-language pause reason
 * 3. Present one clear primary CTA (`Resume`) + subtle `Handoff`
 * 4. Offer collapsible local-time wake history fetched on expand
 */
import { useRef, useState } from "react";
import { toast } from "sonner";

import { Alert, AlertDescription, AlertTitle } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@bb-ui/collapsible";
import { Icon } from "@bb-ui/icon";
import {
  formatCaptainPausedReason,
  truncateCaptainStatus,
  useCaptainMutations,
} from "@/hooks/use-captain";
import type {
  CaptainRecord,
  CaptainWakeLogRecord,
  CaptainWakeOutcome,
} from "@/lib/domain/captain";
import { errorMessage } from "@/lib/domain/rpc-error";
import { cn } from "@/lib/ui/utils";

function wakeOutcomeLabel(outcome: CaptainWakeOutcome): string {
  switch (outcome) {
    case "sent":
      return "Delivered";
    case "queued":
      return "Queued";
    case "skipped_paused":
      return "Skipped (paused)";
    case "skipped_stopped":
      return "Skipped (stopped)";
    case "tripped_breaker":
      return "Breaker tripped";
    case "error":
      return "Send error";
  }
}

export function CaptainHeaderStripView({
  captain,
  captainTitle,
  memberCount,
  busyAction,
  wakeLogs,
  wakeLogsOpen,
  wakeLogsLoading,
  wakeLogsError,
  onToggleWakeLogs,
  onHandoff,
  onStopAll,
  onResume,
  compact = false,
}: {
  readonly captain: CaptainRecord;
  readonly captainTitle: string;
  readonly memberCount: number;
  readonly busyAction: "stop" | "resume" | null;
  readonly wakeLogs: readonly CaptainWakeLogRecord[];
  readonly wakeLogsOpen: boolean;
  readonly wakeLogsLoading: boolean;
  readonly wakeLogsError: string | null;
  readonly onToggleWakeLogs: (nextOpen: boolean) => void;
  readonly onHandoff: () => void;
  readonly onStopAll: () => void;
  readonly onResume: () => void;
  readonly compact?: boolean;
}) {
  const shortStatus = truncateCaptainStatus(captain.statusText, 35);

  if (captain.state === "paused") {
    return (
      <section
        data-harbor-captain-header="paused"
        className={cn("space-y-2 border-b border-border px-3 py-2.5", compact && "px-2.5 py-2")}
      >
        <Alert className="harbor-captain-border harbor-captain-surface space-y-2 px-3 py-2.5">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <Icon
                  name="Compass"
                  className="harbor-captain-text size-3.5 shrink-0"
                  aria-hidden
                />
                <AlertTitle className="mb-0 text-xs font-semibold text-foreground">
                  {captainTitle} is paused
                </AlertTitle>
                <Badge variant="outline" className="harbor-captain-badge">
                  Paused
                </Badge>
              </div>
              <AlertDescription className="space-y-0.5 text-xs leading-snug text-foreground/90">
                <p>Code, worktrees, and crew threads are untouched.</p>
                <p className="text-muted-foreground">
                  {formatCaptainPausedReason(captain.pausedReason)}
                </p>
              </AlertDescription>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              disabled={busyAction !== null}
              onClick={onResume}
            >
              <Icon name="Play" className="size-3.5" aria-hidden />
              {busyAction === "resume" ? "Resuming…" : "Resume"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busyAction !== null}
              onClick={onHandoff}
            >
              Handoff
            </Button>
          </div>

          <Collapsible open={wakeLogsOpen} onOpenChange={onToggleWakeLogs}>
            <CollapsibleTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-muted-foreground hover:text-foreground"
              >
                <Icon
                  name={wakeLogsOpen ? "ChevronDown" : "ChevronRight"}
                  className="size-3"
                  aria-hidden
                />
                Wake history
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent className="pt-1.5">
              <div className="rounded-md border border-border/70 bg-background/90 px-2.5 py-2 text-[11px] text-muted-foreground">
                {wakeLogsLoading ? (
                  <p>Loading wake history…</p>
                ) : wakeLogsError ? (
                  <p role="alert" className="text-destructive">
                    {wakeLogsError}
                  </p>
                ) : wakeLogs.length === 0 ? (
                  <p>No wake events recorded yet for this Captain.</p>
                ) : (
                  <ul className="space-y-1.5">
                    {wakeLogs.slice(0, 12).map((entry) => (
                      <li
                        key={entry.id}
                        className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border/40 pb-1 last:border-b-0 last:pb-0"
                      >
                        <div className="min-w-0 flex-1">
                          <span className="font-medium text-foreground">
                            {wakeOutcomeLabel(entry.outcome)}
                          </span>
                          <span className="ml-1.5 tabular-nums">
                            ({entry.batchSize} {entry.batchSize === 1 ? "item" : "items"})
                          </span>
                          {entry.detail ? (
                            <span className="block truncate text-[10.5px] text-muted-foreground">
                              {entry.detail}
                            </span>
                          ) : null}
                        </div>
                        <span className="shrink-0 tabular-nums text-[10.5px]">
                          {new Date(entry.triggeredAt).toLocaleTimeString()}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </CollapsibleContent>
          </Collapsible>
        </Alert>
      </section>
    );
  }

  return (
    <section
      data-harbor-captain-header="active"
      className={cn(
        "flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2",
        compact && "px-2.5 py-1.5",
      )}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <Badge variant="outline" className="harbor-captain-badge shrink-0 gap-1">
          <Icon name="Compass" className="size-3" aria-hidden />
          Captain
        </Badge>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-xs font-semibold text-foreground">
              {captainTitle}
            </span>
            <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
              {memberCount} crew
            </span>
          </div>
          {shortStatus ? (
            <p
              className="truncate text-[11px] text-muted-foreground"
              title={captain.statusText ?? undefined}
            >
              {shortStatus}
            </p>
          ) : null}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busyAction !== null}
          onClick={onHandoff}
        >
          Handoff
        </Button>
        <Button
          type="button"
          variant="destructive"
          size="sm"
          disabled={busyAction !== null}
          onClick={onStopAll}
        >
          {busyAction === "stop" ? "Stopping…" : "Stop all"}
        </Button>
      </div>
    </section>
  );
}

export function CaptainHeaderStrip({
  captain,
  captainTitle,
  memberCount,
  onHandoff,
  onStopped,
  compact = false,
}: {
  readonly captain: CaptainRecord;
  readonly captainTitle: string;
  readonly memberCount: number;
  readonly onHandoff: () => void;
  readonly onStopped?: () => void;
  readonly compact?: boolean;
}) {
  const mutations = useCaptainMutations();
  const [busyAction, setBusyAction] = useState<"stop" | "resume" | null>(null);
  const [wakeLogsOpen, setWakeLogsOpen] = useState(false);
  const [wakeLogs, setWakeLogs] = useState<readonly CaptainWakeLogRecord[]>([]);
  const [wakeLogsLoading, setWakeLogsLoading] = useState(false);
  const [wakeLogsError, setWakeLogsError] = useState<string | null>(null);
  const wakeLogSeqRef = useRef(0);

  const handleToggleWakeLogs = (nextOpen: boolean) => {
    setWakeLogsOpen(nextOpen);
    if (!nextOpen) {
      wakeLogSeqRef.current += 1;
      setWakeLogsLoading(false);
      return;
    }
    const seq = ++wakeLogSeqRef.current;
    const targetCaptainId = captain.threadId;
    setWakeLogsLoading(true);
    setWakeLogsError(null);
    void mutations
      .listWakeLog(targetCaptainId)
      .then((logs) => {
        if (seq !== wakeLogSeqRef.current) return;
        setWakeLogs(logs);
      })
      .catch((caught: unknown) => {
        if (seq !== wakeLogSeqRef.current) return;
        setWakeLogsError(errorMessage(caught, "Could not load wake history."));
      })
      .finally(() => {
        if (seq === wakeLogSeqRef.current) setWakeLogsLoading(false);
      });
  };

  const handleStopAll = async () => {
    if (busyAction !== null) return;
    setBusyAction("stop");
    try {
      const result = await mutations.stopAll(captain.threadId);
      if (result.failed.length > 0) {
        toast.error(
          `Paused Captain; stopped ${result.stopped.length}, failed ${result.failed.length}.`,
        );
      } else {
        toast.success(`Paused Captain and stopped ${result.stopped.length} crew.`);
      }
      onStopped?.();
    } catch (caught: unknown) {
      toast.error(errorMessage(caught, "Could not stop Captain crew."));
    } finally {
      setBusyAction(null);
    }
  };

  const handleResume = async () => {
    if (busyAction !== null) return;
    setBusyAction("resume");
    try {
      await mutations.resume(captain.threadId);
      toast.success("Captain resumed.");
    } catch (caught: unknown) {
      toast.error(errorMessage(caught, "Could not resume Captain."));
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <CaptainHeaderStripView
      captain={captain}
      captainTitle={captainTitle}
      memberCount={memberCount}
      busyAction={busyAction}
      wakeLogs={wakeLogs}
      wakeLogsOpen={wakeLogsOpen}
      wakeLogsLoading={wakeLogsLoading}
      wakeLogsError={wakeLogsError}
      onToggleWakeLogs={handleToggleWakeLogs}
      onHandoff={onHandoff}
      onStopAll={() => void handleStopAll()}
      onResume={() => void handleResume()}
      compact={compact}
    />
  );
}
