import { z } from "zod";
import type {
  ConditionContext, ConditionFinding, ConditionNodeResult, WorkflowGraph,
} from "../lib/graph-ir.ts";
import { indexGraph, reachableFrom, stableNodeOrder, type GraphIndex } from "../lib/graph-query.ts";
import type { NodeId } from "../lib/ids.ts";
import type {
  KernelPorts, WorkflowArtifactRecord, WorkflowEventRecord, WorkflowNodeExecutionRecord,
  WorkflowRunRecord, WorkflowWorktreeRecord,
} from "./ports.ts";
import { parseFindingState, type FindingState } from "./reducers/finding-reducer.ts";
/**
 * Derived run state plus the transition rules of the token model.
 *
 * Nothing here is cached across `await`: readiness is recomputed from persisted
 * rows, so a crash between any two writes cannot strand a phantom in-memory
 * frontier. Flow tokens are derived the same way — a node re-enters only when a
 * completed router actually selected the edge back to it.
 */
const PASSED_STATUSES: ReadonlySet<string> = new Set(["passed", "skipped"]);
const OPEN_STATUSES: ReadonlySet<string> = new Set(["running", "awaiting_human"]);
export interface RunState {
  readonly run: WorkflowRunRecord; readonly graph: WorkflowGraph; readonly index: GraphIndex;
  readonly executions: readonly WorkflowNodeExecutionRecord[];
  readonly artifacts: readonly WorkflowArtifactRecord[];
  readonly worktrees: readonly WorkflowWorktreeRecord[];
  readonly events: readonly WorkflowEventRecord[];
  readonly values: Readonly<Record<string, unknown>>;
  readonly findings: readonly FindingState[];
}
export function isPassed(record: WorkflowNodeExecutionRecord): boolean {
  return PASSED_STATUSES.has(record.status);
}
export function isOpen(record: WorkflowNodeExecutionRecord): boolean {
  return OPEN_STATUSES.has(record.status);
}
export function passedExecutions(state: RunState, nodeId: NodeId): readonly WorkflowNodeExecutionRecord[] {
  return state.executions.filter((record) =>
    record.nodeId === nodeId && record.parentExecId === null && isPassed(record));
}
/** Output of a node at the requested visit; `undefined` when not reached yet. */
export function nodeOutputAt(
  state: RunState, nodeId: NodeId, visit: "latest" | "first" | number = "latest",
): unknown {
  const passed = passedExecutions(state, nodeId);
  if (passed.length === 0) return undefined;
  if (visit === "first") return passed[0]?.output;
  if (visit === "latest") return passed[passed.length - 1]?.output;
  return passed.find((record) => record.visitIndex === visit)?.output;
}
export function latestExecution(state: RunState, nodeId: NodeId): WorkflowNodeExecutionRecord | undefined {
  const rows = state.executions.filter((record) => record.nodeId === nodeId && record.parentExecId === null);
  return rows[rows.length - 1];
}
export interface NodeProgress {
  readonly nodeId: NodeId;
  /** Next visit that has not completed yet (0-based). */
  readonly visitIndex: number;
  readonly activations: number;
  readonly open: WorkflowNodeExecutionRecord | null;
  readonly failedAttempts: number;
  readonly executions: readonly WorkflowNodeExecutionRecord[];
}
/**
 * Nodes still live in this run: a router that has already settled only keeps
 * its selected `routeTo` target(s) alive, so reconvergence barriers after an
 * exclusive `branch` wait for active arms and never deadlock on untaken arms.
 */
function computeLiveNodes(state: RunState): ReadonlySet<NodeId> {
  const live = new Set<NodeId>();
  const queue: NodeId[] = [state.graph.entryNodeId];
  for (const record of state.executions) {
    if (record.parentExecId === null && state.index.nodeMap.has(record.nodeId)) queue.push(record.nodeId);
  }
  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined || live.has(current)) continue;
    live.add(current);
    const node = state.index.nodeMap.get(current);
    if (node?.kind === "router") {
      const passed = passedExecutions(state, current);
      if (passed.length > 0) {
        for (const record of passed) {
          if (record.routeTo && state.index.nodeMap.has(record.routeTo)) queue.push(record.routeTo);
        }
        continue;
      }
    }
    for (const next of state.index.outgoing.get(current) ?? []) queue.push(next);
  }
  return live;
}

export function countActivations(state: RunState, nodeId: NodeId): number {
  let count = state.graph.entryNodeId === nodeId ? 1 : 0;
  for (const record of state.executions) {
    if (!isPassed(record) || record.parentExecId !== null || record.nodeId === nodeId) continue;
    const source = state.index.nodeMap.get(record.nodeId);
    if (source?.kind === "router" && record.routeTo === nodeId) count += 1;
  }
  const live = computeLiveNodes(state);
  const reachable = reachableFrom(state.index, nodeId, true);
  const predecessors = (state.index.forwardIncoming.get(nodeId) ?? [])
    .filter((pred) => state.index.nodeMap.get(pred)?.kind !== "router");
  const loopPreds = predecessors.filter((pred) => reachable.has(pred));
  const forwardPreds = predecessors.filter((pred) => !reachable.has(pred) && live.has(pred));
  for (const pred of loopPreds) count += passedExecutions(state, pred).length;
  if (forwardPreds.length > 0) {
    let maxVisit = -1;
    for (const pred of forwardPreds) {
      for (const record of passedExecutions(state, pred)) {
        if (record.visitIndex > maxVisit) maxVisit = record.visitIndex;
      }
    }
    for (let visit = 0; visit <= maxVisit; visit += 1) {
      if (forwardPreds.every((pred) =>
        passedExecutions(state, pred).some((record) => record.visitIndex >= visit))) count += 1;
    }
  }
  return count;
}
export function nodeProgress(state: RunState, nodeId: NodeId): NodeProgress {
  const executions = state.executions.filter((record) =>
    record.nodeId === nodeId && record.parentExecId === null);
  const passedVisits = new Set(executions.filter(isPassed).map((record) => record.visitIndex));
  let visitIndex = 0;
  while (passedVisits.has(visitIndex)) visitIndex += 1;
  const atVisit = executions.filter((record) => record.visitIndex === visitIndex);
  return {
    nodeId, visitIndex, activations: countActivations(state, nodeId),
    open: executions.find(isOpen) ?? null,
    failedAttempts: atVisit.filter((record) => record.status === "failed").length,
    executions };
}
/**
 * A node may run when a token reached it, no execution is open, and every
 * forward predecessor has already passed at or beyond the same visit. The
 * barrier is what makes a fan-in node run once per round, not once per token.
 */
function barrierSatisfied(state: RunState, nodeId: NodeId, visitIndex: number): boolean {
  const live = computeLiveNodes(state);
  for (const predecessor of state.index.forwardIncoming.get(nodeId) ?? []) {
    if (!live.has(predecessor)) continue;
    const activations = countActivations(state, predecessor);
    if (activations === 0) continue;
    const reactivated = activations > visitIndex;
    const passed = passedExecutions(state, predecessor).some((record) =>
      reactivated ? record.visitIndex >= visitIndex : true);
    if (!passed) return false;
  }
  return true;
}
export function maxRetriesOf(node: WorkflowGraph["nodes"][number]): number {
  if (node.kind === "agent") return node.maxRetries ?? 0;
  if (node.kind === "host_exec") return node.maxRetries ?? 0;
  return 0;
}
export function isNodeReady(state: RunState, nodeId: NodeId, manualRetries = 0): boolean {
  if (state.run.status !== "running") return false;
  const node = state.index.nodeMap.get(nodeId);
  if (!node) return false;
  const progress = nodeProgress(state, nodeId);
  if (progress.open) return false;
  if (progress.activations <= progress.visitIndex) return false;
  if (!barrierSatisfied(state, nodeId, progress.visitIndex)) return false;
  if (progress.failedAttempts > 0) {
    return progress.failedAttempts <= maxRetriesOf(node) + manualRetries;
  }
  return true;
}
export function readyNodeIds(
  state: RunState, manualRetries: ReadonlyMap<string, number> = new Map(),
): readonly NodeId[] {
  return stableNodeOrder(state.index).filter((nodeId) =>
    isNodeReady(state, nodeId, manualRetries.get(retryKey(nodeId, nodeProgress(state, nodeId).visitIndex)) ?? 0),
  );
}
export function retryKey(nodeId: NodeId, visitIndex: number): string {
  return `${nodeId}:${visitIndex}`;
}
export const RetryAllowanceSchema = z.record(z.string().max(120), z.number().int().min(0).max(8));
export function retryConfigKey(runId: string): string {
  return `manual_retries:${runId}`;
}
export async function loadRetryAllowances(ports: KernelPorts, runId: string): Promise<ReadonlyMap<string, number>> {
  const parsed = RetryAllowanceSchema.safeParse(await ports.store.getConfig(retryConfigKey(runId)));
  return new Map(parsed.success ? Object.entries(parsed.data) : []);
}
export async function bumpRetryAllowance(
  ports: KernelPorts, runId: string, nodeId: NodeId, visitIndex: number,
): Promise<void> {
  const current = await loadRetryAllowances(ports, runId);
  const next: Record<string, number> = Object.fromEntries(current);
  const key = retryKey(nodeId, visitIndex);
  next[key] = (current.get(key) ?? 0) + 1;
  await ports.store.setConfig(retryConfigKey(runId), next);
}
function fanoutItems(output: unknown): readonly { readonly status: string }[] | undefined {
  if (typeof output !== "object" || output === null) return undefined;
  const items = (output as { items?: unknown }).items;
  if (!Array.isArray(items)) return undefined;
  return items.map((item) => ({
    status: typeof item === "object" && item !== null && "status" in item
      ? String((item as { status: unknown }).status) : "failed" }));
}
export function conditionContext(state: RunState): ConditionContext {
  const nodes: Record<string, ConditionNodeResult> = {};
  const values: Record<string, unknown> = {
    ...state.run.runInput,
    run: {
      ...state.run.runInput, id: state.run.id, status: state.run.status,
      baseBranch: state.run.baseBranch, activeCheckpointSha: state.run.activeCheckpointSha } };
  for (const node of state.graph.nodes) {
    const progress = nodeProgress(state, node.id);
    const latest = progress.executions[progress.executions.length - 1];
    const status = latest ? String(latest.status) : "pending";
    const items = fanoutItems(nodeOutputAt(state, node.id, "latest"));
    nodes[node.id] = items ? { status, items } : { status };
    const output = nodeOutputAt(state, node.id, "latest");
    if (output !== undefined) values[node.id] = output;
  }
  values["nodes"] = nodes;
  const openFindings: ConditionFinding[] = state.findings
    .filter((finding) => finding.status === "open")
    .map((finding) => ({ severity: finding.severity, status: finding.status }));
  return { values, nodes, openFindings };
}
export async function loadRunState(ports: KernelPorts, runId: string): Promise<RunState | null> {
  const run = await ports.store.getRun(runId);
  if (!run) return null;
  const artifacts = await ports.store.listArtifacts(runId);
  const findings = artifacts
    .filter((artifact) => artifact.kind === "finding")
    .map((artifact) => parseFindingState(artifact.payload))
    .filter((finding): finding is FindingState => finding !== null);
  const state: RunState = {
    run, graph: run.graph, index: indexGraph(run.graph),
    executions: await ports.store.listNodeExecutions(runId), artifacts,
    worktrees: await ports.store.listWorktrees(runId), events: await ports.store.listEvents(runId),
    values: {}, findings };
  return { ...state, values: conditionContext(state).values ?? {} };
}
export interface EmitEventInput {
  readonly runId: string; readonly eventKey: string; readonly eventType: string;
  readonly actor?: string; readonly nodeExecId?: string | null; readonly payload?: unknown;
}
/** Idempotent append: the store's unique key decides, not the caller. */
export async function emitEvent(ports: KernelPorts, input: EmitEventInput): Promise<boolean> {
  return ports.store.appendEvent({
    runId: input.runId, nodeExecId: input.nodeExecId ?? null, eventKey: input.eventKey,
    eventType: input.eventType, actor: input.actor ?? "kernel",
    payload: input.payload ?? null, createdAt: ports.clock.nowMs(),
  });
}
/** Running time only; waiting for a human never spends the duration budget. */
export function activeDurationMs(run: WorkflowRunRecord, nowMs: number): number {
  const live = run.activeSince === null ? 0 : Math.max(0, nowMs - run.activeSince);
  return run.activeDurationMs + live;
}
export function findExecution(state: RunState, execId: string): WorkflowNodeExecutionRecord | null {
  return state.executions.find((record) => record.id === execId) ?? null;
}
