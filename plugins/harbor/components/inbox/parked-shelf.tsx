import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";

import { CompactThreadRow } from "@/components/inbox/compact-thread-row";
import { PageControls } from "@/components/inbox/page-controls";
import { TRAILING_GLYPH_BOX_CLASS } from "@/components/inbox/status-slot";
import { Icon } from "@bb-ui/icon";
import type { useLifecycle } from "@/hooks/use-lifecycle";
import { useListAutoAnimate } from "@/hooks/use-list-auto-animate";
import { usePagedRows } from "@/hooks/use-paged-rows";
import { visibleRows } from "@/lib/domain/paging";
import type {
  RowStatusLabelMode,
  StatusDisplay,
} from "@/lib/schemas/settings";
import { cn } from "@/lib/ui/utils";

export function ParkedShelf({
  label,
  threads,
  pendingCount = 0,
  expanded,
  onToggle,
  shelf,
  activeThreadId,
  lifecycle,
  onNavigate,
  now,
  showTime = true,
  statusDisplay = "dot",
  rowStatusLabel = "smart",
  settledLimit,
  settledPageSize,
  searching,
  onLoadMore,
  onShowLess,
  page,
}: {
  label: string;
  threads: readonly PluginSidebarThread[];
  pendingCount?: number;
  expanded: boolean;
  onToggle: () => void;
  shelf: "snoozed" | "settled";
  activeThreadId: string | null;
  lifecycle: ReturnType<typeof useLifecycle>;
  onNavigate: () => void;
  now: number;
  showTime?: boolean;
  statusDisplay?: StatusDisplay;
  rowStatusLabel?: RowStatusLabelMode;
  settledLimit?: number;
  settledPageSize?: number;
  searching?: boolean;
  page?: number;
  onLoadMore?: () => void;
  onShowLess?: () => void;
}) {
  const attachListAutoAnimateRef = useListAutoAnimate<HTMLUListElement>();
  const count = threads.length + pendingCount;
  const pages = page ?? 1;
  const isPaged = shelf === "settled" && !searching;
  const limit = isPaged ? (settledLimit ?? threads.length) : threads.length;
  const paged = usePagedRows({
    total: threads.length,
    pageSize: settledPageSize ?? limit,
    searching: !isPaged,
    page: isPaged ? pages : undefined,
    onLoadMore: isPaged ? onLoadMore : undefined,
    onShowLess: isPaged ? onShowLess : undefined,
  });
  const visible = visibleRows(
    threads,
    paged.visibleCount,
    activeThreadId,
    (thread) => thread.id,
  );
  if (count === 0) return null;

  return (
    <section aria-label={label}>
      <ShelfHeader
        label={label}
        count={count}
        expanded={expanded}
        onToggle={onToggle}
      />
      <ul ref={attachListAutoAnimateRef} className="flex flex-col gap-px">
        {expanded
          ? visible.map((thread) => (
              <CompactThreadRow
                key={thread.id}
                variant="parked"
                thread={thread}
                active={thread.id === activeThreadId}
                shelf={shelf}
                wakeAt={lifecycle.wakeAtFor(thread)}
                now={now}
                showTime={showTime}
                statusDisplay={statusDisplay}
                rowStatusLabel={rowStatusLabel}
                onNavigate={onNavigate}
                onRestore={() =>
                  shelf === "snoozed"
                    ? lifecycle.unsnooze(thread.id)
                    : lifecycle.unsettle(thread.id)
                }
              />
            ))
          : null}
      </ul>
      {expanded && isPaged && onLoadMore && onShowLess && (paged.hasMore || paged.page > 1) ? (
        <PageControls {...paged.controlsProps} className="ml-2.5" />
      ) : null}
    </section>
  );
}

/**
 * The divider-with-a-label every shelf at the bottom of the tree opens from.
 */
export function ShelfHeader({
  label,
  count,
  expanded,
  onToggle,
}: {
  label: string;
  count: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={expanded}
      className="mt-3 flex w-full cursor-pointer items-center gap-2 px-2.5 pb-1 text-left"
    >
      <span className="text-2xs font-medium text-muted-foreground/70">
        {expanded ? label : `${label} (${count})`}
      </span>
      <span className="h-px flex-1 bg-sidebar-border" />
      <span className={TRAILING_GLYPH_BOX_CLASS}>
        <Icon
          name="ChevronDown"
          className={cn(
            "size-3 text-muted-foreground/70 transition-transform duration-150 ease-out motion-reduce:transition-none",
            expanded && "rotate-180",
          )}
        />
      </span>
    </button>
  );
}
