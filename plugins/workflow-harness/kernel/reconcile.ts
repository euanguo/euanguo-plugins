import type { RunStatus } from "../lib/domain-types.ts";
import { checkoutLockKey } from "./mutation-gate.ts";
import type { KernelPorts, WorkflowNodeExecutionRecord } from "./ports.ts";
import { emitEvent, isOpen, type RunState } from "./state.ts";
export interface ReconcileReport {
  readonly runs: number;
  readonly orphanedExecutions: number;
  readonly settledExecutions: number;
  readonly cleanedWorktrees: number;
  readonly keptExecutions: number;
  readonly releasedLocks: number;
}
const ACTIVE: ReadonlySet<RunStatus> = new Set(["running", "awaiting_human", "blocked", "paused"]);
type WithRunLock = <T>(runId: string, task: () => Promise<T>) => Promise<T>;
export interface ReconcileHooks {
  readonly settleIdle?: (
    state: RunState, record: WorkflowNodeExecutionRecord, output: unknown,
  ) => Promise<boolean>;
}
function parseLock(value: unknown): { readonly runId: string } | null {
  if (typeof value !== "object" || value === null) return null;
  const runId = (value as { runId?: unknown }).runId;
  return typeof runId === "string" && runId.length > 0 ? { runId } : null;
}
export async function reconcileRuns(
  ports: KernelPorts,
  withRunLock: WithRunLock,
  loadState: (runId: string) => Promise<RunState>,
  hooks: ReconcileHooks = {},
): Promise<ReconcileReport> {
  const allRuns = await ports.store.listRuns();
  const runs = allRuns.filter((run) => ACTIVE.has(run.status));
  let orphanedExecutions = 0;
  let settledExecutions = 0;
  let cleanedWorktrees = 0;
  let keptExecutions = 0;
  let releasedLocks = 0;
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
        // A fan-out parent owns no thread of its own: its children do. Keep it
        // alive across restarts so `stepRun` can converge once children settle.
        if (record.parentExecId === null && state.index.nodeMap.get(record.nodeId)?.kind === "fanout" &&
          state.executions.some((child) => child.parentExecId === record.id && child.status !== "stale")) {
          keptExecutions += 1;
          continue;
        }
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
        if (snapshot.status === "running") {
        keptExecutions += 1;
        continue;
        }
        if (snapshot.status === "idle") {
        const output = snapshot.output ?? await ports.threads.output(record.threadId);
        const settled = hooks.settleIdle
            ? await hooks.settleIdle(state, record, output)
        : false;
          if (settled) {
        settledExecutions += 1;
        continue;
        }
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
  const lockKeys = typeof ports.store.listConfigKeys === "function"
    ? (await ports.store.listConfigKeys()).filter((key) => key.startsWith("checkout_lock:"))
    : [...new Set(allRuns.map((run) => checkoutLockKey(run.projectKey)))];
  for (const key of lockKeys) {
    const lock = parseLock(await ports.store.getConfig(key));
    if (!lock) {
      if ((await ports.store.getConfig(key)) !== null) {
        await ports.store.setConfig(key, null);
        releasedLocks += 1;
      }
      continue;
    }
    const owner = await ports.store.getRun(lock.runId);
    const executions = owner ? await ports.store.listNodeExecutions(owner.id) : [];
    if (!owner || !executions.some(isOpen)) {
      await ports.store.setConfig(key, null);
      releasedLocks += 1;
    }
  }
  return {
    runs: runs.length, orphanedExecutions, settledExecutions,
    cleanedWorktrees, keptExecutions, releasedLocks };
}
