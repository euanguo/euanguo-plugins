import { memo } from "react";
import {
  experimental_useSidebarThreadSplit as useSidebarThreadSplit,
  type PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";

import { FamilyStatusIcon } from "@/components/inbox/family-status";
import { StatusOrTime } from "@/components/inbox/status-slot";
import { ThreadRowMenu } from "@/components/inbox/thread-menu-items";
import { ThreadRowLink } from "@/components/inbox/thread-row-link";
import { usePointerCoarse } from "@bb-ui/hooks/use-pointer-coarse";
import { Icon, type IconName } from "@bb-ui/icon";
import {
  familyStatus,
  familyTitleClass,
} from "@/lib/domain/family-status";
import { threadDisplayTitle } from "@/lib/domain/inbox";
import { snoozeWakeLabel } from "@/lib/domain/lifecycle";
import { relativeTimeLabel } from "@/lib/domain/relative-time";
import {
  type RowStatusLabelMode,
  type StatusDisplay,
  layoutRowStatusLabel,
  layoutStatusDisplay,
} from "@/lib/domain/status-slot";
import {
  DEFAULT_SIDEBAR_ROW_LAYOUT,
  type SidebarRowLayout,
  isSidebarRowItemVisible,
} from "@/lib/domain/thread-row-layout";
import { cn } from "@/lib/ui/utils";

export type CompactThreadRowProps =
  | {
      variant: "loose";
      thread: PluginSidebarThread;
      active: boolean;
      now: number;
      sidebarRowLayout?: SidebarRowLayout;
      onNavigate: () => void;
    }
  | {
      variant: "parked";
      thread: PluginSidebarThread;
      active: boolean;
      shelf: "snoozed" | "settled";
      wakeAt: number | null;
      now: number;
      sidebarRowLayout?: SidebarRowLayout;
      onNavigate: () => void;
      onRestore: () => void;
    }
  | {
      variant: "archived";
      thread: PluginSidebarThread;
      now: number;
      showTime?: boolean;
      onNavigate: () => void;
      onRestore: () => void;
    };

/**
 * Unified single-line thread row shared by Workspaces-mode loose rows,
 * Snoozed/Settled shelf rows, and Archived shelf rows.
 */
export const CompactThreadRow = memo(function CompactThreadRow(
  props: CompactThreadRowProps,
) {
  const { variant, thread, now, onNavigate } = props;
  const { layout } = useSidebarThreadSplit(thread.id);
  const coarse = usePointerCoarse();
  const title = threadDisplayTitle(thread);
  const active = variant === "archived" ? false : props.active;
  const rowLayout =
    variant === "archived"
      ? DEFAULT_SIDEBAR_ROW_LAYOUT
      : (props.sidebarRowLayout ?? DEFAULT_SIDEBAR_ROW_LAYOUT);
  const showTime =
    variant === "archived"
      ? (props.showTime ?? true)
      : isSidebarRowItemVisible(rowLayout, "time");
  const statusDisplay: StatusDisplay =
    variant === "archived" ? "off" : layoutStatusDisplay(rowLayout);
  const rowStatusLabel: RowStatusLabelMode =
    variant === "archived" ? "off" : layoutRowStatusLabel(rowLayout);
  const rowState = familyStatus([thread], now);

  if (variant === "loose") {
    return (
      <ThreadRowMenu thread={thread}>
        <div
          className={cn(
            "group/compact relative flex h-7 items-center gap-1.5 rounded-md pr-1.5 text-xs",
            statusDisplay === "off" ? "pl-3" : "pl-2",
            active ? "bg-sidebar-accent" : "hover:bg-sidebar-accent/50",
          )}
        >
          <ThreadRowLink
            thread={thread}
            active={active}
            onNavigate={onNavigate}
            ariaLabel={title}
            shortcutTarget={false}
            splitSource={false}
            className="rounded-md"
          />
          <FamilyStatusIcon
            status={rowState}
            variant={statusDisplay}
            className="size-4"
          />
          <span
            className={cn(
              "pointer-events-none relative min-w-0 flex-1 truncate",
              familyTitleClass(rowState.kind),
            )}
          >
            {title}
          </span>
          {showTime ? (
            <span className="pointer-events-none relative shrink-0">
              <StatusOrTime
                thread={thread}
                now={now}
                statusDisplay={statusDisplay}
                rowStatusLabel={rowStatusLabel}
              />
            </span>
          ) : null}
        </div>
      </ThreadRowMenu>
    );
  }

  const isArchived = variant === "archived";
  const restoreLabel = isArchived
    ? `Unarchive ${title}`
    : props.shelf === "snoozed"
      ? "Wake thread now"
      : "Un-settle thread";
  const restoreIcon: IconName = isArchived
    ? "ArchiveRestore"
    : props.shelf === "snoozed"
      ? "Clock"
      : "ArrowTurnBackward";

  const row = (
    <li
      className={cn(
        "list-none relative flex items-center gap-1.5 rounded-md",
        isArchived
          ? "group/archived h-7 px-1.5 text-2xs"
          : cn(
              "group/slim h-8 pr-2.5 text-xs",
              statusDisplay === "off" ? "pl-2.5" : "pl-2",
              active ? "bg-sidebar-accent" : "hover:bg-sidebar-accent/60",
              !active && layout !== null && "bg-sidebar-accent/25",
            ),
      )}
    >
      <ThreadRowLink
        thread={thread}
        active={active}
        onNavigate={onNavigate}
        ariaLabel={isArchived ? `${title} — archived` : title}
        mode={isArchived ? "archived" : undefined}
        splitSource={!isArchived}
        className="rounded-md"
      />
      {!isArchived ? (
        <FamilyStatusIcon
          status={rowState}
          variant={statusDisplay}
          className="size-4"
        />
      ) : null}
      <span
        className={cn(
          "pointer-events-none relative min-w-0 flex-1 truncate",
          isArchived
            ? "text-muted-foreground"
            : cn(
                familyTitleClass(rowState.kind),
                "group-hover/slim:text-foreground",
              ),
        )}
      >
        {title}
      </span>
      {showTime ? (
        <span
          className={cn(
            "pointer-events-none shrink-0 tabular-nums",
            isArchived
              ? "relative text-muted-foreground/50"
              : cn(
                  "text-2xs text-muted-foreground/60 transition-opacity duration-150 ease-out motion-reduce:transition-none",
                  coarse ? "opacity-0" : "group-hover/slim:opacity-0",
                ),
          )}
        >
          {isArchived ? (
            relativeTimeLabel(thread.updatedAt, now)
          ) : props.shelf === "snoozed" && props.wakeAt !== null ? (
            snoozeWakeLabel(props.wakeAt, now)
          ) : (
            <StatusOrTime
              thread={thread}
              now={now}
              statusDisplay={statusDisplay}
              rowStatusLabel={rowStatusLabel}
            />
          )}
        </span>
      ) : null}
      <button
        type="button"
        aria-label={restoreLabel}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          props.onRestore();
        }}
        className={cn(
          "z-10 shrink-0 rounded text-muted-foreground hover:text-foreground focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:outline-none",
          coarse ? "pointer-events-auto opacity-100" : "pointer-events-none opacity-0",
          isArchived
            ? "relative px-1 py-0.5 hover:bg-sidebar-accent focus-visible:ring-1 focus-visible:ring-ring group-hover/archived:pointer-events-auto group-hover/archived:opacity-100"
            : "absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 group-hover/slim:pointer-events-auto group-hover/slim:opacity-100",
        )}
      >
        <Icon
          name={restoreIcon}
          className={isArchived ? "size-3" : "size-3.5"}
          aria-hidden
        />
      </button>
    </li>
  );

  return isArchived ? (
    row
  ) : (
    <ThreadRowMenu thread={thread} onUnarchive={props.onRestore}>
      {row}
    </ThreadRowMenu>
  );
});
