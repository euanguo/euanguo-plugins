import { useMemo, useState } from "react";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card, CardContent } from "@bb-ui/card";
import { useIsCompactViewport } from "@bb-ui/hooks/use-compact-viewport";
import { Icon } from "@bb-ui/icon";
import {
  buildMonthGridDays,
  expandRoutineOccurrencesInRange,
  formatLocalDayKey,
} from "../../lib/domain/schedule-calendar.ts";
import type { RoutineDto } from "../../lib/schemas/concierge.ts";
import { useConciergeLocale } from "../ui/locale-context.tsx";

const WEEKDAYS_ZH = ["日", "一", "二", "三", "四", "五", "六"];
const WEEKDAYS_EN = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function ScheduleCalendar({
  routines,
  onSelectDateForCreate,
  onRunRoutineNow,
}: {
  routines: readonly RoutineDto[];
  onSelectDateForCreate: (dayKey: string) => void;
  onRunRoutineNow: (routineId: string) => void;
}) {
  const isCompact = useIsCompactViewport();
  const { locale, t } = useConciergeLocale();
  const today = new Date();
  const todayKey = formatLocalDayKey(today.getTime());

  const [cursorYear, setCursorYear] = useState(today.getFullYear());
  const [cursorMonth, setCursorMonth] = useState(today.getMonth());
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
    const startMs = new Date(fy || today.getFullYear(), (fm || 1) - 1, fd || 1, 0, 0, 0, 0).getTime();
    const endMs = new Date(ly || today.getFullYear(), (lm || 1) - 1, ld || 1, 23, 59, 59, 999).getTime();
    return { startMs, endMs };
  }, [gridDays, todayKey, today]);

  const occurrences = useMemo(
    () =>
      expandRoutineOccurrencesInRange(
        routines,
        rangeBounds.startMs,
        rangeBounds.endMs,
      ),
    [routines, rangeBounds],
  );

  const byDay = useMemo(() => {
    const map = new Map<string, typeof occurrences>();
    for (const occ of occurrences) {
      const list = map.get(occ.dayKey) ?? [];
      list.push(occ);
      map.set(occ.dayKey, list);
    }
    return map;
  }, [occurrences]);

  function stepMonth(delta: number) {
    const next = new Date(cursorYear, cursorMonth + delta, 1);
    setCursorYear(next.getFullYear());
    setCursorMonth(next.getMonth());
  }

  const monthTitle = `${cursorYear}-${String(cursorMonth + 1).padStart(2, "0")}`;
  const weekdays = locale === "zh" ? WEEKDAYS_ZH : WEEKDAYS_EN;
  const selectedList = byDay.get(selectedDayKey) ?? [];

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="icon"
            className="size-8"
            aria-label="Previous month"
            onClick={() => stepMonth(-1)}
          >
            <Icon name="ChevronLeft" className="size-4" />
          </Button>
          <span className="min-w-24 text-center text-sm font-semibold tabular-nums">
            {monthTitle}
          </span>
          <Button
            type="button"
            variant="outline"
            size="icon"
            className="size-8"
            aria-label="Next month"
            onClick={() => stepMonth(1)}
          >
            <Icon name="ChevronRight" className="size-4" />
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
          {locale === "zh" ? "回到今天" : "Today"}
        </Button>
      </div>

      <Card>
        <CardContent className="p-2 sm:p-3">
          <div className="grid grid-cols-7 gap-1 pb-1.5 text-center text-[11px] font-medium text-muted-foreground">
            {weekdays.map((wd) => (
              <div key={wd}>{wd}</div>
            ))}
          </div>

          <div className="grid grid-cols-7 gap-1">
            {gridDays.map((cell) => {
              const items = byDay.get(cell.dayKey) ?? [];
              const isToday = cell.dayKey === todayKey;
              const isSelected = cell.dayKey === selectedDayKey;
              const isFutureOrToday = cell.dayKey >= todayKey;

              return (
                <Button
                  key={cell.dayKey}
                  type="button"
                  variant={isSelected ? "secondary" : "ghost"}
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
                  onClick={() => {
                    setSelectedDayKey(cell.dayKey);
                    if (!isCompact && isFutureOrToday && items.length === 0) {
                      onSelectDateForCreate(cell.dayKey);
                    }
                  }}
                >
                  <div
                    className={`flex items-center ${
                      isCompact
                        ? "justify-center"
                        : "w-full justify-between"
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
                            key={`${item.routine.id}-${item.timestamp}`}
                            className="size-1.5 rounded-full bg-primary"
                          />
                        ))}
                      </div>
                    ) : null
                  ) : (
                    <div className="mt-1 w-full space-y-0.5 overflow-hidden">
                      {items.slice(0, 2).map((occ) => (
                        <div
                          key={`${occ.routine.id}-${occ.timestamp}`}
                          className="truncate rounded bg-primary/10 px-1 py-0.5 text-[10px] text-foreground"
                        >
                          {occ.timeLabel} {occ.routine.title}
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
              {selectedDayKey} ·{" "}
              {locale === "zh"
                ? `${selectedList.length} 项排程`
                : `${selectedList.length} scheduled`}
            </span>
            <Button
              type="button"
              size="sm"
              className="h-8 gap-1 text-xs"
              disabled={selectedDayKey < todayKey}
              onClick={() => onSelectDateForCreate(selectedDayKey)}
            >
              <Icon name="Plus" className="size-3.5" />
              {locale === "zh" ? "在该日新建排程" : "Schedule on Day"}
            </Button>
          </div>

          {selectedList.length === 0 ? (
            <p className="text-xs text-muted-foreground">{t("noRoutines")}</p>
          ) : (
            <div className="space-y-2">
              {selectedList.map((occ) => (
                <div
                  key={`${occ.routine.id}-${occ.timestamp}`}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/70 px-2.5 py-2"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant="outline" className="text-[10px] tabular-nums">
                        {occ.timeLabel}
                      </Badge>
                      <span className="truncate text-xs font-medium">
                        {occ.routine.title}
                      </span>
                      <Badge variant="secondary" className="text-[10px]">
                        {occ.routine.agentName}
                      </Badge>
                    </div>
                    <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                      {occ.routine.prompt}
                    </p>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 text-xs"
                    onClick={() => onRunRoutineNow(occ.routine.id)}
                  >
                    {t("runRoutineNow")}
                  </Button>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
