import {
  canonicalJsonStringify,
  WorkflowGraphSchema,
  type HeterogeneityPolicy,
  type WorkflowGraph,
  type WorkflowNodeSpec,
} from "../../lib/graph-ir.ts";
import type { NodeId } from "../../lib/ids.ts";
import type { EffectivePolicy, GlobalPolicy } from "../../lib/policy.ts";

/**
 * Pure draft edits for the pre-approval hot editor.
 *
 * There is no free-hand edge surgery: a person can skip a node (its
 * predecessors are rewired to its successors) and change a node's parameters.
 * Both operations re-parse the whole graph, so an edit that would leave the IR
 * invalid comes back as a readable error instead of a broken canvas.
 */

export type DraftResult =
  | { readonly ok: true; readonly graph: WorkflowGraph }
  | { readonly ok: false; readonly error: string };

export interface NodePatch {
  readonly label?: string;
  readonly profile?: string;
  readonly heterogeneityMode?: "prefer" | "require";
  readonly skills?: readonly string[];
  readonly workspaceMode?: "repo_tree_readonly" | "worktree" | "scoped_inplace";
  readonly maxVisits?: number;
}

function fail(error: string): DraftResult {
  return { ok: false, error };
}

function parse(next: WorkflowGraph): DraftResult {
  const parsed = WorkflowGraphSchema.safeParse(next);
  if (!parsed.success) {
    return fail(
      parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "graph"}: ${issue.message}`)
        .join("; "),
    );
  }
  return { ok: true, graph: parsed.data };
}

function dedupe(edges: WorkflowGraph["edges"]): WorkflowGraph["edges"] {
  const seen = new Set<string>();
  const kept: WorkflowGraph["edges"] = [];
  for (const edge of edges) {
    const key = `${edge.from}\u0000${edge.to}\u0000${edge.kind}`;
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(edge);
  }
  return kept;
}

/** Drop one node and rewire its forward predecessors into its successors. */
export function bypassNode(graph: WorkflowGraph, nodeId: NodeId): DraftResult {
  const node = graph.nodes.find((candidate) => candidate.id === nodeId);
  if (!node) return fail(`节点 ${nodeId} 不在图中`);
  if (
    graph.edges.some(
      (edge) => edge.kind === "loop_back" && (edge.from === nodeId || edge.to === nodeId),
    )
  ) {
    return fail("回环节点不能跳过，请改 router 的 maxVisits");
  }

  const incoming = graph.edges.filter((edge) => edge.kind === "sequence" && edge.to === nodeId);
  const outgoing = graph.edges.filter((edge) => edge.kind === "sequence" && edge.from === nodeId);
  const rerouted = incoming.flatMap((from) =>
    outgoing
      .filter((to) => to.to !== from.from)
      .map((to) => ({ from: from.from, to: to.to, kind: "sequence" as const })),
  );
  const kept = graph.edges.filter((edge) => edge.from !== nodeId && edge.to !== nodeId);

  return parse({
    ...graph,
    nodes: graph.nodes.filter((candidate) => candidate.id !== nodeId),
    edges: dedupe([...kept, ...rerouted]),
  });
}

/** Apply several skips in graph order; the first refusal stops the chain. */
export function applySkips(
  graph: WorkflowGraph,
  nodeIds: Iterable<NodeId>,
): DraftResult {
  const skipped = new Set(nodeIds);
  let current = graph;
  for (const node of graph.nodes) {
    if (!skipped.has(node.id)) continue;
    const result = bypassNode(current, node.id);
    if (!result.ok) return result;
    current = result.graph;
  }
  return { ok: true, graph: current };
}

/** Hot-edit one node's parameters without touching topology. */
export function patchNode(
  graph: WorkflowGraph,
  nodeId: NodeId,
  patch: NodePatch,
): DraftResult {
  const node = graph.nodes.find((candidate) => candidate.id === nodeId);
  if (!node) return fail(`节点 ${nodeId} 不在图中`);
  const patched = patchOf(node, patch);
  if (!patched.ok) return patched;
  return parse({
    ...graph,
    nodes: graph.nodes.map((candidate) =>
      candidate.id === nodeId ? patched.node : candidate,
    ),
  });
}

type PatchOutcome =
  | { readonly ok: true; readonly node: WorkflowNodeSpec }
  | { readonly ok: false; readonly error: string };

function heterogeneityPatch(
  node: { readonly heterogeneity?: HeterogeneityPolicy },
  mode: "prefer" | "require" | undefined,
): { readonly heterogeneity?: HeterogeneityPolicy } {
  if (mode === undefined) return {};
  return {
    heterogeneity: node.heterogeneity
      ? { ...node.heterogeneity, mode }
      : { mode, respectQuotaPool: true, onExhausted: "degrade_and_record" },
  };
}

function patchOf(node: WorkflowNodeSpec, patch: NodePatch): PatchOutcome {
  if (node.kind === "agent") {
    return {
      ok: true,
      node: {
        ...node,
        ...(patch.label === undefined ? {} : { label: patch.label }),
        ...(patch.profile === undefined ? {} : { profile: patch.profile }),
        ...(patch.skills === undefined ? {} : { skills: [...patch.skills] }),
        ...heterogeneityPatch(node, patch.heterogeneityMode),
        ...(patch.workspaceMode === undefined
          ? {}
          : { workspaceMode: patch.workspaceMode }),
      },
    };
  }
  if (node.kind === "fanout") {
    return {
      ok: true,
      node: {
        ...node,
        ...(patch.label === undefined ? {} : { label: patch.label }),
        ...(patch.workspaceMode === undefined
          ? {}
          : { workspaceMode: patch.workspaceMode }),
        child: {
          ...node.child,
          ...(patch.profile === undefined ? {} : { profile: patch.profile }),
          ...(patch.skills === undefined ? {} : { skills: [...patch.skills] }),
          ...heterogeneityPatch(node.child, patch.heterogeneityMode),
        },
      },
    };
  }
  if (node.kind === "router") {
    return {
      ok: true,
      node: {
        ...node,
        ...(patch.label === undefined ? {} : { label: patch.label }),
        ...(patch.maxVisits === undefined ? {} : { maxVisits: patch.maxVisits }),
      },
    };
  }
  if (patch.maxVisits !== undefined || patch.profile !== undefined) {
    return {
      ok: false,
      error:
        node.kind === "human_gate"
          ? "人类门禁只有门禁种类和策略，没有 profile 或 maxVisits"
          : "宿主执行节点没有 profile、skills 或 maxVisits",
    };
  }
  return {
    ok: true,
    node: { ...node, ...(patch.label === undefined ? {} : { label: patch.label }) },
  };
}

/** Add, remove, or rename static fan-out seats. */
export function setFanoutEntries(
  graph: WorkflowGraph,
  nodeId: NodeId,
  entries: readonly Record<string, unknown>[],
): DraftResult {
  const node = graph.nodes.find((candidate) => candidate.id === nodeId);
  if (node?.kind !== "fanout") return fail(`节点 ${nodeId} 不是 fanout`);
  if (node.items.kind !== "static") {
    return fail("该 fanout 的席位来自上游输出，不能手工增删");
  }
  return parse({
    ...graph,
    nodes: graph.nodes.map((candidate) =>
      candidate.id === nodeId && candidate.kind === "fanout"
        ? { ...candidate, items: { kind: "static", entries: [...entries] } }
        : candidate,
    ),
  });
}

/** A `WorkflowSpec` wrapping a raw graph, for `preset.save` and `preset.validate`. */
export function graphToSpec(
  graph: WorkflowGraph,
  title?: string,
): {
  schemaVersion: 1;
  id: string;
  title: string;
  description?: string;
  graph: WorkflowGraph;
} {
  const resolved = title ?? graph.title;
  return {
    schemaVersion: 1,
    id: graph.id,
    title: resolved,
    ...(graph.description === undefined ? {} : { description: graph.description }),
    graph,
  };
}

/** The frozen-policy view of an effective policy: warnings are UI-only. */
export function policySnapshot(effective: EffectivePolicy): GlobalPolicy {
  const gates: GlobalPolicy["gates"] = {};
  if (effective.gates.fast) gates.fast = [...effective.gates.fast];
  if (effective.gates.milestone) gates.milestone = [...effective.gates.milestone];
  if (effective.gates.holdout) gates.holdout = [...effective.gates.holdout];
  return {
    maxTotalNodes: effective.maxTotalNodes,
    maxFanoutWidth: effective.maxFanoutWidth,
    maxLoopVisits: effective.maxLoopVisits,
    maxCostUsd: effective.maxCostUsd,
    maxActiveDurationMin: effective.maxActiveDurationMin,
    protectedGlobs: [...effective.protectedGlobs],
    uiOnlyGateKinds: [...effective.uiOnlyGateKinds],
    gates,
  };
}

/** Structural equality through the canonical serializer, for dirty checks. */
export function sameGraph(left: WorkflowGraph, right: WorkflowGraph): boolean {
  return canonicalJsonStringify(left) === canonicalJsonStringify(right);
}
