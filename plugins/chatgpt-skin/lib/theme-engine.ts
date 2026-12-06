/**
 * ChatGPT Desktop theme derivation engine & `codex-theme-v1:` codec.
 *
 * Mirrors the desktop app's contrast scaling and surface/ink/accent mixing
 * formulas, compiling each light/dark VariantThemeConfig into BB's symmetric
 * semantic CSS custom properties.
 */
import {
  ACCOUNT_ACCENT_MAP,
  BASE_VARIANT_DEFAULTS,
  DEFAULT_CONTRAST,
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

const BLACK: RgbColor = { r: 0, g: 0, b: 0 };
const WHITE: RgbColor = { r: 255, g: 255, b: 255 };

const UNDER_BASE: Record<ThemeVariant, number> = { dark: 0.16, light: 0.04 };
const UNDER_SLOPE: Record<ThemeVariant, number> = {
  dark: 0.0015,
  light: 0.0012,
};

export const CODEX_THEME_PREFIX = "codex-theme-v1:";

const DEFAULT_UI_FONT =
  '"OpenAI Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
const DEFAULT_MONO_FONT =
  'ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace';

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

/** Pick crisp foreground text (#0d0d0d or #ffffff) over a solid fill. */
export function pickOnAccentForeground(accentHex: string): string {
  const rgb = hexToRgb(accentHex);
  // Matches ChatGPT desktop blue heuristic so vibrant cobalt blues get white text.
  if (rgb.b > rgb.r && rgb.b > rgb.g) {
    const chroma = rgb.b - Math.min(rgb.r, rgb.g);
    const hue = chroma === 0 ? 0 : ((rgb.r - rgb.g) / chroma + 4) * 60;
    if (
      (chroma / rgb.b >= 0.8 && hue >= 205 && hue <= 212) ||
      (chroma / rgb.b >= 0.6 && hue >= 218 && hue <= 233 && relativeLuminance(rgb) <= 0.21)
    ) {
      return "#ffffff";
    }
  }
  return relativeLuminance(rgb) > 0.179 ? "#0d0d0d" : "#ffffff";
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

  const isCodexAccountAccent =
    cfg.presetId === "codex" && cfg.accentSource === "chatgpt";
  const accountAccentEntry =
    ACCOUNT_ACCENT_MAP[cfg.accountAccent] ?? ACCOUNT_ACCENT_MAP.default;

  const accentHex = normalizeHex(
    isCodexAccountAccent ? accountAccentEntry[variant].accent : cfg.accent,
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
  const accentRgb = hexToRgb(accentHex);

  const cFactor = normalizedContrast(contrast, variant);
  const underRatio = Math.min(
    0.45,
    Math.max(
      0.01,
      UNDER_BASE[variant] + (contrast - DEFAULT_CONTRAST[variant]) * UNDER_SLOPE[variant],
    ),
  );

  const isLight = variant === "light";
  const canvasRgb = isLight
    ? mixRgb(surfaceRgb, inkRgb, underRatio)
    : mixRgb(surfaceRgb, BLACK, underRatio);
  const canvasHex = rgbToHex(canvasRgb);

  const cardRgb = isLight
    ? mixRgb(surfaceRgb, WHITE, 0.08 + 0.06 * cFactor)
    : mixRgb(surfaceRgb, inkRgb, 0.04 + 0.04 * cFactor);
  const popoverRgb = isLight
    ? mixRgb(surfaceRgb, WHITE, 0.16 + 0.12 * cFactor)
    : mixRgb(surfaceRgb, inkRgb, 0.08 + 0.06 * cFactor);
  const controlRgb = isLight
    ? mixRgb(surfaceRgb, WHITE, 0.09 + 0.04 * cFactor)
    : mixRgb(surfaceRgb, inkRgb, 0.06 + 0.05 * cFactor);
  const sidebarRgb = isLight
    ? mixRgb(surfaceRgb, WHITE, 0.12)
    : mixRgb(surfaceRgb, inkRgb, 0.06 + 0.02 * cFactor);
  const recessedRgb = isLight
    ? mixRgb(surfaceRgb, inkRgb, 0.025 + 0.015 * cFactor)
    : mixRgb(surfaceRgb, BLACK, 0.14 + 0.04 * cFactor);
  const recessedSoftRgb = isLight
    ? mixRgb(surfaceRgb, inkRgb, 0.05 + 0.02 * cFactor)
    : mixRgb(surfaceRgb, inkRgb, 0.025 + 0.02 * cFactor);
  const raisedRgb = isLight
    ? mixRgb(surfaceRgb, WHITE, 0.14)
    : mixRgb(surfaceRgb, inkRgb, 0.06 + 0.03 * cFactor);

  const cardHex = rgbToHex(cardRgb);
  const popoverHex = rgbToHex(popoverRgb);
  const controlHex = rgbToHex(controlRgb);
  const sidebarHex = rgbToHex(sidebarRgb);
  const recessedHex = rgbToHex(recessedRgb);
  const recessedSoftHex = rgbToHex(recessedSoftRgb);
  const raisedHex = rgbToHex(raisedRgb);

  const borderAlpha = Math.min(0.32, Math.max(0.04, 0.06 + 0.04 * cFactor));
  const hoverAlpha = Math.min(0.22, Math.max(0.04, (isLight ? 0.065 : 0.06) + 0.03 * cFactor));
  const activeAlpha = Math.min(0.3, Math.max(0.07, (isLight ? 0.1 : 0.095) + 0.04 * cFactor));
  const secondaryBtnAlpha = Math.min(0.18, Math.max(0.03, 0.04 + 0.02 * cFactor));
  const trackOffAlpha = Math.min(0.28, Math.max(0.06, 0.085 + 0.03 * cFactor));
  const sidebarAccentAlpha = Math.min(0.18, Math.max(0.04, (isLight ? 0.05 : 0.065) + 0.02 * cFactor));

  const borderCss = rgba(inkRgb, borderAlpha);
  const elevatedRingCss = rgba(inkRgb, Math.min(0.28, borderAlpha * 1.05));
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
    : `color-mix(in oklab, ${controlHex} 86.5%, transparent)`;
  const overlayBlur = opaque ? "0px" : "8px";
  const composerBlur = opaque ? "0px" : "16px";

  const primaryFg = pickOnAccentForeground(accentHex);
  const destructiveFg = pickOnAccentForeground(diffRemovedHex);
  const destructiveText = ensureReadableText(diffRemovedHex, canvasHex, variant, 4.5);
  const successText = ensureReadableText(diffAddedHex, canvasHex, variant, 4.5);
  const warningBase = cfg.palette?.orange ?? "#ff8549";
  const warningText = ensureReadableText(warningBase, canvasHex, variant, 4.5);
  const attentionBase = cfg.palette?.yellow ?? "#ffd240";

  const ringColor = isLight
    ? rgba(accentRgb, 0.72)
    : rgba(mixRgb(accentRgb, WHITE, 0.25), 0.78);

  const timelineAccent = isLight
    ? ensureReadableText(accentHex, canvasHex, "light", 4.2)
    : ensureReadableText(accentHex, canvasHex, "dark", 4.2);

  const mutedTextMix = Math.min(0.84, Math.max(0.55, 0.62 + 0.08 * cFactor));
  const subtleTextMix = Math.min(0.72, Math.max(0.42, 0.48 + 0.08 * cFactor));
  const readbackTextMix = Math.min(0.78, Math.max(0.48, 0.56 + 0.08 * cFactor));

  const uiFont = sanitizeFontFamily(cfg.fonts.ui);
  const codeFont = sanitizeFontFamily(cfg.fonts.code);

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

    "--muted-foreground": `color-mix(in oklch, var(--ink) ${Math.round(mutedTextMix * 100)}%, var(--canvas))`,
    "--subtle-foreground": `color-mix(in oklch, var(--ink) ${Math.round(subtleTextMix * 100)}%, var(--canvas))`,
    "--readback-foreground": `color-mix(in oklch, var(--ink) ${Math.round(readbackTextMix * 100)}%, var(--canvas))`,

    "--destructive": diffRemovedHex,
    "--destructive-foreground": destructiveFg,
    "--destructive-text": destructiveText,
    "--success": diffAddedHex,
    "--success-foreground": successText,
    "--warning": warningBase,
    "--warning-text": warningText,
    "--attention": attentionBase,
    "--diff-added": diffAddedHex,
    "--diff-removed": diffRemovedHex,
    "--pr-merged": skillHex,
    "--timeline-accent": timelineAccent,
    "--version-upgrade": "var(--timeline-accent)",

    "--surface-recessed": recessedHex,
    "--surface-recessed-solid": recessedHex,
    "--surface-recessed-soft-solid": recessedSoftHex,
    "--surface-raised": raisedHex,
    "--surface-raised-solid": raisedHex,
    "--state-hover": hoverCss,
    "--state-active": activeCss,

    "--card": cardHex,
    "--secondary": "var(--chatgpt-button-secondary)",
    "--accent": "var(--state-hover)",
    "--muted": "var(--chatgpt-track-off)",
    "--border": borderCss,
    "--border-hairline": "var(--border)",
    "--border-seam": "var(--border)",
    "--input": borderCss,

    "--chatgpt-control": opaque ? controlHex : rgba(controlRgb, 0.96),
    "--chatgpt-composer": composerBg,
    "--chatgpt-track-off": trackOffCss,
    "--chatgpt-button-secondary": secondaryBtnCss,
    "--chatgpt-select": controlHex,
    "--chatgpt-field-border": isLight ? "var(--border)" : "transparent",

    "--sidebar": sidebarHex,
    "--sidebar-accent": sidebarAccentCss,
    "--sidebar-border": "var(--border)",
    "--sidebar-ring": "var(--ring)",
    "--sidebar-search-match": `color-mix(in oklab, var(--primary) 16%, var(--sidebar))`,
    "--surface-selected": "var(--sidebar-accent)",
    "--surface-selected-border": "var(--border)",

    "--font-sans": uiFont ? `${uiFont}, ${DEFAULT_UI_FONT}` : DEFAULT_UI_FONT,
    "--font-mono": codeFont ? `${codeFont}, ${DEFAULT_MONO_FONT}` : DEFAULT_MONO_FONT,
  };

  // Syntax colors for Markdown fenced code blocks (`.bb-code-highlight`)
  const palette = cfg.palette ?? resolvePresetPalette(cfg.presetId, variant);
  const codeHighlightVars: Record<string, string> = {
    "--sh-comment": rgbToHex(mixRgb(inkRgb, canvasRgb, 0.45)),
    "--sh-keyword": ensureReadableText(
      palette?.purple ?? skillHex,
      recessedHex,
      variant,
      4.2,
    ),
    "--sh-string": ensureReadableText(
      palette?.green ?? diffAddedHex,
      recessedHex,
      variant,
      4.2,
    ),
    "--sh-class": ensureReadableText(
      palette?.blue ?? accentHex,
      recessedHex,
      variant,
      4.2,
    ),
    "--sh-property": ensureReadableText(
      palette?.purple ?? mixHex(accentHex, skillHex, 0.5),
      recessedHex,
      variant,
      4.2,
    ),
    "--sh-entity": ensureReadableText(
      palette?.orange ?? palette?.red ?? diffRemovedHex,
      recessedHex,
      variant,
      4.2,
    ),
    "--sh-jsxliterals": ensureReadableText(
      palette?.yellow ?? warningBase,
      recessedHex,
      variant,
      4.2,
    ),
  };

  const submitActionOverride =
    isCodexAccountAccent && cfg.accountAccent !== "default"
      ? {
          bg: accountAccentEntry[variant].submitBackground,
          fg: accountAccentEntry[variant].submitText,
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
