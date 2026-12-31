import { useCallback, useEffect, useMemo } from "react";

import type { InboxSources } from "@/hooks/use-inbox-sources";
import { useInboxViewSync } from "@/hooks/use-inbox-view-sync";
import { usePinnedOrder } from "@/hooks/use-harbor-mutations";
import { useProjectArchivedThreads } from "@/hooks/use-project-archived-threads";
import {
  orderPinnedFamilies,
  pinnedRootIds,
} from "@/lib/domain/pinned";
import {
  activeWorkspaceConflictIds,
  inferPrimaryHostId,
} from "@/lib/domain/host-identity";
import {
  machineSections,
  organizationFor,
} from "@/lib/domain/organization";
import { buildInboxView, resolveFeaturesSurfaceVisible } from "@/lib/domain/inbox-view";
import {
  botsScopeFromLayout,
  featuresSurfaceModeFromLayout,
  groupTabsVisibilityFromLayout,
  isSidebarSectionVisible,
  pinnedScopeFromLayout,
} from "@/lib/domain/sidebar-section-layout";
import { buildWorkspaceIndex } from "@/lib/domain/workspace-index";
import { useWorkspaceChangeCounts } from "@/lib/ui/workspace-change-counts";
import {
  publishHeaderWorkspaceTabsMode,
  publishSidebarMode,
  publishWorkspaceIndex,
  useActiveNewChat,
} from "@/lib/ui/workspace-index-store";
import { pendingSettledCount } from "@/lib/domain/settled-threads";
import { selectableRootIds } from "@/lib/domain/thread-management";
import { isSidebarRowItemVisible } from "@/lib/domain/thread-row-layout";
import { groupScopeKey } from "@/lib/domain/groups";
import {
  machineSectionCollapseKey,
  resolveGroupScope,
} from "@/lib/ui/view-state";

const ARCHIVED_SHELF_LIMIT = 10;

export function useInboxTreeModel(input: {
  readonly sources: InboxSources;
  readonly activeThreadId: string | null;
  readonly now: number;
  readonly searchQuery: string;
  readonly selectionMode: boolean;
  readonly selectedRootIds: ReadonlySet<string>;
}) {
  const { sources, activeThreadId, now, searchQuery } = input;
  const {
    projects,
    groupsApi,
    paths,
    repoFacts,
    workspaceOwnership,
    unseenWorkspaces,
    viewState,
    viewStateStore,
    lifecycle,
    order,
    preferences,
    viewPreferences,
    threads,
  } = sources;

  const workspaceIndex = useMemo(
    () =>
      buildWorkspaceIndex({
        environments: paths.environments,
        projects: paths.projects,
        ownership: workspaceOwnership,
        repos: repoFacts.repos,
        unseenWorkspaces,
        features: sources.featuresApi.features,
        featureMembers: sources.featuresApi.members,
        adoptions: sources.featuresApi.adoptions,
      }),
    [
      paths.environments,
      paths.projects,
      repoFacts.repos,
      sources.featuresApi.adoptions,
      sources.featuresApi.features,
      sources.featuresApi.members,
      unseenWorkspaces,
      workspaceOwnership,
    ],
  );
  // The headers outside this tree read this derivation instead of rebuilding
  // it per pane. Unmounting is what tells them the sidebar is gone, so the
  // clear belongs to the empty-deps cleanup rather than to a value change.
  useEffect(() => {
    publishWorkspaceIndex(workspaceIndex);
    publishSidebarMode(viewPreferences.sidebarMode);
    publishHeaderWorkspaceTabsMode(preferences.headerWorkspaceTabs);
  }, [preferences.headerWorkspaceTabs, viewPreferences.sidebarMode, workspaceIndex]);

  useEffect(
    () => () => {
      publishWorkspaceIndex(null);
      publishSidebarMode(null);
      publishHeaderWorkspaceTabsMode(null);
    },
    [],
  );

  const featuresSurfaceMode = featuresSurfaceModeFromLayout(
    preferences.sidebarSectionLayout,
  );
  const pinnedScope = pinnedScopeFromLayout(preferences.sidebarSectionLayout);
  const botsScope = botsScopeFromLayout(preferences.sidebarSectionLayout);
  const groupTabsMode = groupTabsVisibilityFromLayout(
    preferences.sidebarSectionLayout,
  );
  const showWorkingSection = isSidebarSectionVisible(
    preferences.sidebarSectionLayout,
    "working",
  );
  const groupTabsVisible =
    groupTabsMode === "always" ||
    (groupTabsMode === "with-groups" && groupsApi.groups.length > 0);
  const effectiveSurface = resolveFeaturesSurfaceVisible({
    mode: featuresSurfaceMode,
    features: sources.featuresApi.features,
  })
    ? viewState.surface
    : "projects";

  const primaryHostInfo = useMemo(
    () =>
      inferPrimaryHostId({
        threads,
        paths,
        hosts: paths.hosts,
        serverHostId: paths.localHostId ?? null,
      }),
    [paths, threads],
  );
  const hostNameById = primaryHostInfo.hostNameById;
  const activeConflictEnvIds = useMemo(
    () => activeWorkspaceConflictIds(threads),
    [threads],
  );

  /**
   * One read of the uncommitted line counts for active workspace environments.
   * Ordered active-thread environments first so the batch cap covers live work
   * before older inactive worktrees.
   */
  const environmentIds = useMemo(() => {
    const activeFirst: string[] = [];
    const seen = new Set<string>();
    for (const thread of threads) {
      if (thread.isArchived) continue;
      const envId = thread.environment?.id ?? null;
      if (envId === null || seen.has(envId)) continue;
      seen.add(envId);
      activeFirst.push(envId);
    }
    for (const workspace of workspaceIndex.list) {
      for (const envId of workspace.environmentIds) {
        if (seen.has(envId)) continue;
        seen.add(envId);
        activeFirst.push(envId);
      }
    }
    return activeFirst;
  }, [threads, workspaceIndex.list]);
  const featureEnvironmentIds = useMemo(
    () => [
      ...new Set(
        workspaceIndex.list
          .filter((workspace) => workspace.featureId !== null)
          .flatMap((workspace) => workspace.environmentIds),
      ),
    ],
    [workspaceIndex],
  );
  // Ask for diff counts when row diffs are visible, in Workspaces mode, or on the Features surface.
  const showRowDiffCounts = isSidebarRowItemVisible(
    preferences.sidebarRowLayout,
    "diff",
  );
  const workspaceChanges = useWorkspaceChangeCounts(
    effectiveSurface === "features"
      ? showRowDiffCounts || preferences.workspaceShowDiff
        ? environmentIds
        : featureEnvironmentIds
      : viewPreferences.sidebarMode === "workspaces" ||
          showRowDiffCounts ||
          (preferences.worktreeGrouping !== "flat" &&
            (preferences.workspaceShowDiff || preferences.enableHoverPreview))
        ? environmentIds
        : [],
  );
  const activeNewChat = useActiveNewChat();
  const activeWorkspaceKey = useMemo(() => {
    if (activeThreadId === null) {
      return activeNewChat?.kind === "environment"
        ? (workspaceIndex.byEnvironmentId.get(activeNewChat.environmentId) ??
            null)
        : null;
    }
    const thread = threads.find((candidate) => candidate.id === activeThreadId);
    if (thread === undefined) return null;
    return workspaceIndex.workspaceOfThread(thread)?.key ?? null;
  }, [activeNewChat, activeThreadId, threads, workspaceIndex]);
  const activeFeatureId = useMemo(() => {
    if (activeThreadId === null) {
      if (activeNewChat?.kind === "feature") return activeNewChat.featureId;
      if (activeNewChat?.kind === "environment") {
        const key = workspaceIndex.byEnvironmentId.get(
          activeNewChat.environmentId,
        );
        return key === undefined
          ? null
          : (workspaceIndex.byKey.get(key)?.featureId ?? null);
      }
      return null;
    }
    const thread = threads.find((candidate) => candidate.id === activeThreadId);
    if (thread === undefined) return null;
    const ownedFeatureId = workspaceIndex.workspaceOfThread(thread)?.featureId ?? null;
    if (ownedFeatureId !== null) return ownedFeatureId;
    const linkedFeatureId = sources.featuresApi.threadLinks[thread.id];
    if (linkedFeatureId !== undefined) {
      const linked = sources.featuresApi.byId.get(linkedFeatureId);
      if (linked !== undefined && linked.state !== "archived") return linked.id;
    }
    return null;
  }, [
    activeNewChat,
    activeThreadId,
    sources.featuresApi.byId,
    sources.featuresApi.threadLinks,
    threads,
    workspaceIndex,
  ]);

  const openPullRequestWorkspaceKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const workspace of workspaceIndex.list) {
      for (const envId of workspace.environmentIds) {
        const pullRequest = sources.pullRequests.get(envId);
        if (
          pullRequest !== undefined &&
          (pullRequest.state === "open" || pullRequest.state === "draft")
        ) {
          keys.add(workspace.key);
          break;
        }
      }
    }
    return keys;
  }, [sources.pullRequests, workspaceIndex.list]);

  const repoByProject = useMemo(() => {
    const map = new Map<
      string,
      { readonly repoKey: string; readonly remoteUrl: string | null }
    >();
    for (const repo of repoFacts.repos) {
      for (const projectId of repo.projectIds) {
        if (!map.has(projectId)) {
          map.set(projectId, {
            repoKey: repo.key,
            remoteUrl: repo.remoteUrl,
          });
        }
      }
    }
    return map;
  }, [repoFacts.repos]);

  const machine = useMemo(
    () =>
      machineSections({
        projects,
        paths,
        hostNames: hostNameById,
      }),
    [hostNameById, paths, projects],
  );
  const organization = useMemo(
    () =>
      organizationFor({
        mode: viewPreferences.organizationMode,
        groupAssignment: groupsApi.assignment,
        groupSections: groupsApi.groups.map((group) => ({
          id: group.id,
          name: group.name,
          icon: group.icon,
        })),
        machine,
      }),
    [
      groupsApi.assignment,
      groupsApi.groups,
      machine,
      viewPreferences.organizationMode,
    ],
  );
  const organizationIds = useMemo(
    () => new Set(organization.sections.map((section) => section.id)),
    [organization.sections],
  );
  const hostCount = Math.max(
    machine.sections.length,
    primaryHostInfo.distinctHostCount,
  );
  const machineSectionKeys = useMemo(
    () => machine.sections.map((section) => machineSectionCollapseKey(section.id)),
    [machine.sections],
  );
  const requestedGroupScope = useMemo(
    () =>
      groupTabsVisible
        ? resolveGroupScope(viewState.scope, organizationIds)
        : ({ kind: "all" } as const),
    [groupTabsVisible, organizationIds, viewState.scope],
  );
  const filterPreset = viewState.filter;
  const viewModel = useMemo(
    () =>
      buildInboxView({
        threads,
        projects,
        parkedThreadIds: lifecycle.parkedThreadIds,
        shelfFor: lifecycle.shelfFor,
        wakeAtFor: lifecycle.wakeAtFor,
        now,
        filterPreset,
        searchQuery,
        selectedRootIds: input.selectedRootIds,
        selectionMode: input.selectionMode,
        groupScope: requestedGroupScope,
        organization,
        organizationIds,
        groups: groupsApi.groups,
        viewPreferences,
        projectOrder: order.projects,
        familyOrder: order.families,
        workspaceOrder: order.workspaces,
        paths,
        repoFacts,
        workspaceOwnership,
        workspaceIndex,
        sidebarMode: viewPreferences.sidebarMode,
        activeThreadId,
        activeWorkspaceKey,
        openPullRequestWorkspaceKeys,
        surface: effectiveSurface,
        featureFilter: viewState.featureFilter,
        featureSort: viewState.featureSort,
        pinnedFeatureIds: viewState.pinnedFeatures,
        workspaceChanges,
        mergeRepos: preferences.groupByRepository,
        showFeaturesSurface: featuresSurfaceMode,
        worktreeGrouping: preferences.worktreeGrouping,
        pinnedScope,
        botsScope,
        showWorkingSection,
        hideAllGroupTabWhenGrouped: preferences.hideAllGroupTabWhenGrouped,
        groupTabsVisible,
        features: sources.featuresApi.features,
        featureAdoptions: sources.featuresApi.adoptions,
        featureThreadLinks: sources.featuresApi.threadLinks,
        featureMembers: sources.featuresApi.members,
        featureMeta: sources.featuresApi.meta,
        featureProjectIds: sources.featuresApi.featureProjectIds,
      }),
    [
      activeThreadId,
      activeWorkspaceKey,
      effectiveSurface,
      featuresSurfaceMode,
      filterPreset,
      requestedGroupScope,
      groupTabsVisible,
      groupsApi.groups,
      lifecycle,
      now,
      openPullRequestWorkspaceKeys,
      order.families,
      order.projects,
      order.workspaces,
      organization,
      organizationIds,
      paths,
      pinnedScope,
      botsScope,
      preferences.groupByRepository,
      preferences.hideAllGroupTabWhenGrouped,
      preferences.worktreeGrouping,
      projects,
      repoFacts,
      searchQuery,
      showWorkingSection,
      input.selectedRootIds,
      input.selectionMode,
      threads,
      viewPreferences,
      workspaceChanges,
      workspaceIndex,
      workspaceOwnership,
      sources.featuresApi.features,
      sources.featuresApi.adoptions,
      sources.featuresApi.threadLinks,
      sources.featuresApi.featureProjectIds,
      sources.featuresApi.members,
      sources.featuresApi.meta,
      viewState.featureFilter,
      viewState.featureSort,
      viewState.pinnedFeatures,
    ],
  );

  const groupScope = viewModel.groupScope;

  useInboxViewSync({
    surface: effectiveSurface,
    sidebarMode: viewPreferences.sidebarMode,
    activeThreadId,
    treeNodes: viewModel.treeNodes,
    featureNodes: viewModel.featureNodes,
    groupTabs: viewModel.groupTabs,
    groupScope,
    groups: groupsApi.groups,
    groupAssignment: groupsApi.assignment,
    patchViewStateWith: viewStateStore.patchWith,
  });

  const pinnedIdsKey = useMemo(
    () => [...pinnedRootIds(viewModel.pinnedFamilies)].sort().join("\u0000"),
    [viewModel.pinnedFamilies],
  );
  const pinnedOrder = usePinnedOrder(pinnedIdsKey);
  const orderedPinnedFamilies = useMemo(
    () => orderPinnedFamilies(viewModel.pinnedFamilies, pinnedOrder.order),
    [pinnedOrder.order, viewModel.pinnedFamilies],
  );
  const archived = useProjectArchivedThreads({
    projectIds: viewState.archivedProjects,
    environments: paths.environments,
    ownership: workspaceOwnership,
    limit: ARCHIVED_SHELF_LIMIT,
  });
  const activeFilterAll =
    effectiveSurface === "features"
      ? viewState.featureFilter === "all"
      : filterPreset === "all";
  const pendingSettled = useMemo(() => {
    if (
      !activeFilterAll ||
      input.selectionMode ||
      !sources.settledRowsPending ||
      searchQuery.trim().length > 0
    ) {
      return 0;
    }
    return pendingSettledCount(
      lifecycle.parkedRows.values(),
      new Set(threads.map((thread) => thread.id)),
      now,
    );
  }, [
    activeFilterAll,
    input.selectionMode,
    lifecycle.parkedRows,
    now,
    searchQuery,
    sources.settledRowsPending,
    threads,
  ]);
  const showSnoozedShelf =
    isSidebarSectionVisible(preferences.sidebarSectionLayout, "snoozed") &&
    activeFilterAll &&
    !input.selectionMode;
  const showSettledShelf =
    isSidebarSectionVisible(preferences.sidebarSectionLayout, "settled") &&
    activeFilterAll &&
    !input.selectionMode;
  const parkedTotal =
    effectiveSurface === "features"
      ? viewModel.parkedFeatures.length +
        (showSnoozedShelf ? viewModel.snoozed.length : 0) +
        (showSettledShelf
          ? viewModel.settled.length + viewModel.archivedFeatures.length
          : 0)
      : (showSnoozedShelf ? viewModel.snoozed.length : 0) +
        (showSettledShelf ? viewModel.settled.length + pendingSettled : 0);
  const searching = searchQuery.trim().length > 0;
  /** The Features surface draws its empty destination header/card when unnarrowed. */
  const showEmptyFeatures =
    effectiveSurface === "features" &&
    !searching &&
    viewState.featureFilter === "all";
  const nothingToShow =
    effectiveSurface === "features"
      ? !showEmptyFeatures &&
        viewModel.featureNodes.length === 0 &&
        parkedTotal === 0
      : viewPreferences.sidebarMode === "focus"
        ? viewModel.focusLanes.length === 0 &&
          viewModel.pinnedFamilies.length === 0 &&
          parkedTotal === 0
        : viewModel.treeNodes.length === 0 &&
          viewModel.botEntries.length === 0 &&
          viewModel.workingEntries.length === 0 &&
          viewModel.pinnedFamilies.length === 0 &&
          parkedTotal === 0;
  const selectableVisibleRootIds = useMemo(
    () => selectableRootIds(viewModel.projectGroups, activeThreadId),
    [activeThreadId, viewModel.projectGroups],
  );
  const visibleRootCount = viewModel.projectGroups.reduce(
    (total, group) => total + group.families.length,
    0,
  );
  const visibleRootOrderKey = viewModel.projectGroups
    .flatMap((group) => group.families.map((family) => family.root.id))
    .join("\u001f");
  const rootTitleById = useMemo(
    () =>
      new Map(
        viewModel.unfilteredProjectGroups.flatMap((group) =>
          group.families.map((family) => [
            family.root.id,
            family.root.title?.trim() ||
              family.root.titleFallback?.trim() ||
              "Untitled thread",
          ] as const),
        ),
      ),
    [viewModel.unfilteredProjectGroups],
  );
  const activeScopeKey = groupScopeKey(groupScope);

  /**
   * In the row handlers bag, so it keeps its identity between renders: the
   * pinned rows are memoized against it.
   */
  const reorderPinnedByKeyboard = useCallback(
    (rootId: string, direction: -1 | 1) => {
      const ids = pinnedRootIds(orderedPinnedFamilies);
      const index = ids.indexOf(rootId);
      if (index < 0) return;
      const targetId = ids[index + direction];
      if (targetId === undefined) return;
      pinnedOrder.move({
        sourceId: rootId,
        targetId,
        position: direction === -1 ? "before" : "after",
      });
    },
    [orderedPinnedFamilies, pinnedOrder.move],
  );

  return {
    ...viewModel,
    activeScopeKey,
    activeWorkspaceKey,
    activeFeatureId,
    activeConflictEnvIds,
    effectiveSurface,
    hostCount,
    primaryHostId: primaryHostInfo.primaryHostId,
    distinctHostCount: primaryHostInfo.distinctHostCount,
    hostNameById,
    repoByProject,
    machineSectionKeys,
    workspaceChanges,
    workspaceIndex,
    archived,
    filterPreset,
    groupScope,
    nothingToShow,
    orderedPinnedFamilies,
    pendingSettled,
    pinnedOrder,
    reorderPinnedByKeyboard,
    rootTitleById,
    searching,
    selectableVisibleRootIds,
    showEmptyFeatures,
    groupTabsVisible,
    showSnoozedShelf,
    showSettledShelf,
    visibleRootCount,
    visibleRootOrderKey,
  };
}
