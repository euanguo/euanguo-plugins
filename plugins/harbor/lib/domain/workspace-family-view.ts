/**
 * Single source of truth for which threads surface in a workspace and how they
 * group into visible root families across both Harbor's sidebar and header tabs.
 *
 * Pure domain module: zero React, zero `node:*`, zero `zod`.
 */

import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";

import { isBotThread } from "./bots.ts";
import type { ThreadShelf } from "./lifecycle.ts";
import {
  rollupCounts,
  rollupSignalCount,
  rollupThreads,
  threadHasAttentionSignal,
  type StatusRollup,
} from "./rollup.ts";
import type { Workspace, WorkspaceIndex } from "./workspace-index.ts";
import {
  ownerProjectIdForThread,
  type WorkspaceOwnershipMap,
} from "./workspace-ownership.ts";

export const BOTS_VIRTUAL_WORKSPACE_KEY = "__bots__";
const NO_WORKSPACE_PROJECT_PREFIX = "__no_workspace__:";

export function noWorkspaceVirtualKey(projectId: string): string {
  return `${NO_WORKSPACE_PROJECT_PREFIX}${projectId}`;
}

export function isVirtualWorkspaceKey(workspaceKey: string): boolean {
  return (
    workspaceKey === BOTS_VIRTUAL_WORKSPACE_KEY ||
    workspaceKey.startsWith(NO_WORKSPACE_PROJECT_PREFIX)
  );
}

/**
 * Virtual workspace scope for an environmentless thread (such as a server-placed
 * `bb--bots` thread) so header tabs can group and navigate sibling conversations
 * even when no physical workspace environment exists.
 */
export function virtualWorkspaceKeyOfThread(
  thread: Pick<PluginSidebarThread, "providerId" | "projectId">,
): string {
  return isBotThread(thread)
    ? BOTS_VIRTUAL_WORKSPACE_KEY
    : noWorkspaceVirtualKey(thread.projectId);
}

export function threadMatchesWorkspaceKey(
  thread: PluginSidebarThread,
  workspaceKey: string,
  index: Pick<WorkspaceIndex, "workspaceOfThread">,
): boolean {
  if (workspaceKey === BOTS_VIRTUAL_WORKSPACE_KEY) {
    return index.workspaceOfThread(thread) === null && isBotThread(thread);
  }
  if (workspaceKey.startsWith(NO_WORKSPACE_PROJECT_PREFIX)) {
    const projectId = workspaceKey.slice(NO_WORKSPACE_PROJECT_PREFIX.length);
    return (
      index.workspaceOfThread(thread) === null &&
      !isBotThread(thread) &&
      thread.projectId === projectId
    );
  }
  return index.workspaceOfThread(thread)?.key === workspaceKey;
}

export type OrphanRootReason =
  | "cross-project"
  | "cross-workspace"
  | "archived"
  | "settled"
  | "snoozed"
  | "hidden"
  | "missing";

export type ExternalDescendantScopeKind = "cross-workspace" | "cross-project";

export interface ResolvedExternalDescendant {
  readonly thread: PluginSidebarThread;
  readonly depth: number;
  readonly immediateParentId: string | null;
  readonly immediateParentTitle: string | null;
  readonly scopeKind: ExternalDescendantScopeKind;
  readonly scopeLabel: string;
  readonly workspaceKey: string;
}

export interface WorkspaceFamilyScopeInput {
  readonly threads: readonly PluginSidebarThread[];
  readonly workspaceKey: string;
  readonly index: Pick<WorkspaceIndex, "workspaceOfThread">;
  readonly ownership?: WorkspaceOwnershipMap;
  readonly parkedThreadIds?: ReadonlySet<string>;
  readonly shelfFor?: (thread: PluginSidebarThread) => ThreadShelf;
  readonly currentThreadId?: string | null;
  readonly projectNames?: ReadonlyMap<string, string>;
}

export interface ResolvedWorkspaceFamily {
  readonly root: PluginSidebarThread;
  /** Live same-workspace descendants in DFS newest-first sibling order. */
  readonly descendants: readonly PluginSidebarThread[];
  readonly orphanReason: OrphanRootReason | null;
  readonly externalParent: PluginSidebarThread | null;
  /** Live cross-workspace and cross-project descendants in DFS newest-first order. */
  readonly externalDescendants: readonly ResolvedExternalDescendant[];
  /**
   * Live same-workspace descendants promoted to their own root tabs across
   * non-live intermediate nodes (plus their live same-workspace subtrees).
   * Never included in `descendants` or `status` (strict I1 isolation), but
   * tracked so cascade-archiving settles cannot bury active promoted subtrees.
   */
  readonly promotedLocalDescendants: readonly PluginSidebarThread[];
  /**
   * Live cross-workspace / cross-project descendants hanging beneath promoted
   * same-workspace roots. Kept out of `externalDescendants` so they are never
   * double-rendered under both `R` and `G`, while blocking cascade-archive
   * settles on `R`.
   */
  readonly promotedExternalDescendants?: readonly PluginSidebarThread[];
}

export interface LandingCandidateFamily {
  readonly root: PluginSidebarThread;
  readonly children: readonly PluginSidebarThread[];
}

function compareCreatedDesc(
  left: Pick<PluginSidebarThread, "createdAt" | "id">,
  right: Pick<PluginSidebarThread, "createdAt" | "id">,
): number {
  return right.createdAt - left.createdAt || left.id.localeCompare(right.id);
}

/**
 * Total, stable order for workspace header tabs and fallback landing selection:
 * pinned roots first in bb's pin order, then unpinned roots strictly newest-first
 * by `createdAt` so reading or clicking a thread never reshuffles the strip.
 */
export function compareWorkspaceTabThreads(
  left: Pick<
    PluginSidebarThread,
    "isPinned" | "pinSortKey" | "pinnedAt" | "createdAt" | "id"
  >,
  right: Pick<
    PluginSidebarThread,
    "isPinned" | "pinSortKey" | "pinnedAt" | "createdAt" | "id"
  >,
): number {
  const leftPinned = left.isPinned ? 0 : 1;
  const rightPinned = right.isPinned ? 0 : 1;
  if (leftPinned !== rightPinned) return leftPinned - rightPinned;
  if (leftPinned === 0) {
    if (left.pinSortKey === null && right.pinSortKey === null) {
      const pinTimeDiff = (left.pinnedAt ?? 0) - (right.pinnedAt ?? 0);
      if (pinTimeDiff !== 0) return pinTimeDiff;
    } else {
      const leftKey = left.pinSortKey ?? `${left.pinnedAt ?? 0}`.padStart(20, "0");
      const rightKey =
        right.pinSortKey ?? `${right.pinnedAt ?? 0}`.padStart(20, "0");
      const pinDiff = leftKey.localeCompare(rightKey);
      if (pinDiff !== 0) return pinDiff;
    }
  }
  return compareCreatedDesc(left, right);
}

/**
 * Shared hidden-thread visibility rule for both sidebar rollup and header tabs.
 *
 * Quiet `isHidden` threads stay out of both surfaces. An `isHidden` thread that
 * is currently open or carries an actionable signal (failed / needs-you /
 * working / unread) surfaces in both so the sidebar can never show a dot for a
 * thread the header strip hides.
 */
export function shouldSurfaceThread(
  thread: PluginSidebarThread,
  currentThreadId: string | null = null,
): boolean {
  if (!thread.isHidden) return true;
  if (currentThreadId !== null && thread.id === currentThreadId) return true;
  return threadHasAttentionSignal(thread);
}

/**
 * Walks up `parentThreadId` within `threadById` until reaching a root or an
 * ancestor outside the same ownership boundary (or a cycle).
 */
export function visibleRootOf(
  thread: PluginSidebarThread,
  threadById: ReadonlyMap<string, PluginSidebarThread>,
  sameOwner: (
    candidate: PluginSidebarThread,
    current: PluginSidebarThread,
  ) => boolean = (candidate, current) =>
    candidate.projectId === current.projectId,
): PluginSidebarThread {
  let current = thread;
  const path: PluginSidebarThread[] = [thread];
  const indexById = new Map<string, number>([[thread.id, 0]]);
  while (current.parentThreadId !== null) {
    const parent = threadById.get(current.parentThreadId);
    if (parent === undefined || !sameOwner(parent, thread)) {
      break;
    }
    const cycleStart = indexById.get(parent.id);
    if (cycleStart !== undefined) {
      // Deterministic cycle representative (lexicographically smallest id) so
      // every node inside a dirty cycle maps to the same single root.
      const cycle = path.slice(cycleStart);
      let representative = cycle[0] ?? current;
      for (let i = 1; i < cycle.length; i += 1) {
        const candidate = cycle[i];
        if (candidate !== undefined && candidate.id.localeCompare(representative.id) < 0) {
          representative = candidate;
        }
      }
      return representative;
    }
    indexById.set(parent.id, path.length);
    path.push(parent);
    current = parent;
  }
  return current;
}

/**
 * Finds the lexicographically smallest thread ID in every directed parent
 * cycle across `allById` in O(T) time. Breaking each cycle at its deterministic
 * anchor guarantees that neither `Back to parent` nor reverse external
 * descendant traversal can ping-pong infinitely.
 */
function findParentCycleAnchors(
  allById: ReadonlyMap<string, PluginSidebarThread>,
): ReadonlySet<string> {
  const anchors = new Set<string>();
  const state = new Map<string, 1 | 2>();
  for (const thread of allById.values()) {
    if (state.has(thread.id) || thread.parentThreadId === null) continue;
    const path: string[] = [];
    const indexInPath = new Map<string, number>();
    let currentId: string | null = thread.id;
    while (currentId !== null) {
      const currentState = state.get(currentId);
      if (currentState === 2) break;
      if (currentState === 1) {
        const cycleStart = indexInPath.get(currentId);
        if (cycleStart !== undefined) {
          let smallest = path[cycleStart] ?? currentId;
          for (let i = cycleStart + 1; i < path.length; i += 1) {
            const candidate = path[i];
            if (
              candidate !== undefined &&
              candidate.localeCompare(smallest) < 0
            ) {
              smallest = candidate;
            }
          }
          anchors.add(smallest);
        }
        break;
      }
      const current = allById.get(currentId);
      if (current === undefined) break;
      state.set(currentId, 1);
      indexInPath.set(currentId, path.length);
      path.push(currentId);
      currentId = current.parentThreadId;
    }
    for (const visitedId of path) {
      state.set(visitedId, 2);
    }
  }
  return anchors;
}

function resolveExternalScopeLabel(input: {
  readonly thread: PluginSidebarThread;
  readonly workspace: Workspace | null;
  readonly externalWorkspaceKey: string;
  readonly ownerProjectId: string;
  readonly scopeKind: ExternalDescendantScopeKind;
  readonly projectNames?: ReadonlyMap<string, string>;
}): string {
  const {
    thread,
    workspace,
    externalWorkspaceKey,
    ownerProjectId,
    scopeKind,
    projectNames,
  } = input;
  if (externalWorkspaceKey === BOTS_VIRTUAL_WORKSPACE_KEY) {
    return "Bots";
  }
  const projectName = projectNames?.get(ownerProjectId)?.trim() || null;
  const workspaceLabel =
    workspace?.label.trim() ||
    thread.environment?.branchName?.trim() ||
    thread.environment?.name?.trim() ||
    null;

  if (scopeKind === "cross-project") {
    if (projectName !== null) {
      return workspaceLabel !== null && workspaceLabel !== projectName
        ? `${projectName} › ${workspaceLabel}`
        : projectName;
    }
    return workspaceLabel ?? ownerProjectId;
  }

  if (workspaceLabel !== null) {
    return workspaceLabel;
  }
  if (externalWorkspaceKey.startsWith(NO_WORKSPACE_PROJECT_PREFIX)) {
    return projectName ?? ownerProjectId;
  }
  return "other workspace";
}

function classifyOrphanRoot(input: {
  readonly root: PluginSidebarThread;
  readonly allById: ReadonlyMap<string, PluginSidebarThread>;
  readonly cycleAnchors: ReadonlySet<string>;
  readonly workspaceKey: string;
  readonly index: Pick<WorkspaceIndex, "workspaceOfThread">;
  readonly ownership?: WorkspaceOwnershipMap;
  readonly parkedThreadIds: ReadonlySet<string>;
  readonly shelfFor?: (thread: PluginSidebarThread) => ThreadShelf;
}): {
  readonly orphanReason: OrphanRootReason | null;
  readonly externalParent: PluginSidebarThread | null;
} {
  const {
    root,
    allById,
    cycleAnchors,
    workspaceKey,
    index,
    ownership,
    parkedThreadIds,
    shelfFor,
  } = input;
  const parentId = root.parentThreadId;
  if (parentId === null || cycleAnchors.has(root.id)) {
    return { orphanReason: null, externalParent: null };
  }
  const externalParent = allById.get(parentId) ?? null;
  if (externalParent === null) {
    return { orphanReason: "missing", externalParent: null };
  }
  const parentParked = parkedThreadIds.has(externalParent.id);
  if (!externalParent.isArchived || parentParked) {
    const parentShelf = shelfFor ? shelfFor(externalParent) : "active";
    if (parentShelf === "settled") {
      return { orphanReason: "settled", externalParent };
    }
    if (parentShelf === "snoozed") {
      return { orphanReason: "snoozed", externalParent };
    }
  }
  if (externalParent.isArchived && !parentParked) {
    return { orphanReason: "archived", externalParent };
  }
  if (
    ownerProjectIdForThread(externalParent, ownership) !==
    ownerProjectIdForThread(root, ownership)
  ) {
    return { orphanReason: "cross-project", externalParent };
  }
  if (!threadMatchesWorkspaceKey(externalParent, workspaceKey, index)) {
    return { orphanReason: "cross-workspace", externalParent };
  }
  if (externalParent.isHidden) {
    return { orphanReason: "hidden", externalParent };
  }
  return { orphanReason: "missing", externalParent };
}

/**
 * Resolves the visible root families for one workspace using the exact same
 * archive, shelf, hidden-thread, and orphan-promotion rules as the sidebar.
 */
export function resolveWorkspaceFamilies(
  input: WorkspaceFamilyScopeInput,
): ResolvedWorkspaceFamily[] {
  const {
    threads,
    workspaceKey,
    index,
    ownership,
    shelfFor,
    projectNames,
  } = input;
  const parkedThreadIds = input.parkedThreadIds ?? EMPTY_ID_SET;
  const currentThreadId =
    input.currentThreadId !== undefined &&
    input.currentThreadId !== null &&
    input.currentThreadId.length > 0
      ? input.currentThreadId
      : null;

  const allById = new Map(threads.map((thread) => [thread.id, thread]));
  const cycleAnchors = findParentCycleAnchors(allById);
  const allByParent = new Map<string, PluginSidebarThread[]>();
  for (const thread of threads) {
    if (thread.parentThreadId === null || cycleAnchors.has(thread.id)) continue;
    const siblings = allByParent.get(thread.parentThreadId) ?? [];
    siblings.push(thread);
    allByParent.set(thread.parentThreadId, siblings);
  }
  for (const siblings of allByParent.values()) {
    siblings.sort(compareCreatedDesc);
  }

  const liveInWorkspace: PluginSidebarThread[] = [];

  for (const thread of threads) {
    if (thread.isArchived && !parkedThreadIds.has(thread.id)) continue;
    if (!threadMatchesWorkspaceKey(thread, workspaceKey, index)) continue;
    if (!shouldSurfaceThread(thread, currentThreadId)) continue;
    const shelf = shelfFor ? shelfFor(thread) : "active";
    // Per-thread shelf filtering first so an active child under a settled or
    // snoozed root stays alive and promotes cleanly. The currently opened
    // thread is exempted so viewing a parked thread never blanks its header.
    if (shelf !== "active" && thread.id !== currentThreadId) continue;
    liveInWorkspace.push(thread);
  }

  const liveById = new Map(liveInWorkspace.map((thread) => [thread.id, thread]));
  const sameOwner = (
    candidate: PluginSidebarThread,
    current: PluginSidebarThread,
  ) =>
    ownerProjectIdForThread(candidate, ownership) ===
      ownerProjectIdForThread(current, ownership) &&
    threadMatchesWorkspaceKey(candidate, workspaceKey, index);

  const rootById = new Map<string, PluginSidebarThread>();

  for (const thread of liveInWorkspace) {
    const root = visibleRootOf(thread, liveById, sameOwner);
    if (!rootById.has(root.id)) rootById.set(root.id, root);
  }

  const rootIds = new Set(rootById.keys());
  const childrenByParent = new Map<string, PluginSidebarThread[]>();
  for (const thread of liveInWorkspace) {
    if (thread.parentThreadId === null || rootIds.has(thread.id)) continue;
    if (!liveById.has(thread.parentThreadId)) continue;
    const siblings = childrenByParent.get(thread.parentThreadId) ?? [];
    siblings.push(thread);
    childrenByParent.set(thread.parentThreadId, siblings);
  }
  for (const siblings of childrenByParent.values()) {
    siblings.sort(compareCreatedDesc);
  }

  const families: ResolvedWorkspaceFamily[] = [];
  for (const root of rootById.values()) {
    const descendants: PluginSidebarThread[] = [];
    const sameWorkspaceSeen = new Set<string>([root.id]);
    const visitLocal = (parentId: string) => {
      const siblings = childrenByParent.get(parentId);
      if (siblings === undefined) return;
      for (const child of siblings) {
        if (sameWorkspaceSeen.has(child.id)) continue;
        sameWorkspaceSeen.add(child.id);
        descendants.push(child);
        visitLocal(child.id);
      }
    };
    visitLocal(root.id);

    const isLiveExternal = (candidate: PluginSidebarThread): boolean =>
      (!candidate.isArchived || parkedThreadIds.has(candidate.id)) &&
      (shelfFor === undefined || shelfFor(candidate) === "active") &&
      shouldSurfaceThread(candidate, currentThreadId);

    const externalDescendants: ResolvedExternalDescendant[] = [];
    const promotedLocalDescendants: PluginSidebarThread[] = [];
    const promotedExternalDescendants: PluginSidebarThread[] = [];
    const promotedVisited = new Set<string>([root.id]);
    const collectPromotedSubtree = (start: PluginSidebarThread) => {
      if (promotedVisited.has(start.id)) return;
      promotedVisited.add(start.id);
      if (threadMatchesWorkspaceKey(start, workspaceKey, index)) {
        if (liveById.has(start.id) && !sameWorkspaceSeen.has(start.id)) {
          promotedLocalDescendants.push(start);
        }
      } else if (isLiveExternal(start)) {
        promotedExternalDescendants.push(start);
      }
      const subtreeChildren = allByParent.get(start.id);
      if (subtreeChildren === undefined) return;
      for (const child of subtreeChildren) {
        collectPromotedSubtree(child);
      }
    };
    const rootOwnerProjectId = ownerProjectIdForThread(root, ownership);
    const externalVisited = new Set<string>([root.id]);
    const visitExternal = (parentId: string, depth: number) => {
      const siblings = allByParent.get(parentId);
      if (siblings === undefined) return;
      const immediateParentTitle = allById.get(parentId)?.displayTitle ?? null;
      for (const candidate of siblings) {
        if (externalVisited.has(candidate.id)) continue;
        externalVisited.add(candidate.id);
        if (threadMatchesWorkspaceKey(candidate, workspaceKey, index)) {
          if (sameWorkspaceSeen.has(candidate.id)) {
            visitExternal(candidate.id, depth + 1);
          } else if (liveById.has(candidate.id)) {
            // Promoted same-workspace root reached across an inactive or
            // external bridge: record its full live local + external subtree
            // for cascade-safe settle protection without duplicating it into
            // I1 or this root's rendered external list.
            collectPromotedSubtree(candidate);
          } else {
            // Bridge across intermediate settled/snoozed/archived/hidden
            // same-workspace nodes without emitting them.
            visitExternal(candidate.id, depth + 1);
          }
          continue;
        }
        if (isLiveExternal(candidate)) {
          const candidateWorkspace = index.workspaceOfThread(candidate);
          const externalWorkspaceKey =
            candidateWorkspace?.key ?? virtualWorkspaceKeyOfThread(candidate);
          const candidateOwnerProjectId = ownerProjectIdForThread(
            candidate,
            ownership,
          );
          const scopeKind: ExternalDescendantScopeKind =
            candidateOwnerProjectId !== rootOwnerProjectId
              ? "cross-project"
              : "cross-workspace";
          externalDescendants.push({
            thread: candidate,
            depth,
            immediateParentId: parentId,
            immediateParentTitle,
            scopeKind,
            scopeLabel: resolveExternalScopeLabel({
              thread: candidate,
              workspace: candidateWorkspace,
              externalWorkspaceKey,
              ownerProjectId: candidateOwnerProjectId,
              scopeKind,
              projectNames,
            }),
            workspaceKey: externalWorkspaceKey,
          });
        }
        visitExternal(candidate.id, depth + 1);
      }
    };
    visitExternal(root.id, 1);

    const { orphanReason, externalParent } = classifyOrphanRoot({
      root,
      allById,
      cycleAnchors,
      workspaceKey,
      index,
      ownership,
      parkedThreadIds,
      shelfFor,
    });
    families.push({
      root,
      descendants,
      orphanReason,
      externalParent,
      externalDescendants,
      promotedLocalDescendants,
      promotedExternalDescendants,
    });
  }

  return families.sort((left, right) =>
    compareWorkspaceTabThreads(left.root, right.root),
  );
}

/**
 * Shared landing thread priority across workspace row clicks, breadcrumb
 * switching, and closing the Untitled composer tab:
 *   failed lead -> needs-you lead -> valid lastActiveId -> working lead -> tabs[0]
 */
export function resolveLandingThreadId(input: {
  readonly families: readonly LandingCandidateFamily[];
  readonly lastActiveThreadId: string | null;
  readonly rollup?: StatusRollup;
}): string | null {
  const { families, lastActiveThreadId } = input;
  if (families.length === 0) return null;
  const allThreads = families.flatMap((family) => [
    family.root,
    ...family.children,
  ]);
  const rollup = input.rollup ?? rollupThreads(allThreads, 0);

  if (rollup.kind === "failed" && rollup.leadThreadId !== null) {
    return rollup.leadThreadId;
  }
  if (rollup.kind === "needs-you" && rollup.leadThreadId !== null) {
    return rollup.leadThreadId;
  }
  if (lastActiveThreadId !== null) {
    const stillHere = families.some(
      (family) =>
        family.root.id === lastActiveThreadId ||
        family.children.some((child) => child.id === lastActiveThreadId),
    );
    if (stillHere) return lastActiveThreadId;
  }
  if (rollup.kind === "working" && rollup.leadThreadId !== null) {
    return rollup.leadThreadId;
  }
  const orderedRoots = [...families]
    .map((family) => family.root)
    .sort(compareWorkspaceTabThreads);
  return orderedRoots[0]?.id ?? null;
}

const EMPTY_ID_SET: ReadonlySet<string> = new Set();

export interface HiddenAttentionSummary {
  readonly rollup: StatusRollup;
  readonly leadThreadId: string;
  readonly leadTabId: string;
  readonly label: string;
  readonly hiddenTabIds: readonly string[];
}

const ATTENTION_KIND_LABELS: Readonly<Partial<Record<StatusRollup["kind"], string>>> = {
  failed: "failed",
  "needs-you": "waiting",
  working: "working",
  unread: "unread",
};

/**
 * Summarizes actionable tabs currently scrolled out of the horizontal viewport
 * so the pinned `OverflowAttentionPill` can surface off-screen work cleanly.
 */
export function computeHiddenAttention(input: {
  readonly tabs: readonly {
    readonly thread: PluginSidebarThread;
    readonly status: { readonly kind: StatusRollup["kind"] };
    readonly children: readonly { readonly thread: PluginSidebarThread }[];
  }[];
  readonly hiddenTabIds: ReadonlySet<string>;
  readonly now: number;
}): HiddenAttentionSummary | null {
  const { tabs, hiddenTabIds, now } = input;
  if (hiddenTabIds.size === 0) return null;
  const hiddenTabs = tabs.filter((tab) => hiddenTabIds.has(tab.thread.id));
  if (hiddenTabs.length === 0) return null;

  const hiddenThreads = hiddenTabs.flatMap((tab) => [
    tab.thread,
    ...tab.children.map((child) => child.thread),
  ]);
  const rollup = rollupThreads(hiddenThreads, now);
  if (rollupSignalCount(rollup) === 0 || rollup.leadThreadId === null) {
    return null;
  }

  const containsThread = (
    tab: (typeof hiddenTabs)[number],
    threadId: string,
  ): boolean =>
    tab.thread.id === threadId ||
    tab.children.some((child) => child.thread.id === threadId);

  const leadTab =
    hiddenTabs.find((tab) => containsThread(tab, rollup.leadThreadId ?? "")) ??
    hiddenTabs.find(
      (tab) =>
        tab.status.kind === "failed" ||
        tab.status.kind === "needs-you" ||
        tab.status.kind === "working" ||
        tab.status.kind === "unread",
    ) ??
    hiddenTabs[0];
  if (leadTab === undefined) return null;

  const primaryCount = rollupCounts(rollup)[0];
  const label =
    primaryCount === undefined
      ? ""
      : `${primaryCount.count} ${ATTENTION_KIND_LABELS[primaryCount.kind] ?? primaryCount.kind}`;

  return {
    rollup,
    leadThreadId: rollup.leadThreadId,
    leadTabId: leadTab.thread.id,
    label,
    hiddenTabIds: hiddenTabs.map((tab) => tab.thread.id),
  };
}
