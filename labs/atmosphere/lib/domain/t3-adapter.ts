import { wcagContrast } from "culori/fn";
import { z } from "zod";
import { MAX_TRANSLATED_CSS_BYTES } from "../constants.ts";
import {
  cssColorToHex,
  cssColorToOptionalHex,
  ensureWcagAaForeground,
  slugifyPackId,
} from "./color-contrast.ts";
import { scanAndSanitizeT3Css } from "./css-sanitizer.ts";
import { DEFAULT_DARK_PALETTE, DEFAULT_LIGHT_PALETTE } from "./default-palettes.ts";
import {
  BUILTIN_PACKS,
  type AtmospherePackV1,
  type PaletteTokens,
} from "./pack-schema.ts";
import { mixHexColors } from "./theme-compiler.ts";

export { cssColorToHex, ensureWcagAaForeground, slugifyPackId };

const t3SyntaxTokenSchema = z.object({
  color: z.string().optional(),
  font_style: z.enum(["italic", "normal"]).optional(),
  font_weight: z.union([z.literal(400), z.literal(700)]).optional(),
});

const t3ThemeFileV1Schema = z.object({
  version: z.literal(1),
  id: z.string().trim().min(1).max(64).optional(),
  name: z.string().trim().min(1).max(64),
  appearance: z.enum(["light", "dark"]),
  author: z.string().trim().max(64).optional(),
  description: z.string().trim().max(240).optional(),
  canvas: z.string().optional(),
  accent: z.string().optional(),
  colors: z.record(z.string(), z.string()),
  variants: z
    .object({
      light: z.record(z.string(), z.string()).optional(),
      dark: z.record(z.string(), z.string()).optional(),
    })
    .optional(),
  collection: z.object({ id: z.string(), label: z.string() }).optional(),
  syntax: z
    .object({
      light: z.record(z.string(), t3SyntaxTokenSchema).optional(),
      dark: z.record(z.string(), t3SyntaxTokenSchema).optional(),
    })
    .optional(),
  css: z.string().max(MAX_TRANSLATED_CSS_BYTES + 20_000).optional(),
});

export interface T3ImportDiagnostics {
  readonly colorsMapped: number;
  readonly contrastAdjustments: string[];
  readonly cssRulesTranslated: number;
  readonly externalUrlsBlocked: number;
  readonly unsupportedSelectorsSkipped: string[];
  readonly nativeFxSuggested: string[];
}

export type T3ImportResult =
  | { ok: true; pack: AtmospherePackV1; diagnostics: T3ImportDiagnostics }
  | {
      ok: false;
      code: "E_T3_PARSE_FAILED" | "E_CSS_EXTERNAL_URL_BLOCKED";
      message: string;
      hint: string;
    };

function mapColorsToPalette(
  rawColors: Record<string, string>,
  mode: "light" | "dark",
  contrastAdjustments: string[],
  seedOverrides?: { canvas?: string; accent?: string },
): PaletteTokens {
  const isDark = mode === "dark";
  const defaults = isDark ? DEFAULT_DARK_PALETTE : DEFAULT_LIGHT_PALETTE;

  const canvas = cssColorToHex(rawColors.canvas ?? seedOverrides?.canvas, defaults.canvas);
  const baseInk = cssColorToHex(
    rawColors.text ?? rawColors.messageForeground,
    isDark
      ? mixHexColors("#ffffff", canvas, 0.08)
      : mixHexColors("#0d0f12", canvas, 0.08),
  );
  const inkChecked = ensureWcagAaForeground(baseInk, canvas, isDark, 4.5);
  if (inkChecked.adjusted) contrastAdjustments.push(`${mode}.ink`);
  const ink = inkChecked.color;

  // Derive harmonious tonal surfaces from `canvas -> ink` whenever a minimal T3 theme
  // (e.g. canvas + accent only) omits explicit surface tokens, avoiding neutral gray patches.
  const derivedSidebar = isDark
    ? mixHexColors(canvas, "#000000", 0.14)
    : mixHexColors(canvas, ink, 0.035);
  const derivedCard = isDark
    ? mixHexColors(canvas, ink, 0.055)
    : mixHexColors(canvas, "#ffffff", 0.55);
  const derivedPopover = isDark
    ? mixHexColors(canvas, ink, 0.095)
    : mixHexColors(canvas, "#ffffff", 0.78);
  const derivedBorder = mixHexColors(canvas, ink, isDark ? 0.14 : 0.12);
  const derivedSecondary = mixHexColors(canvas, ink, isDark ? 0.075 : 0.05);
  const derivedMuted = mixHexColors(canvas, ink, isDark ? 0.045 : 0.038);
  const derivedCodeBg = isDark
    ? mixHexColors(canvas, "#000000", 0.22)
    : mixHexColors(canvas, ink, 0.05);

  const sidebar = cssColorToHex(
    rawColors.sidebar ?? rawColors.chrome,
    derivedSidebar,
    canvas,
  );
  const card = cssColorToHex(
    rawColors.surface ?? rawColors.surfaceRaised ?? rawColors.messageSurface,
    derivedCard,
    canvas,
  );
  const popover = cssColorToHex(
    rawColors.surfaceOverlay ?? rawColors.surfaceRaised ?? rawColors.surface,
    derivedPopover,
    canvas,
  );

  const mutedChecked = ensureWcagAaForeground(
    cssColorToHex(
      rawColors.textMuted ?? rawColors.mutedForeground ?? rawColors.secondaryLabel,
      mixHexColors(canvas, ink, isDark ? 0.68 : 0.62),
      canvas,
    ),
    canvas,
    isDark,
    4.5,
  );
  if (mutedChecked.adjusted) contrastAdjustments.push(`${mode}.mutedForeground`);

  const primary = cssColorToHex(
    rawColors.accent ?? seedOverrides?.accent ?? rawColors.messageAction ?? rawColors.focus,
    defaults.primary,
    canvas,
  );
  const preferLightOnPrimary =
    wcagContrast("#ffffff", primary) >= wcagContrast("#0d0d0d", primary);
  const primaryFgChecked = ensureWcagAaForeground(
    cssColorToHex(
      rawColors.accentForeground ?? rawColors.messageActionForeground,
      preferLightOnPrimary ? "#ffffff" : "#0d0d0d",
      primary,
    ),
    primary,
    preferLightOnPrimary,
    4.5,
  );
  if (primaryFgChecked.adjusted) contrastAdjustments.push(`${mode}.primaryForeground`);

  const border = cssColorToHex(
    rawColors.border ?? rawColors.sidebarBorder ?? rawColors.toolbarBorder,
    derivedBorder,
    canvas,
  );
  const secondary = cssColorToHex(
    rawColors.secondary ?? rawColors.toolbarControl ?? rawColors.surfaceRaised,
    derivedSecondary,
    canvas,
  );
  const secondaryForeground = cssColorToHex(
    rawColors.secondaryForeground ?? rawColors.toolbarControlForeground,
    ink,
    secondary,
  );
  const muted = cssColorToHex(rawColors.muted, derivedMuted, canvas);
  const input = cssColorToHex(rawColors.input, mixHexColors(border, ink, 0.08), canvas);
  const messageSurface = cssColorToHex(
    rawColors.messageSurface ?? rawColors.surfaceRaised ?? rawColors.surface,
    mixHexColors(canvas, ink, isDark ? 0.085 : 0.055),
    canvas,
  );
  const chrome = cssColorToOptionalHex(
    rawColors.chrome ?? rawColors.toolbar,
    canvas,
  );
  const surfaceRaised = cssColorToOptionalHex(
    rawColors.surfaceRaised ?? rawColors.messageSurface ?? rawColors.surface,
    canvas,
  );
  const surfaceOverlay = cssColorToOptionalHex(
    rawColors.surfaceOverlay ?? rawColors.surfaceRaised ?? rawColors.surface,
    canvas,
  );
  const sidebarBorder = cssColorToOptionalHex(
    rawColors.sidebarBorder ?? rawColors.toolbarBorder,
    sidebar,
  );
  const sidebarRowHover = cssColorToOptionalHex(rawColors.sidebarRowHover, sidebar);
  const sidebarRowActive = cssColorToOptionalHex(
    rawColors.sidebarRowActive ?? rawColors.sidebarRowSelected,
    sidebar,
  );
  const success = cssColorToOptionalHex(rawColors.update, canvas);

  return {
    canvas,
    sidebar,
    card,
    popover,
    ink,
    mutedForeground: mutedChecked.color,
    primary,
    primaryForeground: primaryFgChecked.color,
    border,
    destructive: cssColorToHex(rawColors.error, defaults.destructive),
    warning: cssColorToHex(rawColors.warning, defaults.warning),
    codeBackground: cssColorToHex(rawColors.codeBackground, derivedCodeBg),
    codeForeground: cssColorToHex(rawColors.codeForeground ?? rawColors.text, ink),
    terminalBackground: cssColorToHex(
      rawColors.terminalBackground ?? rawColors.canvas ?? seedOverrides?.canvas,
      canvas,
    ),
    terminalForeground: cssColorToHex(
      rawColors.terminalForeground ?? rawColors.text,
      ink,
    ),
    ...(chrome ? { chrome } : {}),
    ...(surfaceRaised ? { surfaceRaised } : {}),
    ...(surfaceOverlay ? { surfaceOverlay } : {}),
    secondary,
    secondaryForeground,
    muted,
    input,
    messageSurface,
    ...(sidebarBorder ? { sidebarBorder } : {}),
    ...(sidebarRowHover ? { sidebarRowHover } : {}),
    ...(sidebarRowActive ? { sidebarRowActive } : {}),
    ...(success ? { success } : {}),
  };
}

const APP_THEME_VAR_BRIDGE = `:root {
  --app-theme-canvas: var(--canvas);
  --app-theme-chrome: var(--sidebar);
  --app-theme-toolbar: var(--sidebar);
  --app-theme-toolbar-foreground: var(--foreground);
  --app-theme-surface: var(--card);
  --app-theme-surface-raised: var(--card);
  --app-theme-surface-overlay: var(--popover);
  --app-theme-text: var(--foreground);
  --app-theme-text-muted: var(--muted-foreground);
  --app-theme-border: var(--border);
  --app-theme-input: var(--border);
  --app-theme-focus: var(--primary);
  --app-theme-accent: var(--primary);
  --app-theme-accent-foreground: var(--primary-foreground);
  --app-theme-message-surface: var(--card);
  --app-theme-code-background: var(--muted);
  --app-theme-error: var(--destructive);
  --app-theme-warning: var(--warning, #ffb84d);
  --app-theme-update: var(--primary);
}\n`;

export function importT3ThemeFileV1(rawInput: unknown): T3ImportResult {
  const parsed = t3ThemeFileV1Schema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      ok: false,
      code: "E_T3_PARSE_FAILED",
      message: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
      hint: "Provide a valid T3 Code ThemeFile v1 JSON (version: 1, name, appearance, colors).",
    };
  }

  const theme = parsed.data;
  const contrastAdjustments: string[] = [];
  const cssResult = theme.css
    ? scanAndSanitizeT3Css(theme.css)
    : {
        ok: true,
        sanitizedCss: "",
        cssRulesTranslated: 0,
        externalUrlsBlocked: 0,
        blockedUrls: [],
        unsupportedSelectorsSkipped: [],
        nativeFxSuggested: [],
      };

  if (!cssResult.ok) {
    return {
      ok: false,
      code: "E_CSS_EXTERNAL_URL_BLOCKED",
      message: `Imported CSS contains blocked external reference(s): ${cssResult.blockedUrls.join(", ")}`,
      hint: "Remove external url()/@import references or embed assets as inline data: URLs.",
    };
  }

  const primarySeeds = { canvas: theme.canvas, accent: theme.accent };
  const darkRaw = theme.appearance === "dark" ? theme.colors : theme.variants?.dark ?? {};
  const lightRaw = theme.appearance === "light" ? theme.colors : theme.variants?.light ?? {};
  const hasBoth =
    (theme.appearance === "dark" && Boolean(theme.variants?.light)) ||
    (theme.appearance === "light" && Boolean(theme.variants?.dark));

  const darkPalette = mapColorsToPalette(
    darkRaw,
    "dark",
    contrastAdjustments,
    theme.appearance === "dark" ? primarySeeds : undefined,
  );
  const lightPalette = mapColorsToPalette(
    lightRaw,
    "light",
    contrastAdjustments,
    theme.appearance === "light" ? primarySeeds : undefined,
  );

  const cleanPack = BUILTIN_PACKS[0]!;
  // Preserve T3 themes faithfully without forcing duplicate Atmosphere particle/frost layers
  // on top of themes that already supply their own CSS visuals. Users can still opt in via FX Studio.
  const layers = structuredClone(cleanPack.layers);

  let translatedCss = cssResult.sanitizedCss;
  if (
    translatedCss &&
    translatedCss.includes("--app-theme-") &&
    translatedCss.length + APP_THEME_VAR_BRIDGE.length <= MAX_TRANSLATED_CSS_BYTES
  ) {
    translatedCss = `${APP_THEME_VAR_BRIDGE}${translatedCss}`;
  }

  const packId = `t3-${slugifyPackId(theme.id ?? theme.name)}`.slice(0, 48);
  const pack: AtmospherePackV1 = {
    schemaVersion: 1,
    id: packId,
    name: theme.name.slice(0, 48),
    author: (theme.author ?? "t3-community").slice(0, 48),
    description: (theme.description ?? `Imported from T3 Code theme "${theme.name}".`).slice(0, 200),
    tokens: {
      mode: hasBoth ? "dual" : theme.appearance === "dark" ? "fixed-dark" : "fixed-light",
      light: lightPalette,
      dark: darkPalette,
      ...(translatedCss ? { translatedCss } : {}),
    },
    layers,
    motionPolicy: { ...cleanPack.motionPolicy },
  };

  return {
    ok: true,
    pack,
    diagnostics: {
      colorsMapped: Math.max(
        Object.keys(theme.colors).length,
        (theme.canvas ? 1 : 0) + (theme.accent ? 1 : 0),
      ),
      contrastAdjustments,
      cssRulesTranslated: cssResult.cssRulesTranslated,
      externalUrlsBlocked: 0,
      unsupportedSelectorsSkipped: cssResult.unsupportedSelectorsSkipped,
      nativeFxSuggested: cssResult.nativeFxSuggested,
    },
  };
}
