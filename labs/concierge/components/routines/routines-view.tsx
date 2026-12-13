import { useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card, CardContent } from "@bb-ui/card";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@bb-ui/confirm-delete-dialog";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@bb-ui/dialog";
import { EmptyStatePanel } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import { MessageTime, formatDayMessageTime } from "@bb-ui/message-time";
import { Pill } from "@bb-ui/pill";
import { ScrollArea } from "@bb-ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import { Switch } from "@bb-ui/switch";
import { Textarea } from "@bb-ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@bb-ui/toggle-group";
import {
  useAsyncAction,
  useConciergeNavigate,
  useConciergeRoutines,
  useKeyedAsyncAction,
} from "../../hooks/index.ts";
import { resolveAgentAvatarConfig } from "../../lib/domain/avatar.ts";
import { formatLocalDayKey } from "../../lib/domain/schedule-calendar.ts";
import type {
  AgentSummaryDto,
  RoutineDto,
  RoutineScheduleKind,
} from "../../lib/schemas/concierge.ts";
import type { RoutinesTab } from "../../lib/ui/subpath.ts";
import type { ConciergeRpcContract } from "../../server/contract.ts";
import { ConciergeAvatar } from "../ui/concierge-avatar.tsx";
import { useConciergeLocale } from "../ui/locale-context.tsx";
import { Z_DIALOG } from "../ui/overlay-layers.ts";
import { ScheduleCalendar } from "./schedule-calendar.tsx";
import { SourcesPanel } from "./sources-panel.tsx";

export function RoutinesView({
  agents,
  tab = "schedules",
}: {
  agents: readonly AgentSummaryDto[];
  tab?: RoutinesTab;
}) {
  const { routines, refresh } = useConciergeRoutines();
  const rpc = useRpc<ConciergeRpcContract>();
  const nav = useConciergeNavigate();
  const { locale, t } = useConciergeLocale();

  const [viewMode, setViewMode] = useState<"list" | "calendar">("list");
  const [sourceModalOpen, setSourceModalOpen] = useState(false);
  const [open, setOpen] = useState(false);
  const [agentId, setAgentId] = useState(agents[0]?.id ?? "");
  const [title, setTitle] = useState("");
  const [scheduleKind, setScheduleKind] = useState<RoutineScheduleKind>("cron");
  const [cron, setCron] = useState("0 9 * * 1-5");
  const [onceDate, setOnceDate] = useState(() => formatLocalDayKey(Date.now()));
  const [onceTime, setOnceTime] = useState("09:00");
  const [prompt, setPrompt] = useState("");
  const [quietWhenOk, setQuietWhenOk] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<RoutineDto | null>(null);

  const saveAction = useAsyncAction();
  const deleteAction = useAsyncAction();
  const toggleAction = useAsyncAction();
  const runAction = useKeyedAsyncAction<string>();

  const agentMap = new Map(agents.map((a) => [a.id, a]));

  function computeOnceEpochMs(): number {
    const [y, m, d] = onceDate.split("-").map(Number);
    const [hh, mm] = onceTime.split(":").map(Number);
    return new Date(
      y || 2026,
      (m || 1) - 1,
      d || 1,
      hh ?? 9,
      mm ?? 0,
      0,
      0,
    ).getTime();
  }

  async function handleSave() {
    const targetAgent = agentId || agents[0]?.id;
    if (!targetAgent || !title.trim() || !prompt.trim()) return;
    if (scheduleKind === "cron" && !cron.trim()) return;

    const onceMs = scheduleKind === "once" ? computeOnceEpochMs() : null;
    await saveAction.run(
      () =>
        rpc.call("saveRoutine", {
          agentId: targetAgent,
          title: title.trim(),
          scheduleKind,
          cron:
            scheduleKind === "once"
              ? `${onceDate} ${onceTime}`
              : cron.trim(),
          runOnceAt: onceMs,
          prompt: prompt.trim(),
          quietWhenOk,
          enabled: true,
        }),
      {
        fallbackMessage: "Failed to save routine",
        onSuccess: () => {
          setTitle("");
          setPrompt("");
          setQuietWhenOk(false);
          setOpen(false);
          refresh();
        },
      },
    );
  }

  async function handleRunNow(routineId: string) {
    setNotice(null);
    await runAction.run(
      routineId,
      () => rpc.call("runRoutineNow", { routineId }),
      {
        silentToast: true,
        onSuccess: (res) => {
          if (!res.executed && res.reason) {
            setNotice(res.reason);
          }
          refresh();
        },
        onError: (_err, msg) => {
          setNotice(msg);
        },
      },
    );
  }

  async function handleConfirmDelete() {
    if (!deleteTarget) return;
    const target = deleteTarget;
    await deleteAction.run(
      () => rpc.call("deleteRoutine", { routineId: target.id }),
      {
        fallbackMessage: "Failed to delete routine",
        onSuccess: () => {
          setDeleteTarget(null);
          refresh();
        },
      },
    );
  }

  const now = new Date();

  return (
    <ScrollArea className="h-full">
      <div className="concierge-control-surface mx-auto max-w-3xl space-y-5 px-3.5 py-4 sm:space-y-6 sm:px-6 sm:py-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold tracking-tight sm:text-xl">
              {t("routinesTitle")}
            </h1>
            <p className="mt-0.5 text-xs text-muted-foreground sm:text-sm">
              {locale === "zh"
                ? "按 Cron 或指定日期自动巡检，空闲无事静默不打扰。"
                : "Automate recurring or one-shot sweeps with quiet-when-ok suppression."}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {tab === "schedules" ? (
              <>
                <ToggleGroup
                  type="single"
                  value={viewMode}
                  onValueChange={(v) => {
                    if (v === "list" || v === "calendar") setViewMode(v);
                  }}
                  className="concierge-segmented rounded-lg border border-border bg-muted/20 p-0.5"
                >
                  <ToggleGroupItem value="list" className="h-8 px-2.5 text-xs">
                    {t("routineViewList")}
                  </ToggleGroupItem>
                  <ToggleGroupItem
                    value="calendar"
                    className="h-8 gap-1 px-2.5 text-xs"
                  >
                    <Icon name="Calendar" className="size-3.5" />
                    {t("routineViewCalendar")}
                  </ToggleGroupItem>
                </ToggleGroup>
                <Button
                  type="button"
                  size="sm"
                  className="h-9 sm:h-8"
                  disabled={agents.length === 0}
                  onClick={() => {
                    if (!agentId && agents[0]) setAgentId(agents[0].id);
                    setScheduleKind("cron");
                    setOpen(true);
                  }}
                >
                  <Icon name="Plus" className="size-3.5" />
                  {t("newRoutine")}
                </Button>
              </>
            ) : (
              <Button
                type="button"
                size="sm"
                className="h-9 sm:h-8"
                onClick={() => setSourceModalOpen(true)}
              >
                <Icon name="Plus" className="size-3.5" />
                {t("addSource")}
              </Button>
            )}
          </div>
        </div>

        <ToggleGroup
          type="single"
          value={tab}
          onValueChange={(v) => {
            if (v === "schedules" || v === "sources") {
              nav.toRoutines(v);
            }
          }}
          className="concierge-segmented grid w-full grid-cols-2 rounded-lg border border-border bg-muted/20 p-0.5 sm:inline-flex sm:w-auto"
        >
          <ToggleGroupItem value="schedules" className="h-8 px-3.5 text-xs">
            {t("routinesTabSchedules")}
          </ToggleGroupItem>
          <ToggleGroupItem value="sources" className="h-8 px-3.5 text-xs">
            {t("routinesTabSources")}
          </ToggleGroupItem>
        </ToggleGroup>

        {notice && tab === "schedules" ? (
          <p className="text-xs text-muted-foreground" role="status">
            {notice}
          </p>
        ) : null}

        {tab === "sources" ? (
          <SourcesPanel
            agents={agents}
            modalOpen={sourceModalOpen}
            onModalOpenChange={setSourceModalOpen}
          />
        ) : viewMode === "calendar" ? (
          <ScheduleCalendar
            routines={routines}
            onRunRoutineNow={(id) => void handleRunNow(id)}
            onSelectDateForCreate={(dayKey) => {
              if (!agentId && agents[0]) setAgentId(agents[0].id);
              setScheduleKind("once");
              setOnceDate(dayKey);
              setOpen(true);
            }}
          />
        ) : routines.length === 0 ? (
          <EmptyStatePanel className="py-10 sm:py-12">
            <div className="flex flex-col items-center gap-2.5 text-center">
              <Icon
                name="Calendar"
                className="size-8 text-muted-foreground/60"
              />
              <p className="text-sm font-medium text-foreground">
                {t("noRoutines")}
              </p>
              <p className="max-w-sm text-xs text-muted-foreground">
                {locale === "zh"
                  ? "设置定时巡检与提醒，或切换日历按日期排程。"
                  : "Set up recurring sweeps or switch to calendar view to schedule on a specific day."}
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="mt-1 h-8 gap-1.5 text-xs"
                disabled={agents.length === 0}
                onClick={() => {
                  if (!agentId && agents[0]) setAgentId(agents[0].id);
                  setScheduleKind("cron");
                  setOpen(true);
                }}
              >
                <Icon name="Plus" className="size-3.5" />
                {t("newRoutine")}
              </Button>
            </div>
          </EmptyStatePanel>
        ) : (
          <div className="space-y-3">
            {routines.map((rtn) => {
              const owner = agentMap.get(rtn.agentId);
              return (
              <Card key={rtn.id}>
                <CardContent className="flex flex-col gap-3 p-3.5 sm:flex-row sm:items-center sm:justify-between sm:p-4">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      {owner ? (
                        <ConciergeAvatar
                          config={resolveAgentAvatarConfig(owner)}
                          size="xs"
                          live={false}
                        />
                      ) : null}
                      <span className="truncate text-sm font-medium">
                        {rtn.title}
                      </span>
                      <Badge variant="secondary">{rtn.agentName}</Badge>
                      <Pill variant="outline" size="sm">
                        {rtn.scheduleKind === "once" ? `📅 ${rtn.cron}` : rtn.cron}
                      </Pill>
                      {rtn.quietWhenOk ? (
                        <Pill variant="outline" size="sm">
                          <span className="inline-flex items-center gap-1">
                            <Icon name="concierge-bell-off" className="size-3 shrink-0" />
                            <span>{t("routineQuietBadge")}</span>
                          </span>
                        </Pill>
                      ) : null}
                      <Badge
                        className={
                          rtn.lastStatus === "ok"
                            ? "concierge-badge-success"
                            : rtn.lastStatus === "failed"
                              ? "concierge-badge-danger"
                              : rtn.lastStatus === "quiet"
                                ? "concierge-badge-warning"
                                : ""
                        }
                      >
                        {rtn.lastStatus === "ok"
                          ? locale === "zh"
                            ? "正常"
                            : "OK"
                          : rtn.lastStatus === "failed"
                            ? locale === "zh"
                              ? "失败"
                              : "Failed"
                            : rtn.lastStatus === "quiet"
                              ? locale === "zh"
                                ? "免打扰顺延"
                                : "Quiet"
                              : locale === "zh"
                                ? "空闲"
                                : "Idle"}
                      </Badge>
                      {rtn.consecutiveFailures > 0 ? (
                        <Badge className="concierge-badge-danger">
                          {t("routineFailures")}: {rtn.consecutiveFailures}
                        </Badge>
                      ) : null}
                    </div>
                    <p className="truncate text-xs text-muted-foreground">
                      {rtn.prompt}
                    </p>
                    {rtn.nextRunAt ? (
                      <p className="text-[11px] text-muted-foreground/80">
                        {t("routineNextRun")}:{" "}
                        <MessageTime
                          timestamp={rtn.nextRunAt}
                          label={formatDayMessageTime(rtn.nextRunAt, now)}
                        />
                      </p>
                    ) : null}
                  </div>
                  <div className="flex items-center justify-between gap-2 border-t border-border/50 pt-2 sm:shrink-0 sm:justify-end sm:border-t-0 sm:pt-0">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-8 text-xs"
                      disabled={runAction.isBusy(rtn.id)}
                      onClick={() => void handleRunNow(rtn.id)}
                    >
                      {t("runRoutineNow")}
                    </Button>
                    <div className="flex items-center gap-2">
                      <Switch
                        checked={rtn.enabled}
                        onCheckedChange={(enabled) =>
                          void toggleAction.run(
                            () =>
                              rpc.call("toggleRoutine", {
                                routineId: rtn.id,
                                enabled,
                              }),
                            {
                              fallbackMessage: "Failed to update routine",
                              onSuccess: refresh,
                            },
                          )
                        }
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-8"
                        aria-label={`${t("deleteRoutine")} ${rtn.title}`}
                        disabled={runAction.isBusy(rtn.id)}
                        onClick={() => setDeleteTarget(rtn)}
                      >
                        <Icon name="Trash2" className="size-3.5" />
                      </Button>
                    </div>
                  </div>
                </CardContent>
              </Card>
              );
            })}
          </div>
        )}

        <ConfirmDeleteDialog
          open={deleteTarget !== null}
          onOpenChange={(isOpen) => {
            if (!isOpen) setDeleteTarget(null);
          }}
        >
          <ConfirmDeleteDialogContent
            title={t("deleteRoutine")}
            description={`${deleteTarget?.title ?? ""}: ${t("deleteRoutineConfirmBody")}`}
            confirmLabel={t("deleteRoutine")}
            pending={deleteAction.busy}
            onConfirm={() => void handleConfirmDelete()}
            onCancel={() => setDeleteTarget(null)}
          />
        </ConfirmDeleteDialog>

        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent
            data-bb-plugin="concierge"
            className={`${Z_DIALOG} concierge-control-surface max-w-md`}
          >
            <DialogHeader className="shrink-0">
              <DialogTitle>{t("newRoutine")}</DialogTitle>
            </DialogHeader>
            <div className="max-h-[62dvh] space-y-3 overflow-y-auto py-2 pr-1">
              <div className="space-y-1.5">
                <Label>{locale === "zh" ? "所属助理" : "Assistant"}</Label>
                <Select
                  value={agentId || agents[0]?.id || ""}
                  onValueChange={setAgentId}
                >
                  <SelectTrigger data-bb-plugin="concierge">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent data-bb-plugin="concierge">
                    {agents.map((a) => (
                      <SelectItem key={a.id} value={a.id}>
                        {a.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>{locale === "zh" ? "名称" : "Title"}</Label>
                <Input
                  value={title}
                  placeholder="Morning briefing sweep"
                  onChange={(e) => setTitle(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label>{locale === "zh" ? "排程方式" : "Schedule Type"}</Label>
                <ToggleGroup
                  type="single"
                  value={scheduleKind}
                  onValueChange={(v) => {
                    if (v === "cron" || v === "once") setScheduleKind(v);
                  }}
                  className="concierge-segmented grid w-full grid-cols-2 rounded-lg border border-border bg-muted/20 p-0.5"
                >
                  <ToggleGroupItem value="cron" className="h-8 text-xs">
                    {t("routineModeCron")}
                  </ToggleGroupItem>
                  <ToggleGroupItem value="once" className="h-8 text-xs">
                    {t("routineModeOnce")}
                  </ToggleGroupItem>
                </ToggleGroup>
              </div>
              {scheduleKind === "cron" ? (
                <div className="space-y-1.5">
                  <Label>Cron</Label>
                  <Input
                    value={cron}
                    onChange={(e) => setCron(e.target.value)}
                  />
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2.5">
                  <div className="space-y-1.5">
                    <Label>{locale === "zh" ? "日期" : "Date"}</Label>
                    <Input
                      type="date"
                      value={onceDate}
                      onChange={(e) => setOnceDate(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label>{locale === "zh" ? "时间" : "Time"}</Label>
                    <Input
                      type="time"
                      value={onceTime}
                      onChange={(e) => setOnceTime(e.target.value)}
                    />
                  </div>
                </div>
              )}
              <div className="space-y-1.5">
                <Label>{locale === "zh" ? "巡检指令" : "Prompt"}</Label>
                <Textarea
                  rows={3}
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                />
              </div>
              <div className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2">
                <div className="min-w-0 space-y-0.5">
                  <Label className="text-xs font-medium">
                    {t("routineQuietBadge")}
                  </Label>
                  <p className="text-[11px] text-muted-foreground">
                    {t("routineQuietWhenOk")}
                  </p>
                </div>
                <Switch
                  checked={quietWhenOk}
                  onCheckedChange={setQuietWhenOk}
                />
              </div>
            </div>
            <DialogFooter className="shrink-0">
              <Button
                type="button"
                variant="outline"
                onClick={() => setOpen(false)}
              >
                {t("cancel")}
              </Button>
              <Button
                type="button"
                disabled={
                  saveAction.busy ||
                  !title.trim() ||
                  (scheduleKind === "cron" && !cron.trim()) ||
                  !prompt.trim()
                }
                onClick={() => void handleSave()}
              >
                {t("save")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </ScrollArea>
  );
}
