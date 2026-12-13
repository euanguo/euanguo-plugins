import {
  DEFAULT_MENTION_COLORS,
  MENTION_CATEGORY_IDS,
  MENTION_STYLE_OPTIONS,
} from "./constants.ts";
import type {
  InlineMentionsConfig,
  MentionCategoryId,
  MentionColorMap,
  MentionColorMode,
  MentionStylePreset,
  SaveInlineMentionsConfigInput,
} from "./types.ts";

const VALID_STYLES = new Set<MentionStylePreset>(
  MENTION_STYLE_OPTIONS.map((item) => item.id),
);

export function normalizeHex(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  if (/^#[0-9a-fA-F]{6}$/u.test(trimmed)) return trimmed.toLowerCase();
  const short = trimmed.match(/^#([0-9a-fA-F]{3})$/u);
  if (short) {
    const [r, g, b] = short[1]!.split("");
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return fallback;
}

export function cloneDefaultColors(): MentionColorMap {
  const out = {} as MentionColorMap;
  for (const id of MENTION_CATEGORY_IDS) {
    out[id] = {
      light: DEFAULT_MENTION_COLORS[id].light,
      dark: DEFAULT_MENTION_COLORS[id].dark,
    };
  }
  return out;
}

export function normalizeColors(input: unknown): MentionColorMap {
  const defaults = cloneDefaultColors();
  if (!input || typeof input !== "object") return defaults;
  const record = input as Record<string, unknown>;
  for (const id of MENTION_CATEGORY_IDS) {
    const rawPair = record[id];
    if (!rawPair || typeof rawPair !== "object") continue;
    const pair = rawPair as Record<string, unknown>;
    defaults[id] = {
      light: normalizeHex(pair.light, defaults[id].light),
      dark: normalizeHex(pair.dark, defaults[id].dark),
    };
  }
  return defaults;
}

export function isCategoryColorDefault(
  config: InlineMentionsConfig,
  category: MentionCategoryId,
): boolean {
  const current = config.colors[category];
  const def = DEFAULT_MENTION_COLORS[category];
  return (
    current.light.toLowerCase() === def.light.toLowerCase() &&
    current.dark.toLowerCase() === def.dark.toLowerCase()
  );
}

function readStyle(
  value: unknown,
  fallback: MentionStylePreset,
): MentionStylePreset {
  return typeof value === "string" && VALID_STYLES.has(value as MentionStylePreset)
    ? (value as MentionStylePreset)
    : fallback;
}

function readColorMode(value: unknown): MentionColorMode {
  return value === "accent" ? "accent" : "semantic";
}

function readTimestamp(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.trunc(value)
    : fallback;
}

export function createDefaultConfig(
  now: number = Date.now(),
): InlineMentionsConfig {
  return {
    version: 1,
    enabled: true,
    timelineStyle: "inline",
    composerStyle: "inline",
    coloredIcons: true,
    wrapTimelineLongMentions: true,
    colorMode: "semantic",
    colors: cloneDefaultColors(),
    updatedAt: now,
  };
}

export function normalizeConfig(
  input: unknown,
  now: number = Date.now(),
): InlineMentionsConfig {
  const defaults = createDefaultConfig(now);
  if (!input || typeof input !== "object") return defaults;
  const record = input as Record<string, unknown>;
  return {
    version: 1,
    enabled: record.enabled === false ? false : true,
    timelineStyle: readStyle(record.timelineStyle, defaults.timelineStyle),
    composerStyle: readStyle(record.composerStyle, defaults.composerStyle),
    coloredIcons: record.coloredIcons === false ? false : true,
    wrapTimelineLongMentions:
      record.wrapTimelineLongMentions === false ? false : true,
    colorMode: readColorMode(record.colorMode),
    colors: normalizeColors(record.colors),
    updatedAt: readTimestamp(record.updatedAt, now),
  };
}

export function toSaveInput(
  config: InlineMentionsConfig,
): SaveInlineMentionsConfigInput {
  return {
    enabled: config.enabled,
    timelineStyle: config.timelineStyle,
    composerStyle: config.composerStyle,
    coloredIcons: config.coloredIcons,
    wrapTimelineLongMentions: config.wrapTimelineLongMentions,
    colorMode: config.colorMode,
    colors: normalizeColors(config.colors),
  };
}
