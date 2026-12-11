/**
 * Pure domain model for Harbor's Feature Hub "Threads" orchestration board.
 *
 * Aggregates every conversation belonging to a feature — physical root folder,
 * writable member worktrees, adopted external worktrees, and explicitly linked
 * external threads — into status/repo lanes, triage counters, per-repo active
 * counts for Delivery, and distinct Linked Workspaces summaries.
 *
 * Strictly pure TypeScript (no React or SDK runtime) so both frontend views
 * and unit/property tests share exact semantics.
 */
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";

import {
  resolveDefaultHubSection,
  resolveFeatureThreadMemberships,
  resolveHubSection,
  type FeatureHubSection,
  type FeatureThreadOrigin,
} from "./feature-membership.ts";
import {
  normalizeFeaturePath,
  type Feature,
  type FeatureAssignment,
  type FeatureMember,
} from "./features.ts";
import { threadDisplayTitle, threadIsWorking } from "./inbox.ts";
import type { WorkspacePullRequest } from "./pull-request.ts";
import { threadEnvironmentIds } from "./workspace.ts";

export {
  resolveDefaultHubSection,
  resolveHubSection,
  type FeatureHubSection,
  type FeatureThreadOrigin,
};

export type FeatureThreadStatusKind =
  | "failed"
  | "needs-you"
  | "working"
  | "unread"
  | "idle"
  | "settled";

export type FeatureThreadFilter =
  | "active"
  | "needs-you"
  | "working"
  | "idle"
  | "settled";

export type FeatureThreadGrouping = "status" | "repo";

export type FeatureThreadLaneTone =
  | "destructive"
  | "warning"
  | "primary"
  | "success"
  | "muted";

export interface FeatureThreadCardModel {
  readonly thread: PluginSidebarThread;
  readonly status: FeatureThreadStatusKind;
  readonly origin: FeatureThreadOrigin;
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
  readonly isLinked: boolean;
}

export interface FeatureThreadLane {
  readonly id: string;
  readonly label: string;
  readonly kind: FeatureThreadGrouping;
  readonly tone: FeatureThreadLaneTone;
  readonly directory: string | null;
  readonly items: readonly FeatureThreadCardModel[];
  readonly defaultCollapsed: boolean;
  /** Aggregate uncommitted line delta for repo lanes when uniquely known. */
  readonly changes?: {
    readonly insertions: number;
    readonly deletions: number;
  } | null;
}

export interface FeatureRepoThreadSummary {
  readonly total: number;
  readonly needsYou: number;
  readonly working: number;
  readonly leadThreadId: string | null;
}

export interface FeatureLinkedWorkspaceSummary {
  readonly environmentId: string;
  readonly projectId: string;
  readonly projectName: string;
  readonly branchName: string | null;
  readonly path: string | null;
  readonly origin: "linked" | "adopted";
  readonly threadCount: number;
  readonly needsYouCount: number;
  readonly leadThreadId: string;
  readonly pullRequest: WorkspacePullRequest | null;
  readonly changes: {
    readonly insertions: number;
    readonly deletions: number;
  } | null;
}

export interface FeatureThreadBoardCounts {
  readonly active: number;
  readonly needsYou: number;
  readonly working: number;
  readonly idle: number;
  readonly settled: number;
}

export interface FeatureThreadBoardModel {
  readonly counts: FeatureThreadBoardCounts;
  readonly nextNeedsYouId: string | null;
  readonly lanes: readonly FeatureThreadLane[];
  readonly items: readonly FeatureThreadCardModel[];
  readonly allItems: readonly FeatureThreadCardModel[];
  readonly activeCountByDirectory: ReadonlyMap<string, FeatureRepoThreadSummary>;
  readonly linkedWorkspaces: readonly FeatureLinkedWorkspaceSummary[];
}

export interface FeatureThreadBoardInput {
  readonly feature: Feature;
  readonly members: readonly FeatureMember[];
  readonly adoptions: FeatureAssignment;
  /** Explicit threadId -> featureId links for external threads in this feature. */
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
  readonly filter?: FeatureThreadFilter;
  readonly grouping?: FeatureThreadGrouping;
  readonly directoryFilter?: string | null;
  readonly activeThreadId?: string | null;
}

const STATUS_PRIORITY: Readonly<Record<FeatureThreadStatusKind, number>> = {
  failed: 0,
  "needs-you": 1,
  working: 2,
  unread: 3,
  idle: 4,
  settled: 5,
};

export function classifyFeatureThreadStatus(
  thread: PluginSidebarThread,
  isSettled = false,
): FeatureThreadStatusKind {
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

function isUrgentStatus(status: FeatureThreadStatusKind): boolean {
  return status === "failed" || status === "needs-you";
}

function compareCards(a: FeatureThreadCardModel, b: FeatureThreadCardModel): number {
  const rankDiff = STATUS_PRIORITY[a.status] - STATUS_PRIORITY[b.status];
  if (rankDiff !== 0) return rankDiff;
  if (b.thread.updatedAt !== a.thread.updatedAt) {
    return b.thread.updatedAt - a.thread.updatedAt;
  }
  return a.thread.id.localeCompare(b.thread.id);
}

function matchesFilter(
  card: FeatureThreadCardModel,
  filter: FeatureThreadFilter,
): boolean {
  switch (filter) {
    case "active":
      return card.status !== "settled";
    case "needs-you":
      return isUrgentStatus(card.status);
    case "working":
      return card.status === "working";
    case "idle":
      return card.status === "unread" || card.status === "idle";
    case "settled":
      return card.status === "settled";
  }
}

function locationLabelOf(input: {
  readonly origin: FeatureThreadOrigin;
  readonly directory: string | null;
  readonly thread: PluginSidebarThread;
  readonly projectNames: ReadonlyMap<string, string>;
}): string {
  switch (input.origin) {
    case "member":
      return input.directory ?? "Repository";
    case "root":
      return "Feature Root";
    case "adopted":
      return (
        input.projectNames.get(input.thread.projectId) ??
        input.thread.environment?.name ??
        "Adopted"
      );
    case "linked":
      return input.projectNames.get(input.thread.projectId) ?? "External";
  }
}

export function buildFeatureThreadBoard(
  input: FeatureThreadBoardInput,
): FeatureThreadBoardModel {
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
  const filter = input.filter ?? "active";
  const grouping = input.grouping ?? "status";
  const directoryFilter =
    typeof input.directoryFilter === "string" && input.directoryFilter.trim().length > 0
      ? input.directoryFilter.trim()
      : null;

  const threadById = new Map<string, PluginSidebarThread>();
  for (const thread of threads) {
    threadById.set(thread.id, thread);
  }

  const memberships = resolveFeatureThreadMemberships({
    feature,
    members,
    adoptions,
    threadLinks,
    threads: threads.map((thread) => {
      const envIds = threadEnvironmentIds(thread);
      const envId = envIds[0] ?? null;
      const envPath =
        thread.environment?.path ??
        (envId !== null ? (workspacePaths[envId]?.path ?? null) : null);
      const extraEnvironments =
        envIds.length > 1
          ? envIds.slice(1).map((extraId) => ({
              environmentId: extraId,
              environmentPath: workspacePaths[extraId]?.path ?? null,
            }))
          : undefined;
      return {
        id: thread.id,
        parentThreadId: thread.parentThreadId,
        environmentId: envId,
        environmentPath: envPath,
        ...(extraEnvironments === undefined ? {} : { extraEnvironments }),
        isHidden: thread.isHidden,
      };
    }),
  });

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

  const allItems: FeatureThreadCardModel[] = [];
  for (const [threadId, membership] of memberships) {
    const thread = threadById.get(threadId);
    if (thread === undefined) continue;
    const envIds = threadEnvironmentIds(thread);
    const parent =
      thread.parentThreadId !== null
        ? (threadById.get(thread.parentThreadId) ?? null)
        : null;
    const status = classifyFeatureThreadStatus(
      thread,
      settledThreadIds.has(thread.id),
    );
    const pullRequest =
      envIds
        .map((id) => workspacePullRequests.get(id))
        .find((pr) => pr !== undefined) ?? null;
    allItems.push({
      thread,
      status,
      origin: membership.origin,
      locationLabel: locationLabelOf({
        origin: membership.origin,
        directory: membership.directory,
        thread,
        projectNames,
      }),
      directory: membership.directory,
      projectName: projectNames.get(thread.projectId) ?? null,
      branchName: thread.environment?.branchName ?? null,
      parentThreadId: thread.parentThreadId,
      parentTitle: parent ? threadDisplayTitle(parent) : null,
      childCount: childCountByParent.get(thread.id) ?? 0,
      depth: depthOf(thread.id),
      pullRequest,
      isLinked: membership.isLinked,
    });
  }

  allItems.sort(compareCards);

  const counts: FeatureThreadBoardCounts = {
    active: allItems.filter((item) => item.status !== "settled").length,
    needsYou: allItems.filter((item) => isUrgentStatus(item.status)).length,
    working: allItems.filter((item) => item.status === "working").length,
    idle: allItems.filter(
      (item) => item.status === "unread" || item.status === "idle",
    ).length,
    settled: allItems.filter((item) => item.status === "settled").length,
  };

  const urgentItems = allItems.filter((item) => isUrgentStatus(item.status));
  const nextNeedsYouId =
    urgentItems.find((item) => item.thread.id !== activeThreadId)?.thread.id ??
    urgentItems[0]?.thread.id ??
    null;

  // Per-repo active thread summaries for cross-linking with Delivery.
  const byDirBuckets = new Map<string, FeatureThreadCardModel[]>();
  for (const item of allItems) {
    if (item.directory === null || item.status === "settled") continue;
    const bucket = byDirBuckets.get(item.directory) ?? [];
    bucket.push(item);
    byDirBuckets.set(item.directory, bucket);
  }
  const activeCountByDirectory = new Map<string, FeatureRepoThreadSummary>();
  for (const [directory, bucket] of byDirBuckets) {
    const sorted = [...bucket].sort(compareCards);
    activeCountByDirectory.set(directory, {
      total: sorted.length,
      needsYou: sorted.filter((c) => isUrgentStatus(c.status)).length,
      working: sorted.filter((c) => c.status === "working").length,
      leadThreadId: sorted[0]?.thread.id ?? null,
    });
  }

  // Distinct external workspaces referenced by linked/adopted threads (powers Delivery).
  const memberRepoPaths = new Set(
    members.map((member) => normalizeFeaturePath(member.path)),
  );
  const linkedWorkspaceBuckets = new Map<
    string,
    {
      environmentId: string;
      projectId: string;
      projectName: string;
      branchName: string | null;
      path: string | null;
      origin: "linked" | "adopted";
      items: FeatureThreadCardModel[];
    }
  >();
  for (const item of allItems) {
    if (item.origin !== "linked" && item.origin !== "adopted") continue;
    const envIds = threadEnvironmentIds(item.thread);
    for (const envId of envIds) {
      const envPath =
        (item.thread.environment?.id === envId
          ? item.thread.environment.path
          : null) ??
        workspacePaths[envId]?.path ??
        null;
      if (
        envPath !== null &&
        memberRepoPaths.has(normalizeFeaturePath(envPath))
      ) {
        continue;
      }
      const existing = linkedWorkspaceBuckets.get(envId);
      if (existing !== undefined) {
        existing.items.push(item);
        if (item.origin === "adopted") existing.origin = "adopted";
        if (existing.branchName === null && item.branchName !== null) {
          existing.branchName = item.branchName;
        }
      } else {
        linkedWorkspaceBuckets.set(envId, {
          environmentId: envId,
          projectId: item.thread.projectId,
          projectName:
            item.projectName ??
            item.thread.environment?.name ??
            item.locationLabel,
          branchName: item.branchName,
          path: envPath,
          origin: item.origin,
          items: [item],
        });
      }
    }
  }
  const linkedWorkspaces: FeatureLinkedWorkspaceSummary[] = [
    ...linkedWorkspaceBuckets.values(),
  ]
    .flatMap((bucket): FeatureLinkedWorkspaceSummary[] => {
      const sorted = [...bucket.items].sort(compareCards);
      const activeInBucket = sorted.filter((c) => c.status !== "settled");
      const lead = activeInBucket[0] ?? sorted[0];
      if (lead === undefined) return [];
      return [
        {
          environmentId: bucket.environmentId,
          projectId: bucket.projectId,
          projectName: bucket.projectName,
          branchName: bucket.branchName,
          path: bucket.path,
          origin: bucket.origin,
          threadCount:
            activeInBucket.length > 0 ? activeInBucket.length : sorted.length,
          needsYouCount: sorted.filter((c) => isUrgentStatus(c.status)).length,
          leadThreadId: lead.thread.id,
          pullRequest: workspacePullRequests.get(bucket.environmentId) ?? null,
          changes: workspaceChanges.get(bucket.environmentId) ?? null,
        },
      ];
    })
    .sort((a, b) =>
      b.needsYouCount - a.needsYouCount ||
      b.threadCount - a.threadCount ||
      a.projectName.localeCompare(b.projectName),
    );

  // Filtered view items: `matchesFilter` is the single truth across both groupings.
  const items = allItems.filter((item) => {
    if (directoryFilter !== null && item.directory !== directoryFilter) {
      return false;
    }
    return matchesFilter(item, filter);
  });

  const laneChangesFor = (
    laneItems: readonly FeatureThreadCardModel[],
  ): { readonly insertions: number; readonly deletions: number } | null => {
    const envIds = new Set<string>();
    for (const item of laneItems) {
      for (const envId of threadEnvironmentIds(item.thread)) {
        envIds.add(envId);
      }
    }
    if (envIds.size !== 1) return null;
    const onlyEnvId = [...envIds][0];
    if (onlyEnvId === undefined) return null;
    const delta = workspaceChanges.get(onlyEnvId) ?? null;
    if (delta === null || (delta.insertions === 0 && delta.deletions === 0)) {
      return null;
    }
    return delta;
  };

  const lanes: FeatureThreadLane[] = [];
  if (grouping === "status") {
    const urgent = items.filter((item) => isUrgentStatus(item.status));
    const activeWorking = items.filter((item) => item.status === "working");
    const idleList = items.filter(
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
    if (idleList.length > 0) {
      lanes.push({
        id: "status:idle",
        label: "Idle",
        kind: "status",
        tone: "muted",
        directory: null,
        items: idleList,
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
        defaultCollapsed: false,
      });
    }
  } else {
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
        changes: laneChangesFor(dirItems),
      });
    }
    const adoptedItems = items.filter((item) => item.origin === "adopted");
    if (adoptedItems.length > 0) {
      lanes.push({
        id: "repo:__adopted__",
        label: "Adopted workspaces",
        kind: "repo",
        tone: "muted",
        directory: null,
        items: adoptedItems,
        defaultCollapsed: false,
        changes: laneChangesFor(adoptedItems),
      });
    }
    const linkedItems = items.filter((item) => item.origin === "linked");
    if (linkedItems.length > 0) {
      lanes.push({
        id: "repo:__linked__",
        label: "Linked threads",
        kind: "repo",
        tone: "muted",
        directory: null,
        items: linkedItems,
        defaultCollapsed: false,
        changes: laneChangesFor(linkedItems),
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
    linkedWorkspaces,
  };
}
