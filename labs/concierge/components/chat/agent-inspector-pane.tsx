import { useEffect, useState } from "react";
import {
  experimental_FileLink as FileLink,
  experimental_Diff as NativeDiff,
  useRpc,
  experimental_useThreadStorageFiles as useThreadStorageFiles,
} from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription, AlertTitle } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card, CardContent } from "@bb-ui/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@bb-ui/collapsible";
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
import { Separator } from "@bb-ui/separator";
import { SETTINGS_CARD_CLASS } from "@bb-ui/settings-section";
import { Switch } from "@bb-ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@bb-ui/tabs";
import { Textarea } from "@bb-ui/textarea";
import {
  useAsyncAction,
  useConciergeNavigate,
  useConciergeWorkspace,
  useEffectiveHosts,
  useGovernanceActions,
  useKeyedAsyncAction,
  useMemoryReview,
  useProvidersCatalog,
  useSwitchAgentHost,
} from "../../hooks/index.ts";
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
import { SoulInterviewDialog } from "../drawer/soul-interview-dialog.tsx";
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

export type InspectorTab = "activity" | "artifacts" | "soul" | "config";

const AUTO_HOST_VALUE = "__auto__";

const AUTONOMY_CHOICES: readonly {
  readonly level: AutonomyLevel;
  readonly labelZh: string;
  readonly labelEn: string;
  readonly descZh: string;
  readonly descEn: string;
}[] = [
  {
    level: "L0",
    labelZh: "L0 · 仅观察",
    labelEn: "L0 · Observe",
    descZh: "只收集信息与回答",
    descEn: "Read & answer only",
  },
  {
    level: "L1",
    labelZh: "L1 · 提议",
    labelEn: "L1 · Propose",
    descZh: "动作前需你审批",
    descEn: "Ask before actions",
  },
  {
    level: "L2",
    labelZh: "L2 · 受控执行",
    labelEn: "L2 · Bounded",
    descZh: "按安全策略执行",
    descEn: "Bounded auto-run",
  },
  {
    level: "L3",
    labelZh: "L3 · 授权动作",
    labelEn: "L3 · Trusted",
    descZh: "放行规则外再确认",
    descEn: "Ask outside policy",
  },
];

export function AgentInspectorPane({
  detail,
  activeTab,
  onTabChange,
  embedded = false,
  onClose,
  onRefresh,
  onDeleted,
  onInspectThread,
  onOpenDelegate,
}: {
  detail: AgentDetailDto;
  activeTab: InspectorTab;
  onTabChange: (tab: InspectorTab) => void;
  embedded?: boolean;
  onClose?: () => void;
  onRefresh: () => void;
  onDeleted: () => void;
  onInspectThread: (target: { threadId: string; title: string }) => void;
  onOpenDelegate: () => void;
}) {
  const rpc = useRpc<ConciergeRpcContract>();
  const nav = useConciergeNavigate();
  const { locale, t } = useConciergeLocale();
  const { data: workspace } = useConciergeWorkspace();
  const hosts = useEffectiveHosts(workspace?.hosts);
  const { providers } = useProvidersCatalog(detail.agent.hostId ?? null);

  const agent = detail.agent;
  const rootThreadId = agent.rootThreadId;
  const storageFiles = useThreadStorageFiles(rootThreadId ?? "", {
    enabled: Boolean(rootThreadId),
  });

  const [notesById, setNotesById] = useState<Record<string, string>>({});
  const [soulText, setSoulText] = useState(
    detail.activeSoul?.instructions ?? "",
  );
  const [interviewOpen, setInterviewOpen] = useState(false);
  const [lessonOpen, setLessonOpen] = useState(false);
  const [avatarStudioOpen, setAvatarStudioOpen] = useState(false);
  const [compareRevisionId, setCompareRevisionId] = useState<string | null>(
    null,
  );

  const [memTitle, setMemTitle] = useState("");
  const [memBody, setMemBody] = useState("");
  const [selectedHostValue, setSelectedHostValue] = useState<string>(
    agent.hostId ?? AUTO_HOST_VALUE,
  );
  const [policyExpanded, setPolicyExpanded] = useState(false);
  const [alwaysAllowText, setAlwaysAllowText] = useState(
    detail.autonomyPolicy.alwaysAllow.join("\n"),
  );
  const [denyUnlessText, setDenyUnlessText] = useState(
    detail.autonomyPolicy.denyUnlessAsked.join("\n"),
  );
  const [alwaysDenyText, setAlwaysDenyText] = useState(
    detail.autonomyPolicy.alwaysDeny.join("\n"),
  );
  const [deleteOpen, setDeleteOpen] = useState(false);

  const soulAction = useAsyncAction();
  const memAction = useAsyncAction();
  const policyAction = useAsyncAction();
  const deleteAction = useAsyncAction();
  const configAction = useAsyncAction();
  const rowAction = useKeyedAsyncAction<string>();

  const { switchingHost: hostBusy, switchHost } = useSwitchAgentHost(
    agent.id,
    onRefresh,
  );
  const { reviewing: reviewBusy, reviewNotice, triggerReview } = useMemoryReview(
    agent.id,
    onRefresh,
  );
  const { busyId, decideApproval, resolveHumanTask, stopWorker } =
    useGovernanceActions(onRefresh);

  useEffect(() => {
    setSoulText(detail.activeSoul?.instructions ?? "");
  }, [detail.activeSoul?.instructions]);

  useEffect(() => {
    setSelectedHostValue(agent.hostId ?? AUTO_HOST_VALUE);
  }, [agent.hostId]);

  useEffect(() => {
    setAlwaysAllowText(detail.autonomyPolicy.alwaysAllow.join("\n"));
    setDenyUnlessText(detail.autonomyPolicy.denyUnlessAsked.join("\n"));
    setAlwaysDenyText(detail.autonomyPolicy.alwaysDeny.join("\n"));
  }, [
    detail.autonomyPolicy.alwaysAllow,
    detail.autonomyPolicy.denyUnlessAsked,
    detail.autonomyPolicy.alwaysDeny,
  ]);

  const pendingApprovals = detail.approvals.filter(
    (a) => a.status === "pending",
  );
  const openHumanTasks = detail.humanTasks.filter((h) => h.status !== "done");
  const pendingLessons = detail.lessonProposals.filter(
    (p) => p.status === "pending",
  );
  const needsYouCount =
    pendingApprovals.length + openHumanTasks.length + pendingLessons.length;
  const activeWorkers = detail.workerTasks.filter(
    (w) =>
      w.status === "queued" ||
      w.status === "running" ||
      w.status === "waiting",
  );
  const activityBadge = needsYouCount + activeWorkers.length;

  const targetHostId =
    selectedHostValue === AUTO_HOST_VALUE ? null : selectedHostValue;
  const hostChanged = (agent.hostId ?? null) !== targetHostId;

  const sensitiveMemory =
    detectSensitiveContent(`${memTitle}\n${memBody}`).length > 0;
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

  async function handleSaveSoul() {
    if (!soulText.trim()) return;
    await soulAction.run(
      () =>
        rpc.call("saveSoulRevision", {
          agentId: agent.id,
          title: `Manual v${(detail.activeSoul?.version ?? 0) + 1}`,
          instructions: soulText.trim(),
          sourceKind: "manual",
        }),
      {
        fallbackMessage: "Failed to save Soul revision",
        onSuccess: onRefresh,
      },
    );
  }

  async function handleRollback(revisionId: string) {
    await soulAction.run(
      () =>
        rpc.call("rollbackSoulRevision", {
          agentId: agent.id,
          revisionId,
        }),
      {
        fallbackMessage: "Failed to restore Soul revision",
        onSuccess: onRefresh,
      },
    );
  }

  async function handleAddMemory() {
    if (!memTitle.trim() || !memBody.trim() || sensitiveMemory) return;
    await memAction.run(
      () =>
        rpc.call("saveMemoryBlock", {
          agentId: agent.id,
          title: memTitle.trim(),
          body: memBody.trim(),
          pinned: true,
          active: true,
          source: "user",
        }),
      {
        fallbackMessage: "Failed to save memory block",
        onSuccess: () => {
          setMemTitle("");
          setMemBody("");
          onRefresh();
        },
      },
    );
  }

  async function handleSavePolicyRules() {
    const parseList = (raw: string) =>
      raw
        .split(/[\n,]/u)
        .map((s) => s.trim())
        .filter(Boolean);
    await policyAction.run(
      () =>
        rpc.call("saveAutonomyPolicy", {
          agentId: agent.id,
          alwaysAllow: parseList(alwaysAllowText),
          denyUnlessAsked: parseList(denyUnlessText),
          alwaysDeny: parseList(alwaysDenyText),
        }),
      {
        fallbackMessage: "Failed to save policy rules",
        onSuccess: onRefresh,
      },
    );
  }

  async function handleConfirmDelete() {
    await deleteAction.run(
      () => rpc.call("deleteAgent", { agentId: agent.id }),
      {
        fallbackMessage: "Failed to delete assistant",
        onSuccess: () => {
          setDeleteOpen(false);
          onDeleted();
        },
      },
    );
  }

  return (
    <aside
      className={
        embedded
          ? "flex min-h-0 flex-1 flex-col"
          : "flex h-full w-[360px] shrink-0 flex-col border-l border-border bg-muted/15 xl:w-[392px]"
      }
    >
      {!embedded ? (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/70 px-3.5 py-2.5">
          <div className="flex min-w-0 items-center gap-1.5">
            <Icon
              name="Columns2"
              className="size-3.5 shrink-0 text-muted-foreground"
            />
            <span className="truncate text-xs font-semibold">
              {t("inspectorToggle")}
            </span>
            {needsYouCount > 0 ? (
              <Badge className="concierge-badge-warning px-1.5 py-0 text-[10px]">
                {needsYouCount}
              </Badge>
            ) : activeWorkers.length > 0 ? (
              <Badge className="concierge-badge-info px-1.5 py-0 text-[10px]">
                {activeWorkers.length}
              </Badge>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-1">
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
            {onClose ? (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-7 text-muted-foreground"
                aria-label="Close inspector"
                onClick={onClose}
              >
                <Icon name="X" className="size-3.5" />
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      <Tabs
        value={activeTab}
        onValueChange={(v) => onTabChange(v as InspectorTab)}
        className="flex min-h-0 flex-1 flex-col"
      >
        <TabsList
          className={
            embedded
              ? "mt-1 grid h-auto min-h-9 w-full shrink-0 grid-cols-4"
              : "mx-3 mt-2 grid h-auto min-h-9 shrink-0 grid-cols-4"
          }
        >
          <TabsTrigger value="activity" className="truncate px-1 text-[11px]">
            {t("inspectorTabActivity")}
            {activityBadge > 0 ? ` (${activityBadge})` : ""}
          </TabsTrigger>
          <TabsTrigger value="artifacts" className="truncate px-1 text-[11px]">
            {t("inspectorTabArtifacts")}
            {storageFiles.status === "ready" && storageFiles.files.length > 0
              ? ` (${storageFiles.files.length})`
              : ""}
          </TabsTrigger>
          <TabsTrigger value="soul" className="truncate px-1 text-[11px]">
            {t("inspectorTabSoul")}
          </TabsTrigger>
          <TabsTrigger value="config" className="truncate px-1 text-[11px]">
            {t("inspectorTabConfig")}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="activity" className="min-h-0 flex-1">
          <ScrollArea className="h-full">
            <div className="concierge-control-surface space-y-4 px-3 py-3 pb-8 sm:pb-6">
              {needsYouCount > 0 ? (
                <div className="space-y-2.5">
                  <Label className="text-xs text-muted-foreground">
                    {t("liveDeskNeedsYou")} ({needsYouCount})
                  </Label>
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
                        <div className="grid grid-cols-2 gap-1.5 sm:flex sm:justify-end">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-8 text-xs sm:h-7"
                            disabled={busyId === apr.id}
                            onClick={() =>
                              void decideApproval(
                                apr.id,
                                apr.revision,
                                "denied",
                                notesById[apr.id] ?? null,
                              )
                            }
                          >
                            {t("deny")}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            className="h-8 text-xs sm:h-7"
                            disabled={busyId === apr.id}
                            onClick={() =>
                              void decideApproval(
                                apr.id,
                                apr.revision,
                                "approved",
                                notesById[apr.id] ?? null,
                              )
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
                      </CardContent>
                    </Card>
                  ))}

                  {pendingLessons.map((proposal) => (
                    <LessonProposalCard
                      key={proposal.id}
                      proposal={proposal}
                      currentSoulInstructions={
                        detail.activeSoul?.instructions ?? ""
                      }
                      onUpdated={onRefresh}
                    />
                  ))}
                </div>
              ) : null}

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <Label className="text-xs text-muted-foreground">
                    {t("tabWorkers")} ({detail.workerTasks.length})
                  </Label>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 gap-1 px-2 text-[11px]"
                    onClick={onOpenDelegate}
                  >
                    <Icon name="Plus" className="size-3" />
                    {t("delegateWorker")}
                  </Button>
                </div>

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
                                <Badge
                                  className={`${meta.badgeClass} text-[10px]`}
                                >
                                  {t(meta.labelKey)}
                                </Badge>
                                {task.providerId ? (
                                  <Pill variant="outline" size="sm">
                                    <span className="inline-flex min-w-0 items-center gap-1">
                                      <ConciergeProviderIcon
                                        providerId={task.providerId}
                                        className="size-3 shrink-0"
                                      />
                                      <span className="max-w-28 truncate">
                                        {task.model ?? task.providerId}
                                      </span>
                                    </span>
                                  </Pill>
                                ) : null}
                              </div>
                            </div>
                            <MessageTime
                              timestamp={task.updatedAt}
                              label={formatShortMessageTime(
                                task.updatedAt,
                                now,
                              )}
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

              {detail.exchanges.length > 0 ? (
                <>
                  <Separator />
                  <div className="space-y-2">
                    <Label className="text-xs text-muted-foreground">
                      {t("exchangesTitle")} ({detail.exchanges.length})
                    </Label>
                    {detail.exchanges.slice(0, 8).map((ex) => (
                      <Card key={ex.id}>
                        <CardContent className="space-y-1.5 p-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-xs font-medium">
                              {ex.fromAgentName} → {ex.toAgentName}
                            </span>
                            <div className="flex items-center gap-1">
                              <Badge
                                className={`${exchangeStatusBadgeClass(ex.status)} text-[10px]`}
                              >
                                {ex.status}
                              </Badge>
                              <Pill variant="outline" size="sm">
                                {t("exchangeDepth")} {ex.depth}
                              </Pill>
                            </div>
                          </div>
                          <p className="text-[11px] text-muted-foreground">
                            {ex.question}
                          </p>
                          {ex.answer ? (
                            <p className="rounded-md bg-muted/40 p-2 text-[11px]">
                              {ex.answer}
                            </p>
                          ) : null}
                        </CardContent>
                      </Card>
                    ))}
                  </div>
                </>
              ) : null}

              {detail.briefings.length > 0 ? (
                <>
                  <Separator />
                  <div className="space-y-2">
                    <Label className="text-xs text-muted-foreground">
                      {t("liveDeskBriefings")} ({detail.briefings.length})
                    </Label>
                    {detail.briefings.slice(0, 6).map((b) => (
                      <Card key={b.id}>
                        <CardContent className="space-y-1 p-2.5">
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="truncate text-xs font-medium">
                              {b.title}
                            </span>
                            <Badge variant="outline" className="text-[10px]">
                              {b.horizon}
                            </Badge>
                          </div>
                          <p className="line-clamp-2 text-[11px] text-muted-foreground">
                            {b.summary}
                          </p>
                        </CardContent>
                      </Card>
                    ))}
                  </div>
                </>
              ) : null}
            </div>
          </ScrollArea>
        </TabsContent>

        <TabsContent value="artifacts" className="min-h-0 flex-1">
          <ScrollArea className="h-full">
            <div className="concierge-control-surface space-y-2 px-3 py-3 pb-8 sm:pb-6">
              {!rootThreadId ? (
                <EmptyState message={t("artifactsEmpty")} />
              ) : storageFiles.status === "loading" ? (
                <div className="rounded-md border border-border/60 bg-muted/20 px-3 py-4 text-center text-xs text-muted-foreground">
                  {locale === "zh" ? "加载中..." : "Loading..."}
                </div>
              ) : storageFiles.status === "error" ? (
                <Alert variant="destructive">
                  <AlertTitle>
                    {locale === "zh" ? "读取产物失败" : "Artifact error"}
                  </AlertTitle>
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

        <TabsContent value="soul" className="min-h-0 flex-1">
          <ScrollArea className="h-full">
            <div className="concierge-control-surface space-y-5 px-3 py-3 pb-10 sm:pb-6">
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <Label>{t("soulTitle")}</Label>
                  <Pill variant="outline" size="sm">
                    v{detail.activeSoul?.version ?? 1}
                  </Pill>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-8 px-2.5 text-xs"
                    disabled={reviewBusy}
                    onClick={() => void triggerReview()}
                  >
                    <Icon name="concierge-sparkles" className="mr-1 size-3" />
                    {reviewBusy ? t("saving") : t("memoryReviewBtn")}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-8 px-2.5 text-xs"
                    onClick={() => setLessonOpen(true)}
                  >
                    {t("lessonCreateBtn")}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-8 px-2.5 text-xs"
                    onClick={() => setInterviewOpen(true)}
                  >
                    {t("soulInterviewBtn")}
                  </Button>
                </div>
                {reviewNotice ? (
                  <p className="text-xs text-muted-foreground">
                    {reviewNotice}
                  </p>
                ) : null}
                <Textarea
                  rows={4}
                  className="resize-none leading-relaxed sm:resize-y"
                  value={soulText}
                  onChange={(e) => setSoulText(e.target.value)}
                />
                <div className="flex justify-end">
                  <Button
                    type="button"
                    size="sm"
                    disabled={soulAction.busy || !soulText.trim()}
                    onClick={() => void handleSaveSoul()}
                  >
                    {t("soulSave")}
                  </Button>
                </div>
              </div>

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
                                disabled={soulAction.busy}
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
                              v{rev.version} → v
                              {detail.activeSoul?.version ?? 1}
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
                <div className="space-y-2 rounded-md border border-border bg-card p-3">
                  <Input
                    placeholder={locale === "zh" ? "记忆标题" : "Memory title"}
                    value={memTitle}
                    onChange={(e) => setMemTitle(e.target.value)}
                  />
                  <Textarea
                    rows={2}
                    className="resize-none sm:resize-y"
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
                  {memAction.error ? (
                    <p className="text-xs text-destructive-text" role="alert">
                      {memAction.error}
                    </p>
                  ) : null}
                  <div className="flex justify-end">
                    <Button
                      type="button"
                      size="sm"
                      disabled={
                        memAction.busy ||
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
                              disabled={rowAction.isBusy(mem.id)}
                              onCheckedChange={(checked) =>
                                void rowAction.run(
                                  mem.id,
                                  () =>
                                    rpc.call("saveMemoryBlock", {
                                      agentId: agent.id,
                                      key: mem.key,
                                      title: mem.title,
                                      body: mem.body,
                                      active: checked,
                                      pinned: mem.pinned,
                                    }),
                                  {
                                    fallbackMessage:
                                      "Failed to update memory block",
                                    onSuccess: onRefresh,
                                  },
                                )
                              }
                            />
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="size-8"
                              aria-label={`Delete ${mem.title}`}
                              disabled={rowAction.isBusy(mem.id)}
                              onClick={() =>
                                void rowAction.run(
                                  mem.id,
                                  () =>
                                    rpc.call("deleteMemoryBlock", {
                                      agentId: agent.id,
                                      memoryId: mem.id,
                                    }),
                                  {
                                    fallbackMessage:
                                      "Failed to delete memory block",
                                    onSuccess: onRefresh,
                                  },
                                )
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

        <TabsContent value="config" className="min-h-0 flex-1">
          <ScrollArea className="h-full">
            <div className="concierge-control-surface space-y-4 px-3 py-3 pb-10 sm:pb-6">
              <div className="space-y-2 rounded-lg border border-border bg-card px-3.5 py-3">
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
                      void configAction.run(
                        () =>
                          rpc.call("updateAgent", {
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
                          }),
                        {
                          fallbackMessage: "Failed to update avatar",
                          onSuccess: onRefresh,
                        },
                      );
                    }}
                  />
                ) : null}
              </div>

              {/* Inline 2x2 Autonomy Choice Grid — avoids double bottom sheets on mobile */}
              <div className="space-y-2.5 rounded-lg border border-border bg-card p-3">
                <Label className="text-xs font-semibold">
                  {locale === "zh" ? "自主权等级" : "Autonomy Level"}
                </Label>
                <div className="grid grid-cols-2 gap-2">
                  {AUTONOMY_CHOICES.map((opt) => {
                    const selected = agent.autonomyLevel === opt.level;
                    return (
                      <Button
                        key={opt.level}
                        type="button"
                        variant={selected ? "secondary" : "outline"}
                        disabled={configAction.busy}
                        className={`h-auto flex-col items-start gap-0.5 whitespace-normal px-2.5 py-2 text-left ${
                          selected ? "border-primary/65 bg-primary/10" : ""
                        }`}
                        onClick={() =>
                          void configAction.run(
                            () =>
                              rpc.call("updateAgent", {
                                agentId: agent.id,
                                autonomyLevel: opt.level,
                              }),
                            {
                              fallbackMessage: "Failed to update autonomy level",
                              onSuccess: onRefresh,
                            },
                          )
                        }
                      >
                        <span className="text-xs font-semibold">
                          {locale === "zh" ? opt.labelZh : opt.labelEn}
                        </span>
                        <span className="text-[11px] font-normal text-muted-foreground">
                          {locale === "zh" ? opt.descZh : opt.descEn}
                        </span>
                      </Button>
                    );
                  })}
                </div>
              </div>

              {/* Inline Machine Selector List — single-layer interaction on mobile & desktop */}
              <div className="space-y-2.5 rounded-lg border border-border bg-card p-3">
                <div className="flex items-center justify-between gap-2">
                  <Label className="text-xs font-semibold">
                    {t("machineLabel")}
                  </Label>
                  {agent.hostId ? (
                    <Pill variant="outline" size="sm">
                      {agent.hostOnline === false
                        ? locale === "zh"
                          ? "已固定 · 离线"
                          : "Pinned · Offline"
                        : t("machinePinned")}
                    </Pill>
                  ) : null}
                </div>
                <div className="space-y-1.5">
                  <Button
                    type="button"
                    variant={
                      selectedHostValue === AUTO_HOST_VALUE
                        ? "secondary"
                        : "outline"
                    }
                    disabled={hostBusy}
                    className={`h-9 w-full justify-between px-2.5 text-xs ${
                      selectedHostValue === AUTO_HOST_VALUE
                        ? "border-primary/60"
                        : ""
                    }`}
                    onClick={() => setSelectedHostValue(AUTO_HOST_VALUE)}
                  >
                    <span className="flex items-center gap-2">
                      <span className="size-2 rounded-full bg-sky-500" />
                      <span>{t("machineAuto")}</span>
                    </span>
                    {selectedHostValue === AUTO_HOST_VALUE ? (
                      <Icon name="Check" className="size-3.5 text-primary" />
                    ) : null}
                  </Button>
                  {hosts.map((host) => {
                    const online = isHostOnline(host);
                    const selected = selectedHostValue === host.id;
                    return (
                      <Button
                        key={host.id}
                        type="button"
                        variant={selected ? "secondary" : "outline"}
                        disabled={hostBusy}
                        className={`h-9 w-full justify-between px-2.5 text-xs ${
                          selected ? "border-primary/60" : ""
                        }`}
                        onClick={() => setSelectedHostValue(host.id)}
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <span
                            className={`size-2 shrink-0 rounded-full ${
                              online ? "bg-emerald-500" : "bg-amber-500"
                            }`}
                          />
                          {host.icon ? (
                            <Icon
                              name={host.icon}
                              className="size-3.5 shrink-0 text-muted-foreground"
                            />
                          ) : null}
                          <span className="truncate">{host.name}</span>
                          <span className="shrink-0 text-[11px] text-muted-foreground">
                            ({online ? host.routeLabel : "offline"})
                          </span>
                        </span>
                        {selected ? (
                          <Icon
                            name="Check"
                            className="size-3.5 shrink-0 text-primary"
                          />
                        ) : null}
                      </Button>
                    );
                  })}
                </div>
                {hostChanged ? (
                  <div className="space-y-2 rounded-md border border-border/70 bg-muted/30 p-2.5">
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      {locale === "zh"
                        ? "切换机器后会保留当前 Soul 人设、长期记忆与最近摘要，并在目标机器开启新主线程。"
                        : "Preserves Soul, memories, and recent summary cleanly on a fresh thread."}
                    </p>
                    <Button
                      type="button"
                      size="sm"
                      disabled={hostBusy}
                      className="w-full"
                      onClick={() => void switchHost(targetHostId, { carrySummary: true })}
                    >
                      <Icon name="concierge-server" className="mr-1.5 size-3.5" />
                      {hostBusy ? t("saving") : t("machineSwitchApply")}
                    </Button>
                  </div>
                ) : null}
              </div>

              <div className={`${SETTINGS_CARD_CLASS} space-y-4`}>
                <div className="space-y-2">
                  <Label className="text-xs font-semibold">
                    {t("frontDeskModelLabel")}
                  </Label>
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
                    fallbackProviderId={
                      workspace?.settings.defaultFrontDeskProvider
                    }
                    fallbackModel={workspace?.settings.defaultFrontDeskModel}
                    fallbackSummary={globalFdSummary}
                    fullWidth
                    align="start"
                    onChange={(next) =>
                      void configAction.run(
                        () =>
                          rpc.call("updateAgent", {
                            agentId: agent.id,
                            frontDeskProvider: next.providerId,
                            frontDeskModel: next.model,
                            frontDeskReasoning: next.reasoning,
                          }),
                        {
                          fallbackMessage: "Failed to update front-desk model",
                          onSuccess: onRefresh,
                        },
                      )
                    }
                  />
                </div>

                <Separator />

                <div className="space-y-2">
                  <Label className="text-xs font-semibold">
                    {t("workerModelLabel")}
                  </Label>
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
                    fallbackProviderId={
                      workspace?.settings.defaultWorkerProvider
                    }
                    fallbackModel={workspace?.settings.defaultWorkerModel}
                    fallbackSummary={globalWkSummary}
                    fullWidth
                    align="start"
                    onChange={(next) =>
                      void configAction.run(
                        () =>
                          rpc.call("updateAgent", {
                            agentId: agent.id,
                            workerProvider: next.providerId,
                            workerModel: next.model,
                            workerReasoning: next.reasoning,
                          }),
                        {
                          fallbackMessage: "Failed to update worker model",
                          onSuccess: onRefresh,
                        },
                      )
                    }
                  />
                </div>

                <Separator />

                <div className="flex items-center justify-between gap-2">
                  <Label>{agent.paused ? t("resume") : t("pause")}</Label>
                  <Switch
                    checked={agent.paused}
                    onCheckedChange={(paused) =>
                      void configAction.run(
                        () =>
                          rpc.call("updateAgent", {
                            agentId: agent.id,
                            paused,
                          }),
                        {
                          fallbackMessage: "Failed to update pause state",
                          onSuccess: onRefresh,
                        },
                      )
                    }
                  />
                </div>
              </div>

              <div className="space-y-2 rounded-lg border border-border bg-card p-3">
                <div className="flex items-center justify-between gap-2">
                  <Label className="text-xs font-semibold">
                    {t("tabRoutines")} ({detail.routines.length})
                  </Label>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2 text-xs"
                    onClick={() => nav.toRoutines("schedules")}
                  >
                    {t("navRoutines")} →
                  </Button>
                </div>
                {detail.routines.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    {t("noRoutines")}
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {detail.routines.map((rtn) => (
                      <div
                        key={rtn.id}
                        className="flex items-center justify-between gap-2 rounded-md border border-border/60 px-2.5 py-1.5"
                      >
                        <div className="min-w-0">
                          <p className="truncate text-xs font-medium">
                            {rtn.title}
                          </p>
                          <p className="text-[11px] text-muted-foreground">
                            {rtn.cron} · {rtn.lastStatus}
                          </p>
                        </div>
                        <Switch
                          checked={rtn.enabled}
                          disabled={rowAction.isBusy(rtn.id)}
                          onCheckedChange={(enabled) =>
                            void rowAction.run(
                              rtn.id,
                              () =>
                                rpc.call("toggleRoutine", {
                                  routineId: rtn.id,
                                  enabled,
                                }),
                              {
                                fallbackMessage: "Failed to update routine",
                                onSuccess: onRefresh,
                              },
                            )
                          }
                        />
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <Collapsible
                open={policyExpanded}
                onOpenChange={setPolicyExpanded}
                className="rounded-lg border border-border bg-card"
              >
                <CollapsibleTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    className="flex h-10 w-full items-center justify-between px-3 text-xs font-semibold"
                  >
                    <span>{t("policyRulesTitle")}</span>
                    <Icon
                      name={policyExpanded ? "ChevronDown" : "ChevronRight"}
                      className="size-3.5 opacity-70"
                    />
                  </Button>
                </CollapsibleTrigger>
                <CollapsibleContent className="space-y-3 border-t border-border/60 p-3">
                  <div className="space-y-1.5">
                    <Label className="text-xs text-muted-foreground">
                      {t("policyAlwaysAllow")}
                    </Label>
                    <Textarea
                      rows={2}
                      className="resize-none sm:resize-y"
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
                      className="resize-none sm:resize-y"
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
                      className="resize-none sm:resize-y"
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
                      disabled={policyAction.busy}
                      onClick={() => void handleSavePolicyRules()}
                    >
                      {t("policyRulesSave")}
                    </Button>
                  </div>
                </CollapsibleContent>
              </Collapsible>

              <Button
                type="button"
                variant="outline"
                className="w-full border-destructive/40 text-destructive hover:bg-destructive/10"
                onClick={() => setDeleteOpen(true)}
              >
                {t("deleteAgent")}
              </Button>
            </div>
          </ScrollArea>
        </TabsContent>
      </Tabs>

      <ConfirmDeleteDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <ConfirmDeleteDialogContent
          title={t("deleteConfirmTitle")}
          description={`${agent.name}: ${t("deleteConfirmBody")}`}
          confirmLabel={t("deleteAgent")}
          pending={deleteAction.busy}
          onConfirm={() => void handleConfirmDelete()}
          onCancel={() => setDeleteOpen(false)}
        />
      </ConfirmDeleteDialog>

      <SoulInterviewDialog
        open={interviewOpen}
        onOpenChange={setInterviewOpen}
        agentId={agent.id}
        agentName={agent.name}
        onApplied={onRefresh}
      />

      <CreateLessonDialog
        open={lessonOpen}
        onOpenChange={setLessonOpen}
        agentId={agent.id}
        agentName={agent.name}
        onCreated={onRefresh}
      />
    </aside>
  );
}
