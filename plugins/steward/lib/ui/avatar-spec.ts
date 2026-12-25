import {
  STEWARD_AVATAR_MAX_UPLOAD_BYTES,
  STEWARD_AVATAR_UPLOAD_PREFIXES,
  type StewardAvatarSpec,
} from "../domain/types.ts";

export type StewardAvatarStatus =
  | "idle"
  | "working"
  | "needs_you"
  | "paused"
  | "error"
  | "none";

export type StewardAvatarPoseOverride = "idle" | "working" | "happy";

export type DotcraftPose =
  | "idle"
  | "thinking"
  | "working"
  | "waiting"
  | "blocked"
  | "done"
  | "greeting"
  | "acknowledge"
  | "sleep";

export type DotcraftExpression = "base" | "happy" | "operator" | "sleep";

export interface AvatarNormalizationFallback {
  readonly seed?: string;
  readonly name?: string;
  readonly symbol?: string | null;
  readonly color?: string | null;
  readonly tone?: string | null;
}

export const AVATAR_UPLOAD_CROP_SIZE = 256;
export const AVATAR_UPLOAD_TARGET_BYTES = 200 * 1024;
export const AVATAR_UPLOAD_MAX_BYTES = STEWARD_AVATAR_MAX_UPLOAD_BYTES;
export const AVATAR_UPLOAD_ALLOWED_MIMES = [
  "image/png",
  "image/jpeg",
  "image/webp",
] as const;

const BASE64_BODY_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const MAX_GLYPH_CHARS = 8;
const MAX_COLOR_CHARS = 32;
const MAX_SEED_CHARS = 128;
const MAX_APPEARANCE_BYTES = 16 * 1024;
const DOTCRAFT_SLOTS = ["head", "face", "hand", "back", "skin"] as const;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readTrimmed(value: unknown, maxChars: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, maxChars);
}

export function estimateBase64DataUrlBytes(dataUrl: string): number | null {
  const prefix = STEWARD_AVATAR_UPLOAD_PREFIXES.find((candidate) =>
    dataUrl.startsWith(candidate),
  );
  if (!prefix) return null;
  const payload = dataUrl.slice(prefix.length);
  if (payload.length === 0 || !BASE64_BODY_RE.test(payload)) return null;
  const padding = payload.endsWith("==") ? 2 : payload.endsWith("=") ? 1 : 0;
  if (payload.length % 4 === 1) return null;
  if (padding > 0 && payload.length % 4 !== 0) return null;
  const bytes = Math.floor((payload.length * 3) / 4) - padding;
  return bytes > 0 ? bytes : null;
}

export function isValidUploadAvatarDataUrl(
  dataUrl: string,
  maxBytes: number = AVATAR_UPLOAD_MAX_BYTES,
): boolean {
  const bytes = estimateBase64DataUrlBytes(dataUrl);
  return bytes !== null && bytes <= maxBytes;
}

export function isSupportedAvatarUploadFile(file: {
  readonly type: string;
  readonly name?: string;
}): boolean {
  const type = file.type.trim().toLowerCase();
  const name = file.name?.trim().toLowerCase() ?? "";
  if (type === "image/svg+xml" || name.endsWith(".svg")) return false;
  if (type === "image/svg" || name.endsWith(".svgz")) return false;
  if ((AVATAR_UPLOAD_ALLOWED_MIMES as readonly string[]).includes(type)) {
    return true;
  }
  if (!type) {
    return (
      name.endsWith(".png") ||
      name.endsWith(".jpg") ||
      name.endsWith(".jpeg") ||
      name.endsWith(".webp")
    );
  }
  return false;
}

export function coerceDotcraftAppearance(
  raw: unknown,
): Record<string, unknown> | undefined {
  if (!isPlainObject(raw)) return undefined;
  const next: Record<string, unknown> = { version: 1 };
  let recognized = false;

  if (typeof raw.palette === "number" && Number.isFinite(raw.palette)) {
    next.palette = Math.max(0, Math.min(11, Math.round(raw.palette)));
    recognized = true;
  }
  if (typeof raw.baseFace === "number" && Number.isFinite(raw.baseFace)) {
    next.baseFace = Math.max(0, Math.min(4, Math.round(raw.baseFace)));
    recognized = true;
  }
  for (const slot of DOTCRAFT_SLOTS) {
    const value = raw[slot];
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    if (!trimmed) continue;
    if (trimmed === "none" || /^[A-Za-z0-9][A-Za-z0-9:_-]{0,63}$/.test(trimmed)) {
      next[slot] = trimmed;
      recognized = true;
    }
  }
  if (raw.antenna === "ball" || raw.antenna === "star") {
    next.antenna = raw.antenna;
    recognized = true;
  }
  if (!recognized) return undefined;
  try {
    const encoded = JSON.stringify(next);
    if (new TextEncoder().encode(encoded).length > MAX_APPEARANCE_BYTES) {
      return undefined;
    }
  } catch {
    return undefined;
  }
  return next;
}

export function deriveAvatarInitials(nameOrSeed: string | undefined): string {
  const source = (nameOrSeed ?? "").trim();
  if (!source) return "ST";
  const words = source.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return `${words[0][0] ?? ""}${words[1][0] ?? ""}`.toUpperCase().slice(0, 2);
  }
  return source.slice(0, 2).toUpperCase() || "ST";
}

function buildSymbolSpec(
  glyphRaw: string | undefined,
  colorRaw: string | undefined,
  toneRaw: string | undefined,
  fallback: AvatarNormalizationFallback,
): StewardAvatarSpec {
  const fallbackGlyph =
    readTrimmed(fallback.symbol, MAX_GLYPH_CHARS) ??
    deriveAvatarInitials(fallback.name ?? fallback.seed);
  const glyph = (glyphRaw ?? fallbackGlyph).slice(0, MAX_GLYPH_CHARS) || "ST";
  const color =
    readTrimmed(colorRaw, MAX_COLOR_CHARS) ??
    readTrimmed(toneRaw, MAX_COLOR_CHARS) ??
    readTrimmed(fallback.color, MAX_COLOR_CHARS) ??
    readTrimmed(fallback.tone, MAX_COLOR_CHARS) ??
    "blue";
  const tone =
    readTrimmed(toneRaw, MAX_COLOR_CHARS) ??
    readTrimmed(colorRaw, MAX_COLOR_CHARS) ??
    readTrimmed(fallback.tone, MAX_COLOR_CHARS) ??
    readTrimmed(fallback.color, MAX_COLOR_CHARS) ??
    "blue";
  return { kind: "symbol", glyph, color, tone };
}

function buildDotcraftSpec(
  seedRaw: string | undefined,
  appearanceRaw: unknown,
  fallback: AvatarNormalizationFallback,
  toneRaw?: string,
  colorRaw?: string,
): StewardAvatarSpec {
  const seed =
    readTrimmed(seedRaw, MAX_SEED_CHARS) ??
    readTrimmed(fallback.seed, MAX_SEED_CHARS) ??
    readTrimmed(fallback.name, MAX_SEED_CHARS) ??
    "steward";
  const appearance = coerceDotcraftAppearance(appearanceRaw);
  const appearanceTone = isPlainObject(appearanceRaw)
    ? readTrimmed(appearanceRaw.tone, MAX_COLOR_CHARS)
    : undefined;
  const tone =
    readTrimmed(toneRaw, MAX_COLOR_CHARS) ??
    readTrimmed(colorRaw, MAX_COLOR_CHARS) ??
    appearanceTone ??
    readTrimmed(fallback.tone, MAX_COLOR_CHARS) ??
    readTrimmed(fallback.color, MAX_COLOR_CHARS);
  const color =
    readTrimmed(colorRaw, MAX_COLOR_CHARS) ??
    readTrimmed(toneRaw, MAX_COLOR_CHARS) ??
    tone;
  return {
    kind: "dotcraft",
    seed,
    ...(appearance ? { appearance } : {}),
    ...(tone ? { tone, color: color ?? tone } : {}),
  };
}

export interface SymbolAvatarPatchInput {
  readonly glyph?: string;
  readonly tone?: string;
  readonly color?: string;
}

export interface SymbolAvatarPatchFallback {
  readonly name?: string;
  readonly avatarSymbol?: string | null;
  readonly avatarColor?: string | null;
}

/**
 * Builds a clean `kind: "symbol"` spec when an existing steward avatar is
 * patched from a legacy tone/glyph control. Never spreads `seed`, `appearance`,
 * or `dataUrl` from a `dotcraft` / `upload` avatar.
 */
export function buildSymbolAvatarPatch(
  current: StewardAvatarSpec | null | undefined,
  patch: SymbolAvatarPatchInput,
  fallback: SymbolAvatarPatchFallback = {},
): StewardAvatarSpec {
  const currentIsSymbol =
    current?.kind === "symbol" ||
    current?.kind === "initials" ||
    current?.kind === "preset";
  const currentGlyph = currentIsSymbol
    ? readTrimmed(current?.glyph, MAX_GLYPH_CHARS)
    : undefined;
  const firstLetter = fallback.name?.trim().slice(0, 1).toUpperCase();
  const fallbackGlyph =
    readTrimmed(fallback.avatarSymbol, MAX_GLYPH_CHARS) ??
    (firstLetter || "ST");
  const glyph =
    readTrimmed(patch.glyph, MAX_GLYPH_CHARS) ?? currentGlyph ?? fallbackGlyph;
  const currentTone = currentIsSymbol
    ? readTrimmed(current?.tone, MAX_COLOR_CHARS) ??
      readTrimmed(current?.color, MAX_COLOR_CHARS)
    : undefined;
  const tone =
    readTrimmed(patch.tone, MAX_COLOR_CHARS) ??
    readTrimmed(patch.color, MAX_COLOR_CHARS) ??
    currentTone ??
    readTrimmed(fallback.avatarColor, MAX_COLOR_CHARS) ??
    "blue";
  return { kind: "symbol", glyph, color: tone, tone };
}

function buildFallbackSpec(
  fallback: AvatarNormalizationFallback,
): StewardAvatarSpec {
  const symbol = readTrimmed(fallback.symbol, MAX_GLYPH_CHARS);
  const color =
    readTrimmed(fallback.color, MAX_COLOR_CHARS) ??
    readTrimmed(fallback.tone, MAX_COLOR_CHARS);
  if (symbol) {
    return buildSymbolSpec(symbol, color, color, fallback);
  }
  const seed =
    readTrimmed(fallback.seed, MAX_SEED_CHARS) ??
    readTrimmed(fallback.name, MAX_SEED_CHARS);
  if (seed) {
    return buildDotcraftSpec(seed, undefined, fallback);
  }
  return buildSymbolSpec("ST", color, color, fallback);
}

/**
 * Normalize any persisted/legacy avatar specification into a valid,
 * JSON-serializable `StewardAvatarSpec` (`dotcraft` | `upload` | `symbol`).
 */
export function normalizeStewardAvatarSpec(
  raw: unknown,
  fallback: AvatarNormalizationFallback = {},
): StewardAvatarSpec {
  if (!isPlainObject(raw)) {
    return buildFallbackSpec(fallback);
  }

  const glyph = readTrimmed(raw.glyph, MAX_GLYPH_CHARS);
  const tone = readTrimmed(raw.tone, MAX_COLOR_CHARS);
  const color = readTrimmed(raw.color, MAX_COLOR_CHARS);
  const seed = readTrimmed(raw.seed, MAX_SEED_CHARS);
  const kind = raw.kind;

  if (kind === "upload") {
    const dataUrl = typeof raw.dataUrl === "string" ? raw.dataUrl.trim() : "";
    if (isValidUploadAvatarDataUrl(dataUrl)) {
      return { kind: "upload", dataUrl };
    }
    return buildFallbackSpec({ ...fallback, symbol: glyph ?? fallback.symbol, color: color ?? tone ?? fallback.color });
  }

  if (kind === "dotcraft") {
    return buildDotcraftSpec(seed, raw.appearance, fallback, tone, color);
  }

  if (kind === "symbol" || kind === "initials" || kind === "preset") {
    return buildSymbolSpec(
      glyph ?? readTrimmed(fallback.symbol, MAX_GLYPH_CHARS),
      color ?? tone,
      tone ?? color,
      fallback,
    );
  }

  if (kind !== undefined) {
    return buildFallbackSpec({ ...fallback, symbol: glyph ?? fallback.symbol, color: color ?? tone ?? fallback.color });
  }

  // Legacy specs without an explicit `kind`.
  if (glyph) {
    return buildSymbolSpec(glyph, color ?? tone, tone ?? color, fallback);
  }
  if (typeof raw.dataUrl === "string" && isValidUploadAvatarDataUrl(raw.dataUrl.trim())) {
    return { kind: "upload", dataUrl: raw.dataUrl.trim() };
  }
  if (seed) {
    return buildDotcraftSpec(seed, raw.appearance, fallback, tone, color);
  }
  return buildFallbackSpec(fallback);
}

export function mapStewardStatusToDotcraft(
  status: StewardAvatarStatus | undefined,
  poseOverride?: StewardAvatarPoseOverride,
): { readonly state: DotcraftPose; readonly expression: DotcraftExpression } {
  if (poseOverride === "idle") return { state: "idle", expression: "base" };
  if (poseOverride === "working") return { state: "working", expression: "operator" };
  if (poseOverride === "happy") return { state: "greeting", expression: "happy" };
  switch (status) {
    case "working":
      return { state: "working", expression: "operator" };
    case "needs_you":
      return { state: "waiting", expression: "base" };
    case "paused":
      return { state: "sleep", expression: "sleep" };
    case "error":
      return { state: "blocked", expression: "base" };
    default:
      return { state: "idle", expression: "base" };
  }
}

export function resolveDotcraftMotion(
  sizePx: number,
  prefersReducedMotion: boolean,
): "system" | "off" {
  if (prefersReducedMotion || sizePx <= 36) return "off";
  return "system";
}
