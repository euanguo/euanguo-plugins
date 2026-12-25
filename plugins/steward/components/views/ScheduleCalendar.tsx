import { useMemo, useState } from "react";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card, CardContent } from "@bb-ui/card";
import { Icon } from "@bb-ui/icon";
import { Pill } from "@bb-ui/pill";
import { useIsCompactViewport } from "../../hooks/use-steward-viewport.ts";
import type { GlobalScheduleItem } from "../../lib/domain/types.ts";
import {
  buildMonthGridDays,
  expandScheduleOccurrencesInRange,
  formatLocalDayKey,
  type ScheduleOccurrence,
} from "../../lib/ui/schedule-calendar.ts";
import { useStewardI18n } from "../../lib/i18n/index.ts";
import { StewardAvatar } from "../ui/StewardAvatar.tsx";

const WEEKDAYS_ZH = ["日", "一", "二", "三", "四", "五", "六"];
const WEEKDAYS_EN = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export interface ScheduleCalendarProps {
  readonly schedules: readonly GlobalScheduleItem[];
  readonly onCreateOnDay?: (dayKey: string) => void;
  readonly onRunSchedule?: (schedule: GlobalScheduleItem) => void;
  readonly runningId?: string | null;
}

export function ScheduleCalendar({
  schedules,
  onCreateOnDay,
  onRunSchedule,
  runningId,
}: ScheduleCalendarProps) {
  const isCompact = useIsCompactViewport();
  const { locale, t } = useStewardI18n();
  const [todayMs] = useState(() => Date.now());
  const todayKey = useMemo(() => formatLocalDayKey(todayMs), [todayMs]);

  const [cursorYear, setCursorYear] = useState(() => new Date(todayMs).getFullYear());
  const [cursorMonth, setCursorMonth] = useState(() => new Date(todayMs).getMonth());
  const [selectedDayKey, setSelectedDayKey] = useState(todayKey);

  const gridDays = useMemo(
    () => buildMonthGridDays(cursorYear, cursorMonth),
    [cursorYear, cursorMonth],
  );

  const rangeBounds = useMemo(() => {
    const first = gridDays[0];
    const last = gridDays[gridDays.length - 1];
    const [fy, fm, fd] = (first?.dayKey ?? todayKey).split("-").map(Number);
    const [ly, lm, ld] = (last?.dayKey ?? todayKey).split("-").map(Number);
    const fallbackYear = new Date(todayMs).getFullYear();
    const startMs = new Date(
      fy || fallbackYear,
      (fm || 1) - 1,
      fd || 1,
      0,
      0,
      0,
      0,
    ).getTime();
    const endMs = new Date(
      ly || fallbackYear,
      (lm || 1) - 1,
      ld || 1,
      23,
      59,
      59,
      999,
    ).getTime();
    return { startMs, endMs };
  }, [gridDays, todayKey, todayMs]);

  const occurrences = useMemo(
    () =>
      expandScheduleOccurrencesInRange(
        schedules,
        rangeBounds.startMs,
        rangeBounds.endMs,
      ),
    [schedules, rangeBounds],
  );

  const byDay = useMemo(() => {
    const map = new Map<string, ScheduleOccurrence<GlobalScheduleItem>[]>();
    for (const occurrence of occurrences) {
      const list = map.get(occurrence.dayKey) ?? [];
      list.push(occurrence);
      map.set(occurrence.dayKey, list);
    }
    return map;
  }, [occurrences]);

  const stepMonth = (delta: number) => {
    const next = new Date(cursorYear, cursorMonth + delta, 1);
    setCursorYear(next.getFullYear());
    setCursorMonth(next.getMonth());
  };

  const monthTitle = `${cursorYear}-${String(cursorMonth + 1).padStart(2, "0")}`;
  const weekdays = locale === "zh" ? WEEKDAYS_ZH : WEEKDAYS_EN;
  const selectedList = byDay.get(selectedDayKey) ?? [];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="icon"
            className="size-8"
            aria-label={t("routines.calendarPrev")}
            onClick={() => stepMonth(-1)}
          >
            <Icon name="ChevronLeft" className="size-4" aria-hidden="true" />
          </Button>
          <span className="min-w-24 text-center text-sm font-semibold tabular-nums">
            {monthTitle}
          </span>
          <Button
            type="button"
            variant="outline"
            size="icon"
            className="size-8"
            aria-label={t("routines.calendarNext")}
            onClick={() => stepMonth(1)}
          >
            <Icon name="ChevronRight" className="size-4" aria-hidden="true" />
          </Button>
        </div>

        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-8 text-xs"
          onClick={() => {
            const now = new Date();
            setCursorYear(now.getFullYear());
            setCursorMonth(now.getMonth());
            setSelectedDayKey(formatLocalDayKey(now.getTime()));
          }}
        >
          {t("routines.calendarToday")}
        </Button>
      </div>

      <Card>
        <CardContent className="p-2 sm:p-3">
          <div className="grid grid-cols-7 gap-1 pb-1.5 text-center text-[11px] font-medium text-muted-foreground">
            {weekdays.map((weekday) => (
              <div key={weekday}>{weekday}</div>
            ))}
          </div>

          <div className="grid grid-cols-7 gap-1">
            {gridDays.map((cell) => {
              const items = byDay.get(cell.dayKey) ?? [];
              const isToday = cell.dayKey === todayKey;
              const isSelected = cell.dayKey === selectedDayKey;
              return (
                <Button
                  key={cell.dayKey}
                  type="button"
                  variant={isSelected ? "secondary" : "ghost"}
                  aria-pressed={isSelected}
                  aria-label={`${cell.dayKey} · ${items.length}`}
                  className={`flex flex-col border p-1 font-normal ${
                    isSelected
                      ? "border-primary/50"
                      : "border-border/40 hover:border-border"
                  } ${
                    isCompact
                      ? "h-12 items-center justify-center gap-1 text-center"
                      : "h-[78px] items-stretch justify-start text-left"
                  } ${cell.inCurrentMonth ? "" : "opacity-40"} ${
                    isToday ? "ring-1 ring-primary" : ""
                  }`}
                  onClick={() => setSelectedDayKey(cell.dayKey)}
                >
                  <div
                    className={`flex items-center ${
                      isCompact ? "justify-center" : "w-full justify-between"
                    }`}
                  >
                    <span
                      className={`text-xs tabular-nums ${
                        isToday ? "font-bold text-primary" : "font-medium"
                      }`}
                    >
                      {cell.dateNumber}
                    </span>
                    {!isCompact && items.length > 0 ? (
                      <span className="text-[10px] text-muted-foreground">
                        {items.length}
                      </span>
                    ) : null}
                  </div>

                  {isCompact ? (
                    items.length > 0 ? (
                      <div className="flex items-center justify-center gap-0.5">
                        {items.slice(0, 3).map((item) => (
                          <span
                            key={`${item.schedule.id}-${item.timestamp}`}
                            className="size-1.5 rounded-full bg-primary"
                          />
                        ))}
                      </div>
                    ) : null
                  ) : (
                    <div className="mt-1 w-full space-y-0.5 overflow-hidden">
                      {items.slice(0, 2).map((item) => (
                        <div
                          key={`${item.schedule.id}-${item.timestamp}`}
                          className="truncate rounded bg-primary/10 px-1 py-0.5 text-[10px] text-foreground"
                        >
                          {item.timeLabel} {item.schedule.name}
                        </div>
                      ))}
                      {items.length > 2 ? (
                        <div className="px-1 text-[10px] text-muted-foreground">
                          +{items.length - 2}
                        </div>
                      ) : null}
                    </div>
                  )}
                </Button>
              );
            })}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="space-y-2.5 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold tabular-nums">
              {t("routines.calendarDayRuns", {
                date: selectedDayKey,
                count: selectedList.length,
              })}
            </span>
            {onCreateOnDay ? (
              <Button
                type="button"
                size="sm"
                className="h-8 gap-1 text-xs"
                disabled={selectedDayKey < todayKey}
                onClick={() => onCreateOnDay(selectedDayKey)}
              >
                <Icon name="Plus" className="size-3.5" aria-hidden="true" />
                {t("routines.calendarCreateOnDay")}
              </Button>
            ) : null}
          </div>

          {selectedList.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {t("routines.calendarNoRuns")}
            </p>
          ) : (
            <div className="space-y-2">
              {selectedList.map((occurrence) => {
                const { schedule } = occurrence;
                return (
                  <div
                    key={`${schedule.id}-${occurrence.timestamp}`}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/70 px-2.5 py-2"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Pill variant="outline" size="sm" className="tabular-nums">
                          {occurrence.timeLabel}
                        </Pill>
                        <span className="truncate text-xs font-medium text-foreground">
                          {schedule.name}
                        </span>
                        <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                          <StewardAvatar
                            name={schedule.stewardName}
                            seed={schedule.stewardSlug}
                            avatar={schedule.stewardAvatar}
                            symbol={schedule.stewardAvatarSymbol}
                            color={schedule.stewardAvatarColor}
                            size="xs"
                            status="none"
                            motion="reduced"
                          />
                          {schedule.stewardName}
                        </span>
                        <Badge variant="secondary" className="text-[10px]">
                          {t(`routines.kinds.${schedule.kind}`)}
                        </Badge>
                        {schedule.quietWhenOk ? (
                          <Pill variant="outline" size="sm">
                            {t("routines.quietBadge")}
                          </Pill>
                        ) : null}
                      </div>
                      {schedule.prompt ? (
                        <p className="mt-0.5 line-clamp-1 text-[11px] text-muted-foreground">
                          {schedule.prompt}
                        </p>
                      ) : null}
                    </div>
                    {onRunSchedule ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-7 text-xs"
                        disabled={runningId === schedule.id}
                        onClick={() => onRunSchedule(schedule)}
                      >
                        {runningId === schedule.id
                          ? t("routines.runNowRunning")
                          : t("routines.runNow")}
                      </Button>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

