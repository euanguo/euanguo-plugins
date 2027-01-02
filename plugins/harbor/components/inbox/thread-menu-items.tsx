import { useEffect, useId, useState, type ReactNode } from "react";
import {
  experimental_THREAD_ACTION_GROUPS,
  experimental_ThreadActionsContextMenu as ThreadActionsContextMenu,
  type PluginSidebarThread,
  type PluginThreadActionsInlineItem,
} from "@get-bb/plugin-sdk/app";
import { RenameDialog } from "@/components/inbox/rename-dialog";
import { useOptionalTreeActions } from "@/components/inbox/tree-row-handlers-context";
import type { TreeActions } from "@/components/inbox/tree-row-types";
import { useThreadActions } from "@/hooks/use-thread-actions";
import { threadDisplayTitle } from "@/lib/domain/inbox";
import { resolveSnoozePresets } from "@/lib/domain/lifecycle";
import { copyWithAnnouncement } from "@/lib/ui/clipboard";
import { overlayCoordinator } from "@/lib/ui/overlay-coordinator";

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
      | "captain"
      | "onLinkThreadToFeature"
      | "onOpenFeatureHub"
      | "threadFeatureLink"
    >
  > | null;
  readonly copyThreadId?: (threadId: string) => void;
  readonly resolveTomorrowSnooze?: () => number | null;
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
 * Harbor-specific thread menu actions layered onto the host's
 * `experimental_ThreadActionsContextMenu` via `inline`.
 *
 * Host built-ins (Open, Open in split, Copy thread link, Mark read/unread, Pin,
 * Rename, Archive, Delete) and third-party `threadActions` registrations are
 * owned and rendered by the host menu itself. In multi-row bulk menus (`>= 2`
 * selected threads), single-thread inline actions are omitted so users only see
 * bulk-safe actions.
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
    const captain = treeActions?.captain;
    if (!captain?.enabled) return [];
    const selectedSet = new Set(bulkThreadIds);
    const crewCandidates = [...selectedSet].filter(
      (id) => captain.captainOfThread(id) === undefined,
    );
    if (crewCandidates.length === 0) return [];
    const targets = captain.activeCaptains.filter((c) => !selectedSet.has(c.threadId));
    const bulkInline: PluginThreadActionsInlineItem[] = [];
    for (const target of targets) {
      const eligibleIds = crewCandidates.filter(
        (id) => captain.memberOfThread(id)?.captainThreadId !== target.threadId,
      );
      if (eligibleIds.length === 0) continue;
      bulkInline.push({
        key: `harbor-captain-handoff-bulk-${target.threadId}`,
        group: experimental_THREAD_ACTION_GROUPS.organize,
        action: {
          label: `Hand off ${eligibleIds.length} thread${eligibleIds.length === 1 ? "" : "s"} to ${target.title}`,
          icon: "Compass",
          run: () => captain.onAdoptToCaptain(target.threadId, eligibleIds),
        },
      });
    }
    return bulkInline;
  }

  const inline: PluginThreadActionsInlineItem[] = [];

  if (canToggleChildren) {
    inline.push({
      key: "harbor-toggle-children",
      group: experimental_THREAD_ACTION_GROUPS.open,
      action: {
        label: `${expanded ? "Hide" : "Show"} ${childCount} child${childCount === 1 ? "" : "ren"}`,
        icon: "ChevronDown",
        run: () => onToggleChildren?.(),
      },
    });
  }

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

  if (!thread.isArchived && treeActions?.captain?.enabled === true) {
    const captain = treeActions.captain;
    const captainInfo = captain.captainOfThread(thread.id);
    const memberInfo = captain.memberOfThread(thread.id);
    if (captainInfo !== undefined) {
      inline.push({
        key: "harbor-captain-demote",
        group: experimental_THREAD_ACTION_GROUPS.organize,
        action: {
          label: "Demote Captain",
          icon: "Compass",
          run: () => captain.onDemoteCaptain(thread.id),
        },
      });
    } else {
      if (!thread.parentThreadId && memberInfo === undefined) {
        const featureLink = treeActions.threadFeatureLink?.(thread as PluginSidebarThread) ?? null;
        const featureHasCaptain =
          featureLink !== null &&
          captain.activeCaptains.some(
            (target) => target.scopeKind === "feature" && target.featureId === featureLink.id,
          );
        if (featureLink !== null && !featureHasCaptain) {
          inline.push(
            {
              key: "harbor-captain-promote-feature",
              group: experimental_THREAD_ACTION_GROUPS.organize,
              action: {
                label: "Promote to Feature Captain",
                icon: "Compass",
                run: () =>
                  captain.onPromoteCaptain({
                    threadId: thread.id,
                    scopeKind: "feature",
                    featureId: featureLink.id,
                  }),
              },
            },
            {
              key: "harbor-captain-promote-standalone",
              group: experimental_THREAD_ACTION_GROUPS.organize,
              action: {
                label: "Promote to Standalone Captain",
                icon: "Compass",
                run: () =>
                  captain.onPromoteCaptain({
                    threadId: thread.id,
                    scopeKind: "standalone",
                  }),
              },
            },
          );
        } else {
          inline.push({
            key: "harbor-captain-promote",
            group: experimental_THREAD_ACTION_GROUPS.organize,
            action: {
              label: "Promote to Captain",
              icon: "Compass",
              run: () =>
                captain.onPromoteCaptain({
                  threadId: thread.id,
                  scopeKind: "standalone",
                }),
            },
          });
        }
      }

      if (memberInfo !== undefined) {
        inline.push({
          key: "harbor-captain-release",
          group: experimental_THREAD_ACTION_GROUPS.organize,
          action: {
            label: `Release from ${memberInfo.captainTitle}`,
            icon: "CircleX",
            run: () => captain.onReleaseFromCaptain(memberInfo.captainThreadId, thread.id),
          },
        });
      }

      const handoffTargets = captain.activeCaptains.filter(
        (target) =>
          target.threadId !== thread.id &&
          target.threadId !== memberInfo?.captainThreadId,
      );
      if (handoffTargets.length === 1) {
        const target = handoffTargets[0];
        if (target !== undefined) {
          inline.push({
            key: "harbor-captain-handoff",
            group: experimental_THREAD_ACTION_GROUPS.organize,
            action: {
              label: `Hand off to ${target.title}`,
              icon: "Compass",
              run: () => captain.onAdoptToCaptain(target.threadId, [thread.id]),
            },
          });
        }
      } else if (handoffTargets.length > 1) {
        inline.push({
          key: "harbor-captain-handoff",
          group: experimental_THREAD_ACTION_GROUPS.organize,
          action: {
            label: "Hand off to Captain",
            icon: "Compass",
            choices: {
              heading: "Hand off to Captain",
              items: handoffTargets.map((target) => ({
                id: target.threadId,
                label: target.title,
                icon: "Compass",
              })),
            },
            run: ({ value }) => {
              if (value !== undefined && value.length > 0) {
                captain.onAdoptToCaptain(value, [thread.id]);
              }
            },
          },
        });
      }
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

/**
 * Context menu attached to every Harbor thread row (`ThreadCard`,
 * `ChildThreadRow`, `CompactThreadRow`), delegating built-in and plugin-registered
 * actions to the host's `experimental_ThreadActionsContextMenu` while
 * appending Harbor's Feature Hub, lifecycle parking, child toggle, and ID copy
 * items inline.
 */
export function ThreadRowMenu({
  thread,
  expanded = false,
  childCount = 0,
  canToggleChildren = false,
  onToggleChildren,
  onSettle,
  onSnooze,
  canPark = false,
  onUnarchive,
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
  const menuId = useId();
  const actions = useThreadActions();
  const treeActions = useOptionalTreeActions();
  const [renaming, setRenaming] = useState(false);

  useEffect(() => () => overlayCoordinator.closeMenu(menuId), [menuId]);

  const inline = buildHarborInlineThreadActions({
    thread,
    expanded,
    childCount,
    canToggleChildren,
    onToggleChildren,
    onSettle,
    onSnooze,
    canPark,
    onUnarchive,
    bulkThreadIds,
    treeActions,
  });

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
        experimental_bulkThreads={bulkThreads}
        requestRename={() => setRenaming(true)}
        onOpenChange={(next) =>
          next ? overlayCoordinator.openMenu(menuId) : overlayCoordinator.closeMenu(menuId)
        }
      >
        {children}
      </ThreadActionsContextMenu>
      {renaming ? (
        <RenameDialog
          open
          title="Rename thread"
          fieldLabel="Thread title"
          currentName={threadDisplayTitle(thread)}
          maxLength={200}
          errorFallback="Could not rename the thread."
          onClose={() => setRenaming(false)}
          onSubmit={(next) => actions.rename(thread.id, next)}
        />
      ) : null}
    </>
  );
}
