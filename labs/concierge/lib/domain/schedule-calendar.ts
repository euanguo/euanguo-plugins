import { CronExpressionParser } from "cron-parser";
import type { RoutineDto } from "../schemas/concierge.ts";

export interface CalendarOccurrence {
  readonly routine: RoutineDto;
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

export function buildMonthGridDays(year: number, monthZeroBased: number): Array<{
  readonly dayKey: string;
  readonly dateNumber: number;
  readonly inCurrentMonth: boolean;
}> {
  const firstOfMonth = new Date(year, monthZeroBased, 1);
  const startOffset = firstOfMonth.getDay(); // 0 = Sunday
  const gridStart = new Date(year, monthZeroBased, 1 - startOffset);
  const cells: Array<{
    dayKey: string;
    dateNumber: number;
    inCurrentMonth: boolean;
  }> = [];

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
      inCurrentMonth: cellDate.getMonth() === monthZeroBased,
    });
  }
  return cells;
}

export function expandRoutineOccurrencesInRange(
  routines: readonly RoutineDto[],
  rangeStartMs: number,
  rangeEndMs: number,
  maxPerRoutine = 62,
): CalendarOccurrence[] {
  const occurrences: CalendarOccurrence[] = [];

  for (const routine of routines) {
    if (!routine.enabled) continue;

    if (routine.scheduleKind === "once") {
      const target = routine.runOnceAt ?? routine.nextRunAt;
      if (target !== null && target >= rangeStartMs && target <= rangeEndMs) {
        occurrences.push({
          routine,
          timestamp: target,
          dayKey: formatLocalDayKey(target),
          timeLabel: formatTimeHHMM(target),
        });
      }
      continue;
    }

    const expr = routine.cron.trim();
    if (!expr) continue;
    try {
      const interval = CronExpressionParser.parse(expr, {
        currentDate: new Date(rangeStartMs - 1_000),
        endDate: new Date(rangeEndMs),
        tz: routine.timezone || undefined,
      });
      for (let i = 0; i < maxPerRoutine; i += 1) {
        if (!interval.hasNext()) break;
        const ts = interval.next().getTime();
        if (ts > rangeEndMs) break;
        if (ts >= rangeStartMs) {
          occurrences.push({
            routine,
            timestamp: ts,
            dayKey: formatLocalDayKey(ts),
            timeLabel: formatTimeHHMM(ts),
          });
        }
      }
    } catch {
      // Ignore malformed cron expression when rendering calendar grid
    }
  }

  occurrences.sort((a, b) => a.timestamp - b.timestamp);
  return occurrences;
}
