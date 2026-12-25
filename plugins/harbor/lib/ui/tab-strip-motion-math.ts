/**
 * Pure geometry, Bezier timing, 3-piece WAAPI keyframe generation, scroll reveal,
 * and cross-remount replay math for Harbor tab strips.
 */

export const TAB_SHAPE_DURATION_MS = 190;
export const TAB_SHAPE_TRAILING_DELAY_MS = 55;
export const TAB_SHAPE_EASING: Bezier = [0.35, 0.75, 0.35, 1];
export const TAB_SHAPE_BODY_BASE_WIDTH = 100;
export const TAB_SHAPE_CAP_OVERLAP_PX = 2;
export const SCROLL_REVEAL_PADDING_PX = 10;

const REMOUNT_STALE_MS = 1500;

export interface Box {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface Clip {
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

/** A cubic-bezier easing as its four control points. */
export type Bezier = readonly [number, number, number, number];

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
 * Snaps `top` and `height` to integer CSS pixels so the 1px top border stays
 * crisp on 1x displays while the bottom still sits flush over the strip hairline.
 */
export function tabShapeFrame(
  row: { readonly left: number; readonly top: number; readonly bottom: number },
  active: Box,
  clip: Clip | null = null,
): TabShapeFrame {
  const { start, end, clipStart, clipEnd } = span(active, clip);
  const top = Math.max(0, Math.round(active.top - row.top));
  const rowHeight = Math.max(0, Math.round(row.bottom - row.top));
  return {
    left: start - row.left,
    top,
    height: Math.max(0, rowHeight - top),
    width: Math.max(0, end - start),
    clipStart,
    clipEnd,
  };
}

function span(
  active: Box,
  clip: Clip | null,
): { start: number; end: number; clipStart: boolean; clipEnd: boolean } {
  if (clip === null) {
    return {
      start: active.left,
      end: active.left + active.width,
      clipStart: false,
      clipEnd: false,
    };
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

/**
 * Leading edge departs immediately while trailing edge follows after a
 * distance-scaled delay, producing fluid browser-tab stretch without pinching.
 */
export function tabEdgeDelays(
  from: Pick<TabShapeFrame, "left" | "width">,
  to: Pick<TabShapeFrame, "left" | "width">,
  maxDelayMs = TAB_SHAPE_TRAILING_DELAY_MS,
): { readonly leftDelay: number; readonly rightDelay: number } {
  const leftDelta = to.left - from.left;
  const rightDelta = to.left + to.width - (from.left + from.width);
  const dist = Math.max(Math.abs(leftDelta), Math.abs(rightDelta));
  const scaled = Math.min(maxDelayMs, Math.round(dist * 0.45));

  if (leftDelta > 0.5 && rightDelta > 0.5) {
    return { leftDelay: scaled, rightDelay: 0 };
  }
  if (leftDelta < -0.5 && rightDelta < -0.5) {
    return { leftDelay: 0, rightDelay: scaled };
  }
  return { leftDelay: 0, rightDelay: 0 };
}

/**
 * The slide in flight, shared across optimistic click launch and host header
 * remounts so `newAnim.startTime = oldAnim.startTime` continues smoothly.
 */
export interface SlideMemory {
  readonly from: TabShapeFrame;
  readonly to: TabShapeFrame;
  readonly startedAt: number;
  /** Document timeline startTime from WAAPI for exact 0px remount handoff. */
  timelineStartTime: number | null;
  readonly duration: number;
  readonly leftDelay: number;
  readonly rightDelay: number;
  readonly easing: Bezier;
}

/** `y` of the eased curve at linear time `x`, by bisecting the bezier. */
export function easedProgress(x: number, [x1, y1, x2, y2]: Bezier): number {
  const t = Math.min(1, Math.max(0, x));
  if (t === 0 || t === 1) return t;
  const bezier = (u: number, a: number, b: number) =>
    3 * a * u * (1 - u) ** 2 + 3 * b * u ** 2 * (1 - u) + u ** 3;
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
 * Independent leading/trailing edge positions at `elapsedMs` from slide start.
 */
export function slideEdgesAt(
  slide: SlideMemory,
  elapsedMs: number,
): { readonly left: number; readonly right: number; readonly width: number } | null {
  const total = slide.duration + Math.max(slide.leftDelay, slide.rightDelay);
  if (elapsedMs < 0 || elapsedMs > total) return null;
  const progress = (delay: number) => {
    if (slide.duration <= 0) return elapsedMs >= delay ? 1 : 0;
    const t = (elapsedMs - delay) / slide.duration;
    return t <= 0 ? 0 : easedProgress(t, slide.easing);
  };
  const leftP = progress(slide.leftDelay);
  const rightP = progress(slide.rightDelay);
  const left = slide.from.left + (slide.to.left - slide.from.left) * leftP;
  const fromRight = slide.from.left + slide.from.width;
  const toRight = slide.to.left + slide.to.width;
  const rawRight = fromRight + (toRight - fromRight) * rightP;
  const right = Math.max(left, rawRight);
  return { left, right, width: right - left };
}

/**
 * Visual left and width at absolute timestamp `now`, or `null` once finished.
 */
export function slideAt(
  slide: SlideMemory,
  now: number,
): { readonly left: number; readonly width: number } | null {
  const edges = slideEdgesAt(slide, now - slide.startedAt);
  return edges === null ? null : { left: edges.left, width: edges.width };
}

/**
 * Compositor `transform` strings for the 3-piece shape (`capStart`, `capEnd`, `body`).
 *
 * For normal widths (`>= 2 * capWidth`), `capStart` and `capEnd` translate purely
 * without scaling so 1px vertical borders and radial-gradient concave fillets stay
 * undistorted; only the flat center `body` scales horizontally between them.
 */
export function pieceTransforms(
  left: number,
  width: number,
  curve: number,
  capWidth: number,
  bodyBaseWidth = TAB_SHAPE_BODY_BASE_WIDTH,
): { readonly capStart: string; readonly capEnd: string; readonly body: string } {
  const safeWidth = Math.max(0, width);
  if (safeWidth >= 2 * capWidth) {
    const bodyLeft = left + curve;
    const bodyWidth = Math.max(0, safeWidth - 2 * curve);
    const bodyScale = bodyBaseWidth > 0 ? bodyWidth / bodyBaseWidth : 0;
    return {
      capStart: `translate3d(${left.toFixed(2)}px, 0, 0)`,
      capEnd: `translate3d(${(left + safeWidth - capWidth).toFixed(2)}px, 0, 0)`,
      body: `translate3d(${bodyLeft.toFixed(2)}px, 0, 0) scaleX(${bodyScale.toFixed(5)})`,
    };
  }
  const half = safeWidth / 2;
  const capScale = capWidth > 0 ? Math.max(0, Math.min(1, half / capWidth)) : 0;
  return {
    capStart: `translate3d(${left.toFixed(2)}px, 0, 0) scaleX(${capScale.toFixed(5)})`,
    capEnd: `translate3d(${(left + half).toFixed(2)}px, 0, 0) scaleX(${capScale.toFixed(5)})`,
    body: `translate3d(${(left + half).toFixed(2)}px, 0, 0) scaleX(0)`,
  };
}

/**
 * Pre-sampled compositor-only WAAPI keyframes for the 3 shape pieces.
 */
export function buildTabShapeKeyframes(
  slide: SlideMemory,
  curve: number,
  capWidth: number,
  bodyBaseWidth = TAB_SHAPE_BODY_BASE_WIDTH,
  steps = 28,
): {
  readonly capStart: Keyframe[];
  readonly capEnd: Keyframe[];
  readonly body: Keyframe[];
  readonly totalDuration: number;
} {
  const totalDuration = Math.max(1, slide.duration + Math.max(slide.leftDelay, slide.rightDelay));
  const count = Math.max(2, steps);
  const capStart: Keyframe[] = [];
  const capEnd: Keyframe[] = [];
  const body: Keyframe[] = [];

  for (let i = 0; i <= count; i += 1) {
    const fraction = i / count;
    const elapsed = fraction * totalDuration;
    let left: number;
    let width: number;
    if (i === 0) {
      left = slide.from.left;
      width = slide.from.width;
    } else if (i === count) {
      left = slide.to.left;
      width = slide.to.width;
    } else {
      const edges = slideEdgesAt(slide, elapsed);
      left = edges?.left ?? slide.to.left;
      width = edges?.width ?? slide.to.width;
    }
    const transforms = pieceTransforms(left, width, curve, capWidth, bodyBaseWidth);
    capStart.push({ transform: transforms.capStart, offset: fraction });
    capEnd.push({ transform: transforms.capEnd, offset: fraction });
    body.push({ transform: transforms.body, offset: fraction });
  }

  return { capStart, capEnd, body, totalDuration };
}

/**
 * Minimal horizontal scroll adjustment needed to reveal a tab inside a scroll
 * strip with room for its concave fillets, or `null` when already visible.
 */
export function computeRevealScrollLeft(
  scroller: { readonly scrollLeft: number; readonly scrollWidth: number; readonly clientWidth: number },
  tab: { readonly offsetLeft: number; readonly offsetWidth: number },
  paddingPx = SCROLL_REVEAL_PADDING_PX,
): number | null {
  if (
    scroller.clientWidth <= 0 ||
    tab.offsetWidth <= 0 ||
    scroller.scrollWidth <= scroller.clientWidth + 1
  ) {
    return null;
  }
  const maxScroll = Math.max(0, scroller.scrollWidth - scroller.clientWidth);
  const current = Math.max(0, Math.min(maxScroll, scroller.scrollLeft));

  let target: number;
  if (tab.offsetWidth + 2 * paddingPx >= scroller.clientWidth) {
    target = Math.max(0, Math.min(maxScroll, tab.offsetLeft - paddingPx));
  } else if (tab.offsetLeft < current + paddingPx) {
    target = Math.max(0, tab.offsetLeft - paddingPx);
  } else if (tab.offsetLeft + tab.offsetWidth > current + scroller.clientWidth - paddingPx) {
    target = Math.min(maxScroll, tab.offsetLeft + tab.offsetWidth - scroller.clientWidth + paddingPx);
  } else {
    return null;
  }

  if (Math.abs(target - current) < 1) return null;
  return target;
}

export interface TabShapeMemory {
  readonly frame: TabShapeFrame;
  readonly stripLeft: number;
  readonly stripTop?: number;
  readonly stripWidth: number;
  readonly scopeKey: string | null;
  readonly targetTabId: string | null;
  /** Set while a slide is in flight, so the next mount can continue or interrupt it. */
  readonly slide: SlideMemory | null;
  /** Timestamp when the previous strip unmounted, used to discard stale replays. */
  readonly unmountedAt: number | null;
}

export function sameTabShapeFrame(a: TabShapeFrame, b: TabShapeFrame): boolean {
  return (
    Math.abs(a.left - b.left) < 0.5 &&
    Math.abs(a.width - b.width) < 0.5 &&
    Math.abs(a.top - b.top) < 0.5 &&
    Math.abs(a.height - b.height) < 0.5
  );
}

export type TabShapeReplayResult =
  | { readonly kind: "continue"; readonly slide: SlideMemory; readonly elapsed: number }
  | { readonly kind: "slide"; readonly from: TabShapeFrame };

/**
 * Decides what a freshly mounted shape should do: continue an optimistic slide
 * launched before header remount, start a fresh slide from `previous`, or snap.
 */
export function tabShapeReplay(
  previous: TabShapeMemory | null,
  frame: TabShapeFrame,
  strip: { readonly left: number; readonly top?: number; readonly width: number },
  now: number,
  options?: {
    readonly scopeKey?: string | null;
    readonly activeTabId?: string | null;
    readonly timelineNow?: number | null;
  },
): TabShapeReplayResult | null {
  if (previous === null) return null;
  const expectedScope = options?.scopeKey ?? null;
  if (previous.scopeKey !== expectedScope) return null;
  if (Math.abs(previous.stripLeft - strip.left) > 8) return null;
  if (
    strip.top !== undefined &&
    previous.stripTop !== undefined &&
    Math.abs(previous.stripTop - strip.top) > 8
  ) {
    return null;
  }
  if (previous.unmountedAt !== null && now - previous.unmountedAt > REMOUNT_STALE_MS) {
    return null;
  }

  if (previous.slide !== null) {
    const timelineNow =
      options?.timelineNow !== undefined
        ? options.timelineNow
        : typeof document !== "undefined" && typeof document.timeline?.currentTime === "number"
          ? document.timeline.currentTime
          : null;
    const elapsed =
      previous.slide.timelineStartTime !== null && timelineNow !== null
        ? timelineNow - previous.slide.timelineStartTime
        : 0;
    const total =
      previous.slide.duration + Math.max(previous.slide.leftDelay, previous.slide.rightDelay);

    if (
      options?.activeTabId !== undefined &&
      options.activeTabId !== null &&
      previous.targetTabId === options.activeTabId &&
      sameTabShapeFrame(previous.frame, frame)
    ) {
      if (elapsed >= 0 && elapsed < total) {
        return { kind: "continue", slide: previous.slide, elapsed };
      }
      return null;
    }

    const live = slideEdgesAt(previous.slide, elapsed);
    const from =
      live === null
        ? previous.frame
        : { ...previous.frame, left: live.left, width: live.width };
    if (from.left < -1) return null;
    if (from.left + from.width > strip.width + 1) return null;
    if (sameTabShapeFrame(from, frame)) return null;
    return { kind: "slide", from };
  }

  if (previous.frame.left < -1) return null;
  if (previous.frame.left + previous.frame.width > strip.width + 1) return null;
  if (sameTabShapeFrame(previous.frame, frame)) return null;
  return { kind: "slide", from: previous.frame };
}
