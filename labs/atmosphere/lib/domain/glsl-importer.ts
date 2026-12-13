import { DEFAULT_GLSL_FROST_LAYER } from "./builtin-packs.ts";
import { detectGlslDialect, validateGlslFragmentSource } from "./glsl-validator.ts";
import {
  BUILTIN_PACKS,
  atmospherePackV1Schema,
  type AtmospherePackV1,
} from "./pack-schema.ts";
import { slugifyPackId, type T3ImportDiagnostics } from "./t3-adapter.ts";

export interface SourceImportNameOptions {
  readonly nameOverride?: string;
  readonly fallbackName?: string;
}

export type SourceImportOutcome =
  | {
      ok: true;
      format: "raw-glsl" | "bb-theme-css";
      pack: AtmospherePackV1;
      diagnostics: T3ImportDiagnostics;
    }
  | {
      ok: false;
      code:
        | "E_PACK_SCHEMA_INVALID"
        | "E_PACK_SIZE_EXCEEDED"
        | "E_CSS_EXTERNAL_URL_BLOCKED"
        | "E_GLSL_UNIFORM_VIOLATION";
      message: string;
      hint: string;
    };

export function extractHeaderTitle(source: string, prefix: "glsl" | "css"): string | null {
  const tagMatch =
    /(?:\/\/|\/\*)\s*(?:@name(?:\s*[:=]?\s+)|(?:title|name)\s*[:=]\s*)([^\r\n*]+)/i.exec(source);
  if (tagMatch?.[1]?.trim()) {
    return tagMatch[1].trim().slice(0, 48);
  }
  const blockMatch = /^\/\*([\s\S]{1,220}?)\*\//.exec(source.trimStart());
  if (blockMatch?.[1]) {
    const firstLine = blockMatch[1]
      .split(/\r?\n/)
      .map((line) => line.replace(/^\s*\*+\s?/, "").trim())
      .find((line) => line.length >= 2 && !/^[@!]/.test(line) && !/copyright|license|mit/i.test(line));
    if (firstLine) {
      const cleaned = firstLine.split(/\s*[:|—–]\s*https?:\/\//i)[0]!.trim();
      if (cleaned.length >= 2 && cleaned.length <= 48) return cleaned;
    }
  }
  if (prefix === "glsl") {
    const lineComment = /^\/\/\s*([^\r\n]{2,48})/.exec(source.trimStart());
    if (lineComment?.[1] && !/copyright|license|shadertoy|http/i.test(lineComment[1])) {
      return lineComment[1].trim();
    }
  }
  return null;
}

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/\/\/[^\r\n]*/g, "");
}

export function looksLikeRawGlsl(source: string): boolean {
  if (detectGlslDialect(source) !== null) return true;
  const cleaned = stripComments(source);
  return /\b(?:gl_FragColor|fragColor|mainImage\s*\(|vec3\s+scene\s*\(|precision\s+(?:highp|mediump|lowp)\s+float)\b/.test(
    cleaned,
  );
}

export function importRawGlslPack(
  rawGlsl: string,
  options?: SourceImportNameOptions,
): SourceImportOutcome {
  const trimmed = rawGlsl.trim();
  const validation = validateGlslFragmentSource(trimmed);
  if (!validation.ok) {
    return {
      ok: false,
      code: validation.code ?? "E_GLSL_UNIFORM_VIOLATION",
      message: validation.message ?? "Shader violated GLSL sandbox policy",
      hint: "Remove samplers, #include, uniform blocks, or non-whitelisted uniforms.",
    };
  }
  const dialect = validation.dialect ?? detectGlslDialect(trimmed);
  if (!dialect) {
    return {
      ok: false,
      code: "E_PACK_SCHEMA_INVALID",
      message: "GLSL shader is missing a supported entry point",
      hint: "Provide void main(), Shadertoy void mainImage(out vec4, in vec2), or Ambient vec3 scene(vec2, vec2).",
    };
  }

  const label = (
    options?.nameOverride?.trim() ||
    extractHeaderTitle(trimmed, "glsl") ||
    options?.fallbackName?.trim() ||
    `Imported ${dialect} Shader`
  ).slice(0, 48);
  const id = `glsl-${slugifyPackId(label)}`.slice(0, 48);
  const base = BUILTIN_PACKS[0]!;

  const candidate: AtmospherePackV1 = {
    schemaVersion: 1,
    id,
    name: label,
    author: "glsl-import",
    description: `Imported ${dialect} GLSL backdrop shader (${trimmed.length} chars).`,
    tokens: null,
    layers: {
      ...structuredClone(base.layers),
      frost: { ...DEFAULT_GLSL_FROST_LAYER },
      backdrop: {
        kind: "shader",
        dialect,
        preset: "custom",
        customGlsl: trimmed,
        intensity: 0.44,
        speed: 0.55,
        tintMode: "theme-auto",
        customColors: null,
      },
      composerFx: { kind: "none" },
    },
    motionPolicy: { ...base.motionPolicy },
  };

  const validated = atmospherePackV1Schema.safeParse(candidate);
  if (!validated.success) {
    return {
      ok: false,
      code: "E_PACK_SCHEMA_INVALID",
      message: validated.error.issues.map((i) => i.message).join("; "),
      hint: "Check shader size and syntax.",
    };
  }

  return {
    ok: true,
    format: "raw-glsl",
    pack: validated.data,
    diagnostics: {
      colorsMapped: 0,
      contrastAdjustments: [],
      cssRulesTranslated: 0,
      externalUrlsBlocked: 0,
      unsupportedSelectorsSkipped: [],
      nativeFxSuggested: [`shader:${dialect}`],
    },
  };
}
