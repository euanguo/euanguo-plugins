import type {
  ExperimentalPanelTab,
  PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";

import type { HeaderWorkspaceTabsMode } from "./constants.ts";
import { familyStatus, type FamilyStatusPresentation } from "./family-status.ts";
import { sortByCreatedAtDescending } from "./inbox.ts";
import type { ThreadShelf } from "./lifecycle.ts";
import {
  BOTS_VIRTUAL_WORKSPACE_KEY,
  compareWorkspaceTabThreads,
  computeHiddenAttention,
  isVirtualWorkspaceKey,
  noWorkspaceVirtualKey,
  resolveLandingThreadId,
  resolveWorkspaceFamilies,
  shouldSurfaceThread,
  threadMatchesWorkspaceKey,
  virtualWorkspaceKeyOfThread,
  type HiddenAttentionSummary,
  type OrphanRootReason,
} from "./workspace-family-view.ts";
import type {
  PartialWorkspaceIndex,
  Workspace,
  WorkspaceIndex,
} from "./workspace-index.ts";
import {
  ownerProjectIdForThread,
  type WorkspaceOwnershipMap,
} from "./workspace-ownership.ts";
import { workspaceSortOrder } from "./workspace.ts";

const GIT_PLUGIN_ID = "bb--git";
const GIT_DIFF_TAB_ID = "diff";

/** More conversations than this and the dropdown earns a search field. */
export const WORKSPACE_TAB_SEARCH_THRESHOLD = 8;

export const WORKSPACE_TAB_STRIP_COLLAPSE_WIDTH = 520;
export const WORKSPACE_TAB_STRIP_EXPAND_WIDTH = 560;

/**
 * Hysteresis decision for collapsing the workspace tab strip into a dropdown
 * switcher when the center pane narrows and expanding it back once width
 * returns. Non-positive or non-finite widths preserve the current layout.
 */
/**
 * Single source of truth for whether Harbor's workspace header strip owns
 * family navigation for the active thread. When true, the composer-row
 * `FamilySegment` yields to avoid duplicating subthread chips on the same screen.
 */
export function isWorkspaceHeaderVisible({
  headerTabsMode,
  sidebarMode,
  hasWorkspace,
}: {
  readonly headerTabsMode: HeaderWorkspaceTabsMode;
  readonly sidebarMode: string;
  readonly hasWorkspace: boolean;
}): boolean {
  if (!hasWorkspace) return false;
  if (headerTabsMode === "off") return false;
  if (headerTabsMode === "auto" && sidebarMode !== "workspaces") return false;
  return true;
}

export function nextWorkspaceTabStripCompact(
  current: boolean,
  width: number,
): boolean {
  if (!Number.isFinite(width) || width <= 0) return current;
  return current
    ? width < WORKSPACE_TAB_STRIP_EXPAND_WIDTH
    : width < WORKSPACE_TAB_STRIP_COLLAPSE_WIDTH;
}

/**
 * The conversations the strip shows for one workspace.
 *
 * Every visible top-level thread in the workspace, oldest first, plus the
 * thread the pane is showing when it is a subagent or a hidden side chat. A
 * child runs where its parent does, so the family stays in the workspace it
 * was started in even though only the root is drawn on the strip.
 */
/**
 * What a lookup needs from the index: which workspace a thread runs in.
 *
 * Narrow on purpose, so the header's partial index can be passed without
 * claiming it carries the maps only the sidebar builds.
 */
export type WorkspaceOfThread = Pick<WorkspaceIndex, "workspaceOfThread">;

export {
  BOTS_VIRTUAL_WORKSPACE_KEY,
  isVirtualWorkspaceKey,
  noWorkspaceVirtualKey,
  virtualWorkspaceKeyOfThread,
};
export type { OrphanRootReason };

export interface WorkspaceTabsOptions {
  readonly ownership?: WorkspaceOwnershipMap;
  readonly parkedThreadIds?: ReadonlySet<string>;
  readonly shelfFor?: (thread: PluginSidebarThread) => ThreadShelf;
}

/** Guards against `lastReadAt === 0` sorting ahead of real creation timestamps. */
export function safeLastReadAt(
  thread: Pick<PluginSidebarThread, "lastReadAt" | "createdAt">,
): number {
  return thread.lastReadAt !== null && thread.lastReadAt > 0
    ? thread.lastReadAt
    : thread.createdAt;
}

function threadBelongsToWorkspace(
  thread: PluginSidebarThread,
  workspaceKey: string,
  index: WorkspaceOfThread,
  parkedThreadIds?: ReadonlySet<string>,
): boolean {
  return (
    (!thread.isArchived || parkedThreadIds?.has(thread.id) === true) &&
    threadMatchesWorkspaceKey(thread, workspaceKey, index)
  );
}

/**
 * The highest live ancestor in this workspace, or null when the thread itself
 * is gone from it. Hidden roots resolve normally: a child runs where its
 * family started even though only the root is drawn on the strip.
 */
export function resolveRootInWorkspace(
  threads: readonly PluginSidebarThread[],
  workspaceKey: string,
  threadId: string,
  index: WorkspaceOfThread,
  options?: WorkspaceTabsOptions,
): PluginSidebarThread | null {
  const byId = new Map(threads.map((thread) => [thread.id, thread]));
  const start = byId.get(threadId);
  const parked = options?.parkedThreadIds;
  const shelfFor = options?.shelfFor;
  if (
    start === undefined ||
    !threadBelongsToWorkspace(start, workspaceKey, index, parked)
  ) {
    return null;
  }
  let root = start;
  const seen = new Set<string>([start.id]);
  let parentId = start.parentThreadId;
  while (parentId !== null && !seen.has(parentId)) {
    const parent = byId.get(parentId);
    if (
      parent === undefined ||
      !threadBelongsToWorkspace(parent, workspaceKey, index, parked) ||
      ownerProjectIdForThread(parent, options?.ownership) !==
        ownerProjectIdForThread(start, options?.ownership) ||
      !shouldSurfaceThread(parent, threadId) ||
      (shelfFor !== undefined && shelfFor(parent) !== "active")
    ) {
      break;
    }
    root = parent;
    seen.add(parent.id);
    parentId = parent.parentThreadId;
  }
  return root;
}

/**
 * True only when the root AND every live descendant may be parked, preventing
 * settle/snooze/close actions from burying an active or waiting subthread.
 */
export function canParkWorkspaceTab(
  tab: WorkspaceTab,
  canPark: (thread: PluginSidebarThread) => boolean,
): boolean {
  return (
    canPark(tab.thread) &&
    tab.children.every((child) => canPark(child.thread))
  );
}

/** Returns non-pinned, non-active idle or stale conversation IDs eligible for batch settle. */
export function idleSettleableTabIds(
  tabs: readonly WorkspaceTab[],
  activeThreadId: string | null,
): string[] {
  return tabs
    .filter(
      (tab) =>
        !tab.thread.isPinned &&
        !tabContainsThread(tab, activeThreadId) &&
        (tab.status.kind === "inactive" || tab.status.kind === "stale"),
    )
    .map((tab) => tab.thread.id);
}

export function workspaceChats(
  threads: readonly PluginSidebarThread[],
  workspaceKey: string,
  currentThreadId: string,
  index: WorkspaceOfThread,
  options?: WorkspaceTabsOptions,
): PluginSidebarThread[] {
  return resolveWorkspaceFamilies({
    threads,
    workspaceKey,
    index,
    currentThreadId: currentThreadId.length > 0 ? currentThreadId : null,
    ...options,
  })
    .map((family) => family.root)
    .sort(
      (left, right) =>
        left.createdAt - right.createdAt || left.id.localeCompare(right.id),
    );
}

function buildChildrenByParent(
  threads: readonly PluginSidebarThread[],
): Map<string, PluginSidebarThread[]> {
  const byParent = new Map<string, PluginSidebarThread[]>();
  for (const thread of threads) {
    if (thread.isArchived || thread.parentThreadId === null) continue;
    const siblings = byParent.get(thread.parentThreadId) ?? [];
    siblings.push(thread);
    byParent.set(thread.parentThreadId, siblings);
  }
  return byParent;
}

function visitDescendants(
  byParent: ReadonlyMap<string, readonly PluginSidebarThread[]>,
  rootId: string,
  onThread: (thread: PluginSidebarThread, depth: number) => void,
): void {
  const seen = new Set<string>([rootId]);
  const visit = (parentId: string, depth: number) => {
    const siblings = sortByCreatedAtDescending(byParent.get(parentId) ?? []);
    for (const child of siblings) {
      if (seen.has(child.id)) continue;
      seen.add(child.id);
      onThread(child, depth);
      visit(child.id, depth + 1);
    }
  };
  visit(rootId, 1);
}

/**
 * Every live descendant of one root in depth-first tree order: a child comes
 * before its own children, and siblings stay newest first so recently spawned
 * subthreads remain visible at the front of the header sub-bar. A cycle in
 * bb's parent links cannot make the walk recurse forever.
 */
export function familyDescendants(
  threads: readonly PluginSidebarThread[],
  rootId: string,
): PluginSidebarThread[] {
  const descendants: PluginSidebarThread[] = [];
  visitDescendants(buildChildrenByParent(threads), rootId, (thread) => {
    descendants.push(thread);
  });
  return descendants;
}

/** One live child in a root tab's family tree. */
export interface WorkspaceTabChild {
  readonly thread: PluginSidebarThread;
  readonly status: FamilyStatusPresentation;
  readonly depth: number;
}

/** One tab: its conversation, its own state, and the family hidden behind it. */
export interface WorkspaceTab {
  readonly thread: PluginSidebarThread;
  /** The root and all descendants, as one state. */
  readonly status: FamilyStatusPresentation;
  /** The root alone. */
  readonly selfStatus: FamilyStatusPresentation;
  /** The descendants alone; null when there are none. */
  readonly childrenStatus: FamilyStatusPresentation | null;
  readonly children: readonly WorkspaceTabChild[];
  readonly childCount: number;
  /** True when promoted because its parent is outside this workspace's live set. */
  readonly isOrphanFallback?: boolean;
  /** Why this tab was promoted as a root when `parentThreadId !== null`. */
  readonly orphanReason?: OrphanRootReason | null;
  /** External/archived/parked parent thread reference for Back-to-parent navigation. */
  readonly externalParent?: PluginSidebarThread | null;
}

/**
 * Where the active thread sits relative to the root tab it runs under. A
 * workspace is a tree; keeping this as a union means a renderer cannot ask a
 * child context for a root tab's members or invent a parent for an orphan.
 */
export type ActiveFamilyContext =
  | { readonly kind: "none" }
  | {
      readonly kind: "attached";
      readonly rootTab: WorkspaceTab;
      readonly activeThread: PluginSidebarThread;
      readonly isChild: boolean;
      readonly parentThread: PluginSidebarThread | null;
      readonly members: readonly PluginSidebarThread[];
      readonly orphanReason?: OrphanRootReason | null;
      readonly externalParent?: PluginSidebarThread | null;
    }
  | {
      readonly kind: "orphan-child";
      readonly fallbackTab: WorkspaceTab;
      readonly externalParent: PluginSidebarThread | null;
      readonly reason: OrphanRootReason;
    };

export interface WorkspaceTabFamilyMatch {
  readonly tab: WorkspaceTab;
  readonly matchedSelf: boolean;
  readonly visibleChildren: readonly WorkspaceTabChild[];
  readonly forceExpand: boolean;
}

function tabContainsThread(
  tab: WorkspaceTab,
  threadId: string | null,
): boolean {
  if (threadId === null) return false;
  return (
    tab.thread.id === threadId ||
    (tab.children ?? []).some((child) => child.thread.id === threadId)
  );
}

export function workspaceTabs(
  threads: readonly PluginSidebarThread[],
  workspaceKey: string,
  currentThreadId: string,
  index: WorkspaceOfThread,
  now: number,
  options?: WorkspaceTabsOptions,
): WorkspaceTab[] {
  const families = resolveWorkspaceFamilies({
    threads,
    workspaceKey,
    index,
    currentThreadId: currentThreadId.length > 0 ? currentThreadId : null,
    ...options,
  });

  const depthById = new Map<string, number>();
  const buildChildren = (
    rootId: string,
    descendants: readonly PluginSidebarThread[],
  ): WorkspaceTabChild[] => {
    depthById.clear();
    depthById.set(rootId, 0);
    return descendants.map((descendant) => {
      const parentDepth =
        descendant.parentThreadId === null
          ? 0
          : (depthById.get(descendant.parentThreadId) ?? 0);
      const depth = parentDepth + 1;
      depthById.set(descendant.id, depth);
      return {
        thread: descendant,
        status: familyStatus([descendant], now),
        depth,
      };
    });
  };

  return families
    .map(({ root, descendants, orphanReason, externalParent }): WorkspaceTab => {
      const children = buildChildren(root.id, descendants);
      return {
        thread: root,
        status: familyStatus([root, ...descendants], now),
        selfStatus: familyStatus([root], now),
        childrenStatus:
          children.length === 0
            ? null
            : familyStatus(
                children.map((child) => child.thread),
                now,
              ),
        children,
        childCount: children.length,
        isOrphanFallback: orphanReason !== null,
        orphanReason,
        externalParent,
      };
    })
    .sort((left, right) => compareWorkspaceTabThreads(left.thread, right.thread));
}

export function resolveActiveFamily(
  tabs: readonly WorkspaceTab[],
  threads: readonly PluginSidebarThread[],
  activeThreadId: string | null,
): ActiveFamilyContext {
  if (activeThreadId === null || activeThreadId.length === 0) {
    return { kind: "none" };
  }
  const tab = tabs.find((entry) => tabContainsThread(entry, activeThreadId));
  if (tab === undefined) return { kind: "none" };
  const byId = new Map(threads.map((thread) => [thread.id, thread]));

  const orphanParentId = tab.thread.parentThreadId;
  const resolvedExternalParent =
    tab.externalParent !== undefined
      ? tab.externalParent
      : orphanParentId === null
        ? null
        : (byId.get(orphanParentId) ?? null);
  const resolvedReason: OrphanRootReason | null =
    tab.orphanReason !== undefined
      ? tab.orphanReason
      : tab.isOrphanFallback === true
        ? resolvedExternalParent === null
          ? "missing"
          : resolvedExternalParent.isArchived
            ? "archived"
            : "cross-workspace"
        : null;

  if (tab.isOrphanFallback === true && tab.childCount === 0) {
    return {
      kind: "orphan-child",
      fallbackTab: tab,
      externalParent: resolvedExternalParent,
      reason: resolvedReason ?? "missing",
    };
  }

  const members = [tab.thread, ...tab.children.map((child) => child.thread)];
  const activeThread = members.find((thread) => thread.id === activeThreadId);
  if (activeThread === undefined) return { kind: "none" };
  const isChild = activeThread.id !== tab.thread.id;
  const parentId = activeThread.parentThreadId;
  return {
    kind: "attached",
    rootTab: tab,
    activeThread,
    isChild,
    parentThread:
      isChild && parentId !== null
        ? (members.find((thread) => thread.id === parentId) ?? null)
        : null,
    members,
    orphanReason: resolvedReason,
    externalParent: resolvedReason === null ? null : resolvedExternalParent,
  };
}

/**
 * Shared landing thread priority across header, breadcrumb, and NewChat close:
 * failed lead -> needs-you lead -> valid lastActiveId -> working lead -> tabs[0].
 */
export function resolveWorkspaceLandingThread(
  tabs: readonly WorkspaceTab[],
  lastActiveId: string | null,
): string | null {
  return resolveLandingThreadId({
    families: tabs.map((tab) => ({
      root: tab.thread,
      children: tab.children.map((child) => child.thread),
    })),
    lastActiveThreadId: lastActiveId,
  });
}

export { computeHiddenAttention, type HiddenAttentionSummary };

export function shouldShowWorkspaceSearch(count: number): boolean {
  return count > WORKSPACE_TAB_SEARCH_THRESHOLD;
}

/** Every live thread behind a set of root tabs, children included. */
export function countWorkspaceThreads(tabs: readonly WorkspaceTab[]): number {
  return tabs.reduce((sum, tab) => sum + 1 + tab.childCount, 0);
}

export interface FamilyStatusCounts {
  readonly failed: number;
  readonly needsYou: number;
  readonly working: number;
  readonly unread: number;
}

/** A concise, high-signal account of a family's descendants. */
export function summarizeFamilyChildren(
  children: readonly WorkspaceTabChild[],
): FamilyStatusCounts {
  const counts = {
    failed: 0,
    needsYou: 0,
    working: 0,
    unread: 0,
  };
  for (const child of children) {
    switch (child.status.kind) {
      case "failed":
        counts.failed += 1;
        break;
      case "needs-you":
        counts.needsYou += 1;
        break;
      case "working":
        counts.working += 1;
        break;
      case "unread":
        counts.unread += 1;
        break;
      case "inactive":
      case "stale":
        break;
    }
  }
  return counts;
}

/**
 * Title match inside one family, keeping each match's ancestor chain.
 *
 * Descendants follow their ancestors in depth-first order, so one reverse
 * pass is enough to propagate a match up its own `parentThreadId` chain
 * without pulling in a sibling's subtree.
 */
export function filterFamilyChildren(
  children: readonly WorkspaceTabChild[],
  query: string,
): readonly WorkspaceTabChild[] {
  const normalized = query.trim().toLowerCase();
  if (normalized.length === 0) return children;
  const matchingIds = new Set(
    children
      .filter((child) =>
        child.thread.displayTitle.toLowerCase().includes(normalized),
      )
      .map((child) => child.thread.id),
  );
  for (let index = children.length - 1; index >= 0; index -= 1) {
    const child = children[index];
    if (child === undefined || !matchingIds.has(child.thread.id)) continue;
    if (child.thread.parentThreadId !== null) {
      matchingIds.add(child.thread.parentThreadId);
    }
  }
  return children.filter((child) => matchingIds.has(child.thread.id));
}

/** Substring match on the visible title, preserving the strip's own order. */
export function filterWorkspaceTabs(
  tabs: readonly WorkspaceTab[],
  query: string,
): WorkspaceTab[] {
  const normalized = query.trim().toLowerCase();
  if (normalized.length === 0) return [...tabs];
  return tabs.filter((tab) =>
    tab.thread.displayTitle.toLowerCase().includes(normalized),
  );
}

/**
 * Family-aware search: a root match keeps its tree, while a child or
 * grandchild match keeps the ancestors needed to show where it lives.
 */
export function filterWorkspaceTabFamilies(
  tabs: readonly WorkspaceTab[],
  query: string,
): WorkspaceTabFamilyMatch[] {
  const normalized = query.trim().toLowerCase();
  return tabs.flatMap<WorkspaceTabFamilyMatch>((tab) => {
    const matchedSelf =
      normalized.length === 0 ||
      tab.thread.displayTitle.toLowerCase().includes(normalized);
    const children = tab.children;
    if (normalized.length === 0) {
      return [
        {
          tab,
          matchedSelf,
          visibleChildren: children,
          forceExpand: false,
        },
      ];
    }
    const matchingIds = new Set(
      children
        .filter((child) =>
          child.thread.displayTitle.toLowerCase().includes(normalized),
        )
        .map((child) => child.thread.id),
    );
    // Depth-first order puts descendants after their ancestors, so one reverse
    // pass propagates each match strictly up its own parentThreadId chain.
    for (let index = children.length - 1; index >= 0; index -= 1) {
      const child = children[index];
      if (child === undefined || !matchingIds.has(child.thread.id)) continue;
      if (child.thread.parentThreadId !== null) {
        matchingIds.add(child.thread.parentThreadId);
      }
    }
    const visibleChildren =
      matchedSelf && matchingIds.size === 0
        ? children
        : children.filter((child) => matchingIds.has(child.thread.id));
    if (!matchedSelf && visibleChildren.length === 0) return [];
    return [
      {
        tab,
        matchedSelf,
        visibleChildren,
        forceExpand:
          visibleChildren.length > 0 &&
          (!matchedSelf || matchingIds.size > 0),
      },
    ];
  });
}

/** Cycles through the live members of one family, wrapping at both ends. */
export function nextFamilyMember(
  members: readonly PluginSidebarThread[],
  currentThreadId: string,
  direction: "prev" | "next",
): PluginSidebarThread | null {
  if (members.length === 0) return null;
  const current = members.findIndex((thread) => thread.id === currentThreadId);
  if (current === -1) return null;
  const offset = direction === "prev" ? -1 : 1;
  const next = (current + offset + members.length) % members.length;
  return members[next] ?? null;
}

export function tabAfterClose(
  chats: readonly PluginSidebarThread[],
  closingId: string,
): PluginSidebarThread | null {
  const index = chats.findIndex((chat) => chat.id === closingId);
  if (index === -1) return null;
  return chats[index + 1] ?? chats[index - 1] ?? null;
}

export function findDiffTabKey(
  tabs: readonly ExperimentalPanelTab[],
): string | null {
  return (
    tabs.find(
      (tab) =>
        tab.detail.kind === "plugin" &&
        tab.detail.pluginId === GIT_PLUGIN_ID &&
        tab.detail.tab.id === GIT_DIFF_TAB_ID,
    )?.key ?? null
  );
}

/**
 * The workspaces the breadcrumb's switcher offers.
 *
 * Inside a feature the other members and the root are the ones worth reaching:
 * they are the repositories of the same piece of work. Everywhere else it is
 * the project's other workspaces. The current row is never in the list, and
 * the order is stable so the menu does not reshuffle between opens.
 */
export function siblingWorkspaces(
  workspace: Workspace,
  index: PartialWorkspaceIndex,
): Workspace[] {
  // A partial index may not carry the grouping maps; an empty answer means the
  // switcher offers nothing rather than inventing neighbours.
  const candidates =
    workspace.featureId === null
      ? (index.byProject?.get(workspace.projectId) ?? [])
      : (index.byFeature?.get(workspace.featureId) ?? []);
  const others = candidates.filter((candidate) => candidate.key !== workspace.key);
  if (workspace.featureId === null) {
    return [...others].sort(
      (left, right) =>
        workspaceSortOrder(left.kind) - workspaceSortOrder(right.kind) ||
        left.label.localeCompare(right.label) ||
        left.key.localeCompare(right.key),
    );
  }
  return [...others].sort(
    (left, right) =>
      Number(left.parentKey !== null) - Number(right.parentKey !== null) ||
      left.label.localeCompare(right.label) ||
      left.key.localeCompare(right.key),
  );
}

/** The name of the feature a workspace belongs to, or null outside one. */
export function featureTitle(
  workspace: Workspace,
  index: PartialWorkspaceIndex,
): string | null {
  if (workspace.featureId === null) return null;
  return index.featureNames?.get(workspace.featureId) ?? null;
}

export type WorkspaceSwitchTarget =
  | { readonly kind: "thread"; readonly threadId: string }
  | { readonly kind: "new-chat"; readonly environmentId: string }
  | { readonly kind: "none" };

/**
 * What clicking a workspace opens.
 *
 * The conversation last read there first, then its oldest visible conversation,
 * then a new conversation bound to the workspace. The last step is why a
 * workspace with no history is still reachable from the switcher.
 */
export function workspaceSwitchTarget(
  workspace: Workspace,
  threads: readonly PluginSidebarThread[],
  index: WorkspaceOfThread,
  lastActive: string | null,
  options?: WorkspaceTabsOptions & { readonly now?: number },
): WorkspaceSwitchTarget {
  const tabs = workspaceTabs(
    threads,
    workspace.key,
    "",
    index,
    options?.now ?? Date.now(),
    options,
  );
  const targetId = resolveWorkspaceLandingThread(tabs, lastActive);
  if (targetId !== null) {
    return { kind: "thread", threadId: targetId };
  }
  const environmentId =
    workspace.canonicalEnvironmentId ?? workspace.environmentId;
  return environmentId === null
    ? { kind: "none" }
    : { kind: "new-chat", environmentId };
}

/**
 * Where closing the Untitled tab goes: unified with the workspace landing
 * priority (`failed -> needs-you -> valid lastActive -> working -> tabs[0]`).
 * Null when the workspace has no conversation to return to.
 */
export function untitledCloseTarget(
  workspace: Workspace,
  threads: readonly PluginSidebarThread[],
  index: WorkspaceOfThread,
  lastActive: string | null,
  options?: WorkspaceTabsOptions & { readonly now?: number },
): string | null {
  const tabs = workspaceTabs(
    threads,
    workspace.key,
    "",
    index,
    options?.now ?? Date.now(),
    options,
  );
  return resolveWorkspaceLandingThread(tabs, lastActive);
}

/**
 * The conversations a bulk close takes: every unpinned tab on one side of the
 * anchor, or every unpinned tab except it.
 *
 * Pinned tabs are never in the answer. A pin is the promise that the tab stays
 * put, and "close the others" must not quietly break it; the pin has to come
 * off first, which is a decision of its own.
 */
export function tabsToClose(
  chats: readonly PluginSidebarThread[],
  anchorId: string,
  direction: "others" | "left" | "right",
  parkableIds?: ReadonlySet<string>,
): PluginSidebarThread[] {
  const index = chats.findIndex((chat) => chat.id === anchorId);
  if (index === -1) return [];
  return chats.filter((chat, position) => {
    if (chat.isPinned) return false;
    if (parkableIds !== undefined && !parkableIds.has(chat.id)) return false;
    if (direction === "others") return position !== index;
    if (direction === "left") return position < index;
    return position > index;
  });
}

/**
 * Where the pane goes when several conversations leave at once.
 *
 * The first tab to the right of the active one that survives, else the first to
 * the left, else null when the open conversation is not among the closed ones
 * and the pane can stay where it is.
 */
export function tabAfterBulkClose(
  chats: readonly PluginSidebarThread[],
  closingIds: ReadonlySet<string>,
  activeThreadId: string,
): PluginSidebarThread | null {
  const index = chats.findIndex((chat) => chat.id === activeThreadId);
  if (index === -1 || !closingIds.has(activeThreadId)) return null;
  return (
    chats.slice(index + 1).find((chat) => !closingIds.has(chat.id)) ??
    chats
      .slice(0, index)
      .reverse()
      .find((chat) => !closingIds.has(chat.id)) ??
    null
  );
}

const PENDING_SETTLE_TTL_MS = 5_000;

interface PendingSettle {
  readonly threadId: string;
  readonly nextThreadId: string;
  readonly expiresAt: number;
}

/**
 * A settle that waits for the pane it navigates to.
 *
 * Closing the active tab settles it, and a settle archives its thread, which
 * removes it from the strip. Doing that before the neighbour is open would
 * leave the pane pointing at a conversation that no longer exists. So the
 * close records the pair, navigation happens, and the next pane's strip takes
 * the record and settles from there.
 *
 * A module slot rather than component state on purpose: the record has to
 * outlive the unmount that navigation causes. It is a five-second handoff, not
 * a store, and a record whose window closed is simply dropped.
 */
let pendingSettle: PendingSettle | null = null;

export function deferSettleUntilOpen(
  threadId: string,
  nextThreadId: string,
  now: number = Date.now(),
): void {
  pendingSettle = {
    threadId,
    nextThreadId,
    expiresAt: now + PENDING_SETTLE_TTL_MS,
  };
}

export function takePendingSettle(
  threadId: string,
  activeThreadId: string,
  now: number = Date.now(),
): boolean {
  if (pendingSettle === null) return false;
  if (pendingSettle.expiresAt < now) {
    pendingSettle = null;
    return false;
  }
  if (
    pendingSettle.threadId !== threadId ||
    pendingSettle.nextThreadId !== activeThreadId
  ) {
    return false;
  }
  pendingSettle = null;
  return true;
}

/** The icon a switcher row uses for the kind of workspace it is. */
export function workspaceKindIcon(kind: Workspace["kind"]): string {
  if (kind === "git-worktree") return "GitBranch";
  if (kind === "project-checkout") return "FolderGit";
  return "Folder";
}
