import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  experimental_useFixedTabTarget as useFixedTabTarget,
  experimental_useSidebarThreads as useSidebarThreads,
  useBbContext,
  useBbNavigate,
  type ExperimentalThreadTabProps,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";

import { FeatureHubBrief } from "@/components/feature-hub/feature-hub-brief";
import { FeatureHubNow } from "@/components/feature-hub/feature-hub-now";
import { FeatureHubDelivery } from "@/components/feature-hub/feature-hub-delivery";
import { FeatureHubThreads } from "@/components/feature-hub/feature-hub-threads";
import {
  FEATURE_HUB_TAB_REF,
  buildHubTargetKey,
  resolveHubSection,
  type FeatureHubSection,
  type FeatureHubTabTarget,
} from "@/components/feature-hub/hub-tab-ref";
import { useFeatureThreadBoard } from "@/components/feature-hub/use-feature-thread-board";
import { useThreadFeature } from "@/components/feature-hub/use-thread-feature";
import { RenameDialog } from "@/components/inbox/rename-dialog";
import { Z_DIALOG_POPOVER } from "@/components/ui/overlay-layers";
import { HarborTooltipProvider } from "@/components/ui/tooltip";
import { Badge } from "@bb-ui/badge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@bb-ui/dropdown-menu";
import { EmptyState } from "@bb-ui/empty-state";
import { Icon } from "@bb-ui/icon";
import { ScrollArea } from "@bb-ui/scroll-area";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@bb-ui/tabs";
import { useFeatureGitStatus } from "@/hooks/use-feature-git";
import { useFeatures } from "@/hooks/use-harbor-mutations";
import { useWorkspaceIndex } from "@/hooks/use-workspace-index";
import { resolveDefaultHubSection } from "@/lib/domain/feature-membership";
import type { FeatureMeta } from "@/lib/domain/feature-meta";
import type { FeatureLiveState } from "@/lib/schemas/feature";
import type {
  FeatureThreadFilter,
  FeatureThreadGrouping,
} from "@/lib/domain/feature-thread-board";
import { copyWithAnnouncement } from "@/lib/ui/clipboard";
import { cn } from "@/lib/ui/utils";
import { useWorkspaceChangeCounts } from "@/lib/ui/workspace-change-counts";
import { useWorkspacePullRequests } from "@/lib/ui/workspace-pull-requests";

const FeatureParkDialog = lazy(() =>
  import("@/components/inbox/feature-park-dialog").then((m) => ({
    default: m.FeatureParkDialog,
  })),
);
const FeatureEndDialog = lazy(() =>
  import("@/components/inbox/feature-end-dialog").then((m) => ({
    default: m.FeatureEndDialog,
  })),
);

type HubHeaderActionDialog = "rename" | "park" | "finish" | "delete" | null;

export interface FeatureHubContentProps {
  readonly featureId: string;
  readonly initialSection?: FeatureHubSection;
  readonly initialDirectory?: string | null;
  readonly targetSeq?: number;
  readonly hideHeader?: boolean;
  readonly onClose?: () => void;
}

export function FeatureHubContent({
  featureId,
  initialSection,
  initialDirectory,
  targetSeq,
  hideHeader = false,
  onClose,
}: FeatureHubContentProps) {
  const api = useFeatures();
  const bbContext = useBbContext();
  const navigate = useBbNavigate();
  const workspaceIndex = useWorkspaceIndex();
  const { threads } = useSidebarThreads();
  const feature = api.byId.get(featureId) ?? null;

  const members = useMemo(
    () => api.members.filter((member) => member.featureId === featureId),
    [api.members, featureId],
  );

  // Single PR + diff subscription covering both feature workspaces and linked threads.
  const featureEnvIds = useMemo(() => {
    const ids = new Set<string>();
    const workspaces = workspaceIndex.byFeature?.get(featureId) ?? [];
    for (const ws of workspaces) {
      for (const envId of ws.environmentIds) ids.add(envId);
    }
    for (const thread of threads) {
      const envId = thread.environment?.id ?? null;
      if (envId !== null && api.threadLinks[thread.id] === featureId) {
        ids.add(envId);
      }
    }
    return [...ids];
  }, [api.threadLinks, featureId, threads, workspaceIndex.byFeature]);

  const workspacePullRequests = useWorkspacePullRequests(featureEnvIds);
  const workspaceChanges = useWorkspaceChangeCounts(featureEnvIds);

  const [threadFilter, setThreadFilter] = useState<FeatureThreadFilter>("active");
  const [threadGrouping, setThreadGrouping] = useState<FeatureThreadGrouping>("status");
  const [threadDirectoryFilter, setThreadDirectoryFilter] = useState<string | null>(null);
  const [dispatchRequest, setDispatchRequest] = useState<
    { readonly directory: string; readonly seq: number } | null
  >(null);
  const [headerDialog, setHeaderDialog] = useState<HubHeaderActionDialog>(null);
  const [fullMeta, setFullMeta] = useState<FeatureMeta | null>(null);
  const [liveState, setLiveState] = useState<FeatureLiveState | null>(null);
  const [metaNonce, setMetaNonce] = useState(0);

  const reloadMeta = useCallback(() => setMetaNonce((n) => n + 1), []);

  const board = useFeatureThreadBoard({
    feature,
    members,
    api,
    filter: threadFilter,
    grouping: threadGrouping,
    directoryFilter: threadDirectoryFilter,
    activeThreadId: bbContext.threadId ?? null,
    workspacePullRequests,
    workspaceChanges,
  });

  const metaSummary = api.metaOf(featureId);
  const metaVersion = `${metaSummary.decisionCount}:${metaSummary.activeDecisionCount}:${metaSummary.draftCount}:${metaSummary.refCount}:${metaSummary.openQuestionCount}:${metaSummary.blockerCount}:${metaSummary.hasRequirement ? 1 : 0}:${metaSummary.acceptanceSet ? 1 : 0}:${metaSummary.lastDecisionAt ?? 0}`;

  const { getMeta, getState } = api;
  useEffect(() => {
    let cancelled = false;
    void getMeta(featureId)
      .then((loaded) => {
        if (!cancelled) setFullMeta(loaded);
      })
      .catch(() => {
        if (!cancelled) setFullMeta(null);
      });
    void getState(featureId)
      .then((loaded) => {
        if (!cancelled) setLiveState(loaded);
      })
      .catch(() => {
        if (!cancelled) setLiveState(null);
      });
    return () => {
      cancelled = true;
    };
  }, [featureId, getMeta, getState, metaNonce, metaVersion]);

  const defaultSection = resolveDefaultHubSection({
    needsYouCount: board?.counts.needsYou ?? 0,
    draftCount: metaSummary.draftCount,
    threadCount: board?.counts.active ?? 0,
  });

  const [section, setSection] = useState<FeatureHubSection>(() =>
    initialSection !== undefined
      ? resolveHubSection(initialSection, defaultSection)
      : defaultSection,
  );
  const [requestedDir, setRequestedDir] = useState<
    { readonly directory: string; readonly seq: number } | undefined
  >(() =>
    initialDirectory
      ? { directory: initialDirectory, seq: targetSeq ?? 0 }
      : undefined,
  );

  const userPickedTabRef = useRef(initialSection !== undefined);
  const prevFeatureIdRef = useRef<string>(featureId);
  const lastTargetKeyRef = useRef<string>(
    buildHubTargetKey({ featureId, section: initialSection, directory: initialDirectory, targetSeq }),
  );
  const internalSeqRef = useRef(0);

  useEffect(() => {
    const nextKey = buildHubTargetKey({
      featureId,
      section: initialSection,
      directory: initialDirectory,
      targetSeq,
    });
    const featureSwitched = prevFeatureIdRef.current !== featureId;
    if (featureSwitched) {
      prevFeatureIdRef.current = featureId;
      lastTargetKeyRef.current = nextKey;
      userPickedTabRef.current = initialSection !== undefined;
      setThreadFilter("active");
      setThreadDirectoryFilter(null);
      setDispatchRequest(null);
      setHeaderDialog(null);
      setSection(
        initialSection !== undefined
          ? resolveHubSection(initialSection, defaultSection)
          : defaultSection,
      );
      setRequestedDir(
        initialDirectory
          ? { directory: initialDirectory, seq: targetSeq ?? 0 }
          : undefined,
      );
      return;
    }
    if (nextKey !== lastTargetKeyRef.current) {
      lastTargetKeyRef.current = nextKey;
      if (initialSection !== undefined) {
        userPickedTabRef.current = true;
        setSection(resolveHubSection(initialSection, defaultSection));
      }
      if (initialDirectory) {
        internalSeqRef.current += 1;
        setRequestedDir({
          directory: initialDirectory,
          seq: targetSeq ?? internalSeqRef.current,
        });
      }
    }
  }, [defaultSection, featureId, initialDirectory, initialSection, targetSeq]);

  useEffect(() => {
    if (initialSection === undefined && !userPickedTabRef.current) {
      setSection(defaultSection);
    }
  }, [defaultSection, initialSection]);

  const gitStatusQuery = useFeatureGitStatus(feature?.id ?? null, {
    enabled: feature !== null,
  });

  if (feature === null) {
    return (
      <div className="flex h-full items-center justify-center p-4 text-xs text-muted-foreground">
        Feature is no longer available.
      </div>
    );
  }

  const gitSummary = gitStatusQuery.data ?? null;
  const activeThreadsCount = board?.counts.active ?? 0;
  const needsYouCount = board?.counts.needsYou ?? 0;
  const dirtyLinkedCount =
    board?.linkedWorkspaces.filter(
      (ws) => ws.changes !== null && (ws.changes.insertions > 0 || ws.changes.deletions > 0),
    ).length ?? 0;
  const deliveryBadge = (gitSummary?.dirtyRepoCount ?? 0) + dirtyLinkedCount;

  const openQuestionCount = (liveState?.questions ?? []).filter(
    (question) => question.status === "open",
  ).length;
  const suggestedTaskCount = (liveState?.tasks ?? []).filter(
    (task) => task.status === "suggested",
  ).length;
  const nowBadge = needsYouCount + metaSummary.draftCount + openQuestionCount;

  const tabs: {
    readonly id: FeatureHubSection;
    readonly label: string;
    readonly badge?: number;
    readonly warnBadge?: boolean;
    readonly badgeTitle?: string;
  }[] = [
    {
      id: "now",
      label: "Now",
      badge: nowBadge + suggestedTaskCount,
      warnBadge: needsYouCount > 0 || metaSummary.draftCount > 0 || openQuestionCount > 0,
      badgeTitle:
        nowBadge > 0
          ? `${needsYouCount} waiting thread${needsYouCount === 1 ? "" : "s"}, ${metaSummary.draftCount} draft decision${metaSummary.draftCount === 1 ? "" : "s"}, ${openQuestionCount} open question${openQuestionCount === 1 ? "" : "s"}`
          : suggestedTaskCount > 0
            ? `${suggestedTaskCount} proposed task${suggestedTaskCount === 1 ? "" : "s"}`
            : undefined,
    },
    {
      id: "threads",
      label: "Threads",
      badge: activeThreadsCount,
      warnBadge: needsYouCount > 0,
      badgeTitle:
        needsYouCount > 0
          ? `${needsYouCount} thread${needsYouCount === 1 ? "" : "s"} waiting for you or failed`
          : undefined,
    },
    {
      id: "delivery",
      label: "Delivery",
      badge: deliveryBadge > 0 ? deliveryBadge : members.length,
      warnBadge: deliveryBadge > 0,
      badgeTitle:
        deliveryBadge > 0
          ? `${deliveryBadge} dirty ${deliveryBadge === 1 ? "workspace" : "workspaces"}`
          : `${members.length} attached ${members.length === 1 ? "repository" : "repositories"}`,
    },
    {
      id: "brief",
      label: "Brief",
      badge:
        metaSummary.draftCount > 0
          ? metaSummary.draftCount
          : metaSummary.activeDecisionCount,
      warnBadge: metaSummary.draftCount > 0,
      badgeTitle:
        metaSummary.draftCount > 0
          ? `${metaSummary.draftCount} draft ${metaSummary.draftCount === 1 ? "decision" : "decisions"} awaiting confirmation`
          : undefined,
    },
  ];

  const selectTab = (nextSection: FeatureHubSection) => {
    userPickedTabRef.current = true;
    setSection(nextSection);
  };

  const openThreadsForRepo = (directory: string) => {
    userPickedTabRef.current = true;
    setThreadFilter("active");
    setThreadDirectoryFilter(directory);
    setSection("threads");
  };

  const openDispatchInRepo = (directory: string) => {
    userPickedTabRef.current = true;
    internalSeqRef.current += 1;
    setThreadDirectoryFilter(null);
    setDispatchRequest({ directory, seq: internalSeqRef.current });
    setSection("threads");
  };

  const codeWorkspacePath =
    feature.rootPath === null
      ? null
      : `${feature.rootPath}/${feature.slug}.code-workspace`;

  const statusBadgeText =
    feature.state === "parked"
      ? "Parked"
      : feature.state === "archived"
        ? "Finished"
        : "Active";

  const handleWake = () => {
    void api
      .unpark(feature.id)
      .then(() => toast.success(`Woke "${feature.name}".`))
      .catch((err: unknown) =>
        toast.error(err instanceof Error ? err.message : "Could not wake feature."),
      );
  };

  const handleReopen = () => {
    void api
      .reopen(feature.id)
      .then(() => toast.success(`Reopened "${feature.name}".`))
      .catch((err: unknown) =>
        toast.error(err instanceof Error ? err.message : "Could not reopen feature."),
      );
  };

  const featureActionsMenu = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`Feature actions for ${feature.name}`}
          className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-state-hover hover:text-foreground"
        >
          <Icon name="MoreHorizontal" className="size-3.5" aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        data-harbor-overlay="dialog-popover"
        className={Z_DIALOG_POPOVER}
      >
        {feature.state === "parked" ? (
          <>
            <DropdownMenuItem onSelect={handleWake}>
              <Icon name="Play" className="mr-2 size-3.5" aria-hidden />
              Wake feature
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setHeaderDialog("park")}>
              <Icon name="Clock" className="mr-2 size-3.5" aria-hidden />
              Edit park settings…
            </DropdownMenuItem>
          </>
        ) : feature.state === "archived" ? (
          <DropdownMenuItem onSelect={handleReopen}>
            <Icon name="Play" className="mr-2 size-3.5" aria-hidden />
            Reopen feature
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem onSelect={() => setHeaderDialog("park")}>
            <Icon name="Clock" className="mr-2 size-3.5" aria-hidden />
            Park feature…
          </DropdownMenuItem>
        )}

        <DropdownMenuItem onSelect={() => setHeaderDialog("rename")}>
          <Icon name="Edit" className="mr-2 size-3.5" aria-hidden />
          Rename…
        </DropdownMenuItem>

        {feature.rootPath ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={() => {
                if (feature.rootPath) {
                  void copyWithAnnouncement(feature.rootPath, "Feature folder path");
                }
              }}
            >
              <Icon name="Copy" className="mr-2 size-3.5" aria-hidden />
              Copy folder path
            </DropdownMenuItem>
            {codeWorkspacePath ? (
              <DropdownMenuItem
                onSelect={() =>
                  void copyWithAnnouncement(codeWorkspacePath, ".code-workspace path")
                }
              >
                <Icon name="Copy" className="mr-2 size-3.5" aria-hidden />
                Copy .code-workspace
              </DropdownMenuItem>
            ) : null}
          </>
        ) : null}

        <DropdownMenuSeparator />
        {feature.state !== "archived" ? (
          <DropdownMenuItem onSelect={() => setHeaderDialog("finish")}>
            <Icon name="Archive" className="mr-2 size-3.5" aria-hidden />
            Finish feature…
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem
          className="text-destructive focus:text-destructive"
          onSelect={() => setHeaderDialog("delete")}
        >
          <Icon name="Trash2" className="mr-2 size-3.5" aria-hidden />
          Delete feature…
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );

  return (
    <HarborTooltipProvider>
      <div data-harbor-feature-hub={feature.id} className="flex h-full min-h-0 flex-col">
        {hideHeader ? null : (
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-2">
            <div className="flex min-w-0 items-center gap-1.5">
              <Icon
                name="Layers"
                className="size-4 shrink-0 text-muted-foreground"
                aria-hidden
              />
              <span className="truncate text-xs font-semibold text-foreground">
                {feature.name}
              </span>
              <Badge
                variant="secondary"
                className={cn(
                  "shrink-0 px-1.5 py-0.5 text-[9.5px] font-medium",
                  feature.state === "parked"
                    ? "harbor-badge-warning"
                    : feature.state === "archived"
                      ? "bg-muted text-muted-foreground"
                      : "harbor-badge-success",
                )}
              >
                {statusBadgeText}
              </Badge>
            </div>

            <div className="flex shrink-0 items-center gap-1">
              <span className="max-w-[6.5rem] truncate font-mono text-[10px] text-muted-foreground">
                {feature.slug}
              </span>
              {featureActionsMenu}
            </div>
          </div>
        )}

        <Tabs
          value={section}
          onValueChange={(next) => selectTab(next as FeatureHubSection)}
          className="flex min-h-0 flex-1 flex-col gap-0"
        >
          {/* 3-Tab strip: comfortably fits 340px with zero horizontal clipping */}
          <div className="flex shrink-0 items-center gap-1 border-b border-border px-2 py-1.5">
            <TabsList
              aria-label="Feature Hub sections"
              className="grid h-auto min-h-7 min-w-0 flex-1 grid-cols-4 gap-1 bg-transparent p-0"
            >
              {tabs.map((tab) => (
                <TabsTrigger
                  key={tab.id}
                  value={tab.id}
                  className="flex h-auto min-w-0 items-center justify-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-muted-foreground shadow-none hover:bg-state-hover hover:text-foreground data-[state=active]:bg-state-active data-[state=active]:font-semibold data-[state=active]:text-foreground data-[state=active]:shadow-xs data-[state=active]:ring-1 data-[state=active]:ring-border"
                >
                  <span className="truncate">{tab.label}</span>
                  {tab.badge !== undefined && tab.badge > 0 ? (
                    <span
                      title={tab.badgeTitle}
                      className={cn(
                        "shrink-0 rounded-full px-1 text-[9.5px] leading-tight tabular-nums",
                        tab.warnBadge ? "harbor-badge-warning" : "bg-foreground/10",
                      )}
                    >
                      {tab.badge}
                    </span>
                  ) : null}
                </TabsTrigger>
              ))}
            </TabsList>
            {hideHeader ? featureActionsMenu : null}
          </div>

          {/* Active tab body: forceMount preserves draft state across tab switches */}
          <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
            <TabsContent
              value="now"
              forceMount
              className="mt-0 min-h-0 flex-1 flex-col overflow-hidden data-[state=active]:flex data-[state=inactive]:hidden"
            >
              <FeatureHubNow
                feature={feature}
                meta={fullMeta}
                state={liveState}
                board={board}
                api={api}
                onOpenThread={(threadId) => {
                  if (bbContext.threadId !== threadId) navigate.toThread(threadId);
                }}
                onOpenBrief={() => selectTab("brief")}
                onOpenThreads={() => selectTab("threads")}
                onOpenDelivery={() => selectTab("delivery")}
                onReload={reloadMeta}
              />
            </TabsContent>

            <TabsContent
              value="threads"
              forceMount
              className="mt-0 min-h-0 flex-1 flex-col overflow-hidden data-[state=active]:flex data-[state=inactive]:hidden"
            >
              {board !== null ? (
                <FeatureHubThreads
                  feature={feature}
                  members={members}
                  api={api}
                  metaSummary={metaSummary}
                  board={board}
                  active={section === "threads"}
                  filter={threadFilter}
                  onFilterChange={setThreadFilter}
                  grouping={threadGrouping}
                  onGroupingChange={setThreadGrouping}
                  directoryFilter={threadDirectoryFilter}
                  onClearDirectoryFilter={() => setThreadDirectoryFilter(null)}
                  initialDispatchDir={dispatchRequest}
                  onOpenBrief={() => selectTab("brief")}
                  onClose={onClose}
                />
              ) : null}
            </TabsContent>

            <TabsContent
              value="delivery"
              forceMount
              className="mt-0 min-h-0 flex-1 flex-col overflow-hidden data-[state=active]:flex data-[state=inactive]:hidden"
            >
              <FeatureHubDelivery
                feature={feature}
                members={members}
                gitSummary={gitSummary}
                loadingStatus={gitStatusQuery.isLoading}
                api={api}
                active={section === "delivery"}
                requestedDirectory={requestedDir}
                activeCountByDirectory={board?.activeCountByDirectory}
                linkedWorkspaces={board?.linkedWorkspaces ?? []}
                onRefreshStatus={() => gitStatusQuery.refetch()}
                onOpenThreadsForRepo={openThreadsForRepo}
                onDispatchInRepo={openDispatchInRepo}
                onClose={onClose}
              />
            </TabsContent>

            <TabsContent
              value="brief"
              forceMount
              className="mt-0 min-h-0 flex-1 overflow-hidden data-[state=inactive]:hidden"
            >
              <ScrollArea className="h-full">
                <FeatureHubBrief
                  featureId={feature.id}
                  meta={fullMeta}
                  state={liveState}
                  api={api}
                  onReloadMeta={reloadMeta}
                />
              </ScrollArea>
            </TabsContent>
          </div>
        </Tabs>

      {/* Header overflow dialogs */}
      <Suspense fallback={null}>
        {headerDialog === "rename" ? (
          <RenameDialog
            open
            title="Rename feature"
            subtitle={
              feature.phase === "draft"
                ? "Draft stays isolated until materialized; updates name and planned slug."
                : "The folder and existing worktree branches keep their path."
            }
            fieldLabel="Feature name"
            currentName={feature.name}
            maxLength={60}
            inputAriaLabel={`Rename ${feature.name}`}
            errorFallback="Could not rename the feature."
            onClose={() => setHeaderDialog(null)}
            onSubmit={(next) => api.rename(feature.id, next).then(() => undefined)}
          />
        ) : null}
        {headerDialog === "park" ? (
          <FeatureParkDialog
            feature={feature}
            onPark={api.park}
            onClose={() => setHeaderDialog(null)}
          />
        ) : null}
        {headerDialog === "finish" || headerDialog === "delete" ? (
          <FeatureEndDialog
            mode={headerDialog}
            feature={feature}
            onClose={() => setHeaderDialog(null)}
          />
        ) : null}
      </Suspense>
      </div>
    </HarborTooltipProvider>
  );
}

/**
 * Right app-panel Feature Hub tab for threads inside or linked to a Feature.
 */
export function FeatureHubPanel(props: ExperimentalThreadTabProps) {
  const { feature } = useThreadFeature(props.environment, props.threadId);
  const rawTarget = useFixedTabTarget(FEATURE_HUB_TAB_REF);
  const [targetState, setTargetState] = useState<{
    readonly target: FeatureHubTabTarget | null;
    readonly seq: number;
  }>({ target: null, seq: 0 });
  const prevRawRef = useRef<unknown>(null);

  useEffect(() => {
    if (
      rawTarget !== null &&
      rawTarget !== prevRawRef.current &&
      FEATURE_HUB_TAB_REF.experimental_target.validate(rawTarget)
    ) {
      prevRawRef.current = rawTarget;
      setTargetState((prev) => ({ target: rawTarget, seq: prev.seq + 1 }));
    }
  }, [rawTarget]);

  if (feature === null) {
    return (
      <div className="flex h-full items-center justify-center p-4">
        <EmptyState
          icon="Layers"
          message="Open or link a conversation inside a Harbor feature to use Feature Hub."
        />
      </div>
    );
  }

  return (
    <FeatureHubContent
      featureId={feature.id}
      initialSection={
        targetState.target?.section !== undefined
          ? resolveHubSection(targetState.target.section)
          : undefined
      }
      initialDirectory={targetState.target?.directory ?? null}
      targetSeq={targetState.seq}
    />
  );
}
