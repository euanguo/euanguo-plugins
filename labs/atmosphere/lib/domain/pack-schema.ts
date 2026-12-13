import { z } from "zod";
import {
  ATMOSPHERE_SHARE_PREFIX,
  MAX_GLSL_BYTES,
  MAX_PACK_BYTES,
  MAX_SAVED_PACKS,
  MAX_TRANSLATED_CSS_BYTES,
} from "../constants.ts";
import { RAW_BUILTIN_PACKS } from "./builtin-packs.ts";
import { isSafeBackdropDataUri, scanAndSanitizeT3Css } from "./css-sanitizer.ts";
import { validateGlslFragmentSource } from "./glsl-validator.ts";

const hexColorSchema = z
  .string()
  .trim()
  .regex(/^#[0-9a-fA-F]{6}$/, "Expected #rrggbb hex color")
  .transform((value) => value.toLowerCase());

export const fxSlotIdSchema = z.enum(["backdrop", "frost", "frame", "composerFx"]);
export type FxSlotId = z.infer<typeof fxSlotIdSchema>;

export const agentReactiveStateSchema = z.enum(["idle", "streaming", "waiting", "error"]);
export type AgentReactiveState = z.infer<typeof agentReactiveStateSchema>;

export const shaderDialectSchema = z.enum(["atmosphere", "shadertoy", "ambient"]);
export type ShaderDialect = z.infer<typeof shaderDialectSchema>;

const backdropLayerSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("none") }),
  z.object({
    kind: z.literal("shader"),
    dialect: shaderDialectSchema.default("atmosphere"),
    preset: z.enum(["aurora", "flow", "nebula", "waves", "silk", "contours", "custom"]),
    customGlsl: z.string().max(MAX_GLSL_BYTES).nullable(),
    intensity: z.number().min(0).max(1),
    speed: z.number().min(0).max(2),
    tintMode: z.enum(["theme-auto", "custom"]),
    customColors: z.array(hexColorSchema).min(3).max(4).nullable(),
  }),
  z.object({
    kind: z.literal("gradient"),
    colors: z.array(hexColorSchema).min(2).max(4),
    angleDeg: z.number().min(0).max(360),
    animate: z.boolean(),
    opacity: z.number().min(0.05).max(1),
  }),
  z.object({
    kind: z.literal("image"),
    source: z.enum(["data-uri", "managed-asset"]),
    value: z.string().min(1).max(MAX_TRANSLATED_CSS_BYTES),
    fit: z.enum(["cover", "contain"]),
    opacity: z.number().min(0.05).max(1),
    blurPx: z.number().int().min(0).max(32),
  }),
  z.object({
    kind: z.literal("svg"),
    scene: z.enum(["evergreen", "hanami", "rainlight", "laserdisc", "custom"]),
    customSvgDataUri: z.string().max(MAX_TRANSLATED_CSS_BYTES).nullable(),
    opacity: z.number().min(0).max(1),
  }),
  z.object({
    kind: z.literal("texture"),
    filter: z.enum(["scanlines", "dither", "halftone", "ascii", "haze"]),
    opacity: z.number().min(0.05).max(0.65),
  }),
]);

const frostLayerSchema = z.object({
  enabled: z.boolean(),
  showThrough: z.number().min(0).max(0.85).default(0.35),
  canvasOpacity: z.number().min(0.58).max(1),
  sidebarOpacity: z.number().min(0.58).max(1),
  composerOpacity: z.number().min(0.8).max(1),
  popoverOpacity: z.number().min(0.88).max(1),
  blurPx: z.number().int().min(0).max(28),
});

const frameLayerSchema = z.object({
  sheen: z.object({
    enabled: z.boolean(),
    motion: z.enum(["still", "slow", "flowing"]),
    intensity: z.enum(["subtle", "balanced", "vivid"]),
  }),
  agentRim: z.object({
    enabled: z.boolean(),
    opacity: z.number().min(0).max(1),
    reactiveStates: z.array(z.enum(["streaming", "waiting", "error"])).max(3),
  }),
});

export const particlePresetSchema = z.enum(["snow", "sakura", "rain", "firefly", "embers"]);
export type ParticlePreset = z.infer<typeof particlePresetSchema>;

const edgeOverlaySchema = z.enum(["none", "frost", "bloom", "dew", "glow"]);

export const caretInteractionSchema = z.enum(["off", "gentle", "normal", "strong"]);
export type CaretInteractionStrength = z.infer<typeof caretInteractionSchema>;

const composerFxLayerSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("none") }),
  z.object({
    kind: z.literal("particles"),
    preset: particlePresetSchema,
    density: z.enum(["light", "gentle", "heavy"]),
    surfaceAccumulation: z.boolean(),
    edgeOverlay: edgeOverlaySchema,
    caretInteraction: caretInteractionSchema,
  }),
]);

const motionPolicySchema = z.object({
  fpsCap: z.union([z.literal(15), z.literal(30), z.literal(60)]),
  pauseWhenHidden: z.boolean(),
  reducedMotion: z.enum(["static", "off"]),
  mobileDegrade: z.boolean(),
});

export const paletteTokensSchema = z.object({
  canvas: hexColorSchema,
  sidebar: hexColorSchema,
  card: hexColorSchema,
  popover: hexColorSchema,
  ink: hexColorSchema,
  mutedForeground: hexColorSchema,
  primary: hexColorSchema,
  primaryForeground: hexColorSchema,
  border: hexColorSchema,
  destructive: hexColorSchema,
  warning: hexColorSchema,
  codeBackground: hexColorSchema,
  codeForeground: hexColorSchema,
  terminalBackground: hexColorSchema,
  terminalForeground: hexColorSchema,
  // Optional fine-grained semantic colors preserved from T3/BB themes.
  chrome: hexColorSchema.optional(),
  surfaceRaised: hexColorSchema.optional(),
  surfaceOverlay: hexColorSchema.optional(),
  secondary: hexColorSchema.optional(),
  secondaryForeground: hexColorSchema.optional(),
  muted: hexColorSchema.optional(),
  input: hexColorSchema.optional(),
  messageSurface: hexColorSchema.optional(),
  sidebarBorder: hexColorSchema.optional(),
  sidebarRowHover: hexColorSchema.optional(),
  sidebarRowActive: hexColorSchema.optional(),
  success: hexColorSchema.optional(),
});
export type PaletteTokens = z.infer<typeof paletteTokensSchema>;

export const packSourceMetaSchema = z.object({
  kind: z.enum(["t3-market", "bb-market", "github-repo", "local-import", "share-code"]),
  repo: z.string().trim().max(120).optional(),
  url: z.string().trim().max(512).optional(),
  previewUrl: z.string().trim().max(512).optional(),
  category: z.string().trim().max(48).optional(),
});
export type PackSourceMeta = z.infer<typeof packSourceMetaSchema>;

const packTokensBundleSchema = z.object({
  mode: z.enum(["dual", "fixed-dark", "fixed-light"]),
  light: paletteTokensSchema,
  dark: paletteTokensSchema,
  translatedCss: z.string().max(MAX_TRANSLATED_CSS_BYTES).optional(),
});

const rawAtmospherePackV1Schema = z.object({
  schemaVersion: z.literal(1),
  id: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9-]{0,47}$/, "Pack id must be lowercase alphanumeric/hyphen (max 48 chars)"),
  name: z.string().trim().min(1).max(48),
  author: z.string().trim().min(1).max(48),
  description: z.string().trim().max(200),
  source: packSourceMetaSchema.optional(),
  tokens: packTokensBundleSchema.nullable(),
  extraCss: z.string().max(MAX_TRANSLATED_CSS_BYTES).optional(),
  layers: z.object({
    backdrop: backdropLayerSchema,
    frost: frostLayerSchema,
    frame: frameLayerSchema,
    composerFx: composerFxLayerSchema,
  }),
  motionPolicy: motionPolicySchema,
});

// Unified security invariant gate: every entry point (JSON, share string, RPC savePack,
// SQLite load) passes the exact same CSS / GLSL / data-URI sandbox rules.
export const atmospherePackV1Schema = rawAtmospherePackV1Schema.superRefine((pack, ctx) => {
  if (pack.tokens?.translatedCss) {
    const cssCheck = scanAndSanitizeT3Css(pack.tokens.translatedCss);
    if (!cssCheck.ok) {
      ctx.addIssue({
        code: "custom",
        path: ["tokens", "translatedCss"],
        message: `E_CSS_EXTERNAL_URL_BLOCKED: ${cssCheck.blockedUrls.join(", ")}`,
      });
    }
  }
  if (pack.extraCss) {
    const extraCheck = scanAndSanitizeT3Css(pack.extraCss);
    if (!extraCheck.ok) {
      ctx.addIssue({
        code: "custom",
        path: ["extraCss"],
        message: `E_CSS_EXTERNAL_URL_BLOCKED: ${extraCheck.blockedUrls.join(", ")}`,
      });
    }
  }
  const b = pack.layers.backdrop;
  if (b.kind === "shader" && b.customGlsl) {
    const glslCheck = validateGlslFragmentSource(b.customGlsl);
    if (!glslCheck.ok) {
      ctx.addIssue({
        code: "custom",
        path: ["layers", "backdrop", "customGlsl"],
        message: `${glslCheck.code ?? "E_GLSL_UNIFORM_VIOLATION"}: ${glslCheck.message ?? "Invalid GLSL"}`,
      });
    }
  }
  if (b.kind === "image" && b.source === "data-uri" && !isSafeBackdropDataUri(b.value, false)) {
    ctx.addIssue({
      code: "custom",
      path: ["layers", "backdrop", "value"],
      message: "E_CSS_EXTERNAL_URL_BLOCKED: Unsafe or malformed image data URI",
    });
  }
  if (b.kind === "svg" && b.customSvgDataUri && !isSafeBackdropDataUri(b.customSvgDataUri, true)) {
    ctx.addIssue({
      code: "custom",
      path: ["layers", "backdrop", "customSvgDataUri"],
      message: "E_CSS_EXTERNAL_URL_BLOCKED: Unsafe or malformed SVG data URI",
    });
  }
});
export type AtmospherePackV1 = z.infer<typeof atmospherePackV1Schema>;

export const BUILTIN_PACKS: readonly AtmospherePackV1[] =
  RAW_BUILTIN_PACKS as unknown as readonly AtmospherePackV1[];

export const atmosphereConfigSchema = z.object({
  version: z.literal(1),
  activePackId: z.string().min(1).max(48),
  muted: z.boolean(),
  yieldedSlots: z.array(fxSlotIdSchema).max(4),
  savedPacks: z.array(atmospherePackV1Schema).max(MAX_SAVED_PACKS),
  updatedAt: z.number().int().nonnegative(),
});
export type AtmosphereConfig = z.infer<typeof atmosphereConfigSchema>;

export function createDefaultAtmosphereConfig(): AtmosphereConfig {
  return {
    version: 1,
    activePackId: "clean-off",
    muted: false,
    yieldedSlots: [],
    savedPacks: [],
    updatedAt: 0,
  };
}

export function resolveActivePack(config: AtmosphereConfig): AtmospherePackV1 {
  const all = [...BUILTIN_PACKS, ...config.savedPacks];
  return all.find((pack) => pack.id === config.activePackId) ?? BUILTIN_PACKS[0]!;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(input: string): Uint8Array {
  const padded = input
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .padEnd(Math.ceil(input.length / 4) * 4, "=");
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function encodePackShareCode(pack: AtmospherePackV1): string {
  const validated = atmospherePackV1Schema.parse(pack);
  const json = JSON.stringify(validated);
  const bytes = new TextEncoder().encode(json);
  if (bytes.byteLength > MAX_PACK_BYTES) {
    throw new Error(`E_PACK_SIZE_EXCEEDED: Pack exceeds ${MAX_PACK_BYTES} bytes`);
  }
  return `${ATMOSPHERE_SHARE_PREFIX}${bytesToBase64Url(bytes)}`;
}

export function decodePackShareCode(shareCode: string): AtmospherePackV1 {
  const trimmed = shareCode.trim();
  if (!trimmed.startsWith(ATMOSPHERE_SHARE_PREFIX)) {
    throw new Error(
      `E_PACK_SCHEMA_INVALID: Share string must start with "${ATMOSPHERE_SHARE_PREFIX}"`,
    );
  }
  const encoded = trimmed.slice(ATMOSPHERE_SHARE_PREFIX.length);
  if (encoded.length > MAX_PACK_BYTES * 2) {
    throw new Error(`E_PACK_SIZE_EXCEEDED: Share payload exceeds size limit`);
  }
  const bytes = base64UrlToBytes(encoded);
  if (bytes.byteLength > MAX_PACK_BYTES) {
    throw new Error(`E_PACK_SIZE_EXCEEDED: Decoded pack exceeds ${MAX_PACK_BYTES} bytes`);
  }
  const parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  return atmospherePackV1Schema.parse(parsed);
}
