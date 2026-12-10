/**
 * Which layout the scope strip draws, decided from what the labels *need*, and
 * how each compact group badge grows to fill the remaining width.
 *
 * The strip used to decide by measuring what was on screen: labels overflowed,
 * so it drew tiles, and tiles fitted, so it kept them. Anything that asked it to
 * look again — a one-pixel sidebar resize did — showed a frame of labels before
 * the tiles came back, which is what made the boundary flicker. The measurement
 * now comes from a layer that always draws the full labels and full text nodes,
 * so what is on screen cannot change the answer.
 *
 * A single threshold would still flip at ±1px, so there are two: an overflow
 * has to reach `ENTER_SLACK_PX` before the compact strip wins, and the labels
 * only come back once the strip has `LEAVE_BAND_PX` of room to spare. Between
 * the two the strip keeps whatever it is already showing.
 *
 * Inside compact mode, instead of locking every tab to a single-letter square
 * tile and leaving the rest of the row blank, `fitCompactTabLevels` allocates
 * remaining horizontal space using water-filling: every tab starts as a single
 * tile and grows step-by-step (narrowest unfinished badge first, stopping once
 * a short name is shown in full) until no further character fits.
 */
export type ScopeStripLayout = "labels" | "compact";

/** Overflow below this is a subpixel rounding artefact, not a reason to switch. */
export const ENTER_SLACK_PX = 2;

/** The room the labels need before a compact strip gives them back. */
export const LEAVE_BAND_PX = 16;

/** Safety slack reserved inside compact mode so subpixel widths never trigger a scroll fade. */
export const COMPACT_FIT_SLACK_PX = 1;

export interface CompactPrefixStep {
  readonly text: string;
  readonly utf16End: number;
  readonly singleTile: boolean;
}

const GRAPHEME_SEGMENTER =
  typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : null;

export function nextScopeStripLayout(input: {
  current: ScopeStripLayout;
  /** Width the label layout asks for. */
  needed: number;
  /** Width the strip has. */
  available: number;
}): ScopeStripLayout {
  const { current, needed, available } = input;
  // Nothing has been laid out yet: the first pass with real numbers decides.
  if (available <= 0 || needed <= 0) return current;
  if (current === "compact") {
    return needed <= available - LEAVE_BAND_PX ? "labels" : "compact";
  }
  return needed > available + ENTER_SLACK_PX ? "compact" : "labels";
}

export function normalizeCompactLabel(label: string): string {
  return label.trim().replace(/\s+/g, " ");
}

function splitGraphemes(
  text: string,
): readonly { readonly grapheme: string; readonly utf16End: number }[] {
  if (text.length === 0) return [];
  if (GRAPHEME_SEGMENTER !== null) {
    const out: { readonly grapheme: string; readonly utf16End: number }[] = [];
    for (const segment of GRAPHEME_SEGMENTER.segment(text)) {
      out.push({
        grapheme: segment.segment,
        utf16End: segment.index + segment.segment.length,
      });
    }
    return out;
  }
  const out: { readonly grapheme: string; readonly utf16End: number }[] = [];
  let offset = 0;
  for (const char of text) {
    offset += char.length;
    out.push({ grapheme: char, utf16End: offset });
  }
  return out;
}

/**
 * Candidate display steps for one compact group badge, ordered from the
 * 1-grapheme square tile up to the full normalized name without ellipses or
 * trailing-space steps.
 */
export function buildCompactPrefixSteps(
  label: string,
): readonly CompactPrefixStep[] {
  const normalized = normalizeCompactLabel(label);
  const graphemes = splitGraphemes(normalized);
  const first = graphemes[0];
  if (first === undefined) {
    return [{ text: "?", utf16End: 0, singleTile: true }];
  }

  const steps: CompactPrefixStep[] = [
    {
      text: first.grapheme.toLocaleUpperCase(),
      utf16End: first.utf16End,
      singleTile: true,
    },
  ];

  for (let index = 1; index < graphemes.length; index += 1) {
    const entry = graphemes[index];
    if (entry === undefined) continue;
    const prefix = normalized.slice(0, entry.utf16End);
    if (prefix.trimEnd() !== prefix) continue;
    steps.push({
      text: prefix,
      utf16End: entry.utf16End,
      singleTile: false,
    });
  }

  return steps;
}

/**
 * Water-filling prefix allocation across compact tabs.
 *
 * Each tab begins at level 0 (single-character square tile). While budget
 * remains, the narrowest unfinished tab whose next prefix step still fits
 * advances by one step. Short names hit their full width and stop growing so
 * remaining space flows to longer names.
 */
export function fitCompactTabLevels(input: {
  readonly available: number;
  readonly gapPx: number;
  readonly tabs: readonly (readonly number[])[];
  readonly slackPx?: number;
}): readonly number[] {
  const levels = input.tabs.map(() => 0);
  if (input.tabs.length === 0 || input.available <= 0) return levels;

  const slack = input.slackPx ?? COMPACT_FIT_SLACK_PX;
  const gapTotal =
    Math.max(0, input.gapPx) * Math.max(0, input.tabs.length - 1);
  const budget = input.available - slack - gapTotal;

  let used = 0;
  for (const widths of input.tabs) {
    used += widths[0] ?? 0;
  }

  let remaining = budget - used;
  if (remaining <= 0) return levels;

  while (remaining >= 0) {
    let bestIndex = -1;
    let bestCurrentWidth = Number.POSITIVE_INFINITY;
    let bestLevel = Number.POSITIVE_INFINITY;
    let bestDelta = 0;

    for (let index = 0; index < input.tabs.length; index += 1) {
      const widths = input.tabs[index];
      const currentLevel = levels[index] ?? 0;
      const nextLevel = currentLevel + 1;
      if (widths === undefined || nextLevel >= widths.length) continue;

      const currentWidth = widths[currentLevel] ?? 0;
      const nextWidth = Math.max(
        currentWidth,
        widths[nextLevel] ?? currentWidth,
      );
      const delta = nextWidth - currentWidth;
      if (delta > remaining) continue;

      if (
        bestIndex === -1 ||
        currentWidth < bestCurrentWidth ||
        (currentWidth === bestCurrentWidth && currentLevel < bestLevel)
      ) {
        bestIndex = index;
        bestCurrentWidth = currentWidth;
        bestLevel = currentLevel;
        bestDelta = delta;
      }
    }

    if (bestIndex === -1) break;
    levels[bestIndex] = (levels[bestIndex] ?? 0) + 1;
    remaining -= bestDelta;
  }

  return levels;
}
