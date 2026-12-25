/**
 * Pure one-shot scroll handoff validation, programmatic scroll suppression, and
 * pane-isolated tab-shape memory helpers. Zero DOM, zero React, zero singletons.
 */

import type { TabShapeMemory } from "./tab-strip-motion-math.ts";

export const SCROLL_HANDOFF_TTL_MS = 1_500;
export const SCROLL_HANDOFF_STRIP_LEFT_TOLERANCE_PX = 8;
export const SCROLL_HANDOFF_STRIP_TOP_TOLERANCE_PX = 8;
export const PROGRAMMATIC_SCROLL_TOLERANCE_PX = 1.5;

export interface ScrollHandoff {
  readonly scopeKey: string;
  readonly activeTabId: string;
  readonly anchorTabId: string;
  readonly anchorOffsetPx: number;
  readonly stripLeft: number;
  readonly stripTop: number;
  readonly scrollLeft: number;
  readonly createdAt: number;
}

export interface ScrollHandoffQuery {
  readonly scopeKey: string;
  readonly activeTabId: string;
  readonly stripLeft: number;
  readonly stripTop: number;
  readonly now: number;
}

export function isScrollHandoffExpired(handoff: ScrollHandoff, now: number): boolean {
  return now < handoff.createdAt || now - handoff.createdAt > SCROLL_HANDOFF_TTL_MS;
}

function sameStripOrigin(
  a: { readonly stripLeft: number; readonly stripTop?: number },
  b: { readonly stripLeft: number; readonly stripTop?: number },
): boolean {
  if (Math.abs(a.stripLeft - b.stripLeft) > SCROLL_HANDOFF_STRIP_LEFT_TOLERANCE_PX) {
    return false;
  }
  const aTop = a.stripTop ?? 0;
  const bTop = b.stripTop ?? 0;
  return Math.abs(aTop - bTop) <= SCROLL_HANDOFF_STRIP_TOP_TOLERANCE_PX;
}

/**
 * A remount handoff is accepted only for the exact workspace scope, target
 * active tab, approximate pane horizontal AND vertical origin, and short TTL
 * window so horizontal or vertical split panes never bleed `scrollLeft`.
 */
export function canConsumeScrollHandoff(
  handoff: ScrollHandoff | null,
  query: ScrollHandoffQuery,
): boolean {
  if (handoff === null) return false;
  if (handoff.scopeKey !== query.scopeKey) return false;
  if (handoff.activeTabId !== query.activeTabId) return false;
  if (!sameStripOrigin(handoff, query)) return false;
  return !isScrollHandoffExpired(handoff, query.now);
}

/**
 * True when a scroll event matches the programmatic `scrollLeft` target just
 * written by the single-writer scroll controller and must not cancel an
 * in-flight WAAPI tab cutout animation.
 */
export function shouldSuppressProgrammaticScroll(
  expectedScrollLeft: number | null,
  actualScrollLeft: number,
  resizedRow: boolean,
): boolean {
  if (resizedRow || expectedScrollLeft === null) return false;
  return Math.abs(actualScrollLeft - expectedScrollLeft) <= PROGRAMMATIC_SCROLL_TOLERANCE_PX;
}

/**
 * Computes the minimal `scrollLeft` needed to keep the clicked anchor tab at
 * its exact relative viewport offset across a host header remount, falling back
 * to the clamped recorded `scrollLeft` when the anchor element is absent.
 */
export function computeHandoffRestoreScrollLeft(input: {
  readonly scroller: {
    readonly scrollLeft: number;
    readonly scrollWidth: number;
    readonly clientWidth: number;
  };
  readonly scrollerLeft: number;
  readonly anchorTabLeft: number | null;
  readonly handoff: ScrollHandoff;
}): number | null {
  const { scroller, scrollerLeft, anchorTabLeft, handoff } = input;
  if (scroller.clientWidth <= 0 || scroller.scrollWidth <= scroller.clientWidth + 1) {
    return null;
  }
  const maxScroll = Math.max(0, scroller.scrollWidth - scroller.clientWidth);
  const current = Math.max(0, Math.min(maxScroll, scroller.scrollLeft));
  const rawTarget =
    anchorTabLeft !== null
      ? current + (anchorTabLeft - scrollerLeft) - handoff.anchorOffsetPx
      : handoff.scrollLeft;
  const target = Math.max(0, Math.min(maxScroll, rawTarget));
  if (Math.abs(target - current) < 0.5) return null;
  return target;
}

/**
 * Bounded one-shot handoff queue keyed by `(scopeKey, stripLeft, stripTop)`.
 */
export function createScrollHandoffStore(maxEntries = 8) {
  let entries: ScrollHandoff[] = [];

  const prune = (now: number) => {
    entries = entries.filter((entry) => !isScrollHandoffExpired(entry, now));
  };

  return {
    record(handoff: ScrollHandoff): void {
      prune(handoff.createdAt);
      entries = entries.filter(
        (entry) =>
          !(entry.scopeKey === handoff.scopeKey && sameStripOrigin(entry, handoff)),
      );
      entries.push(handoff);
      if (entries.length > maxEntries) {
        entries = entries.slice(-maxEntries);
      }
    },
    take(query: ScrollHandoffQuery): ScrollHandoff | null {
      prune(query.now);
      const index = entries.findIndex((entry) => canConsumeScrollHandoff(entry, query));
      if (index === -1) return null;
      const [match] = entries.splice(index, 1);
      return match ?? null;
    },
    clear(): void {
      entries = [];
    },
    size(): number {
      return entries.length;
    },
  };
}

/**
 * Bounded per-pane cutout memory store keyed by `(scopeKey, stripLeft, stripTop)`
 * so horizontal and vertical split panes never overwrite each other's shape.
 */
export function createTabShapeMemoryStore(maxEntries = 16) {
  let entries: TabShapeMemory[] = [];

  const findIndex = (query: {
    readonly scopeKey: string | null;
    readonly stripLeft: number;
    readonly stripTop: number;
  }): number =>
    entries.findIndex(
      (entry) => entry.scopeKey === query.scopeKey && sameStripOrigin(entry, query),
    );

  return {
    get(query: {
      readonly scopeKey: string | null;
      readonly stripLeft: number;
      readonly stripTop: number;
    }): TabShapeMemory | null {
      const idx = findIndex(query);
      return idx === -1 ? null : (entries[idx] ?? null);
    },
    set(memory: TabShapeMemory): void {
      const stripTop = memory.stripTop ?? 0;
      const idx = findIndex({
        scopeKey: memory.scopeKey,
        stripLeft: memory.stripLeft,
        stripTop,
      });
      if (idx !== -1) entries.splice(idx, 1);
      entries.push({ ...memory, stripTop });
      if (entries.length > maxEntries) {
        entries = entries.slice(-maxEntries);
      }
    },
    markUnmounted(
      query: {
        readonly scopeKey: string | null;
        readonly stripLeft: number;
        readonly stripTop: number;
      },
      now: number,
    ): void {
      const idx = findIndex(query);
      const current = idx === -1 ? undefined : entries[idx];
      if (current === undefined) return;
      entries[idx] = { ...current, unmountedAt: now };
    },
    clear(): void {
      entries = [];
    },
    size(): number {
      return entries.length;
    },
  };
}
