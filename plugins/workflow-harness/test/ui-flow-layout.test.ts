import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  computeFlowLayout,
  connectedNeighborhood,
  fitBounds,
  type FlowDirection,
  type FlowLayout,
  type FlowNodeBox,
} from "../components/graph/flow-layout.ts";
import { heterogeneityOf, nodeOperationLabel } from "../components/graph/node-visuals.ts";
import { agent, fanout, graph, humanGate, loopBack, readonlyAgent, sequence } from "./support/fixtures.ts";
import { compileWorkflowSpec, WorkflowSpecSchema } from "../lib/compile-spec.ts";
import type { WorkflowGraph, WorkflowNodeSpec } from "../lib/graph-ir.ts";

/**
 * The flow canvas inherits its geometry from one pure function, so the layout is
 * tested as such: determinism, zero card overlap, rank order along every forward
 * edge, loop-back lanes kept apart, and a bounding box that really contains the
 * graph. The node vocabulary is tested too, because a chip that fires on a node
 * with no policy is a UX bug, not a style choice.
 */

function shipped(name: string): WorkflowGraph {
  const raw = readFileSync(new URL(`../presets/${name}.json`, import.meta.url), "utf8");
  return compileWorkflowSpec(WorkflowSpecSchema.parse(JSON.parse(raw)));
}

const PRESETS = ["tdd-bugfix", "arena-interrogate", "openspec-delivery"] as const;
const DIRECTIONS: readonly FlowDirection[] = ["LR", "TB"];

function box(layout: FlowLayout, id: string): FlowNodeBox {
  const found = layout.nodes.find((node) => node.id === id);
  assert.ok(found, `node ${id} was not laid out`);
  return found;
}

/** Fixtures are plain objects; the schema parse in `graph()` is what types them. */
function spec(raw: Record<string, unknown>): WorkflowNodeSpec {
  return raw as unknown as WorkflowNodeSpec;
}

function overlaps(a: FlowNodeBox, b: FlowNodeBox): boolean {
  const eps = 0.01;
  return (
    a.x < b.x + b.width - eps &&
    b.x < a.x + a.width - eps &&
    a.y < b.y + b.height - eps &&
    b.y < a.y + a.height - eps
  );
}

/** A two-way split that rejoins: the shape rank layout is worst at. */
function diamond(): WorkflowGraph {
  return graph(
    [agent("entry"), agent("left"), agent("right"), agent("join")],
    [
      sequence("entry", "left"),
      sequence("entry", "right"),
      sequence("left", "join"),
      sequence("right", "join"),
    ],
    "entry",
  );
}

describe("dagre flow layout", () => {
  for (const name of PRESETS) {
    const workflow = shipped(name);
    for (const direction of DIRECTIONS) {
      it(`lays out ${name} in ${direction} with no overlap and honest ranks`, () => {
        const layout = computeFlowLayout(workflow, { direction });
        assert.equal(layout.nodes.length, workflow.nodes.length);
        assert.deepEqual(
          [...layout.nodes.map((node) => node.id)].sort(),
          [...workflow.nodes.map((node) => node.id)].sort(),
        );

        for (let i = 0; i < layout.nodes.length; i += 1) {
          for (let j = i + 1; j < layout.nodes.length; j += 1) {
            const left = layout.nodes[i];
            const right = layout.nodes[j];
            assert.ok(left && right);
            assert.ok(!overlaps(left, right), `${left.id} overlaps ${right.id} in ${direction}`);
          }
        }

        for (const edge of workflow.edges) {
          if (edge.kind === "loop_back") continue;
          const from = box(layout, edge.from);
          const to = box(layout, edge.to);
          if (direction === "LR") {
            assert.ok(from.x + from.width <= to.x + 0.01, `${edge.from} must rank left of ${edge.to}`);
          } else {
            assert.ok(from.y + from.height <= to.y + 0.01, `${edge.from} must rank above ${edge.to}`);
          }
        }

        for (const node of layout.nodes) {
          assert.ok(node.x >= layout.bounds.minX - 0.01);
          assert.ok(node.y >= layout.bounds.minY - 0.01);
          assert.ok(node.x + node.width <= layout.bounds.maxX + 0.01);
          assert.ok(node.y + node.height <= layout.bounds.maxY + 0.01);
        }
      });
    }
  }

  it("is deterministic: the same graph and direction always land identically", () => {
    for (const direction of DIRECTIONS) {
      const first = computeFlowLayout(shipped("openspec-delivery"), { direction });
      const second = computeFlowLayout(shipped("openspec-delivery"), { direction });
      assert.deepEqual(first, second);
    }
  });

  it("uses one generous card footprint per density", () => {
    const workflow = shipped("arena-interrogate");
    const full = computeFlowLayout(workflow, { direction: "LR" });
    const compact = computeFlowLayout(workflow, { direction: "LR", compact: true });
    for (const node of full.nodes) {
      assert.equal(node.width, 264);
      const kind = workflow.nodes.find((entry) => entry.id === node.id)?.kind;
      assert.equal(node.height, kind === "fanout" ? 108 : 94);
    }
    for (const node of compact.nodes) {
      assert.equal(node.width, 224);
      const kind = workflow.nodes.find((entry) => entry.id === node.id)?.kind;
      assert.equal(node.height, kind === "fanout" ? 94 : 80);
    }
  });

  it("lays out a diamond as two branches between entry and join", () => {
    const layout = computeFlowLayout(diamond(), { direction: "LR" });
    assert.equal(layout.nodes.length, 4);
    assert.equal(layout.loopEdges.length, 0);
    const entry = box(layout, "entry");
    const join = box(layout, "join");
    const left = box(layout, "left");
    const right = box(layout, "right");
    assert.ok(entry.x + entry.width <= left.x);
    assert.ok(entry.x + entry.width <= right.x);
    assert.ok(left.x + left.width <= join.x);
    assert.ok(right.x + right.width <= join.x);
    assert.ok(!overlaps(left, right));
    assert.ok(Math.abs(layout.bounds.maxX - (join.x + join.width)) < 0.01);
  });

  it("moves loop_back edges out of the rank graph and into ordered lanes", () => {
    const workflow = graph(
      [agent("a"), agent("b"), agent("c"), agent("d")],
      [
        sequence("a", "b"),
        sequence("b", "c"),
        sequence("c", "d"),
        loopBack("c", "a", "重试"),
        loopBack("d", "b"),
        loopBack("d", "b"),
      ],
      "a",
    );
    const layout = computeFlowLayout(workflow, { direction: "LR" });
    assert.deepEqual(
      layout.loopEdges.map((loop) => [loop.source, loop.target, loop.spanOffset]),
      [
        ["c", "a", 0],
        ["d", "b", 1],
      ],
    );
    assert.equal(layout.loopEdges[0]?.label, "重试");
    // The duplicated edge collapses into one lane, so the two arcs never collide.
    assert.equal(new Set(layout.loopEdges.map((loop) => loop.spanOffset)).size, 2);
    // A cycle in the rank graph would have pushed a into the last rank; it did not.
    assert.ok(box(layout, "a").x < box(layout, "b").x);
    assert.ok(box(layout, "b").x < box(layout, "d").x);
  });

  it("carries a router's visit cap onto its loop lane", () => {
    const layout = computeFlowLayout(shipped("tdd-bugfix"), { direction: "LR" });
    assert.equal(layout.loopEdges.length, 1);
    const loop = layout.loopEdges[0];
    assert.ok(loop);
    assert.equal(loop.source, "fix_loop");
    assert.equal(loop.target, "repro_and_fix");
    assert.equal(loop.maxVisits, 3);
  });

  it("reserves every outside loop lane in the fit box, in both directions", () => {
    const looped = graph(
      [agent("a"), agent("b"), agent("c")],
      [sequence("a", "b"), sequence("b", "c"), loopBack("c", "a"), loopBack("c", "b")],
      "a",
    );
    const layout = computeFlowLayout(looped, { direction: "LR" });
    assert.equal(layout.loopEdges.length, 2);
    const lr = fitBounds(layout.bounds, layout.loopEdges.length, "LR");
    // Two lanes at 26px each, plus the 46px badge gap under the node bounds.
    assert.equal(lr.maxY, layout.bounds.maxY + 46 + 2 * 26);
    assert.equal(lr.maxX, layout.bounds.maxX);
    const tb = fitBounds(layout.bounds, layout.loopEdges.length, "TB");
    assert.equal(tb.maxX, layout.bounds.maxX + 48 + 2 * 28);
    assert.equal(tb.maxY, layout.bounds.maxY);
    // Without a loop there is nothing outside the node bounds to reserve.
    assert.deepEqual(fitBounds(layout.bounds, 0, "LR"), layout.bounds);
  });

  it("spotlights one node's full lineage and opts out on a tiny graph", () => {
    const workflow = diamond();
    assert.equal(connectedNeighborhood(workflow, null), null);
    assert.equal(connectedNeighborhood(workflow, "missing"), null);
    const spotlight = connectedNeighborhood(workflow, "left");
    assert.ok(spotlight);
    assert.deepEqual([...spotlight].sort(), ["entry", "join", "left"]);
    const joinSide = connectedNeighborhood(workflow, "join");
    assert.ok(joinSide);
    assert.deepEqual([...joinSide].sort(), ["entry", "join", "left", "right"]);
    const small = graph(
      [readonlyAgent("root"), readonlyAgent("one"), readonlyAgent("two")],
      [sequence("root", "one"), sequence("one", "two")],
      "root",
    );
    assert.equal(connectedNeighborhood(small, "one"), null);
  });

  it("returns an empty layout for an empty graph without throwing", () => {
    const empty = { ...shipped("tdd-bugfix"), nodes: [], edges: [] } as unknown as WorkflowGraph;
    const layout = computeFlowLayout(empty, { direction: "TB" });
    assert.deepEqual(layout.nodes, []);
    assert.deepEqual(layout.bounds, { minX: 0, minY: 0, maxX: 0, maxY: 0 });
  });
});

describe("node vocabulary", () => {
  it("says nothing about heterogeneity when a node declares no policy", () => {
    assert.equal(heterogeneityOf(spec(agent("plain"))), null);
    assert.equal(heterogeneityOf(spec(fanout("seats"))), null);
    assert.equal(heterogeneityOf(spec(humanGate("gate"))), null);
  });

  it("reports a required, non-degradable cascade honestly", () => {
    const required = agent("strict", {
      heterogeneity: { mode: "require", onExhausted: "fail_run", respectQuotaPool: true },
    });
    assert.deepEqual(heterogeneityOf(spec(required)), {
      label: "异构必需",
      degraded: false,
      mode: "require",
    });
  });

  it("admits a cascade that may degrade to one vendor", () => {
    const prefer = agent("prefer", {
      heterogeneity: { mode: "prefer", onExhausted: "fail_run", respectQuotaPool: true },
    });
    const degrade = agent("degrade", {
      heterogeneity: { mode: "require", onExhausted: "degrade_and_record", respectQuotaPool: true },
    });
    assert.deepEqual(heterogeneityOf(spec(prefer)), {
      label: "可退化单厂",
      degraded: true,
      mode: "prefer",
    });
    assert.deepEqual(heterogeneityOf(spec(degrade)), {
      label: "可退化单厂",
      degraded: true,
      mode: "require",
    });
  });

  it("reads a fan-out child policy through the fan-out node", () => {
    const seats = fanout("seats", {
      child: {
        kind: "agent",
        label: "seat",
        profile: "coder_fast",
        skills: [],
        inputs: [],
        instructions: "one seat",
        heterogeneity: { mode: "require", onExhausted: "fail_run", respectQuotaPool: true },
      },
    });
    assert.equal(heterogeneityOf(spec(seats))?.label, "异构必需");
  });

  it("renders operations as Chinese phrases instead of raw enum pairs", () => {
    const gate = humanGate("signoff", { gateKind: "delivery_signoff", policy: "ui_only" });
    assert.equal(nodeOperationLabel(spec(gate)), "交付签收 · 界面确认");
    const chatGate = humanGate("ask", { gateKind: "clarification", policy: "chat_or_ui" });
    assert.equal(nodeOperationLabel(spec(chatGate)), "信息澄清 · 会话/界面");
    assert.equal(nodeOperationLabel(spec(fanout("seats", { joinPolicy: "merge_worktrees" }))), "2 席 · 合并分支");
    assert.equal(nodeOperationLabel(spec(agent("work"))), "模型执行");
    assert.equal(
      nodeOperationLabel(spec(agent("review", { commitReducer: "review_verdict" }))),
      "评审归约",
    );
    const router = shipped("tdd-bugfix").nodes.find((node) => node.kind === "router");
    assert.ok(router);
    assert.match(nodeOperationLabel(router), /条分支 · 最多 \d+ 轮/u);
  });
});
