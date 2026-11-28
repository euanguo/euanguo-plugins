import { useCallback, useLayoutEffect, useRef } from "react";

/**
 * The two ways a small tab strip shows which tab is selected.
 *
 * Both are one absolutely positioned surface sized and placed from layout, so a
 * switch reads as movement rather than a background blinking from one label to
 * the next. The tabs keep their own hover and focus states on top of it, which
 * is why it never has to be hit-tested.
 *
 * - `useSlidingPill` is the plain pill for a strip of equal-width chips.
 * - `useTabShape` is the browser-tab surface for the conversation strip: it
 *   hangs from the selected tab's top edge down to the strip's bottom edge,
 *   border included, so it covers the hairline and joins the canvas below.
 */

/** Rendered inside the strip; the hook places it. */
export const SLIDING_PILL_CLASS =
  "pointer-events-none absolute top-0 left-0 z-0 rounded-md opacity-0 transition-[transform,width,height] duration-[250ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none data-[initializing=true]:transition-none";

interface Box {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

interface Clip {
  readonly left: number;
  readonly right: number;
}

export interface SlidingPillFrame {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface TabShapeFrame {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  /** The tab is cut by its scroller: that side has no edge to draw a corner on. */
  readonly clipStart: boolean;
  readonly clipEnd: boolean;
}

/**
 * Where the pill sits, in the strip's own coordinates.
 *
 * `clip` is the visible box of the scroll container the tab lives in: a tab half
 * scrolled out of view takes the pill with it, cut at the edge instead of
 * floating over its neighbours.
 */
export function slidingPillFrame(
  strip: Pick<Box, "left" | "top">,
  active: Box,
  clip: Clip | null = null,
): SlidingPillFrame {
  const { start, end } = span(active, clip);
  return {
    left: start - strip.left,
    top: active.top - strip.top,
    width: Math.max(0, end - start),
    height: active.height,
  };
}

/**
 * Where the tab shape sits, in the strip's own coordinates.
 *
 * Two edges rather than a left and a width: the shape stretches on a switch —
 * its leading edge leaves immediately, its trailing edge catches up a beat
 * later — so the two sides are animated separately.
 *
 * `row` is the strip's border box, which is why the height reaches the bottom of
 * it: that last pixel is the hairline, and covering it is what makes the shape
 * read as part of the canvas under the strip instead of a chip on top of it.
 *
 * The clip flags are read from the clamp, not from a tolerance band. A strip
 * whose first tab sits flush against the scroller's edge is not clipped, and
 * squaring off that corner is the one thing the eye notices immediately.
 */
export function tabShapeFrame(
  row: { readonly left: number; readonly top: number; readonly bottom: number },
  active: Box,
  clip: Clip | null = null,
): TabShapeFrame {
  const { start, end, clipStart, clipEnd } = span(active, clip);
  const left = start - row.left;
  const width = Math.max(0, end - start);
  return {
    left,
    top: active.top - row.top,
    height: Math.max(0, row.bottom - active.top),
    width,
    clipStart,
    clipEnd,
  };
}

function span(active: Box, clip: Clip | null): { start: number; end: number; clipStart: boolean; clipEnd: boolean } {
  if (clip === null) {
    return { start: active.left, end: active.left + active.width, clipStart: false, clipEnd: false };
  }
  const start = Math.max(active.left, clip.left);
  const end = Math.min(active.left + active.width, clip.right);
  return {
    start,
    end,
    clipStart: start > active.left + 0.5,
    clipEnd: end < active.left + active.width - 0.5,
  };
}

/** A cubic-bezier easing as its four control points. */
export type Bezier = readonly [number, number, number, number];

/**
 * The slide the previous mount started, so an interrupted switch can pick the
 * shape up where it actually is rather than where it was heading.
 */
export interface SlideMemory {
  readonly from: TabShapeFrame;
  readonly to: TabShapeFrame;
  readonly startedAt: number;
  readonly duration: number;
  readonly delay: number;
  readonly easing: Bezier;
}

/** `y` of the eased curve at linear time `x`, by bisecting the bezier. */
export function easedProgress(x: number, [x1, y1, x2, y2]: Bezier): number {
  const t = Math.min(1, Math.max(0, x));
  if (t === 0 || t === 1) return t;
  const bezier = (u: number, a: number, b: number) => 3 * a * u * (1 - u) ** 2 + 3 * b * u ** 2 * (1 - u) + u ** 3;
  let low = 0;
  let high = 1;
  for (let i = 0; i < 20; i += 1) {
    const mid = (low + high) / 2;
    if (bezier(mid, x1, x2) < t) low = mid;
    else high = mid;
  }
  return bezier((low + high) / 2, y1, y2);
}

/**
 * Where the shape is, visually, part way through a slide.
 *
 * The left edge leaves at once and the width settles a beat later, so the two
 * are read as separate progress values rather than one.
 */
export function slideAt(
  slide: SlideMemory,
  now: number,
): { readonly left: number; readonly width: number } | null {
  const elapsed = now - slide.startedAt;
  if (elapsed < 0) return null;
  if (elapsed > slide.delay + slide.duration) return null;
  const progress = (delay: number) => {
    const t = (elapsed - delay) / slide.duration;
    return t <= 0 ? 0 : easedProgress(t, slide.easing);
  };
  const leftP = progress(0);
  const widthP = progress(slide.delay);
  return {
    left: slide.from.left + (slide.to.left - slide.from.left) * leftP,
    width: slide.from.width + (slide.to.width - slide.from.width) * widthP,
  };
}

/** `200ms` and `cubic-bezier(0.22, 1, 0.36, 1)` as the element resolved them. */
function timingOf(element: HTMLElement): { duration: number; easing: Bezier } | null {
  const style = getComputedStyle(element);
  const duration = Number.parseFloat(style.transitionDuration) * 1000;
  const match = style.transitionTimingFunction.match(/cubic-bezier\(([^)]+)\)/);
  const group = match?.[1];
  if (!Number.isFinite(duration) || group === undefined) return null;
  const points = group.split(",").map((value) => Number.parseFloat(value));
  if (points.length !== 4 || points.some((value) => !Number.isFinite(value))) return null;
  return { duration, easing: points as unknown as Bezier };
}

/**
 * Where the shape was, and which strip it was in.
 *
 * Modules are cached, so this outlives a remount: bb replaces the whole header
 * row whenever the conversation changes, and the element carrying the previous
 * position is gone by the time the next one mounts. Without it every switch is a
 * first placement — and a first placement must not animate, or the shape would
 * fly in from wherever it happened to start.
 *
 * The strip's own box is the identity, not a name passed down from React: a
 * strip that mounts before its workspace resolves still has the same geometry as
 * the one it replaced, while a second pane at another offset is a different
 * strip and never inherits a slide from this one.
 */
interface TabShapeMemory {
  readonly frame: TabShapeFrame;
  readonly stripLeft: number;
  readonly stripWidth: number;
  /** Set while a slide is in flight, so the next mount can interrupt it. */
  readonly slide: SlideMemory | null;
}

let previousShape: TabShapeMemory | null = null;

function sameFrame(a: TabShapeFrame, b: TabShapeFrame): boolean {
  return (
    Math.abs(a.left - b.left) < 0.5 &&
    Math.abs(a.width - b.width) < 0.5 &&
    Math.abs(a.top - b.top) < 0.5 &&
    Math.abs(a.height - b.height) < 0.5
  );
}

/**
 * What a freshly mounted shape should do: slide in from `previous`, or snap.
 *
 * Snapping is the honest answer when there is no history, when the shape is not
 * even in this strip any more, or when it is already where it belongs. The strip
 * is allowed to have changed width on the way — opening a panel between two
 * conversations is not a reason to lose the slide — so what is checked is that
 * the old spot still exists in the strip, and that the strip is the same one: a
 * second pane starts at its own offset and never inherits a slide from this one.
 */
export function tabShapeReplay(
  previous: TabShapeMemory | null,
  frame: TabShapeFrame,
  strip: { readonly left: number; readonly width: number },
  now: number,
): { readonly from: TabShapeFrame } | null {
  if (previous === null) return null;
  if (Math.abs(previous.stripLeft - strip.left) > 8) return null;
  // A switch that interrupts a slide starts from where the shape actually is,
  // not from where that slide was heading: that is what keeps a quick
  // click-click-click from teleporting on every other press.
  const live = previous.slide === null ? null : slideAt(previous.slide, now);
  const from = live === null ? previous.frame : { ...previous.frame, left: live.left, width: live.width };
  if (from.left < -1) return null;
  if (from.left + from.width > strip.width + 1) return null;
  if (sameFrame(from, frame)) return null;
  return { from };
}

/**
 * Runs `sync` now, then once per frame whenever what it measured can have moved:
 * the strip resized, a tab added, closed or retitled, or a sideways scroll inside
 * it. One placement per frame, because each one forces a layout to read.
 */
function observeStrip(strip: HTMLElement, sync: () => void, parts: string | null = null): () => void {
  let frame = 0;
  const schedule = () => {
    watchParts();
    if (frame !== 0) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      sync();
    });
  };

  // A tab can change width without the strip changing width at all — a title
  // lands later than the tab does — so the tabs are watched on their own.
  const sizes = new ResizeObserver(schedule);
  const watched = new Set<Element>();
  const watchParts = () => {
    if (parts === null) return;
    for (const part of watched) {
      if (part.isConnected) continue;
      sizes.unobserve(part);
      watched.delete(part);
    }
    for (const part of strip.querySelectorAll(parts)) {
      if (watched.has(part)) continue;
      watched.add(part);
      sizes.observe(part);
    }
  };

  watchParts();
  sizes.observe(strip);
  sync();
  // Tabs are added, closed and reselected under a surface that has to follow.
  const mutations = new MutationObserver(schedule);
  mutations.observe(strip, {
    attributes: true,
    attributeFilter: ["data-active"],
    childList: true,
    subtree: true,
  });
  // Wide tabs move sideways inside their own scroller, and scroll does not bubble.
  strip.addEventListener("scroll", schedule, true);
  return () => {
    if (frame !== 0) cancelAnimationFrame(frame);
    sizes.disconnect();
    mutations.disconnect();
    strip.removeEventListener("scroll", schedule, true);
  };
}

/** The visible box of the scroll container `active` sits in, if any. */
function clipOf(active: HTMLElement, strip: HTMLElement): Clip | null {
  for (let node = active.parentElement; node !== null && node !== strip; node = node.parentElement) {
    if (node.scrollWidth > node.clientWidth + 1) {
      const box = node.getBoundingClientRect();
      return { left: box.left, right: box.right };
    }
  }
  return null;
}

const TRAILING_EDGE_DELAY_MS = 60;
const ACTIVE = '[data-active="true"]';
const TAB_PILL = "[data-tab-pill]";

function trackPill(strip: HTMLElement, pill: HTMLElement): () => void {
  let placed = false;
  return observeStrip(strip, () => {
    const active = strip.querySelector<HTMLElement>(ACTIVE);
    const box = active?.getBoundingClientRect() ?? null;
    if (active === null || box === null || box.width <= 0) {
      pill.style.opacity = "0";
      return;
    }
    const frame = slidingPillFrame(strip.getBoundingClientRect(), box, clipOf(active, strip));
    if (!placed) pill.dataset.initializing = "true";
    pill.style.opacity = "1";
    pill.style.width = `${frame.width}px`;
    pill.style.height = `${frame.height}px`;
    pill.style.transform = `translate3d(${frame.left}px, ${frame.top}px, 0)`;
    if (!placed) {
      // Land before the transition applies, so mount is never a slide-in.
      void pill.getBoundingClientRect();
      delete pill.dataset.initializing;
      placed = true;
    }
  });
}

/**
 * Puts the shape where `frame` says, at `scale` of the destination width.
 *
 * The outer box is always the destination tab — its left edge carried by
 * `translate3d`, its width final — and the inner surface is scaled to cover the
 * start width. Both properties are animations the compositor owns, which is what
 * keeps the switch moving while the timeline below is still rendering.
 */
function placeShape(
  shape: HTMLElement,
  inner: HTMLElement,
  frame: TabShapeFrame,
  width: number,
  left: number,
  scale: number,
): void {
  shape.style.top = `${frame.top}px`;
  shape.style.width = `${width}px`;
  shape.style.height = `${frame.height}px`;
  shape.style.transform = `translate3d(${left}px, 0, 0)`;
  inner.style.transform = `scaleX(${scale})`;
  shape.dataset.clipStart = frame.clipStart ? "true" : "false";
  shape.dataset.clipEnd = frame.clipEnd ? "true" : "false";
}

/**
 * How much to stretch the surface to cover the tab the shape came from.
 *
 * Clamped: a 26px tab standing in for a 200px one would thicken the 1px border
 * four times over, which reads as a glitch rather than a stretch.
 */
function startScale(fromWidth: number, toWidth: number): number {
  if (toWidth <= 0) return 1;
  return Math.min(1.4, Math.max(0.7, fromWidth / toWidth));
}

/**
 * The surface leaves with the tab at once and settles to the new tab's width a
 * beat later.
 *
 * Only the width is delayed. Delaying the move instead while the width shrinks
 * makes the leading edge back up before it travels — a pinch, which is what the
 * first cut of this did and what the frames showed.
 */
function arrow(shape: HTMLElement, inner: HTMLElement): void {
  shape.style.transitionDelay = "0ms";
  inner.style.transitionDelay = `${TRAILING_EDGE_DELAY_MS}ms`;
}

/** Sit where the previous shape sat, then let the transitions carry it across. */
function parkThenSlide(
  shape: HTMLElement,
  inner: HTMLElement,
  replay: { from: TabShapeFrame },
  to: TabShapeFrame,
): void {
  shape.dataset.instant = "true";
  placeShape(shape, inner, to, to.width, replay.from.left, startScale(replay.from.width, to.width));
  // Commit the start value, or the two writes collapse and nothing animates.
  void shape.getBoundingClientRect();
  delete shape.dataset.instant;
  arrow(shape, inner);
  placeShape(shape, inner, to, to.width, to.left, 1);
}

function snap(shape: HTMLElement, inner: HTMLElement, frame: TabShapeFrame): void {
  shape.dataset.instant = "true";
  placeShape(shape, inner, frame, frame.width, frame.left, 1);
  void shape.getBoundingClientRect();
  delete shape.dataset.instant;
}

function trackTabShape(row: HTMLElement, shape: HTMLElement, inner: HTMLElement): () => void {
  // `stripWidth` rides along because the right edge is written as a distance
  // from it: a pane that narrows under the same tab leaves the frame identical
  // and the shape hanging off the edge unless that is compared too.
  let placed: { frame: TabShapeFrame; tab: Element; stripWidth: number } | null = null;
  /** The slide currently running, kept so its frames cost no layout at all. */
  let running: SlideMemory | null = null;

  const hide = () => {
    shape.dataset.hidden = "true";
    shape.dataset.ready = "false";
    delete shape.dataset.clipStart;
    delete shape.dataset.clipEnd;
    placed = null;
    // The remembered frame stays: a strip that mounts before its conversations
    // resolve is hidden for a beat, and forgetting the old position there is what
    // would turn the switch that follows back into a jump.
  };

  return observeStrip(
    row,
    () => {
      const tab = row.querySelector<HTMLElement>(ACTIVE);
      // While a slide is running under an unchanged tab there is nothing to
      // measure, and every measurement here would be a forced layout on a main
      // thread that is busy rendering the conversation being switched to.
      if (tab !== null && tab === placed?.tab && running !== null && slideAt(running, performance.now()) !== null) {
        return;
      }
      const box = tab?.getBoundingClientRect() ?? null;
      if (tab === null || box === null || box.width <= 0) {
        hide();
        return;
      }
      const clip = clipOf(tab, row);
      const area = row.getBoundingClientRect();
      if (row.clientWidth <= 0) {
        hide();
        return;
      }
      const frame = tabShapeFrame(
        { left: area.left, top: area.top, bottom: area.bottom },
        box,
        clip,
      );
      if (frame.width < 6 || frame.height <= 0) {
        hide();
        return;
      }

      // A change under the same tab is the strip moving, not a switch: resize,
      // scroll, a title landing. Those must not slide.
      const sameTab = placed !== null && placed.tab === tab;
      const strip = { left: area.left, width: row.clientWidth };
      // Nothing moved: leave the transitions alone. Writing the same frame again
      // under `data-instant` would cancel a slide that is still in flight.
      if (
        sameTab &&
        placed !== null &&
        Math.abs(placed.stripWidth - strip.width) < 0.5 &&
        sameFrame(placed.frame, frame)
      ) {
        return;
      }
      const replay = sameTab ? null : tabShapeReplay(previousShape, frame, strip, performance.now());
      delete shape.dataset.hidden;
      shape.dataset.ready = "true";
      let slide: SlideMemory | null = null;
      running = null;
      if (replay === null) {
        snap(shape, inner, frame);
      } else {
        parkThenSlide(shape, inner, replay, frame);
        const timing = timingOf(shape);
        if (timing !== null) {
          slide = {
            from: replay.from,
            to: frame,
            startedAt: performance.now(),
            duration: timing.duration,
            delay: TRAILING_EDGE_DELAY_MS,
            easing: timing.easing,
          };
          running = slide;
        }
      }

      placed = { frame, tab, stripWidth: strip.width };
      previousShape = { frame, stripLeft: strip.left, stripWidth: strip.width, slide };
    },
    TAB_PILL,
  );
}

/**
 * Refs for a pill strip and its pill, tracked from the moment both are in the DOM.
 *
 * Callback refs rather than an effect: a strip is not always rendered — a narrow
 * pane swaps it for a chip menu and back — and a pill that was never wired to
 * the new element would leave the selection unmarked.
 */
export function useSlidingPill<T extends HTMLElement = HTMLDivElement>() {
  const bar = useRef<T | null>(null);
  const thumb = useRef<HTMLSpanElement | null>(null);
  const tracked = useRef<{ bar: HTMLElement; stop: () => void } | null>(null);

  const connect = useCallback(() => {
    const strip = bar.current;
    const pill = thumb.current;
    if (strip === null || pill === null) return;
    // Both refs report the same commit; only the first one sets up.
    if (tracked.current?.bar === strip) return;
    tracked.current?.stop();
    tracked.current = { bar: strip, stop: trackPill(strip, pill) };
  }, []);

  const disconnect = useCallback(() => {
    tracked.current?.stop();
    tracked.current = null;
  }, []);

  const stripRef = useCallback(
    (node: T | null) => {
      bar.current = node;
      if (node === null) disconnect();
      else connect();
    },
    [connect, disconnect],
  );

  const pillRef = useCallback(
    (node: HTMLSpanElement | null) => {
      thumb.current = node;
      if (node !== null) connect();
    },
    [connect],
  );

  return { strip: stripRef, pill: pillRef };
}

/**
 * The tab shape for the strip it is rendered into.
 *
 * Rendered as a child of the strip, which must be `relative`: the shape hangs
 * from the selected `[data-active="true"]` tab to the strip's own bottom edge.
 */
export function useTabShape<T extends HTMLElement = HTMLSpanElement>() {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    const shape = ref.current;
    const row = shape?.parentElement;
    const inner = shape?.firstElementChild;
    if (shape === null || row === null || row === undefined) return;
    if (!(inner instanceof HTMLElement)) return;
    return trackTabShape(row, shape, inner);
  }, []);
  return ref;
}
