import { type RefObject, useCallback, useLayoutEffect, useRef } from "react";

import {
  type Clip,
  type SlideMemory,
  type TabShapeFrame,
  type TabShapeMemory,
  buildTabShapeKeyframes,
  computeRevealScrollLeft,
  pieceTransforms,
  sameTabShapeFrame,
  SCROLL_REVEAL_PADDING_PX,
  slidingPillFrame,
  slideEdgesAt,
  TAB_SHAPE_BODY_BASE_WIDTH,
  TAB_SHAPE_CAP_OVERLAP_PX,
  TAB_SHAPE_DURATION_MS,
  TAB_SHAPE_EASING,
  tabEdgeDelays,
  tabShapeFrame,
  tabShapeReplay,
} from "../lib/ui/tab-strip-motion-math.ts";

export {
  buildTabShapeKeyframes,
  computeRevealScrollLeft,
  easedProgress,
  pieceTransforms,
  SCROLL_REVEAL_PADDING_PX,
  slideAt,
  slideEdgesAt,
  slidingPillFrame,
  TAB_SHAPE_BODY_BASE_WIDTH,
  TAB_SHAPE_CAP_OVERLAP_PX,
  TAB_SHAPE_DURATION_MS,
  TAB_SHAPE_EASING,
  TAB_SHAPE_TRAILING_DELAY_MS,
  tabEdgeDelays,
  tabShapeFrame,
  tabShapeReplay,
  type Bezier,
  type SlideMemory,
  type SlidingPillFrame,
  type TabShapeFrame,
  type TabShapeMemory,
  type TabShapeReplayResult,
} from "../lib/ui/tab-strip-motion-math.ts";

/** Rendered inside `SegmentedBar`; all items are `flex-1` so only transform animates. */
export const SLIDING_PILL_CLASS =
  "pointer-events-none absolute top-0 left-0 z-0 rounded-md opacity-0 transition-[transform] duration-[250ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none data-[initializing=true]:transition-none";

const SAVED_SCROLL_MAX_ENTRIES = 64;
const ACTIVE = '[data-active="true"]';
const TAB_PILL = "[data-tab-pill]";
const SCROLLER = "[data-harbor-scroll-strip]";

let previousShape: TabShapeMemory | null = null;
const savedScrollByScope = new Map<string, number>();

function rememberScroll(scopeKey: string | null | undefined, scrollLeft: number): void {
  if (!scopeKey) return;
  if (savedScrollByScope.has(scopeKey)) savedScrollByScope.delete(scopeKey);
  savedScrollByScope.set(scopeKey, scrollLeft);
  if (savedScrollByScope.size > SAVED_SCROLL_MAX_ENTRIES) {
    const oldest = savedScrollByScope.keys().next().value;
    if (oldest !== undefined) savedScrollByScope.delete(oldest);
  }
}

type SyncReason = "mount" | "scroll" | "resize" | "mutation" | "verify";

/**
 * Runs `sync` on mount and whenever geometry or selection changes, tagging the
 * trigger so running slides skip layout reads on benign mutations while never
 * missing genuine row resizes or scrolls.
 */
function observeStrip(
  strip: HTMLElement,
  sync: (reason: SyncReason, resizedRow: boolean) => void,
  parts: string | null = null,
): () => void {
  let frame = 0;
  let pendingReason: SyncReason = "mutation";
  let pendingRowResize = false;
  let lastRowWidth: number | null = null;

  const schedule = (reason: SyncReason, resizedRow = false) => {
    watchParts();
    if (reason === "scroll") pendingReason = "scroll";
    else if (reason === "resize" && pendingReason !== "scroll") pendingReason = "resize";
    if (resizedRow) pendingRowResize = true;
    if (frame !== 0) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const r = pendingReason;
      const rr = pendingRowResize;
      pendingReason = "mutation";
      pendingRowResize = false;
      sync(r, rr);
    });
  };

  const watched = new Set<Element>();
  const sizes = new ResizeObserver((entries) => {
    let rowResized = false;
    for (const entry of entries) {
      if (entry.target === strip) {
        const w = entry.contentRect.width;
        if (lastRowWidth === null) {
          lastRowWidth = w;
        } else if (Math.abs(w - lastRowWidth) > 0.5) {
          lastRowWidth = w;
          rowResized = true;
        }
      }
    }
    schedule("resize", rowResized);
  });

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
  sync("mount", false);

  const mutations = new MutationObserver(() => schedule("mutation", false));
  mutations.observe(strip, {
    attributes: true,
    attributeFilter: ["data-active"],
    childList: true,
    subtree: true,
  });

  const onScroll = () => schedule("scroll", false);
  strip.addEventListener("scroll", onScroll, true);

  return () => {
    if (frame !== 0) cancelAnimationFrame(frame);
    sizes.disconnect();
    mutations.disconnect();
    strip.removeEventListener("scroll", onScroll, true);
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
      void pill.getBoundingClientRect();
      delete pill.dataset.initializing;
      placed = true;
    }
  });
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function toMs(value: CSSNumberish | null | undefined): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return null;
}

function findTabById(row: HTMLElement, tabId: string): HTMLElement | null {
  for (const el of row.querySelectorAll<HTMLElement>(TAB_PILL)) {
    if (el.dataset.tabId === tabId) return el;
  }
  return null;
}

function readShapeMetrics(capStart: HTMLElement, body: HTMLElement): {
  curve: number;
  capWidth: number;
  bodyBaseWidth: number;
} {
  const capWidth = Number.parseFloat(getComputedStyle(capStart).width) || 10;
  const curve = Math.max(0, capWidth - TAB_SHAPE_CAP_OVERLAP_PX);
  const bodyBaseWidth = body.offsetWidth || TAB_SHAPE_BODY_BASE_WIDTH;
  return { curve, capWidth, bodyBaseWidth };
}

function placePieces(
  shape: HTMLElement,
  body: HTMLElement,
  capStart: HTMLElement,
  capEnd: HTMLElement,
  frame: TabShapeFrame,
  curve: number,
  capWidth: number,
  bodyBaseWidth: number,
): void {
  shape.style.top = `${frame.top}px`;
  shape.style.height = `${frame.height}px`;
  shape.dataset.clipStart = frame.clipStart ? "true" : "false";
  shape.dataset.clipEnd = frame.clipEnd ? "true" : "false";
  const transforms = pieceTransforms(frame.left, frame.width, curve, capWidth, bodyBaseWidth);
  capStart.style.transform = transforms.capStart;
  capEnd.style.transform = transforms.capEnd;
  body.style.transform = transforms.body;
}

export interface TabShapeController {
  /**
   * Optimistically launch the tab slide synchronously on click before host navigation.
   * Resolves once the WAAPI animation commits to the compositor (`anim.ready`), or
   * returns `null` when no animation was started.
   */
  slideToTab(tabId: string): Promise<void> | null;
}

function trackTabShape(
  row: HTMLElement,
  shape: HTMLElement,
  body: HTMLElement,
  capStart: HTMLElement,
  capEnd: HTMLElement,
  scopeKey: string | null,
  activeTabIdRef: RefObject<string | null>,
  controllerRef?: RefObject<TabShapeController | null>,
): () => void {
  let placed: { frame: TabShapeFrame; tab: Element; stripWidth: number } | null = null;
  let running: { slide: SlideMemory; anims: Animation[] } | null = null;
  let dirtyDuringSlide = false;
  let expectedScrollLeft: number | null = null;
  let optimisticTab: HTMLElement | null = null;
  let scrollSavedOnMount = false;

  const scroller = row.querySelector<HTMLElement>(SCROLLER);
  if (scroller !== null && scopeKey !== null) {
    const saved = savedScrollByScope.get(scopeKey);
    if (saved !== undefined) {
      const prevScroll = scroller.scrollLeft;
      scroller.scrollLeft = saved;
      if (Math.abs(scroller.scrollLeft - prevScroll) >= 0.5) {
        expectedScrollLeft = scroller.scrollLeft;
      }
      scrollSavedOnMount = true;
    }
  }

  const cancelRunning = () => {
    if (running === null) return;
    for (const anim of running.anims) anim.cancel();
    running = null;
  };

  const revealInScroller = (tab: HTMLElement): boolean => {
    if (scroller === null || !scroller.contains(tab)) return false;
    const scrollerBox = scroller.getBoundingClientRect();
    const tabBox = tab.getBoundingClientRect();
    if (scrollerBox.width <= 0 || tabBox.width <= 0) return false;
    const offsetLeft = scroller.scrollLeft + (tabBox.left - scrollerBox.left);
    const nextScroll = computeRevealScrollLeft(
      {
        scrollLeft: scroller.scrollLeft,
        scrollWidth: scroller.scrollWidth,
        clientWidth: scroller.clientWidth,
      },
      { offsetLeft, offsetWidth: tabBox.width },
      SCROLL_REVEAL_PADDING_PX,
    );
    if (nextScroll === null) return false;
    scroller.scrollLeft = nextScroll;
    expectedScrollLeft = scroller.scrollLeft;
    rememberScroll(scopeKey, scroller.scrollLeft);
    return true;
  };

  const launchWaapi = (
    slide: SlideMemory,
    curve: number,
    capWidth: number,
    bodyBaseWidth: number,
  ): Promise<void> | null => {
    if (prefersReducedMotion() || typeof body.animate !== "function") return null;
    const { capStart: csKf, capEnd: ceKf, body: bKf, totalDuration } = buildTabShapeKeyframes(
      slide,
      curve,
      capWidth,
      bodyBaseWidth,
    );
    const options: KeyframeAnimationOptions = {
      duration: totalDuration,
      easing: "linear",
      fill: "none",
    };
    const anims = [
      body.animate(bKf, options),
      capStart.animate(csKf, options),
      capEnd.animate(ceKf, options),
    ];
    if (slide.timelineStartTime !== null) {
      for (const anim of anims) anim.startTime = slide.timelineStartTime;
    }
    const leadAnim = anims[0];
    const readyPromise = Promise.all(anims.map((anim) => anim.ready)).then(() => {
      if (slide.timelineStartTime === null && leadAnim !== undefined) {
        const st = toMs(leadAnim.startTime);
        if (st !== null) slide.timelineStartTime = st;
      }
    });
    void readyPromise.catch(() => {});
    const current = { slide, anims };
    running = current;
    void Promise.all(anims.map((anim) => anim.finished))
      .then(() => {
        if (running !== current) return;
        running = null;
        optimisticTab = null;
        if (dirtyDuringSlide) {
          dirtyDuringSlide = false;
          sync("verify", false);
        }
      })
      .catch(() => {});
    return readyPromise;
  };

  const currentLiveFrame = (fallback: TabShapeFrame | null): TabShapeFrame | null => {
    if (running !== null) {
      const leadAnim = running.anims[0];
      const elapsed =
        toMs(leadAnim?.currentTime) ?? performance.now() - running.slide.startedAt;
      const live = slideEdgesAt(running.slide, elapsed);
      if (live !== null) {
        return { ...running.slide.to, left: live.left, width: live.width };
      }
    }
    return fallback;
  };

  const hide = () => {
    cancelRunning();
    shape.dataset.hidden = "true";
    shape.dataset.ready = "false";
    delete shape.dataset.clipStart;
    delete shape.dataset.clipEnd;
    placed = null;
  };

  const sync = (reason: SyncReason, resizedRow: boolean) => {
    if (reason === "scroll" && scroller !== null) {
      if (
        !resizedRow &&
        expectedScrollLeft !== null &&
        Math.abs(scroller.scrollLeft - expectedScrollLeft) < 1
      ) {
        expectedScrollLeft = null;
        return;
      }
      expectedScrollLeft = null;
      rememberScroll(scopeKey, scroller.scrollLeft);
    }

    const activeDomTab = row.querySelector<HTMLElement>(ACTIVE);
    const tab = optimisticTab?.isConnected ? optimisticTab : activeDomTab;

    // While a slide is running and neither the strip row nor the active tab
    // changed, skip forced layout reads so the main thread stays clear for the
    // incoming timeline. Genuine row resizes and manual scrolls cancel & snap.
    if (running !== null) {
      const shouldSkip =
        (reason === "mutation" || (reason === "resize" && !resizedRow)) &&
        tab !== null &&
        tab === placed?.tab;
      if (shouldSkip) {
        dirtyDuringSlide = true;
        return;
      }
      if (reason === "scroll" || resizedRow) {
        cancelRunning();
      }
    }

    if (tab === null) {
      hide();
      return;
    }

    const hadPlaced = placed !== null;
    const sameTab = placed !== null && placed.tab === tab;
    if ((!hadPlaced || (!sameTab && optimisticTab === null)) && reason !== "scroll") {
      revealInScroller(tab);
      if (scroller !== null && !scrollSavedOnMount) {
        rememberScroll(scopeKey, scroller.scrollLeft);
        scrollSavedOnMount = true;
      }
    }

    const box = tab.getBoundingClientRect();
    if (box.width <= 0) {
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

    const strip = { left: area.left, width: row.clientWidth };
    if (
      sameTab &&
      placed !== null &&
      Math.abs(placed.stripWidth - strip.width) < 0.5 &&
      sameTabShapeFrame(placed.frame, frame)
    ) {
      return;
    }

    const { curve, capWidth, bodyBaseWidth } = readShapeMetrics(capStart, body);
    const liveFrom = running !== null ? currentLiveFrame(placed?.frame ?? null) : null;

    delete shape.dataset.hidden;
    shape.dataset.ready = "true";

    let slide: SlideMemory | null = null;
    if (sameTab || reason === "scroll" || resizedRow) {
      cancelRunning();
      placePieces(shape, body, capStart, capEnd, frame, curve, capWidth, bodyBaseWidth);
    } else if (liveFrom !== null && !sameTabShapeFrame(liveFrom, frame)) {
      cancelRunning();
      const delays = tabEdgeDelays(liveFrom, frame);
      slide = {
        from: liveFrom,
        to: frame,
        startedAt: performance.now(),
        timelineStartTime: null,
        duration: TAB_SHAPE_DURATION_MS,
        leftDelay: delays.leftDelay,
        rightDelay: delays.rightDelay,
        easing: TAB_SHAPE_EASING,
      };
      placePieces(shape, body, capStart, capEnd, frame, curve, capWidth, bodyBaseWidth);
      launchWaapi(slide, curve, capWidth, bodyBaseWidth);
    } else {
      const replay = tabShapeReplay(previousShape, frame, strip, performance.now(), {
        scopeKey,
        activeTabId: tab.dataset.tabId ?? activeTabIdRef.current ?? null,
      });
      cancelRunning();
      placePieces(shape, body, capStart, capEnd, frame, curve, capWidth, bodyBaseWidth);
      if (replay?.kind === "continue") {
        slide = replay.slide;
        launchWaapi(slide, curve, capWidth, bodyBaseWidth);
      } else if (replay?.kind === "slide") {
        const delays = tabEdgeDelays(replay.from, frame);
        slide = {
          from: replay.from,
          to: frame,
          startedAt: performance.now(),
          timelineStartTime: null,
          duration: TAB_SHAPE_DURATION_MS,
          leftDelay: delays.leftDelay,
          rightDelay: delays.rightDelay,
          easing: TAB_SHAPE_EASING,
        };
        launchWaapi(slide, curve, capWidth, bodyBaseWidth);
      }
    }

    placed = { frame, tab, stripWidth: strip.width };
    previousShape = {
      frame,
      stripLeft: strip.left,
      stripWidth: strip.width,
      scopeKey,
      targetTabId: tab.dataset.tabId ?? activeTabIdRef.current ?? null,
      slide,
      unmountedAt: null,
    };
  };

  if (controllerRef !== undefined) {
    controllerRef.current = {
      slideToTab(tabId: string): Promise<void> | null {
        const tab = findTabById(row, tabId);
        if (tab === null || row.clientWidth <= 0) return null;

        const fromFrame = currentLiveFrame(placed?.frame ?? previousShape?.frame ?? null);
        revealInScroller(tab);

        const box = tab.getBoundingClientRect();
        const area = row.getBoundingClientRect();
        if (box.width <= 0) return null;
        const frame = tabShapeFrame(
          { left: area.left, top: area.top, bottom: area.bottom },
          box,
          clipOf(tab, row),
        );
        if (frame.width < 6 || frame.height <= 0) return null;

        const { curve, capWidth, bodyBaseWidth } = readShapeMetrics(capStart, body);
        delete shape.dataset.hidden;
        shape.dataset.ready = "true";
        cancelRunning();
        placePieces(shape, body, capStart, capEnd, frame, curve, capWidth, bodyBaseWidth);

        let slide: SlideMemory | null = null;
        let ready: Promise<void> | null = null;
        if (fromFrame !== null && !sameTabShapeFrame(fromFrame, frame)) {
          const delays = tabEdgeDelays(fromFrame, frame);
          slide = {
            from: fromFrame,
            to: frame,
            startedAt: performance.now(),
            timelineStartTime: null,
            duration: TAB_SHAPE_DURATION_MS,
            leftDelay: delays.leftDelay,
            rightDelay: delays.rightDelay,
            easing: TAB_SHAPE_EASING,
          };
          ready = launchWaapi(slide, curve, capWidth, bodyBaseWidth);
          if (ready === null) slide = null;
        }

        optimisticTab = tab;
        placed = { frame, tab, stripWidth: row.clientWidth };
        previousShape = {
          frame,
          stripLeft: area.left,
          stripWidth: row.clientWidth,
          scopeKey,
          targetTabId: tabId,
          slide,
          unmountedAt: null,
        };
        return ready;
      },
    };
  }

  const stopObserving = observeStrip(row, sync, TAB_PILL);

  return () => {
    stopObserving();
    if (scroller !== null) rememberScroll(scopeKey, scroller.scrollLeft);
    if (running !== null) {
      const leadAnim = running.anims[0];
      const st = toMs(leadAnim?.startTime);
      if (st !== null) running.slide.timelineStartTime = st;
      cancelRunning();
    }
    if (previousShape !== null && previousShape.scopeKey === scopeKey) {
      previousShape = { ...previousShape, unmountedAt: performance.now() };
    }
    if (controllerRef !== undefined) controllerRef.current = null;
  };
}

/**
 * Refs for a pill strip and its pill, tracked from the moment both are in the DOM.
 */
export function useSlidingPill<T extends HTMLElement = HTMLDivElement>() {
  const bar = useRef<T | null>(null);
  const thumb = useRef<HTMLSpanElement | null>(null);
  const tracked = useRef<{ bar: HTMLElement; stop: () => void } | null>(null);

  const connect = useCallback(() => {
    const strip = bar.current;
    const pill = thumb.current;
    if (strip === null || pill === null) return;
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
 * The 3-piece browser-tab shape for the conversation strip it sits inside.
 */
export function useTabShape<T extends HTMLElement = HTMLSpanElement>({
  scopeKey = null,
  activeTabId = null,
  controllerRef,
}: {
  readonly scopeKey?: string | null;
  readonly activeTabId?: string | null;
  readonly controllerRef?: RefObject<TabShapeController | null>;
} = {}) {
  const ref = useRef<T>(null);
  const activeTabIdRef = useRef<string | null>(activeTabId);
  activeTabIdRef.current = activeTabId;

  useLayoutEffect(() => {
    const shape = ref.current;
    const row = shape?.parentElement;
    if (shape === null || row === null || row === undefined) return;
    const body = shape.querySelector<HTMLElement>("[data-tab-shape-body]");
    const capStart = shape.querySelector<HTMLElement>("[data-tab-shape-cap='start']");
    const capEnd = shape.querySelector<HTMLElement>("[data-tab-shape-cap='end']");
    if (body === null || capStart === null || capEnd === null) return;
    return trackTabShape(
      row,
      shape,
      body,
      capStart,
      capEnd,
      scopeKey,
      activeTabIdRef,
      controllerRef,
    );
  }, [controllerRef, scopeKey]);

  return ref;
}
