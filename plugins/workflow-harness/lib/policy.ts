import {
  isWriteSideHostOperation, nodeSkills, nodeWorkspaceMode, type WorkflowGraph,
} from "./graph-ir.ts";
import type { GateTier } from "./domain-types.ts";
import { indexGraph, topologicalOrder } from "./graph-query.ts";
import { checkConcurrency, checkScopes } from "./policy-concurrency.ts";
import { checkGates } from "./policy-delivery.ts";
import {
  isClassBOrchestratorSkill, type GlobalPolicy,
} from "./policy-schema.ts";
import { checkStructure } from "./policy-structure.ts";
import {
  recordViolation as record, type PolicyValidationOptions, type PolicyValidationResult, type Violations,
} from "./policy-types.ts";

/**
 * Hard policy: the static half of every wall in ARCHITECTURE.md §5.
 *
 * The checks behind this facade are proofs over the graph, not advice in a
 * prompt. A graph that reaches a delivery without a dominating project gate,
 * runs writers in parallel over one checkout, loops without a bound, or mounts
 * an orchestrator skill into a leaf is rejected before a single node executes.
 */

export {
  CLASS_B_ORCHESTRATOR_SKILLS, DEFAULT_GLOBAL_POLICY, DEFAULT_PROJECT_POLICY, EffectivePolicySchema,
  GateCommandsSchema, GlobalPolicySchema, ProjectPolicySchema, isClassBOrchestratorSkill, mergePoliciesMonotonic,
  type ClassBOrchestratorSkill, type EffectivePolicy, type GateCommands, type GlobalPolicy, type ProjectPolicy,
} from "./policy-schema.ts";
export type {
  PolicyValidationOptions, PolicyValidationResult, PolicyViolation,
} from "./policy-types.ts";

/**
 * Gate tiers this graph references but the policy has no commands for.
 *
 * The runtime fails closed at the write itself when a tier is unconfigured;
 * naming the gap while the draft is still editable is far cheaper than
 * discovering it after approval (#P0-5).
 */
export function missingGateTiersForGraph(
  graph: WorkflowGraph, policy: GlobalPolicy,
): readonly GateTier[] {
  const missing = new Set<GateTier>();
  for (const node of graph.nodes) {
    if (node.kind !== "host_exec" || node.operation.kind !== "project_gates") continue;
    const tier = node.operation.tier;
    if ((policy.gates[tier] ?? []).length === 0) missing.add(tier);
  }
  return [...missing];
}

/**
 * Validate one graph against the effective policy.
 *
 * Returns every violation it can find, not just the first, so the UI and the
 * authoring agent can fix a spec in one round. A forward cycle aborts the proof
 * early: dominators and topological claims are meaningless on a cycle.
 */
export function validateGraphAgainstPolicy(
  graph: WorkflowGraph,
  policy: GlobalPolicy,
  options: PolicyValidationOptions = {},
): PolicyValidationResult {
  const violations: Violations = [];
  const index = indexGraph(graph);

  if (!checkStructure(index, graph, violations)) {
    return { ok: false, violations };
  }

  const topology = topologicalOrder(index);
  if (!topology.acyclic) {
    record(
      violations,
      "DAG_CYCLE",
      `removing loop_back edges still leaves a cycle: ${topology.cyclic.join(", ")}`,
      topology.cyclic,
    );
    return { ok: false, violations };
  }

  for (const edge of graph.edges) {
    const from = index.nodeMap.get(edge.from);
    if (edge.kind === "loop_back" && from?.kind !== "router") {
      record(
        violations,
        "LOOP_BACK_WITHOUT_ROUTER",
        `loop_back edge ${edge.from} -> ${edge.to} does not originate from a router`,
        [edge.from, edge.to],
      );
    }
  }

  for (const node of graph.nodes) {
    if (node.kind === "router" && node.maxVisits > policy.maxLoopVisits) {
      record(
        violations,
        "LOOP_VISIT_CAP",
        `router "${node.id}" maxVisits ${node.maxVisits} exceeds policy cap ${policy.maxLoopVisits}`,
        [node.id],
      );
    }
    if (node.kind === "fanout" && node.maxConcurrency > policy.maxFanoutWidth) {
      record(
        violations,
        "FANOUT_WIDTH_CAP",
        `fanout "${node.id}" maxConcurrency ${node.maxConcurrency} exceeds policy cap ${policy.maxFanoutWidth}`,
        [node.id],
      );
    }
  }

  if (graph.nodes.length > policy.maxTotalNodes) {
    record(
      violations,
      "TOTAL_NODE_CAP",
      `graph has ${graph.nodes.length} nodes, above policy cap ${policy.maxTotalNodes}`,
    );
  }

  for (const node of graph.nodes) {
    for (const skill of nodeSkills(node)) {
      if (isClassBOrchestratorSkill(skill)) {
        record(
          violations,
          "CLASS_B_SKILL_IN_LEAF",
          `node "${node.id}" mounts orchestration-class skill "${skill}"`,
          [node.id],
        );
      }
    }
  }

  for (const node of graph.nodes) {
    const workspaceMode = nodeWorkspaceMode(node);
    if (
      options.isGitRepo === false &&
      (workspaceMode === "worktree" || workspaceMode === "repo_tree_readonly")
    ) {
      record(
        violations,
        "GIT_REQUIRED_WORKSPACE",
        `node "${node.id}" uses ${workspaceMode} outside a git repository`,
        [node.id],
      );
    }

    if (
      node.kind === "host_exec" &&
      node.workspaceMode === "repo_tree_readonly" &&
      isWriteSideHostOperation(node.operation)
    ) {
      record(
        violations,
        "WRITE_OP_ON_READONLY_TREE",
        `host_exec "${node.id}" runs ${node.operation.kind} on a read-only repository tree`,
        [node.id],
      );
    }
    if (
      node.kind === "fanout" &&
      node.workspaceMode === "repo_tree_readonly" &&
      node.joinPolicy === "merge_worktrees"
    ) {
      record(
        violations,
        "WRITE_OP_ON_READONLY_TREE",
        `fanout "${node.id}" merges worktrees from a read-only repository tree`,
        [node.id],
      );
    }

    if (
      node.kind === "human_gate" &&
      policy.uiOnlyGateKinds.includes(node.gateKind) &&
      node.policy !== "ui_only"
    ) {
      record(
        violations,
        "UI_ONLY_GATE_DOWNGRADED",
        `human gate "${node.id}" (${node.gateKind}) must use policy "ui_only"`,
        [node.id],
      );
    }

    if (
      options.requireConfiguredObligations === true &&
      node.kind === "host_exec" &&
      node.operation.kind === "project_gates"
    ) {
      const tier = node.operation.tier;
      if (!policy.gates[tier] || policy.gates[tier].length === 0) {
        record(
          violations,
          "GATE_TIER_UNCONFIGURED",
          `gate "${node.id}" uses tier "${tier}" with no configured commands`,
          [node.id],
        );
      }
    }
  }

  checkScopes(index, graph, policy, violations);
  checkConcurrency(index, graph, violations);
  checkGates(index, graph, violations);

  return { ok: violations.length === 0, violations };
}
