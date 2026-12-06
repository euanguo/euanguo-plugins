import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  experimental_useSidebarThreads as useSidebarThreads,
  useBbContext,
  useBbNavigate,
  type PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";

import {
  DeliveryPulseBar,
  SpaceThreadCard,
} from "@/components/feature-hub/space-thread-card";
import { useProviderCatalog } from "@/components/feature-hub/use-provider-catalog";
import { useThreadSummaries } from "@/components/feature-hub/use-thread-summaries";
import { Button } from "@bb-ui/button";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Textarea } from "@bb-ui/textarea";
import type { FeaturesApi } from "@/hooks/use-harbor-mutations";
import { useWorkspacePaths } from "@/hooks/use-harbor-state";
import { useHarborStore } from "@/hooks/use-harbor-store";
import { useMinuteClock } from "@/hooks/use-minute-clock";
import {
  buildFeatureSpaceBoard,
  type FeatureSpaceBoardModel,
  type SpaceBoardGrouping,
  type SpaceBoardLane,
  type SpaceThreadFilter,
} from "@/lib/domain/feature-space-board";
import type { Feature, FeatureMember } from "@/lib/domain/features";
import { threadDisplayTitle } from "@/lib/domain/inbox";
import { errorMessage } from "@/lib/domain/rpc-error";
import { toSidebarThread } from "@/lib/domain/settled-threads";
import { cn } from "@/lib/ui/utils";

const REASONING_FALLBACK_LEVELS = ["low", "medium", "high", "max"] as const;

export function FeatureHubThreads({
  feature,
  members,
  api,
  board,
  active,
  filter,
  onFilterChange,
  grouping,
  onGroupingChange,
  directoryFilter,
  onClearDirectoryFilter,
  initialDispatchDir,
  onOpenChanges,
  onClose,
}: {
  readonly feature: Feature;
  readonly members: readonly FeatureMember[];
  readonly api: FeaturesApi;
  readonly board: FeatureSpaceBoardModel;
  readonly active: boolean;
  readonly filter: SpaceThreadFilter;
  readonly onFilterChange: (next: SpaceThreadFilter) => void;
  readonly grouping: SpaceBoardGrouping;
  readonly onGroupingChange: (next: SpaceBoardGrouping) => void;
  readonly directoryFilter: string | null;
  readonly onClearDirectoryFilter: () => void;
  readonly initialDispatchDir?:
    | { readonly directory: string; readonly seq: number }
    | string
    | null;
  readonly onOpenChanges: () => void;
  readonly onClose?: () => void;
}) {
  const { threads, projects } = useSidebarThreads();
  const bbContext = useBbContext();
  const navigate = useBbNavigate();
  const now = useMinuteClock();
  const workspacePaths = useWorkspacePaths();
  const modelControlId = useId();

  const [collapsedLanes, setCollapsedLanes] = useState<Readonly<Record<string, boolean>>>({});
  const [dispatchOpen, setDispatchOpen] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);

  // Dispatch composer state
  const policy = api.policyOf(feature.id);
  const writableMembers = useMemo(
    () => members.filter((member) => member.role !== "ref"),
    [members],
  );
  const [dispatchFolder, setDispatchFolder] = useState<string>("");
  const [dispatchTitle, setDispatchTitle] = useState("");
  const [dispatchPrompt, setDispatchPrompt] = useState("");
  const [dispatchProvider, setDispatchProvider] = useState<string>("");
  const [dispatchModel, setDispatchModel] = useState<string>("");
  const [dispatchReasoning, setDispatchReasoning] = useState<string>("");
  const [dispatchAttachBrief, setDispatchAttachBrief] = useState<boolean>(
    policy.autoAttachBrief,
  );
  const [dispatchParentSelf, setDispatchParentSelf] = useState<boolean>(false);
  const [showAdvancedDispatch, setShowAdvancedDispatch] = useState(false);
  const [dispatchBusy, setDispatchBusy] = useState(false);

  // Link external thread state
  const [linkQuery, setLinkQuery] = useState("");
  const [linkingId, setLinkingId] = useState<string | null>(null);
  const [unlinkingId, setUnlinkingId] = useState<string | null>(null);

  useEffect(() => {
    setDispatchProvider(policy.defaultProvider ?? "");
    setDispatchModel(policy.defaultModel ?? "");
    setDispatchReasoning(policy.defaultReasoning ?? "");
    setDispatchAttachBrief(policy.autoAttachBrief);
  }, [
    feature.id,
    policy.autoAttachBrief,
    policy.defaultModel,
    policy.defaultProvider,
    policy.defaultReasoning,
  ]);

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
      setDispatchFolder(dir);
      setDispatchOpen(true);
      setLinkOpen(false);
    }
  }, [initialDispatchDir, writableMembers]);

  const { providers, models } = useProviderCatalog(
    dispatchProvider.trim() || null,
    active && dispatchOpen && showAdvancedDispatch,
  );
  const selectedModelMeta = models.find((m) => m.id === dispatchModel);
  const reasoningOptions =
    selectedModelMeta && selectedModelMeta.reasoningLevels.length > 0
      ? selectedModelMeta.reasoningLevels
      : REASONING_FALLBACK_LEVELS;

  const visibleThreadsForSummary = useMemo(
    () => board.items.map((item) => item.thread),
    [board.items],
  );
  const summaries = useThreadSummaries(visibleThreadsForSummary, active);

  const projectNameById = useMemo(
    () => new Map(projects.map((p) => [p.id, p.name])),
    [projects],
  );

  // Candidate external threads that are not already in this feature board.
  const linkCandidates = useMemo(() => {
    if (!linkOpen) return [];
    const existingIds = new Set(board.allItems.map((item) => item.thread.id));
    const q = linkQuery.trim().toLowerCase();
    return threads
      .filter((t) => {
        if (t.isArchived || t.isHidden || existingIds.has(t.id)) return false;
        if (q.length === 0) return true;
        const title = threadDisplayTitle(t).toLowerCase();
        const proj = (projectNameById.get(t.projectId) ?? "").toLowerCase();
        const branch = (t.environment?.branchName ?? "").toLowerCase();
        return title.includes(q) || proj.includes(q) || branch.includes(q);
      })
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 12);
  }, [board.allItems, linkOpen, linkQuery, projectNameById, threads]);

  const isLaneCollapsed = (lane: SpaceBoardLane): boolean =>
    collapsedLanes[lane.id] ?? lane.defaultCollapsed;

  const toggleLane = (lane: SpaceBoardLane) => {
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

  const handleDispatch = async (event: React.FormEvent) => {
    event.preventDefault();
    const prompt = dispatchPrompt.trim();
    if (prompt.length === 0 || dispatchBusy) return;
    setDispatchBusy(true);
    try {
      const { threadId } = await api.dispatchThread({
        featureId: feature.id,
        folder: dispatchFolder.trim() || null,
        prompt,
        title: dispatchTitle.trim() || null,
        parentThreadId:
          dispatchParentSelf && bbContext.threadId ? bbContext.threadId : null,
        providerId: dispatchProvider.trim() || null,
        model: dispatchModel.trim() || null,
        reasoningLevel: dispatchReasoning.trim() || null,
        attachBrief: dispatchAttachBrief,
      });
      // Stay in the Space board for rapid multi-thread fan-out; offer 1-click Open.
      setDispatchPrompt("");
      setDispatchTitle("");
      toast.success(
        `Dispatched into ${dispatchFolder.trim() || "Feature Root"}.`,
        {
          action: {
            label: "Open",
            onClick: () => openThread(threadId),
          },
        },
      );
    } catch (caught: unknown) {
      toast.error(errorMessage(caught, "Could not dispatch thread."));
    } finally {
      setDispatchBusy(false);
    }
  };

  const handleLinkThread = async (thread: PluginSidebarThread) => {
    if (linkingId !== null) return;
    setLinkingId(thread.id);
    try {
      const ok = await api.linkThread(thread.id, feature.id);
      if (ok) {
        toast.success(`Linked "${threadDisplayTitle(thread)}" to ${feature.name}.`);
      } else {
        toast.error("Could not link thread.");
      }
    } catch (caught: unknown) {
      toast.error(errorMessage(caught, "Could not link thread."));
    } finally {
      setLinkingId(null);
    }
  };

  const handleUnlinkThread = async (thread: PluginSidebarThread) => {
    if (unlinkingId !== null) return;
    setUnlinkingId(thread.id);
    try {
      const ok = await api.unlinkThread(thread.id);
      if (ok) {
        toast.success(`Removed "${threadDisplayTitle(thread)}" from ${feature.name}.`);
      }
    } catch (caught: unknown) {
      toast.error(errorMessage(caught, "Could not unlink thread."));
    } finally {
      setUnlinkingId(null);
    }
  };

  const featureDisabled = feature.state === "archived";
  const filterPills: {
    readonly id: SpaceThreadFilter;
    readonly label: string;
    readonly count: number;
    readonly warn?: boolean;
  }[] = [
    { id: "all", label: "Active", count: board.counts.all },
    {
      id: "needs-you",
      label: "Needs you",
      count: board.counts.needsYou,
      warn: board.counts.needsYou > 0,
    },
    { id: "working", label: "Working", count: board.counts.working },
    { id: "ready", label: "Ready", count: board.counts.ready },
    { id: "settled", label: "Settled", count: board.counts.settled },
  ];

  // Ensure workspacePaths stays referenced when linked threads show path hint
  void workspacePaths;

  return (
    <div
      data-harbor-space-board={feature.id}
      className="flex min-h-0 flex-1 flex-col text-xs"
    >
      {/* Top command & triage strip */}
      <div className="flex shrink-0 flex-col gap-2 border-b border-border px-3 py-2">
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <fieldset
            aria-label="Filter threads by status"
            className="m-0 flex max-w-full flex-nowrap items-center gap-0.5 overflow-x-auto border-0 p-0 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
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

          <div className="flex flex-wrap items-center gap-1">
            {board.nextNeedsYouId !== null ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-6 px-2 text-2xs"
                onClick={() => {
                  const nextId = board.nextNeedsYouId;
                  if (nextId !== null) openThread(nextId);
                }}
              >
                <Icon name="ArrowRight" className="mr-1 size-3" aria-hidden />
                Next needs you
              </Button>
            ) : null}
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

        {directoryFilter !== null ? (
          <div className="flex items-center justify-between rounded-md bg-muted/40 px-2 py-1 text-2xs">
            <span className="flex items-center gap-1.5 text-muted-foreground">
              <Icon name="FolderGit" className="size-3" aria-hidden />
              Filtered by repository:{" "}
              <span className="font-mono font-medium text-foreground">
                {directoryFilter}
              </span>
            </span>
            <button
              type="button"
              onClick={onClearDirectoryFilter}
              className="inline-flex items-center gap-0.5 text-2xs text-muted-foreground hover:text-foreground"
            >
              <Icon name="CircleX" className="size-3" aria-hidden />
              Clear
            </button>
          </div>
        ) : null}

        {/* Inline Dispatch composer */}
        {dispatchOpen ? (
          <form
            onSubmit={(e) => void handleDispatch(e)}
            className="flex flex-col gap-2 rounded-md border border-border bg-muted/20 p-2.5"
          >
            <div className="flex flex-col gap-1.5">
              <label className="flex items-center gap-1.5 text-2xs text-muted-foreground">
                <span className="shrink-0">Target</span>
                <select
                  aria-label="Dispatch target workspace"
                  value={dispatchFolder}
                  onChange={(e) => setDispatchFolder(e.target.value)}
                  className="h-6 min-w-0 flex-1 rounded-md border border-border bg-background px-2 text-2xs text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                >
                  <option value="">Feature Root (orchestrator)</option>
                  {writableMembers.map((member) => (
                    <option key={member.directory} value={member.directory}>
                      {member.directory}
                      {member.branch ? ` (${member.branch})` : ""}
                    </option>
                  ))}
                </select>
              </label>
              <div className="flex items-center gap-1.5">
                <Input
                  value={dispatchTitle}
                  onChange={(e) => setDispatchTitle(e.target.value)}
                  placeholder="Optional short title…"
                  className="h-6 min-w-0 flex-1 text-2xs"
                />
                <button
                  type="button"
                  onClick={() => setShowAdvancedDispatch((v) => !v)}
                  className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-2xs text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <Icon name="SlidersHorizontal" className="size-3" aria-hidden />
                  {showAdvancedDispatch ? "Hide model" : "Model"}
                </button>
              </div>
            </div>

            {showAdvancedDispatch ? (
              <div className="grid grid-cols-2 gap-1.5">
                <label className="flex min-w-0 flex-col gap-0.5 text-[10px] text-muted-foreground">
                  <span>Provider</span>
                  <select
                    aria-label="Dispatch provider"
                    value={dispatchProvider}
                    onChange={(e) => {
                      setDispatchProvider(e.target.value);
                      setDispatchModel("");
                    }}
                    className="h-6 min-w-0 rounded-md border border-border bg-background px-1.5 text-2xs text-foreground"
                  >
                    <option value="">Default</option>
                    {providers.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex min-w-0 flex-col gap-0.5 text-[10px] text-muted-foreground">
                  <span>Reasoning</span>
                  <select
                    aria-label="Dispatch reasoning level"
                    value={dispatchReasoning}
                    onChange={(e) => setDispatchReasoning(e.target.value)}
                    className="h-6 min-w-0 rounded-md border border-border bg-background px-1.5 text-2xs text-foreground"
                  >
                    <option value="">Default</option>
                    {reasoningOptions.map((level) => (
                      <option key={level} value={level}>
                        {level}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="col-span-2 flex min-w-0 flex-col gap-0.5 text-[10px] text-muted-foreground">
                  <label htmlFor={modelControlId}>Model</label>
                  {models.length > 0 ? (
                    <select
                      id={modelControlId}
                      aria-label="Dispatch model"
                      value={dispatchModel}
                      onChange={(e) => setDispatchModel(e.target.value)}
                      className="h-6 min-w-0 rounded-md border border-border bg-background px-1.5 text-2xs text-foreground"
                    >
                      <option value="">Default</option>
                      {models.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <Input
                      id={modelControlId}
                      value={dispatchModel}
                      onChange={(e) => setDispatchModel(e.target.value)}
                      placeholder="Default"
                      className="h-6 text-2xs"
                    />
                  )}
                </div>
              </div>
            ) : null}

            <Textarea
              value={dispatchPrompt}
              onChange={(e) => setDispatchPrompt(e.target.value)}
              placeholder="Describe an independent slice for a parallel agent to run…"
              rows={2}
              className="min-h-[3.25rem] resize-y text-xs"
            />

            <div className="flex flex-col gap-1.5">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-2xs text-muted-foreground">
                <label className="inline-flex cursor-pointer items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={dispatchAttachBrief}
                    onChange={(e) => setDispatchAttachBrief(e.target.checked)}
                    className="size-3 rounded border-border accent-primary"
                  />
                  <span>Attach brief &amp; decisions</span>
                </label>
                {bbContext.threadId ? (
                  <label className="inline-flex cursor-pointer items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={dispatchParentSelf}
                      onChange={(e) => setDispatchParentSelf(e.target.checked)}
                      className="size-3 rounded border-border accent-primary"
                    />
                    <span>Child of current thread</span>
                  </label>
                ) : null}
              </div>
              <div className="flex items-center justify-end gap-1.5">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-6 px-2 text-2xs"
                  onClick={() => setDispatchOpen(false)}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  className="h-6 px-2.5 text-2xs"
                  disabled={dispatchBusy || dispatchPrompt.trim().length === 0}
                >
                  {dispatchBusy ? "Dispatching…" : "Send & stay"}
                </Button>
              </div>
            </div>
          </form>
        ) : null}

        {/* Inline Link external thread picker */}
        {linkOpen ? (
          <div className="flex flex-col gap-1.5 rounded-md border border-border bg-muted/20 p-2.5">
            <div className="flex items-center gap-1.5">
              <Input
                value={linkQuery}
                onChange={(e) => setLinkQuery(e.target.value)}
                placeholder="Filter by title, project, or branch…"
                className="h-6 flex-1 text-2xs"
              />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-2xs"
                onClick={() => setLinkOpen(false)}
              >
                Done
              </Button>
            </div>
            {linkCandidates.length === 0 ? (
              <div className="py-1.5 text-center text-2xs text-muted-foreground">
                No matching unlinked active threads found.
              </div>
            ) : (
              <ul className="flex max-h-[10.5rem] flex-col gap-0.5 overflow-y-auto pr-0.5">
                {linkCandidates.map((candidate) => (
                  <li
                    key={candidate.id}
                    className="flex items-center justify-between gap-2 rounded px-1.5 py-1 hover:bg-muted/50"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-2xs font-medium text-foreground">
                        {threadDisplayTitle(candidate)}
                      </div>
                      <div className="truncate text-[10px] text-muted-foreground">
                        {projectNameById.get(candidate.projectId) ?? candidate.projectId}
                        {candidate.environment?.branchName
                          ? ` · ${candidate.environment.branchName}`
                          : ""}
                      </div>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-5 shrink-0 px-2 text-[10px]"
                      disabled={linkingId === candidate.id}
                      onClick={() => void handleLinkThread(candidate)}
                    >
                      {linkingId === candidate.id ? "Linking…" : "Link"}
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}
      </div>

      {/* Main scrollable lanes */}
      <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto p-3">
        {board.lanes.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 rounded-md border border-dashed border-border px-4 py-8 text-center">
            <Icon name="Layers" className="size-5 text-muted-foreground/60" aria-hidden />
            <div className="text-xs font-medium text-foreground">
              {board.allItems.length === 0
                ? "No threads in this feature yet"
                : "No threads match the active filter"}
            </div>
            <p className="max-w-xs text-2xs text-muted-foreground">
              {board.allItems.length === 0
                ? "Dispatch parallel agent threads into the Feature Root or any writable repository, or link an existing thread from another project."
                : "Clear the status or repository filter to inspect all threads in this feature."}
            </p>
            <div className="mt-1 flex items-center gap-1.5">
              {board.allItems.length === 0 && !featureDisabled ? (
                <Button
                  type="button"
                  size="sm"
                  className="h-7 px-2.5 text-2xs"
                  onClick={() => setDispatchOpen(true)}
                >
                  <Icon name="Plus" className="mr-1 size-3" aria-hidden />
                  Dispatch first thread
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 px-2.5 text-2xs"
                  onClick={() => {
                    onFilterChange("all");
                    onClearDirectoryFilter();
                  }}
                >
                  Show all threads
                </Button>
              )}
            </div>
          </div>
        ) : (
          board.lanes.map((lane) => {
            const collapsed = isLaneCollapsed(lane);
            return (
              <section key={lane.id} aria-label={lane.label} className="flex flex-col gap-1">
                <button
                  type="button"
                  aria-expanded={!collapsed}
                  onClick={() => toggleLane(lane)}
                  className="flex w-full items-center gap-1.5 rounded-md px-1 py-0.5 text-left text-2xs font-medium text-muted-foreground hover:bg-muted/40 hover:text-foreground"
                >
                  <Icon
                    name={collapsed ? "ChevronRight" : "ChevronDown"}
                    className="size-3 shrink-0 opacity-70"
                    aria-hidden
                  />
                  <span>{lane.label}</span>
                  <span className="h-px flex-1 bg-border/70" />
                  <span className="tabular-nums text-[10px]">{lane.items.length}</span>
                </button>
                {collapsed ? null : (
                  <ul className="flex flex-col gap-1">
                    {lane.items.map((card) => (
                      <SpaceThreadCard
                        key={card.thread.id}
                        card={card}
                        summary={summaries.get(card.thread.id) ?? null}
                        isCurrent={bbContext.threadId === card.thread.id}
                        now={now}
                        unlinking={unlinkingId === card.thread.id}
                        onOpen={() => openThread(card.thread.id)}
                        onUnlink={() => void handleUnlinkThread(card.thread)}
                      />
                    ))}
                  </ul>
                )}
              </section>
            );
          })
        )}
      </div>

      {/* Bottom Delivery Pulse bar */}
      <DeliveryPulseBar board={board} onOpenChanges={onOpenChanges} />
    </div>
  );
}

/**
 * Helper used by `FeatureHubContent` so both the `Threads` tab and the `Changes`
 * Delivery Matrix share one derived Space board without duplicating work.
 */
export function useFeatureSpaceBoardData(input: {
  readonly feature: Feature | null;
  readonly members: readonly FeatureMember[];
  readonly api: FeaturesApi;
  readonly filter: SpaceThreadFilter;
  readonly grouping: SpaceBoardGrouping;
  readonly directoryFilter: string | null;
  readonly activeThreadId: string | null;
  readonly workspacePullRequests?: ReadonlyMap<string, import("@/lib/domain/pull-request").WorkspacePullRequest>;
  readonly workspaceChanges?: ReadonlyMap<
    string,
    { readonly insertions: number; readonly deletions: number }
  >;
  readonly settledThreadIds?: ReadonlySet<string>;
}): FeatureSpaceBoardModel | null {
  const { threads, projects } = useSidebarThreads();
  const workspacePaths = useWorkspacePaths();
  const settledRows = useHarborStore((s) => s.settledRows);
  const lifecycleRows = useHarborStore((s) => s.lifecycleRows);

  const projectNames = useMemo(
    () => new Map(projects.map((p) => [p.id, p.name])),
    [projects],
  );

  const mergedThreads = useMemo(() => {
    if (settledRows.length === 0) return threads;
    const seen = new Set(threads.map((t) => t.id));
    const extras: PluginSidebarThread[] = [];
    for (const row of settledRows) {
      if (!seen.has(row.id)) {
        seen.add(row.id);
        extras.push(toSidebarThread(row));
      }
    }
    return extras.length === 0 ? threads : [...threads, ...extras];
  }, [settledRows, threads]);

  const effectiveSettledIds = useMemo(() => {
    if (input.settledThreadIds !== undefined) return input.settledThreadIds;
    const ids = new Set<string>();
    for (const row of settledRows) ids.add(row.id);
    for (const [threadId, row] of lifecycleRows) {
      if (row.settledAt !== null) ids.add(threadId);
    }
    return ids;
  }, [input.settledThreadIds, lifecycleRows, settledRows]);

  return useMemo(() => {
    if (input.feature === null) return null;
    return buildFeatureSpaceBoard({
      feature: input.feature,
      members: input.members,
      adoptions: input.api.adoptions,
      threadLinks: input.api.threadLinks,
      threads: mergedThreads,
      settledThreadIds: effectiveSettledIds,
      projectNames,
      workspacePaths: workspacePaths.environments,
      workspacePullRequests: input.workspacePullRequests,
      workspaceChanges: input.workspaceChanges,
      filter: input.filter,
      grouping: input.grouping,
      directoryFilter: input.directoryFilter,
      activeThreadId: input.activeThreadId,
    });
  }, [
    effectiveSettledIds,
    input.activeThreadId,
    input.api.adoptions,
    input.api.threadLinks,
    input.directoryFilter,
    input.feature,
    input.filter,
    input.grouping,
    input.members,
    input.workspaceChanges,
    input.workspacePullRequests,
    mergedThreads,
    projectNames,
    workspacePaths.environments,
  ]);
}
