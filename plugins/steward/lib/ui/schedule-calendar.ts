import { CronExpressionParser } from "cron-parser";
import type { StewardScheduleKind } from "../domain/types.ts";

export interface CalendarScheduleInput {
  readonly id: string;
  readonly kind: StewardScheduleKind;
  readonly name: string;
  readonly cronExpr: string | null;
  readonly timezone: string | null;
  readonly runAt: number | null;
  readonly nextRunAt: number | null;
  readonly enabled: boolean;
}

export interface MonthGridCell {
  readonly dayKey: string;
  readonly dateNumber: number;
  readonly inCurrentMonth: boolean;
}

export interface ScheduleOccurrence<
  T extends CalendarScheduleInput = CalendarScheduleInput,
> {
  readonly schedule: T;
  readonly timestamp: number;
  readonly dayKey: string;
  readonly timeLabel: string;
}

export function formatLocalDayKey(ms: number): string {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function formatDayKeyFromParts(
  year: number,
  monthZeroBased: number,
  day: number,
): string {
  return `${year}-${String(monthZeroBased + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function formatTimeHHMM(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/**
 * Build a stable 6-week (42-cell) Sunday-first month grid. Cells outside the
 * target month spill over from adjacent months while retaining real date keys
 * (including leap-year February 29th).
 */
export function buildMonthGridDays(
  year: number,
  monthZeroBased: number,
): MonthGridCell[] {
  const firstOfMonth = new Date(year, monthZeroBased, 1);
  const startOffset = firstOfMonth.getDay();
  const gridStart = new Date(year, monthZeroBased, 1 - startOffset);
  const cells: MonthGridCell[] = [];

  for (let i = 0; i < 42; i += 1) {
    const cellDate = new Date(
      gridStart.getFullYear(),
      gridStart.getMonth(),
      gridStart.getDate() + i,
    );
    cells.push({
      dayKey: formatDayKeyFromParts(
        cellDate.getFullYear(),
        cellDate.getMonth(),
        cellDate.getDate(),
      ),
      dateNumber: cellDate.getDate(),
      inCurrentMonth:
        cellDate.getFullYear() === firstOfMonth.getFullYear() &&
        cellDate.getMonth() === firstOfMonth.getMonth(),
    });
  }
  return cells;
}

function pushOccurrence<T extends CalendarScheduleInput>(
  out: ScheduleOccurrence<T>[],
  schedule: T,
  timestamp: number,
): void {
  out.push({
    schedule,
    timestamp,
    dayKey: formatLocalDayKey(timestamp),
    timeLabel: formatTimeHHMM(timestamp),
  });
}

/**
 * Project upcoming schedule runs onto concrete timestamps inside
 * `[rangeStartMs, rangeEndMs]` for calendar rendering:
 * - `once` / `event_wait` / `watch_pr`: place their concrete `runAt` /
 *   `nextRunAt` timestamp when it falls in range.
 * - `cron`: expand the cron expression inside the visible month range (bounded
 *   per schedule to avoid pathological expressions flooding the grid).
 */
export function expandScheduleOccurrencesInRange<
  T extends CalendarScheduleInput,
>(
  schedules: readonly T[],
  rangeStartMs: number,
  rangeEndMs: number,
  maxPerSchedule = 62,
): ScheduleOccurrence<T>[] {
  const occurrences: ScheduleOccurrence<T>[] = [];

  for (const schedule of schedules) {
    if (!schedule.enabled) continue;

    if (schedule.kind === "once") {
      const target = schedule.runAt ?? schedule.nextRunAt;
      if (
        target !== null &&
        Number.isFinite(target) &&
        target >= rangeStartMs &&
        target <= rangeEndMs
      ) {
        pushOccurrence(occurrences, schedule, target);
      }
      continue;
    }

    if (schedule.kind === "event_wait" || schedule.kind === "watch_pr") {
      const target = schedule.nextRunAt ?? schedule.runAt;
      if (
        target !== null &&
        Number.isFinite(target) &&
        target >= rangeStartMs &&
        target <= rangeEndMs
      ) {
        pushOccurrence(occurrences, schedule, target);
      }
      continue;
    }

    const expr = schedule.cronExpr?.trim() ?? "";
    if (!expr) {
      const target = schedule.nextRunAt ?? schedule.runAt;
      if (
        target !== null &&
        Number.isFinite(target) &&
        target >= rangeStartMs &&
        target <= rangeEndMs
      ) {
        pushOccurrence(occurrences, schedule, target);
      }
      continue;
    }

    try {
      const interval = CronExpressionParser.parse(expr, {
        currentDate: new Date(rangeStartMs - 1_000),
        endDate: new Date(rangeEndMs),
        tz: schedule.timezone || undefined,
      });
      for (let i = 0; i < maxPerSchedule; i += 1) {
        if (!interval.hasNext()) break;
        const ts = interval.next().getTime();
        if (ts > rangeEndMs) break;
        if (ts >= rangeStartMs) {
          pushOccurrence(occurrences, schedule, ts);
        }
      }
    } catch {
      // Ignore malformed cron expressions when projecting the calendar.
    }
  }

  occurrences.sort((a, b) => {
    if (a.timestamp !== b.timestamp) return a.timestamp - b.timestamp;
    return a.schedule.id.localeCompare(b.schedule.id);
  });
  return occurrences;
}
