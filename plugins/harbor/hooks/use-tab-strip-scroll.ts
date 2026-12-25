import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import {
  computeHiddenAttention,
  type HiddenAttentionSummary,
  type WorkspaceTab,
} from "@/lib/domain/workspace-tabs";
import {
  computeRevealScrollLeft,
  SCROLL_REVEAL_PADDING_PX,
} from "@/lib/ui/tab-strip-motion-math";
import {
  computeHandoffRestoreScrollLeft,
  createScrollHandoffStore,
} from "@/lib/ui/tab-strip-scroll-math";

const SCROLLER_SELECTOR = "[data-harbor-scroll-strip]";
const TAB_PILL_SELECTOR = "[data-tab-pill]";
const MIN_VISIBLE_TAB_PX = 24;

/**
 * Bounded, consume-once handoff store exclusively populated by explicit tab
 * clicks so host header remounts preserve the clicked tab's viewport offset.
 * Never written on ordinary unmount, preventing cross-pane scroll pollution.
 */
const clickScrollHandoffs = createScrollHandoffStore(8);

function findTabById(container: HTMLElement, tabId: string): HTMLElement | null {
  for (const el of container.querySelectorAll<HTMLElement>(TAB_PILL_SELECTOR)) {
    if (el.dataset.tabId === tabId) return el;
  }
  return null;
}

function sameHiddenAttention(
  a: HiddenAttentionSummary | null,
  b: HiddenAttentionSummary | null,
): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  return (
    a.leadThreadId === b.leadThreadId &&
    a.leadTabId === b.leadTabId &&
    a.label === b.label &&
    a.rollup.kind === b.rollup.kind &&
    a.rollup.failed === b.rollup.failed &&
    a.rollup.needsYou === b.rollup.needsYou &&
    a.rollup.working === b.rollup.working &&
    a.rollup.unread === b.rollup.unread
  );
}

function measureHiddenTabIds(scroller: HTMLElement): Set<string> {
  const hidden = new Set<string>();
  if (
    scroller.clientWidth <= 0 ||
    scroller.scrollWidth <= scroller.clientWidth + 1
  ) {
    return hidden;
  }
  const scrollerBox = scroller.getBoundingClientRect();
  if (scrollerBox.width <= 0) return hidden;
  for (const el of scroller.querySelectorAll<HTMLElement>(TAB_PILL_SELECTOR)) {
    const tabId = el.dataset.tabId;
    if (!tabId) continue;
    const box = el.getBoundingClientRect();
    if (box.width <= 0) continue;
    const overlap =
      Math.min(box.right, scrollerBox.right) -
      Math.max(box.left, scrollerBox.left);
    if (overlap < Math.min(box.width, MIN_VISIBLE_TAB_PX)) {
      hidden.add(tabId);
    }
  }
  return hidden;
}

export interface TabStripScrollHandle {
  /** Reveal a clicked tab with minimal shift and arm a one-shot remount handoff. */
  prepareClickScroll(targetTabId: string): void;
  /** Reveal a specific tab inside the horizontal strip without scrolling ancestors. */
  revealTab(targetTabId: string): void;
  /**
   * Synchronous layout restore/reveal entrypoint. Call from a renderless sibling
   * mounted strictly BEFORE `<WorkspaceTabShape>` so cutout measurement sees the
   * restored `scrollLeft` on the very first frame.
   */
  syncScrollOnLayout(): void;
  /** Aggregated actionable state for tabs currently outside the horizontal viewport. */
  readonly hiddenAttention: HiddenAttentionSummary | null;
}

/**
 * Single-writer horizontal scroll anchor state machine for `WorkspaceTabStrip`.
 *
 * Guarantees:
 * - Only `applyScrollLeft` ever mutates `scroller.scrollLeft`.
 * - Every programmatic write notifies `onProgrammaticScroll` so WAAPI cutout
 *   slides are never cancelled by their own reveal scroll.
 * - Zero-width unlaid-out strips never mark handled or consume pending handoffs.
 * - Collapsing to compact resets handled state so widening back reveals active.
 * - Horizontal and vertical split panes stay isolated by `(scopeKey, left, top)`.
 */
export function useTabStripScroll(input: {
  readonly rowRef: RefObject<HTMLElement | null>;
  readonly scopeKey: string | null;
  readonly activeTabId: string | null;
  readonly enabled: boolean;
  readonly tabs: readonly WorkspaceTab[];
  readonly now: number;
  readonly onProgrammaticScroll?: (targetScrollLeft: number) => void;
  readonly onScrollRestored?: () => void;
}): TabStripScrollHandle {
  const {
    rowRef,
    scopeKey,
    activeTabId,
    enabled,
    tabs,
    now,
    onProgrammaticScroll,
    onScrollRestored,
  } = input;
  const handledScopeRef = useRef<string | null>(null);
  const handledActiveTabRef = useRef<string | null>(null);
  const lastClickedTabRef = useRef<string | null>(null);
  const pendingLayoutSyncRef = useRef(false);
  const tabsRef = useRef(tabs);
  const nowRef = useRef(now);
  const onProgrammaticScrollRef = useRef(onProgrammaticScroll);
  const onScrollRestoredRef = useRef(onScrollRestored);
  tabsRef.current = tabs;
  nowRef.current = now;
  onProgrammaticScrollRef.current = onProgrammaticScroll;
  onScrollRestoredRef.current = onScrollRestored;

  const [hiddenAttention, setHiddenAttention] =
    useState<HiddenAttentionSummary | null>(null);

  const getScroller = useCallback((): HTMLElement | null => {
    return rowRef.current?.querySelector<HTMLElement>(SCROLLER_SELECTOR) ?? null;
  }, [rowRef]);

  const applyScrollLeft = useCallback(
    (scroller: HTMLElement, target: number): boolean => {
      if (scroller.clientWidth <= 0) return false;
      const maxScroll = Math.max(0, scroller.scrollWidth - scroller.clientWidth);
      const clamped = Math.max(0, Math.min(maxScroll, target));
      if (Math.abs(clamped - scroller.scrollLeft) < 0.5) return false;
      onProgrammaticScrollRef.current?.(clamped);
      scroller.scrollLeft = clamped;
      onProgrammaticScrollRef.current?.(scroller.scrollLeft);
      return true;
    },
    [],
  );

  const revealTabInScroller = useCallback(
    (scroller: HTMLElement, tab: HTMLElement): boolean => {
      if (scroller.clientWidth <= 0 || !scroller.contains(tab)) return false;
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
      return applyScrollLeft(scroller, nextScroll);
    },
    [applyScrollLeft],
  );

  const measureHidden = useCallback(() => {
    if (!enabled) {
      setHiddenAttention((prev) => (prev === null ? prev : null));
      return;
    }
    const scroller = getScroller();
    if (scroller === null) {
      setHiddenAttention((prev) => (prev === null ? prev : null));
      return;
    }
    const hiddenTabIds = measureHiddenTabIds(scroller);
    const next = computeHiddenAttention({
      tabs: tabsRef.current,
      hiddenTabIds,
      now: nowRef.current,
    });
    setHiddenAttention((prev) => (sameHiddenAttention(prev, next) ? prev : next));
  }, [enabled, getScroller]);

  const revealTab = useCallback(
    (targetTabId: string) => {
      if (!enabled) return;
      const scroller = getScroller();
      if (scroller === null) return;
      const tab = findTabById(scroller, targetTabId);
      if (tab === null) return;
      if (revealTabInScroller(scroller, tab)) {
        onScrollRestoredRef.current?.();
      }
      measureHidden();
    },
    [enabled, getScroller, measureHidden, revealTabInScroller],
  );

  const prepareClickScroll = useCallback(
    (targetTabId: string) => {
      if (!enabled) return;
      const row = rowRef.current;
      const scroller = getScroller();
      if (row === null || scroller === null || scroller.clientWidth <= 0) return;
      const tab = findTabById(scroller, targetTabId);
      if (tab === null || tab.offsetWidth <= 0) return;
      revealTabInScroller(scroller, tab);
      lastClickedTabRef.current = targetTabId;
      if (scopeKey !== null) {
        const scrollerBox = scroller.getBoundingClientRect();
        const tabBox = tab.getBoundingClientRect();
        const rowBox = row.getBoundingClientRect();
        clickScrollHandoffs.record({
          scopeKey,
          activeTabId: targetTabId,
          anchorTabId: targetTabId,
          anchorOffsetPx: tabBox.left - scrollerBox.left,
          stripLeft: rowBox.left,
          stripTop: rowBox.top,
          scrollLeft: scroller.scrollLeft,
          createdAt: performance.now(),
        });
      }
      measureHidden();
    },
    [enabled, getScroller, measureHidden, revealTabInScroller, rowRef, scopeKey],
  );

  const syncScrollOnLayout = useCallback(() => {
    if (!enabled) {
      handledScopeRef.current = null;
      handledActiveTabRef.current = null;
      lastClickedTabRef.current = null;
      pendingLayoutSyncRef.current = false;
      return;
    }
    const row = rowRef.current;
    const scroller = getScroller();
    if (
      row === null ||
      scroller === null ||
      row.clientWidth <= 0 ||
      scroller.clientWidth <= 0
    ) {
      pendingLayoutSyncRef.current = true;
      return;
    }

    const scopeChanged = handledScopeRef.current !== scopeKey;
    const tabChanged = handledActiveTabRef.current !== activeTabId;
    if (!scopeChanged && !tabChanged && !pendingLayoutSyncRef.current) return;

    const activeIsScrollingTab =
      activeTabId !== null &&
      tabsRef.current.some((tab) => tab.thread.id === activeTabId);
    const targetTab =
      activeTabId === null ? null : findTabById(scroller, activeTabId);
    if (
      activeIsScrollingTab &&
      (targetTab === null || targetTab.offsetWidth <= 0)
    ) {
      // Wait for layout/mount before marking handled or consuming any handoff.
      pendingLayoutSyncRef.current = true;
      return;
    }

    pendingLayoutSyncRef.current = false;
    handledScopeRef.current = scopeKey;
    handledActiveTabRef.current = activeTabId;

    const clickedTabId = lastClickedTabRef.current;
    lastClickedTabRef.current = null;

    if (activeTabId === null) {
      measureHidden();
      return;
    }

    const rowBox = row.getBoundingClientRect();
    if (clickedTabId === activeTabId) {
      if (scopeKey !== null) {
        clickScrollHandoffs.take({
          scopeKey,
          activeTabId,
          stripLeft: rowBox.left,
          stripTop: rowBox.top,
          now: performance.now(),
        });
      }
      measureHidden();
      return;
    }

    let moved = false;
    if (scopeChanged && scopeKey !== null) {
      const handoff = clickScrollHandoffs.take({
        scopeKey,
        activeTabId,
        stripLeft: rowBox.left,
        stripTop: rowBox.top,
        now: performance.now(),
      });
      if (handoff !== null) {
        const anchor = findTabById(scroller, handoff.anchorTabId);
        const scrollerBox = scroller.getBoundingClientRect();
        const restoreTarget = computeHandoffRestoreScrollLeft({
          scroller: {
            scrollLeft: scroller.scrollLeft,
            scrollWidth: scroller.scrollWidth,
            clientWidth: scroller.clientWidth,
          },
          scrollerLeft: scrollerBox.left,
          anchorTabLeft: anchor === null ? null : anchor.getBoundingClientRect().left,
          handoff,
        });
        if (restoreTarget !== null) moved = applyScrollLeft(scroller, restoreTarget);
        if (targetTab !== null && revealTabInScroller(scroller, targetTab)) {
          moved = true;
        }
        if (moved) onScrollRestoredRef.current?.();
        measureHidden();
        return;
      }
    }

    if (targetTab !== null && revealTabInScroller(scroller, targetTab)) {
      moved = true;
    }
    if (moved) onScrollRestoredRef.current?.();
    measureHidden();
  }, [
    activeTabId,
    applyScrollLeft,
    enabled,
    getScroller,
    measureHidden,
    revealTabInScroller,
    rowRef,
    scopeKey,
  ]);

  useLayoutEffect(() => {
    syncScrollOnLayout();
  }, [syncScrollOnLayout]);

  // Read-only viewport tracking for `OverflowAttentionPill` and deferred layout recovery.
  useEffect(() => {
    if (!enabled) {
      setHiddenAttention((prev) => (prev === null ? prev : null));
      return;
    }
    const scroller = getScroller();
    if (scroller === null) return;
    let rafId = 0;
    const observed = new Set<Element>();

    const scheduleMeasure = () => {
      if (rafId !== 0) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        if (pendingLayoutSyncRef.current && scroller.clientWidth > 0) {
          syncScrollOnLayout();
        }
        measureHidden();
      });
    };

    const syncObservedChildren = () => {
      for (const node of observed) {
        if (node.isConnected && node.parentElement === scroller) continue;
        resizeObserver.unobserve(node);
        observed.delete(node);
      }
      for (const child of Array.from(scroller.children)) {
        if (observed.has(child)) continue;
        observed.add(child);
        resizeObserver.observe(child);
      }
    };

    const resizeObserver = new ResizeObserver(scheduleMeasure);
    resizeObserver.observe(scroller);
    syncObservedChildren();

    const mutationObserver = new MutationObserver(() => {
      syncObservedChildren();
      scheduleMeasure();
    });
    mutationObserver.observe(scroller, { childList: true });
    scroller.addEventListener("scroll", scheduleMeasure, { passive: true });
    measureHidden();

    return () => {
      if (rafId !== 0) cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      observed.clear();
      mutationObserver.disconnect();
      scroller.removeEventListener("scroll", scheduleMeasure);
    };
  }, [enabled, getScroller, measureHidden, syncScrollOnLayout]);

  // Recompute `hiddenAttention` read-only when tab states or clock change.
  useEffect(() => {
    measureHidden();
  }, [measureHidden, now, tabs]);

  return {
    prepareClickScroll,
    revealTab,
    syncScrollOnLayout,
    hiddenAttention,
  };
}
