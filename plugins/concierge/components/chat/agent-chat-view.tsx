import {
  type KeyboardEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ThreadChat, useBbNavigate, useRpc } from "@get-bb/plugin-sdk/app";
import { Avatar, AvatarFallback } from "@bb-ui/avatar";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card, CardContent } from "@bb-ui/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@bb-ui/collapsible";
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
import { EmptyState, EmptyStatePanel } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import { ScrollArea } from "@bb-ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@bb-ui/sheet";
import { Textarea } from "@bb-ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@bb-ui/toggle-group";
import {
  useConciergeAgentDetail,
  useProvidersCatalog,
} from "../../hooks/use-concierge-data.ts";
import type {
  AgentDetailDto,
  ChatEntryDto,
  ChatViewMode,
} from "../../lib/schemas/concierge.ts";
import {
  CONCIERGE_PANEL_PATH,
  formatConciergeSubPath,
} from "../../lib/ui/subpath.ts";
import type { ConciergeRpcContract } from "../../server/contract.ts";
import { AgentDrawer } from "../drawer/agent-drawer.tsx";
import {
  approvalStatusMeta,
  exchangeStatusBadgeClass,
  workerStatusMeta,
} from "../ui/concierge-badges.ts";
import { ConciergeMarkdown } from "../ui/concierge-markdown.tsx";
import { useConciergeLocale } from "../ui/locale-context.tsx";
import { Z_DIALOG, Z_MENU } from "../ui/overlay-layers.ts";

const AUTO_VALUE = "__auto__";
type WorkerKindOption = "general" | "code" | "research" | "writing" | "judge";

function parseJsonPayload<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function AgentChatView({
  agentId,
  onAgentDeleted,
}: {
  agentId: string;
  onAgentDeleted: () => void;
}) {
  const { data, loading, refresh } = useConciergeAgentDetail(agentId);
  const { providers } = useProvidersCatalog();
  const rpc = useRpc<ConciergeRpcContract>();
  const navigate = useBbNavigate();
  const { locale, t } = useConciergeLocale();

  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [inspectThread, setInspectThread] = useState<{
    threadId: string;
    title: string;
  } | null>(null);

  const [delegateOpen, setDelegateOpen] = useState(false);
  const [workerTitle, setWorkerTitle] = useState("");
  const [workerKind, setWorkerKind] = useState<WorkerKindOption>("general");
  const [workerProviderId, setWorkerProviderId] = useState<string>(AUTO_VALUE);
  const [workerModel, setWorkerModel] = useState<string>(AUTO_VALUE);
  const [workerPrompt, setWorkerPrompt] = useState("");
  const [workerSubmitting, setWorkerSubmitting] = useState(false);
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);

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

  const selectedDelegateProvider = providers.find(
    (p) => p.id === workerProviderId,
  );

  async function handleSend() {
    const text = draft.trim();
    if (!text || !agent || sending) return;
    setSending(true);
    setSendError(null);
    setDraft("");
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
      setDraft(text);
      setSendError(err instanceof Error ? err.message : String(err));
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
    await rpc.call("switchChatMode", {
      agentId: agent.id,
      mode: mode as ChatViewMode,
    });
    refresh();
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
        providerId: workerProviderId === AUTO_VALUE ? null : workerProviderId,
        model:
          workerProviderId === AUTO_VALUE || workerModel === AUTO_VALUE
            ? null
            : workerModel,
      });
      setWorkerTitle("");
      setWorkerPrompt("");
      setDelegateOpen(false);
      refresh();
    } catch (err) {
      setSendError(err instanceof Error ? err.message : String(err));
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
    } finally {
      setActionBusyId(null);
    }
  }

  async function handleStopWorker(taskId: string) {
    setActionBusyId(taskId);
    try {
      await rpc.call("stopWorkerTask", { taskId });
      refresh();
    } finally {
      setActionBusyId(null);
    }
  }

  function renderEntryCard(entry: ChatEntryDto, detail: AgentDetailDto) {
    const time = new Date(entry.createdAt).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });

    if (entry.kind === "user") {
      return (
        <div key={entry.id} className="flex justify-end">
          <div className="max-w-[82%] rounded-2xl bg-foreground px-4 py-2.5 text-sm leading-relaxed text-background shadow-xs">
            <p className="whitespace-pre-wrap break-words">{entry.body}</p>
            <p className="mt-1 text-right text-[10px] opacity-60">{time}</p>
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
        status?: "queued" | "running" | "waiting" | "done" | "failed" | "stopped";
        providerId?: string | null;
        model?: string | null;
      }>(entry.payloadJson);
      const statusMeta = workerStatusMeta(payload?.status ?? "done");
      return (
        <div key={entry.id} className="flex justify-start">
          <Card className="w-full max-w-[90%] border-border/80 shadow-xs">
            <CardContent className="space-y-2 px-4 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge className={statusMeta.badgeClass}>
                    {t(statusMeta.labelKey)}
                  </Badge>
                  <span className="text-xs font-semibold">
                    {payload?.title ?? entry.senderLabel}
                  </span>
                  {payload?.providerId ? (
                    <Badge variant="outline" className="text-[10px]">
                      {payload.providerId}
                      {payload.model ? `/${payload.model}` : ""}
                    </Badge>
                  ) : null}
                </div>
                <span className="text-[10px] text-muted-foreground/70">
                  {time}
                </span>
              </div>
              <ConciergeMarkdown text={entry.body} />
              {entry.linkedThreadId ? (
                (() => {
                  const linkedTid = entry.linkedThreadId;
                  return (
                    <div className="flex justify-end pt-1">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-7 gap-1.5 text-xs"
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
          <Card className="w-full max-w-[90%] border-border/80 shadow-xs">
            <CardContent className="space-y-2 px-4 py-3">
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
                <span className="text-[10px] text-muted-foreground/70">
                  {time}
                </span>
              </div>
              {apr ? (
                <>
                  <p className="text-xs text-foreground">{apr.actionSummary}</p>
                  <p className="text-xs text-muted-foreground">
                    {apr.riskSummary}
                  </p>
                  {apr.status === "pending" ? (
                    <div className="flex justify-end gap-2 pt-1">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-7 text-xs"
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
                        className="h-7 text-xs"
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
          <Card className="w-full max-w-[90%] border-border/80 shadow-xs">
            <CardContent className="space-y-2 px-4 py-3">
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
                <span className="text-[10px] text-muted-foreground/70">
                  {time}
                </span>
              </div>
              {task?.stepsMarkdown ? (
                <p className="whitespace-pre-wrap text-xs text-muted-foreground">
                  {task.stepsMarkdown}
                </p>
              ) : null}
              <div className="flex flex-wrap justify-end gap-2 pt-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 text-xs"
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
                    className="h-7 text-xs"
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
          <Collapsible className="w-full max-w-[90%] rounded-xl border border-border/80 bg-card shadow-xs">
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
                    <Badge variant="outline" className="text-[10px]">
                      {t("exchangeDepth")} {ex.depth}
                    </Badge>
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
                  <ConciergeMarkdown
                    text={ex.answer}
                    className="space-y-1 text-xs leading-relaxed"
                  />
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
          <Card className="w-full max-w-[90%] border-border/80 shadow-xs">
            <CardContent className="space-y-2 px-4 py-3">
              <div className="flex items-center justify-between gap-2">
                <Badge className="concierge-badge-info">{entry.senderLabel}</Badge>
                <span className="text-[10px] text-muted-foreground/70">
                  {time}
                </span>
              </div>
              <ConciergeMarkdown text={entry.body} />
              {payload?.draftReply ? (
                <div className="flex justify-end">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 text-xs"
                    onClick={() =>
                      void navigator.clipboard?.writeText(payload.draftReply ?? "")
                    }
                  >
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
        <Card className="max-w-[88%] border-border/80 shadow-xs">
          <CardContent className="space-y-1.5 px-4 py-3">
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs font-medium text-muted-foreground">
                {entry.senderLabel}
              </span>
              <span className="text-[10px] text-muted-foreground/70">{time}</span>
            </div>
            <ConciergeMarkdown text={entry.body} />
          </CardContent>
        </Card>
      </div>
    );
  }

  if (loading && !data) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
        Loading…
      </div>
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

  return (
    <div className="flex h-full flex-col">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-3">
        <div className="flex min-w-0 items-center gap-3">
          <Avatar className="size-8 text-sm">
            <AvatarFallback
              style={{ backgroundColor: agent.avatarColor }}
              className="text-white"
            >
              {agent.avatarEmoji}
            </AvatarFallback>
          </Avatar>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="truncate text-sm font-semibold">{agent.name}</h1>
              <Badge variant="outline" className="text-[11px]">
                {agent.autonomyLevel}
              </Badge>
              {agent.activity === "working" ? (
                <Badge className="concierge-badge-info text-[11px]">
                  {t("statusWorking")}
                </Badge>
              ) : agent.activity === "waiting" ? (
                <Badge className="concierge-badge-warning text-[11px]">
                  {t("statusWaiting")}
                </Badge>
              ) : agent.activity === "error" ? (
                <Badge className="concierge-badge-danger text-[11px]">
                  {t("statusError")}
                </Badge>
              ) : null}
            </div>
            <p className="truncate text-xs text-muted-foreground">
              {agent.roleTitle}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <ToggleGroup
            type="single"
            value={mode}
            onValueChange={(v) => void switchMode(v)}
            className="rounded-lg border border-border bg-muted/30 p-0.5"
          >
            <ToggleGroupItem value="im" className="h-7 px-2.5 text-xs">
              {t("modeIm")}
            </ToggleGroupItem>
            <ToggleGroupItem value="native" className="h-7 px-2.5 text-xs">
              {t("modeNative")}
            </ToggleGroupItem>
          </ToggleGroup>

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
                aria-label={t("delegateWorker")}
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
              <DropdownMenuItem onSelect={() => void handleRollContext()}>
                <Icon name="RefreshCw" className="mr-2 size-3.5" />
                {t("rollContext")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      {mode === "im" && activeWorkers.length > 0 ? (
        <div className="shrink-0 border-b border-border/60 bg-muted/20 px-5 py-2">
          <div className="mx-auto flex max-w-3xl flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-muted-foreground">
              {t("activeWorkersLabel")}:
            </span>
            {activeWorkers.map((w) => {
              const meta = workerStatusMeta(w.status);
              return (
                <div
                  key={w.id}
                  className="flex items-center gap-1.5 rounded-full border border-border bg-background px-2.5 py-1 text-xs"
                >
                  <Badge className={`${meta.badgeClass} px-1.5 py-0 text-[10px]`}>
                    {t(meta.labelKey)}
                  </Badge>
                  <span className="max-w-44 truncate font-medium">{w.title}</span>
                  {w.threadId ? (
                    (() => {
                      const workerTid = w.threadId;
                      return (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-5 px-1.5 text-[11px]"
                          onClick={() =>
                            setInspectThread({ threadId: workerTid, title: w.title })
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
                    className="size-5"
                    aria-label={`${t("stopWorker")} ${w.title}`}
                    disabled={actionBusyId === w.id}
                    onClick={() => void handleStopWorker(w.id)}
                  >
                    <Icon name="X" className="size-3" />
                  </Button>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {mode === "native" ? (
        <div className="min-h-0 flex-1">
          {agent.rootThreadId ? (
            <ThreadChat
              threadId={agent.rootThreadId}
              variant="full"
              layout="contained"
            />
          ) : (
            <div className="mx-auto max-w-xl p-8">
              <EmptyStatePanel className="space-y-2 py-10">
                <p className="text-sm font-medium text-foreground">
                  {t("nativeEmptyTitle")}
                </p>
                <p className="text-xs text-muted-foreground">
                  {t("nativeEmptyDetail")}
                </p>
                <div className="pt-2">
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => void switchMode("im")}
                  >
                    {t("modeIm")}
                  </Button>
                </div>
              </EmptyStatePanel>
            </div>
          )}
        </div>
      ) : (
        <>
          <ScrollArea className="min-h-0 flex-1">
            <div className="mx-auto max-w-3xl space-y-4 px-5 py-6">
              {data.chatEntries.map((entry) => renderEntryCard(entry, data))}
              <div ref={endRef} />
            </div>
          </ScrollArea>

          <div className="shrink-0 border-t border-border bg-background/80 px-5 py-3">
            <div className="mx-auto max-w-3xl space-y-2">
              {sendError ? (
                <p className="text-xs text-destructive-text" role="alert">
                  {sendError}
                </p>
              ) : null}
              <div className="flex items-end gap-2">
                <Textarea
                  rows={2}
                  value={draft}
                  placeholder={t("composerPlaceholder")}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={handleKeyDown}
                  className="min-h-[52px] resize-none"
                />
                <Button
                  type="button"
                  disabled={sending || !draft.trim()}
                  onClick={() => void handleSend()}
                  className="h-10 shrink-0 px-4"
                >
                  <Icon name="Send" className="size-4" />
                  {sending ? t("sending") : t("send")}
                </Button>
              </div>
            </div>
          </div>
        </>
      )}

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
          <div className="space-y-3 py-2">
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>{t("delegateWorkerTitle")}</Label>
                <Input
                  value={workerTitle}
                  placeholder={locale === "zh" ? "例如：梳理周报要点" : "e.g. Synthesize briefing"}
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

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Provider</Label>
                <Select
                  value={workerProviderId}
                  onValueChange={(v) => {
                    setWorkerProviderId(v);
                    setWorkerModel(AUTO_VALUE);
                  }}
                >
                  <SelectTrigger data-bb-plugin="concierge">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent data-bb-plugin="concierge">
                    <SelectItem value={AUTO_VALUE}>Default Router</SelectItem>
                    {providers.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {p.displayName}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>Model</Label>
                <Select
                  value={workerModel}
                  disabled={
                    workerProviderId === AUTO_VALUE ||
                    (selectedDelegateProvider?.models.length ?? 0) === 0
                  }
                  onValueChange={setWorkerModel}
                >
                  <SelectTrigger data-bb-plugin="concierge">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent data-bb-plugin="concierge">
                    <SelectItem value={AUTO_VALUE}>Default Model</SelectItem>
                    {(selectedDelegateProvider?.models ?? []).map((m) => (
                      <SelectItem key={m.id} value={m.model}>
                        {m.displayName}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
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

      <Sheet
        open={Boolean(inspectThread)}
        onOpenChange={(o) => {
          if (!o) setInspectThread(null);
        }}
      >
        <SheetContent
          side="right"
          data-bb-plugin="concierge"
          className="flex w-full flex-col sm:max-w-2xl"
        >
          <SheetHeader className="shrink-0">
            <SheetTitle className="truncate">
              {inspectThread?.title ?? t("inspectThread")}
            </SheetTitle>
            <SheetDescription>
              {locale === "zh"
                ? "后台隐藏 Worker 原生线程视图（不进入开发侧边栏）"
                : "Hidden background worker thread (isolated from developer sidebar)"}
            </SheetDescription>
          </SheetHeader>
          <div className="mt-3 min-h-0 flex-1 overflow-hidden rounded-lg border border-border">
            {inspectThread ? (
              <ThreadChat
                threadId={inspectThread.threadId}
                variant="full"
                layout="contained"
              />
            ) : null}
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}
