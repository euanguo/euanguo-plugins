import type {
  PluginSidebarProject,
  PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";

import {
  extractBotFamilies,
  type BotEntry,
} from "./bots.ts";
import {
  groupIdForProject,
  projectInScope,
  shouldShowAllGroupTab,
  shouldShowUngroupedTab,
  type GroupScope,
  type ProjectGroup,
  type GroupTab,
} from "./groups.ts";
import type { ThreadShelf } from "./lifecycle.ts";
import type { ManualOrderMap } from "./manual-order.ts";
import {
  fallbackSectionIcon,
  type OrganizationMode,
  type OrganizationSections,
} from "./organization.ts";
import {
  orderFamilies,
  orderProjectGroups,
} from "./ordering.ts";
import type { PinnedFamily } from "./pinned.ts";
import { splitPinnedFamilies } from "./pinned.ts";
import type { RepoFacts } from "./repo-identity.ts";
import { rollupThreads, worstKind, type StatusRollup } from "./rollup.ts";
import type {
  ProjectSortMode,
  ThreadSortMode,
  WorktreeSortMode,
} from "./sort-modes.ts";
import {
  familyStatus,
  type FamilyStatusKind,
} from "./family-status.ts";
import {
  buildProjectGroups,
  searchThreadsByTitle,
  sortByCreatedAtDescending,
  threadDisplayTitle,
  visibleInboxThreads,
  type ProjectThreadGroup,
  type ThreadFamily,
} from "./inbox.ts";
import {
  filterProjectThreadGroups,
  includeSelectedFamilies,
  type ThreadFilterPreset,
} from "./thread-management.ts";
import {
  buildTree,
  searchTree,
  type GroupNode,
} from "./tree.ts";
import {
  buildFeatureView,
  inActiveFeature,
  ownedFeatureIds,
  rollupFeatureFamilies,
  type FeatureFilterPreset,
  type FeatureNode,
  type FeatureSortMode,
} from "./feature-view.ts";
import type { FeatureMetaSummary } from "./feature-meta.ts";
import {
  sortFeatures,
  type Feature,
  type FeatureAssignment,
  type FeatureMember,
} from "./features.ts";
import {
  shouldSurfaceThread,
} from "./workspace-family-view.ts";
import {
  ownerProjectIdForThread,
  type UnseenOwnedWorkspace,
  type WorkspaceOwnershipMap,
} from "./workspace-ownership.ts";
import type { WorkspacePaths } from "./workspace.ts";
import type { WorkspaceIndex } from "./workspace-index.ts";
import {
  buildFocusLanes,
  buildWorkingEntries,
  type FocusLane,
  type WorkingEntry,
} from "./focus-view.ts";
import type {
  FeaturesSurfaceMode,
  WorktreeGroupingMode,
} from "../schemas/settings.ts";
import type { SidebarMode } from "./organization.ts";
import type {
  BotsSectionScope,
  PinnedSectionScope,
} from "./sidebar-section-layout.ts";

/**
 * Resolves whether the Features cockpit switcher & surface are active:
 * `"always"` enables unconditionally, `"off"` hides cleanly, and `"auto"`
 * activates whenever there is at least one ongoing (active or parked) Feature.
 */
export function resolveFeaturesSurfaceVisible(input: {
  readonly mode: FeaturesSurfaceMode;
  readonly features: readonly Feature[];
}): boolean {
  if (input.mode === "always") return true;
  if (input.mode === "off") return false;
  return ownedFeatureIds(input.features).size > 0;
}

export interface InboxViewPreferences {
  readonly organizationMode: OrganizationMode;
  readonly projectSort: ProjectSortMode;
  readonly threadSort: ThreadSortMode;
  readonly worktreeSort: WorktreeSortMode;
}

export interface InboxViewInput {
  readonly threads: readonly PluginSidebarThread[];
  readonly projects: readonly PluginSidebarProject[];
  readonly parkedThreadIds: ReadonlySet<string>;
  readonly shelfFor: (thread: PluginSidebarThread) => ThreadShelf;
  readonly wakeAtFor: (thread: PluginSidebarThread) => number | null;
  readonly now: number;
  readonly filterPreset: ThreadFilterPreset;
  readonly searchQuery: string;
  readonly selectedRootIds: ReadonlySet<string>;
  readonly selectionMode: boolean;
  readonly groupScope: GroupScope;
  readonly organization: OrganizationSections;
  readonly organizationIds: ReadonlySet<string>;
  readonly groups: readonly ProjectGroup[];
  readonly viewPreferences: InboxViewPreferences;
  readonly projectOrder: ManualOrderMap;
  readonly familyOrder: ManualOrderMap;
  readonly workspaceOrder: ManualOrderMap;
  readonly paths: WorkspacePaths;
  readonly repoFacts: Pick<RepoFacts, "repoKeyByProject">;
  readonly workspaceOwnership: WorkspaceOwnershipMap | undefined;
  /**
   * The one workspace derivation, built by the caller.
   *
   * Required: this module no longer builds a second index from `paths`, which
   * meant two constructors drifting apart. Every surface that has an
   * `InboxViewInput` already holds the index it publishes.
   */
  readonly workspaceIndex: WorkspaceIndex;
  readonly sidebarMode: SidebarMode;
  /** Currently open thread id so a quiet hidden thread stays aligned if opened. */
  readonly activeThreadId?: string | null;
  /** Workspace key currently opened in the main viewport. */
  readonly activeWorkspaceKey?: string | null;
  /** Workspace keys with open or draft PRs, always kept in primary tier. */
  readonly openPullRequestWorkspaceKeys?: ReadonlySet<string>;
  /** Optional latest activity override per workspace key. */
  readonly lastActiveByKey?: ReadonlyMap<string, number>;
  /** Which top-level surface is rendered ("features" | "projects"). */
  readonly surface?: "features" | "projects";
  /** Feature status filter applied only when `surface === "features"`. */
  readonly featureFilter?: FeatureFilterPreset;
  /** Feature ordering lens applied only when `surface === "features"`. */
  readonly featureSort?: FeatureSortMode;
  /** Pinned active features shown first on the Features surface. */
  readonly pinnedFeatureIds?: readonly string[];
  /** Uncommitted line counts keyed by environment id, for the Dirty feature filter. */
  readonly workspaceChanges?: ReadonlyMap<
    string,
    { readonly insertions: number; readonly deletions: number }
  >;
  readonly unseenWorkspaces?:
    | Readonly<Record<string, readonly UnseenOwnedWorkspace[]>>
    | undefined;
  readonly mergeRepos: boolean;
  readonly features: readonly Feature[];
  readonly featureAdoptions: FeatureAssignment;
  readonly featureThreadLinks?: Readonly<Record<string, string>>;
  readonly featureMembers?: readonly FeatureMember[];
  /** featureId -> what the feature has recorded, as counts. */
  readonly featureMeta?: Readonly<Record<string, FeatureMetaSummary>>;
  /**
   * Projects whose workspaces are feature folders, current root and old ones.
   *
   * The Features section draws their conversations. The project rows do not
   * draw them: a project whose rows are all somewhere else would be a second
   * entrance to the same work, with a folder name instead of the feature's.
   */
  readonly featureProjectIds?: readonly string[];
  /** Features surface visibility mode (`auto` shows whenever active/parked features exist; `off` forces Projects view). */
  readonly showFeaturesSurface?: FeaturesSurfaceMode;
  /** How worktrees are structured per project (`multi-only`, `always`, `flat`). */
  readonly worktreeGrouping?: WorktreeGroupingMode;
  /** How the Pinned section is displayed (`all-groups`, `active-group`, or `off`). */
  readonly pinnedScope?: PinnedSectionScope;
  /** How the Bots section is displayed (`all-groups`, `active-group`, or `off`). */
  readonly botsScope?: BotsSectionScope;
  /** Whether live working/attention conversations collect into a Working strip in Tree mode. */
  readonly showWorkingSection?: boolean;
  /** Hide the "All" group tab when organizing by project groups and zero projects are ungrouped. */
  readonly hideAllGroupTabWhenGrouped?: boolean;
  /** Whether the group tabs strip itself is visible in the active layout. */
  readonly groupTabsVisible?: boolean;
}

export interface InboxView {
  readonly unfilteredProjectGroups: ProjectThreadGroup[];
  readonly projectGroups: ProjectThreadGroup[];
  readonly snoozed: PluginSidebarThread[];
  readonly settled: PluginSidebarThread[];
  readonly groupTabs: GroupTab[];
  /** Effective group scope matched against visible `groupTabs`. */
  readonly groupScope: GroupScope;
  /** The two facts the Features switch carries: how many, and how they are doing. */
  readonly featureSummary: {
    readonly count: number;
    readonly statusKind: FamilyStatusKind | null;
  };
  /** What the Projects switch carries: how the projects queue is doing. */
  readonly projectSummary: {
    readonly statusKind: FamilyStatusKind | null;
  };
  /**
   * Which primary layout the caller should draw.
   *
   * The view model answers the question once so the component tree never has
   * to branch on a mode it does not own, and so the tabs it returns are always
   * the tabs for the rows beside them.
   */
  readonly firstLevel: SidebarMode;
  /**
   * Groups, projects and their workspaces, for tree/workspace modes.
   *
   * The modes draw the same tree and differ only in how far down: Threads opens
   * a workspace onto its conversations, Workspaces stops at the workspace.
   */
  readonly treeNodes: GroupNode[];
  /** Active features in scope, for the Features surface. */
  readonly featureNodes: FeatureNode[];
  /** Parked features awaiting wake conditions or manual restore. */
  readonly parkedFeatures: readonly Feature[];
  /** Finished features, for the shelf at the bottom. */
  readonly archivedFeatures: readonly Feature[];
  /**
   * Pinned root conversations, for the section above the tree/focus view.
   */
  readonly pinnedFamilies: PinnedFamily[];
  /** Personal Bot conversations isolated when `botsScope !== "off"` in Tree/Workspaces modes. */
  readonly botEntries: readonly BotEntry[];
  /** Rollup status across `botEntries` for collapsed-header indicators. */
  readonly botsRollup: StatusRollup;
  /** Live working/attention families isolated when `showWorkingSection` is active in Tree mode. */
  readonly workingEntries: readonly WorkingEntry[];
  /** Cross-project triage lanes when `sidebarMode === "focus"`. */
  readonly focusLanes: readonly FocusLane[];
}

export function buildInboxView(input: InboxViewInput): InboxView {
  const {
    threads,
    projects,
    parkedThreadIds,
    shelfFor,
    wakeAtFor,
    now,
    filterPreset,
    searchQuery,
    selectedRootIds,
    selectionMode,
    groupScope,
    organization,
    organizationIds,
    groups,
    viewPreferences,
    projectOrder,
    familyOrder,
    workspaceOrder,
    paths,
    repoFacts,
    workspaceOwnership,
    workspaceIndex,
    mergeRepos,
    features,
    featureMembers = [],
    featureMeta,
    featureProjectIds = [],
    surface: requestedSurface = "projects",
    featureFilter = "all",
    workspaceChanges,
    showFeaturesSurface = "always",
    worktreeGrouping = "flat",
    pinnedScope = "all-groups",
    botsScope = "all-groups",
    showWorkingSection = false,
    hideAllGroupTabWhenGrouped = false,
    groupTabsVisible = true,
  } = input;
  const featuresSurfaceVisible = resolveFeaturesSurfaceVisible({
    mode: showFeaturesSurface,
    features,
  });
  const surface = featuresSurfaceVisible ? requestedSurface : "projects";

  const visible = visibleInboxThreads(threads, parkedThreadIds);
  const active: PluginSidebarThread[] = [];
  const onSnoozeShelf: PluginSidebarThread[] = [];
  const onSettledShelf: PluginSidebarThread[] = [];

  for (const thread of visible) {
    const shelf = shelfFor(thread);
    if (shelf === "snoozed") onSnoozeShelf.push(thread);
    else if (shelf === "settled") onSettledShelf.push(thread);
    else if (shouldSurfaceThread(thread, input.activeThreadId ?? null)) {
      active.push(thread);
    }
  }

  const allProjectGroups = orderProjectGroups(
    buildProjectGroups(
      active,
      projects,
      workspaceOwnership,
      (thread) => workspaceIndex.workspaceOfThread(thread)?.key ?? null,
    ),
    {
      assignment: organization.assignment,
      groupOrder: organization.sections.map((section) => section.id),
      manual: projectOrder,
      mode: viewPreferences.projectSort,
      now,
    },
  ).map((group) => ({
    ...group,
    families: orderFamilies(group.families, {
      manual: familyOrder[group.project.id],
      mode: viewPreferences.threadSort,
      now,
    }),
  }));
  const containerProjectIds = featuresSurfaceVisible
    ? new Set(featureProjectIds)
    : new Set<string>();
  const projectUnfilteredGroups = allProjectGroups.filter(
    (group) => !containerProjectIds.has(group.project.id),
  );

  const ownedFeatures = featuresSurfaceVisible
    ? ownedFeatureIds(features)
    : new Set<string>();
  const featureOrder = featuresSurfaceVisible
    ? sortFeatures(
        features.filter((feature) => ownedFeatures.has(feature.id)),
      ).map((feature) => feature.id)
    : [];
  const featureWorkspaceKeys = featuresSurfaceVisible
    ? new Set(
        workspaceIndex.list
          .filter((workspace) => inActiveFeature(workspace, ownedFeatures))
          .map((workspace) => workspace.key),
      )
    : new Set<string>();
  const threadInActiveOrParkedFeature = (thread: PluginSidebarThread): boolean =>
    inActiveFeature(workspaceIndex.workspaceOfThread(thread), ownedFeatures);

  const tabStats = new Map<
    string,
    { count: number; statusKind: FamilyStatusKind | null }
  >();
  let allCount = 0;
  let allStatusKind: FamilyStatusKind | null = null;
  let ungroupedCount = 0;
  let ungroupedStatusKind: FamilyStatusKind | null = null;

  const mergeTabStatus = (
    current: FamilyStatusKind | null,
    next: FamilyStatusKind,
  ): FamilyStatusKind | null => {
    if (next === "inactive" || next === "stale") return current;
    return current === null ? next : worstKind([current, next]);
  };

  for (const group of projectUnfilteredGroups) {
    allCount += 1;
    let projectWorst: FamilyStatusKind | null = null;
    for (const family of group.families) {
      if (threadInActiveOrParkedFeature(family.root)) continue;
      const kind = familyStatus([family.root, ...family.children], now).kind;
      projectWorst = mergeTabStatus(projectWorst, kind);
    }
    if (projectWorst !== null) {
      allStatusKind = mergeTabStatus(allStatusKind, projectWorst);
    }
    const assignedGroupId = groupIdForProject(
      organization.assignment,
      organizationIds,
      group.project.id,
    );
    if (assignedGroupId === null) {
      ungroupedCount += 1;
      if (projectWorst !== null) {
        ungroupedStatusKind = mergeTabStatus(ungroupedStatusKind, projectWorst);
      }
    } else {
      const entry = tabStats.get(assignedGroupId) ?? {
        count: 0,
        statusKind: null,
      };
      entry.count += 1;
      if (projectWorst !== null) {
        entry.statusKind = mergeTabStatus(entry.statusKind, projectWorst);
      }
      tabStats.set(assignedGroupId, entry);
    }
  }
  const featureKind = rollupFeatureFamilies({
    families: allProjectGroups.flatMap((group) => group.families),
    features,
    workspaceIndex,
    ...(input.featureThreadLinks === undefined
      ? {}
      : { threadLinks: input.featureThreadLinks }),
    now,
  }).kind;
  const featureSummary = {
    count: featureOrder.length,
    statusKind:
      featureKind === "inactive" || featureKind === "stale" ? null : featureKind,
  };
  const projectSummary = {
    statusKind: allStatusKind,
  };
  const showAllTab = shouldShowAllGroupTab({
    hideWhenAllGrouped: groupTabsVisible && hideAllGroupTabWhenGrouped,
    organizationMode: viewPreferences.organizationMode,
    projectGroupCount: groups.length,
    ungroupedProjectCount: ungroupedCount,
    projectCount: allCount,
  });
  const firstSectionId = organization.sections[0]?.id ?? null;
  const effectiveGroupScope: GroupScope = !groupTabsVisible
    ? { kind: "all" }
    : !showAllTab &&
        (groupScope.kind === "all" ||
          (groupScope.kind === "group" &&
            !organizationIds.has(groupScope.groupId))) &&
        firstSectionId !== null
      ? { kind: "group", groupId: firstSectionId }
      : groupScope;

  const groupTabs: GroupTab[] = [
    ...(showAllTab
      ? [
          {
            scope: { kind: "all" } as const,
            label: "All",
            count: allCount,
            icon: "Eye" as const,
            statusKind: allStatusKind,
          },
        ]
      : []),
    ...organization.sections.map((section) => {
      const scope: GroupScope = { kind: "group", groupId: section.id };
      const stats = tabStats.get(section.id);
      return {
        scope,
        label: section.name,
        count: stats?.count ?? 0,
        icon: section.icon,
        statusKind: stats?.statusKind ?? null,
      };
    }),
  ];
  const ungroupedScope: GroupScope = { kind: "ungrouped" };
  if (
    viewPreferences.organizationMode === "project" &&
    shouldShowUngroupedTab(groups.length, ungroupedCount, projects.length)
  ) {
    groupTabs.push({
      scope: ungroupedScope,
      label: "Ungrouped",
      count: ungroupedCount,
      icon: "Folder",
      statusKind: ungroupedStatusKind,
    });
  }

  const threadMatchesSurfaceScope = (thread: PluginSidebarThread): boolean => {
    if (surface === "features") {
      return threadInActiveOrParkedFeature(thread);
    }
    if (threadInActiveOrParkedFeature(thread)) return false;
    const projectId = ownerProjectIdForThread(thread, workspaceOwnership);
    if (containerProjectIds.has(projectId)) return false;
    return projectInScope(
      effectiveGroupScope,
      organization.assignment,
      organizationIds,
      projectId,
    );
  };

  const snoozed = searchThreadsByTitle(
    onSnoozeShelf
      .filter(threadMatchesSurfaceScope)
      .sort((left, right) => (wakeAtFor(left) ?? 0) - (wakeAtFor(right) ?? 0)),
    searchQuery,
  );
  const settled = searchThreadsByTitle(
    sortByCreatedAtDescending(onSettledShelf.filter(threadMatchesSurfaceScope)),
    searchQuery,
  );

  if (surface === "features") {
    const featureView = buildFeatureView({
      families: allProjectGroups.flatMap((group) => group.families),
      features,
      members: featureMembers,
      ...(featureMeta === undefined ? {} : { meta: featureMeta }),
      ...(input.featureThreadLinks === undefined
        ? {}
        : { threadLinks: input.featureThreadLinks }),
      ...(workspaceChanges === undefined ? {} : { workspaceChanges }),
      filter: featureFilter,
      ...(input.featureSort === undefined ? {} : { sort: input.featureSort }),
      ...(input.pinnedFeatureIds === undefined
        ? {}
        : { pinnedFeatureIds: input.pinnedFeatureIds }),
      showEmpty: featureFilter === "all" && searchQuery.trim().length === 0,
      searchQuery,
      projectNames: new Map(
        projects.map((project) => [project.id, project.name]),
      ),
      workspaceIndex,
      now,
    });
    const featureSectionNameById = new Map(
      organization.sections.map((section) => [section.id, section.name]),
    );
    const featureBotEntries =
      input.sidebarMode !== "focus" && botsScope !== "off"
        ? extractBotFamilies({
            projectGroups: filterProjectThreadGroups(
              allProjectGroups,
              filterPreset,
              now,
            ),
            scope: botsScope,
            groupScope: effectiveGroupScope,
            assignment: organization.assignment,
            organizationIds,
            containerProjectIds,
            now,
          }).entries.filter((entry) =>
            matchesFamilySearch({
              projectId: entry.projectId,
              projectName: entry.projectName,
              family: entry.family,
              searchQuery,
              assignment: organization.assignment,
              sectionNameById: featureSectionNameById,
              workspaceIndex,
            }),
          )
        : [];
    const featureBotsRollup = rollupThreads(
      featureBotEntries.flatMap((entry) => [
        entry.family.root,
        ...entry.family.children,
      ]),
      now,
    );
    return {
      firstLevel: input.sidebarMode,
      unfilteredProjectGroups: projectUnfilteredGroups,
      projectGroups: [],
      groupTabs,
      groupScope: effectiveGroupScope,
      featureSummary,
      projectSummary,
      treeNodes: [],
      featureNodes: featureView.features,
      parkedFeatures: featureView.parked,
      archivedFeatures: featureView.archived,
      pinnedFamilies: [],
      botEntries: featureBotEntries,
      botsRollup: featureBotsRollup,
      workingEntries: [],
      focusLanes: [],
      snoozed,
      settled,
    };
  }

  const filteredGroups = filterProjectThreadGroups(
    allProjectGroups,
    filterPreset,
    now,
  );
  /**
   * Global pins stay reachable from every group, while `"active-group"` narrows
   * pinned rows to match the selected Group tab when not on `"All"`.
   */
  const { pinned: rawPinnedFamilies, rest: unpinnedGroups } =
    input.sidebarMode !== "workspaces" && pinnedScope !== "off"
      ? splitPinnedFamilies(filteredGroups)
      : { pinned: [] as PinnedFamily[], rest: filteredGroups };

  const sectionNameById = new Map(
    organization.sections.map((section) => [section.id, section.name]),
  );
  const pinnedInScope =
    pinnedScope === "active-group" && effectiveGroupScope.kind !== "all"
      ? rawPinnedFamilies.filter(
          (entry) =>
            !containerProjectIds.has(entry.projectId) &&
            projectInScope(
              effectiveGroupScope,
              organization.assignment,
              organizationIds,
              entry.projectId,
            ),
        )
      : rawPinnedFamilies;
  const pinnedFamilies = pinnedInScope.filter((entry) =>
    matchesFamilySearch({
      projectId: entry.projectId,
      projectName: entry.projectName,
      family: entry.family,
      searchQuery,
      assignment: organization.assignment,
      sectionNameById,
      workspaceIndex,
    }),
  );

  const inScopeUnfilteredGroups = projectUnfilteredGroups.filter((group) =>
    projectInScope(
      effectiveGroupScope,
      organization.assignment,
      organizationIds,
      group.project.id,
    ),
  );
  const scopedProjectGroups = unpinnedGroups.filter(
    (group) =>
      !containerProjectIds.has(group.project.id) &&
      projectInScope(
        effectiveGroupScope,
        organization.assignment,
        organizationIds,
        group.project.id,
      ),
  );
  const preSearchProjectGroups = selectionMode
    ? includeSelectedFamilies(
        scopedProjectGroups,
        inScopeUnfilteredGroups,
        selectedRootIds,
      )
    : scopedProjectGroups;

  const botResult =
    input.sidebarMode !== "focus" && botsScope !== "off"
      ? extractBotFamilies({
          projectGroups: unpinnedGroups,
          scope: botsScope,
          groupScope: effectiveGroupScope,
          assignment: organization.assignment,
          organizationIds,
          containerProjectIds,
          now,
        })
      : null;

  const botEntries =
    botResult === null
      ? []
      : botResult.entries.filter((entry) =>
          matchesFamilySearch({
            projectId: entry.projectId,
            projectName: entry.projectName,
            family: entry.family,
            searchQuery,
            assignment: organization.assignment,
            sectionNameById,
            workspaceIndex,
          }),
        );
  const botsRollup = rollupThreads(
    botEntries.flatMap((entry) => [entry.family.root, ...entry.family.children]),
    now,
  );

  const nonBotProjectGroups =
    botResult === null || botResult.extractedRootIds.size === 0
      ? preSearchProjectGroups
      : preSearchProjectGroups.map((group) => ({
          ...group,
          families: group.families.filter(
            (family) =>
              !botResult.extractedRootIds.has(family.root.id) ||
              (selectionMode && selectedRootIds.has(family.root.id)),
          ),
        }));

  const workingResult =
    input.sidebarMode === "threads" && showWorkingSection
      ? buildWorkingEntries({
          projectGroups: nonBotProjectGroups,
          now,
        })
      : null;

  const workingEntries =
    workingResult === null
      ? []
      : workingResult.entries.filter((entry) =>
          matchesFamilySearch({
            projectId: entry.project.id,
            projectName: entry.project.name,
            family: entry.family,
            searchQuery,
            assignment: organization.assignment,
            sectionNameById,
            workspaceIndex,
          }),
        );

  const treeInputGroups =
    workingResult === null || workingResult.extractedRootIds.size === 0
      ? nonBotProjectGroups
      : nonBotProjectGroups.map((group) => ({
          ...group,
          families: group.families.filter(
            (family) =>
              !workingResult.extractedRootIds.has(family.root.id) ||
              (selectionMode && selectedRootIds.has(family.root.id)),
          ),
        }));

  const effectiveWorktreeGrouping: WorktreeGroupingMode =
    input.sidebarMode === "workspaces" ? "multi-only" : worktreeGrouping;

  const builtTree = buildTree({
    projectGroups: treeInputGroups,
    now,
    assignment: organization.assignment,
    groupOrder: organization.sections,
    ungroupedIcon: fallbackSectionIcon(viewPreferences.organizationMode),
    workspaceOrder,
    worktreeSort: viewPreferences.worktreeSort,
    environments: new Map(Object.entries(paths.environments)),
    repoKeyByProject: repoFacts.repoKeyByProject,
    workspaceOwnership,
    workspaceIndex,
    mergeRepos,
    drawnElsewhere: featureWorkspaceKeys,
    featureOrder,
    filterActive: filterPreset !== "all",
    activeWorkspaceKey: input.activeWorkspaceKey ?? null,
    openPullRequestWorkspaceKeys: input.openPullRequestWorkspaceKeys,
    lastActiveByKey: input.lastActiveByKey,
    worktreeGrouping: effectiveWorktreeGrouping,
  });

  const preservedSelectionIds = selectionMode
    ? selectedRootIds
    : EMPTY_SELECTION;
  const treeNodes = searchTree(
    builtTree,
    searchQuery,
    preservedSelectionIds,
    effectiveWorktreeGrouping,
  );

  const projectGroups =
    searchQuery.trim().length === 0
      ? preSearchProjectGroups
      : projectGroupsMatchingTree(preSearchProjectGroups, treeNodes);

  const focusLanes =
    input.sidebarMode === "focus"
      ? buildFocusLanes({ projectGroups, now })
      : [];

  return {
    firstLevel: input.sidebarMode,
    unfilteredProjectGroups: projectUnfilteredGroups,
    projectGroups,
    groupTabs,
    groupScope: effectiveGroupScope,
    featureSummary,
    projectSummary,
    treeNodes,
    featureNodes: [],
    parkedFeatures: [],
    archivedFeatures: [],
    pinnedFamilies,
    botEntries,
    botsRollup,
    workingEntries,
    focusLanes,
    snoozed,
    settled,
  };
}

const EMPTY_SELECTION: ReadonlySet<string> = new Set();

function matchesFamilySearch(input: {
  readonly projectId: string;
  readonly projectName: string;
  readonly family: ThreadFamily;
  readonly searchQuery: string;
  readonly assignment: Readonly<Record<string, string>>;
  readonly sectionNameById: ReadonlyMap<string, string>;
  readonly workspaceIndex: WorkspaceIndex;
}): boolean {
  const normalized = input.searchQuery.trim().toLowerCase();
  if (normalized.length === 0) return true;
  const matches = (value: string | null | undefined) =>
    typeof value === "string" && value.toLowerCase().includes(normalized);
  if (matches(input.projectName)) return true;
  const groupId = input.assignment[input.projectId];
  const groupName =
    groupId === undefined ? "Ungrouped" : input.sectionNameById.get(groupId);
  if (matches(groupName)) return true;
  const workspace = input.workspaceIndex.workspaceOfThread(input.family.root);
  if (
    matches(workspace?.label) ||
    matches(workspace?.branch) ||
    matches(workspace?.path)
  ) {
    return true;
  }
  if (matches(input.family.root.environment?.branchName)) return true;
  if (matches(threadDisplayTitle(input.family.root))) return true;
  return input.family.children.some((child) =>
    matches(threadDisplayTitle(child)),
  );
}

function projectGroupsMatchingTree(
  projectGroups: readonly ProjectThreadGroup[],
  treeNodes: readonly GroupNode[],
): ProjectThreadGroup[] {
  const survivingProjectIds = new Set(
    treeNodes.flatMap((group) =>
      group.projects.flatMap((project) => project.mergedProjectIds),
    ),
  );
  const treeFamilyByRootId = new Map(
    treeNodes.flatMap((group) =>
      group.projects.flatMap((project) =>
        project.families.map((family) => [family.root.id, family] as const),
      ),
    ),
  );
  return projectGroups.flatMap((group) => {
    if (!survivingProjectIds.has(group.project.id)) return [];
    const families = group.families.flatMap((family) => {
      const kept = treeFamilyByRootId.get(family.root.id);
      return kept === undefined ? [] : [kept];
    });
    return [{ ...group, families }];
  });
}
