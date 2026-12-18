import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_GLOBAL_POLICY,
  EffectivePolicySchema,
  ProjectPolicySchema,
  mergePoliciesMonotonic,
  validateGraphAgainstPolicy,
  type GlobalPolicy,
  type PolicyValidationOptions,
  type PolicyValidationResult,
} from "../lib/policy.ts";
import { readFileSync } from "node:fs";
import { compileWorkflowSpec, WorkflowSpecSchema } from "../lib/compile-spec.ts";
import type { WorkflowGraph } from "../lib/graph-ir.ts";
import {
  agent,
  commit,
  fanout,
  gates,
  graph,
  hostExec,
  humanGate,
  loopBack,
  policy,
  readonlyAgent,
  router,
  sequence,
  validate,
  violationCodes,
} from "./support/fixtures.ts";

/**
 * Every case below is a counterexample a reviewer or an AI author could
 * plausibly produce. The policy must reject it statically, before a node runs.
 */

function expectCode(
  workflow: WorkflowGraph,
  code: string,
  overrides: Partial<GlobalPolicy> = {},
  options: PolicyValidationOptions = {},
): PolicyValidationResult {
  const result = validate(workflow, overrides, options);
  assert.equal(
    result.ok,
    false,
    `expected ${code}, but the graph passed policy`,
  );
  const codes = violationCodes(result);
  assert.ok(codes.includes(code), `expected ${code}, got ${codes.join(", ")}`);
  return result;
}

function expectOk(
  workflow: WorkflowGraph,
  overrides: Partial<GlobalPolicy> = {},
  options: PolicyValidationOptions = {},
): void {
  const result = validate(workflow, overrides, options);
  assert.equal(
    result.ok,
    true,
    result.violations
      .map((violation) => `${violation.code}: ${violation.message}`)
      .join(" | "),
  );
}

describe("K-01 zero-gate delivery lock", () => {
  it("rejects a commit nobody gates", () => {
    const workflow = graph(
      [humanGate("start"), commit("commit")],
      [sequence("start", "commit")],
      "start",
    );
    expectCode(workflow, "K01_UNGATED_DELIVERY");
  });

  it("rejects a delivery only one branch gates", () => {
    const workflow = graph(
      [humanGate("start"), gates("gate"), commit("commit")],
      [
        sequence("start", "gate"),
        sequence("start", "commit"),
        sequence("gate", "commit"),
      ],
      "start",
    );
    expectCode(workflow, "K01_UNGATED_DELIVERY");
  });

  it("accepts a commit dominated by a project gate with no writer between", () => {
    const workflow = graph(
      [humanGate("start"), gates("gate"), commit("commit")],
      [sequence("start", "gate"), sequence("gate", "commit")],
      "start",
    );
    expectOk(workflow);
  });

  it("rejects a fix after the gate but before the commit", () => {
    const workflow = graph(
      [humanGate("start"), gates("gate"), agent("fix"), commit("commit")],
      [
        sequence("start", "gate"),
        sequence("gate", "fix"),
        sequence("fix", "commit"),
      ],
      "start",
    );
    expectCode(workflow, "K01_MUTATION_AFTER_GATE");
  });

  it("accepts a fix before the gate: the gate sees the final tree", () => {
    const workflow = graph(
      [humanGate("start"), agent("fix"), gates("gate"), commit("commit")],
      [
        sequence("start", "fix"),
        sequence("fix", "gate"),
        sequence("gate", "commit"),
      ],
      "start",
    );
    expectOk(workflow);
  });

  it("requires the gate inside a loop, not only before it", () => {
    const workflow = graph(
      [humanGate("start"), gates("gate"), commit("commit")],
      [sequence("start", "gate"), sequence("gate", "commit")],
      "start",
    );
    // Rewire: commit is reached on loop re-entry from a router, so the gate
    // before the loop no longer dominates the second iteration's commit.
    const looped = graph(
      [
        humanGate("start"),
        gates("gate"),
        commit("commit"),
        router("again", [{ when: { kind: "node_passed", nodeId: "commit" }, to: "commit" }], "commit", {
          maxVisits: 2,
        }),
      ],
      [
        sequence("start", "gate"),
        sequence("gate", "commit"),
        sequence("commit", "again"),
        loopBack("again", "commit"),
      ],
      "start",
    );
    expectOk(workflow);
    expectCode(looped, "K01_UNGATED_DELIVERY");
  });
});

describe("K-03 merge fan-out needs the same gate", () => {
  it("rejects merge_worktrees without a dominating project gate", () => {
    const workflow = graph(
      [humanGate("start"), fanout("arena", { joinPolicy: "merge_worktrees" })],
      [sequence("start", "arena")],
      "start",
    );
    expectCode(workflow, "K01_UNGATED_DELIVERY");
  });

  it("accepts merge_worktrees directly after a gate", () => {
    const workflow = graph(
      [
        humanGate("start"),
        gates("gate"),
        fanout("arena", { joinPolicy: "merge_worktrees" }),
      ],
      [sequence("start", "gate"), sequence("gate", "arena")],
      "start",
    );
    expectOk(workflow);
  });

  it("rejects a writer between the gate and the merge", () => {
    const workflow = graph(
      [
        humanGate("start"),
        gates("gate"),
        readonlyAgent("judge"),
        fanout("arena", { joinPolicy: "merge_worktrees" }),
      ],
      [
        sequence("start", "gate"),
        sequence("gate", "judge"),
        sequence("judge", "arena"),
      ],
      "start",
    );
    // Read-only judge is not a writer, so this one is allowed.
    expectOk(workflow);

    const withWriter = graph(
      [
        humanGate("start"),
        gates("gate"),
        agent("fix"),
        fanout("arena", { joinPolicy: "merge_worktrees" }),
      ],
      [
        sequence("start", "gate"),
        sequence("gate", "fix"),
        sequence("fix", "arena"),
      ],
      "start",
    );
    expectCode(withWriter, "K01_MUTATION_AFTER_GATE");
  });
});

describe("K-04 git and read-only workspace guards", () => {
  it("rejects worktree and read-only tree modes outside a git repository", () => {
    expectCode(
      graph([agent("wt", { workspaceMode: "worktree" })], [], "wt"),
      "GIT_REQUIRED_WORKSPACE",
      {},
      { isGitRepo: false },
    );
    expectCode(
      graph([readonlyAgent("ro")], [], "ro"),
      "GIT_REQUIRED_WORKSPACE",
      {},
      { isGitRepo: false },
    );
    expectOk(
      graph([readonlyAgent("ro")], [], "ro"),
      {},
      { isGitRepo: true },
    );
  });

  it("rejects commits, checkpoints, merges, and archive on a read-only tree", () => {
    expectCode(
      graph([commit("commit", { workspaceMode: "repo_tree_readonly" })], [], "commit"),
      "WRITE_OP_ON_READONLY_TREE",
    );
    expectCode(
      graph(
        [
          hostExec(
            "checkpoint",
            { kind: "git_checkpoint" },
            { workspaceMode: "repo_tree_readonly" },
          ),
        ],
        [],
        "checkpoint",
      ),
      "WRITE_OP_ON_READONLY_TREE",
    );
    expectCode(
      graph(
        [
          hostExec(
            "merge",
            {
              kind: "merge_selected_worktree",
              selectionFrom: { nodeId: "merge", path: "winner" },
            },
            { workspaceMode: "repo_tree_readonly" },
          ),
        ],
        [],
        "merge",
      ),
      "WRITE_OP_ON_READONLY_TREE",
    );
    expectCode(
      graph(
        [
          hostExec(
            "archive",
            { kind: "openspec_op", op: "archive", changeIdFrom: "run.changeId" },
            { workspaceMode: "repo_tree_readonly" },
          ),
        ],
        [],
        "archive",
      ),
      "WRITE_OP_ON_READONLY_TREE",
    );
  });

  it("allows a read-only gate and a read-only openspec validate", () => {
    expectOk(
      graph(
        [
          gates("gate", "fast", { workspaceMode: "repo_tree_readonly" }),
          hostExec(
            "validate",
            { kind: "openspec_op", op: "validate", changeIdFrom: "run.changeId" },
            { workspaceMode: "repo_tree_readonly" },
          ),
        ],
        [sequence("gate", "validate")],
        "gate",
      ),
    );
  });
});

describe("P0-4 / K-09 concurrency and scope walls", () => {
  it("rejects concurrent shared_checkout nodes", () => {
    const workflow = graph(
      [humanGate("start"), gates("a"), gates("b", "milestone")],
      [sequence("start", "a"), sequence("start", "b")],
      "start",
    );
    expectCode(workflow, "CONCURRENT_SHARED_CHECKOUT");
  });

  it("allows shared_checkout nodes with a happens-before edge", () => {
    const workflow = graph(
      [gates("a"), gates("b", "milestone")],
      [sequence("a", "b")],
      "a",
    );
    expectOk(workflow);
  });

  it("rejects concurrent scoped_inplace scopes that overlap", () => {
    const workflow = graph(
      [
        humanGate("start"),
        agent("a", { allowedScope: ["src/**"] }),
        agent("b", { allowedScope: ["src/feature/a.ts"] }),
      ],
      [sequence("start", "a"), sequence("start", "b")],
      "start",
    );
    expectCode(workflow, "SCOPED_INPLACE_SCOPE_OVERLAP");
  });

  it("allows overlapping scopes when the nodes are serialized", () => {
    const workflow = graph(
      [
        agent("a", { allowedScope: ["src/**"] }),
        agent("b", { allowedScope: ["src/feature/a.ts"] }),
      ],
      [sequence("a", "b")],
      "a",
    );
    expectOk(workflow);
  });

  it("rejects an empty scope on a scoped_inplace agent", () => {
    const node = agent("a");
    delete node.allowedScope;
    expectCode(graph([node], [], "a"), "SCOPED_INPLACE_EMPTY_SCOPE");
  });

  it("rejects a dynamic item scope with scoped_inplace", () => {
    const workflow = graph(
      [
        fanout("arena", {
          workspaceMode: "scoped_inplace",
          childScopeBinding: { kind: "from_item_field", field: "item.scope" },
        }),
      ],
      [],
      "arena",
    );
    expectCode(workflow, "DYNAMIC_SCOPE_REQUIRES_WORKTREE");
  });

  it("accepts a dynamic item scope behind worktrees", () => {
    const workflow = graph(
      [
        fanout("arena", {
          worktreeSeedMode: "working_tree_snapshot",
          childScopeBinding: { kind: "from_item_field", field: "item.scope" },
        }),
      ],
      [],
      "arena",
    );
    expectOk(workflow);
  });

  it("enforces pairwise disjoint fan-out item scopes", () => {
    expectOk(
      graph(
        [
          fanout("arena", {
            workspaceMode: "scoped_inplace",
            childScopeBinding: {
              kind: "static_per_item",
              scopes: [["src/a/**"], ["src/b/**"]],
            },
          }),
        ],
        [],
        "arena",
      ),
    );
    expectCode(
      graph(
        [
          fanout("arena", {
            workspaceMode: "scoped_inplace",
            childScopeBinding: {
              kind: "static_per_item",
              scopes: [["src/**"], ["src/a/**"]],
            },
          }),
        ],
        [],
        "arena",
      ),
      "SCOPED_INPLACE_SCOPE_OVERLAP",
    );
  });

  it("rejects a per-item scope list that does not match the item count", () => {
    expectCode(
      graph(
        [
          fanout("arena", {
            workspaceMode: "scoped_inplace",
            childScopeBinding: {
              kind: "static_per_item",
              scopes: [["src/a/**"]],
            },
          }),
        ],
        [],
        "arena",
      ),
      "FANOUT_SCOPE_COUNT_MISMATCH",
    );
  });

  it("rejects scopes that touch a protected glob", () => {
    const workflow = graph(
      [agent("a", { allowedScope: ["src/**"] })],
      [],
      "a",
    );
    expectCode(workflow, "PROTECTED_GLOB_OVERLAP", {
      protectedGlobs: ["src/secrets/**"],
    });
  });

  it("rejects scopes that escape the repository root", () => {
    expectCode(
      graph([agent("a", { allowedScope: ["../outside/**"] })], [], "a"),
      "UNSAFE_SCOPE_PATTERN",
    );
  });
});

describe("K-05 orchestration skills never mount in a leaf", () => {
  it("rejects every Class-B skill on an agent, including prefixed names", () => {
    for (const skill of [
      "interrogate",
      "arena",
      "swarm",
      "poteto-mode",
      "poteto_mode",
      "plugin:figure-it-out",
    ]) {
      expectCode(
        graph([agent("leaf", { skills: [skill] })], [], "leaf"),
        "CLASS_B_SKILL_IN_LEAF",
      );
    }
  });

  it("rejects a Class-B skill on a fan-out child template", () => {
    const workflow = graph(
      [
        fanout("arena", {
          child: {
            kind: "agent",
            label: "child",
            profile: "coder_fast",
            skills: ["plugin/swarm"],
            inputs: [],
            instructions: "child",
          },
        }),
      ],
      [],
      "arena",
    );
    expectCode(workflow, "CLASS_B_SKILL_IN_LEAF");
  });

  it("accepts ordinary leaf skills", () => {
    expectOk(
      graph(
        [agent("leaf", { skills: ["tdd", "code-review", "research"] })],
        [],
        "leaf",
      ),
    );
  });
});

describe("K-06 real-human gates cannot be downgraded", () => {
  it("rejects auto_if and chat_or_ui for a policy-locked gate kind", () => {
    for (const gatePolicy of ["auto_if", "chat_or_ui"] as const) {
      expectCode(
        graph(
          [
            humanGate("waiver", {
              gateKind: "p0_waiver",
              policy: gatePolicy,
            }),
          ],
          [],
          "waiver",
        ),
        "UI_ONLY_GATE_DOWNGRADED",
      );
    }
  });

  it("accepts ui_only for every locked gate kind", () => {
    for (const gateKind of [
      "approve_graph",
      "delivery_signoff",
      "p0_waiver",
    ] as const) {
      expectOk(
        graph(
          [humanGate("gate", { gateKind, policy: "ui_only" })],
          [],
          "gate",
        ),
      );
    }
  });
});

describe("bounded loops and acyclicity", () => {
  it("rejects a router above the policy loop cap", () => {
    const workflow = graph(
      [
        router(
          "loop",
          [{ when: { kind: "node_passed", nodeId: "b" }, to: "b" }],
          "b",
          { maxVisits: 10 },
        ),
        humanGate("b"),
      ],
      [sequence("loop", "b"), loopBack("loop", "b")],
      "loop",
    );
    expectCode(workflow, "LOOP_VISIT_CAP");
  });

  it("rejects a loop_back edge from a non-router", () => {
    const workflow = graph(
      [agent("a", { workspaceMode: "worktree" }), humanGate("b")],
      [sequence("a", "b"), loopBack("a", "b")],
      "a",
    );
    expectCode(workflow, "LOOP_BACK_WITHOUT_ROUTER");
  });

  it("rejects a sequence cycle even when loop_back edges are removed", () => {
    const workflow = graph(
      [humanGate("a"), humanGate("b")],
      [sequence("a", "b"), sequence("b", "a")],
      "a",
    );
    expectCode(workflow, "DAG_CYCLE");
  });
});

describe("dangling references", () => {
  it("rejects missing node_output, excludeVendorOf, probes, cleanup, selection, and snapshots", () => {
    const cases: WorkflowGraph[] = [
      graph(
        [
          agent("a", {
            inputs: [
              { as: "x", source: { kind: "node_output", nodeId: "missing" } },
            ],
          }),
        ],
        [],
        "a",
      ),
      graph(
        [
          agent("a", {
            heterogeneity: {
              mode: "prefer",
              respectQuotaPool: true,
              onExhausted: "fail_run",
              excludeVendorOf: ["missing"],
            },
          }),
        ],
        [],
        "a",
      ),
      graph(
        [
          hostExec(
            "probe",
            {
              kind: "read_only_probes",
              probesFrom: { nodeId: "missing", path: "probes" },
            },
            { workspaceMode: "repo_tree_readonly" },
          ),
        ],
        [],
        "probe",
      ),
      graph(
        [
          hostExec("cleanup", {
            kind: "cleanup_worktrees",
            fromNodeId: "missing",
          }),
        ],
        [],
        "cleanup",
      ),
      graph(
        [
          hostExec("merge", {
            kind: "merge_selected_worktree",
            selectionFrom: { nodeId: "missing", path: "winner" },
          }),
        ],
        [],
        "merge",
      ),
      graph(
        [
          agent("a", {
            inputs: [
              {
                as: "diff",
                source: {
                  kind: "git_diff",
                  base: { kind: "node_visit_snapshot", nodeId: "missing" },
                  mode: "inline",
                },
              },
            ],
          }),
        ],
        [],
        "a",
      ),
    ];

    for (const workflow of cases) {
      expectCode(workflow, "DANGLING_NODE_REFERENCE");
    }
  });

  it("rejects a dangling edge endpoint and router target", () => {
    expectCode(
      graph([humanGate("a")], [sequence("a", "missing")], "a"),
      "DANGLING_EDGE",
    );
    expectCode(
      graph(
        [
          router(
            "r",
            [{ when: { kind: "node_passed", nodeId: "a" }, to: "a" }],
            "missing",
          ),
          humanGate("a"),
        ],
        [sequence("r", "a")],
        "r",
      ),
      "DANGLING_NODE_REFERENCE",
    );
  });

  it("rejects a router target that has no outgoing edge", () => {
    expectCode(
      graph(
        [
          router(
            "r",
            [{ when: { kind: "node_passed", nodeId: "a" }, to: "a" }],
            "a",
          ),
          humanGate("a"),
        ],
        [],
        "r",
      ),
      "ROUTER_ROUTE_WITHOUT_EDGE",
    );
  });

  it("rejects a condition that names a missing node", () => {
    expectCode(
      graph(
        [
          router(
            "r",
            [{ when: { kind: "node_passed", nodeId: "ghost" }, to: "a" }],
            "a",
          ),
          humanGate("a"),
        ],
        [sequence("r", "a")],
        "r",
      ),
      "DANGLING_NODE_REFERENCE",
    );
  });
});

describe("hard caps", () => {
  it("rejects a fan-out wider than the policy cap", () => {
    expectCode(
      graph([fanout("arena", { maxConcurrency: 8 })], [], "arena"),
      "FANOUT_WIDTH_CAP",
      { maxFanoutWidth: 4 },
    );
  });

  it("rejects a graph with more nodes than the policy cap", () => {
    expectCode(
      graph(
        [humanGate("a"), humanGate("b"), humanGate("c")],
        [sequence("a", "b"), sequence("b", "c")],
        "a",
      ),
      "TOTAL_NODE_CAP",
      { maxTotalNodes: 2 },
    );
  });

  it("requires configured gate commands when obligations are enforced", () => {
    const workflow = graph(
      [humanGate("start"), gates("gate"), commit("commit")],
      [sequence("start", "gate"), sequence("gate", "commit")],
      "start",
    );
    expectCode(
      workflow,
      "GATE_TIER_UNCONFIGURED",
      {},
      { requireConfiguredObligations: true },
    );
    expectOk(
      workflow,
      { gates: { fast: ["npm test"] } },
      { requireConfiguredObligations: true },
    );
  });
});

describe("mergePoliciesMonotonic", () => {
  const project = (input: Record<string, unknown>) =>
    ProjectPolicySchema.parse(input);

  it("tightens caps by default", () => {
    const effective = mergePoliciesMonotonic(
      DEFAULT_GLOBAL_POLICY,
      project({ maxTotalNodes: 10, maxLoopVisits: 2 }),
    );
    assert.equal(effective.maxTotalNodes, 10);
    assert.equal(effective.maxLoopVisits, 2);
    assert.equal(effective.relaxationWarnings.length, 0);
    assert.equal(EffectivePolicySchema.safeParse(effective).success, true);
  });

  it("blocks loosening without the explicit unlock and records it", () => {
    const effective = mergePoliciesMonotonic(
      DEFAULT_GLOBAL_POLICY,
      project({ maxTotalNodes: 200, maxFanoutWidth: 20 }),
    );
    assert.equal(effective.maxTotalNodes, DEFAULT_GLOBAL_POLICY.maxTotalNodes);
    assert.equal(effective.maxFanoutWidth, DEFAULT_GLOBAL_POLICY.maxFanoutWidth);
    assert.equal(effective.relaxationWarnings.length, 2);
    assert.equal(effective.relaxationWarnings.every((w) => !w.applied), true);
  });

  it("allows loosening only with allowRelaxation and flags it", () => {
    const effective = mergePoliciesMonotonic(
      DEFAULT_GLOBAL_POLICY,
      project({
        allowRelaxation: true,
        maxTotalNodes: 200,
        protectedGlobs: ["src/secrets/**"],
      }),
    );
    assert.equal(effective.maxTotalNodes, 200);
    assert.equal(effective.relaxationWarnings.length >= 1, true);
    assert.ok(effective.relaxationWarnings.some((w) => w.applied));
  });

  it("unions protected globs and ui_only gate kinds by default", () => {
    const effective = mergePoliciesMonotonic(
      DEFAULT_GLOBAL_POLICY,
      project({
        protectedGlobs: ["src/secrets/**"],
        uiOnlyGateKinds: ["approval"],
      }),
    );
    assert.ok(effective.protectedGlobs.includes("src/secrets/**"));
    assert.ok(effective.protectedGlobs.includes("package-lock.json"));
    assert.ok(effective.uiOnlyGateKinds.includes("approval"));
    assert.ok(effective.uiOnlyGateKinds.includes("p0_waiver"));
  });

  it("unions gate commands so a project cannot weaken a global gate", () => {
    const global = policy({ gates: { fast: ["npm test"] } });
    const effective = mergePoliciesMonotonic(
      global,
      project({ gates: { fast: ["npm run lint"] } }),
    );
    assert.deepEqual(effective.gates.fast, ["npm test", "npm run lint"]);
  });

  it("lets an explicit unlock replace gate commands and drop ui_only kinds", () => {
    const global = policy({ gates: { fast: ["npm test"] } });
    const effective = mergePoliciesMonotonic(
      global,
      project({
        allowRelaxation: true,
        gates: { fast: ["npm run lint"] },
        uiOnlyGateKinds: ["approval"],
      }),
    );
    assert.deepEqual(effective.gates.fast, ["npm run lint"]);
    assert.deepEqual(effective.uiOnlyGateKinds, ["approval"]);
    assert.ok(effective.relaxationWarnings.some((w) => w.field === "gates"));
    assert.ok(
      effective.relaxationWarnings.some((w) => w.field === "uiOnlyGateKinds"),
    );
  });

  it("returns a clean effective policy when no project overlay exists", () => {
    const effective = mergePoliciesMonotonic(DEFAULT_GLOBAL_POLICY, null);
    assert.equal(effective.relaxationWarnings.length, 0);
    assert.deepEqual(effective.protectedGlobs, DEFAULT_GLOBAL_POLICY.protectedGlobs);
  });
});

describe("pre-proved skeleton graphs", () => {
  it("passes tdd-fix and arena-interrogate under the default policy", () => {
    for (const preset of ["tdd-bugfix", "arena-interrogate"] as const) {
      const raw = readFileSync(new URL(`../presets/${preset}.json`, import.meta.url), "utf8");
      const compiled = compileWorkflowSpec(WorkflowSpecSchema.parse(JSON.parse(raw)));
      const result = validateGraphAgainstPolicy(compiled, DEFAULT_GLOBAL_POLICY);
      assert.equal(
        result.ok,
        true,
        `${preset}: ${result.violations.map((violation) => violation.code).join(", ")}`,
      );
    }
  });
});
