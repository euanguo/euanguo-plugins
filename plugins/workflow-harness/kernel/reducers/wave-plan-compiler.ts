import {
  dedupeEdges,
  GRAPH_SCHEMA_VERSION,
  type AgentNodeSpec,
  type WorkflowEdge,
  type WorkflowGraph,
  type WorkflowNodeSpec,
} from "../../lib/graph-ir.ts";
import type { SliceReplan, WavePlan } from "../../lib/domain-types.ts";
import type { GateTier } from "../../lib/domain-types.ts";
import {
  validateGraphAgainstPolicy,
  type GlobalPolicy,
  type PolicyViolation,
} from "../../lib/policy.ts";

/**
 * Graph patches are compiled, validated, and only then persisted.
 *
 * A planner returns a typed `WavePlan` or `SliceReplan`; this module turns it
 * into real nodes and edges and re-runs the full static policy proof on the
 * patched graph. A patch that would smuggle an ungated delivery, a scope
 * overlap, or a dangling reference is rejected before the run's graph version
 * moves. Completed upstream nodes are never removed, so they never re-run.
 */

export interface GraphPatch {
  readonly kind: "expand_wave_plan" | "replan_slice";
  readonly graph: WorkflowGraph;
  readonly addedNodeIds: readonly string[];
  readonly removedNodeIds: readonly string[];
  /** Idempotency key: the same patch key twice is one patch. */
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

/** Node ids cap at 48 characters, so a suffixed gate id must be truncated. */
export function sliceGateNodeId(sliceKey: string): string {
  return `${sliceKey.slice(0, 43)}_gate`;
}

function addEdge(
  edges: WorkflowEdge[],
  from: string,
  to: string,
  kind: WorkflowEdge["kind"] = "sequence",
): void {
  edges.push({ from, to, kind });
}

function assertValidPatch(graph: WorkflowGraph, policy: GlobalPolicy): void {
  const validation = validateGraphAgainstPolicy(graph, policy, {
    requireConfiguredObligations: false,
  });
  if (!validation.ok) {
    throw new GraphPatchError("invalid_graph_patch", validation.violations);
  }
}

function rebuild(
  graph: WorkflowGraph,
  nodes: readonly WorkflowNodeSpec[],
  edges: readonly WorkflowEdge[],
): WorkflowGraph {
  const next: WorkflowGraph = {
    schemaVersion: GRAPH_SCHEMA_VERSION,
    id: graph.id,
    title: graph.title,
    entryNodeId: graph.entryNodeId,
    nodes: [...nodes],
    edges: [...dedupeEdges(edges)],
  };
  if (graph.description) next.description = graph.description;
  return next;
}

export interface WavePlanPatchInput {
  readonly graph: WorkflowGraph;
  /** Agent node whose submission carried the plan. */
  readonly anchorNodeId: string;
  readonly plan: WavePlan;
  readonly policy: GlobalPolicy;
  readonly gateTier?: GateTier;
  readonly skills?: readonly string[];
}

function sliceAgent(
  slice: WavePlan["slices"][number],
  skills: readonly string[],
): AgentNodeSpec {
  const instructions =
    slice.instructions ??
    `Deliver slice "${slice.title}". Keep changes inside the declared scope and run: ${
      slice.verifyCommands.join(", ") || "the project fast gates"
    }.`;
  return {
    kind: "agent",
    id: slice.sliceKey,
    label: slice.title,
    profile: slice.profile,
    skills: [...skills],
    workspaceMode: slice.workspaceMode,
    ...(slice.allowedScope.length > 0 ? { allowedScope: [...slice.allowedScope] } : {}),
    inputs: [{ as: "task", source: { kind: "run_input" } }],
    instructions,
  };
}

/**
 * Insert a multi-layer wave DAG between the anchor and its successors.
 *
 * Slices are real agent nodes; the graph's existing `project_gates` still
 * dominates the delivery and re-verifies the whole tree once the wave is done.
 * Per-slice gates are deliberately not generated: sibling slices run in
 * parallel over one checkout, and two concurrent gates in the shared checkout
 * would either collide or produce a stale ledger.
 */
export function compileWavePlanPatch(input: WavePlanPatchInput): GraphPatch {
  const anchor = input.graph.nodes.find((node) => node.id === input.anchorNodeId);
  if (!anchor) {
    throw new GraphPatchError("anchor_missing", [], `anchor "${input.anchorNodeId}" is not in the graph`);
  }
  if (anchor.kind === "router") {
    throw new GraphPatchError("anchor_is_router", [], "a router cannot anchor a wave plan");
  }

  const existingIds = new Set(input.graph.nodes.map((node) => node.id));
  const newNodes: WorkflowNodeSpec[] = [];
  for (const slice of input.plan.slices) {
    if (existingIds.has(slice.sliceKey)) {
      throw new GraphPatchError("node_id_collision", [], `slice "${slice.sliceKey}" already exists`);
    }
    newNodes.push(sliceAgent(slice, input.skills ?? []));
  }

  const downstream = input.graph.edges
    .filter((edge) => edge.from === input.anchorNodeId)
    .map((edge) => edge.to);
  const edges: WorkflowEdge[] = [...input.graph.edges.filter((edge) => edge.from !== input.anchorNodeId)];
  for (const slice of input.plan.slices) {
    if (slice.dependsOn.length === 0) addEdge(edges, input.anchorNodeId, slice.sliceKey);
    for (const dependency of slice.dependsOn) addEdge(edges, dependency, slice.sliceKey);
  }
  const dependedOn = new Set(input.plan.slices.flatMap((slice) => slice.dependsOn));
  for (const target of downstream) {
    for (const slice of input.plan.slices) {
      if (!dependedOn.has(slice.sliceKey)) addEdge(edges, slice.sliceKey, target);
    }
  }

  const graph = rebuild(
    input.graph,
    [...input.graph.nodes, ...newNodes],
    edges,
  );
  assertValidPatch(graph, input.policy);

  return {
    kind: "expand_wave_plan",
    graph,
    addedNodeIds: newNodes.map((node) => node.id),
    removedNodeIds: [],
    patchKey: `expand:${input.plan.planKey}:${input.plan.slices.length}`,
  };
}

export interface SliceReplanPatchInput {
  readonly graph: WorkflowGraph;
  readonly failedNodeId: string;
  readonly replan: SliceReplan;
  readonly policy: GlobalPolicy;
}

/**
 * 2-Strike replan: split a failed slice into two or three isolated slices.
 *
 * Upstream edges are re-pointed at every replacement and the replacements
 * re-point at whatever the failed slice fed, so completed upstream nodes keep
 * their visits and never re-run. Replacements run in worktrees: two concurrent
 * writers over one checkout are exactly what the scope wall forbids.
 */
export function compileSliceReplanPatch(input: SliceReplanPatchInput): GraphPatch {
  const failed = input.graph.nodes.find((node) => node.id === input.failedNodeId);
  if (!failed) {
    throw new GraphPatchError("node_missing", [], `slice "${input.failedNodeId}" is not in the graph`);
  }
  if (failed.kind !== "agent") {
    throw new GraphPatchError("not_a_slice", [], "only agent slices can be replanned");
  }
  if (input.graph.entryNodeId === input.failedNodeId) {
    throw new GraphPatchError("entry_cannot_split", [], "the entry node cannot be replanned");
  }
  if (input.replan.sliceKey !== input.failedNodeId) {
    throw new GraphPatchError(
      "slice_key_mismatch",
      [],
      `replan targets "${input.replan.sliceKey}" but the failed node is "${input.failedNodeId}"`,
    );
  }

  const gateId = sliceGateNodeId(input.failedNodeId);
  const gateNode = input.graph.nodes.find((node) => node.id === gateId);
  const removed = new Set<string>([input.failedNodeId, ...(gateNode ? [gateId] : [])]);
  const incoming = input.graph.edges.filter(
    (edge) => edge.to === input.failedNodeId && edge.kind !== "loop_back",
  );
  const tailNodeId = gateNode ? gateId : input.failedNodeId;
  const outgoing = input.graph.edges.filter((edge) => edge.from === tailNodeId);
  const existingIds = new Set(input.graph.nodes.map((node) => node.id));

  const replacements: AgentNodeSpec[] = input.replan.replacements.map((replacement) => {
    if (existingIds.has(replacement.sliceKey) || removed.has(replacement.sliceKey)) {
      throw new GraphPatchError(
        "node_id_collision",
        [],
        `replacement "${replacement.sliceKey}" already exists`,
      );
    }
    return {
      kind: "agent",
      id: replacement.sliceKey,
      label: replacement.title,
      profile: replacement.profile,
      skills: [],
      workspaceMode: "worktree",
      allowedScope: [...replacement.allowedScope],
      inputs: [{ as: "task", source: { kind: "run_input" } }],
      instructions:
        `${replacement.title}. Slice "${input.replan.sliceKey}" failed twice: ${input.replan.reason}. ` +
        `Verify with: ${replacement.verifyCommands.join(", ")}.`,
      maxRetries: 1,
    };
  });

  const keptNodes = input.graph.nodes.filter((node) => !removed.has(node.id));
  const keptEdges = input.graph.edges.filter(
    (edge) => !removed.has(edge.from) && !removed.has(edge.to),
  );
  const edges: WorkflowEdge[] = [...keptEdges];
  for (const edge of incoming) {
    for (const replacement of replacements) {
      addEdge(edges, edge.from, replacement.id);
    }
  }
  for (const replacement of replacements) {
    for (const edge of outgoing) addEdge(edges, replacement.id, edge.to);
  }

  const graph = rebuild(input.graph, [...keptNodes, ...replacements], edges);
  assertValidPatch(graph, input.policy);

  return {
    kind: "replan_slice",
    graph,
    addedNodeIds: replacements.map((node) => node.id),
    removedNodeIds: [...removed],
    patchKey: `replan:${input.replan.sliceKey}:${input.replan.replacements.length}`,
  };
}
