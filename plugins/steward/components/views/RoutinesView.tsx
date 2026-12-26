import { useEffect, useId, useMemo, useRef, useState } from "react";
import { experimental_showErrorToast } from "@get-bb/plugin-sdk/app";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card, CardContent } from "@bb-ui/card";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@bb-ui/confirm-delete-dialog";
import { EmptyStatePanel } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Pill } from "@bb-ui/pill";
import { ScrollArea } from "@bb-ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import { Skeleton } from "@bb-ui/skeleton";
import { Switch } from "@bb-ui/switch";
import { Tabs, TabsList, TabsTrigger } from "@bb-ui/tabs";
import {
  invalidateStewardScopes,
  useAllSchedules,
  useStewardRpcClient,
  useStewardsList,
} from "../../hooks/use-steward-data.ts";
import { useStewardNavigate } from "../../hooks/use-steward-navigation.ts";
import type {
  GlobalScheduleItem,
  StewardScheduleKind,
} from "../../lib/domain/types.ts";
import { formatFutureTime, formatRelativeTime } from "../../lib/ui/format.ts";
import {
  attachWindowEscapeGuard,
  resolveTopmostActiveDialog,
} from "../../lib/ui/escape-guard.ts";
import type { StewardRoutinesMode } from "../../lib/ui/route.ts";
import { useStewardI18n, type StewardMessageKey } from "../../lib/i18n/index.ts";
import { NewStewardDialog } from "../create/NewStewardDialog.tsx";
import { StewardErrorBanner } from "../shared/StewardErrorBanner.tsx";
import { StewardAvatar } from "../ui/StewardAvatar.tsx";
import { NewRoutineDialog } from "./NewRoutineDialog.tsx";
import { ScheduleCalendar } from "./ScheduleCalendar.tsx";

const ALL_STEWARDS = "__all__";

const SKIPPED_REASON_KEYS: Record<string, StewardMessageKey> = {
  steward_paused: "routines.skipped.steward_paused",
  global_paused: "routines.skipped.global_paused",
  quiet_hours: "routines.skipped.quiet_hours",
  already_running: "routines.skipped.already_running",
  disabled: "routines.skipped.disabled",
  error: "routines.skipped.error",
};

const LAST_STATUS_KEYS: Record<string, StewardMessageKey> = {
  quiet_ok: "routines.lastStatus.quiet_ok",
  ok: "routines.lastStatus.ok",
  error: "routines.lastStatus.error",
  skipped: "routines.lastStatus.skipped",
  running: "routines.lastStatus.running",
};

function statusBadgeClass(lastStatus: string | null): string {
  if (lastStatus === "quiet_ok") {
    return "steward-status-pill steward-status-pill-quiet_ok";
  }
  if (lastStatus === "ok") {
    return "steward-status-pill steward-status-pill-done";
  }
  if (lastStatus === "error") {
    return "steward-status-pill border-destructive/40 text-destructive";
  }
  if (lastStatus === "running") {
    return "steward-status-pill steward-status-pill-working";
  }
  return "steward-status-pill steward-status-pill-planned";
}

function describeRoutineTiming(
  schedule: GlobalScheduleItem,
  t: ReturnType<typeof useStewardI18n>["t"],
): string {
  const kindLabel = t(`routines.kinds.${schedule.kind as StewardScheduleKind}`);
  if (schedule.kind === "cron") {
    const expr = schedule.cronExpr?.trim() || "cron";
    const next = schedule.nextRunAt
      ? ` · ${t("routines.nextRun")} ${formatFutureTime(schedule.nextRunAt)}`
      : "";
    return `${kindLabel} · ${expr}${next}`;
  }
  if (schedule.kind === "once") {
    const target = schedule.runAt ?? schedule.nextRunAt;
    return target
      ? `${kindLabel} · ${new Date(target).toLocaleString(undefined, {
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
        })}`
      : kindLabel;
  }
  if (schedule.kind === "watch_pr") {
    const url =
      typeof schedule.eventSpec?.prUrl === "string"
        ? schedule.eventSpec.prUrl
        : "";
    return url ? `${kindLabel} · ${url}` : kindLabel;
  }
  const event =
    typeof schedule.eventSpec?.event === "string"
      ? schedule.eventSpec.event
      : "";
  return event ? `${kindLabel} · ${event}` : kindLabel;
}

export function RoutinesView({ mode }: { readonly mode: StewardRoutinesMode }) {
  const { t } = useStewardI18n();
  const rpc = useStewardRpcClient();
  const navigate = useStewardNavigate();
  const { schedules, loading, error, refresh } = useAllSchedules({
    pauseWhenHidden: true,
  });
  const { stewards } = useStewardsList();
  const selectId = useId();

  const [stewardFilter, setStewardFilter] = useState<string>(ALL_STEWARDS);
  const [createOpen, setCreateOpen] = useState(false);
  const [createDayKey, setCreateDayKey] = useState<string | null>(null);
  const [newStewardOpen, setNewStewardOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<GlobalScheduleItem | null>(null);
  const [deleting, setDeleting] = useState(false);
  const deleteAnchorRef = useRef<HTMLDivElement | null>(null);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (deleteTarget === null) return;
    return attachWindowEscapeGuard(
      () => resolveTopmostActiveDialog() ?? deleteAnchorRef.current,
      () => {
        if (!deleting) setDeleteTarget(null);
      },
    );
  }, [deleteTarget, deleting]);

  const filtered = useMemo(() => {
    if (stewardFilter === ALL_STEWARDS) return schedules;
    return schedules.filter((schedule) => schedule.stewardId === stewardFilter);
  }, [schedules, stewardFilter]);

  const handleRunNow = async (schedule: GlobalScheduleItem) => {
    if (runningId) return;
    setRunningId(schedule.id);
    setNotice(null);
    try {
      const result = await rpc.call("triggerScheduleNow", {
        scheduleId: schedule.id,
      });
      if (!result.triggered && result.skippedReason) {
        const skippedKey = SKIPPED_REASON_KEYS[result.skippedReason];
        setNotice(
          skippedKey
            ? t(skippedKey)
            : result.skippedReason,
        );
      }
      invalidateStewardScopes(schedule.stewardId, [
        "schedules",
        "stewards",
        "chats",
      ]);
      refresh();
    } catch (err) {
      experimental_showErrorToast({
        error: err,
        fallbackMessage: t("routines.runFailed"),
      });
    } finally {
      setRunningId(null);
    }
  };

  const handleToggle = async (schedule: GlobalScheduleItem, enabled: boolean) => {
    if (togglingId) return;
    setTogglingId(schedule.id);
    try {
      await rpc.call("updateSchedule", {
        scheduleId: schedule.id,
        enabled,
      });
      invalidateStewardScopes(schedule.stewardId, ["schedules", "stewards"]);
      refresh();
    } catch (err) {
      experimental_showErrorToast({
        error: err,
        fallbackMessage: t("routines.updateFailed"),
      });
    } finally {
      setTogglingId(null);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget || deleting) return;
    const target = deleteTarget;
    setDeleting(true);
    try {
      await rpc.call("deleteSchedule", { scheduleId: target.id });
      setDeleteTarget(null);
      invalidateStewardScopes(target.stewardId, ["schedules", "stewards"]);
      refresh();
    } catch (err) {
      experimental_showErrorToast({
        error: err,
        fallbackMessage: t("routines.deleteFailed"),
      });
    } finally {
      setDeleting(false);
    }
  };

  const openCreate = (dayKey: string | null = null) => {
    setCreateDayKey(dayKey);
    setCreateOpen(true);
  };

  return (
    <ScrollArea
      className="h-full"
      viewportProps={{
        className: "[&>div]:!block [&>div]:!min-w-0 [&>div]:!w-full",
      }}
    >
      <div
        ref={deleteAnchorRef}
        data-bb-plugin="steward"
        className="steward-control-surface mx-auto max-w-4xl space-y-4 px-3.5 py-4 sm:space-y-5 sm:px-6 sm:py-8"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-lg font-semibold tracking-tight text-foreground sm:text-xl">
              {t("routines.title")}
            </h1>
            <p className="mt-0.5 max-w-2xl text-xs text-muted-foreground sm:text-sm">
              {t("routines.subtitle")}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Tabs
              value={mode}
              onValueChange={(value) => {
                if (value === "list" || value === "calendar") {
                  navigate.toRoutines(value, { replace: true });
                }
              }}
            >
              <TabsList className="steward-segmented h-auto rounded-lg border border-border bg-muted/20 p-0.5">
                <TabsTrigger value="list" className="h-8 px-2.5 text-xs">
                  {t("routines.listView")}
                </TabsTrigger>
                <TabsTrigger value="calendar" className="h-8 gap-1 px-2.5 text-xs">
                  <Icon name="Calendar" className="size-3.5" aria-hidden="true" />
                  {t("routines.calendarView")}
                </TabsTrigger>
              </TabsList>
            </Tabs>
            <Button
              type="button"
              size="sm"
              className="h-9 gap-1 sm:h-8"
              disabled={stewards.length === 0}
              onClick={() => openCreate(null)}
            >
              <Icon name="Plus" className="size-3.5" aria-hidden="true" />
              {t("routines.newRoutine")}
            </Button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <label htmlFor={selectId} className="sr-only">
              {t("routines.filterBySteward")}
            </label>
            <Select value={stewardFilter} onValueChange={setStewardFilter}>
              <SelectTrigger
                id={selectId}
                className="h-9 w-44 text-xs sm:h-8"
              >
                <SelectValue placeholder={t("routines.allStewards")} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL_STEWARDS}>
                  {t("routines.allStewards")}
                </SelectItem>
                {stewards.map((entry) => (
                  <SelectItem key={entry.steward.id} value={entry.steward.id}>
                    {entry.steward.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-9 gap-1 px-2.5 sm:h-8"
              onClick={() => refresh()}
            >
              <Icon name="RotateCcw" className="size-3.5" aria-hidden="true" />
              <span>{t("common.refresh")}</span>
            </Button>
          </div>
          {notice ? (
            <p role="status" className="min-w-0 truncate text-xs text-muted-foreground">
              {notice}
            </p>
          ) : null}
        </div>

        {loading && schedules.length === 0 ? (
          <div className="space-y-2">
            <Skeleton className="h-20 w-full" />
            <Skeleton className="h-20 w-full" />
            <Skeleton className="h-20 w-full" />
          </div>
        ) : error && schedules.length === 0 ? (
          <StewardErrorBanner
            title={t("common.error")}
            message={error}
            onRetry={refresh}
          />
        ) : stewards.length === 0 ? (
          <EmptyStatePanel className="space-y-3 py-10">
            <div className="mx-auto flex size-10 items-center justify-center rounded-xl border border-border bg-card">
              <Icon
                name="steward-routines"
                className="size-5 text-foreground"
                aria-hidden="true"
              />
            </div>
            <div className="space-y-1">
              <p className="text-sm font-medium text-foreground">
                {t("routines.noStewardsTitle")}
              </p>
              <p className="text-xs text-muted-foreground">
                {t("routines.noStewardsHint")}
              </p>
            </div>
            <Button
              type="button"
              size="sm"
              onClick={() => setNewStewardOpen(true)}
            >
              <Icon name="Plus" className="size-3.5" aria-hidden="true" />
              {t("inbox.noStewardsCta")}
            </Button>
          </EmptyStatePanel>
        ) : mode === "calendar" ? (
          <ScheduleCalendar
            schedules={filtered}
            runningId={runningId}
            onRunSchedule={(schedule) => void handleRunNow(schedule)}
            onCreateOnDay={(dayKey) => openCreate(dayKey)}
          />
        ) : filtered.length === 0 ? (
          <EmptyStatePanel className="py-10">
            <div className="flex flex-col items-center gap-2.5 text-center">
              <Icon
                name="Calendar"
                className="size-8 text-muted-foreground/60"
                aria-hidden="true"
              />
              <p className="text-sm font-medium text-foreground">
                {t("routines.empty")}
              </p>
              <p className="max-w-sm text-xs text-muted-foreground">
                {t("routines.calendarEmptyHint")}
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="mt-1 h-8 gap-1.5 text-xs"
                onClick={() => openCreate(null)}
              >
                <Icon name="Plus" className="size-3.5" aria-hidden="true" />
                {t("routines.newRoutine")}
              </Button>
            </div>
          </EmptyStatePanel>
        ) : (
          <div className="space-y-3">
            {filtered.map((schedule) => {
              const statusKey =
                schedule.lastStatus && LAST_STATUS_KEYS[schedule.lastStatus]
                  ? LAST_STATUS_KEYS[schedule.lastStatus]
                  : "routines.lastStatus.none";
              const isRunning = runningId === schedule.id;
              return (
                <Card key={schedule.id} className="steward-card-hover">
                  <CardContent className="flex flex-col gap-3 p-3.5 sm:flex-row sm:items-center sm:justify-between sm:p-4">
                    <div className="flex min-w-0 flex-1 items-start gap-2.5">
                      <StewardAvatar
                        name={schedule.stewardName}
                        seed={schedule.stewardSlug}
                        avatar={schedule.stewardAvatar}
                        symbol={schedule.stewardAvatarSymbol}
                        color={schedule.stewardAvatarColor}
                        size="md"
                        status="none"
                        motion="reduced"
                      />
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate text-sm font-medium text-foreground">
                            {schedule.name}
                          </span>
                          <Pill variant="outline" size="sm">
                            {t(`routines.kinds.${schedule.kind}`)}
                          </Pill>
                          {schedule.quietWhenOk ? (
                            <Pill variant="outline" size="sm">
                              <span className="inline-flex items-center gap-1">
                                <Icon
                                  name="steward-pause"
                                  className="size-3 shrink-0"
                                  aria-hidden="true"
                                />
                                <span>{t("routines.quietBadge")}</span>
                              </span>
                            </Pill>
                          ) : null}
                          <Badge
                            variant="outline"
                            className={statusBadgeClass(schedule.lastStatus)}
                          >
                            {t(statusKey)}
                          </Badge>
                        </div>
                        <p className="truncate text-xs text-muted-foreground">
                          {schedule.stewardName} ·{" "}
                          {describeRoutineTiming(schedule, t)}
                        </p>
                        {schedule.prompt ? (
                          <p className="line-clamp-1 text-xs text-muted-foreground/90">
                            {schedule.prompt}
                          </p>
                        ) : null}
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground">
                          <span>
                            {t("routines.lastRun")}:{" "}
                            {schedule.lastRunAt
                              ? formatRelativeTime(schedule.lastRunAt)
                              : t("routines.neverRun")}
                          </span>
                          {schedule.nextRunAt ? (
                            <span>
                              {t("routines.nextRun")}:{" "}
                              {formatFutureTime(schedule.nextRunAt)}
                            </span>
                          ) : null}
                          {schedule.lastError ? (
                            <span className="truncate text-destructive">
                              {schedule.lastError}
                            </span>
                          ) : null}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center justify-between gap-2 border-t border-border/50 pt-2 sm:shrink-0 sm:justify-end sm:border-t-0 sm:pt-0">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-9 gap-1 text-xs sm:h-8"
                        disabled={isRunning}
                        onClick={() => void handleRunNow(schedule)}
                      >
                        <Icon name="Play" className="size-3.5" aria-hidden="true" />
                        {isRunning
                          ? t("routines.runNowRunning")
                          : t("routines.runNow")}
                      </Button>
                      <Switch
                        checked={schedule.enabled}
                        disabled={togglingId === schedule.id}
                        aria-label={`${schedule.name} ${t(`routines.kinds.${schedule.kind}`)}`}
                        onCheckedChange={(enabled) =>
                          void handleToggle(schedule, enabled)
                        }
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-9 text-muted-foreground hover:text-destructive sm:size-8"
                        aria-label={`${t("common.delete")} ${schedule.name}`}
                        onClick={() => setDeleteTarget(schedule)}
                      >
                        <Icon name="Trash2" className="size-4" aria-hidden="true" />
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}
      </div>

      <NewRoutineDialog
        open={createOpen}
        onOpenChange={(open) => {
          setCreateOpen(open);
          if (!open) setCreateDayKey(null);
        }}
        stewards={stewards}
        initialStewardId={
          stewardFilter === ALL_STEWARDS ? null : stewardFilter
        }
        initialDayKey={createDayKey}
        onCreated={refresh}
      />

      <NewStewardDialog
        open={newStewardOpen}
        onOpenChange={setNewStewardOpen}
      />

      <ConfirmDeleteDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open && !deleting) setDeleteTarget(null);
        }}
      >
        <ConfirmDeleteDialogContent
          title={t("routines.deleteTitle", {
            name: deleteTarget?.name ?? "",
          })}
          description={t("routines.deleteDesc")}
          confirmLabel={
            deleting ? t("routines.deleting") : t("routines.deleteConfirm")
          }
          pending={deleting}
          onCancel={() => setDeleteTarget(null)}
          onConfirm={() => void handleDelete()}
        />
      </ConfirmDeleteDialog>
    </ScrollArea>
  );
}
