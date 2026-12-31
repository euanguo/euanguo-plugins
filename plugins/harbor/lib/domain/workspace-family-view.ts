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
import type { WorkspaceIndex } from "./workspace-index.ts";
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

export interface WorkspaceFamilyScopeInput {
  readonly threads: readonly PluginSidebarThread[];
  readonly workspaceKey: string;
  readonly index: Pick<WorkspaceIndex, "workspaceOfThread">;
  readonly ownership?: WorkspaceOwnershipMap;
  readonly parkedThreadIds?: ReadonlySet<string>;
  readonly shelfFor?: (thread: PluginSidebarThread) => ThreadShelf;
  readonly currentThreadId?: string | null;
}

export interface ResolvedWorkspaceFamily {
  readonly root: PluginSidebarThread;
  /** Live same-workspace descendants in DFS newest-first sibling order. */
  readonly descendants: readonly PluginSidebarThread[];
  readonly orphanReason: OrphanRootReason | null;
  readonly externalParent: PluginSidebarThread | null;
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

function classifyOrphanRoot(input: {
  readonly root: PluginSidebarThread;
  readonly allById: ReadonlyMap<string, PluginSidebarThread>;
  readonly workspaceKey: string;
  readonly index: Pick<WorkspaceIndex, "workspaceOfThread">;
  readonly ownership?: WorkspaceOwnershipMap;
  readonly parkedThreadIds: ReadonlySet<string>;
  readonly shelfFor?: (thread: PluginSidebarThread) => ThreadShelf;
}): {
  readonly orphanReason: OrphanRootReason | null;
  readonly externalParent: PluginSidebarThread | null;
} {
  const { root, allById, workspaceKey, index, ownership, parkedThreadIds, shelfFor } =
    input;
  const parentId = root.parentThreadId;
  if (parentId === null) {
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
  } = input;
  const parkedThreadIds = input.parkedThreadIds ?? EMPTY_ID_SET;
  const currentThreadId =
    input.currentThreadId !== undefined &&
    input.currentThreadId !== null &&
    input.currentThreadId.length > 0
      ? input.currentThreadId
      : null;

  const allById = new Map(threads.map((thread) => [thread.id, thread]));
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

  const families: ResolvedWorkspaceFamily[] = [];
  for (const root of rootById.values()) {
    const descendants: PluginSidebarThread[] = [];
    const seen = new Set<string>([root.id]);
    const visit = (parentId: string) => {
      const siblings = [...(childrenByParent.get(parentId) ?? [])].sort(
        compareCreatedDesc,
      );
      for (const child of siblings) {
        if (seen.has(child.id)) continue;
        seen.add(child.id);
        descendants.push(child);
        visit(child.id);
      }
    };
    visit(root.id);

    const { orphanReason, externalParent } = classifyOrphanRoot({
      root,
      allById,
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
