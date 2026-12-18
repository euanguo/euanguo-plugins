import type { WorkspaceMode } from "../lib/domain-types.ts";
import { canonicalJsonStringify, type WorkflowNodeSpec } from "../lib/graph-ir.ts";
import { reachableTo } from "../lib/graph-query.ts";
import { executeAgent } from "./executors/agent.ts";
import { executeFanout } from "./executors/fanout.ts";
import { executeHostExec } from "./executors/host-exec.ts";
import { executeHumanGate } from "./executors/human-gate.ts";
import { executeRouter } from "./executors/router.ts";
import { failure, type ExecutorContext, type ExecutorOutcome } from "./executors/types.ts";
import { acquireCheckoutLock, releaseCheckoutLock } from "./mutation-gate.ts";
import type { KernelPorts, WorkflowNodeExecutionRecord, WorkflowRunRecord } from "./ports.ts";
import type { GraphPatch } from "./reducers/wave-plan-compiler.ts";
import { activeDurationMs, emitEvent, type RunState } from "./state.ts";

/**
 * Dispatch, settlement, and graph-patch persistence.
 *
 * Same shape for every primitive: insert the attempt row *before* the first
 * side effect, run the executor, then write the outcome exactly once. A crash
 * anywhere in between leaves one visible row that `reconcileOnStartup()` can
 * classify, which is what makes restart convergence possible at all.
 */

export class EngineError extends Error {
  readonly code: string;
  readonly details: unknown;

  constructor(code: string, message?: string, details?: unknown) {
    super(message ?? code);
    this.name = "EngineError";
    this.code = code;
    this.details = details;
  }
}

export function workspaceModeOf(node: WorkflowNodeSpec): WorkspaceMode | null {
  if (node.kind === "agent" || node.kind === "fanout" || node.kind === "host_exec") return node.workspaceMode;
  return null;
}

/**
 * Scope evidence for a delivery node: every upstream writer's declared scope.
 *
 * A commit node declares no scope of its own, but the anti-goodhart scan and
 * the merge redline check still need to know what the run was allowed to touch.
 */
export function deliveryScopes(state: RunState, nodeId: string): readonly string[] {
  const scopes = new Set<string>();
  for (const id of reachableTo(state.index, nodeId, true)) {
    const node = state.index.nodeMap.get(id);
    if (node?.kind === "agent") for (const scope of node.allowedScope ?? []) scopes.add(scope);
    if (node?.kind === "fanout" && node.childScopeBinding?.kind === "static_per_item") {
      for (const list of node.childScopeBinding.scopes) for (const scope of list) scopes.add(scope);
    }
  }
  return [...scopes];
}

export function needsCheckoutLock(node: WorkflowNodeSpec): boolean {
  if (node.kind === "host_exec") {
    return node.operation.kind === "git_local_commit" || node.operation.kind === "merge_selected_worktree";
  }
  return node.kind === "fanout" && node.joinPolicy === "merge_worktrees";
}

export function nextFence(state: RunState): number {
  let fence = 0;
  for (const execution of state.executions) if (execution.fence > fence) fence = execution.fence;
  return fence + 1;
}

export interface DispatchResult {
  readonly exec: WorkflowNodeExecutionRecord; readonly outcome: ExecutorOutcome;
}

async function runExecutor(ctx: ExecutorContext): Promise<ExecutorOutcome> {
  try {
    switch (ctx.node.kind) {
      case "agent": return await executeAgent(ctx);
      case "fanout": return await executeFanout(ctx);
      case "host_exec": return await executeHostExec(ctx);
      case "human_gate": return await executeHumanGate(ctx);
      case "router": return await executeRouter(ctx);
      default: return failure("unsupported_node_kind");
    }
  } catch (error) {
    return failure(`executor_error: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Insert the attempt row, run the primitive, release the lock, finalize once. */
export async function dispatchNode(
  ports: KernelPorts, state: RunState, nodeId: string, visitIndex: number,
  attempt: number, fence: number, checkoutLockToken: string,
): Promise<DispatchResult> {
  const node = state.index.nodeMap.get(nodeId);
  if (!node) throw new EngineError("node_missing", `node "${nodeId}" is not in the graph`);
  const now = ports.clock.nowMs();
  const exec: WorkflowNodeExecutionRecord = {
    id: `nx_${nodeId}_${visitIndex}_${attempt}_${ports.hash.randomNonce().slice(0, 8)}`.slice(0, 96),
    runId: state.run.id, nodeId, parentExecId: null, itemKey: null, visitIndex, attempt, fence,
    status: "running", routeTo: null, threadId: null, spawnNonce: null, providerId: null, model: null,
    vendorFamily: null, quotaPoolKey: null, workspaceMode: workspaceModeOf(node), workspacePath: null,
    allowedScope: node.kind === "agent" ? node.allowedScope ?? [] : deliveryScopes(state, node.id),
    beforeFingerprint: null, afterFingerprint: null, postSubmitHashes: null, snapshotSha: null,
    reuseCount: 0, output: null, error: null, startedAt: now, finishedAt: null,
  };
  await ports.store.insertNodeExecution(exec);
  await emitEvent(ports, {
    runId: state.run.id, nodeExecId: exec.id, eventKey: `node:${exec.id}:dispatch`,
    eventType: "node_dispatched", payload: { nodeId, visitIndex, attempt, fence },
  });

  let lockHeld = false;
  if (needsCheckoutLock(node)) {
    lockHeld = await acquireCheckoutLock(ports, state.run, checkoutLockToken);
    if (!lockHeld) {
      const blocked = await finalizeExecution(ports, state, exec, {
        status: "failed", error: "checkout_locked_by_other_run",
      });
      return { exec: blocked, outcome: { status: "failed", error: "checkout_locked_by_other_run" } };
    }
  }

  const ctx: ExecutorContext = {
    ports, state, node, exec, visitIndex, fence, checkoutLockToken,
    emit: async (eventKey, eventType, payload) => {
      await emitEvent(ports, { runId: state.run.id, nodeExecId: exec.id, eventKey, eventType, payload });
    },
  };
  const outcome = await runExecutor(ctx);
  if (lockHeld) await releaseCheckoutLock(ports, state.run);
  // The executor persists thread/workspace/vendor facts on this row; reload it
  // so finalization cannot overwrite evidence it just wrote.
  const persisted = (await ports.store.listNodeExecutions(state.run.id))
    .find((record) => record.id === exec.id) ?? exec;
  return { exec: await finalizeExecution(ports, state, persisted, outcome), outcome };
}

/** Write the outcome once; artifacts, patches, spend, and status land together. */
export async function finalizeExecution(
  ports: KernelPorts, state: RunState, exec: WorkflowNodeExecutionRecord, outcome: ExecutorOutcome,
): Promise<WorkflowNodeExecutionRecord> {
  const now = ports.clock.nowMs();
  const settled = outcome.status !== "deferred";
  const row: WorkflowNodeExecutionRecord = {
    ...exec,
    status: outcome.status === "deferred" ? "running" : outcome.status,
    output: outcome.output ?? exec.output, error: outcome.error ?? null,
    routeTo: outcome.routeTo ?? null, finishedAt: settled ? now : null,
  };
  await ports.store.putNodeExecution(row);
  for (const artifact of outcome.artifacts ?? []) await ports.store.putArtifact(artifact);

  let run = (await ports.store.getRun(state.run.id)) ?? state.run;
  const runPatch: {
    activeCheckpointSha?: string; spentUsd?: number; status?: WorkflowRunRecord["status"];
    activeDurationMs?: number; activeSince?: number | null;
  } = {};
  if (outcome.checkpointSha) runPatch.activeCheckpointSha = outcome.checkpointSha;
  if (outcome.spendUsd) runPatch.spentUsd = run.spentUsd + outcome.spendUsd;
  if (outcome.status === "awaiting_human") {
    runPatch.status = "awaiting_human";
    runPatch.activeDurationMs = activeDurationMs(run, now);
    runPatch.activeSince = null;
  }
  if (Object.keys(runPatch).length > 0) {
    run = { ...run, ...runPatch, updatedAt: now };
    await ports.store.putRun(run);
  }
  if (outcome.patch) await applyGraphPatch(ports, { ...state, run }, outcome.patch);

  await emitEvent(ports, {
    runId: state.run.id, nodeExecId: exec.id,
    eventKey: `node:${exec.id}:settled:${row.status}`, eventType: `node_${row.status}`,
    payload: {
      nodeId: exec.nodeId, visitIndex: exec.visitIndex, attempt: exec.attempt,
      routeTo: row.routeTo, error: row.error,
    },
  });
  return row;
}

/** Persist a validated patch with a new graph version and one audit event. */
export async function applyGraphPatch(
  ports: KernelPorts, state: RunState, patch: GraphPatch,
): Promise<WorkflowRunRecord> {
  const run = await ports.store.getRun(state.run.id);
  if (!run) throw new EngineError("run_not_found", `run "${state.run.id}" disappeared`);
  const graphHash = ports.hash.sha256Hex(canonicalJsonStringify(patch.graph));
  const next: WorkflowRunRecord = {
    ...run, graph: patch.graph, graphVersion: run.graphVersion + 1, graphHash,
    updatedAt: ports.clock.nowMs(),
  };
  await ports.store.putRun(next);
  await emitEvent(ports, {
    runId: run.id, eventKey: `graph:${next.graphVersion}:${patch.patchKey}`,
    eventType: "graph_patched",
    payload: {
      kind: patch.kind, patchKey: patch.patchKey, graphVersion: next.graphVersion, graphHash,
      addedNodeIds: patch.addedNodeIds, removedNodeIds: patch.removedNodeIds,
    },
  });
  return next;
}
