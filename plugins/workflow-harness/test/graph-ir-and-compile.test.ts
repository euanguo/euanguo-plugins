import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildSkeletonGraph,
  compileWorkflowSpec,
  exportGraphToMermaid,
  SKELETON_IDS,
  WorkflowPresetSchema,
  WorkflowSpecSchema,
} from "../lib/compile-spec.ts";
import {
  ConditionSchema,
  evaluateCondition,
  readConditionPath,
  UnsafeConditionPathError,
  type ConditionContext,
} from "../lib/condition.ts";
import { canonicalJsonStringify } from "../lib/canonical-json.ts";
import { DEFAULT_GLOBAL_POLICY, validateGraphAgainstPolicy } from "../lib/policy.ts";
import { graph, humanGate, sequence } from "./support/fixtures.ts";

const context: ConditionContext = {
  values: {
    run: { changeId: "CHG-1", attempts: 3, tags: ["tdd", "safe"], note: "" },
    review: { verdict: "pass", nested: { count: 3 } },
  },
  openFindings: [
    { severity: "P2", status: "open" },
    { severity: "P1", status: "waived" },
  ],
  nodes: {
    fix: { status: "passed" },
    fan: {
      status: "passed",
      items: [{ status: "passed" }, { status: "passed" }],
    },
    fanFail: {
      status: "failed",
      items: [{ status: "passed" }, { status: "failed" }],
    },
    fanEmpty: { status: "passed", items: [] },
  },
};

describe("Condition AST", () => {
  it("evaluates every comparison operator without eval", () => {
    assert.equal(
      evaluateCondition(
        { kind: "cmp", path: "review.verdict", op: "eq", value: "pass" },
        context,
      ),
      true,
    );
    assert.equal(
      evaluateCondition(
        { kind: "cmp", path: "review.verdict", op: "neq", value: "fail" },
        context,
      ),
      true,
    );
    for (const [op, expected] of [
      ["gt", true],
      ["gte", true],
      ["lt", false],
      ["lte", false],
    ] as const) {
      assert.equal(
        evaluateCondition(
          { kind: "cmp", path: "run.attempts", op, value: 2 },
          context,
        ),
        expected,
        op,
      );
    }
    assert.equal(
      evaluateCondition(
        { kind: "cmp", path: "review.verdict", op: "in", value: ["pass", "skip"] },
        context,
      ),
      true,
    );
    assert.equal(
      evaluateCondition(
        { kind: "cmp", path: "run.note", op: "empty" },
        context,
      ),
      true,
    );
    assert.equal(
      evaluateCondition(
        { kind: "cmp", path: "run.missing", op: "empty" },
        context,
      ),
      true,
    );
    assert.equal(
      evaluateCondition(
        { kind: "cmp", path: "review.nested", op: "eq", value: { count: 3 } },
        context,
      ),
      true,
    );
  });

  it("fails closed on wrong operand types instead of coercing", () => {
    assert.equal(
      evaluateCondition(
        { kind: "cmp", path: "run.tags", op: "gt", value: 1 },
        context,
      ),
      false,
    );
    assert.equal(
      evaluateCondition(
        { kind: "cmp", path: "review.verdict", op: "in", value: "pass" },
        context,
      ),
      false,
    );
  });

  it("composes allOf, anyOf, and not with explicit empty semantics", () => {
    assert.equal(evaluateCondition({ kind: "allOf", items: [] }, context), true);
    assert.equal(evaluateCondition({ kind: "anyOf", items: [] }, context), false);
    assert.equal(
      evaluateCondition(
        {
          kind: "allOf",
          items: [
            { kind: "node_passed", nodeId: "fix" },
            {
              kind: "not",
              item: { kind: "all_items_passed", nodeId: "fanFail" },
            },
          ],
        },
        context,
      ),
      true,
    );
    assert.equal(
      evaluateCondition(
        {
          kind: "anyOf",
          items: [
            { kind: "all_items_passed", nodeId: "fanEmpty" },
            { kind: "node_passed", nodeId: "missing" },
          ],
        },
        context,
      ),
      false,
    );
  });

  it("treats waived findings as closed and respects the severity floor", () => {
    assert.equal(
      evaluateCondition(
        { kind: "has_open_findings", minSeverity: "P0" },
        context,
      ),
      false,
    );
    assert.equal(
      evaluateCondition(
        { kind: "has_open_findings", minSeverity: "P2" },
        context,
      ),
      true,
    );
    assert.equal(
      evaluateCondition(
        { kind: "has_open_findings", minSeverity: "P1" },
        {
          openFindings: [
            { severity: "P1", status: "open" },
            { severity: "P0", status: "waived" },
          ],
        },
      ),
      true,
    );
  });

  it("checks fan-out items and an empty item list fails closed", () => {
    assert.equal(
      evaluateCondition(
        { kind: "all_items_passed", nodeId: "fan" },
        context,
      ),
      true,
    );
    assert.equal(
      evaluateCondition(
        { kind: "all_items_passed", nodeId: "fanFail" },
        context,
      ),
      false,
    );
    assert.equal(
      evaluateCondition(
        { kind: "all_items_passed", nodeId: "fanEmpty" },
        context,
      ),
      false,
    );
  });

  it("rejects __proto__, constructor, and prototype paths at schema and runtime", () => {
    for (const path of [
      "__proto__",
      "a.__proto__.b",
      "constructor",
      "a.constructor.prototype",
      "prototype.x",
      "a.Constructor",
      "a..b",
      "",
    ]) {
      assert.equal(
        ConditionSchema.safeParse({ kind: "cmp", path, op: "eq", value: 1 })
          .success,
        false,
        path,
      );
      assert.throws(
        () => readConditionPath({ a: {} }, path),
        UnsafeConditionPathError,
        path,
      );
    }

    assert.throws(
      () =>
        evaluateCondition(
          {
            kind: "cmp",
            path: "__proto__.polluted",
            op: "eq",
            value: true,
          },
          context,
        ),
      UnsafeConditionPathError,
    );
  });

  it("walks own properties only, never the prototype chain", () => {
    const inherited = Object.create({ secret: "leaked" }) as object;
    assert.equal(readConditionPath(inherited, "secret"), undefined);
    assert.equal(readConditionPath({ a: { b: 2 } }, "a.b"), 2);
    assert.equal(readConditionPath([{ b: 2 }], "0.b"), 2);
    assert.equal(readConditionPath({ a: 1 }, "a.b.c"), undefined);
  });
});

describe("canonicalJsonStringify", () => {
  it("sorts object keys recursively and preserves array order", () => {
    assert.equal(
      canonicalJsonStringify({ b: 1, a: [{ d: 2, c: 3 }] }),
      '{"a":[{"c":3,"d":2}],"b":1}',
    );
    assert.equal(canonicalJsonStringify([3, 1, 2]), "[3,1,2]");
    assert.equal(
      canonicalJsonStringify({ omit: undefined, keep: null }),
      '{"keep":null}',
    );
  });

  it("refuses values JSON cannot round-trip", () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    assert.throws(() => canonicalJsonStringify(circular), TypeError);
    assert.throws(() => canonicalJsonStringify(Number.NaN), TypeError);
    assert.throws(() => canonicalJsonStringify(() => 1), TypeError);
  });
});

const structuredSpec = WorkflowSpecSchema.parse({
  schemaVersion: 1,
  id: "structured-demo",
  title: "Structured demo",
  description: "steps, parallel, branch, loop, and a human gate",
  steps: [
    {
      kind: "agent",
      id: "plan",
      label: "Plan",
      profile: "planner",
      skills: [],
      workspaceMode: "repo_tree_readonly",
      inputs: [{ as: "task", source: { kind: "run_input" } }],
      instructions: "plan",
    },
    {
      kind: "parallel",
      label: "Two desks",
      branches: [
        [
          {
            kind: "agent",
            id: "a1",
            label: "Desk A",
            profile: "researcher",
            skills: [],
            workspaceMode: "repo_tree_readonly",
            inputs: [],
            instructions: "desk a",
          },
        ],
        [
          {
            kind: "agent",
            id: "a2",
            label: "Desk B",
            profile: "researcher",
            skills: [],
            workspaceMode: "repo_tree_readonly",
            inputs: [],
            instructions: "desk b",
          },
        ],
      ],
    },
    {
      kind: "branch",
      id: "route",
      label: "Choose fix",
      cases: [
        {
          when: { kind: "cmp", path: "plan.route", op: "eq", value: "a" },
          label: "fix-a",
          thenSteps: [
            {
              kind: "agent",
              id: "fix_a",
              label: "Fix A",
              profile: "coder_fast",
              skills: [],
              workspaceMode: "worktree",
              inputs: [],
              instructions: "fix a",
            },
          ],
        },
      ],
      fallback: [
        {
          kind: "agent",
          id: "fix_b",
          label: "Fix B",
          profile: "coder_fast",
          skills: [],
          workspaceMode: "worktree",
          inputs: [],
          instructions: "fix b",
        },
      ],
    },
    {
      kind: "loop",
      id: "retry",
      label: "Verify then retry",
      maxVisits: 2,
      onMaxVisits: "fail_run",
      until: { kind: "node_passed", nodeId: "verify" },
      body: [
        {
          kind: "agent",
          id: "verify",
          label: "Verify",
          profile: "reviewer_strong",
          skills: [],
          workspaceMode: "repo_tree_readonly",
          inputs: [],
          instructions: "verify",
        },
        {
          kind: "host_exec",
          id: "check",
          label: "Fast check",
          workspaceMode: "shared_checkout",
          operation: { kind: "project_gates", tier: "fast" },
        },
      ],
    },
    {
      kind: "human_gate",
      id: "signoff",
      label: "Sign off",
      gateKind: "delivery_signoff",
      policy: "ui_only",
      payloadInputs: [],
    },
  ],
});

describe("Structured Flow -> Graph IR", () => {
  it("derives sequence and loop_back edges without hand wiring", () => {
    const graph = compileWorkflowSpec(structuredSpec);
    assert.equal(graph.entryNodeId, "plan");
    assert.deepEqual(
      graph.nodes.map((node) => node.id),
      [
        "plan",
        "a1",
        "a2",
        "route",
        "fix_a",
        "fix_b",
        "verify",
        "check",
        "retry",
        "signoff",
      ],
    );

    const edges = graph.edges.map(
      (edge) => `${edge.from}->${edge.to}:${edge.kind}`,
    );
    for (const expected of [
      "plan->a1:sequence",
      "plan->a2:sequence",
      "a1->route:sequence",
      "a2->route:sequence",
      "route->fix_a:sequence",
      "route->fix_b:sequence",
      "fix_a->verify:sequence",
      "fix_b->verify:sequence",
      "verify->check:sequence",
      "check->retry:sequence",
      "retry->verify:loop_back",
      "retry->signoff:sequence",
    ]) {
      assert.ok(edges.includes(expected), expected);
    }

    const loopEdges = graph.edges.filter((edge) => edge.kind === "loop_back");
    assert.equal(loopEdges.length, 1);
    assert.equal(loopEdges[0]?.from, "retry");
    assert.equal(loopEdges[0]?.to, "verify");
  });

  it("is deterministic and leaves the input untouched", () => {
    const first = compileWorkflowSpec(structuredSpec);
    const second = compileWorkflowSpec(structuredSpec);
    assert.equal(
      canonicalJsonStringify(first),
      canonicalJsonStringify(second),
    );
    assert.equal(structuredSpec.steps?.length, 5);
  });

  it("passes the static policy proof", () => {
    const result = validateGraphAgainstPolicy(
      compileWorkflowSpec(structuredSpec),
      DEFAULT_GLOBAL_POLICY,
    );
    assert.equal(
      result.ok,
      true,
      result.violations.map((violation) => violation.code).join(", "),
    );
  });

  it("exports a valid Mermaid flowchart with a dotted loop edge", () => {
    const mermaid = exportGraphToMermaid(compileWorkflowSpec(structuredSpec));
    assert.match(mermaid, /^flowchart TD\n/u);
    assert.match(mermaid, /n0\["Plan"\]/u);
    assert.match(mermaid, /-.->\|loop\|/u);
    assert.match(mermaid, /-->.*\|until\|/u);
    assert.equal(mermaid.trim().split("\n").length > 10, true);
  });

  it("normalizes a raw graph and takes id/title from the spec", () => {
    const raw = graph([humanGate("gate")], [], "gate");
    const spec = WorkflowSpecSchema.parse({
      schemaVersion: 1,
      id: "raw-demo",
      title: "Raw demo",
      graph: raw,
    });
    const compiled = compileWorkflowSpec(spec);
    assert.equal(compiled.id, "raw-demo");
    assert.equal(compiled.title, "Raw demo");
    assert.deepEqual(compiled.edges, []);
    assert.equal(validateGraphAgainstPolicy(compiled, DEFAULT_GLOBAL_POLICY).ok, true);
  });

  it("requires exactly one authoring surface", () => {
    const raw = graph([humanGate("gate")], [], "gate");
    const both = WorkflowSpecSchema.safeParse({
      schemaVersion: 1,
      id: "both",
      title: "Both",
      steps: [humanGate("gate")],
      graph: raw,
    });
    assert.equal(both.success, false);

    const neither = WorkflowSpecSchema.safeParse({
      schemaVersion: 1,
      id: "neither",
      title: "Neither",
    });
    assert.equal(neither.success, false);

    const emptyPreset = WorkflowPresetSchema.safeParse({
      schemaVersion: 1,
      id: "preset-demo",
      title: "Preset demo",
      scope: "global",
    });
    assert.equal(emptyPreset.success, false);
  });

  it("rejects a loop that has nowhere to exit", () => {
    const spec = WorkflowSpecSchema.parse({
      schemaVersion: 1,
      id: "no-exit",
      title: "No exit",
      steps: [
        {
          kind: "loop",
          id: "spin",
          maxVisits: 2,
          onMaxVisits: "fail_run",
          until: { kind: "node_passed", nodeId: "a" },
          body: [
            {
              kind: "agent",
              id: "a",
              label: "A",
              profile: "coder_fast",
              skills: [],
              workspaceMode: "repo_tree_readonly",
              inputs: [],
              instructions: "a",
            },
          ],
        },
      ],
    });
    assert.throws(() => compileWorkflowSpec(spec), /must be followed by a node/u);
  });

  it("builds all four pre-proved skeletons", () => {
    for (const skeletonId of SKELETON_IDS) {
      const compiled = buildSkeletonGraph(skeletonId);
      assert.ok(compiled.nodes.length >= 5, skeletonId);
      assert.ok(exportGraphToMermaid(compiled).startsWith("flowchart TD"));
      const result = validateGraphAgainstPolicy(compiled, DEFAULT_GLOBAL_POLICY);
      assert.equal(
        result.ok,
        true,
        `${skeletonId}: ${result.violations.map((violation) => violation.code).join(", ")}`,
      );
    }
    const tdd = buildSkeletonGraph("tdd_fix");
    assert.equal(
      tdd.edges.some((edge) => edge.kind === "loop_back"),
      true,
    );
  });

  it("keeps sequence edges out of the branch router's unlabeled default", () => {
    const compiled = compileWorkflowSpec(structuredSpec);
    const routeToFixA = compiled.edges.find(
      (edge) => edge.from === "route" && edge.to === "fix_a",
    );
    assert.equal(routeToFixA?.label, "fix-a");
    const routeToFixB = compiled.edges.find(
      (edge) => edge.from === "route" && edge.to === "fix_b",
    );
    assert.equal(routeToFixB?.label, undefined);
  });

  it("only emits loop_back from routers", () => {
    const compiled = compileWorkflowSpec(structuredSpec);
    const nodeMap = new Map(compiled.nodes.map((node) => [node.id, node]));
    for (const edge of compiled.edges) {
      if (edge.kind !== "loop_back") continue;
      assert.equal(nodeMap.get(edge.from)?.kind, "router");
    }
  });

  it("does not add spurious edges to a single-step spec", () => {
    const spec = WorkflowSpecSchema.parse({
      schemaVersion: 1,
      id: "single",
      title: "Single",
      steps: [humanGate("gate")],
    });
    const compiled = compileWorkflowSpec(spec);
    assert.deepEqual(compiled.edges, []);
    assert.equal(compiled.entryNodeId, "gate");
  });

  it("keeps a raw sequence cycle for policy to reject", () => {
    const raw = graph(
      [humanGate("a"), humanGate("b")],
      [sequence("a", "b"), sequence("b", "a")],
      "a",
    );
    const spec = WorkflowSpecSchema.parse({
      schemaVersion: 1,
      id: "cycle",
      title: "Cycle",
      graph: raw,
    });
    const result = validateGraphAgainstPolicy(
      compileWorkflowSpec(spec),
      DEFAULT_GLOBAL_POLICY,
    );
    assert.equal(result.ok, false);
    assert.ok(result.violations.some((violation) => violation.code === "DAG_CYCLE"));
  });
});
