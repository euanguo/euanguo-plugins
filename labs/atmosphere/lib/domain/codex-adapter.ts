import { ATMOSPHERE_SHARE_PREFIX, MAX_PACK_BYTES } from "../constants.ts";
import {
  importBbThemeCssPack,
  looksLikeStylesheet,
} from "./css-pack-importer.ts";
import {
  importRawGlslPack,
  looksLikeRawGlsl,
  type SourceImportNameOptions,
} from "./glsl-importer.ts";
import {
  atmospherePackV1Schema,
  BUILTIN_PACKS,
  decodePackShareCode,
  type AtmospherePackV1,
  type PaletteTokens,
} from "./pack-schema.ts";
import {
  cssColorToHex,
  ensureWcagAaForeground,
  importT3ThemeFileV1,
  slugifyPackId,
  type T3ImportDiagnostics,
} from "./t3-adapter.ts";

export const CODEX_THEME_PREFIX = "codex-theme-v1:";

export type UniversalImportFormat =
  | "atmosphere-share"
  | "atmosphere-pack-v1"
  | "t3-theme-v1"
  | "codex-theme-v1"
  | "raw-glsl"
  | "bb-theme-css";

export type UniversalImportResult =
  | {
      ok: true;
      format: UniversalImportFormat;
      pack: AtmospherePackV1;
      diagnostics: T3ImportDiagnostics;
    }
  | {
      ok: false;
      code:
        | "E_PACK_SCHEMA_INVALID"
        | "E_PACK_SIZE_EXCEEDED"
        | "E_T3_PARSE_FAILED"
        | "E_CSS_EXTERNAL_URL_BLOCKED"
        | "E_GLSL_UNIFORM_VIOLATION";
      message: string;
      hint: string;
    };

const EMPTY_DIAGNOSTICS: T3ImportDiagnostics = {
  colorsMapped: 0,
  contrastAdjustments: [],
  cssRulesTranslated: 0,
  externalUrlsBlocked: 0,
  unsupportedSelectorsSkipped: [],
  nativeFxSuggested: [],
};

function mixHex(aHex: string, bHex: string, ratio: number): string {
  const t = Math.min(1, Math.max(0, ratio));
  const parsePart = (h: string, s: number) => Number.parseInt(h.slice(s, s + 2), 16);
  const chan = (a: number, b: number) =>
    Math.min(255, Math.max(0, Math.round(a + (b - a) * t)))
      .toString(16)
      .padStart(2, "0");
  return `#${chan(parsePart(aHex, 1), parsePart(bHex, 1))}${chan(parsePart(aHex, 3), parsePart(bHex, 3))}${chan(parsePart(aHex, 5), parsePart(bHex, 5))}`;
}

function avoidBuiltinIdCollision(pack: AtmospherePackV1): AtmospherePackV1 {
  if (!BUILTIN_PACKS.some((b) => b.id === pack.id)) return pack;
  return { ...pack, id: `imported-${pack.id}`.slice(0, 48) };
}

function buildCodexPalette(
  mode: "light" | "dark",
  surface: string,
  ink: string,
  accent: string,
  contrast: number,
  contrastAdjustments: string[],
): PaletteTokens {
  const isDark = mode === "dark";
  const clampedContrast = Math.min(100, Math.max(0, Number.isFinite(contrast) ? contrast : 55));
  const step = 0.04 + (clampedContrast / 100) * 0.14;
  const targetTone = isDark ? "#ffffff" : "#000000";

  const canvas = cssColorToHex(surface, isDark ? "#181818" : "#f6f6f6");
  const sidebar = mixHex(canvas, targetTone, step * 0.45);
  const card = mixHex(canvas, targetTone, step * 0.7);
  const popover = mixHex(canvas, targetTone, step * 0.95);
  const border = mixHex(canvas, targetTone, Math.min(0.32, step * 1.35));

  const inkChecked = ensureWcagAaForeground(
    cssColorToHex(ink, isDark ? "#ffffff" : "#1a1c1f"),
    canvas,
    isDark,
    4.5,
  );
  if (inkChecked.adjusted) contrastAdjustments.push(`${mode}.ink`);

  const primary = cssColorToHex(accent, isDark ? "#339cff" : "#2c67c5");
  const primaryFgChecked = ensureWcagAaForeground(
    isDark ? "#0d0d0d" : "#ffffff",
    primary,
    !isDark,
    4.5,
  );
  if (primaryFgChecked.adjusted) contrastAdjustments.push(`${mode}.primaryForeground`);

  const mutedChecked = ensureWcagAaForeground(
    mixHex(canvas, inkChecked.color, 0.65),
    canvas,
    isDark,
    4.5,
  );
  if (mutedChecked.adjusted) contrastAdjustments.push(`${mode}.mutedForeground`);

  return {
    canvas,
    sidebar,
    card,
    popover,
    ink: inkChecked.color,
    mutedForeground: mutedChecked.color,
    primary,
    primaryForeground: primaryFgChecked.color,
    border,
    destructive: isDark ? "#ff6764" : "#ba2623",
    warning: isDark ? "#ffb84d" : "#b84a14",
    codeBackground: mixHex(canvas, isDark ? "#000000" : "#e5e7eb", 0.25),
    codeForeground: inkChecked.color,
    terminalBackground: canvas,
    terminalForeground: inkChecked.color,
  };
}

export function importCodexThemeShareString(
  rawInput: string,
  nameOrOptions?: string | SourceImportNameOptions,
): UniversalImportResult {
  const nameOpts = normalizeNameOptions(nameOrOptions);
  const trimmed = rawInput.trim();
  if (!trimmed.startsWith(CODEX_THEME_PREFIX)) {
    return {
      ok: false,
      code: "E_PACK_SCHEMA_INVALID",
      message: `Codex theme string must start with "${CODEX_THEME_PREFIX}"`,
      hint: 'Paste a full "codex-theme-v1:{...}" string.',
    };
  }
  const body = trimmed.slice(CODEX_THEME_PREFIX.length).trim();
  let parsed: unknown;
  try {
    const jsonText = body.startsWith("{") ? body : decodeURIComponent(body);
    parsed = JSON.parse(jsonText);
  } catch {
    return {
      ok: false,
      code: "E_PACK_SCHEMA_INVALID",
      message: "Invalid JSON payload inside codex-theme-v1 string",
      hint: "Ensure the full codex-theme-v1 string was copied without truncation.",
    };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      ok: false,
      code: "E_PACK_SCHEMA_INVALID",
      message: "codex-theme-v1 payload must be a JSON object",
      hint: "Provide an object with variant and theme fields.",
    };
  }

  const record = parsed as Record<string, unknown>;
  const variant = record.variant;
  if (variant !== "light" && variant !== "dark") {
    return {
      ok: false,
      code: "E_PACK_SCHEMA_INVALID",
      message: 'codex-theme-v1 variant must be "light" or "dark"',
      hint: 'Set "variant": "dark" or "light".',
    };
  }

  const rawTheme =
    record.theme && typeof record.theme === "object"
      ? (record.theme as Record<string, unknown>)
      : {};
  const explicitCodeThemeId =
    typeof record.codeThemeId === "string" && record.codeThemeId.trim()
      ? record.codeThemeId.trim()
      : null;
  const codeThemeId = explicitCodeThemeId ?? "codex";

  const surface = typeof rawTheme.surface === "string" ? rawTheme.surface : "";
  const ink = typeof rawTheme.ink === "string" ? rawTheme.ink : "";
  const accent = typeof rawTheme.accent === "string" ? rawTheme.accent : "";
  const contrast = typeof rawTheme.contrast === "number" ? rawTheme.contrast : 55;
  const contrastAdjustments: string[] = [];

  const darkPalette = buildCodexPalette(
    "dark",
    variant === "dark" ? surface : "#181818",
    variant === "dark" ? ink : "#ffffff",
    accent || "#339cff",
    contrast,
    contrastAdjustments,
  );
  const lightPalette = buildCodexPalette(
    "light",
    variant === "light" ? surface : "#f6f6f6",
    variant === "light" ? ink : "#1a1c1f",
    accent || "#2c67c5",
    contrast,
    contrastAdjustments,
  );

  const label = (
    nameOpts.nameOverride?.trim() ||
    (explicitCodeThemeId ? `Codex ${explicitCodeThemeId}` : "") ||
    nameOpts.fallbackName?.trim() ||
    "Codex"
  ).slice(0, 48);
  const packId = `codex-${slugifyPackId(label)}`.slice(0, 48);
  const basePack = BUILTIN_PACKS.find((p) => p.id === "clean-off") ?? BUILTIN_PACKS[0]!;

  const pack: AtmospherePackV1 = {
    schemaVersion: 1,
    id: packId,
    name: label,
    author: "codex-import",
    description: `Imported from codex-theme-v1 (${variant}, base ${codeThemeId}, contrast ${Math.round(contrast)}).`,
    tokens: {
      mode: variant === "dark" ? "fixed-dark" : "fixed-light",
      light: lightPalette,
      dark: darkPalette,
    },
    layers: structuredClone(basePack.layers),
    motionPolicy: { ...basePack.motionPolicy },
  };

  return {
    ok: true,
    format: "codex-theme-v1",
    pack,
    diagnostics: { ...EMPTY_DIAGNOSTICS, colorsMapped: 4, contrastAdjustments },
  };
}

function classifySchemaErrorCode(message: string): "E_CSS_EXTERNAL_URL_BLOCKED" | "E_PACK_SCHEMA_INVALID" {
  return message.includes("E_CSS_EXTERNAL_URL_BLOCKED")
    ? "E_CSS_EXTERNAL_URL_BLOCKED"
    : "E_PACK_SCHEMA_INVALID";
}

function normalizeNameOptions(
  nameOrOptions?: string | SourceImportNameOptions,
): SourceImportNameOptions {
  if (!nameOrOptions) return {};
  if (typeof nameOrOptions === "string") {
    return { nameOverride: nameOrOptions };
  }
  return nameOrOptions;
}

export function importUniversalPack(
  rawText: string,
  nameOrOptions?: string | SourceImportNameOptions,
): UniversalImportResult {
  const nameOpts = normalizeNameOptions(nameOrOptions);
  const nameOverride = nameOpts.nameOverride?.trim() || undefined;
  const fallbackName = nameOpts.fallbackName?.trim() || undefined;

  const bytes = new TextEncoder().encode(rawText).byteLength;
  if (bytes > MAX_PACK_BYTES) {
    return {
      ok: false,
      code: "E_PACK_SIZE_EXCEEDED",
      message: `Import payload exceeds ${MAX_PACK_BYTES} bytes`,
      hint: "Keep pack payloads under 256 KiB.",
    };
  }

  const trimmed = rawText.trim();
  if (!trimmed) {
    return {
      ok: false,
      code: "E_PACK_SCHEMA_INVALID",
      message: "Import input is empty",
      hint: "Paste a T3 ThemeFile v1 JSON, BB theme.css, GLSL shader, codex-theme-v1:, or atmosphere-pack-v1: string.",
    };
  }

  if (trimmed.startsWith(ATMOSPHERE_SHARE_PREFIX)) {
    try {
      const decoded = avoidBuiltinIdCollision(decodePackShareCode(trimmed));
      const pack = nameOverride
        ? { ...decoded, name: nameOverride.slice(0, 48) }
        : decoded;
      return { ok: true, format: "atmosphere-share", pack, diagnostics: EMPTY_DIAGNOSTICS };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      const code = msg.includes("E_PACK_SIZE_EXCEEDED")
        ? "E_PACK_SIZE_EXCEEDED"
        : classifySchemaErrorCode(msg);
      return {
        ok: false,
        code,
        message: msg,
        hint: "Verify the atmosphere-pack-v1 share string is valid and obeys sandbox policies.",
      };
    }
  }

  if (trimmed.startsWith(CODEX_THEME_PREFIX)) {
    return importCodexThemeShareString(trimmed, { nameOverride, fallbackName });
  }

  let parsedJson: unknown;
  let isJson = false;
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      parsedJson = JSON.parse(trimmed);
      isJson = true;
    } catch {
      // Strings starting with `[` may be valid CSS attribute selectors (e.g. `[data-promptbox-shell] { ... }`).
      if (trimmed.startsWith("{")) {
        return {
          ok: false,
          code: "E_PACK_SCHEMA_INVALID",
          message: "Input looks like JSON but failed to parse",
          hint: "Check for missing braces, commas, or quotes.",
        };
      }
    }
  }

  if (!isJson) {
    if (looksLikeRawGlsl(trimmed)) {
      const glslResult = importRawGlslPack(trimmed, { nameOverride, fallbackName });
      if (!glslResult.ok) return glslResult;
      return { ...glslResult, pack: avoidBuiltinIdCollision(glslResult.pack) };
    }
    if (looksLikeStylesheet(trimmed)) {
      const cssResult = importBbThemeCssPack(trimmed, { nameOverride, fallbackName });
      if (!cssResult.ok) return cssResult;
      return { ...cssResult, pack: avoidBuiltinIdCollision(cssResult.pack) };
    }
    return {
      ok: false,
      code: "E_PACK_SCHEMA_INVALID",
      message: "Input is not a recognized JSON theme, share code, BB theme.css, or GLSL shader",
      hint: "Paste T3 JSON, BB theme.css, Shadertoy/Ambient GLSL, codex-theme-v1:, or atmosphere-pack-v1:.",
    };
  }

  if (!parsedJson || typeof parsedJson !== "object" || Array.isArray(parsedJson)) {
    return {
      ok: false,
      code: "E_PACK_SCHEMA_INVALID",
      message: "Pack JSON must be an object",
      hint: "Provide a bb-fx-pack-v1 or T3 ThemeFile v1 JSON object.",
    };
  }

  const obj = parsedJson as Record<string, unknown>;
  if (obj.schemaVersion === 1 && "layers" in obj) {
    const validated = atmospherePackV1Schema.safeParse(obj);
    if (!validated.success) {
      const message = validated.error.issues
        .map((i) => `${i.path.join(".")}: ${i.message}`)
        .join("; ");
      return {
        ok: false,
        code: classifySchemaErrorCode(message),
        message,
        hint: "Fix the schema or security sandbox violations in your bb-fx-pack-v1 JSON.",
      };
    }
    const safePack = avoidBuiltinIdCollision(validated.data);
    const pack = nameOverride ? { ...safePack, name: nameOverride.slice(0, 48) } : safePack;
    return { ok: true, format: "atmosphere-pack-v1", pack, diagnostics: EMPTY_DIAGNOSTICS };
  }

  const t3Result = importT3ThemeFileV1(obj);
  if (!t3Result.ok) return t3Result;
  const safePack = avoidBuiltinIdCollision(t3Result.pack);
  const pack = nameOverride ? { ...safePack, name: nameOverride.slice(0, 48) } : safePack;
  return { ok: true, format: "t3-theme-v1", pack, diagnostics: t3Result.diagnostics };
}
