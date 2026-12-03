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
  experimental_copyToClipboard,
  experimental_showErrorToast,
  experimental_useThread,
  useBbNavigate,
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
import { useIsCompactViewport } from "@bb-ui/hooks/use-compact-viewport";
import { useMediaQuery } from "@bb-ui/hooks/use-media-query";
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
import { ToggleGroup, ToggleGroupItem } from "@bb-ui/toggle-group";
import {
  useConciergeAgentDetail,
  useConciergeHosts,
  useConciergeWorkspace,
  useProvidersCatalog,
} from "../../hooks/use-concierge-data.ts";
import type {
  AgentDetailDto,
  AgentSummaryDto,
  ChannelSummaryDto,
  ChatEntryDto,
  ChatViewMode,
} from "../../lib/schemas/concierge.ts";
import { usePersistedDraft } from "../../lib/ui/concierge-cache.ts";
import {
  CONCIERGE_PANEL_PATH,
  formatConciergeSubPath,
} from "../../lib/ui/subpath.ts";
import type { ConciergeRpcContract } from "../../server/contract.ts";
import { AgentDrawer } from "../drawer/agent-drawer.tsx";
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
} from "../ui/concierge-model-selector.tsx";
import { CreateLessonDialog } from "../ui/create-lesson-dialog.tsx";
import { useConciergeLocale } from "../ui/locale-context.tsx";
import { MobileAgentsDrawer } from "../ui/mobile-nav-bar.tsx";
import { Z_DIALOG, Z_MENU } from "../ui/overlay-layers.ts";
import { ResponsiveInspector } from "../ui/responsive-inspector.tsx";
import { LiveDeskPane } from "./live-desk-pane.tsx";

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
  const { hosts: fetchedHosts } = useConciergeHosts();
  const { providers } = useProvidersCatalog(data?.agent.hostId ?? null);
  const rpc = useRpc<ConciergeRpcContract>();
  const navigate = useBbNavigate();
  const isCompact = useIsCompactViewport();
  const isWideDesktop = useMediaQuery("(min-width: 1180px)");
  const { locale, t } = useConciergeLocale();

  const hosts = useMemo(
    () =>
      workspace?.hosts && workspace.hosts.length > 0
        ? workspace.hosts
        : fetchedHosts,
    [fetchedHosts, workspace?.hosts],
  );

  const [liveDeskOpen, setLiveDeskOpen] = useState<boolean>(() => {
    try {
      const saved = window.localStorage.getItem("concierge.liveDeskOpen");
      return saved === null ? true : saved === "true";
    } catch {
      return true;
    }
  });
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
  const [forwardBusy, setForwardBusy] = useState(false);
  const [fallbackHostBusy, setFallbackHostBusy] = useState(false);

  const [draft, setDraft, clearDraft] = usePersistedDraft(`agent:${agentId}`);
  const [sending, setSending] = useState(false);
  const [voiceActive, setVoiceActive] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [attentionOpen, setAttentionOpen] = useState(false);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [inspectThread, setInspectThread] = useState<{
    threadId: string;
    title: string;
  } | null>(null);

  const [renameOpen, setRenameOpen] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const [renameBusy, setRenameBusy] = useState(false);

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
  const [workerSubmitting, setWorkerSubmitting] = useState(false);
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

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

  const attentionCount =
    pendingApprovals.length + openHumanTasks.length + activeWorkers.length;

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
        icon: "Sparkles",
        experimental_placement: "inline",
        experimental_group: "concierge",
        experimental_order: 10,
        experimental_item: ({ message }) => {
          const text = message.text.trim();
          if (!text) return null;
          return {
            label: t("messageActionLesson"),
            icon: "Sparkles",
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
            icon: "Sparkles",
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
        icon: "Share2",
        experimental_placement: "menu",
        experimental_group: "concierge",
        experimental_order: 20,
        experimental_item: ({ message }) => {
          const text = message.text.trim();
          if (!text) return null;
          return {
            label: t("messageActionForward"),
            icon: "Share2",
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

  async function handleCopyText(id: string, value: string) {
    const ok = await experimental_copyToClipboard({ text: value });
    if (ok) {
      setCopiedId(id);
      window.setTimeout(() => {
        setCopiedId((prev) => (prev === id ? null : prev));
      }, 1500);
    }
  }

  async function handleSend(overrideText?: string) {
    const raw = overrideText ?? draft;
    const text = raw.trim();
    if (!text || !agent || sending || voiceActive) return;
    setSending(true);
    setSendError(null);
    if (overrideText === undefined) {
      clearDraft();
    }
    try {
      const res = await rpc.call("sendChatMessage", {
        agentId: agent.id,
        text,
      });
      if (res.dispatchNote) {
        setSendError(res.dispatchNote);
      }
      refresh();
    } catch (err) {
      if (overrideText === undefined) {
        setDraft(text);
      }
      const message = err instanceof Error ? err.message : String(err);
      setSendError(message);
      experimental_showErrorToast({
        error: err,
        fallbackMessage: "Failed to send message",
      });
    } finally {
      setSending(false);
    }
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void handleSend();
    }
  }

  async function switchMode(mode: string) {
    if (!agent || (mode !== "im" && mode !== "native")) return;
    try {
      await rpc.call("switchChatMode", {
        agentId: agent.id,
        mode: mode as ChatViewMode,
      });
      refresh();
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: "Failed to switch chat mode",
      });
    }
  }

  async function handleRenameSubmit() {
    if (!agent || !renameValue.trim() || renameBusy) return;
    setRenameBusy(true);
    try {
      await rpc.call("updateAgent", {
        agentId: agent.id,
        name: renameValue.trim(),
      });
      setRenameOpen(false);
      refresh();
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: "Failed to rename assistant",
      });
    } finally {
      setRenameBusy(false);
    }
  }

  async function handleStartWorker() {
    if (!agent || !workerTitle.trim() || !workerPrompt.trim()) return;
    setWorkerSubmitting(true);
    setSendError(null);
    try {
      await rpc.call("startWorkerTask", {
        agentId: agent.id,
        title: workerTitle.trim(),
        prompt: workerPrompt.trim(),
        kind: workerKind,
        providerId: workerSelection.providerId,
        model: workerSelection.model,
        reasoning: workerSelection.reasoning,
      });
      setWorkerTitle("");
      setWorkerPrompt("");
      setWorkerSelection({ providerId: null, model: null, reasoning: null });
      setDelegateOpen(false);
      refresh();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setSendError(message);
      experimental_showErrorToast({
        error: err,
        fallbackMessage: "Failed to start background worker",
      });
    } finally {
      setWorkerSubmitting(false);
    }
  }

  async function handleRollContext() {
    if (!agent) return;
    setSendError(null);
    try {
      await rpc.call("rollAgentContext", { agentId: agent.id });
      refresh();
    } catch (err) {
      setSendError(err instanceof Error ? err.message : String(err));
      experimental_showErrorToast({
        error: err,
        fallbackMessage: "Failed to roll context",
      });
    }
  }

  async function handleInlineApproval(
    approvalId: string,
    revision: number,
    choice: "approved" | "denied",
  ) {
    setActionBusyId(approvalId);
    try {
      await rpc.call("decideApproval", {
        approvalId,
        expectedRevision: revision,
        choice,
      });
      refresh();
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: "Failed to record decision",
      });
    } finally {
      setActionBusyId(null);
    }
  }

  async function handleInlineHumanTaskDone(taskId: string, revision: number) {
    setActionBusyId(taskId);
    try {
      await rpc.call("resolveHumanTask", {
        taskId,
        expectedRevision: revision,
        status: "done",
      });
      refresh();
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: "Failed to update task",
      });
    } finally {
      setActionBusyId(null);
    }
  }

  async function handleStopWorker(taskId: string) {
    setActionBusyId(taskId);
    try {
      await rpc.call("stopWorkerTask", { taskId });
      refresh();
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: "Failed to stop worker",
      });
    } finally {
      setActionBusyId(null);
    }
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
                    <Pill variant="outline" size="sm" className="gap-1">
                      <ConciergeProviderIcon
                        providerId={payload.providerId}
                        className="size-3 shrink-0"
                      />
                      <span>
                        {payload.providerId}
                        {payload.model ? `/${payload.model}` : ""}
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
                  onClick={() =>
                    navigate.toPluginPanel(CONCIERGE_PANEL_PATH, {
                      subPath: formatConciergeSubPath({ view: "today" }),
                    })
                  }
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
                      name={copiedId === entry.id ? "Check" : "Copy"}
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

  const starterPrompts = [
    t("starterBrief"),
    t("starterPlan"),
    t("starterSources"),
  ];

  return (
    <div className="flex h-full min-h-0 flex-col">
      {isCompact ? (
        <header className="flex h-13 shrink-0 items-center justify-between gap-1 border-b border-border px-1.5">
          <div className="flex min-w-0 flex-1 items-center gap-0.5">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-8 shrink-0"
              aria-label={t("backToToday")}
              onClick={() =>
                navigate.toPluginPanel(CONCIERGE_PANEL_PATH, {
                  subPath: formatConciergeSubPath({ view: "today" }),
                })
              }
            >
              <Icon name="ChevronLeft" className="size-4" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              className="h-10 min-w-0 flex-1 justify-start gap-1.5 overflow-hidden px-1 text-left font-normal"
              onClick={() => setDrawerOpen(true)}
            >
              <AgentLiveAvatar agent={agent} size="sm" live showStatusBadge={false} />
              <div className="min-w-0 flex-1 overflow-hidden">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate text-sm font-semibold">
                    {agent.name}
                  </span>
                  <Pill variant="outline" size="sm" className="hidden shrink-0 sm:inline-flex">
                    {agent.autonomyLevel}
                  </Pill>
                </div>
              </div>
            </Button>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <AgentRuntimeCapsule
              agent={agent}
              hosts={hosts}
              providers={providers}
              settings={workspace?.settings}
              onUpdated={refresh}
              compact
            />
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="size-8 shrink-0"
              aria-label={mode === "native" ? t("modeIm") : t("modeNative")}
              onClick={() =>
                void switchMode(mode === "native" ? "im" : "native")
              }
            >
              <Icon
                name={mode === "native" ? "MessagesSquare" : "Terminal"}
                className="size-3.5"
              />
            </Button>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-8 shrink-0"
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
                <DropdownMenuItem onSelect={() => setDrawerOpen(true)}>
                  <Icon name="PanelRight" className="mr-2 size-4" />
                  {t("openDrawer")}
                </DropdownMenuItem>
                {agents.length > 1 ? (
                  <DropdownMenuItem onSelect={() => setSwitcherOpen(true)}>
                    <Icon name="Users" className="mr-2 size-4" />
                    {t("switchAssistant")}
                  </DropdownMenuItem>
                ) : null}
                <DropdownMenuItem onSelect={() => setDelegateOpen(true)}>
                  <Icon name="GitBranch" className="mr-2 size-4" />
                  {t("delegateWorker")}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setLessonOpen(true)}>
                  <Icon name="BookOpen" className="mr-2 size-4" />
                  {t("lessonCreateBtn")}
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() => {
                    setRenameValue(agent.name);
                    setRenameOpen(true);
                  }}
                >
                  <Icon name="Pencil" className="mr-2 size-4" />
                  {t("rename")}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => void handleRollContext()}>
                  <Icon name="RefreshCw" className="mr-2 size-4" />
                  {t("rollContext")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </header>
      ) : (
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-3">
          <div className="flex min-w-0 items-center gap-3">
            <AgentLiveAvatar agent={agent} size="sm" live showStatusBadge={false} />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="truncate text-sm font-semibold">{agent.name}</h1>
                <Pill variant="outline" size="sm">
                  {agent.autonomyLevel}
                </Pill>
                <AgentHeaderStatus agent={agent} />
              </div>
              <p className="truncate text-xs text-muted-foreground">
                {agent.roleTitle}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <AgentRuntimeCapsule
              agent={agent}
              hosts={hosts}
              providers={providers}
              settings={workspace?.settings}
              onUpdated={refresh}
            />
            <ToggleGroup
              type="single"
              value={mode}
              onValueChange={(v) => void switchMode(v)}
              className="rounded-lg border border-border bg-muted/30 p-0.5"
            >
              <ToggleGroupItem value="native" className="h-7 px-2.5 text-xs">
                {t("modeNative")}
              </ToggleGroupItem>
              <ToggleGroupItem value="im" className="h-7 px-2.5 text-xs">
                {t("modeIm")}
              </ToggleGroupItem>
            </ToggleGroup>

            {isWideDesktop ? (
              <Button
                type="button"
                variant={liveDeskOpen ? "secondary" : "outline"}
                size="sm"
                className="h-8 gap-1.5 text-xs"
                onClick={() => {
                  setLiveDeskOpen((prev) => {
                    const next = !prev;
                    try {
                      window.localStorage.setItem(
                        "concierge.liveDeskOpen",
                        String(next),
                      );
                    } catch {
                      // Ignore storage failure
                    }
                    return next;
                  });
                }}
              >
                <Icon name="Columns2" className="size-3.5" />
                {t("liveDeskToggle")}
              </Button>
            ) : null}

            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 gap-1.5 text-xs"
              onClick={() => setDrawerOpen(true)}
            >
              <Icon name="PanelRight" className="size-3.5" />
              {t("openDrawer")}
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
                <DropdownMenuItem onSelect={() => setDelegateOpen(true)}>
                  <Icon name="GitBranch" className="mr-2 size-3.5" />
                  {t("delegateWorker")}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setLessonOpen(true)}>
                  <Icon name="BookOpen" className="mr-2 size-3.5" />
                  {t("lessonCreateBtn")}
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() => {
                    setRenameValue(agent.name);
                    setRenameOpen(true);
                  }}
                >
                  <Icon name="Pencil" className="mr-2 size-3.5" />
                  {t("rename")}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => void handleRollContext()}>
                  <Icon name="RefreshCw" className="mr-2 size-3.5" />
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
                name="WifiOff"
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
                  onClick={() => {
                    setFallbackHostBusy(true);
                    void rpc
                      .call("switchAgentHost", {
                        agentId: agent.id,
                        hostId: null,
                        carrySummary: true,
                      })
                      .then(refresh)
                      .catch((err) =>
                        experimental_showErrorToast({
                          error: err,
                          fallbackMessage:
                            "Failed to switch to online machine",
                        }),
                      )
                      .finally(() => setFallbackHostBusy(false));
                  }}
                >
                  {fallbackHostBusy ? t("saving") : t("machineTempFallback")}
                </Button>
              </AlertDescription>
            </Alert>
          ) : null}

          {/* Unified Attention & Active Workers strip: keeps Native Thread mode 100% aware of approvals, tasks & workers */}
      {attentionCount > 0 ? (
        isCompact ? (
          <Button
            type="button"
            variant="ghost"
            className="flex h-10 w-full shrink-0 items-center justify-between gap-2 rounded-none border-b border-amber-500/30 bg-amber-500/10 px-3 text-left text-xs font-medium hover:bg-amber-500/15"
            onClick={() => setAttentionOpen(true)}
          >
            <div className="flex min-w-0 items-center gap-2">
              <Icon
                name="Bell"
                className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400"
              />
              <span className="truncate">
                {[
                  pendingApprovals.length > 0
                    ? `${pendingApprovals.length} ${t("metricApprovals")}`
                    : null,
                  activeWorkers.length > 0
                    ? `${activeWorkers.length} ${t("tabWorkers")}`
                    : null,
                  openHumanTasks.length > 0
                    ? `${openHumanTasks.length} ${t("metricHumanTasks")}`
                    : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </div>
            <Icon name="ChevronRight" className="size-3.5 shrink-0 opacity-70" />
          </Button>
        ) : (
          <div className="shrink-0 border-b border-border/60 bg-muted/20 px-5 py-2">
            <div className="mx-auto flex max-w-3xl flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                {pendingApprovals.slice(0, 2).map((apr) => (
                  <div
                    key={apr.id}
                    className="flex items-center gap-1.5 rounded-full border border-amber-500/40 bg-background px-2.5 py-0.5 text-xs"
                  >
                    <Badge className="concierge-badge-warning px-1.5 py-0 text-[10px]">
                      {apr.autonomyLevel}
                    </Badge>
                    <span className="max-w-36 truncate font-medium">
                      {apr.title}
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-6 px-1.5 text-[11px]"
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
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-6 px-1.5 text-[11px] text-muted-foreground"
                      disabled={actionBusyId === apr.id}
                      onClick={() =>
                        void handleInlineApproval(apr.id, apr.revision, "denied")
                      }
                    >
                      {t("deny")}
                    </Button>
                  </div>
                ))}

                {activeWorkers.map((w) => {
                  const meta = workerStatusMeta(w.status);
                  return (
                    <div
                      key={w.id}
                      className="flex items-center gap-2 rounded-full border border-border bg-background py-0.5 pl-2.5 pr-1 text-xs"
                    >
                      <Badge className={`${meta.badgeClass} px-1.5 py-0 text-[10px]`}>
                        {t(meta.labelKey)}
                      </Badge>
                      <span className="max-w-36 truncate font-medium">
                        {w.title}
                      </span>
                      {w.threadId ? (
                        (() => {
                          const workerTid = w.threadId;
                          return (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-6 border-border/70 px-2 text-[11px]"
                              onClick={() =>
                                setInspectThread({
                                  threadId: workerTid,
                                  title: w.title,
                                })
                              }
                            >
                              {t("inspectThread")}
                            </Button>
                          );
                        })()
                      ) : null}
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-6"
                        aria-label={`${t("stopWorker")} ${w.title}`}
                        disabled={actionBusyId === w.id}
                        onClick={() => void handleStopWorker(w.id)}
                      >
                        <Icon name="X" className="size-3" />
                      </Button>
                    </div>
                  );
                })}

                {openHumanTasks.slice(0, 1).map((task) => (
                  <Button
                    key={task.id}
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 gap-1.5 rounded-full px-2.5 text-xs"
                    onClick={() => setAttentionOpen(true)}
                  >
                    <Badge className="concierge-badge-danger px-1 py-0 text-[10px]">
                      {openHumanTasks.length}
                    </Badge>
                    <span className="max-w-40 truncate">{task.title}</span>
                  </Button>
                ))}
              </div>

              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 shrink-0 px-2 text-xs text-muted-foreground"
                onClick={() => setAttentionOpen(true)}
              >
                {t("mobileAttentionSummary")} ({attentionCount})
              </Button>
            </div>
          </div>
        )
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
              <div className="mx-auto flex max-w-2xl flex-col items-center space-y-5 px-4 py-8 text-center sm:px-6 sm:py-14">
                <AgentLiveAvatar agent={agent} size="lg" live showStatusBadge={false} />
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <h2 className="text-lg font-semibold tracking-tight sm:text-xl">
                      {agent.name}
                    </h2>
                    <Pill variant="outline">{agent.autonomyLevel}</Pill>
                    {frontDeskProviderId ? (
                      <Pill variant="secondary" className="gap-1.5">
                        <ConciergeProviderIcon
                          providerId={frontDeskProviderId}
                          className="size-3.5 shrink-0"
                        />
                        <span>
                          {frontDeskProviderId}
                          {frontDeskModelName ? ` · ${frontDeskModelName}` : ""}
                        </span>
                      </Pill>
                    ) : null}
                  </div>
                  <p className="text-sm text-muted-foreground">
                    {agent.roleTitle}
                  </p>
                  <p className="mx-auto max-w-md pt-1 text-xs leading-relaxed text-muted-foreground/85">
                    {t("coldStartSubtitle")}
                  </p>
                </div>

                <div className="flex w-full max-w-xl flex-wrap justify-center gap-2 pt-1">
                  {starterPrompts.map((promptText) => (
                    <Button
                      key={promptText}
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={sending || voiceActive}
                      className="h-auto min-h-9 max-w-full whitespace-normal px-3 py-1.5 text-left text-xs font-normal leading-snug"
                      onClick={() => void handleSend(promptText)}
                    >
                      {promptText}
                    </Button>
                  ))}
                </div>
              </div>
            </ScrollArea>

            <div className="concierge-pb-safe shrink-0 border-t border-border bg-background/95 px-3 pt-2.5 sm:px-5 sm:py-3">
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
                      placeholder={t("composerPlaceholder")}
                      onValueChange={setDraft}
                      onVoiceInputActiveChange={setVoiceActive}
                      onKeyDown={handleKeyDown}
                      className={VOICE_TEXTAREA_CLASS}
                    />
                  </div>
                  <Button
                    type="button"
                    disabled={sending || voiceActive || !draft.trim()}
                    onClick={() => void handleSend()}
                    className="h-[52px] shrink-0 px-3.5 sm:px-4"
                  >
                    <Icon name="Send" className="size-4" />
                    <span className="hidden sm:inline">
                      {sending ? t("sending") : t("send")}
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
            <div className="mx-auto max-w-3xl space-y-4 px-3 py-4 sm:px-5 sm:py-6">
              {data.chatEntries.map((entry) => renderEntryCard(entry, data))}
              <div ref={endRef} />
            </div>
          </ScrollArea>

          <div className="concierge-pb-safe shrink-0 border-t border-border bg-background/95 px-3 pt-2.5 sm:px-5 sm:py-3">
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
                    placeholder={t("composerPlaceholder")}
                    onValueChange={setDraft}
                    onVoiceInputActiveChange={setVoiceActive}
                    onKeyDown={handleKeyDown}
                    className={VOICE_TEXTAREA_CLASS}
                  />
                </div>
                <Button
                  type="button"
                  disabled={sending || voiceActive || !draft.trim()}
                  onClick={() => void handleSend()}
                  className="h-[52px] shrink-0 px-3.5 sm:px-4"
                >
                  <Icon name="Send" className="size-4" />
                  <span className="hidden sm:inline">
                    {sending ? t("sending") : t("send")}
                  </span>
                </Button>
              </div>
            </div>
          </div>
        </>
      )}
        </div>

        {isWideDesktop && liveDeskOpen ? (
          <LiveDeskPane
            detail={data}
            onRefresh={refresh}
            onOpenDrawer={() => setDrawerOpen(true)}
            onInspectThread={setInspectThread}
            onOpenDelegate={() => setDelegateOpen(true)}
          />
        ) : null}
      </div>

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
          className={`${Z_DIALOG} max-w-lg`}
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
                forwardBusy || !forwardChannelId || !forwardBody.trim()
              }
              onClick={() => {
                if (!forwardChannelId || !forwardBody.trim() || forwardBusy) {
                  return;
                }
                setForwardBusy(true);
                void rpc
                  .call("forwardMessageToChannel", {
                    channelId: forwardChannelId,
                    fromAgentId: agent.id,
                    quoteText: forwardBody.trim(),
                  })
                  .then(() => {
                    setForwardOpen(false);
                    refresh();
                  })
                  .catch((err) =>
                    experimental_showErrorToast({
                      error: err,
                      fallbackMessage: "Failed to forward message to channel",
                    }),
                  )
                  .finally(() => setForwardBusy(false));
              }}
            >
              {forwardBusy ? t("saving") : t("send")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AgentDrawer
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
        detail={data}
        onUpdated={refresh}
        onDeleted={onAgentDeleted}
        onInspectThread={(tid, title) =>
          setInspectThread({ threadId: tid, title })
        }
      />

      <ResponsiveInspector
        open={attentionOpen}
        onOpenChange={setAttentionOpen}
        height="auto"
        title={t("mobileAttentionSummary")}
        description={`${agent.name} · ${attentionCount}`}
      >
        <ScrollArea className="min-h-0 flex-1 pr-1">
          <div className="space-y-4 pb-4">
            {pendingApprovals.length > 0 ? (
              <div className="space-y-2">
                <Label className="text-xs text-muted-foreground">
                  {t("approvalsTitle")}
                </Label>
                {pendingApprovals.map((apr) => (
                  <Card key={apr.id}>
                    <CardContent className="space-y-2 p-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-semibold">{apr.title}</span>
                        <Badge className="concierge-badge-warning">
                          {apr.autonomyLevel}
                        </Badge>
                      </div>
                      <p className="text-xs text-foreground">{apr.actionSummary}</p>
                      <p className="text-xs text-muted-foreground">{apr.riskSummary}</p>
                      <div className="grid grid-cols-2 gap-2 pt-1">
                        <Button
                          type="button"
                          variant="outline"
                          className="h-9"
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
                          className="h-9"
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
                    </CardContent>
                  </Card>
                ))}
              </div>
            ) : null}

            {activeWorkers.length > 0 ? (
              <div className="space-y-2">
                <Label className="text-xs text-muted-foreground">
                  {t("activeWorkersLabel")}
                </Label>
                {activeWorkers.map((w) => {
                  const meta = workerStatusMeta(w.status);
                  return (
                    <Card key={w.id}>
                      <CardContent className="space-y-2 p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="truncate text-sm font-medium">
                            {w.title}
                          </span>
                          <Badge className={meta.badgeClass}>
                            {t(meta.labelKey)}
                          </Badge>
                        </div>
                        {w.providerId ? (
                          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                            <ConciergeProviderIcon
                              providerId={w.providerId}
                              className="size-3.5 shrink-0"
                            />
                            <span>
                              {w.providerId}
                              {w.model ? `/${w.model}` : ""}
                            </span>
                          </div>
                        ) : null}
                        <div className="flex flex-wrap gap-2">
                          {w.threadId ? (
                            (() => {
                              const workerTid = w.threadId;
                              return (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  className="h-9 flex-1"
                                  onClick={() => {
                                    setAttentionOpen(false);
                                    setInspectThread({
                                      threadId: workerTid,
                                      title: w.title,
                                    });
                                  }}
                                >
                                  {t("inspectThread")}
                                </Button>
                              );
                            })()
                          ) : null}
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-9"
                            disabled={actionBusyId === w.id}
                            onClick={() => void handleStopWorker(w.id)}
                          >
                            {t("stopWorker")}
                          </Button>
                        </div>
                      </CardContent>
                    </Card>
                  );
                })}
              </div>
            ) : null}

            {openHumanTasks.length > 0 ? (
              <div className="space-y-2">
                <Label className="text-xs text-muted-foreground">
                  {t("humanTasksTitle")}
                </Label>
                {openHumanTasks.map((task) => (
                  <Card key={task.id}>
                    <CardContent className="space-y-2 p-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium">{task.title}</span>
                        {task.blocking ? (
                          <Badge className="concierge-badge-danger">
                            {t("blockingBadge")}
                          </Badge>
                        ) : null}
                      </div>
                      {task.actionUrl ? (
                        <UrlLink
                          href={task.actionUrl}
                          className="inline-flex items-center gap-1 text-xs font-medium text-primary underline underline-offset-2"
                        >
                          <Icon name="ExternalLink" className="size-3" />
                          {t("actionOpenUrl")}
                        </UrlLink>
                      ) : null}
                      <div className="grid grid-cols-2 gap-2 pt-1">
                        <Button
                          type="button"
                          variant="outline"
                          className="h-9"
                          onClick={() => {
                            setAttentionOpen(false);
                            navigate.toPluginPanel(CONCIERGE_PANEL_PATH, {
                              subPath: formatConciergeSubPath({ view: "today" }),
                            });
                          }}
                        >
                          {t("openToday")}
                        </Button>
                        <Button
                          type="button"
                          className="h-9"
                          disabled={actionBusyId === task.id}
                          onClick={() =>
                            void handleInlineHumanTaskDone(task.id, task.revision)
                          }
                        >
                          {t("markDone")}
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            ) : null}
          </div>
        </ScrollArea>
      </ResponsiveInspector>

      <MobileAgentsDrawer
        open={switcherOpen}
        onOpenChange={setSwitcherOpen}
        agents={agents}
        channels={channels}
        activeAgentId={agent.id}
        onSelectAgent={(nextId) => {
          if (onSelectAgent) {
            onSelectAgent(nextId);
          } else {
            navigate.toPluginPanel(CONCIERGE_PANEL_PATH, {
              subPath: formatConciergeSubPath({ view: "agent", agentId: nextId }),
            });
          }
        }}
        onSelectChannel={(nextCid) => {
          if (onSelectChannel) {
            onSelectChannel(nextCid);
          } else {
            navigate.toPluginPanel(CONCIERGE_PANEL_PATH, {
              subPath: formatConciergeSubPath({ view: "channel", channelId: nextCid }),
            });
          }
        }}
        onNavigate={(target) =>
          navigate.toPluginPanel(CONCIERGE_PANEL_PATH, {
            subPath: formatConciergeSubPath(target),
          })
        }
        onCreateAgent={() => {
          setSwitcherOpen(false);
          if (onOpenNewAgent) {
            onOpenNewAgent();
          } else {
            navigate.toPluginPanel(CONCIERGE_PANEL_PATH, {
              subPath: formatConciergeSubPath({ view: "today" }),
            });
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
          className={`${Z_DIALOG} max-w-lg`}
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
                workerSubmitting || !workerTitle.trim() || !workerPrompt.trim()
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
                disabled={renameBusy}
                onClick={() => setRenameOpen(false)}
              >
                {t("cancel")}
              </Button>
              <Button
                type="button"
                disabled={renameBusy || !renameValue.trim()}
                onClick={() => void handleRenameSubmit()}
              >
                {renameBusy ? t("saving") : t("save")}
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
