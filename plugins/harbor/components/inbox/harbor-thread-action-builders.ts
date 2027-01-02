/**
 * Pure builders for Harbor's 6 universal `experimental_threadAction`
 * registrations (`harbor-copy-id`, `harbor-feature-hub`, `harbor-feature-link`,
 * `harbor-snooze-tomorrow`, `harbor-settle`, `harbor-wake`).
 *
 * Kept strictly free of React, SDK runtime imports, `@/` path aliases, `zod`,
 * and browser clipboard globals so Node tests import it directly with
 * `--experimental-strip-types`.
 */
import { resolveThreadFeatureMembership } from "../../lib/domain/feature-membership.ts";
import type {
  Feature,
  FeatureAssignment,
  FeatureMember,
} from "../../lib/domain/features.ts";
import { threadIsWorking } from "../../lib/domain/inbox.ts";
import {
  canPark,
  parkedFromRow,
  resolveShelf,
  resolveSnoozePresets,
  type ThreadActivitySignals,
  type ThreadLifecycleRow,
} from "../../lib/domain/lifecycle.ts";
import { threadHasAttentionSignal } from "../../lib/domain/rollup.ts";
import {
  openTabWithRetry,
  type OpenTabRetryOptions,
} from "../captain/captain-thread-action-builders.ts";
import { resolveThreadFeature } from "../feature-hub/hub-tab-ref.ts";

export const SETTLE_BLOCK_PINNED = "Pinned conversations stay open";
export const SETTLE_BLOCK_SOLE_TAB = "Keep at least one conversation open";
export const PARK_BLOCK_SELF = "Thread is working or waiting";
export const PARK_BLOCK_LOCAL_SUBTHREAD =
  "Active subthread is working or waiting";
export const PARK_BLOCK_EXTERNAL_SUBTHREAD =
  "Active subthread in another workspace is working or waiting";

export const FEATURE_HUB_PENDING_OPEN_TTL_MS = 3_000;

export type OpenFeatureHubTabFn = () => boolean | Promise<boolean> | undefined;

export interface PendingFeatureHubOpen {
  readonly threadId: string;
  readonly expiresAt: number;
}

export interface WorkspaceSettleTabGuardView {
  readonly isPinned: boolean;
  readonly isSoleTab: boolean;
}

export interface HarborThreadActionTarget {
  readonly id: string;
  readonly projectId: string;
  readonly parentThreadId: string | null;
  readonly archivedAt: number | null;
  readonly status?: string;
  readonly environment: {
    readonly id: string;
    readonly path: string | null;
  } | null;
}

export interface HarborThreadActivity {
  readonly workflows: number;
  readonly backgroundAgents: number;
  readonly backgroundCommands: number;
  readonly planMode: number;
}

export interface HarborThreadWorkspaceSubject {
  readonly id: string;
  readonly projectId: string;
  readonly providerId?: string;
  readonly environment: {
    readonly id: string | null;
    readonly path: string | null;
  } | null;
  readonly experimental_workEnvironmentIds?: readonly string[];
}

export interface HarborThreadSnapshot extends HarborThreadWorkspaceSubject {
  readonly parentThreadId: string | null;
  readonly isArchived: boolean;
  readonly isHidden?: boolean;
  readonly hasPendingInteraction: boolean;
  readonly indicator: string;
  readonly activity: HarborThreadActivity;
  readonly isUnread?: boolean;
  readonly latestAttentionAt?: number;
}

export interface HarborThreadActionData {
  readonly hasBbContext: boolean;
  readonly focusedThreadId: string | null;
  readonly now: number;
  readonly threadById: ReadonlyMap<string, HarborThreadSnapshot>;
  readonly allChildrenByParent: ReadonlyMap<
    string,
    readonly HarborThreadSnapshot[]
  >;
  readonly lifecycleRows: ReadonlyMap<string, ThreadLifecycleRow>;
  readonly features: readonly Feature[];
  readonly members: readonly FeatureMember[];
  readonly adoptions: FeatureAssignment;
  readonly threadLinks: Readonly<Record<string, string>>;
  readonly environmentPathById?: ReadonlyMap<string, string>;
  readonly workspaceKeyOfThread?: (
    thread: HarborThreadWorkspaceSubject,
  ) => string;
  readonly ownerProjectIdOfThread?: (
    thread: HarborThreadWorkspaceSubject,
  ) => string;
  readonly getWorkspaceTabGuard?: (
    threadId: string,
  ) => WorkspaceSettleTabGuardView | null;
  readonly copyThreadId: (threadId: string) => void;
  readonly navigateToThread: (threadId: string) => void;
  readonly onScheduleFeatureHubOpen?: (threadId: string) => void;
  readonly onLinkThreadToFeature: (threadId: string, featureId: string) => void;
  readonly onUnlinkThreadFromFeature: (threadId: string) => void;
  readonly onSnoozeThread: (threadId: string, snoozedUntil: number) => void;
  readonly onSettleThread: (threadId: string) => void;
  readonly onUnsnoozeThread: (threadId: string) => void;
  readonly onUnsettleThread: (threadId: string) => void;
  readonly resolveTomorrowSnooze?: () => number | null;
}

export interface HarborEvaluatedThreadAction {
  readonly label: string;
  readonly detail?: string;
  readonly icon: string;
  readonly variant?: "default" | "destructive";
  readonly disabled?: boolean;
  readonly choices?: {
    readonly heading?: string;
    readonly items: readonly {
      readonly id: string;
      readonly label: string;
      readonly icon?: string;
    }[];
  };
  readonly run: (input: {
    readonly value?: string;
    readonly requestRename: (threadId: string) => void;
  }) => void | Promise<void>;
}

const NOOP_RUN = () => {};

/**
 * Indexes all threads by ID and parent ID without dropping ordinary archived
 * intermediate nodes, so descendant traversal bridges across archived, settled,
 * snoozed, and hidden middle nodes to reach live grandchildren.
 */
export function buildThreadActionLookupMaps<T extends HarborThreadSnapshot>(
  threads: readonly T[],
  _lifecycleRows?: ReadonlyMap<string, ThreadLifecycleRow>,
): {
  readonly threadById: Map<string, T>;
  readonly allChildrenByParent: Map<string, T[]>;
} {
  const threadById = new Map<string, T>();
  const allChildrenByParent = new Map<string, T[]>();
  for (const thread of threads) {
    threadById.set(thread.id, thread);
    if (thread.parentThreadId === null) continue;
    const bucket = allChildrenByParent.get(thread.parentThreadId);
    if (bucket === undefined) {
      allChildrenByParent.set(thread.parentThreadId, [thread]);
    } else {
      bucket.push(thread);
    }
  }
  return { threadById, allChildrenByParent };
}

let pendingFeatureHubOpenState: PendingFeatureHubOpen | null = null;
const pendingFeatureHubListeners = new Set<() => void>();

function notifyPendingFeatureHubListeners(): void {
  for (const listener of pendingFeatureHubListeners) listener();
}

export function getPendingFeatureHubOpen(): PendingFeatureHubOpen | null {
  return pendingFeatureHubOpenState;
}

export function subscribePendingFeatureHubOpen(
  listener: () => void,
): () => void {
  pendingFeatureHubListeners.add(listener);
  return () => {
    pendingFeatureHubListeners.delete(listener);
  };
}

export function requestPendingFeatureHubOpen(
  threadId: string,
  now: number = Date.now(),
  ttlMs: number = FEATURE_HUB_PENDING_OPEN_TTL_MS,
): PendingFeatureHubOpen {
  const next: PendingFeatureHubOpen = { threadId, expiresAt: now + ttlMs };
  pendingFeatureHubOpenState = next;
  notifyPendingFeatureHubListeners();
  return next;
}

/**
 * Atomically inspects and consumes the pending Feature Hub open request when
 * `threadId` matches and the TTL has not elapsed. Unmatched panes leave the
 * pending request intact so only the target thread pane consumes it.
 */
export function consumePendingFeatureHubOpen(
  threadId: string,
  now: number = Date.now(),
): "idle" | "unmatched" | "expired" | "consumed" {
  const pending = pendingFeatureHubOpenState;
  if (pending === null) return "idle";
  if (now > pending.expiresAt) {
    pendingFeatureHubOpenState = null;
    notifyPendingFeatureHubListeners();
    return "expired";
  }
  if (pending.threadId !== threadId) {
    return "unmatched";
  }
  pendingFeatureHubOpenState = null;
  notifyPendingFeatureHubListeners();
  return "consumed";
}

export function clearPendingFeatureHubOpen(
  expected?: PendingFeatureHubOpen,
): void {
  if (pendingFeatureHubOpenState === null) return;
  if (expected !== undefined && pendingFeatureHubOpenState !== expected) return;
  pendingFeatureHubOpenState = null;
  notifyPendingFeatureHubListeners();
}

function defaultTomorrowSnooze(): number | null {
  const preset = resolveSnoozePresets(new Date()).find(
    (candidate) => candidate.id === "tomorrow",
  );
  return preset === undefined ? null : preset.snoozedUntil;
}

function defaultWorkspaceKey(thread: HarborThreadWorkspaceSubject): string {
  const path = thread.environment?.path?.trim();
  if (path !== undefined && path.length > 0) return `path:${path}`;
  const envId = thread.environment?.id;
  if (envId !== null && envId !== undefined && envId.length > 0) {
    return `environment:${envId}`;
  }
  return `__no_workspace__:${thread.projectId}`;
}

function resolveEnvironmentContext(
  thread: HarborThreadActionTarget,
  data: HarborThreadActionData,
): {
  readonly environmentId: string | null;
  readonly environmentPath: string | null;
} {
  const snapshot = data.threadById.get(thread.id);
  const environmentId =
    thread.environment?.id ?? snapshot?.environment?.id ?? null;
  const environmentPath =
    thread.environment?.path ??
    snapshot?.environment?.path ??
    (environmentId !== null
      ? (data.environmentPathById?.get(environmentId) ?? null)
      : null);
  return { environmentId, environmentPath };
}

function isFallbackStatusWorking(status: string | undefined): boolean {
  return status === "active" || status === "starting" || status === "stopping";
}

function signalsForSnapshot(
  snapshot: HarborThreadSnapshot,
): ThreadActivitySignals {
  return {
    hasPendingInteraction:
      snapshot.hasPendingInteraction ||
      snapshot.indicator === "waiting-for-input",
    isWorking: threadIsWorking(
      snapshot as Parameters<typeof threadIsWorking>[0],
    ),
    isUnread: snapshot.isUnread ?? false,
    latestAttentionAt: snapshot.latestAttentionAt ?? 0,
  };
}

function signalsForTarget(
  thread: Pick<HarborThreadActionTarget, "id" | "status">,
  data: Pick<HarborThreadActionData, "threadById">,
): ThreadActivitySignals {
  const snapshot = data.threadById.get(thread.id);
  if (snapshot !== undefined) return signalsForSnapshot(snapshot);
  return {
    hasPendingInteraction: false,
    isWorking: isFallbackStatusWorking(thread.status),
    isUnread: false,
    latestAttentionAt: 0,
  };
}

function isSurfacedSnapshot(
  snapshot: HarborThreadSnapshot,
  focusedThreadId: string | null,
): boolean {
  if (!snapshot.isHidden) return true;
  if (focusedThreadId !== null && snapshot.id === focusedThreadId) return true;
  return threadHasAttentionSignal({
    indicator: snapshot.indicator,
    hasPendingInteraction: snapshot.hasPendingInteraction,
    isUnread: snapshot.isUnread ?? false,
    activity: snapshot.activity,
    updatedAt: 0,
  } as Parameters<typeof threadHasAttentionSignal>[0]);
}

function disabledSettleAction(detail: string): HarborEvaluatedThreadAction {
  return {
    label: "Settle thread",
    icon: "Archive",
    disabled: true,
    detail,
    run: NOOP_RUN,
  };
}

function inspectDescendantParkBlockers(
  thread: HarborThreadActionTarget,
  data: HarborThreadActionData,
): {
  readonly hasDirectSameWorkspaceBlocker: boolean;
  readonly hasBridgedSameWorkspaceBlocker: boolean;
  readonly hasExternalWorkspaceBlocker: boolean;
} {
  const workspaceKeyOf = data.workspaceKeyOfThread ?? defaultWorkspaceKey;
  const projectIdOf =
    data.ownerProjectIdOfThread ??
    ((candidate: HarborThreadWorkspaceSubject) => candidate.projectId);
  const selfSubject: HarborThreadWorkspaceSubject =
    data.threadById.get(thread.id) ?? thread;
  const selfWorkspaceKey = workspaceKeyOf(selfSubject);
  const selfProjectId = projectIdOf(selfSubject);

  const visited = new Set<string>([thread.id]);
  const stack: Array<{
    readonly parentId: string;
    readonly directLocalChain: boolean;
  }> = [{ parentId: thread.id, directLocalChain: true }];
  let hasDirectSameWorkspaceBlocker = false;
  let hasBridgedSameWorkspaceBlocker = false;
  let hasExternalWorkspaceBlocker = false;

  while (stack.length > 0 && !hasDirectSameWorkspaceBlocker) {
    const frame = stack.pop();
    if (frame === undefined) continue;
    const children = data.allChildrenByParent.get(frame.parentId);
    if (children === undefined || children.length === 0) continue;

    for (const child of children) {
      if (visited.has(child.id)) continue;
      visited.add(child.id);

      const childSameWorkspace =
        projectIdOf(child) === selfProjectId &&
        workspaceKeyOf(child) === selfWorkspaceKey;
      const childSignals = signalsForSnapshot(child);
      const childLifecycleRow = data.lifecycleRows.get(child.id);
      const childParked =
        childLifecycleRow === undefined ? null : parkedFromRow(childLifecycleRow);
      const childIsOrdinaryArchived = child.isArchived && childParked === null;
      const childShelf = resolveShelf(childLifecycleRow, childSignals, data.now);
      const childLiveDirectLocal =
        frame.directLocalChain &&
        childSameWorkspace &&
        !childIsOrdinaryArchived &&
        childShelf === "active" &&
        isSurfacedSnapshot(child, data.focusedThreadId);

      // Always traverse through intermediate settled, snoozed, hidden, or
      // archived descendants so live grandchildren remain reachable.
      stack.push({
        parentId: child.id,
        directLocalChain: childLiveDirectLocal,
      });

      if (childIsOrdinaryArchived || canPark(childSignals)) continue;

      if (childSameWorkspace) {
        if (frame.directLocalChain) {
          hasDirectSameWorkspaceBlocker = true;
          break;
        }
        hasBridgedSameWorkspaceBlocker = true;
      } else {
        hasExternalWorkspaceBlocker = true;
      }
    }
  }

  return {
    hasDirectSameWorkspaceBlocker,
    hasBridgedSameWorkspaceBlocker,
    hasExternalWorkspaceBlocker,
  };
}

export function buildHarborCopyIdThreadAction({
  thread,
  data,
}: {
  readonly thread: Pick<HarborThreadActionTarget, "id">;
  readonly data: Pick<HarborThreadActionData, "copyThreadId">;
}): HarborEvaluatedThreadAction {
  return {
    label: "Copy thread ID",
    icon: "Copy",
    run: () => data.copyThreadId(thread.id),
  };
}

export function buildHarborFeatureHubThreadAction({
  thread,
  data,
  openFeatureHubTab,
  navigateToThread,
  openTabRetryOptions,
}: {
  readonly thread: HarborThreadActionTarget;
  readonly data: HarborThreadActionData;
  readonly openFeatureHubTab?: OpenFeatureHubTabFn;
  readonly navigateToThread?: (threadId: string) => void;
  readonly openTabRetryOptions?: OpenTabRetryOptions;
}): HarborEvaluatedThreadAction | null {
  const lifecycleRow = data.lifecycleRows.get(thread.id);
  const isParked = lifecycleRow !== undefined && parkedFromRow(lifecycleRow) !== null;
  if (thread.archivedAt !== null && !isParked) {
    return null;
  }

  const { environmentId, environmentPath } = resolveEnvironmentContext(
    thread,
    data,
  );
  const feature = resolveThreadFeature({
    threadId: thread.id,
    environmentId,
    environmentPath,
    features: data.features,
    members: data.members,
    adoptions: data.adoptions,
    threadLinks: data.threadLinks,
  });
  if (feature === null || feature.state === "archived") return null;

  return {
    label: `Open ${feature.name} Hub`,
    icon: "Layers",
    run: () => {
      const needsNavigate =
        data.hasBbContext && data.focusedThreadId !== thread.id;
      if (needsNavigate) {
        (data.onScheduleFeatureHubOpen ?? requestPendingFeatureHubOpen)(
          thread.id,
        );
        (navigateToThread ?? data.navigateToThread)(thread.id);
        return;
      }
      if (openFeatureHubTab !== undefined) {
        openTabWithRetry(openFeatureHubTab, openTabRetryOptions);
      }
    },
  };
}

export function buildHarborFeatureLinkThreadAction({
  thread,
  data,
}: {
  readonly thread: HarborThreadActionTarget;
  readonly data: HarborThreadActionData;
}): HarborEvaluatedThreadAction | null {
  if (thread.archivedAt !== null) return null;

  const { environmentId, environmentPath } = resolveEnvironmentContext(
    thread,
    data,
  );
  const membership = resolveThreadFeatureMembership({
    threadId: thread.id,
    environmentId,
    environmentPath,
    features: data.features,
    members: data.members,
    adoptions: data.adoptions,
    threadLinks: data.threadLinks,
  });

  if (membership !== null) {
    if (!membership.isLinked) return null;
    return {
      label: `Unlink from ${membership.feature.name}`,
      icon: "CircleX",
      run: () => data.onUnlinkThreadFromFeature(thread.id),
    };
  }

  const adoptableFeatures = data.features.filter(
    (feature) => feature.state !== "archived",
  );
  if (adoptableFeatures.length === 0) return null;

  return {
    label: "Link to Feature",
    icon: "Layers",
    choices: {
      heading: "Link to Feature",
      items: adoptableFeatures.map((feature) => ({
        id: feature.id,
        label: feature.name,
        icon: "Layers",
      })),
    },
    run: ({ value }) => {
      if (value !== undefined && value.length > 0) {
        data.onLinkThreadToFeature(thread.id, value);
      }
    },
  };
}

export function buildHarborSnoozeThreadAction({
  thread,
  data,
}: {
  readonly thread: HarborThreadActionTarget;
  readonly data: HarborThreadActionData;
}): HarborEvaluatedThreadAction | null {
  const signals = signalsForTarget(thread, data);
  const shelf = resolveShelf(
    data.lifecycleRows.get(thread.id),
    signals,
    data.now,
  );
  if (thread.archivedAt !== null || shelf !== "active") {
    return null;
  }

  if (!canPark(signals)) {
    return {
      label: "Snooze until tomorrow",
      icon: "Clock",
      disabled: true,
      detail: PARK_BLOCK_SELF,
      run: NOOP_RUN,
    };
  }

  const { hasDirectSameWorkspaceBlocker } = inspectDescendantParkBlockers(
    thread,
    data,
  );
  if (hasDirectSameWorkspaceBlocker) {
    return {
      label: "Snooze until tomorrow",
      icon: "Clock",
      disabled: true,
      detail: PARK_BLOCK_LOCAL_SUBTHREAD,
      run: NOOP_RUN,
    };
  }

  return {
    label: "Snooze until tomorrow",
    icon: "Clock",
    run: () => {
      const snoozedUntil = (
        data.resolveTomorrowSnooze ?? defaultTomorrowSnooze
      )();
      if (snoozedUntil !== null) {
        data.onSnoozeThread(thread.id, snoozedUntil);
      }
    },
  };
}

export function buildHarborSettleThreadAction({
  thread,
  data,
}: {
  readonly thread: HarborThreadActionTarget;
  readonly data: HarborThreadActionData;
}): HarborEvaluatedThreadAction | null {
  const signals = signalsForTarget(thread, data);
  const shelf = resolveShelf(
    data.lifecycleRows.get(thread.id),
    signals,
    data.now,
  );
  if (thread.archivedAt !== null || shelf !== "active") {
    return null;
  }

  const tabGuard = data.getWorkspaceTabGuard?.(thread.id) ?? null;
  if (tabGuard?.isPinned === true) {
    return disabledSettleAction(SETTLE_BLOCK_PINNED);
  }

  if (!canPark(signals)) {
    return disabledSettleAction(PARK_BLOCK_SELF);
  }

  const {
    hasDirectSameWorkspaceBlocker,
    hasBridgedSameWorkspaceBlocker,
    hasExternalWorkspaceBlocker,
  } = inspectDescendantParkBlockers(thread, data);
  if (hasDirectSameWorkspaceBlocker || hasBridgedSameWorkspaceBlocker) {
    return disabledSettleAction(PARK_BLOCK_LOCAL_SUBTHREAD);
  }
  if (hasExternalWorkspaceBlocker) {
    return disabledSettleAction(PARK_BLOCK_EXTERNAL_SUBTHREAD);
  }

  if (tabGuard?.isSoleTab === true) {
    return disabledSettleAction(SETTLE_BLOCK_SOLE_TAB);
  }

  return {
    label: "Settle thread",
    icon: "Archive",
    run: () => data.onSettleThread(thread.id),
  };
}

export function buildHarborWakeThreadAction({
  thread,
  data,
}: {
  readonly thread: Pick<HarborThreadActionTarget, "id" | "archivedAt" | "status">;
  readonly data: Pick<
    HarborThreadActionData,
    | "lifecycleRows"
    | "threadById"
    | "now"
    | "onUnsnoozeThread"
    | "onUnsettleThread"
  >;
}): HarborEvaluatedThreadAction | null {
  const row = data.lifecycleRows.get(thread.id);
  if (row === undefined) return null;
  const parked = parkedFromRow(row);
  if (parked === null) return null;

  const signals = signalsForTarget(thread, data);
  const shelf = resolveShelf(row, signals, data.now);
  if (shelf === "active" && thread.archivedAt === null) {
    return null;
  }

  if (parked.kind === "snoozed") {
    return {
      label: "Wake thread",
      icon: "Clock",
      run: () => data.onUnsnoozeThread(thread.id),
    };
  }
  return {
    label: "Un-settle thread",
    icon: "ArchiveRestore",
    run: () => data.onUnsettleThread(thread.id),
  };
}
