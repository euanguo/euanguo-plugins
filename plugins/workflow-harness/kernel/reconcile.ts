import type { RunStatus } from "../lib/domain-types.ts";
import type { KernelPorts } from "./ports.ts";
import { emitEvent, isOpen, type RunState } from "./state.ts";

/**
 * Crash recovery: align persisted rows with what is actually alive.
 *
 * A restart cannot resume a thread that died or a host call that never
 * returned. It can, and must, leave every attempt row in a state a retry can
 * act on, and it must remove worktrees whose owner is gone — registered before
 * creation precisely so they are findable now. Running this twice is a no-op.
 */

export interface ReconcileReport {
  readonly runs: number;
  readonly orphanedExecutions: number;
  readonly cleanedWorktrees: number;
  readonly keptExecutions: number;
}

const ACTIVE: ReadonlySet<RunStatus> = new Set(["running", "awaiting_human", "blocked"]);

type WithRunLock = <T>(runId: string, task: () => Promise<T>) => Promise<T>;

export async function reconcileRuns(
  ports: KernelPorts,
  withRunLock: WithRunLock,
  loadState: (runId: string) => Promise<RunState>,
): Promise<ReconcileReport> {
  const runs = (await ports.store.listRuns()).filter((run) => ACTIVE.has(run.status));
  let orphanedExecutions = 0;
  let cleanedWorktrees = 0;
  let keptExecutions = 0;

  for (const run of runs) {
    await withRunLock(run.id, async () => {
      const state = await loadState(run.id);
      const now = ports.clock.nowMs();

      for (const record of state.executions) {
        if (record.status === "awaiting_human") {
          keptExecutions += 1;
          continue;
        }
        if (record.status !== "running") continue;
        if (!record.threadId) {
          await ports.store.putNodeExecution({ ...record, status: "failed", error: "orphaned_execution", finishedAt: now });
          await emitEvent(ports, {
            runId: run.id, nodeExecId: record.id, eventKey: `reconcile:${record.id}:orphaned`,
            eventType: "reconciled_orphaned_execution", payload: { nodeId: record.nodeId },
          });
          orphanedExecutions += 1;
          continue;
        }
        const snapshot = await ports.threads.get(record.threadId);
        // A live or freshly-idle thread still owns its output; only a vanished
        // or errored thread means the attempt cannot be recovered.
        if (snapshot.status === "running" || snapshot.status === "idle") {
          keptExecutions += 1;
          continue;
        }
        await ports.store.putNodeExecution({
          ...record, status: "failed", error: `thread_${snapshot.status}`, finishedAt: now,
        });
        await emitEvent(ports, {
          runId: run.id, nodeExecId: record.id, eventKey: `reconcile:${record.id}:thread_gone`,
          eventType: "reconciled_thread_gone",
          payload: { threadId: record.threadId, threadStatus: snapshot.status },
        });
        orphanedExecutions += 1;
      }

      const executions = await ports.store.listNodeExecutions(run.id);
      const openIds = new Set(executions.filter(isOpen).map((record) => record.id));
      for (const record of await ports.store.listWorktrees(run.id)) {
        if (record.state !== "creating" && record.state !== "active") continue;
        const owner = record.nodeExecId;
        const owned = owner !== null && [...openIds].some((id) => owner === id || owner.startsWith(`${id}:`));
        if (owned) continue;
        await ports.host.cleanupWorktree({
          repoPath: run.environmentPath, worktreePath: record.path, deleteBranch: true,
        });
        await ports.store.putWorktree({ ...record, state: "cleaned", updatedAt: now });
        cleanedWorktrees += 1;
      }

      const registry = await ports.host.listPluginWorktrees({ repoPath: run.environmentPath, runId: run.id });
      const known = new Set((await ports.store.listWorktrees(run.id)).map((record) => record.path));
      for (const entry of registry.worktrees) {
        if (known.has(entry.path) || (!entry.branch.startsWith(`wh/${run.id}/`) && !entry.branch.startsWith(`wf/${run.id}/`))) continue;
        await ports.host.cleanupWorktree({
          repoPath: run.environmentPath, worktreePath: entry.path, deleteBranch: true,
        });
        cleanedWorktrees += 1;
      }

      await emitEvent(ports, {
        runId: run.id, eventKey: `reconcile:${run.id}:done`, eventType: "reconciled",
        payload: { orphanedExecutions, cleanedWorktrees },
      });
    });
  }

  return { runs: runs.length, orphanedExecutions, cleanedWorktrees, keptExecutions };
}
