import type { WorkflowGraph, WorkflowNodeSpec } from "./graph-ir.ts";
import type { NodeId } from "./ids.ts";

/** Pure read-only graph queries for policy proofs, slicing, and compilation. */
export interface GraphIndex {
  readonly graph: WorkflowGraph;
  readonly nodeMap: ReadonlyMap<NodeId, WorkflowNodeSpec>;
  readonly ids: readonly NodeId[];
  readonly order: ReadonlyMap<NodeId, number>;
  readonly outgoing: ReadonlyMap<NodeId, readonly NodeId[]>;
  readonly incoming: ReadonlyMap<NodeId, readonly NodeId[]>;
  readonly forwardOutgoing: ReadonlyMap<NodeId, readonly NodeId[]>;
  readonly forwardIncoming: ReadonlyMap<NodeId, readonly NodeId[]>;
}

const pushInto = (map: Map<NodeId, NodeId[]>, from: NodeId, to: NodeId) => {
  const list = map.get(from);
  if (list) list.push(to); else map.set(from, [to]);
};

export function indexGraph(graph: WorkflowGraph): GraphIndex {
  const nodeMap = new Map<NodeId, WorkflowNodeSpec>(graph.nodes.map((node) => [node.id, node]));
  const ids = graph.nodes.map((node) => node.id);
  const order = new Map(ids.map((id, index) => [id, index]));
  const outgoing = new Map<NodeId, NodeId[]>();
  const incoming = new Map<NodeId, NodeId[]>();
  const forwardOutgoing = new Map<NodeId, NodeId[]>();
  const forwardIncoming = new Map<NodeId, NodeId[]>();
  for (const node of graph.nodes) {
    outgoing.set(node.id, []); incoming.set(node.id, []);
    forwardOutgoing.set(node.id, []); forwardIncoming.set(node.id, []);
  }
  for (const edge of graph.edges) {
    if (!nodeMap.has(edge.from) || !nodeMap.has(edge.to)) continue;
    pushInto(outgoing, edge.from, edge.to);
    pushInto(incoming, edge.to, edge.from);
    if (edge.kind !== "loop_back") {
      pushInto(forwardOutgoing, edge.from, edge.to);
      pushInto(forwardIncoming, edge.to, edge.from);
    }
  }
  return { graph, nodeMap, ids, order, outgoing, incoming, forwardOutgoing, forwardIncoming };
}

type Adjacency = ReadonlyMap<NodeId, readonly NodeId[]>;

function walk(adjacency: Adjacency, start: NodeId): Set<NodeId> {
  const reached = new Set<NodeId>();
  const stack: NodeId[] = [start];
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined || reached.has(current)) continue;
    reached.add(current);
    const next = adjacency.get(current) ?? [];
    for (let i = next.length - 1; i >= 0; i -= 1) {
      const neighbor = next[i];
      if (neighbor !== undefined) stack.push(neighbor);
    }
  }
  return reached;
}

export function reachableFrom(index: GraphIndex, start: NodeId, includeLoopBack = false): ReadonlySet<NodeId> {
  return walk(includeLoopBack ? index.outgoing : index.forwardOutgoing, start);
}

export function reachableTo(index: GraphIndex, target: NodeId, includeLoopBack = false): ReadonlySet<NodeId> {
  return walk(includeLoopBack ? index.incoming : index.forwardIncoming, target);
}

export function canReach(index: GraphIndex, from: NodeId, to: NodeId, includeLoopBack = false): boolean {
  return reachableFrom(index, from, includeLoopBack).has(to);
}

export function mutuallyUnreachable(index: GraphIndex, left: NodeId, right: NodeId, includeLoopBack = true): boolean {
  return left !== right && !canReach(index, left, right, includeLoopBack) && !canReach(index, right, left, includeLoopBack);
}

export interface TopologicalOrder {
  readonly order: readonly NodeId[]; readonly acyclic: boolean; readonly cyclic: readonly NodeId[];
}

export function topologicalOrder(index: GraphIndex): TopologicalOrder {
  const inDegree = new Map<NodeId, number>(index.ids.map((id) => [id, 0]));
  for (const id of index.ids) {
    for (const to of index.forwardOutgoing.get(id) ?? []) inDegree.set(to, (inDegree.get(to) ?? 0) + 1);
  }
  const byDeclaration = (a: NodeId, b: NodeId) => (index.order.get(a) ?? 0) - (index.order.get(b) ?? 0);
  const ready = index.ids.filter((id) => (inDegree.get(id) ?? 0) === 0).sort(byDeclaration);
  const order: NodeId[] = [];
  while (ready.length > 0) {
    const next = ready.shift();
    if (next === undefined) break;
    order.push(next);
    for (const to of index.forwardOutgoing.get(next) ?? []) {
      const remaining = (inDegree.get(to) ?? 0) - 1;
      inDegree.set(to, remaining);
      if (remaining === 0) { ready.push(to); ready.sort(byDeclaration); }
    }
  }
  const cyclic = index.ids.filter((id) => !order.includes(id));
  return { order, acyclic: cyclic.length === 0, cyclic };
}

/** Exact dominators over the forward graph, rooted at `entry`. */
export function computeDominators(index: GraphIndex, entry: NodeId): ReadonlyMap<NodeId, ReadonlySet<NodeId>> {
  const reachable = reachableFrom(index, entry);
  const all = [...reachable];
  const dominators = new Map<NodeId, Set<NodeId>>();
  for (const id of index.ids) {
    dominators.set(id, !reachable.has(id) || id === entry ? new Set([id]) : new Set(all));
  }
  const maxRounds = Math.max(1, all.length) * 4 + 4;
  for (let round = 0; round < maxRounds; round += 1) {
    let changed = false;
    for (const id of all) {
      if (id === entry) continue;
      const preds = (index.forwardIncoming.get(id) ?? []).filter((pred) => reachable.has(pred));
      const next = new Set<NodeId>([id]);
      if (preds.length > 0) {
        for (const candidate of all) {
          if (candidate !== id && preds.every((pred) => dominators.get(pred)?.has(candidate) ?? false)) {
            next.add(candidate);
          }
        }
      }
      const prev = dominators.get(id);
      if (!prev || prev.size !== next.size || ![...next].every((value) => prev.has(value))) {
        dominators.set(id, next);
        changed = true;
      }
    }
    if (!changed) break;
  }
  return dominators;
}

export function nodesOnAnyPath(index: GraphIndex, from: NodeId, to: NodeId, includeLoopBack = false): ReadonlySet<NodeId> {
  const onward = reachableFrom(index, from, includeLoopBack);
  const backward = reachableTo(index, to, includeLoopBack);
  const result = new Set<NodeId>();
  for (const id of onward) if (backward.has(id)) result.add(id);
  return result;
}

/** Dominator proof: true when `left` and `right` live on distinct arms of a 1-shot branch router. */
export function areMutuallyExclusive(
  index: GraphIndex, left: NodeId, right: NodeId,
  dominators: ReadonlyMap<NodeId, ReadonlySet<NodeId>> = computeDominators(index, index.graph.entryNodeId),
): boolean {
  if (left === right) return false;
  const leftDoms = dominators.get(left);
  const rightDoms = dominators.get(right);
  if (!leftDoms || !rightDoms) return false;
  for (const node of index.graph.nodes) {
    if (node.kind !== "router" || node.maxVisits !== 1) continue;
    if (index.graph.edges.some((edge) => edge.from === node.id && edge.kind === "loop_back")) continue;
    if (!leftDoms.has(node.id) || !rightDoms.has(node.id)) continue;
    const armHeads = [...new Set(index.forwardOutgoing.get(node.id) ?? [])]
      .filter((head) => head !== node.id && (dominators.get(head)?.has(node.id) ?? false));
    const leftHead = armHeads.find((head) => leftDoms.has(head));
    const rightHead = armHeads.find((head) => rightDoms.has(head));
    if (leftHead !== undefined && rightHead !== undefined && leftHead !== rightHead) return true;
  }
  return false;
}

export function canRunConcurrently(
  index: GraphIndex, left: NodeId, right: NodeId,
  dominators?: ReadonlyMap<NodeId, ReadonlySet<NodeId>>,
): boolean {
  return mutuallyUnreachable(index, left, right) && !areMutuallyExclusive(index, left, right, dominators);
}

export function stableNodeOrder(index: GraphIndex): readonly NodeId[] {
  const { order, acyclic } = topologicalOrder(index);
  if (acyclic) return order;
  const seen = new Set(order);
  return [...order, ...index.ids.filter((id) => !seen.has(id))];
}
