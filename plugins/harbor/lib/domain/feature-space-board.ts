/**
 * Pure domain model for Harbor's Feature Hub "Threads" Space orchestration board.
 *
 * Aggregates every conversation belonging to a feature — physical root folder,
 * writable member worktrees, adopted external worktrees, and explicitly linked
 * external threads — into status/repo lanes, triage counters, per-repo active
 * counts for the Delivery Matrix, and a delivery pulse summary.
 *
 * Strictly pure TypeScript (no React or SDK runtime) so both frontend views
 * and property-based regression tests share exact semantics.
 */
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";

import {
  isFeatureRoot,
  normalizeFeaturePath,
  type Feature,
  type FeatureAssignment,
  type FeatureMember,
} from "./features.ts";
import { threadDisplayTitle, threadIsWorking } from "./inbox.ts";
import type { WorkspacePullRequest } from "./pull-request.ts";

export type SpaceThreadStatusKind =
  | "failed"
  | "needs-you"
  | "working"
  | "unread"
  | "idle"
  | "settled";

export type SpaceThreadFilter =
  | "all"
  | "needs-you"
  | "working"
  | "ready"
  | "settled";

export type SpaceBoardGrouping = "status" | "repo";

export type SpaceThreadOrigin = "root" | "member" | "adopted" | "linked";

export type SpaceLaneTone =
  | "destructive"
  | "warning"
  | "primary"
  | "success"
  | "muted";

export interface SpaceThreadCardModel {
  readonly thread: PluginSidebarThread;
  readonly status: SpaceThreadStatusKind;
  readonly origin: SpaceThreadOrigin;
  readonly locationLabel: string;
  /** Member repository directory name when the thread lives inside a feature repo. */
  readonly directory: string | null;
  readonly projectName: string | null;
  readonly branchName: string | null;
  readonly parentThreadId: string | null;
  readonly parentTitle: string | null;
  readonly childCount: number;
  readonly depth: number;
  readonly pullRequest: WorkspacePullRequest | null;
  readonly changes: {
    readonly insertions: number;
    readonly deletions: number;
  } | null;
  readonly isLinked: boolean;
}

export interface SpaceBoardLane {
  readonly id: string;
  readonly label: string;
  readonly kind: SpaceBoardGrouping;
  readonly tone: SpaceLaneTone;
  readonly directory: string | null;
  readonly items: readonly SpaceThreadCardModel[];
  readonly defaultCollapsed: boolean;
}

export interface SpaceRepoThreadSummary {
  readonly total: number;
  readonly needsYou: number;
  readonly working: number;
  readonly leadThreadId: string | null;
}

export interface SpaceDeliveryPulse {
  readonly total: number;
  readonly blocked: number;
  readonly working: number;
  readonly ready: number;
  readonly shipped: number;
  readonly archived: number;
}

export interface FeatureSpaceBoardCounts {
  readonly all: number;
  readonly needsYou: number;
  readonly working: number;
  readonly ready: number;
  readonly settled: number;
}

export interface FeatureSpaceBoardModel {
  readonly counts: FeatureSpaceBoardCounts;
  readonly nextNeedsYouId: string | null;
  readonly lanes: readonly SpaceBoardLane[];
  readonly items: readonly SpaceThreadCardModel[];
  readonly allItems: readonly SpaceThreadCardModel[];
  readonly activeCountByDirectory: ReadonlyMap<string, SpaceRepoThreadSummary>;
  readonly pulse: SpaceDeliveryPulse;
}

export interface FeatureSpaceBoardInput {
  readonly feature: Feature;
  readonly members: readonly FeatureMember[];
  readonly adoptions: FeatureAssignment;
  /** Explicit threadId -> featureId links for external threads adopted into the space. */
  readonly threadLinks?: Readonly<Record<string, string>>;
  /** Every live (and optionally settled/archived) thread known to the client. */
  readonly threads: readonly PluginSidebarThread[];
  /** Optional settled thread ids from Harbor's lifecycle store. */
  readonly settledThreadIds?: ReadonlySet<string>;
  readonly projectNames?: ReadonlyMap<string, string>;
  readonly workspacePaths?: Readonly<Record<string, { readonly path?: string | null }>>;
  readonly workspacePullRequests?: ReadonlyMap<string, WorkspacePullRequest>;
  readonly workspaceChanges?: ReadonlyMap<
    string,
    { readonly insertions: number; readonly deletions: number }
  >;
  readonly filter?: SpaceThreadFilter;
  readonly grouping?: SpaceBoardGrouping;
  readonly directoryFilter?: string | null;
  readonly activeThreadId?: string | null;
}

export type DefaultHubSection = "threads" | "overview" | "decisions";

/**
 * Default landing tab when opening Feature Hub without an explicit deep-link:
 * unconfirmed draft decisions first, else Threads orchestration board whenever
 * the feature already has conversations, else Overview for empty features.
 */
export function resolveDefaultHubSection(input: {
  readonly draftCount: number;
  readonly threadCount: number;
}): DefaultHubSection {
  if (input.draftCount > 0) return "decisions";
  if (input.threadCount > 0) return "threads";
  return "overview";
}

const STATUS_PRIORITY: Readonly<Record<SpaceThreadStatusKind, number>> = {
  failed: 0,
  "needs-you": 1,
  working: 2,
  unread: 3,
  idle: 4,
  settled: 5,
};

export function classifySpaceThreadStatus(
  thread: PluginSidebarThread,
  isSettled = false,
): SpaceThreadStatusKind {
  if (thread.isArchived || isSettled) return "settled";
  if (thread.indicator === "unread-error" || thread.status === "error") {
    return "failed";
  }
  if (thread.hasPendingInteraction || thread.indicator === "waiting-for-input") {
    return "needs-you";
  }
  if (threadIsWorking(thread)) return "working";
  if (thread.isUnread) return "unread";
  return "idle";
}

function isUrgentStatus(status: SpaceThreadStatusKind): boolean {
  return status === "failed" || status === "needs-you";
}

function isPathWithin(base: string, candidate: string): boolean {
  if (candidate === base) return true;
  return candidate.startsWith(`${base}/`);
}

function resolveThreadMembership(input: {
  readonly thread: PluginSidebarThread;
  readonly feature: Feature;
  readonly normalizedRoot: string | null;
  readonly memberEntries: readonly {
    readonly member: FeatureMember;
    readonly normalizedPath: string;
  }[];
  readonly adoptions: FeatureAssignment;
  readonly threadLinks: Readonly<Record<string, string>>;
  readonly workspacePaths: Readonly<Record<string, { readonly path?: string | null }>>;
  readonly projectNames: ReadonlyMap<string, string>;
}): {
  readonly origin: SpaceThreadOrigin;
  readonly directory: string | null;
  readonly locationLabel: string;
  readonly isLinked: boolean;
} | null {
  const {
    thread,
    feature,
    normalizedRoot,
    memberEntries,
    adoptions,
    threadLinks,
    workspacePaths,
    projectNames,
  } = input;

  const envId = thread.environment?.id ?? null;
  const rawPath =
    thread.environment?.path ??
    (envId !== null ? (workspacePaths[envId]?.path ?? null) : null);
  const normalizedPath =
    typeof rawPath === "string" && rawPath.trim().length > 0
      ? normalizeFeaturePath(rawPath)
      : null;

  // 1. Physical member repository match (most specific path first).
  if (normalizedPath !== null) {
    for (const entry of memberEntries) {
      if (isPathWithin(entry.normalizedPath, normalizedPath)) {
        return {
          origin: "member",
          directory: entry.member.directory,
          locationLabel: entry.member.directory,
          isLinked: false,
        };
      }
    }
    // 2. Physical feature root folder match.
    if (
      isFeatureRoot(feature, normalizedPath) ||
      (normalizedRoot !== null && isPathWithin(normalizedRoot, normalizedPath))
    ) {
      return {
        origin: "root",
        directory: null,
        locationLabel: "Feature Root",
        isLinked: false,
      };
    }
  }

  // 3. Adopted external worktree environment.
  if (envId !== null && adoptions[envId] === feature.id) {
    const projectLabel = projectNames.get(thread.projectId) ?? thread.environment?.name ?? "Adopted";
    return {
      origin: "adopted",
      directory: null,
      locationLabel: projectLabel,
      isLinked: false,
    };
  }

  // 4. Explicitly linked external thread.
  if (threadLinks[thread.id] === feature.id) {
    const projectLabel = projectNames.get(thread.projectId) ?? "External";
    return {
      origin: "linked",
      directory: null,
      locationLabel: projectLabel,
      isLinked: true,
    };
  }

  return null;
}

function compareCards(a: SpaceThreadCardModel, b: SpaceThreadCardModel): number {
  const rankDiff = STATUS_PRIORITY[a.status] - STATUS_PRIORITY[b.status];
  if (rankDiff !== 0) return rankDiff;
  if (b.thread.updatedAt !== a.thread.updatedAt) {
    return b.thread.updatedAt - a.thread.updatedAt;
  }
  return a.thread.id.localeCompare(b.thread.id);
}

function matchesFilter(
  card: SpaceThreadCardModel,
  filter: SpaceThreadFilter,
): boolean {
  switch (filter) {
    case "all":
      return true;
    case "needs-you":
      return isUrgentStatus(card.status);
    case "working":
      return card.status === "working";
    case "ready":
      return card.status === "unread" || card.status === "idle";
    case "settled":
      return card.status === "settled";
  }
}

export function buildFeatureSpaceBoard(
  input: FeatureSpaceBoardInput,
): FeatureSpaceBoardModel {
  const {
    feature,
    members,
    adoptions,
    threads,
    activeThreadId = null,
  } = input;
  const threadLinks = input.threadLinks ?? {};
  const settledThreadIds = input.settledThreadIds ?? new Set<string>();
  const projectNames = input.projectNames ?? new Map<string, string>();
  const workspacePaths = input.workspacePaths ?? {};
  const workspacePullRequests =
    input.workspacePullRequests ?? new Map<string, WorkspacePullRequest>();
  const workspaceChanges =
    input.workspaceChanges ??
    new Map<string, { readonly insertions: number; readonly deletions: number }>();
  const filter = input.filter ?? "all";
  const grouping = input.grouping ?? "status";
  const directoryFilter =
    typeof input.directoryFilter === "string" && input.directoryFilter.trim().length > 0
      ? input.directoryFilter.trim()
      : null;

  const normalizedRoot =
    feature.rootPath !== null && feature.rootPath.trim().length > 0
      ? normalizeFeaturePath(feature.rootPath)
      : null;
  const memberEntries = [...members]
    .map((member) => ({
      member,
      normalizedPath: normalizeFeaturePath(member.path),
    }))
    .sort((a, b) => b.normalizedPath.length - a.normalizedPath.length);

  const threadById = new Map<string, PluginSidebarThread>();
  for (const thread of threads) {
    threadById.set(thread.id, thread);
  }

  // First pass: identify threads directly belonging to this feature.
  const memberships = new Map<
    string,
    NonNullable<ReturnType<typeof resolveThreadMembership>>
  >();
  for (const thread of threads) {
    if (thread.isHidden) continue;
    const match = resolveThreadMembership({
      thread,
      feature,
      normalizedRoot,
      memberEntries,
      adoptions,
      threadLinks,
      workspacePaths,
      projectNames,
    });
    if (match !== null) {
      memberships.set(thread.id, match);
    }
  }

  // Child threads inherit membership from a parent already in the board when
  // they do not have a more specific direct match.
  let propagated = true;
  while (propagated) {
    propagated = false;
    for (const thread of threads) {
      if (thread.isHidden || memberships.has(thread.id)) continue;
      if (thread.parentThreadId === null) continue;
      const parentMembership = memberships.get(thread.parentThreadId);
      if (parentMembership !== undefined) {
        memberships.set(thread.id, {
          ...parentMembership,
          isLinked: false,
        });
        propagated = true;
      }
    }
  }

  const childCountByParent = new Map<string, number>();
  for (const threadId of memberships.keys()) {
    const thread = threadById.get(threadId);
    if (thread?.parentThreadId && memberships.has(thread.parentThreadId)) {
      childCountByParent.set(
        thread.parentThreadId,
        (childCountByParent.get(thread.parentThreadId) ?? 0) + 1,
      );
    }
  }

  const depthOf = (threadId: string): number => {
    let depth = 0;
    let cursor = threadById.get(threadId)?.parentThreadId ?? null;
    const seen = new Set<string>([threadId]);
    while (cursor !== null && memberships.has(cursor) && !seen.has(cursor)) {
      seen.add(cursor);
      depth += 1;
      cursor = threadById.get(cursor)?.parentThreadId ?? null;
    }
    return depth;
  };

  const allItems: SpaceThreadCardModel[] = [];
  for (const [threadId, membership] of memberships) {
    const thread = threadById.get(threadId);
    if (thread === undefined) continue;
    const envId = thread.environment?.id ?? null;
    const parent =
      thread.parentThreadId !== null
        ? (threadById.get(thread.parentThreadId) ?? null)
        : null;
    const status = classifySpaceThreadStatus(
      thread,
      settledThreadIds.has(thread.id),
    );
    allItems.push({
      thread,
      status,
      origin: membership.origin,
      locationLabel: membership.locationLabel,
      directory: membership.directory,
      projectName: projectNames.get(thread.projectId) ?? null,
      branchName: thread.environment?.branchName ?? null,
      parentThreadId: thread.parentThreadId,
      parentTitle: parent ? threadDisplayTitle(parent) : null,
      childCount: childCountByParent.get(thread.id) ?? 0,
      depth: depthOf(thread.id),
      pullRequest: envId !== null ? (workspacePullRequests.get(envId) ?? null) : null,
      changes: envId !== null ? (workspaceChanges.get(envId) ?? null) : null,
      isLinked: membership.isLinked,
    });
  }

  allItems.sort(compareCards);

  const counts: FeatureSpaceBoardCounts = {
    all: allItems.filter((item) => item.status !== "settled").length,
    needsYou: allItems.filter((item) => isUrgentStatus(item.status)).length,
    working: allItems.filter((item) => item.status === "working").length,
    ready: allItems.filter(
      (item) => item.status === "unread" || item.status === "idle",
    ).length,
    settled: allItems.filter((item) => item.status === "settled").length,
  };

  // Next urgent thread for one-click triage: skip the currently open thread if another urgent one exists.
  const urgentItems = allItems.filter((item) => isUrgentStatus(item.status));
  const nextNeedsYouId =
    urgentItems.find((item) => item.thread.id !== activeThreadId)?.thread.id ??
    urgentItems[0]?.thread.id ??
    null;

  // Per-repo active thread summaries for cross-linking with Changes Delivery Matrix.
  const byDirBuckets = new Map<string, SpaceThreadCardModel[]>();
  for (const item of allItems) {
    if (item.directory === null || item.status === "settled") continue;
    const bucket = byDirBuckets.get(item.directory) ?? [];
    bucket.push(item);
    byDirBuckets.set(item.directory, bucket);
  }
  const activeCountByDirectory = new Map<string, SpaceRepoThreadSummary>();
  for (const [directory, bucket] of byDirBuckets) {
    const sorted = [...bucket].sort(compareCards);
    activeCountByDirectory.set(directory, {
      total: sorted.length,
      needsYou: sorted.filter((c) => isUrgentStatus(c.status)).length,
      working: sorted.filter((c) => c.status === "working").length,
      leadThreadId: sorted[0]?.thread.id ?? null,
    });
  }

  // Delivery pulse counters across the feature's full thread set.
  let shipped = 0;
  let archived = 0;
  let blocked = 0;
  let working = 0;
  let ready = 0;
  for (const item of allItems) {
    if (item.pullRequest?.state === "merged") {
      shipped += 1;
    } else if (item.status === "settled") {
      archived += 1;
    } else if (isUrgentStatus(item.status)) {
      blocked += 1;
    } else if (item.status === "working") {
      working += 1;
    } else {
      ready += 1;
    }
  }
  const pulse: SpaceDeliveryPulse = {
    total: allItems.length,
    blocked,
    working,
    ready,
    shipped,
    archived,
  };

  // Filtered view items.
  const items = allItems.filter((item) => {
    if (directoryFilter !== null && item.directory !== directoryFilter) {
      return false;
    }
    if (filter === "all" && item.status === "settled") {
      // Keep settled visible in status grouping as a collapsed lane, or explicit settled filter.
      return grouping === "status";
    }
    return matchesFilter(item, filter);
  });

  const lanes: SpaceBoardLane[] = [];
  if (grouping === "status") {
    const urgent = items.filter((item) => isUrgentStatus(item.status));
    const activeWorking = items.filter((item) => item.status === "working");
    const readyList = items.filter(
      (item) => item.status === "unread" || item.status === "idle",
    );
    const settledList = items.filter((item) => item.status === "settled");

    if (urgent.length > 0) {
      lanes.push({
        id: "status:needs-you",
        label: "Needs you",
        kind: "status",
        tone: urgent.some((c) => c.status === "failed") ? "destructive" : "warning",
        directory: null,
        items: urgent,
        defaultCollapsed: false,
      });
    }
    if (activeWorking.length > 0) {
      lanes.push({
        id: "status:working",
        label: "Working",
        kind: "status",
        tone: "primary",
        directory: null,
        items: activeWorking,
        defaultCollapsed: false,
      });
    }
    if (readyList.length > 0) {
      lanes.push({
        id: "status:ready",
        label: "Ready & idle",
        kind: "status",
        tone: "muted",
        directory: null,
        items: readyList,
        defaultCollapsed: false,
      });
    }
    if (settledList.length > 0) {
      lanes.push({
        id: "status:settled",
        label: "Settled",
        kind: "status",
        tone: "success",
        directory: null,
        items: settledList,
        defaultCollapsed: filter !== "settled",
      });
    }
  } else {
    // Group by repository / location: Feature Root -> member dirs -> Adopted -> Linked
    const rootItems = items.filter((item) => item.origin === "root");
    if (rootItems.length > 0) {
      lanes.push({
        id: "repo:__root__",
        label: "Feature Root",
        kind: "repo",
        tone: "primary",
        directory: null,
        items: rootItems,
        defaultCollapsed: false,
      });
    }
    const dirOrder = [
      ...new Set([
        ...members.map((m) => m.directory),
        ...items.map((item) => item.directory).filter((d): d is string => d !== null),
      ]),
    ];
    for (const dir of dirOrder) {
      const dirItems = items.filter((item) => item.directory === dir);
      if (dirItems.length === 0) continue;
      lanes.push({
        id: `repo:${dir}`,
        label: dir,
        kind: "repo",
        tone: dirItems.some((c) => isUrgentStatus(c.status)) ? "warning" : "muted",
        directory: dir,
        items: dirItems,
        defaultCollapsed: false,
      });
    }
    const adoptedItems = items.filter((item) => item.origin === "adopted");
    if (adoptedItems.length > 0) {
      lanes.push({
        id: "repo:__adopted__",
        label: "Adopted worktrees",
        kind: "repo",
        tone: "muted",
        directory: null,
        items: adoptedItems,
        defaultCollapsed: false,
      });
    }
    const linkedItems = items.filter((item) => item.origin === "linked");
    if (linkedItems.length > 0) {
      lanes.push({
        id: "repo:__linked__",
        label: "Linked threads",
        kind: "repo",
        tone: "primary",
        directory: null,
        items: linkedItems,
        defaultCollapsed: false,
      });
    }
  }

  return {
    counts,
    nextNeedsYouId,
    lanes,
    items,
    allItems,
    activeCountByDirectory,
    pulse,
  };
}
