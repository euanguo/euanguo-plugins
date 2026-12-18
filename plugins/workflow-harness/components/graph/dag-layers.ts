import {
  collectConditionNodeIds, deliveryKindOf, type InputBinding, type WorkflowGraph, type WorkflowNodeSpec,
} from "../../lib/graph-ir.ts";
import { computeDominators, indexGraph } from "../../lib/graph-query.ts";
import type { NodeId } from "../../lib/ids.ts";
import type { GlobalPolicy } from "../../lib/policy.ts";

/**
 * Pure layout and safety math for the DAG canvas.
 *
 */

export interface DagLayer {
  readonly depth: number;
  readonly nodeIds: readonly NodeId[];
}

export interface LoopJump {
  readonly from: NodeId;
  readonly to: NodeId;
  readonly maxVisits: number;
  readonly label: string;
}

export interface DagLayout {
  readonly layers: readonly DagLayer[];
  readonly loopJumps: readonly LoopJump[];
  readonly depth: ReadonlyMap<NodeId, number>;
  /** Nodes the forward walk could not settle; rendered in a trailing row. */
  readonly cyclic: readonly NodeId[];
}

export interface DisableDecision {
  readonly allowed: boolean;
  readonly reason?: string;
}

/** Just enough of a node execution row to render a card without the store. */
export interface ExecutionLike {
  readonly nodeId: string;
  readonly status: string;
  readonly visitIndex: number;
  readonly attempt: number;
  readonly threadId: string | null;
}

export interface NodeRuntime {
  readonly status: string;
  readonly visits: number;
  readonly attempts: number;
  readonly threadId: string | null;
}

const DELIVERY_LABELS = {
  local_commit: "本地提交",
  merge_worktrees: "合并 worktree",
  merge_selected_worktree: "合并选中的 worktree" } as const;

/** Kahn layering with a stable tie-break by the graph's own node order. */
export function computeDagLayers(graph: WorkflowGraph): DagLayout {
  const index = indexGraph(graph);
  const depth = new Map<NodeId, number>();
  const indegree = new Map<NodeId, number>();
  for (const id of index.ids) {
    indegree.set(id, (index.forwardIncoming.get(id) ?? []).length);
  }

  const byOrder = (left: NodeId, right: NodeId): number =>
    (index.order.get(left) ?? 0) - (index.order.get(right) ?? 0);
  const ready = index.ids.filter((id) => (indegree.get(id) ?? 0) === 0).sort(byOrder);
  const settled = new Set<NodeId>();

  while (ready.length > 0) {
    const id = ready.shift();
    if (id === undefined) break;
    settled.add(id);
    const base = depth.get(id) ?? 0;
    for (const next of index.forwardOutgoing.get(id) ?? []) {
      depth.set(next, Math.max(depth.get(next) ?? 0, base + 1));
      const remaining = (indegree.get(next) ?? 1) - 1;
      indegree.set(next, remaining);
      if (remaining === 0) ready.push(next);
    }
    ready.sort(byOrder);
  }

  const cyclic = index.ids.filter((id) => !settled.has(id));
  const maxSettled = Math.max(0, ...[...settled].map((id) => depth.get(id) ?? 0));
  for (const id of cyclic) depth.set(id, maxSettled + 1);

  const byDepth = new Map<number, NodeId[]>();
  for (const id of index.ids) {
    const layer = depth.get(id) ?? 0;
    const bucket = byDepth.get(layer);
    if (bucket) bucket.push(id);
    else byDepth.set(layer, [id]);
  }
  const layers = [...byDepth.entries()]
    .sort((left, right) => left[0] - right[0])
    .map(([layer, nodeIds]) => ({ depth: layer, nodeIds: nodeIds.sort(byOrder) }));

  return { layers, loopJumps: loopJumpsOf(graph), depth, cyclic };
}

/**
 * A loop body that has no forward way in: the only edge into its head is the
 * router's `loop_back`, and the chain sequences back into that same router.
 */
export interface PreCheckBranch {
  /** The router that owns the loop: it re-enters `body[0]` and the tail closes back onto it. */
  readonly routerId: NodeId;
  readonly maxVisits: number;
  /** Ordered loop body, head first, tail last. */
  readonly body: readonly NodeId[];
  /** The forward `tail -> router` edge that closes the cycle. */
  readonly closingEdge: { readonly from: NodeId; readonly to: NodeId };
}

/**
 * Every pre-check loop body in the graph, in declaration order.
 *
 */
export function findLoopOnlyBranches(graph: WorkflowGraph): readonly PreCheckBranch[] {
  const index = indexGraph(graph);
  const claimed = new Set<NodeId>();
  const branches: PreCheckBranch[] = [];

  for (const head of index.ids) {
    if (head === graph.entryNodeId || claimed.has(head)) continue;
    if ((index.forwardIncoming.get(head) ?? []).length > 0) continue;
    const owners = new Set(
      graph.edges.filter((edge) => edge.kind === "loop_back" && edge.to === head).map((edge) => edge.from),
    );
    if (owners.size !== 1) continue;
    const routerId = [...owners][0];
    if (routerId === undefined) continue;
    const router = index.nodeMap.get(routerId);
    if (router?.kind !== "router") continue;

    const body: NodeId[] = [head];
    const seen = new Set<NodeId>([head]);
    let cursor = head;
    let closingEdge: PreCheckBranch["closingEdge"] | null = null;
    for (;;) {
      const next = index.forwardOutgoing.get(cursor) ?? [];
      // A fork inside the body, or a dead end, means this is not one clean chain.
      if (next.length !== 1) break;
      const step = next[0];
      if (step === undefined) break;
      if (step === routerId) {
        closingEdge = { from: cursor, to: routerId };
        break;
      }
      if (seen.has(step) || step === graph.entryNodeId) break;
      // A node the main spine also feeds is shared, not owned by this loop.
      if ((index.forwardIncoming.get(step) ?? []).length !== 1) break;
      seen.add(step);
      body.push(step);
      cursor = step;
    }
    if (closingEdge === null) continue;
    for (const nodeId of body) claimed.add(nodeId);
    branches.push({ routerId, maxVisits: router.maxVisits, body, closingEdge });
  }
  return branches;
}

/** One side badge per `loop_back` edge, carrying its router's visit cap. */
export function loopJumpsOf(graph: WorkflowGraph): readonly LoopJump[] {
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const seen = new Set<string>();
  const jumps: LoopJump[] = [];
  for (const edge of graph.edges) {
    if (edge.kind !== "loop_back") continue;
    const key = `${edge.from}\u0000${edge.to}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const from = nodes.get(edge.from);
    jumps.push({
      from: edge.from,
      to: edge.to,
      maxVisits: from?.kind === "router" ? from.maxVisits : 1,
      label: edge.label ?? "回跳" });
  }
  return jumps;
}

/** One timeline row: a rank of the spine, or a loop body nested under its router. */
export type StepTimelineRow =
  | {
      readonly kind: "layer";
      readonly depth: number;
      readonly nodeIds: readonly NodeId[];
    }
  | {
      readonly kind: "branch";
      readonly routerId: NodeId;
      readonly maxVisits: number;
      /** The forward `tail -> router` closing edge, kept so a jump badge can name it. */
      readonly closesAt: NodeId;
      readonly nodeIds: readonly NodeId[];
    };

/**
 * The vertical step stream's order: entry first, every loop body indented right
 * under the router that owns it, then the rest of the spine.
 */
export function computeStepTimeline(graph: WorkflowGraph): readonly StepTimelineRow[] {
  const branches = findLoopOnlyBranches(graph);
  const bodyIds = new Set(branches.flatMap((branch) => branch.body));
  const spine: WorkflowGraph = bodyIds.size === 0 ? graph : {
    ...graph,
    nodes: graph.nodes.filter((node) => !bodyIds.has(node.id)),
    edges: graph.edges.filter(
      (edge) => !bodyIds.has(edge.from) && !bodyIds.has(edge.to),
    ) };
  const branchesByRouter = new Map(branches.map((branch) => [branch.routerId, branch]));
  const rows: StepTimelineRow[] = [];
  for (const layer of computeDagLayers(spine).layers) {
    rows.push({ kind: "layer", depth: layer.depth, nodeIds: layer.nodeIds });
    for (const nodeId of layer.nodeIds) {
      const branch = branchesByRouter.get(nodeId);
      if (!branch) continue;
      rows.push({
        kind: "branch",
        routerId: branch.routerId,
        maxVisits: branch.maxVisits,
        closesAt: branch.closingEdge.to,
        nodeIds: branch.body });
    }
  }
  return rows;
}

/** Latest status, visit count, and attempts per node from raw executions. */
export function summarizeExecutions(
  executions: readonly ExecutionLike[],
): ReadonlyMap<NodeId, NodeRuntime> {
  const attempts = new Map<NodeId, number>();
  const latest = new Map<NodeId, ExecutionLike>();
  for (const execution of executions) {
    attempts.set(execution.nodeId, (attempts.get(execution.nodeId) ?? 0) + 1);
    const current = latest.get(execution.nodeId);
    const newer =
      current === undefined ||
      execution.visitIndex > current.visitIndex ||
      (execution.visitIndex === current.visitIndex && execution.attempt >= current.attempt);
    if (newer) latest.set(execution.nodeId, execution);
  }
  return new Map(
    [...latest].map(([nodeId, execution]) => [
      nodeId,
      {
        status: execution.status,
        visits: execution.visitIndex + 1,
        attempts: attempts.get(nodeId) ?? 1,
        threadId: execution.threadId }]),
  );
}

function bindingRefs(bindings: readonly InputBinding[]): NodeId[] {
  return bindings.flatMap((binding) =>
    binding.source.kind === "node_output" ? [binding.source.nodeId] : [],
  );
}

/** Every node id a node points at, by input binding, condition, or operation. */
export function collectNodeRefs(node: WorkflowNodeSpec): readonly NodeId[] {
  switch (node.kind) {
    case "agent":
      return [...bindingRefs(node.inputs), ...(node.heterogeneity?.excludeVendorOf ?? [])];
    case "fanout":
      return [
        ...(node.items.kind === "from_output" ? [node.items.nodeId] : []),
        ...bindingRefs(node.child.inputs), ...(node.child.heterogeneity?.excludeVendorOf ?? [])];
    case "host_exec": {
      const operation = node.operation;
      if (operation.kind === "read_only_probes") return [operation.probesFrom.nodeId];
      if (operation.kind === "merge_selected_worktree") return [operation.selectionFrom.nodeId];
      if (operation.kind === "cleanup_worktrees") return [operation.fromNodeId];
      return [];
    }
    case "human_gate":
      return [...bindingRefs(node.payloadInputs), ...(node.autoIf ? collectConditionNodeIds(node.autoIf) : [])];
    case "router":
      return [node.defaultTo, ...node.routes.flatMap((route) => [route.to, ...collectConditionNodeIds(route.when)])];
    default:
      return [];
  }
}

function allow(): DisableDecision {
  return { allowed: true };
}

function block(reason: string): DisableDecision {
  return { allowed: false, reason };
}

/**
 * Whether a pre-approval editor may skip this node.
 *
 */
export function canDisableNode(
  graph: WorkflowGraph,
  nodeId: NodeId,
  policy: GlobalPolicy,
): DisableDecision {
  const node = graph.nodes.find((candidate) => candidate.id === nodeId);
  if (!node) return block("节点不在图中");
  if (graph.entryNodeId === nodeId) return block("入口节点不能跳过");
  if (node.kind === "router") return block("路由器承载分支与回环，跳过会留下悬空路由");
  if (node.kind === "human_gate") {
    return block(policy.uiOnlyGateKinds.includes(node.gateKind)
      ? `人类门禁 ${node.gateKind} 属于 ui_only 真实人类锁，不能跳过`
      : "人类门禁必须由人处理，不能跳过");
  }
  if (graph.edges.some((edge) => edge.kind === "loop_back" && (edge.from === nodeId || edge.to === nodeId))) {
    return block("回环节点不能跳过，请改它的 router maxVisits");
  }

  const referrers = graph.nodes.filter(
    (candidate) => candidate.id !== nodeId && collectNodeRefs(candidate).includes(nodeId));
  if (referrers.length > 0) {
    return block(`下游节点 ${referrers.map((entry) => entry.id).join("、")} 引用了它的输出`);
  }

  const delivery = deliveryKindOf(node);
  if (delivery) {
    return block(`该节点承担交付（${DELIVERY_LABELS[delivery]}），只能经门禁证明后运行`);
  }

  const index = indexGraph(graph);
  const dominators = computeDominators(index, graph.entryNodeId);
  const deliveries = graph.nodes.filter(
    (candidate) => deliveryKindOf(candidate) !== null && dominators.get(candidate.id)?.has(nodeId),
  );
  if (node.kind === "host_exec" && node.operation.kind === "project_gates" && deliveries.length > 0) {
    const tier = node.operation.tier;
    const named = deliveries.map((entry) => entry.id).join("、");
    return block((policy.gates[tier] ?? []).length > 0
      ? `该 ${tier} 门禁支配 ${named}，跳过会删掉唯一的 0-Gate 证明`
      : `该 ${tier} 门禁支配交付节点，且该层级未配置命令：跳过会删掉 0-Gate 证明，只把失败推后`);
  }

  return allow();
}

/** Blocked nodes and the reason, for greying out every switch in one pass. */
export function disableBlockers(
  graph: WorkflowGraph,
  policy: GlobalPolicy,
): ReadonlyMap<NodeId, string> {
  const blocked = new Map<NodeId, string>();
  for (const node of graph.nodes) {
    const decision = canDisableNode(graph, node.id, policy);
    if (!decision.allowed && decision.reason) blocked.set(node.id, decision.reason);
  }
  return blocked;
}
