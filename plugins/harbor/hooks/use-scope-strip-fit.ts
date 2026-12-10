import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  buildCompactPrefixSteps,
  COMPACT_GROW_BAND_PX,
  compactSpareWidth,
  fitCompactTabLevels,
  sameCompactTabLevels,
  shrinkCompactTabLevels,
  type CompactPrefixStep,
} from "@/lib/ui/scope-strip-fit";

export interface CompactTabDisplay {
  readonly text: string;
  readonly singleTile: boolean;
}

export interface ScopeStripTabSpec {
  readonly key: string;
  readonly label: string;
}

interface CompactTabMetrics {
  readonly steps: readonly (readonly CompactPrefixStep[])[];
  readonly widths: readonly (readonly number[])[];
  readonly gapPx: number;
}

const EMPTY_DISPLAYS: ReadonlyMap<string, CompactTabDisplay> = new Map();

function fallbackCompactDisplays(
  tabs: readonly ScopeStripTabSpec[],
): ReadonlyMap<string, CompactTabDisplay> {
  const map = new Map<string, CompactTabDisplay>();
  for (const tab of tabs) {
    const first = buildCompactPrefixSteps(tab.label)[0];
    map.set(tab.key, {
      text: first?.text ?? "?",
      singleTile: true,
    });
  }
  return map;
}

/** The widths every prefix step of every tab costs, or null without a probe. */
function measureCompactTabs(input: {
  readonly compactProbeElement: HTMLElement | null;
  readonly tabs: readonly ScopeStripTabSpec[];
}): CompactTabMetrics | null {
  const { compactProbeElement, tabs } = input;
  if (compactProbeElement === null) return null;

  const tileElement =
    compactProbeElement.querySelector<HTMLElement>("[data-probe-tile]");
  const pillChromeElement = compactProbeElement.querySelector<HTMLElement>(
    "[data-probe-pill-chrome]",
  );
  if (tileElement === null || pillChromeElement === null) return null;

  const tileWidth = Math.ceil(tileElement.getBoundingClientRect().width);
  const pillChromeWidth = pillChromeElement.getBoundingClientRect().width;
  if (!Number.isFinite(tileWidth) || tileWidth <= 0) return null;

  const maxPillWidthRaw = Number.parseFloat(
    getComputedStyle(pillChromeElement).maxWidth,
  );
  const maxPillWidth =
    Number.isFinite(maxPillWidthRaw) && maxPillWidthRaw > 0
      ? maxPillWidthRaw
      : Number.POSITIVE_INFINITY;
  const gapRaw = Number.parseFloat(getComputedStyle(compactProbeElement).columnGap);
  const gapPx = Number.isFinite(gapRaw) && gapRaw >= 0 ? gapRaw : 4;

  const textElements = new Map<string, HTMLElement>();
  for (const el of compactProbeElement.querySelectorAll<HTMLElement>(
    "[data-probe-compact-text]",
  )) {
    const key = el.dataset.probeCompactText;
    if (key !== undefined) textElements.set(key, el);
  }

  const range =
    typeof document !== "undefined" ? document.createRange() : null;
  const steps: (readonly CompactPrefixStep[])[] = [];
  const widths: number[][] = [];

  for (const tab of tabs) {
    const rawSteps = buildCompactPrefixSteps(tab.label);
    const tabSteps: CompactPrefixStep[] = [];
    const tabWidths: number[] = [];

    const first = rawSteps[0];
    if (first === undefined) {
      tabSteps.push({ text: "?", utf16End: 0, singleTile: true });
      tabWidths.push(tileWidth);
      steps.push(tabSteps);
      widths.push(tabWidths);
      continue;
    }

    tabSteps.push(first);
    tabWidths.push(tileWidth);

    const textElement = textElements.get(tab.key);
    const textNode = textElement?.firstChild;
    if (range !== null && textNode instanceof Text) {
      let prevWidth = tileWidth;
      for (let index = 1; index < rawSteps.length; index += 1) {
        const step = rawSteps[index];
        if (step === undefined || step.utf16End > textNode.length) break;
        range.setStart(textNode, 0);
        range.setEnd(textNode, step.utf16End);
        const textWidth = range.getBoundingClientRect().width;
        if (!Number.isFinite(textWidth)) break;
        const rawWidth = Math.ceil(pillChromeWidth + textWidth);
        if (rawWidth > maxPillWidth) break;
        const clamped = Math.max(prevWidth, tileWidth, rawWidth);
        tabSteps.push(step);
        tabWidths.push(clamped);
        prevWidth = clamped;
      }
    }

    steps.push(tabSteps);
    widths.push(tabWidths);
  }

  return { steps, widths, gapPx };
}

function metricsKey(metrics: CompactTabMetrics): string {
  return metrics.widths.map((widths) => widths.join(",")).join("|");
}

function sameDisplays(
  left: ReadonlyMap<string, CompactTabDisplay>,
  right: ReadonlyMap<string, CompactTabDisplay>,
): boolean {
  if (left.size !== right.size) return false;
  for (const [key, leftValue] of left) {
    const rightValue = right.get(key);
    if (
      rightValue === undefined ||
      rightValue.text !== leftValue.text ||
      rightValue.singleTile !== leftValue.singleTile
    ) {
      return false;
    }
  }
  return true;
}

function measureAvailableWidth(boxElement: HTMLElement): number {
  const rectWidth = boxElement.getBoundingClientRect().width;
  if (Number.isFinite(rectWidth) && rectWidth > 0) {
    return Math.floor(rectWidth);
  }
  return boxElement.clientWidth;
}

/**
 * What each group badge in the scope strip shows, held still.
 *
 * `compactProbe` is a hidden layer that holds the badge chrome metrics and the
 * full names; `box` is the strip's own width. Measuring strictly from these
 * keeps a resize from feeding rendered text back into its own measurement, and
 * cached probe metrics avoid DOM text measurement on width-only drag frames.
 *
 * The levels last drawn change monotonically when dragged: shrinking steps down
 * only the widest badge(s) until the strip fits, and growing waits for a full
 * `COMPACT_GROW_BAND_PX` of spare width before advancing from the current
 * levels. No badge ever ping-pongs while dragging steadily in one direction.
 *
 * `fullNames` skips the fit entirely: every badge is pinned to the longest
 * step it has, which is its whole name unless the name is longer than a badge
 * can be, and the strip scrolls sideways for whatever does not fit.
 */
export function useScopeStripFit({
  box,
  compactProbe,
  tabs,
  fullNames,
}: {
  box: React.RefObject<HTMLElement | null>;
  compactProbe: React.RefObject<HTMLElement | null>;
  tabs: readonly ScopeStripTabSpec[];
  fullNames: boolean;
}): ReadonlyMap<string, CompactTabDisplay> {
  const [displays, setDisplays] =
    useState<ReadonlyMap<string, CompactTabDisplay>>(EMPTY_DISPLAYS);
  const tabsRef = useRef<readonly ScopeStripTabSpec[]>(tabs);
  tabsRef.current = tabs;
  const levelsRef = useRef<readonly number[] | null>(null);
  const metricsRef = useRef<CompactTabMetrics | null>(null);
  const metricsKeyRef = useRef<string | null>(null);
  const anchorWidthRef = useRef<number | null>(null);

  const tabsSignature = tabs
    .map((tab) => `${tab.key}\0${tab.label}`)
    .join("\n");

  const decide = useCallback(
    (remeasureProbe = false) => {
      const boxElement = box.current;
      if (boxElement === null) return;

      const currentTabs = tabsRef.current;
      const available = measureAvailableWidth(boxElement);
      if (remeasureProbe || metricsRef.current === null) {
        metricsRef.current = measureCompactTabs({
          compactProbeElement: compactProbe.current,
          tabs: currentTabs,
        });
      }
      const metrics = metricsRef.current;

      if (fullNames) {
        levelsRef.current = null;
        metricsKeyRef.current = null;
        anchorWidthRef.current = null;
        const pinned = new Map<string, CompactTabDisplay>();
        for (let index = 0; index < currentTabs.length; index += 1) {
          const tab = currentTabs[index];
          if (tab === undefined) continue;
          const steps =
            metrics?.steps[index] ?? buildCompactPrefixSteps(tab.label);
          const chosen = steps[steps.length - 1] ?? steps[0];
          pinned.set(tab.key, {
            text: chosen?.text ?? "?",
            singleTile: chosen?.singleTile ?? true,
          });
        }
        setDisplays((previous) =>
          sameDisplays(previous, pinned) ? previous : pinned,
        );
        return;
      }

      if (metrics === null || available <= 0 || currentTabs.length === 0) {
        levelsRef.current = null;
        metricsKeyRef.current = null;
        anchorWidthRef.current = null;
        const fallback = fallbackCompactDisplays(currentTabs);
        setDisplays((previous) =>
          sameDisplays(previous, fallback) ? previous : fallback,
        );
        return;
      }

      const key = metricsKey(metrics);
      const previous =
        metricsKeyRef.current === key ? levelsRef.current : null;
      let levels: readonly number[];
      if (previous === null) {
        levels = fitCompactTabLevels({
          available,
          gapPx: metrics.gapPx,
          tabs: metrics.widths,
        });
        anchorWidthRef.current = available;
      } else {
        const spare = compactSpareWidth({
          available,
          gapPx: metrics.gapPx,
          tabs: metrics.widths,
          levels: previous,
        });
        const anchor = anchorWidthRef.current;
        if (spare < 0) {
          levels = shrinkCompactTabLevels({
            available,
            gapPx: metrics.gapPx,
            tabs: metrics.widths,
            levels: previous,
          });
          if (!sameCompactTabLevels(previous, levels)) {
            anchorWidthRef.current = available;
          }
        } else if (
          spare >= COMPACT_GROW_BAND_PX &&
          (anchor === null || available >= anchor + COMPACT_GROW_BAND_PX)
        ) {
          levels = fitCompactTabLevels({
            available,
            gapPx: metrics.gapPx,
            tabs: metrics.widths,
            initialLevels: previous,
          });
          if (!sameCompactTabLevels(previous, levels)) {
            anchorWidthRef.current = available;
          }
        } else {
          levels = previous;
        }
      }
      levelsRef.current = levels;
      metricsKeyRef.current = key;

      const next = new Map<string, CompactTabDisplay>();
      for (let index = 0; index < currentTabs.length; index += 1) {
        const tab = currentTabs[index];
        if (tab === undefined) continue;
        const steps = metrics.steps[index];
        const level = levels[index] ?? 0;
        const chosen = steps?.[level] ?? steps?.[0];
        next.set(tab.key, {
          text: chosen?.text ?? "?",
          singleTile: chosen?.singleTile ?? true,
        });
      }

      setDisplays((previous) => (sameDisplays(previous, next) ? previous : next));
    },
    [box, compactProbe, fullNames],
  );

  useLayoutEffect(() => {
    decide(true);
  }, [decide, tabsSignature]);

  useEffect(() => {
    const boxElement = box.current;
    const compactProbeElement = compactProbe.current;
    if (boxElement === null || compactProbeElement === null) return;

    // ResizeObserver already delivers once per animation frame before paint.
    // Deciding synchronously here keeps badge updates in the same frame as
    // ScrollStrip's own ResizeObserver so dragging never flashes a 1-frame fade.
    const observer = new ResizeObserver((entries) => {
      const probeChanged = entries.some(
        (entry) => entry.target === compactProbeElement,
      );
      decide(probeChanged);
    });
    // The strip's width, and the widths the immutable hidden probe asks for.
    // Watching the probe rather than the visible strip ensures what is on
    // screen cannot feed back into its own measurement.
    observer.observe(boxElement);
    observer.observe(compactProbeElement);
    return () => {
      observer.disconnect();
    };
  }, [box, compactProbe, decide]);

  return displays;
}
