import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  buildTabShapeKeyframes,
  computeRevealScrollLeft,
  easedProgress,
  pieceTransforms,
  SLIDING_PILL_CLASS,
  slideAt,
  slideEdgesAt,
  slidingPillFrame,
  TAB_SHAPE_BODY_BASE_WIDTH,
  TAB_SHAPE_EASING,
  tabEdgeDelays,
  tabShapeFrame,
  tabShapeReplay,
  type SlideMemory,
  type TabShapeFrame,
} from "../hooks/tab-strip-motion.ts";

const strip = { left: 100, top: 40 };

describe("slidingPillFrame", () => {
  it("lands on the active tab in the strip's own coordinates", () => {
    assert.deepEqual(slidingPillFrame(strip, { left: 160, top: 44, width: 80, height: 28 }), {
      left: 60,
      top: 4,
      width: 80,
      height: 28,
    });
  });

  it("cuts a half-scrolled tab at the scroller's visible edge", () => {
    assert.deepEqual(
      slidingPillFrame(strip, { left: 120, top: 44, width: 80, height: 28 }, { left: 140, right: 180 }),
      {
        left: 40,
        top: 4,
        width: 40,
        height: 28,
      },
    );
  });

  it("collapses rather than inverting when the active tab is scrolled out of view", () => {
    const frame = slidingPillFrame(
      strip,
      { left: 0, top: 44, width: 40, height: 28 },
      { left: 140, right: 180 },
    );
    assert.equal(frame.width, 0);
  });
});

describe("tabShapeFrame", () => {
  // A 36px strip with a 1px bottom hairline; a 28px tab centred at 3.5px.
  const row = { left: 100, top: 40, bottom: 76 };
  const active = { left: 160, top: 43.5, width: 80, height: 28 };

  it("snaps top and height to integer CSS pixels while covering the bottom hairline", () => {
    assert.deepEqual(tabShapeFrame(row, active), {
      left: 60,
      top: 4,
      height: 32,
      width: 80,
      clipStart: false,
      clipEnd: false,
    });
  });

  it("does not square off a tab that merely sits flush against its scroller", () => {
    const flush = { left: 100, top: 43.5, width: 80, height: 28 };
    const frame = tabShapeFrame(row, flush, { left: 100, right: 700 });
    assert.equal(frame.clipStart, false);
    assert.equal(frame.clipEnd, false);
  });

  it("cuts a half-scrolled tab at the scroller's edge and flags that side", () => {
    const startCut = tabShapeFrame(row, active, { left: 180, right: 240 });
    assert.equal(startCut.left, 80);
    assert.equal(startCut.width, 60);
    assert.deepEqual([startCut.clipStart, startCut.clipEnd], [true, false]);

    const endCut = tabShapeFrame(row, active, { left: 100, right: 200 });
    assert.equal(endCut.width, 40);
    assert.deepEqual([endCut.clipStart, endCut.clipEnd], [false, true]);
  });

  it("collapses rather than inverting when the active tab is scrolled out of view", () => {
    assert.equal(tabShapeFrame(row, active, { left: 300, right: 900 }).width, 0);
  });
});

describe("tabEdgeDelays", () => {
  it("leads with the right edge and delays the left edge when moving right", () => {
    const delays = tabEdgeDelays({ left: 40, width: 164 }, { left: 380, width: 164 }, 55);
    assert.deepEqual(delays, { leftDelay: 55, rightDelay: 0 });
  });

  it("leads with the left edge and delays the right edge when moving left", () => {
    const delays = tabEdgeDelays({ left: 380, width: 164 }, { left: 40, width: 164 }, 55);
    assert.deepEqual(delays, { leftDelay: 0, rightDelay: 55 });
  });

  it("scales down trailing delay for short hops", () => {
    const delays = tabEdgeDelays({ left: 100, width: 80 }, { left: 140, width: 80 }, 55);
    assert.deepEqual(delays, { leftDelay: 18, rightDelay: 0 });
  });

  it("uses zero delay when resizing/expanding in place so neither edge backtracks", () => {
    const expand = tabEdgeDelays({ left: 120, width: 80 }, { left: 100, width: 140 }, 55);
    assert.deepEqual(expand, { leftDelay: 0, rightDelay: 0 });
  });
});

describe("slideEdgesAt and slideAt", () => {
  const from: TabShapeFrame = {
    left: 40,
    width: 164,
    top: 4,
    height: 32,
    clipStart: false,
    clipEnd: false,
  };
  const to: TabShapeFrame = {
    left: 380,
    width: 164,
    top: 4,
    height: 32,
    clipStart: false,
    clipEnd: false,
  };

  it("stretches equal-width tabs wider mid-flight when moving right", () => {
    const slide: SlideMemory = {
      from,
      to,
      startedAt: 1000,
      timelineStartTime: null,
      duration: 190,
      leftDelay: 55,
      rightDelay: 0,
      easing: TAB_SHAPE_EASING,
    };

    assert.deepEqual(slideEdgesAt(slide, 0), { left: 40, right: 204, width: 164 });

    const early = slideEdgesAt(slide, 40);
    assert.ok(early !== null);
    assert.equal(early.left, 40);
    assert.ok(early.right > 204);
    assert.ok(early.width > 164);

    const mid = slideEdgesAt(slide, 100);
    assert.ok(mid !== null);
    assert.ok(mid.width > 200);

    assert.equal(slideAt(slide, 1300), null);
  });

  it("handles wide-to-narrow switches cleanly with zero clamping distortion", () => {
    const wide: TabShapeFrame = { ...from, left: 40, width: 224 };
    const narrow: TabShapeFrame = { ...to, left: 400, width: 80 };
    const delays = tabEdgeDelays(wide, narrow);
    const slide: SlideMemory = {
      from: wide,
      to: narrow,
      startedAt: 1000,
      timelineStartTime: null,
      duration: 190,
      leftDelay: delays.leftDelay,
      rightDelay: delays.rightDelay,
      easing: TAB_SHAPE_EASING,
    };

    for (let t = 0; t <= 190 + delays.leftDelay; t += 15) {
      const sample = slideEdgesAt(slide, t);
      assert.ok(sample !== null);
      assert.ok(sample.width >= narrow.width - 0.01);
    }
    const end = slideEdgesAt(slide, 190 + delays.leftDelay);
    assert.ok(end !== null);
    assert.ok(Math.abs(end.left - 400) < 0.001);
    assert.ok(Math.abs(end.width - 80) < 0.001);
  });
});

describe("pieceTransforms and buildTabShapeKeyframes", () => {
  it("translates end caps purely without scaleX at normal widths", () => {
    const t = pieceTransforms(60, 160, 8, 10, TAB_SHAPE_BODY_BASE_WIDTH);
    assert.equal(t.capStart, "translate3d(60.00px, 0, 0)");
    assert.equal(t.capEnd, "translate3d(210.00px, 0, 0)");
    assert.equal(t.body, "translate3d(68.00px, 0, 0) scaleX(1.44000)");
  });

  it("shrinks caps gracefully without overflow when width is smaller than two caps", () => {
    const t = pieceTransforms(10, 12, 8, 10, TAB_SHAPE_BODY_BASE_WIDTH);
    assert.equal(t.capStart, "translate3d(10.00px, 0, 0) scaleX(0.60000)");
    assert.equal(t.capEnd, "translate3d(16.00px, 0, 0) scaleX(0.60000)");
    assert.equal(t.body, "translate3d(16.00px, 0, 0) scaleX(0)");
  });

  it("builds transform-only WAAPI keyframes with exact start and end transforms", () => {
    const from: TabShapeFrame = {
      left: 40,
      top: 4,
      width: 180,
      height: 32,
      clipStart: false,
      clipEnd: false,
    };
    const to: TabShapeFrame = {
      left: 300,
      top: 4,
      width: 164,
      height: 32,
      clipStart: false,
      clipEnd: false,
    };
    const slide: SlideMemory = {
      from,
      to,
      startedAt: 0,
      timelineStartTime: null,
      duration: 190,
      leftDelay: 55,
      rightDelay: 0,
      easing: TAB_SHAPE_EASING,
    };
    const kfs = buildTabShapeKeyframes(slide, 8, 10, TAB_SHAPE_BODY_BASE_WIDTH, 24);
    assert.equal(kfs.totalDuration, 245);
    assert.equal(kfs.capStart.length, 25);
    assert.equal(kfs.capStart[0]?.transform, "translate3d(40.00px, 0, 0)");
    assert.equal(kfs.capStart.at(-1)?.transform, "translate3d(300.00px, 0, 0)");
    assert.equal(kfs.capEnd[0]?.transform, "translate3d(210.00px, 0, 0)");
    assert.equal(kfs.capEnd.at(-1)?.transform, "translate3d(454.00px, 0, 0)");
    for (const kf of [...kfs.capStart, ...kfs.capEnd, ...kfs.body]) {
      assert.deepEqual(Object.keys(kf).sort(), ["offset", "transform"]);
    }
  });
});

describe("computeRevealScrollLeft", () => {
  it("returns null when non-overflowing or already comfortably visible", () => {
    assert.equal(
      computeRevealScrollLeft(
        { scrollLeft: 0, scrollWidth: 300, clientWidth: 300 },
        { offsetLeft: 10, offsetWidth: 100 },
      ),
      null,
    );
    assert.equal(
      computeRevealScrollLeft(
        { scrollLeft: 100, scrollWidth: 900, clientWidth: 300 },
        { offsetLeft: 140, offsetWidth: 120 },
      ),
      null,
    );
  });

  it("reveals tabs clipped on the left or right with fillet breathing room", () => {
    assert.equal(
      computeRevealScrollLeft(
        { scrollLeft: 192, scrollWidth: 1300, clientWidth: 308 },
        { offsetLeft: 150, offsetWidth: 164 },
        10,
      ),
      140,
    );
    assert.equal(
      computeRevealScrollLeft(
        { scrollLeft: 0, scrollWidth: 1300, clientWidth: 308 },
        { offsetLeft: 420, offsetWidth: 164 },
        10,
      ),
      286,
    );
  });
});

describe("tabShapeReplay", () => {
  const frame: TabShapeFrame = {
    left: 60,
    top: 4,
    height: 32,
    width: 80,
    clipStart: false,
    clipEnd: false,
  };
  const stripBox = { left: 320, width: 600 };
  const baseMemory = (overFrame: TabShapeFrame) => ({
    frame: overFrame,
    stripLeft: 320,
    stripWidth: 600,
    scopeKey: "ws:1",
    targetTabId: "thr_a",
    slide: null,
    unmountedAt: 950,
  });

  it("slides from the shape a previous mount left behind in the same workspace", () => {
    const from = { ...frame, left: 300 };
    assert.deepEqual(
      tabShapeReplay(baseMemory(from), frame, stripBox, 1000, {
        scopeKey: "ws:1",
        activeTabId: "thr_b",
      }),
      { kind: "slide", from },
    );
  });

  it("continues an in-flight optimistic slide seamlessly across remounts", () => {
    const from = { ...frame, left: 300, width: 120 };
    const slide: SlideMemory = {
      from,
      to: frame,
      startedAt: 900,
      timelineStartTime: 5000,
      duration: 190,
      leftDelay: 0,
      rightDelay: 55,
      easing: TAB_SHAPE_EASING,
    };
    const res = tabShapeReplay(
      { ...baseMemory(frame), targetTabId: "thr_b", slide },
      frame,
      stripBox,
      1000,
      { scopeKey: "ws:1", activeTabId: "thr_b", timelineNow: 5110 },
    );
    assert.equal(res?.kind, "continue");
    if (res?.kind === "continue") {
      assert.equal(res.elapsed, 110);
    }
  });

  it("interrupts an in-flight slide from its exact visual edges", () => {
    const to: TabShapeFrame = { ...frame, left: 420, width: 158 };
    const from: TabShapeFrame = { ...frame, left: 40, width: 183 };
    const slide: SlideMemory = {
      from,
      to,
      startedAt: 1000,
      timelineStartTime: 2000,
      duration: 190,
      leftDelay: 55,
      rightDelay: 0,
      easing: TAB_SHAPE_EASING,
    };
    const mid = slideEdgesAt(slide, 110);
    assert.ok(mid !== null);
    const replay = tabShapeReplay(
      { ...baseMemory(to), targetTabId: "thr_b", slide, unmountedAt: 1110 },
      { ...frame, left: 260, width: 164 },
      { left: 320, width: 900 },
      1110,
      { scopeKey: "ws:1", activeTabId: "thr_c", timelineNow: 2110 },
    );
    assert.equal(replay?.kind, "slide");
    if (replay?.kind === "slide") {
      assert.ok(Math.abs(replay.from.left - mid.left) < 0.001);
      assert.ok(Math.abs(replay.from.width - mid.width) < 0.001);
    }
  });

  it("snaps across workspaces, across panes, after stale unmounts, or when unchanged", () => {
    const from = { ...frame, left: 300 };
    assert.equal(tabShapeReplay(null, frame, stripBox, 1000, { scopeKey: "ws:1" }), null);
    assert.equal(
      tabShapeReplay(baseMemory(from), frame, stripBox, 1000, { scopeKey: "ws:2" }),
      null,
    );
    assert.equal(
      tabShapeReplay({ ...baseMemory(from), stripLeft: 700 }, frame, stripBox, 1000, {
        scopeKey: "ws:1",
      }),
      null,
    );
    assert.equal(
      tabShapeReplay({ ...baseMemory(from), unmountedAt: 100 }, frame, stripBox, 3000, {
        scopeKey: "ws:1",
      }),
      null,
    );
    assert.equal(
      tabShapeReplay(baseMemory(frame), { ...frame, left: 60.2 }, stripBox, 1000, {
        scopeKey: "ws:1",
      }),
      null,
    );
  });
});

describe("easedProgress", () => {
  it("runs from 0 to 1 monotonically without a slow dead tail", () => {
    assert.equal(easedProgress(0, TAB_SHAPE_EASING), 0);
    assert.equal(easedProgress(1, TAB_SHAPE_EASING), 1);
    const values = [0.1, 0.2, 0.4, 0.6, 0.8, 0.9].map((t) =>
      easedProgress(t, TAB_SHAPE_EASING),
    );
    assert.deepEqual(values, [...values].sort((a, b) => a - b));
    assert.ok(easedProgress(0.5, TAB_SHAPE_EASING) > 0.7);
    assert.ok(easedProgress(0.5, TAB_SHAPE_EASING) < 0.9);
  });
});

describe("SLIDING_PILL_CLASS", () => {
  it("keeps transform-only compositor transition, motion opt-out, and first-placement escape", () => {
    const tokens = SLIDING_PILL_CLASS.split(/\s+/u);
    assert.ok(tokens.includes("pointer-events-none"));
    assert.ok(tokens.includes("transition-[transform]"));
    assert.ok(tokens.includes("motion-reduce:transition-none"));
    assert.ok(tokens.includes("data-[initializing=true]:transition-none"));
  });
});
