import { useEffect, useMemo, useState } from "react";
import {
  ThreadChat,
  experimental_showErrorToast,
  experimental_useAppPanel,
  useBbNavigate,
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
  useStewardChats,
  useStewardRpcClient,
  useStewardTemplates,
  useStewardsList,
} from "../../hooks/use-steward-data.ts";
import { STEWARD_TEMPLATES } from "../../lib/domain/templates.ts";
import type { StewardChatRecord, StewardRecord } from "../../lib/domain/types.ts";
import { HOME_OPEN_TAB_REF, createItemTarget } from "../../lib/ui/panel-tabs.ts";
import { buildStewardSubPath, parseStewardSubPath } from "../../lib/ui/route.ts";
import { NewStewardDialog } from "../create/NewStewardDialog.tsx";
import { StewardAvatar, resolveAvatarStatus } from "../shared/StewardAvatar.tsx";
import { StewardErrorBanner } from "../shared/StewardErrorBanner.tsx";
import { StewardChatTabStrip } from "./StewardChatTabStrip.tsx";

const STARTER_PROMPTS = [
  "Give me a concise status check and list what needs my input first.",
  "Help me set up our core working rules and save durable preferences to memory.",
  "Create a short plan for the top 3 items we should track this week.",
] as const;

function ColdStartTemplates() {
  const { templates: remoteTemplates } = useStewardTemplates(true);
  const templates = remoteTemplates.length > 0 ? remoteTemplates : STEWARD_TEMPLATES;
  const [dialogOpen, setDialogOpen] = useState(false);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(null);

  return (
    <ScrollArea
      className="h-full"
      viewportProps={{ className: "[&>div]:!block [&>div]:!min-w-0 [&>div]:w-full" }}
    >
      <div className="mx-auto flex max-w-3xl flex-col gap-6 px-6 py-10">
        <EmptyStatePanel className="space-y-3 py-8">
          <div className="mx-auto flex size-10 items-center justify-center rounded-xl border border-border bg-card">
            <Icon name="UserRound" className="size-5 text-foreground" aria-hidden="true" />
          </div>
          <div className="space-y-1">
            <h1 className="text-base font-semibold text-foreground">Create your first Steward</h1>
            <p className="mx-auto max-w-md text-sm text-muted-foreground">
              Persistent autonomous teammates backed by markdown memory, six-state work items, and hidden chat sessions.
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
            <span>Create custom Steward</span>
          </Button>
        </EmptyStatePanel>

        <div className="space-y-2">
          <h2 className="text-xs font-medium text-muted-foreground">Or start from a template</h2>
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
        fallbackMessage: "Could not start chat",
      });
    } finally {
      setSending(false);
    }
  };

  return (
    <ScrollArea
      className="h-full"
      viewportProps={{ className: "[&>div]:!block [&>div]:!min-w-0 [&>div]:w-full" }}
    >
      <div className="mx-auto flex max-w-2xl flex-col gap-5 px-6 py-10">
        <div className="flex items-start gap-3.5">
          <StewardAvatar
            name={steward.name}
            avatar={steward.avatar}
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
                <span>{sending ? "Starting..." : "Send"}</span>
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    </ScrollArea>
  );
}

export function StewardWorkspacePage({ subPath }: PluginNavPanelProps) {
  const { stewards, loading, error, refresh } = useStewardsList();
  const navigate = useBbNavigate();
  const rpc = useStewardRpcClient();
  const appPanel = experimental_useAppPanel();
  const route = useMemo(() => parseStewardSubPath(subPath), [subPath]);

  const activeSummary = useMemo(() => {
    if (stewards.length === 0) return null;
    if (!route.slug) return stewards[0];
    return stewards.find((entry) => entry.steward.slug === route.slug) ?? stewards[0];
  }, [stewards, route.slug]);

  const {
    chats,
    loading: chatsLoading,
    error: chatsError,
    refresh: refreshChats,
  } = useStewardChats(activeSummary?.steward.id ?? null, Boolean(activeSummary));

  useEffect(() => {
    if (!activeSummary) return;
    if (!route.slug || !stewards.some((entry) => entry.steward.slug === route.slug)) {
      navigate.toPluginPanel("steward", {
        subPath: buildStewardSubPath({ slug: activeSummary.steward.slug }),
        replace: true,
      });
    }
  }, [activeSummary, route.slug, stewards, navigate]);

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
        title: "Create Steward Item",
        icon: "MessageSquarePlus",
        experimental_item: ({ message }) => {
          const rawText = message.text.trim();
          if (!rawText) return null;
          return {
            label: "Create Steward Item",
            icon: "MessageSquarePlus",
            run: async () => {
              const firstLine = rawText.split(/\r?\n/)[0]?.trim() || "Follow up";
              const title = firstLine.length > 120 ? `${firstLine.slice(0, 117)}…` : firstLine;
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
                appPanel.openTab({
                  tab: HOME_OPEN_TAB_REF,
                  target: createItemTarget(item.uid),
                });
              } catch (err) {
                experimental_showErrorToast({
                  error: err,
                  fallbackMessage: "Could not create Steward item",
                });
              }
            },
          };
        },
      },
    ];
  }, [activeSummary, activeChat, rpc, appPanel]);

  if (loading) {
    return (
      <div className="space-y-3 p-6">
        <Skeleton className="h-9 w-56" />
        <Skeleton className="h-48 w-full" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="p-6">
        <StewardErrorBanner title="Steward unavailable" message={error} onRetry={refresh} />
      </div>
    );
  }

  if (!activeSummary) {
    return <ColdStartTemplates />;
  }

  const { steward, now } = activeSummary;

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <StewardChatTabStrip
        steward={steward}
        chats={chats}
        activeChatId={activeChat?.id ?? null}
      />

      <div className="min-h-0 flex-1">
        {chatsLoading && !activeChat ? (
          <div className="space-y-3 p-6">
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-32 w-full" />
          </div>
        ) : chatsError && !activeChat ? (
          <div className="p-6">
            <StewardErrorBanner
              title="Could not load chats"
              message={chatsError}
              onRetry={refreshChats}
            />
          </div>
        ) : !activeChat ? (
          <div className="p-6">
            <EmptyStatePanel>
              Home chat is not ready yet for {steward.name}.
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
    </div>
  );
}
