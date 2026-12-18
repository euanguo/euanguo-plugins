import {
  deliveryKindOf, nodeWorkspaceMode, type WorkflowGraph, type WorkflowNodeSpec,
} from "./graph-ir.ts";
import {
  canReach, canRunConcurrently, computeDominators, type GraphIndex,
} from "./graph-query.ts";
import type { NodeId } from "./ids.ts";
import type { GlobalPolicy } from "./policy-schema.ts";
import {
  recordViolation as record, type Violations,
} from "./policy-types.ts";
import {
  firstScopeOverlap, isSafeRepoScopePattern, scopeOverlapsProtectedGlob,
} from "./scope-glob.ts";

/** Concurrency and workspace safety: exclusive checkouts and disjoint scopes. */

export function checkScopes(
  index: GraphIndex,
  graph: WorkflowGraph,
  policy: GlobalPolicy,
  violations: Violations,
): void {
  interface ScopeHolder {
    readonly nodeId: NodeId;
    readonly itemKey: string;
    readonly scopes: readonly string[];
  }
  const holders: ScopeHolder[] = [];

  const validateScopes = (nodeId: NodeId, scopes: readonly string[]): void => {
    for (const scope of scopes) {
      if (!isSafeRepoScopePattern(scope)) {
        record(
          violations,
          "UNSAFE_SCOPE_PATTERN",
          `node "${nodeId}" declares an unsafe scope ${JSON.stringify(scope)}`,
          [nodeId],
        );
      }
      for (const protectedGlob of policy.protectedGlobs) {
        if (scopeOverlapsProtectedGlob(scope, protectedGlob)) {
          record(
            violations,
            "PROTECTED_GLOB_OVERLAP",
            `node "${nodeId}" scope ${JSON.stringify(scope)} overlaps protected glob ${JSON.stringify(protectedGlob)}`,
            [nodeId],
        );
        }
      }
    }
  };

  for (const node of graph.nodes) {
    if (node.kind === "agent") {
      const scopes = node.allowedScope ?? [];
      validateScopes(node.id, scopes);
      if (node.workspaceMode === "scoped_inplace") {
        if (scopes.length === 0) {
          record(
            violations,
            "SCOPED_INPLACE_EMPTY_SCOPE",
            `scoped_inplace agent "${node.id}" needs a non-empty allowedScope`,
            [node.id],
        );
        } else {
        holders.push({ nodeId: node.id, itemKey: "", scopes });
        }
      }
    }

    if (node.kind !== "fanout") continue;
    if (node.workspaceMode === "scoped_inplace") {
      const binding = node.childScopeBinding;
      if (!binding) {
        record(
          violations,
          "SCOPED_INPLACE_EMPTY_SCOPE",
          `scoped_inplace fanout "${node.id}" needs a childScopeBinding`,
          [node.id],
        );
        continue;
      }
      if (binding.kind === "from_item_field") {
        record(
          violations,
          "DYNAMIC_SCOPE_REQUIRES_WORKTREE",
          `fanout "${node.id}" uses a dynamic item scope with scoped_inplace; use worktree`,
          [node.id],
        );
        continue;
      }
      if (
        node.items.kind === "static" &&
        binding.scopes.length !== node.items.entries.length
      ) {
        record(
          violations,
          "FANOUT_SCOPE_COUNT_MISMATCH",
          `fanout "${node.id}" has ${node.items.entries.length} items but ${binding.scopes.length} scope lists`,
          [node.id],
        );
      }
      for (const [itemIndex, scopes] of binding.scopes.entries()) {
        if (scopes.length === 0) {
          record(
            violations,
            "SCOPED_INPLACE_EMPTY_SCOPE",
            `fanout "${node.id}" item ${itemIndex} has an empty scope`,
            [node.id],
        );
        continue;
        }
        validateScopes(node.id, scopes);
        holders.push({
          nodeId: node.id,
          itemKey: String(itemIndex),
        scopes });
      }
    } else if (node.childScopeBinding?.kind === "static_per_item") {
      for (const scopes of node.childScopeBinding.scopes) {
        validateScopes(node.id, scopes);
      }
    }
  }

  const dominators = computeDominators(index, graph.entryNodeId);
  for (let i = 0; i < holders.length; i += 1) {
    for (let j = i + 1; j < holders.length; j += 1) {
      const left = holders[i];
      const right = holders[j];
      if (!left || !right) continue;
      const sameNode = left.nodeId === right.nodeId;
      if (!sameNode && !canRunConcurrently(index, left.nodeId, right.nodeId, dominators)) {
        continue;
      }
      const overlap = firstScopeOverlap(left.scopes, right.scopes);
      if (overlap) {
        record(
          violations,
          "SCOPED_INPLACE_SCOPE_OVERLAP",
          `concurrent scopes ${JSON.stringify(overlap.left)} (${left.nodeId}) and ${JSON.stringify(overlap.right)} (${right.nodeId}) overlap`,
          [left.nodeId, right.nodeId],
        );
      }
    }
  }
}

export function checkConcurrency(
  index: GraphIndex,
  graph: WorkflowGraph,
  violations: Violations,
): void {
  const dominators = computeDominators(index, graph.entryNodeId);
  const shared: WorkflowNodeSpec[] = graph.nodes.filter(
    (node) => nodeWorkspaceMode(node) === "shared_checkout",
  );
  for (let i = 0; i < shared.length; i += 1) {
    for (let j = i + 1; j < shared.length; j += 1) {
      const left = shared[i];
      const right = shared[j];
      if (!left || !right) continue;
      if (!canRunConcurrently(index, left.id, right.id, dominators)) continue;
      record(
        violations,
        "CONCURRENT_SHARED_CHECKOUT",
        `nodes "${left.id}" and "${right.id}" share the checkout without a happens-before edge`,
        [left.id, right.id],
      );
    }
  }

  const checkoutWriters = graph.nodes.filter((node) => {
    if (nodeWorkspaceMode(node) === "shared_checkout") return true;
    if (nodeWorkspaceMode(node) === "scoped_inplace") return true;
    return node.kind === "fanout" && node.joinPolicy === "merge_worktrees";
  });
  for (const exclusive of shared) {
    for (const writer of checkoutWriters) {
      if (writer.id === exclusive.id) continue;
      if (nodeWorkspaceMode(writer) === "shared_checkout") continue;
      if (!canRunConcurrently(index, exclusive.id, writer.id, dominators)) continue;
      record(
        violations,
        "CONCURRENT_SHARED_CHECKOUT",
        `exclusive checkout node "${exclusive.id}" can run concurrently with writer "${writer.id}"`,
        [exclusive.id, writer.id],
      );
    }
  }

  // A standalone worktree agent that feeds a local commit without a downstream
  // merge/cleanup node strands its edits outside the checkout that gets gated.
  const deliveries = graph.nodes.filter((node) => deliveryKindOf(node) === "local_commit");
  if (deliveries.length === 0) return;
  const consumedWorktrees = new Set<NodeId>();
  for (const node of graph.nodes) {
    if (node.kind !== "host_exec") continue;
    if (node.operation.kind === "merge_worktree") {
      for (const sourceId of node.operation.fromNodeIds) consumedWorktrees.add(sourceId);
    } else if (node.operation.kind === "cleanup_worktrees") {
      consumedWorktrees.add(node.operation.fromNodeId);
    }
  }
  for (const node of graph.nodes) {
    if (node.kind !== "agent" || node.workspaceMode !== "worktree") continue;
    if (consumedWorktrees.has(node.id)) continue;
    if (!deliveries.some((delivery) => canReach(index, node.id, delivery.id, true))) continue;
    record(
      violations,
      "ORPHAN_WORKTREE_WRITER",
      `worktree agent "${node.id}" reaches a delivery commit without a merge_worktree or cleanup_worktrees consumer`,
      [node.id],
    );
  }
}

