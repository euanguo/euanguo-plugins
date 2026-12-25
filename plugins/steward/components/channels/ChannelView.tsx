import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  experimental_lazy,
  experimental_showErrorToast,
} from "@get-bb/plugin-sdk/app";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@bb-ui/confirm-delete-dialog";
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
import { EmptyStatePanel } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@bb-ui/select";
import { ScrollArea } from "@bb-ui/scroll-area";
import { Skeleton } from "@bb-ui/skeleton";
import { Textarea } from "@bb-ui/textarea";
import { cn } from "../../bb-ui/lib/utils.ts";
import { useContainerWidth } from "../../hooks/use-container-width.ts";
import {
  invalidateStewardScopes,
  useChannelDetail,
  useStewardRpcClient,
  useStewardsList,
} from "../../hooks/use-steward-data.ts";
import { useStewardNavigate } from "../../hooks/use-steward-navigation.ts";
import { useIsCompactViewport } from "../../hooks/use-steward-viewport.ts";
import type {
  ChannelMessage,
  ChannelRun,
  ChannelRunStepStatus,
  ChannelTopology,
  StewardItemRecord,
} from "../../lib/domain/types.ts";
import {
  appendChannelMention,
  canSubmitChannelMessage,
  channelItemStatePillClass,
  isChannelComposerSubmitKey,
  validateChannelHandoffDraft,
  type ChannelHandoffValidationResult,
} from "../../lib/ui/channel.ts";
import {
  attachWindowEscapeGuard,
  cancelDeferredOverlayOpen,
  resolveTopmostActiveDialog,
  scheduleDeferredOverlayOpen,
} from "../../lib/ui/escape-guard.ts";
import { formatRelativeTime } from "../../lib/ui/format.ts";
import {
  resolveInspectorPresentation,
  type StewardInspectorPresentation,
} from "../../lib/ui/inspector.ts";
import { setPendingInspectorIntent } from "../../lib/ui/panel-tabs.ts";
import { useStewardI18n } from "../../lib/i18n/index.ts";
import { StewardErrorBanner } from "../shared/StewardErrorBanner.tsx";
import { StewardAvatar } from "../ui/StewardAvatar.tsx";
import { StewardChannelAvatar } from "../ui/StewardChannelAvatar.tsx";
import { ChannelSettingsDrawer } from "./ChannelSettingsDrawer.tsx";

const LazyQuickSwitchDrawer = experimental_lazy(() =>
  import("../mobile/QuickSwitchDrawer.tsx").then((mod) => ({
    default: mod.QuickSwitchDrawer,
  })),
);

const TOPOLOGIES: readonly ChannelTopology[] = [
  "free",
  "sequential",
  "review",
  "debate",
];

interface HandoffDraftState {
  readonly open: boolean;
  readonly messageId: string | null;
  readonly title: string;
  readonly description: string;
  readonly stewardId: string;
  readonly error: string | null;
  readonly creating: boolean;
}

function stepStatusLabelKey(
  status: ChannelRunStepStatus,
):
  | "channel.stepStatus.pending"
  | "channel.stepStatus.running"
  | "channel.stepStatus.completed"
  | "channel.stepStatus.failed"
  | "channel.stepStatus.skipped" {
  if (status === "running") return "channel.stepStatus.running";
  if (status === "done") return "channel.stepStatus.completed";
  if (status === "failed") return "channel.stepStatus.failed";
  if (status === "stopped") return "channel.stepStatus.skipped";
  return "channel.stepStatus.pending";
}

function stepPillClass(status: ChannelRunStepStatus): string {
  if (status === "running") {
    return "border-primary/60 bg-primary/10 text-foreground";
  }
  if (status === "done") {
    return "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300";
  }
  if (status === "failed") {
    return "border-destructive/40 bg-destructive/10 text-destructive";
  }
  if (status === "stopped") {
    return "border-border bg-muted/40 text-muted-foreground";
  }
  return "border-border bg-background/70 text-muted-foreground";
}

function stepStatusIcon(
  status: ChannelRunStepStatus,
): "Check" | "Loading" | "X" | "Clock" {
  if (status === "done") return "Check";
  if (status === "running") return "Loading";
  if (status === "failed" || status === "stopped") return "X";
  return "Clock";
}

function firstLineTitle(body: string): string {
  const line = body.trim().split(/\r?\n/)[0]?.trim() ?? "";
  return line.length > 120 ? `${line.slice(0, 117)}…` : line;
}

export function ChannelView({ channelId }: { readonly channelId: string }) {
  const { t } = useStewardI18n();
  const rpc = useStewardRpcClient();
  const navigate = useStewardNavigate();
  const isCompact = useIsCompactViewport();
  const { stewards } = useStewardsList();
  const { channel, loading, error, refresh } = useChannelDetail(channelId);

  const [containerRef, containerWidth] = useContainerWidth();
  const rootElementRef = useRef<HTMLDivElement | null>(null);
  const setContainerNode = useCallback(
    (node: HTMLDivElement | null) => {
      rootElementRef.current = node;
      containerRef(node);
    },
    [containerRef],
  );
  const presentation: StewardInspectorPresentation =
    resolveInspectorPresentation(containerWidth, isCompact);
  const prevPresentationRef = useRef<StewardInspectorPresentation | null>(null);
  const overlayTimerRef = useRef<number | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const handoffDialogRef = useRef<HTMLDivElement | null>(null);

  const [composerText, setComposerText] = useState("");
  const [sending, setSending] = useState(false);
  const [updating, setUpdating] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const [settingsDockedOpen, setSettingsDockedOpen] = useState(true);
  const [settingsDrawerOpen, setSettingsDrawerOpen] = useState(false);
  const [quickSwitchOpen, setQuickSwitchOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [handoffDraft, setHandoffDraft] = useState<HandoffDraftState | null>(
    null,
  );

  useEffect(() => {
    return () => cancelDeferredOverlayOpen(overlayTimerRef);
  }, []);

  // Keep docked/drawer open state coherent across the 900px breakpoint.
  useEffect(() => {
    if (containerWidth <= 0) return;
    const prev = prevPresentationRef.current;
    if (prev === null) {
      prevPresentationRef.current = presentation;
      if (presentation === "docked" && settingsDrawerOpen) {
        setSettingsDockedOpen(true);
        setSettingsDrawerOpen(false);
      }
      return;
    }
    if (prev === presentation) return;
    prevPresentationRef.current = presentation;
    if (presentation === "drawer") {
      setSettingsDrawerOpen(settingsDockedOpen);
    } else {
      setSettingsDockedOpen(settingsDrawerOpen);
      setSettingsDrawerOpen(false);
    }
  }, [
    containerWidth,
    presentation,
    settingsDockedOpen,
    settingsDrawerOpen,
  ]);

  const memberById = useMemo(() => {
    const map = new Map<string, NonNullable<typeof channel>["members"][number]>();
    for (const member of channel?.members ?? []) {
      map.set(member.stewardId, member);
    }
    return map;
  }, [channel?.members]);

  const handoffItemByUid = useMemo(() => {
    const map = new Map<string, StewardItemRecord>();
    for (const item of channel?.handoffItems ?? []) {
      map.set(item.uid, item);
    }
    return map;
  }, [channel?.handoffItems]);

  const messageCount = channel?.messages.length ?? 0;
  useEffect(() => {
    if (messageCount === 0) return;
    endRef.current?.scrollIntoView?.({ block: "end" });
  }, [messageCount]);

  const handoffOpen = handoffDraft?.open ?? false;
  const handoffCreating = handoffDraft?.creating ?? false;

  useEffect(() => {
    if (!handoffOpen) return;
    return attachWindowEscapeGuard(
      () => handoffDialogRef.current,
      () => {
        if (!handoffCreating) setHandoffDraft(null);
      },
    );
  }, [handoffOpen, handoffCreating]);

  useEffect(() => {
    if (!deleteOpen) return;
    return attachWindowEscapeGuard(
      () => resolveTopmostActiveDialog() ?? rootElementRef.current,
      () => {
        if (!deleting) setDeleteOpen(false);
      },
    );
  }, [deleteOpen, deleting]);

  if (loading && !channel) {
    return (
      <div data-bb-plugin="steward" className="space-y-3 p-6">
        <Skeleton className="h-9 w-56" />
        <Skeleton className="h-32 w-full" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }

  if (error && !channel) {
    return (
      <div data-bb-plugin="steward" className="p-6">
        <StewardErrorBanner
          title={t("channel.loadError")}
          message={error}
          onRetry={refresh}
        />
      </div>
    );
  }

  if (!channel) {
    return (
      <div
        data-bb-plugin="steward"
        className="flex h-full items-center justify-center p-6"
      >
        <EmptyStatePanel className="max-w-md space-y-3 py-8">
          <div className="mx-auto flex size-10 items-center justify-center rounded-xl border border-border bg-card">
            <Icon
              name="steward-channel"
              className="size-5 text-foreground"
              aria-hidden="true"
            />
          </div>
          <div className="space-y-1">
            <p className="text-sm font-medium text-foreground">
              {t("channel.notFound")}
            </p>
            <p className="text-xs text-muted-foreground">
              {t("channel.notFoundHint")}
            </p>
          </div>
          <Button
            type="button"
            size="sm"
            className="gap-1"
            onClick={() => navigate.back({ view: "chats" })}
          >
            <Icon name="ArrowLeft" className="size-3.5" aria-hidden="true" />
            {t("channel.backToChats")}
          </Button>
        </EmptyStatePanel>
      </div>
    );
  }

  const latestRun: ChannelRun | null =
    channel.activeRun ?? channel.recentRuns[0] ?? null;
  const memberAvatars = channel.members.map((member) => ({
    id: member.stewardId,
    name: member.stewardName,
    slug: member.stewardSlug,
    avatar: member.stewardAvatar,
  }));

  const toggleSettings = () => {
    if (presentation === "docked") {
      setSettingsDockedOpen((prev) => !prev);
    } else {
      setSettingsDrawerOpen((prev) => !prev);
    }
  };

  const handleTopologyChange = async (next: ChannelTopology) => {
    if (updating || next === channel.topology) return;
    setUpdating("topology");
    try {
      await rpc.call("updateChannel", {
        channelId: channel.id,
        topology: next,
      });
      invalidateStewardScopes(undefined, [
        "channels",
        `channel:${channel.id}`,
        "console",
      ]);
      refresh();
    } catch (err) {
      experimental_showErrorToast({
        error: err,
        fallbackMessage: t("channel.saveFailed"),
      });
    } finally {
      setUpdating(null);
    }
  };

  const handleTogglePause = async () => {
    if (updating) return;
    setUpdating("pause");
    try {
      await rpc.call("updateChannel", {
        channelId: channel.id,
        paused: !channel.paused,
      });
      invalidateStewardScopes(undefined, [
        "channels",
        `channel:${channel.id}`,
        "console",
      ]);
      refresh();
    } catch (err) {
      experimental_showErrorToast({
        error: err,
        fallbackMessage: t("channel.saveFailed"),
      });
    } finally {
      setUpdating(null);
    }
  };

  const handleStopRun = async (run: ChannelRun) => {
    if (stopping) return;
    setStopping(true);
    try {
      await rpc.call("stopChannelRun", {
        channelId: channel.id,
        runId: run.id,
      });
      invalidateStewardScopes(undefined, [
        "channels",
        `channel:${channel.id}`,
        "console",
      ]);
      refresh();
    } catch (err) {
      experimental_showErrorToast({
        error: err,
        fallbackMessage: t("channel.stopFailed"),
      });
    } finally {
      setStopping(false);
    }
  };

  const handleSend = async () => {
    if (!canSubmitChannelMessage({
      text: composerText,
      sending,
      paused: channel.paused,
    })) {
      return;
    }
    setSending(true);
    try {
      await rpc.call("postChannelMessage", {
        channelId: channel.id,
        text: composerText.trim(),
      });
      invalidateStewardScopes(undefined, [
        "channels",
        `channel:${channel.id}`,
        "console",
      ]);
      setComposerText("");
      refresh();
    } catch (err) {
      experimental_showErrorToast({
        error: err,
        fallbackMessage: t("channel.sendFailed"),
      });
    } finally {
      setSending(false);
    }
  };

  const handleDeleteChannel = async () => {
    if (deleting) return;
    setDeleting(true);
    try {
      await rpc.call("deleteChannel", { channelId: channel.id });
      invalidateStewardScopes(undefined, [
        "channels",
        `channel:${channel.id}`,
        "console",
      ]);
      setDeleteOpen(false);
      navigate.back({ view: "chats" });
    } catch (err) {
      experimental_showErrorToast({
        error: err,
        fallbackMessage: t("channel.deleteFailed"),
      });
    } finally {
      setDeleting(false);
    }
  };

  const handleOpenHandoffItem = (item: StewardItemRecord) => {
    const member = channel.members.find(
      (entry) => entry.stewardId === item.stewardId,
    );
    const stewardEntry = stewards.find(
      (entry) => entry.steward.id === item.stewardId,
    );
    const slug = member?.stewardSlug ?? stewardEntry?.steward.slug ?? null;
    setPendingInspectorIntent({
      stewardId: item.stewardId,
      ...(slug ? { stewardSlug: slug } : {}),
      intent: "open-item",
      itemUid: item.uid,
      openSettings: null,
    });
    if (slug) navigate.toSteward(slug);
  };

  const openHandoffDialog = (source?: ChannelMessage) => {
    const defaultAssignee =
      channel.leadStewardId ?? channel.members[0]?.stewardId ?? "";
    const sourceAssignee =
      source?.senderStewardId &&
      channel.members.some(
        (member) => member.stewardId === source.senderStewardId,
      )
        ? source.senderStewardId
        : defaultAssignee;
    const nextDraft: HandoffDraftState = {
      open: true,
      messageId: source?.id ?? null,
      title: source ? firstLineTitle(source.body) : "",
      description: source ? source.body.slice(0, 4_000) : "",
      stewardId: sourceAssignee,
      error: null,
      creating: false,
    };
    if (presentation === "drawer" && settingsDrawerOpen) {
      setSettingsDrawerOpen(false);
      scheduleDeferredOverlayOpen(overlayTimerRef, () =>
        setHandoffDraft(nextDraft),
      );
      return;
    }
    setHandoffDraft(nextDraft);
  };

  const handoffErrorMessage = (
    result: Extract<ChannelHandoffValidationResult, { readonly ok: false }>,
  ): string => {
    if (result.code === "invalid_member" || result.code === "no_members") {
      return t("channel.handoffMemberOnly");
    }
    if (result.code === "title_required" || result.code === "title_too_long") {
      return t("channel.handoffTitleRequired");
    }
    return result.message;
  };

  const handleCreateHandoff = async () => {
    if (!handoffDraft || handoffDraft.creating) return;
    const validated = validateChannelHandoffDraft(
      channel.members,
      {
        title: handoffDraft.title,
        description: handoffDraft.description,
        stewardId: handoffDraft.stewardId,
        messageId: handoffDraft.messageId,
      },
      { defaultStewardId: channel.leadStewardId },
    );
    if (!validated.ok) {
      setHandoffDraft({
        ...handoffDraft,
        error: handoffErrorMessage(validated),
      });
      return;
    }
    setHandoffDraft({ ...handoffDraft, creating: true, error: null });
    try {
      await rpc.call("createChannelHandoffItem", {
        channelId: channel.id,
        stewardId: validated.stewardId,
        title: validated.title,
        ...(validated.description ? { description: validated.description } : {}),
        ...(validated.messageId ? { messageId: validated.messageId } : {}),
      });
      invalidateStewardScopes(undefined, [
        "channels",
        `channel:${channel.id}`,
        "stewards",
        "items",
        "inbox",
        "console",
      ]);
      setHandoffDraft(null);
      refresh();
    } catch (err) {
      setHandoffDraft((prev) =>
        prev
          ? {
              ...prev,
              creating: false,
              error: err instanceof Error ? err.message : String(err),
            }
          : prev,
      );
    }
  };

  const renderHandoffCard = (item: StewardItemRecord) => {
    const member = memberById.get(item.stewardId);
    const stewardEntry = stewards.find(
      (entry) => entry.steward.id === item.stewardId,
    );
    const displayName =
      member?.stewardName ?? stewardEntry?.steward.name ?? item.stewardId;
    const displaySlug =
      member?.stewardSlug ?? stewardEntry?.steward.slug ?? item.stewardId;
    const displayAvatar =
      member?.stewardAvatar ?? stewardEntry?.steward.avatar ?? null;
    return (
      <Button
        key={item.uid}
        type="button"
        variant="outline"
        className="steward-card-hover h-auto w-full max-w-lg flex-col items-stretch justify-start gap-1.5 rounded-xl p-3 text-left font-normal whitespace-normal"
        onClick={() => handleOpenHandoffItem(item)}
      >
        <span className="flex items-start justify-between gap-2">
          <span className="min-w-0 flex-1 truncate text-xs font-semibold text-foreground">
            {item.title}
          </span>
          <Badge
            variant="outline"
            className={cn(
              channelItemStatePillClass(item.state),
              "h-5 shrink-0 px-1.5 text-[10px]",
            )}
          >
            {t(`state.${item.state}`)}
          </Badge>
        </span>
        <span className="flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
          <StewardAvatar
            name={displayName}
            seed={displaySlug}
            avatar={displayAvatar}
            size="xs"
            status="none"
            motion="reduced"
          />
          <span className="truncate">{displayName}</span>
          <span>·</span>
          <span className="truncate">{t("channel.handoffOpenItem")}</span>
        </span>
        {item.description ? (
          <span className="line-clamp-2 text-[11px] text-muted-foreground">
            {item.description}
          </span>
        ) : null}
      </Button>
    );
  };

  const renderMessage = (message: ChannelMessage) => {
    const handoffItem = message.handoffItemUid
      ? handoffItemByUid.get(message.handoffItemUid)
      : undefined;
    const senderMember = message.senderStewardId
      ? memberById.get(message.senderStewardId)
      : undefined;
    const senderName =
      message.senderName?.trim() ||
      senderMember?.stewardName ||
      message.senderSlug?.trim() ||
      (message.senderKind === "user"
        ? t("channel.me")
        : t("channel.unknownSender"));

    if (message.senderKind === "system") {
      return (
        <div key={message.id} className="flex justify-center">
          <div className="max-w-xl rounded-xl border border-border bg-muted/35 px-3 py-1.5 text-center text-xs text-muted-foreground">
            {message.body}
          </div>
        </div>
      );
    }

    if (message.senderKind === "handoff" && handoffItem) {
      return (
        <div key={message.id} className="flex justify-start">
          {renderHandoffCard(handoffItem)}
        </div>
      );
    }

    if (message.senderKind === "user") {
      return (
        <div key={message.id} className="flex flex-col items-end gap-1.5">
          <div className="max-w-[88%] rounded-2xl bg-foreground px-3.5 py-2.5 text-sm text-background shadow-xs sm:max-w-[78%]">
            <p className="whitespace-pre-wrap break-words">{message.body}</p>
            <div className="mt-1 flex items-center justify-end gap-2 text-[10px] opacity-70">
              <span className="tabular-nums">
                {formatRelativeTime(message.createdAt)}
              </span>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 gap-1 px-2 text-[11px] text-muted-foreground"
              onClick={() => openHandoffDialog(message)}
            >
              <Icon
                name="steward-handoff"
                className="size-3"
                aria-hidden="true"
              />
              <span>{t("channel.handoffAction")}</span>
            </Button>
          </div>
          {handoffItem ? (
            <div className="flex w-full justify-end">
              {renderHandoffCard(handoffItem)}
            </div>
          ) : null}
        </div>
      );
    }

    const stepTag =
      message.stepIndex !== null
        ? t("channel.stepProgress", {
            current: message.stepIndex + 1,
            total: latestRun?.totalSteps ?? message.stepIndex + 1,
          })
        : null;

    return (
      <div key={message.id} className="flex items-start gap-2.5">
        <StewardAvatar
          name={senderName}
          seed={message.senderSlug ?? senderMember?.stewardSlug ?? senderName}
          avatar={senderMember?.stewardAvatar ?? null}
          size="sm"
          status="none"
          motion="reduced"
        />
        <div className="flex min-w-0 max-w-[88%] flex-1 flex-col gap-1.5 sm:max-w-[82%]">
          <div className="rounded-2xl border border-border/80 bg-card px-3.5 py-2.5 shadow-xs">
            <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <span className="truncate text-xs font-semibold text-foreground">
                  {senderName}
                </span>
                {senderMember?.roleLabel ? (
                  <span className="text-[10px] text-muted-foreground">
                    {senderMember.roleLabel}
                  </span>
                ) : null}
                {stepTag ? (
                  <Badge variant="outline" className="h-4 px-1 text-[10px]">
                    {stepTag}
                  </Badge>
                ) : null}
              </div>
              <span className="shrink-0 text-[10px] text-muted-foreground tabular-nums">
                {formatRelativeTime(message.createdAt)}
              </span>
            </div>
            <p className="whitespace-pre-wrap break-words text-sm text-foreground">
              {message.body}
            </p>
            <div className="mt-1.5 flex justify-end">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 gap-1 px-2 text-[11px] text-muted-foreground"
                onClick={() => openHandoffDialog(message)}
              >
                <Icon
                  name="steward-handoff"
                  className="size-3"
                  aria-hidden="true"
                />
                <span>{t("channel.handoffAction")}</span>
              </Button>
            </div>
          </div>
          {handoffItem ? renderHandoffCard(handoffItem) : null}
        </div>
      </div>
    );
  };

  return (
    <div
      ref={setContainerNode}
      data-bb-plugin="steward"
      className="flex h-full min-h-0 flex-col bg-background"
    >
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-background px-2.5 py-2 sm:px-5 sm:py-2.5">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {isCompact ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-9 shrink-0 gap-1 px-2"
              aria-label={t("nav.back")}
              onClick={() => navigate.back({ view: "chats" })}
            >
              <Icon name="ArrowLeft" className="size-4" aria-hidden="true" />
              <span>{t("common.back")}</span>
            </Button>
          ) : null}
          <StewardChannelAvatar
            channelName={channel.name}
            size={isCompact ? 30 : 34}
            members={memberAvatars}
          />
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-1.5">
              <h1 className="truncate text-sm font-semibold text-foreground">
                #{channel.name}
              </h1>
              {channel.paused ? (
                <Badge className="steward-status-pill steward-status-pill-paused h-5 shrink-0 px-1.5 text-[10px]">
                  {t("channel.paused")}
                </Badge>
              ) : null}
            </div>
            <p className="truncate text-[11px] text-muted-foreground">
              {t("channel.membersCount", { count: channel.members.length })}
              {channel.description ? ` · ${channel.description}` : ""}
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={updating !== null}
                className="h-8 gap-1 px-2 text-xs sm:px-2.5"
                aria-label={t("channel.topologyMenu")}
              >
                <Icon name="Layers" className="size-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">
                  {t(`channel.topology.${channel.topology}`)}
                </span>
                <Icon
                  name="ChevronDown"
                  className="size-3 text-muted-foreground"
                  aria-hidden="true"
                />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              data-bb-plugin="steward"
              className="w-48"
            >
              <div className="px-2 py-1 text-[10px] font-medium tracking-wide text-muted-foreground uppercase">
                {t("channel.topologyMenu")}
              </div>
              {TOPOLOGIES.map((topology) => (
                <DropdownMenuItem
                  key={topology}
                  className="justify-between"
                  onSelect={() => void handleTopologyChange(topology)}
                >
                  <span>{t(`channel.topology.${topology}`)}</span>
                  {channel.topology === topology ? (
                    <Icon
                      name="Check"
                      className="size-3.5 shrink-0"
                      aria-hidden="true"
                    />
                  ) : null}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          <Button
            type="button"
            variant={
              presentation === "docked" && settingsDockedOpen
                ? "secondary"
                : "outline"
            }
            size="sm"
            className="h-8 gap-1 px-2 text-xs sm:px-2.5"
            aria-label={t("channel.detailsOpen")}
            onClick={toggleSettings}
          >
            <Icon name="Columns2" className="size-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">{t("channel.details")}</span>
            {channel.handoffItems.length > 0 ? (
              <Badge
                variant="secondary"
                className="h-4 min-w-4 px-1 text-[10px] tabular-nums"
              >
                {channel.handoffItems.length}
              </Badge>
            ) : null}
          </Button>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-8 shrink-0"
                aria-label={t("sidebar.actionsFor", { name: channel.name })}
              >
                <Icon
                  name="MoreHorizontal"
                  className="size-4"
                  aria-hidden="true"
                />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              data-bb-plugin="steward"
              className="w-48"
            >
              <DropdownMenuItem
                disabled={updating !== null}
                onSelect={() => void handleTogglePause()}
              >
                <Icon
                  name={channel.paused ? "Play" : "Pause"}
                  className="size-4"
                  aria-hidden="true"
                />
                <span>
                  {channel.paused
                    ? t("channel.actionResume")
                    : t("channel.actionPause")}
                </span>
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() =>
                  scheduleDeferredOverlayOpen(overlayTimerRef, () =>
                    setQuickSwitchOpen(true),
                  )
                }
              >
                <Icon name="Layers" className="size-4" aria-hidden="true" />
                <span>{t("channel.quickSwitch")}</span>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                className="text-destructive focus:text-destructive"
                onSelect={() =>
                  scheduleDeferredOverlayOpen(overlayTimerRef, () =>
                    setDeleteOpen(true),
                  )
                }
              >
                <Icon name="Trash2" className="size-4" aria-hidden="true" />
                <span>{t("channel.delete")}</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          {latestRun ? (
            <div
              data-steward-channel-stepper=""
              className="shrink-0 border-b border-border bg-muted/25 px-3.5 py-2.5 sm:px-5"
            >
              <div className="mx-auto max-w-3xl space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <Icon
                      name="Layers"
                      className="size-3.5 shrink-0 text-primary"
                      aria-hidden="true"
                    />
                    <Badge variant="secondary" className="h-5 px-1.5 text-[11px]">
                      {t(`channel.topology.${latestRun.topology}`)}
                    </Badge>
                    <span className="truncate text-xs font-medium text-foreground">
                      {channel.activeRun
                        ? t("channel.activeRun")
                        : t("channel.recentRun")}
                    </span>
                    <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
                      {t("channel.stepProgress", {
                        current: Math.min(
                          latestRun.currentStep + 1,
                          Math.max(latestRun.totalSteps, 1),
                        ),
                        total: Math.max(
                          latestRun.totalSteps,
                          latestRun.steps.length,
                        ),
                      })}
                    </span>
                  </div>
                  {latestRun.status === "running" ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 shrink-0 border-destructive/40 px-2 text-[11px] text-destructive"
                      disabled={stopping}
                      onClick={() => void handleStopRun(latestRun)}
                    >
                      <Icon
                        name="X"
                        className="size-3"
                        aria-hidden="true"
                      />
                      <span>
                        {stopping
                          ? t("channel.stopping")
                          : t("channel.stopRunButton")}
                      </span>
                    </Button>
                  ) : (
                    <Badge variant="outline" className="h-5 px-1.5 text-[10px]">
                      {latestRun.status}
                    </Badge>
                  )}
                </div>

                <div className="steward-no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-0.5">
                  {latestRun.steps.map((step) => {
                    const member = memberById.get(step.stewardId);
                    return (
                      <div
                        key={`${latestRun.id}:${step.stewardId}:${step.phase}:${step.startedAt ?? "pending"}:${step.status}`}
                        className={cn(
                          "flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px]",
                          stepPillClass(step.status),
                        )}
                      >
                        <StewardAvatar
                          name={step.stewardName}
                          seed={step.stewardSlug}
                          avatar={member?.stewardAvatar ?? null}
                          size="xs"
                          status="none"
                          motion="reduced"
                        />
                        <span className="font-medium text-foreground">
                          {step.stewardName}
                        </span>
                        <span className="max-w-28 truncate text-muted-foreground">
                          {step.roleLabel}
                        </span>
                        <Icon
                          name={stepStatusIcon(step.status)}
                          className={cn(
                            "size-3 shrink-0",
                            step.status === "running" && "animate-spin",
                          )}
                          aria-hidden="true"
                        />
                        <span className="text-[10px]">
                          {t(stepStatusLabelKey(step.status))}
                        </span>
                      </div>
                    );
                  })}
                </div>

                {latestRun.summary ? (
                  <p className="line-clamp-2 text-[11px] text-muted-foreground">
                    <span className="font-medium text-foreground">
                      {t("channel.runSummary")}:{" "}
                    </span>
                    {latestRun.summary}
                  </p>
                ) : null}
              </div>
            </div>
          ) : null}

          <ScrollArea
            className="min-h-0 flex-1"
            viewportProps={{
              className: "[&>div]:!block [&>div]:!min-w-0 [&>div]:!w-full",
            }}
          >
            <div className="mx-auto max-w-3xl space-y-3 px-3.5 py-4 sm:px-5 sm:py-5">
              {channel.messages.length === 0 ? (
                <EmptyStatePanel className="py-8">
                  {t("channel.emptyMessages")}
                </EmptyStatePanel>
              ) : (
                channel.messages.map((message) => renderMessage(message))
              )}
              <div ref={endRef} />
            </div>
          </ScrollArea>

          <div className="steward-control-surface steward-pb-safe shrink-0 border-t border-border bg-background/95 px-3.5 py-2.5 sm:px-5">
            <div className="mx-auto max-w-3xl space-y-2">
              {channel.paused ? (
                <div
                  role="status"
                  className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-700 dark:text-amber-300"
                >
                  {t("channel.pausedNote")} {t("channel.pausedSendDisabled")}
                </div>
              ) : null}

              {channel.members.length > 0 ? (
                <div className="steward-no-scrollbar flex items-center gap-1.5 overflow-x-auto">
                  {channel.members.map((member) => (
                    <Button
                      key={member.stewardId}
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 shrink-0 gap-1.5 rounded-full px-2 text-[11px]"
                      onClick={() =>
                        setComposerText((prev) =>
                          appendChannelMention(prev, member.stewardSlug),
                        )
                      }
                    >
                      <StewardAvatar
                        name={member.stewardName}
                        seed={member.stewardSlug}
                        avatar={member.stewardAvatar}
                        size="xs"
                        status="none"
                        motion="reduced"
                      />
                      <span>@{member.stewardSlug}</span>
                    </Button>
                  ))}
                </div>
              ) : null}

              <div className="flex items-end gap-2">
                <Textarea
                  rows={2}
                  value={composerText}
                  maxLength={20000}
                  disabled={sending}
                  placeholder={t("channel.postPlaceholder")}
                  aria-label={t("channel.postPlaceholder")}
                  className="min-h-11 flex-1 resize-none"
                  onChange={(event) => setComposerText(event.target.value)}
                  onKeyDown={(event) => {
                    if (
                      isChannelComposerSubmitKey({
                        key: event.key,
                        shiftKey: event.shiftKey,
                        isComposing: event.nativeEvent.isComposing,
                        keyCode:
                          event.nativeEvent.keyCode || event.keyCode || 0,
                      })
                    ) {
                      event.preventDefault();
                      void handleSend();
                    }
                  }}
                />
                <Button
                  type="button"
                  variant="default"
                  size="sm"
                  className="h-10 shrink-0 px-4"
                  disabled={
                    !canSubmitChannelMessage({
                      text: composerText,
                      sending,
                      paused: channel.paused,
                    })
                  }
                  onClick={() => void handleSend()}
                >
                  {sending ? t("common.sending") : t("channel.send")}
                </Button>
              </div>
            </div>
          </div>
        </div>

        <ChannelSettingsDrawer
          key={channel.id}
          channel={channel}
          presentation={presentation}
          dockedOpen={settingsDockedOpen}
          onCloseDocked={() => setSettingsDockedOpen(false)}
          drawerOpen={settingsDrawerOpen}
          onDrawerOpenChange={setSettingsDrawerOpen}
          onRequestNewHandoff={() => openHandoffDialog()}
          onOpenHandoffItem={handleOpenHandoffItem}
          onDeleted={() => setSettingsDrawerOpen(false)}
        />
      </div>

      <Dialog
        open={handoffDraft?.open ?? false}
        onOpenChange={(next) => {
          if (!next && !handoffDraft?.creating) setHandoffDraft(null);
        }}
      >
        <DialogContent
          ref={handoffDialogRef}
          data-bb-plugin="steward"
          className="steward-control-surface max-w-md"
        >
          <DialogHeader>
            <DialogTitle>{t("channel.handoffDialogTitle")}</DialogTitle>
            <DialogDescription>{t("channel.handoffDialogDesc")}</DialogDescription>
          </DialogHeader>
          {handoffDraft ? (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="channel-handoff-assignee">
                  {t("channel.handoffAssigneeLabel")}
                </Label>
                <Select
                  value={handoffDraft.stewardId}
                  disabled={handoffDraft.creating}
                  onValueChange={(value) =>
                    setHandoffDraft({
                      ...handoffDraft,
                      stewardId: value,
                      error: null,
                    })
                  }
                >
                  <SelectTrigger id="channel-handoff-assignee">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {channel.members.map((member) => (
                      <SelectItem
                        key={member.stewardId}
                        value={member.stewardId}
                      >
                        {member.stewardName} ({member.roleLabel || member.stewardSlug})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="channel-handoff-title">
                  {t("channel.handoffTitleLabel")}
                </Label>
                <Input
                  id="channel-handoff-title"
                  value={handoffDraft.title}
                  maxLength={200}
                  disabled={handoffDraft.creating}
                  placeholder={t("channel.handoffTitlePlaceholder")}
                  onChange={(event) =>
                    setHandoffDraft({
                      ...handoffDraft,
                      title: event.target.value,
                      error: null,
                    })
                  }
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="channel-handoff-desc">
                  {t("channel.handoffDescLabel")}
                </Label>
                <Textarea
                  id="channel-handoff-desc"
                  value={handoffDraft.description}
                  rows={3}
                  maxLength={20000}
                  disabled={handoffDraft.creating}
                  className="resize-none"
                  onChange={(event) =>
                    setHandoffDraft({
                      ...handoffDraft,
                      description: event.target.value,
                      error: null,
                    })
                  }
                />
              </div>
              {handoffDraft.error ? (
                <p role="alert" className="text-xs text-destructive">
                  {handoffDraft.error}
                </p>
              ) : null}
            </div>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={handoffDraft?.creating ?? false}
              onClick={() => setHandoffDraft(null)}
            >
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              variant="default"
              disabled={
                (handoffDraft?.creating ?? false) ||
                !(handoffDraft?.title.trim())
              }
              onClick={() => void handleCreateHandoff()}
            >
              {handoffDraft?.creating
                ? t("channel.handoffCreating")
                : t("channel.handoffCreate")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDeleteDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <ConfirmDeleteDialogContent
          title={t("channel.deleteDialogTitle", { name: channel.name })}
          description={t("channel.deleteDialogDesc")}
          confirmLabel={
            deleting ? t("channel.deleting") : t("channel.deleteConfirm")
          }
          pending={deleting}
          onCancel={() => setDeleteOpen(false)}
          onConfirm={() => void handleDeleteChannel()}
        />
      </ConfirmDeleteDialog>

      <LazyQuickSwitchDrawer
        open={quickSwitchOpen}
        onOpenChange={setQuickSwitchOpen}
        activeRoute={{ view: "channel", channelId: channel.id }}
      />
    </div>
  );
}
