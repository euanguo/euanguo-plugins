import { useEffect, useMemo, useRef, useState } from "react";
import {
  Markdown,
  definePluginApp,
  experimental_lazy,
  experimental_useAppPanel,
  experimental_useRpcQuery,
  experimental_useSidebarThreads,
  experimental_useTabVisible,
  useSettings,
  type ExperimentalThreadContextSegmentInput,
  type ExperimentalThreadContextSegmentProps,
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
import {
  swarmRpcContract,
  swarmMentionPattern,
  type SwarmMember,
  type SwarmMessage,
} from "./swarm-contract.ts";
import {
  ANTIGRAVITY_PROVIDER_ID,
  createThreadErrorRowStatusController,
} from "./thread-error-status.ts";
import {
  ARTIFACTS_TAB_REF,
  useArtifactsTabVisible,
} from "./ui-telemetry-hooks.ts";
import {
  AntigravityAttentionDetails,
  AntigravityAttentionSummary,
  AntigravityContextCardRows,
  AntigravityInfoRows,
  AntigravityMessageMeta,
  AntigravityMilestonesRail,
  AntigravityRuntimeDetails,
  AntigravityRuntimeSummary,
  AntigravityThreadRowBadge,
  useAntigravityRowMetadata,
  useAttentionSegmentVisible,
  useRuntimeSegmentVisible,
} from "./ui-telemetry-slots.tsx";

const AntigravityPlanBanner = experimental_lazy(() =>
  import("./ui-plan-card.tsx").then((m) => ({
    default: m.AntigravityPlanBanner,
  })),
);
const AntigravityArtifactsTab = experimental_lazy(() =>
  import("./ui-artifacts-tab.tsx").then((m) => ({
    default: m.AntigravityArtifactsTab,
  })),
);
const AntigravityToolRenderer = experimental_lazy(() =>
  import("./ui-tool-renderer.tsx").then((m) => ({
    default: m.AntigravityToolRenderer,
  })),
);

const errorRowStatusController = createThreadErrorRowStatusController(ANTIGRAVITY_PROVIDER_ID);

const POLL_INTERVAL_MS = 2500;
const RECENT_SWARM_AUTO_OPEN_WINDOW_MS = 2 * 60 * 1000;
const autoOpenedSwarms = new Set<string>();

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

function isRecentSwarm(createdAt: string | null): boolean {
  if (!createdAt) return false;
  const parsed = Date.parse(createdAt);
  if (!Number.isFinite(parsed)) return false;
  return Date.now() - parsed <= RECENT_SWARM_AUTO_OPEN_WINDOW_MS;
}

function useSwarmTabVisible({ threadId }: ExperimentalThreadTabProps): boolean {
  const { values } = useSettings();
  const panel = experimental_useAppPanel();
  const query = experimental_useRpcQuery({
    contract: swarmRpcContract,
    method: "getSwarmBoard",
    input: { threadId },
  });

  const hasData = query.data !== undefined;
  const exists = Boolean(query.data?.exists);
  const swarmId = query.data?.swarmId ?? query.data?.providerThreadId ?? null;
  const createdAt = query.data?.createdAt ?? null;
  const autoOpenEnabled = values?.autoOpenSwarmBoard !== false;

  const prevStateRef = useRef<{ threadId: string; exists: boolean } | null>(null);

  useEffect(() => {
    if (!hasData) return;

    const prev = prevStateRef.current;
    const transitionedToLive = prev !== null && prev.threadId === threadId && !prev.exists && exists;
    prevStateRef.current = { threadId, exists };

    if (!exists || !autoOpenEnabled) return;
    const key = `${threadId}:${swarmId ?? "default"}`;
    if (autoOpenedSwarms.has(key)) return;

    if (!transitionedToLive && !isRecentSwarm(createdAt)) {
      return;
    }

    try {
      const opened = panel.openTab({
        tab: { id: "swarm", context: { kind: "thread" }, availability: "fixed" },
      });
      if (opened) {
        autoOpenedSwarms.add(key);
      }
    } catch {
      // Ignore surfaces without a side panel.
    }
  }, [autoOpenEnabled, createdAt, exists, hasData, panel, swarmId, threadId]);

  return exists;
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

function SwarmBoardTab({ threadId }: ExperimentalThreadTabProps) {
  const isVisible = experimental_useTabVisible();
  const [selectedAgent, setSelectedAgent] = useState<string | null>(null);
  const [newestFirst, setNewestFirst] = useState(false);

  const query = experimental_useRpcQuery({
    contract: swarmRpcContract,
    method: "getSwarmBoard",
    input: { threadId },
  });

  const refetchRef = useRef(query.refetch);
  refetchRef.current = query.refetch;

  useEffect(() => {
    setSelectedAgent(null);
  }, [threadId]);

  useEffect(() => {
    if (!isVisible) return;
    void refetchRef.current();
    const timer = window.setInterval(() => {
      void refetchRef.current();
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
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

function useSwarmContextSegmentVisible({ threadId }: ExperimentalThreadContextSegmentInput): boolean {
  const query = experimental_useRpcQuery({
    contract: swarmRpcContract,
    method: "getSwarmBoard",
    input: { threadId },
  });
  return Boolean(query.data?.exists);
}

function SwarmContextSummary({ threadId }: ExperimentalThreadContextSegmentProps) {
  const panel = experimental_useAppPanel();
  const query = experimental_useRpcQuery({
    contract: swarmRpcContract,
    method: "getSwarmBoard",
    input: { threadId },
  });

  const data = query.data;
  if (!data?.exists) return null;

  const activeCount = data.members.filter((member) => !member.killed).length;
  const postLabel = data.totalMessages === 1 ? "1 post" : `${data.totalMessages} posts`;

  return (
    <TooltipProvider delayDuration={350}>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              try {
                panel.toggleTab({
                  tab: { id: "swarm", context: { kind: "thread" }, availability: "fixed" },
                });
              } catch {
                // Ignore surfaces without a side panel.
              }
            }}
            className="h-auto min-w-0 gap-1.5 rounded px-1 py-0.5 text-xs font-normal text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <SwarmGlyph className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate font-medium text-foreground">
              {data.title ?? "Swarm"}
            </span>
            <span className="shrink-0 text-muted-foreground">
              · {activeCount} active · {postLabel}
            </span>
          </Button>
        </TooltipTrigger>
        <TooltipContent>
          {data.title ? `Toggle Swarm board: ${data.title}` : "Toggle Swarm board"}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

function AntigravityErrorStatusOverlay() {
  const sidebar = experimental_useSidebarThreads();

  useEffect(() => {
    if (sidebar.status !== "ready") return;
    errorRowStatusController.syncThreads(sidebar.threads);
  }, [sidebar.status, sidebar.threads]);

  useEffect(() => () => errorRowStatusController.clear(), []);

  return null;
}

export default definePluginApp((app) => {
  app.contentScripts?.register({
    id: "error-status",
    mount({ signal, experimental_setThreadRowStatus }) {
      if (!experimental_setThreadRowStatus) return;
      const detach = errorRowStatusController.attachSetter(experimental_setThreadRowStatus);
      const onAbort = () => detach();
      signal.addEventListener("abort", onAbort, { once: true });
      return () => {
        signal.removeEventListener("abort", onAbort);
        detach();
      };
    },
  });

  app.slots.experimental_appOverlay({
    id: "error-status-sync",
    component: AntigravityErrorStatusOverlay,
  });

  app.slots.experimental_tab({
    id: "swarm",
    title: "Swarm",
    icon: "Users",
    tooltip: "Antigravity Swarm Board",
    layout: "flush",
    context: { kind: "thread" },
    availability: "fixed",
    useVisible: useSwarmTabVisible,
    component: SwarmBoardTab,
  });

  app.slots.experimental_threadContextSegment({
    id: "swarm",
    title: "Antigravity Swarm",
    group: "2_swarm",
    useVisible: useSwarmContextSegmentVisible,
    summary: SwarmContextSummary,
  });

  app.composer.customize({
    id: "antigravity-plan",
    scopes: ["thread"],
    banners: [
      {
        id: "plan-card",
        chrome: "bare",
        component: AntigravityPlanBanner,
      },
    ],
  });

  app.slots.experimental_tab({
    id: "artifacts",
    title: "Artifacts",
    icon: "Layers",
    tooltip: "Antigravity 交付物、用量与协同",
    layout: "flush",
    context: { kind: "thread" },
    availability: "fixed",
    experimental_target: ARTIFACTS_TAB_REF.experimental_target,
    useVisible: useArtifactsTabVisible,
    component: AntigravityArtifactsTab,
  });

  app.slots.experimental_timelineRenderer({
    kind: "tool",
    component: AntigravityToolRenderer,
  });

  app.slots.experimental_threadInfoRow({
    id: "antigravity-telemetry",
    group: "4_antigravity",
    order: 1,
    component: AntigravityInfoRows,
  });

  app.slots.experimental_threadContextCardRow({
    id: "antigravity-telemetry",
    group: "4_antigravity",
    order: 1,
    component: AntigravityContextCardRows,
  });

  app.slots.experimental_threadContextSegment({
    id: "antigravity-attention",
    title: "Antigravity 待处理",
    group: "2_antigravity_a",
    order: 1,
    useVisible: useAttentionSegmentVisible,
    summary: AntigravityAttentionSummary,
    details: AntigravityAttentionDetails,
  });

  app.slots.experimental_threadContextSegment({
    id: "antigravity-runtime",
    title: "Antigravity 协同",
    group: "2_antigravity_b",
    order: 2,
    useVisible: useRuntimeSegmentVisible,
    summary: AntigravityRuntimeSummary,
    details: AntigravityRuntimeDetails,
  });

  app.slots.experimental_threadRowMetadata({
    id: "antigravity-telemetry",
    order: 20,
    useData: useAntigravityRowMetadata,
    component: AntigravityThreadRowBadge,
  });

  app.slots.experimental_messageMetadata({
    id: "antigravity-telemetry",
    placement: "actionRow",
    component: AntigravityMessageMeta,
  });

  app.slots.experimental_threadRail({
    id: "antigravity-milestones",
    order: 10,
    component: AntigravityMilestonesRail,
  });
});
