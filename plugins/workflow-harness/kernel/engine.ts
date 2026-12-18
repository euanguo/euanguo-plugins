import type { RunStatus, SliceReplan } from "../lib/domain-types.ts";
import { validateGraphAgainstPolicy } from "../lib/policy.ts";
import { checkBudget } from "./broker.ts";
import { applyGraphPatch, dispatchNode, EngineError, finalizeExecution, nextFence } from "./execution.ts";
import { applyAgentSubmission } from "./executors/agent.ts";
import { failure, pass, type ExecutorOutcome } from "./executors/types.ts";
import { acquireCheckoutLock, releaseCheckoutLock, verifyMutation } from "./mutation-gate.ts";
import type { KernelPorts, WorkflowRunRecord } from "./ports.ts";
import { compileSliceReplanPatch, sliceGateNodeId } from "./reducers/wave-plan-compiler.ts";
import { guardArtifactWaive, parseFindingState } from "./reducers/finding-reducer.ts";
import {
  activeDurationMs, bumpRetryAllowance, emitEvent, findExecution, isNodeReady, isOpen, isPassed,
  loadRetryAllowances, loadRunState, nodeProgress, readyNodeIds, retryKey, type RunState,
} from "./state.ts";
import { reconcileRuns, type ReconcileReport } from "./reconcile.ts";

/**
 * The run engine: one serialized mutation queue per run.
 *
 * Every public method takes the run lock, so two concurrent RPC calls can never
 * interleave a fence increment with a submission. The lock is a promise chain,
 * not a boolean: it survives an `await` on a thread or a git call, which is
 * exactly where a naive mutex loses updates.
 */

export interface DispatchedNodeInfo {
  readonly nodeExecId: string; readonly nodeId: string; readonly visitIndex: number;
  readonly attempt: number; readonly fence: number; readonly threadId: string | null;
  readonly status: string;
}

export interface PendingGateView {
  readonly nodeId: string; readonly nodeExecId: string; readonly visitIndex: number;
  readonly gateKind: string; readonly title: string;
}

export interface BlockedNodeView {
  readonly nodeId: string; readonly code: string; readonly message: string;
}

export interface StepResult {
  readonly runId: string; readonly status: RunStatus;
  readonly dispatched: readonly DispatchedNodeInfo[];
  readonly pendingGates: readonly PendingGateView[];
  readonly blocked: readonly BlockedNodeView[];
}

export type RejectionCode =
  | "unknown_execution" | "stale_fence" | "stale_nonce" | "not_running"
  | "node_not_submittable" | "not_a_gate" | "no_pending_gate"
  | "ui_only_requires_client" | "unknown_artifact" | "not_a_finding" | "pending_p0_waiver";

export interface SubmitResult {
  readonly accepted: boolean; readonly code: RejectionCode | "accepted";
  readonly nodeExecId: string; readonly status: string | null; readonly error?: string;
}

export interface WorkflowEngine {
  startRun(input: { readonly runId: string }): Promise<{ readonly status: RunStatus }>;
  approveGraph(input: { readonly runId: string; readonly graphHash: string; readonly callerVerifiedUi: boolean }): Promise<{ readonly status: RunStatus }>;
  stepRun(runId: string): Promise<StepResult>;
  submitNodeOutput(input: {
    readonly runId: string; readonly nodeExecId: string; readonly visitIndex: number;
    readonly attempt: number; readonly fence: number; readonly output: unknown;
  }): Promise<SubmitResult>;
  resolveGate(input: {
    readonly runId: string; readonly nodeId: string; readonly visitIndex?: number;
    readonly decision: "approve" | "reject" | "answer";
    readonly answers?: Readonly<Record<string, unknown>>; readonly note?: string;
    readonly callerVerifiedUi: boolean;
  }): Promise<SubmitResult>;
  waiveArtifact(input: { readonly runId: string; readonly artifactId: string; readonly callerVerifiedUi: boolean; readonly reason: string }): Promise<SubmitResult>;
  onThreadSettled(input: { readonly threadId: string; readonly output: unknown; readonly nonce?: string }): Promise<SubmitResult | null>;
  pauseRun(input: { readonly runId: string; readonly reason?: string }): Promise<{ readonly status: RunStatus }>;
  resumeRun(runId: string): Promise<{ readonly status: RunStatus }>;
  cancelRun(input: { readonly runId: string; readonly reason?: string }): Promise<{ readonly status: RunStatus }>;
  retryNode(input: { readonly runId: string; readonly nodeId: string; readonly visitIndex?: number; readonly reason?: string }): Promise<{ readonly accepted: boolean; readonly nodeExecId: string | null }>;
  rollbackRun(input: { readonly runId: string; readonly targetSha?: string }): Promise<{ readonly status: RunStatus; readonly headSha: string | null }>;
  applySliceReplan(input: { readonly runId: string; readonly failedNodeId: string; readonly replan: SliceReplan }): Promise<{ readonly graphVersion: number; readonly addedNodeIds: readonly string[] }>;
  reconcileOnStartup(): Promise<ReconcileReport>;
}

const ACTIVE_RUN_STATUSES: ReadonlySet<RunStatus> = new Set(["running", "awaiting_human", "blocked"]);

function reject(code: RejectionCode, nodeExecId: string, status: string | null, error?: string): SubmitResult {
  return error ? { accepted: false, code, nodeExecId, status, error } : { accepted: false, code, nodeExecId, status };
}

function blockedNodes(state: RunState, retries: ReadonlyMap<string, number>): readonly BlockedNodeView[] {
  return state.graph.nodes.flatMap((node) => {
    const progress = nodeProgress(state, node.id);
    const allowance = retries.get(retryKey(node.id, progress.visitIndex)) ?? 0;
    if (progress.failedAttempts === 0 || isNodeReady(state, node.id, allowance)) return [];
    return [{
      nodeId: node.id, code: "node_failed",
      message: `${progress.failedAttempts} attempt(s) failed at visit ${progress.visitIndex}`,
    }];
  });
}

function isComplete(state: RunState): boolean {
  return state.graph.nodes.every((node) => state.executions.some(
    (record) => record.nodeId === node.id && isPassed(record)));
}

function pendingGates(state: RunState): readonly PendingGateView[] {
  return state.executions.flatMap((record) => {
    const node = state.index.nodeMap.get(record.nodeId);
    if (record.status !== "awaiting_human" || !node) return [];
    if (node.kind !== "human_gate" && node.kind !== "router") return [];
    return [{
      nodeId: node.id, nodeExecId: record.id, visitIndex: record.visitIndex,
      gateKind: node.kind === "human_gate" ? node.gateKind : "approval", title: node.label,
    }];
  });
}

export function createWorkflowEngine(ports: KernelPorts): WorkflowEngine {
  const locks = new Map<string, Promise<unknown>>();

  function withRunLock<T>(runId: string, task: () => Promise<T>): Promise<T> {
    const run = (locks.get(runId) ?? Promise.resolve()).then(task, task);
    const tail = run.then(() => undefined, () => undefined);
    locks.set(runId, tail);
    void tail.then(() => {
      if (locks.get(runId) === tail) locks.delete(runId);
    });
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
      activeDurationMs: activeDurationMs(state.run, now), updatedAt: now,
    };
    await ports.store.putRun(next);
    await emit(state.run.id, `run:${state.run.id}:${status}`, `run_${status}`, { status });
    return next;
  }
  async function submitExecution(runId: string, execId: string, output: unknown): Promise<SubmitResult> {
    const state = await loadState(runId);
    const exec = findExecution(state, execId);
    if (!exec || exec.status !== "running") return reject("not_running", execId, exec?.status ?? null);
    const node = state.index.nodeMap.get(exec.nodeId);
    if (!node) throw new EngineError("node_missing", `node "${exec.nodeId}" is not in the graph`);
    if (node.kind !== "agent") return reject("node_not_submittable", execId, exec.status);
    const submission = await applyAgentSubmission({ ports, state, node, exec, rawOutput: output });
    const outcome: ExecutorOutcome = {
      ...submission.outcome, artifacts: submission.artifacts,
      ...(submission.patch ? { patch: submission.patch } : {}),
    };
    const row = await finalizeExecution(ports, state, { ...exec, ...submission.recordPatch }, outcome);
    await emit(runId, `node:${row.id}:submitted`, "node_submitted", { status: row.status, error: row.error }, row.id);
    return {
      accepted: row.status === "passed", code: "accepted", nodeExecId: row.id,
      status: row.status, ...(row.error ? { error: row.error } : {}),
    };
  }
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
        const inspection = await ports.host.inspectWorkspace({ repoPath: run.environmentPath });
        const now = ports.clock.nowMs();
        const next: WorkflowRunRecord = {
          ...run, status: "running", baseSha: run.baseSha ?? inspection.headSha,
          activeSince: now, updatedAt: now,
        };
        await ports.store.putRun(next);
        await emit(runId, `run:${runId}:started`, "run_started", { graphVersion: run.graphVersion, graphHash: run.graphHash });
        return { status: next.status };
      });
    },
    async approveGraph({ runId, graphHash, callerVerifiedUi }) {
      return withRunLock(runId, async () => {
        if (!callerVerifiedUi) throw new EngineError("ui_only_requires_client");
        const state = await loadState(runId);
        if (state.run.graphHash !== graphHash) {
          throw new EngineError("graph_hash_mismatch", "approve the exact frozen graph hash");
        }
        const now = ports.clock.nowMs();
        const next: WorkflowRunRecord = {
          ...state.run, status: "queued", approvedGraphHash: graphHash, updatedAt: now,
        };
        await ports.store.putRun(next);
        await emit(runId, `run:${runId}:approved:${graphHash.slice(0, 12)}`, "graph_approved", { graphHash });
        return { status: next.status };
      });
    },
    async stepRun(runId) {
      return withRunLock(runId, async () => {
        const dispatched: DispatchedNodeInfo[] = [];
        const blocked: BlockedNodeView[] = [];
        const lockToken = ports.hash.randomNonce();
        for (let round = 0; round < 64; round += 1) {
          const state = await loadState(runId);
          if (state.run.status !== "running") break;
          const budget = checkBudget({ policy: state.run.policy, run: state.run, nowMs: ports.clock.nowMs() });
          if (!budget.ok) {
            await emit(runId, `run:${runId}:budget:${budget.code}`, "budget_exceeded", { code: budget.code, message: budget.message });
            await finishRun(state, "failed");
            break;
          }
          const retries = await loadRetryAllowances(ports, runId);
          const ready = readyNodeIds(state, retries);
          if (ready.length === 0) {
            blocked.push(...blockedNodes(state, retries));
            break;
          }
          let progressed = false;
          let paused = false;
          for (const nodeId of ready) {
            const current = await loadState(runId);
            if (current.run.status !== "running") break;
            const progress = nodeProgress(current, nodeId);
            if (!isNodeReady(current, nodeId, retries.get(retryKey(nodeId, progress.visitIndex)) ?? 0)) continue;
            const result = await dispatchNode(
              ports, current, nodeId, progress.visitIndex, progress.failedAttempts,
              nextFence(current), lockToken,
            );
            dispatched.push({
              nodeExecId: result.exec.id, nodeId, visitIndex: result.exec.visitIndex,
              attempt: result.exec.attempt, fence: result.exec.fence,
              threadId: result.exec.threadId, status: result.exec.status,
            });
            progressed = true;
            if (result.outcome.status === "awaiting_human") {
              paused = true;
              break;
            }
          }
          const settled = await loadState(runId);
          if (settled.run.status !== "running" || paused || !progressed) break;
          if (isComplete(settled)) break;
        }
        let finalState = await loadState(runId);
        if (finalState.run.status === "running") {
          if (isComplete(finalState)) await finishRun(finalState, "succeeded");
          else if (blocked.length > 0) await finishRun(finalState, "blocked");
        }
        finalState = await loadState(runId);
        return {
          runId, status: finalState.run.status, dispatched,
          pendingGates: pendingGates(finalState), blocked,
        };
      });
    },
    async submitNodeOutput(input) {
      return withRunLock(input.runId, async () => {
        const state = await loadState(input.runId);
        const exec = findExecution(state, input.nodeExecId);
        if (!exec) return reject("unknown_execution", input.nodeExecId, null);
        if (exec.visitIndex !== input.visitIndex || exec.attempt !== input.attempt || exec.fence !== input.fence) {
          await emit(input.runId, `submit:${exec.id}:${input.fence}:rejected`, "stale_submission", {
            expected: { visitIndex: exec.visitIndex, attempt: exec.attempt, fence: exec.fence },
            received: { visitIndex: input.visitIndex, attempt: input.attempt, fence: input.fence },
          }, exec.id);
          return reject("stale_fence", exec.id, exec.status);
        }
        return submitExecution(input.runId, exec.id, input.output);
      });
    },
    async resolveGate(input) {
      return withRunLock(input.runId, async () => {
        const state = await loadState(input.runId);
        const node = state.index.nodeMap.get(input.nodeId);
        if (!node || (node.kind !== "human_gate" && node.kind !== "router")) {
          return reject("not_a_gate", "", null);
        }
        const pending = state.executions
          .filter((record) =>
            record.nodeId === node.id && record.status === "awaiting_human" &&
            (input.visitIndex === undefined || record.visitIndex === input.visitIndex))
          .sort((left, right) => right.fence - left.fence)[0];
        if (!pending) return reject("no_pending_gate", "", null);
        if (node.kind === "human_gate" &&
          state.run.policy.uiOnlyGateKinds.includes(node.gateKind) &&
          node.policy === "ui_only" && !input.callerVerifiedUi) {
          await emit(input.runId, `gate:${pending.id}:rejected_not_client`, "gate_rejected_not_client", { gateKind: node.gateKind }, pending.id);
          return reject("ui_only_requires_client", pending.id, pending.status);
        }
        let outcome: ExecutorOutcome = input.decision === "reject"
          ? failure("gate_rejected")
          : pass({ decision: input.decision, answers: input.answers ?? {}, note: input.note ?? null });
        if (node.kind === "router") {
          // A visit-cap escalation: approving accepts the current state and
          // leaves the loop; rejecting fails the run.
          const exit = node.routes.find((route) => route.isLoopBack !== true);
          const routeTo = exit?.to ?? node.defaultTo;
          outcome = input.decision === "reject"
            ? failure("router_escalation_rejected")
            : pass({ escalated: true, route: routeTo }, { routeTo });
        }
        const row = await finalizeExecution(ports, state, pending, outcome);
        const after = await loadState(input.runId);
        if (after.run.status === "awaiting_human" && pendingGates(after).length === 0) {
          const now = ports.clock.nowMs();
          await ports.store.putRun({ ...after.run, status: "running", activeSince: now, updatedAt: now });
        }
        return {
          accepted: row.status === "passed", code: "accepted", nodeExecId: row.id,
          status: row.status, ...(row.error ? { error: row.error } : {}),
        };
      });
    },
    async waiveArtifact(input) {
      return withRunLock(input.runId, async () => {
        const state = await loadState(input.runId);
        const artifact = state.artifacts.find((record) => record.id === input.artifactId);
        if (!artifact) return reject("unknown_artifact", "", null);
        const finding = parseFindingState(artifact.payload);
        const decision = guardArtifactWaive({
          finding, policy: state.run.policy, callerVerifiedUi: input.callerVerifiedUi,
        });
        if (!decision.allowed) {
          await emit(input.runId, `artifact:${artifact.id}:${decision.code}`, decision.code, {
            reason: input.reason, message: decision.message,
          }, artifact.nodeExecId);
          return reject(
            decision.code === "not_a_finding" ? "not_a_finding" : "pending_p0_waiver",
            artifact.nodeExecId ?? "", artifact.status,
          );
        }
        const now = ports.clock.nowMs();
        await ports.store.putArtifact({
          ...artifact, status: "waived",
          payload: finding ? { ...finding, status: "waived", updatedAt: now } : artifact.payload,
          updatedAt: now,
        });
        await emit(input.runId, `artifact:${artifact.id}:waived`, "artifact_waived", {
          reason: input.reason, severity: finding?.severity ?? null,
        }, artifact.nodeExecId);
        return { accepted: true, code: "accepted", nodeExecId: artifact.nodeExecId ?? "", status: "waived" };
      });
    },
    async onThreadSettled(input) {
      for (const run of await ports.store.listRuns()) {
        if (!ACTIVE_RUN_STATUSES.has(run.status)) continue;
        const match = (await ports.store.listNodeExecutions(run.id))
          .find((record) => record.threadId === input.threadId && isOpen(record));
        if (!match) continue;
        return withRunLock(run.id, async () => {
          const state = await loadState(run.id);
          const node = state.index.nodeMap.get(match.nodeId);
          const fresh = findExecution(state, match.id);
          if (!node || !fresh || fresh.status !== "running") {
            return reject("not_running", match.id, fresh?.status ?? null);
          }
          if (node.kind === "human_gate") {
            if (node.policy === "ui_only") return reject("ui_only_requires_client", match.id, fresh.status);
            const row = await finalizeExecution(ports, state, fresh, pass({ via: "thread", answers: input.output }));
            return { accepted: true, code: "accepted", nodeExecId: row.id, status: row.status };
          }
          if (node.kind !== "agent") return reject("node_not_submittable", match.id, fresh.status);
          // The settle must carry the one-time spawn nonce: a superseded thread
          // cannot land a late answer on a fresh attempt.
          if (fresh.spawnNonce !== null && input.nonce !== fresh.spawnNonce) {
            await emit(run.id, `submit:${fresh.id}:${String(input.nonce)}:stale_nonce`, "stale_submission", { reason: "nonce_mismatch" }, fresh.id);
            return reject("stale_nonce", fresh.id, fresh.status);
          }
          return submitExecution(run.id, fresh.id, input.output);
        });
      }
      return null;
    },
    async pauseRun(input) {
      return withRunLock(input.runId, async () => {
        const state = await loadState(input.runId);
        if (state.run.status !== "running") return { status: state.run.status };
        const now = ports.clock.nowMs();
        const next: WorkflowRunRecord = {
          ...state.run, status: "paused", activeSince: null,
          activeDurationMs: activeDurationMs(state.run, now), updatedAt: now,
        };
        await ports.store.putRun(next);
        await emit(input.runId, `run:${input.runId}:paused:${state.run.activeDurationMs}`, "run_paused", { reason: input.reason ?? null });
        return { status: next.status };
      });
    },
    async resumeRun(runId) {
      return withRunLock(runId, async () => {
        const state = await loadState(runId);
        if (state.run.status !== "paused" && state.run.status !== "blocked") return { status: state.run.status };
        const now = ports.clock.nowMs();
        const next: WorkflowRunRecord = { ...state.run, status: "running", activeSince: now, updatedAt: now };
        await ports.store.putRun(next);
        await emit(runId, `run:${runId}:resumed:${now}`, "run_resumed", {});
        return { status: next.status };
      });
    },
    async cancelRun(input) {
      return withRunLock(input.runId, async () => {
        const state = await loadState(input.runId);
        const now = ports.clock.nowMs();
        for (const record of state.executions) {
          if (!isOpen(record)) continue;
          if (record.threadId) await ports.threads.stop(record.threadId);
          await ports.store.putNodeExecution({ ...record, status: "cancelled", finishedAt: now });
        }
        await releaseCheckoutLock(ports, state.run);
        const next = await finishRun(state, "cancelled");
        await emit(input.runId, `run:${input.runId}:cancel_reason`, "run_cancel_reason", { reason: input.reason ?? null });
        return { status: next.status };
      });
    },
    async retryNode(input) {
      return withRunLock(input.runId, async () => {
        const state = await loadState(input.runId);
        const failed = state.executions
          .filter((record) =>
            record.nodeId === input.nodeId && record.status === "failed" &&
            (input.visitIndex === undefined || record.visitIndex === input.visitIndex))
          .sort((left, right) => right.visitIndex - left.visitIndex || right.attempt - left.attempt)[0];
        if (!failed) return { accepted: false, nodeExecId: null };
        await bumpRetryAllowance(ports, input.runId, input.nodeId, failed.visitIndex);
        if (state.run.status === "blocked" || state.run.status === "failed") {
          const now = ports.clock.nowMs();
          await ports.store.putRun({ ...state.run, status: "running", activeSince: now, updatedAt: now });
        }
        await emit(input.runId, `retry:${failed.id}:${failed.visitIndex}:${failed.attempt}`, "node_retry_requested", {
          reason: input.reason ?? null,
        }, failed.id);
        return { accepted: true, nodeExecId: failed.id };
      });
    },
    async rollbackRun(input) {
      return withRunLock(input.runId, async () => {
        const state = await loadState(input.runId);
        const target = input.targetSha ?? state.run.activeCheckpointSha ?? state.run.baseSha;
        if (!target) throw new EngineError("no_checkpoint", "run has no checkpoint to roll back to");
        const token = ports.hash.randomNonce();
        if (!(await acquireCheckoutLock(ports, state.run, token))) throw new EngineError("checkout_locked");
        const decision = await verifyMutation(ports, {
          run: state.run, graph: state.graph, kind: "rollback", nodeId: state.graph.entryNodeId,
          allowedScope: [], justifications: [], base: "run_base", checkoutLockToken: token,
        });
        if (!decision.allowed) {
          await releaseCheckoutLock(ports, state.run);
          throw new EngineError(`mutation_blocked: ${decision.code}`, decision.message);
        }
        const rolled = await ports.host.rollbackCheckpoint({ repoPath: state.run.environmentPath, sha: target });
        await releaseCheckoutLock(ports, state.run);
        const next = await finishRun(state, "rolled_back");
        return { status: next.status, headSha: rolled.headSha };
      });
    },
    async applySliceReplan(input) {
      return withRunLock(input.runId, async () => {
        const state = await loadState(input.runId);
        const strikes = state.executions.filter(
          (record) => record.nodeId === input.failedNodeId && record.status === "failed",
        ).length;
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
          if (record.nodeId !== input.failedNodeId && record.nodeId !== sliceGateNodeId(input.failedNodeId)) continue;
          if (record.status !== "failed" && record.status !== "running") continue;
          await ports.store.putNodeExecution({ ...record, status: "stale", finishedAt: now });
        }
        return { graphVersion: run.graphVersion, addedNodeIds: patch.addedNodeIds };
      });
    },
    async reconcileOnStartup() {
      return reconcileRuns(ports, withRunLock, loadState);
    },
  };
}

export { EngineError };
