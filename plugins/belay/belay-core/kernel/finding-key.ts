import type { ReviewFindingRecord, ReviewSubmittedFinding } from "../domain/index.ts";

/**
 * Pure canonical finding identity and key derivation helpers.
 *
 * Appends a deterministic hash over the full normalized `(defectClass, file, symbol|line-bucket)`
 * identity so truncated path/symbol prefixes never collide across distinct findings.
 */

const LINE_BUCKET_SIZE = 5;

export function normalizeSlug(raw: string, maxLen = 64): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
  return cleaned.slice(0, maxLen);
}

function normalizeFilePath(raw: string | undefined): string {
  if (raw === undefined) return "";
  let normalized = raw.replaceAll("\\", "/").trim().toLowerCase();
  while (normalized.startsWith("./")) {
    normalized = normalized.slice(2);
  }
  return normalized;
}

export function normalizeFindingKey(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._:/-]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
  return (cleaned.length > 0 ? cleaned : "finding").slice(0, 128);
}

function lineBucket(line: number | undefined | null): number | null {
  if (line === undefined || line === null || !Number.isFinite(line) || line <= 0) {
    return null;
  }
  return Math.floor((line - 1) / LINE_BUCKET_SIZE);
}

function shortIdentityHash(raw: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (code + i), 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(4, "0").slice(0, 4)}`;
}

/**
 * Derives a canonical cross-seat deduplication key from `(defectClass, file, symbol|line-bucket)`
 * with a deterministic hash suffix over the full normalized identity to prevent truncation collisions.
 */
export function deriveCanonicalFindingKey(input: {
  readonly defectClass: string;
  readonly file?: string | undefined | null;
  readonly line?: number | undefined | null;
  readonly symbol?: string | undefined | null;
}): string {
  const cls = normalizeSlug(input.defectClass, 24) || "general";
  const file = normalizeFilePath(input.file ?? undefined);
  const filePart = file.length > 0 ? normalizeSlug(file.replaceAll("/", "_"), 48) : "global";
  const sym = input.symbol?.trim().toLowerCase();
  if (sym !== undefined && sym.length > 0) {
    const symPart = normalizeSlug(sym, 28) || "sym";
    const digest = shortIdentityHash(
      `${input.defectClass.trim().toLowerCase()}\0${file}\0s:${sym}`,
    );
    return normalizeFindingKey(`${cls}:${filePart}:s_${symPart}_${digest}`);
  }
  const bucket = lineBucket(input.line);
  if (bucket !== null) {
    const digest = shortIdentityHash(
      `${input.defectClass.trim().toLowerCase()}\0${file}\0b:${bucket}`,
    );
    return normalizeFindingKey(`${cls}:${filePart}:b${bucket}_${digest}`);
  }
  const digest = shortIdentityHash(`${input.defectClass.trim().toLowerCase()}\0${file}\0all`);
  return normalizeFindingKey(`${cls}:${filePart}:all_${digest}`);
}

/**
 * Strict identity comparison over normalized `(defectClass, file, symbol|line-bucket)`.
 * Never short-circuits on an attacker-supplied explicit `findingKey`.
 */
export function matchesStrictFindingIdentity(
  existing: ReviewFindingRecord,
  incoming: ReviewSubmittedFinding,
): boolean {
  const existingClass = normalizeSlug(existing.defectClass, 32) || "general";
  const incomingClass = normalizeSlug(incoming.defectClass, 32) || "general";
  if (existingClass !== incomingClass) return false;

  const existingFile = normalizeFilePath(existing.file ?? undefined);
  const incomingFile = normalizeFilePath(incoming.file);
  if (existingFile !== incomingFile) return false;

  const existingSym = existing.symbol?.trim().toLowerCase() ?? "";
  const incomingSym = incoming.symbol?.trim().toLowerCase() ?? "";
  if (existingSym.length > 0 && incomingSym.length > 0) {
    return existingSym === incomingSym;
  }

  const existingBucket = lineBucket(existing.line);
  const incomingBucket = lineBucket(incoming.line);
  if (existingBucket !== null && incomingBucket !== null) {
    return existingBucket === incomingBucket;
  }

  return deriveCanonicalFindingKey(existing) === deriveCanonicalFindingKey(incoming);
}

export function matchesNormalizedIdentity(
  existing: ReviewFindingRecord,
  incoming: ReviewSubmittedFinding,
): boolean {
  if (incoming.findingKey !== undefined) {
    if (normalizeFindingKey(incoming.findingKey) === existing.findingKey) {
      return true;
    }
  }
  return matchesStrictFindingIdentity(existing, incoming);
}
