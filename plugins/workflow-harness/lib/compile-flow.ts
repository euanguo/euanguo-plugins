import type { Condition } from "./condition.ts";
import {
  dedupeEdges, GRAPH_SCHEMA_VERSION, type RouterRoute, type WorkflowEdge, type WorkflowGraph,
  type WorkflowNodeSpec,
} from "./graph-ir.ts";
import { indexGraph, stableNodeOrder } from "./graph-query.ts";
import type { NodeId } from "./ids.ts";
import {
  WorkflowSpecCompileError, type BranchBlockSpec, type FlowStepSpec, type LoopBlockSpec, type WorkflowSpec,
} from "./flow-spec.ts";

/** Structured Flow -> normalized graph. Pure, deterministic, no hand-wired edges. */

interface CompileState {
  readonly nodes: Map<NodeId, WorkflowNodeSpec>;
  readonly edges: WorkflowEdge[];
  readonly edgeKeys: Set<string>;
  readonly errors: string[];
}

interface CompiledFlow {
  readonly heads: readonly NodeId[];
  readonly tails: readonly NodeId[];
}

function fail(state: CompileState, message: string): never {
  throw new WorkflowSpecCompileError([...state.errors, message]);
}

function registerNode(state: CompileState, node: WorkflowNodeSpec): void {
  if (state.nodes.has(node.id)) {
    fail(state, `duplicate node id "${node.id}"`);
  }
  state.nodes.set(node.id, node);
}

function addEdge(
  state: CompileState,
  from: NodeId,
  to: NodeId,
  kind: WorkflowEdge["kind"],
  label?: string,
): void {
  const key = `${from}\u0000${to}\u0000${kind}`;
  if (state.edgeKeys.has(key)) return;
  state.edgeKeys.add(key);
  state.edges.push(label ? { from, to, kind, label } : { from, to, kind });
}

function connect(
  state: CompileState,
  tails: readonly NodeId[],
  heads: readonly NodeId[],
): void {
  for (const from of tails) {
    for (const to of heads) addEdge(state, from, to, "sequence");
  }
}

/** Collapse a fan-out of entry nodes into one deterministic landing node. */
function singleEntry(
  state: CompileState,
  heads: readonly NodeId[],
  where: string,
): NodeId {
  const first = heads[0];
  if (first === undefined) fail(state, `${where} has no entry node`);
  for (const other of heads.slice(1)) {
    addEdge(state, first, other, "sequence");
  }
  return first;
}

function compileList(
  state: CompileState,
  steps: readonly FlowStepSpec[],
  after: readonly NodeId[],
): CompiledFlow {
  if (steps.length === 0) return { heads: [], tails: [] };

  let continuation = after;
  let heads: readonly NodeId[] = [];
  let tails: readonly NodeId[] = [];

  for (let index = steps.length - 1; index >= 0; index -= 1) {
    const step = steps[index];
    if (!step) continue;
    const compiled = compileStep(state, step, continuation);
    if (index < steps.length - 1) {
      connect(state, compiled.tails, continuation);
    }
    if (index === steps.length - 1) tails = compiled.tails;
    heads = compiled.heads;
    continuation = compiled.heads;
  }

  return { heads, tails };
}

function compileBranch(
  state: CompileState,
  block: BranchBlockSpec,
  continuation: readonly NodeId[],
): CompiledFlow {
  const caseFlows: {
    readonly when: Condition;
    readonly label?: string | undefined;
    readonly flow: CompiledFlow;
  }[] = [];
  for (const branchCase of block.cases) {
    caseFlows.push({
      when: branchCase.when,
      ...(branchCase.label ? { label: branchCase.label } : {}),
      flow: compileList(state, branchCase.thenSteps, continuation),
    });
  }
  const fallback = compileList(state, block.fallback, continuation);

  const routes: RouterRoute[] = [];
  const tails: NodeId[] = [];

  for (const entry of caseFlows) {
    const target = singleEntry(state, entry.flow.heads, `branch "${block.id}" case`);
    const route: RouterRoute = { when: entry.when, to: target };
    if (entry.label) route.label = entry.label;
    routes.push(route);
    addEdge(state, block.id, target, "sequence", entry.label);
    tails.push(...entry.flow.tails);
  }

  const defaultTo = singleEntry(
    state,
    fallback.heads,
    `branch "${block.id}" fallback`,
  );
  addEdge(state, block.id, defaultTo, "sequence");
  tails.push(...fallback.tails);

  registerNode(state, {
    kind: "router", id: block.id, label: block.label ?? block.id,
    ...(block.description ? { description: block.description } : {}),
    routes, defaultTo, maxVisits: 1, onMaxVisits: "escalate_human_gate",
  });

  return { heads: [block.id], tails };
}

function compileLoop(
  state: CompileState,
  block: LoopBlockSpec,
  continuation: readonly NodeId[],
): CompiledFlow {
  if (continuation.length === 0) {
    fail(
      state,
      `loop "${block.id}" must be followed by a node so it has an exit target`,
    );
  }

  const body = compileList(state, block.body, [block.id]);
  connect(state, body.tails, [block.id]);
  const bodyEntry = singleEntry(state, body.heads, `loop "${block.id}" body`);
  const exit = singleEntry(state, continuation, `loop "${block.id}" exit`);

  registerNode(state, {
    kind: "router", id: block.id, label: block.label ?? block.id,
    ...(block.description ? { description: block.description } : {}),
    routes: [{ when: block.until, to: exit, label: "until" }],
    defaultTo: bodyEntry, maxVisits: block.maxVisits, onMaxVisits: block.onMaxVisits,
  });

  addEdge(state, block.id, bodyEntry, "loop_back", "loop");
  addEdge(state, block.id, exit, "sequence", "until");

  // A pre-check loop enters at the router so a satisfied `until` skips the body
  // entirely; a post-check loop enters at the body and tests after each visit.
  const preCheck = block.preCheck === true || block.checkBefore === true || block.precheck === true;
  return { heads: [preCheck ? block.id : bodyEntry], tails: [] };
}

function compileStep(
  state: CompileState,
  step: FlowStepSpec,
  continuation: readonly NodeId[],
): CompiledFlow {
  switch (step.kind) {
    case "agent":
    case "fanout":
    case "host_exec":
    case "human_gate":
      registerNode(state, step);
      return { heads: [step.id], tails: [step.id] };
    case "steps":
      return compileList(state, step.steps, continuation);
    case "parallel": {
      const heads: NodeId[] = [];
      const tails: NodeId[] = [];
      for (const branch of step.branches) {
        const flow = compileList(state, branch, continuation);
        heads.push(...flow.heads);
        tails.push(...flow.tails);
      }
      return { heads, tails };
    }
    case "branch":
      return compileBranch(state, step, continuation);
    case "loop":
      return compileLoop(state, step, continuation);
    default:
      return fail(state, "unknown flow step");
  }
}

function normalizeGraphShape(graph: WorkflowGraph): WorkflowGraph {
  const index = indexGraph(graph);
  const order = stableNodeOrder(index);
  const rank = new Map(order.map((id, position) => [id, position]));

  const nodes: WorkflowNodeSpec[] = [];
  for (const id of order) {
    const node = index.nodeMap.get(id);
    if (node) nodes.push(node);
  }

  const edges = [...dedupeEdges(graph.edges)].sort((left, right) => {
    const fromDelta = (rank.get(left.from) ?? 0) - (rank.get(right.from) ?? 0);
    if (fromDelta !== 0) return fromDelta;
    const toDelta = (rank.get(left.to) ?? 0) - (rank.get(right.to) ?? 0);
    if (toDelta !== 0) return toDelta;
    return left.kind === right.kind ? 0 : left.kind === "sequence" ? -1 : 1;
  });

  const normalized: WorkflowGraph = {
    schemaVersion: GRAPH_SCHEMA_VERSION,
    id: graph.id,
    title: graph.title,
    entryNodeId: graph.entryNodeId,
    nodes,
    edges };
  if (graph.description) normalized.description = graph.description;
  return normalized;
}

/**
 * Compile a structured spec to a normalized graph, or normalize a raw graph.
 *
 * Deterministic: the same spec always produces byte-identical nodes and edges,
 * which is what makes `graph_hash` a usable run snapshot key.
 */
export function compileWorkflowSpec(spec: WorkflowSpec): WorkflowGraph {
  if (spec.graph) {
    const raw: WorkflowGraph = {
      schemaVersion: GRAPH_SCHEMA_VERSION,
      id: spec.id,
      title: spec.title,
      entryNodeId: spec.graph.entryNodeId,
      nodes: [...spec.graph.nodes],
      edges: [...spec.graph.edges] };
    const description = spec.description ?? spec.graph.description;
    if (description) raw.description = description;
    return normalizeGraphShape(raw);
  }

  if (!spec.steps || spec.steps.length === 0) {
    throw new WorkflowSpecCompileError(["spec has no steps and no graph"]);
  }

  const state: CompileState = { nodes: new Map(), edges: [], edgeKeys: new Set(), errors: [] };
  const flow = compileList(state, spec.steps, []);
  const entryNodeId = singleEntry(state, flow.heads, "workflow");
  const graph: WorkflowGraph = {
    schemaVersion: GRAPH_SCHEMA_VERSION,
    id: spec.id,
    title: spec.title,
    entryNodeId,
    nodes: [...state.nodes.values()],
    edges: state.edges };
  if (spec.description) graph.description = spec.description;
  return normalizeGraphShape(graph);
}
