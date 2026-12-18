import type { RunStatus, SliceReplan } from "../lib/domain-types.ts";
import type { WorkflowGraph } from "../lib/graph-ir.ts";
import { validateGraphAgainstPolicy } from "../lib/policy.ts";
import { checkBudget } from "./broker.ts";
import { dispatchNode, EngineError, nextFence } from "./execution.ts";
import { applyGraphPatch, finalizeExecution, resolveExecNode } from "./finalize.ts";
import { applyAgentSubmission } from "./executors/agent.ts";
import type { ExecutorOutcome } from "./executors/types.ts";
import { convergeReadyFanouts, finalizeFanoutChild } from "./fanout-join.ts";
import type { KernelPorts, WorkflowNodeExecutionRecord, WorkflowRunRecord } from "./ports.ts";
import { compileSliceReplanPatch } from "./reducers/wave-plan-compiler.ts";
import { reconcileRuns, type ReconcileReport } from "./reconcile.ts";
import {
  approveGraphControl, cancelRunControl, failExecutionByThreadControl,
  onThreadSettledControl, pauseRunControl, rejectSubmit, resolveGateControl,
  resumeRunControl, retryNodeControl, rollbackRunControl, waiveArtifactControl,
  type RunControlDeps, type SubmitResult,
} from "./run-controls.ts";
import {
  activeDurationMs, emitEvent, findExecution, isNodeReady, isOpen, isPassed,
  loadRetryAllowances, loadRunState, maxRetriesOf, nodeProgress, readyNodeIds,
  retryKey, type RunState,
} from "./state.ts";
export type { RejectionCode, SubmitResult } from "./run-controls.ts";

export interface DispatchedNodeInfo {
  readonly nodeExecId: string; readonly nodeId: string; readonly visitIndex: number;
  readonly attempt: number; readonly fence: number; readonly threadId: string | null; readonly status: string;
}
export interface PendingGateView {
  readonly nodeId: string; readonly nodeExecId: string; readonly visitIndex: number;
  readonly gateKind: string; readonly title: string;
}
export interface BlockedNodeView { readonly nodeId: string; readonly code: string; readonly message: string; }
export interface StepResult {
  readonly runId: string; readonly status: RunStatus;
  readonly dispatched: readonly DispatchedNodeInfo[];
  readonly pendingGates: readonly PendingGateView[];
  readonly blocked: readonly BlockedNodeView[];
}
export interface WorkflowEngine {
  startRun(input: { readonly runId: string }): Promise<{ readonly status: RunStatus }>;
  approveGraph(input: {
    readonly runId: string; readonly graphHash: string;
    readonly editedGraph?: WorkflowGraph | undefined; readonly callerVerifiedUi: boolean;
  }): Promise<{ readonly status: RunStatus }>;
  stepRun(runId: string): Promise<StepResult>;
  submitNodeOutput(input: {
    readonly runId: string; readonly nodeExecId: string; readonly visitIndex: number;
    readonly attempt: number; readonly fence: number; readonly output: unknown;
  }): Promise<SubmitResult>;
  resolveGate(input: {
    readonly runId: string; readonly nodeId: string; readonly visitIndex?: number;
    readonly decision: "approve" | "reject" | "answer";
    readonly answers?: Readonly<Record<string, unknown>>; readonly note?: string; readonly callerVerifiedUi: boolean;
  }): Promise<SubmitResult>;
  waiveArtifact(input: {
    readonly runId: string; readonly artifactId: string; readonly callerVerifiedUi: boolean; readonly reason: string;
  }): Promise<SubmitResult>;
  onThreadSettled(input: {
    readonly threadId: string; readonly output: unknown; readonly nonce?: string;
  }): Promise<SubmitResult | null>;
  failExecutionByThread(input: {
    readonly threadId: string; readonly error?: string; readonly runId?: string;
  }): Promise<{ readonly runId: string; readonly nodeExecId: string; readonly accepted: boolean } | null>;
  pauseRun(input: { readonly runId: string; readonly reason?: string }): Promise<{ readonly status: RunStatus }>;
  resumeRun(runId: string): Promise<{ readonly status: RunStatus }>;
  cancelRun(input: { readonly runId: string; readonly reason?: string }): Promise<{ readonly status: RunStatus }>;
  retryNode(input: {
    readonly runId: string; readonly nodeId: string; readonly visitIndex?: number; readonly reason?: string;
  }): Promise<{ readonly accepted: boolean; readonly nodeExecId: string | null }>;
  rollbackRun(input: { readonly runId: string; readonly targetSha?: string }):
    Promise<{ readonly status: RunStatus; readonly headSha: string | null }>;
  applySliceReplan(input: {
    readonly runId: string; readonly failedNodeId: string; readonly replan: SliceReplan;
  }): Promise<{ readonly graphVersion: number; readonly addedNodeIds: readonly string[] }>;
  reconcileOnStartup(): Promise<ReconcileReport>;
}
const SUBMITTABLE_RUN_STATUSES: ReadonlySet<RunStatus> = new Set(["running", "awaiting_human", "paused"]);

function blockedNodes(state: RunState, retries: ReadonlyMap<string, number>): readonly BlockedNodeView[] {
  return state.graph.nodes.flatMap((node) => {
    const progress = nodeProgress(state, node.id);
    const allowance = retries.get(retryKey(node.id, progress.visitIndex)) ?? 0;
    // A node with an open execution is working, not blocked: a retry that is
    // already dispatched must never mark the run `blocked` (#P0-3).
    if (progress.open !== null || progress.failedAttempts === 0 || isNodeReady(state, node.id, allowance)) return [];
    return [{
      nodeId: node.id, code: "node_failed",
      message: `${progress.failedAttempts} attempt(s) failed at visit ${progress.visitIndex}` }];
  });
}
function isComplete(state: RunState, retries: ReadonlyMap<string, number>): boolean {
  if (state.executions.some(isOpen)) return false;
  for (const node of state.graph.nodes) {
    const progress = nodeProgress(state, node.id);
    const passedVisits = progress.executions.filter(isPassed).length;
    if (progress.activations > passedVisits) return false;
    const allowance = retries.get(retryKey(node.id, progress.visitIndex)) ?? 0;
    if (progress.failedAttempts > 0 && progress.failedAttempts <= maxRetriesOf(node) + allowance) return false;
  }
  return readyNodeIds(state, retries).length === 0;
}
function pendingGates(state: RunState): readonly PendingGateView[] {
  return state.executions.flatMap((record) => {
    if (record.parentExecId !== null) return [];
    const node = state.index.nodeMap.get(record.nodeId);
    if (record.status !== "awaiting_human" || !node) return [];
    if (node.kind !== "human_gate" && node.kind !== "router") return [];
    return [{
      nodeId: node.id, nodeExecId: record.id, visitIndex: record.visitIndex,
      gateKind: node.kind === "human_gate" ? node.gateKind : "approval", title: node.label }];
  });
}
export function createWorkflowEngine(ports: KernelPorts): WorkflowEngine {
  const locks = new Map<string, Promise<unknown>>();
  function withRunLock<T>(runId: string, task: () => Promise<T>): Promise<T> {
    const run = (locks.get(runId) ?? Promise.resolve()).then(task, task);
    const tail = run.then(() => undefined, () => undefined);
    locks.set(runId, tail);
    void tail.then(() => { if (locks.get(runId) === tail) locks.delete(runId); });
    return run;
  }
  const emit = (runId: string, eventKey: string, eventType: string, payload?: unknown, nodeExecId: string | null = null) =>
    emitEvent(ports, { runId, nodeExecId, eventKey, eventType, payload });
  async function loadState(runId: string): Promise<RunState> {
    const state = await loadRunState(ports, runId);
    if (!state) throw new EngineError("run_not_found", `run "${runId}" does not exist`);
    return state;
  }
  async function finishRun(state: RunState, status: RunStatus): Promise<WorkflowRunRecord> {
    const now = ports.clock.nowMs();
    const next: WorkflowRunRecord = {
      ...state.run, status, activeSince: null,
      activeDurationMs: activeDurationMs(state.run, now), updatedAt: now };
    await ports.store.putRun(next);
    await emit(state.run.id, `run:${state.run.id}:${status}`, `run_${status}`, { status });
    return next;
  }
  async function submitExecution(runId: string, execId: string, output: unknown): Promise<SubmitResult> {
    const state = await loadState(runId);
    const exec = findExecution(state, execId);
    if (!SUBMITTABLE_RUN_STATUSES.has(state.run.status) || !exec || exec.status !== "running") {
      return rejectSubmit("not_running", execId, exec?.status ?? null);
    }
    const resolved = resolveExecNode(state, exec);
    if (!resolved) throw new EngineError("node_missing", `node "${exec.nodeId}" is not in the graph`);
    const { node } = resolved;
    let row: WorkflowNodeExecutionRecord;
    if (exec.parentExecId !== null) {
      if (node.kind !== "fanout") return rejectSubmit("node_not_submittable", execId, exec.status);
      row = await finalizeFanoutChild(ports, state, node, exec, output);
    } else {
      if (node.kind !== "agent") return rejectSubmit("node_not_submittable", execId, exec.status);
      const submission = await applyAgentSubmission({ ports, state, node, exec, rawOutput: output });
      const outcome: ExecutorOutcome = {
        ...submission.outcome, artifacts: submission.artifacts,
        ...(submission.patch ? { patch: submission.patch } : {}) };
      row = await finalizeExecution(ports, state, { ...exec, ...submission.recordPatch }, outcome);
    }
    await emit(runId, `node:${row.id}:submitted`, "node_submitted",
      { status: row.status, error: row.error }, row.id);
    return { accepted: row.status === "passed", code: "accepted", nodeExecId: row.id, status: row.status, ...(row.error ? { error: row.error } : {}) };
  }
  async function stepRunLocked(runId: string): Promise<StepResult> {
    const dispatched: DispatchedNodeInfo[] = [];
    const blocked: BlockedNodeView[] = [];
    const lockToken = ports.hash.randomNonce();
    for (let round = 0; round < 64; round += 1) {
      let state = await loadState(runId);
      if (state.run.status !== "running") break;
      const budget = checkBudget({ policy: state.run.policy, run: state.run, nowMs: ports.clock.nowMs() });
      if (!budget.ok) {
        await emit(runId, `run:${runId}:budget:${budget.code}`, "budget_exceeded",
        { code: budget.code, message: budget.message });
        await finishRun(state, "failed");
        break;
      }
      const converged = await convergeReadyFanouts(ports, state, lockToken);
      if (converged.length > 0) state = await loadState(runId);
      const retries = await loadRetryAllowances(ports, runId);
      const ready = readyNodeIds(state, retries);
      if (ready.length === 0) { blocked.push(...blockedNodes(state, retries)); break; }
      let progressed = converged.length > 0;
      let paused = false;
      for (const nodeId of ready) {
        const current = await loadState(runId);
        if (current.run.status !== "running") break;
        const progress = nodeProgress(current, nodeId);
        if (!isNodeReady(current, nodeId, retries.get(retryKey(nodeId, progress.visitIndex)) ?? 0)) continue;
        const result = await dispatchNode(ports, current, nodeId, progress.visitIndex,
        progress.failedAttempts, nextFence(current), lockToken);
        dispatched.push({
          nodeExecId: result.exec.id, nodeId, visitIndex: result.exec.visitIndex,
          attempt: result.exec.attempt, fence: result.exec.fence,
        threadId: result.exec.threadId, status: result.exec.status,
      });
        progressed = true;
        if (result.outcome.status === "awaiting_human") { paused = true; break; }
      }
      const settled = await loadState(runId);
      if (settled.run.status !== "running" || paused || !progressed) break;
      if (isComplete(settled, await loadRetryAllowances(ports, runId))) break;
    }
    let finalState = await loadState(runId);
    if (finalState.run.status === "running") {
      const retries = await loadRetryAllowances(ports, runId);
      if (isComplete(finalState, retries)) await finishRun(finalState, "succeeded");
      else if (blocked.length > 0) await finishRun(finalState, "blocked");
    }
    finalState = await loadState(runId);
    return {
      runId, status: finalState.run.status, dispatched,
      pendingGates: pendingGates(finalState), blocked };
  }
  const deps: RunControlDeps = { ports, withRunLock, loadState, finishRun, emit, submitExecution, stepRunLocked };
  return {
    async startRun({ runId }) {
      return withRunLock(runId, async () => {
        const state = await loadState(runId);
        const run = state.run;
        if (run.approvedGraphHash === null || run.approvedGraphHash !== run.graphHash) {
        throw new EngineError("graph_not_approved");
        }
        if (!["draft", "awaiting_graph_approval", "queued"].includes(run.status)) {
        throw new EngineError("run_not_startable", `run status is ${run.status}`);
        }
        const validation = validateGraphAgainstPolicy(run.graph, run.policy);
        if (!validation.ok) throw new EngineError("graph_policy_violation", undefined, validation.violations);
        const diffBaseRef = typeof run.runInput["diffBaseRef"] === "string" && run.runInput["diffBaseRef"].trim().length > 0
          ? run.runInput["diffBaseRef"].trim() : undefined;
        const midGraph = run.runInput["_midGraph"] === true;
        const inspection = await ports.host.inspectWorkspace({
          repoPath: run.environmentPath,
          ...(diffBaseRef !== undefined
            ? { diffBaseRef }
            : midGraph && run.baseBranch.length > 0
              ? { baseBranch: run.baseBranch }
              : {}),
        });
        const now = ports.clock.nowMs();
        const resolvedBase = run.baseSha ?? inspection.resolvedDiffBaseSha ?? inspection.headSha;
        const next: WorkflowRunRecord = {
          ...run, status: "running", baseSha: resolvedBase,
          activeSince: now, updatedAt: now };
        await ports.store.putRun(next);
        await emit(runId, `run:${runId}:started`, "run_started",
          { graphVersion: run.graphVersion, graphHash: run.graphHash, baseSha: resolvedBase });
        return { status: next.status };
      });
    },
    approveGraph: (input) => approveGraphControl(deps, input),
    stepRun: (runId) => withRunLock(runId, () => stepRunLocked(runId)),
    async submitNodeOutput(input) {
      return withRunLock(input.runId, async () => {
        const state = await loadState(input.runId);
        const exec = findExecution(state, input.nodeExecId);
        if (!exec) return rejectSubmit("unknown_execution", input.nodeExecId, null);
        if (exec.visitIndex !== input.visitIndex || exec.attempt !== input.attempt || exec.fence !== input.fence) {
          await emit(input.runId, `submit:${exec.id}:${input.fence}:rejected`, "stale_submission", {
            expected: { visitIndex: exec.visitIndex, attempt: exec.attempt, fence: exec.fence },
        received: { visitIndex: input.visitIndex, attempt: input.attempt, fence: input.fence } }, exec.id);
        return rejectSubmit("stale_fence", exec.id, exec.status);
        }
        return submitExecution(input.runId, exec.id, input.output);
      });
    },
    resolveGate: (input) => resolveGateControl(deps, input),
    waiveArtifact: (input) => waiveArtifactControl(deps, input),
    onThreadSettled: (input) => onThreadSettledControl(deps, input),
    failExecutionByThread: (input) => failExecutionByThreadControl(deps, input),
    pauseRun: (input) => pauseRunControl(deps, input),
    resumeRun: (runId) => resumeRunControl(deps, runId),
    cancelRun: (input) => cancelRunControl(deps, input),
    retryNode: (input) => retryNodeControl(deps, input),
    rollbackRun: (input) => rollbackRunControl(deps, input),
    async applySliceReplan(input) {
      return withRunLock(input.runId, async () => {
        const state = await loadState(input.runId);
        const strikes = state.executions.filter((record) =>
        record.nodeId === input.failedNodeId && record.parentExecId === null && record.status === "failed").length;
        if (strikes < 2) {
        throw new EngineError("two_strikes_required", `slice "${input.failedNodeId}" has ${strikes} strike(s)`);
        }
        const patch = compileSliceReplanPatch({
          graph: state.graph, failedNodeId: input.failedNodeId,
        replan: input.replan, policy: state.run.policy,
      });
        let run = await applyGraphPatch(ports, state, patch);
        const now = ports.clock.nowMs();
        if (run.status === "blocked" || run.status === "failed") {
        run = { ...run, status: "running", activeSince: now, updatedAt: now };
        await ports.store.putRun(run);
        }
        for (const record of state.executions) {
        if (record.nodeId !== input.failedNodeId) continue;
        if (record.parentExecId !== null) continue;
        if (record.status !== "failed" && record.status !== "running") continue;
        await ports.store.putNodeExecution({ ...record, status: "stale", finishedAt: now });
        }
        return { graphVersion: run.graphVersion, addedNodeIds: patch.addedNodeIds };
      });
    },
    async reconcileOnStartup() {
      return reconcileRuns(ports, withRunLock, loadState, {
        settleIdle: async (state, record, output) => {
        const result = await submitExecution(state.run.id, record.id, output);
        return result.status !== null && result.status !== "running";
        } });
    } };
}
export { EngineError };
