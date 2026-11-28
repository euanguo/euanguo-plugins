import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  easedProgress,
  SLIDING_PILL_CLASS,
  slideAt,
  slidingPillFrame,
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
    assert.deepEqual(slidingPillFrame(strip, { left: 120, top: 44, width: 80, height: 28 }, { left: 140, right: 180 }), {
      left: 40,
      top: 4,
      width: 40,
      height: 28,
    });
  });

  it("collapses rather than inverting when the active tab is scrolled out of view", () => {
    const frame = slidingPillFrame(strip, { left: 0, top: 44, width: 40, height: 28 }, { left: 140, right: 180 });
    assert.equal(frame.width, 0);
  });
});

describe("tabShapeFrame", () => {
  // A 36px strip with a 1px bottom hairline; a 28px tab centred in it.
  const row = { left: 100, top: 40, bottom: 76 };
  const active = { left: 160, top: 43.5, width: 80, height: 28 };

  it("hangs from the tab's top edge to the strip's bottom edge, hairline included", () => {
    assert.deepEqual(tabShapeFrame(row, active), {
      left: 60,
      top: 3.5,
      height: 32.5,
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

describe("tabShapeReplay", () => {
  const noSlide = (frame: TabShapeFrame) => ({ frame, stripLeft: 320, stripWidth: 600, slide: null });
  const frame: TabShapeFrame = {
    left: 60,
    top: 3.5,
    height: 32.5,
    width: 80,
    clipStart: false,
    clipEnd: false,
  };
  const strip = { left: 320, width: 600 };

  it("slides from the shape a previous mount left behind", () => {
    const from = { ...frame, left: 300 };
    assert.deepEqual(tabShapeReplay(noSlide(from), frame, strip, 1000), { from });
  });

  it("reads the direction from the centres, so a wider tab still leads correctly", () => {
    const from = { ...frame, left: 10, width: 40 };
    assert.deepEqual(tabShapeReplay(noSlide(from), frame, strip, 1000)?.from, from);
  });

  it("snaps with no history, from another pane, or when the old spot is gone", () => {
    assert.equal(tabShapeReplay(null, frame, strip, 1000), null);
    assert.equal(tabShapeReplay({ ...noSlide(frame), stripLeft: 700 }, frame, strip, 1000), null);
    assert.equal(tabShapeReplay({ ...noSlide(frame), stripWidth: 30 }, frame, strip, 1000), null);
    assert.equal(tabShapeReplay(noSlide(frame), { ...frame, left: 60.2 }, strip, 1000), null);
  });

  it("still slides when the strip changed width on the way", () => {
    const from = { ...frame, left: 200 };
    assert.deepEqual(tabShapeReplay({ ...noSlide(from), stripWidth: 960 }, frame, strip, 1000), { from });
  });
});

describe("easedProgress", () => {
  const ease = [0.22, 1, 0.36, 1] as const;

  it("runs from 0 to 1 and never backwards", () => {
    assert.equal(easedProgress(0, ease), 0);
    assert.equal(easedProgress(1, ease), 1);
    const values = [0.1, 0.2, 0.4, 0.6, 0.8, 0.9].map((t) => easedProgress(t, ease));
    assert.deepEqual(values, [...values].sort((a, b) => a - b));
  });

  it("front-loads, as the curve says it should", () => {
    assert.ok(easedProgress(0.25, ease) > 0.6);
    assert.ok(easedProgress(0.5, ease) > 0.9);
  });
});

describe("slideAt", () => {
  const from: TabShapeFrame = { left: 40, width: 183, top: 3.5, height: 32.5, clipStart: false, clipEnd: false };
  const to: TabShapeFrame = { left: 556, width: 158, top: 3.5, height: 32.5, clipStart: false, clipEnd: false };
  const slide: SlideMemory = {
    from,
    to,
    startedAt: 1000,
    duration: 200,
    delay: 60,
    easing: [0.22, 1, 0.36, 1],
  };

  it("is the start frame at the moment of the switch and the target once done", () => {
    assert.deepEqual(slideAt(slide, 1000), { left: 40, width: 183 });
    assert.equal(slideAt(slide, 1300), null);
  });

  it("moves the left edge at once and settles the width a beat later", () => {
    const early = slideAt(slide, 1030);
    assert.ok((early?.left ?? 0) > 40);
    assert.equal(early?.width, 183);
    const later = slideAt(slide, 1160);
    assert.ok((later?.width ?? 0) < 183);
    assert.ok((later?.left ?? 0) < 556);
  });
});

describe("tabShapeReplay interrupting a slide", () => {
  const to: TabShapeFrame = { left: 556, top: 3.5, width: 158, height: 32.5, clipStart: false, clipEnd: false };
  const from: TabShapeFrame = { ...to, left: 40, width: 183 };
  const slide: SlideMemory = { from, to, startedAt: 1000, duration: 200, delay: 60, easing: [0.22, 1, 0.36, 1] };
  const strip = { left: 320, width: 900 };

  it("starts the next switch where the shape visually is, not at the old target", () => {
    const mid = slideAt(slide, 1120);
    assert.ok(mid !== null);
    const replay = tabShapeReplay({ frame: to, stripLeft: 320, stripWidth: 900, slide }, { ...to, left: 300 }, strip, 1120);
    assert.ok(replay !== null);
    assert.ok(Math.abs(replay.from.left - (mid?.left ?? -1)) < 0.001);
  });
});

describe("SLIDING_PILL_CLASS", () => {
  it("keeps the motion opt-out and the first-placement escape hatch", () => {
    const tokens = SLIDING_PILL_CLASS.split(/\s+/u);
    assert.ok(tokens.includes("pointer-events-none"));
    assert.ok(tokens.includes("motion-reduce:transition-none"));
    assert.ok(tokens.includes("data-[initializing=true]:transition-none"));
  });
});
