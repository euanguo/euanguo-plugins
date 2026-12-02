import { useEffect, useRef } from "react";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { bindDismissOnScrollAndDrag } from "@/lib/ui/overlay-coordinator";

import {
  FeaturesSection,
  FinishedShelf,
  type FeaturesSectionProps,
} from "@/components/inbox/feature-tree-panel";
import { ParkedFeaturesShelf } from "@/components/inbox/feature-parked-shelf";
import { FocusLaneList } from "@/components/inbox/focus-lane-list";
import { GroupSection } from "@/components/inbox/group-section";
import { ParkedShelf } from "@/components/inbox/parked-shelf";
import { WorkingSection } from "@/components/inbox/working-section";
import {
  OrderChangedNotice,
  ThreadLoadFailure,
  ThreadViewNotice,
} from "@/components/inbox/thread-view-status";
import { TREE_SCROLL_CLASS } from "@/components/inbox/inbox-layout";
// The host's scrollport is turned off here, so the stylesheet travels with the
// element that owns the scrolling.
import "@/components/inbox/sidebar-geometry.css";
import type { useLifecycle } from "@/hooks/use-lifecycle";
import { useListAutoAnimate } from "@/hooks/use-list-auto-animate";
import type { Feature } from "@/lib/domain/features";
import type { ProjectGroup } from "@/lib/domain/groups";
import type { FocusLane, WorkingEntry } from "@/lib/domain/focus-view";
import type { OrganizationMode, SidebarMode } from "@/lib/domain/organization";
import type { ProjectIcon } from "@/lib/domain/project-icons";
import type {
  RowStatusLabelMode,
  StatusDisplay,
} from "@/lib/schemas/settings";
import type { ThreadFilterPreset } from "@/lib/domain/thread-management";
import type { GroupNode } from "@/lib/domain/tree";
import type { ThreadViewSource } from "@/lib/domain/thread-snapshot";
import type { SidebarSurface } from "@/lib/ui/view-state";

export interface InboxTreePanelProps {
  readonly panelId: string;
  readonly surface: SidebarSurface;
  readonly firstLevel: SidebarMode;
  readonly activeScopeKey: string;
  readonly notice: {
    readonly text: string | null;
    readonly source: ThreadViewSource;
    readonly status: "loading" | "ready" | "error";
    readonly recovering: boolean;
    readonly error: string | null;
    readonly onRetry: () => void;
    readonly onUseOriginal: () => void;
  };
  readonly ordering: {
    readonly changedElsewhere: boolean;
    readonly reload: () => void;
  };
  readonly empty: {
    readonly lifecycleReady: boolean;
    readonly nothingToShow: boolean;
    readonly searching: boolean;
    readonly filter: ThreadFilterPreset;
    readonly projectCount: number;
  };
  /** The section above the groups, and the shelves its parked/finished features go to. */
  readonly features: FeaturesSectionProps & {
    readonly parked: readonly Feature[];
    readonly parkedOpen: boolean;
    readonly onToggleParked: () => void;
    readonly archived: readonly Feature[];
    readonly onUnpark: (featureId: string) => void;
    readonly onReopen: (featureId: string) => void;
  };
  readonly tree: {
    readonly nodes: readonly GroupNode[];
    readonly workingEntries: readonly WorkingEntry[];
    readonly focusLanes: readonly FocusLane[];
    readonly focusPageSize: number;
    readonly groups: readonly ProjectGroup[];
    readonly showGroupHeaders: boolean;
    readonly organizationMode: OrganizationMode;
    readonly groupAssignment: Readonly<Record<string, string>>;
    readonly assignGroup: (projectId: string, groupId: string | null) => void;
    readonly seedFromProject: (
      projectId: string,
      projectName: string,
    ) => void;
    readonly seedNewWorktree: (
      projectId: string,
      projectName: string,
    ) => void;
    readonly projectColorOverrides: ReadonlyMap<string, string>;
    readonly projectIcons: ReadonlyMap<string, ProjectIcon>;
    readonly projectReorder: {
      readonly enabled: boolean;
      readonly next: (projectId: string, delta: -1 | 1) => void;
      readonly drop: (
        sourceProjectId: string,
        targetProjectId: string,
        position: "before" | "after",
      ) => void;
    };
  };
  readonly shelves: {
    readonly shown: boolean;
    readonly snoozed: readonly PluginSidebarThread[];
    readonly settled: readonly PluginSidebarThread[];
    readonly pendingSettled: number;
    readonly showSnoozed: boolean;
    readonly showSettled: boolean;
    readonly activeThreadId: string | null;
    readonly lifecycle: ReturnType<typeof useLifecycle>;
    readonly navigate: () => void;
    readonly now: number;
    readonly showTime: boolean;
    readonly statusDisplay: StatusDisplay;
    readonly rowStatusLabel: RowStatusLabelMode;
    readonly settledLimit: number;
    readonly settledPageSize: number;
    readonly searching: boolean;
    readonly settledPages: number;
    readonly toggleSnoozed: () => void;
    readonly toggleSettled: () => void;
    readonly loadMoreSettled: () => void;
    readonly showLessSettled: () => void;
  };
}

export function InboxTreePanel({
  panelId,
  surface,
  firstLevel,
  activeScopeKey,
  notice,
  ordering,
  empty,
  features,
  tree,
  shelves,
}: InboxTreePanelProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const attachTreeAutoAnimateRef = useListAutoAnimate<HTMLDivElement>();
  const isFeaturesSurface = surface === "features";
  const isMachineMode = tree.organizationMode === "machine";

  useEffect(() => {
    const element = scrollRef.current;
    if (element === null) return undefined;
    return bindDismissOnScrollAndDrag(element);
  }, []);

  return (
    <div
      ref={scrollRef}
      data-harbor-scroll=""
      id={panelId}
      role="tabpanel"
      aria-labelledby={`${panelId}-tab-${encodeURIComponent(activeScopeKey)}`}
      tabIndex={-1}
      className={TREE_SCROLL_CLASS}
    >
      {notice.text === null ? null : <ThreadViewNotice text={notice.text} />}
      {ordering.changedElsewhere ? (
        <OrderChangedNotice onReload={ordering.reload} />
      ) : null}
      {notice.source === "none" ? (
        notice.status === "error" ? (
          <ThreadLoadFailure
            recovering={notice.recovering}
            error={notice.error}
            onRetry={notice.onRetry}
            onUseOriginal={notice.onUseOriginal}
          />
        ) : null
      ) : !empty.lifecycleReady ? null : empty.nothingToShow ? (
        <div role="status" className="px-2 py-6 text-center text-xs text-muted-foreground">
          {isFeaturesSurface
            ? empty.searching
              ? "No features found"
              : "No features match this filter"
            : empty.searching
              ? "No threads found"
              : empty.filter === "all" && empty.projectCount === 0
                ? "No projects yet"
                : "No threads match this filter"}
        </div>
      ) : (
        <div key={isFeaturesSurface ? "features" : "projects"} ref={attachTreeAutoAnimateRef}>
          {isFeaturesSurface ? (
            <>
              <FeaturesSection
                nodes={features.nodes}
                actions={features.actions}
                onCreate={features.onCreate}
                showWhenEmpty={features.showWhenEmpty}
              />
              <ParkedFeaturesShelf
                parked={features.parked}
                now={shelves.now}
                expanded={features.parkedOpen}
                onToggle={features.onToggleParked}
                actions={features.actions}
                onUnpark={features.onUnpark}
                onFinish={features.actions.onFinish}
                onDelete={features.actions.onDelete}
              />
            </>
          ) : firstLevel === "focus" ? (
            <FocusLaneList
              lanes={tree.focusLanes}
              pageSize={tree.focusPageSize}
              activeThreadId={shelves.activeThreadId}
              searching={empty.searching}
            />
          ) : (
            <>
              {firstLevel === "threads" ? (
                <WorkingSection entries={tree.workingEntries} />
              ) : null}
              {tree.nodes.map((node) => (
                <GroupSection
                  key={node.groupId ?? "__ungrouped__"}
                  node={node}
                  groups={tree.groups}
                  hideHeader={!tree.showGroupHeaders}
                  groupKind={isMachineMode ? "machine" : "group"}
                  groupAssignment={tree.groupAssignment}
                  onAssignGroup={tree.assignGroup}
                  onNewThreadInProject={tree.seedFromProject}
                  onNewWorktree={tree.seedNewWorktree}
                  projectColorOverrides={tree.projectColorOverrides}
                  projectIcons={tree.projectIcons}
                  projectReorder={tree.projectReorder}
                />
              ))}
            </>
          )}
          {shelves.shown ? (
            <>
              <ParkedShelf
                label="Snoozed"
                threads={shelves.snoozed}
                expanded={shelves.showSnoozed}
                onToggle={shelves.toggleSnoozed}
                shelf="snoozed"
                activeThreadId={shelves.activeThreadId}
                lifecycle={shelves.lifecycle}
                onNavigate={shelves.navigate}
                now={shelves.now}
                showTime={shelves.showTime}
                statusDisplay={shelves.statusDisplay}
                rowStatusLabel={shelves.rowStatusLabel}
              />
              <ParkedShelf
                label="Settled"
                threads={shelves.settled}
                pendingCount={shelves.pendingSettled}
                expanded={shelves.showSettled}
                onToggle={shelves.toggleSettled}
                shelf="settled"
                activeThreadId={shelves.activeThreadId}
                lifecycle={shelves.lifecycle}
                onNavigate={shelves.navigate}
                now={shelves.now}
                showTime={shelves.showTime}
                statusDisplay={shelves.statusDisplay}
                rowStatusLabel={shelves.rowStatusLabel}
                settledLimit={shelves.settledLimit}
                settledPageSize={shelves.settledPageSize}
                searching={shelves.searching}
                page={shelves.settledPages}
                onLoadMore={shelves.loadMoreSettled}
                onShowLess={shelves.showLessSettled}
              />
              {isFeaturesSurface ? (
                <FinishedShelf
                  archived={features.archived}
                  onReopen={features.onReopen}
                  onDelete={features.actions.onDelete}
                />
              ) : null}
            </>
          ) : null}
        </div>
      )}
    </div>
  );
}
