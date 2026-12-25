import { useEffect, useMemo, useRef, useState } from "react";
import {
  Markdown,
  experimental_useRpcQuery,
  experimental_useTabVisible,
  type ExperimentalThreadTabProps,
} from "@get-bb/plugin-sdk/app";
import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Card } from "@bb-ui/card";
import { EmptyState, EmptyStatePanel } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { ScrollArea } from "@bb-ui/scroll-area";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@bb-ui/tooltip";
import type { SwarmMember, SwarmMessage } from "../lib/swarm-contract.ts";
import {
  swarmClientRpcContract,
  swarmMentionPattern,
} from "./ui-rpc-contracts.ts";

const POLL_INTERVAL_MS = 2500;
const MAX_POLL_BACKOFF_MS = 30_000;

function SwarmGlyph({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <circle cx="8" cy="3.5" r="2" />
      <circle cx="3.5" cy="12" r="2" />
      <circle cx="12.5" cy="12" r="2" />
      <path d="M6.9 5.2 4.6 10.2M9.1 5.2l2.3 5M5.5 12h5" />
    </svg>
  );
}

function memberStatusLabel(member: SwarmMember): string {
  if (member.killed) return "stopped";
  const phase = member.phase.toLowerCase();
  if (phase === "running") return "active";
  if (phase === "waiting" || phase === "idle") return phase;
  return phase || "active";
}

function memberStatusTone(member: SwarmMember): string {
  if (member.killed) return "bg-muted-foreground/40";
  const phase = member.phase.toLowerCase();
  if (phase === "running") return "bg-emerald-500";
  if (phase === "waiting") return "bg-amber-500";
  return "bg-muted-foreground/60";
}

function classifyMessageTag(message: SwarmMessage): { label: string; tone: string } | null {
  if (message.kind === "brief") {
    return { label: "brief", tone: "bg-accent text-accent-foreground border-border" };
  }
  if (/\[done\]/i.test(message.text)) {
    return { label: "done", tone: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30" };
  }
  if (/\bblocked\b/i.test(message.text)) {
    return { label: "blocked", tone: "bg-destructive/15 text-destructive border-destructive/30" };
  }
  return null;
}

function formatShortTime(time: string | null): string | null {
  if (!time) return null;
  const match = time.match(/(\d{2}:\d{2}:\d{2})/);
  return match ? match[1] : time;
}

export function SwarmBoardTab({ threadId }: ExperimentalThreadTabProps) {
  const isVisible = experimental_useTabVisible();
  const [selectedAgent, setSelectedAgent] = useState<string | null>(null);
  const [newestFirst, setNewestFirst] = useState(false);

  const query = experimental_useRpcQuery({
    contract: swarmClientRpcContract,
    method: "getSwarmBoard",
    input: { threadId },
  });

  const refetchRef = useRef(query.refetch);
  refetchRef.current = query.refetch;
  const isFetchingRef = useRef(query.isFetching);
  isFetchingRef.current = query.isFetching;
  const hasErrorRef = useRef(Boolean(query.error));
  hasErrorRef.current = Boolean(query.error);

  useEffect(() => {
    setSelectedAgent(null);
  }, [threadId]);

  useEffect(() => {
    if (!isVisible) return;
    let cancelled = false;
    let inFlight = false;
    let failures = 0;
    let timer: number | null = null;

    const clearTimer = () => {
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
    };

    const nextDelay = () =>
      failures <= 0
        ? POLL_INTERVAL_MS
        : Math.min(MAX_POLL_BACKOFF_MS, POLL_INTERVAL_MS * Math.pow(2, Math.min(failures, 6)));

    const schedule = (delayMs: number) => {
      clearTimer();
      if (cancelled) return;
      timer = window.setTimeout(() => {
        timer = null;
        runPoll();
      }, delayMs);
    };

    const runPoll = () => {
      if (cancelled) return;
      if (typeof document !== "undefined" && document.hidden === true) {
        schedule(POLL_INTERVAL_MS);
        return;
      }
      if (inFlight || isFetchingRef.current) {
        schedule(nextDelay());
        return;
      }
      inFlight = true;
      let failed = false;
      let resolvedIsError: boolean | undefined;
      void Promise.resolve()
        .then(() => refetchRef.current() as Promise<unknown>)
        .then((result) => {
          if (result && typeof result === "object" && "isError" in result) {
            resolvedIsError = Boolean((result as { isError?: unknown }).isError);
          }
        })
        .catch(() => {
          failed = true;
        })
        .finally(() => {
          inFlight = false;
          if (cancelled) return;
          const isErr =
            resolvedIsError !== undefined ? resolvedIsError : failed || hasErrorRef.current;
          failures = isErr ? failures + 1 : 0;
          schedule(nextDelay());
        });
    };

    const onVisibilityChange = () => {
      if (cancelled || (typeof document !== "undefined" && document.hidden === true)) return;
      failures = 0;
      if (!inFlight) {
        clearTimer();
        runPoll();
      }
    };

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }
    runPoll();
    return () => {
      cancelled = true;
      clearTimer();
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
    };
  }, [isVisible, threadId]);

  const data = query.data;
  const activeMembers = useMemo(
    () => (data?.members ?? []).filter((member) => !member.killed),
    [data?.members],
  );

  const visibleMessages = useMemo(() => {
    const raw = data?.messages ?? [];
    const mention = selectedAgent ? swarmMentionPattern(selectedAgent) : null;
    const filtered = mention
      ? raw.filter((msg) => msg.agent === selectedAgent || mention.test(msg.text))
      : raw;
    return newestFirst ? [...filtered].reverse() : filtered;
  }, [data?.messages, selectedAgent, newestFirst]);

  if (query.isLoading && !data) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-xs text-muted-foreground">
        Loading swarm board...
      </div>
    );
  }

  if (!data || !data.exists) {
    return (
      <div
        data-bb-plugin="antigravity-pro"
        className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-xs text-muted-foreground"
      >
        <SwarmGlyph className="h-5 w-5 opacity-60" />
        <EmptyState message="No active swarm on this thread" className="justify-center" />
        <p className="max-w-xs">
          Start a swarm with <code className="rounded bg-muted px-1 py-0.5 text-[11px]">/swarm</code> to inspect its roster and message board here.
        </p>
      </div>
    );
  }

  return (
    <TooltipProvider delayDuration={350}>
      <div
        data-bb-plugin="antigravity-pro"
        className="flex h-full flex-col bg-background text-foreground"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-2 border-b border-border px-3 py-2.5">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <SwarmGlyph className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              <h2 className="truncate text-xs font-semibold text-foreground">
                {data.title ?? "Swarm Board"}
              </h2>
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
              <span>
                {activeMembers.length} active{data.members.length > activeMembers.length ? ` / ${data.members.length} total` : ""}
              </span>
              <span>·</span>
              <span>{data.totalMessages} {data.totalMessages === 1 ? "post" : "posts"}</span>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setNewestFirst((prev) => !prev)}
                  className="h-auto bg-card px-2 py-1 text-[11px] font-normal text-muted-foreground shadow-none hover:bg-accent hover:text-foreground"
                >
                  {newestFirst ? "Newest" : "Oldest"}
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                {newestFirst ? "Show oldest posts first" : "Show newest posts first"}
              </TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void query.refetch()}
                  disabled={query.isFetching}
                  className="h-auto gap-1 bg-card px-2 py-1 text-[11px] font-normal text-muted-foreground shadow-none hover:bg-accent hover:text-foreground"
                >
                  <Icon
                    name="RotateCcw"
                    className={`h-3 w-3 ${query.isFetching ? "animate-spin" : ""}`}
                  />
                  <span>Refresh</span>
                </Button>
              </TooltipTrigger>
              <TooltipContent>Refresh swarm board</TooltipContent>
            </Tooltip>
          </div>
        </div>

        {/* Scrollable body */}
        <ScrollArea className="min-h-0 flex-1">
          <div className="space-y-3 p-3">
            {/* Optional coordinator plan.json overview */}
            {data.plan && (
              <Card className="rounded-md p-2.5 shadow-none">
                {data.plan.goalTitle && (
                  <div className="text-xs font-semibold text-foreground">{data.plan.goalTitle}</div>
                )}
                {data.plan.goalLine && (
                  <p className="mt-0.5 text-[11px] text-muted-foreground">{data.plan.goalLine}</p>
                )}
                {data.plan.threads.length > 0 && (
                  <div className="mt-2 space-y-1.5">
                    {data.plan.threads.map((group) => (
                      <div key={group.id} className="rounded border border-border/70 bg-background/60 px-2 py-1.5">
                        <div className="text-[11px] font-medium text-foreground">{group.title}</div>
                        {group.goal && (
                          <div className="text-[11px] text-muted-foreground">{group.goal}</div>
                        )}
                        {group.tasks.length > 0 && (
                          <div className="mt-1 flex flex-wrap gap-1">
                            {group.tasks.map((taskAgent) => (
                              <Badge
                                key={taskAgent}
                                variant="secondary"
                                className="px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground"
                                title={data.plan?.tasks[taskAgent]}
                              >
                                @{taskAgent}
                                {data.plan?.tasks[taskAgent] ? ` · ${data.plan.tasks[taskAgent]}` : ""}
                              </Badge>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </Card>
            )}

            {/* Roster */}
            {data.members.length > 0 && (
              <section className="space-y-1.5">
                <div className="flex items-center justify-between text-[11px] font-medium text-muted-foreground">
                  <span>Roster</span>
                  {selectedAgent && (
                    <Button
                      type="button"
                      variant="link"
                      size="sm"
                      onClick={() => setSelectedAgent(null)}
                      className="h-auto p-0 text-[11px] text-foreground underline underline-offset-2"
                    >
                      Clear filter (@{selectedAgent})
                    </Button>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {data.members.map((member) => {
                    const isSelected = selectedAgent === member.name;
                    const tooltipLines = [
                      `${member.name} (${member.role})`,
                      `status: ${memberStatusLabel(member)}`,
                      member.model ? `model: ${member.model}` : null,
                      member.workspaceMode && member.workspaceMode !== "inherit"
                        ? `workspace: ${member.workspaceMode}`
                        : null,
                    ].filter(Boolean);
                    return (
                      <Tooltip key={member.name}>
                        <TooltipTrigger asChild>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => setSelectedAgent(isSelected ? null : member.name)}
                            className={`h-auto gap-1.5 rounded-md px-2 py-1 text-left text-[11px] font-normal shadow-none ${
                              isSelected
                                ? "border-foreground/40 bg-accent text-foreground hover:bg-accent"
                                : "border-border bg-card text-foreground hover:bg-accent/60"
                            } ${member.killed ? "opacity-60" : ""}`}
                          >
                            <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${memberStatusTone(member)}`} />
                            <span className="font-medium">@{member.name}</span>
                            {member.role === "coordinator" && (
                              <Badge
                                variant="secondary"
                                className="px-1 py-0 text-[10px] font-normal text-muted-foreground"
                              >
                                coord
                              </Badge>
                            )}
                            {member.workspaceMode && member.workspaceMode !== "inherit" && (
                              <Badge
                                variant="secondary"
                                className="px-1 py-0 text-[10px] font-normal text-muted-foreground"
                              >
                                {member.workspaceMode}
                              </Badge>
                            )}
                            {member.model && (
                              <span className="max-w-[110px] truncate text-[10px] text-muted-foreground">
                                {member.model}
                              </span>
                            )}
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent>{tooltipLines.join(" · ")}</TooltipContent>
                      </Tooltip>
                    );
                  })}
                </div>
              </section>
            )}

            {/* Board feed */}
            <section className="space-y-2">
              <div className="flex items-center justify-between text-[11px] font-medium text-muted-foreground">
                <span>Board</span>
                {data.truncated && (
                  <span className="text-[10px]">
                    Showing latest {data.messages.length} of {data.totalMessages}
                  </span>
                )}
              </div>

              {visibleMessages.length === 0 ? (
                <EmptyStatePanel className="p-4 text-xs">
                  <EmptyState
                    message={
                      selectedAgent
                        ? `No posts involving @${selectedAgent} yet.`
                        : "No board posts yet."
                    }
                    className="justify-center"
                  />
                </EmptyStatePanel>
              ) : (
                <div className="space-y-2">
                  {visibleMessages.map((msg, idx) => {
                    const tag = classifyMessageTag(msg);
                    const shortTime = formatShortTime(msg.time);
                    return (
                      <Card
                        key={`${msg.seq}-${msg.agent}-${idx}`}
                        className="rounded-md p-2.5 text-xs shadow-none"
                      >
                        <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1.5">
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono text-[10px] text-muted-foreground">
                              #{msg.seq}
                            </span>
                            <Button
                              type="button"
                              variant="link"
                              size="sm"
                              onClick={() =>
                                setSelectedAgent(selectedAgent === msg.agent ? null : msg.agent)
                              }
                              className="h-auto p-0 text-xs font-medium text-foreground"
                            >
                              @{msg.agent}
                            </Button>
                            {tag && (
                              <Badge
                                variant="outline"
                                className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${tag.tone}`}
                              >
                                {tag.label}
                              </Badge>
                            )}
                            {msg.channel && (
                              <Badge
                                variant="secondary"
                                className="px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground"
                              >
                                #{msg.channel}
                              </Badge>
                            )}
                          </div>
                          {shortTime && (
                            <span className="font-mono text-[10px] text-muted-foreground">
                              {shortTime}
                            </span>
                          )}
                        </div>
                        <div className="prose-sm max-w-none break-words text-xs leading-relaxed text-foreground">
                          <Markdown content={msg.text} />
                        </div>
                      </Card>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        </ScrollArea>
      </div>
    </TooltipProvider>
  );
}
