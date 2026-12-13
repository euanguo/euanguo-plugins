import {
  type KeyboardEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type ExperimentalThreadChatMessageAction,
  Markdown,
  ThreadChat,
  experimental_ThreadStatusGlyph as ThreadStatusGlyph,
  UrlLink,
  experimental_VoiceInputTextarea as VoiceInputTextarea,
  experimental_useThread,
  useRpc,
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
import { DelayedLoading } from "@bb-ui/delayed-loading";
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
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@bb-ui/dropdown-menu";
import { EmptyState } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import { MessageTime, formatShortMessageTime } from "@bb-ui/message-time";
import { Pill } from "@bb-ui/pill";
import { RenameDialog } from "@bb-ui/rename-dialog";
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
import {
  derivePaneLayout,
  useAsyncAction,
  useClipboardCopy,
  useConciergeAgentDetail,
  useConciergeLayout,
  useConciergeNavigate,
  useConciergeWorkspace,
  useContainerWidth,
  useEffectiveHosts,
  useGovernanceActions,
  useLocalStorageState,
  usePersistedDraft,
  useProvidersCatalog,
  useSwitchAgentHost,
} from "../../hooks/index.ts";
import type {
  AgentDetailDto,
  AgentSummaryDto,
  ChannelSummaryDto,
  ChatEntryDto,
  ChatViewMode,
} from "../../lib/schemas/concierge.ts";
import type { ConciergeRpcContract } from "../../server/contract.ts";
import { AgentRuntimeCapsule } from "../ui/agent-runtime-capsule.tsx";
import {
  approvalStatusMeta,
  exchangeStatusBadgeClass,
  workerStatusMeta,
} from "../ui/concierge-badges.ts";
import { AgentLiveAvatar } from "../ui/concierge-avatar.tsx";
import {
  type ConciergeModelSelection,
  ConciergeModelSelector,
  ConciergeProviderIcon,
  formatConciseModelName,
} from "../ui/concierge-model-selector.tsx";
import { CreateLessonDialog } from "../ui/create-lesson-dialog.tsx";
import { useConciergeLocale } from "../ui/locale-context.tsx";
import { QuickSwitchDrawer } from "../ui/mobile-nav-bar.tsx";
import { Z_DIALOG, Z_MENU } from "../ui/overlay-layers.ts";
import { ResponsiveInspector } from "../ui/responsive-inspector.tsx";
import {
  AgentInspectorPane,
  type InspectorTab,
} from "./agent-inspector-pane.tsx";

type WorkerKindOption = "general" | "code" | "research" | "writing" | "judge";

const VOICE_TEXTAREA_CLASS =
  "flex min-h-[52px] w-full resize-none rounded-md border border-input bg-transparent px-3 py-2 text-base shadow-xs placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 md:text-sm";

function parseJsonPayload<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function AgentHeaderStatus({
  agent,
  compact = false,
}: {
  agent: AgentSummaryDto;
  compact?: boolean;
}) {
  const { t } = useConciergeLocale();
  const liveThread = experimental_useThread(agent.rootThreadId ?? "");
  const isNativeWorking =
    liveThread.status === "ready" &&
    (liveThread.thread.status === "active" ||
      liveThread.thread.status === "starting" ||
      liveThread.thread.status === "stopping");
  const isNativeError =
    liveThread.status === "ready" && liveThread.thread.status === "error";

  if (agent.activity === "waiting" || agent.pendingApprovals > 0) {
    if (compact) {
      return (
        <span className="shrink-0" title={t("statusWaiting")}>
          <ThreadStatusGlyph indicator="waiting-for-input" size="compact" />
        </span>
      );
    }
    return (
      <Badge className="concierge-badge-warning gap-1 text-[11px]">
        <ThreadStatusGlyph indicator="waiting-for-input" size="compact" />
        <span>{t("statusWaiting")}</span>
      </Badge>
    );
  }
  if (!agent.paused && (isNativeWorking || agent.activity === "working")) {
    if (compact) {
      return (
        <span className="shrink-0" title={t("statusWorking")}>
          <ThreadStatusGlyph indicator="runtime" size="compact" />
        </span>
      );
    }
    return (
      <Badge className="concierge-badge-info gap-1 text-[11px]">
        <ThreadStatusGlyph indicator="runtime" size="compact" />
        <span>{t("statusWorking")}</span>
      </Badge>
    );
  }
  if (isNativeError || agent.activity === "error") {
    if (compact) {
      return (
        <span className="shrink-0" title={t("statusError")}>
          <ThreadStatusGlyph indicator="unread-error" size="compact" />
        </span>
      );
    }
    return (
      <Badge className="concierge-badge-danger gap-1 text-[11px]">
        <ThreadStatusGlyph indicator="unread-error" size="compact" />
        <span>{t("statusError")}</span>
      </Badge>
    );
  }
  return null;
}

export function AgentChatView({
  agentId,
  agents = [],
  channels = [],
  onSelectAgent,
  onSelectChannel,
  onOpenNewAgent,
  onOpenNewChannel,
  onAgentDeleted,
}: {
  agentId: string;
  agents?: readonly AgentSummaryDto[];
  channels?: readonly ChannelSummaryDto[];
  onSelectAgent?: (agentId: string) => void;
  onSelectChannel?: (channelId: string) => void;
  onOpenNewAgent?: () => void;
  onOpenNewChannel?: () => void;
  onAgentDeleted: () => void;
}) {
  const { data, loading, refresh } = useConciergeAgentDetail(agentId);
  const { data: workspace } = useConciergeWorkspace();
  const hosts = useEffectiveHosts(workspace?.hosts);
  const { providers } = useProvidersCatalog(data?.agent.hostId ?? null);
  const rpc = useRpc<ConciergeRpcContract>();
  const nav = useConciergeNavigate();
  const { isCompact, isWideDesktop } = useConciergeLayout();
  const { locale, t } = useConciergeLocale();

  const [inspectorDockedOpen, setInspectorDockedOpen] = useLocalStorageState(
    "concierge.liveDeskOpen",
    true,
  );
  const [inspectorSheetOpen, setInspectorSheetOpen] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("activity");
  const containerRef = useRef<HTMLDivElement | null>(null);
  const paneWidth = useContainerWidth(containerRef);
  const { isNarrowPane, canDockLiveDesk } = derivePaneLayout(
    isCompact,
    isWideDesktop,
    paneWidth,
  );
  const [lessonOpen, setLessonOpen] = useState(false);
  const [lessonDraft, setLessonDraft] = useState<{
    targetKind: "soul_append" | "memory_block";
    title: string;
    rationale: string;
    content: string;
  } | null>(null);
  const [forwardOpen, setForwardOpen] = useState(false);
  const [forwardChannelId, setForwardChannelId] = useState("");
  const [forwardBody, setForwardBody] = useState("");

  const [draft, setDraft, clearDraft] = usePersistedDraft(`agent:${agentId}`);
  const [voiceActive, setVoiceActive] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [inspectThread, setInspectThread] = useState<{
    threadId: string;
    title: string;
  } | null>(null);

  const [renameOpen, setRenameOpen] = useState(false);
  const [renameValue, setRenameValue] = useState("");

  const [delegateOpen, setDelegateOpen] = useState(false);
  const [workerTitle, setWorkerTitle] = useState("");
  const [workerKind, setWorkerKind] = useState<WorkerKindOption>("general");
  const [workerSelection, setWorkerSelection] =
    useState<ConciergeModelSelection>({
      providerId: null,
      model: null,
      reasoning: null,
    });
  const [workerPrompt, setWorkerPrompt] = useState("");

  const { copy: handleCopyText, isCopied } = useClipboardCopy();
  const { switchingHost: fallbackHostBusy, switchHost } = useSwitchAgentHost(
    data?.agent.id ?? null,
    refresh,
  );
  const {
    busyId: actionBusyId,
    decideApproval: handleInlineApproval,
    resolveHumanTask,
  } = useGovernanceActions(refresh);
  const sendAction = useAsyncAction();
  const renameAction = useAsyncAction();
  const workerAction = useAsyncAction();
  const forwardAction = useAsyncAction();
  const quickAction = useAsyncAction();

  const endRef = useRef<HTMLDivElement>(null);
  const agent = data?.agent;

  useEffect(() => {
    if (agent && agent.unreadCount > 0) {
      void rpc.call("markAgentRead", { agentId: agent.id });
    }
  }, [agent, rpc]);

  const entryCount = data?.chatEntries.length ?? 0;
  useEffect(() => {
    if (entryCount > 0 && agent?.preferredChatMode === "im") {
      endRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [entryCount, agent?.preferredChatMode]);

  const activeWorkers = useMemo(
    () =>
      (data?.workerTasks ?? []).filter(
        (w) =>
          w.status === "queued" ||
          w.status === "running" ||
          w.status === "waiting",
      ),
    [data?.workerTasks],
  );

  const pendingApprovals = useMemo(
    () => (data?.approvals ?? []).filter((a) => a.status === "pending"),
    [data?.approvals],
  );

  const openHumanTasks = useMemo(
    () =>
      (data?.humanTasks ?? []).filter(
        (h) => h.status === "pending" || h.status === "returned",
      ),
    [data?.humanTasks],
  );

  const pendingLessons = useMemo(
    () => (data?.lessonProposals ?? []).filter((p) => p.status === "pending"),
    [data?.lessonProposals],
  );

  const attentionCount =
    pendingApprovals.length +
    openHumanTasks.length +
    pendingLessons.length +
    activeWorkers.length;

  function openInspector(tab?: InspectorTab) {
    if (tab) {
      setInspectorTab(tab);
    }
    if (canDockLiveDesk) {
      setInspectorDockedOpen(true);
    } else {
      setInspectorSheetOpen(true);
    }
  }

  function toggleInspector() {
    if (canDockLiveDesk) {
      setInspectorDockedOpen((prev) => !prev);
    } else {
      setInspectorSheetOpen((prev) => !prev);
    }
  }

  const agentRecord = data?.agent ?? null;
  const threadMessageActions = useMemo<
    readonly ExperimentalThreadChatMessageAction[]
  >(() => {
    const openLessonFromSnippet = (snippet: string) => {
      const clean = snippet.replace(/\s+/g, " ").trim();
      const shortTitle =
        clean.length > 24 ? `${clean.slice(0, 24)}…` : clean;
      setLessonDraft({
        targetKind: "soul_append",
        title:
          locale === "zh" ? `消息沉淀：${shortTitle}` : `Rule: ${shortTitle}`,
        rationale:
          locale === "zh"
            ? `从「${agentRecord?.name ?? ""}」会话消息中一键提炼`
            : `Captured from ${agentRecord?.name ?? "assistant"} conversation`,
        content: snippet.trim().slice(0, 600),
      });
      setLessonOpen(true);
    };

    const actions: ExperimentalThreadChatMessageAction[] = [
      {
        id: "concierge-lesson-capture",
        title: t("messageActionLesson"),
        icon: "concierge-sparkles",
        experimental_placement: "inline",
        experimental_group: "concierge",
        experimental_order: 10,
        experimental_item: ({ message }) => {
          const text = message.text.trim();
          if (!text) return null;
          return {
            label: t("messageActionLesson"),
            icon: "concierge-sparkles",
            run: ({ confirm }) => {
              openLessonFromSnippet(text);
              confirm();
            },
          };
        },
        experimental_selectionItem: ({ selection }) => {
          const picked = (selection.markdown || selection.text).trim();
          if (!picked) return null;
          return {
            label: t("messageActionLesson"),
            icon: "concierge-sparkles",
            run: ({ confirm }) => {
              openLessonFromSnippet(picked);
              confirm();
            },
          };
        },
      },
    ];

    if (channels.length > 0) {
      actions.push({
        id: "concierge-forward-channel",
        title: t("messageActionForward"),
        icon: "concierge-share-2",
        experimental_placement: "menu",
        experimental_group: "concierge",
        experimental_order: 20,
        experimental_item: ({ message }) => {
          const text = message.text.trim();
          if (!text) return null;
          return {
            label: t("messageActionForward"),
            icon: "concierge-share-2",
            run: ({ confirm }) => {
              setForwardChannelId(channels[0]?.id ?? "");
              setForwardBody(text.slice(0, 1200));
              setForwardOpen(true);
              confirm();
            },
          };
        },
      });
    }

    return actions;
  }, [agentRecord?.name, channels, locale, t]);

  async function handleSend(overrideText?: string) {
    const raw = overrideText ?? draft;
    const text = raw.trim();
    if (!text || !agent || sendAction.busy || voiceActive) return;
    setSendError(null);
    if (overrideText === undefined) {
      clearDraft();
    }
    await sendAction.run(
      () =>
        rpc.call("sendChatMessage", {
          agentId: agent.id,
          text,
        }),
      {
        fallbackMessage: "Failed to send message",
        onSuccess: (res) => {
          if (res.dispatchNote) {
            setSendError(res.dispatchNote);
          }
          refresh();
        },
        onError: (_err, message) => {
          if (overrideText === undefined) {
            setDraft(text);
          }
          setSendError(message);
        },
      },
    );
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void handleSend();
    }
  }

  async function switchMode(mode: string) {
    if (!agent || (mode !== "im" && mode !== "native")) return;
    const targetAgent = agent;
    await quickAction.run(
      () =>
        rpc.call("switchChatMode", {
          agentId: targetAgent.id,
          mode: mode as ChatViewMode,
        }),
      {
        fallbackMessage: "Failed to switch chat mode",
        onSuccess: refresh,
      },
    );
  }

  async function handleRenameSubmit() {
    if (!agent || !renameValue.trim()) return;
    const targetAgent = agent;
    await renameAction.run(
      () =>
        rpc.call("updateAgent", {
          agentId: targetAgent.id,
          name: renameValue.trim(),
        }),
      {
        fallbackMessage: "Failed to rename assistant",
        onSuccess: () => {
          setRenameOpen(false);
          refresh();
        },
      },
    );
  }

  async function handleStartWorker() {
    if (!agent || !workerTitle.trim() || !workerPrompt.trim()) return;
    const targetAgent = agent;
    setSendError(null);
    await workerAction.run(
      () =>
        rpc.call("startWorkerTask", {
          agentId: targetAgent.id,
          title: workerTitle.trim(),
          prompt: workerPrompt.trim(),
          kind: workerKind,
          providerId: workerSelection.providerId,
          model: workerSelection.model,
          reasoning: workerSelection.reasoning,
        }),
      {
        fallbackMessage: "Failed to start background worker",
        onSuccess: () => {
          setWorkerTitle("");
          setWorkerPrompt("");
          setWorkerSelection({ providerId: null, model: null, reasoning: null });
          setDelegateOpen(false);
          refresh();
        },
        onError: (_err, message) => {
          setSendError(message);
        },
      },
    );
  }

  async function handleRollContext() {
    if (!agent) return;
    const targetAgent = agent;
    setSendError(null);
    await quickAction.run(
      () => rpc.call("rollAgentContext", { agentId: targetAgent.id }),
      {
        fallbackMessage: "Failed to roll context",
        onSuccess: refresh,
        onError: (_err, message) => {
          setSendError(message);
        },
      },
    );
  }

  function handleInlineHumanTaskDone(taskId: string, revision: number) {
    return resolveHumanTask(taskId, revision, "done");
  }

  function renderEntryCard(entry: ChatEntryDto, detail: AgentDetailDto) {
    const now = new Date();
    const timeLabel = formatShortMessageTime(entry.createdAt, now);

    if (entry.kind === "user") {
      if (entry.body.startsWith("[Concierge worker finished:")) {
        return null;
      }
      if (
        entry.body.startsWith("[Concierge ") ||
        entry.body.startsWith("[Delegated Briefing:")
      ) {
        return (
          <div key={entry.id} className="flex justify-center">
            <div className="max-w-2xl rounded-xl border border-border bg-muted/40 px-3.5 py-1.5 text-center text-xs leading-relaxed text-muted-foreground">
              {entry.body}
            </div>
          </div>
        );
      }
      return (
        <div key={entry.id} className="flex justify-end">
          <div className="max-w-[92%] rounded-2xl bg-foreground px-3.5 py-2.5 text-sm leading-relaxed text-background shadow-xs sm:max-w-[82%] sm:px-4">
            <p className="whitespace-pre-wrap break-words">{entry.body}</p>
            <div className="mt-1 text-right text-[10px] opacity-60">
              <MessageTime timestamp={entry.createdAt} label={timeLabel} />
            </div>
          </div>
        </div>
      );
    }

    if (entry.kind === "system_notice") {
      return (
        <div key={entry.id} className="flex justify-center">
          <div className="max-w-2xl rounded-xl border border-border bg-muted/40 px-3.5 py-1.5 text-center text-xs leading-relaxed text-muted-foreground">
            {entry.body}
          </div>
        </div>
      );
    }

    if (entry.kind === "worker_result") {
      const payload = parseJsonPayload<{
        taskId?: string;
        title?: string;
        kind?: string;
        status?: "queued" | "running" | "waiting" | "done" | "failed" | "stopped";
        providerId?: string | null;
        model?: string | null;
      }>(entry.payloadJson);
      const statusMeta = workerStatusMeta(payload?.status ?? "done");
      return (
        <div key={entry.id} className="flex justify-start">
          <Card className="w-full max-w-[96%] border-border/80 shadow-xs sm:max-w-[90%]">
            <CardContent className="space-y-2 px-3.5 py-3 sm:px-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <Badge className={statusMeta.badgeClass}>
                    {t(statusMeta.labelKey)}
                  </Badge>
                  {payload?.kind === "routine" ? (
                    <Badge variant="outline" className="text-[10px]">
                      ⏰ {t("routineBadgeRun")}
                    </Badge>
                  ) : null}
                  <span className="truncate text-xs font-semibold">
                    {payload?.title ?? entry.senderLabel}
                  </span>
                  {payload?.providerId ? (
                    <Pill variant="outline" size="sm">
                      <span className="inline-flex min-w-0 items-center gap-1">
                        <ConciergeProviderIcon
                          providerId={payload.providerId}
                          className="size-3 shrink-0"
                        />
                        <span className="truncate">
                          {formatConciseModelName(
                            providers,
                            payload.providerId,
                            payload.model,
                            payload.providerId,
                          )}
                        </span>
                      </span>
                    </Pill>
                  ) : null}
                </div>
                <MessageTime
                  timestamp={entry.createdAt}
                  label={timeLabel}
                  className="text-[10px] text-muted-foreground/70"
                />
              </div>
              <Markdown content={entry.body} className="text-sm" />
              {entry.linkedThreadId ? (
                (() => {
                  const linkedTid = entry.linkedThreadId;
                  return (
                    <div className="flex justify-end pt-1">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-8 gap-1.5 text-xs"
                        onClick={() =>
                          setInspectThread({
                            threadId: linkedTid,
                            title: payload?.title ?? entry.senderLabel,
                          })
                        }
                      >
                        <Icon name="PanelRight" className="size-3.5" />
                        {t("inspectThread")}
                      </Button>
                    </div>
                  );
                })()
              ) : null}
            </CardContent>
          </Card>
        </div>
      );
    }

    if (entry.kind === "approval_card") {
      const payload = parseJsonPayload<{ approvalId?: string }>(entry.payloadJson);
      const apr = detail.approvals.find((a) => a.id === payload?.approvalId);
      const statusMeta = approvalStatusMeta(apr?.status ?? "pending");
      return (
        <div key={entry.id} className="flex justify-start">
          <Card className="w-full max-w-[96%] border-border/80 shadow-xs sm:max-w-[90%]">
            <CardContent className="space-y-2 px-3.5 py-3 sm:px-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Badge className={statusMeta.badgeClass}>
                    {apr
                      ? `${apr.autonomyLevel} · ${t(statusMeta.labelKey)}`
                      : t("metricApprovals")}
                  </Badge>
                  <span className="text-xs font-semibold">
                    {apr?.title ?? entry.body}
                  </span>
                </div>
                <MessageTime
                  timestamp={entry.createdAt}
                  label={timeLabel}
                  className="text-[10px] text-muted-foreground/70"
                />
              </div>
              {apr ? (
                <>
                  <p className="text-xs text-foreground">{apr.actionSummary}</p>
                  <p className="text-xs text-muted-foreground">
                    {apr.riskSummary}
                  </p>
                  {apr.status === "pending" ? (
                    <div className="grid grid-cols-2 gap-2 pt-1 sm:flex sm:justify-end">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-8 text-xs"
                        disabled={actionBusyId === apr.id}
                        onClick={() =>
                          void handleInlineApproval(
                            apr.id,
                            apr.revision,
                            "denied",
                          )
                        }
                      >
                        {t("deny")}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        className="h-8 text-xs"
                        disabled={actionBusyId === apr.id}
                        onClick={() =>
                          void handleInlineApproval(
                            apr.id,
                            apr.revision,
                            "approved",
                          )
                        }
                      >
                        {t("approve")}
                      </Button>
                    </div>
                  ) : null}
                </>
              ) : (
                <p className="text-xs text-muted-foreground">{entry.body}</p>
              )}
            </CardContent>
          </Card>
        </div>
      );
    }

    if (entry.kind === "human_task_card") {
      const payload = parseJsonPayload<{ taskId?: string }>(entry.payloadJson);
      const task = detail.humanTasks.find((h) => h.id === payload?.taskId);
      return (
        <div key={entry.id} className="flex justify-start">
          <Card className="w-full max-w-[96%] border-border/80 shadow-xs sm:max-w-[90%]">
            <CardContent className="space-y-2 px-3.5 py-3 sm:px-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="outline">
                    {task?.kind ?? t("metricHumanTasks")}
                  </Badge>
                  {task?.blocking ? (
                    <Badge className="concierge-badge-danger">
                      {t("blockingBadge")}
                    </Badge>
                  ) : null}
                  <span className="text-xs font-semibold">
                    {task?.title ?? entry.body}
                  </span>
                </div>
                <MessageTime
                  timestamp={entry.createdAt}
                  label={timeLabel}
                  className="text-[10px] text-muted-foreground/70"
                />
              </div>
              {task?.stepsMarkdown ? (
                <Markdown
                  content={task.stepsMarkdown}
                  className="text-xs text-muted-foreground"
                />
              ) : null}
              {task?.actionUrl ? (
                <UrlLink
                  href={task.actionUrl}
                  className="inline-flex items-center gap-1 text-xs font-medium text-primary underline underline-offset-2"
                >
                  <Icon name="ExternalLink" className="size-3" />
                  {t("actionOpenUrl")}
                </UrlLink>
              ) : null}
              <div className="flex flex-wrap justify-end gap-2 pt-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-8 text-xs"
                  onClick={() => nav.toInbox("needs_you")}
                >
                  {t("openToday")}
                </Button>
                {task && task.status !== "done" ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-8 text-xs"
                    disabled={actionBusyId === task.id}
                    onClick={() =>
                      void handleInlineHumanTaskDone(task.id, task.revision)
                    }
                  >
                    {t("markDone")}
                  </Button>
                ) : null}
              </div>
            </CardContent>
          </Card>
        </div>
      );
    }

    if (entry.kind === "exchange_stack") {
      const payload = parseJsonPayload<{ exchangeId?: string }>(entry.payloadJson);
      const ex = detail.exchanges.find((item) => item.id === payload?.exchangeId);
      return (
        <div key={entry.id} className="flex justify-start">
          <Collapsible className="w-full max-w-[96%] rounded-xl border border-border/80 bg-card shadow-xs sm:max-w-[90%]">
            <CollapsibleTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                className="flex h-auto w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left font-normal"
              >
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <Badge className={exchangeStatusBadgeClass(ex?.status ?? "open")}>
                    {ex?.status ?? "open"}
                  </Badge>
                  <span className="truncate text-xs font-medium">
                    {ex
                      ? `${ex.fromAgentName} → ${ex.toAgentName}`
                      : entry.senderLabel}
                  </span>
                  {ex ? (
                    <Pill variant="outline" size="sm">
                      {t("exchangeDepth")} {ex.depth}
                    </Pill>
                  ) : null}
                  {ex?.tainted ? (
                    <Badge className="concierge-badge-warning text-[10px]">
                      {t("exchangeTainted")}
                    </Badge>
                  ) : null}
                </div>
                <Icon name="ChevronDown" className="size-3.5 shrink-0 opacity-60" />
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent className="space-y-2 border-t border-border/60 px-3.5 py-2.5 text-xs">
              <p className="text-muted-foreground">{ex?.question ?? entry.body}</p>
              {ex?.answer ? (
                <div className="rounded-md bg-muted/40 p-2 text-foreground">
                  <Markdown content={ex.answer} className="text-xs" />
                </div>
              ) : null}
            </CollapsibleContent>
          </Collapsible>
        </div>
      );
    }

    if (entry.kind === "briefing_card") {
      const payload = parseJsonPayload<{ draftReply?: string | null }>(
        entry.payloadJson,
      );
      return (
        <div key={entry.id} className="flex justify-start">
          <Card className="w-full max-w-[96%] border-border/80 shadow-xs sm:max-w-[90%]">
            <CardContent className="space-y-2 px-3.5 py-3 sm:px-4">
              <div className="flex items-center justify-between gap-2">
                <Badge className="concierge-badge-info">{entry.senderLabel}</Badge>
                <MessageTime
                  timestamp={entry.createdAt}
                  label={timeLabel}
                  className="text-[10px] text-muted-foreground/70"
                />
              </div>
              <Markdown content={entry.body} className="text-sm" />
              {payload?.draftReply ? (
                <div className="flex justify-end">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-8 gap-1.5 text-xs"
                    onClick={() =>
                      void handleCopyText(entry.id, payload.draftReply ?? "")
                    }
                  >
                    <Icon
                      name={isCopied(entry.id) ? "Check" : "Copy"}
                      className="size-3.5"
                    />
                    {t("copyDraft")}
                  </Button>
                </div>
              ) : null}
            </CardContent>
          </Card>
        </div>
      );
    }

    return (
      <div key={entry.id} className="flex justify-start">
        <Card className="max-w-[94%] border-border/80 shadow-xs sm:max-w-[88%]">
          <CardContent className="space-y-1.5 px-3.5 py-3 sm:px-4">
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs font-medium text-muted-foreground">
                {entry.senderLabel}
              </span>
              <MessageTime
                timestamp={entry.createdAt}
                label={timeLabel}
                className="text-[10px] text-muted-foreground/70"
              />
            </div>
            <Markdown content={entry.body} className="text-sm" />
          </CardContent>
        </Card>
      </div>
    );
  }

  if (loading && !data) {
    return (
      <DelayedLoading>
        <div className="mx-auto max-w-3xl space-y-4 px-4 py-6 sm:px-6 sm:py-8">
          <Skeleton className="h-10 w-64" />
          <Skeleton className="h-44 w-full" />
        </div>
      </DelayedLoading>
    );
  }

  if (!agent || !data) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <EmptyState message="Assistant not found." />
      </div>
    );
  }

  const mode = agent.preferredChatMode;
  const frontDeskProviderId =
    agent.frontDeskProvider ?? workspace?.settings.defaultFrontDeskProvider ?? null;
  const frontDeskModelName =
    agent.frontDeskModel ?? workspace?.settings.defaultFrontDeskModel ?? null;
  const conciseHeroModel = frontDeskProviderId
    ? formatConciseModelName(
        providers,
        frontDeskProviderId,
        frontDeskModelName,
        frontDeskProviderId,
      )
    : null;
  const composerPlaceholderText =
    isCompact || isNarrowPane
      ? locale === "zh"
        ? "给助理发消息…"
        : "Message assistant…"
      : t("composerPlaceholder");
  const isUltraNarrowHeader = paneWidth > 0 && paneWidth < 380;

  const starterPrompts = [
    t("starterBrief"),
    t("starterPlan"),
    t("starterSources"),
  ];

  function renderColdStartHero() {
    if (!agent) return null;
    return (
      <div className="mx-auto flex w-full max-w-2xl flex-col items-center space-y-5 px-4 py-8 text-center sm:px-6 sm:py-12">
        <AgentLiveAvatar agent={agent} size="lg" live showStatusBadge={false} />
        <div className="w-full space-y-2">
          <div className="flex flex-wrap items-center justify-center gap-2">
            <h2 className="text-lg font-semibold tracking-tight sm:text-xl">
              {agent.name}
            </h2>
            <Pill variant="outline">{agent.autonomyLevel}</Pill>
            {frontDeskProviderId && conciseHeroModel ? (
              <Pill variant="secondary" className="max-w-full">
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <ConciergeProviderIcon
                    providerId={frontDeskProviderId}
                    className="size-3.5 shrink-0"
                  />
                  <span className="truncate">{conciseHeroModel}</span>
                </span>
              </Pill>
            ) : null}
          </div>
          <p className="mx-auto max-w-md text-xs leading-relaxed text-muted-foreground">
            {mode === "native"
              ? t("coldStartSubtitle")
              : locale === "zh"
                ? "对话流已准备就绪。输入任务或点击下方快捷开场，按卡片形式接收结构化进度与汇报。"
                : "Conversation feed ready. Send a task or pick a quick starter below."}
          </p>
        </div>

        <div className="flex w-full max-w-xl flex-wrap justify-center gap-2">
          {starterPrompts.map((promptText) => (
            <Button
              key={promptText}
              type="button"
              variant="outline"
              size="sm"
              disabled={sendAction.busy || voiceActive}
              className="h-auto min-h-9 max-w-full whitespace-normal px-3.5 py-2 text-left text-xs font-normal leading-snug"
              onClick={() => void handleSend(promptText)}
            >
              {promptText}
            </Button>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div ref={containerRef} className="flex h-full min-h-0 flex-col">
      {isCompact || isNarrowPane ? (
        <header className="concierge-control-surface flex h-13 shrink-0 items-center justify-between gap-1.5 border-b border-border px-2">
          <div className="flex min-w-0 flex-1 items-center gap-1">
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
            <Button
              type="button"
              variant="ghost"
              className="h-10 min-w-0 justify-start gap-1.5 overflow-hidden px-1 text-left font-normal"
              aria-label={t("openDrawer")}
              onClick={() => openInspector("soul")}
            >
              <AgentLiveAvatar
                agent={agent}
                size="sm"
                live
                showStatusBadge={false}
              />
              {isCompact ? (
                <AgentHeaderStatus agent={agent} compact />
              ) : (
                <span className="truncate text-sm font-semibold">
                  {agent.name}
                </span>
              )}
            </Button>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <AgentRuntimeCapsule
              agent={agent}
              hosts={hosts}
              providers={providers}
              settings={workspace?.settings}
              onUpdated={refresh}
              onOpenFullConfig={() => openInspector("config")}
              compact
              wideCompact={isCompact && !isUltraNarrowHeader}
              ultraCompact={isUltraNarrowHeader}
            />
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="relative size-9 shrink-0"
              aria-label={t("inspectorToggle")}
              onClick={toggleInspector}
            >
              <Icon name="Columns2" className="size-4" />
              {attentionCount > 0 ? (
                <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-500 px-1 text-[10px] font-semibold leading-none text-white">
                  {attentionCount}
                </span>
              ) : null}
            </Button>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-9 shrink-0"
                  aria-label={
                    locale === "zh" ? "助理更多操作" : "Assistant actions"
                  }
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
                  onSelect={() =>
                    void switchMode(mode === "native" ? "im" : "native")
                  }
                >
                  <Icon
                    name={mode === "native" ? "concierge-messages-square" : "Terminal"}
                    className="mr-2 size-4"
                  />
                  {mode === "native"
                    ? `${t("modeIm")}`
                    : `${t("modeNative")}`}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => openInspector("soul")}>
                  <Icon name="PanelRight" className="mr-2 size-4" />
                  {t("openDrawer")}
                </DropdownMenuItem>
                {agents.length > 1 || channels.length > 0 ? (
                  <DropdownMenuItem onSelect={() => setSwitcherOpen(true)}>
                    <Icon name="concierge-users" className="mr-2 size-4" />
                    {t("switchAssistant")}
                  </DropdownMenuItem>
                ) : null}
                <DropdownMenuItem onSelect={() => setDelegateOpen(true)}>
                  <Icon name="GitBranch" className="mr-2 size-4" />
                  {t("delegateWorker")}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setLessonOpen(true)}>
                  <Icon name="concierge-book-open" className="mr-2 size-4" />
                  {t("lessonCreateBtn")}
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() => {
                    setRenameValue(agent.name);
                    setRenameOpen(true);
                  }}
                >
                  <Icon name="Edit" className="mr-2 size-4" />
                  {t("rename")}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => void handleRollContext()}>
                  <Icon name="RotateCcw" className="mr-2 size-4" />
                  {t("rollContext")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </header>
      ) : (
        <header className="concierge-control-surface flex h-14 shrink-0 items-center justify-between gap-3 border-b border-border px-4">
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <AgentLiveAvatar
              agent={agent}
              size="sm"
              live
              showStatusBadge={false}
            />
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-2">
                <h1 className="truncate text-sm font-semibold">{agent.name}</h1>
                <Pill variant="outline" size="sm" className="shrink-0">
                  {agent.autonomyLevel}
                </Pill>
                <AgentHeaderStatus agent={agent} />
              </div>
              <p className="truncate text-xs text-muted-foreground">
                {agent.roleTitle}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <AgentRuntimeCapsule
              agent={agent}
              hosts={hosts}
              providers={providers}
              settings={workspace?.settings}
              onUpdated={refresh}
              onOpenFullConfig={() => openInspector("config")}
            />

            <Button
              type="button"
              variant={
                canDockLiveDesk && inspectorDockedOpen ? "secondary" : "outline"
              }
              size="sm"
              className={
                canDockLiveDesk && inspectorDockedOpen
                  ? "h-8 gap-1.5 border-primary/55 bg-primary/15 text-xs font-medium text-foreground hover:bg-primary/20"
                  : "h-8 gap-1.5 text-xs text-muted-foreground"
              }
              onClick={toggleInspector}
            >
              <Icon
                name="Columns2"
                className={`size-3.5 ${
                  canDockLiveDesk && inspectorDockedOpen ? "text-primary" : ""
                }`}
              />
              <span>{t("inspectorToggle")}</span>
              {pendingApprovals.length + openHumanTasks.length > 0 ? (
                <Badge className="concierge-badge-warning h-4 min-w-4 px-1 text-[10px]">
                  {pendingApprovals.length + openHumanTasks.length}
                </Badge>
              ) : activeWorkers.length > 0 ? (
                <Badge className="concierge-badge-info h-4 min-w-4 px-1 text-[10px]">
                  {activeWorkers.length}
                </Badge>
              ) : null}
            </Button>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  className="size-8"
                  aria-label={
                    locale === "zh" ? "助理更多操作" : "Assistant actions"
                  }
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
                  onSelect={() =>
                    void switchMode(mode === "native" ? "im" : "native")
                  }
                >
                  <Icon
                    name={mode === "native" ? "concierge-messages-square" : "Terminal"}
                    className="mr-2 size-3.5"
                  />
                  {mode === "native"
                    ? `${locale === "zh" ? "切至" : "Switch to "}${t("modeIm")}`
                    : `${locale === "zh" ? "切至" : "Switch to "}${t("modeNative")}`}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => openInspector("soul")}>
                  <Icon name="PanelRight" className="mr-2 size-3.5" />
                  {t("openDrawer")}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setDelegateOpen(true)}>
                  <Icon name="GitBranch" className="mr-2 size-3.5" />
                  {t("delegateWorker")}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setLessonOpen(true)}>
                  <Icon name="concierge-book-open" className="mr-2 size-3.5" />
                  {t("lessonCreateBtn")}
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() => {
                    setRenameValue(agent.name);
                    setRenameOpen(true);
                  }}
                >
                  <Icon name="Edit" className="mr-2 size-3.5" />
                  {t("rename")}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => void handleRollContext()}>
                  <Icon name="RotateCcw" className="mr-2 size-3.5" />
                  {t("rollContext")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </header>
      )}

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          {agent.hostId && agent.hostOnline === false ? (
            <Alert className="mx-3 mt-2 shrink-0 border-amber-500/50 bg-amber-500/10 py-2 sm:mx-5">
              <Icon
                name="concierge-wifi-off"
                className="size-4 text-amber-600 dark:text-amber-400"
              />
              <AlertTitle className="text-xs font-semibold">
                {t("machineOfflineBanner")}
              </AlertTitle>
              <AlertDescription className="mt-1 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-muted-foreground">
                  {agent.hostName ?? agent.hostId}
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 text-xs"
                  disabled={fallbackHostBusy}
                  onClick={() =>
                    void switchHost(null, {
                      carrySummary: true,
                      fallbackMessage: "Failed to switch to online machine",
                    })
                  }
                >
                  {fallbackHostBusy ? t("saving") : t("machineTempFallback")}
                </Button>
              </AlertDescription>
            </Alert>
          ) : null}

          {/* Compact Attention Strip: suppressed on wide desktop when unified Inspector is docked */}
          {pendingApprovals.length + openHumanTasks.length > 0 &&
          !(canDockLiveDesk && inspectorDockedOpen) ? (
            <Button
              type="button"
              variant="ghost"
              className="flex h-9 w-full shrink-0 items-center justify-between gap-2 rounded-none border-b border-amber-500/30 bg-amber-500/10 px-3 text-left text-xs font-medium hover:bg-amber-500/15"
              onClick={() => openInspector("activity")}
            >
              <div className="flex min-w-0 items-center gap-2">
                <Icon
                  name="concierge-bell"
                  className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400"
                />
                <span className="truncate">
                  {[
                    pendingApprovals.length > 0
                      ? `${pendingApprovals.length} ${t("metricApprovals")}`
                      : null,
                    openHumanTasks.length > 0
                      ? `${openHumanTasks.length} ${t("metricHumanTasks")}`
                      : null,
                    activeWorkers.length > 0
                      ? `${activeWorkers.length} ${t("tabWorkers")}`
                      : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </div>
              <Icon name="ChevronRight" className="size-3.5 shrink-0 opacity-70" />
            </Button>
          ) : null}

      {mode === "native" ? (
        agent.rootThreadId ? (
          <div className="min-h-0 flex-1 overflow-hidden">
            <ThreadChat
              threadId={agent.rootThreadId}
              variant="full"
              layout="contained"
              permissionPolicy="inherit"
              experimental_messageActions={threadMessageActions}
            />
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col">
            <ScrollArea className="min-h-0 flex-1">
              {renderColdStartHero()}
            </ScrollArea>

            <div className="concierge-control-surface concierge-pb-safe shrink-0 border-t border-border bg-background/95 px-3 pt-2.5 sm:px-5 sm:py-3">
              <div className="mx-auto max-w-3xl space-y-1.5">
                {sendError ? (
                  <p className="text-xs text-destructive-text" role="alert">
                    {sendError}
                  </p>
                ) : null}
                {voiceActive ? (
                  <p className="text-xs text-muted-foreground" role="status">
                    {t("voiceRecordingHint")}
                  </p>
                ) : null}
                <div className="flex items-end gap-2">
                  <div className="min-w-0 flex-1">
                    <VoiceInputTextarea
                      rows={2}
                      value={draft}
                      placeholder={composerPlaceholderText}
                      onValueChange={setDraft}
                      onVoiceInputActiveChange={setVoiceActive}
                      onKeyDown={handleKeyDown}
                      className={VOICE_TEXTAREA_CLASS}
                    />
                  </div>
                  <Button
                    type="button"
                    disabled={sendAction.busy || voiceActive || !draft.trim()}
                    onClick={() => void handleSend()}
                    className="h-[52px] shrink-0 px-3.5 sm:px-4"
                  >
                    <Icon name="concierge-send" className="size-4" />
                    <span className="hidden sm:inline">
                      {sendAction.busy ? t("sending") : t("send")}
                    </span>
                  </Button>
                </div>
              </div>
            </div>
          </div>
        )
      ) : (
        <>
          <ScrollArea className="min-h-0 flex-1">
            {data.chatEntries.length === 0 ? (
              renderColdStartHero()
            ) : (
              <div className="mx-auto max-w-3xl space-y-4 px-3 py-4 sm:px-5 sm:py-6">
                {data.chatEntries.map((entry) => renderEntryCard(entry, data))}
                <div ref={endRef} />
              </div>
            )}
          </ScrollArea>

          <div className="concierge-control-surface concierge-pb-safe shrink-0 border-t border-border bg-background/95 px-3 pt-2.5 sm:px-5 sm:py-3">
            <div className="mx-auto max-w-3xl space-y-1.5">
              {sendError ? (
                <p className="text-xs text-destructive-text" role="alert">
                  {sendError}
                </p>
              ) : null}
              {voiceActive ? (
                <p className="text-xs text-muted-foreground" role="status">
                  {t("voiceRecordingHint")}
                </p>
              ) : null}
              <div className="flex items-end gap-2">
                <div className="min-w-0 flex-1">
                  <VoiceInputTextarea
                    rows={2}
                    value={draft}
                    placeholder={composerPlaceholderText}
                    onValueChange={setDraft}
                    onVoiceInputActiveChange={setVoiceActive}
                    onKeyDown={handleKeyDown}
                    className={VOICE_TEXTAREA_CLASS}
                  />
                </div>
                <Button
                  type="button"
                  disabled={sendAction.busy || voiceActive || !draft.trim()}
                  onClick={() => void handleSend()}
                  className="h-[52px] shrink-0 px-3.5 sm:px-4"
                >
                  <Icon name="concierge-send" className="size-4" />
                  <span className="hidden sm:inline">
                    {sendAction.busy ? t("sending") : t("send")}
                  </span>
                </Button>
              </div>
            </div>
          </div>
        </>
      )}
        </div>

        {canDockLiveDesk && inspectorDockedOpen ? (
          <AgentInspectorPane
            detail={data}
            activeTab={inspectorTab}
            onTabChange={setInspectorTab}
            onClose={() => setInspectorDockedOpen(false)}
            onRefresh={refresh}
            onDeleted={onAgentDeleted}
            onInspectThread={setInspectThread}
            onOpenDelegate={() => setDelegateOpen(true)}
          />
        ) : null}
      </div>

      <ResponsiveInspector
        open={inspectorSheetOpen}
        onOpenChange={setInspectorSheetOpen}
        size="md"
        title={agent.name}
        description={agent.roleTitle}
      >
        <AgentInspectorPane
          detail={data}
          activeTab={inspectorTab}
          onTabChange={setInspectorTab}
          embedded
          onRefresh={refresh}
          onDeleted={() => {
            setInspectorSheetOpen(false);
            onAgentDeleted();
          }}
          onInspectThread={(target) => {
            setInspectorSheetOpen(false);
            setInspectThread(target);
          }}
          onOpenDelegate={() => {
            setInspectorSheetOpen(false);
            setDelegateOpen(true);
          }}
        />
      </ResponsiveInspector>

      <CreateLessonDialog
        open={lessonOpen}
        onOpenChange={(o) => {
          setLessonOpen(o);
          if (!o) setLessonDraft(null);
        }}
        agentId={agent.id}
        agentName={agent.name}
        onCreated={refresh}
        initialTargetKind={lessonDraft?.targetKind}
        initialTitle={lessonDraft?.title}
        initialRationale={lessonDraft?.rationale}
        initialContent={lessonDraft?.content}
      />

      <Dialog open={forwardOpen} onOpenChange={setForwardOpen}>
        <DialogContent
          data-bb-plugin="concierge"
          className={`${Z_DIALOG} concierge-control-surface max-w-lg`}
        >
          <DialogHeader>
            <DialogTitle>{t("messageActionForward")}</DialogTitle>
            <DialogDescription>
              {locale === "zh"
                ? "将当前消息要点转发至团队 #频道，触发群内协作。"
                : "Forward this message to a team #channel."}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="space-y-1.5">
              <Label># {t("channelsHeading")}</Label>
              <Select
                value={forwardChannelId}
                onValueChange={setForwardChannelId}
              >
                <SelectTrigger data-bb-plugin="concierge">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent data-bb-plugin="concierge">
                  {channels.map((ch) => (
                    <SelectItem key={ch.id} value={ch.id}>
                      #{ch.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>{locale === "zh" ? "转发内容" : "Message"}</Label>
              <Textarea
                rows={4}
                value={forwardBody}
                onChange={(e) => setForwardBody(e.target.value)}
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setForwardOpen(false)}
            >
              {t("cancel")}
            </Button>
            <Button
              type="button"
              disabled={
                forwardAction.busy || !forwardChannelId || !forwardBody.trim()
              }
              onClick={() => {
                if (!forwardChannelId || !forwardBody.trim()) {
                  return;
                }
                void forwardAction.run(
                  () =>
                    rpc.call("forwardMessageToChannel", {
                      channelId: forwardChannelId,
                      fromAgentId: agent.id,
                      quoteText: forwardBody.trim(),
                    }),
                  {
                    fallbackMessage: "Failed to forward message to channel",
                    onSuccess: () => {
                      setForwardOpen(false);
                      refresh();
                    },
                  },
                );
              }}
            >
              {forwardAction.busy ? t("saving") : t("send")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <QuickSwitchDrawer
        open={switcherOpen}
        onOpenChange={setSwitcherOpen}
        agents={agents}
        channels={channels}
        activeAgentId={agent.id}
        onSelectAgent={(nextId) => {
          if (onSelectAgent) {
            onSelectAgent(nextId);
          } else {
            nav.toAgent(nextId);
          }
        }}
        onSelectChannel={(nextCid) => {
          if (onSelectChannel) {
            onSelectChannel(nextCid);
          } else {
            nav.toChannel(nextCid);
          }
        }}
        onCreateAgent={() => {
          setSwitcherOpen(false);
          if (onOpenNewAgent) {
            onOpenNewAgent();
          } else {
            nav.toChats();
          }
        }}
        onCreateChannel={() => {
          setSwitcherOpen(false);
          onOpenNewChannel?.();
        }}
      />

      <Dialog open={delegateOpen} onOpenChange={setDelegateOpen}>
        <DialogContent
          data-bb-plugin="concierge"
          className={`${Z_DIALOG} concierge-control-surface max-w-lg`}
        >
          <DialogHeader>
            <DialogTitle>{t("delegateWorker")}</DialogTitle>
            <DialogDescription>
              {locale === "zh"
                ? "在后台创建隐藏 Worker 线程，自由选择任意 BB Provider / 模型。"
                : "Spawn a hidden background worker using any BB provider and model."}
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-[62dvh] space-y-3 overflow-y-auto py-2 pr-1">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>{t("delegateWorkerTitle")}</Label>
                <Input
                  value={workerTitle}
                  placeholder={
                    locale === "zh"
                      ? "例如：梳理周报要点"
                      : "e.g. Synthesize briefing"
                  }
                  onChange={(e) => setWorkerTitle(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label>{t("delegateWorkerKind")}</Label>
                <Select
                  value={workerKind}
                  onValueChange={(v) => setWorkerKind(v as WorkerKindOption)}
                >
                  <SelectTrigger data-bb-plugin="concierge">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent data-bb-plugin="concierge">
                    <SelectItem value="general">General</SelectItem>
                    <SelectItem value="code">Code</SelectItem>
                    <SelectItem value="research">Research</SelectItem>
                    <SelectItem value="writing">Writing</SelectItem>
                    <SelectItem value="judge">Review / Judge</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label>{t("workerModelLabel")}</Label>
              <ConciergeModelSelector
                value={workerSelection}
                hostId={agent.hostId ?? null}
                providers={providers}
                costGuardedProviders={workspace?.settings.costGuardedProviders}
                autoLabel={t("modelModeAuto")}
                onChange={setWorkerSelection}
                align="start"
              />
            </div>

            <div className="space-y-1.5">
              <Label>{t("delegateWorkerPrompt")}</Label>
              <Textarea
                rows={4}
                value={workerPrompt}
                onChange={(e) => setWorkerPrompt(e.target.value)}
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setDelegateOpen(false)}
            >
              {t("cancel")}
            </Button>
            <Button
              type="button"
              disabled={
                workerAction.busy || !workerTitle.trim() || !workerPrompt.trim()
              }
              onClick={() => void handleStartWorker()}
            >
              {t("create")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <RenameDialog
        open={renameOpen}
        onOpenChange={setRenameOpen}
        shellClassName="max-w-sm"
      >
        {(inputRef) => (
          <>
            <DialogHeader>
              <DialogTitle>{t("renameAgentTitle")}</DialogTitle>
            </DialogHeader>
            <div className="space-y-1.5 py-2">
              <Label>{t("renameFieldLabel")}</Label>
              <Input
                ref={inputRef}
                value={renameValue}
                maxLength={60}
                onChange={(e) => setRenameValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void handleRenameSubmit();
                  }
                }}
              />
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={renameAction.busy}
                onClick={() => setRenameOpen(false)}
              >
                {t("cancel")}
              </Button>
              <Button
                type="button"
                disabled={renameAction.busy || !renameValue.trim()}
                onClick={() => void handleRenameSubmit()}
              >
                {renameAction.busy ? t("saving") : t("save")}
              </Button>
            </DialogFooter>
          </>
        )}
      </RenameDialog>

      <ResponsiveInspector
        open={Boolean(inspectThread)}
        onOpenChange={(o) => {
          if (!o) setInspectThread(null);
        }}
        size="lg"
        title={inspectThread?.title ?? t("inspectThread")}
        description={
          locale === "zh"
            ? "后台隐藏 Worker 原生线程视图（不进入开发侧边栏）"
            : "Hidden background worker thread (isolated from developer sidebar)"
        }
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
