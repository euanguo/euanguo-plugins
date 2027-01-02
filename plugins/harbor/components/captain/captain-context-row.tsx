/**
 * Compact Captain summary rows for `experimental_threadContextCardRow` and
 * `experimental_threadInfoRow`. Returns `null` when Captain mode is disabled
 * or the thread is not an active/paused Captain.
 */
import { useMemo } from "react";
import {
  experimental_DetailRow as DetailRow,
  type ExperimentalThreadContextCardProps,
  type ExperimentalThreadInfoProps,
  experimental_ThreadContextCardRow as ThreadContextCardRow,
  experimental_useSidebarThreads as useSidebarThreads,
} from "@get-bb/plugin-sdk/app";

import { truncateCaptainStatus, useCaptainState } from "@/hooks/use-captain";

interface CaptainRowSummary {
  readonly stateLabel: string;
  readonly statusShort: string | null;
  readonly crewLabel: string;
  readonly crossProjectLabel: string | null;
  readonly label: string;
  readonly trailing: string;
  readonly tooltip: string;
}

function useCaptainRowSummary(threadId: string): CaptainRowSummary | null {
  const captainState = useCaptainState();
  const { threads } = useSidebarThreads();

  return useMemo(() => {
    if (!captainState.settings.enabled) return null;
    const captain = captainState.captainOfThread(threadId);
    if (captain === undefined) return null;

    const crew = captainState.crewOfCaptain(threadId);
    const threadById = new Map(threads.map((t) => [t.id, t]));
    const projects = new Set<string>();
    for (const member of crew) {
      const row = threadById.get(member.crewThreadId);
      if (row) projects.add(row.projectId);
    }

    const stateLabel = captain.state === "paused" ? "Paused" : "Active";
    const statusShort = truncateCaptainStatus(captain.statusText, 35);
    const crewLabel = `${crew.length} crew`;
    const crossProjectLabel =
      projects.size >= 2 ? `${projects.size} projects` : null;

    const trailingParts = [crewLabel];
    if (crossProjectLabel) trailingParts.push(crossProjectLabel);

    const label = statusShort
      ? `Captain (${stateLabel}) · ${statusShort}`
      : `Captain (${stateLabel})`;
    const tooltip = [
      `Captain status: ${stateLabel}`,
      captain.statusText ?? undefined,
      `${crewLabel}${crossProjectLabel ? ` across ${crossProjectLabel}` : ""}`,
    ]
      .filter(Boolean)
      .join(" — ");

    return {
      stateLabel,
      statusShort,
      crewLabel,
      crossProjectLabel,
      label,
      trailing: trailingParts.join(" · "),
      tooltip,
    };
  }, [captainState, threadId, threads]);
}

export function CaptainContextCardRow({
  threadId,
}: ExperimentalThreadContextCardProps) {
  const summary = useCaptainRowSummary(threadId);
  if (summary === null) return null;

  return (
    <ThreadContextCardRow
      icon="Compass"
      label={summary.label}
      trailing={summary.trailing}
      title={summary.tooltip}
    />
  );
}

export function CaptainInfoRow({ threadId }: ExperimentalThreadInfoProps) {
  const summary = useCaptainRowSummary(threadId);
  if (summary === null) return null;

  return (
    <DetailRow icon="Compass" label="Captain">
      <span className="inline-flex max-w-full min-w-0 flex-wrap items-center gap-1.5 text-xs">
        <span className="harbor-captain-text font-medium">{summary.stateLabel}</span>
        {summary.statusShort ? (
          <span className="truncate text-muted-foreground" title={summary.tooltip}>
            · {summary.statusShort}
          </span>
        ) : null}
        <span className="shrink-0 tabular-nums text-muted-foreground">
          · {summary.trailing}
        </span>
      </span>
    </DetailRow>
  );
}
