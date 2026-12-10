/**
 * How each group badge in the scope strip grows to fill the available width.
 *
 * The strip has one layout: a coloured badge per group. Instead of locking every
 * badge to a single-letter square tile and leaving the rest of the row blank,
 * `fitCompactTabLevels` allocates the remaining horizontal space using
 * water-filling: every badge starts as a single tile and grows step-by-step
 * (narrowest unfinished badge first, stopping once a short name is shown in
 * full) until no further character fits.
 *
 * During sidebar drags, `shrinkCompactTabLevels` and monotonic
 * `fitCompactTabLevels(..., initialLevels)` step strictly down or up from the
 * currently displayed levels so no badge ever bounces back and forth when
 * dragging steadily in one direction.
 *
 * Widths come from a hidden probe layer that always lays out the chrome metrics
 * and the full names, so what is on screen cannot feed back into its own fit
 * calculation.
 */
/** Safety slack reserved inside compact mode so subpixel widths never trigger a scroll fade. */
export const COMPACT_FIT_SLACK_PX = 1;

/**
 * How far the strip's width has to move from the width of the last decision
 * before the badges grow again. Sized past one CJK glyph so a drag hovering
 * around a boundary settles instead of flipping a character off and on.
 */
export const COMPACT_GROW_BAND_PX = 12;

export interface CompactPrefixStep {
  readonly text: string;
  readonly utf16End: number;
  readonly singleTile: boolean;
}

const GRAPHEME_SEGMENTER =
  typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : null;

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

function clampTabLevels(
  tabs: readonly (readonly number[])[],
  initialLevels?: readonly number[],
): number[] {
  return tabs.map((widths, index) => {
    const maxLevel = Math.max(0, widths.length - 1);
    const raw = initialLevels?.[index] ?? 0;
    return Math.min(Math.max(Math.trunc(raw), 0), maxLevel);
  });
}

export function sameCompactTabLevels(
  left: readonly number[],
  right: readonly number[],
): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

/**
 * Water-filling prefix allocation across compact tabs.
 *
 * When `initialLevels` is omitted, each tab begins at level 0 (single-character
 * square tile). When `initialLevels` is supplied (during widening drags), tabs
 * grow monotonically from those levels so no badge shrinks while widening.
 */
export function fitCompactTabLevels(input: {
  readonly available: number;
  readonly gapPx: number;
  readonly tabs: readonly (readonly number[])[];
  readonly slackPx?: number;
  readonly initialLevels?: readonly number[];
}): readonly number[] {
  const levels = clampTabLevels(input.tabs, input.initialLevels);
  if (input.tabs.length === 0 || input.available <= 0) return levels;

  const slack = input.slackPx ?? COMPACT_FIT_SLACK_PX;
  const gapTotal =
    Math.max(0, input.gapPx) * Math.max(0, input.tabs.length - 1);
  const budget = input.available - slack - gapTotal;

  let used = 0;
  for (let index = 0; index < input.tabs.length; index += 1) {
    const widths = input.tabs[index];
    const level = levels[index] ?? 0;
    used += widths?.[level] ?? 0;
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

/**
 * Strictly monotonic shrink from `levels` when the strip narrows (`spare < 0`).
 *
 * Reduces the widest badge (breaking ties by highest level, then rightmost tab)
 * one step at a time until the row fits again, never allowing any other badge to
 * grow while the strip is shrinking.
 */
export function shrinkCompactTabLevels(input: {
  readonly available: number;
  readonly gapPx: number;
  readonly tabs: readonly (readonly number[])[];
  readonly levels: readonly number[];
  readonly slackPx?: number;
}): readonly number[] {
  const levels = clampTabLevels(input.tabs, input.levels);
  if (input.tabs.length === 0) return levels;

  const slack = input.slackPx ?? COMPACT_FIT_SLACK_PX;
  const gapTotal =
    Math.max(0, input.gapPx) * Math.max(0, input.tabs.length - 1);
  const budget = input.available - slack - gapTotal;

  let used = 0;
  for (let index = 0; index < input.tabs.length; index += 1) {
    const widths = input.tabs[index];
    const level = levels[index] ?? 0;
    used += widths?.[level] ?? 0;
  }

  while (used > budget) {
    let bestIndex = -1;
    let bestWidth = Number.NEGATIVE_INFINITY;
    let bestLevel = -1;

    for (let index = 0; index < input.tabs.length; index += 1) {
      const widths = input.tabs[index];
      const currentLevel = levels[index] ?? 0;
      if (widths === undefined || currentLevel <= 0) continue;

      const currentWidth = widths[currentLevel] ?? 0;
      if (
        bestIndex === -1 ||
        currentWidth > bestWidth ||
        (currentWidth === bestWidth &&
          (currentLevel > bestLevel ||
            (currentLevel === bestLevel && index > bestIndex)))
      ) {
        bestIndex = index;
        bestWidth = currentWidth;
        bestLevel = currentLevel;
      }
    }

    if (bestIndex === -1) break;
    const prevLevel = levels[bestIndex] ?? 0;
    const nextLevel = prevLevel - 1;
    levels[bestIndex] = nextLevel;
    const widths = input.tabs[bestIndex];
    const prevWidth = widths?.[prevLevel] ?? 0;
    const nextWidth = widths?.[nextLevel] ?? 0;
    used -= Math.max(0, prevWidth - nextWidth);
  }

  return levels;
}

/**
 * How much width the given levels leave unused: negative when they no longer
 * fit, which is the only thing that forces the strip to allocate again.
 */
export function compactSpareWidth(input: {
  readonly available: number;
  readonly gapPx: number;
  readonly tabs: readonly (readonly number[])[];
  readonly levels: readonly number[];
  readonly slackPx?: number;
}): number {
  const slack = input.slackPx ?? COMPACT_FIT_SLACK_PX;
  const gapTotal =
    Math.max(0, input.gapPx) * Math.max(0, input.tabs.length - 1);
  let used = 0;
  for (let index = 0; index < input.tabs.length; index += 1) {
    const widths = input.tabs[index];
    const level = Math.min(
      Math.max(Math.trunc(input.levels[index] ?? 0), 0),
      Math.max(0, (widths?.length ?? 1) - 1),
    );
    used += widths?.[level] ?? 0;
  }
  return input.available - slack - gapTotal - used;
}
