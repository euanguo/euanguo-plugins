import { useState } from "react";
import { experimental_showErrorToast, useBbNavigate } from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS } from "@bb-ui/coarse-pointer-sizing";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import { Separator } from "@bb-ui/separator";
import { Switch } from "@bb-ui/switch";
import {
  invalidateStewardScopes,
  optimisticRemoveSchedule,
  optimisticUpsertSchedule,
  useBbProjects,
  useStewardRpcClient,
  useStewardSchedules,
} from "../../hooks/use-steward-data.ts";
import {
  STEWARD_SCHEDULE_KINDS,
  type StewardRecord,
  type StewardScheduleKind,
  type StewardScheduleRecord,
} from "../../lib/domain/types.ts";
import { validateScheduleDraft } from "../../lib/ui/file-and-schedule.ts";
import {
  describeScheduleTiming,
  formatFutureTime,
} from "../../lib/ui/format.ts";
import { useStewardI18n, type StewardMessageKey } from "../../lib/i18n/index.ts";

const SCHEDULE_KIND_LABEL_KEYS: Record<StewardScheduleKind, StewardMessageKey> = {
  cron: "routines.kinds.cron",
  once: "routines.kinds.once",
  event_wait: "routines.kinds.event_wait",
  watch_pr: "routines.kinds.watch_pr",
};

const SCHEDULE_STATUS_LABEL_KEYS: Partial<Record<string, StewardMessageKey>> = {
  quiet_ok: "routines.lastStatus.quiet_ok",
  ok: "routines.lastStatus.ok",
  error: "routines.lastStatus.error",
  skipped: "routines.lastStatus.skipped",
  running: "routines.lastStatus.running",
  none: "routines.lastStatus.none",
};

function defaultRunAtLocalInput(): string {
  const target = new Date(Date.now() + 60 * 60 * 1_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${target.getFullYear()}-${pad(target.getMonth() + 1)}-${pad(target.getDate())}T${pad(target.getHours())}:${pad(target.getMinutes())}`;
}

export function StewardUpcomingSection({
  steward,
  enabled,
  onOpenSettings,
}: {
  readonly steward: StewardRecord;
  readonly enabled: boolean;
  readonly onOpenSettings: () => void;
}) {
  const { t } = useStewardI18n();
  const rpc = useStewardRpcClient();
  const navigate = useBbNavigate();
  const { projects } = useBbProjects(enabled);
  const { schedules } = useStewardSchedules(steward.id, enabled);

  const [adding, setAdding] = useState(false);
  const [kind, setKind] = useState<StewardScheduleKind>("cron");
  const [name, setName] = useState("");
  const [cronExpr, setCronExpr] = useState("0 9 * * 1-5");
  const [runAtInput, setRunAtInput] = useState(defaultRunAtLocalInput);
  const [prUrl, setPrUrl] = useState("");
  const [eventKey, setEventKey] = useState("");
  const [prompt, setPrompt] = useState("");
  const [quietWhenOk, setQuietWhenOk] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [runningScheduleId, setRunningScheduleId] = useState<string | null>(null);

  const boundProject = steward.boundProjectId
    ? projects.find((entry) => entry.id === steward.boundProjectId) ?? null
    : null;

  const handleRunNow = async (schedule: StewardScheduleRecord) => {
    if (runningScheduleId) return;
    setRunningScheduleId(schedule.id);
    try {
      const result = await rpc.call("triggerScheduleNow", {
        scheduleId: schedule.id,
      });
      optimisticUpsertSchedule(result.schedule);
      invalidateStewardScopes(steward.id, ["schedules", "chats", "items"]);
      if (!result.triggered && result.skippedReason) {
        experimental_showErrorToast({
          error: new Error(
            result.skippedReason === "steward_paused"
              ? t("inspector.upcoming.pausedSkip")
              : result.skippedReason === "already_running"
                ? t("inspector.upcoming.alreadyRunning")
                : result.schedule.lastError || t("inspector.upcoming.skipped", { reason: result.skippedReason }),
          ),
          fallbackMessage: t("inspector.upcoming.notTriggered"),
        });
      }
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: t("inspector.upcoming.runFailed"),
      });
    } finally {
      setRunningScheduleId(null);
    }
  };

  const handleToggle = async (schedule: StewardScheduleRecord) => {
    const nextEnabled = !schedule.enabled;
    optimisticUpsertSchedule({ ...schedule, enabled: nextEnabled });
    try {
      const { schedule: updated } = await rpc.call("updateSchedule", {
        scheduleId: schedule.id,
        enabled: nextEnabled,
      });
      optimisticUpsertSchedule(updated);
      invalidateStewardScopes(steward.id, ["schedules"]);
    } catch (error) {
      optimisticUpsertSchedule(schedule);
      experimental_showErrorToast({
        error,
        fallbackMessage: t("inspector.upcoming.updateFailed"),
      });
    }
  };

  const handleDelete = async (schedule: StewardScheduleRecord) => {
    optimisticRemoveSchedule(steward.id, schedule.id);
    try {
      await rpc.call("deleteSchedule", { scheduleId: schedule.id });
      invalidateStewardScopes(steward.id, ["schedules"]);
    } catch (error) {
      optimisticUpsertSchedule(schedule);
      experimental_showErrorToast({
        error,
        fallbackMessage: t("inspector.upcoming.deleteFailed"),
      });
    }
  };

  const handleCreate = async () => {
    if (saving) return;
    const validated = validateScheduleDraft({
      kind,
      name,
      cronExpr,
      runAtInput,
      prUrl,
      eventKey,
    });
    if (!validated.ok) {
      setFormError(validated.message);
      return;
    }
    setFormError(null);
    setSaving(true);
    try {
      const trimmedName = name.trim();
      const { schedule } = await rpc.call("createSchedule", {
        stewardId: steward.id,
        kind,
        name: trimmedName,
        prompt: prompt.trim() || trimmedName,
        cronExpr: validated.cronExpr,
        runAt: validated.runAt,
        eventSpec: validated.eventSpec,
        enabled: true,
        quietWhenOk: kind === "watch_pr" ? false : quietWhenOk,
      });
      optimisticUpsertSchedule(schedule);
      invalidateStewardScopes(steward.id, ["schedules"]);
      setName("");
      setPrompt("");
      setPrUrl("");
      setEventKey("");
      setQuietWhenOk(false);
      setRunAtInput(defaultRunAtLocalInput());
      setFormError(null);
      setAdding(false);
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: t("inspector.upcoming.addFailed"),
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-3 pt-1">
      <Separator />

      <div className="flex items-center justify-between gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="max-w-full gap-1.5"
          onClick={() => {
            if (steward.boundProjectId) {
              navigate.toProject(steward.boundProjectId);
            } else {
              onOpenSettings();
            }
          }}
        >
          <Icon name="FolderGit" className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate">
            {boundProject
              ? boundProject.name
              : steward.boundProjectId
                ? t("inspector.upcoming.boundRepo")
                : t("inspector.upcoming.bindRepo")}
          </span>
        </Button>
      </div>

      <section className="space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-medium text-muted-foreground">{t("inspector.upcoming.title")}</h3>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setAdding((prev) => !prev);
              setFormError(null);
            }}
          >
            <Icon name={adding ? "X" : "Plus"} className="size-3.5" aria-hidden="true" />
            <span>{adding ? t("common.cancel") : t("inspector.upcoming.addSchedule")}</span>
          </Button>
        </div>

        {adding ? (
          <div className="space-y-2 rounded-md border border-border bg-muted/25 p-2.5">
            <div className="space-y-1">
              <Label htmlFor="new-schedule-name" className="text-xs">
                {t("inspector.upcoming.nameLabel")}
              </Label>
              <Input
                id="new-schedule-name"
                value={name}
                placeholder={t("inspector.upcoming.namePlaceholder")}
                onChange={(event) => {
                  setName(event.target.value);
                  setFormError(null);
                }}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="new-schedule-kind" className="text-xs">
                {t("inspector.upcoming.typeLabel")}
              </Label>
              <Select
                value={kind}
                onValueChange={(value) => {
                  const nextKind = value as StewardScheduleKind;
                  setKind(nextKind);
                  if (nextKind === "watch_pr") setQuietWhenOk(false);
                  setFormError(null);
                }}
              >
                <SelectTrigger id="new-schedule-kind">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {STEWARD_SCHEDULE_KINDS.map((k) => (
                    <SelectItem key={k} value={k}>
                      {t(SCHEDULE_KIND_LABEL_KEYS[k])}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {kind === "cron" ? (
              <div className="space-y-1">
                <Label htmlFor="new-schedule-cron" className="text-xs">
                  {t("inspector.upcoming.cronLabel")}
                </Label>
                <Input
                  id="new-schedule-cron"
                  value={cronExpr}
                  placeholder="0 9 * * 1-5"
                  onChange={(event) => {
                    setCronExpr(event.target.value);
                    setFormError(null);
                  }}
                />
              </div>
            ) : kind === "once" ? (
              <div className="space-y-1">
                <Label htmlFor="new-schedule-runat" className="text-xs">
                  {t("inspector.upcoming.runAtLabel")}
                </Label>
                <Input
                  id="new-schedule-runat"
                  type="datetime-local"
                  value={runAtInput}
                  onChange={(event) => {
                    setRunAtInput(event.target.value);
                    setFormError(null);
                  }}
                />
              </div>
            ) : kind === "watch_pr" ? (
              <div className="space-y-1">
                <Label htmlFor="new-schedule-prurl" className="text-xs">
                  {t("inspector.upcoming.prUrlLabel")}
                </Label>
                <Input
                  id="new-schedule-prurl"
                  type="url"
                  value={prUrl}
                  placeholder="https://github.com/example-org/acme-app/pull/123"
                  onChange={(event) => {
                    setPrUrl(event.target.value);
                    setFormError(null);
                  }}
                />
              </div>
            ) : (
              <div className="space-y-1">
                <Label htmlFor="new-schedule-event" className="text-xs">
                  {t("inspector.upcoming.eventKeyLabel")}
                </Label>
                <Input
                  id="new-schedule-event"
                  value={eventKey}
                  placeholder="ci.green"
                  onChange={(event) => {
                    setEventKey(event.target.value);
                    setFormError(null);
                  }}
                />
              </div>
            )}

            <div className="space-y-1">
              <Label htmlFor="new-schedule-prompt" className="text-xs">
                {t("inspector.upcoming.promptLabel")}
              </Label>
              <Input
                id="new-schedule-prompt"
                value={prompt}
                placeholder={t("inspector.upcoming.promptPlaceholder")}
                onChange={(event) => setPrompt(event.target.value)}
              />
            </div>

            {kind !== "watch_pr" ? (
              <div className="flex items-center justify-between gap-2 rounded-md border border-border/60 bg-background/70 px-2.5 py-2">
                <div className="min-w-0">
                  <div className="text-xs font-medium text-foreground">
                    {t("routines.quietWhenOk")}
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    {t("routines.quietWhenOkDesc")}
                  </div>
                </div>
                <Switch
                  checked={quietWhenOk}
                  aria-label={t("routines.quietWhenOk")}
                  onCheckedChange={setQuietWhenOk}
                />
              </div>
            ) : null}

            {formError ? (
              <Alert variant="destructive">
                <AlertDescription>{formError}</AlertDescription>
              </Alert>
            ) : null}

            <div className="flex justify-end">
              <Button
                type="button"
                variant="default"
                size="sm"
                disabled={saving}
                onClick={() => void handleCreate()}
              >
                {saving ? t("inspector.upcoming.adding") : t("inspector.upcoming.saveSchedule")}
              </Button>
            </div>
          </div>
        ) : null}

        {schedules.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t("inspector.upcoming.noSchedules")}</p>
        ) : (
          <div className="space-y-1.5">
            {schedules.map((schedule) => (
              <div
                key={schedule.id}
                className="flex items-start gap-2 rounded-md border border-border bg-card px-2.5 py-2"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate text-xs font-medium text-foreground">
                      {schedule.name}
                    </span>
                    <Badge variant="outline">
                      {t(SCHEDULE_KIND_LABEL_KEYS[schedule.kind])}
                    </Badge>
                    {schedule.lastStatus ? (
                      <Badge
                        variant={
                          schedule.lastStatus === "error" ||
                          schedule.lastStatus === "escalated_needs_you"
                            ? "destructive"
                            : "secondary"
                        }
                      >
                        {SCHEDULE_STATUS_LABEL_KEYS[schedule.lastStatus] ? t(SCHEDULE_STATUS_LABEL_KEYS[schedule.lastStatus] as StewardMessageKey) : schedule.lastStatus}
                      </Badge>
                    ) : null}
                    {schedule.quietWhenOk && schedule.kind !== "watch_pr" ? (
                      <Badge variant="outline">{t("routines.quietBadge")}</Badge>
                    ) : null}
                    {schedule.nextRunAt && schedule.enabled ? (
                      <Badge variant="outline">
                        {t("inspector.upcoming.next", {
                          time: formatFutureTime(schedule.nextRunAt),
                        })}
                      </Badge>
                    ) : null}
                  </div>
                  <p className="truncate text-[11px] text-muted-foreground">
                    {describeScheduleTiming(schedule)}
                  </p>
                  {schedule.lastError ? (
                    <p className="line-clamp-2 text-[11px] text-destructive">
                      {schedule.lastError}
                    </p>
                  ) : null}
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={t("inspector.upcoming.runNowAria", { name: schedule.name })}
                    disabled={runningScheduleId !== null}
                    className={COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS}
                    onClick={() => void handleRunNow(schedule)}
                  >
                    <Icon name="Play" aria-hidden="true" />
                  </Button>
                  <Switch
                    checked={schedule.enabled}
                    aria-label={t("inspector.upcoming.toggleAria", { name: schedule.name })}
                    onCheckedChange={() => void handleToggle(schedule)}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={t("inspector.upcoming.deleteAria", { name: schedule.name })}
                    className={COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS}
                    onClick={() => void handleDelete(schedule)}
                  >
                    <Icon name="Trash2" aria-hidden="true" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
