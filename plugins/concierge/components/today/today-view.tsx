import { useState } from "react";
import {
  Markdown,
  UrlLink,
  experimental_copyToClipboard,
  experimental_showErrorToast,
  useBbNavigate,
  useRpc,
} from "@get-bb/plugin-sdk/app";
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
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@bb-ui/dialog";
import { EmptyState, EmptyStatePanel } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import { MessageTime, formatShortMessageTime } from "@bb-ui/message-time";
import { Pill } from "@bb-ui/pill";
import { ScrollArea } from "@bb-ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import { Textarea } from "@bb-ui/textarea";
import { useConciergeToday } from "../../hooks/use-concierge-data.ts";
import { detectSensitiveContent } from "../../lib/domain/sensitive-filter.ts";
import type {
  AgentSummaryDto,
  HumanTaskKind,
} from "../../lib/schemas/concierge.ts";
import {
  CONCIERGE_PANEL_PATH,
  formatConciergeSubPath,
} from "../../lib/ui/subpath.ts";
import type { ConciergeRpcContract } from "../../server/contract.ts";
import {
  decisionOutcomeBadgeClass,
  formatDecisionOutcomeLabel,
  formatHorizonLabel,
} from "../ui/concierge-badges.ts";
import { useConciergeLocale } from "../ui/locale-context.tsx";
import { Z_DIALOG } from "../ui/overlay-layers.ts";

export function TodayView({
  agents,
}: {
  agents: readonly AgentSummaryDto[];
}) {
  const { data, loading, refresh } = useConciergeToday();
  const rpc = useRpc<ConciergeRpcContract>();
  const navigate = useBbNavigate();
  const { locale, t } = useConciergeLocale();

  const [notesByApproval, setNotesByApproval] = useState<Record<string, string>>({});
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [taskModalOpen, setTaskModalOpen] = useState(false);
  const [taskTitle, setTaskTitle] = useState("");
  const [taskKind, setTaskKind] = useState<HumanTaskKind>("setup");
  const [taskSteps, setTaskSteps] = useState("");
  const [taskUrl, setTaskUrl] = useState("");
  const [taskError, setTaskError] = useState<string | null>(null);

  const sensitiveInTask =
    detectSensitiveContent(`${taskTitle}\n${taskSteps}`).length > 0;

  async function handleCopyDraft(itemId: string, text: string) {
    const ok = await experimental_copyToClipboard({ text });
    if (ok) {
      setCopiedId(itemId);
      window.setTimeout(() => {
        setCopiedId((prev) => (prev === itemId ? null : prev));
      }, 1500);
    }
  }

  async function decideApproval(
    approvalId: string,
    revision: number,
    choice: "approved" | "denied",
  ) {
    setBusyKey(approvalId);
    try {
      await rpc.call("decideApproval", {
        approvalId,
        expectedRevision: revision,
        choice,
        note: notesByApproval[approvalId] ?? null,
      });
      refresh();
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: "Failed to decide approval",
      });
    } finally {
      setBusyKey(null);
    }
  }

  async function resolveTask(
    taskId: string,
    revision: number,
    status: "done" | "snoozed" | "delegated_to_agent",
    snoozedUntil?: number,
  ) {
    setBusyKey(taskId);
    try {
      await rpc.call("resolveHumanTask", {
        taskId,
        expectedRevision: revision,
        status,
        snoozedUntil: snoozedUntil ?? null,
      });
      refresh();
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: "Failed to update task",
      });
    } finally {
      setBusyKey(null);
    }
  }

  async function handleCreateTask() {
    if (!taskTitle.trim() || sensitiveInTask) return;
    setBusyKey("create-task");
    setTaskError(null);
    try {
      await rpc.call("createHumanTask", {
        agentId: agents[0]?.id ?? null,
        kind: taskKind,
        blocking: false,
        title: taskTitle.trim(),
        stepsMarkdown: taskSteps.trim(),
        actionUrl: taskUrl.trim() || null,
      });
      setTaskTitle("");
      setTaskSteps("");
      setTaskUrl("");
      setTaskModalOpen(false);
      refresh();
    } catch (err) {
      setTaskError(err instanceof Error ? err.message : String(err));
      experimental_showErrorToast({
        error: err,
        fallbackMessage: "Failed to add human task",
      });
    } finally {
      setBusyKey(null);
    }
  }

  const counts = data?.counts;
  const now = new Date();
  const isCalm =
    !loading &&
    data &&
    data.approvals.length === 0 &&
    data.humanTasks.length === 0 &&
    data.briefings.length === 0;

  return (
    <ScrollArea className="h-full">
      <div className="mx-auto max-w-3xl space-y-5 px-3.5 py-4 sm:space-y-6 sm:px-6 sm:py-8">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
          <div className="space-y-1">
            <h1 className="text-lg font-semibold tracking-tight sm:text-xl">
              {t("todayGreeting")}
            </h1>
            <p className="text-xs text-muted-foreground sm:text-sm">
              {t("todaySubtitle")}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-9 sm:h-8"
              onClick={() => setTaskModalOpen(true)}
            >
              <Icon name="Plus" className="size-3.5" />
              {t("addHumanTask")}
            </Button>
            <Button
              type="button"
              variant={data?.globalPaused ? "default" : "outline"}
              size="sm"
              className="h-9 sm:h-8"
              onClick={() =>
                void rpc
                  .call("setEmergencyPause", {
                    paused: !(data?.globalPaused ?? false),
                  })
                  .then(refresh)
              }
            >
              <Icon name="ShieldAlert" className="size-3.5" />
              {data?.globalPaused ? t("resumeAll") : t("pauseAll")}
            </Button>
          </div>
        </div>

        {data?.globalPaused ? (
          <Alert variant="destructive">
            <AlertTitle>{t("emergencyPauseOn")}</AlertTitle>
          </Alert>
        ) : null}

        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 sm:gap-3">
          <Card>
            <CardContent className="p-3 sm:p-4">
              <p className="text-xs text-muted-foreground">
                {t("metricApprovals")}
              </p>
              <p className="mt-1 text-xl font-semibold sm:text-2xl">
                {counts?.pendingApprovals ?? 0}
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-3 sm:p-4">
              <p className="text-xs text-muted-foreground">
                {t("metricHumanTasks")}
              </p>
              <p className="mt-1 text-xl font-semibold sm:text-2xl">
                {counts?.openHumanTasks ?? 0}
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-3 sm:p-4">
              <p className="text-xs text-muted-foreground">
                {t("metricNowBriefings")}
              </p>
              <p className="mt-1 text-xl font-semibold sm:text-2xl">
                {counts?.nowBriefings ?? 0}
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-3 sm:p-4">
              <p className="text-xs text-muted-foreground">
                {t("metricActiveAgents")}
              </p>
              <p className="mt-1 text-xl font-semibold sm:text-2xl">
                {counts?.activeAgents ?? 0}
              </p>
            </CardContent>
          </Card>
        </div>

        {isCalm ? (
          <EmptyStatePanel className="py-10 sm:py-12">
            <div className="flex flex-col items-center gap-2">
              <Icon
                name="CheckCircle2"
                className="size-8 text-emerald-500/80"
              />
              <p className="text-base font-medium text-foreground">
                {t("todayEmptyTitle")}
              </p>
              <EmptyState message={t("todayEmptyDetail")} />
            </div>
          </EmptyStatePanel>
        ) : null}

        {(data?.approvals.length ?? 0) > 0 ? (
          <section className="space-y-3">
            <h2 className="text-sm font-medium text-muted-foreground">
              {t("approvalsTitle")}
            </h2>
            {data?.approvals.map((apr) => (
              <Card key={apr.id}>
                <CardHeader className="pb-2">
                  <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between">
                    <CardTitle className="text-base">{apr.title}</CardTitle>
                    <Badge className="concierge-badge-warning w-fit shrink-0">
                      {apr.agentName} · {apr.autonomyLevel}
                    </Badge>
                  </div>
                  <CardDescription>{apr.actionSummary}</CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  <p className="text-xs text-muted-foreground">
                    {apr.riskSummary}
                  </p>
                  {apr.reviewerVerdict ? (
                    <p className="rounded-md bg-muted/40 px-2.5 py-1.5 text-xs text-muted-foreground">
                      {apr.reviewerVerdict}
                    </p>
                  ) : null}
                  <Textarea
                    rows={2}
                    placeholder={t("decisionNotePlaceholder")}
                    value={notesByApproval[apr.id] ?? ""}
                    onChange={(e) =>
                      setNotesByApproval((prev) => ({
                        ...prev,
                        [apr.id]: e.target.value,
                      }))
                    }
                  />
                  <div className="grid grid-cols-2 gap-2 sm:flex sm:justify-end">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-9 sm:h-8"
                      disabled={busyKey === apr.id}
                      onClick={() =>
                        void decideApproval(apr.id, apr.revision, "denied")
                      }
                    >
                      {t("deny")}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      className="h-9 sm:h-8"
                      disabled={busyKey === apr.id}
                      onClick={() =>
                        void decideApproval(apr.id, apr.revision, "approved")
                      }
                    >
                      {t("approve")}
                    </Button>
                  </div>
                </CardContent>
              </Card>
            ))}
          </section>
        ) : null}

        {(data?.humanTasks.length ?? 0) > 0 ? (
          <section className="space-y-3">
            <h2 className="text-sm font-medium text-muted-foreground">
              {t("humanTasksTitle")}
            </h2>
            {data?.humanTasks.map((task) => (
              <Card key={task.id}>
                <CardContent className="flex items-start gap-3 p-3.5 sm:p-4">
                  <Checkbox
                    checked={false}
                    disabled={busyKey === task.id}
                    onCheckedChange={() =>
                      void resolveTask(task.id, task.revision, "done")
                    }
                    className="mt-1"
                  />
                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                      <span className="text-sm font-medium">{task.title}</span>
                      <Pill variant="outline" size="sm">
                        {task.kind}
                      </Pill>
                      {task.blocking ? (
                        <Badge className="concierge-badge-danger">
                          {t("blockingBadge")}
                        </Badge>
                      ) : null}
                      {task.agentName ? (
                        <Badge variant="secondary">{task.agentName}</Badge>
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
                    {task.resolutionNote ? (
                      <p className="rounded-md bg-muted/40 px-2.5 py-1.5 text-xs text-muted-foreground">
                        {task.resolutionNote}
                      </p>
                    ) : null}
                    <div className="flex flex-wrap gap-2 pt-0.5">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-8 text-xs"
                        disabled={busyKey === task.id}
                        onClick={() =>
                          void resolveTask(task.id, task.revision, "done")
                        }
                      >
                        {t("markDone")}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-8 text-xs"
                        disabled={busyKey === task.id}
                        onClick={() =>
                          void resolveTask(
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
                        disabled={busyKey === task.id}
                        onClick={() =>
                          void resolveTask(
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
            ))}
          </section>
        ) : null}

        {(data?.briefings.length ?? 0) > 0 ? (
          <section className="space-y-3">
            <h2 className="text-sm font-medium text-muted-foreground">
              {t("briefingsTitle")}
            </h2>
            {data?.briefings.map((item) => (
              <Card key={item.id}>
                <CardHeader className="pb-2">
                  <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between">
                    <CardTitle className="text-sm">{item.title}</CardTitle>
                    <Badge
                      className={`w-fit shrink-0 ${
                        item.horizon === "now"
                          ? "concierge-badge-warning"
                          : "concierge-badge-info"
                      }`}
                    >
                      {formatHorizonLabel(item.horizon, locale)}
                    </Badge>
                  </div>
                </CardHeader>
                <CardContent className="space-y-2.5">
                  <Markdown
                    content={item.summary}
                    className="text-xs text-muted-foreground"
                  />
                  <div className="flex flex-wrap gap-2">
                    {(item.agentId ?? agents[0]?.id) ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-8 text-xs"
                        onClick={() => {
                          const targetAgentId = item.agentId ?? agents[0]?.id;
                          if (!targetAgentId) return;
                          void rpc
                            .call("delegateBriefing", {
                              itemId: item.id,
                              agentId: targetAgentId,
                            })
                            .then(() =>
                              navigate.toPluginPanel(CONCIERGE_PANEL_PATH, {
                                subPath: formatConciergeSubPath({
                                  view: "agent",
                                  agentId: targetAgentId,
                                }),
                              }),
                            );
                        }}
                      >
                        {t("delegateAgent")}
                      </Button>
                    ) : null}
                    {item.draftReply ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-8 gap-1.5 text-xs"
                        onClick={() =>
                          void handleCopyDraft(item.id, item.draftReply ?? "")
                        }
                      >
                        <Icon
                          name={copiedId === item.id ? "Check" : "Copy"}
                          className="size-3.5"
                        />
                        {t("copyDraft")}
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-8 text-xs"
                      onClick={() =>
                        void rpc
                          .call("updateBriefingStatus", {
                            itemId: item.id,
                            status: "done",
                          })
                          .then(refresh)
                      }
                    >
                      {t("markDone")}
                    </Button>
                  </div>
                </CardContent>
              </Card>
            ))}
          </section>
        ) : null}

        {(data?.recentDecisions.length ?? 0) > 0 ? (
          <section className="space-y-2.5 pt-2">
            <h2 className="text-sm font-medium text-muted-foreground">
              {t("decisionsTitle")}
            </h2>
            <Card>
              <CardContent className="divide-y divide-border/60 p-0">
                {data?.recentDecisions.slice(0, 8).map((dec) => (
                  <div
                    key={dec.id}
                    className="flex flex-col gap-1.5 px-3.5 py-2.5 text-xs sm:flex-row sm:items-center sm:justify-between sm:gap-2 sm:px-4"
                  >
                    <div className="flex min-w-0 flex-1 items-start gap-2 sm:items-center">
                      <Badge
                        className={`${decisionOutcomeBadgeClass(dec.outcome)} shrink-0 whitespace-nowrap`}
                      >
                        {formatDecisionOutcomeLabel(dec.outcome, locale)}
                      </Badge>
                      <span className="min-w-0 flex-1 break-words font-medium sm:truncate">
                        {locale === "zh" && dec.title.startsWith("Routine run: ")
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
              </CardContent>
            </Card>
          </section>
        ) : null}

        <Dialog open={taskModalOpen} onOpenChange={setTaskModalOpen}>
          <DialogContent
            data-bb-plugin="concierge"
            className={`${Z_DIALOG} max-w-md`}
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
                <Select
                  value={taskKind}
                  onValueChange={(v) => setTaskKind(v as HumanTaskKind)}
                >
                  <SelectTrigger data-bb-plugin="concierge">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent data-bb-plugin="concierge">
                    <SelectItem value="access">access</SelectItem>
                    <SelectItem value="setup">setup</SelectItem>
                    <SelectItem value="payment">payment</SelectItem>
                    <SelectItem value="review">review</SelectItem>
                    <SelectItem value="communicate">communicate</SelectItem>
                    <SelectItem value="physical">physical</SelectItem>
                  </SelectContent>
                </Select>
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
              {taskError ? (
                <p className="text-xs text-destructive-text" role="alert">
                  {taskError}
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
                  !taskTitle.trim() ||
                  sensitiveInTask ||
                  busyKey === "create-task"
                }
                onClick={() => void handleCreateTask()}
              >
                {t("create")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </ScrollArea>
  );
}
