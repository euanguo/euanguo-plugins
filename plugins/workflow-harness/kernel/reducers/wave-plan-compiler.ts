import {
  dedupeEdges, GRAPH_SCHEMA_VERSION, type AgentNodeSpec, type HostExecNodeSpec, type InputBinding,
  type WaveSliceDefaults, type WorkflowEdge, type WorkflowGraph, type WorkflowNodeSpec,
} from "../../lib/graph-ir.ts";
import type { GateTier, SliceReplan, WavePlan } from "../../lib/domain-types.ts";
import { validateGraphAgainstPolicy, type GlobalPolicy, type PolicyViolation } from "../../lib/policy.ts";

/** Compile and policy-prove dynamic wave expansions and 2-strike slice replans. */
export interface GraphPatch {
  readonly kind: "expand_wave_plan" | "replan_slice";
  readonly graph: WorkflowGraph;
  readonly addedNodeIds: readonly string[];
  readonly removedNodeIds: readonly string[];
  readonly patchKey: string;
}

export class GraphPatchError extends Error {
  readonly code: string;
  readonly violations: readonly PolicyViolation[];
  constructor(code: string, violations: readonly PolicyViolation[] = [], message?: string) {
    super(message ?? `graph patch rejected (${code})`);
    this.name = "GraphPatchError";
    this.code = code;
    this.violations = violations;
  }
}

const addEdge = (edges: WorkflowEdge[], from: string, to: string, kind: WorkflowEdge["kind"] = "sequence") => {
  edges.push({ from, to, kind });
};

function assertValidPatch(graph: WorkflowGraph, policy: GlobalPolicy): void {
  const validation = validateGraphAgainstPolicy(graph, policy, { requireConfiguredObligations: false });
  if (!validation.ok) throw new GraphPatchError("invalid_graph_patch", validation.violations);
}

function rebuild(graph: WorkflowGraph, nodes: readonly WorkflowNodeSpec[], edges: readonly WorkflowEdge[]): WorkflowGraph {
  return {
    schemaVersion: GRAPH_SCHEMA_VERSION, id: graph.id, title: graph.title,
    ...(graph.description ? { description: graph.description } : {}),
    entryNodeId: graph.entryNodeId, nodes: [...nodes], edges: [...dedupeEdges(edges)],
  };
}

function uniqueMergeNodeId(prefix: string, usedIds: Set<string>): string {
  const base = prefix.toLowerCase().replace(/[^a-z0-9_-]+/gu, "_").replace(/^[^a-z]+/u, "m").slice(0, 44) || "merge_wt";
  let candidate = base;
  for (let suffix = 1; usedIds.has(candidate); suffix += 1) candidate = `${base.slice(0, 44)}_${suffix}`;
  usedIds.add(candidate);
  return candidate;
}

function makeMergeNode(id: string, fromNodeIds: readonly string[]): HostExecNodeSpec {
  return {
    kind: "host_exec", id, label: `Merge worktree slices (${fromNodeIds.length})`,
    description: "按波次校验并合并独立 worktree 切片到主工作区，随后清理临时 worktree。",
    workspaceMode: "shared_checkout",
    operation: { kind: "merge_worktree", fromNodeIds: [...fromNodeIds] },
    timeoutSec: 600,
  };
}

export interface WavePlanPatchInput {
  readonly graph: WorkflowGraph; readonly anchorNodeId: string; readonly plan: WavePlan;
  readonly policy: GlobalPolicy; readonly gateTier?: GateTier;
  readonly skills?: readonly string[]; readonly sliceDefaults?: WaveSliceDefaults;
}

function sliceInputs(anchorNodeId: string, defaults: WaveSliceDefaults | undefined, existing: ReadonlySet<string>): InputBinding[] {
  const inputs: InputBinding[] = [
    { as: "task", source: { kind: "run_input" } },
    { as: "wave_plan", source: { kind: "node_output", nodeId: anchorNodeId } },
  ];
  for (const upstream of defaults?.inheritInputsFrom ?? []) {
    if (upstream !== anchorNodeId && existing.has(upstream)) {
      inputs.push({ as: `context_${upstream}`, source: { kind: "node_output", nodeId: upstream } });
    }
  }
  return inputs;
}

function sliceLayers(slices: WavePlan["slices"]): ReadonlyMap<string, number> {
  const byKey = new Map(slices.map((s) => [s.sliceKey, s]));
  const memo = new Map<string, number>();
  const visiting = new Set<string>();
  const depthOf = (key: string): number => {
    const cached = memo.get(key);
    if (cached !== undefined) return cached;
    if (visiting.has(key)) return 0;
    visiting.add(key);
    const slice = byKey.get(key);
    const depth = !slice || slice.dependsOn.length === 0 ? 0 : 1 + Math.max(...slice.dependsOn.map(depthOf));
    visiting.delete(key);
    memo.set(key, depth);
    return depth;
  };
  for (const slice of slices) depthOf(slice.sliceKey);
  return memo;
}

export function compileWavePlanPatch(input: WavePlanPatchInput): GraphPatch {
  const anchor = input.graph.nodes.find((node) => node.id === input.anchorNodeId);
  if (!anchor) throw new GraphPatchError("anchor_missing", [], `anchor "${input.anchorNodeId}" is not in the graph`);
  if (anchor.kind === "router") throw new GraphPatchError("anchor_is_router", [], "a router cannot anchor a wave plan");

  const existingIds = new Set(input.graph.nodes.map((node) => node.id));
  const usedIds = new Set(existingIds);
  const defaultSkills = input.sliceDefaults?.skills ?? input.skills ?? [];
  const inheritedInputs = sliceInputs(input.anchorNodeId, input.sliceDefaults, existingIds);

  const newNodes: WorkflowNodeSpec[] = [];
  for (const slice of input.plan.slices) {
    if (usedIds.has(slice.sliceKey)) throw new GraphPatchError("node_id_collision", [], `slice "${slice.sliceKey}" already exists`);
    usedIds.add(slice.sliceKey);
    newNodes.push({
      kind: "agent", id: slice.sliceKey, label: slice.title, profile: slice.profile,
      skills: [...(slice.skills ?? defaultSkills)], workspaceMode: slice.workspaceMode,
      ...(slice.allowedScope.length > 0 ? { allowedScope: [...slice.allowedScope] } : {}),
      inputs: [...inheritedInputs],
      instructions: slice.instructions ?? `Deliver slice "${slice.title}". Keep changes inside the declared scope and run: ${slice.verifyCommands.join(", ") || "the project fast gates"}.`,
    });
  }

  // Splice AFTER an immediate approve_graph gate so humans approve before code edits run.
  const anchorNext = input.graph.edges.filter((e) => e.from === input.anchorNodeId && e.kind === "sequence").map((e) => e.to);
  const directNext = anchorNext.length === 1 ? input.graph.nodes.find((n) => n.id === anchorNext[0]) : undefined;
  const spliceAnchorId = directNext?.kind === "human_gate" && directNext.gateKind === "approve_graph"
    ? directNext.id : input.anchorNodeId;

  const downstream = input.graph.edges.filter((e) => e.from === spliceAnchorId && e.kind === "sequence").map((e) => e.to);
  const edges: WorkflowEdge[] = input.graph.edges.filter((e) => !(e.from === spliceAnchorId && e.kind === "sequence"));

  const layers = sliceLayers(input.plan.slices);
  const wtByLayer = new Map<number, string[]>();
  const allByLayer = new Map<number, string[]>();
  for (const slice of input.plan.slices) {
    const layer = layers.get(slice.sliceKey) ?? 0;
    allByLayer.set(layer, [...(allByLayer.get(layer) ?? []), slice.sliceKey]);
    if (slice.workspaceMode === "worktree") wtByLayer.set(layer, [...(wtByLayer.get(layer) ?? []), slice.sliceKey]);
  }
  const mergeByLayer = new Map<number, string>();
  for (const [layer, wtSlices] of [...wtByLayer.entries()].sort(([a], [b]) => a - b)) {
    const mergeId = uniqueMergeNodeId(`merge_${input.plan.planKey}_l${layer}`, usedIds);
    mergeByLayer.set(layer, mergeId);
    newNodes.push(makeMergeNode(mergeId, wtSlices));
    for (const member of allByLayer.get(layer) ?? []) addEdge(edges, member, mergeId);
  }
  const exitOf = (sliceKey: string): string => mergeByLayer.get(layers.get(sliceKey) ?? 0) ?? sliceKey;

  for (const slice of input.plan.slices) {
    if (slice.dependsOn.length === 0) addEdge(edges, spliceAnchorId, slice.sliceKey);
    for (const dep of slice.dependsOn) addEdge(edges, exitOf(dep), slice.sliceKey);
  }
  const dependedOn = new Set(input.plan.slices.flatMap((s) => s.dependsOn));
  for (const target of downstream) {
    for (const slice of input.plan.slices) if (!dependedOn.has(slice.sliceKey)) addEdge(edges, exitOf(slice.sliceKey), target);
  }

  const graph = rebuild(input.graph, [...input.graph.nodes, ...newNodes], edges);
  assertValidPatch(graph, input.policy);
  return {
    kind: "expand_wave_plan", graph, addedNodeIds: newNodes.map((n) => n.id), removedNodeIds: [],
    patchKey: `expand:${input.plan.planKey}:${input.plan.slices.length}`,
  };
}

export interface SliceReplanPatchInput {
  readonly graph: WorkflowGraph; readonly failedNodeId: string;
  readonly replan: SliceReplan; readonly policy: GlobalPolicy;
}

export function compileSliceReplanPatch(input: SliceReplanPatchInput): GraphPatch {
  const failed = input.graph.nodes.find((n) => n.id === input.failedNodeId);
  if (!failed) throw new GraphPatchError("node_missing", [], `slice "${input.failedNodeId}" is not in the graph`);
  if (failed.kind !== "agent") throw new GraphPatchError("not_a_slice", [], "only agent slices can be replanned");
  if (input.graph.entryNodeId === input.failedNodeId) throw new GraphPatchError("entry_cannot_split", [], "the entry node cannot be replanned");
  if (input.replan.sliceKey !== input.failedNodeId) {
    throw new GraphPatchError("slice_key_mismatch", [], `replan targets "${input.replan.sliceKey}" but failed node is "${input.failedNodeId}"`);
  }

  const usedIds = new Set(input.graph.nodes.map((n) => n.id));
  const replacements: AgentNodeSpec[] = input.replan.replacements.map((rep) => {
    if (usedIds.has(rep.sliceKey)) throw new GraphPatchError("node_id_collision", [], `replacement "${rep.sliceKey}" already exists`);
    usedIds.add(rep.sliceKey);
    return {
      kind: "agent", id: rep.sliceKey, label: rep.title, profile: rep.profile,
      skills: [...(rep.skills ?? failed.skills)], workspaceMode: rep.workspaceMode ?? "worktree",
      allowedScope: [...rep.allowedScope], inputs: [...failed.inputs],
      instructions: `${rep.title}. Slice "${input.replan.sliceKey}" failed twice: ${input.replan.reason}. Verify with: ${rep.verifyCommands.join(", ")}.`,
      maxRetries: 1,
    };
  });

  const wtReplacements = replacements.filter((n) => n.workspaceMode === "worktree").map((n) => n.id);
  const removed = new Set<string>([input.failedNodeId]);
  const incoming = input.graph.edges.filter((e) => e.to === input.failedNodeId && e.kind !== "loop_back");
  const outgoing = input.graph.edges.filter((e) => e.from === input.failedNodeId);

  let consumedByExistingMerge = false;
  const updatedNodes: WorkflowNodeSpec[] = [];
  for (const node of input.graph.nodes) {
    if (removed.has(node.id)) continue;
    if (node.kind === "host_exec" && node.operation.kind === "merge_worktree" && node.operation.fromNodeIds.includes(input.failedNodeId)) {
      const nextFrom = node.operation.fromNodeIds.flatMap((id) => (id === input.failedNodeId ? wtReplacements : [id]));
      if (nextFrom.length === 0) { removed.add(node.id); continue; }
      consumedByExistingMerge = true;
      updatedNodes.push({ ...node, operation: { kind: "merge_worktree", fromNodeIds: nextFrom } });
      continue;
    }
    updatedNodes.push(node);
  }

  const addedNodes: WorkflowNodeSpec[] = [...replacements];
  const companionMergeId = wtReplacements.length > 0 && !consumedByExistingMerge
    ? uniqueMergeNodeId(`merge_${input.failedNodeId}`, usedIds) : null;
  if (companionMergeId) addedNodes.push(makeMergeNode(companionMergeId, wtReplacements));

  const edges: WorkflowEdge[] = input.graph.edges.filter((e) => !removed.has(e.from) && !removed.has(e.to));
  const effectiveOutgoing = outgoing.flatMap((e) =>
    removed.has(e.to) ? input.graph.edges.filter((n) => n.from === e.to && !removed.has(n.to)) : [e],
  );
  for (const edge of incoming) for (const rep of replacements) addEdge(edges, edge.from, rep.id);
  if (companionMergeId) {
    for (const rep of replacements) addEdge(edges, rep.id, companionMergeId);
    for (const edge of effectiveOutgoing) addEdge(edges, companionMergeId, edge.to);
  } else {
    for (const rep of replacements) for (const edge of effectiveOutgoing) addEdge(edges, rep.id, edge.to);
  }

  const graph = rebuild(input.graph, [...updatedNodes, ...addedNodes], edges);
  assertValidPatch(graph, input.policy);
  return {
    kind: "replan_slice", graph, addedNodeIds: addedNodes.map((n) => n.id), removedNodeIds: [...removed],
    patchKey: `replan:${input.replan.sliceKey}:${input.replan.replacements.length}`,
  };
}
