import { collectConditionNodeIds } from "./condition.ts";
import type {
  InputBinding, WorkflowGraph, WorkflowNodeSpec,
} from "./graph-ir.ts";
import { reachableFrom, type GraphIndex } from "./graph-query.ts";
import type { NodeId } from "./ids.ts";
import {
  recordViolation as record, type Violations,
} from "./policy-types.ts";

/** Structural integrity: ids, entry, edge endpoints, references, reachability. */

interface NodeReference {
  readonly target: NodeId;
  readonly label: string;
}

function inputReferences(
  inputs: readonly InputBinding[],
  prefix: string,
): readonly NodeReference[] {
  const references: NodeReference[] = [];
  for (const binding of inputs) {
    const source = binding.source;
    if (source.kind === "node_output") {
      references.push({ target: source.nodeId, label: prefix });
    } else if (
      source.kind === "git_diff" &&
      typeof source.base === "object" &&
      source.base.kind === "node_visit_snapshot"
    ) {
      references.push({ target: source.base.nodeId, label: `${prefix}.base` });
    }
  }
  return references;
}

export function collectNodeReferences(node: WorkflowNodeSpec): readonly NodeReference[] {
  const references: NodeReference[] = [];
  switch (node.kind) {
    case "agent": {
      references.push(...inputReferences(node.inputs, `${node.id}.inputs`));
      for (const excluded of node.heterogeneity?.excludeVendorOf ?? []) {
        references.push({
          target: excluded,
        label: `${node.id}.heterogeneity.excludeVendorOf`,
      });
      }
      for (const upstream of node.waveSliceDefaults?.inheritInputsFrom ?? []) {
        references.push({ target: upstream, label: `${node.id}.waveSliceDefaults.inheritInputsFrom` });
      }
      break;
    }
    case "fanout": {
      if (node.items.kind === "from_output") {
        references.push({ target: node.items.nodeId, label: `${node.id}.items` });
      }
      references.push(
        ...inputReferences(node.child.inputs, `${node.id}.child.inputs`),
      );
      for (const excluded of node.child.heterogeneity?.excludeVendorOf ?? []) {
        references.push({
          target: excluded,
        label: `${node.id}.child.heterogeneity.excludeVendorOf`,
      });
      }
      break;
    }
    case "host_exec": {
      const operation = node.operation;
      if (operation.kind === "read_only_probes") {
        references.push({
          target: operation.probesFrom.nodeId,
        label: `${node.id}.probesFrom`,
      });
      } else if (operation.kind === "merge_selected_worktree") {
        references.push({
          target: operation.selectionFrom.nodeId,
        label: `${node.id}.selectionFrom`,
      });
      } else if (operation.kind === "merge_worktree") {
        for (const sourceId of operation.fromNodeIds) {
          references.push({ target: sourceId, label: `${node.id}.fromNodeIds` });
        }
      } else if (operation.kind === "cleanup_worktrees") {
        references.push({
          target: operation.fromNodeId,
        label: `${node.id}.fromNodeId`,
      });
      }
      break;
    }
    case "human_gate": {
      references.push(...inputReferences(node.payloadInputs, `${node.id}.payload`));
      if (node.autoIf) {
        for (const target of collectConditionNodeIds(node.autoIf)) {
        references.push({ target, label: `${node.id}.autoIf` });
        }
      }
      break;
    }
    case "router": {
      references.push({ target: node.defaultTo, label: `${node.id}.defaultTo` });
      for (const [index, route] of node.routes.entries()) {
        references.push({
          target: route.to,
        label: `${node.id}.routes[${index}]`,
      });
        for (const target of collectConditionNodeIds(route.when)) {
          references.push({
            target,
        label: `${node.id}.routes[${index}].when`,
      });
        }
      }
      break;
    }
  }
  return references;
}

export function checkStructure(
  index: GraphIndex,
  graph: WorkflowGraph,
  violations: Violations,
): boolean {
  const ids = new Set<NodeId>();
  for (const node of graph.nodes) {
    if (ids.has(node.id)) {
      record(violations, "DUPLICATE_NODE_ID", `duplicate node id "${node.id}"`, [
        node.id]);
      return false;
    }
    ids.add(node.id);
  }

  if (!ids.has(graph.entryNodeId)) {
    record(
      violations,
      "INVALID_ENTRY_NODE",
      `entryNodeId "${graph.entryNodeId}" is not a node in the graph`,
    );
    return false;
  }

  for (const edge of graph.edges) {
    if (!ids.has(edge.from) || !ids.has(edge.to)) {
      record(
        violations,
        "DANGLING_EDGE",
        `edge ${edge.from} -[${edge.kind}]-> ${edge.to} has a missing endpoint`,
        [edge.from, edge.to].filter((id) => ids.has(id)),
      );
    }
  }

  for (const node of graph.nodes) {
    if (node.kind !== "router") continue;
    const outgoingTargets = new Set(
      graph.edges
        .filter((edge) => edge.from === node.id)
        .map((edge) => edge.to),
    );
    const targets = new Set([
      ...node.routes.map((route) => route.to),
      node.defaultTo]);
    for (const target of targets) {
      if (!ids.has(target)) continue;
      if (!outgoingTargets.has(target)) {
        record(
          violations,
          "ROUTER_ROUTE_WITHOUT_EDGE",
          `router "${node.id}" names ${JSON.stringify(target)} but has no outgoing edge to it`,
          [node.id],
        );
      }
    }
  }

  const seenEdges = new Set<string>();
  for (const edge of graph.edges) {
    const key = `${edge.from}\u0000${edge.to}\u0000${edge.kind}`;
    if (seenEdges.has(key)) {
      record(
        violations,
        "DUPLICATE_EDGE",
        `duplicate ${edge.kind} edge ${edge.from} -> ${edge.to}`,
        [edge.from, edge.to],
      );
    }
    seenEdges.add(key);
  }

  for (const node of graph.nodes) {
    for (const reference of collectNodeReferences(node)) {
      if (!ids.has(reference.target)) {
        record(
          violations,
          "DANGLING_NODE_REFERENCE",
          `${reference.label} references missing node "${reference.target}"`,
          [node.id],
        );
      }
    }
  }

  const reachable = reachableFrom(index, graph.entryNodeId, true);
  for (const node of graph.nodes) {
    if (!reachable.has(node.id)) {
      record(
        violations,
        "UNREACHABLE_NODE",
        `node "${node.id}" is not reachable from entry "${graph.entryNodeId}"`,
        [node.id],
      );
    }
  }

  return true;
}

