import { useMemo, useState } from "react";
import {
  UrlLink,
  experimental_showErrorToast,
  experimental_useTabVisible,
  useBbNavigate,
  type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription } from "@bb-ui/alert";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS } from "@bb-ui/coarse-pointer-sizing";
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
import { EmptyStatePanel } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Label } from "@bb-ui/label";
import { ScrollArea } from "@bb-ui/scroll-area";
import { Skeleton } from "@bb-ui/skeleton";
import { Textarea } from "@bb-ui/textarea";
import { cn } from "../../bb-ui/lib/utils.ts";
import {
  invalidateStewardScopes,
  optimisticUpsertChat,
  useStewardChats,
  useStewardRpcClient,
  useStewardsList,
} from "../../hooks/use-steward-data.ts";
import type { StewardChatRecord } from "../../lib/domain/types.ts";
import { interceptPanelEscape } from "../../lib/ui/escape-guard.ts";
import { formatRelativeTime } from "../../lib/ui/format.ts";
import { buildStewardSubPath, parseStewardSubPath } from "../../lib/ui/route.ts";
import { StewardErrorBanner } from "../shared/StewardErrorBanner.tsx";

function WorkerRow({
  worker,
  closing,
  onOpen,
  onClose,
}: {
  readonly worker: StewardChatRecord;
  readonly closing: boolean;
  readonly onOpen: () => void;
  readonly onClose: () => void;
}) {
  return (
    <div
      className={cn(
        "flex items-start gap-1.5 rounded-md border border-transparent px-2 py-1.5 text-left",
        worker.threadId ? "hover:bg-accent/60" : "opacity-70",
      )}
    >
      <Button
        type="button"
        variant="ghost"
        disabled={!worker.threadId}
        onClick={onOpen}
        className="h-auto min-w-0 flex-1 items-start justify-start gap-2 p-0 text-left font-normal whitespace-normal hover:bg-transparent"
      >
        <Icon
          name="GitBranch"
          className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
          aria-hidden="true"
        />
        <span className="min-w-0 flex-1 space-y-0.5">
          <span className="flex items-center justify-between gap-2">
            <span className="truncate text-xs font-medium text-foreground">
              {worker.title}
            </span>
            <Badge variant="outline" className="shrink-0">
              {worker.status}
            </Badge>
          </span>
          {worker.branchName ? (
            <span className="block truncate font-mono text-[11px] text-muted-foreground">
              {worker.branchName}
            </span>
          ) : null}
        </span>
      </Button>
      {worker.prUrl ? (
        <UrlLink
          href={worker.prUrl}
          className="mt-0.5 inline-flex shrink-0 items-center gap-0.5 text-[11px] text-foreground hover:underline"
        >
          <Icon name="ExternalLink" className="size-3" aria-hidden="true" />
          <span>PR</span>
        </UrlLink>
      ) : null}
      <Button
        type="button"
        variant="ghost"
        size="icon"
        disabled={closing}
        aria-label={`Close worker ${worker.title}`}
        className={COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS}
        onClick={onClose}
      >
        <Icon name="X" aria-hidden="true" />
      </Button>
    </div>
  );
}

export function StewardChatsPanel({ subPath }: PluginNavPanelProps) {
  const visible = experimental_useTabVisible();
  const navigate = useBbNavigate();
  const rpc = useStewardRpcClient();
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
  const [spawnOpen, setSpawnOpen] = useState(false);
  const [workerTitle, setWorkerTitle] = useState("");
  const [workerPrompt, setWorkerPrompt] = useState("");
  const [workerBaseBranch, setWorkerBaseBranch] = useState("");
  const [spawning, setSpawning] = useState(false);
  const [closingWorkerId, setClosingWorkerId] = useState<string | null>(null);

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

  const handleSpawnWorker = async () => {
    const title = workerTitle.trim();
    const prompt = workerPrompt.trim();
    if (!title || !prompt || spawning || !steward.boundProjectId) return;
    setSpawning(true);
    try {
      const { worker } = await rpc.call("spawnWorker", {
        stewardId: steward.id,
        title,
        prompt,
        baseBranch: workerBaseBranch.trim() || undefined,
      });
      optimisticUpsertChat(worker);
      invalidateStewardScopes(steward.id, ["stewards", "chats"]);
      setWorkerTitle("");
      setWorkerPrompt("");
      setWorkerBaseBranch("");
      setSpawnOpen(false);
      const parentChatId = worker.parentChatId;
      if (parentChatId) {
        setExpandedChats((prev) => new Set([...prev, parentChatId]));
      }
      if (worker.threadId) {
        navigate.toThread(worker.threadId);
      }
    } catch (err) {
      experimental_showErrorToast({
        error: err,
        fallbackMessage: "Could not spawn Git worktree worker",
      });
    } finally {
      setSpawning(false);
    }
  };

  const handleCloseWorker = async (worker: StewardChatRecord) => {
    if (closingWorkerId) return;
    setClosingWorkerId(worker.id);
    optimisticUpsertChat({ ...worker, status: "archived" });
    try {
      const { worker: closed } = await rpc.call("closeWorker", {
        stewardId: steward.id,
        workerChatId: worker.id,
      });
      optimisticUpsertChat(closed);
      invalidateStewardScopes(steward.id, ["stewards", "chats", "schedules"]);
    } catch (err) {
      optimisticUpsertChat(worker);
      experimental_showErrorToast({
        error: err,
        fallbackMessage: "Could not close worker",
      });
    } finally {
      setClosingWorkerId(null);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <div className="flex shrink-0 items-center gap-1.5 border-b border-border p-2.5">
        <Input
          type="search"
          value={query}
          placeholder="Search chats and workers…"
          aria-label="Search chats and workers"
          className="min-w-0 flex-1"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (query) {
              interceptPanelEscape(event, () => setQuery(""));
            }
          }}
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="shrink-0 gap-1"
          onClick={() => setSpawnOpen(true)}
        >
          <Icon name="Plus" className="size-3.5" aria-hidden="true" />
          <span>Spawn worker</span>
        </Button>
      </div>

      <ScrollArea
        className="min-h-0 flex-1"
        viewportProps={{ className: "[&>div]:!block [&>div]:!min-w-0 [&>div]:w-full" }}
      >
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

                        <Button
                          type="button"
                          variant="ghost"
                          onClick={() => openChatInStage(chat)}
                          className="h-auto min-w-0 flex-1 flex-col items-stretch justify-start gap-0.5 p-0 text-left font-normal whitespace-normal hover:bg-transparent"
                        >
                          <span className="flex items-center justify-between gap-2">
                            <span className="truncate text-xs font-medium text-foreground">
                              {chat.title}
                            </span>
                            <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
                              {formatRelativeTime(chat.lastActiveAt)}
                            </span>
                          </span>
                          <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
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
                          </span>
                        </Button>
                      </div>

                      {hasWorkers ? (
                        <CollapsibleContent className="ml-5 space-y-0.5 border-l border-border pl-2 pt-1">
                          {workers.map((worker) => (
                            <WorkerRow
                              key={worker.id}
                              worker={worker}
                              closing={closingWorkerId === worker.id}
                              onOpen={() => {
                                if (worker.threadId) navigate.toThread(worker.threadId);
                              }}
                              onClose={() => void handleCloseWorker(worker)}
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
                        closing={closingWorkerId === worker.id}
                        onOpen={() => {
                          if (worker.threadId) navigate.toThread(worker.threadId);
                        }}
                        onClose={() => void handleCloseWorker(worker)}
                      />
                    ))}
                  </div>
                </section>
              ) : null}
            </>
          )}
        </div>
      </ScrollArea>

      <Dialog open={spawnOpen} onOpenChange={(next) => { if (!spawning) setSpawnOpen(next); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Spawn Git worktree worker</DialogTitle>
            <DialogDescription>
              Creates a visible developer thread in an isolated managed worktree.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3">
            {!steward.boundProjectId ? (
              <Alert variant="destructive">
                <AlertDescription>
                  Bind a standard code repository in Steward Settings → Runtime &amp; Project before spawning a worker.
                </AlertDescription>
              </Alert>
            ) : null}

            <div className="space-y-1.5">
              <Label htmlFor="spawn-worker-title">Title</Label>
              <Input
                id="spawn-worker-title"
                value={workerTitle}
                maxLength={160}
                placeholder="Fix flaky retry test"
                disabled={spawning}
                onChange={(event) => setWorkerTitle(event.target.value)}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="spawn-worker-branch">Base branch (optional)</Label>
              <Input
                id="spawn-worker-branch"
                value={workerBaseBranch}
                maxLength={160}
                placeholder="main"
                disabled={spawning}
                onChange={(event) => setWorkerBaseBranch(event.target.value)}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="spawn-worker-prompt">Task prompt</Label>
              <Textarea
                id="spawn-worker-prompt"
                value={workerPrompt}
                rows={4}
                placeholder="Describe the change, constraints, and verification expected…"
                disabled={spawning}
                onChange={(event) => setWorkerPrompt(event.target.value)}
              />
            </div>
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={spawning}
              onClick={() => setSpawnOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="default"
              disabled={
                spawning ||
                !steward.boundProjectId ||
                !workerTitle.trim() ||
                !workerPrompt.trim()
              }
              onClick={() => void handleSpawnWorker()}
            >
              {spawning ? "Spawning..." : "Spawn worker"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
