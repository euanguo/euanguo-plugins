import { useMemo, useRef, useState } from "react";
import { Markdown, ThreadChat, useRpc } from "@get-bb/plugin-sdk/app";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card, CardContent } from "@bb-ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@bb-ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@bb-ui/dropdown-menu";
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
import { Skeleton } from "@bb-ui/skeleton";
import { Textarea } from "@bb-ui/textarea";
import BoringAvatar from "boring-avatars";
import {
  derivePaneLayout,
  useAsyncAction,
  useConciergeChannelDetail,
  useConciergeLayout,
  useConciergeNavigate,
  useContainerWidth,
  useKeyedAsyncAction,
  usePersistedDraft,
} from "../../hooks/index.ts";
import {
  AVATAR_PALETTE,
  resolveAgentAvatarConfig,
} from "../../lib/domain/avatar.ts";
import { CHANNEL_TOPOLOGY_SPECS } from "../../lib/domain/channel-topology.ts";
import type {
  AgentSummaryDto,
  ChannelDetailDto,
  ChannelTaskDto,
  ChannelTopology,
} from "../../lib/schemas/concierge.ts";
import type { ConciergeRpcContract } from "../../server/contract.ts";
import { AgentLiveAvatar, ConciergeAvatar } from "../ui/concierge-avatar.tsx";
import { useConciergeLocale } from "../ui/locale-context.tsx";
import { Z_DIALOG, Z_MENU } from "../ui/overlay-layers.ts";
import { ResponsiveInspector } from "../ui/responsive-inspector.tsx";

const BORING_COLORS = AVATAR_PALETTE.slice(0, 5).map((s) => s.hex);

function channelTaskBadgeClass(status: ChannelTaskDto["status"]): string {
  switch (status) {
    case "running":
      return "concierge-badge-info";
    case "needs_you":
      return "concierge-badge-warning";
    case "done":
      return "concierge-badge-success";
    case "cancelled":
      return "bg-muted text-muted-foreground";
    default:
      return "";
  }
}

function channelTaskStatusLabel(
  status: ChannelTaskDto["status"],
  locale: "zh" | "en",
): string {
  switch (status) {
    case "todo":
      return locale === "zh" ? "待接手" : "To Do";
    case "running":
      return locale === "zh" ? "执行中" : "Running";
    case "needs_you":
      return locale === "zh" ? "等你确认" : "Needs You";
    case "done":
      return locale === "zh" ? "已完成" : "Done";
    case "cancelled":
      return locale === "zh" ? "已取消" : "Cancelled";
  }
}

export function ChannelCover({
  seed,
  size = 32,
}: {
  seed: string;
  size?: number;
}) {
  return (
    <div
      style={{ width: size, height: size }}
      className="shrink-0 overflow-hidden rounded-lg border border-border/60"
    >
      <BoringAvatar
        name={seed}
        variant="marble"
        size={size}
        square
        colors={BORING_COLORS}
      />
    </div>
  );
}

export function ChannelView({
  channelId,
  agents,
}: {
  channelId: string;
  agents: readonly AgentSummaryDto[];
}) {
  const { data, loading, refresh } = useConciergeChannelDetail(channelId);
  const rpc = useRpc<ConciergeRpcContract>();
  const nav = useConciergeNavigate();
  const { isCompact, isWideDesktop } = useConciergeLayout();
  const { locale, t } = useConciergeLocale();

  const [composerText, setComposerText, clearComposerDraft] = usePersistedDraft(
    `channel:${channelId}`,
  );
  const [assignOpen, setAssignOpen] = useState(false);
  const [taskTitle, setTaskTitle] = useState("");
  const [taskPrompt, setTaskPrompt] = useState("");
  const [taskAssigneeId, setTaskAssigneeId] = useState("");
  const [topologyOpen, setTopologyOpen] = useState(false);
  const [topologyKind, setTopologyKind] =
    useState<Exclude<ChannelTopology, "free">>("sequential");
  const [topologyPrompt, setTopologyPrompt] = useState("");
  const [tasksSheetOpen, setTasksSheetOpen] = useState(false);
  const [inspectThread, setInspectThread] = useState<{
    threadId: string;
    title: string;
  } | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const paneWidth = useContainerWidth(containerRef);
  const { isNarrowPane, canDockLiveDesk } = derivePaneLayout(
    isCompact,
    isWideDesktop,
    paneWidth,
  );
  const sendAction = useAsyncAction();
  const assignAction = useAsyncAction();
  const topologyAction = useAsyncAction();
  const archiveAction = useAsyncAction();
  const cancelRunAction = useKeyedAsyncAction<string>();
  const taskAction = useKeyedAsyncAction<string>();

  const memberAgentMap = useMemo(() => {
    const map = new Map<string, AgentSummaryDto>();
    for (const a of agents) map.set(a.id, a);
    return map;
  }, [agents]);

  if (loading && !data) {
    return (
      <div className="mx-auto max-w-3xl space-y-4 p-6">
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-44 w-full" />
      </div>
    );
  }

  if (!data) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <EmptyState message="Channel not found." />
      </div>
    );
  }

  const { channel, messages, tasks } = data;
  const taskMap = new Map(tasks.map((task) => [task.id, task]));
  const now = new Date();

  async function handleSend() {
    const text = composerText.trim();
    if (!text) return;
    await sendAction.run(
      () => rpc.call("sendChannelMessage", { channelId: channel.id, text }),
      {
        fallbackMessage: "Failed to send channel message",
        onSuccess: () => {
          clearComposerDraft();
          refresh();
        },
      },
    );
  }

  async function handleStartTopology() {
    const text = topologyPrompt.trim();
    if (!text) return;
    await topologyAction.run(
      () =>
        rpc.call("startChannelTopologyRun", {
          channelId: channel.id,
          topology: topologyKind,
          prompt: text,
        }),
      {
        fallbackMessage: "Failed to start channel workflow",
        onSuccess: () => {
          setTopologyPrompt("");
          setTopologyOpen(false);
          refresh();
        },
      },
    );
  }

  async function handleCancelTopology(runId: string) {
    await cancelRunAction.run(
      runId,
      () => rpc.call("cancelChannelTopologyRun", { runId }),
      {
        fallbackMessage: "Failed to cancel channel workflow",
        onSuccess: refresh,
      },
    );
  }

  async function handleAssignTask() {
    const assignee =
      taskAssigneeId || channel.leadAgentId || channel.members[0]?.id;
    if (!assignee || !taskTitle.trim() || !taskPrompt.trim()) {
      return;
    }
    await assignAction.run(
      () =>
        rpc.call("assignChannelTask", {
          channelId: channel.id,
          assigneeAgentId: assignee,
          title: taskTitle.trim(),
          prompt: taskPrompt.trim(),
        }),
      {
        fallbackMessage: "Failed to assign channel task",
        onSuccess: () => {
          setTaskTitle("");
          setTaskPrompt("");
          setAssignOpen(false);
          refresh();
        },
      },
    );
  }

  async function handleTaskAction(
    taskId: string,
    action: "continue" | "reassign" | "cancel" | "done",
    newAssigneeAgentId?: string,
  ) {
    await taskAction.run(
      taskId,
      () =>
        rpc.call("updateChannelTaskStatus", {
          taskId,
          action,
          newAssigneeAgentId,
        }),
      {
        fallbackMessage: "Failed to update channel task",
        onSuccess: refresh,
      },
    );
  }

  async function handleArchiveChannel() {
    await archiveAction.run(
      () => rpc.call("archiveChannel", { channelId: channel.id }),
      {
        fallbackMessage: "Failed to archive channel",
        onSuccess: nav.toChats,
      },
    );
  }

  function renderTaskCardBody(task: ChannelTaskDto) {
    const busy = taskAction.isBusy(task.id);
    const isTerminal = task.status === "done" || task.status === "cancelled";
    return (
      <Card key={task.id} className="border-border/80">
        <CardContent className="space-y-2 p-2.5">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <div className="flex min-w-0 items-center gap-1.5">
              <Badge className={`${channelTaskBadgeClass(task.status)} text-[10px]`}>
                {channelTaskStatusLabel(task.status, locale)}
              </Badge>
              <span className="truncate text-xs font-semibold">
                {task.title}
              </span>
            </div>
            {task.assigneeAgentName ? (
              <div className="flex items-center gap-1">
                {task.assigneeAvatarConfig ? (
                  <ConciergeAvatar
                    config={task.assigneeAvatarConfig}
                    size="xs"
                    live={false}
                  />
                ) : null}
                <span className="text-[11px] text-muted-foreground">
                  @{task.assigneeAgentName}
                </span>
              </div>
            ) : null}
          </div>

          <p className="line-clamp-2 break-words text-[11px] text-muted-foreground">
            {task.summary ?? task.prompt}
          </p>

          <div className="flex flex-wrap items-center justify-end gap-1.5">
            {task.projectionThreadId ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 px-2 text-[11px]"
                onClick={() =>
                  setInspectThread({
                    threadId: task.projectionThreadId as string,
                    title: task.title,
                  })
                }
              >
                {t("inspectThread")}
              </Button>
            ) : null}

            {!isTerminal ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 px-2 text-[11px]"
                  disabled={busy}
                  onClick={() => void handleTaskAction(task.id, "continue")}
                >
                  {t("channelTaskContinue")}
                </Button>

                {channel.members.length > 1 ? (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-7 px-2 text-[11px]"
                        disabled={busy}
                      >
                        {t("channelTaskReassign")}
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent
                      data-bb-plugin="concierge"
                      align="end"
                      className={Z_MENU}
                    >
                      {channel.members
                        .filter((m) => m.id !== task.assigneeAgentId)
                        .map((m) => (
                          <DropdownMenuItem
                            key={m.id}
                            onSelect={() =>
                              void handleTaskAction(task.id, "reassign", m.id)
                            }
                          >
                            @{m.name}
                          </DropdownMenuItem>
                        ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : null}

                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-[11px] text-destructive"
                  disabled={busy}
                  onClick={() => void handleTaskAction(task.id, "cancel")}
                >
                  {t("channelTaskCancel")}
                </Button>
              </>
            ) : null}
          </div>
        </CardContent>
      </Card>
    );
  }

  function renderTasksAndMembersRail(detail: ChannelDetailDto) {
    return (
      <div className="space-y-4">
        <div className="space-y-2">
          <Label className="text-xs">
            {locale === "zh" ? "频道成员" : "Members"} ({detail.channel.members.length})
          </Label>
          <div className="space-y-1.5">
            {detail.channel.members.map((m) => {
              const fullAgent = memberAgentMap.get(m.id);
              return (
                <div
                  key={m.id}
                  className="flex items-center justify-between gap-2 rounded-md border border-border/70 bg-background px-2.5 py-1.5"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    {fullAgent ? (
                      <AgentLiveAvatar agent={fullAgent} size="xs" live={false} />
                    ) : (
                      <ConciergeAvatar
                        config={resolveAgentAvatarConfig({
                          id: m.id,
                          name: m.name,
                          avatarConfig: m.avatarConfig,
                          avatarColor: m.avatarColor,
                        })}
                        size="xs"
                        live={false}
                      />
                    )}
                    <div className="min-w-0">
                      <p className="truncate text-xs font-medium">{m.name}</p>
                      <p className="truncate text-[10px] text-muted-foreground">
                        {m.roleTitle}
                      </p>
                    </div>
                  </div>
                  {m.role === "lead" ? (
                    <Pill variant="secondary" size="sm">
                      Lead
                    </Pill>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <Label className="text-xs">
              {locale === "zh" ? "协同任务看板" : "Channel Tasks"} ({tasks.length})
            </Label>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 px-2 text-[11px]"
              onClick={() => {
                setTaskAssigneeId(
                  channel.leadAgentId ?? channel.members[0]?.id ?? "",
                );
                setAssignOpen(true);
              }}
            >
              <Icon name="Plus" className="mr-1 size-3" />
              {t("channelAssignTask")}
            </Button>
          </div>
          {tasks.length === 0 ? (
            <EmptyState
              message={
                locale === "zh" ? "尚未派发频道协作任务" : "No channel tasks yet"
              }
            />
          ) : (
            <div className="space-y-2">
              {tasks.map((task) => renderTaskCardBody(task))}
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div ref={containerRef} className="flex h-full min-h-0 flex-col">
      <header className="concierge-control-surface flex shrink-0 items-center justify-between gap-2 border-b border-border px-2.5 py-2 sm:px-5 sm:py-2.5">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {isCompact ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-9 shrink-0"
              aria-label={t("backToToday")}
              onClick={() => nav.goBack({ view: "chats" })}
            >
              <Icon name="ChevronLeft" className="size-4" />
            </Button>
          ) : null}
          <ChannelCover
            seed={channel.coverSeed}
            size={isCompact || isNarrowPane ? 30 : 34}
          />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <h1 className="truncate text-sm font-semibold">#{channel.name}</h1>
              {channel.leadAgentName ? (
                <Pill variant="outline" size="sm" className="hidden sm:inline-flex">
                  Lead · {channel.leadAgentName}
                </Pill>
              ) : null}
            </div>
            {channel.topic && !(isCompact || isNarrowPane) ? (
              <p className="truncate text-xs text-muted-foreground">
                {channel.topic}
              </p>
            ) : null}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 gap-1 px-2.5 text-xs"
            onClick={() => {
              const fallbackKind =
                channel.defaultTopology && channel.defaultTopology !== "free"
                  ? channel.defaultTopology
                  : "sequential";
              setTopologyKind(fallbackKind);
              setTopologyOpen(true);
            }}
          >
            <Icon name="Layers" className="size-3.5" />
            <span>
              {isCompact || isNarrowPane
                ? locale === "zh"
                  ? "协作"
                  : "Flow"
                : t("channelTopologyBtn")}
            </span>
          </Button>
          {!(isCompact || isNarrowPane) ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 gap-1 text-xs"
              onClick={() => {
                setTaskAssigneeId(
                  channel.leadAgentId ?? channel.members[0]?.id ?? "",
                );
                setAssignOpen(true);
              }}
            >
              <Icon name="GitBranch" className="size-3.5" />
              {t("channelAssignTask")}
            </Button>
          ) : null}
          {!canDockLiveDesk ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 px-2.5 text-xs"
              onClick={() => setTasksSheetOpen(true)}
            >
              {locale === "zh" ? "任务" : "Tasks"} ({tasks.length})
            </Button>
          ) : null}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-8 shrink-0"
                aria-label={locale === "zh" ? "频道更多操作" : "Channel actions"}
              >
                <Icon name="MoreHorizontal" className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              data-bb-plugin="concierge"
              align="end"
              className={Z_MENU}
            >
              <DropdownMenuItem
                onSelect={() => {
                  setTaskAssigneeId(
                    channel.leadAgentId ?? channel.members[0]?.id ?? "",
                  );
                  setAssignOpen(true);
                }}
              >
                <Icon name="GitBranch" className="mr-2 size-3.5" />
                {t("channelAssignTask")}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void handleArchiveChannel()}>
                <Icon name="Archive" className="mr-2 size-3.5" />
                {t("archive")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          {data.activeTopologyRun
            ? (() => {
                const activeRun = data.activeTopologyRun;
                const spec = CHANNEL_TOPOLOGY_SPECS.find(
                  (s) => s.id === activeRun.topology,
                );
                return (
                  <div className="shrink-0 border-b border-border bg-muted/25 px-3.5 py-2.5 sm:px-5">
                    <div className="mx-auto max-w-3xl space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <Icon
                            name="Layers"
                            className="size-3.5 shrink-0 text-primary"
                          />
                          <Badge variant="secondary" className="text-[11px]">
                            {spec
                              ? locale === "zh"
                                ? spec.labelZh
                                : spec.labelEn
                              : activeRun.topology}
                          </Badge>
                          <span className="truncate text-xs font-medium">
                            {activeRun.topic}
                          </span>
                        </div>
                        {activeRun.status === "running" ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-7 shrink-0 px-2 text-[11px]"
                            disabled={cancelRunAction.isBusy(activeRun.id)}
                            onClick={() =>
                              void handleCancelTopology(activeRun.id)
                            }
                          >
                            {t("channelTopologyCancel")}
                          </Button>
                        ) : (
                          <Pill variant="outline" size="sm">
                            {activeRun.status}
                          </Pill>
                        )}
                      </div>
                      <div className="concierge-no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-0.5">
                        {activeRun.steps.map((step) => (
                          <div
                            key={`${activeRun.id}-${step.agentId}-${step.roleLabel}`}
                            className={`flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] ${
                              step.status === "running"
                                ? "border-primary/60 bg-primary/10 font-medium text-foreground"
                                : step.status === "done"
                                  ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                                  : step.status === "failed" ||
                                      step.status === "cancelled"
                                    ? "border-destructive/40 bg-destructive/10 text-destructive"
                                    : "border-border bg-background/70 text-muted-foreground"
                            }`}
                          >
                            <Icon
                              name={
                                step.status === "done"
                                  ? "Check"
                                  : step.status === "running"
                                    ? "concierge-activity"
                                    : step.status === "failed" ||
                                        step.status === "cancelled"
                                      ? "X"
                                      : "Clock"
                              }
                              className="size-3 shrink-0"
                            />
                            <span>{step.roleLabel}</span>
                            <span className="opacity-70">
                              @{step.agentName}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                );
              })()
            : null}

          <ScrollArea className="min-h-0 flex-1">
            <div className="mx-auto max-w-3xl space-y-3 px-3.5 py-4 sm:px-5 sm:py-5">
              {messages.map((msg) => {
                const timeLabel = formatShortMessageTime(msg.createdAt, now);

                if (msg.senderKind === "system") {
                  return (
                    <div key={msg.id} className="flex justify-center">
                      <div className="max-w-xl rounded-xl border border-border bg-muted/35 px-3 py-1.5 text-center text-xs text-muted-foreground">
                        {msg.body}
                      </div>
                    </div>
                  );
                }

                if (msg.senderKind === "task_card" && msg.taskId) {
                  const linkedTask = taskMap.get(msg.taskId);
                  if (linkedTask) {
                    return (
                      <div key={msg.id} className="max-w-lg">
                        {renderTaskCardBody(linkedTask)}
                      </div>
                    );
                  }
                }

                if (msg.senderKind === "user") {
                  return (
                    <div key={msg.id} className="flex justify-end">
                      <div className="max-w-[88%] rounded-2xl bg-foreground px-3.5 py-2.5 text-sm text-background shadow-xs sm:max-w-[78%]">
                        <p className="whitespace-pre-wrap break-words">
                          {msg.body}
                        </p>
                        <div className="mt-1 text-right text-[10px] opacity-60">
                          <MessageTime
                            timestamp={msg.createdAt}
                            label={timeLabel}
                          />
                        </div>
                      </div>
                    </div>
                  );
                }

                const senderAgent = msg.senderAgentId
                  ? memberAgentMap.get(msg.senderAgentId)
                  : null;
                const avatarCfg = resolveAgentAvatarConfig({
                  id: msg.senderAgentId ?? msg.senderLabel,
                  name: msg.senderLabel,
                  avatarConfig:
                    msg.senderAvatarConfig ?? senderAgent?.avatarConfig ?? null,
                  avatarColor: senderAgent?.avatarColor,
                });

                return (
                  <div key={msg.id} className="flex items-start gap-2.5">
                    <ConciergeAvatar config={avatarCfg} size="sm" live={false} />
                    <div className="min-w-0 max-w-[88%] flex-1 rounded-2xl border border-border/80 bg-card px-3.5 py-2.5 shadow-xs sm:max-w-[82%]">
                      <div className="mb-1 flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold">
                          {msg.senderLabel}
                        </span>
                        <MessageTime
                          timestamp={msg.createdAt}
                          label={timeLabel}
                          className="text-[10px] text-muted-foreground/70"
                        />
                      </div>
                      <Markdown content={msg.body} className="text-sm" />
                    </div>
                  </div>
                );
              })}
            </div>
          </ScrollArea>

          <div className="concierge-control-surface concierge-pb-safe shrink-0 border-t border-border bg-background/95 px-3.5 py-2.5 sm:px-5">
            <div className="mx-auto max-w-3xl space-y-2">
              <div className="concierge-no-scrollbar flex items-center gap-1.5 overflow-x-auto">
                {channel.members.map((m) => (
                  <Button
                    key={m.id}
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 shrink-0 gap-1.5 rounded-full px-2 text-[11px]"
                    onClick={() =>
                      setComposerText((prev) =>
                        prev.includes(`@${m.name}`)
                          ? prev
                          : `${prev ? `${prev.trim()} ` : ""}@${m.name} `,
                      )
                    }
                  >
                    <ConciergeAvatar
                      config={resolveAgentAvatarConfig({
                        id: m.id,
                        name: m.name,
                        avatarConfig: m.avatarConfig,
                        avatarColor: m.avatarColor,
                      })}
                      size="xs"
                      live={false}
                    />
                    <span>@{m.name}</span>
                  </Button>
                ))}
              </div>

              <div className="flex items-end gap-2">
                <Textarea
                  rows={2}
                  value={composerText}
                  placeholder={t("channelComposerPlaceholder")}
                  className="min-h-11 flex-1 resize-none"
                  onChange={(e) => setComposerText(e.target.value)}
                  onKeyDown={(e) => {
                    if (
                      e.key === "Enter" &&
                      !e.shiftKey &&
                      !e.nativeEvent.isComposing
                    ) {
                      e.preventDefault();
                      void handleSend();
                    }
                  }}
                />
                <Button
                  type="button"
                  size="sm"
                  className="h-10 shrink-0 px-4"
                  disabled={sendAction.busy || !composerText.trim()}
                  onClick={() => void handleSend()}
                >
                  {sendAction.busy ? t("sending") : t("send")}
                </Button>
              </div>
            </div>
          </div>
        </div>

        {canDockLiveDesk ? (
          <aside className="h-full w-[336px] shrink-0 border-l border-border bg-muted/15 xl:w-[368px]">
            <ScrollArea className="h-full p-3.5">
              {renderTasksAndMembersRail(data)}
            </ScrollArea>
          </aside>
        ) : null}
      </div>

      <ResponsiveInspector
        open={tasksSheetOpen}
        onOpenChange={setTasksSheetOpen}
        title={`#${channel.name}`}
        description={
          locale === "zh" ? "频道成员与协同任务" : "Members & channel tasks"
        }
      >
        <ScrollArea className="h-full pr-1">
          <div className="pb-6">{renderTasksAndMembersRail(data)}</div>
        </ScrollArea>
      </ResponsiveInspector>

      <Dialog open={assignOpen} onOpenChange={setAssignOpen}>
        <DialogContent
          data-bb-plugin="concierge"
          className={`${Z_DIALOG} concierge-control-surface max-w-lg`}
        >
          <DialogHeader>
            <DialogTitle>{t("channelAssignTask")}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="space-y-1.5">
              <Label>{t("chooseAgent")}</Label>
              <Select value={taskAssigneeId} onValueChange={setTaskAssigneeId}>
                <SelectTrigger data-bb-plugin="concierge">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent data-bb-plugin="concierge">
                  {channel.members.map((m) => (
                    <SelectItem key={m.id} value={m.id}>
                      @{m.name} ({m.roleTitle})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>{t("delegateWorkerTitle")}</Label>
              <Input
                value={taskTitle}
                maxLength={140}
                onChange={(e) => setTaskTitle(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label>{t("delegateWorkerPrompt")}</Label>
              <Textarea
                rows={3}
                value={taskPrompt}
                onChange={(e) => setTaskPrompt(e.target.value)}
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setAssignOpen(false)}
            >
              {t("cancel")}
            </Button>
            <Button
              type="button"
              disabled={assignAction.busy || !taskTitle.trim() || !taskPrompt.trim()}
              onClick={() => void handleAssignTask()}
            >
              {assignAction.busy ? t("saving") : t("create")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={topologyOpen} onOpenChange={setTopologyOpen}>
        <DialogContent
          data-bb-plugin="concierge"
          className={`${Z_DIALOG} concierge-control-surface max-w-lg`}
        >
          <DialogHeader>
            <DialogTitle>{t("channelTopologyBtn")}</DialogTitle>
            <DialogDescription>
              {locale === "zh"
                ? "在隔离的频道投影线程内多轮协作，绝不污染助理一对一私聊上下文。"
                : "Orchestrate multi-step teamwork across isolated projection threads without polluting 1v1 chats."}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {CHANNEL_TOPOLOGY_SPECS.map((spec) => {
                const selected = topologyKind === spec.id;
                return (
                  <Button
                    key={spec.id}
                    type="button"
                    variant={selected ? "secondary" : "outline"}
                    className={`h-auto flex-col items-start gap-1 whitespace-normal p-2.5 text-left ${
                      selected ? "border-primary/60" : ""
                    }`}
                    onClick={() => setTopologyKind(spec.id)}
                  >
                    <span className="text-xs font-semibold">
                      {locale === "zh" ? spec.labelZh : spec.labelEn}
                    </span>
                    <span className="text-[11px] font-normal leading-snug text-muted-foreground">
                      {locale === "zh" ? spec.descZh : spec.descEn}
                    </span>
                  </Button>
                );
              })}
            </div>
            <div className="space-y-1.5">
              <Label>{locale === "zh" ? "协同议题 / 目标" : "Topic / Goal"}</Label>
              <Textarea
                rows={3}
                value={topologyPrompt}
                placeholder={
                  locale === "zh"
                    ? "例如：对比两种落地策略的可行性并给出执行方案"
                    : "e.g. Evaluate options and propose a unified execution plan"
                }
                onChange={(e) => setTopologyPrompt(e.target.value)}
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setTopologyOpen(false)}
            >
              {t("cancel")}
            </Button>
            <Button
              type="button"
              disabled={topologyAction.busy || !topologyPrompt.trim()}
              onClick={() => void handleStartTopology()}
            >
              {topologyAction.busy ? t("saving") : t("channelTopologyBtn")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ResponsiveInspector
        open={Boolean(inspectThread)}
        onOpenChange={(o) => {
          if (!o) setInspectThread(null);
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
    </div>
  );
}
