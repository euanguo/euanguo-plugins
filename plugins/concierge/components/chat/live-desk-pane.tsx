import { useState } from "react";
import {
  experimental_FileLink as FileLink,
  experimental_useThreadStorageFiles as useThreadStorageFiles,
  experimental_showErrorToast,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription, AlertTitle } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card, CardContent } from "@bb-ui/card";
import { EmptyState } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import { MessageTime, formatShortMessageTime } from "@bb-ui/message-time";
import { Pill } from "@bb-ui/pill";
import { ScrollArea } from "@bb-ui/scroll-area";
import { Separator } from "@bb-ui/separator";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@bb-ui/tabs";
import { Textarea } from "@bb-ui/textarea";
import { detectSensitiveContent } from "../../lib/domain/sensitive-filter.ts";
import type { AgentDetailDto } from "../../lib/schemas/concierge.ts";
import type { ConciergeRpcContract } from "../../server/contract.ts";
import { workerStatusMeta } from "../ui/concierge-badges.ts";
import { ConciergeProviderIcon } from "../ui/concierge-model-selector.tsx";
import { CreateLessonDialog } from "../ui/create-lesson-dialog.tsx";
import { LessonProposalCard } from "../ui/lesson-proposal-card.tsx";
import { useConciergeLocale } from "../ui/locale-context.tsx";

export function LiveDeskPane({
  detail,
  onRefresh,
  onOpenDrawer,
  onInspectThread,
  onOpenDelegate,
}: {
  detail: AgentDetailDto;
  onRefresh: () => void;
  onOpenDrawer: () => void;
  onInspectThread: (target: { threadId: string; title: string }) => void;
  onOpenDelegate: () => void;
}) {
  const rpc = useRpc<ConciergeRpcContract>();
  const { locale, t } = useConciergeLocale();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notesById, setNotesById] = useState<Record<string, string>>({});
  const [memTitle, setMemTitle] = useState("");
  const [memBody, setMemBody] = useState("");
  const [memBusy, setMemBusy] = useState(false);
  const [lessonOpen, setLessonOpen] = useState(false);
  const [reviewBusy, setReviewBusy] = useState(false);
  const [reviewNotice, setReviewNotice] = useState<string | null>(null);
  const rootThreadId = detail.agent.rootThreadId;
  const storageFiles = useThreadStorageFiles(rootThreadId ?? "", {
    enabled: Boolean(rootThreadId),
  });

  async function handleTriggerMemoryReview() {
    if (reviewBusy) return;
    setReviewBusy(true);
    setReviewNotice(null);
    try {
      const res = await rpc.call("triggerMemoryReview", {
        agentId: detail.agent.id,
      });
      setReviewNotice(
        res.createdCount > 0
          ? `${t("memoryReviewDone")} (+${res.createdCount})`
          : t("memoryReviewDone"),
      );
      onRefresh();
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: "Failed to run memory review",
      });
    } finally {
      setReviewBusy(false);
    }
  }

  const pendingApprovals = detail.approvals.filter((a) => a.status === "pending");
  const openHumanTasks = detail.humanTasks.filter((h) => h.status !== "done");
  const pendingLessons = detail.lessonProposals.filter(
    (p) => p.status === "pending",
  );
  const needsYouCount =
    pendingApprovals.length + openHumanTasks.length + pendingLessons.length;
  const activeWorkers = detail.workerTasks.filter(
    (w) => w.status === "queued" || w.status === "running" || w.status === "waiting",
  );

  const sensitiveMem =
    detectSensitiveContent(`${memTitle}\n${memBody}`).length > 0;
  const now = new Date();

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
        note: notesById[approvalId] ?? null,
      });
      onRefresh();
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: "Failed to resolve approval",
      });
    } finally {
      setBusyId(null);
    }
  }

  async function markHumanTaskDone(taskId: string, revision: number) {
    setBusyId(taskId);
    try {
      await rpc.call("resolveHumanTask", {
        taskId,
        expectedRevision: revision,
        status: "done",
      });
      onRefresh();
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: "Failed to complete task",
      });
    } finally {
      setBusyId(null);
    }
  }

  async function stopWorker(taskId: string) {
    setBusyId(taskId);
    try {
      await rpc.call("stopWorkerTask", { taskId });
      onRefresh();
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: "Failed to stop worker",
      });
    } finally {
      setBusyId(null);
    }
  }

  async function handleQuickAddMemory() {
    if (!memTitle.trim() || !memBody.trim() || sensitiveMem || memBusy) return;
    setMemBusy(true);
    try {
      await rpc.call("saveMemoryBlock", {
        agentId: detail.agent.id,
        title: memTitle.trim(),
        body: memBody.trim(),
        pinned: true,
        source: "user",
      });
      setMemTitle("");
      setMemBody("");
      onRefresh();
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: "Failed to save memory block",
      });
    } finally {
      setMemBusy(false);
    }
  }

  return (
    <aside className="flex h-full w-[336px] shrink-0 flex-col border-l border-border bg-muted/15 xl:w-[368px]">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/70 px-3.5 py-2.5">
        <div className="flex items-center gap-1.5">
          <Icon name="Columns2" className="size-3.5 text-muted-foreground" />
          <span className="text-xs font-semibold">{t("liveDeskToggle")}</span>
          {activeWorkers.length > 0 ? (
            <Badge className="concierge-badge-info px-1.5 py-0 text-[10px]">
              {activeWorkers.length}
            </Badge>
          ) : null}
        </div>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 px-2 text-xs"
            onClick={onOpenDelegate}
          >
            <Icon name="GitBranch" className="mr-1 size-3" />
            {locale === "zh" ? "派发" : "Worker"}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 px-2 text-xs text-muted-foreground"
            onClick={onOpenDrawer}
          >
            {locale === "zh" ? "完整配置" : "Full"}
          </Button>
        </div>
      </div>

      <Tabs
        defaultValue={needsYouCount > 0 ? "needs" : "workers"}
        className="flex min-h-0 flex-1 flex-col"
      >
        <TabsList className="mx-3 mt-2 grid shrink-0 grid-cols-5">
          <TabsTrigger value="workers" className="px-1 text-[11px]">
            {t("liveDeskWorkers")}
            {activeWorkers.length > 0 ? ` (${activeWorkers.length})` : ""}
          </TabsTrigger>
          <TabsTrigger value="needs" className="px-1 text-[11px]">
            {t("liveDeskNeedsYou")}
            {needsYouCount > 0 ? ` (${needsYouCount})` : ""}
          </TabsTrigger>
          <TabsTrigger value="artifacts" className="px-1 text-[11px]">
            {t("liveDeskArtifacts")}
            {storageFiles.status === "ready" && storageFiles.files.length > 0
              ? ` (${storageFiles.files.length})`
              : ""}
          </TabsTrigger>
          <TabsTrigger value="briefings" className="px-1 text-[11px]">
            {t("liveDeskBriefings")}
          </TabsTrigger>
          <TabsTrigger value="soul" className="px-1 text-[11px]">
            {t("liveDeskSoul")}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="workers" className="min-h-0 flex-1">
          <ScrollArea className="h-full px-3 py-2.5">
            <div className="space-y-2.5 pb-4">
              {detail.workerTasks.length === 0 ? (
                <EmptyState message={t("noWorkers")} />
              ) : (
                detail.workerTasks.slice(0, 15).map((task) => {
                  const meta = workerStatusMeta(task.status);
                  const active =
                    task.status === "queued" ||
                    task.status === "running" ||
                    task.status === "waiting";
                  return (
                    <Card key={task.id}>
                      <CardContent className="space-y-2 p-2.5">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-xs font-medium">
                              {task.title}
                            </p>
                            <div className="mt-1 flex flex-wrap items-center gap-1.5">
                              <Badge className={`${meta.badgeClass} text-[10px]`}>
                                {t(meta.labelKey)}
                              </Badge>
                              {task.providerId ? (
                                <Pill variant="outline" size="sm" className="gap-1">
                                  <ConciergeProviderIcon
                                    providerId={task.providerId}
                                    className="size-3"
                                  />
                                  <span className="max-w-28 truncate">
                                    {task.model ?? task.providerId}
                                  </span>
                                </Pill>
                              ) : null}
                            </div>
                          </div>
                          <MessageTime
                            timestamp={task.updatedAt}
                            label={formatShortMessageTime(task.updatedAt, now)}
                            className="shrink-0 text-[10px] text-muted-foreground"
                          />
                        </div>

                        {task.summary ? (
                          <p className="line-clamp-3 text-[11px] leading-relaxed text-muted-foreground">
                            {task.summary}
                          </p>
                        ) : null}

                        <div className="flex flex-wrap justify-end gap-1.5">
                          {task.threadId ? (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-7 px-2 text-[11px]"
                              onClick={() =>
                                onInspectThread({
                                  threadId: task.threadId as string,
                                  title: task.title,
                                })
                              }
                            >
                              {t("inspectThread")}
                            </Button>
                          ) : null}
                          {active ? (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="h-7 px-2 text-[11px] text-destructive"
                              disabled={busyId === task.id}
                              onClick={() => void stopWorker(task.id)}
                            >
                              {t("stopWorker")}
                            </Button>
                          ) : null}
                        </div>
                      </CardContent>
                    </Card>
                  );
                })
              )}
            </div>
          </ScrollArea>
        </TabsContent>

        <TabsContent value="needs" className="min-h-0 flex-1">
          <ScrollArea className="h-full px-3 py-2.5">
            <div className="space-y-3 pb-4">
              {pendingApprovals.map((apr) => (
                <Card key={apr.id} className="border-amber-500/40">
                  <CardContent className="space-y-2 p-2.5">
                    <div className="flex items-center gap-1.5">
                      <Badge className="concierge-badge-warning text-[10px]">
                        {apr.autonomyLevel}
                      </Badge>
                      <span className="truncate text-xs font-semibold">
                        {apr.title}
                      </span>
                    </div>
                    <p className="text-[11px] text-foreground">
                      {apr.actionSummary}
                    </p>
                    <p className="text-[11px] text-muted-foreground">
                      {apr.riskSummary}
                    </p>
                    <Input
                      value={notesById[apr.id] ?? ""}
                      placeholder={t("decisionNotePlaceholder")}
                      className="h-7 text-xs"
                      onChange={(e) =>
                        setNotesById((prev) => ({
                          ...prev,
                          [apr.id]: e.target.value,
                        }))
                      }
                    />
                    <div className="flex justify-end gap-1.5">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-7 text-xs"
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
                        className="h-7 text-xs"
                        disabled={busyId === apr.id}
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

              {openHumanTasks.map((task) => (
                <Card key={task.id}>
                  <CardContent className="space-y-1.5 p-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-xs font-medium">
                        {task.title}
                      </span>
                      <Badge variant="secondary" className="text-[10px]">
                        {task.kind}
                      </Badge>
                    </div>
                    {task.stepsMarkdown ? (
                      <p className="line-clamp-3 whitespace-pre-line text-[11px] text-muted-foreground">
                        {task.stepsMarkdown}
                      </p>
                    ) : null}
                    <div className="flex justify-end">
                      <Button
                        type="button"
                        size="sm"
                        className="h-7 text-xs"
                        disabled={busyId === task.id}
                        onClick={() =>
                          void markHumanTaskDone(task.id, task.revision)
                        }
                      >
                        {t("markDone")}
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              ))}

              {pendingLessons.map((proposal) => (
                <LessonProposalCard
                  key={proposal.id}
                  proposal={proposal}
                  currentSoulInstructions={detail.activeSoul?.instructions ?? ""}
                  onUpdated={onRefresh}
                />
              ))}

              {needsYouCount === 0 ? (
                <EmptyState
                  message={
                    locale === "zh"
                      ? "当前助理暂无待审批或待审阅改进建议"
                      : "Nothing awaiting your decision here"
                  }
                />
              ) : null}
            </div>
          </ScrollArea>
        </TabsContent>

        <TabsContent value="artifacts" className="min-h-0 flex-1">
          <ScrollArea className="h-full px-3 py-2.5">
            <div className="space-y-2 pb-4">
              {!rootThreadId ? (
                <EmptyState message={t("artifactsEmpty")} />
              ) : storageFiles.status === "loading" ? (
                <div className="rounded-md border border-border/60 bg-muted/20 px-3 py-4 text-center text-xs text-muted-foreground">
                  {locale === "zh" ? "加载中..." : "Loading..."}
                </div>
              ) : storageFiles.status === "error" ? (
                <Alert variant="destructive">
                  <AlertTitle>{locale === "zh" ? "读取产物失败" : "Artifact error"}</AlertTitle>
                  <AlertDescription className="text-xs">
                    {storageFiles.errorMessage}
                  </AlertDescription>
                </Alert>
              ) : storageFiles.files.length === 0 ? (
                <EmptyState message={t("artifactsEmpty")} />
              ) : (
                storageFiles.files.map((file) => (
                  <Card key={file.path}>
                    <CardContent className="flex items-start gap-2.5 p-2.5">
                      <Icon
                        name="FileText"
                        className="mt-0.5 size-3.5 shrink-0 text-primary"
                      />
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <FileLink
                          target={{
                            kind: "thread-storage",
                            threadId: rootThreadId,
                            path: file.path,
                          }}
                          title={file.path}
                          className="block truncate text-xs font-medium text-foreground hover:underline"
                        >
                          {file.name}
                        </FileLink>
                        {file.path !== file.name ? (
                          <p className="truncate font-mono text-[10px] text-muted-foreground">
                            {file.path}
                          </p>
                        ) : null}
                      </div>
                    </CardContent>
                  </Card>
                ))
              )}
            </div>
          </ScrollArea>
        </TabsContent>

        <TabsContent value="briefings" className="min-h-0 flex-1">
          <ScrollArea className="h-full px-3 py-2.5">
            <div className="space-y-2.5 pb-4">
              {detail.briefings.length === 0 && detail.exchanges.length === 0 ? (
                <EmptyState message={t("noBriefings")} />
              ) : (
                <>
                  {detail.briefings.slice(0, 10).map((b) => (
                    <Card key={b.id}>
                      <CardContent className="space-y-1.5 p-2.5">
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="truncate text-xs font-medium">
                            {b.title}
                          </span>
                          <Badge variant="outline" className="text-[10px]">
                            {b.horizon}
                          </Badge>
                        </div>
                        <p className="line-clamp-3 text-[11px] text-muted-foreground">
                          {b.summary}
                        </p>
                      </CardContent>
                    </Card>
                  ))}
                  {detail.exchanges.slice(0, 6).map((ex) => (
                    <Card key={ex.id}>
                      <CardContent className="space-y-1 p-2.5">
                        <p className="text-[11px] font-medium">
                          {ex.fromAgentName} → {ex.toAgentName}
                        </p>
                        <p className="line-clamp-2 text-[11px] text-muted-foreground">
                          {ex.question}
                        </p>
                      </CardContent>
                    </Card>
                  ))}
                </>
              )}
            </div>
          </ScrollArea>
        </TabsContent>

        <TabsContent value="soul" className="min-h-0 flex-1">
          <ScrollArea className="h-full px-3 py-2.5">
            <div className="space-y-3 pb-4">
              <div className="space-y-1.5 rounded-md border border-border bg-background p-2.5">
                <div className="flex items-center justify-between gap-2">
                  <Label className="text-xs">{t("soulTitle")}</Label>
                  <Pill variant="outline" size="sm">
                    v{detail.activeSoul?.version ?? 1}
                  </Pill>
                </div>
                <p className="line-clamp-5 whitespace-pre-wrap text-[11px] leading-relaxed text-muted-foreground">
                  {detail.activeSoul?.instructions ?? ""}
                </p>
                {reviewNotice ? (
                  <p className="text-[11px] text-muted-foreground">
                    {reviewNotice}
                  </p>
                ) : null}
                <div className="flex flex-wrap justify-end gap-1.5 pt-1">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 text-[11px]"
                    disabled={reviewBusy}
                    onClick={() => void handleTriggerMemoryReview()}
                  >
                    <Icon name="Sparkles" className="mr-1 size-3" />
                    {reviewBusy ? t("saving") : t("memoryReviewBtn")}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 text-[11px]"
                    onClick={() => setLessonOpen(true)}
                  >
                    <Icon name="BookOpen" className="mr-1 size-3" />
                    {t("lessonCreateBtn")}
                  </Button>
                </div>
              </div>

              <Separator />

              <div className="space-y-2">
                <Label className="text-xs">{t("memoryTitle")}</Label>
                {detail.memoryBlocks.slice(0, 8).map((m) => (
                  <div
                    key={m.id}
                    className="rounded-md border border-border/70 bg-background px-2.5 py-1.5"
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="truncate text-xs font-medium">
                        {m.title}
                      </span>
                      {m.pinned ? (
                        <Pill variant="secondary" size="sm">
                          {t("memoryPinned")}
                        </Pill>
                      ) : null}
                    </div>
                    <p className="mt-0.5 line-clamp-2 text-[11px] text-muted-foreground">
                      {m.body}
                    </p>
                  </div>
                ))}

                <div className="space-y-1.5 rounded-md border border-border bg-background p-2.5">
                  <Input
                    value={memTitle}
                    placeholder={locale === "zh" ? "快速记录记忆标题" : "Memory title"}
                    className="h-7 text-xs"
                    onChange={(e) => setMemTitle(e.target.value)}
                  />
                  <Textarea
                    rows={2}
                    value={memBody}
                    placeholder={
                      locale === "zh" ? "输入规则或事实…" : "Rule or durable fact…"
                    }
                    className="text-xs"
                    onChange={(e) => setMemBody(e.target.value)}
                  />
                  {sensitiveMem ? (
                    <Alert variant="destructive">
                      <AlertTitle className="text-xs">
                        {t("sensitiveWarningTitle")}
                      </AlertTitle>
                      <AlertDescription className="text-[11px]">
                        {t("sensitiveWarningBody")}
                      </AlertDescription>
                    </Alert>
                  ) : null}
                  <div className="flex justify-end">
                    <Button
                      type="button"
                      size="sm"
                      className="h-7 text-xs"
                      disabled={
                        memBusy ||
                        !memTitle.trim() ||
                        !memBody.trim() ||
                        sensitiveMem
                      }
                      onClick={() => void handleQuickAddMemory()}
                    >
                      {t("memoryAdd")}
                    </Button>
                  </div>
                </div>
              </div>
            </div>
          </ScrollArea>
        </TabsContent>
      </Tabs>

      <CreateLessonDialog
        open={lessonOpen}
        onOpenChange={setLessonOpen}
        agentId={detail.agent.id}
        agentName={detail.agent.name}
        onCreated={onRefresh}
      />
    </aside>
  );
}
