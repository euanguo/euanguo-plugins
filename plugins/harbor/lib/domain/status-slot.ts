import type {
  PluginSidebarThread,
  PluginSidebarThreadIndicator,
} from "@get-bb/plugin-sdk/app";
import { semanticStateToneClass } from "./attention-state.ts";
import { threadIsWorking } from "./inbox.ts";
import { relativeTimeLabel, statusWithDuration } from "./relative-time.ts";
import {
  findSidebarRowItemPlacement,
  type SidebarRowLayout,
} from "./thread-row-layout.ts";

export type StatusDisplay = "dot" | "icon" | "off";
export type RowStatusLabelMode = "smart" | "always" | "off";

export function layoutStatusDisplay(layout: SidebarRowLayout): StatusDisplay {
  const placement = findSidebarRowItemPlacement(layout, "status");
  if (!placement.visible) return "off";
  return placement.form === "icon" ? "icon" : "dot";
}

export function layoutRowStatusLabel(
  layout: SidebarRowLayout,
): RowStatusLabelMode {
  const placement = findSidebarRowItemPlacement(layout, "time");
  if (placement.form === "always") return "always";
  if (placement.form === "time-only") return "off";
  return "smart";
}

export interface ThreadStatus {
  readonly label: string;
  readonly indicator: PluginSidebarThreadIndicator;
  readonly tone: string;
  /** Live work gets a running duration; a verdict or a request does not. */
  readonly showsDuration: boolean;
}

export type ResolvedStatusSlotTone =
  | "primary"
  | "destructive"
  | "warning"
  | "muted"
  | "age"
  | "waiting-age"
  | "failed-age";

export interface ResolvedStatusSlot {
  readonly kind: "badge" | "duration" | "age";
  readonly text: string;
  readonly tooltip: string | null;
  readonly ariaLabel: string | null;
  readonly tone: ResolvedStatusSlotTone;
}

/** Compact elapsed duration label (`<1m`, `5m`, `2h`) without repeating "Working · ". */
export function compactDurationLabel(
  startedAt: number | undefined,
  now: number,
): string {
  if (startedAt === undefined) return "<1m";
  const elapsed = relativeTimeLabel(startedAt, now);
  return elapsed === "now" ? "<1m" : elapsed;
}

/**
 * A readable status for the row. Live work wins over a stale unread-success
 * indicator, while a failure and a raised hand remain higher priority.
 */
export function threadStatus(
  thread: PluginSidebarThread,
): ThreadStatus | null {
  if (
    thread.hasPendingInteraction ||
    thread.indicator === "waiting-for-input"
  ) {
    return {
      label: "Needs you",
      indicator: "waiting-for-input",
      tone: semanticStateToneClass("warning"),
      showsDuration: false,
    };
  }
  if (thread.indicator === "unread-error") {
    return {
      label: "Failed",
      indicator: "unread-error",
      tone: semanticStateToneClass("destructive"),
      showsDuration: false,
    };
  }
  if (threadIsWorking(thread)) {
    return {
      label: "Working",
      indicator: "runtime",
      tone: semanticStateToneClass("primary"),
      showsDuration: true,
    };
  }
  if (thread.isUnread || thread.indicator === "unread-success") {
    return {
      label: "Unread",
      indicator: "unread-success",
      tone: semanticStateToneClass("primary"),
      showsDuration: false,
    };
  }

  switch (thread.indicator) {
    case "draft":
      return {
        label: "Draft",
        indicator: "draft",
        tone: semanticStateToneClass("muted"),
        showsDuration: false,
      };
    case "working-draft":
      return {
        label: "Drafting",
        indicator: "working-draft",
        tone: semanticStateToneClass("primary"),
        showsDuration: true,
      };
    case "workflow":
      return {
        label: "Workflow",
        indicator: "workflow",
        tone: semanticStateToneClass("primary"),
        showsDuration: true,
      };
    case "background-agent":
      return {
        label: "Agent",
        indicator: "background-agent",
        tone: semanticStateToneClass("primary"),
        showsDuration: true,
      };
    case "background-command":
      return {
        label: "Command",
        indicator: "background-command",
        tone: semanticStateToneClass("primary"),
        showsDuration: true,
      };
    case "plan-mode":
      return {
        label: "Planning",
        indicator: "plan-mode",
        tone: semanticStateToneClass("primary"),
        showsDuration: true,
      };
    case "runtime":
      return {
        label: "Working",
        indicator: "runtime",
        tone: semanticStateToneClass("primary"),
        showsDuration: true,
      };
    default:
      return null;
  }
}

/**
 * Pure resolution for a row's trailing status/time slot using Harbor's
 * orthogonal channel rules:
 * - `"off"`: pure relative age (`12m`, `2h`)
 * - `"always"`: legacy explicit status label (e.g. `Unread`, `Working · 5m`, `Needs you`)
 * - `"smart"` (default): avoids repeating states already communicated by the left dot/icon;
 *   unread renders relative age, live work renders compact duration (`<1m`, `5m`),
 *   blocking states render severity-tinted relative age, and hidden left markers (`statusDisplay === "off"`)
 *   or uncolored `Draft` fall back cleanly to readable status text.
 */
export function resolveStatusSlot(input: {
  readonly thread: PluginSidebarThread;
  readonly now: number;
  readonly workingStartedAt: number | undefined;
  readonly statusDisplay: StatusDisplay;
  readonly rowStatusLabel: RowStatusLabelMode;
}): ResolvedStatusSlot {
  const { thread, now, workingStartedAt, statusDisplay, rowStatusLabel } =
    input;
  const status = threadStatus(thread);
  const age = relativeTimeLabel(thread.updatedAt, now);

  if (rowStatusLabel === "off" || status === null) {
    return {
      kind: "age",
      text: age,
      tooltip: null,
      ariaLabel: null,
      tone: "age",
    };
  }

  if (
    rowStatusLabel === "always" ||
    statusDisplay === "off" ||
    status.indicator === "draft"
  ) {
    const label = status.showsDuration
      ? statusWithDuration(status.label, workingStartedAt, now)
      : status.label;
    const tone: ResolvedStatusSlotTone =
      status.indicator === "unread-error"
        ? "destructive"
        : status.indicator === "waiting-for-input"
          ? "warning"
          : status.indicator === "draft"
            ? "muted"
            : "primary";
    const ariaLabel =
      thread.indicatorLabel !== null && thread.indicatorLabel !== label
        ? thread.indicatorLabel
        : null;
    return {
      kind: "badge",
      text: label,
      tooltip: thread.indicatorLabel ?? label,
      ariaLabel,
      tone,
    };
  }

  if (status.showsDuration) {
    const duration = compactDurationLabel(workingStartedAt, now);
    const fullStatus = statusWithDuration(status.label, workingStartedAt, now);
    const detailLabel = thread.indicatorLabel ?? fullStatus;
    return {
      kind: "duration",
      text: duration,
      tooltip: detailLabel,
      ariaLabel: detailLabel,
      tone: "primary",
    };
  }

  if (status.indicator === "waiting-for-input") {
    const detailLabel = thread.indicatorLabel ?? status.label;
    return {
      kind: "age",
      text: age,
      tooltip: `${detailLabel} · ${age}`,
      ariaLabel: `${status.label}, ${age}`,
      tone: "waiting-age",
    };
  }

  if (status.indicator === "unread-error") {
    const detailLabel = thread.indicatorLabel ?? status.label;
    return {
      kind: "age",
      text: age,
      tooltip: `${detailLabel} · ${age}`,
      ariaLabel: `${status.label}, ${age}`,
      tone: "failed-age",
    };
  }

  return {
    kind: "age",
    text: age,
    tooltip: null,
    ariaLabel: null,
    tone: "age",
  };
}
