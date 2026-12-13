import { scanAndSanitizeT3Css } from "./css-sanitizer.ts";
import { DEFAULT_DARK_PALETTE, DEFAULT_LIGHT_PALETTE } from "./default-palettes.ts";
import {
  extractHeaderTitle,
  type SourceImportNameOptions,
  type SourceImportOutcome,
} from "./glsl-importer.ts";
import {
  BUILTIN_PACKS,
  atmospherePackV1Schema,
  type AtmospherePackV1,
  type PaletteTokens,
} from "./pack-schema.ts";
import {
  cssColorToHex,
  ensureWcagAaForeground,
  slugifyPackId,
} from "./t3-adapter.ts";

const CORE_TOKEN_KEYS = new Set([
  "--canvas",
  "--background",
  "--ink",
  "--foreground",
  "--primary",
  "--sidebar",
  "--card",
  "--popover",
]);

function splitCssBlocks(css: string): Array<{ prelude: string; body: string }> {
  const blocks: Array<{ prelude: string; body: string }> = [];
  let i = 0;
  let start = 0;
  let quote: string | null = null;
  let depth = 0;
  let bodyStart = -1;
  let prelude = "";

  while (i < css.length) {
    const ch = css[i]!;
    const next = css[i + 1];
    if (!quote && ch === "/" && next === "*") {
      const end = css.indexOf("*/", i + 2);
      i = end === -1 ? css.length : end + 2;
      continue;
    }
    if (quote) {
      if (ch === "\\") i += 2;
      else {
        if (ch === quote) quote = null;
        i += 1;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      i += 1;
      continue;
    }
    if (ch === "{") {
      if (depth === 0) {
        prelude = css.slice(start, i).trim();
        bodyStart = i + 1;
      }
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0 && bodyStart >= 0) {
        blocks.push({ prelude, body: css.slice(bodyStart, i) });
        start = i + 1;
        bodyStart = -1;
      } else if (depth < 0) {
        depth = 0;
        start = i + 1;
      }
    } else if (ch === ";" && depth === 0) {
      start = i + 1;
    }
    i += 1;
  }
  return blocks;
}

function parseCustomProps(body: string): Record<string, string> {
  const out: Record<string, string> = {};
  const cleaned = body.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const decl of cleaned.split(";")) {
    const colon = decl.indexOf(":");
    if (colon <= 0) continue;
    const name = decl.slice(0, colon).trim().toLowerCase();
    if (!name.startsWith("--")) continue;
    const value = decl
      .slice(colon + 1)
      .replace(/\s*!important\s*$/i, "")
      .trim();
    if (value) out[name] = value;
  }
  return out;
}

function collectScopedCssVars(
  css: string,
  lightVars: Record<string, string>,
  darkVars: Record<string, string>,
  inDarkMedia = false,
): void {
  for (const block of splitCssBlocks(css)) {
    const prelude = block.prelude.replace(/\/\*[\s\S]*?\*\//g, "").trim();
    if (!prelude) continue;

    if (/^@media\b/i.test(prelude)) {
      const darkMedia = /prefers-color-scheme\s*:\s*dark/i.test(prelude);
      const lightMedia = /prefers-color-scheme\s*:\s*light/i.test(prelude);
      if (darkMedia || lightMedia) {
        collectScopedCssVars(block.body, lightVars, darkVars, darkMedia);
      }
      continue;
    }
    if (/^@(?:layer|supports)\b/i.test(prelude)) {
      collectScopedCssVars(block.body, lightVars, darkVars, inDarkMedia);
      continue;
    }
    if (prelude.startsWith("@")) continue;

    const selectors = prelude
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const props = parseCustomProps(block.body);
    if (Object.keys(props).length === 0) continue;

    const isRootLight = (sel: string) =>
      sel === ":root" ||
      sel === ".light" ||
      sel === "html" ||
      sel === "html.light" ||
      sel === ":root.light" ||
      sel === ":root:not(.dark)" ||
      sel === "html:not(.dark)" ||
      sel === '[data-theme="light"]' ||
      sel === "[data-theme='light']";

    const isRootDark = (sel: string) =>
      sel === ".dark" ||
      sel === ":root.dark" ||
      sel === "html.dark" ||
      sel === '[data-theme="dark"]' ||
      sel === "[data-theme='dark']";

    const hitsDark = selectors.some((sel) => isRootDark(sel) || (inDarkMedia && isRootLight(sel)));
    const hitsLight = !inDarkMedia && selectors.some((sel) => isRootLight(sel));

    if (hitsLight) Object.assign(lightVars, props);
    if (hitsDark) Object.assign(darkVars, props);
  }
}

function resolveColorVar(
  vars: Record<string, string>,
  keys: readonly string[],
  fallback: string,
): { hex: string; matched: boolean } {
  for (const key of keys) {
    let raw = vars[key];
    if (!raw) continue;
    const varRef = /^var\(\s*(--[a-z0-9-]+)(?:\s*,\s*([^)]+))?\s*\)$/i.exec(raw);
    if (varRef) {
      raw = vars[varRef[1]!.toLowerCase()] ?? varRef[2]?.trim() ?? "";
    }
    if (!raw) continue;
    const hex = cssColorToHex(raw, "");
    if (hex) return { hex, matched: true };
  }
  return { hex: fallback, matched: false };
}

function mixHex(aHex: string, bHex: string, ratio: number): string {
  const t = Math.min(1, Math.max(0, ratio));
  const part = (h: string, s: number) => Number.parseInt(h.slice(s, s + 2), 16);
  const ch = (a: number, b: number) =>
    Math.min(255, Math.max(0, Math.round(a + (b - a) * t)))
      .toString(16)
      .padStart(2, "0");
  return `#${ch(part(aHex, 1), part(bHex, 1))}${ch(part(aHex, 3), part(bHex, 3))}${ch(part(aHex, 5), part(bHex, 5))}`;
}

function buildPaletteFromCssVars(
  vars: Record<string, string>,
  mode: "light" | "dark",
  contrastAdjustments: string[],
): { palette: PaletteTokens; mappedCount: number } {
  const base = mode === "dark" ? DEFAULT_DARK_PALETTE : DEFAULT_LIGHT_PALETTE;
  const isDark = mode === "dark";
  let mappedCount = 0;

  const pick = (keys: readonly string[], fallback: string) => {
    const r = resolveColorVar(vars, keys, fallback);
    if (r.matched) mappedCount += 1;
    return r;
  };

  const canvas = pick(["--canvas", "--background", "--bg"], base.canvas).hex;
  const tone = isDark ? "#ffffff" : "#000000";
  const sidebar = pick(["--sidebar", "--sidebar-background"], mixHex(canvas, tone, 0.04)).hex;
  const card = pick(["--card"], mixHex(canvas, tone, 0.06)).hex;
  const popover = pick(["--popover"], mixHex(canvas, tone, 0.09)).hex;
  const border = pick(["--border", "--popover-border", "--sidebar-border"], mixHex(canvas, tone, 0.14)).hex;

  const rawInk = pick(["--ink", "--foreground", "--fg"], base.ink).hex;
  const inkChecked = ensureWcagAaForeground(rawInk, canvas, isDark, 4.5);
  if (inkChecked.adjusted) contrastAdjustments.push(`${mode}.ink`);

  const primary = pick(["--primary", "--accent"], base.primary).hex;
  const rawPrimaryFg = pick(["--primary-foreground"], isDark ? "#0d0d0d" : "#ffffff").hex;
  const primaryFgChecked = ensureWcagAaForeground(rawPrimaryFg, primary, !isDark, 4.5);
  if (primaryFgChecked.adjusted) contrastAdjustments.push(`${mode}.primaryForeground`);

  const rawMuted = pick(["--muted-foreground"], mixHex(canvas, inkChecked.color, 0.65)).hex;
  const mutedChecked = ensureWcagAaForeground(rawMuted, canvas, isDark, 4.5);
  if (mutedChecked.adjusted) contrastAdjustments.push(`${mode}.mutedForeground`);

  const destructive = pick(["--destructive"], base.destructive).hex;
  const warning = pick(["--warning"], base.warning).hex;
  const codeBackground = pick(["--code-background"], mixHex(canvas, isDark ? "#000000" : "#e5e7eb", 0.2)).hex;
  const codeForeground = pick(["--code-foreground"], inkChecked.color).hex;
  const terminalBackground = pick(["--terminal-background"], canvas).hex;
  const terminalForeground = pick(["--terminal-foreground"], inkChecked.color).hex;

  return {
    mappedCount,
    palette: {
      canvas,
      sidebar,
      card,
      popover,
      ink: inkChecked.color,
      mutedForeground: mutedChecked.color,
      primary,
      primaryForeground: primaryFgChecked.color,
      border,
      destructive,
      warning,
      codeBackground,
      codeForeground,
      terminalBackground,
      terminalForeground,
    },
  };
}

export function looksLikeStylesheet(source: string): boolean {
  const trimmed = source.trim();
  if (/^\s*(?:\/\*[\s\S]*?\*\/\s*)*@import\b/i.test(trimmed)) return true;
  if (!trimmed.includes("{") || !trimmed.includes("}")) return false;
  if (trimmed.startsWith("{")) return false;
  return /(?:^|[\s,{])(?:--[a-z0-9-]+\s*:|:root\b|\.dark\b|\.light\b|@media\b|@keyframes\b|@layer\b|@supports\b|\[data-|\.[a-z_-]+\s*\{|[a-z]+\s*(?::[a-z-]+)?\s*\{)/im.test(
    trimmed,
  );
}

export function importBbThemeCssPack(
  rawCss: string,
  options?: SourceImportNameOptions,
): SourceImportOutcome {
  const trimmed = rawCss.trim();
  const cssCheck = scanAndSanitizeT3Css(trimmed);
  if (!cssCheck.ok) {
    return {
      ok: false,
      code: "E_CSS_EXTERNAL_URL_BLOCKED",
      message: `Blocked remote CSS fetch(es): ${cssCheck.blockedUrls.join(", ")}`,
      hint: "Remove external url(https://...) or @import rules before importing.",
    };
  }

  const lightVars: Record<string, string> = {};
  const darkVars: Record<string, string> = {};
  collectScopedCssVars(trimmed, lightVars, darkVars);

  const countCore = (vars: Record<string, string>) =>
    Object.keys(vars).filter((k) => CORE_TOKEN_KEYS.has(k)).length;
  const lightCore = countCore(lightVars);
  const darkCore = countCore(darkVars);
  const hasPaletteTokens = lightCore >= 2 || darkCore >= 2;

  if (!hasPaletteTokens && cssCheck.cssRulesTranslated === 0) {
    return {
      ok: false,
      code: "E_PACK_SCHEMA_INVALID",
      message: "CSS contained neither recognized BB palette tokens nor supported visual rules",
      hint: "Provide a BB theme.css (:root / .dark tokens) or T3 visual CSS stylesheet.",
    };
  }

  const label = (
    options?.nameOverride?.trim() ||
    extractHeaderTitle(trimmed, "css") ||
    options?.fallbackName?.trim() ||
    "Imported CSS Theme"
  ).slice(0, 48);
  const id = `css-${slugifyPackId(label)}`.slice(0, 48);
  const base = BUILTIN_PACKS.find((p) => p.id === "clean-off") ?? BUILTIN_PACKS[0]!;

  const contrastAdjustments: string[] = [];
  let tokens: AtmospherePackV1["tokens"] = null;
  let extraCss: string | undefined;
  let colorsMapped = 0;

  if (hasPaletteTokens) {
    const lightBuilt = buildPaletteFromCssVars(lightVars, "light", contrastAdjustments);
    const darkBuilt = buildPaletteFromCssVars(darkVars, "dark", contrastAdjustments);
    colorsMapped = lightBuilt.mappedCount + darkBuilt.mappedCount;
    const mode =
      lightCore >= 2 && darkCore >= 2
        ? "dual"
        : darkCore >= 2
          ? "fixed-dark"
          : "fixed-light";
    tokens = {
      mode,
      light: lightBuilt.palette,
      dark: darkBuilt.palette,
      translatedCss: cssCheck.sanitizedCss || undefined,
    };
  } else {
    extraCss = cssCheck.sanitizedCss || undefined;
  }

  const candidate: AtmospherePackV1 = {
    schemaVersion: 1,
    id,
    name: label,
    author: "css-import",
    description: hasPaletteTokens
      ? `Imported BB/CSS theme (${colorsMapped} color tokens, ${cssCheck.cssRulesTranslated} CSS rules).`
      : `Imported tokenless CSS visual overlay (${cssCheck.cssRulesTranslated} CSS rules, preserves host theme).`,
    tokens,
    extraCss,
    layers: structuredClone(base.layers),
    motionPolicy: { ...base.motionPolicy },
  };

  const validated = atmospherePackV1Schema.safeParse(candidate);
  if (!validated.success) {
    return {
      ok: false,
      code: "E_PACK_SCHEMA_INVALID",
      message: validated.error.issues.map((i) => i.message).join("; "),
      hint: "Verify CSS stays under 100 KiB and follows sandbox rules.",
    };
  }

  return {
    ok: true,
    format: "bb-theme-css",
    pack: validated.data,
    diagnostics: {
      colorsMapped,
      contrastAdjustments,
      cssRulesTranslated: cssCheck.cssRulesTranslated,
      externalUrlsBlocked: cssCheck.externalUrlsBlocked,
      unsupportedSelectorsSkipped: cssCheck.unsupportedSelectorsSkipped,
      nativeFxSuggested: cssCheck.nativeFxSuggested,
    },
  };
}
