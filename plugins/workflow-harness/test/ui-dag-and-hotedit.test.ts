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
  graphToSpec,
  patchNode,
  policySnapshot,
  sameGraph,
  setFanoutEntries,
} from "../components/graph/graph-draft.ts";
import { compileWorkflowSpec, WorkflowSpecSchema } from "../lib/compile-spec.ts";
import { SKELETON_SPEC_DATA } from "../lib/skeleton-data.ts";
import { mergePoliciesMonotonic, validateGraphAgainstPolicy } from "../lib/policy.ts";
import {
  agent,
  commit,
  gates,
  graph,
  humanGate,
  policy,
  readonlyAgent,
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

  it("compiles the same graph from the same skeleton payload twice", () => {
    const first = compileWorkflowSpec(WorkflowSpecSchema.parse(SKELETON_SPEC_DATA.tdd_fix));
    const second = compileWorkflowSpec(WorkflowSpecSchema.parse(SKELETON_SPEC_DATA.tdd_fix));
    assert.equal(sameGraph(first, second), true);
  });
});
