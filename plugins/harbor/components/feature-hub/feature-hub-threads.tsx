import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import {
  experimental_useSidebarThreads as useSidebarThreads,
  useBbContext,
  useBbNavigate,
  useRpc,
  useSdk,
  type PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";

import { FeatureThreadCard } from "@/components/feature-hub/feature-thread-card";
import {
  FeatureDispatchComposer,
  FeatureLinkThreadPicker,
} from "@/components/feature-hub/feature-thread-drawers";
import { useThreadSummaries } from "@/components/feature-hub/use-thread-summaries";
import { Button } from "@bb-ui/button";
import { Icon } from "@bb-ui/icon";
import { useCaptainState } from "@/hooks/use-captain";
import type { FeaturesApi } from "@/hooks/use-harbor-mutations";
import { useMinuteClock } from "@/hooks/use-minute-clock";
import type { FeatureMetaSummary } from "@/lib/domain/feature-meta";
import type {
  FeatureThreadBoardModel,
  FeatureThreadFilter,
  FeatureThreadGrouping,
  FeatureThreadLane,
} from "@/lib/domain/feature-thread-board";
import type { Feature, FeatureMember } from "@/lib/domain/features";
import { threadDisplayTitle } from "@/lib/domain/inbox";
import { errorMessage } from "@/lib/domain/rpc-error";
import { cn } from "@/lib/ui/utils";
import type { harborRpcContract } from "@/server/contract";

const LazyCaptainHeaderStrip = lazy(() =>
  import("@/components/captain/captain-header-strip").then((m) => ({
    default: m.CaptainHeaderStrip,
  })),
);
const LazyCaptainHandoffDialog = lazy(() =>
  import("@/components/captain/captain-handoff-dialog").then((m) => ({
    default: m.CaptainHandoffDialog,
  })),
);

export function FeatureHubThreads({
  feature,
  members,
  api,
  metaSummary,
  board,
  active,
  filter,
  onFilterChange,
  grouping,
  onGroupingChange,
  directoryFilter,
  onClearDirectoryFilter,
  initialDispatchDir,
  onOpenBrief,
  onClose,
}: {
  readonly feature: Feature;
  readonly members: readonly FeatureMember[];
  readonly api: FeaturesApi;
  readonly metaSummary: FeatureMetaSummary;
  readonly board: FeatureThreadBoardModel;
  readonly active: boolean;
  readonly filter: FeatureThreadFilter;
  readonly onFilterChange: (next: FeatureThreadFilter) => void;
  readonly grouping: FeatureThreadGrouping;
  readonly onGroupingChange: (next: FeatureThreadGrouping) => void;
  readonly directoryFilter: string | null;
  readonly onClearDirectoryFilter: () => void;
  readonly initialDispatchDir?:
    | { readonly directory: string; readonly seq: number }
    | string
    | null;
  readonly onOpenBrief: () => void;
  readonly onClose?: () => void;
}) {
  const { threads, projects } = useSidebarThreads();
  const bbContext = useBbContext();
  const navigate = useBbNavigate();
  const rpc = useRpc<typeof harborRpcContract>();
  const sdk = useSdk();
  const now = useMinuteClock();

  const [collapsedLanes, setCollapsedLanes] = useState<Readonly<Record<string, boolean>>>({});
  const [dispatchOpen, setDispatchOpen] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);
  const [cardBusyId, setCardBusyId] = useState<string | null>(null);
  const [captainHandoffOpen, setCaptainHandoffOpen] = useState(false);

  const captainState = useCaptainState();
  const featureCaptain = captainState.settings.enabled
    ? captainState.captainForFeature(feature.id)
    : undefined;
  const featureCaptainMembers = featureCaptain
    ? captainState.crewOfCaptain(featureCaptain.threadId)
    : [];
  const featureCaptainTitle = useMemo(() => {
    if (featureCaptain === undefined) return "Captain";
    const row = threads.find((t) => t.id === featureCaptain.threadId);
    return row ? threadDisplayTitle(row) : `${feature.name} Captain`;
  }, [feature.name, featureCaptain, threads]);

  useEffect(() => {
    setCaptainHandoffOpen(false);
  }, [feature.id, featureCaptain?.threadId]);

  const writableMembers = useMemo(
    () => members.filter((member) => member.role !== "ref"),
    [members],
  );
  const defaultDirectory =
    writableMembers.length === 1 ? (writableMembers[0]?.directory ?? "") : "";
  const [dispatchDirectory, setDispatchDirectory] = useState<string>(defaultDirectory);

  useEffect(() => {
    setDispatchDirectory(defaultDirectory);
  }, [defaultDirectory, feature.id]);

  const lastDispatchReqRef = useRef<string | null>(null);
  useEffect(() => {
    const dir =
      typeof initialDispatchDir === "string"
        ? initialDispatchDir
        : (initialDispatchDir?.directory ?? null);
    const key =
      typeof initialDispatchDir === "string"
        ? initialDispatchDir
        : initialDispatchDir
          ? `${initialDispatchDir.directory}#${initialDispatchDir.seq}`
          : null;
    if (
      dir &&
      key &&
      key !== lastDispatchReqRef.current &&
      writableMembers.some((m) => m.directory === dir)
    ) {
      lastDispatchReqRef.current = key;
      setDispatchDirectory(dir);
      setDispatchOpen(true);
      setLinkOpen(false);
    }
  }, [initialDispatchDir, writableMembers]);

  const visibleThreadsForSummary = useMemo(
    () => board.items.map((item) => item.thread),
    [board.items],
  );
  const summaries = useThreadSummaries(visibleThreadsForSummary, active);

  const existingThreadIds = useMemo(
    () => new Set(board.allItems.map((item) => item.thread.id)),
    [board.allItems],
  );

  const isLaneCollapsed = (lane: FeatureThreadLane): boolean =>
    collapsedLanes[lane.id] ?? lane.defaultCollapsed;

  const toggleLane = (lane: FeatureThreadLane) => {
    setCollapsedLanes((prev) => ({
      ...prev,
      [lane.id]: !isLaneCollapsed(lane),
    }));
  };

  const openThread = (threadId: string) => {
    if (bbContext.threadId === threadId) return;
    navigate.toThread(threadId);
    onClose?.();
  };

  const handleUnlinkThread = async (thread: PluginSidebarThread) => {
    if (cardBusyId !== null) return;
    setCardBusyId(thread.id);
    try {
      const ok = await api.unlinkThread(thread.id);
      if (ok) {
        toast.success(`Unlinked "${threadDisplayTitle(thread)}" from ${feature.name}.`);
      }
    } catch (caught: unknown) {
      toast.error(errorMessage(caught, "Could not unlink thread."));
    } finally {
      setCardBusyId(null);
    }
  };

  const handleStopThread = async (thread: PluginSidebarThread) => {
    if (cardBusyId !== null) return;
    setCardBusyId(thread.id);
    try {
      await sdk.threads.stop({ threadId: thread.id });
      toast.success(`Stopped "${threadDisplayTitle(thread)}".`);
    } catch (caught: unknown) {
      toast.error(errorMessage(caught, "Could not stop thread."));
    } finally {
      setCardBusyId(null);
    }
  };

  const handleSettleThread = async (thread: PluginSidebarThread) => {
    if (cardBusyId !== null) return;
    setCardBusyId(thread.id);
    try {
      const result = await rpc.call("mutateThreadLifecycle", {
        action: "settle",
        threadId: thread.id,
      });
      if (result.ok === false) {
        toast.error(result.message ?? "Could not settle thread.");
      } else {
        toast.success(`Settled "${threadDisplayTitle(thread)}".`);
      }
    } catch (caught: unknown) {
      toast.error(errorMessage(caught, "Could not settle thread."));
    } finally {
      setCardBusyId(null);
    }
  };

  const featureDisabled = feature.state === "archived";
  const filterPills: {
    readonly id: FeatureThreadFilter;
    readonly label: string;
    readonly count: number;
    readonly warn?: boolean;
  }[] = [
    { id: "active", label: "Active", count: board.counts.active },
    {
      id: "needs-you",
      label: "Needs you",
      count: board.counts.needsYou,
      warn: board.counts.needsYou > 0,
    },
    { id: "working", label: "Working", count: board.counts.working },
    { id: "settled", label: "Settled", count: board.counts.settled },
  ];

  return (
    <div
      data-harbor-feature-threads={feature.id}
      className="flex min-h-0 flex-1 flex-col text-xs"
    >
      {featureCaptain === undefined ? null : (
        <Suspense fallback={null}>
          <LazyCaptainHeaderStrip
            key={featureCaptain.threadId}
            captain={featureCaptain}
            captainTitle={featureCaptainTitle}
            memberCount={featureCaptainMembers.length}
            compact
            onHandoff={() => setCaptainHandoffOpen(true)}
          />
          {captainHandoffOpen ? (
            <LazyCaptainHandoffDialog
              open
              captain={featureCaptain}
              members={featureCaptainMembers}
              onClose={() => setCaptainHandoffOpen(false)}
            />
          ) : null}
        </Suspense>
      )}
      {/* Compact toolbar */}
      <div className="flex shrink-0 flex-col gap-1.5 border-b border-border px-3 py-2">
        <fieldset
          aria-label="Filter threads by status"
          className="m-0 flex min-w-0 flex-nowrap items-center gap-0.5 overflow-x-auto border-0 p-0 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {filterPills.map((pill) => {
            const selected = filter === pill.id;
            const showCount = pill.count > 0 || selected;
            return (
              <button
                key={pill.id}
                type="button"
                onClick={() => onFilterChange(pill.id)}
                className={cn(
                  "inline-flex shrink-0 items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[10.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                  selected
                    ? "bg-state-active text-foreground ring-1 ring-border"
                    : "text-muted-foreground hover:bg-state-hover hover:text-foreground",
                )}
              >
                <span>{pill.label}</span>
                {showCount ? (
                  <span
                    className={cn(
                      "rounded-full px-1 text-[9.5px] leading-tight tabular-nums",
                      pill.warn ? "harbor-badge-warning" : "bg-foreground/10",
                    )}
                  >
                    {pill.count}
                  </span>
                ) : null}
              </button>
            );
          })}
        </fieldset>

        <div className="flex items-center justify-between gap-1.5">
          <fieldset
            className="m-0 inline-flex rounded-md border border-border p-0.5"
            aria-label="Group threads"
          >
            {(["status", "repo"] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => onGroupingChange(mode)}
                className={cn(
                  "rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors",
                  grouping === mode
                    ? "bg-state-active text-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {mode === "status" ? "Status" : "Repo"}
              </button>
            ))}
          </fieldset>

          <div className="flex items-center gap-1">
            <Button
              type="button"
              variant={linkOpen ? "secondary" : "ghost"}
              size="sm"
              className="h-6 px-2 text-2xs"
              disabled={featureDisabled}
              onClick={() => {
                setLinkOpen((prev) => !prev);
                setDispatchOpen(false);
              }}
            >
              <Icon name="Link" className="mr-1 size-3" aria-hidden />
              Link
            </Button>
            <Button
              type="button"
              variant={dispatchOpen ? "secondary" : "default"}
              size="sm"
              className="h-6 px-2 text-2xs"
              disabled={featureDisabled}
              onClick={() => {
                setDispatchOpen((prev) => !prev);
                setLinkOpen(false);
              }}
            >
              <Icon name="Plus" className="mr-1 size-3" aria-hidden />
              Dispatch
            </Button>
          </div>
        </div>

        {/* Urgent triage banners */}
        {board.nextNeedsYouId !== null ? (
          <button
            type="button"
            onClick={() => {
              const nextId = board.nextNeedsYouId;
              if (nextId !== null) openThread(nextId);
            }}
            className="harbor-badge-warning flex w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-[11px] font-medium transition-opacity hover:opacity-90"
          >
            <span className="flex min-w-0 items-center gap-1.5 truncate">
              <Icon name="AlertTriangle" className="size-3 shrink-0" aria-hidden />
              <span className="truncate">
                {board.counts.needsYou}{" "}
                {board.counts.needsYou === 1 ? "thread needs" : "threads need"} you
              </span>
            </span>
            <span className="inline-flex shrink-0 items-center gap-0.5 text-[10px]">
              Jump
              <Icon name="ArrowRight" className="size-3" aria-hidden />
            </span>
          </button>
        ) : null}

        {metaSummary.draftCount > 0 ? (
          <button
            type="button"
            onClick={onOpenBrief}
            className="flex w-full items-center justify-between gap-2 rounded-md border border-border/80 bg-muted/30 px-2 py-1 text-left text-[11px] text-foreground transition-colors hover:bg-muted/60"
          >
            <span className="truncate">
              {metaSummary.draftCount} draft{" "}
              {metaSummary.draftCount === 1 ? "decision" : "decisions"} awaiting review
            </span>
            <span className="inline-flex shrink-0 items-center gap-0.5 text-[10px] text-muted-foreground">
              Review
              <Icon name="ArrowRight" className="size-3" aria-hidden />
            </span>
          </button>
        ) : null}

        {directoryFilter !== null ? (
          <div className="flex items-center justify-between rounded-md bg-muted/40 px-2 py-1 text-2xs">
            <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
              <Icon name="FolderGit" className="size-3 shrink-0" aria-hidden />
              <span className="truncate">
                Repo:{" "}
                <span className="font-mono font-medium text-foreground">
                  {directoryFilter}
                </span>
              </span>
            </span>
            <button
              type="button"
              onClick={onClearDirectoryFilter}
              className="inline-flex shrink-0 items-center gap-0.5 text-2xs text-muted-foreground hover:text-foreground"
            >
              <Icon name="CircleX" className="size-3" aria-hidden />
              Clear
            </button>
          </div>
        ) : null}

        {dispatchOpen ? (
          <FeatureDispatchComposer
            feature={feature}
            writableMembers={writableMembers}
            api={api}
            metaSummary={metaSummary}
            active={active}
            initialDirectory={dispatchDirectory}
            onOpenThread={openThread}
            onOpenBrief={onOpenBrief}
            onClose={() => setDispatchOpen(false)}
          />
        ) : null}

        {linkOpen ? (
          <FeatureLinkThreadPicker
            feature={feature}
            threads={threads}
            projects={projects}
            existingThreadIds={existingThreadIds}
            api={api}
            onClose={() => setLinkOpen(false)}
          />
        ) : null}
      </div>

      {/* Main lane list */}
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2.5">
        {board.allItems.length === 0 ? (
          <div className="flex flex-col items-center gap-2.5 rounded-md border border-dashed border-border p-5 text-center">
            <Icon name="Layers" className="size-5 text-muted-foreground/70" aria-hidden />
            <div className="space-y-0.5">
              <p className="text-xs font-medium text-foreground">
                No threads in {feature.name} yet
              </p>
              <p className="text-2xs text-muted-foreground">
                Dispatch a parallel agent or link an existing thread from any project.
              </p>
            </div>
            {!featureDisabled ? (
              <div className="flex flex-wrap items-center justify-center gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  className="h-7 px-2.5 text-2xs"
                  onClick={() => {
                    setDispatchOpen(true);
                    setLinkOpen(false);
                  }}
                >
                  <Icon name="Plus" className="mr-1 size-3" aria-hidden />
                  Dispatch first agent
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 px-2.5 text-2xs"
                  onClick={() => {
                    setLinkOpen(true);
                    setDispatchOpen(false);
                  }}
                >
                  <Icon name="Link" className="mr-1 size-3" aria-hidden />
                  Link existing
                </Button>
              </div>
            ) : null}
            {!metaSummary.hasRequirement ? (
              <button
                type="button"
                onClick={onOpenBrief}
                className="text-2xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
              >
                Set goal &amp; acceptance criteria →
              </button>
            ) : null}
          </div>
        ) : board.lanes.length === 0 ? (
          <div className="flex flex-col items-center gap-2 rounded-md border border-dashed border-border p-4 text-center text-2xs text-muted-foreground">
            <p>No threads match the current filter.</p>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-2xs"
              onClick={() => {
                onFilterChange("active");
                onClearDirectoryFilter();
              }}
            >
              Show active threads
            </Button>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {board.lanes.map((lane) => {
              const collapsed = isLaneCollapsed(lane);
              return (
                <section key={lane.id} className="flex flex-col gap-1.5">
                  <button
                    type="button"
                    onClick={() => toggleLane(lane)}
                    className="flex items-center justify-between gap-2 text-left text-[11px] font-semibold text-muted-foreground hover:text-foreground"
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <Icon
                        name={collapsed ? "ChevronRight" : "ChevronDown"}
                        className="size-3 shrink-0"
                        aria-hidden
                      />
                      <span
                        className={cn(
                          "truncate",
                          lane.tone === "destructive"
                            ? "text-destructive"
                            : lane.tone === "warning"
                              ? "harbor-text-warning"
                              : lane.tone === "primary"
                                ? "text-primary"
                                : lane.tone === "success"
                                  ? "harbor-text-success"
                                  : "text-foreground/85",
                        )}
                      >
                        {lane.label}
                      </span>
                      <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-normal tabular-nums text-muted-foreground">
                        {lane.items.length}
                      </span>
                    </span>
                    {lane.changes ? (
                      <span className="shrink-0 font-mono text-[10px] font-normal tabular-nums">
                        <span className="harbor-text-success">
                          +{lane.changes.insertions}
                        </span>{" "}
                        <span className="text-destructive">
                          -{lane.changes.deletions}
                        </span>
                      </span>
                    ) : null}
                  </button>

                  {collapsed ? null : (
                    <ul className="flex flex-col gap-1.5">
                      {lane.items.map((card) => (
                        <FeatureThreadCard
                          key={card.thread.id}
                          card={card}
                          summary={summaries.get(card.thread.id) ?? null}
                          isCurrent={bbContext.threadId === card.thread.id}
                          now={now}
                          actionBusy={cardBusyId === card.thread.id}
                          onOpen={() => openThread(card.thread.id)}
                          onStop={() => void handleStopThread(card.thread)}
                          onSettle={() => void handleSettleThread(card.thread)}
                          onUnlink={() => void handleUnlinkThread(card.thread)}
                        />
                      ))}
                    </ul>
                  )}
                </section>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
