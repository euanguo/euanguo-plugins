import { FamilyRow } from "@/components/inbox/family-row";
import { PageControls } from "@/components/inbox/page-controls";
import { useHarborViewState } from "@/components/inbox/view-state-context";
import { useListAutoAnimate } from "@/hooks/use-list-auto-animate";
import { usePagedRows } from "@/hooks/use-paged-rows";
import { Icon } from "@bb-ui/icon";
import type { FocusLane } from "@/lib/domain/focus-view";
import { visibleRows } from "@/lib/domain/paging";
import { focusLaneCollapseKey } from "@/lib/ui/view-state";

const RECENT_LANE_PAGE_MULTIPLIER = 3;

/**
 * Cross-project status-lane view for `sidebarMode === "focus"`.
 *
 * Groups conversations into `Needs attention`, `Working`, and `Recent` while
 * delegating every row to Harbor's shared `FamilyRow` so row-level composable
 * elements, child disclosures, pins, and split actions stay identical across modes.
 */
export function FocusLaneList({
  lanes,
  pageSize,
  activeThreadId,
  searching,
}: {
  readonly lanes: readonly FocusLane[];
  readonly pageSize: number;
  readonly activeThreadId: string | null;
  readonly searching: boolean;
}) {
  return (
    <div data-harbor-focus-lanes="" className="space-y-1.5">
      {lanes.map((lane) => (
        <FocusLaneSection
          key={lane.id}
          lane={lane}
          pageSize={pageSize}
          activeThreadId={activeThreadId}
          searching={searching}
        />
      ))}
    </div>
  );
}

function FocusLaneSection({
  lane,
  pageSize,
  activeThreadId,
  searching,
}: {
  readonly lane: FocusLane;
  readonly pageSize: number;
  readonly activeThreadId: string | null;
  readonly searching: boolean;
}) {
  const viewState = useHarborViewState();
  const attachListAutoAnimateRef = useListAutoAnimate<HTMLUListElement>();
  const key = focusLaneCollapseKey(lane.id);
  const expanded = !viewState.isGroupCollapsed(key);
  const effectivePageSize =
    lane.id === "recent"
      ? Math.max(pageSize * RECENT_LANE_PAGE_MULTIPLIER, pageSize)
      : Math.max(pageSize * 4, 20);
  const paged = usePagedRows({
    total: lane.entries.length,
    pageSize: effectivePageSize,
    searching,
  });
  const visible = visibleRows(
    lane.entries,
    paged.visibleCount,
    activeThreadId,
    (entry) => entry.family.root.id,
  );

  return (
    <section aria-label={lane.label} data-harbor-focus-lane={lane.id}>
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => viewState.setGroupCollapsed(key, expanded)}
        className="flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-2xs font-medium text-muted-foreground/80 hover:bg-sidebar-accent/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      >
        <Icon
          name={expanded ? "ChevronDown" : "ChevronRight"}
          className="size-3 shrink-0 opacity-70"
          aria-hidden
        />
        <span>{lane.label}</span>
        <span className="h-px flex-1 bg-sidebar-border" />
        <span className="tabular-nums text-muted-foreground/70">
          {lane.entries.length}
        </span>
      </button>
      <ul ref={attachListAutoAnimateRef} className="mt-0.5 flex flex-col gap-px">
        {expanded
          ? visible.map((entry) => (
              <FamilyRow
                key={entry.family.root.id}
                family={entry.family}
                projectId={entry.project.id}
                showProject
              />
            ))
          : null}
      </ul>
      {expanded && !searching && (paged.hasMore || paged.page > 1) ? (
        <PageControls {...paged.controlsProps} className="ml-2" />
      ) : null}
    </section>
  );
}
