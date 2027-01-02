/**
 * Pure domain navigation, lifecycle safety, pin eligibility, and family
 * search/count helpers for Harbor's workspace tab strip and compact header.
 *
 * Pure domain module: zero React, zero `node:*`, zero `zod`.
 */

import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";

import type { FamilyStatusPresentation } from "./family-status.ts";
import { threadHasAttentionSignal } from "./rollup.ts";
import type {
  ExternalDescendantScopeKind,
  OrphanRootReason,
} from "./workspace-family-view.ts";

/** One live same-workspace child in a root tab's family tree. */
export interface WorkspaceTabChild {
  readonly thread: PluginSidebarThread;
  readonly status: FamilyStatusPresentation;
  readonly depth: number;
  readonly immediateParentId?: string | null;
  readonly immediateParentTitle?: string | null;
}

/** One live cross-workspace or cross-project descendant reachable from a root tab. */
export interface WorkspaceTabExternalChild {
  readonly thread: PluginSidebarThread;
  readonly status: FamilyStatusPresentation;
  readonly depth: number;
  readonly immediateParentId: string | null;
  readonly immediateParentTitle: string | null;
  readonly scopeKind: ExternalDescendantScopeKind;
  readonly scopeLabel: string;
  readonly workspaceKey: string;
}

/** One tab: its conversation, its own state, and the family hidden behind it. */
export interface WorkspaceTab {
  readonly thread: PluginSidebarThread;
  /** The root and same-workspace descendants, as one state (strict I1 parity). */
  readonly status: FamilyStatusPresentation;
  /** The root alone. */
  readonly selfStatus: FamilyStatusPresentation;
  /** Same-workspace descendants alone; null when there are none. */
  readonly childrenStatus: FamilyStatusPresentation | null;
  readonly children: readonly WorkspaceTabChild[];
  readonly childCount: number;
  /** True when promoted because its parent is outside this workspace's live set. */
  readonly isOrphanFallback?: boolean;
  /** Why this tab was promoted as a root when `parentThreadId !== null`. */
  readonly orphanReason?: OrphanRootReason | null;
  /** External/archived/parked parent thread reference for Back-to-parent navigation. */
  readonly externalParent?: PluginSidebarThread | null;
  /** Live cross-workspace / cross-project descendants in DFS newest-first order. */
  readonly externalChildren?: readonly WorkspaceTabExternalChild[];
  readonly externalChildCount?: number;
  readonly totalChildCount?: number;
  readonly externalChildrenStatus?: FamilyStatusPresentation | null;
  /** Worst status across local and external descendants; null when none exist. */
  readonly allChildrenStatus?: FamilyStatusPresentation | null;
  /**
   * Live same-workspace descendants promoted to their own root tabs across
   * non-live intermediate nodes (used only for cascade-safe settle guards,
   * never folded into `children`, `childCount`, or `status`).
   */
  readonly promotedLocalDescendants?: readonly WorkspaceTabChild[];
  /**
   * Live cross-workspace / cross-project descendants beneath promoted local
   * roots (used only for cascade-safe settle guards, never rendered in
   * `externalChildren` to avoid duplicating the promoted root's own subtree).
   */
  readonly promotedExternalDescendants?: readonly PluginSidebarThread[];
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
  readonly visibleExternalChildren?: readonly WorkspaceTabExternalChild[];
  readonly forceExpand: boolean;
}

export interface FamilyStatusCounts {
  readonly failed: number;
  readonly needsYou: number;
  readonly working: number;
  readonly unread: number;
}

export interface WorkspaceTabParkBlocker {
  readonly canSettle: boolean;
  readonly canSnooze: boolean;
  readonly settleBlockedDetail: string | null;
  readonly snoozeBlockedDetail: string | null;
}

export interface HeaderBackCaptainMember {
  readonly captainThreadId: string;
  readonly captainTitle: string;
  readonly origin: "spawned" | "adopted";
}

export interface HeaderBackTarget {
  readonly kind: "parent" | "external-parent" | "captain";
  readonly threadId: string;
  readonly title: string;
  readonly reasonLabel: string | null;
}

export const SETTLE_BLOCK_PINNED = "Pinned conversations stay open";
export const SETTLE_BLOCK_SOLE_TAB = "Keep at least one conversation open";
export const PARK_BLOCK_SELF = "Thread is working or waiting";
export const PARK_BLOCK_LOCAL_SUBTHREAD =
  "Active subthread is working or waiting";
export const PARK_BLOCK_EXTERNAL_SUBTHREAD =
  "Active subthread in another workspace is working or waiting";

/** Human-readable reason phrase for why a child thread promoted to a root tab. */
export function orphanReasonLabel(
  reason: OrphanRootReason | null | undefined,
): string {
  switch (reason) {
    case "cross-project":
      return "another project";
    case "cross-workspace":
      return "another workspace";
    case "archived":
      return "archived";
    case "settled":
      return "settled";
    case "snoozed":
      return "snoozed";
    case "hidden":
      return "hidden";
    case "missing":
    case null:
    case undefined:
      return "missing";
  }
}

/** Total live descendants across same-workspace and external scopes. */
export function totalTabChildCount(
  tab: Pick<
    WorkspaceTab,
    "childCount" | "externalChildCount" | "totalChildCount" | "externalChildren"
  >,
): number {
  return (
    tab.totalChildCount ??
    tab.childCount +
      (tab.externalChildCount ?? tab.externalChildren?.length ?? 0)
  );
}

/** True when `threadId` is this tab's root or one of its same-workspace children. */
export function tabContainsThread(
  tab: Pick<WorkspaceTab, "thread" | "children">,
  threadId: string | null,
): boolean {
  if (threadId === null) return false;
  return (
    tab.thread.id === threadId ||
    (tab.children ?? []).some((child) => child.thread.id === threadId)
  );
}

function isThreadParkable(
  thread: PluginSidebarThread,
  canPark: (thread: PluginSidebarThread) => boolean,
): boolean {
  return thread.indicator !== "waiting-for-input" && canPark(thread);
}

/**
 * True only when the root AND every live descendant across same-workspace
 * (including promoted local grandchildren across non-live bridges) and
 * external scopes may be parked, because `bb.sdk.threads.archive` cascades to
 * all descendants regardless of workspace.
 */
export function canSettleWorkspaceTab(
  tab: Pick<
    WorkspaceTab,
    | "thread"
    | "children"
    | "externalChildren"
    | "promotedLocalDescendants"
    | "promotedExternalDescendants"
  >,
  canPark: (thread: PluginSidebarThread) => boolean,
): boolean {
  return (
    isThreadParkable(tab.thread, canPark) &&
    (tab.children ?? []).every((child) =>
      isThreadParkable(child.thread, canPark),
    ) &&
    (tab.promotedLocalDescendants ?? []).every((child) =>
      isThreadParkable(child.thread, canPark),
    ) &&
    (tab.externalChildren ?? []).every((child) =>
      isThreadParkable(child.thread, canPark),
    ) &&
    (tab.promotedExternalDescendants ?? []).every((thread) =>
      isThreadParkable(thread, canPark),
    )
  );
}

/**
 * True when the root and its direct same-workspace family may be snoozed.
 * Snoozing lives purely in Harbor's lifecycle table without archiving in bb, so
 * live external descendants and already-promoted local grandchildren stay open.
 */
export function canSnoozeWorkspaceTab(
  tab: Pick<WorkspaceTab, "thread" | "children">,
  canPark: (thread: PluginSidebarThread) => boolean,
): boolean {
  return (
    isThreadParkable(tab.thread, canPark) &&
    (tab.children ?? []).every((child) =>
      isThreadParkable(child.thread, canPark),
    )
  );
}

/** Cascade-safe parking predicate shared by settle and bulk-close guards. */
export function canParkWorkspaceTab(
  tab: Pick<
    WorkspaceTab,
    | "thread"
    | "children"
    | "externalChildren"
    | "promotedLocalDescendants"
    | "promotedExternalDescendants"
  >,
  canPark: (thread: PluginSidebarThread) => boolean,
): boolean {
  return canSettleWorkspaceTab(tab, canPark);
}

/** Explains why settle or snooze is disabled on a workspace tab with exact 2nd-line copy. */
export function explainWorkspaceTabParkBlocker(
  tab: Pick<
    WorkspaceTab,
    | "thread"
    | "children"
    | "externalChildren"
    | "promotedLocalDescendants"
    | "promotedExternalDescendants"
  >,
  options: {
    readonly closable: boolean;
    readonly canPark: (thread: PluginSidebarThread) => boolean;
  },
): WorkspaceTabParkBlocker {
  const selfParkable = isThreadParkable(tab.thread, options.canPark);
  const localChildrenParkable = (tab.children ?? []).every((child) =>
    isThreadParkable(child.thread, options.canPark),
  );
  const promotedLocalParkable = (tab.promotedLocalDescendants ?? []).every(
    (child) => isThreadParkable(child.thread, options.canPark),
  );
  const externalChildrenParkable =
    (tab.externalChildren ?? []).every((child) =>
      isThreadParkable(child.thread, options.canPark),
    ) &&
    (tab.promotedExternalDescendants ?? []).every((thread) =>
      isThreadParkable(thread, options.canPark),
    );

  const canSnooze = selfParkable && localChildrenParkable;
  const snoozeBlockedDetail = !selfParkable
    ? PARK_BLOCK_SELF
    : !localChildrenParkable
      ? PARK_BLOCK_LOCAL_SUBTHREAD
      : null;

  const sameWorkspaceSettleParkable =
    localChildrenParkable && promotedLocalParkable;
  const canSettle =
    options.closable &&
    !tab.thread.isPinned &&
    selfParkable &&
    sameWorkspaceSettleParkable &&
    externalChildrenParkable;
  const settleBlockedDetail = tab.thread.isPinned
    ? SETTLE_BLOCK_PINNED
    : !selfParkable
      ? PARK_BLOCK_SELF
      : !sameWorkspaceSettleParkable
        ? PARK_BLOCK_LOCAL_SUBTHREAD
        : !externalChildrenParkable
          ? PARK_BLOCK_EXTERNAL_SUBTHREAD
          : !options.closable
            ? SETTLE_BLOCK_SOLE_TAB
            : null;

  return {
    canSettle,
    canSnooze,
    settleBlockedDetail,
    snoozeBlockedDetail,
  };
}

/** All real workspace root tabs, including promoted orphan roots, may be pinned. */
export function canPinWorkspaceTab(
  _tab: Pick<WorkspaceTab, "thread" | "isOrphanFallback">,
): boolean {
  return true;
}

function isIdleOrStaleStatus(kind: FamilyStatusPresentation["kind"]): boolean {
  return kind === "inactive" || kind === "stale";
}

/**
 * Returns non-pinned, non-active idle or stale root tab IDs eligible for batch
 * settle without cascade-archiving any working, waiting, failed, unread, or
 * active promoted local / cross-workspace descendant.
 */
export function idleSettleableTabIds(
  tabs: readonly WorkspaceTab[],
  activeThreadId: string | null,
  canPark?: (thread: PluginSidebarThread) => boolean,
): string[] {
  return tabs
    .filter((tab) => {
      if (tab.thread.isPinned) return false;
      if (tabContainsThread(tab, activeThreadId)) return false;
      if (!isIdleOrStaleStatus(tab.status.kind)) return false;
      const promotedLocal = tab.promotedLocalDescendants ?? [];
      if (
        activeThreadId !== null &&
        promotedLocal.some((child) => child.thread.id === activeThreadId)
      ) {
        return false;
      }
      if (
        !promotedLocal.every((child) => isIdleOrStaleStatus(child.status.kind))
      ) {
        return false;
      }
      const externalChildren = tab.externalChildren ?? [];
      if (
        activeThreadId !== null &&
        externalChildren.some((child) => child.thread.id === activeThreadId)
      ) {
        return false;
      }
      if (
        !externalChildren.every((child) =>
          isIdleOrStaleStatus(child.status.kind),
        )
      ) {
        return false;
      }
      const promotedExternal = tab.promotedExternalDescendants ?? [];
      if (
        activeThreadId !== null &&
        promotedExternal.some((thread) => thread.id === activeThreadId)
      ) {
        return false;
      }
      if (promotedExternal.some((thread) => threadHasAttentionSignal(thread))) {
        return false;
      }
      return canPark === undefined || canSettleWorkspaceTab(tab, canPark);
    })
    .map((tab) => tab.thread.id);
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

  const orphanParentId = tab.thread.parentThreadId;
  const resolvedExternalParent =
    tab.externalParent !== undefined
      ? tab.externalParent
      : orphanParentId === null
        ? null
        : (threads.find((thread) => thread.id === orphanParentId) ?? null);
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

  if (tab.isOrphanFallback === true && totalTabChildCount(tab) === 0) {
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
 * Resolves the single upward navigation target for mobile `←` and desktop
 * `Alt+ArrowUp` across native parent links, promoted orphan external parents,
 * and adopted Captain crew links.
 */
export function resolveHeaderBackTarget(input: {
  readonly activeFamily: ActiveFamilyContext;
  readonly activeThreadId: string | null;
  readonly captainMember?: HeaderBackCaptainMember | null;
  readonly threadTitleById?: ReadonlyMap<string, string>;
}): HeaderBackTarget | null {
  const { activeFamily, activeThreadId, captainMember, threadTitleById } =
    input;
  if (
    activeFamily.kind === "attached" &&
    activeFamily.isChild &&
    activeFamily.parentThread !== null
  ) {
    return {
      kind: "parent",
      threadId: activeFamily.parentThread.id,
      title: activeFamily.parentThread.displayTitle,
      reasonLabel: null,
    };
  }
  if (
    activeFamily.kind === "attached" &&
    !activeFamily.isChild &&
    activeFamily.externalParent !== undefined &&
    activeFamily.externalParent !== null
  ) {
    return {
      kind: "external-parent",
      threadId: activeFamily.externalParent.id,
      title: activeFamily.externalParent.displayTitle,
      reasonLabel: orphanReasonLabel(activeFamily.orphanReason),
    };
  }
  if (
    activeFamily.kind === "orphan-child" &&
    activeFamily.externalParent !== null
  ) {
    return {
      kind: "external-parent",
      threadId: activeFamily.externalParent.id,
      title: activeFamily.externalParent.displayTitle,
      reasonLabel: orphanReasonLabel(activeFamily.reason),
    };
  }
  if (
    activeFamily.kind === "attached" &&
    !activeFamily.isChild &&
    activeFamily.activeThread.parentThreadId === null &&
    captainMember !== undefined &&
    captainMember !== null &&
    captainMember.origin === "adopted" &&
    captainMember.captainThreadId !== activeThreadId
  ) {
    return {
      kind: "captain",
      threadId: captainMember.captainThreadId,
      title:
        threadTitleById?.get(captainMember.captainThreadId) ??
        captainMember.captainTitle,
      reasonLabel: "Captain",
    };
  }
  return null;
}

/** Every live thread behind a set of root tabs, local and external children included. */
export function countWorkspaceThreads(tabs: readonly WorkspaceTab[]): number {
  return tabs.reduce((sum, tab) => sum + 1 + totalTabChildCount(tab), 0);
}

/** A concise, high-signal account of a family's descendants. */
export function summarizeFamilyChildren(
  children: readonly Pick<WorkspaceTabChild, "status">[],
  externalChildren?: readonly Pick<WorkspaceTabExternalChild, "status">[],
): FamilyStatusCounts {
  const counts = {
    failed: 0,
    needsYou: 0,
    working: 0,
    unread: 0,
  };
  const tally = (
    entries: readonly { readonly status: FamilyStatusPresentation }[],
  ) => {
    for (const entry of entries) {
      switch (entry.status.kind) {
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
  };
  tally(children);
  if (externalChildren !== undefined && externalChildren.length > 0) {
    tally(externalChildren);
  }
  return counts;
}

/** Combined attention summary across a tab's local and external descendants. */
export function summarizeAllTabChildren(
  tab: Pick<WorkspaceTab, "children" | "externalChildren">,
): FamilyStatusCounts {
  return summarizeFamilyChildren(tab.children, tab.externalChildren);
}

function collectMatchedAncestors(
  seedIds: ReadonlySet<string>,
  parentById: ReadonlyMap<string, string | null>,
): Set<string> {
  const matched = new Set<string>(seedIds);
  for (const seedId of seedIds) {
    const visited = new Set<string>([seedId]);
    let parentId = parentById.get(seedId) ?? null;
    while (parentId !== null && !visited.has(parentId)) {
      visited.add(parentId);
      matched.add(parentId);
      parentId = parentById.get(parentId) ?? null;
    }
  }
  return matched;
}

function matchesExternalChild(
  entry: WorkspaceTabExternalChild,
  normalizedQuery: string,
  skipRootParentTitleId?: string,
): boolean {
  return (
    entry.thread.displayTitle.toLowerCase().includes(normalizedQuery) ||
    entry.scopeLabel.toLowerCase().includes(normalizedQuery) ||
    ((skipRootParentTitleId === undefined ||
      entry.immediateParentId !== skipRootParentTitleId) &&
      (entry.immediateParentTitle?.toLowerCase().includes(normalizedQuery) ??
        false))
  );
}

function filterDescendantsWithAncestors<
  T extends {
    readonly thread: PluginSidebarThread;
    readonly immediateParentId?: string | null;
  },
>(
  entries: readonly T[],
  query: string,
  matchesEntry: (entry: T, normalizedQuery: string) => boolean,
): readonly T[] {
  const normalized = query.trim().toLowerCase();
  if (normalized.length === 0) return entries;
  const parentById = new Map<string, string | null>();
  const directMatches = new Set<string>();
  for (const entry of entries) {
    parentById.set(
      entry.thread.id,
      entry.immediateParentId ?? entry.thread.parentThreadId,
    );
    if (matchesEntry(entry, normalized)) {
      directMatches.add(entry.thread.id);
    }
  }
  const matchingIds = collectMatchedAncestors(directMatches, parentById);
  return entries.filter((entry) => matchingIds.has(entry.thread.id));
}

/**
 * Title match inside one family's same-workspace descendants, keeping each
 * match's ancestor chain via cycle-safe parent-map lookup.
 */
export function filterFamilyChildren(
  children: readonly WorkspaceTabChild[],
  query: string,
): readonly WorkspaceTabChild[] {
  return filterDescendantsWithAncestors(children, query, (child, normalized) =>
    child.thread.displayTitle.toLowerCase().includes(normalized),
  );
}

/**
 * Title, immediate-parent, or scope-label match inside one family's external
 * descendants, keeping each match's in-list ancestor chain cleanly.
 */
export function filterExternalFamilyChildren(
  externalChildren: readonly WorkspaceTabExternalChild[],
  query: string,
): readonly WorkspaceTabExternalChild[] {
  return filterDescendantsWithAncestors(
    externalChildren,
    query,
    matchesExternalChild,
  );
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
 * Family-aware search across both same-workspace and external descendants:
 * a root match keeps its tree, while a descendant match keeps the ancestors
 * needed to show where it lives and force-expands the family.
 */
export function filterWorkspaceTabFamilies(
  tabs: readonly WorkspaceTab[],
  query: string,
  allThreadsById?: ReadonlyMap<
    string,
    Pick<PluginSidebarThread, "parentThreadId">
  >,
): WorkspaceTabFamilyMatch[] {
  const normalized = query.trim().toLowerCase();
  return tabs.flatMap<WorkspaceTabFamilyMatch>((tab) => {
    const children = tab.children;
    const externalChildren = tab.externalChildren ?? [];
    if (normalized.length === 0) {
      return [
        {
          tab,
          matchedSelf: true,
          visibleChildren: children,
          visibleExternalChildren: externalChildren,
          forceExpand: false,
        },
      ];
    }
    const matchedSelf = tab.thread.displayTitle
      .toLowerCase()
      .includes(normalized);
    const parentById = new Map<string, string | null>();
    if (allThreadsById !== undefined) {
      for (const [id, entry] of allThreadsById) {
        parentById.set(id, entry.parentThreadId);
      }
    }
    const directMatches = new Set<string>();
    for (const child of children) {
      parentById.set(
        child.thread.id,
        child.immediateParentId ?? child.thread.parentThreadId,
      );
      if (child.thread.displayTitle.toLowerCase().includes(normalized)) {
        directMatches.add(child.thread.id);
      }
    }
    for (const externalChild of externalChildren) {
      parentById.set(
        externalChild.thread.id,
        externalChild.immediateParentId ?? externalChild.thread.parentThreadId,
      );
      if (
        matchesExternalChild(
          externalChild,
          normalized,
          matchedSelf ? tab.thread.id : undefined,
        )
      ) {
        directMatches.add(externalChild.thread.id);
      }
    }
    const matchingIds = collectMatchedAncestors(directMatches, parentById);
    const visibleChildren =
      matchedSelf && directMatches.size === 0
        ? children
        : children.filter((child) => matchingIds.has(child.thread.id));
    const visibleExternalChildren =
      matchedSelf && directMatches.size === 0
        ? externalChildren
        : externalChildren.filter((child) => matchingIds.has(child.thread.id));

    if (
      !matchedSelf &&
      visibleChildren.length === 0 &&
      visibleExternalChildren.length === 0
    ) {
      return [];
    }
    const hasVisibleDescendants =
      visibleChildren.length > 0 || visibleExternalChildren.length > 0;
    return [
      {
        tab,
        matchedSelf,
        visibleChildren,
        visibleExternalChildren,
        forceExpand:
          hasVisibleDescendants && (!matchedSelf || directMatches.size > 0),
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
