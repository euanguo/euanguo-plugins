import {
  DEFAULT_GLOBAL_POLICY,
  GlobalPolicySchema,
  validateGraphAgainstPolicy,
  type GlobalPolicy,
  type PolicyValidationOptions,
  type PolicyValidationResult,
} from "../../lib/policy.ts";
import {
  WorkflowGraphSchema,
  type WorkflowGraph,
} from "../../lib/graph-ir.ts";

/**
 * Graph fixtures for adversarial policy tests.
 *
 * Helper payloads are plain objects and every graph is parsed by the real
 * `WorkflowGraphSchema`, so a fixture cannot accidentally test a shape the
 * plugin would reject before policy ever runs.
 */

export function agent(
  id: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    kind: "agent",
    id,
    label: id,
    profile: "coder_fast",
    skills: [],
    workspaceMode: "scoped_inplace",
    allowedScope: ["src/**"],
    inputs: [],
    instructions: "do the work",
    ...overrides,
  };
}

export function readonlyAgent(
  id: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return agent(id, { workspaceMode: "repo_tree_readonly", ...overrides });
}

export function hostExec(
  id: string,
  operation: Record<string, unknown>,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    kind: "host_exec",
    id,
    label: id,
    workspaceMode: "shared_checkout",
    operation,
    ...overrides,
  };
}

export function gates(
  id: string,
  tier: "fast" | "milestone" | "holdout" = "fast",
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return hostExec(id, { kind: "project_gates", tier }, overrides);
}

export function commit(
  id: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return hostExec(
    id,
    { kind: "git_local_commit", messageTemplate: "test: commit" },
    overrides,
  );
}

export function humanGate(
  id: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    kind: "human_gate",
    id,
    label: id,
    gateKind: "approval",
    policy: "ui_only",
    payloadInputs: [],
    ...overrides,
  };
}

export function fanout(
  id: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    kind: "fanout",
    id,
    label: id,
    items: { kind: "static", entries: [{ seat: "one" }, { seat: "two" }] },
    maxConcurrency: 2,
    workspaceMode: "worktree",
    joinPolicy: "collect",
    child: {
      kind: "agent",
      label: `${id}-child`,
      profile: "coder_fast",
      skills: [],
      inputs: [],
      instructions: "implement one candidate",
    },
    ...overrides,
  };
}

export function router(
  id: string,
  routes: readonly Record<string, unknown>[],
  defaultTo: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    kind: "router",
    id,
    label: id,
    routes,
    defaultTo,
    maxVisits: 2,
    onMaxVisits: "escalate_human_gate",
    ...overrides,
  };
}

export function sequence(from: string, to: string): Record<string, unknown> {
  return { from, to, kind: "sequence" };
}

export function loopBack(
  from: string,
  to: string,
  label?: string,
): Record<string, unknown> {
  return label
    ? { from, to, kind: "loop_back", label }
    : { from, to, kind: "loop_back" };
}

export function graph(
  nodes: readonly Record<string, unknown>[],
  edges: readonly Record<string, unknown>[],
  entryNodeId: string,
  overrides: Record<string, unknown> = {},
): WorkflowGraph {
  return WorkflowGraphSchema.parse({
    schemaVersion: 1,
    id: "test-graph",
    title: "Test graph",
    entryNodeId,
    nodes,
    edges,
    ...overrides,
  });
}

export function policy(overrides: Partial<GlobalPolicy> = {}): GlobalPolicy {
  return GlobalPolicySchema.parse({ ...DEFAULT_GLOBAL_POLICY, ...overrides });
}

export function validate(
  workflow: WorkflowGraph,
  overrides: Partial<GlobalPolicy> = {},
  options: PolicyValidationOptions = {},
): PolicyValidationResult {
  return validateGraphAgainstPolicy(workflow, policy(overrides), options);
}

export function violationCodes(result: PolicyValidationResult): readonly string[] {
  return result.violations.map((violation) => violation.code);
}
