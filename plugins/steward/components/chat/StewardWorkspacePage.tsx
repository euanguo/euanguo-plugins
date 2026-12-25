import { useEffect, useMemo, useRef, useState } from "react";
import {
  ThreadChat,
  experimental_lazy,
  experimental_showErrorToast,
  type ExperimentalThreadChatMessageAction,
  type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@bb-ui/card";
import { EmptyStatePanel } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { ScrollArea } from "@bb-ui/scroll-area";
import { Skeleton } from "@bb-ui/skeleton";
import { Textarea } from "@bb-ui/textarea";
import {
  invalidateStewardScopes,
  optimisticUpsertChat,
  optimisticUpsertItem,
  useBbHosts,
  useChannelsList,
  useStewardChats,
  useStewardRpcClient,
  useStewardSettings,
  useStewardTemplates,
  useStewardsList,
} from "../../hooks/use-steward-data.ts";
import { useStewardNavigate } from "../../hooks/use-steward-navigation.ts";
import { useIsCompactViewport } from "../../hooks/use-steward-viewport.ts";
import { STEWARD_TEMPLATES } from "../../lib/domain/templates.ts";
import type { StewardChatRecord, StewardRecord } from "../../lib/domain/types.ts";
import { useStewardI18n } from "../../lib/i18n/index.ts";
import {
  readLastVisitedRoute,
  recordLastVisitedRoute,
} from "../../lib/ui/nav-history.ts";
import {
  consumePendingInspectorIntentForSteward,
  peekPendingInspectorIntent,
  subscribePendingInspectorIntent,
  type PendingStewardInspectorIntent,
  type StewardSettingsSubpage,
} from "../../lib/ui/panel-tabs.ts";
import {
  isStewardTopLevelRoute,
  parseStewardRoute,
  type StewardAppRoute,
} from "../../lib/ui/route.ts";
import { NewStewardDialog } from "../create/NewStewardDialog.tsx";
import { MobileNavBar } from "../mobile/MobileNavBar.tsx";
import { StewardAvatar, resolveAvatarStatus } from "../shared/StewardAvatar.tsx";
import { StewardErrorBanner } from "../shared/StewardErrorBanner.tsx";
import { ForwardToChannelDialog } from "../views/ForwardToChannelDialog.tsx";
import { StewardChatTabStrip } from "./StewardChatTabStrip.tsx";

const LazyChatsView = experimental_lazy(() =>
  import("../mobile/ChatsView.tsx").then((mod) => ({
    default: mod.ChatsView,
  })),
);

const LazyInboxView = experimental_lazy(() =>
  import("../views/InboxView.tsx").then((mod) => ({
    default: mod.InboxView,
  })),
);

const LazyRoutinesView = experimental_lazy(() =>
  import("../views/RoutinesView.tsx").then((mod) => ({
    default: mod.RoutinesView,
  })),
);

const LazyConsoleView = experimental_lazy(() =>
  import("../views/ConsoleView.tsx").then((mod) => ({
    default: mod.ConsoleView,
  })),
);

const LazyChannelBridgeView = experimental_lazy(() =>
  import("../views/ChannelBridgeView.tsx").then((mod) => ({
    default: mod.ChannelBridgeView,
  })),
);

const LazyStewardSettingsView = experimental_lazy(() =>
  import("../settings/StewardSettingsView.tsx").then((mod) => ({
    default: mod.StewardSettingsView,
  })),
);

const LazyStewardItemPane = experimental_lazy(() =>
  import("../items/StewardItemPane.tsx").then((mod) => ({
    default: mod.StewardItemPane,
  })),
);

const STARTER_PROMPTS = [
  "Give me a concise status check and list what needs my input first.",
  "Help me set up our core working rules and save durable preferences to memory.",
  "Create a short plan for the top 3 items we should track this week.",
] as const;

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
          {STARTER_PROMPTS.map((prompt) => (
            <Button
              key={prompt}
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
          ))}
        </div>

        <Card>
          <CardContent className="space-y-3 pt-4">
            <Textarea
              value={draft}
              rows={4}
              disabled={sending}
              placeholder={`Message ${steward.name}…`}
              aria-label={`Message ${steward.name}`}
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
                Press Cmd/Ctrl + Enter to send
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

function StewardChatWorkspace({
  route,
}: {
  readonly route: Extract<StewardAppRoute, { readonly view: "steward" }>;
}) {
  const { t } = useStewardI18n();
  const { stewards, loading, error, refresh } = useStewardsList();
  const navigate = useStewardNavigate();
  const isCompact = useIsCompactViewport();
  const rpc = useStewardRpcClient();
  const [forwardQuote, setForwardQuote] = useState<string | null>(null);
  const [inspectorOverlay, setInspectorOverlay] = useState<
    | { readonly kind: "settings"; readonly subpage: StewardSettingsSubpage | null }
    | { readonly kind: "item"; readonly uid: string }
    | null
  >(null);

  const activeSummary = useMemo(() => {
    if (stewards.length === 0) return null;
    if (!route.slug) return stewards[0] ?? null;
    return stewards.find((entry) => entry.steward.slug === route.slug) ?? stewards[0] ?? null;
  }, [stewards, route.slug]);

  const {
    chats,
    loading: chatsLoading,
    error: chatsError,
    refresh: refreshChats,
  } = useStewardChats(activeSummary?.steward.id ?? null, Boolean(activeSummary));

  const activeStewardId = activeSummary?.steward.id ?? null;
  const activeStewardSlug = activeSummary?.steward.slug ?? null;
  const overlayResetKey = `${activeStewardId ?? ""}:${route.chatId ?? ""}`;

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
    if (!overlayResetKey) return;
    setInspectorOverlay(null);
  }, [overlayResetKey]);

  // Consume message-card inspector/item intents (item UID / memory settings)
  // for this steward. Wave D's embedded inspector replaces this lightweight
  // Wave C overlay while reusing the exact same intent queue.
  useEffect(() => {
    if (!activeStewardId || !activeStewardSlug) return;
    const stewardKey = { id: activeStewardId, slug: activeStewardSlug };
    const applyIntent = (intent: PendingStewardInspectorIntent) => {
      if (intent.itemUid) {
        setInspectorOverlay({ kind: "item", uid: intent.itemUid });
      } else if (intent.openSettings) {
        setInspectorOverlay({ kind: "settings", subpage: intent.openSettings });
      }
    };
    const pending = peekPendingInspectorIntent();
    if (pending) {
      const consumed = consumePendingInspectorIntentForSteward(stewardKey);
      if (consumed) applyIntent(consumed);
    }
    return subscribePendingInspectorIntent((intent) => {
      if (!intent) return;
      const consumed = consumePendingInspectorIntentForSteward(stewardKey);
      if (consumed) applyIntent(consumed);
    });
  }, [activeStewardId, activeStewardSlug]);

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

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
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
            avatar={steward.avatar}
            symbol={steward.avatarSymbol ?? null}
            color={steward.avatarColor ?? null}
            status={resolveAvatarStatus({
              needsYouCount: now.needsYouCount,
              activeChatCount: now.activeChatCount,
              paused: steward.paused,
            })}
            size="sm"
          />
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
            {steward.name}
          </span>
          {now.needsYouCount > 0 ? (
            <Badge className="steward-status-pill steward-status-pill-needs_you h-5 px-1.5 text-[10px] tabular-nums">
              {now.needsYouCount}
            </Badge>
          ) : null}
        </div>
      ) : null}

      <StewardChatTabStrip
        steward={steward}
        chats={chats}
        activeChatId={activeChat?.id ?? null}
      />

      <div className="min-h-0 flex-1">
        {inspectorOverlay?.kind === "settings" ? (
          <LazyStewardSettingsView
            steward={steward}
            initialSubpage={inspectorOverlay.subpage}
            enabled
            onExit={() => setInspectorOverlay(null)}
          />
        ) : inspectorOverlay?.kind === "item" ? (
          <LazyStewardItemPane
            key={inspectorOverlay.uid}
            steward={steward}
            uid={inspectorOverlay.uid}
            orderedUids={[inspectorOverlay.uid]}
            onStep={(nextUid) =>
              setInspectorOverlay({ kind: "item", uid: nextUid })
            }
            onBack={() => setInspectorOverlay(null)}
          />
        ) : chatsLoading && !activeChat ? (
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
            steward={steward}
            chat={activeChat}
            needsYouCount={now.needsYouCount}
            activeChatCount={now.activeChatCount}
            onStarted={() => refreshChats()}
          />
        )}
      </div>

      <ForwardToChannelDialog
        open={forwardQuote !== null}
        onOpenChange={(open) => {
          if (!open) setForwardQuote(null);
        }}
        quoteText={forwardQuote ?? ""}
        fromStewardId={steward.id}
      />
    </div>
  );
}

function RootLanding({ compact }: { readonly compact: boolean }) {
  const { t } = useStewardI18n();
  const navigate = useStewardNavigate();
  const { stewards, loading, error, refresh } = useStewardsList();
  const { channels, loading: channelsLoading } = useChannelsList({
    pauseWhenHidden: false,
  });
  const redirectedRef = useRef(false);

  useEffect(() => {
    if (loading || error || redirectedRef.current) return;
    const lastTarget = readLastVisitedRoute();
    if (
      lastTarget?.view === "channel" &&
      channelsLoading &&
      channels.length === 0
    ) {
      return;
    }
    redirectedRef.current = true;
    if (compact) {
      navigate.toChats({ replace: true, recordSource: false });
      return;
    }
    const needsYou = stewards.reduce(
      (sum, entry) => sum + entry.now.needsYouCount,
      0,
    );
    if (needsYou > 0) {
      navigate.toInbox("needs_you", { replace: true, recordSource: false });
      return;
    }
    if (
      lastTarget?.view === "steward" &&
      lastTarget.slug &&
      stewards.some((entry) => entry.steward.slug === lastTarget.slug)
    ) {
      navigate.toSteward(lastTarget.slug, lastTarget.chatId ?? undefined, {
        replace: true,
        recordSource: false,
      });
      return;
    }
    if (
      lastTarget?.view === "channel" &&
      lastTarget.channelId &&
      channels.some((channel) => channel.id === lastTarget.channelId)
    ) {
      navigate.toChannel(lastTarget.channelId, {
        replace: true,
        recordSource: false,
      });
      return;
    }
    navigate.toInbox("needs_you", { replace: true, recordSource: false });
  }, [loading, error, stewards, compact, navigate, channels, channelsLoading]);

  if (error) {
    return (
      <div className="p-6">
        <StewardErrorBanner
          title={t("common.error")}
          message={error}
          onRetry={refresh}
        />
      </div>
    );
  }

  return (
    <div className="space-y-3 p-6">
      <Skeleton className="h-9 w-56" />
      <Skeleton className="h-48 w-full" />
    </div>
  );
}

export function StewardWorkspacePage({ subPath }: PluginNavPanelProps) {
  const route = useMemo(() => parseStewardRoute(subPath), [subPath]);
  const navigate = useStewardNavigate();
  const isCompact = useIsCompactViewport();
  const { stewards } = useStewardsList();
  const { settings } = useStewardSettings();
  const { hosts } = useBbHosts();

  useEffect(() => {
    navigate.setActive(route);
  }, [route, navigate]);

  useEffect(() => {
    if (route.view === "steward" && route.slug) {
      recordLastVisitedRoute(route);
    } else if (route.view === "channel" && route.channelId) {
      recordLastVisitedRoute(route);
    }
  }, [route]);

  const needsYouCount = useMemo(
    () => stewards.reduce((sum, entry) => sum + entry.now.needsYouCount, 0),
    [stewards],
  );
  const unseenTotal = useMemo(
    () => stewards.reduce((sum, entry) => sum + entry.now.unseenCount, 0),
    [stewards],
  );
  const consoleAlert =
    Boolean(settings?.globalPaused) || hosts.some((host) => !host.connected);

  const isRootRoute =
    route.view === "root" || (route.view === "steward" && route.slug === null);

  let content: React.ReactNode;
  if (isRootRoute) {
    content = <RootLanding compact={isCompact} />;
  } else if (route.view === "chats") {
    content = <LazyChatsView needsYouCount={needsYouCount} />;
  } else if (route.view === "inbox") {
    content = <LazyInboxView tab={route.tab} />;
  } else if (route.view === "routines") {
    content = <LazyRoutinesView mode={route.mode} />;
  } else if (route.view === "console") {
    content = <LazyConsoleView />;
  } else if (route.view === "channel") {
    content = <LazyChannelBridgeView channelId={route.channelId} />;
  } else if (route.view === "steward") {
    content = <StewardChatWorkspace route={route} />;
  } else {
    content = null;
  }

  return (
    <div
      data-bb-plugin="steward"
      className="relative flex h-full min-h-0 w-full flex-col overflow-hidden bg-background text-foreground"
    >
      <div className="min-h-0 flex-1 overflow-hidden">{content}</div>
      {isCompact && !isRootRoute && isStewardTopLevelRoute(route) ? (
        <MobileNavBar
          route={route}
          needsYouCount={needsYouCount}
          unseenChatsCount={unseenTotal}
          consoleAlert={consoleAlert}
        />
      ) : null}
    </div>
  );
}
