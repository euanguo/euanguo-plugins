import {
  STEWARD_AVATAR_MAX_UPLOAD_BYTES,
  STEWARD_AVATAR_UPLOAD_PREFIXES,
  type StewardAvatarSpec,
} from "./types.ts";

const BASE64_BODY_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const MAX_APPEARANCE_JSON_CHARS = 16 * 1024;
const MAX_SEED_CHARS = 128;
const MAX_GLYPH_CHARS = 8;
const MAX_COLOR_CHARS = 32;

export type AvatarValidationResult =
  | { readonly ok: true; readonly spec: StewardAvatarSpec }
  | { readonly ok: false; readonly message: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readOptionalString(
  value: unknown,
  field: string,
  maxChars: number,
): { readonly ok: true; readonly value: string | undefined } | { readonly ok: false; readonly message: string } {
  if (value === undefined || value === null) return { ok: true, value: undefined };
  if (typeof value !== "string") {
    return { ok: false, message: `Avatar ${field} must be a string.` };
  }
  const trimmed = value.trim();
  if (trimmed.length > maxChars) {
    return { ok: false, message: `Avatar ${field} is too long (max ${maxChars} characters).` };
  }
  return { ok: true, value: trimmed };
}

function decodeBase64ByteLength(payload: string): number | null {
  if (payload.length === 0) return null;
  if (!BASE64_BODY_RE.test(payload)) return null;
  const padding = payload.endsWith("==") ? 2 : payload.endsWith("=") ? 1 : 0;
  if (payload.length % 4 === 1) return null;
  if (padding > 0 && payload.length % 4 !== 0) return null;
  const bytes = Math.floor((payload.length * 3) / 4) - padding;
  return bytes > 0 ? bytes : null;
}

export function isValidAvatarUploadDataUrl(dataUrl: string): boolean {
  const prefix = STEWARD_AVATAR_UPLOAD_PREFIXES.find((candidate) =>
    dataUrl.startsWith(candidate),
  );
  if (!prefix) return false;
  const payload = dataUrl.slice(prefix.length);
  const bytes = decodeBase64ByteLength(payload);
  return bytes !== null && bytes <= STEWARD_AVATAR_MAX_UPLOAD_BYTES;
}

export function validateStewardAvatarSpec(raw: unknown): AvatarValidationResult {
  if (raw === undefined || raw === null) {
    return { ok: true, spec: {} };
  }
  if (!isPlainObject(raw)) {
    return { ok: false, message: "Avatar specification must be a JSON object." };
  }

  const glyph = readOptionalString(raw.glyph, "glyph", MAX_GLYPH_CHARS);
  if (!glyph.ok) return glyph;
  const tone = readOptionalString(raw.tone, "tone", MAX_COLOR_CHARS);
  if (!tone.ok) return tone;
  const seed = readOptionalString(raw.seed, "seed", MAX_SEED_CHARS);
  if (!seed.ok) return seed;
  const color = readOptionalString(raw.color, "color", MAX_COLOR_CHARS);
  if (!color.ok) return color;

  const legacyBase: {
    glyph?: string;
    tone?: string;
    seed?: string;
    color?: string;
  } = {
    ...(glyph.value ? { glyph: glyph.value } : {}),
    ...(tone.value ? { tone: tone.value } : {}),
    ...(seed.value ? { seed: seed.value } : {}),
    ...(color.value ? { color: color.value } : {}),
  };

  const kind = raw.kind;
  if (kind === undefined) {
    return { ok: true, spec: { ...legacyBase } };
  }
  if (kind === "initials" || kind === "preset") {
    return { ok: true, spec: { ...legacyBase, kind } };
  }
  if (kind === "symbol") {
    const symbolGlyph = glyph.value ?? "";
    if (!symbolGlyph) {
      return { ok: false, message: "Symbol avatars require a non-empty glyph." };
    }
    const symbolColor = color.value ?? "";
    return {
      ok: true,
      spec: {
        ...legacyBase,
        kind: "symbol",
        glyph: symbolGlyph,
        color: symbolColor,
      },
    };
  }
  if (kind === "dotcraft") {
    const dotSeed = seed.value ?? "";
    if (!dotSeed) {
      return { ok: false, message: "Dotcraft avatars require a non-empty seed." };
    }
    let appearance: Record<string, unknown> | undefined;
    if (raw.appearance !== undefined && raw.appearance !== null) {
      if (!isPlainObject(raw.appearance)) {
        return { ok: false, message: "Dotcraft appearance must be a JSON object." };
      }
      let encoded: string;
      try {
        encoded = JSON.stringify(raw.appearance);
      } catch {
        return { ok: false, message: "Dotcraft appearance must be JSON serializable." };
      }
      const encodedBytes = new TextEncoder().encode(encoded).length;
      if (encodedBytes > MAX_APPEARANCE_JSON_CHARS) {
        return {
          ok: false,
          message: `Dotcraft appearance is too large (max ${MAX_APPEARANCE_JSON_CHARS} bytes).`,
        };
      }
      appearance = JSON.parse(encoded) as Record<string, unknown>;
    }
    return {
      ok: true,
      spec: {
        ...legacyBase,
        kind: "dotcraft",
        seed: dotSeed,
        ...(appearance ? { appearance } : {}),
      },
    };
  }
  if (kind === "upload") {
    if (typeof raw.dataUrl !== "string") {
      return { ok: false, message: "Upload avatars require a base64 dataUrl." };
    }
    const dataUrl = raw.dataUrl;
    const prefix = STEWARD_AVATAR_UPLOAD_PREFIXES.find((candidate) =>
      dataUrl.startsWith(candidate),
    );
    if (!prefix) {
      return {
        ok: false,
        message:
          "Upload avatars must be PNG, JPEG, or WebP base64 data URLs (SVG is not allowed).",
      };
    }
    const payload = dataUrl.slice(prefix.length);
    const bytes = decodeBase64ByteLength(payload);
    if (bytes === null) {
      return { ok: false, message: "Upload avatar dataUrl is not valid base64." };
    }
    if (bytes > STEWARD_AVATAR_MAX_UPLOAD_BYTES) {
      return {
        ok: false,
        message: `Upload avatar exceeds ${STEWARD_AVATAR_MAX_UPLOAD_BYTES} bytes.`,
      };
    }
    return {
      ok: true,
      spec: {
        ...legacyBase,
        kind: "upload",
        dataUrl,
      },
    };
  }

  return {
    ok: false,
    message: `Unsupported avatar kind "${String(kind)}".`,
  };
}

export function buildLegacyAvatarSpec(
  symbol: string | null | undefined,
  color: string | null | undefined,
): StewardAvatarSpec | null {
  const glyph = symbol?.trim();
  const tone = color?.trim();
  if (!glyph && !tone) return null;
  return {
    kind: "symbol",
    ...(glyph ? { glyph } : {}),
    ...(tone ? { color: tone, tone } : {}),
  };
}

export function deriveAvatarSymbol(avatar: StewardAvatarSpec | null | undefined): string | null {
  const glyph = avatar?.glyph?.trim();
  return glyph ? glyph : null;
}

export function deriveAvatarColor(avatar: StewardAvatarSpec | null | undefined): string | null {
  const color = avatar?.color?.trim() || avatar?.tone?.trim();
  return color ? color : null;
}

export function createDotcraftAvatar(seed: string, tone?: string): StewardAvatarSpec {
  const normalizedSeed = seed.trim() || "steward";
  return {
    kind: "dotcraft",
    seed: normalizedSeed,
    ...(tone ? { appearance: { tone } } : {}),
  };
}

export function applyLegacyAvatarPatch(
  current: StewardAvatarSpec,
  patch: {
    readonly avatarSymbol?: string | null;
    readonly avatarColor?: string | null;
  },
): AvatarValidationResult {
  const next: {
    kind?: StewardAvatarSpec["kind"];
    glyph?: string;
    tone?: string;
    seed?: string;
    color?: string;
    dataUrl?: string;
    appearance?: Record<string, unknown>;
  } = { ...current };
  if (patch.avatarSymbol !== undefined) {
    const glyph = patch.avatarSymbol?.trim() ?? "";
    if (!glyph) {
      delete next.glyph;
      if (next.kind === "symbol") delete next.kind;
    } else {
      next.kind = "symbol";
      next.glyph = glyph;
    }
  }
  if (patch.avatarColor !== undefined) {
    const color = patch.avatarColor?.trim() ?? "";
    if (!color) {
      delete next.color;
      delete next.tone;
    } else {
      next.color = color;
      next.tone = color;
    }
  }
  if (next.kind === "symbol" && !next.glyph) {
    delete next.kind;
  }
  return validateStewardAvatarSpec(next);
}
