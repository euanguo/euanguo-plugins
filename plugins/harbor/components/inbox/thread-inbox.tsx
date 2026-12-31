import { Suspense, lazy, useEffect, useId, useRef, useState, type CSSProperties } from "react";
import type { PluginThreadListProps } from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import { FeatureDialogs, useFeatureDialogs } from "@/components/inbox/feature-dialogs";
import { FlatThreadFallback } from "@/components/inbox/flat-thread-fallback";
import { InboxChrome, resolveChromeToolbarControls } from "@/components/inbox/inbox-chrome";
import { TREE_SCROLL_CLASS } from "@/components/inbox/inbox-layout";
import { InboxSectionList, type InboxMacroSlots } from "@/components/inbox/inbox-section-list";
import { InboxTreePanel } from "@/components/inbox/inbox-tree-panel";
import { NestMigrationTip } from "@/components/inbox/nest-migration-tip";

const BulkDeleteDialog = lazy(() =>
  import("@/components/inbox/bulk-delete-dialog").then((m) => ({
    default: m.BulkDeleteDialog,
  })),
);
const GroupManagerDialog = lazy(() =>
  import("@/components/inbox/group-manager-dialog").then((m) => ({
    default: m.GroupManagerDialog,
  })),
);
const NestMigrationModal = lazy(() =>
  import("@/components/inbox/nest-migration-modal").then((m) => ({
    default: m.NestMigrationModal,
  })),
);
const NewThreadDialog = lazy(() =>
  import("@/components/inbox/new-thread-dialog").then((m) => ({
    default: m.NewThreadDialog,
  })),
);
const SavePresetDialog = lazy(() =>
  import("@/components/inbox/save-preset-dialog").then((m) => ({
    default: m.SavePresetDialog,
  })),
);
import {
  TreeActionsProvider,
  TreeLiveStateProvider,
} from "@/components/inbox/tree-row-handlers-context";
import { HarborTooltipProvider } from "@/components/ui/tooltip";
import { HarborViewStateProvider } from "@/components/inbox/view-state-context";
import { useFeatureSurface } from "@/hooks/use-feature-surface";
import { useHarborRealtimeBridge } from "@/hooks/use-harbor-store";
import { useInboxActions } from "@/hooks/use-inbox-actions";
import { useInboxBulkDelete } from "@/hooks/use-inbox-bulk-delete";
import { useInboxPalette } from "@/hooks/use-inbox-palette";
import { useInboxSources } from "@/hooks/use-inbox-sources";
import { useInboxTreeContexts } from "@/hooks/use-inbox-tree-contexts";
import { useInboxTreeModel } from "@/hooks/use-inbox-tree-model";
import { useMinuteClock } from "@/hooks/use-minute-clock";
import { useNestMigration } from "@/hooks/use-harbor-mutations";
import { usePagedRows } from "@/hooks/use-paged-rows";
import { useReorder } from "@/hooks/use-reorder";
import { WorkingSinceContext } from "@/hooks/use-working-since";
import { groupScopeKey } from "@/lib/domain/groups";
import { resolveFeaturesSurfaceVisible } from "@/lib/domain/inbox-view";
import { harborPreferenceStyle } from "@/lib/domain/preferences";
import {
  featuresSurfaceModeFromLayout,
  findSidebarSectionPlacement,
} from "@/lib/domain/sidebar-section-layout";
import { isSidebarRowCompact } from "@/lib/domain/thread-row-layout";

export function ThreadInbox({ activeThreadId, onNavigate }: PluginThreadListProps) {
  useHarborRealtimeBridge();
  const searchQuery = "";
  const now = useMinuteClock();
  const sources = useInboxSources({ now, onNavigate });
  const {
    view,
    status,
    recovering,
    recoveryError,
    recover,
    viewNotice,
    projects,
    preferences,
    projectColorOverrides,
    projectIcons,
    groupsApi,
    paths,
    viewStateStore,
    viewState,
    viewStateApi,
    sidebarActions,
    threads,
    workingSince,
    newThread,
    lifecycle,
    order,
    viewPreferences,
  } = sources;
  const patchViewState = viewStateStore.patch;
  const [groupManagerOpen, setGroupManagerOpen] = useState(false);
  const [migrationModalOpen, setMigrationModalOpen] = useState(false);
  const [savePresetOpen, setSavePresetOpen] = useState(false);
  const featureDialogs = useFeatureDialogs();
  const nestMigration = useNestMigration();
  const projectPaths = new Map(
    projects.map((project) => [project.id, paths.projects[project.id]?.sourcePath ?? null]),
  );
  const inboxRef = useRef<HTMLDivElement>(null);
  const selectionHintId = useId();
  const treePanelId = useId();
  const showSnoozed = viewState.snoozedOpen;
  const showSettled = viewState.settledOpen;
  const filterPreset = viewState.filter;
  const [reorderAnnouncement, setReorderAnnouncement] = useState("");
  const [selectedRootIds, setSelectedRootIds] = useState<Set<string>>(() => new Set());
  const [selectionMode, setSelectionMode] = useState(false);
  const [showFlatFallback, setShowFlatFallback] = useState(false);

  useInboxPalette({ lifecycle, threads, patchViewState });

  const featuresSurfaceVisible = resolveFeaturesSurfaceVisible({
    mode: featuresSurfaceModeFromLayout(preferences.sidebarSectionLayout),
    features: sources.featuresApi.features,
  });
  const effectiveSurface = featuresSurfaceVisible ? viewState.surface : "projects";

  useEffect(() => {
    if (viewPreferences.sidebarMode === "workspaces" || effectiveSurface === "features") {
      setSelectionMode(false);
    }
  }, [effectiveSurface, viewPreferences.sidebarMode]);

  const treeModel = useInboxTreeModel({
    sources,
    activeThreadId,
    now,
    searchQuery,
    selectionMode,
    selectedRootIds,
  });
  const featureSurface = useFeatureSurface({
    api: sources.featuresApi,
    projects,
    projectPaths,
    threads,
    workspaceIndex: treeModel.workspaceIndex,
    activeThreadId,
    activeFeatureId: treeModel.activeFeatureId,
    now,
    openThread: sidebarActions.open,
    onNavigate,
    patchViewStateWith: viewStateStore.patchWith,
    openDialog: featureDialogs.open,
  });
  const {
    activeScopeKey,
    archivedFeatures,
    botEntries,
    botsRollup,
    featureNodes,
    firstLevel,
    focusLanes,
    groupTabs,
    groupTabsVisible,
    nothingToShow,
    orderedPinnedFamilies,
    parkedFeatures,
    pendingSettled,
    pinnedOrder,
    rootTitleById,
    searching,
    selectableVisibleRootIds,
    settled,
    showSettledShelf,
    showSnoozedShelf,
    snoozed,
    treeNodes,
    unfilteredProjectGroups,
    visibleRootCount,
    visibleRootOrderKey,
    workingEntries,
  } = treeModel;

  const settledPaged = usePagedRows({
    total: settled.length,
    pageSize: preferences.pageSize,
    searching,
  });
  const bulkDelete = useInboxBulkDelete({
    activeThreadId,
    inboxRef,
    selectableVisibleRootIds,
    unfilteredProjectGroups,
    visibleRootOrderKey,
    filterPreset,
    searchQuery,
    selectionMode,
    setSelectionMode,
    selectedRootIds,
    setSelectedRootIds,
  });
  const reorder = useReorder({
    selectionMode,
    filterPreset,
    searching,
    viewPreferences,
    order,
    unfilteredProjectGroups,
    workspaceIndex: treeModel.workspaceIndex,
    setReorderAnnouncement,
    viewStateApi,
    rootTitleById,
    groupsApi,
  });
  const featureIds = sources.featuresApi.features.map((feature) => feature.id);
  const inboxActions = useInboxActions({
    rpc: sources.rpc,
    preferences,
    setAppearance: sources.setAppearance,
    groupsApi,
    viewPreferences,
    sidebarPresets: sources.sidebarPresets,
    unfilteredProjectGroups,
    machineSectionKeys: treeModel.machineSectionKeys,
    featureIds,
    patchViewState,
    announce: setReorderAnnouncement,
  });
  const { sidebarAnnouncement, projectReorder, treeActions, treeLiveState } = useInboxTreeContexts({
    sources,
    treeModel,
    featureSurface,
    reorder,
    inboxActions,
    selectionMode,
    selectedRootIds,
    selectionHintId,
    onToggleRoot: bulkDelete.changeSelectedRoot,
    onNavigate,
    activeThreadId,
    now,
  });

  if (showFlatFallback) {
    return (
      <div className={TREE_SCROLL_CLASS} data-harbor-scroll="">
        <FlatThreadFallback
          threads={view.threads}
          onOpen={(id) => {
            sidebarActions.open(id);
            onNavigate();
          }}
        />
      </div>
    );
  }

  const selectionProps = {
    active: selectionMode,
    selectedCount: selectedRootIds.size,
    selectableCount: selectableVisibleRootIds.length,
    visibleCount: visibleRootCount,
    busy: bulkDelete.bulkBusy,
    hintId: selectionHintId,
    message: bulkDelete.bulkMessage,
    outcomes: bulkDelete.bulkOutcomes,
    rootTitleById,
    onBegin: bulkDelete.beginSelection,
    onSelectAll: bulkDelete.selectAllVisible,
    onClear: bulkDelete.clearSelection,
    onRequestDelete: () => void bulkDelete.previewSelectedDeletion(),
    onCancel: bulkDelete.cancelSelection,
  };
  const viewChromeProps = {
    preferences: viewPreferences,
    harborPreferences: preferences,
    hostCount: treeModel.hostCount,
    filter: filterPreset,
    onFilterChange: (filter: typeof filterPreset) => patchViewState({ filter }),
    groupByRepository: preferences.groupByRepository,
    onGroupByRepositoryChange: inboxActions.setGroupByRepository,
    showUnregisteredWorktrees: preferences.showUnregisteredWorktrees,
    onShowUnregisteredWorktreesChange: inboxActions.setShowUnregisteredWorktrees,
    userPresets: sources.sidebarPresets.presets,
    lastAppliedPresetId: sources.sidebarPresets.lastAppliedPresetId,
    onPatchAppearance: inboxActions.patchAppearance,
    onApplyPreset: inboxActions.applySidebarPreset,
    onChangeSidebarMode: viewPreferences.setSidebarMode,
    onRequestSavePreset: () => {
      sources.sidebarPresets.clearError();
      setSavePresetOpen(true);
    },
    onUpdateUserPreset: (preset: (typeof sources.sidebarPresets.presets)[number]) => {
      void inboxActions.saveSidebarPresetFromCurrent({
        id: preset.id,
        name: preset.name,
        description: preset.description,
        includeViewOrder: preset.snapshot.viewOrder !== null,
      });
    },
    onCollapseAll: inboxActions.collapseAll,
    onReset: inboxActions.resetView,
  };
  const { presetLabel, toolbarButtons } = resolveChromeToolbarControls({
    firstLevel,
    view: viewChromeProps,
    selection: selectionProps,
  });
  const sectionLayout = preferences.sidebarSectionLayout;
  const groupTabsRendered =
    (!featuresSurfaceVisible || effectiveSurface === "projects") &&
    groupTabsVisible &&
    findSidebarSectionPlacement(sectionLayout, "groupTabs").zone !== "hidden";

  const macroSlots: InboxMacroSlots = {
    projectsSurface: !featuresSurfaceVisible || effectiveSurface === "projects",
    threadSelectionAllowed: firstLevel !== "workspaces",
    firstLevel,
    featuresSwitch: {
      visible: featuresSurfaceVisible,
      surface: effectiveSurface,
      count: treeModel.featureSummary.count,
      featuresStatusKind: treeModel.featureSummary.statusKind,
      projectsStatusKind: treeModel.projectSummary.statusKind,
      panelId: treePanelId,
      onChange: (surface) => patchViewState({ surface }),
    },
    pinned: {
      pinned: orderedPinnedFamilies,
      reorderEnabled: reorder.pinnedReorderEnabled,
      reorderDisabledReason: reorder.pinnedReorderDisabledReason,
      onReorder: pinnedOrder.move,
    },
    groupTabs: {
      visible: groupTabsVisible,
      props: {
        tabs: groupTabs,
        activeKey: activeScopeKey,
        panelId: treePanelId,
        onSelect: (scope) => patchViewState({ scope: groupScopeKey(scope) }),
        onManage: () => setGroupManagerOpen(true),
        scopeStrip: viewPreferences.scopeStrip,
        showManageButton: preferences.showGroupManageButton,
      },
      children: toolbarButtons,
    },
    bots: {
      entries: botEntries,
      rollup: botsRollup,
      onNewBot: () => {
        const target =
          projects.find((project) => project.isPersonal) ?? projects[0];
        if (target === undefined) {
          sidebarActions.openNewThread({ focusPrompt: true });
          return;
        }
        newThread.seedNewBot(target.id, target.name);
      },
    },
    working: {
      entries: workingEntries,
    },
    snoozed: {
      visible: showSnoozedShelf,
      props: {
        label: "Snoozed",
        threads: snoozed,
        expanded: showSnoozed,
        onToggle: () => patchViewState({ snoozedOpen: !showSnoozed }),
        shelf: "snoozed",
        activeThreadId,
        lifecycle,
        onNavigate,
        now,
        sidebarRowLayout: preferences.sidebarRowLayout,
      },
    },
    settled: {
      visible: showSettledShelf,
      props: {
        label: "Settled",
        threads: settled,
        pendingCount: pendingSettled,
        expanded: showSettled,
        onToggle: () => patchViewState({ settledOpen: !showSettled }),
        shelf: "settled",
        activeThreadId,
        lifecycle,
        onNavigate,
        now,
        sidebarRowLayout: preferences.sidebarRowLayout,
        settledLimit: settledPaged.visibleCount,
        settledPageSize: preferences.pageSize,
        searching,
        page: settledPaged.page,
        onLoadMore: settledPaged.nextPage,
        onShowLess: settledPaged.showLess,
      },
    },
    modeSwitcher: {
      value: viewPreferences.sidebarMode,
      onChange: viewPreferences.setSidebarMode,
    },
  };

  return (
    <HarborTooltipProvider>
      <WorkingSinceContext.Provider value={workingSince}>
        <HarborViewStateProvider value={viewStateApi}>
          <TreeActionsProvider value={treeActions}>
            <TreeLiveStateProvider value={treeLiveState}>
              <div
                ref={inboxRef}
                data-harbor-palette={preferences.palettePreset}
                data-harbor-density={
                  isSidebarRowCompact(preferences.sidebarRowLayout) ? "compact" : "comfortable"
                }
                data-harbor-text-size={preferences.sidebarTextSize}
                style={harborPreferenceStyle(preferences) as CSSProperties}
                className="flex min-h-0 flex-1 flex-col"
              >
                <InboxChrome
                  announcement={reorderAnnouncement || sidebarAnnouncement}
                  firstLevel={firstLevel}
                  surface={effectiveSurface}
                  showFeaturesSurface={featuresSurfaceVisible}
                  groupTabsRendered={groupTabsRendered}
                  topSections={
                    <InboxSectionList zone="top" tokens={sectionLayout.top} slots={macroSlots} />
                  }
                  presetLabel={presetLabel}
                  toolbarButtons={toolbarButtons}
                  features={{
                    filter: viewState.featureFilter,
                    onFilterChange: (featureFilter) => patchViewState({ featureFilter }),
                    sort: viewState.featureSort,
                    onSortChange: (featureSort) => patchViewState({ featureSort }),
                    rowIcons: preferences.featureRowIcons,
                    onToggleRowIcon: inboxActions.setFeatureRowIcon,
                    onResetRowIcons: inboxActions.resetFeatureRowIcons,
                    onCreate: featureSurface.onCreate,
                  }}
                  view={viewChromeProps}
                  selection={selectionProps}
                />
                <InboxTreePanel
                  panelId={treePanelId}
                  surface={effectiveSurface}
                  firstLevel={firstLevel}
                  activeScopeKey={activeScopeKey}
                  notice={{
                    text: viewNotice,
                    source: view.source,
                    status,
                    recovering,
                    error: recoveryError,
                    onRetry: recover,
                    onUseOriginal: () => setShowFlatFallback(true),
                  }}
                  ordering={{ changedElsewhere: order.changedElsewhere, reload: order.reload }}
                  empty={{
                    lifecycleReady: lifecycle.shelvesReady,
                    nothingToShow,
                    searching,
                    filter: filterPreset,
                    projectCount: projects.length,
                  }}
                  features={{
                    nodes: featureNodes,
                    actions: featureSurface.rowActions,
                    onCreate: featureSurface.onCreate,
                    showWhenEmpty: treeModel.showEmptyFeatures,
                    parked: parkedFeatures,
                    parkedOpen: viewState.parkedFeaturesOpen,
                    onToggleParked: () =>
                      patchViewState({ parkedFeaturesOpen: !viewState.parkedFeaturesOpen }),
                    archived: archivedFeatures,
                    onUnpark: featureSurface.onUnpark,
                    onReopen: featureSurface.onReopen,
                  }}
                  beforeSections={
                    <InboxSectionList
                      zone="before"
                      tokens={sectionLayout.before}
                      slots={macroSlots}
                    />
                  }
                  afterSections={
                    <InboxSectionList
                      zone="after"
                      tokens={sectionLayout.after}
                      slots={macroSlots}
                    />
                  }
                  tree={{
                    nodes: treeNodes,
                    focusLanes,
                    focusPageSize: preferences.pageSize,
                    groups: groupsApi.groups,
                    showGroupHeaders: preferences.showGroupHeaders,
                    organizationMode: viewPreferences.organizationMode,
                    groupAssignment: groupsApi.assignment,
                    assignGroup: inboxActions.assignGroup,
                    seedFromProject: newThread.seedFromProject,
                    seedNewWorktree: newThread.seedNewWorktree,
                    projectColorOverrides,
                    projectIcons,
                    projectReorder,
                  }}
                  shelves={{
                    showSettled: showSettledShelf,
                    activeThreadId,
                    now,
                  }}
                />
                <NestMigrationTip
                  preview={nestMigration.preview}
                  busy={nestMigration.busy}
                  onOpen={() => setMigrationModalOpen(true)}
                  onDismiss={() => {
                    void nestMigration.dismissTip().then(() => {
                      toast.message("Migration tip hidden. Available anytime in Harbor Settings.");
                    });
                  }}
                />
                <InboxSectionList zone="bottom" tokens={sectionLayout.bottom} slots={macroSlots} />
                <Suspense fallback={null}>
                  {bulkDelete.bulkPreview !== null ? (
                    <BulkDeleteDialog
                      open
                      preview={bulkDelete.bulkPreview}
                      busy={bulkDelete.bulkBusy}
                      onCancel={bulkDelete.closePreview}
                      onConfirm={() => void bulkDelete.confirmSelectedDeletion()}
                    />
                  ) : null}
                  {groupManagerOpen ? (
                    <GroupManagerDialog
                      open
                      groups={groupsApi.groups}
                      onClose={() => setGroupManagerOpen(false)}
                    />
                  ) : null}
                  {newThread.seed !== null ? (
                    <NewThreadDialog
                      seed={newThread.seed}
                      onClose={newThread.close}
                      onCreated={newThread.created}
                    />
                  ) : null}
                  <FeatureDialogs
                    state={featureDialogs.state}
                    api={sources.featuresApi}
                    projects={featureSurface.repositoryProjects}
                    onClose={featureDialogs.close}
                    onCreated={featureSurface.onCreated}
                  />
                  {migrationModalOpen ? (
                    <NestMigrationModal
                      open
                      migration={nestMigration}
                      onClose={() => setMigrationModalOpen(false)}
                    />
                  ) : null}
                  {savePresetOpen ? (
                    <SavePresetDialog
                      open
                      mode="save"
                      busy={sources.sidebarPresets.busy}
                      error={sources.sidebarPresets.error}
                      onClose={() => setSavePresetOpen(false)}
                      onSubmit={(values) => inboxActions.saveSidebarPresetFromCurrent(values)}
                    />
                  ) : null}
                </Suspense>
              </div>
            </TreeLiveStateProvider>
          </TreeActionsProvider>
        </HarborViewStateProvider>
      </WorkingSinceContext.Provider>
    </HarborTooltipProvider>
  );
}
