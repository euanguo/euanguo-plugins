import { useEffect, useRef, type ReactNode } from "react";
import { bindDismissOnScrollAndDrag } from "@/lib/ui/overlay-coordinator";

import {
  FeaturesSection,
  FinishedShelf,
  type FeaturesSectionProps,
} from "@/components/inbox/feature-tree-panel";
import { ParkedFeaturesShelf } from "@/components/inbox/feature-parked-shelf";
import { FocusLaneList } from "@/components/inbox/focus-lane-list";
import { GroupSection } from "@/components/inbox/group-section";
import { TREE_SCROLL_CLASS } from "@/components/inbox/inbox-layout";
import {
  OrderChangedNotice,
  ThreadLoadFailure,
  ThreadViewNotice,
} from "@/components/inbox/thread-view-status";
// The host's scrollport is turned off here, so the stylesheet travels with the
// element that owns the scrolling.
import "@/components/inbox/sidebar-geometry.css";
import { useListAutoAnimate } from "@/hooks/use-list-auto-animate";
import type { Feature } from "@/lib/domain/features";
import type { ProjectGroup } from "@/lib/domain/groups";
import type { FocusLane } from "@/lib/domain/focus-view";
import type { OrganizationMode, SidebarMode } from "@/lib/domain/organization";
import type { ProjectIcon } from "@/lib/domain/project-icons";
import type { ThreadFilterPreset } from "@/lib/domain/thread-management";
import type { GroupNode } from "@/lib/domain/tree";
import type { ThreadViewSource } from "@/lib/domain/thread-snapshot";
import type { SidebarSurface } from "@/lib/ui/view-state";
import type { ThreadViewPage } from "@/hooks/use-thread-view";
import { cn } from "@/lib/ui/utils";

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
  readonly beforeSections?: ReactNode;
  readonly afterSections?: ReactNode;
  readonly tree: {
    readonly nodes: readonly GroupNode[];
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
    readonly showSettled: boolean;
    readonly activeThreadId: string | null;
    readonly now: number;
  };
  readonly page?: ThreadViewPage | null;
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
  beforeSections,
  afterSections,
  tree,
  shelves,
  page = null,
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
        <>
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
          {!isFeaturesSurface && page?.hasNextPage ? (
            <LoadMoreActiveThreadsButton page={page} />
          ) : null}
        </>
      ) : (
        <div key={isFeaturesSurface ? "features" : "projects"} ref={attachTreeAutoAnimateRef}>
          {beforeSections}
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
              {shelves.showSettled ? (
                <FinishedShelf
                  archived={features.archived}
                  onReopen={features.onReopen}
                  onDelete={features.actions.onDelete}
                />
              ) : null}
            </>
          ) : firstLevel === "focus" ? (
            <FocusLaneList
              lanes={tree.focusLanes}
              pageSize={tree.focusPageSize}
              activeThreadId={shelves.activeThreadId}
              searching={empty.searching}
            />
          ) : (
            tree.nodes.map((node) => (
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
            ))
          )}
          {!isFeaturesSurface && page?.hasNextPage ? (
            <LoadMoreActiveThreadsButton page={page} />
          ) : null}
          {afterSections}
        </div>
      )}
    </div>
  );
}

function LoadMoreActiveThreadsButton({ page }: { readonly page: ThreadViewPage }) {
  const label = page.isFetchingNextPage
    ? "Loading more threads…"
    : page.isFetchNextPageError
      ? "Could not load more threads — retry"
      : "Show more threads";

  return (
    <div className="px-2 py-1.5">
      <button
        type="button"
        data-harbor-load-more-threads=""
        disabled={page.isFetchingNextPage}
        onClick={() => void page.fetchNextPage()}
        className={cn(
          "flex w-full items-center justify-center rounded-md px-2 py-1 text-2xs font-medium",
          "text-muted-foreground transition-colors hover:bg-sidebar-accent/60 hover:text-foreground",
          "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
          "disabled:cursor-not-allowed disabled:opacity-60",
          page.isFetchNextPageError && "text-destructive hover:text-destructive",
        )}
      >
        {label}
      </button>
    </div>
  );
}
