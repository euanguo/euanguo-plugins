import { useMemo, useState } from "react";
import {
  ThreadChat,
  experimental_showErrorToast,
  useBbNavigate,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card, CardContent } from "@bb-ui/card";
import { EmptyStatePanel } from "@bb-ui/empty-state";
import { Input } from "@bb-ui/input";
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
import { ToggleGroup, ToggleGroupItem } from "@bb-ui/toggle-group";
import { useConciergeTasksInbox } from "../../hooks/use-concierge-data.ts";
import { resolveAgentAvatarConfig } from "../../lib/domain/avatar.ts";
import type { AgentSummaryDto } from "../../lib/schemas/concierge.ts";
import {
  CONCIERGE_PANEL_PATH,
  formatConciergeSubPath,
} from "../../lib/ui/subpath.ts";
import type { ConciergeRpcContract } from "../../server/contract.ts";
import { workerStatusMeta } from "../ui/concierge-badges.ts";
import { ConciergeAvatar } from "../ui/concierge-avatar.tsx";
import { LessonProposalCard } from "../ui/lesson-proposal-card.tsx";
import { useConciergeLocale } from "../ui/locale-context.tsx";
import { ResponsiveInspector } from "../ui/responsive-inspector.tsx";

const ALL_AGENTS = "__all__";

export function TasksView({
  agents,
}: {
  agents: readonly AgentSummaryDto[];
}) {
  const { data, refresh } = useConciergeTasksInbox();
  const rpc = useRpc<ConciergeRpcContract>();
  const navigate = useBbNavigate();
  const { locale, t } = useConciergeLocale();

  const [filter, setFilter] = useState<"all" | "needs_you" | "running" | "done">(
    "all",
  );
  const [agentFilter, setAgentFilter] = useState<string>(ALL_AGENTS);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [inspectThread, setInspectThread] = useState<{
    threadId: string;
    title: string;
  } | null>(null);

  const agentMap = useMemo(
    () => new Map(agents.map((a) => [a.id, a])),
    [agents],
  );

  const navToAgent = (agentId: string) =>
    navigate.toPluginPanel(CONCIERGE_PANEL_PATH, {
      subPath: formatConciergeSubPath({ view: "agent", agentId }),
    });

  const navToChannel = (channelId: string) =>
    navigate.toPluginPanel(CONCIERGE_PANEL_PATH, {
      subPath: formatConciergeSubPath({ view: "channel", channelId }),
    });

  const matchAgent = (id: string | null | undefined) =>
    agentFilter === ALL_AGENTS || id === agentFilter;

  const approvals = (data?.approvals ?? []).filter((a) => matchAgent(a.agentId));
  const humanTasks = (data?.humanTasks ?? []).filter((h) => matchAgent(h.agentId));
  const lessons = (data?.lessonProposals ?? []).filter((l) =>
    matchAgent(l.agentId),
  );
  const workers = (data?.workerTasks ?? []).filter((w) => matchAgent(w.agentId));
  const channelTasks = (data?.channelTasks ?? []).filter((ct) =>
    matchAgent(ct.assigneeAgentId),
  );

  const showNeedsYou = filter === "all" || filter === "needs_you";
  const showRunning = filter === "all" || filter === "running";
  const showDone = filter === "all" || filter === "done";

  const activeWorkers = workers.filter(
    (w) => w.status === "queued" || w.status === "running",
  );
  const waitingWorkers = workers.filter((w) => w.status === "waiting");
  const finishedWorkers = workers.filter(
    (w) => w.status === "done" || w.status === "failed" || w.status === "stopped",
  );

  const activeChannelTasks = channelTasks.filter(
    (c) => c.status === "running" || c.status === "todo",
  );
  const needsYouChannelTasks = channelTasks.filter(
    (c) => c.status === "needs_you",
  );
  const finishedChannelTasks = channelTasks.filter(
    (c) => c.status === "done" || c.status === "cancelled",
  );

  async function decideApproval(
    approvalId: string,
    revision: number,
    choice: "approved" | "denied",
  ) {
    setBusyId(approvalId);
    try {
      await rpc.call("decideApproval", {
        approvalId,
        expectedRevision: revision,
        choice,
        note: notes[approvalId] ?? null,
      });
      refresh();
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: "Failed to decide approval",
      });
    } finally {
      setBusyId(null);
    }
  }

  async function resolveHumanTask(
    taskId: string,
    revision: number,
    status: "done" | "snoozed",
  ) {
    setBusyId(taskId);
    try {
      await rpc.call("resolveHumanTask", {
        taskId,
        expectedRevision: revision,
        status,
        snoozedUntil:
          status === "snoozed" ? Date.now() + 60 * 60_000 : undefined,
      });
      refresh();
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: "Failed to update task",
      });
    } finally {
      setBusyId(null);
    }
  }

  async function stopWorker(taskId: string) {
    setBusyId(taskId);
    try {
      await rpc.call("stopWorkerTask", { taskId });
      refresh();
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: "Failed to stop worker",
      });
    } finally {
      setBusyId(null);
    }
  }

  async function actChannelTask(
    taskId: string,
    action: "continue" | "cancel" | "done",
  ) {
    setBusyId(taskId);
    try {
      await rpc.call("updateChannelTaskStatus", { taskId, action });
      refresh();
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: "Failed to update channel task",
      });
    } finally {
      setBusyId(null);
    }
  }

  const now = new Date();
  const visibleNeedsYouCount =
    approvals.length +
    humanTasks.length +
    waitingWorkers.length +
    needsYouChannelTasks.length +
    lessons.length;
  const visibleRunningCount = activeWorkers.length + activeChannelTasks.length;
  const visibleDoneCount = finishedWorkers.length + finishedChannelTasks.length;
  const hasVisibleItems =
    (showNeedsYou && visibleNeedsYouCount > 0) ||
    (showRunning && visibleRunningCount > 0) ||
    (showDone && visibleDoneCount > 0);

  return (
    <ScrollArea className="h-full">
      <div className="mx-auto max-w-4xl space-y-5 px-3.5 py-4 sm:space-y-6 sm:px-6 sm:py-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold tracking-tight sm:text-xl">
              {t("tasksInboxTitle")}
            </h1>
            <p className="mt-0.5 text-xs text-muted-foreground sm:text-sm">
              {locale === "zh"
                ? "汇总全部助理的审批请求、人类待办、自学习建议与后台线程任务。"
                : "Unified triage queue across approvals, human tasks, lesson proposals, and workers."}
            </p>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 sm:gap-3">
          <Card>
            <CardContent className="p-3.5">
              <p className="text-xs text-muted-foreground">
                {t("tasksFilterNeedsYou")}
              </p>
              <p className="mt-1 text-2xl font-semibold tabular-nums text-amber-500">
                {data?.counts.needsYou ?? 0}
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-3.5">
              <p className="text-xs text-muted-foreground">
                {t("tasksFilterRunning")}
              </p>
              <p className="mt-1 text-2xl font-semibold tabular-nums text-sky-500">
                {data?.counts.inProgress ?? 0}
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-3.5">
              <p className="text-xs text-muted-foreground">
                {locale === "zh" ? "待接手" : "Queued / Todo"}
              </p>
              <p className="mt-1 text-2xl font-semibold tabular-nums">
                {data?.counts.todo ?? 0}
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-3.5">
              <p className="text-xs text-muted-foreground">
                {t("tasksFilterDone")}
              </p>
              <p className="mt-1 text-2xl font-semibold tabular-nums text-emerald-500">
                {data?.counts.completed ?? 0}
              </p>
            </CardContent>
          </Card>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <ToggleGroup
            type="single"
            value={filter}
            onValueChange={(v) => {
              if (v) setFilter(v as typeof filter);
            }}
            className="rounded-lg border border-border bg-muted/20 p-0.5"
          >
            <ToggleGroupItem value="all" className="h-8 px-3 text-xs">
              {t("tasksFilterAll")}
            </ToggleGroupItem>
            <ToggleGroupItem value="needs_you" className="h-8 px-3 text-xs">
              {t("tasksFilterNeedsYou")}
            </ToggleGroupItem>
            <ToggleGroupItem value="running" className="h-8 px-3 text-xs">
              {t("tasksFilterRunning")}
            </ToggleGroupItem>
            <ToggleGroupItem value="done" className="h-8 px-3 text-xs">
              {t("tasksFilterDone")}
            </ToggleGroupItem>
          </ToggleGroup>

          <Select value={agentFilter} onValueChange={setAgentFilter}>
            <SelectTrigger
              data-bb-plugin="concierge"
              className="h-8 w-full text-xs sm:w-52"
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
        </div>

        {!hasVisibleItems ? (
          <EmptyStatePanel>{t("tasksEmpty")}</EmptyStatePanel>
        ) : (
          <div className="space-y-5">
            {showNeedsYou && visibleNeedsYouCount > 0 ? (
              <section className="space-y-2.5">
                <h2 className="text-sm font-medium text-muted-foreground">
                  {t("tasksFilterNeedsYou")} ({visibleNeedsYouCount})
                </h2>

                {approvals.map((apr) => {
                  const ag = agentMap.get(apr.agentId);
                  return (
                    <Card key={apr.id} className="border-amber-500/40">
                      <CardContent className="space-y-2.5 p-3.5 sm:p-4">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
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
                              onClick={() => navToAgent(apr.agentId)}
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
                          <div className="flex items-center gap-2">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={busyId === apr.id}
                              onClick={() =>
                                void decideApproval(apr.id, apr.revision, "denied")
                              }
                            >
                              {t("deny")}
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              disabled={busyId === apr.id}
                              onClick={() =>
                                void decideApproval(
                                  apr.id,
                                  apr.revision,
                                  "approved",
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
                      <CardContent className="space-y-2 p-3.5 sm:p-4">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            {ag ? (
                              <ConciergeAvatar
                                config={resolveAgentAvatarConfig(ag)}
                                size="xs"
                                live={false}
                              />
                            ) : null}
                            <Pill variant="outline" size="sm">
                              {task.kind}
                            </Pill>
                            <span className="text-sm font-medium">
                              {task.title}
                            </span>
                            {task.blocking ? (
                              <Badge className="concierge-badge-danger">
                                {t("blockingBadge")}
                              </Badge>
                            ) : null}
                          </div>
                          <div className="flex items-center gap-2">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={busyId === task.id}
                              onClick={() =>
                                void resolveHumanTask(
                                  task.id,
                                  task.revision,
                                  "snoozed",
                                )
                              }
                            >
                              {t("snooze1h")}
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              disabled={busyId === task.id}
                              onClick={() =>
                                void resolveHumanTask(
                                  task.id,
                                  task.revision,
                                  "done",
                                )
                              }
                            >
                              {t("markDone")}
                            </Button>
                          </div>
                        </div>
                        {task.stepsMarkdown ? (
                          <p className="whitespace-pre-line text-xs text-muted-foreground">
                            {task.stepsMarkdown}
                          </p>
                        ) : null}
                      </CardContent>
                    </Card>
                  );
                })}

                {lessons.map((proposal) => (
                  <LessonProposalCard
                    key={proposal.id}
                    proposal={proposal}
                    onUpdated={refresh}
                  />
                ))}

                {needsYouChannelTasks.map((ct) => (
                  <Card key={ct.id} className="border-amber-500/40">
                    <CardContent className="flex flex-wrap items-center justify-between gap-3 p-3.5">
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
                      <div className="flex items-center gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => navToChannel(ct.channelId)}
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
              </section>
            ) : null}

            {showRunning && visibleRunningCount > 0 ? (
              <section className="space-y-2.5">
                <h2 className="text-sm font-medium text-muted-foreground">
                  {t("tasksFilterRunning")} ({visibleRunningCount})
                </h2>

                {activeWorkers.map((w) => {
                  const meta = workerStatusMeta(w.status);
                  const ag = agentMap.get(w.agentId);
                  return (
                    <Card key={w.id}>
                      <CardContent className="flex flex-wrap items-center justify-between gap-3 p-3.5">
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            {ag ? (
                              <ConciergeAvatar
                                config={resolveAgentAvatarConfig(ag)}
                                size="xs"
                                live={false}
                              />
                            ) : null}
                            <Badge className={meta.badgeClass}>
                              {t(meta.labelKey)}
                            </Badge>
                            <span className="truncate text-sm font-medium">
                              {w.title}
                            </span>
                            <span className="text-xs text-muted-foreground">
                              {w.agentName}
                            </span>
                          </div>
                          {w.summary ? (
                            <p className="truncate text-xs text-muted-foreground">
                              {w.summary}
                            </p>
                          ) : null}
                        </div>
                        <div className="flex items-center gap-2">
                          {w.threadId ? (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() =>
                                setInspectThread({
                                  threadId: w.threadId as string,
                                  title: w.title,
                                })
                              }
                            >
                              {t("inspectThread")}
                            </Button>
                          ) : null}
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="text-destructive"
                            disabled={busyId === w.id}
                            onClick={() => void stopWorker(w.id)}
                          >
                            {t("stopWorker")}
                          </Button>
                        </div>
                      </CardContent>
                    </Card>
                  );
                })}

                {activeChannelTasks.map((ct) => (
                  <Card key={ct.id}>
                    <CardContent className="flex flex-wrap items-center justify-between gap-3 p-3.5">
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-2">
                          <Pill variant="outline" size="sm">
                            #{ct.channelName}
                          </Pill>
                          <Badge className="concierge-badge-info">
                            {ct.status === "running"
                              ? locale === "zh"
                                ? "执行中"
                                : "Running"
                              : locale === "zh"
                                ? "待接手"
                                : "To Do"}
                          </Badge>
                          <span className="text-sm font-medium">{ct.title}</span>
                          {ct.assigneeAgentName ? (
                            <span className="text-xs text-muted-foreground">
                              → @{ct.assigneeAgentName}
                            </span>
                          ) : null}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => navToChannel(ct.channelId)}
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
              </section>
            ) : null}

            {showDone && visibleDoneCount > 0 ? (
              <section className="space-y-2.5">
                <h2 className="text-sm font-medium text-muted-foreground">
                  {t("tasksFilterDone")} ({visibleDoneCount})
                </h2>
                {finishedWorkers.slice(0, 12).map((w) => {
                  const meta = workerStatusMeta(w.status);
                  return (
                    <Card key={w.id}>
                      <CardContent className="flex flex-wrap items-center justify-between gap-3 p-3">
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge className={meta.badgeClass}>
                              {t(meta.labelKey)}
                            </Badge>
                            <span className="truncate text-sm font-medium">
                              {w.title}
                            </span>
                            <span className="text-xs text-muted-foreground">
                              {w.agentName}
                            </span>
                          </div>
                          {w.summary ? (
                            <p className="line-clamp-2 text-xs text-muted-foreground">
                              {w.summary}
                            </p>
                          ) : null}
                        </div>
                        <div className="flex items-center gap-2">
                          <MessageTime
                            timestamp={w.updatedAt}
                            label={formatDayMessageTime(w.updatedAt, now)}
                            className="text-xs text-muted-foreground"
                          />
                          {w.threadId ? (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() =>
                                setInspectThread({
                                  threadId: w.threadId as string,
                                  title: w.title,
                                })
                              }
                            >
                              {t("inspectThread")}
                            </Button>
                          ) : null}
                        </div>
                      </CardContent>
                    </Card>
                  );
                })}
                {finishedChannelTasks.slice(0, 8).map((ct) => (
                  <Card key={ct.id}>
                    <CardContent className="flex items-center justify-between gap-3 p-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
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
                          <span className="truncate text-sm font-medium">
                            {ct.title}
                          </span>
                        </div>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => navToChannel(ct.channelId)}
                      >
                        #{ct.channelName}
                      </Button>
                    </CardContent>
                  </Card>
                ))}
              </section>
            ) : null}
          </div>
        )}
      </div>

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
