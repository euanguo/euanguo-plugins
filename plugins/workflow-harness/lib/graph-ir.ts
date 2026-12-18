import { z } from "zod";
import type { WorkspaceMode } from "./domain-types.ts";
import { NodeIdSchema, type NodeId } from "./ids.ts";
import {
  WorkflowNodeSpecSchema,
  type HostExecOperation,
  type WorkflowNodeSpec,
} from "./node-schemas.ts";

/**
 * The normalized graph IR.
 *
 * Five orthogonal node primitives, one edge type, one condition AST. This file
 * describes graph topology and node behavior; `compile-spec.ts` produces
 * graphs, `policy.ts` proves them, and the kernel executes them.
 */

export {
  canonicalJsonStringify,
  type JsonValue,
} from "./canonical-json.ts";
export {
  ALWAYS_CONDITION,
  ConditionSchema,
  collectConditionNodeIds,
  evaluateCondition,
  readConditionPath,
  type Condition,
  type ConditionContext,
  type ConditionFinding,
  type ConditionNodeResult,
  type FindingSeverity,
} from "./condition.ts";
export {
  GateTierSchema,
  HumanGateKindSchema,
  WorkspaceModeSchema,
  type GateTier,
  type HumanGateKind,
  type WorkspaceMode,
} from "./domain-types.ts";
export {
  CapabilityProfileIdSchema,
  NodeIdSchema,
  type CapabilityProfileId,
  type NodeId,
} from "./ids.ts";
export {
  AgentCommitReducerSchema,
  AgentNodeSpecSchema,
  ChildScopeBindingSchema,
  FanoutChildSchema,
  FanoutItemSourceSchema,
  FanoutJoinPolicySchema,
  FanoutNodeSpecSchema,
  HeterogeneityPolicySchema,
  HostExecNodeSpecSchema,
  HostExecOperationSchema,
  HumanGateNodeSpecSchema,
  HumanGatePolicySchema,
  InputBindingSchema,
  InputSourceSchema,
  PreMergeGuardSchema,
  RouterMaxVisitsPolicySchema,
  RouterNodeSpecSchema,
  RouterRouteSchema,
  ThreadReuseSchema,
  WorkflowNodeSpecSchema,
  type AgentCommitReducer,
  type AgentNodeSpec,
  type ChildScopeBinding,
  type FanoutChildSpec,
  type FanoutItemSource,
  type FanoutJoinPolicy,
  type FanoutNodeSpec,
  type HeterogeneityPolicy,
  type HostExecNodeSpec,
  type HostExecOperation,
  type HumanGateNodeSpec,
  type HumanGatePolicy,
  type InputBinding,
  type InputSource,
  type RouterNodeSpec,
  type RouterRoute,
  type StructuredLeafNodeSpec,
  type WorkflowNodeSpec,
} from "./node-schemas.ts";

export const GRAPH_SCHEMA_VERSION = 1;
export const MAX_GRAPH_NODES = 256;

export const GraphIdSchema = z
  .string()
  .regex(
    /^[a-z0-9][a-z0-9._-]{0,79}$/u,
    "graph id must be lowercase letters, digits, dot, dash, or underscore",
  );

export const WorkflowEdgeKindSchema = z.enum(["sequence", "loop_back"]);
export type WorkflowEdgeKind = z.infer<typeof WorkflowEdgeKindSchema>;

export const WorkflowEdgeSchema = z.strictObject({
  from: NodeIdSchema,
  to: NodeIdSchema,
  kind: WorkflowEdgeKindSchema,
  label: z.string().trim().min(1).max(120).optional(),
});

export type WorkflowEdge = z.infer<typeof WorkflowEdgeSchema>;

export const WorkflowGraphSchema = z.strictObject({
  schemaVersion: z.literal(GRAPH_SCHEMA_VERSION),
  id: GraphIdSchema,
  title: z.string().trim().min(1).max(160),
  description: z.string().trim().max(2000).optional(),
  entryNodeId: NodeIdSchema,
  nodes: z.array(WorkflowNodeSpecSchema).min(1).max(MAX_GRAPH_NODES),
  edges: z.array(WorkflowEdgeSchema).max(2048),
});

export type WorkflowGraph = z.infer<typeof WorkflowGraphSchema>;

export function nodeById(
  graph: WorkflowGraph,
  nodeId: NodeId,
): WorkflowNodeSpec | undefined {
  return graph.nodes.find((node) => node.id === nodeId);
}

export function graphNodeMap(
  graph: WorkflowGraph,
): ReadonlyMap<NodeId, WorkflowNodeSpec> {
  return new Map(graph.nodes.map((node) => [node.id, node]));
}

export function edgeKey(edge: WorkflowEdge): string {
  return `${edge.from}\u0000${edge.to}\u0000${edge.kind}`;
}

/** Deterministic edge de-duplication, preserving first-seen order. */
export function dedupeEdges(
  edges: readonly WorkflowEdge[],
): readonly WorkflowEdge[] {
  const seen = new Set<string>();
  const result: WorkflowEdge[] = [];
  for (const edge of edges) {
    const key = edgeKey(edge);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(edge);
  }
  return result;
}

export function isLoopBackEdge(edge: WorkflowEdge): boolean {
  return edge.kind === "loop_back";
}

/** Workspace mode for workspace-bearing primitives; `null` for gates/routers. */
export function nodeWorkspaceMode(
  node: WorkflowNodeSpec,
): WorkspaceMode | null {
  switch (node.kind) {
    case "agent":
    case "fanout":
    case "host_exec":
      return node.workspaceMode;
    default:
      return null;
  }
}

/** Skills mounted on a leaf agent or on a fan-out child template. */
export function nodeSkills(node: WorkflowNodeSpec): readonly string[] {
  if (node.kind === "agent") return node.skills;
  if (node.kind === "fanout") return node.child.skills;
  return [];
}

export function isProjectGatesNode(node: WorkflowNodeSpec): boolean {
  return node.kind === "host_exec" && node.operation.kind === "project_gates";
}

/** Operations that write to the checkout, its refs, or the worktree registry. */
export function isMutatingHostOperation(
  operation: HostExecOperation,
): boolean {
  switch (operation.kind) {
    case "git_checkpoint":
    case "git_local_commit":
    case "merge_selected_worktree":
    case "cleanup_worktrees":
      return true;
    case "openspec_op":
      return operation.op === "archive";
    default:
      return false;
  }
}

/** Write-side operations that are forbidden on a read-only repository tree. */
export function isWriteSideHostOperation(
  operation: HostExecOperation,
): boolean {
  switch (operation.kind) {
    case "git_checkpoint":
    case "git_local_commit":
    case "merge_selected_worktree":
      return true;
    case "openspec_op":
      return operation.op === "archive";
    default:
      return false;
  }
}

/**
 * Whether a node can change the tree that a later delivery commits or merges.
 *
 * Agents are treated as mutating unless their workspace is the read-only tree,
 * and worktree fan-outs are mutating, so a gate followed by "one more fix"
 * cannot smuggle a mutation past the zero-gate proof.
 */
export function isMutatingNode(node: WorkflowNodeSpec): boolean {
  switch (node.kind) {
    case "agent":
      return node.workspaceMode !== "repo_tree_readonly";
    case "fanout":
      return (
        node.workspaceMode !== "repo_tree_readonly" ||
        node.joinPolicy === "merge_worktrees"
      );
    case "host_exec":
      return isMutatingHostOperation(node.operation);
    default:
      return false;
  }
}

export type DeliveryKind =
  | "local_commit"
  | "merge_worktrees"
  | "merge_selected_worktree";

/** A node that lands work into the checkout and therefore needs a gate proof. */
export function deliveryKindOf(node: WorkflowNodeSpec): DeliveryKind | null {
  if (node.kind === "fanout" && node.joinPolicy === "merge_worktrees") {
    return "merge_worktrees";
  }
  if (node.kind !== "host_exec") return null;
  if (node.operation.kind === "git_local_commit") return "local_commit";
  if (node.operation.kind === "merge_selected_worktree") {
    return "merge_selected_worktree";
  }
  return null;
}
