import {
  deliveryKindOf,
  isMutatingNode,
  isProjectGatesNode,
  type WorkflowGraph,
} from "./graph-ir.ts";
import {
  computeDominators,
  nodesOnAnyPath,
  reachableFrom,
  type GraphIndex,
} from "./graph-query.ts";
import type { NodeId } from "./ids.ts";
import {
  recordViolation as record,
  type Violations,
} from "./policy-types.ts";

/** The zero-gate delivery lock: dominators plus a mutation-free path. */

export function checkGates(
  index: GraphIndex,
  graph: WorkflowGraph,
  violations: Violations,
): void {
  const deliveryIds = new Set<NodeId>();
  for (const node of graph.nodes) {
    if (deliveryKindOf(node)) deliveryIds.add(node.id);
  }
  if (deliveryIds.size === 0) return;

  const prove = (
    deliveryId: NodeId,
    dominators: ReadonlySet<NodeId> | undefined,
  ): void => {
    const gateIds = [...(dominators ?? new Set<NodeId>([deliveryId]))].filter(
      (id) => {
        if (id === deliveryId) return false;
        const node = index.nodeMap.get(id);
        return node !== undefined && isProjectGatesNode(node);
      },
    );
    if (gateIds.length === 0) {
      record(
        violations,
        "K01_UNGATED_DELIVERY",
        `delivery node "${deliveryId}" is not dominated by host_exec(project_gates)`,
        [deliveryId],
      );
      return;
    }

    for (const gateId of gateIds) {
      const path = nodesOnAnyPath(index, gateId, deliveryId);
      const mutating = [...path].filter((id) => {
        if (id === gateId || id === deliveryId) return false;
        const node = index.nodeMap.get(id);
        return node !== undefined && isMutatingNode(node);
      });
      if (mutating.length === 0) return;
    }

    record(
      violations,
      "K01_MUTATION_AFTER_GATE",
      `delivery node "${deliveryId}" has a mutating node between its project gate and the delivery`,
      [deliveryId, ...gateIds],
    );
  };

  const entry = graph.entryNodeId;
  const fromEntry = reachableFrom(index, entry);
  const entryDominators = computeDominators(index, entry);
  for (const deliveryId of deliveryIds) {
    if (fromEntry.has(deliveryId)) {
      prove(deliveryId, entryDominators.get(deliveryId));
    }
  }

  // A loop re-enters at its body head; a gate that only ran before the loop
  // must not count for deliveries reached on the second iteration.
  for (const edge of graph.edges) {
    if (edge.kind !== "loop_back") continue;
    const target = edge.to;
    if (!index.nodeMap.has(target)) continue;
    const fromLoop = reachableFrom(index, target);
    const loopDominators = computeDominators(index, target);
    for (const deliveryId of deliveryIds) {
      if (deliveryId === target || fromLoop.has(deliveryId)) {
        prove(deliveryId, loopDominators.get(deliveryId));
      }
    }
  }
}

