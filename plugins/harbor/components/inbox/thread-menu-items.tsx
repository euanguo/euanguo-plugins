import { useEffect, useId, useState, type ReactNode } from "react";
import { Icon } from "@bb-ui/icon";
import {
  experimental_THREAD_ACTION_GROUPS,
  experimental_ThreadActionsContextMenu as ThreadActionsContextMenu,
  experimental_ThreadActionsMenu as ThreadActionsMenu,
  type PluginSidebarThread,
  type PluginThreadActionsInlineItem,
} from "@get-bb/plugin-sdk/app";
import { RenameDialog } from "@/components/inbox/rename-dialog";
import type { TreeActions } from "@/components/inbox/tree-row-types";
import { useThreadActions } from "@/hooks/use-thread-actions";
import { resolveSnoozePresets } from "@/lib/domain/lifecycle";
import { copyWithAnnouncement } from "@/lib/ui/clipboard";
import { overlayCoordinator } from "@/lib/ui/overlay-coordinator";
import { cn } from "@/lib/ui/utils";

export interface HarborThreadMenuSubject {
  readonly id: string;
  readonly displayTitle?: string;
  readonly title?: string | null;
  readonly titleFallback?: string | null;
}

export interface BuildTreeRowLocalInlineActionsInput {
  readonly expanded?: boolean;
  readonly childCount?: number;
  readonly canToggleChildren?: boolean;
  readonly onToggleChildren?: () => void;
  readonly bulkThreadIds?: readonly string[];
}

export interface BuildHarborInlineThreadActionsInput {
  readonly thread: Pick<PluginSidebarThread, "id" | "isArchived" | "projectId"> & {
    readonly parentThreadId?: string | null;
  };
  readonly expanded?: boolean;
  readonly childCount?: number;
  readonly canToggleChildren?: boolean;
  readonly onToggleChildren?: () => void;
  readonly onSettle?: () => void;
  readonly onSnooze?: (snoozedUntil: number) => void;
  readonly canPark?: boolean;
  readonly onUnarchive?: () => void;
  readonly bulkThreadIds?: readonly string[];
  readonly treeActions?: Partial<
    Pick<
      TreeActions,
      | "adoptableFeatures"
      | "onLinkThreadToFeature"
      | "onOpenFeatureHub"
      | "threadFeatureLink"
    >
  > | null;
  readonly copyThreadId?: (threadId: string) => void;
  readonly resolveTomorrowSnooze?: () => number | null;
}

function resolveThreadMenuTitle(thread: HarborThreadMenuSubject): string {
  const title = thread.title?.trim();
  if (title) return title;
  const fallback = thread.titleFallback?.trim();
  if (fallback) return fallback;
  const display = thread.displayTitle?.trim();
  if (display) return display;
  return "Untitled thread";
}

/**
 * The tomorrow preset, or null when the clock cannot produce one.
 */
function resolveTomorrow(): number | null {
  const preset = resolveSnoozePresets(new Date()).find(
    (candidate) => candidate.id === "tomorrow",
  );
  return preset === undefined ? null : preset.snoozedUntil;
}

/**
 * Tree-row-local inline items for live sidebar rows (`ThreadCard`,
 * `ChildThreadRow`, `CompactThreadRow`).
 *
 * Only injects `harbor-toggle-children` because Harbor's 6 universal actions
 * (`harbor-copy-id`, `harbor-feature-hub`, `harbor-feature-link`,
 * `harbor-snooze-tomorrow`, `harbor-settle`, `harbor-wake`) are registered
 * globally via `app.slots.experimental_threadAction` and rendered by the host.
 */
export function buildTreeRowLocalInlineActions({
  expanded = false,
  childCount = 0,
  canToggleChildren = false,
  onToggleChildren,
  bulkThreadIds,
}: BuildTreeRowLocalInlineActionsInput): readonly PluginThreadActionsInlineItem[] {
  if (
    (bulkThreadIds !== undefined && bulkThreadIds.length >= 2) ||
    !canToggleChildren
  ) {
    return [];
  }

  return [
    {
      key: "harbor-toggle-children",
      group: experimental_THREAD_ACTION_GROUPS.open,
      action: {
        label: `${expanded ? "Hide" : "Show"} ${childCount} child${childCount === 1 ? "" : "ren"}`,
        icon: "ChevronDown",
        run: () => onToggleChildren?.(),
      },
    },
  ];
}

/**
 * Legacy inline action builder kept exported for compatibility while callers
 * and tests migrate onto the globally registered `experimental_threadAction`
 * builders and `buildTreeRowLocalInlineActions`.
 */
export function buildHarborInlineThreadActions({
  thread,
  expanded = false,
  childCount = 0,
  canToggleChildren = false,
  onToggleChildren,
  onSettle,
  onSnooze,
  canPark = false,
  onUnarchive,
  bulkThreadIds,
  treeActions = null,
  copyThreadId = (id) => {
    void copyWithAnnouncement(id, "Thread ID");
  },
  resolveTomorrowSnooze = resolveTomorrow,
}: BuildHarborInlineThreadActionsInput): readonly PluginThreadActionsInlineItem[] {
  if (bulkThreadIds !== undefined && bulkThreadIds.length >= 2) {
    return [];
  }

  const inline: PluginThreadActionsInlineItem[] = [
    ...buildTreeRowLocalInlineActions({
      expanded,
      childCount,
      canToggleChildren,
      onToggleChildren,
      bulkThreadIds,
    }),
  ];

  inline.push({
    key: "harbor-copy-id",
    group: experimental_THREAD_ACTION_GROUPS.open,
    action: {
      label: "Copy thread ID",
      icon: "Copy",
      run: () => copyThreadId(thread.id),
    },
  });

  if (!thread.isArchived && treeActions?.onLinkThreadToFeature) {
    const linkInfo = treeActions.threadFeatureLink?.(thread as PluginSidebarThread) ?? null;
    if (linkInfo?.kind === "linked") {
      inline.push(
        {
          key: "harbor-open-feature-hub",
          group: experimental_THREAD_ACTION_GROUPS.organize,
          action: {
            label: `Open ${linkInfo.name} Hub`,
            icon: "Layers",
            run: () => treeActions.onOpenFeatureHub?.(linkInfo.id, "threads"),
          },
        },
        {
          key: "harbor-unlink-feature",
          group: experimental_THREAD_ACTION_GROUPS.organize,
          action: {
            label: `Unlink from ${linkInfo.name}`,
            icon: "CircleX",
            run: () => treeActions.onLinkThreadToFeature?.(thread.id, null),
          },
        },
      );
    } else if (
      linkInfo === null &&
      (treeActions.adoptableFeatures?.length ?? 0) > 0
    ) {
      inline.push({
        key: "harbor-link-to-feature",
        group: experimental_THREAD_ACTION_GROUPS.organize,
        action: {
          label: "Link to Feature",
          icon: "Layers",
          choices: {
            heading: "Link to Feature",
            items: (treeActions.adoptableFeatures ?? []).map((feature) => ({
              id: feature.id,
              label: feature.name,
              icon: "Layers",
            })),
          },
          run: ({ value }) => {
            if (value !== undefined && value.length > 0) {
              treeActions.onLinkThreadToFeature?.(thread.id, value);
            }
          },
        },
      });
    }
  }

  if (canPark) {
    inline.push(
      {
        key: "harbor-snooze-tomorrow",
        group: experimental_THREAD_ACTION_GROUPS.lifecycle,
        action: {
          label: "Snooze until tomorrow",
          icon: "Clock",
          run: () => {
            const preset = resolveTomorrowSnooze();
            if (preset !== null) onSnooze?.(preset);
          },
        },
      },
      {
        key: "harbor-settle",
        group: experimental_THREAD_ACTION_GROUPS.lifecycle,
        action: {
          label: "Settle thread",
          icon: "Archive",
          run: () => onSettle?.(),
        },
      },
    );
  }

  if (thread.isArchived && onUnarchive !== undefined) {
    inline.push({
      key: "harbor-unarchive",
      group: experimental_THREAD_ACTION_GROUPS.lifecycle,
      action: {
        label: "Un-settle thread",
        icon: "ArchiveRestore",
        run: onUnarchive,
      },
    });
  }

  return inline;
}

export interface HarborThreadContextMenuProps {
  readonly thread: HarborThreadMenuSubject;
  readonly inline?: readonly PluginThreadActionsInlineItem[];
  readonly dragging?: boolean;
  readonly disabled?: boolean;
  readonly bulkThreadIds?: readonly string[];
  readonly children: ReactNode;
}

function useHostThreadMenu(thread: HarborThreadMenuSubject) {
  const menuId = useId();
  const actions = useThreadActions();
  const [renaming, setRenaming] = useState(false);

  useEffect(() => () => overlayCoordinator.closeMenu(menuId), [menuId]);

  const title = resolveThreadMenuTitle(thread);
  const onOpenChange = (next: boolean) =>
    next ? overlayCoordinator.openMenu(menuId) : overlayCoordinator.closeMenu(menuId);
  const requestRename = () => setRenaming(true);
  const renameDialog = renaming ? (
    <RenameDialog
      open
      title="Rename thread"
      fieldLabel="Thread title"
      currentName={title}
      maxLength={200}
      errorFallback="Could not rename the thread."
      onClose={() => setRenaming(false)}
      onSubmit={(next) => actions.rename(thread.id, next)}
    />
  ) : null;

  return { title, onOpenChange, requestRename, renameDialog };
}

/**
 * Reusable host thread context-menu wrapper with sibling `RenameDialog` and
 * `overlayCoordinator` menu tracking. Safe for sidebar rows, desktop workspace
 * tabs, and family subbar pills.
 */
export function HarborThreadContextMenu({
  thread,
  inline,
  dragging = false,
  disabled = false,
  bulkThreadIds,
  children,
}: HarborThreadContextMenuProps) {
  const { onOpenChange, requestRename, renameDialog } =
    useHostThreadMenu(thread);

  const bulkThreads =
    bulkThreadIds !== undefined && bulkThreadIds.length >= 2
      ? bulkThreadIds.map((id) => ({ id }))
      : undefined;

  return (
    <>
      <ThreadActionsContextMenu
        thread={{ id: thread.id }}
        inline={inline}
        dragging={dragging}
        disabled={disabled}
        experimental_bulkThreads={bulkThreads}
        requestRename={requestRename}
        onOpenChange={onOpenChange}
      >
        {children}
      </ThreadActionsContextMenu>
      {renameDialog}
    </>
  );
}

export interface HarborThreadActionsButtonProps {
  readonly thread: HarborThreadMenuSubject;
  readonly inline?: readonly PluginThreadActionsInlineItem[];
  readonly label?: string;
  readonly align?: "start" | "center" | "end";
  readonly side?: "top" | "right" | "bottom" | "left";
  readonly sideOffset?: number;
  readonly className?: string;
  readonly iconClassName?: string;
  readonly disabled?: boolean;
}

/**
 * Reusable host thread-actions `⋯` button backed by `experimental_ThreadActionsMenu`
 * with a sibling `RenameDialog` rendered outside `<ThreadActionsMenu>`.
 *
 * Intended ONLY for surfaces **outside** `<Menu>` (such as `WorkspaceCompactTabBar`
 * `[Thread ⋯]`). Never mount `<HarborThreadActionsButton>` inside `<Menu>` —
 * `AllConversationsMenu` uses `experimental_useThreadActions` Level 3 instead so
 * opening rename or sub-actions never unmounts a parent menu overlay.
 */
export function HarborThreadActionsButton({
  thread,
  inline,
  label,
  align = "end",
  side = "bottom",
  sideOffset,
  className,
  iconClassName,
  disabled = false,
}: HarborThreadActionsButtonProps) {
  const { title, onOpenChange, requestRename, renameDialog } =
    useHostThreadMenu(thread);
  const buttonLabel = label ?? `Actions for ${title}`;

  return (
    <>
      <ThreadActionsMenu
        thread={{ id: thread.id }}
        inline={inline}
        align={align}
        side={side}
        sideOffset={sideOffset}
        requestRename={requestRename}
        onOpenChange={onOpenChange}
        trigger={(triggerProps) => (
          <button
            type="button"
            {...triggerProps}
            aria-label={buttonLabel}
            title={buttonLabel}
            disabled={disabled || triggerProps.disabled}
            data-bb-icon-button=""
            onPointerDown={(event) => {
              triggerProps.onPointerDown?.(event);
              event.stopPropagation();
              overlayCoordinator.dismissHover();
            }}
            onClick={(event) => {
              triggerProps.onClick?.(event);
              event.stopPropagation();
            }}
            className={cn(
              "inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground active:bg-state-active focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-40 [@media(pointer:coarse)]:size-8",
              triggerProps.className,
              className,
            )}
          >
            <Icon
              name="MoreHorizontal"
              className={cn(
                "size-3.5 [@media(pointer:coarse)]:size-[18px]",
                iconClassName,
              )}
              aria-hidden
            />
          </button>
        )}
      />
      {renameDialog}
    </>
  );
}

/**
 * Context menu attached to every Harbor thread row (`ThreadCard`,
 * `ChildThreadRow`, `CompactThreadRow`), composing `HarborThreadContextMenu`
 * with only tree-row-local `harbor-toggle-children` inline items so globally
 * registered Harbor thread actions are never duplicated.
 */
export function ThreadRowMenu({
  thread,
  expanded = false,
  childCount = 0,
  canToggleChildren = false,
  onToggleChildren,
  dragging = false,
  bulkThreadIds,
  children,
}: {
  thread: PluginSidebarThread;
  expanded?: boolean;
  childCount?: number;
  canToggleChildren?: boolean;
  onToggleChildren?: () => void;
  onSettle?: () => void;
  onSnooze?: (snoozedUntil: number) => void;
  canPark?: boolean;
  onUnarchive?: () => void;
  dragging?: boolean;
  bulkThreadIds?: readonly string[];
  children: ReactNode;
}) {
  const inline = buildTreeRowLocalInlineActions({
    expanded,
    childCount,
    canToggleChildren,
    onToggleChildren,
    bulkThreadIds,
  });

  return (
    <HarborThreadContextMenu
      thread={thread}
      inline={inline}
      dragging={dragging}
      bulkThreadIds={bulkThreadIds}
    >
      {children}
    </HarborThreadContextMenu>
  );
}
