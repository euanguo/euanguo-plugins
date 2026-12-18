import {
  canonicalJsonStringify, WorkflowGraphSchema, type HeterogeneityPolicy, type WorkflowGraph, type WorkflowNodeSpec,
} from "../../lib/graph-ir.ts";
import type { NodeId } from "../../lib/ids.ts";
import type { EffectivePolicy, GlobalPolicy } from "../../lib/policy.ts";

/**
 * Pure draft edits for the pre-approval hot editor.
 *
 */

export type DraftResult =
  | { readonly ok: true; readonly graph: WorkflowGraph }
  | { readonly ok: false; readonly error: string };

export interface NodePatch {
  readonly label?: string;
  readonly description?: string;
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
  if (parsed.success) return { ok: true, graph: parsed.data };
  return fail(parsed.error.issues.map((issue) => `${issue.path.join(".") || "graph"}: ${issue.message}`).join("; "));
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
  if (graph.edges.some((edge) => edge.kind === "loop_back" && (edge.from === nodeId || edge.to === nodeId))) {
    return fail("回环节点不能跳过，请改 router 的 maxVisits");
  }

  const incoming = graph.edges.filter((edge) => edge.kind === "sequence" && edge.to === nodeId);
  const outgoing = graph.edges.filter((edge) => edge.kind === "sequence" && edge.from === nodeId);
  const rerouted = incoming.flatMap((from) =>
    outgoing.filter((to) => to.to !== from.from)
      .map((to) => ({ from: from.from, to: to.to, kind: "sequence" as const })));
  const kept = graph.edges.filter((edge) => edge.from !== nodeId && edge.to !== nodeId);

  return parse({
    ...graph,
    nodes: graph.nodes.filter((candidate) => candidate.id !== nodeId),
    edges: dedupe([...kept, ...rerouted]) });
}

/** Apply several skips in graph order; the first refusal stops the chain. */
export function applySkips(graph: WorkflowGraph, nodeIds: Iterable<NodeId>): DraftResult {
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
export function patchNode(graph: WorkflowGraph, nodeId: NodeId, patch: NodePatch): DraftResult {
  const node = graph.nodes.find((candidate) => candidate.id === nodeId);
  if (!node) return fail(`节点 ${nodeId} 不在图中`);
  const patched = patchOf(node, patch);
  if (!patched.ok) return patched;
  return parse({
    ...graph,
    nodes: graph.nodes.map((candidate) =>
      candidate.id === nodeId ? patched.node : candidate,
    ) });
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
      : { mode, respectQuotaPool: true, onExhausted: "degrade_and_record" } };
}

function withDescription<T extends WorkflowNodeSpec>(node: T, raw: string | undefined): T {
  if (raw === undefined) return node;
  const trimmed = raw.trim();
  if (trimmed.length > 0) return { ...node, description: trimmed };
  const { description: _drop, ...rest } = node;
  return rest as T;
}

function patchOf(node: WorkflowNodeSpec, patch: NodePatch): PatchOutcome {
  const base = withDescription(node, patch.description);
  const label = patch.label === undefined ? {} : { label: patch.label };
  const profile = patch.profile === undefined ? {} : { profile: patch.profile };
  const skills = patch.skills === undefined ? {} : { skills: [...patch.skills] };
  const workspace = patch.workspaceMode === undefined ? {} : { workspaceMode: patch.workspaceMode };
  if (base.kind === "agent") {
    const heterogeneity = heterogeneityPatch(base, patch.heterogeneityMode);
    return { ok: true, node: { ...base, ...label, ...profile, ...skills, ...workspace, ...heterogeneity } };
  }
  if (base.kind === "fanout") {
    const child = { ...base.child, ...profile, ...skills, ...heterogeneityPatch(base.child, patch.heterogeneityMode) };
    return { ok: true, node: { ...base, ...label, ...workspace, child } };
  }
  if (base.kind === "router") {
    const maxVisits = patch.maxVisits === undefined ? {} : { maxVisits: patch.maxVisits };
    return { ok: true, node: { ...base, ...label, ...maxVisits } };
  }
  if (patch.maxVisits !== undefined || patch.profile !== undefined) {
    return {
      ok: false,
      error: base.kind === "human_gate"
        ? "人类门禁只有门禁种类和策略，没有 profile 或 maxVisits"
        : "宿主执行节点没有 profile、skills 或 maxVisits" };
  }
  return { ok: true, node: { ...base, ...label } };
}

/** Add, remove, or rename static fan-out seats. */
export function setFanoutEntries(
  graph: WorkflowGraph,
  nodeId: NodeId,
  entries: readonly Record<string, unknown>[],
): DraftResult {
  const node = graph.nodes.find((candidate) => candidate.id === nodeId);
  if (node?.kind !== "fanout") return fail(`节点 ${nodeId} 不是 fanout`);
  if (node.items.kind !== "static") return fail("该 fanout 的席位来自上游输出，不能手工增删");
  return parse({
    ...graph,
    nodes: graph.nodes.map((candidate) =>
      candidate.id === nodeId && candidate.kind === "fanout"
        ? { ...candidate, items: { kind: "static", entries: [...entries] } }
        : candidate) });
}

/** The primitives a midpoint `(+)` can mint without asking for parameters. */
export type QuickInsertKind = "agent" | "fanout" | "host_exec" | "human_gate";

const QUICK_KINDS: Record<QuickInsertKind, { readonly prefix: string; readonly label: string }> = {
  agent: { prefix: "step", label: "新模型步骤" }, fanout: { prefix: "fanout", label: "新并行扇出" },
  host_exec: { prefix: "gates", label: "新项目门禁" }, human_gate: { prefix: "gate", label: "新人工审批" } };

function freeId(prefix: string, existingIds: ReadonlySet<string>): string {
  let index = 1;
  while (existingIds.has(`${prefix}_${index}`)) index += 1;
  return `${prefix}_${index}`;
}

/**
 * One policy-safe default node with an id no other node uses. Read-only by
 * default: a quick insert must never silently widen what a run may write.
 */
export function createQuickInsertNode(kind: QuickInsertKind, existingIds: ReadonlySet<string>, defaultProfile: string): WorkflowNodeSpec {
  const { prefix, label } = QUICK_KINDS[kind];
  const id = freeId(prefix, existingIds);
  const profile = /^[a-z][a-z0-9_]{0,47}$/u.test(defaultProfile) ? defaultProfile : "coder_standard";
  const child = { kind: "agent" as const, label: `${label}席位`, profile, skills: [], inputs: [], instructions: "完成这一个席位的独立任务" };
  if (kind === "fanout") {
    const entries = [{ seat: "one" }, { seat: "two" }];
    return { kind: "fanout", id, label, child, maxConcurrency: 2, joinPolicy: "collect", items: { kind: "static", entries }, workspaceMode: "repo_tree_readonly" };
  }
  if (kind === "host_exec") return { kind: "host_exec", id, label, workspaceMode: "shared_checkout", operation: { kind: "project_gates", tier: "fast" } };
  if (kind === "human_gate") return { kind: "human_gate", id, label, gateKind: "approval", policy: "chat_or_ui", payloadInputs: [] };
  return { kind: "agent", id, label, profile, skills: [], workspaceMode: "repo_tree_readonly", inputs: [], instructions: "完成这一步，并给出可验证的结论" };
}

/**
 * Splice one node into a single forward transition.
 *
 */
export function insertNodeOnEdge(
  graph: WorkflowGraph,
  edge: { readonly from: NodeId; readonly to: NodeId },
  node: WorkflowNodeSpec,
): DraftResult {
  const known = new Set(graph.nodes.map((candidate) => candidate.id));
  if (known.has(node.id)) return fail(`节点 ${node.id} 已存在`);
  if (!known.has(edge.from) || !known.has(edge.to)) return fail(`连线 ${edge.from} → ${edge.to} 的端点不在图中`);
  const spliced = graph.edges.find((entry) => entry.kind === "sequence" && entry.from === edge.from && entry.to === edge.to);
  const kept = graph.edges.filter((entry) => !(entry.kind === "sequence" && entry.from === edge.from && entry.to === edge.to));
  const edges: WorkflowGraph["edges"] = [...kept,
    { from: edge.from, to: node.id, kind: "sequence", ...(spliced?.label === undefined ? {} : { label: spliced.label }) },
    { from: node.id, to: edge.to, kind: "sequence" }];
  const nodes = graph.nodes.map((candidate) => candidate.id === edge.from && candidate.kind === "router"
    ? { ...candidate,
        defaultTo: candidate.defaultTo === edge.to ? node.id : candidate.defaultTo,
        routes: candidate.routes.map((route) => route.to === edge.to && route.isLoopBack !== true ? { ...route, to: node.id } : route) }
    : candidate);
  return parse({ ...graph, nodes: [...nodes, node], edges: dedupe(edges) });
}

/** A one-graph `WorkflowSpec`, for `preset.save` and `preset.validate`. */
export interface GraphSpec {
  readonly schemaVersion: 1; readonly id: string; readonly title: string;
  readonly description?: string; readonly graph: WorkflowGraph;
}

export function graphToSpec(graph: WorkflowGraph, title?: string, description?: string): GraphSpec {
  const resolved = (description ?? graph.description)?.trim();
  const nextGraph: WorkflowGraph = resolved ? { ...graph, description: resolved } : (() => {
    const { description: _drop, ...rest } = graph;
    return rest;
  })();
  return { schemaVersion: 1, id: graph.id, title: title ?? graph.title, ...(resolved ? { description: resolved } : {}), graph: nextGraph };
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
    gates };
}

/** Structural equality through the canonical serializer, for dirty checks. */
export function sameGraph(left: WorkflowGraph, right: WorkflowGraph): boolean {
  return canonicalJsonStringify(left) === canonicalJsonStringify(right);
}
