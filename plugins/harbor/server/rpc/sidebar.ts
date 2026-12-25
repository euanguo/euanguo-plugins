/**
 * Consolidated sidebar RPC handlers: groups, manual order, pinned order,
 * settled/snoozed lifecycle shelf, thread recovery/archive reads, and bulk delete.
 */
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { createBulkDeleteCoordinator } from "../../lib/domain/bulk-delete.ts";
import { UNGROUPED_ORDER_SCOPE } from "../../lib/domain/manual-order.ts";
import { isWithinSettledWindow } from "../../lib/domain/settled-threads.ts";
import { SIDEBAR_CHANNEL } from "../../lib/realtime-channels.ts";
import type { createGroupStore } from "../../lib/stores/group-store.ts";
import type { createOrderStore, OrderWrite } from "../../lib/stores/order-store.ts";
import type { HarborRpcHandlers } from "../contract.ts";
import type { StoredLifecycleRow } from "../lifecycle-service.ts";
import {
  createRateLimitedWarn,
  errorSignature,
  isCallerDisconnectOrAbortError,
  isTransientLoopbackError,
  raceWithSignal,
  retryIdempotentSdkRead,
  type RateLimitedLogger,
  type RetryOptions,
} from "../loopback-retry.ts";
import type { ProjectService } from "../project-service.ts";
import {
  toThreadWireFields,
  toThreadWireRow,
  type ThreadPage,
  type ThreadReader,
} from "../thread-reader.ts";

export interface SidebarHandlerDeps {
  readonly bb: BbPluginApi;
  readonly groups: ReturnType<typeof createGroupStore>;
  readonly projects: ProjectService;
  readonly orders: ReturnType<typeof createOrderStore>;
  readonly orderOutcome: (result: OrderWrite) => {
    ok: boolean;
    stale: boolean;
    revision: number;
  };
  readonly readAll: () => StoredLifecycleRow[];
  readonly settleThread: (
    threadId: string,
  ) => Promise<{ ok: boolean; archived: boolean }>;
  readonly unsettleThread: (
    threadId: string,
  ) => Promise<{ ok: boolean; message: string | null }>;
  readonly snoozeThread: (
    threadId: string,
    snoozedUntil: number | null,
  ) => Promise<{ ok: boolean; message: string | null }>;
  readonly batchSettleThreads: (
    threadIds: readonly string[],
  ) => Promise<{
    readonly succeeded: readonly string[];
    readonly failed: readonly { threadId: string; message: string }[];
  }>;
  readonly threads: ThreadReader;
  readonly listVisibleThreadRows: () => Promise<ThreadPage>;
  readonly bulkDelete: ReturnType<typeof createBulkDeleteCoordinator>;
  readonly signal?: AbortSignal;
  readonly retry?: Omit<RetryOptions, "callerSignal" | "disposeSignal">;
}

function compareCodepoints(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

export async function readPinnedOrder(
  listVisibleThreadRows: () => Promise<ThreadPage>,
): Promise<{ threadIds: string[]; truncated?: boolean }> {
  const { rows, truncated } = await listVisibleThreadRows();
  const pinned = rows.filter((row) => row.pinnedAt !== null);
  pinned.sort((left, right) => {
    const leftKey = left.pinSortKey;
    const rightKey = right.pinSortKey;
    if (leftKey !== null && rightKey !== null) return compareCodepoints(leftKey, rightKey);
    if (leftKey !== null) return -1;
    if (rightKey !== null) return 1;
    return (right.pinnedAt ?? 0) - (left.pinnedAt ?? 0);
  });
  return {
    threadIds: pinned.map((row) => row.id),
    ...(truncated ? { truncated: true } : {}),
  };
}

type SettledThreadsResult = {
  truncated?: boolean;
  threads: Array<
    { settledAt: number } & ReturnType<typeof toThreadWireFields>
  >;
};

const settledStateByReader = new WeakMap<
  ThreadReader,
  {
    lastKnown: SettledThreadsResult | null;
    warnLogger: RateLimitedLogger;
  }
>();

function settledStateFor(
  bb: BbPluginApi,
  threads: ThreadReader,
  warnWindowMs?: number,
  now?: () => number,
) {
  let state = settledStateByReader.get(threads);
  if (!state) {
    state = {
      lastKnown: null,
      warnLogger: createRateLimitedWarn(bb.log, warnWindowMs, now),
    };
    settledStateByReader.set(threads, state);
  }
  return state;
}

function filterSettledSnapshot(
  snapshot: SettledThreadsResult | null,
  settledAtById: ReadonlyMap<string, number>,
): SettledThreadsResult {
  if (!snapshot) return { threads: [] };
  return {
    ...(snapshot.truncated ? { truncated: true } : {}),
    threads: snapshot.threads
      .filter((thread) => settledAtById.has(thread.id))
      .map((thread) => ({
        ...thread,
        settledAt: settledAtById.get(thread.id) ?? thread.settledAt,
      })),
  };
}

export async function readSettledThreads(
  bb: BbPluginApi,
  readAll: () => StoredLifecycleRow[],
  threads: ThreadReader,
  options?: {
    readonly signal?: AbortSignal;
    readonly disposeSignal?: AbortSignal;
    readonly warnWindowMs?: number;
    readonly now?: () => number;
  },
): Promise<SettledThreadsResult> {
  const nowMs = options?.now ? options.now() : Date.now();
  const settledAtById = new Map<string, number>();
  for (const row of readAll()) {
    if (row.settledAt !== null && isWithinSettledWindow(row.settledAt, nowMs)) {
      settledAtById.set(row.threadId, row.settledAt);
    }
  }
  const state = settledStateFor(bb, threads, options?.warnWindowMs, options?.now);
  if (settledAtById.size === 0) {
    state.lastKnown = { threads: [] };
    return { threads: [] };
  }
  if (options?.signal?.aborted || options?.disposeSignal?.aborted) {
    bb.log.debug?.("listing archived threads skipped due to aborted context");
    return filterSettledSnapshot(state.lastKnown, settledAtById);
  }
  let archived: Awaited<ReturnType<typeof threads.listArchivedThreads>>;
  try {
    archived = await raceWithSignal(
      threads.listArchivedThreads(),
      options?.signal,
    );
  } catch (error) {
    if (
      isCallerDisconnectOrAbortError(error, options?.signal) ||
      options?.disposeSignal?.aborted
    ) {
      bb.log.debug?.(
        `listing archived threads aborted/disconnected: ${error instanceof Error ? error.message : String(error)}`,
      );
      return filterSettledSnapshot(state.lastKnown, settledAtById);
    }
    if (isTransientLoopbackError(error)) {
      state.warnLogger.warn(
        `archived:${errorSignature(error)}`,
        `listing archived threads failed: ${String(error)}`,
      );
      return filterSettledSnapshot(state.lastKnown, settledAtById);
    }
    throw error;
  }
  const result: SettledThreadsResult = {
    ...(archived.truncated ? { truncated: true } : {}),
    threads: archived.rows
      .filter((thread) => settledAtById.has(thread.id))
      .map((thread) => ({
        settledAt: settledAtById.get(thread.id) ?? 0,
        ...toThreadWireFields(thread),
      })),
  };
  state.lastKnown = result;
  return result;
}

export function sidebarHandlers(
  deps: SidebarHandlerDeps,
): HarborRpcHandlers<
  | "mutateGroup"
  | "reorderSidebar"
  | "mutateThreadLifecycle"
  | "bulkDeleteThreads"
  | "listThreadsForRecovery"
  | "listProjectArchivedThreads"
> {
  const {
    bb,
    groups,
    projects,
    orders,
    orderOutcome,
    settleThread,
    unsettleThread,
    snoozeThread,
    batchSettleThreads,
    threads,
    bulkDelete,
    signal,
    retry,
  } = deps;
  const readRetryOpts: RetryOptions = { ...retry, disposeSignal: signal };

  return {
    async mutateGroup(input) {
      switch (input.action) {
        case "create": {
          const group = await projects.createGroup(input.name, input.icon);
          if (group === null) throw new Error("Invalid group name.");
          return { group };
        }
        case "rename":
          return {
            ok: await projects.renameGroup(input.groupId, input.name, input.icon),
          };
        case "delete":
          return { ok: await projects.deleteGroup(input.groupId) };
        case "assignProject":
          return {
            ok: await projects.assignProjectToGroup(input.projectId, input.groupId),
          };
        case "reorder": {
          const known = new Set(groups.list().map((group) => group.id));
          if (!input.groupIds.every((id) => known.has(id))) return { ok: false };
          const ok = groups.reorder(input.groupIds);
          if (ok) bb.realtime.publish(SIDEBAR_CHANNEL, { scopes: ["groups"] });
          return { ok };
        }
      }
    },

    async reorderSidebar(input) {
      switch (input.target) {
        case "projects": {
          if (input.groupId !== UNGROUPED_ORDER_SCOPE) {
            const known = new Set(groups.list().map((group) => group.id));
            if (!known.has(input.groupId)) {
              return { ok: false, stale: false, revision: orders.revision() };
            }
          }
          return orderOutcome(
            orders.setProjectOrder(input.groupId, input.projectIds, input.baseRevision),
          );
        }
        case "families":
          return orderOutcome(
            orders.setFamilyOrder(input.projectId, input.rootIds, input.baseRevision),
          );
        case "workspaces":
          return orderOutcome(
            orders.setWorkspaceOrder(
              input.projectId,
              input.workspaceKeys,
              input.baseRevision,
            ),
          );
        case "pinned":
          await bb.sdk.threads.reorderPinned({
            threadId: input.threadId,
            previousThreadId: input.previousThreadId,
            nextThreadId: input.nextThreadId,
          });
          bb.realtime.publish(SIDEBAR_CHANNEL, { scopes: ["pinned"] });
          return { ok: true };
      }
    },

    async mutateThreadLifecycle(input) {
      switch (input.action) {
        case "settle":
          return settleThread(input.threadId);
        case "unsettle":
          return unsettleThread(input.threadId);
        case "snooze":
          return snoozeThread(input.threadId, input.snoozedUntil);
        case "unsnooze":
          return snoozeThread(input.threadId, null);
        case "batchSettleIdle": {
          const { succeeded, failed } = await batchSettleThreads(input.threadIds);
          return { settled: [...succeeded], failed: [...failed] };
        }
      }
    },

    async bulkDeleteThreads(input) {
      if (input.action === "preview") {
        return bulkDelete.preview(input.threadIds, input.protectedThreadId);
      }
      return bulkDelete.confirm(input.token);
    },

    async listThreadsForRecovery() {
      const [rows, projectList, hostsById] = await Promise.all([
        threads.listVisibleThreadRows(),
        retryIdempotentSdkRead(
          () => bb.sdk.projects.list({ includePersonal: true }),
          readRetryOpts,
        ),
        threads.hostsById(),
      ]);
      return {
        threads: rows.rows.map((thread) => toThreadWireRow(thread, hostsById)),
        projects: projectList.map((project) => ({
          id: project.id,
          name: project.name,
          isPersonal: project.kind === "personal",
        })),
        ...(rows.truncated ? { truncated: true } : {}),
      };
    },

    async listProjectArchivedThreads({
      projectId,
      ownershipMode,
      projectIds,
      environmentIds,
      limit,
    }) {
      const actualProjectIds = [...new Set(projectIds ?? [projectId])];
      const ownedEnvironmentIds = new Set(environmentIds ?? []);
      const [projectRows, hostsById] = await Promise.all([
        Promise.all(
          actualProjectIds.map((actualProjectId) =>
            threads.listThreadRows({
              archived: true,
              projectId: actualProjectId,
            }),
          ),
        ),
        threads.hostsById(),
      ]);
      const rows = projectRows.flatMap((page) => page.rows);
      const filtered = rows.filter((row) => {
        if (ownershipMode === "claimed") return row.projectId === projectId;
        if (row.environmentId !== null && ownedEnvironmentIds.has(row.environmentId)) {
          return true;
        }
        return row.projectId === projectId && row.environmentId === null;
      });
      const newest = filtered
        .filter((row) => row.visibility === "visible")
        .sort((left, right) => (right.archivedAt ?? 0) - (left.archivedAt ?? 0))
        .slice(0, limit);
      return {
        ...(projectRows.some((page) => page.truncated) ? { truncated: true } : {}),
        threads: newest.map((thread) => toThreadWireRow(thread, hostsById)),
      };
    },
  };
}
