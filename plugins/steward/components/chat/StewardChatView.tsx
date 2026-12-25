import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ThreadChat,
  experimental_lazy,
  experimental_showErrorToast,
  type ExperimentalThreadChatMessageAction,
} from "@get-bb/plugin-sdk/app";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@bb-ui/card";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@bb-ui/confirm-delete-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@bb-ui/dropdown-menu";
import { EmptyStatePanel } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { ScrollArea } from "@bb-ui/scroll-area";
import { Skeleton } from "@bb-ui/skeleton";
import { Textarea } from "@bb-ui/textarea";
import { cn } from "../../bb-ui/lib/utils.ts";
import { useContainerWidth } from "../../hooks/use-container-width.ts";
import {
  invalidateStewardScopes,
  optimisticPatchSteward,
  optimisticUpsertChat,
  optimisticUpsertItem,
  useBbHosts,
  useStewardChats,
  useStewardRpcClient,
  useStewardTemplates,
  useStewardsList,
} from "../../hooks/use-steward-data.ts";
import { useStewardNavigate } from "../../hooks/use-steward-navigation.ts";
import { useIsCompactViewport } from "../../hooks/use-steward-viewport.ts";
import { STEWARD_TEMPLATES } from "../../lib/domain/templates.ts";
import type { StewardChatRecord, StewardRecord } from "../../lib/domain/types.ts";
import {
  useStewardI18n,
  type StewardMessageKey,
} from "../../lib/i18n/index.ts";
import {
  attachWindowEscapeGuard,
  cancelDeferredOverlayOpen,
  resolveTopmostActiveDialog,
  scheduleDeferredOverlayOpen,
} from "../../lib/ui/escape-guard.ts";
import {
  readInspectorDockedOpen,
  resolveInspectorPresentation,
  writeInspectorDockedOpen,
  type StewardInspectorPresentation,
  type StewardInspectorTab,
} from "../../lib/ui/inspector.ts";
import type { StewardAppRoute } from "../../lib/ui/route.ts";
import { NewStewardDialog } from "../create/NewStewardDialog.tsx";
import { StewardInspectorPane } from "../inspector/StewardInspectorPane.tsx";
import { StewardAvatar, resolveAvatarStatus } from "../shared/StewardAvatar.tsx";
import { StewardErrorBanner } from "../shared/StewardErrorBanner.tsx";
import { ForwardToChannelDialog } from "../views/ForwardToChannelDialog.tsx";
import { StewardChatTabStrip } from "./StewardChatTabStrip.tsx";

const LazyQuickSwitchDrawer = experimental_lazy(() =>
  import("../mobile/QuickSwitchDrawer.tsx").then((mod) => ({
    default: mod.QuickSwitchDrawer,
  })),
);

const STARTER_PROMPT_KEYS: readonly StewardMessageKey[] = [
  "chat.starterPrompt1",
  "chat.starterPrompt2",
  "chat.starterPrompt3",
];

function ColdStartTemplates() {
  const { t } = useStewardI18n();
  const { templates: remoteTemplates } = useStewardTemplates(true);
  const templates = remoteTemplates.length > 0 ? remoteTemplates : STEWARD_TEMPLATES;
  const [dialogOpen, setDialogOpen] = useState(false);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(null);

  return (
    <ScrollArea
      className="h-full"
      viewportProps={{ className: "[&>div]:!block [&>div]:!min-w-0 [&>div]:!w-full" }}
    >
      <div className="mx-auto flex max-w-3xl flex-col gap-6 px-6 py-10">
        <EmptyStatePanel className="space-y-3 py-8">
          <div className="mx-auto flex size-10 items-center justify-center rounded-xl border border-border bg-card">
            <Icon name="UserRound" className="size-5 text-foreground" aria-hidden="true" />
          </div>
          <div className="space-y-1">
            <h1 className="text-base font-semibold text-foreground">
              {t("chats.coldStartTitle")}
            </h1>
            <p className="mx-auto max-w-md text-sm text-muted-foreground">
              {t("chats.coldStartHint")}
            </p>
          </div>
          <Button
            type="button"
            variant="default"
            onClick={() => {
              setSelectedTemplateId(null);
              setDialogOpen(true);
            }}
          >
            <Icon name="Plus" className="size-4" aria-hidden="true" />
            <span>{t("chats.createCustom")}</span>
          </Button>
        </EmptyStatePanel>

        <div className="space-y-2">
          <h2 className="text-xs font-medium text-muted-foreground">
            {t("chats.startFromTemplate")}
          </h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {templates.map((tpl) => (
              <Card
                key={tpl.id}
                role="button"
                tabIndex={0}
                onClick={() => {
                  setSelectedTemplateId(tpl.id);
                  setDialogOpen(true);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    setSelectedTemplateId(tpl.id);
                    setDialogOpen(true);
                  }
                }}
                className="cursor-pointer transition-colors outline-none hover:bg-accent/50 focus-visible:ring-1 focus-visible:ring-ring"
              >
                <CardHeader className="pb-2">
                  <div className="flex items-center gap-2.5">
                    <StewardAvatar name={tpl.name} avatar={tpl.avatar} size="md" />
                    <div className="min-w-0 flex-1">
                      <CardTitle className="truncate text-sm">{tpl.name}</CardTitle>
                      <Badge variant="outline" className="mt-0.5">
                        {tpl.folderName}
                      </Badge>
                    </div>
                  </div>
                </CardHeader>
                <CardContent className="pt-0">
                  <CardDescription className="line-clamp-3 text-xs">
                    {tpl.tagline}
                  </CardDescription>
                </CardContent>
              </Card>
            ))}
          </div>
        </div>

        <NewStewardDialog
          open={dialogOpen}
          onOpenChange={setDialogOpen}
          initialTemplateId={selectedTemplateId}
          initialExpandTemplates={Boolean(selectedTemplateId)}
        />
      </div>
    </ScrollArea>
  );
}

function ZeroThreadWelcomeHero({
  steward,
  chat,
  needsYouCount,
  activeChatCount,
  onStarted,
}: {
  readonly steward: StewardRecord;
  readonly chat: StewardChatRecord;
  readonly needsYouCount: number;
  readonly activeChatCount: number;
  readonly onStarted: (updatedChat: StewardChatRecord) => void;
}) {
  const { t } = useStewardI18n();
  const rpc = useStewardRpcClient();
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);

  const sendMessage = async (rawText: string) => {
    const text = rawText.trim();
    if (!text || sending) return;
    setSending(true);
    try {
      const result = await rpc.call("sendChatMessage", {
        stewardId: steward.id,
        chatId: chat.id,
        text,
      });
      optimisticUpsertChat(result.chat);
      invalidateStewardScopes(steward.id, ["chats", "stewards"]);
      setDraft("");
      onStarted(result.chat);
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: t("chats.couldNotStart"),
      });
    } finally {
      setSending(false);
    }
  };

  return (
    <ScrollArea
      className="h-full"
      viewportProps={{ className: "[&>div]:!block [&>div]:!min-w-0 [&>div]:!w-full" }}
    >
      <div className="mx-auto flex max-w-2xl flex-col gap-5 px-6 py-10">
        <div className="flex items-start gap-3.5">
          <StewardAvatar
            name={steward.name}
            avatar={steward.avatar}
            symbol={steward.avatarSymbol ?? null}
            color={steward.avatarColor ?? null}
            status={resolveAvatarStatus({
              needsYouCount,
              activeChatCount,
              paused: steward.paused,
            })}
            size="lg"
          />
          <div className="min-w-0 flex-1 space-y-1">
            <h1 className="text-lg font-semibold text-foreground">{steward.name}</h1>
            <p className="text-sm text-muted-foreground">
              {steward.tagline || `${steward.providerId} / ${steward.model}`}
            </p>
          </div>
        </div>

        <div className="grid gap-2">
          {STARTER_PROMPT_KEYS.map((key) => {
            const prompt = t(key);
            return (
              <Button
                key={key}
                type="button"
                variant="outline"
                disabled={sending}
                className="h-auto justify-start whitespace-normal px-3 py-2.5 text-left"
                onClick={() => void sendMessage(prompt)}
              >
                <Icon
                  name="Star"
                  className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                  aria-hidden="true"
                />
                <span>{prompt}</span>
              </Button>
            );
          })}
        </div>

        <Card>
          <CardContent className="space-y-3 pt-4">
            <Textarea
              value={draft}
              rows={4}
              disabled={sending}
              placeholder={t("chat.messagePlaceholder", { name: steward.name })}
              aria-label={t("chat.messageAria", { name: steward.name })}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault();
                  void sendMessage(draft);
                }
              }}
            />
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-muted-foreground">
                {t("chat.sendHint")}
              </span>
              <Button
                type="button"
                variant="default"
                size="sm"
                disabled={sending || !draft.trim()}
                onClick={() => void sendMessage(draft)}
              >
                <Icon name="ArrowRight" className="size-3.5" aria-hidden="true" />
                <span>{sending ? t("common.sending") : t("common.send")}</span>
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    </ScrollArea>
  );
}

export function StewardChatView({
  route,
}: {
  readonly route: Extract<StewardAppRoute, { readonly view: "steward" }>;
}) {
  const { t } = useStewardI18n();
  const { stewards, loading, error, refresh } = useStewardsList();
  const navigate = useStewardNavigate();
  const isCompact = useIsCompactViewport();
  const rpc = useStewardRpcClient();
  const { hosts } = useBbHosts();

  const activeSummary = useMemo(() => {
    if (stewards.length === 0) return null;
    if (!route.slug) return stewards[0] ?? null;
    return stewards.find((entry) => entry.steward.slug === route.slug) ?? stewards[0] ?? null;
  }, [stewards, route.slug]);

  const activeStewardId = activeSummary?.steward.id ?? null;

  const {
    chats,
    loading: chatsLoading,
    error: chatsError,
    refresh: refreshChats,
  } = useStewardChats(activeStewardId, Boolean(activeSummary));

  const [containerRef, containerWidth] = useContainerWidth();
  const rootElementRef = useRef<HTMLDivElement | null>(null);
  const setContainerNode = useCallback(
    (node: HTMLDivElement | null) => {
      rootElementRef.current = node;
      containerRef(node);
    },
    [containerRef],
  );
  const presentation = resolveInspectorPresentation(containerWidth, isCompact);
  const prevPresentationRef = useRef<StewardInspectorPresentation | null>(null);
  const overlayTimerRef = useRef<number | null>(null);

  const [dockedOpen, setDockedOpen] = useState<boolean>(() =>
    readInspectorDockedOpen(),
  );
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<StewardInspectorTab>("items");
  const [avatarStudioNonce, setAvatarStudioNonce] = useState(0);
  const [forwardQuote, setForwardQuote] = useState<string | null>(null);
  const [quickSwitchOpen, setQuickSwitchOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [topicCreating, setTopicCreating] = useState(false);

  useEffect(() => {
    writeInspectorDockedOpen(dockedOpen);
  }, [dockedOpen]);

  useEffect(() => {
    return () => cancelDeferredOverlayOpen(overlayTimerRef);
  }, []);

  // Transfer open state cleanly across the 900px container breakpoint and
  // clear stale flags for the now-inactive presentation.
  useEffect(() => {
    if (containerWidth <= 0) return;
    const prev = prevPresentationRef.current;
    if (prev === null) {
      prevPresentationRef.current = presentation;
      if (presentation === "docked" && drawerOpen) {
        setDockedOpen(true);
        setDrawerOpen(false);
      }
      return;
    }
    if (prev === presentation) return;
    prevPresentationRef.current = presentation;
    if (presentation === "drawer") {
      setDrawerOpen(dockedOpen);
    } else {
      setDockedOpen(drawerOpen);
      setDrawerOpen(false);
    }
  }, [containerWidth, presentation, dockedOpen, drawerOpen]);

  useEffect(() => {
    if (!activeSummary) return;
    if (!route.slug || !stewards.some((entry) => entry.steward.slug === route.slug)) {
      navigate.toSteward(activeSummary.steward.slug, null, {
        replace: true,
        recordSource: false,
      });
    }
  }, [activeSummary, route.slug, stewards, navigate]);

  useEffect(() => {
    if (!deleteOpen) return;
    return attachWindowEscapeGuard(
      () => resolveTopmostActiveDialog() ?? rootElementRef.current,
      () => {
        if (!deleting) setDeleteOpen(false);
      },
    );
  }, [deleteOpen, deleting]);

  const activeChat = useMemo(() => {
    if (chats.length === 0) return null;
    if (route.chatId) {
      const matched = chats.find((chat) => chat.id === route.chatId);
      if (matched) return matched;
    }
    return chats.find((chat) => chat.kind === "home") ?? chats[0];
  }, [chats, route.chatId]);

  const messageActions = useMemo<readonly ExperimentalThreadChatMessageAction[]>(() => {
    if (!activeSummary || !activeChat) return [];
    const stewardId = activeSummary.steward.id;
    const originChatId = activeChat.id;
    return [
      {
        id: "create-steward-item",
        title: t("chats.convertToItem"),
        icon: "MessageSquarePlus",
        experimental_item: ({ message }) => {
          const rawText = message.text.trim();
          if (!rawText) return null;
          return {
            label: t("chats.convertToItem"),
            icon: "MessageSquarePlus",
            run: async () => {
              const firstLine = rawText.split(/\r?\n/)[0]?.trim() || "Follow up";
              const title =
                firstLine.length > 120 ? `${firstLine.slice(0, 117)}…` : firstLine;
              try {
                const { item } = await rpc.call("createItem", {
                  stewardId,
                  title,
                  description: rawText.slice(0, 4_000),
                  state: "planned",
                  originChatId,
                });
                optimisticUpsertItem(item);
                invalidateStewardScopes(stewardId, ["items", "stewards"]);
                navigate.toInbox("active");
              } catch (err) {
                experimental_showErrorToast({
                  error: err,
                  fallbackMessage: t("chats.couldNotCreateItem"),
                });
              }
            },
          };
        },
      },
      {
        id: "forward-to-channel",
        title: t("chats.forwardToChannel"),
        icon: "ArrowRight",
        experimental_item: ({ message }) => {
          const rawText = message.text.trim();
          if (!rawText) return null;
          return {
            label: t("chats.forwardToChannel"),
            icon: "ArrowRight",
            run: () => {
              setForwardQuote(rawText);
            },
          };
        },
      },
    ];
  }, [activeSummary, activeChat, rpc, navigate, t]);

  const handleAvatarStudioNonceHandled = useCallback(() => {
    setAvatarStudioNonce(0);
  }, []);

  const handleRequestOpenInspector = useCallback(() => {
    if (containerWidth > 0) {
      if (presentation === "docked") {
        setDockedOpen(true);
        setDrawerOpen(false);
      } else {
        setDrawerOpen(true);
      }
      return;
    }
    setDockedOpen(true);
    setDrawerOpen(true);
  }, [containerWidth, presentation]);

  const handleCollapseDocked = useCallback(() => {
    setDockedOpen(false);
  }, []);

  const openInspector = (tab: StewardInspectorTab) => {
    setActiveTab(tab);
    if (presentation === "docked") {
      setDockedOpen(true);
    } else {
      setDrawerOpen(true);
    }
  };

  const toggleInspector = () => {
    if (presentation === "docked") {
      setDockedOpen((prev) => !prev);
    } else {
      setDrawerOpen((prev) => !prev);
    }
  };

  if (loading && stewards.length === 0) {
    return (
      <div className="space-y-3 p-6">
        <Skeleton className="h-9 w-56" />
        <Skeleton className="h-48 w-full" />
      </div>
    );
  }

  if (error && stewards.length === 0) {
    return (
      <div className="p-6">
        <StewardErrorBanner
          title={t("chats.loadError")}
          message={error}
          onRetry={refresh}
        />
      </div>
    );
  }

  if (!activeSummary) {
    return <ColdStartTemplates />;
  }

  const { steward, now } = activeSummary;
  const activeStatus = resolveAvatarStatus({
    needsYouCount: now.needsYouCount,
    activeChatCount: now.activeChatCount,
    paused: steward.paused,
  });
  const host =
    hosts.find((entry) => entry.id === steward.hostId) ??
    hosts.find((entry) => entry.isPrimary) ??
    null;
  const hostLabel = host?.name ?? t("inspector.machineAuto");
  const hostDotClass =
    host && !host.connected ? "bg-amber-500" : "bg-emerald-500";
  const statusLabel = steward.paused
    ? t("steward.paused")
    : now.needsYouCount > 0
      ? t("state.needs_you")
      : now.activeChatCount > 0
        ? t("state.working")
        : t("steward.idle");
  const subtitle =
    [steward.folderName?.trim(), steward.tagline.trim()]
      .filter((entry): entry is string => Boolean(entry))
      .join(" · ") || `${steward.providerId} / ${steward.model}`;

  const handleCreateTopic = async () => {
    if (topicCreating) return;
    setTopicCreating(true);
    try {
      const { chat } = await rpc.call("createTopicChat", {
        stewardId: steward.id,
        title: t("chats.newTopic"),
      });
      optimisticUpsertChat(chat);
      invalidateStewardScopes(steward.id, ["chats", "stewards"]);
      navigate.toSteward(steward.slug, chat.id);
    } catch (err) {
      experimental_showErrorToast({
        error: err,
        fallbackMessage: t("common.error"),
      });
    } finally {
      setTopicCreating(false);
    }
  };

  const handleTogglePause = async () => {
    const nextPaused = !steward.paused;
    optimisticPatchSteward(steward.id, { paused: nextPaused });
    try {
      const result = await rpc.call("updateSteward", {
        stewardId: steward.id,
        paused: nextPaused,
      });
      optimisticPatchSteward(steward.id, result.steward);
      invalidateStewardScopes(steward.id, ["stewards"]);
    } catch (err) {
      optimisticPatchSteward(steward.id, { paused: steward.paused });
      experimental_showErrorToast({
        error: err,
        fallbackMessage: t("common.error"),
      });
    }
  };

  const handleDeleteSteward = async () => {
    if (deleting) return;
    setDeleting(true);
    try {
      await rpc.call("deleteSteward", { stewardId: steward.id });
      const remaining = stewards.filter((entry) => entry.steward.id !== steward.id);
      setDeleteOpen(false);
      invalidateStewardScopes(undefined, ["stewards"]);
      if (remaining[0]) {
        navigate.toSteward(remaining[0].steward.slug, null, { replace: true });
      } else {
        navigate.toInbox("needs_you", { replace: true });
      }
    } catch (err) {
      experimental_showErrorToast({
        error: err,
        fallbackMessage: t("common.error"),
      });
    } finally {
      setDeleting(false);
    }
  };

  const renderStewardMenu = () => (
    <DropdownMenuContent align="end" data-bb-plugin="steward" className="w-48">
      <DropdownMenuItem disabled={topicCreating} onSelect={() => void handleCreateTopic()}>
        <Icon name="MessageSquarePlus" className="size-4" aria-hidden="true" />
        <span>{t("chat.newTopic")}</span>
      </DropdownMenuItem>
      <DropdownMenuItem
        onSelect={() =>
          scheduleDeferredOverlayOpen(overlayTimerRef, () =>
            setQuickSwitchOpen(true),
          )
        }
      >
        <Icon name="Layers" className="size-4" aria-hidden="true" />
        <span>{t("chat.quickSwitch")}</span>
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => void handleTogglePause()}>
        <Icon
          name={steward.paused ? "Play" : "Pause"}
          className="size-4"
          aria-hidden="true"
        />
        <span>{steward.paused ? t("steward.resume") : t("steward.pause")}</span>
      </DropdownMenuItem>
      <DropdownMenuItem
        onSelect={() =>
          scheduleDeferredOverlayOpen(overlayTimerRef, () => {
            openInspector("config");
            setAvatarStudioNonce((prev) => prev + 1);
          })
        }
      >
        <Icon name="Palette" className="size-4" aria-hidden="true" />
        <span>{t("chat.openAvatarStudio")}</span>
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
        <span>{t("chat.deleteSteward")}</span>
      </DropdownMenuItem>
    </DropdownMenuContent>
  );

  const inspector = (
    <StewardInspectorPane
      key={steward.id}
      summary={activeSummary}
      presentation={presentation}
      isCompact={isCompact}
      dockedOpen={dockedOpen}
      onCollapseDocked={handleCollapseDocked}
      drawerOpen={drawerOpen}
      onDrawerOpenChange={setDrawerOpen}
      activeTab={activeTab}
      onActiveTabChange={setActiveTab}
      onRequestOpen={handleRequestOpenInspector}
      avatarStudioNonce={avatarStudioNonce}
      onAvatarStudioNonceHandled={handleAvatarStudioNonceHandled}
    />
  );

  return (
    <div
      ref={setContainerNode}
      data-bb-plugin="steward"
      className="flex h-full min-h-0 w-full flex-col bg-background"
    >
      {isCompact ? (
        <div className="flex shrink-0 items-center gap-1.5 border-b border-border bg-background/95 px-2 py-1.5 backdrop-blur-sm">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-9 shrink-0"
            aria-label={t("chats.mobileBack")}
            onClick={() => navigate.back({ view: "chats" })}
          >
            <Icon name="ArrowLeft" className="size-4" aria-hidden="true" />
          </Button>
          <StewardAvatar
            name={steward.name}
            seed={steward.slug}
            avatar={steward.avatar}
            symbol={steward.avatarSymbol ?? null}
            color={steward.avatarColor ?? null}
            status={activeStatus}
            size={28}
            motion="reduced"
          />
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-auto min-w-0 flex-1 flex-col items-start gap-0 px-1 py-0.5 text-left font-normal hover:bg-accent/50"
            onClick={() => openInspector("config")}
          >
            <span className="flex w-full min-w-0 items-center gap-1.5">
              <span className="truncate text-sm font-medium text-foreground">
                {steward.name}
              </span>
              {now.needsYouCount > 0 ? (
                <Badge className="steward-status-pill steward-status-pill-needs_you h-4 px-1 text-[10px] tabular-nums">
                  {now.needsYouCount}
                </Badge>
              ) : null}
            </span>
            <span className="flex w-full min-w-0 items-center gap-1 text-[10px] text-muted-foreground">
              <span
                aria-hidden="true"
                className={cn("size-1.5 shrink-0 rounded-full", hostDotClass)}
              />
              <span className="truncate">
                {steward.providerId} / {steward.model}
              </span>
            </span>
          </Button>
          <Button
            type="button"
            variant={drawerOpen ? "secondary" : "outline"}
            size="icon"
            className="relative size-9 shrink-0"
            aria-label={t("inspector.toggle")}
            onClick={toggleInspector}
          >
            <Icon name="Columns2" className="size-4" aria-hidden="true" />
            {now.needsYouCount > 0 ? (
              <span className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-500 px-1 text-[10px] leading-none font-semibold text-white">
                {now.needsYouCount}
              </span>
            ) : null}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t("sidebar.actionsFor", { name: steward.name })}
                className="size-9 shrink-0"
              >
                <Icon name="MoreHorizontal" className="size-4" aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            {renderStewardMenu()}
          </DropdownMenu>
        </div>
      ) : (
        <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-border bg-background px-4">
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <StewardAvatar
              name={steward.name}
              seed={steward.slug}
              avatar={steward.avatar}
              symbol={steward.avatarSymbol ?? null}
              color={steward.avatarColor ?? null}
              status={activeStatus}
              size={36}
            />
            <div className="min-w-0 flex-1">
              <h1 className="truncate text-sm leading-tight font-semibold text-foreground">
                {steward.name}
              </h1>
              <p className="truncate text-xs leading-tight text-muted-foreground">
                {subtitle}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="flex h-8 max-w-[340px] gap-1.5 px-2.5 text-xs font-normal"
              aria-label={t("inspector.modelLabel")}
              onClick={() => openInspector("config")}
            >
              <span
                aria-hidden="true"
                className={cn("size-2 shrink-0 rounded-full", hostDotClass)}
              />
              <span className="max-w-[96px] shrink-0 truncate text-muted-foreground">
                {hostLabel}
              </span>
              <span className="text-muted-foreground/60">·</span>
              <span className="min-w-0 truncate font-medium text-foreground">
                {steward.providerId} / {steward.model}
              </span>
              <span className="text-muted-foreground/60">·</span>
              <span className="shrink-0 text-muted-foreground">{statusLabel}</span>
            </Button>

            <Button
              type="button"
              variant={
                presentation === "docked" && dockedOpen ? "secondary" : "outline"
              }
              size="sm"
              className="h-8 gap-1.5 text-xs"
              onClick={toggleInspector}
            >
              <Icon name="Columns2" className="size-3.5" aria-hidden="true" />
              <span>
                {presentation === "docked" && dockedOpen
                  ? t("inspector.collapse")
                  : t("inspector.toggle")}
              </span>
              {now.needsYouCount > 0 ? (
                <Badge className="steward-status-pill steward-status-pill-needs_you h-4 min-w-4 px-1 text-[10px] tabular-nums">
                  {now.needsYouCount}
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
                  aria-label={t("sidebar.actionsFor", { name: steward.name })}
                >
                  <Icon name="MoreHorizontal" className="size-4" aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              {renderStewardMenu()}
            </DropdownMenu>
          </div>
        </header>
      )}

      <StewardChatTabStrip
        key={steward.id}
        steward={steward}
        chats={chats}
        activeChatId={activeChat?.id ?? null}
      />

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          {chatsLoading && !activeChat ? (
            <div className="space-y-3 p-6">
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-32 w-full" />
            </div>
          ) : chatsError && !activeChat ? (
            <div className="p-6">
              <StewardErrorBanner
                title={t("chats.couldNotLoad")}
                message={chatsError}
                onRetry={refreshChats}
              />
            </div>
          ) : !activeChat ? (
            <div className="p-6">
              <EmptyStatePanel>
                {t("chats.homeNotReady", { name: steward.name })}
              </EmptyStatePanel>
            </div>
          ) : activeChat.threadId ? (
            <ThreadChat
              key={activeChat.threadId}
              threadId={activeChat.threadId}
              permissionPolicy="editable"
              layout="contained"
              experimental_messageActions={messageActions}
              className="h-full"
            />
          ) : (
            <ZeroThreadWelcomeHero
              key={[steward.id, activeChat.id].join(":")}
              steward={steward}
              chat={activeChat}
              needsYouCount={now.needsYouCount}
              activeChatCount={now.activeChatCount}
              onStarted={() => refreshChats()}
            />
          )}
        </div>

        {inspector}
      </div>

      <ForwardToChannelDialog
        open={forwardQuote !== null}
        onOpenChange={(open) => {
          if (!open) setForwardQuote(null);
        }}
        quoteText={forwardQuote ?? ""}
        fromStewardId={steward.id}
      />

      <LazyQuickSwitchDrawer
        open={quickSwitchOpen}
        onOpenChange={setQuickSwitchOpen}
        activeRoute={{
          view: "steward",
          slug: steward.slug,
          chatId: activeChat && activeChat.kind !== "home" ? activeChat.id : null,
          legacy: false,
        }}
      />

      <ConfirmDeleteDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <ConfirmDeleteDialogContent
          title={t("sidebar.deleteTitle", { name: steward.name })}
          description={t("sidebar.deleteDesc")}
          confirmLabel={
            deleting ? t("sidebar.deleting") : t("sidebar.deleteConfirm")
          }
          pending={deleting}
          onCancel={() => setDeleteOpen(false)}
          onConfirm={() => void handleDeleteSteward()}
        />
      </ConfirmDeleteDialog>
    </div>
  );
}
