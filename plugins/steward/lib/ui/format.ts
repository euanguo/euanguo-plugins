import type { StewardItemState, StewardScheduleKind } from "../domain/types.ts";

export function formatRelativeTime(timestampMs: number, nowMs = Date.now()): string {
  const delta = Math.max(0, nowMs - timestampMs);
  const sec = Math.floor(delta / 1_000);
  if (sec < 45) return "just now";
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const days = Math.floor(hr / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(timestampMs).toISOString().slice(0, 10);
}

export function formatFutureTime(timestampMs: number, nowMs = Date.now()): string {
  const delta = timestampMs - nowMs;
  if (delta <= 0) return "due now";
  const min = Math.round(delta / 60_000);
  if (min < 60) return `in ${Math.max(1, min)}m`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `in ${hr}h`;
  return new Date(timestampMs).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export const STEWARD_STATE_LABELS: Record<StewardItemState, string> = {
  needs_you: "Needs you",
  working: "Working",
  waiting: "Waiting",
  planned: "Planned",
  done: "Done",
  canceled: "Canceled",
};

export const STEWARD_SCHEDULE_KIND_LABELS: Record<StewardScheduleKind, string> = {
  cron: "Recurring",
  once: "One-time",
  event_wait: "Event wait",
  watch_pr: "Watch PR",
};

export function computeSnoozePreset(
  preset: "4h" | "tomorrow9" | "nextWeek",
  nowMs = Date.now(),
): number {
  const d = new Date(nowMs);
  if (preset === "4h") {
    return nowMs + 4 * 60 * 60 * 1_000;
  }
  if (preset === "tomorrow9") {
    const next = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 9, 0, 0, 0);
    return next.getTime();
  }
  const nextWeek = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 7, 9, 0, 0, 0);
  return nextWeek.getTime();
}

export function describeScheduleTiming(schedule: {
  readonly kind: StewardScheduleKind;
  readonly cronExpr: string | null;
  readonly runAt: number | null;
  readonly nextRunAt: number | null;
  readonly enabled?: boolean;
  readonly eventSpec: Record<string, unknown> | null;
}): string {
  if (schedule.kind === "cron") {
    const expr = schedule.cronExpr?.trim() || "cron";
    const next =
      schedule.enabled !== false && schedule.nextRunAt
        ? ` · next ${formatFutureTime(schedule.nextRunAt)}`
        : "";
    return `${expr}${next}`;
  }
  if (schedule.kind === "once") {
    const target = schedule.runAt ?? schedule.nextRunAt;
    return target ? `runs ${formatFutureTime(target)}` : "one-time";
  }
  if (schedule.kind === "watch_pr") {
    const pr = typeof schedule.eventSpec?.prUrl === "string" ? schedule.eventSpec.prUrl : "";
    return pr ? `watching ${pr}` : "watching PR";
  }
  const ev = typeof schedule.eventSpec?.event === "string" ? schedule.eventSpec.event : "event";
  return `waiting on ${ev}`;
}

export const STEWARD_MAX_FORWARD_QUOTE_CHARS = 16_000;

export function truncateForwardQuote(
  text: string,
  maxChars = STEWARD_MAX_FORWARD_QUOTE_CHARS,
): string {
  const trimmed = text.trim();
  const limit = Math.max(1, Math.floor(maxChars));
  if (trimmed.length <= limit) return trimmed;
  return `${trimmed.slice(0, Math.max(0, limit - 1))}…`;
}
