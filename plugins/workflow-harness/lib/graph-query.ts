import type { WorkflowGraph, WorkflowNodeSpec } from "./graph-ir.ts";
import type { NodeId } from "./ids.ts";

/**
 * Read-only graph queries used by the policy proof, the compiler's
 * normalization pass, and the Mermaid exporter.
 *
 * Everything here is pure and deterministic: no Node, no SDK, no clock.
 */

export interface GraphIndex {
  readonly graph: WorkflowGraph;
  readonly nodeMap: ReadonlyMap<NodeId, WorkflowNodeSpec>;
  readonly ids: readonly NodeId[];
  readonly order: ReadonlyMap<NodeId, number>;
  /** All edges, including loop-back re-entry edges. */
  readonly outgoing: ReadonlyMap<NodeId, readonly NodeId[]>;
  readonly incoming: ReadonlyMap<NodeId, readonly NodeId[]>;
  /** Forward edges only; removing loop-back edges must leave a DAG. */
  readonly forwardOutgoing: ReadonlyMap<NodeId, readonly NodeId[]>;
  readonly forwardIncoming: ReadonlyMap<NodeId, readonly NodeId[]>;
}

function pushInto(
  map: Map<NodeId, NodeId[]>,
  from: NodeId,
  to: NodeId,
): void {
  const list = map.get(from);
  if (list) list.push(to);
  else map.set(from, [to]);
}

export function indexGraph(graph: WorkflowGraph): GraphIndex {
  const nodeMap = new Map<NodeId, WorkflowNodeSpec>(
    graph.nodes.map((node) => [node.id, node]),
  );
  const ids = graph.nodes.map((node) => node.id);
  const order = new Map(ids.map((id, index) => [id, index]));
  const outgoing = new Map<NodeId, NodeId[]>();
  const incoming = new Map<NodeId, NodeId[]>();
  const forwardOutgoing = new Map<NodeId, NodeId[]>();
  const forwardIncoming = new Map<NodeId, NodeId[]>();

  for (const node of graph.nodes) {
    outgoing.set(node.id, []);
    incoming.set(node.id, []);
    forwardOutgoing.set(node.id, []);
    forwardIncoming.set(node.id, []);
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

  return {
    graph,
    nodeMap,
    ids,
    order,
    outgoing,
    incoming,
    forwardOutgoing,
    forwardIncoming,
  };
}

type Adjacency = ReadonlyMap<NodeId, readonly NodeId[]>;

function adjacencyFor(index: GraphIndex, includeLoopBack: boolean): Adjacency {
  return includeLoopBack ? index.outgoing : index.forwardOutgoing;
}

function reverseAdjacencyFor(
  index: GraphIndex,
  includeLoopBack: boolean,
): Adjacency {
  return includeLoopBack ? index.incoming : index.forwardIncoming;
}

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

export function reachableFrom(
  index: GraphIndex,
  start: NodeId,
  includeLoopBack = false,
): ReadonlySet<NodeId> {
  return walk(adjacencyFor(index, includeLoopBack), start);
}

export function reachableTo(
  index: GraphIndex,
  target: NodeId,
  includeLoopBack = false,
): ReadonlySet<NodeId> {
  return walk(reverseAdjacencyFor(index, includeLoopBack), target);
}

export function canReach(
  index: GraphIndex,
  from: NodeId,
  to: NodeId,
  includeLoopBack = false,
): boolean {
  return reachableFrom(index, from, includeLoopBack).has(to);
}

export function mutuallyUnreachable(
  index: GraphIndex,
  left: NodeId,
  right: NodeId,
  includeLoopBack = true,
): boolean {
  if (left === right) return false;
  return (
    !canReach(index, left, right, includeLoopBack) &&
    !canReach(index, right, left, includeLoopBack)
  );
}

export interface TopologicalOrder {
  readonly order: readonly NodeId[];
  readonly acyclic: boolean;
  /** Nodes that remain when Kahn's queue drains; non-empty means a cycle. */
  readonly cyclic: readonly NodeId[];
}

/** Kahn topological order over forward edges, stable by declaration order. */
export function topologicalOrder(index: GraphIndex): TopologicalOrder {
  const inDegree = new Map<NodeId, number>();
  for (const id of index.ids) inDegree.set(id, 0);
  for (const id of index.ids) {
    for (const to of index.forwardOutgoing.get(id) ?? []) {
      inDegree.set(to, (inDegree.get(to) ?? 0) + 1);
    }
  }

  const byDeclaration = (left: NodeId, right: NodeId): number =>
    (index.order.get(left) ?? 0) - (index.order.get(right) ?? 0);

  const ready = index.ids.filter((id) => (inDegree.get(id) ?? 0) === 0);
  ready.sort(byDeclaration);
  const order: NodeId[] = [];

  while (ready.length > 0) {
    const next = ready.shift();
    if (next === undefined) break;
    order.push(next);
    for (const to of index.forwardOutgoing.get(next) ?? []) {
      const remaining = (inDegree.get(to) ?? 0) - 1;
      inDegree.set(to, remaining);
      if (remaining === 0) {
        ready.push(to);
        ready.sort(byDeclaration);
      }
    }
  }

  const cyclic = index.ids.filter((id) => !order.includes(id));
  return { order, acyclic: cyclic.length === 0, cyclic };
}

/**
 * Exact dominators over the forward graph, rooted at `entry`.
 *
 * Standard iterative fixed point: `dom(n) = {n} ∪ ⋂ dom(pred(n))`. Nodes the
 * root cannot reach get the vacuous set `{n}`; callers only use dominator sets
 * for nodes they already proved reachable from the same root.
 */
export function computeDominators(
  index: GraphIndex,
  entry: NodeId,
): ReadonlyMap<NodeId, ReadonlySet<NodeId>> {
  const reachable = reachableFrom(index, entry);
  const all = [...reachable];
  const dominators = new Map<NodeId, Set<NodeId>>();

  for (const id of index.ids) {
    if (!reachable.has(id)) {
      dominators.set(id, new Set([id]));
      continue;
    }
    dominators.set(id, id === entry ? new Set([id]) : new Set(all));
  }

  const maxRounds = Math.max(1, all.length) * 4 + 4;
  for (let round = 0; round < maxRounds; round += 1) {
    let changed = false;
    for (const id of all) {
      if (id === entry) continue;
      const predecessors = (index.forwardIncoming.get(id) ?? []).filter(
        (pred) => reachable.has(pred),
      );
      const next = new Set<NodeId>([id]);
      if (predecessors.length > 0) {
        for (const candidate of all) {
          if (candidate === id) continue;
          let inAll = true;
          for (const pred of predecessors) {
            if (!(dominators.get(pred)?.has(candidate) ?? false)) {
              inAll = false;
              break;
            }
          }
          if (inAll) next.add(candidate);
        }
      }
      const previous = dominators.get(id);
      if (
        !previous ||
        previous.size !== next.size ||
        ![...next].every((value) => previous.has(value))
      ) {
        dominators.set(id, next);
        changed = true;
      }
    }
    if (!changed) break;
  }

  return dominators;
}

/** Nodes that lie on at least one path from `from` to `to`. */
export function nodesOnAnyPath(
  index: GraphIndex,
  from: NodeId,
  to: NodeId,
  includeLoopBack = false,
): ReadonlySet<NodeId> {
  const onward = reachableFrom(index, from, includeLoopBack);
  const backward = reachableTo(index, to, includeLoopBack);
  const result = new Set<NodeId>();
  for (const id of onward) {
    if (backward.has(id)) result.add(id);
  }
  return result;
}

/** Stable ordering of graph nodes by forward topological rank. */
export function stableNodeOrder(index: GraphIndex): readonly NodeId[] {
  const { order, acyclic } = topologicalOrder(index);
  if (!acyclic) {
    const seen = new Set(order);
    return [...order, ...index.ids.filter((id) => !seen.has(id))];
  }
  return order;
}
