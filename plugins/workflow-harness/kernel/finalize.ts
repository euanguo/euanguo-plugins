import { canonicalJsonStringify, type WorkflowNodeSpec } from "../lib/graph-ir.ts";
import type { KernelPorts, WorkflowNodeExecutionRecord, WorkflowRunRecord } from "./ports.ts";
import type { GraphPatch } from "./reducers/wave-plan-compiler.ts";
import { activeDurationMs, emitEvent, type RunState } from "./state.ts";
import type { ExecutorOutcome } from "./executors/types.ts";
export function resolveExecNode(
  state: RunState, exec: WorkflowNodeExecutionRecord,
): { readonly node: WorkflowNodeSpec; readonly parent: WorkflowNodeExecutionRecord | null } | null {
  if (exec.parentExecId === null) {
    const node = state.index.nodeMap.get(exec.nodeId);
    return node ? { node, parent: null } : null;
  }
  const parent = state.executions.find((record) => record.id === exec.parentExecId) ?? null;
  const node = parent ? state.index.nodeMap.get(parent.nodeId) : undefined;
  return node && parent ? { node, parent } : null;
}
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
  const work = async (): Promise<WorkflowNodeExecutionRecord> => {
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
  };
  if (typeof ports.store.transaction === "function") return ports.store.transaction(work);
  return work();
}
export async function applyGraphPatch(
  ports: KernelPorts, state: RunState, patch: GraphPatch,
): Promise<WorkflowRunRecord> {
  const run = await ports.store.getRun(state.run.id);
  if (!run) throw new Error(`run "${state.run.id}" disappeared`);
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
