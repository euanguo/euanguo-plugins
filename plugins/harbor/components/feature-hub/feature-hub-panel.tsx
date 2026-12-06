import { useEffect, useMemo, useRef, useState } from "react";
import {
  experimental_useFixedTabTarget as useFixedTabTarget,
  experimental_useSidebarThreads as useSidebarThreads,
  useBbContext,
  type ExperimentalThreadTabProps,
} from "@get-bb/plugin-sdk/app";

import { FeatureHubChanges } from "@/components/feature-hub/feature-hub-changes";
import { FeatureHubDecisions } from "@/components/feature-hub/feature-hub-decisions";
import { FeatureHubOverview } from "@/components/feature-hub/feature-hub-overview";
import { FeatureHubRepos } from "@/components/feature-hub/feature-hub-repos";
import {
  FeatureHubThreads,
  useFeatureSpaceBoardData,
} from "@/components/feature-hub/feature-hub-threads";
import {
  FEATURE_HUB_TAB_REF,
  buildHubTargetKey,
  resolveHubSection,
  type FeatureHubSection,
  type FeatureHubTabTarget,
} from "@/components/feature-hub/hub-tab-ref";
import { useThreadFeature } from "@/components/feature-hub/use-thread-feature";
import { Icon } from "@bb-ui/icon";
import { useFeatureGitStatus } from "@/hooks/use-feature-cockpit";
import { useFeatures } from "@/hooks/use-harbor-mutations";
import { useWorkspaceIndex } from "@/hooks/use-workspace-index";
import {
  resolveDefaultHubSection,
  type SpaceBoardGrouping,
  type SpaceThreadFilter,
} from "@/lib/domain/feature-space-board";
import { cn } from "@/lib/ui/utils";
import { useWorkspaceChangeCounts } from "@/lib/ui/workspace-change-counts";
import { useWorkspacePullRequests } from "@/lib/ui/workspace-pull-requests";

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
  const workspaceIndex = useWorkspaceIndex();
  const { threads } = useSidebarThreads();
  const feature = api.byId.get(featureId) ?? null;

  const members = useMemo(
    () => api.members.filter((member) => member.featureId === featureId),
    [api.members, featureId],
  );
  const refLinks = useMemo(
    () => api.refLinks.filter((link) => link.featureId === featureId),
    [api.refLinks, featureId],
  );

  // Collect environment IDs associated with this feature (workspaces + linked threads)
  // so Threads cards show live PR chips and +/- diff badges without querying unrelated repos.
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

  const [threadFilter, setThreadFilter] = useState<SpaceThreadFilter>("all");
  const [threadGrouping, setThreadGrouping] = useState<SpaceBoardGrouping>("status");
  const [threadDirectoryFilter, setThreadDirectoryFilter] = useState<string | null>(null);
  const [dispatchRequest, setDispatchRequest] = useState<
    { readonly directory: string; readonly seq: number } | null
  >(null);

  const board = useFeatureSpaceBoardData({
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

  const meta = api.metaOf(featureId);
  const defaultSection = resolveDefaultHubSection({
    draftCount: meta.draftCount,
    threadCount: board?.counts.all ?? 0,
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
      setThreadFilter("all");
      setThreadDirectoryFilter(null);
      setDispatchRequest(null);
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

  // If threads/meta hydrate shortly after opening without an explicit initialSection,
  // settle onto the computed default section once (never overriding an explicit tab click).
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
  const metaVersion = `${meta.decisionCount}:${meta.activeDecisionCount}:${meta.draftCount}:${meta.refCount}:${meta.openQuestionCount}:${meta.blockerCount}:${meta.hasRequirement ? 1 : 0}:${meta.acceptanceSet ? 1 : 0}:${meta.lastDecisionAt ?? 0}`;
  const threadBadge = board?.counts.all ?? 0;
  const needsYouCount = board?.counts.needsYou ?? 0;
  const tabs: {
    readonly id: FeatureHubSection;
    readonly label: string;
    readonly badge?: number;
    readonly warnBadge?: boolean;
    readonly badgeTitle?: string;
  }[] = [
    {
      id: "threads",
      label: "Threads",
      badge: threadBadge,
      warnBadge: needsYouCount > 0,
      badgeTitle:
        needsYouCount > 0
          ? `${needsYouCount} thread${needsYouCount === 1 ? "" : "s"} waiting for you or failed`
          : undefined,
    },
    { id: "overview", label: "Overview" },
    {
      id: "changes",
      label: "Changes",
      badge: gitSummary?.dirtyRepoCount ?? 0,
    },
    { id: "repos", label: "Repos", badge: members.length },
    {
      id: "decisions",
      label: "Decisions",
      badge:
        meta.activeDecisionCount + meta.draftCount > 0
          ? meta.activeDecisionCount + meta.draftCount
          : meta.decisionCount,
      warnBadge: meta.draftCount > 0,
      badgeTitle:
        meta.draftCount > 0
          ? `${meta.draftCount} draft decision${meta.draftCount === 1 ? "" : "s"} awaiting confirmation`
          : undefined,
    },
  ];

  const refreshGit = () => {
    void gitStatusQuery.refetch();
  };

  const selectTab = (nextSection: FeatureHubSection) => {
    userPickedTabRef.current = true;
    setSection(nextSection);
  };

  const openSection = (nextSection: FeatureHubSection, directory?: string | null) => {
    userPickedTabRef.current = true;
    setSection(nextSection);
    if (directory) {
      internalSeqRef.current += 1;
      setRequestedDir({ directory, seq: internalSeqRef.current });
    }
  };

  const openThreadsForRepo = (directory: string) => {
    userPickedTabRef.current = true;
    setThreadFilter("all");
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

  return (
    <div data-harbor-feature-hub={feature.id} className="flex h-full min-h-0 flex-col">
      {hideHeader ? null : (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <Icon name="Layers" className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <span className="truncate text-xs font-semibold text-foreground">
              {feature.name}
            </span>
          </div>
          <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
            {feature.slug}
          </span>
        </div>
      )}

      <div
        role="tablist"
        aria-label="Feature Hub sections"
        className="flex shrink-0 items-center gap-0.5 overflow-x-auto border-b border-border px-2 py-1.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {tabs.map((tab) => {
          const active = section === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => selectTab(tab.id)}
              className={cn(
                "flex shrink-0 items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                active
                  ? "bg-state-active font-semibold text-foreground shadow-xs ring-1 ring-border"
                  : "text-muted-foreground hover:bg-state-hover hover:text-foreground",
              )}
            >
              <span>{tab.label}</span>
              {tab.badge !== undefined && tab.badge > 0 ? (
                <span
                  title={tab.badgeTitle}
                  className={cn(
                    "rounded-full px-1 text-[9.5px] leading-tight tabular-nums",
                    tab.warnBadge ? "harbor-badge-warning" : "bg-foreground/10",
                  )}
                >
                  {tab.badge}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div
          role="tabpanel"
          hidden={section !== "threads"}
          className={cn(
            "min-h-0 flex-1 flex-col overflow-hidden",
            section === "threads" ? "flex" : "hidden",
          )}
        >
          {board !== null ? (
            <FeatureHubThreads
              key={feature.id}
              feature={feature}
              members={members}
              api={api}
              board={board}
              active={section === "threads"}
              filter={threadFilter}
              onFilterChange={setThreadFilter}
              grouping={threadGrouping}
              onGroupingChange={setThreadGrouping}
              directoryFilter={threadDirectoryFilter}
              onClearDirectoryFilter={() => setThreadDirectoryFilter(null)}
              initialDispatchDir={dispatchRequest}
              onOpenChanges={() => selectTab("changes")}
              onClose={onClose}
            />
          ) : null}
        </div>
        <div
          role="tabpanel"
          hidden={section !== "overview"}
          className={cn(
            "min-h-0 flex-1 flex-col overflow-y-auto",
            section === "overview" ? "flex" : "hidden",
          )}
        >
          <FeatureHubOverview
            key={feature.id}
            feature={feature}
            members={members}
            refLinks={refLinks}
            gitSummary={gitSummary}
            metaVersion={metaVersion}
            api={api}
          />
        </div>
        <div
          role="tabpanel"
          hidden={section !== "changes"}
          className={cn(
            "min-h-0 flex-1 flex-col overflow-y-auto",
            section === "changes" ? "flex" : "hidden",
          )}
        >
          <FeatureHubChanges
            key={feature.id}
            featureId={feature.id}
            gitSummary={gitSummary}
            loadingStatus={gitStatusQuery.isLoading}
            active={section === "changes"}
            onRefreshStatus={refreshGit}
            requestedDirectory={requestedDir}
            activeCountByDirectory={board?.activeCountByDirectory}
            onOpenThreadsForRepo={openThreadsForRepo}
            onOpenRepos={(dir) => openSection("repos", dir)}
            onClose={onClose}
          />
        </div>
        <div
          role="tabpanel"
          hidden={section !== "repos"}
          className={cn(
            "min-h-0 flex-1 flex-col overflow-y-auto",
            section === "repos" ? "flex" : "hidden",
          )}
        >
          <FeatureHubRepos
            key={feature.id}
            feature={feature}
            members={members}
            gitSummary={gitSummary}
            api={api}
            requestedDirectory={requestedDir}
            onDispatchInRepo={openDispatchInRepo}
            onMutated={refreshGit}
          />
        </div>
        <div
          role="tabpanel"
          hidden={section !== "decisions"}
          className={cn(
            "min-h-0 flex-1 flex-col overflow-y-auto",
            section === "decisions" ? "flex" : "hidden",
          )}
        >
          <FeatureHubDecisions
            key={feature.id}
            featureId={feature.id}
            metaVersion={metaVersion}
            api={api}
          />
        </div>
      </div>
    </div>
  );
}

export function FeatureHubPanel({ environment, threadId }: ExperimentalThreadTabProps) {
  const { feature } = useThreadFeature(environment, threadId);
  const targetState = useFixedTabTarget<FeatureHubTabTarget>(FEATURE_HUB_TAB_REF);

  if (feature === null) {
    return (
      <div className="flex h-full items-center justify-center p-4 text-xs text-muted-foreground">
        Start or open a conversation inside a Harbor feature to inspect its Multi-Repo Hub.
      </div>
    );
  }

  const validTarget =
    targetState !== null &&
    FEATURE_HUB_TAB_REF.experimental_target.validate(targetState.target)
      ? targetState.target
      : null;

  return (
    <FeatureHubContent
      featureId={feature.id}
      initialSection={validTarget?.section}
      initialDirectory={validTarget?.directory ?? null}
      targetSeq={targetState?.sequence}
    />
  );
}
