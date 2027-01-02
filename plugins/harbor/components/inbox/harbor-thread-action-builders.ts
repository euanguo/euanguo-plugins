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
  resolveSnoozePresets,
  type ThreadLifecycleRow,
} from "../../lib/domain/lifecycle.ts";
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
  readonly focusedThreadId: string | null;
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
  readonly settleBlockReason?: (threadId: string) => string | null;
  readonly copyThreadId: (threadId: string) => void;
  readonly navigateToThread: (threadId: string) => void;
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

function isParkedLifecycleRow(row: ThreadLifecycleRow | undefined): boolean {
  return row !== undefined && (row.snoozedUntil !== null || row.settledAt !== null);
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

function canParkSnapshot(snapshot: HarborThreadSnapshot): boolean {
  return canPark({
    hasPendingInteraction: snapshot.hasPendingInteraction,
    isWorking: threadIsWorking(
      snapshot as Parameters<typeof threadIsWorking>[0],
    ),
    isUnread: snapshot.isUnread ?? false,
    latestAttentionAt: snapshot.latestAttentionAt ?? 0,
  });
}

function isFallbackStatusWorking(status: string | undefined): boolean {
  return status === "active" || status === "starting" || status === "stopping";
}

function canParkTarget(
  thread: HarborThreadActionTarget,
  data: HarborThreadActionData,
): boolean {
  const selfSnapshot = data.threadById.get(thread.id);
  return selfSnapshot !== undefined
    ? canParkSnapshot(selfSnapshot)
    : !isFallbackStatusWorking(thread.status);
}

function inspectDescendantParkBlockers(
  thread: HarborThreadActionTarget,
  data: HarborThreadActionData,
): {
  readonly hasSameWorkspaceBlocker: boolean;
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
  const stack: string[] = [thread.id];
  let hasSameWorkspaceBlocker = false;
  let hasExternalWorkspaceBlocker = false;

  while (stack.length > 0 && !hasSameWorkspaceBlocker) {
    const parentId = stack.pop();
    if (parentId === undefined) continue;
    const children = data.allChildrenByParent.get(parentId);
    if (children === undefined || children.length === 0) continue;

    for (const child of children) {
      if (visited.has(child.id)) continue;
      visited.add(child.id);
      // Always traverse through intermediate settled, snoozed, hidden, or
      // archived descendants so live grandchildren remain reachable.
      stack.push(child.id);

      const isOrdinaryArchived =
        child.isArchived && !isParkedLifecycleRow(data.lifecycleRows.get(child.id));
      if (isOrdinaryArchived) continue;
      if (canParkSnapshot(child)) continue;

      const sameWorkspace =
        projectIdOf(child) === selfProjectId &&
        workspaceKeyOf(child) === selfWorkspaceKey;
      if (sameWorkspace) {
        hasSameWorkspaceBlocker = true;
        break;
      }
      hasExternalWorkspaceBlocker = true;
    }
  }

  return { hasSameWorkspaceBlocker, hasExternalWorkspaceBlocker };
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
  openTabRetryOptions,
}: {
  readonly thread: HarborThreadActionTarget;
  readonly data: HarborThreadActionData;
  readonly openFeatureHubTab?: () => boolean | Promise<boolean> | undefined;
  readonly openTabRetryOptions?: OpenTabRetryOptions;
}): HarborEvaluatedThreadAction | null {
  if (
    thread.archivedAt !== null &&
    !isParkedLifecycleRow(data.lifecycleRows.get(thread.id))
  ) {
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
      if (data.focusedThreadId !== null && data.focusedThreadId !== thread.id) {
        data.navigateToThread(thread.id);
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
  if (
    thread.archivedAt !== null ||
    isParkedLifecycleRow(data.lifecycleRows.get(thread.id))
  ) {
    return null;
  }

  if (!canParkTarget(thread, data)) {
    return {
      label: "Snooze until tomorrow",
      icon: "Clock",
      disabled: true,
      detail: PARK_BLOCK_SELF,
      run: NOOP_RUN,
    };
  }

  const { hasSameWorkspaceBlocker } = inspectDescendantParkBlockers(
    thread,
    data,
  );
  if (hasSameWorkspaceBlocker) {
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
  if (
    thread.archivedAt !== null ||
    isParkedLifecycleRow(data.lifecycleRows.get(thread.id))
  ) {
    return null;
  }

  const workspaceBlock = data.settleBlockReason?.(thread.id) ?? null;
  if (workspaceBlock !== null) {
    return {
      label: "Settle thread",
      icon: "Archive",
      disabled: true,
      detail: workspaceBlock,
      run: NOOP_RUN,
    };
  }

  if (!canParkTarget(thread, data)) {
    return {
      label: "Settle thread",
      icon: "Archive",
      disabled: true,
      detail: PARK_BLOCK_SELF,
      run: NOOP_RUN,
    };
  }

  const { hasSameWorkspaceBlocker, hasExternalWorkspaceBlocker } =
    inspectDescendantParkBlockers(thread, data);
  if (hasSameWorkspaceBlocker) {
    return {
      label: "Settle thread",
      icon: "Archive",
      disabled: true,
      detail: PARK_BLOCK_LOCAL_SUBTHREAD,
      run: NOOP_RUN,
    };
  }
  if (hasExternalWorkspaceBlocker) {
    return {
      label: "Settle thread",
      icon: "Archive",
      disabled: true,
      detail: PARK_BLOCK_EXTERNAL_SUBTHREAD,
      run: NOOP_RUN,
    };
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
  readonly thread: Pick<HarborThreadActionTarget, "id">;
  readonly data: Pick<
    HarborThreadActionData,
    "lifecycleRows" | "onUnsnoozeThread" | "onUnsettleThread"
  >;
}): HarborEvaluatedThreadAction | null {
  const row = data.lifecycleRows.get(thread.id);
  if (row === undefined) return null;
  if (row.snoozedUntil !== null) {
    return {
      label: "Wake thread",
      icon: "Clock",
      run: () => data.onUnsnoozeThread(thread.id),
    };
  }
  if (row.settledAt !== null) {
    return {
      label: "Un-settle thread",
      icon: "ArchiveRestore",
      run: () => data.onUnsettleThread(thread.id),
    };
  }
  return null;
}
