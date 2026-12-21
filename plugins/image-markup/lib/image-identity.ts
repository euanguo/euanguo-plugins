import { SIGNATURE_QUERY_PARAMS } from "./constants.ts";
import type {
  ImageAnnotationAsset,
  ImageFingerprintInput,
  ImageMarkupSettings,
  ImageMatchResult,
  NormalizedAnnotationItem,
} from "./types.ts";

const D_HASH_PATTERN = /^[a-f0-9]{16}$/u;
const D_HASH_ALPHABET = "0123456789abcdef";

export interface DerivedAssetKey {
  assetKey: string;
  isWeakBinding: boolean;
}

export interface ImageMatchInput extends ImageFingerprintInput {
  projectId?: string | null;
  threadId?: string | null;
}

export interface ImageMatchEnvelope {
  projectId?: string | null;
  threadId?: string | null;
  fingerprint: ImageFingerprintInput;
}

export type ClassifyImageMatchInput = ImageMatchInput | ImageMatchEnvelope;
export type ImageMatchSettings = Pick<
  ImageMarkupSettings,
  "crossThreadPolicy" | "dHashThreshold"
>;

interface NormalizedMatchInput {
  projectId: string | null;
  threadId: string | null;
  fingerprint: ImageFingerprintInput;
}

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function normalizeHash(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : null;
}

function aspectRatioFromDimensions(
  width: number | null | undefined,
  height: number | null | undefined,
): number | null {
  if (
    typeof width !== "number" ||
    typeof height !== "number" ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return null;
  }
  return width / height;
}

function candidateAspectRatio(candidate: ImageAnnotationAsset): number | null {
  if (
    typeof candidate.aspectRatio === "number" &&
    Number.isFinite(candidate.aspectRatio) &&
    candidate.aspectRatio > 0
  ) {
    return candidate.aspectRatio;
  }
  return aspectRatioFromDimensions(candidate.width, candidate.height);
}

/**
 * Deterministic 64-bit FNV-1a over UTF-8 bytes. This stays synchronous so weak
 * URL keys can be derived from both browser and server code.
 */
function fnv1a64Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, "0");
}

function frameTimestampOf(
  value: number | null | undefined,
): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return null;
  }
  return value;
}

function isMatchEnvelope(
  input: ClassifyImageMatchInput,
): input is ImageMatchEnvelope {
  return (
    "fingerprint" in input &&
    typeof input.fingerprint === "object" &&
    input.fingerprint !== null
  );
}

function resolveMatchInput(input: ClassifyImageMatchInput): NormalizedMatchInput {
  if (isMatchEnvelope(input)) {
    return {
      projectId: input.projectId ?? null,
      threadId: input.threadId ?? null,
      fingerprint: input.fingerprint,
    };
  }
  return {
    projectId: input.projectId ?? null,
    threadId: input.threadId ?? null,
    fingerprint: input,
  };
}

function isThreadScopedAsset(asset: ImageAnnotationAsset): boolean {
  return typeof asset.scopeKey === "string" && asset.scopeKey.startsWith("thr:");
}

function isProjectScopedAsset(asset: ImageAnnotationAsset): boolean {
  return typeof asset.scopeKey === "string" && asset.scopeKey.startsWith("proj::");
}

function isSameFrameScope(
  inputFrame: number | null,
  candidateFrame: number | null,
): boolean {
  if (inputFrame === null && candidateFrame === null) return true;
  return inputFrame === candidateFrame;
}

function isAssetCrossThread(
  asset: ImageAnnotationAsset,
  threadId: string | null,
): boolean {
  if (isThreadScopedAsset(asset)) {
    if (!threadId) return true;
    return !asset.scopeKey.startsWith(`thr:${threadId}::`);
  }
  return asset.threadId !== threadId;
}

function candidateScopeRank(
  candidate: ImageAnnotationAsset,
  threadId: string | null,
): number {
  const sameThread = candidate.threadId === threadId;
  if (isThreadScopedAsset(candidate)) {
    return threadId && candidate.scopeKey.startsWith(`thr:${threadId}::`)
      ? 0
      : 2;
  }
  if (isProjectScopedAsset(candidate)) {
    return 1;
  }
  return sameThread ? 0 : 2;
}

function compareByPreference(
  left: ImageAnnotationAsset,
  right: ImageAnnotationAsset,
  threadId: string | null,
): number {
  const leftRank = candidateScopeRank(left, threadId);
  const rightRank = candidateScopeRank(right, threadId);
  if (leftRank !== rightRank) {
    return leftRank - rightRank;
  }
  if (right.updatedAt !== left.updatedAt) {
    return right.updatedAt - left.updatedAt;
  }
  return (left.scopeKey || left.assetKey).localeCompare(
    right.scopeKey || right.assetKey,
  );
}

function sortByPreference(
  candidates: ImageAnnotationAsset[],
  threadId: string | null,
): ImageAnnotationAsset[] {
  return [...candidates].sort((left, right) =>
    compareByPreference(left, right, threadId),
  );
}

const SVG_INLINE_TEXT_TAGS = new Set([
  "text",
  "tspan",
  "textpath",
  "tref",
  "altglyph",
  "a",
]);
const SVG_RAW_TEXT_TAGS = new Set(["style", "script"]);

interface SvgToken {
  kind: "cdata" | "pi" | "open" | "close" | "self" | "text";
  value: string;
  tagName?: string;
  xmlSpace?: "preserve" | "default";
}

function findTagEnd(source: string, startIndex: number): number {
  let quote: '"' | "'" | null = null;
  for (let index = startIndex; index < source.length; index += 1) {
    const ch = source[index]!;
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === ">") return index;
  }
  return -1;
}

function normalizeSvgTag(
  rawTag: string,
): {
  kind: "open" | "close" | "self";
  tagName: string;
  normalized: string;
  xmlSpace?: "preserve" | "default";
} {
  const isClose = rawTag.startsWith("</");
  if (isClose) {
    const inner = rawTag.slice(2, -1).trim();
    const tagName = inner.split(/\s+/u)[0]?.toLowerCase() ?? "";
    return {
      kind: "close",
      tagName,
      normalized: `</${inner.replace(/\s+/gu, " ")}>`,
    };
  }

  const isSelf = rawTag.endsWith("/>");
  const inner = rawTag.slice(1, isSelf ? -2 : -1).trim();
  let normalized = "";
  let quote: '"' | "'" | null = null;
  let pendingSpace = false;
  for (let index = 0; index < inner.length; index += 1) {
    const ch = inner[index]!;
    if (quote) {
      normalized += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      if (pendingSpace && normalized.length > 0 && !normalized.endsWith("=")) {
        normalized += " ";
      }
      pendingSpace = false;
      quote = ch;
      normalized += ch;
      continue;
    }
    if (/\s/u.test(ch)) {
      pendingSpace = true;
      continue;
    }
    if (ch === "=") {
      pendingSpace = false;
      normalized += "=";
      continue;
    }
    if (pendingSpace && normalized.length > 0 && !normalized.endsWith("=")) {
      normalized += " ";
    }
    pendingSpace = false;
    normalized += ch;
  }

  const tagNameMatch = /^([^\s/>]+)/u.exec(normalized);
  const tagName = tagNameMatch?.[1]?.toLowerCase() ?? "";
  const xmlSpaceMatch = /\bxml:space\s*=\s*(?:"(preserve|default)"|'(preserve|default)')/iu.exec(
    normalized,
  );
  const xmlSpaceRaw = (xmlSpaceMatch?.[1] ?? xmlSpaceMatch?.[2])?.toLowerCase();
  const xmlSpace =
    xmlSpaceRaw === "preserve" || xmlSpaceRaw === "default"
      ? xmlSpaceRaw
      : undefined;

  return {
    kind: isSelf ? "self" : "open",
    tagName,
    normalized: isSelf ? `<${normalized}/>` : `<${normalized}>`,
    xmlSpace,
  };
}

function tokenizeSvg(source: string): SvgToken[] {
  const tokens: SvgToken[] = [];
  let index = 0;
  while (index < source.length) {
    const lt = source.indexOf("<", index);
    if (lt < 0) {
      tokens.push({ kind: "text", value: source.slice(index) });
      break;
    }
    if (lt > index) {
      tokens.push({ kind: "text", value: source.slice(index, lt) });
    }
    if (source.startsWith("<![CDATA[", lt)) {
      const end = source.indexOf("]]>", lt + 9);
      if (end < 0) {
        tokens.push({ kind: "cdata", value: source.slice(lt) });
        break;
      }
      tokens.push({ kind: "cdata", value: source.slice(lt, end + 3) });
      index = end + 3;
      continue;
    }
    if (source.startsWith("<!--", lt)) {
      const end = source.indexOf("-->", lt + 4);
      if (end < 0) break;
      index = end + 3;
      continue;
    }
    if (source.startsWith("<?", lt)) {
      const end = source.indexOf("?>", lt + 2);
      if (end < 0) {
        tokens.push({ kind: "pi", value: source.slice(lt) });
        break;
      }
      tokens.push({ kind: "pi", value: source.slice(lt, end + 2) });
      index = end + 2;
      continue;
    }
    if (source.startsWith("<!", lt)) {
      const end = findTagEnd(source, lt + 2);
      if (end < 0) {
        tokens.push({ kind: "pi", value: source.slice(lt) });
        break;
      }
      tokens.push({ kind: "pi", value: source.slice(lt, end + 1) });
      index = end + 1;
      continue;
    }
    const end = findTagEnd(source, lt + 1);
    if (end < 0) {
      tokens.push({ kind: "text", value: source.slice(lt) });
      break;
    }
    const parsedTag = normalizeSvgTag(source.slice(lt, end + 1));
    tokens.push({
      kind: parsedTag.kind,
      value: parsedTag.normalized,
      tagName: parsedTag.tagName,
      xmlSpace: parsedTag.xmlSpace,
    });
    index = end + 1;
  }
  return tokens;
}

export function normalizeSvgText(svg: string): string {
  const withoutBom = svg.replace(/^\uFEFF/u, "").replace(/\r\n?/gu, "\n");
  // Strip only a real leading XML declaration (<?xml ...?>), keeping PIs such as <?xml-stylesheet ...?>.
  const withoutXmlDecl = withoutBom.replace(/^\s*<\?xml\s[\s\S]*?\?>/iu, "");
  const tokens = tokenizeSvg(withoutXmlDecl);

  const stack: Array<{ tagName: string; preserveSpace: boolean }> = [];
  const out: string[] = [];

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    if (token.kind === "cdata" || token.kind === "pi") {
      out.push(token.value);
      continue;
    }

    if (token.kind === "open") {
      const parentPreserve =
        stack.length > 0 ? stack[stack.length - 1]!.preserveSpace : false;
      const tagName = token.tagName ?? "";
      const preserveSpace =
        token.xmlSpace === "preserve"
          ? true
          : token.xmlSpace === "default"
            ? false
            : parentPreserve;
      stack.push({ tagName, preserveSpace });
      out.push(token.value);
      continue;
    }

    if (token.kind === "self") {
      out.push(token.value);
      continue;
    }

    if (token.kind === "close") {
      const tagName = token.tagName ?? "";
      for (let depth = stack.length - 1; depth >= 0; depth -= 1) {
        if (stack[depth]!.tagName === tagName) {
          stack.length = depth;
          break;
        }
      }
      out.push(token.value);
      continue;
    }

    const current = stack.length > 0 ? stack[stack.length - 1]! : null;
    const preserveSpace =
      Boolean(current?.preserveSpace) ||
      Boolean(current && SVG_RAW_TEXT_TAGS.has(current.tagName));
    if (preserveSpace) {
      out.push(token.value);
      continue;
    }

    const isWhitespaceOnly = /^\s+$/u.test(token.value);
    if (!isWhitespaceOnly) {
      const inInlineText = stack.some((frame) =>
        SVG_INLINE_TEXT_TAGS.has(frame.tagName),
      );
      if (inInlineText) {
        out.push(token.value.replace(/\s+/gu, " "));
      } else {
        out.push(token.value.replace(/\s+/gu, " ").trim());
      }
      continue;
    }

    // Preserve a single separating space between adjacent inline text nodes/tags (e.g. <tspan>A</tspan> <tspan>B</tspan>).
    const prev = index > 0 ? tokens[index - 1] : undefined;
    const next = index + 1 < tokens.length ? tokens[index + 1] : undefined;
    const prevIsInlineBoundary =
      prev !== undefined &&
      ((prev.kind === "close" || prev.kind === "self") &&
        Boolean(prev.tagName && SVG_INLINE_TEXT_TAGS.has(prev.tagName)));
    const nextIsInlineBoundary =
      next !== undefined &&
      ((next.kind === "open" || next.kind === "self") &&
        Boolean(next.tagName && SVG_INLINE_TEXT_TAGS.has(next.tagName)));
    if (prevIsInlineBoundary && nextIsInlineBoundary) {
      out.push(" ");
    }
  }

  return out.join("").trim();
}

export async function computeSha256HexFromBytes(
  bytes: Uint8Array,
): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error("Web Crypto SHA-256 is unavailable in this environment");
  }
  const data = new Uint8Array(bytes.byteLength);
  data.set(bytes);
  const digest = new Uint8Array(
    await subtle.digest("SHA-256", data),
  );
  let hex = "";
  for (const byte of digest) {
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex;
}

function sampleLuminance(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  sampleX: number,
  sampleY: number,
): number {
  const px = (x: number, y: number): number => {
    const index = (y * width + x) * 4;
    const alpha = (rgba[index + 3] ?? 255) / 255;
    // Composite onto a fixed white background (255) before computing luminance.
    const r = rgba[index]! * alpha + 255 * (1 - alpha);
    const g = rgba[index + 1]! * alpha + 255 * (1 - alpha);
    const b = rgba[index + 2]! * alpha + 255 * (1 - alpha);
    return 0.299 * r + 0.587 * g + 0.114 * b;
  };

  const x = Math.min(width - 1, Math.max(0, sampleX));
  const y = Math.min(height - 1, Math.max(0, sampleY));
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(width - 1, x0 + 1);
  const y1 = Math.min(height - 1, y0 + 1);
  const fx = x - x0;
  const fy = y - y0;

  const top = px(x0, y0) * (1 - fx) + px(x1, y0) * fx;
  const bottom = px(x0, y1) * (1 - fx) + px(x1, y1) * fx;
  return top * (1 - fy) + bottom * fy;
}

export function computeDHashFromRgba(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
): string | null {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return null;
  }
  const requiredBytes = width * height * 4;
  if (
    !Number.isSafeInteger(requiredBytes) ||
    rgba.length < requiredBytes
  ) {
    return null;
  }

  let bits = "";
  for (let row = 0; row < 8; row += 1) {
    const sourceY =
      height === 1 ? 0 : ((row + 0.5) * height) / 8 - 0.5;
    const samples: number[] = [];
    for (let column = 0; column < 9; column += 1) {
      const sourceX =
        width === 1 ? 0 : ((column + 0.5) * width) / 9 - 0.5;
      samples.push(
        sampleLuminance(rgba, width, height, sourceX, sourceY),
      );
    }
    for (let column = 0; column < 8; column += 1) {
      bits += samples[column]! > samples[column + 1]! ? "1" : "0";
    }
  }

  let hex = "";
  for (let offset = 0; offset < 64; offset += 4) {
    const nibble = Number.parseInt(bits.slice(offset, offset + 4), 2);
    hex += D_HASH_ALPHABET[nibble];
  }
  return hex;
}

export function dHashHammingDistance(a: string, b: string): number {
  const left = a.trim().toLowerCase();
  const right = b.trim().toLowerCase();
  if (!D_HASH_PATTERN.test(left) || !D_HASH_PATTERN.test(right)) {
    throw new RangeError("dHash values must be 16-character hexadecimal strings");
  }

  let distance = 0;
  for (let index = 0; index < 16; index += 1) {
    const diff =
      Number.parseInt(left[index]!, 16) ^
      Number.parseInt(right[index]!, 16);
    let value = diff;
    while (value > 0) {
      distance += value & 1;
      value >>= 1;
    }
  }
  return distance;
}

export function normalizeCanonicalPath(
  raw: string | null | undefined,
): string | null {
  if (typeof raw !== "string") return null;
  let value = raw.trim();
  if (!value) return null;

  const queryOrHashIndex = value.search(/[?#]/u);
  if (queryOrHashIndex >= 0) {
    value = value.slice(0, queryOrHashIndex);
  }
  value = value.replace(/\\/gu, "/");
  const isAbsolute = value.startsWith("/");

  const segments: string[] = [];
  for (const segment of value.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (segments.length > 0) segments.pop();
      continue;
    }
    segments.push(segment);
  }

  if (segments.length === 0) return isAbsolute ? "/" : null;
  return `${isAbsolute ? "/" : ""}${segments.join("/")}`;
}

export function stripSignatureParams(
  rawUrl: string | null | undefined,
): string | null {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return null;
  }

  url.username = "";
  url.password = "";
  const retained: Array<[string, string]> = [];
  for (const [key, value] of url.searchParams.entries()) {
    if (!SIGNATURE_QUERY_PARAMS.has(key.toLowerCase())) {
      retained.push([key, value]);
    }
  }
  retained.sort(([leftKey, leftValue], [rightKey, rightValue]) => {
    if (leftKey !== rightKey) return leftKey < rightKey ? -1 : 1;
    if (leftValue !== rightValue) return leftValue < rightValue ? -1 : 1;
    return 0;
  });

  url.search = "";
  for (const [key, value] of retained) {
    url.searchParams.append(key, value);
  }
  return url.href;
}

export function normalizeWeakUrlKey(
  raw: string | null | undefined,
): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const stripped = stripSignatureParams(trimmed) ?? trimmed;
  return stripped.length > 2048 ? stripped.slice(0, 2048) : stripped;
}

export function deriveScopeKey(input: {
  assetKey: string;
  threadId: string | null;
  scope: "project" | "thread";
}): string {
  const trimmedThreadId =
    typeof input.threadId === "string" ? input.threadId.trim() : "";
  return input.scope === "thread" && trimmedThreadId.length > 0
    ? `thr:${trimmedThreadId}::${input.assetKey}`
    : `proj::${input.assetKey}`;
}

export function deriveAssetKey(
  fingerprint: ImageFingerprintInput,
): DerivedAssetKey {
  const contentHash = normalizeHash(fingerprint.contentHash);
  if (contentHash) {
    const bareHash = contentHash.startsWith("sha256:")
      ? contentHash.slice("sha256:".length)
      : contentHash;
    const frameTimestampMs = frameTimestampOf(fingerprint.frameTimestampMs);
    const suffix =
      frameTimestampMs === null ? "" : `@${String(frameTimestampMs)}`;
    let assetKey = `sha256:${bareHash}${suffix}`;
    if (assetKey.length > 256) {
      assetKey = `sha256:${fnv1a64Hex(bareHash)}${suffix}`;
    }
    return {
      assetKey: assetKey.slice(0, 256),
      isWeakBinding: false,
    };
  }

  const weakUrlKey = normalizeWeakUrlKey(fingerprint.weakUrlKey);
  if (weakUrlKey) {
    const frameTimestampMs = frameTimestampOf(fingerprint.frameTimestampMs);
    const suffix =
      frameTimestampMs === null ? "" : `@frame:${String(frameTimestampMs)}`;
    return {
      assetKey: `url:${fnv1a64Hex(weakUrlKey)}${suffix}`.slice(0, 256),
      isWeakBinding: true,
    };
  }

  throw new Error(
    "Cannot derive assetKey: both contentHash and weakUrlKey are empty",
  );
}

export function isAspectRatioCompatible(
  a: number | null,
  b: number | null,
  tolerance = 0.08,
): boolean {
  if (
    typeof a !== "number" ||
    typeof b !== "number" ||
    !Number.isFinite(a) ||
    !Number.isFinite(b) ||
    a <= 0 ||
    b <= 0 ||
    !Number.isFinite(tolerance) ||
    tolerance < 0
  ) {
    return false;
  }
  return Math.abs(a - b) / Math.max(a, b) <= tolerance;
}

export function classifyImageMatch(
  input: ClassifyImageMatchInput,
  candidates: readonly ImageAnnotationAsset[],
  settings: ImageMatchSettings,
): ImageMatchResult {
  const resolved = resolveMatchInput(input);
  const fingerprint = resolved.fingerprint;
  const projectId = resolved.projectId;
  const threadId = resolved.threadId;
  const crossThreadPolicy = settings.crossThreadPolicy;
  const inputHash = normalizeHash(fingerprint.contentHash);
  const inputFrame = frameTimestampOf(fingerprint.frameTimestampMs);
  const inputPath = normalizeCanonicalPath(fingerprint.canonicalPath);
  const inputWeakKey = normalizeWeakUrlKey(fingerprint.weakUrlKey);
  const inputDHash = normalizeHash(fingerprint.dHash);
  const inputAspect = aspectRatioFromDimensions(
    fingerprint.width,
    fingerprint.height,
  );

  const eligible = candidates.filter((candidate) => {
    if (projectId && candidate.projectId !== projectId) return false;
    if (crossThreadPolicy === "isolate-thread") {
      if (isThreadScopedAsset(candidate)) {
        if (!threadId || !candidate.scopeKey.startsWith(`thr:${threadId}::`)) {
          return false;
        }
      } else if (candidate.threadId !== threadId) {
        return false;
      }
    }
    return true;
  });

  if (inputHash) {
    const exact = eligible.filter((candidate) => {
      const candidateHash = normalizeHash(candidate.contentHash);
      const candidateFrame = frameTimestampOf(candidate.frameTimestampMs);
      return (
        candidateHash === inputHash &&
        isSameFrameScope(inputFrame, candidateFrame)
      );
    });
    if (exact.length > 0) {
      const chosen = sortByPreference(exact, threadId)[0]!;
      const isCrossThread = isAssetCrossThread(chosen, threadId);
      return {
        kind: "exact",
        asset: chosen,
        hammingDistance: null,
        isCrossThread,
        reason: isCrossThread
          ? "内容哈希完全一致（来自其他线程），按跨线程策略处理"
          : "内容哈希完全一致，直接复用原标注",
      };
    }
  }

  const threshold = Number.isFinite(settings.dHashThreshold)
    ? Math.max(0, Math.trunc(settings.dHashThreshold))
    : 0;
  if (
    threshold > 0 &&
    inputDHash &&
    D_HASH_PATTERN.test(inputDHash)
  ) {
    let best:
      | {
          candidate: ImageAnnotationAsset;
          distance: number;
        }
      | null = null;

    for (const candidate of eligible) {
      const candidateFrame = frameTimestampOf(candidate.frameTimestampMs);
      if (!isSameFrameScope(inputFrame, candidateFrame)) continue;

      const candidateHash = normalizeHash(candidate.contentHash);
      if (inputHash && candidateHash === inputHash) {
        continue;
      }

      const candidateDHash = normalizeHash(candidate.dHash);
      if (!candidateDHash || !D_HASH_PATTERN.test(candidateDHash)) {
        continue;
      }
      if (
        !isAspectRatioCompatible(
          inputAspect,
          candidateAspectRatio(candidate),
        )
      ) {
        continue;
      }

      const distance = dHashHammingDistance(inputDHash, candidateDHash);
      if (distance > threshold) continue;
      if (
        best === null ||
        distance < best.distance ||
        (distance === best.distance &&
          compareByPreference(candidate, best.candidate, threadId) < 0)
      ) {
        best = { candidate, distance };
      }
    }

    if (best) {
      const isCrossThread = isAssetCrossThread(best.candidate, threadId);
      return {
        kind: "similar",
        asset: best.candidate,
        hammingDistance: best.distance,
        isCrossThread,
        reason: `感知哈希相似（汉明距离 ${best.distance}/64，宽高比兼容），可迁移旧标注`,
      };
    }
  }

  if (inputPath && inputHash) {
    const overwritten = eligible.filter((candidate) => {
      if (!isSameFrameScope(inputFrame, frameTimestampOf(candidate.frameTimestampMs))) {
        return false;
      }
      if (normalizeCanonicalPath(candidate.canonicalPath) !== inputPath) {
        return false;
      }
      const candidateHash = normalizeHash(candidate.contentHash);
      return Boolean(candidateHash && candidateHash !== inputHash);
    });
    if (overwritten.length > 0) {
      const chosen = sortByPreference(overwritten, threadId)[0]!;
      return {
        kind: "path_overwritten",
        asset: chosen,
        hammingDistance: null,
        isCrossThread: isAssetCrossThread(chosen, threadId),
        reason: "同一路径上的图片内容已变化，未自动套用旧标注",
      };
    }
  }

  if (!inputHash && inputWeakKey) {
    const weakMatches = eligible.filter(
      (candidate) =>
        isSameFrameScope(inputFrame, frameTimestampOf(candidate.frameTimestampMs)) &&
        normalizeWeakUrlKey(candidate.weakUrlKey) === inputWeakKey,
    );
    if (weakMatches.length > 0) {
      const chosen = sortByPreference(weakMatches, threadId)[0]!;
      return {
        kind: "weak_url",
        asset: chosen,
        hammingDistance: null,
        isCrossThread: isAssetCrossThread(chosen, threadId),
        reason:
          "缺少内容哈希，按去除签名参数后的 URL 弱匹配到旧标注",
      };
    }
  }

  return {
    kind: "none",
    asset: null,
    hammingDistance: null,
    isCrossThread: false,
    reason: "未找到匹配的图片标注资产",
  };
}

export function migrateNormalizedItems(
  items: readonly NormalizedAnnotationItem[],
  sourceAspect: number | null,
  targetAspect: number | null,
): NormalizedAnnotationItem[] {
  let scaleX = 1;
  let scaleY = 1;
  if (
    typeof sourceAspect === "number" &&
    typeof targetAspect === "number" &&
    Number.isFinite(sourceAspect) &&
    Number.isFinite(targetAspect) &&
    sourceAspect > 0 &&
    targetAspect > 0
  ) {
    // Contain-style recentering keeps marks inside the target when letterboxing
    // changes the canvas aspect ratio; identical aspects leave coordinates intact.
    if (targetAspect > sourceAspect) {
      scaleX = sourceAspect / targetAspect;
    } else if (targetAspect < sourceAspect) {
      scaleY = targetAspect / sourceAspect;
    }
  }

  return items.map((item) => {
    const rawX =
      scaleX === 1 ? item.x : 0.5 + (item.x - 0.5) * scaleX;
    const rawY =
      scaleY === 1 ? item.y : 0.5 + (item.y - 0.5) * scaleY;
    const rawW = (Number.isFinite(item.w) ? item.w : 0) * scaleX;
    const rawH = (Number.isFinite(item.h) ? item.h : 0) * scaleY;
    return {
      ...item,
      x: clampUnit(rawX),
      y: clampUnit(rawY),
      w: clampUnit(rawW),
      h: clampUnit(rawH),
    };
  });
}
