import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  canDisableNode,
  computeDagLayers,
  disableBlockers,
  loopJumpsOf,
  summarizeExecutions,
} from "../components/graph/dag-layers.ts";
import {
  applySkips,
  bypassNode,
  createQuickInsertNode,
  graphToSpec,
  insertNodeOnEdge,
  patchNode,
  policySnapshot,
  sameGraph,
  setFanoutEntries,
  type QuickInsertKind,
} from "../components/graph/graph-draft.ts";
import { compileWorkflowSpec, WorkflowSpecSchema } from "../lib/compile-spec.ts";
import { WorkflowNodeSpecSchema, type WorkflowGraph } from "../lib/graph-ir.ts";
import { mergePoliciesMonotonic, validateGraphAgainstPolicy } from "../lib/policy.ts";
import {
  agent,
  commit,
  gates,
  graph,
  humanGate,
  policy,
  readonlyAgent,
  router,
  sequence,
  violationCodes,
} from "./support/fixtures.ts";

/**
 * The canvas and the pre-approval editor are pure functions over the graph IR,
 * so they are tested as such: layering, loop extraction, skip eligibility, and
 * the live policy verdict a hot edit produces.
 */

function shipped(name: string) {
  const raw = readFileSync(new URL(`../presets/${name}.json`, import.meta.url), "utf8");
  return compileWorkflowSpec(WorkflowSpecSchema.parse(JSON.parse(raw)));
}

const tdd = shipped("tdd-bugfix");
const arena = shipped("arena-interrogate");

describe("topological layering", () => {
  it("lays out the shipped tdd-bugfix preset without overlaps or loss", () => {
    const layout = computeDagLayers(tdd);
    assert.equal(layout.cyclic.length, 0);
    const placed = layout.layers.flatMap((layer) => layer.nodeIds);
    assert.equal(placed.length, tdd.nodes.length);
    assert.deepEqual([...placed].sort(), [...tdd.nodes.map((node) => node.id)].sort());
    assert.ok(layout.layers.length >= 3);
    for (const layer of layout.layers) {
      assert.equal(new Set(layer.nodeIds).size, layer.nodeIds.length);
    }
    // The loop router always sits after the body it re-enters.
    const depth = layout.depth;
    assert.ok((depth.get("fix_loop") ?? 0) > (depth.get("repro_and_fix") ?? 0));
  });

  it("lays out the shipped arena preset with the fan-out on the first row", () => {
    const layout = computeDagLayers(arena);
    assert.equal(layout.cyclic.length, 0);
    assert.deepEqual(layout.layers[0]?.nodeIds, [arena.entryNodeId]);
    assert.equal(layout.layers.flatMap((layer) => layer.nodeIds).length, arena.nodes.length);
  });

  it("puts every arm of a diamond on one middle row", () => {
    const diamond = graph(
      [readonlyAgent("root"), readonlyAgent("left"), readonlyAgent("right"), readonlyAgent("join")],
      [
        sequence("root", "left"),
        sequence("root", "right"),
        sequence("left", "join"),
        sequence("right", "join"),
      ],
      "root",
    );
    const layout = computeDagLayers(diamond);
    assert.deepEqual(
      layout.layers.map((layer) => layer.nodeIds),
      [["root"], ["left", "right"], ["join"]],
    );
  });

  it("warns about a forward cycle instead of dropping nodes", () => {
    const cyclic = graph(
      [readonlyAgent("a"), readonlyAgent("b")],
      [sequence("a", "b"), sequence("b", "a")],
      "a",
    );
    const layout = computeDagLayers(cyclic);
    assert.deepEqual([...layout.cyclic].sort(), ["a", "b"]);
    assert.equal(layout.layers.flatMap((layer) => layer.nodeIds).length, 2);
  });
});

describe("loop_back jumps", () => {
  it("extracts one jump per loop edge with its router's visit cap", () => {
    const jumps = loopJumpsOf(tdd);
    assert.equal(jumps.length, 1);
    assert.equal(jumps[0]?.from, "fix_loop");
    assert.equal(jumps[0]?.maxVisits, 3);
    assert.ok(jumps[0]?.to);
  });

  it("keeps loop edges out of the layer walk", () => {
    const layout = computeDagLayers(tdd);
    const jump = layout.loopJumps[0];
    assert.ok(jump);
    assert.ok((layout.depth.get(jump.from) ?? 0) > (layout.depth.get(jump.to) ?? 0));
  });
});

describe("skip eligibility", () => {
  const base = policy();

  it("refuses the entry node, a router, and a real-human gate", () => {
    assert.equal(canDisableNode(tdd, tdd.entryNodeId, base).allowed, false);
    assert.match(canDisableNode(tdd, "fix_loop", base).reason ?? "", /路由器/);
    const gatesGraph = graph(
      [readonlyAgent("root"), humanGate("approve"), readonlyAgent("done")],
      [sequence("root", "approve"), sequence("approve", "done")],
      "root",
    );
    const decision = canDisableNode(gatesGraph, "approve", {
      ...base,
      uiOnlyGateKinds: ["approval"],
    });
    assert.equal(decision.allowed, false);
    assert.match(decision.reason ?? "", /ui_only/);
  });

  it("refuses a node another node reads through node_output", () => {
    const dependent = graph(
      [
        readonlyAgent("root"),
        readonlyAgent("producer"),
        agent("consumer", {
          inputs: [{ as: "prev", source: { kind: "node_output", nodeId: "producer" } }],
        }),
      ],
      [sequence("root", "producer"), sequence("producer", "consumer")],
      "root",
    );
    const decision = canDisableNode(dependent, "producer", base);
    assert.equal(decision.allowed, false);
    assert.match(decision.reason ?? "", /consumer/);
  });

  it("refuses the sole 0-Gate dominator of a delivery", () => {
    const delivery = graph(
      [readonlyAgent("root"), gates("fast_gate"), commit("land")],
      [sequence("root", "fast_gate"), sequence("fast_gate", "land")],
      "root",
    );
    const decision = canDisableNode(delivery, "fast_gate", base);
    assert.equal(decision.allowed, false);
    assert.match(decision.reason ?? "", /0-Gate/);
    assert.equal(canDisableNode(delivery, "land", base).allowed, false);
  });

  it("allows an optional independent node and exposes the blockers map", () => {
    const diamond = graph(
      [readonlyAgent("root"), readonlyAgent("left"), readonlyAgent("right"), readonlyAgent("join")],
      [
        sequence("root", "left"),
        sequence("root", "right"),
        sequence("left", "join"),
        sequence("right", "join"),
      ],
      "root",
    );
    assert.equal(canDisableNode(diamond, "right", base).allowed, true);
    const blocked = disableBlockers(diamond, base);
    assert.deepEqual([...blocked.keys()], ["root"]);
  });
});

describe("hot editing under live policy", () => {
  it("keeps the shipped arena graph valid after a profile and skill edit", () => {
    const fanoutNode = arena.nodes.find((node) => node.kind === "fanout");
    assert.ok(fanoutNode);
    const patched = patchNode(arena, fanoutNode.id, {
      profile: "reviewer_strong",
      skills: ["tdd", "research"],
      heterogeneityMode: "require",
    });
    assert.ok(patched.ok);
    const result = validateGraphAgainstPolicy(patched.graph, policy());
    assert.equal(result.ok, true, result.violations.map((entry) => entry.message).join("; "));
    const child = patched.graph.nodes.find((node) => node.id === fanoutNode.id);
    assert.ok(child?.kind === "fanout");
    assert.equal(child.child.profile, "reviewer_strong");
    assert.equal(child.child.heterogeneity?.mode, "require");
  });

  it("surfaces the exact policy violation an orchestrator skill produces", () => {
    const patched = patchNode(arena, "arena_seats", { skills: ["arena"] });
    assert.ok(patched.ok);
    const result = validateGraphAgainstPolicy(patched.graph, policy());
    assert.equal(result.ok, false);
    assert.ok(violationCodes(result).includes("CLASS_B_SKILL_IN_LEAF"));
  });

  it("rejects a parameter a gate cannot carry", () => {
    const patched = patchNode(tdd, "signoff", { maxVisits: 3 });
    assert.equal(patched.ok, false);
  });

  it("adds and removes fan-out seats and revalidates", () => {
    const arenaFanout = arena.nodes.find((node) => node.kind === "fanout");
    assert.ok(arenaFanout?.kind === "fanout" && arenaFanout.items.kind === "static");
    const entries = arenaFanout.items.entries;
    const added = setFanoutEntries(arena, arenaFanout.id, [
      ...entries,
      { seat: "fourth", angle: "smallest diff" },
    ]);
    assert.ok(added.ok);
    assert.equal(validateGraphAgainstPolicy(added.graph, policy()).ok, true);
    const emptied = setFanoutEntries(arena, arenaFanout.id, []);
    assert.equal(emptied.ok, false);
  });

  it("skips an optional node by rewiring its neighbours", () => {
    const diamond = graph(
      [readonlyAgent("root"), readonlyAgent("left"), readonlyAgent("right"), readonlyAgent("join")],
      [
        sequence("root", "left"),
        sequence("root", "right"),
        sequence("left", "join"),
        sequence("right", "join"),
      ],
      "root",
    );
    const skipped = bypassNode(diamond, "right");
    assert.ok(skipped.ok);
    assert.equal(skipped.graph.nodes.length, 3);
    const edges = skipped.graph.edges.map((edge) => `${edge.from}->${edge.to}`).sort();
    assert.deepEqual(edges, ["left->join", "root->join", "root->left"]);
    assert.equal(validateGraphAgainstPolicy(skipped.graph, policy()).ok, true);
  });

  it("refuses to skip part of a loop and stops the chain there", () => {
    const body = bypassNode(tdd, "repro_and_fix");
    assert.equal(body.ok, false);
    const chain = applySkips(tdd, ["repro_and_fix", "signoff"]);
    assert.equal(chain.ok, false);
  });

  it("wraps a draft graph as a saveable spec without changing its shape", () => {
    const roundTrip = compileWorkflowSpec(WorkflowSpecSchema.parse(graphToSpec(arena)));
    assert.equal(sameGraph(roundTrip, arena), true);
    assert.equal(graphToSpec(arena, "Arena draft").title, "Arena draft");
    assert.equal(graphToSpec(arena, "Arena draft").graph.id, arena.id);
    const noted = graphToSpec(arena, "Arena draft", "双方案并行对比");
    assert.equal(noted.description, "双方案并行对比");
    assert.equal(noted.graph.description, "双方案并行对比");
    assert.equal(graphToSpec(arena, "Arena draft", "   ").description, undefined);
  });

  it("edits and clears the universal description note on any node kind", () => {
    const withAgentNote = patchNode(tdd, "repro_and_fix", { description: "先复现再最小修复" });
    assert.equal(withAgentNote.ok, true);
    if (!withAgentNote.ok) return;
    assert.equal(withAgentNote.graph.nodes.find((n) => n.id === "repro_and_fix")?.description, "先复现再最小修复");
    const withHostNote = patchNode(withAgentNote.graph, "final_gates", { description: "提交前终检" });
    assert.equal(withHostNote.ok, true);
    if (!withHostNote.ok) return;
    assert.equal(withHostNote.graph.nodes.find((n) => n.id === "final_gates")?.description, "提交前终检");
    const cleared = patchNode(withHostNote.graph, "final_gates", { description: "  " });
    assert.equal(cleared.ok, true);
    if (cleared.ok) assert.equal(cleared.graph.nodes.find((n) => n.id === "final_gates")?.description, undefined);
  });
});

describe("midpoint insert on one edge", () => {
  const ids = (workflow: WorkflowGraph): ReadonlySet<string> =>
    new Set(workflow.nodes.map((node) => node.id));
  const chain = (): WorkflowGraph =>
    graph(
      [readonlyAgent("root"), readonlyAgent("join")],
      [sequence("root", "join")],
      "root",
    );

  it("splices one node into the forward edge and keeps the policy proof green", () => {
    const base = chain();
    const node = createQuickInsertNode("agent", ids(base), "reviewer_strong");
    assert.equal(node.id, "step_1");
    const result = insertNodeOnEdge(base, { from: "root", to: "join" }, node);
    assert.ok(result.ok, result.ok ? "" : result.error);
    assert.deepEqual(result.graph.nodes.map((entry) => entry.id), ["root", "join", "step_1"]);
    assert.deepEqual(
      result.graph.edges.map((edge) => `${edge.from}->${edge.to}`).sort(),
      ["root->step_1", "step_1->join"],
    );
    const verdict = validateGraphAgainstPolicy(result.graph, policy());
    assert.equal(verdict.ok, true, verdict.violations.map((entry) => entry.message).join("; "));
  });

  it("keeps the incoming half's label and refuses a duplicate or missing endpoint", () => {
    const base = graph(
      [readonlyAgent("root"), readonlyAgent("join")],
      [{ from: "root", to: "join", kind: "sequence", label: "已评审" }],
      "root",
    );
    const node = createQuickInsertNode("host_exec", ids(base), "coder_fast");
    const spliced = insertNodeOnEdge(base, { from: "root", to: "join" }, node);
    assert.ok(spliced.ok);
    assert.equal(spliced.graph.edges.find((edge) => edge.from === "root")?.label, "已评审");
    assert.equal(insertNodeOnEdge(base, { from: "root", to: "join" }, base.nodes[0]!).ok, false);
    assert.equal(insertNodeOnEdge(base, { from: "root", to: "ghost" }, node).ok, false);
    assert.equal(insertNodeOnEdge(base, { from: "ghost", to: "join" }, node).ok, false);
  });

  it("rewires a router's forward route and default onto the inserted node", () => {
    const base = graph(
      [
        readonlyAgent("root"),
        router("branch", [{ when: { kind: "node_passed", nodeId: "root" }, to: "body" }], "body"),
        readonlyAgent("body"),
        readonlyAgent("done"),
      ],
      [sequence("root", "branch"), sequence("branch", "body"), sequence("body", "done")],
      "root",
    );
    const result = insertNodeOnEdge(
      base,
      { from: "branch", to: "body" },
      createQuickInsertNode("human_gate", ids(base), "coder_fast"),
    );
    assert.ok(result.ok, result.ok ? "" : result.error);
    const branch = result.graph.nodes.find((entry) => entry.kind === "router");
    assert.ok(branch?.kind === "router");
    assert.equal(branch.routes[0]?.to, "gate_1");
    assert.equal(branch.defaultTo, "gate_1");
    assert.deepEqual(
      result.graph.edges.map((edge) => `${edge.from}->${edge.to}`).sort(),
      ["body->done", "branch->gate_1", "gate_1->body", "root->branch"],
    );
    assert.equal(validateGraphAgainstPolicy(result.graph, policy()).ok, true);
  });

  it("mints one unique, schema-valid, policy-safe default per primitive", () => {
    const kinds: readonly QuickInsertKind[] = ["agent", "fanout", "host_exec", "human_gate"];
    const taken = new Set<string>(["step_1", "fanout_1", "gates_1", "gate_1"]);
    const inserted = kinds.map((kind) => {
      const node = createQuickInsertNode(kind, taken, "reviewer_strong");
      assert.equal(WorkflowNodeSpecSchema.safeParse(node).success, true);
      assert.equal(taken.has(node.id), false, `${kind} reused ${node.id}`);
      taken.add(node.id);
      return node;
    });
    assert.deepEqual(inserted.map((node) => node.id), ["step_2", "fanout_2", "gates_2", "gate_2"]);
    let current = chain();
    for (const node of inserted) {
      const result = insertNodeOnEdge(current, { from: "root", to: "join" }, node);
      assert.ok(result.ok, result.ok ? "" : result.error);
      current = result.graph;
    }
    const verdict = validateGraphAgainstPolicy(current, policy());
    assert.equal(verdict.ok, true, verdict.violations.map((entry) => entry.message).join("; "));
  });

  it("falls back to a valid profile id when the picker's default is unusable", () => {
    const node = createQuickInsertNode("agent", new Set<string>(), "Not A Profile");
    assert.ok(node.kind === "agent");
    assert.equal(node.profile, "coder_standard");
    assert.equal(WorkflowNodeSpecSchema.safeParse(node).success, true);
  });
});

describe("runtime summaries and policy snapshots", () => {
  it("reports the latest visit, its status, and every attempt", () => {
    const summary = summarizeExecutions([
      { nodeId: "fix", status: "failed", visitIndex: 0, attempt: 0, threadId: "thr_a" },
      { nodeId: "fix", status: "passed", visitIndex: 0, attempt: 1, threadId: "thr_b" },
      { nodeId: "fix", status: "running", visitIndex: 1, attempt: 0, threadId: "thr_c" },
      { nodeId: "gate", status: "awaiting_human", visitIndex: 0, attempt: 0, threadId: null },
    ]);
    assert.deepEqual(summary.get("fix"), {
      status: "running",
      visits: 2,
      attempts: 3,
      threadId: "thr_c",
    });
    assert.equal(summary.get("gate")?.status, "awaiting_human");
    assert.equal(summary.get("missing"), undefined);
  });

  it("freezes an effective policy without its UI-only warnings", () => {
    const effective = mergePoliciesMonotonic(policy({ maxLoopVisits: 2 }), {
      maxLoopVisits: 5,
    });
    assert.ok(effective.relaxationWarnings.length > 0);
    const frozen = policySnapshot(effective);
    assert.equal(frozen.maxLoopVisits, 2);
    assert.deepEqual(Object.keys(frozen).sort(), [
      "gates",
      "maxActiveDurationMin",
      "maxCostUsd",
      "maxFanoutWidth",
      "maxLoopVisits",
      "maxTotalNodes",
      "protectedGlobs",
      "uiOnlyGateKinds",
    ]);
    assert.equal("relaxationWarnings" in frozen, false);
  });

  it("compiles the same graph from the same preset spec twice", () => {
    const raw = JSON.parse(readFileSync(new URL("../presets/tdd-bugfix.json", import.meta.url), "utf8"));
    const first = compileWorkflowSpec(WorkflowSpecSchema.parse(raw));
    const second = compileWorkflowSpec(WorkflowSpecSchema.parse(raw));
    assert.equal(sameGraph(first, second), true);
  });
});
