import type { AtmospherePackV1, PaletteTokens } from "./pack-schema.ts";

export interface PierreCodeTheme {
  readonly name: string;
  readonly type: "light" | "dark";
  readonly colors: Record<string, string>;
  readonly tokenColors: Array<{
    readonly scope: string | string[];
    readonly settings: {
      readonly foreground: string;
      readonly fontStyle?: string;
    };
  }>;
}

export interface CompiledManagedThemeBundle {
  readonly css: string;
  readonly lightCodeTheme: PierreCodeTheme;
  readonly darkCodeTheme: PierreCodeTheme;
  readonly revisionHash: string;
}

interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

function fnv1aHex(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function hexToRgb(hex: string): Rgb {
  const clean = hex.replace(/^#/, "");
  const full = clean.length === 3
    ? clean.split("").map((ch) => ch + ch).join("")
    : clean.padEnd(6, "0").slice(0, 6);
  return {
    r: Number.parseInt(full.slice(0, 2), 16) || 0,
    g: Number.parseInt(full.slice(2, 4), 16) || 0,
    b: Number.parseInt(full.slice(4, 6), 16) || 0,
  };
}

function rgbToHex({ r, g, b }: Rgb): string {
  const ch = (v: number) =>
    Math.min(255, Math.max(0, Math.round(v)))
      .toString(16)
      .padStart(2, "0");
  return `#${ch(r)}${ch(g)}${ch(b)}`;
}

export function mixHexColors(aHex: string, bHex: string, ratio: number): string {
  const t = Math.min(1, Math.max(0, ratio));
  const a = hexToRgb(aHex);
  const b = hexToRgb(bHex);
  return rgbToHex({
    r: a.r + (b.r - a.r) * t,
    g: a.g + (b.g - a.g) * t,
    b: a.b + (b.b - a.b) * t,
  });
}

function rgbaFromHex(hex: string, alpha: number): string {
  const { r, g, b } = hexToRgb(hex);
  const a = Math.min(1, Math.max(0, alpha))
    .toFixed(3)
    .replace(/0+$/, "")
    .replace(/\.$/, "");
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}

function relativeLuminance(hex: string): number {
  const { r, g, b } = hexToRgb(hex);
  const toLinear = (ch: number) => {
    const s = ch / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function contrastRatioHex(aHex: string, bHex: string): number {
  const l1 = relativeLuminance(aHex);
  const l2 = relativeLuminance(bHex);
  const [hi, lo] = l1 >= l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
}

function renderPaletteBlock(
  selector: string,
  p: PaletteTokens,
  mode: "light" | "dark",
): string {
  const isDark = mode === "dark";
  const secondaryBg = p.secondary ?? mixHexColors(p.canvas, p.ink, isDark ? 0.065 : 0.045);
  const secondaryFg = p.secondaryForeground ?? p.ink;
  const mutedBg = p.muted ?? mixHexColors(p.canvas, p.ink, isDark ? 0.05 : 0.038);
  const chromeBg = p.chrome ?? p.canvas;
  const inputBorder = p.input ?? p.border;
  const sidebarBorder = p.sidebarBorder ?? p.border;
  const seamBorder = mixHexColors(p.border, p.canvas, 0.18);
  const composerSurface =
    p.surfaceRaised ?? p.messageSurface ?? (isDark ? mixHexColors(p.card, p.ink, 0.025) : p.popover);
  // Keep stack cards and raised chrome strictly calibrated in one tonal family without inversions.
  const surfaceRaisedSolid = mixHexColors(p.card, composerSurface, 0.45);
  const surfaceRecessedSolid = p.muted ?? mixHexColors(p.canvas, p.card, 0.72);
  const surfaceRecessedSoftSolid = mixHexColors(p.canvas, surfaceRecessedSolid, 0.58);
  const sidebarAccent = p.sidebarRowActive ?? p.sidebarRowHover ?? rgbaFromHex(p.ink, isDark ? 0.075 : 0.055);
  const stateHover = p.sidebarRowHover ?? rgbaFromHex(p.ink, isDark ? 0.065 : 0.055);
  const stateActive = p.sidebarRowActive ?? rgbaFromHex(p.ink, isDark ? 0.11 : 0.09);
  const subtleFloor = mixHexColors(p.canvas, p.ink, isDark ? 0.62 : 0.56);
  const rawSubtleFg = mixHexColors(p.canvas, p.mutedForeground, 0.92);
  const subtleFg =
    contrastRatioHex(rawSubtleFg, p.canvas) >= contrastRatioHex(subtleFloor, p.canvas)
      ? rawSubtleFg
      : subtleFloor;
  const readbackFg = mixHexColors(p.mutedForeground, p.ink, 0.28);
  const successColor = p.success ?? (isDark ? "#52c48c" : "#1f7a44");
  const controlSurface = p.surfaceOverlay ?? p.popover;

  return `${selector} {
  --canvas: ${p.canvas};
  --background: ${p.canvas};
  --sidebar: ${p.sidebar};
  --card: ${p.card};
  --popover: ${controlSurface};
  --ink: ${p.ink};
  --foreground: ${p.ink};
  --card-foreground: ${p.ink};
  --popover-foreground: ${p.ink};
  --sidebar-foreground: ${p.ink};
  --muted-foreground: ${p.mutedForeground};
  --subtle-foreground: ${subtleFg};
  --readback-foreground: ${readbackFg};
  --primary: ${p.primary};
  --primary-foreground: ${p.primaryForeground};
  --ring: ${p.primary};
  --timeline-accent: ${p.primary};
  --version-upgrade: ${p.primary};
  --secondary: ${secondaryBg};
  --secondary-foreground: ${secondaryFg};
  --muted: ${mutedBg};
  --accent: ${stateHover};
  --accent-foreground: ${p.ink};
  --border: ${p.border};
  --border-hairline: ${p.border};
  --border-seam: ${seamBorder};
  --border-seam-vertical: ${seamBorder};
  --input: ${inputBorder};
  --sidebar-border: ${sidebarBorder};
  --sidebar-accent: ${sidebarAccent};
  --sidebar-accent-foreground: ${p.ink};
  --sidebar-ring: ${p.primary};
  --sidebar-search-match: color-mix(in oklab, ${p.primary} 18%, ${p.sidebar});
  --surface-recessed: ${rgbaFromHex(p.ink, isDark ? 0.036 : 0.042)};
  --surface-recessed-solid: ${surfaceRecessedSolid};
  --surface-recessed-soft-solid: ${surfaceRecessedSoftSolid};
  --surface-raised: ${rgbaFromHex(p.ink, isDark ? 0.038 : 0.024)};
  --surface-raised-solid: ${surfaceRaisedSolid};
  --surface-scrim: color-mix(in oklab, ${chromeBg} 92%, transparent);
  --atmo-chrome: ${chromeBg};
  --atmo-composer-surface: ${composerSurface};
  --atmo-tab-strip-bg: ${mixHexColors(chromeBg, p.sidebar, 0.45)};
  --surface-selected: color-mix(in oklab, ${p.primary} ${isDark ? 16 : 14}%, transparent);
  --surface-selected-border: color-mix(in oklab, ${p.primary} 36%, transparent);
  --state-hover: ${stateHover};
  --state-active: ${stateActive};
  --destructive: ${p.destructive};
  --destructive-foreground: #ffffff;
  --destructive-text: ${p.destructive};
  --warning: ${p.warning};
  --warning-text: ${p.warning};
  --attention: ${p.warning};
  --success: ${successColor};
  --success-foreground: ${successColor};
  --diff-added: ${successColor};
  --diff-removed: ${p.destructive};
  --terminal-background: ${p.terminalBackground};
  --terminal-foreground: ${p.terminalForeground};
  --sh-comment: ${p.mutedForeground};
  --sh-keyword: ${p.primary};
  --sh-string: ${successColor};
  --sh-class: ${p.primary};
  --sh-property: ${p.ink};
  --sh-entity: ${p.warning};
  --sh-jsxliterals: ${p.warning};
  --chatgpt-composer: ${composerSurface};
  --chatgpt-control: ${controlSurface};
  --chatgpt-elevated: ${controlSurface};
  --chatgpt-cmdk: ${controlSurface};
  --chatgpt-select: ${controlSurface};
  --chatgpt-button-secondary: ${secondaryBg};
  --chatgpt-track-off: ${mutedBg};
  --chatgpt-field-border: ${inputBorder};
}`;
}

const HOST_HARMONY_BRIDGE_CSS = `
/* Unified BB surface hierarchy, elevated composer card & smooth footer dissolve */
.bb-app-shell [data-surface-tone="sidebar"] {
  --surface-recessed-solid: color-mix(in oklab, var(--ink) 5%, var(--sidebar));
  --surface-recessed-soft-solid: color-mix(in oklab, var(--ink) 3%, var(--sidebar));
  --surface-raised-solid: color-mix(in oklab, var(--ink) 4%, var(--sidebar));
}

.bb-app-shell [data-harbor-workspace-tabs]:not([data-compact="true"]) {
  background-color: var(--atmo-tab-strip-bg, var(--surface-recessed)) !important;
}

.bb-app-shell [data-app-composer]:has([data-promptbox]) {
  position: relative;
}

:where(.bb-app-shell) [data-promptbox] {
  background-color: var(--atmo-composer-surface, var(--surface-raised-solid, var(--card)));
  background-origin: border-box;
  background-clip: border-box;
  border-radius: 1rem;
  border-color: color-mix(in oklab, var(--input, var(--border)) 55%, transparent);
}

.bb-app-shell [data-promptbox-shell] .bg-background\\/70,
.bb-app-shell [data-promptbox-shell] .bg-background\\/80:hover {
  background-color: var(--state-hover, var(--surface-recessed-soft-solid)) !important;
}

.bb-app-shell [data-scroll-footer] > .bg-background {
  background-color: transparent !important;
  background-image: linear-gradient(
    to bottom,
    transparent 0%,
    color-mix(in oklab, var(--canvas) 78%, transparent) 22px,
    color-mix(in oklab, var(--canvas) 94%, transparent) 64%,
    var(--canvas) 100%
  ) !important;
}

.bb-app-shell [data-promptbox] :is(.ProseMirror, [data-promptbox-editor-content], textarea):is(:focus, :focus-visible) {
  outline: none !important;
  box-shadow: none !important;
}

.bb-app-shell [data-scroll-footer] > .bg-background > .bg-gradient-to-b.to-background {
  height: 3.25rem !important;
  top: -3.25rem !important;
  background-image: linear-gradient(
    to bottom,
    transparent,
    color-mix(in oklab, var(--canvas) 48%, transparent)
  ) !important;
}
`;

function buildPierreCodeTheme(
  packName: string,
  mode: "light" | "dark",
  p: PaletteTokens,
): PierreCodeTheme {
  const isDark = mode === "dark";
  return {
    name: `Atmosphere — ${packName} (${mode})`,
    type: mode,
    colors: {
      "editor.background": p.codeBackground,
      "editor.foreground": p.codeForeground,
      "editorLineNumber.foreground": p.mutedForeground,
      "editorCursor.foreground": p.primary,
      "editor.selectionBackground": isDark ? "#2f4f7f66" : "#2c67c533",
      "panel.border": p.border,
    },
    tokenColors: [
      {
        scope: ["comment", "punctuation.definition.comment"],
        settings: { foreground: p.mutedForeground, fontStyle: "italic" },
      },
      {
        scope: ["keyword", "storage.type", "storage.modifier"],
        settings: { foreground: p.primary },
      },
      {
        scope: ["string", "string.quoted"],
        settings: { foreground: p.success ?? (isDark ? "#8bd5a3" : "#1f7a44") },
      },
      {
        scope: ["constant.numeric", "constant.language", "constant.character"],
        settings: { foreground: p.warning },
      },
      {
        scope: ["entity.name.function", "support.function"],
        settings: { foreground: p.primary },
      },
      {
        scope: ["invalid", "invalid.illegal"],
        settings: { foreground: p.destructive },
      },
      {
        scope: ["variable", "source"],
        settings: { foreground: p.codeForeground },
      },
    ],
  };
}

/**
 * Compiles a token-carrying `AtmospherePackV1` into BB's managed theme files:
 * `theme.css`, `pierre-light.json`, and `pierre-dark.json` (valid TextMate schema).
 */
export function compileAtmosphereThemeBundle(
  pack: AtmospherePackV1,
): CompiledManagedThemeBundle | null {
  if (!pack.tokens) return null;

  const lightPalette =
    pack.tokens.mode === "fixed-dark" ? pack.tokens.dark : pack.tokens.light;
  const darkPalette =
    pack.tokens.mode === "fixed-light" ? pack.tokens.light : pack.tokens.dark;

  const lightMode = pack.tokens.mode === "fixed-dark" ? "dark" : "light";
  const darkMode = pack.tokens.mode === "fixed-light" ? "light" : "dark";

  const header = `/* Atmosphere Managed Pack Theme: ${pack.id} (${pack.name}) */\n`;
  const lightBlock = renderPaletteBlock(":root, .light", lightPalette, lightMode);
  const darkBlock = renderPaletteBlock(".dark", darkPalette, darkMode);
  const extraCss = pack.tokens.translatedCss?.trim()
    ? `\n/* Sanitized pack stylesheet */\n${pack.tokens.translatedCss.trim()}\n`
    : "";

  const css = `${header}${lightBlock}\n\n${darkBlock}\n${HOST_HARMONY_BRIDGE_CSS}${extraCss}`;
  const lightCodeTheme = buildPierreCodeTheme(pack.name, lightMode, lightPalette);
  const darkCodeTheme = buildPierreCodeTheme(pack.name, darkMode, darkPalette);
  const revisionHash = fnv1aHex(
    `${css}\n${JSON.stringify(lightCodeTheme)}\n${JSON.stringify(darkCodeTheme)}`,
  );

  return {
    css,
    lightCodeTheme,
    darkCodeTheme,
    revisionHash,
  };
}
