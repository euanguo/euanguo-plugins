import { z } from "zod";
import {
  collectConditionNodeIds, GRAPH_SCHEMA_VERSION, type Condition, type HeterogeneityPolicy,
  type InputBinding, type WorkflowGraph, type WorkflowNodeSpec,
} from "./graph-ir.ts";
import { indexGraph, nodesOnAnyPath, reachableFrom } from "./graph-query.ts";
import { NodeIdSchema, type NodeId } from "./ids.ts";
import { validateGraphAgainstPolicy, type GlobalPolicy } from "./policy.ts";
import type { PolicyViolation } from "./policy-types.ts";

/** Pure Layer-0 graph slicing for mid-graph entry and single-node lifting. */
export const SliceRewriteNoticeSchema = z.strictObject({
  nodeId: NodeIdSchema,
  kind: z.enum(["dropped_node_output", "dropped_slice_inherit", "downgraded_diff_base", "trimmed_exclude_vendor"]),
  targetNodeId: NodeIdSchema,
});
export type SliceRewriteNotice = z.infer<typeof SliceRewriteNoticeSchema>;
export type EntryBlockReason =
  | "NODE_NOT_FOUND" | "INSIDE_LOOP_BODY" | "HARD_UPSTREAM_DEPENDENCY"
  | "EMPTY_PRECHECK_LOOP" | "POLICY_UNGATED_DELIVERY";
export type GraphSliceResult =
  | { readonly ok: true; readonly graph: WorkflowGraph; readonly prunedNodeIds: readonly NodeId[];
      readonly rewrites: readonly SliceRewriteNotice[]; readonly requiresDiffBase: boolean }
  | { readonly ok: false; readonly reason: EntryBlockReason; readonly message: string;
      readonly violations?: readonly PolicyViolation[] };
export interface EntryPointReport {
  readonly nodeId: NodeId; readonly eligible: boolean; readonly reason?: EntryBlockReason;
  readonly message?: string; readonly requiresDiffBase: boolean; readonly rewrites: readonly SliceRewriteNotice[];
}

function rewriteInputs(nodeId: NodeId, inputs: readonly InputBinding[], kept: ReadonlySet<NodeId>, out: SliceRewriteNotice[]): InputBinding[] {
  const next: InputBinding[] = [];
  for (const binding of inputs) {
    const src = binding.source;
    if (src.kind === "node_output") {
      if (kept.has(src.nodeId)) next.push(binding);
      else out.push({ nodeId, kind: "dropped_node_output", targetNodeId: src.nodeId });
    } else if (src.kind === "git_diff" && typeof src.base === "object" && !kept.has(src.base.nodeId)) {
      out.push({ nodeId, kind: "downgraded_diff_base", targetNodeId: src.base.nodeId });
      next.push({ as: binding.as, source: { kind: "git_diff", base: "run_base", mode: src.mode } });
    } else next.push(binding);
  }
  return next;
}

function trimHeterogeneity(
  nodeId: NodeId, policy: HeterogeneityPolicy | undefined, kept: ReadonlySet<NodeId>, out: SliceRewriteNotice[],
): HeterogeneityPolicy | undefined {
  if (!policy?.excludeVendorOf) return policy;
  const remaining = policy.excludeVendorOf.filter((target) => {
    if (kept.has(target)) return true;
    out.push({ nodeId, kind: "trimmed_exclude_vendor", targetNodeId: target });
    return false;
  });
  const { excludeVendorOf: _dropped, ...rest } = policy;
  return remaining.length > 0 ? { ...rest, excludeVendorOf: remaining } : rest;
}

/** Rewrite soft upstream references so `node` stays closed inside `keptIds`. */
export function rewriteNodeForKeptSet<N extends WorkflowNodeSpec>(
  node: N, keptIds: ReadonlySet<NodeId>,
): { readonly node: N; readonly rewrites: readonly SliceRewriteNotice[] } {
  const rewrites: SliceRewriteNotice[] = [];
  if (node.kind === "agent") {
    const inputs = rewriteInputs(node.id, node.inputs, keptIds, rewrites);
    const heterogeneity = trimHeterogeneity(node.id, node.heterogeneity, keptIds, rewrites);
    let waveSliceDefaults = node.waveSliceDefaults;
    if (waveSliceDefaults?.inheritInputsFrom) {
      const keptInherit = waveSliceDefaults.inheritInputsFrom.filter((up) => {
        if (keptIds.has(up)) return true;
        rewrites.push({ nodeId: node.id, kind: "dropped_slice_inherit", targetNodeId: up });
        return false;
      });
      waveSliceDefaults = {
        ...(waveSliceDefaults.skills === undefined ? {} : { skills: waveSliceDefaults.skills }),
        ...(keptInherit.length > 0 ? { inheritInputsFrom: keptInherit } : {}),
      };
    }
    return {
      node: {
        ...node, inputs,
        ...(heterogeneity === undefined ? {} : { heterogeneity }),
        ...(waveSliceDefaults === undefined ? {} : { waveSliceDefaults }),
      } as N,
      rewrites,
    };
  }
  if (node.kind === "fanout") {
    const inputs = rewriteInputs(node.id, node.child.inputs, keptIds, rewrites);
    const heterogeneity = trimHeterogeneity(node.id, node.child.heterogeneity, keptIds, rewrites);
    return {
      node: { ...node, child: { ...node.child, inputs, ...(heterogeneity === undefined ? {} : { heterogeneity }) } } as N,
      rewrites,
    };
  }
  if (node.kind === "human_gate") {
    return { node: { ...node, payloadInputs: rewriteInputs(node.id, node.payloadInputs, keptIds, rewrites) } as N, rewrites };
  }
  return { node, rewrites };
}

function hardUpstreamViolation(node: WorkflowNodeSpec, kept: ReadonlySet<NodeId>): string | null {
  if (node.kind === "fanout" && node.items.kind === "from_output" && !kept.has(node.items.nodeId)) {
    return `fan-out "${node.id}" needs items from pruned node "${node.items.nodeId}"`;
  }
  if (node.kind === "host_exec") {
    const op = node.operation;
    if (op.kind === "read_only_probes" && !kept.has(op.probesFrom.nodeId)) return `host_exec "${node.id}" reads probes from pruned node "${op.probesFrom.nodeId}"`;
    if (op.kind === "merge_selected_worktree" && !kept.has(op.selectionFrom.nodeId)) return `host_exec "${node.id}" needs selection from pruned node "${op.selectionFrom.nodeId}"`;
    if (op.kind === "cleanup_worktrees" && !kept.has(op.fromNodeId)) return `host_exec "${node.id}" cleans worktrees from pruned node "${op.fromNodeId}"`;
    if (op.kind === "merge_worktree") {
      const missing = op.fromNodeIds.find((id) => !kept.has(id));
      if (missing) return `host_exec "${node.id}" merges worktree from pruned node "${missing}"`;
    }
  }
  if (node.kind === "human_gate" && node.autoIf) {
    const missing = collectConditionNodeIds(node.autoIf).find((id) => !kept.has(id));
    if (missing) return `human_gate "${node.id}" autoIf references pruned node "${missing}"`;
  }
  if (node.kind === "router") {
    for (const route of node.routes) {
      const missing = collectConditionNodeIds(route.when).find((id) => !kept.has(id));
      if (missing) return `router "${node.id}" condition references pruned node "${missing}"`;
    }
  }
  return null;
}

function checksOnlyOpenFindings(cond: Condition): boolean {
  if (cond.kind === "has_open_findings") return true;
  if (cond.kind === "not") return checksOnlyOpenFindings(cond.item);
  return (cond.kind === "allOf" || cond.kind === "anyOf") && cond.items.length > 0 && cond.items.every(checksOnlyOpenFindings);
}

function usesRunBaseDiff(graph: WorkflowGraph): boolean {
  return graph.nodes.some((node) =>
    node.kind === "agent"
      ? node.inputs.some((i) => i.source.kind === "git_diff" && i.source.base === "run_base")
      : node.kind === "fanout"
        ? node.child.inputs.some((i) => i.source.kind === "git_diff" && i.source.base === "run_base")
        : node.kind === "host_exec" && node.operation.kind === "anti_goodhart_guard" && node.operation.base === "run_base",
  );
}

/** Compile a mid-graph suffix starting at `startFromNodeId` and prove it against `policy`. */
export function sliceGraphFromEntry(graph: WorkflowGraph, startFromNodeId: NodeId, policy: GlobalPolicy): GraphSliceResult {
  const index = indexGraph(graph);
  const startNode = index.nodeMap.get(startFromNodeId);
  if (!startNode) return { ok: false, reason: "NODE_NOT_FOUND", message: `节点 "${startFromNodeId}" 不在图中` };
  const keptIds = reachableFrom(index, startFromNodeId, true);

  for (const edge of graph.edges) {
    if (edge.kind !== "loop_back") continue;
    if (startFromNodeId !== edge.from && startFromNodeId !== graph.entryNodeId &&
      nodesOnAnyPath(index, edge.to, edge.from, false).has(startFromNodeId)) {
      return { ok: false, reason: "INSIDE_LOOP_BODY", message: `节点 "${startFromNodeId}" 位于循环体内部，不能作为独立起点` };
    }
  }
  if (startNode.kind === "router" && startFromNodeId !== graph.entryNodeId &&
    graph.edges.some((e) => e.from === startNode.id && e.kind === "loop_back") &&
    startNode.routes.some((route) => checksOnlyOpenFindings(route.when))) {
    return { ok: false, reason: "EMPTY_PRECHECK_LOOP", message: `循环路由 "${startNode.id}" 依赖前置评审 findings，新运行下会直接跳过；请改从其上游评审节点进入` };
  }
  for (const node of graph.nodes) {
    if (!keptIds.has(node.id)) continue;
    const violation = hardUpstreamViolation(node, keptIds);
    if (violation) return { ok: false, reason: "HARD_UPSTREAM_DEPENDENCY", message: violation };
  }

  const rewrites: SliceRewriteNotice[] = [];
  const nodes: WorkflowNodeSpec[] = [];
  const prunedNodeIds: NodeId[] = [];
  for (const node of graph.nodes) {
    if (!keptIds.has(node.id)) { prunedNodeIds.push(node.id); continue; }
    const rewritten = rewriteNodeForKeptSet(node, keptIds);
    nodes.push(rewritten.node);
    rewrites.push(...rewritten.rewrites);
  }
  // One pruned upstream can be named by both an input binding and a wave-slice
  // default; the notice list is an audit of distinct edges, not a call log (#P2-9).
  const notices = [...new Map(rewrites.map((notice) =>
    [`${notice.nodeId}\u0000${notice.kind}\u0000${notice.targetNodeId}`, notice])).values()];
  const sliced: WorkflowGraph = {
    schemaVersion: GRAPH_SCHEMA_VERSION, id: graph.id, title: graph.title,
    ...(graph.description === undefined ? {} : { description: graph.description }),
    entryNodeId: startFromNodeId, nodes,
    edges: graph.edges.filter((edge) => keptIds.has(edge.from) && keptIds.has(edge.to)),
  };
  const validation = validateGraphAgainstPolicy(sliced, policy, { requireConfiguredObligations: false });
  if (!validation.ok) {
    return {
      ok: false, reason: "POLICY_UNGATED_DELIVERY",
      message: validation.violations.map((v) => `${v.code}: ${v.message}`).join("; "),
      violations: validation.violations,
    };
  }
  return { ok: true, graph: sliced, prunedNodeIds, rewrites: notices, requiresDiffBase: usesRunBaseDiff(sliced) };
}

/** Evaluate every node in `graph` as a candidate mid-graph entry point. */
export function inspectEntryPoints(graph: WorkflowGraph, policy: GlobalPolicy): readonly EntryPointReport[] {
  return graph.nodes.map((node) => {
    const sliced = sliceGraphFromEntry(graph, node.id, policy);
    return sliced.ok
      ? { nodeId: node.id, eligible: true, requiresDiffBase: sliced.requiresDiffBase, rewrites: sliced.rewrites }
      : { nodeId: node.id, eligible: false, reason: sliced.reason, message: sliced.message, requiresDiffBase: false, rewrites: [] };
  });
}
