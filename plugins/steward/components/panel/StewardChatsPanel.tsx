import { useMemo, useState } from "react";
import {
  UrlLink,
  experimental_useTabVisible,
  useBbNavigate,
  type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS } from "@bb-ui/coarse-pointer-sizing";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@bb-ui/collapsible";
import { EmptyStatePanel } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { ScrollArea } from "@bb-ui/scroll-area";
import { Skeleton } from "@bb-ui/skeleton";
import { cn } from "../../bb-ui/lib/utils.ts";
import {
  useStewardChats,
  useStewardsList,
} from "../../hooks/use-steward-data.ts";
import type { StewardChatRecord } from "../../lib/domain/types.ts";
import { interceptPanelEscape } from "../../lib/ui/escape-guard.ts";
import { formatRelativeTime } from "../../lib/ui/format.ts";
import { buildStewardSubPath, parseStewardSubPath } from "../../lib/ui/route.ts";
import { StewardErrorBanner } from "../shared/StewardErrorBanner.tsx";

function WorkerRow({
  worker,
  onOpen,
}: {
  readonly worker: StewardChatRecord;
  readonly onOpen: () => void;
}) {
  return (
    <div
      role="button"
      tabIndex={worker.threadId ? 0 : -1}
      onClick={() => {
        if (worker.threadId) onOpen();
      }}
      onKeyDown={(event) => {
        if (!worker.threadId) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onOpen();
        }
      }}
      className={cn(
        "flex items-start gap-2 rounded-md border border-transparent px-2 py-1.5 text-left outline-none focus-visible:ring-1 focus-visible:ring-ring",
        worker.threadId ? "cursor-pointer hover:bg-accent/60" : "opacity-70",
      )}
    >
      <Icon
        name="GitBranch"
        className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
        aria-hidden="true"
      />
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-xs font-medium text-foreground">
            {worker.title}
          </span>
          <Badge variant="outline" className="shrink-0">
            {worker.status}
          </Badge>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
          {worker.branchName ? (
            <span className="truncate font-mono">{worker.branchName}</span>
          ) : null}
          {worker.prUrl ? (
            <UrlLink
              href={worker.prUrl}
              onClick={(event) => event.stopPropagation()}
              className="inline-flex items-center gap-0.5 text-foreground hover:underline"
            >
              <Icon name="ExternalLink" className="size-3" aria-hidden="true" />
              <span>PR</span>
            </UrlLink>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export function StewardChatsPanel({ subPath }: PluginNavPanelProps) {
  const visible = experimental_useTabVisible();
  const navigate = useBbNavigate();
  const { stewards, loading: stewardsLoading } = useStewardsList();

  const route = useMemo(() => parseStewardSubPath(subPath), [subPath]);
  const activeSummary = useMemo(() => {
    if (stewards.length === 0) return null;
    if (!route.slug) return stewards[0];
    return stewards.find((entry) => entry.steward.slug === route.slug) ?? stewards[0];
  }, [stewards, route.slug]);

  const {
    chats,
    loading,
    error,
    refresh,
  } = useStewardChats(activeSummary?.steward.id ?? null, visible && Boolean(activeSummary));

  const [query, setQuery] = useState("");
  const [expandedChats, setExpandedChats] = useState<ReadonlySet<string>>(() => new Set());

  const { parents, workersByParent, unboundWorkers } = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matches = (chat: StewardChatRecord) => {
      if (!q) return true;
      return (
        chat.title.toLowerCase().includes(q) ||
        (chat.branchName ?? "").toLowerCase().includes(q) ||
        chat.kind.toLowerCase().includes(q)
      );
    };

    const nonArchived = chats.filter((chat) => chat.status !== "archived");
    const nonWorkers = nonArchived
      .filter((chat) => chat.kind !== "worker")
      .sort((a, b) => {
        if (a.kind === "home" && b.kind !== "home") return -1;
        if (b.kind === "home" && a.kind !== "home") return 1;
        return b.lastActiveAt - a.lastActiveAt;
      });
    const parentIds = new Set(nonWorkers.map((chat) => chat.id));
    const workerMap = new Map<string, StewardChatRecord[]>();
    const orphans: StewardChatRecord[] = [];

    for (const chat of nonArchived) {
      if (chat.kind !== "worker") continue;
      if (chat.parentChatId && parentIds.has(chat.parentChatId)) {
        const list = workerMap.get(chat.parentChatId) ?? [];
        list.push(chat);
        workerMap.set(chat.parentChatId, list);
      } else {
        orphans.push(chat);
      }
    }

    const filteredParents = nonWorkers.filter((chat) => {
      if (matches(chat)) return true;
      const children = workerMap.get(chat.id) ?? [];
      return children.some(matches);
    });
    const filteredOrphans = orphans.filter(matches);
    const filteredWorkerMap = new Map<string, StewardChatRecord[]>();
    for (const parent of filteredParents) {
      const children = (workerMap.get(parent.id) ?? []).filter((w) =>
        q ? matches(w) || matches(parent) : true,
      );
      if (children.length > 0) filteredWorkerMap.set(parent.id, children);
    }

    return {
      parents: filteredParents,
      workersByParent: filteredWorkerMap,
      unboundWorkers: filteredOrphans,
    };
  }, [chats, query]);

  const toggleChat = (chatId: string) => {
    setExpandedChats((prev) => {
      const next = new Set(prev);
      if (next.has(chatId)) next.delete(chatId);
      else next.add(chatId);
      return next;
    });
  };

  if (stewardsLoading) {
    return (
      <div className="space-y-2 p-3">
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-14 w-full" />
      </div>
    );
  }

  if (!activeSummary) {
    return (
      <div className="p-4">
        <EmptyStatePanel>No steward selected.</EmptyStatePanel>
      </div>
    );
  }

  const { steward } = activeSummary;

  const openChatInStage = (chat: StewardChatRecord) => {
    navigate.toPluginPanel("steward", {
      subPath: buildStewardSubPath({
        slug: steward.slug,
        chatId: chat.kind === "home" ? undefined : chat.id,
      }),
    });
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <div className="shrink-0 border-b border-border p-2.5">
        <Input
          type="search"
          value={query}
          placeholder="Search chats and workers…"
          aria-label="Search chats and workers"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (query) {
              interceptPanelEscape(event, () => setQuery(""));
            }
          }}
        />
      </div>

      <ScrollArea className="min-h-0 flex-1">
        <div className="space-y-2 p-2.5">
          {loading && chats.length === 0 ? (
            <div className="space-y-2">
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-12 w-full" />
            </div>
          ) : error && chats.length === 0 ? (
            <StewardErrorBanner
              title="Unable to load chats"
              message={error}
              onRetry={refresh}
            />
          ) : parents.length === 0 && unboundWorkers.length === 0 ? (
            <EmptyStatePanel>
              {query.trim()
                ? `No chats or workers match “${query.trim()}”.`
                : `No active chats yet for ${steward.name}.`}
            </EmptyStatePanel>
          ) : (
            <>
              <div className="space-y-1">
                {parents.map((chat) => {
                  const workers = workersByParent.get(chat.id) ?? [];
                  const hasWorkers = workers.length > 0;
                  const open = expandedChats.has(chat.id) || Boolean(query.trim());
                  const active =
                    chat.kind === "home" ? !route.chatId : route.chatId === chat.id;

                  return (
                    <Collapsible
                      key={chat.id}
                      open={open}
                      onOpenChange={() => toggleChat(chat.id)}
                    >
                      <div
                        className={cn(
                          "flex items-center gap-1 rounded-md border px-1.5 py-1.5 transition-colors",
                          active
                            ? "border-border bg-accent"
                            : "border-transparent hover:bg-accent/55",
                        )}
                      >
                        {hasWorkers ? (
                          <CollapsibleTrigger asChild>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              aria-label={open ? "Collapse workers" : "Expand workers"}
                              className={COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS}
                            >
                              <Icon
                                name={open ? "ChevronDown" : "ChevronRight"}
                                className="size-3.5"
                                aria-hidden="true"
                              />
                            </Button>
                          </CollapsibleTrigger>
                        ) : (
                          <span className="flex h-6 w-6 shrink-0 items-center justify-center text-muted-foreground">
                            <Icon
                              name={
                                chat.kind === "home"
                                  ? "Home"
                                  : chat.kind === "schedule"
                                    ? "Clock"
                                    : "MessageSquare"
                              }
                              className="size-3.5"
                              aria-hidden="true"
                            />
                          </span>
                        )}

                        <div
                          role="button"
                          tabIndex={0}
                          onClick={() => openChatInStage(chat)}
                          onKeyDown={(event) => {
                            if (event.key === "Enter" || event.key === " ") {
                              event.preventDefault();
                              openChatInStage(chat);
                            }
                          }}
                          className="min-w-0 flex-1 cursor-pointer outline-none focus-visible:ring-1 focus-visible:ring-ring"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-xs font-medium text-foreground">
                              {chat.title}
                            </span>
                            <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
                              {formatRelativeTime(chat.lastActiveAt)}
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                            <span>{chat.kind}</span>
                            <span>·</span>
                            <span>{chat.status}</span>
                            {hasWorkers ? (
                              <>
                                <span>·</span>
                                <span>
                                  {workers.length} worker{workers.length === 1 ? "" : "s"}
                                </span>
                              </>
                            ) : null}
                          </div>
                        </div>
                      </div>

                      {hasWorkers ? (
                        <CollapsibleContent className="ml-5 space-y-0.5 border-l border-border pl-2 pt-1">
                          {workers.map((worker) => (
                            <WorkerRow
                              key={worker.id}
                              worker={worker}
                              onOpen={() => {
                                if (worker.threadId) navigate.toThread(worker.threadId);
                              }}
                            />
                          ))}
                        </CollapsibleContent>
                      ) : null}
                    </Collapsible>
                  );
                })}
              </div>

              {unboundWorkers.length > 0 ? (
                <section className="space-y-1 pt-2">
                  <h3 className="px-1.5 text-xs font-medium text-muted-foreground">Workers</h3>
                  <div className="space-y-0.5">
                    {unboundWorkers.map((worker) => (
                      <WorkerRow
                        key={worker.id}
                        worker={worker}
                        onOpen={() => {
                          if (worker.threadId) navigate.toThread(worker.threadId);
                        }}
                      />
                    ))}
                  </div>
                </section>
              ) : null}
            </>
          )}
        </div>
      </ScrollArea>
    </div>
  );
}
