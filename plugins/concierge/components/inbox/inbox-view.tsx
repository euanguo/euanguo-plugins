import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Markdown, ThreadChat, UrlLink, useRpc } from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription, AlertTitle } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@bb-ui/card";
import { Checkbox } from "@bb-ui/checkbox";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@bb-ui/collapsible";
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
import { MessageTime, formatDayMessageTime, formatShortMessageTime } from "@bb-ui/message-time";
import { OverflowFade } from "@bb-ui/overflow-fade";
import { Pill } from "@bb-ui/pill";
import { ScrollArea } from "@bb-ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import { Tabs, TabsList, TabsTrigger } from "@bb-ui/tabs";
import { Textarea } from "@bb-ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@bb-ui/toggle-group";
import {
  useAsyncAction,
  useClipboardCopy,
  useConciergeBriefings,
  useConciergeNavigate,
  useConciergeTasksInbox,
  useConciergeToday,
  useGovernanceActions,
} from "../../hooks/index.ts";
import { resolveAgentAvatarConfig } from "../../lib/domain/avatar.ts";
import { detectSensitiveContent } from "../../lib/domain/sensitive-filter.ts";
import type {
  AgentSummaryDto,
  BriefingHorizon,
  HumanTaskKind,
  WorkerTaskDto,
} from "../../lib/schemas/concierge.ts";
import type { InboxTab } from "../../lib/ui/subpath.ts";
import type { ConciergeRpcContract } from "../../server/contract.ts";
import {
  decisionOutcomeBadgeClass,
  formatDecisionOutcomeLabel,
  formatHorizonLabel,
  formatSourceKindLabel,
  workerStatusMeta,
} from "../ui/concierge-badges.ts";
import { ConciergeAvatar } from "../ui/concierge-avatar.tsx";
import { LessonProposalCard } from "../ui/lesson-proposal-card.tsx";
import { useConciergeLocale } from "../ui/locale-context.tsx";
import { Z_DIALOG } from "../ui/overlay-layers.ts";
import { ResponsiveInspector } from "../ui/responsive-inspector.tsx";

const ALL_AGENTS = "__all__";
const HUMAN_TASK_KINDS: readonly HumanTaskKind[] = [
  "setup",
  "access",
  "review",
  "communicate",
  "payment",
  "physical",
];

function WorkerRowCard({
  worker,
  agent,
  now,
  busyId,
  onInspect,
  onStop,
}: {
  worker: WorkerTaskDto;
  agent: AgentSummaryDto | undefined;
  now: Date;
  busyId: string | null;
  onInspect: (target: { threadId: string; title: string }) => void;
  onStop?: (taskId: string) => void;
}) {
  const { t } = useConciergeLocale();
  const meta = workerStatusMeta(worker.status);
  const canStop =
    onStop &&
    (worker.status === "queued" ||
      worker.status === "running" ||
      worker.status === "waiting");

  return (
    <Card>
      <CardContent className="flex flex-col gap-2.5 p-3.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            {agent ? (
              <ConciergeAvatar
                config={resolveAgentAvatarConfig(agent)}
                size="xs"
                live={false}
              />
            ) : null}
            <Badge className={meta.badgeClass}>{t(meta.labelKey)}</Badge>
            <span className="min-w-0 break-words text-sm font-medium sm:truncate">
              {worker.title}
            </span>
            {agent ? (
              <span className="text-xs text-muted-foreground">
                · {agent.name}
              </span>
            ) : null}
          </div>
          {worker.summary ? (
            <p className="line-clamp-2 text-xs text-muted-foreground">
              {worker.summary}
            </p>
          ) : null}
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-border/50 pt-2 sm:shrink-0 sm:border-0 sm:pt-0">
          <MessageTime
            timestamp={worker.updatedAt}
            label={formatDayMessageTime(worker.updatedAt, now)}
            className="text-xs text-muted-foreground"
          />
          {worker.threadId ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 text-xs"
              onClick={() =>
                onInspect({
                  threadId: worker.threadId as string,
                  title: worker.title,
                })
              }
            >
              {t("inspectThread")}
            </Button>
          ) : null}
          {canStop ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-8 text-xs text-destructive"
              disabled={busyId === worker.id}
              onClick={() => onStop(worker.id)}
            >
              {t("stopWorker")}
            </Button>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}

export function InboxView({
  agents,
  tab = "needs_you",
}: {
  agents: readonly AgentSummaryDto[];
  tab?: InboxTab;
}) {
  const { data: todayData, refresh: refreshToday } = useConciergeToday();
  const { data: inboxData, refresh: refreshInbox } = useConciergeTasksInbox();
  const [horizonFilter, setHorizonFilter] = useState<string>("all");
  const queryHorizon =
    horizonFilter === "all" ? undefined : (horizonFilter as BriefingHorizon);
  const {
    items: briefingItems,
    sources,
    refresh: refreshBriefings,
  } = useConciergeBriefings(queryHorizon);

  const rpc = useRpc<ConciergeRpcContract>();
  const nav = useConciergeNavigate();
  const { locale, t } = useConciergeLocale();
  const { copy: handleCopyDraft, isCopied } = useClipboardCopy();

  const refreshAll = useCallback(() => {
    refreshToday();
    refreshInbox();
    refreshBriefings();
  }, [refreshBriefings, refreshInbox, refreshToday]);

  const {
    busyId,
    runKeyed,
    decideApproval: runDecideApproval,
    resolveHumanTask: runResolveHumanTask,
    stopWorker,
  } = useGovernanceActions(refreshAll);

  const createTaskAction = useAsyncAction();
  const briefingAction = useAsyncAction();
  const syncAction = useAsyncAction();

  const [agentFilter, setAgentFilter] = useState<string>(ALL_AGENTS);
  const [runningFilter, setRunningFilter] = useState<"active" | "queued" | "done">("active");
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [inspectThread, setInspectThread] = useState<{
    threadId: string;
    title: string;
  } | null>(null);

  const [taskModalOpen, setTaskModalOpen] = useState(false);
  const [taskTitle, setTaskTitle] = useState("");
  const [taskKind, setTaskKind] = useState<HumanTaskKind>("setup");
  const [taskSteps, setTaskSteps] = useState("");
  const [taskUrl, setTaskUrl] = useState("");

  const horizonScrollRef = useRef<HTMLDivElement>(null);
  const [horizonOverflow, setHorizonOverflow] = useState({
    left: false,
    right: false,
  });

  const updateHorizonOverflow = useCallback(() => {
    const el = horizonScrollRef.current;
    if (!el) return;
    const left = el.scrollLeft > 2;
    const right = el.scrollWidth - el.scrollLeft - el.clientWidth > 2;
    setHorizonOverflow((prev) =>
      prev.left === left && prev.right === right ? prev : { left, right },
    );
  }, []);

  useEffect(() => {
    if (tab === "briefings") {
      updateHorizonOverflow();
    }
    window.addEventListener("resize", updateHorizonOverflow, { passive: true });
    return () => window.removeEventListener("resize", updateHorizonOverflow);
  }, [updateHorizonOverflow, tab]);

  const agentMap = useMemo(
    () => new Map(agents.map((a) => [a.id, a])),
    [agents],
  );
  const matchAgent = (id: string | null | undefined) =>
    agentFilter === ALL_AGENTS || id === agentFilter;

  const approvals = (inboxData?.approvals ?? []).filter((a) =>
    matchAgent(a.agentId),
  );
  const humanTasks = (inboxData?.humanTasks ?? []).filter((h) =>
    matchAgent(h.agentId),
  );
  const lessons = (inboxData?.lessonProposals ?? []).filter((l) =>
    matchAgent(l.agentId),
  );
  const workers = (inboxData?.workerTasks ?? []).filter((w) =>
    matchAgent(w.agentId),
  );
  const channelTasks = (inboxData?.channelTasks ?? []).filter((ct) =>
    matchAgent(ct.assigneeAgentId),
  );

  const waitingWorkers = workers.filter((w) => w.status === "waiting");
  const activeWorkers = workers.filter((w) => w.status === "running");
  const queuedWorkers = workers.filter((w) => w.status === "queued");
  const finishedWorkers = workers.filter(
    (w) => w.status === "done" || w.status === "failed" || w.status === "stopped",
  );

  const needsYouChannelTasks = channelTasks.filter(
    (c) => c.status === "needs_you",
  );
  const activeChannelTasks = channelTasks.filter((c) => c.status === "running");
  const todoChannelTasks = channelTasks.filter((c) => c.status === "todo");
  const finishedChannelTasks = channelTasks.filter(
    (c) => c.status === "done" || c.status === "cancelled",
  );

  const needsYouCount =
    approvals.length +
    humanTasks.length +
    waitingWorkers.length +
    needsYouChannelTasks.length +
    lessons.length;
  const runningCount =
    activeWorkers.length +
    queuedWorkers.length +
    activeChannelTasks.length +
    todoChannelTasks.length;
  const nowBriefingsCount = todayData?.counts.nowBriefings ?? 0;

  const sensitiveInTask =
    detectSensitiveContent(`${taskTitle}\n${taskSteps}`).length > 0;
  const now = new Date();

  async function handleCreateTask() {
    if (!taskTitle.trim() || sensitiveInTask) return;
    await createTaskAction.run(
      () =>
        rpc.call("createHumanTask", {
          agentId: agents[0]?.id ?? null,
          kind: taskKind,
          blocking: false,
          title: taskTitle.trim(),
          stepsMarkdown: taskSteps.trim(),
          actionUrl: taskUrl.trim() || null,
        }),
      {
        fallbackMessage: "Failed to add human task",
        onSuccess: () => {
          setTaskTitle("");
          setTaskSteps("");
          setTaskUrl("");
          setTaskModalOpen(false);
          refreshAll();
        },
      },
    );
  }

  async function actChannelTask(
    taskId: string,
    action: "continue" | "cancel" | "done",
  ) {
    await runKeyed(
      taskId,
      () => rpc.call("updateChannelTaskStatus", { taskId, action }),
      {
        fallbackMessage: "Failed to update channel task",
        onSuccess: refreshAll,
      },
    );
  }

  async function handleDelegateBriefing(
    itemId: string,
    preferredAgentId: string | null,
  ) {
    const targetAgentId = preferredAgentId ?? agents[0]?.id;
    if (!targetAgentId) return;
    await briefingAction.run(
      () =>
        rpc.call("delegateBriefing", {
          itemId,
          agentId: targetAgentId,
        }),
      {
        fallbackMessage: "Failed to delegate briefing",
        onSuccess: () => nav.toAgent(targetAgentId),
      },
    );
  }

  async function handleSyncAllSources() {
    setSyncNotice(null);
    await syncAction.run(
      () => rpc.call("syncAllDataSources", {}),
      {
        fallbackMessage: "Failed to sync data sources",
        onSuccess: (res) => {
          setSyncNotice(
            locale === "zh"
              ? `已同步 ${res.syncedSources} 个数据源，更新 ${res.syncedItems} 条简报。`
              : `Synced ${res.syncedSources} source(s), updated ${res.syncedItems} item(s).`,
          );
          refreshAll();
        },
      },
    );
  }

  return (
    <ScrollArea className="h-full">
      <div className="concierge-control-surface mx-auto max-w-4xl space-y-5 px-3.5 py-4 sm:space-y-6 sm:px-6 sm:py-8">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div>
            <h1 className="text-lg font-semibold tracking-tight sm:text-xl">
              {t("tasksInboxTitle")}
            </h1>
            <p className="mt-0.5 text-xs text-muted-foreground sm:text-sm">
              {locale === "zh"
                ? "集中审批拍板、跟进运行中任务与阅览个人简报。"
                : "Triage decisions awaiting you, inspect running work, and read personal briefings."}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {tab === "briefings" && sources.length > 0 ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-9 sm:h-8"
                disabled={syncAction.busy}
                onClick={() => void handleSyncAllSources()}
              >
                <Icon name="RotateCcw" className="size-3.5" />
                {t("syncAllSources")}
              </Button>
            ) : null}
            {tab === "briefings" ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-9 sm:h-8"
                onClick={() => nav.toRoutines("sources")}
              >
                {t("manageSources")}
              </Button>
            ) : null}
            <Button
              type="button"
              size="sm"
              className="h-9 sm:h-8"
              onClick={() => setTaskModalOpen(true)}
            >
              <Icon name="Plus" className="size-3.5" />
              {t("addHumanTask")}
            </Button>
          </div>
        </div>

        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
          <Tabs
            value={tab}
            onValueChange={(v) => {
              if (v === "needs_you" || v === "running" || v === "briefings") {
                nav.toInbox(v);
              }
            }}
          >
            <TabsList className="grid h-auto min-h-9 w-full grid-cols-3 sm:inline-grid sm:w-auto">
              <TabsTrigger value="needs_you" className="gap-1.5 text-xs sm:text-sm">
                <span>{t("inboxTabNeedsYou")}</span>
                {needsYouCount > 0 ? (
                  <Badge className="concierge-badge-warning h-4 min-w-4 px-1 text-[10px]">
                    {needsYouCount}
                  </Badge>
                ) : null}
              </TabsTrigger>
              <TabsTrigger value="running" className="gap-1.5 text-xs sm:text-sm">
                <span>{t("inboxTabRunning")}</span>
                {runningCount > 0 ? (
                  <Badge className="concierge-badge-info h-4 min-w-4 px-1 text-[10px]">
                    {runningCount}
                  </Badge>
                ) : null}
              </TabsTrigger>
              <TabsTrigger value="briefings" className="gap-1.5 text-xs sm:text-sm">
                <span>{t("inboxTabBriefings")}</span>
                {nowBriefingsCount > 0 ? (
                  <Badge className="concierge-badge-info h-4 min-w-4 px-1 text-[10px]">
                    {nowBriefingsCount}
                  </Badge>
                ) : null}
              </TabsTrigger>
            </TabsList>
          </Tabs>

          {tab === "needs_you" || tab === "running" ? (
            <Select value={agentFilter} onValueChange={setAgentFilter}>
              <SelectTrigger
                data-bb-plugin="concierge"
                className="h-9 w-full text-xs sm:h-8 sm:w-52"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent data-bb-plugin="concierge">
                <SelectItem value={ALL_AGENTS}>
                  {locale === "zh" ? "全部助理" : "All Assistants"}
                </SelectItem>
                {agents
                  .filter((a) => !a.archived)
                  .map((a) => (
                    <SelectItem key={a.id} value={a.id}>
                      {a.name}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
          ) : null}
        </div>

        {tab === "running" ? (
          <div>
            <ToggleGroup
              type="single"
              value={runningFilter}
              onValueChange={(v) => {
                if (v === "active" || v === "queued" || v === "done") {
                  setRunningFilter(v);
                }
              }}
              className="concierge-segmented grid w-full grid-cols-3 rounded-lg border border-border bg-muted/20 p-0.5 sm:inline-flex sm:w-auto"
            >
              <ToggleGroupItem value="active" className="h-8 px-3 text-xs">
                {t("tasksFilterRunning")} ({activeWorkers.length + activeChannelTasks.length})
              </ToggleGroupItem>
              <ToggleGroupItem value="queued" className="h-8 px-3 text-xs">
                {locale === "zh" ? "排队中" : "Queued"} ({queuedWorkers.length + todoChannelTasks.length})
              </ToggleGroupItem>
              <ToggleGroupItem value="done" className="h-8 px-3 text-xs">
                {t("tasksFilterDone")} ({finishedWorkers.length + finishedChannelTasks.length})
              </ToggleGroupItem>
            </ToggleGroup>
          </div>
        ) : null}

        {tab === "needs_you" ? (
          <div className="space-y-4">
            {needsYouCount === 0 ? (
              <EmptyStatePanel className="py-10 sm:py-12">
                <div className="flex flex-col items-center gap-2">
                  <Icon
                    name="concierge-check-circle-2"
                    className="size-8 text-emerald-500/80"
                  />
                  <p className="text-base font-medium text-foreground">
                    {t("todayEmptyTitle")}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {t("todayEmptyDetail")}
                  </p>
                </div>
              </EmptyStatePanel>
            ) : (
              <>
                {approvals.map((apr) => {
                  const ag = agentMap.get(apr.agentId);
                  return (
                    <Card key={apr.id} className="border-amber-500/40">
                      <CardContent className="space-y-2.5 p-3.5 sm:p-4">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            {ag ? (
                              <ConciergeAvatar
                                config={resolveAgentAvatarConfig(ag)}
                                size="xs"
                                live={false}
                              />
                            ) : null}
                            <Badge className="concierge-badge-warning">
                              {apr.autonomyLevel}
                            </Badge>
                            <span className="text-sm font-semibold">
                              {apr.title}
                            </span>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="h-6 px-1.5 text-xs text-muted-foreground"
                              onClick={() => nav.toAgent(apr.agentId)}
                            >
                              {apr.agentName}
                            </Button>
                          </div>
                          <MessageTime
                            timestamp={apr.createdAt}
                            label={formatDayMessageTime(apr.createdAt, now)}
                            className="text-xs text-muted-foreground"
                          />
                        </div>
                        <p className="text-xs text-foreground">
                          {apr.actionSummary}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {apr.riskSummary}
                        </p>
                        {apr.reviewerVerdict ? (
                          <p className="rounded-md bg-muted/40 px-2.5 py-1.5 text-xs text-muted-foreground">
                            {apr.reviewerVerdict}
                          </p>
                        ) : null}
                        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                          <Input
                            value={notes[apr.id] ?? ""}
                            placeholder={t("decisionNotePlaceholder")}
                            className="h-8 text-xs sm:max-w-xs"
                            onChange={(e) =>
                              setNotes((prev) => ({
                                ...prev,
                                [apr.id]: e.target.value,
                              }))
                            }
                          />
                          <div className="grid grid-cols-2 gap-2 sm:flex sm:items-center">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-9 sm:h-8"
                              disabled={busyId === apr.id}
                              onClick={() =>
                                void runDecideApproval(
                                  apr.id,
                                  apr.revision,
                                  "denied",
                                  notes[apr.id] ?? null,
                                )
                              }
                            >
                              {t("deny")}
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              className="h-9 sm:h-8"
                              disabled={busyId === apr.id}
                              onClick={() =>
                                void runDecideApproval(
                                  apr.id,
                                  apr.revision,
                                  "approved",
                                  notes[apr.id] ?? null,
                                )
                              }
                            >
                              {t("approve")}
                            </Button>
                          </div>
                        </div>
                      </CardContent>
                    </Card>
                  );
                })}

                {humanTasks.map((task) => {
                  const ag = task.agentId ? agentMap.get(task.agentId) : null;
                  return (
                    <Card key={task.id}>
                      <CardContent className="flex items-start gap-3 p-3.5 sm:p-4">
                        <Checkbox
                          checked={false}
                          disabled={busyId === task.id}
                          onCheckedChange={() =>
                            void runResolveHumanTask(
                              task.id,
                              task.revision,
                              "done",
                            )
                          }
                          className="mt-1"
                        />
                        <div className="min-w-0 flex-1 space-y-2">
                          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                            {ag ? (
                              <ConciergeAvatar
                                config={resolveAgentAvatarConfig(ag)}
                                size="xs"
                                live={false}
                              />
                            ) : null}
                            <span className="text-sm font-medium">
                              {task.title}
                            </span>
                            <Pill variant="outline" size="sm">
                              {task.kind}
                            </Pill>
                            {task.blocking ? (
                              <Badge className="concierge-badge-danger">
                                {t("blockingBadge")}
                              </Badge>
                            ) : null}
                            {task.agentName ? (
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="h-6 px-1.5 text-xs text-muted-foreground"
                                onClick={() => {
                                  if (task.agentId) nav.toAgent(task.agentId);
                                }}
                              >
                                {task.agentName}
                              </Button>
                            ) : null}
                          </div>
                          {task.stepsMarkdown ? (
                            <Markdown
                              content={task.stepsMarkdown}
                              className="text-xs text-muted-foreground"
                            />
                          ) : null}
                          {task.actionUrl ? (
                            <UrlLink
                              href={task.actionUrl}
                              className="inline-flex items-center gap-1 text-xs font-medium text-primary underline underline-offset-2"
                            >
                              <Icon name="ExternalLink" className="size-3" />
                              {t("actionOpenUrl")}
                            </UrlLink>
                          ) : null}
                          {task.expectedEnvVars.length > 0 ? (
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-[11px] text-muted-foreground">
                                {t("envVarsLabel")}:
                              </span>
                              {task.expectedEnvVars.map((envName) => (
                                <Pill key={envName} variant="outline" size="sm">
                                  {envName}
                                </Pill>
                              ))}
                            </div>
                          ) : null}
                          <div className="flex flex-wrap gap-2 pt-0.5">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-8 text-xs"
                              disabled={busyId === task.id}
                              onClick={() =>
                                void runResolveHumanTask(
                                  task.id,
                                  task.revision,
                                  "done",
                                )
                              }
                            >
                              {t("markDone")}
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-8 text-xs"
                              disabled={busyId === task.id}
                              onClick={() =>
                                void runResolveHumanTask(
                                  task.id,
                                  task.revision,
                                  "delegated_to_agent",
                                )
                              }
                            >
                              {t("letAgentTry")}
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-8 text-xs"
                              disabled={busyId === task.id}
                              onClick={() =>
                                void runResolveHumanTask(
                                  task.id,
                                  task.revision,
                                  "snoozed",
                                  Date.now() + 3_600_000,
                                )
                              }
                            >
                              {t("snooze1h")}
                            </Button>
                          </div>
                        </div>
                      </CardContent>
                    </Card>
                  );
                })}

                {lessons.map((proposal) => (
                  <LessonProposalCard
                    key={proposal.id}
                    proposal={proposal}
                    onUpdated={refreshAll}
                  />
                ))}

                {waitingWorkers.map((w) => (
                  <WorkerRowCard
                    key={w.id}
                    worker={w}
                    agent={agentMap.get(w.agentId)}
                    now={now}
                    busyId={busyId}
                    onInspect={setInspectThread}
                    onStop={(id) => void stopWorker(id)}
                  />
                ))}

                {needsYouChannelTasks.map((ct) => (
                  <Card key={ct.id} className="border-amber-500/40">
                    <CardContent className="flex flex-col gap-2.5 p-3.5 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <Pill variant="outline" size="sm">
                            #{ct.channelName}
                          </Pill>
                          <Badge className="concierge-badge-warning">
                            {locale === "zh" ? "等你确认" : "Needs You"}
                          </Badge>
                          <span className="text-sm font-medium">{ct.title}</span>
                        </div>
                        {ct.summary ? (
                          <p className="text-xs text-muted-foreground">
                            {ct.summary}
                          </p>
                        ) : null}
                      </div>
                      <div className="flex items-center justify-end gap-2 border-t border-border/50 pt-2 sm:border-0 sm:pt-0">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => nav.toChannel(ct.channelId)}
                        >
                          #{ct.channelName}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          disabled={busyId === ct.id}
                          onClick={() => void actChannelTask(ct.id, "continue")}
                        >
                          {t("channelTaskContinue")}
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </>
            )}

            {(todayData?.recentDecisions.length ?? 0) > 0 ? (
              <Collapsible className="rounded-lg border border-border/80 bg-card/60">
                <CollapsibleTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    className="flex h-10 w-full items-center justify-between px-3.5 text-xs font-medium text-muted-foreground"
                  >
                    <span>
                      {t("decisionsTitle")} (
                      {todayData?.recentDecisions.length ?? 0})
                    </span>
                    <Icon name="ChevronDown" className="size-3.5 opacity-70" />
                  </Button>
                </CollapsibleTrigger>
                <CollapsibleContent className="divide-y divide-border/60 border-t border-border/60">
                  {todayData?.recentDecisions.slice(0, 8).map((dec) => (
                    <div
                      key={dec.id}
                      className="flex flex-col gap-1.5 px-3.5 py-2.5 text-xs sm:flex-row sm:items-center sm:justify-between sm:gap-2"
                    >
                      <div className="flex min-w-0 flex-1 items-start gap-2 sm:items-center">
                        <Badge
                          className={`${decisionOutcomeBadgeClass(dec.outcome)} shrink-0 whitespace-nowrap`}
                        >
                          {formatDecisionOutcomeLabel(dec.outcome, locale)}
                        </Badge>
                        <span className="min-w-0 flex-1 break-words font-medium sm:truncate">
                          {locale === "zh" &&
                          dec.title.startsWith("Routine run: ")
                            ? `定时巡检：${dec.title.slice("Routine run: ".length)}`
                            : dec.title}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground sm:shrink-0 sm:justify-end">
                        <Pill variant="outline" size="sm">
                          {dec.autonomyLevel}
                        </Pill>
                        <MessageTime
                          timestamp={dec.createdAt}
                          label={formatShortMessageTime(dec.createdAt, now)}
                        />
                      </div>
                    </div>
                  ))}
                </CollapsibleContent>
              </Collapsible>
            ) : null}
          </div>
        ) : null}

        {tab === "running" ? (
          <div className="space-y-3">
            {runningFilter === "active" ? (
              activeWorkers.length + activeChannelTasks.length === 0 ? (
                <EmptyStatePanel>{t("tasksEmpty")}</EmptyStatePanel>
              ) : (
                <>
                  {activeWorkers.map((w) => (
                    <WorkerRowCard
                      key={w.id}
                      worker={w}
                      agent={agentMap.get(w.agentId)}
                      now={now}
                      busyId={busyId}
                      onInspect={setInspectThread}
                      onStop={(id) => void stopWorker(id)}
                    />
                  ))}
                  {activeChannelTasks.map((ct) => (
                    <Card key={ct.id}>
                      <CardContent className="flex flex-col gap-2.5 p-3.5 sm:flex-row sm:items-center sm:justify-between">
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <Pill variant="outline" size="sm">
                              #{ct.channelName}
                            </Pill>
                            <Badge className="concierge-badge-info">
                              {locale === "zh" ? "执行中" : "Running"}
                            </Badge>
                            <span className="text-sm font-medium">
                              {ct.title}
                            </span>
                            {ct.assigneeAgentName ? (
                              <span className="text-xs text-muted-foreground">
                                · @{ct.assigneeAgentName}
                              </span>
                            ) : null}
                          </div>
                        </div>
                        <div className="flex items-center justify-end gap-2 border-t border-border/50 pt-2 sm:border-0 sm:pt-0">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => nav.toChannel(ct.channelId)}
                          >
                            #{ct.channelName}
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            disabled={busyId === ct.id}
                            onClick={() => void actChannelTask(ct.id, "cancel")}
                          >
                            {t("channelTaskCancel")}
                          </Button>
                        </div>
                      </CardContent>
                    </Card>
                  ))}
                </>
              )
            ) : runningFilter === "queued" ? (
              queuedWorkers.length + todoChannelTasks.length === 0 ? (
                <EmptyStatePanel>{t("tasksEmpty")}</EmptyStatePanel>
              ) : (
                <>
                  {queuedWorkers.map((w) => (
                    <WorkerRowCard
                      key={w.id}
                      worker={w}
                      agent={agentMap.get(w.agentId)}
                      now={now}
                      busyId={busyId}
                      onInspect={setInspectThread}
                      onStop={(id) => void stopWorker(id)}
                    />
                  ))}
                  {todoChannelTasks.map((ct) => (
                    <Card key={ct.id}>
                      <CardContent className="flex flex-col gap-2.5 p-3.5 sm:flex-row sm:items-center sm:justify-between">
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Pill variant="outline" size="sm">
                              #{ct.channelName}
                            </Pill>
                            <Badge variant="secondary">
                              {locale === "zh" ? "待接手" : "To Do"}
                            </Badge>
                            <span className="text-sm font-medium">
                              {ct.title}
                            </span>
                          </div>
                        </div>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => nav.toChannel(ct.channelId)}
                        >
                          #{ct.channelName}
                        </Button>
                      </CardContent>
                    </Card>
                  ))}
                </>
              )
            ) : finishedWorkers.length + finishedChannelTasks.length === 0 ? (
              <EmptyStatePanel>{t("tasksEmpty")}</EmptyStatePanel>
            ) : (
              <>
                {finishedWorkers.slice(0, 15).map((w) => (
                  <WorkerRowCard
                    key={w.id}
                    worker={w}
                    agent={agentMap.get(w.agentId)}
                    now={now}
                    busyId={busyId}
                    onInspect={setInspectThread}
                  />
                ))}
                {finishedChannelTasks.slice(0, 10).map((ct) => (
                  <Card key={ct.id}>
                    <CardContent className="flex flex-col gap-2 p-3.5 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <Pill variant="outline" size="sm">
                            #{ct.channelName}
                          </Pill>
                          <Badge variant="secondary">
                            {ct.status === "done"
                              ? locale === "zh"
                                ? "已完成"
                                : "Done"
                              : locale === "zh"
                                ? "已取消"
                                : "Cancelled"}
                          </Badge>
                          <span className="min-w-0 break-words text-sm font-medium sm:truncate">
                            {ct.title}
                          </span>
                        </div>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => nav.toChannel(ct.channelId)}
                      >
                        #{ct.channelName}
                      </Button>
                    </CardContent>
                  </Card>
                ))}
              </>
            )}
          </div>
        ) : null}

        {tab === "briefings" ? (
          <div className="space-y-4">
            {syncNotice ? (
              <p className="text-xs text-muted-foreground" role="status">
                {syncNotice}
              </p>
            ) : null}

            {sources.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-border/70 bg-muted/20 px-3 py-2">
                <span className="mr-1 text-[11px] font-medium text-muted-foreground">
                  {locale === "zh" ? "数据源" : "Sources"}:
                </span>
                {sources.map((src) => (
                  <Badge
                    key={src.id}
                    variant="outline"
                    className={
                      src.preflightStatus === "passed"
                        ? "concierge-badge-success text-[11px]"
                        : src.preflightStatus === "failed"
                          ? "concierge-badge-danger text-[11px]"
                          : "text-[11px]"
                    }
                  >
                    {src.name}
                  </Badge>
                ))}
              </div>
            ) : null}

            <Tabs value={horizonFilter} onValueChange={setHorizonFilter}>
              <div className="relative min-w-0">
                <div
                  ref={horizonScrollRef}
                  onScroll={updateHorizonOverflow}
                  className="concierge-no-scrollbar overflow-x-auto"
                >
                  <TabsList className="h-auto min-h-9 w-fit max-w-full justify-start">
                    <TabsTrigger value="all" className="shrink-0">
                      {locale === "zh" ? "全部" : "All"}
                    </TabsTrigger>
                    <TabsTrigger value="now" className="shrink-0">
                      {locale === "zh" ? "即刻" : "Now"}
                    </TabsTrigger>
                    <TabsTrigger value="next" className="shrink-0">
                      {locale === "zh" ? "随后" : "Next"}
                    </TabsTrigger>
                    <TabsTrigger value="later" className="shrink-0">
                      {locale === "zh" ? "稍后" : "Later"}
                    </TabsTrigger>
                    <TabsTrigger value="nice_to_know" className="shrink-0">
                      {locale === "zh" ? "阅知" : "FYI"}
                    </TabsTrigger>
                  </TabsList>
                </div>
                {horizonOverflow.left ? (
                  <OverflowFade placement="left" size="default" />
                ) : null}
                {horizonOverflow.right ? (
                  <OverflowFade placement="right" size="default" />
                ) : null}
              </div>
            </Tabs>

            {briefingItems.length === 0 ? (
              <EmptyStatePanel>{t("noBriefings")}</EmptyStatePanel>
            ) : (
              <div className="space-y-3">
                {briefingItems.map((item) => (
                  <Card key={item.id}>
                    <CardHeader className="pb-2">
                      <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between">
                        <CardTitle className="text-sm">{item.title}</CardTitle>
                        {item.horizon === "now" ? (
                          <Badge className="concierge-badge-warning w-fit shrink-0 text-[11px]">
                            {formatSourceKindLabel(item.sourceKind, locale)} ·{" "}
                            {formatHorizonLabel(item.horizon, locale)}
                          </Badge>
                        ) : item.horizon === "next" ? (
                          <Badge className="concierge-badge-info w-fit shrink-0 text-[11px]">
                            {formatSourceKindLabel(item.sourceKind, locale)} ·{" "}
                            {formatHorizonLabel(item.horizon, locale)}
                          </Badge>
                        ) : (
                          <Pill variant="outline" size="sm" className="w-fit shrink-0">
                            {formatSourceKindLabel(item.sourceKind, locale)} ·{" "}
                            {formatHorizonLabel(item.horizon, locale)}
                          </Pill>
                        )}
                      </div>
                      <CardDescription>{item.summary}</CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-2.5">
                      {item.draftReply ? (
                        <div className="rounded-md border border-border/60 bg-muted/25 p-2.5 text-xs text-foreground/80">
                          <p className="mb-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                            {locale === "zh" ? "草稿预览" : "Draft"}
                          </p>
                          <Markdown
                            content={item.draftReply}
                            className="text-xs text-foreground/80"
                          />
                        </div>
                      ) : null}
                      <div className="flex flex-wrap gap-2">
                        {agents.length > 0 ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            className="h-8 text-xs"
                            onClick={() =>
                              void handleDelegateBriefing(item.id, item.agentId)
                            }
                          >
                            {t("delegateAgent")}
                          </Button>
                        ) : null}
                        {item.draftReply ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-8 gap-1.5 text-xs"
                            onClick={() =>
                              void handleCopyDraft(
                                item.id,
                                item.draftReply ?? "",
                              )
                            }
                          >
                            <Icon
                              name={isCopied(item.id) ? "Check" : "Copy"}
                              className="size-3.5"
                            />
                            {t("copyDraft")}
                          </Button>
                        ) : null}
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-8 text-xs"
                          onClick={() =>
                            void briefingAction.run(
                              () =>
                                rpc.call("updateBriefingStatus", {
                                  itemId: item.id,
                                  status: "done",
                                }),
                              {
                                fallbackMessage:
                                  "Failed to update briefing status",
                                onSuccess: refreshAll,
                              },
                            )
                          }
                        >
                          {t("markDone")}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-8 text-xs text-muted-foreground"
                          onClick={() =>
                            void briefingAction.run(
                              () =>
                                rpc.call("updateBriefingStatus", {
                                  itemId: item.id,
                                  status: "snoozed",
                                  snoozedUntil: Date.now() + 3_600_000,
                                }),
                              {
                                fallbackMessage: "Failed to snooze briefing",
                                onSuccess: refreshAll,
                              },
                            )
                          }
                        >
                          {t("snooze1h")}
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </div>
        ) : null}
      </div>

      <Dialog open={taskModalOpen} onOpenChange={setTaskModalOpen}>
        <DialogContent
          data-bb-plugin="concierge"
          className={`${Z_DIALOG} concierge-control-surface max-w-md`}
        >
          <DialogHeader className="shrink-0">
            <DialogTitle>{t("addHumanTask")}</DialogTitle>
          </DialogHeader>
          <div className="max-h-[62dvh] space-y-3 overflow-y-auto py-2 pr-1">
            <div className="space-y-1.5">
              <Label>{locale === "zh" ? "标题" : "Title"}</Label>
              <Input
                value={taskTitle}
                onChange={(e) => setTaskTitle(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label>{locale === "zh" ? "类型" : "Kind"}</Label>
              <div className="grid grid-cols-3 gap-1.5">
                {HUMAN_TASK_KINDS.map((k) => (
                  <Button
                    key={k}
                    type="button"
                    variant={taskKind === k ? "secondary" : "outline"}
                    size="sm"
                    className={`h-8 text-xs ${
                      taskKind === k ? "border-primary/60" : ""
                    }`}
                    onClick={() => setTaskKind(k)}
                  >
                    {k}
                  </Button>
                ))}
              </div>
            </div>
            <div className="space-y-1.5">
              <Label>{locale === "zh" ? "步骤说明" : "Steps"}</Label>
              <Textarea
                rows={3}
                value={taskSteps}
                onChange={(e) => setTaskSteps(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label>{locale === "zh" ? "参考链接" : "URL"}</Label>
              <Input
                value={taskUrl}
                placeholder="https://..."
                onChange={(e) => setTaskUrl(e.target.value)}
              />
            </div>
            {sensitiveInTask ? (
              <Alert variant="destructive">
                <AlertTitle>{t("sensitiveWarningTitle")}</AlertTitle>
                <AlertDescription>{t("sensitiveWarningBody")}</AlertDescription>
              </Alert>
            ) : null}
            {createTaskAction.error ? (
              <p className="text-xs text-destructive-text" role="alert">
                {createTaskAction.error}
              </p>
            ) : null}
          </div>
          <DialogFooter className="shrink-0">
            <Button
              type="button"
              variant="outline"
              onClick={() => setTaskModalOpen(false)}
            >
              {t("cancel")}
            </Button>
            <Button
              type="button"
              disabled={
                !taskTitle.trim() || sensitiveInTask || createTaskAction.busy
              }
              onClick={() => void handleCreateTask()}
            >
              {t("create")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ResponsiveInspector
        open={Boolean(inspectThread)}
        onOpenChange={(open) => {
          if (!open) setInspectThread(null);
        }}
        size="lg"
        title={inspectThread?.title ?? t("inspectThread")}
      >
        <div className="min-h-0 flex-1 overflow-hidden rounded-lg border border-border">
          {inspectThread ? (
            <ThreadChat
              threadId={inspectThread.threadId}
              variant="full"
              layout="contained"
            />
          ) : null}
        </div>
      </ResponsiveInspector>
    </ScrollArea>
  );
}
