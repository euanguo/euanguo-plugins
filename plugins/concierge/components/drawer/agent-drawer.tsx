import { useEffect, useState } from "react";
import {
  experimental_Diff as NativeDiff,
  experimental_showErrorToast,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription, AlertTitle } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card, CardContent } from "@bb-ui/card";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@bb-ui/confirm-delete-dialog";
import { EmptyState } from "@bb-ui/empty-state";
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
import { Separator } from "@bb-ui/separator";
import {
  SettingsRow,
  SettingsRowList,
  SettingsWithControl,
} from "@bb-ui/settings-section";
import { Switch } from "@bb-ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@bb-ui/tabs";
import { Textarea } from "@bb-ui/textarea";
import {
  useConciergeWorkspace,
  useProvidersCatalog,
} from "../../hooks/use-concierge-data.ts";
import { resolveAgentAvatarConfig } from "../../lib/domain/avatar.ts";
import { isHostOnline } from "../../lib/domain/machines.ts";
import { detectSensitiveContent } from "../../lib/domain/sensitive-filter.ts";
import { formatUnifiedPatch } from "../../lib/domain/soul-interview.ts";
import type {
  AgentDetailDto,
  AutonomyLevel,
  AvatarConfigDto,
} from "../../lib/schemas/concierge.ts";
import type { ConciergeRpcContract } from "../../server/contract.ts";
import { AvatarPicker } from "../ui/avatar-picker.tsx";
import {
  exchangeStatusBadgeClass,
  workerStatusMeta,
} from "../ui/concierge-badges.ts";
import { ConciergeAvatar } from "../ui/concierge-avatar.tsx";
import {
  ConciergeModelSelector,
  ConciergeProviderIcon,
  formatModelFallbackSummary,
} from "../ui/concierge-model-selector.tsx";
import { CreateLessonDialog } from "../ui/create-lesson-dialog.tsx";
import { LessonProposalCard } from "../ui/lesson-proposal-card.tsx";
import { useConciergeLocale } from "../ui/locale-context.tsx";
import { ResponsiveInspector } from "../ui/responsive-inspector.tsx";
import { SoulInterviewDialog } from "./soul-interview-dialog.tsx";

export function AgentDrawer({
  open,
  onOpenChange,
  detail,
  onUpdated,
  onDeleted,
  onInspectThread,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  detail: AgentDetailDto | null;
  onUpdated: () => void;
  onDeleted: () => void;
  onInspectThread?: (threadId: string, title: string) => void;
}) {
  const rpc = useRpc<ConciergeRpcContract>();
  const { locale, t } = useConciergeLocale();
  const { data: workspace } = useConciergeWorkspace();
  const { providers } = useProvidersCatalog(detail?.agent.hostId ?? null);

  const agent = detail?.agent;

  const [soulText, setSoulText] = useState(
    detail?.activeSoul?.instructions ?? "",
  );
  const [soulBusy, setSoulBusy] = useState(false);
  const [hostBusy, setHostBusy] = useState(false);
  const [reviewBusy, setReviewBusy] = useState(false);
  const [reviewNotice, setReviewNotice] = useState<string | null>(null);
  const [interviewOpen, setInterviewOpen] = useState(false);
  const [lessonOpen, setLessonOpen] = useState(false);
  const [avatarStudioOpen, setAvatarStudioOpen] = useState(false);
  const [compareRevisionId, setCompareRevisionId] = useState<string | null>(null);

  const [memTitle, setMemTitle] = useState("");
  const [memBody, setMemBody] = useState("");
  const [memError, setMemError] = useState<string | null>(null);
  const [memBusy, setMemBusy] = useState(false);

  const [workerBusyId, setWorkerBusyId] = useState<string | null>(null);

  const [alwaysAllowText, setAlwaysAllowText] = useState(
    detail?.autonomyPolicy.alwaysAllow.join("\n") ?? "",
  );
  const [denyUnlessText, setDenyUnlessText] = useState(
    detail?.autonomyPolicy.denyUnlessAsked.join("\n") ?? "",
  );
  const [alwaysDenyText, setAlwaysDenyText] = useState(
    detail?.autonomyPolicy.alwaysDeny.join("\n") ?? "",
  );
  const [policyBusy, setPolicyBusy] = useState(false);

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);

  useEffect(() => {
    setSoulText(detail?.activeSoul?.instructions ?? "");
  }, [detail?.activeSoul?.instructions]);

  useEffect(() => {
    setAlwaysAllowText(detail?.autonomyPolicy.alwaysAllow.join("\n") ?? "");
    setDenyUnlessText(detail?.autonomyPolicy.denyUnlessAsked.join("\n") ?? "");
    setAlwaysDenyText(detail?.autonomyPolicy.alwaysDeny.join("\n") ?? "");
  }, [
    detail?.autonomyPolicy.alwaysAllow,
    detail?.autonomyPolicy.denyUnlessAsked,
    detail?.autonomyPolicy.alwaysDeny,
  ]);

  if (!agent || !detail) return null;

  const sensitiveMemory =
    detectSensitiveContent(`${memTitle}\n${memBody}`).length > 0;

  async function handleSaveSoul() {
    if (!agent || !soulText.trim()) return;
    setSoulBusy(true);
    try {
      await rpc.call("saveSoulRevision", {
        agentId: agent.id,
        title: `Manual v${(detail?.activeSoul?.version ?? 0) + 1}`,
        instructions: soulText.trim(),
        sourceKind: "manual",
      });
      onUpdated();
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: "Failed to save Soul revision",
      });
    } finally {
      setSoulBusy(false);
    }
  }

  async function handleSwitchHost(nextHostId: string | null) {
    if (!agent || hostBusy) return;
    setHostBusy(true);
    try {
      await rpc.call("switchAgentHost", {
        agentId: agent.id,
        hostId: nextHostId,
        carrySummary: true,
      });
      onUpdated();
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: "Failed to switch assistant machine",
      });
    } finally {
      setHostBusy(false);
    }
  }

  async function handleTriggerMemoryReview() {
    if (!agent || reviewBusy) return;
    setReviewBusy(true);
    setReviewNotice(null);
    try {
      const res = await rpc.call("triggerMemoryReview", {
        agentId: agent.id,
      });
      setReviewNotice(
        res.createdCount > 0
          ? `${t("memoryReviewDone")} (+${res.createdCount})`
          : t("memoryReviewDone"),
      );
      onUpdated();
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: "Failed to run memory review",
      });
    } finally {
      setReviewBusy(false);
    }
  }

  async function handleRollback(revisionId: string) {
    if (!agent) return;
    setSoulBusy(true);
    try {
      await rpc.call("rollbackSoulRevision", {
        agentId: agent.id,
        revisionId,
      });
      onUpdated();
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: "Failed to restore Soul revision",
      });
    } finally {
      setSoulBusy(false);
    }
  }

  async function handleAddMemory() {
    if (!agent || !memTitle.trim() || !memBody.trim() || sensitiveMemory) return;
    setMemBusy(true);
    setMemError(null);
    try {
      await rpc.call("saveMemoryBlock", {
        agentId: agent.id,
        title: memTitle.trim(),
        body: memBody.trim(),
        pinned: false,
        active: true,
        source: "user",
      });
      setMemTitle("");
      setMemBody("");
      onUpdated();
    } catch (err) {
      setMemError(err instanceof Error ? err.message : String(err));
    } finally {
      setMemBusy(false);
    }
  }

  async function handleSavePolicyRules() {
    if (!agent) return;
    setPolicyBusy(true);
    const parseList = (raw: string) =>
      raw
        .split(/[\n,]/u)
        .map((s) => s.trim())
        .filter(Boolean);
    try {
      await rpc.call("saveAutonomyPolicy", {
        agentId: agent.id,
        alwaysAllow: parseList(alwaysAllowText),
        denyUnlessAsked: parseList(denyUnlessText),
        alwaysDeny: parseList(alwaysDenyText),
      });
      onUpdated();
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: "Failed to save policy rules",
      });
    } finally {
      setPolicyBusy(false);
    }
  }

  async function handleConfirmDelete() {
    if (!agent) return;
    setDeleteBusy(true);
    try {
      await rpc.call("deleteAgent", { agentId: agent.id });
      setDeleteOpen(false);
      onOpenChange(false);
      onDeleted();
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: "Failed to delete assistant",
      });
    } finally {
      setDeleteBusy(false);
    }
  }

  const now = new Date();
  const costGuarded = workspace?.settings.costGuardedProviders;
  const globalFdSummary = formatModelFallbackSummary(
    workspace?.settings.defaultFrontDeskProvider,
    workspace?.settings.defaultFrontDeskModel,
  );
  const globalWkSummary = formatModelFallbackSummary(
    workspace?.settings.defaultWorkerProvider,
    workspace?.settings.defaultWorkerModel,
  );

  return (
    <>
      <ResponsiveInspector
        open={open}
        onOpenChange={onOpenChange}
        title={
          <span className="inline-flex items-center gap-2">
            <ConciergeAvatar
              config={resolveAgentAvatarConfig(agent)}
              size="sm"
              live={false}
            />
            <span className="truncate">{agent.name}</span>
          </span>
        }
        description={agent.roleTitle}
      >
        <Tabs
          defaultValue="soul-memory"
          className="flex min-h-0 flex-1 flex-col pt-1"
        >
          <TabsList className="grid w-full shrink-0 grid-cols-4">
            <TabsTrigger value="soul-memory" className="truncate px-1.5 text-xs">
              {t("tabSoulMemory")}
            </TabsTrigger>
            <TabsTrigger value="workers" className="truncate px-1.5 text-xs">
              {t("tabWorkers")}
            </TabsTrigger>
            <TabsTrigger value="routines" className="truncate px-1.5 text-xs">
              {t("tabRoutines")}
            </TabsTrigger>
            <TabsTrigger value="config" className="truncate px-1.5 text-xs">
              {t("tabConfig")}
            </TabsTrigger>
          </TabsList>

          <TabsContent value="soul-memory" className="min-h-0 flex-1">
            <ScrollArea className="h-full pr-2">
              <div className="space-y-5 py-3 pb-10 sm:pb-6">
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Label>{t("soulTitle")}</Label>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-7 px-2.5 text-xs"
                        disabled={reviewBusy}
                        onClick={() => void handleTriggerMemoryReview()}
                      >
                        {reviewBusy ? t("saving") : t("memoryReviewBtn")}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-7 px-2.5 text-xs"
                        onClick={() => setLessonOpen(true)}
                      >
                        {t("lessonCreateBtn")}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-7 px-2.5 text-xs"
                        onClick={() => setInterviewOpen(true)}
                      >
                        {t("soulInterviewBtn")}
                      </Button>
                      <Pill variant="outline" size="sm">
                        v{detail.activeSoul?.version ?? 1}
                      </Pill>
                    </div>
                  </div>
                  {reviewNotice ? (
                    <p className="text-xs text-muted-foreground">{reviewNotice}</p>
                  ) : null}
                  <Textarea
                    rows={4}
                    className="leading-relaxed"
                    value={soulText}
                    onChange={(e) => setSoulText(e.target.value)}
                  />
                  <div className="flex justify-end">
                    <Button
                      type="button"
                      size="sm"
                      disabled={soulBusy || !soulText.trim()}
                      onClick={() => void handleSaveSoul()}
                    >
                      {t("soulSave")}
                    </Button>
                  </div>
                </div>

                {detail.lessonProposals.some((p) => p.status === "pending") ? (
                  <div className="space-y-2">
                    <Label>{t("lessonProposalsTitle")}</Label>
                    <div className="space-y-2">
                      {detail.lessonProposals
                        .filter((p) => p.status === "pending")
                        .map((proposal) => (
                          <LessonProposalCard
                            key={proposal.id}
                            proposal={proposal}
                            currentSoulInstructions={
                              detail.activeSoul?.instructions ?? ""
                            }
                            onUpdated={onUpdated}
                          />
                        ))}
                    </div>
                  </div>
                ) : null}

                {detail.soulRevisions.length > 1 ? (
                  <div className="space-y-2">
                    <Label>{t("soulHistory")}</Label>
                    <div className="space-y-2">
                      {detail.soulRevisions.slice(0, 6).map((rev) => (
                        <div key={rev.id} className="space-y-1.5">
                          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border px-2.5 py-1.5 text-xs">
                            <div className="min-w-0 flex-1">
                              <span className="font-medium">v{rev.version}</span>{" "}
                              <span className="text-muted-foreground">
                                · {rev.sourceKind}
                              </span>
                            </div>
                            {rev.isActive ? (
                              <Badge variant="secondary">Active</Badge>
                            ) : (
                              <div className="flex items-center gap-1">
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  className="h-7 px-2 text-xs"
                                  onClick={() =>
                                    setCompareRevisionId((prev) =>
                                      prev === rev.id ? null : rev.id,
                                    )
                                  }
                                >
                                  {t("soulDiffPreview")}
                                </Button>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  className="h-7 px-2 text-xs"
                                  disabled={soulBusy}
                                  onClick={() => void handleRollback(rev.id)}
                                >
                                  {t("soulRollback")}
                                </Button>
                              </div>
                            )}
                          </div>
                          {compareRevisionId === rev.id ? (
                            <div className="overflow-hidden rounded-md border border-border/70">
                              <div className="border-b border-border/60 bg-muted/30 px-2.5 py-1 text-[11px] text-muted-foreground">
                                v{rev.version} → v{detail.activeSoul?.version ?? 1}
                              </div>
                              <NativeDiff
                                patch={formatUnifiedPatch(
                                  rev.instructions,
                                  detail.activeSoul?.instructions ?? "",
                                  "soul.md",
                                )}
                                path="soul.md"
                                view="unified"
                                overflow="wrap"
                                showLineNumbers={false}
                              />
                            </div>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}

                <Separator />

                <div className="space-y-3">
                  <Label>{t("memoryTitle")}</Label>
                  <div className="space-y-2 rounded-md border border-border p-3">
                    <Input
                      placeholder={locale === "zh" ? "记忆标题" : "Memory title"}
                      value={memTitle}
                      onChange={(e) => setMemTitle(e.target.value)}
                    />
                    <Textarea
                      rows={2}
                      placeholder={
                        locale === "zh"
                          ? "偏好、约束或长期事实（限 500 字）"
                          : "Preference, rule, or durable fact (max 500 chars)"
                      }
                      value={memBody}
                      onChange={(e) => setMemBody(e.target.value)}
                    />
                    {sensitiveMemory ? (
                      <Alert variant="destructive">
                        <AlertTitle>{t("sensitiveWarningTitle")}</AlertTitle>
                        <AlertDescription>
                          {t("sensitiveWarningBody")}
                        </AlertDescription>
                      </Alert>
                    ) : null}
                    {memError ? (
                      <p className="text-xs text-destructive-text" role="alert">
                        {memError}
                      </p>
                    ) : null}
                    <div className="flex justify-end">
                      <Button
                        type="button"
                        size="sm"
                        disabled={
                          memBusy ||
                          !memTitle.trim() ||
                          !memBody.trim() ||
                          sensitiveMemory
                        }
                        onClick={() => void handleAddMemory()}
                      >
                        {t("memoryAdd")}
                      </Button>
                    </div>
                  </div>

                  <div className="space-y-2">
                    {detail.memoryBlocks.map((mem) => (
                      <Card key={mem.id}>
                        <CardContent className="space-y-1.5 p-3">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                              <span className="truncate text-xs font-semibold">
                                {mem.title}
                              </span>
                              {mem.pinned ? (
                                <Badge variant="secondary" className="text-[10px]">
                                  {t("memoryPinned")}
                                </Badge>
                              ) : null}
                              {mem.localOnly ? (
                                <Badge variant="outline" className="text-[10px]">
                                  {t("memoryLocalOnly")}
                                </Badge>
                              ) : null}
                            </div>
                            <div className="flex shrink-0 items-center gap-1">
                              <Switch
                                checked={mem.active}
                                onCheckedChange={(checked) =>
                                  void rpc
                                    .call("saveMemoryBlock", {
                                      agentId: agent.id,
                                      key: mem.key,
                                      title: mem.title,
                                      body: mem.body,
                                      active: checked,
                                      pinned: mem.pinned,
                                    })
                                    .then(onUpdated)
                                }
                              />
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="size-8"
                                aria-label={`Delete ${mem.title}`}
                                onClick={() =>
                                  void rpc
                                    .call("deleteMemoryBlock", {
                                      agentId: agent.id,
                                      memoryId: mem.id,
                                    })
                                    .then(onUpdated)
                                }
                              >
                                <Icon name="Trash2" className="size-3.5" />
                              </Button>
                            </div>
                          </div>
                          <p className="text-xs text-muted-foreground">
                            {mem.body}
                          </p>
                        </CardContent>
                      </Card>
                    ))}
                  </div>
                </div>
              </div>
            </ScrollArea>
          </TabsContent>

          <TabsContent value="workers" className="min-h-0 flex-1">
            <ScrollArea className="h-full pr-2">
              <div className="space-y-4 py-3 pb-10 sm:pb-6">
                <div className="space-y-2">
                  {detail.workerTasks.length === 0 ? (
                    <EmptyState message={t("noWorkers")} />
                  ) : (
                    detail.workerTasks.map((task) => {
                      const meta = workerStatusMeta(task.status);
                      const isActive =
                        task.status === "queued" ||
                        task.status === "running" ||
                        task.status === "waiting";
                      return (
                        <Card key={task.id}>
                          <CardContent className="space-y-2 p-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="truncate text-xs font-semibold">
                                {task.title}
                              </span>
                              <div className="flex flex-wrap items-center gap-1.5">
                                <Badge className={meta.badgeClass}>
                                  {t(meta.labelKey)}
                                </Badge>
                                {task.providerId ? (
                                  <Pill variant="outline" size="sm" className="gap-1">
                                    <ConciergeProviderIcon
                                      providerId={task.providerId}
                                      className="size-3 shrink-0"
                                    />
                                    <span>
                                      {task.providerId}
                                      {task.model ? `/${task.model}` : ""}
                                    </span>
                                  </Pill>
                                ) : null}
                              </div>
                            </div>
                            {task.summary ? (
                              <p className="line-clamp-3 text-xs text-muted-foreground">
                                {task.summary}
                              </p>
                            ) : null}
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <MessageTime
                                timestamp={task.updatedAt}
                                label={formatShortMessageTime(task.updatedAt, now)}
                                className="text-[11px] text-muted-foreground"
                              />
                              <div className="flex flex-wrap gap-2">
                                {task.threadId && onInspectThread ? (
                                  (() => {
                                    const tid = task.threadId;
                                    return (
                                      <Button
                                        type="button"
                                        variant="outline"
                                        size="sm"
                                        className="h-7 px-2.5 text-xs"
                                        onClick={() =>
                                          onInspectThread(tid, task.title)
                                        }
                                      >
                                        {t("inspectThread")}
                                      </Button>
                                    );
                                  })()
                                ) : null}
                                {isActive ? (
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    className="h-7 px-2.5 text-xs"
                                    disabled={workerBusyId === task.id}
                                    onClick={() => {
                                      setWorkerBusyId(task.id);
                                      void rpc
                                        .call("stopWorkerTask", {
                                          taskId: task.id,
                                        })
                                        .then(onUpdated)
                                        .finally(() => setWorkerBusyId(null));
                                    }}
                                  >
                                    {t("stopWorker")}
                                  </Button>
                                ) : null}
                              </div>
                            </div>
                          </CardContent>
                        </Card>
                      );
                    })
                  )}
                </div>

                <Separator />

                <div className="space-y-2">
                  <Label>{t("exchangesTitle")}</Label>
                  {detail.exchanges.length === 0 ? (
                    <EmptyState message={t("noExchanges")} />
                  ) : (
                    detail.exchanges.map((ex) => (
                      <Card key={ex.id}>
                        <CardContent className="space-y-1.5 p-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-xs font-medium">
                              {ex.fromAgentName} → {ex.toAgentName}
                            </span>
                            <div className="flex items-center gap-1">
                              <Badge className={exchangeStatusBadgeClass(ex.status)}>
                                {ex.status}
                              </Badge>
                              <Pill variant="outline" size="sm">
                                {t("exchangeDepth")} {ex.depth}
                              </Pill>
                              {ex.tainted ? (
                                <Badge className="concierge-badge-warning text-[10px]">
                                  {t("exchangeTainted")}
                                </Badge>
                              ) : null}
                            </div>
                          </div>
                          <p className="text-xs text-muted-foreground">
                            {ex.question}
                          </p>
                          {ex.answer ? (
                            <p className="rounded-md bg-muted/40 p-2 text-xs">
                              {ex.answer}
                            </p>
                          ) : null}
                        </CardContent>
                      </Card>
                    ))
                  )}
                </div>
              </div>
            </ScrollArea>
          </TabsContent>

          <TabsContent value="routines" className="min-h-0 flex-1">
            <ScrollArea className="h-full pr-2">
              <div className="space-y-2 py-3 pb-10 sm:pb-6">
                {detail.routines.length === 0 ? (
                  <EmptyState message={t("noRoutines")} />
                ) : (
                  detail.routines.map((rtn) => (
                    <Card key={rtn.id}>
                      <CardContent className="flex items-center justify-between gap-3 p-3">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium">
                            {rtn.title}
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {rtn.cron} · {rtn.lastStatus}
                          </p>
                        </div>
                        <Switch
                          checked={rtn.enabled}
                          onCheckedChange={(enabled) =>
                            void rpc
                              .call("toggleRoutine", {
                                routineId: rtn.id,
                                enabled,
                              })
                              .then(onUpdated)
                          }
                        />
                      </CardContent>
                    </Card>
                  ))
                )}
              </div>
            </ScrollArea>
          </TabsContent>

          <TabsContent value="config" className="min-h-0 flex-1">
            <ScrollArea className="h-full pr-2">
              <div className="space-y-4 py-3 pb-10 sm:pb-6">
                <div className="space-y-2 rounded-lg border border-border p-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <ConciergeAvatar
                        config={resolveAgentAvatarConfig(agent)}
                        size="md"
                        live
                      />
                      <div>
                        <p className="text-xs font-semibold">
                          {t("avatarStudioTitle")}
                        </p>
                        <p className="text-[11px] text-muted-foreground">
                          open-bot-avatar / DiceBear / Upload
                        </p>
                      </div>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-8 text-xs"
                      onClick={() => setAvatarStudioOpen((v) => !v)}
                    >
                      {avatarStudioOpen
                        ? locale === "zh"
                          ? "收起"
                          : "Hide"
                        : locale === "zh"
                          ? "更换形象"
                          : "Customize"}
                    </Button>
                  </div>
                  {avatarStudioOpen ? (
                    <AvatarPicker
                      value={resolveAgentAvatarConfig(agent)}
                      onChange={(nextCfg: AvatarConfigDto) => {
                        void rpc
                          .call("updateAgent", {
                            agentId: agent.id,
                            avatarConfig: nextCfg,
                            ...(nextCfg.kind === "bot"
                              ? { avatarColor: nextCfg.color }
                              : {}),
                            ...(nextCfg.kind === "emoji"
                              ? {
                                  avatarEmoji: nextCfg.emoji,
                                  avatarColor: nextCfg.color,
                                }
                              : {}),
                          })
                          .then(onUpdated);
                      }}
                    />
                  ) : null}
                </div>

                <SettingsRowList>
                  <SettingsWithControl
                    label={locale === "zh" ? "自主权等级" : "Autonomy Level"}
                    controlPlacement="below"
                  >
                    <Select
                      value={agent.autonomyLevel}
                      onValueChange={(v) =>
                        void rpc
                          .call("updateAgent", {
                            agentId: agent.id,
                            autonomyLevel: v as AutonomyLevel,
                          })
                          .then(onUpdated)
                      }
                    >
                      <SelectTrigger data-bb-plugin="concierge">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent data-bb-plugin="concierge">
                        <SelectItem value="L0">L0 · Observe only</SelectItem>
                        <SelectItem value="L1">L1 · Propose</SelectItem>
                        <SelectItem value="L2">L2 · Bounded execute</SelectItem>
                        <SelectItem value="L3">L3 · Approved actions</SelectItem>
                      </SelectContent>
                    </Select>
                  </SettingsWithControl>

                  <SettingsWithControl
                    label={t("machineLabel")}
                    controlPlacement="below"
                  >
                    <Select
                      value={agent.hostId ?? "__auto__"}
                      disabled={hostBusy}
                      onValueChange={(v) =>
                        void handleSwitchHost(v === "__auto__" ? null : v)
                      }
                    >
                      <SelectTrigger data-bb-plugin="concierge">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent data-bb-plugin="concierge">
                        <SelectItem value="__auto__">{t("machineAuto")}</SelectItem>
                        {(workspace?.hosts ?? []).map((host) => {
                          const online = isHostOnline(host);
                          return (
                            <SelectItem key={host.id} value={host.id}>
                              {host.name} ·{" "}
                              {online ? host.routeLabel : "offline"}
                            </SelectItem>
                          );
                        })}
                      </SelectContent>
                    </Select>
                  </SettingsWithControl>

                  <SettingsWithControl
                    label={t("frontDeskModelLabel")}
                    controlPlacement="below"
                  >
                    <ConciergeModelSelector
                      value={{
                        providerId: agent.frontDeskProvider,
                        model: agent.frontDeskModel,
                        reasoning: agent.frontDeskReasoning,
                      }}
                      hostId={agent.hostId ?? null}
                      providers={providers}
                      costGuardedProviders={costGuarded}
                      autoLabel={
                        locale === "zh" ? "跟随全局默认" : "Global Default"
                      }
                      fallbackSummary={globalFdSummary}
                      fullWidth
                      align="start"
                      onChange={(next) =>
                        void rpc
                          .call("updateAgent", {
                            agentId: agent.id,
                            frontDeskProvider: next.providerId,
                            frontDeskModel: next.model,
                            frontDeskReasoning: next.reasoning,
                          })
                          .then(onUpdated)
                      }
                    />
                  </SettingsWithControl>

                  <SettingsWithControl
                    label={t("workerModelLabel")}
                    controlPlacement="below"
                  >
                    <ConciergeModelSelector
                      value={{
                        providerId: agent.workerProvider,
                        model: agent.workerModel,
                        reasoning: agent.workerReasoning,
                      }}
                      hostId={agent.hostId ?? null}
                      providers={providers}
                      costGuardedProviders={costGuarded}
                      autoLabel={
                        locale === "zh" ? "跟随全局默认" : "Global Default"
                      }
                      fallbackSummary={globalWkSummary}
                      fullWidth
                      align="start"
                      onChange={(next) =>
                        void rpc
                          .call("updateAgent", {
                            agentId: agent.id,
                            workerProvider: next.providerId,
                            workerModel: next.model,
                            workerReasoning: next.reasoning,
                          })
                          .then(onUpdated)
                      }
                    />
                  </SettingsWithControl>

                  <SettingsRow className="justify-between">
                    <Label>{agent.paused ? t("resume") : t("pause")}</Label>
                    <Switch
                      checked={agent.paused}
                      onCheckedChange={(paused) =>
                        void rpc
                          .call("updateAgent", {
                            agentId: agent.id,
                            paused,
                          })
                          .then(onUpdated)
                      }
                    />
                  </SettingsRow>
                </SettingsRowList>

                <Separator />

                <div className="space-y-2.5">
                  <Label>{t("policyRulesTitle")}</Label>
                  <div className="space-y-1.5">
                    <Label className="text-xs text-muted-foreground">
                      {t("policyAlwaysAllow")}
                    </Label>
                    <Textarea
                      rows={2}
                      value={alwaysAllowText}
                      placeholder="git status, ls, node -v"
                      onChange={(e) => setAlwaysAllowText(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs text-muted-foreground">
                      {t("policyDenyUnlessAsked")}
                    </Label>
                    <Textarea
                      rows={2}
                      value={denyUnlessText}
                      placeholder="curl, rm"
                      onChange={(e) => setDenyUnlessText(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs text-muted-foreground">
                      {t("policyAlwaysDeny")}
                    </Label>
                    <Textarea
                      rows={2}
                      value={alwaysDenyText}
                      placeholder="sudo, chmod -R 777"
                      onChange={(e) => setAlwaysDenyText(e.target.value)}
                    />
                  </div>
                  <div className="flex justify-end">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={policyBusy}
                      onClick={() => void handleSavePolicyRules()}
                    >
                      {t("policyRulesSave")}
                    </Button>
                  </div>
                </div>

                <Separator />

                <Button
                  type="button"
                  variant="outline"
                  className="mt-2 w-full border-destructive/40 text-destructive hover:bg-destructive/10"
                  onClick={() => setDeleteOpen(true)}
                >
                  {t("deleteAgent")}
                </Button>
              </div>
            </ScrollArea>
          </TabsContent>
        </Tabs>
      </ResponsiveInspector>

      <ConfirmDeleteDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <ConfirmDeleteDialogContent
          title={t("deleteConfirmTitle")}
          description={`${agent.name}: ${t("deleteConfirmBody")}`}
          confirmLabel={t("deleteAgent")}
          pending={deleteBusy}
          onConfirm={() => void handleConfirmDelete()}
          onCancel={() => setDeleteOpen(false)}
        />
      </ConfirmDeleteDialog>

      <SoulInterviewDialog
        open={interviewOpen}
        onOpenChange={setInterviewOpen}
        agentId={agent.id}
        agentName={agent.name}
        onApplied={onUpdated}
      />

      <CreateLessonDialog
        open={lessonOpen}
        onOpenChange={setLessonOpen}
        agentId={agent.id}
        agentName={agent.name}
        onCreated={onUpdated}
      />
    </>
  );
}
