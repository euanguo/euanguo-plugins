/**
 * ChatGPT Desktop theme derivation engine & `codex-theme-v1:` codec.
 *
 * Mirrors the desktop app's contrast scaling and surface/ink/accent mixing
 * formulas, compiling each light/dark VariantThemeConfig into BB's symmetric
 * semantic CSS custom properties.
 */
import { MANAGED_THEME_MARKER_PREFIX } from "./constants.ts";
import {
  ACCOUNT_ACCENT_MAP,
  BASE_VARIANT_DEFAULTS,
  DEFAULT_CONTRAST,
  OFFICIAL_PRESET_MAP,
  createVariantFromPreset,
  isOfficialPresetId,
  resolvePresetPalette,
} from "./presets.ts";
import type {
  AccountAccentId,
  ChatgptSkinConfig,
  ThemeVariant,
  VariantThemeConfig,
} from "./types.ts";

export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

const WHITE: RgbColor = { r: 255, g: 255, b: 255 };

export const CODEX_THEME_PREFIX = "codex-theme-v1:";

const DEFAULT_UI_FONT =
  '"OpenAI Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
const DEFAULT_MONO_FONT =
  'ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace';
const DEFAULT_TERMINAL_FONT =
  '"Berkeley Mono", "JetBrains Mono", "IBM Plex Mono", "Source Code Pro", "JetBrainsMono Nerd Font Mono", "MesloLGS NF", "Symbols Nerd Font Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace';

function clampUnit(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function normalizeHex(value: string, fallback: string): string {
  const trimmed = value.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    const [, r, g, b] = trimmed;
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return fallback.toLowerCase();
}

export function clampContrast(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(100, Math.max(0, Math.round(value)));
}

export function hexToRgb(hex: string): RgbColor {
  const clean = normalizeHex(hex, "#000000").slice(1);
  return {
    r: Number.parseInt(clean.slice(0, 2), 16),
    g: Number.parseInt(clean.slice(2, 4), 16),
    b: Number.parseInt(clean.slice(4, 6), 16),
  };
}

export function rgbToHex({ r, g, b }: RgbColor): string {
  const channel = (n: number) =>
    Math.min(255, Math.max(0, Math.round(n)))
      .toString(16)
      .padStart(2, "0");
  return `#${channel(r)}${channel(g)}${channel(b)}`;
}

export function mixRgb(a: RgbColor, b: RgbColor, ratio: number): RgbColor {
  const t = Math.min(1, Math.max(0, ratio));
  return {
    r: Math.round(a.r + (b.r - a.r) * t),
    g: Math.round(a.g + (b.g - a.g) * t),
    b: Math.round(a.b + (b.b - a.b) * t),
  };
}

export function mixHex(a: string, b: string, ratio: number): string {
  return rgbToHex(mixRgb(hexToRgb(a), hexToRgb(b), ratio));
}

export function rgba(rgb: RgbColor, alpha: number): string {
  const a = Math.min(1, Math.max(0, alpha))
    .toFixed(3)
    .replace(/0+$/, "")
    .replace(/\.$/, "");
  return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${a})`;
}

function linearizeChannel(channel: number): number {
  const s = channel / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(rgb: RgbColor): number {
  return (
    0.2126 * linearizeChannel(rgb.r) +
    0.7152 * linearizeChannel(rgb.g) +
    0.0722 * linearizeChannel(rgb.b)
  );
}

export function contrastRatio(aHex: string, bHex: string): number {
  const l1 = relativeLuminance(hexToRgb(aHex)) + 0.05;
  const l2 = relativeLuminance(hexToRgb(bHex)) + 0.05;
  return Math.max(l1, l2) / Math.min(l1, l2);
}

/** Pick crisp foreground text (`#0d0d0d`, `#000000`, or `#ffffff`) that clears
 * WCAG AA (4.5:1) over any solid fill. */
export function pickOnAccentForeground(accentHex: string): string {
  const rgb = hexToRgb(accentHex);
  const onWhite = contrastRatio("#ffffff", accentHex);
  const onDark = contrastRatio("#0d0d0d", accentHex);

  // Preserve ChatGPT's vibrant cobalt blue preference ONLY when white clears AA.
  if (rgb.b > rgb.r && rgb.b > rgb.g && onWhite >= 4.5) {
    const chroma = rgb.b - Math.min(rgb.r, rgb.g);
    const hue = chroma === 0 ? 0 : ((rgb.r - rgb.g) / chroma + 4) * 60;
    if (
      (chroma / rgb.b >= 0.8 && hue >= 205 && hue <= 212) ||
      (chroma / rgb.b >= 0.6 && hue >= 218 && hue <= 233 && relativeLuminance(rgb) <= 0.21)
    ) {
      return "#ffffff";
    }
  }

  if (onDark >= onWhite) {
    return onDark >= 4.5 ? "#0d0d0d" : "#000000";
  }
  return "#ffffff";
}

/**
 * Derive a subdued text tier strictly along the authentic `canvas -> ink` ramp
 * so it stays harmonious with the preset hue, never overshoots primary `--ink`,
 * and clears `targetRatio` whenever the preset's own ink supports it.
 */
export function deriveTextTier(
  inkHex: string,
  bgHex: string,
  baseInkRatio: number,
  targetRatio: number,
  maxCapFraction = 0.96,
): string {
  const inkContrast = contrastRatio(inkHex, bgHex);
  const effectiveTarget = Math.min(
    targetRatio,
    Math.max(3.0, inkContrast * maxCapFraction),
  );
  const baseRatio = clampUnit(baseInkRatio, 0.25, 0.96);
  const initial = mixHex(bgHex, inkHex, baseRatio);
  if (contrastRatio(initial, bgHex) >= effectiveTarget) {
    return initial;
  }

  let lo = baseRatio;
  let hi = 0.96;
  for (let i = 0; i < 12; i += 1) {
    const mid = (lo + hi) / 2;
    const candidate = mixHex(bgHex, inkHex, mid);
    if (contrastRatio(candidate, bgHex) >= effectiveTarget) {
      hi = mid;
    } else {
      lo = mid;
    }
  }
  return mixHex(bgHex, inkHex, hi);
}

/** Shift a semantic hue toward ink/white/black until it clears WCAG AA (4.5:1) on bg. */
export function ensureReadableText(
  colorHex: string,
  bgHex: string,
  variant: ThemeVariant,
  targetRatio = 4.5,
): string {
  const normalized = normalizeHex(colorHex, variant === "dark" ? "#ffffff" : "#1a1c1f");
  if (contrastRatio(normalized, bgHex) >= targetRatio) return normalized;
  const target = variant === "dark" ? "#ffffff" : "#000000";
  for (let step = 1; step <= 20; step += 1) {
    const candidate = mixHex(normalized, target, step / 20);
    if (contrastRatio(candidate, bgHex) >= targetRatio) return candidate;
  }
  return target;
}

/** ChatGPT desktop non-linear contrast factor (base 45 light / 60 dark). */
export function normalizedContrast(
  contrast: number,
  variant: ThemeVariant,
): number {
  const base = DEFAULT_CONTRAST[variant];
  const baseNorm = base / 100;
  const linear = contrast / 100 + ((contrast - base) / 60) * 0.7;
  return contrast <= base ? linear : baseNorm + (linear - baseNorm) * 2;
}

export function isStockVariantConfig(
  cfg: VariantThemeConfig,
  variant: ThemeVariant,
): boolean {
  const stock = createVariantFromPreset("codex", variant, "default");
  return (
    cfg.presetId === stock.presetId &&
    cfg.accentSource === stock.accentSource &&
    cfg.accountAccent === stock.accountAccent &&
    cfg.surface.toLowerCase() === stock.surface.toLowerCase() &&
    cfg.ink.toLowerCase() === stock.ink.toLowerCase() &&
    cfg.accent.toLowerCase() === stock.accent.toLowerCase() &&
    cfg.contrast === stock.contrast &&
    cfg.opaqueWindows === stock.opaqueWindows &&
    cfg.semanticColors.diffAdded.toLowerCase() ===
      stock.semanticColors.diffAdded.toLowerCase() &&
    cfg.semanticColors.diffRemoved.toLowerCase() ===
      stock.semanticColors.diffRemoved.toLowerCase() &&
    cfg.semanticColors.skill.toLowerCase() ===
      stock.semanticColors.skill.toLowerCase() &&
    (cfg.fonts.ui ?? null) === null &&
    (cfg.fonts.code ?? null) === null
  );
}

export function isStockSkinConfig(config: ChatgptSkinConfig): boolean {
  return (
    isStockVariantConfig(config.light, "light") &&
    isStockVariantConfig(config.dark, "dark")
  );
}

export function sanitizeFontFamily(value: string | null | undefined): string | null {
  if (!value) return null;
  // Strip characters that could break CSS declarations or inject rules.
  const cleaned = value.replace(/[;{}<>\\]/g, "").trim();
  return cleaned.length > 0 ? cleaned.slice(0, 160) : null;
}

export interface DerivedVariantTokens {
  cssVars: Record<string, string>;
  codeHighlightVars: Record<string, string>;
  submitActionOverride?: {
    bg: string;
    fg: string;
  };
}

/**
 * Derive BB semantic CSS tokens for one variant (light or dark) from a
 * ChatGPT desktop theme configuration.
 */
export function deriveVariantTokens(
  cfg: VariantThemeConfig,
  variant: ThemeVariant,
): DerivedVariantTokens {
  const base = BASE_VARIANT_DEFAULTS[variant];
  const surfaceHex = normalizeHex(cfg.surface, base.surface);
  const inkHex = normalizeHex(cfg.ink, base.ink);
  const contrast = clampContrast(cfg.contrast, base.contrast);

  const isAccountAccent = cfg.accentSource === "chatgpt";
  const accountAccentEntry =
    ACCOUNT_ACCENT_MAP[cfg.accountAccent] ?? ACCOUNT_ACCENT_MAP.default;

  const accentHex = normalizeHex(
    isAccountAccent ? accountAccentEntry[variant].accent : cfg.accent,
    base.accent,
  );
  const diffAddedHex = normalizeHex(
    cfg.semanticColors.diffAdded,
    base.semanticColors.diffAdded,
  );
  const diffRemovedHex = normalizeHex(
    cfg.semanticColors.diffRemoved,
    base.semanticColors.diffRemoved,
  );
  const skillHex = normalizeHex(
    cfg.semanticColors.skill,
    base.semanticColors.skill,
  );

  const surfaceRgb = hexToRgb(surfaceHex);
  const inkRgb = hexToRgb(inkHex);

  const cFactor = normalizedContrast(contrast, variant);
  const isLight = variant === "light";

  // Keep `--canvas` anchored directly on the preset's authentic `surface` so
  // reading panes, Markdown previews, diffs, and editors never shift darker
  // than the theme's true base. Derive chrome & inset surfaces monotonically
  // toward `--ink` (receding in light mode, lifting in dark mode), matching
  // BB's surface contract (`theme.css` + `[data-surface-tone="sidebar"]`).
  const canvasRgb = surfaceRgb;
  const canvasHex = surfaceHex;

  const sidebarRatio = isLight
    ? clampUnit(0.02 + 0.015 * cFactor, 0.012, 0.08)
    : clampUnit(0.035 + 0.022 * cFactor, 0.02, 0.11);
  const sidebarRgb = mixRgb(surfaceRgb, inkRgb, sidebarRatio);

  const cardRgb = isLight
    ? surfaceRgb
    : mixRgb(surfaceRgb, inkRgb, clampUnit(0.028 + 0.02 * cFactor, 0.02, 0.09));
  const popoverRgb = isLight
    ? mixRgb(surfaceRgb, WHITE, clampUnit(0.14 + 0.12 * cFactor, 0.08, 0.4))
    : mixRgb(surfaceRgb, inkRgb, clampUnit(0.07 + 0.055 * cFactor, 0.05, 0.22));
  const controlRgb = isLight
    ? mixRgb(surfaceRgb, WHITE, clampUnit(0.12 + 0.08 * cFactor, 0.06, 0.32))
    : mixRgb(surfaceRgb, inkRgb, clampUnit(0.075 + 0.045 * cFactor, 0.055, 0.2));

  // Translucent ink washes composite cleanly over both `--canvas` and
  // `--sidebar` (e.g. `FilePreviewHeaderFrame`'s `bg-sidebar > bg-surface-raised`
  // and `sidebar.tsx`'s `bg-sidebar bg-[linear-gradient(var(--surface-recessed))]`).
  const raisedAlpha = isLight
    ? clampUnit(0.02 + 0.012 * cFactor, 0.015, 0.065)
    : clampUnit(0.024 + 0.014 * cFactor, 0.018, 0.07);
  const recessedAlpha = isLight
    ? clampUnit(0.045 + 0.022 * cFactor, 0.032, 0.12)
    : clampUnit(0.052 + 0.024 * cFactor, 0.04, 0.13);
  const recessedSoftAlpha = isLight
    ? clampUnit(0.032 + 0.015 * cFactor, 0.024, 0.085)
    : clampUnit(0.036 + 0.016 * cFactor, 0.028, 0.09);

  const raisedCss = rgba(inkRgb, raisedAlpha);
  const raisedSolidHex = rgbToHex(mixRgb(canvasRgb, inkRgb, raisedAlpha));
  const recessedCss = rgba(inkRgb, recessedAlpha);
  const recessedSolidHex = rgbToHex(mixRgb(canvasRgb, inkRgb, recessedAlpha));
  const recessedSoftSolidHex = rgbToHex(mixRgb(canvasRgb, inkRgb, recessedSoftAlpha));

  const cardHex = rgbToHex(cardRgb);
  const popoverHex = rgbToHex(popoverRgb);
  const controlHex = rgbToHex(controlRgb);
  const sidebarHex = rgbToHex(sidebarRgb);

  const borderAlpha = clampUnit(0.06 + 0.04 * cFactor, 0.05, 0.32);
  const inputBorderAlpha = isLight
    ? clampUnit(0.18 + 0.08 * cFactor, 0.14, 0.36)
    : clampUnit(0.14 + 0.06 * cFactor, 0.11, 0.32);
  const hoverAlpha = clampUnit((isLight ? 0.065 : 0.06) + 0.03 * cFactor, 0.04, 0.22);
  const activeAlpha = clampUnit((isLight ? 0.1 : 0.095) + 0.04 * cFactor, 0.07, 0.3);
  const secondaryBtnAlpha = clampUnit(0.04 + 0.02 * cFactor, 0.03, 0.18);
  const trackOffAlpha = clampUnit(0.085 + 0.03 * cFactor, 0.06, 0.28);
  const sidebarAccentAlpha = clampUnit((isLight ? 0.05 : 0.065) + 0.02 * cFactor, 0.04, 0.18);

  const borderCss = rgba(inkRgb, borderAlpha);
  const inputBorderCss = rgba(inkRgb, inputBorderAlpha);
  const elevatedRingCss = rgba(inkRgb, clampUnit(borderAlpha * 1.35, 0.09, 0.3));
  const hoverCss = rgba(inkRgb, hoverAlpha);
  const activeCss = rgba(inkRgb, activeAlpha);
  const secondaryBtnCss = rgba(inkRgb, secondaryBtnAlpha);
  const trackOffCss = rgba(inkRgb, trackOffAlpha);
  const sidebarAccentCss = rgba(inkRgb, sidebarAccentAlpha);

  const opaque = Boolean(cfg.opaqueWindows);
  const elevatedBg = opaque
    ? popoverHex
    : `color-mix(in oklab, ${popoverHex} 90%, transparent)`;
  const cmdkBg = opaque
    ? popoverHex
    : `color-mix(in oklab, ${popoverHex} 95%, transparent)`;
  const composerBg = opaque
    ? controlHex
    : `color-mix(in oklab, ${controlHex} 88%, transparent)`;
  const overlayBlur = opaque ? "0px" : "8px";
  const composerBlur = opaque ? "0px" : "16px";

  const palette = cfg.palette ?? resolvePresetPalette(cfg.presetId, variant);

  const primaryFg = pickOnAccentForeground(accentHex);
  const destructiveFg = pickOnAccentForeground(diffRemovedHex);
  const destructiveText = ensureReadableText(diffRemovedHex, canvasHex, variant, 4.5);
  const successText = ensureReadableText(diffAddedHex, canvasHex, variant, 4.5);
  const diffAddedReadable = ensureReadableText(diffAddedHex, canvasHex, variant, 4.5);
  const diffRemovedReadable = ensureReadableText(diffRemovedHex, canvasHex, variant, 4.5);
  const prMergedReadable = ensureReadableText(skillHex, canvasHex, variant, 4.5);
  const warningBase = palette?.orange ?? "#ff8549";
  const warningText = ensureReadableText(warningBase, canvasHex, variant, 4.5);
  const attentionBase = palette?.yellow ?? "#ffd240";
  const attentionReadable = ensureReadableText(attentionBase, canvasHex, variant, 3.2);

  // Focus ring clears WCAG 1.4.11 (>= 3:1) against both canvas and sidebar.
  const ringBgRef = isLight ? sidebarHex : canvasHex;
  const ringColor = ensureReadableText(accentHex, ringBgRef, variant, 3.2);

  const timelineAccent = ensureReadableText(accentHex, canvasHex, variant, 4.5);

  const mutedTextMix = clampUnit(0.66 + 0.08 * cFactor, 0.6, 0.88);
  const readbackTextMix = clampUnit(0.6 + 0.08 * cFactor, 0.54, 0.84);
  const subtleTextMix = clampUnit(0.54 + 0.08 * cFactor, 0.48, 0.78);
  const mutedFg = deriveTextTier(inkHex, canvasHex, mutedTextMix, 5.5, 0.94);
  const readbackFg = deriveTextTier(inkHex, canvasHex, readbackTextMix, 4.8, 0.88);
  const subtleFg = deriveTextTier(inkHex, canvasHex, subtleTextMix, 4.5, 0.82);

  const uiFont = sanitizeFontFamily(cfg.fonts.ui);
  const codeFont = sanitizeFontFamily(cfg.fonts.code);

  // Derive 16-color terminal ANSI palette from preset surface/ink/palette so
  // xterm terminals follow every preset and custom theme cleanly.
  const baseRed = palette?.red ?? diffRemovedHex;
  const baseGreen = palette?.green ?? diffAddedHex;
  const baseYellow = palette?.yellow ?? palette?.orange ?? (isLight ? "#b58900" : "#ffd240");
  const baseBlue = palette?.blue ?? accentHex;
  const baseMagenta = palette?.purple ?? skillHex;
  const baseCyan = mixHex(baseBlue, baseGreen, 0.45);
  const ansiContrastFloor = isLight ? 3.5 : 3.8;
  const ansiBrightTarget = isLight ? "#000000" : "#ffffff";

  const ansiColors: readonly string[] = isLight
    ? [
        inkHex,
        ensureReadableText(baseRed, sidebarHex, "light", ansiContrastFloor),
        ensureReadableText(baseGreen, sidebarHex, "light", ansiContrastFloor),
        ensureReadableText(baseYellow, sidebarHex, "light", ansiContrastFloor),
        ensureReadableText(baseBlue, sidebarHex, "light", ansiContrastFloor),
        ensureReadableText(baseMagenta, sidebarHex, "light", ansiContrastFloor),
        ensureReadableText(baseCyan, sidebarHex, "light", ansiContrastFloor),
        rgbToHex(mixRgb(surfaceRgb, inkRgb, 0.16)),
        rgbToHex(mixRgb(inkRgb, surfaceRgb, 0.42)),
        ensureReadableText(mixHex(baseRed, ansiBrightTarget, 0.08), sidebarHex, "light", 3.2),
        ensureReadableText(mixHex(baseGreen, ansiBrightTarget, 0.08), sidebarHex, "light", 3.2),
        ensureReadableText(mixHex(baseYellow, ansiBrightTarget, 0.08), sidebarHex, "light", 3.2),
        ensureReadableText(mixHex(baseBlue, ansiBrightTarget, 0.08), sidebarHex, "light", 3.2),
        ensureReadableText(mixHex(baseMagenta, ansiBrightTarget, 0.08), sidebarHex, "light", 3.2),
        ensureReadableText(mixHex(baseCyan, ansiBrightTarget, 0.08), sidebarHex, "light", 3.2),
        surfaceHex,
      ]
    : [
        surfaceHex,
        ensureReadableText(baseRed, sidebarHex, "dark", ansiContrastFloor),
        ensureReadableText(baseGreen, sidebarHex, "dark", ansiContrastFloor),
        ensureReadableText(baseYellow, sidebarHex, "dark", ansiContrastFloor),
        ensureReadableText(baseBlue, sidebarHex, "dark", ansiContrastFloor),
        ensureReadableText(baseMagenta, sidebarHex, "dark", ansiContrastFloor),
        ensureReadableText(baseCyan, sidebarHex, "dark", ansiContrastFloor),
        rgbToHex(mixRgb(inkRgb, surfaceRgb, 0.14)),
        rgbToHex(mixRgb(inkRgb, surfaceRgb, 0.45)),
        ensureReadableText(mixHex(baseRed, ansiBrightTarget, 0.16), sidebarHex, "dark", 4.2),
        ensureReadableText(mixHex(baseGreen, ansiBrightTarget, 0.16), sidebarHex, "dark", 4.2),
        ensureReadableText(mixHex(baseYellow, ansiBrightTarget, 0.16), sidebarHex, "dark", 4.2),
        ensureReadableText(mixHex(baseBlue, ansiBrightTarget, 0.16), sidebarHex, "dark", 4.2),
        ensureReadableText(mixHex(baseMagenta, ansiBrightTarget, 0.16), sidebarHex, "dark", 4.2),
        ensureReadableText(mixHex(baseCyan, ansiBrightTarget, 0.16), sidebarHex, "dark", 4.2),
        inkHex,
      ];

  const ansiCssVars: Record<string, string> = {};
  for (let i = 0; i < 16; i += 1) {
    const c = ansiColors[i];
    ansiCssVars[`--ansi-${i}`] = c;
    ansiCssVars[`--ansi-bg-fg-${i}`] = pickOnAccentForeground(c);
  }

  const shadowVars: Record<string, string> = isLight
    ? {
        "--chatgpt-elevated-shadow": "0 8px 16px -4px rgba(0, 0, 0, 0.12)",
        "--shadow-color": "rgba(0, 0, 0, 0.08)",
        "--shadow-2xs": "0 1px 1px 0 rgba(0, 0, 0, 0.03)",
        "--shadow-xs": "0 1px 2px 0 rgba(0, 0, 0, 0.04)",
        "--shadow-sm":
          "0 1px 3px 0 rgba(0, 0, 0, 0.06), 0 1px 2px -1px rgba(0, 0, 0, 0.04)",
        "--shadow":
          "0 2px 6px -1px rgba(0, 0, 0, 0.07), 0 1px 2px -1px rgba(0, 0, 0, 0.04)",
        "--shadow-md":
          "0 4px 12px -2px rgba(0, 0, 0, 0.08), 0 2px 4px -2px rgba(0, 0, 0, 0.04)",
        "--shadow-lift": "0 -4px 16px -4px rgba(0, 0, 0, 0.06)",
        "--shadow-lg":
          "0 8px 16px -4px rgba(0, 0, 0, 0.12), 0 2px 6px -2px rgba(0, 0, 0, 0.05)",
        "--shadow-xl":
          "0 12px 24px -6px rgba(0, 0, 0, 0.14), 0 4px 8px -4px rgba(0, 0, 0, 0.06)",
        "--shadow-2xl": "0 20px 40px -10px rgba(0, 0, 0, 0.18)",
      }
    : {
        "--chatgpt-elevated-shadow": "0 8px 16px -4px rgba(0, 0, 0, 0.28)",
        "--shadow-color": "rgba(0, 0, 0, 0.36)",
        "--shadow-2xs": "0 1px 1px 0 rgba(0, 0, 0, 0.18)",
        "--shadow-xs": "0 1px 2px 0 rgba(0, 0, 0, 0.22)",
        "--shadow-sm":
          "0 2px 4px -1px rgba(0, 0, 0, 0.28), 0 1px 2px -1px rgba(0, 0, 0, 0.2)",
        "--shadow":
          "0 3px 8px -2px rgba(0, 0, 0, 0.32), 0 1px 3px -1px rgba(0, 0, 0, 0.22)",
        "--shadow-md":
          "0 6px 14px -3px rgba(0, 0, 0, 0.36), 0 2px 6px -2px rgba(0, 0, 0, 0.24)",
        "--shadow-lift": "0 -4px 16px -4px rgba(0, 0, 0, 0.28)",
        "--shadow-lg":
          "0 8px 18px -4px rgba(0, 0, 0, 0.4), 0 3px 8px -3px rgba(0, 0, 0, 0.28)",
        "--shadow-xl":
          "0 14px 28px -6px rgba(0, 0, 0, 0.46), 0 6px 12px -4px rgba(0, 0, 0, 0.32)",
        "--shadow-2xl": "0 22px 44px -10px rgba(0, 0, 0, 0.56)",
      };

  const cssVars: Record<string, string> = {
    "--canvas": canvasHex,
    "--ink": inkHex,
    "--primary": accentHex,
    "--primary-foreground": primaryFg,
    "--ring": ringColor,

    "--popover": popoverHex,
    "--chatgpt-elevated": elevatedBg,
    "--chatgpt-cmdk": cmdkBg,
    "--chatgpt-elevated-ring": elevatedRingCss,
    "--chatgpt-overlay-blur": overlayBlur,
    "--chatgpt-composer-blur": composerBlur,

    "--muted-foreground": mutedFg,
    "--subtle-foreground": subtleFg,
    "--readback-foreground": readbackFg,

    "--destructive": diffRemovedHex,
    "--destructive-foreground": destructiveFg,
    "--destructive-text": destructiveText,
    "--success": diffAddedHex,
    "--success-foreground": successText,
    "--warning": warningBase,
    "--warning-text": warningText,
    "--attention": attentionReadable,
    "--diff-added": diffAddedReadable,
    "--diff-removed": diffRemovedReadable,
    "--pr-merged": prMergedReadable,
    "--timeline-accent": timelineAccent,
    "--version-upgrade": "var(--timeline-accent)",

    "--surface-recessed": recessedCss,
    "--surface-recessed-solid": recessedSolidHex,
    "--surface-recessed-soft-solid": recessedSoftSolidHex,
    "--surface-raised": raisedCss,
    "--surface-raised-solid": raisedSolidHex,
    "--state-hover": hoverCss,
    "--state-active": activeCss,

    "--card": cardHex,
    "--secondary": "var(--chatgpt-button-secondary)",
    "--accent": "var(--state-hover)",
    "--muted": "var(--chatgpt-track-off)",
    "--border": borderCss,
    "--border-hairline": "var(--border)",
    "--border-seam": "var(--border)",
    "--input": inputBorderCss,

    "--chatgpt-control": opaque ? controlHex : rgba(controlRgb, 0.96),
    "--chatgpt-composer": composerBg,
    "--chatgpt-track-off": trackOffCss,
    "--chatgpt-button-secondary": secondaryBtnCss,
    "--chatgpt-select": controlHex,
    "--chatgpt-field-border": "var(--input)",

    "--sidebar": sidebarHex,
    "--sidebar-accent": sidebarAccentCss,
    "--sidebar-border": "var(--border)",
    "--sidebar-ring": "var(--ring)",
    "--sidebar-search-match": `color-mix(in oklab, var(--primary) 16%, var(--sidebar))`,
    "--surface-selected": `color-mix(in oklab, var(--primary) ${isLight ? 14 : 16}%, transparent)`,
    "--surface-selected-border": `color-mix(in oklab, var(--primary) 35%, transparent)`,

    "--font-sans": uiFont ? `${uiFont}, ${DEFAULT_UI_FONT}` : DEFAULT_UI_FONT,
    "--font-mono": codeFont ? `${codeFont}, ${DEFAULT_MONO_FONT}` : DEFAULT_MONO_FONT,
    "--font-terminal": codeFont
      ? `${codeFont}, ${DEFAULT_TERMINAL_FONT}`
      : DEFAULT_TERMINAL_FONT,

    ...shadowVars,
    ...ansiCssVars,
  };

  // Syntax colors for Markdown fenced code blocks (`.bb-code-highlight`) and
  // generated VS Code / TextMate / Monaco code themes.
  const codeBgForContrast = recessedSolidHex;
  const keywordBase = palette?.purple ?? skillHex;
  const classBase = palette?.blue ?? accentHex;
  const propertyBase = palette
    ? mixHex(palette.blue, palette.purple, 0.5)
    : mixHex(accentHex, skillHex, 0.5);

  const codeHighlightVars: Record<string, string> = {
    "--sh-comment": deriveTextTier(inkHex, codeBgForContrast, 0.58, 4.5, 0.85),
    "--sh-keyword": ensureReadableText(keywordBase, codeBgForContrast, variant, 4.5),
    "--sh-string": ensureReadableText(
      palette?.green ?? diffAddedHex,
      codeBgForContrast,
      variant,
      4.5,
    ),
    "--sh-class": ensureReadableText(classBase, codeBgForContrast, variant, 4.5),
    "--sh-property": ensureReadableText(
      propertyBase,
      codeBgForContrast,
      variant,
      4.5,
    ),
    "--sh-entity": ensureReadableText(
      palette?.orange ?? palette?.red ?? diffRemovedHex,
      codeBgForContrast,
      variant,
      4.5,
    ),
    "--sh-jsxliterals": ensureReadableText(
      palette?.yellow ?? warningBase,
      codeBgForContrast,
      variant,
      4.5,
    ),
  };

  const submitActionOverride =
    isAccountAccent && cfg.accountAccent !== "default"
      ? {
          bg: accountAccentEntry[variant].submitBackground,
          fg: pickOnAccentForeground(accountAccentEntry[variant].submitBackground),
        }
      : undefined;

  return { cssVars, codeHighlightVars, submitActionOverride };
}

function formatDeclBlock(vars: Record<string, string>): string {
  return Object.entries(vars)
    .map(([k, v]) => `  ${k}: ${v};`)
    .join("\n");
}

/**
 * Compile the user's ChatGPT Skin configuration into a minimal override
 * stylesheet injected after `#bb-app-theme`. Returns `""` when both variants
 * are stock ChatGPT Default so base `themes/chatgpt.css` runs untouched.
 */
export function compileThemeOverrideCss(config: ChatgptSkinConfig): string {
  if (isStockSkinConfig(config)) return "";

  const light = deriveVariantTokens(config.light, "light");
  const dark = deriveVariantTokens(config.dark, "dark");

  const blocks: string[] = [
    "/* bb-plugin-chatgpt-skin — runtime preset & custom token overrides */",
    `:root,\n.light {\n${formatDeclBlock(light.cssVars)}\n}`,
    `.dark {\n${formatDeclBlock(dark.cssVars)}\n}`,
    `.bb-app-shell .bb-code-highlight,\n.bb-app-shell .light .bb-code-highlight {\n${formatDeclBlock(light.codeHighlightVars)}\n}`,
    `.dark .bb-app-shell .bb-code-highlight,\n.bb-app-shell .dark .bb-code-highlight {\n${formatDeclBlock(dark.codeHighlightVars)}\n}`,
  ];

  if (light.submitActionOverride) {
    blocks.push(
      `.light .bb-app-shell [data-promptbox] [data-promptbox-submit-action]:not(:disabled),\n:root:not(.dark) .bb-app-shell [data-promptbox] [data-promptbox-submit-action]:not(:disabled) {\n  background-color: ${light.submitActionOverride.bg} !important;\n  color: ${light.submitActionOverride.fg} !important;\n}`,
    );
  }
  if (dark.submitActionOverride) {
    blocks.push(
      `.dark .bb-app-shell [data-promptbox] [data-promptbox-submit-action]:not(:disabled) {\n  background-color: ${dark.submitActionOverride.bg} !important;\n  color: ${dark.submitActionOverride.fg} !important;\n}`,
    );
  }

  return blocks.join("\n\n");
}

/**
 * Compile Sections 2 (Light), 3 (Dark), and 4 (Markdown `.bb-code-highlight`)
 * for the base `themes/chatgpt.css` file so static and derived palettes share
 * a single source of truth with zero token drift.
 */
export function compileBaseThemeTokenSections(
  config: ChatgptSkinConfig,
): string {
  const light = deriveVariantTokens(config.light, "light");
  const dark = deriveVariantTokens(config.dark, "dark");

  return [
    "/* ===================================================================== */",
    "/* 2. Light mode                                                          */",
    "/* ===================================================================== */",
    "",
    `:root,\n.light {\n${formatDeclBlock(light.cssVars)}\n}`,
    "",
    "/* ===================================================================== */",
    "/* 3. Dark mode                                                           */",
    "/* ===================================================================== */",
    "",
    `.dark {\n${formatDeclBlock(dark.cssVars)}\n}`,
    "",
    "/* ===================================================================== */",
    "/* 4. Markdown fenced code blocks (sugar-high `.bb-code-highlight`)       */",
    "/*    Scoped under `.bb-app-shell` so specificity beats BB's lazy-loaded  */",
    "/*    `markdown-code-highlight.css`, which appends to `<head>` AFTER      */",
    "/*    `#bb-app-theme` when MarkdownPreview mounts.                        */",
    "/* ===================================================================== */",
    "",
    `.bb-app-shell .bb-code-highlight,\n.bb-app-shell .light .bb-code-highlight {\n${formatDeclBlock(light.codeHighlightVars)}\n}`,
    "",
    `.dark .bb-app-shell .bb-code-highlight,\n.bb-app-shell .dark .bb-code-highlight {\n${formatDeclBlock(dark.codeHighlightVars)}\n}`,
  ].join("\n");
}

export interface VscodeCodeTheme {
  name: string;
  type: ThemeVariant;
  colors: Record<string, string>;
  tokenColors: Array<{
    scope?: string | string[];
    settings: {
      background?: string;
      foreground?: string;
      fontStyle?: string;
    };
  }>;
}

/**
 * Compile a complete VS Code / TextMate / Monaco code theme JSON for one
 * variant. Serves as the single source of truth for both static
 * `themes/chatgpt-code-*.json` and managed preset `pierre-*.json`.
 */
export function compileVscodeCodeTheme(
  cfg: VariantThemeConfig,
  variant: ThemeVariant,
): VscodeCodeTheme {
  const { cssVars, codeHighlightVars } = deriveVariantTokens(cfg, variant);
  const isLight = variant === "light";
  const bg = cssVars["--canvas"];
  const fg = cssVars["--ink"];
  const accent = cssVars["--primary"];
  const diffAdded = cssVars["--diff-added"];
  const diffRemoved = cssVars["--diff-removed"];
  const bgRgb = hexToRgb(bg);
  const fgRgb = hexToRgb(fg);
  const lineHighlight = rgbToHex(mixRgb(bgRgb, fgRgb, isLight ? 0.04 : 0.06));
  const lineNumber = deriveTextTier(fg, bg, 0.52, 3.5, 0.78);
  const punctuation = deriveTextTier(fg, bg, 0.7, 4.5, 0.85);

  const presetLabel = isOfficialPresetId(cfg.presetId)
    ? OFFICIAL_PRESET_MAP[cfg.presetId].label
    : "Custom";

  const comment = codeHighlightVars["--sh-comment"];
  const keyword = codeHighlightVars["--sh-keyword"];
  const str = codeHighlightVars["--sh-string"];
  const fnClass = codeHighlightVars["--sh-class"];
  const prop = codeHighlightVars["--sh-property"];
  const entity = codeHighlightVars["--sh-entity"];
  const literal = codeHighlightVars["--sh-jsxliterals"];

  return {
    name: `ChatGPT Skin ${presetLabel} (${isLight ? "Light" : "Dark"})`,
    type: variant,
    colors: {
      "editor.background": bg,
      "editor.foreground": fg,
      "editorCursor.foreground": fg,
      "editor.lineHighlightBackground": lineHighlight,
      "editor.selectionBackground": `${accent}${isLight ? "2e" : "38"}`,
      "editor.inactiveSelectionBackground": `${fg}18`,
      "editor.findMatchBackground": `${accent}${isLight ? "44" : "52"}`,
      "editor.findMatchHighlightBackground": `${accent}29`,
      "editorLineNumber.foreground": lineNumber,
      "editorLineNumber.activeForeground": fg,
      "editorIndentGuide.background": `${fg}16`,
      "editorIndentGuide.activeBackground": `${fg}30`,
      "editorBracketMatch.background": `${accent}24`,
      "editorBracketMatch.border": `${accent}80`,
      "editorGutter.addedBackground": diffAdded,
      "editorGutter.deletedBackground": diffRemoved,
      "editorGutter.modifiedBackground": accent,
      "diffEditor.insertedTextBackground": `${diffAdded}26`,
      "diffEditor.removedTextBackground": `${diffRemoved}26`,
      "scrollbarSlider.background": `${fg}24`,
      "scrollbarSlider.hoverBackground": `${fg}40`,
      "scrollbarSlider.activeBackground": `${fg}59`,
    },
    tokenColors: [
      {
        settings: {
          background: bg,
          foreground: fg,
        },
      },
      {
        scope: [
          "comment",
          "punctuation.definition.comment",
          "comment.block.documentation",
          "comment.line.double-slash",
          "meta.diff.header.from-file",
          "meta.diff.header.to-file",
        ],
        settings: {
          foreground: comment,
          fontStyle: "italic",
        },
      },
      {
        scope: [
          "keyword",
          "keyword.control",
          "keyword.operator.new",
          "keyword.operator.expression",
          "storage",
          "storage.type",
          "storage.modifier",
          "variable.language",
          "keyword.other.unit",
          "entity.name.tag",
          "markup.heading",
        ],
        settings: {
          foreground: keyword,
        },
      },
      {
        scope: [
          "string",
          "string.quoted",
          "string.template",
          "punctuation.definition.string.begin",
          "punctuation.definition.string.end",
          "markup.inserted",
          "markup.changed.diff",
          "meta.property-value.css",
        ],
        settings: {
          foreground: str,
        },
      },
      {
        scope: [
          "entity.name.function",
          "support.function",
          "meta.function-call",
          "entity.name.type",
          "support.class",
          "entity.name.class",
          "meta.function",
          "entity.name.tag.css",
          "entity.name.tag.html",
          "support.type",
          "markup.underline.link",
        ],
        settings: {
          foreground: fnClass,
        },
      },
      {
        scope: [
          "variable",
          "variable.other",
          "variable.parameter",
          "variable.other.readwrite",
          "variable.other.property",
          "meta.definition.variable.name",
          "support.variable",
          "meta.property-name",
        ],
        settings: {
          foreground: prop,
        },
      },
      {
        scope: [
          "constant",
          "constant.numeric",
          "constant.language",
          "constant.character",
          "constant.character.escape",
          "constant.other",
          "constant.other.color",
          "support.constant",
          "entity.name.constant",
          "markup.inline.raw",
        ],
        settings: {
          foreground: entity,
        },
      },
      {
        scope: [
          "entity.other.attribute-name",
          "entity.other.attribute-name.class.css",
          "entity.other.attribute-name.id.css",
          "meta.attribute",
          "meta.object-literal.key",
          "support.type.property-name",
          "support.type.property-name.json",
          "support.variable.property",
          "string.regexp",
          "meta.embedded",
        ],
        settings: {
          foreground: literal,
        },
      },
      {
        scope: [
          "punctuation",
          "keyword.operator",
          "meta.brace",
          "meta.delimiter",
        ],
        settings: {
          foreground: punctuation,
        },
      },
      {
        scope: [
          "invalid",
          "invalid.illegal",
          "message.error",
          "markup.deleted",
        ],
        settings: {
          foreground: diffRemoved,
        },
      },
      {
        scope: "markup.italic",
        settings: {
          fontStyle: "italic",
        },
      },
      {
        scope: "markup.bold",
        settings: {
          fontStyle: "bold",
        },
      },
    ],
  };
}

function fnv1aHex(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/**
 * Deterministic fingerprint of the active light/dark theme settings, shared by
 * both server managed-theme sync and browser DOM override deduplication.
 */
export function computeThemeConfigHash(config: ChatgptSkinConfig): string {
  const canonical = JSON.stringify({
    light: config.light,
    dark: config.dark,
  });
  return fnv1aHex(canonical);
}

export interface ManagedThemeBundle {
  revisionHash: string;
  baseCssHash: string;
  marker: string;
  css: string;
  lightCodeTheme: VscodeCodeTheme;
  darkCodeTheme: VscodeCodeTheme;
}

/**
 * Compile the complete BB custom-theme bundle (`theme.css` + `pierre-light.json`
 * + `pierre-dark.json`) for syncing into BB's user theme directory.
 */
export function compileManagedThemeBundle(
  baseCss: string,
  config: ChatgptSkinConfig,
): ManagedThemeBundle {
  const revisionHash = computeThemeConfigHash(config);
  const baseCssHash = fnv1aHex(baseCss);
  const marker = `${MANAGED_THEME_MARKER_PREFIX}${revisionHash}-${baseCssHash}`;
  const overrideCss = compileThemeOverrideCss(config);
  const cssParts = [
    `/* ${marker} */`,
    baseCss.trimEnd(),
    ...(overrideCss ? [overrideCss] : []),
  ];
  return {
    revisionHash,
    baseCssHash,
    marker,
    css: `${cssParts.join("\n\n")}\n`,
    lightCodeTheme: compileVscodeCodeTheme(config.light, "light"),
    darkCodeTheme: compileVscodeCodeTheme(config.dark, "dark"),
  };
}

/**
 * Export a variant config to ChatGPT Desktop's `codex-theme-v1:` share string.
 */
export function exportCodexThemeString(
  variant: ThemeVariant,
  cfg: VariantThemeConfig,
): string {
  const payload = {
    codeThemeId: isOfficialPresetId(cfg.presetId) ? cfg.presetId : "codex",
    theme: {
      accent: cfg.accent,
      contrast: clampContrast(cfg.contrast, DEFAULT_CONTRAST[variant]),
      fonts: {
        code: cfg.fonts.code,
        ui: cfg.fonts.ui,
      },
      ink: cfg.ink,
      opaqueWindows: cfg.opaqueWindows,
      semanticColors: {
        diffAdded: cfg.semanticColors.diffAdded,
        diffRemoved: cfg.semanticColors.diffRemoved,
        skill: cfg.semanticColors.skill,
      },
      surface: cfg.surface,
    },
    variant,
  };
  return `${CODEX_THEME_PREFIX}${JSON.stringify(payload)}`;
}

export interface ImportedCodexTheme {
  variant: ThemeVariant;
  theme: VariantThemeConfig;
}

/**
 * Parse a ChatGPT Desktop `codex-theme-v1:` share string (either raw JSON or
 * URI-encoded JSON after the prefix).
 */
export function importCodexThemeString(rawInput: string): ImportedCodexTheme {
  const trimmed = rawInput.trim();
  if (!trimmed.startsWith(CODEX_THEME_PREFIX)) {
    throw new Error(`Theme string must start with "${CODEX_THEME_PREFIX}"`);
  }
  const body = trimmed.slice(CODEX_THEME_PREFIX.length).trim();
  const jsonText = body.startsWith("{") ? body : decodeURIComponent(body);
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error("Invalid JSON payload inside codex-theme-v1 string");
  }
  if (!parsed || typeof parsed !== "object") {
    throw new Error("Theme payload must be a JSON object");
  }
  const record = parsed as Record<string, unknown>;
  const variant = record.variant;
  if (variant !== "light" && variant !== "dark") {
    throw new Error('Theme variant must be "light" or "dark"');
  }

  const rawCodeThemeId =
    typeof record.codeThemeId === "string" ? record.codeThemeId : "codex";
  const presetId = isOfficialPresetId(rawCodeThemeId) ? rawCodeThemeId : "custom";
  const fallback = createVariantFromPreset(
    isOfficialPresetId(rawCodeThemeId) ? rawCodeThemeId : "codex",
    variant,
  );
  const rawTheme =
    record.theme && typeof record.theme === "object"
      ? (record.theme as Record<string, unknown>)
      : {};
  const rawSem =
    rawTheme.semanticColors && typeof rawTheme.semanticColors === "object"
      ? (rawTheme.semanticColors as Record<string, unknown>)
      : {};
  const rawFonts =
    rawTheme.fonts && typeof rawTheme.fonts === "object"
      ? (rawTheme.fonts as Record<string, unknown>)
      : {};

  const surface =
    typeof rawTheme.surface === "string"
      ? normalizeHex(rawTheme.surface, fallback.surface)
      : fallback.surface;
  const ink =
    typeof rawTheme.ink === "string"
      ? normalizeHex(rawTheme.ink, fallback.ink)
      : fallback.ink;
  const accent =
    typeof rawTheme.accent === "string"
      ? normalizeHex(rawTheme.accent, fallback.accent)
      : fallback.accent;
  const contrast =
    typeof rawTheme.contrast === "number"
      ? clampContrast(rawTheme.contrast, fallback.contrast)
      : fallback.contrast;
  const opaqueWindows =
    typeof rawTheme.opaqueWindows === "boolean"
      ? rawTheme.opaqueWindows
      : fallback.opaqueWindows;

  const accountAccent: AccountAccentId = "default";
  const palette = resolvePresetPalette(presetId, variant);

  return {
    variant,
    theme: {
      presetId,
      accentSource: "custom",
      accountAccent,
      surface,
      ink,
      accent,
      contrast,
      opaqueWindows,
      semanticColors: {
        diffAdded:
          typeof rawSem.diffAdded === "string"
            ? normalizeHex(rawSem.diffAdded, fallback.semanticColors.diffAdded)
            : fallback.semanticColors.diffAdded,
        diffRemoved:
          typeof rawSem.diffRemoved === "string"
            ? normalizeHex(rawSem.diffRemoved, fallback.semanticColors.diffRemoved)
            : fallback.semanticColors.diffRemoved,
        skill:
          typeof rawSem.skill === "string"
            ? normalizeHex(rawSem.skill, fallback.semanticColors.skill)
            : fallback.semanticColors.skill,
      },
      fonts: {
        ui:
          typeof rawFonts.ui === "string"
            ? sanitizeFontFamily(rawFonts.ui)
            : null,
        code:
          typeof rawFonts.code === "string"
            ? sanitizeFontFamily(rawFonts.code)
            : null,
      },
      ...(palette ? { palette } : {}),
    },
  };
}
