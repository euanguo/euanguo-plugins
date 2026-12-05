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
  readonly threads: ThreadReader;
  readonly listVisibleThreadRows: () => Promise<ThreadPage>;
  readonly bulkDelete: ReturnType<typeof createBulkDeleteCoordinator>;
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

export async function readSettledThreads(
  bb: BbPluginApi,
  readAll: () => StoredLifecycleRow[],
  threads: ThreadReader,
) {
  const now = Date.now();
  const settledAtById = new Map<string, number>();
  for (const row of readAll()) {
    if (row.settledAt !== null && isWithinSettledWindow(row.settledAt, now)) {
      settledAtById.set(row.threadId, row.settledAt);
    }
  }
  if (settledAtById.size === 0) return { threads: [] };
  let archived: Awaited<ReturnType<typeof threads.listArchivedThreads>>;
  try {
    archived = await threads.listArchivedThreads();
  } catch (error) {
    bb.log.warn(`listing archived threads failed: ${String(error)}`);
    throw error;
  }
  return {
    ...(archived.truncated ? { truncated: true } : {}),
    threads: archived.rows
      .filter((thread) => settledAtById.has(thread.id))
      .map((thread) => ({
        settledAt: settledAtById.get(thread.id) ?? 0,
        ...toThreadWireFields(thread),
      })),
  };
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
    threads,
    bulkDelete,
  } = deps;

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
          const settled: string[] = [];
          const failed: { threadId: string; message: string }[] = [];
          for (const threadId of input.threadIds) {
            try {
              const outcome = await settleThread(threadId);
              if (outcome.ok) settled.push(threadId);
              else failed.push({ threadId, message: "Could not settle thread." });
            } catch (error) {
              failed.push({
                threadId,
                message: error instanceof Error ? error.message : String(error),
              });
            }
          }
          bb.rpc?.experimental_invalidate?.(["lifecycle"]);
          return { settled, failed };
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
      const [rows, projectList, hostNameById] = await Promise.all([
        threads.listVisibleThreadRows(),
        bb.sdk.projects.list({ includePersonal: true }),
        threads.hostNamesById(),
      ]);
      return {
        threads: rows.rows.map((thread) => toThreadWireRow(thread, hostNameById)),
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
      const [projectRows, hostNameById] = await Promise.all([
        Promise.all(
          actualProjectIds.map((actualProjectId) =>
            threads.listThreadRows({
              archived: true,
              projectId: actualProjectId,
            }),
          ),
        ),
        threads.hostNamesById(),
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
        threads: newest.map((thread) => toThreadWireRow(thread, hostNameById)),
      };
    },
  };
}
