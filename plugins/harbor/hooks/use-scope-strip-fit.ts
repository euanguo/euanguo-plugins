import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  buildCompactPrefixSteps,
  fitCompactTabLevels,
  nextScopeStripLayout,
  type CompactPrefixStep,
  type ScopeStripLayout,
} from "@/lib/ui/scope-strip-fit";

export interface CompactTabDisplay {
  readonly text: string;
  readonly singleTile: boolean;
}

export type ScopeStripFitResult =
  | { readonly kind: "labels" }
  | {
      readonly kind: "compact";
      readonly displays: ReadonlyMap<string, CompactTabDisplay>;
    };

export interface ScopeStripTabSpec {
  readonly key: string;
  readonly label: string;
}

const LABELS_RESULT: ScopeStripFitResult = { kind: "labels" };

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

function measureCompactDisplays(input: {
  readonly available: number;
  readonly compactProbeElement: HTMLElement | null;
  readonly tabs: readonly ScopeStripTabSpec[];
}): ReadonlyMap<string, CompactTabDisplay> {
  const { available, compactProbeElement, tabs } = input;
  if (compactProbeElement === null || available <= 0 || tabs.length === 0) {
    return fallbackCompactDisplays(tabs);
  }

  const tileElement =
    compactProbeElement.querySelector<HTMLElement>("[data-probe-tile]");
  const pillChromeElement = compactProbeElement.querySelector<HTMLElement>(
    "[data-probe-pill-chrome]",
  );
  if (tileElement === null || pillChromeElement === null) {
    return fallbackCompactDisplays(tabs);
  }

  const tileWidth = Math.ceil(tileElement.getBoundingClientRect().width);
  const pillChromeWidth = pillChromeElement.getBoundingClientRect().width;
  if (!Number.isFinite(tileWidth) || tileWidth <= 0) {
    return fallbackCompactDisplays(tabs);
  }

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
  const tabSteps: (readonly CompactPrefixStep[])[] = [];
  const allWidths: number[][] = [];

  for (const tab of tabs) {
    const rawSteps = buildCompactPrefixSteps(tab.label);
    const steps: CompactPrefixStep[] = [];
    const widths: number[] = [];

    const first = rawSteps[0];
    if (first === undefined) {
      steps.push({ text: "?", utf16End: 0, singleTile: true });
      widths.push(tileWidth);
      tabSteps.push(steps);
      allWidths.push(widths);
      continue;
    }

    steps.push(first);
    widths.push(tileWidth);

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
        steps.push(step);
        widths.push(clamped);
        prevWidth = clamped;
      }
    }

    tabSteps.push(steps);
    allWidths.push(widths);
  }

  const levels = fitCompactTabLevels({
    available,
    gapPx,
    tabs: allWidths,
  });

  const displays = new Map<string, CompactTabDisplay>();
  for (let index = 0; index < tabs.length; index += 1) {
    const tab = tabs[index];
    if (tab === undefined) continue;
    const steps = tabSteps[index];
    const level = levels[index] ?? 0;
    const chosen = steps?.[level] ?? steps?.[0];
    displays.set(tab.key, {
      text: chosen?.text ?? "?",
      singleTile: chosen?.singleTile ?? true,
    });
  }
  return displays;
}

function sameFitResult(
  left: ScopeStripFitResult,
  right: ScopeStripFitResult,
): boolean {
  if (left.kind !== right.kind) return false;
  if (left.kind === "labels" && right.kind === "labels") return true;
  if (left.kind !== "compact" || right.kind !== "compact") return false;
  if (left.displays.size !== right.displays.size) return false;
  for (const [key, leftValue] of left.displays) {
    const rightValue = right.displays.get(key);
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

/**
 * The scope strip's layout, held still.
 *
 * `probe` is a layer that always draws the labels, off to the side and out of
 * sight; `compactProbe` holds the compact tile/pill chrome metrics and full
 * compact text nodes; `box` is the strip's own width. Measuring strictly from
 * these hidden layers keeps a resize from flipping the strip back and forth at
 * the boundary and computes per-tab adaptive prefix lengths without feeding
 * rendered text back into layout measurement.
 *
 * `enabled` false means the user asked for names; the geometry is not consulted
 * at all then, which is also why no observer runs.
 */
export function useScopeStripFit({
  box,
  probe,
  compactProbe,
  tabs,
  enabled,
}: {
  box: React.RefObject<HTMLElement | null>;
  probe: React.RefObject<HTMLElement | null>;
  compactProbe: React.RefObject<HTMLElement | null>;
  tabs: readonly ScopeStripTabSpec[];
  enabled: boolean;
}): ScopeStripFitResult {
  const [fit, setFit] = useState<ScopeStripFitResult>(LABELS_RESULT);
  const currentLayout = useRef<ScopeStripLayout>("labels");
  const tabsRef = useRef<readonly ScopeStripTabSpec[]>(tabs);
  tabsRef.current = tabs;

  const tabsSignature = tabs
    .map((tab) => `${tab.key}\0${tab.label}`)
    .join("\n");

  const decide = useCallback(() => {
    const boxElement = box.current;
    const probeElement = probe.current;
    if (boxElement === null || probeElement === null) return;

    const available = boxElement.clientWidth;
    const needed = probeElement.scrollWidth;
    const nextLayout = nextScopeStripLayout({
      current: currentLayout.current,
      needed,
      available,
    });
    currentLayout.current = nextLayout;

    const nextResult: ScopeStripFitResult =
      nextLayout === "labels"
        ? LABELS_RESULT
        : {
            kind: "compact",
            displays: measureCompactDisplays({
              available,
              compactProbeElement: compactProbe.current,
              tabs: tabsRef.current,
            }),
          };

    setFit((previous) =>
      sameFitResult(previous, nextResult) ? previous : nextResult,
    );
  }, [box, compactProbe, probe]);

  useLayoutEffect(() => {
    if (!enabled) {
      currentLayout.current = "labels";
      setFit((previous) =>
        sameFitResult(previous, LABELS_RESULT) ? previous : LABELS_RESULT,
      );
      return;
    }
    decide();
  }, [decide, enabled, tabsSignature]);

  useEffect(() => {
    if (!enabled) return;
    const boxElement = box.current;
    const probeElement = probe.current;
    const compactProbeElement = compactProbe.current;
    if (boxElement === null || probeElement === null) return;

    // One decision per frame: a drag delivers several resize notifications per
    // frame, and each one forces a layout to read.
    let frame: number | null = null;
    const schedule = () => {
      if (frame !== null) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        decide();
      });
    };

    const observer = new ResizeObserver(schedule);
    // The strip's width, and the widths the immutable hidden probes ask for.
    // Watching the probes rather than the visible strip ensures what is on
    // screen cannot feed back into its own measurement.
    observer.observe(boxElement);
    observer.observe(probeElement);
    if (compactProbeElement !== null) observer.observe(compactProbeElement);
    return () => {
      observer.disconnect();
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [box, compactProbe, decide, enabled, probe]);

  return enabled ? fit : LABELS_RESULT;
}
