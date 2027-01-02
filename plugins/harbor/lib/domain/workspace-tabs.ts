import type {
  ExperimentalPanelTab,
  PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";

import type { HeaderWorkspaceTabsMode } from "./constants.ts";
import { familyStatus } from "./family-status.ts";
import { sortByCreatedAtDescending } from "./inbox.ts";
import type { ThreadShelf } from "./lifecycle.ts";
import {
  canParkWorkspaceTab,
  canPinWorkspaceTab,
  canSettleWorkspaceTab,
  canSnoozeWorkspaceTab,
  countWorkspaceThreads,
  explainWorkspaceTabParkBlocker,
  filterExternalFamilyChildren,
  filterFamilyChildren,
  filterWorkspaceTabFamilies,
  filterWorkspaceTabs,
  idleSettleableTabIds,
  nextFamilyMember,
  orphanReasonLabel,
  resolveActiveFamily,
  resolveHeaderBackTarget,
  summarizeAllTabChildren,
  summarizeFamilyChildren,
  tabAfterBulkClose,
  tabAfterClose,
  tabsToClose,
  totalTabChildCount,
  type ActiveFamilyContext,
  type FamilyStatusCounts,
  type HeaderBackCaptainMember,
  type HeaderBackTarget,
  type WorkspaceTab,
  type WorkspaceTabChild,
  type WorkspaceTabExternalChild,
  type WorkspaceTabFamilyMatch,
  type WorkspaceTabParkBlocker,
} from "./workspace-family-nav.ts";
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
  type ExternalDescendantScopeKind,
  type HiddenAttentionSummary,
  type OrphanRootReason,
  type ResolvedExternalDescendant,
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

/**
 * Hysteresis decision for collapsing the workspace tab strip into a dropdown
 * switcher when the center pane narrows and expanding it back once width
 * returns. Non-positive or non-finite widths preserve the current layout.
 */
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
 * What a lookup needs from the index: which workspace a thread runs in.
 *
 * Narrow on purpose, so the header's partial index can be passed without
 * claiming it carries the maps only the sidebar builds.
 */
export type WorkspaceOfThread = Pick<WorkspaceIndex, "workspaceOfThread">;

export {
  BOTS_VIRTUAL_WORKSPACE_KEY,
  canParkWorkspaceTab,
  canPinWorkspaceTab,
  canSettleWorkspaceTab,
  canSnoozeWorkspaceTab,
  countWorkspaceThreads,
  explainWorkspaceTabParkBlocker,
  filterExternalFamilyChildren,
  filterFamilyChildren,
  filterWorkspaceTabFamilies,
  filterWorkspaceTabs,
  idleSettleableTabIds,
  isVirtualWorkspaceKey,
  nextFamilyMember,
  noWorkspaceVirtualKey,
  orphanReasonLabel,
  resolveActiveFamily,
  resolveHeaderBackTarget,
  summarizeAllTabChildren,
  summarizeFamilyChildren,
  tabAfterBulkClose,
  tabAfterClose,
  tabsToClose,
  totalTabChildCount,
  virtualWorkspaceKeyOfThread,
};
export type {
  ActiveFamilyContext,
  ExternalDescendantScopeKind,
  FamilyStatusCounts,
  HeaderBackCaptainMember,
  HeaderBackTarget,
  OrphanRootReason,
  ResolvedExternalDescendant,
  WorkspaceTab,
  WorkspaceTabChild,
  WorkspaceTabExternalChild,
  WorkspaceTabFamilyMatch,
  WorkspaceTabParkBlocker,
};

export interface WorkspaceTabsOptions {
  readonly ownership?: WorkspaceOwnershipMap;
  readonly parkedThreadIds?: ReadonlySet<string>;
  readonly shelfFor?: (thread: PluginSidebarThread) => ThreadShelf;
  readonly projectNames?: ReadonlyMap<string, string>;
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

  const allById = new Map(threads.map((thread) => [thread.id, thread]));
  const depthById = new Map<string, number>();
  const buildChildren = (
    rootId: string,
    descendants: readonly PluginSidebarThread[],
  ): WorkspaceTabChild[] => {
    depthById.clear();
    depthById.set(rootId, 0);
    return descendants.map((descendant) => {
      const parentId = descendant.parentThreadId;
      const parentDepth =
        parentId === null ? 0 : (depthById.get(parentId) ?? 0);
      const depth = parentDepth + 1;
      depthById.set(descendant.id, depth);
      return {
        thread: descendant,
        status: familyStatus([descendant], now),
        depth,
        immediateParentId: parentId,
        immediateParentTitle:
          parentId === null ? null : (allById.get(parentId)?.displayTitle ?? null),
      };
    });
  };

  const computeDepthFromRoot = (
    rootId: string,
    thread: PluginSidebarThread,
  ): number => {
    let depth = 0;
    const seen = new Set<string>([thread.id]);
    let parentId = thread.parentThreadId;
    while (parentId !== null && !seen.has(parentId)) {
      depth += 1;
      if (parentId === rootId) return depth;
      seen.add(parentId);
      parentId = allById.get(parentId)?.parentThreadId ?? null;
    }
    return Math.max(1, depth);
  };

  return families
    .map(
      ({
        root,
        descendants,
        orphanReason,
        externalParent,
        externalDescendants,
        promotedLocalDescendants,
        promotedExternalDescendants = [],
      }): WorkspaceTab => {
        const children = buildChildren(root.id, descendants);
        const promotedChildren: WorkspaceTabChild[] =
          promotedLocalDescendants.map((descendant) => {
            const parentId = descendant.parentThreadId;
            return {
              thread: descendant,
              status: familyStatus([descendant], now),
              depth: computeDepthFromRoot(root.id, descendant),
              immediateParentId: parentId,
              immediateParentTitle:
                parentId === null
                  ? null
                  : (allById.get(parentId)?.displayTitle ?? null),
            };
          });
        const externalChildren: WorkspaceTabExternalChild[] =
          externalDescendants.map((entry) => ({
            ...entry,
            status: familyStatus([entry.thread], now),
          }));
        const childrenStatus =
          children.length === 0 ? null : familyStatus(descendants, now);
        const externalChildrenStatus =
          externalChildren.length === 0
            ? null
            : familyStatus(
                externalChildren.map((child) => child.thread),
                now,
              );
        const allChildrenStatus =
          children.length === 0
            ? externalChildrenStatus
            : externalChildren.length === 0
              ? childrenStatus
              : familyStatus(
                  [
                    ...descendants,
                    ...externalChildren.map((child) => child.thread),
                  ],
                  now,
                );
        return {
          thread: root,
          status: familyStatus([root, ...descendants], now),
          selfStatus: familyStatus([root], now),
          childrenStatus,
          children,
          childCount: children.length,
          isOrphanFallback: orphanReason !== null,
          orphanReason,
          externalParent,
          externalChildren,
          externalChildCount: externalChildren.length,
          totalChildCount: children.length + externalChildren.length,
          externalChildrenStatus,
          allChildrenStatus,
          promotedLocalDescendants: promotedChildren,
          promotedExternalDescendants,
        };
      },
    )
    .sort((left, right) => compareWorkspaceTabThreads(left.thread, right.thread));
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
