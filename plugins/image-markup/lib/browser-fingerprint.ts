import {
  computeDHashFromRgba,
  computeSha256HexFromBytes,
  normalizeCanonicalPath,
  normalizeSvgText,
  stripSignatureParams,
} from "./image-identity.ts";
import { SIGNATURE_QUERY_PARAMS } from "./constants.ts";
import type {
  ImageFingerprintInput,
  ImageOriginRef,
  ProxyImageResult,
} from "./types.ts";

const MAX_CANONICAL_PATH_LENGTH = 2048;
const MAX_FILE_NAME_LENGTH = 512;
const MAX_MIME_LENGTH = 128;
const MAX_DIMENSION = 32768;
const PATH_QUERY_PARAM_NAMES = [
  "path",
  "file",
  "filename",
  "name",
] as const;

const SOURCE_KINDS: readonly ImageOriginRef["sourceKind"][] = [
  "markdown",
  "attachment",
  "file-preview",
  "git-diff",
  "tool-output",
  "gallery",
  "unknown",
];

const DATA_CANONICAL_PATH_ATTRS = [
  "data-canonical-path",
  "data-path",
  "data-file-path",
  "data-original-path",
  "data-source-path",
  "data-workspace-path",
] as const;

const DATA_FILE_NAME_ATTRS = [
  "data-file-name",
  "data-filename",
  "data-name",
  "data-image-name",
] as const;

const DATA_MIME_ATTRS = [
  "data-mime-type",
  "data-mime",
  "data-content-type",
] as const;

const DATA_SOURCE_KIND_ATTRS = [
  "data-source-kind",
  "data-image-source-kind",
  "data-markup-source",
] as const;

export type ImageProxyFetcher = (url: string) => Promise<ProxyImageResult>;

export interface ImageElementContext {
  src: string;
  currentSrc: string;
  fileName: string | null;
  canonicalPath: string | null;
  sourceKind: ImageOriginRef["sourceKind"];
  width: number | null;
  height: number | null;
  mimeType: string | null;
  frameTimestampMs: number | null;
}

export interface FingerprintImageArgs {
  img: HTMLImageElement;
  proxyImage?: ImageProxyFetcher | null;
}

export interface ImageFingerprintResult extends ImageFingerprintInput {
  /** The same fields as the top-level fingerprint, grouped for RPC inputs. */
  fingerprint: ImageFingerprintInput;
  context: ImageElementContext;
  /** A blob/data URL when bytes were fetched or proxied, otherwise the original URL. */
  editorSrc: string | Blob;
  editorCrossOrigin: "anonymous" | null;
  /** Original bytes safe for layered export when available. */
  safeBlob: Blob | null;
  usedProxy: boolean;
  /** True for multi-frame GIF bytes, even when a frame timestamp is present. */
  isAnimatedGif: boolean;
  /** True when an animated GIF has no frame timestamp and dHash was suppressed. */
  frameTimestampDegraded: boolean;
  frameDegradedReason: string | null;
}

function clampDimension(value: number | null | undefined): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return null;
  }
  return Math.min(MAX_DIMENSION, Math.max(1, Math.round(value)));
}

function trimToLength(
  value: string | null | undefined,
  limit: number,
): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.length > limit ? trimmed.slice(0, limit) : trimmed;
}

function readDataAttr(
  element: Element,
  names: readonly string[],
): string | null {
  for (const name of names) {
    const value = element.getAttribute(name)?.trim();
    if (value) return value;
  }
  return null;
}

function safeDecodeUriComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function currentDocumentBaseUrl(): string {
  if (
    typeof window !== "undefined" &&
    typeof window.location?.href === "string" &&
    window.location.href
  ) {
    return window.location.href;
  }
  return "http://example.invalid/";
}

function normalizeImageMimeType(
  value: string | null | undefined,
): string | null {
  if (typeof value !== "string") return null;
  const mime = value.split(";")[0]?.trim().toLowerCase() ?? "";
  if (!mime || mime.length > MAX_MIME_LENGTH) return null;
  if (!mime.startsWith("image/")) return null;
  if (mime === "image/jpg" || mime === "image/pjpeg") return "image/jpeg";
  if (mime === "image/x-png") return "image/png";
  if (!/^image\/[a-z0-9][a-z0-9.+-]*$/u.test(mime)) return null;
  return mime;
}

function mimeTypeFromExtension(fileName: string | null): string | null {
  if (!fileName) return null;
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".svg")) return "image/svg+xml";
  if (lower.endsWith(".avif")) return "image/avif";
  if (lower.endsWith(".bmp")) return "image/bmp";
  if (lower.endsWith(".ico")) return "image/x-icon";
  return null;
}

function mimeTypeFromDataUrl(src: string): string | null {
  if (!src.startsWith("data:")) return null;
  const comma = src.indexOf(",");
  if (comma < 0) return null;
  const meta = src.slice(5, comma);
  const mime = meta.split(";")[0]?.trim();
  return normalizeImageMimeType(mime);
}

function detectSvgMimeType(bytes: Uint8Array): string | null {
  if (bytes.byteLength === 0) return null;
  const sample = bytes.subarray(0, Math.min(bytes.byteLength, 4096));
  if (sample.includes(0)) return null;
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  } catch {
    return null;
  }
  text = text.replace(/^\uFEFF/u, "").trimStart();
  let cursor = text;
  for (let index = 0; index < 8; index += 1) {
    if (cursor.startsWith("<?xml")) {
      const end = cursor.indexOf("?>");
      if (end < 0) return null;
      cursor = cursor.slice(end + 2).trimStart();
      continue;
    }
    if (cursor.startsWith("<!--")) {
      const end = cursor.indexOf("-->");
      if (end < 0) return null;
      cursor = cursor.slice(end + 3).trimStart();
      continue;
    }
    if (/^<!DOCTYPE\s+svg(?:\s|>)/iu.test(cursor)) {
      const end = cursor.indexOf(">");
      if (end < 0) return null;
      cursor = cursor.slice(end + 1).trimStart();
      continue;
    }
    break;
  }
  if (!/^<(?:[a-z][\w.-]*:)?svg(?:\s|\/?>)/iu.test(cursor)) {
    return null;
  }
  const hasClosing =
    /<\/(?:[a-z][\w.-]*:)?svg\s*>/iu.test(text) ||
    /^<(?:[a-z][\w.-]*:)?svg\b[^>]*\/>/iu.test(cursor);
  return hasClosing ? "image/svg+xml" : null;
}

/**
 * Sniff real image MIME types from bytes. Returns null for HTML/login pages,
 * JSON errors, and other non-image payloads regardless of declared type.
 */
export function detectImageMimeType(bytes: Uint8Array): string | null {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 2) return null;
  const b = bytes;
  if (
    b.byteLength >= 8 &&
    b[0] === 0x89 &&
    b[1] === 0x50 &&
    b[2] === 0x4e &&
    b[3] === 0x47 &&
    b[4] === 0x0d &&
    b[5] === 0x0a &&
    b[6] === 0x1a &&
    b[7] === 0x0a
  ) {
    return "image/png";
  }
  if (b.byteLength >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    return "image/jpeg";
  }
  if (b.byteLength >= 6) {
    const header6 = String.fromCharCode(
      b[0]!,
      b[1]!,
      b[2]!,
      b[3]!,
      b[4]!,
      b[5]!,
    );
    if (header6 === "GIF87a" || header6 === "GIF89a") {
      return "image/gif";
    }
  }
  if (
    b.byteLength >= 12 &&
    String.fromCharCode(b[0]!, b[1]!, b[2]!, b[3]!) === "RIFF" &&
    String.fromCharCode(b[8]!, b[9]!, b[10]!, b[11]!) === "WEBP"
  ) {
    return "image/webp";
  }
  if (b.byteLength >= 2 && b[0] === 0x42 && b[1] === 0x4d) {
    return "image/bmp";
  }
  if (
    b.byteLength >= 4 &&
    b[0] === 0x00 &&
    b[1] === 0x00 &&
    b[2] === 0x01 &&
    b[3] === 0x00
  ) {
    return "image/x-icon";
  }
  if (b.byteLength >= 12) {
    const brand = String.fromCharCode(
      b[4]!,
      b[5]!,
      b[6]!,
      b[7]!,
    ).toLowerCase();
    if (brand === "ftyp") {
      const codec = String.fromCharCode(
        b[8]!,
        b[9]!,
        b[10]!,
        b[11]!,
      ).toLowerCase();
      if (codec === "avif" || codec === "avis") return "image/avif";
    }
  }
  return detectSvgMimeType(bytes);
}

/** Count image descriptors in a GIF stream to distinguish animated GIFs. */
export function countGifFrames(bytes: Uint8Array): number {
  if (
    bytes.byteLength < 13 ||
    (String.fromCharCode(
      bytes[0]!,
      bytes[1]!,
      bytes[2]!,
      bytes[3]!,
      bytes[4]!,
      bytes[5]!,
    ) !== "GIF87a" &&
      String.fromCharCode(
        bytes[0]!,
        bytes[1]!,
        bytes[2]!,
        bytes[3]!,
        bytes[4]!,
        bytes[5]!,
      ) !== "GIF89a")
  ) {
    return 0;
  }

  const skipSubBlocks = (offset: number): number => {
    let cursor = offset;
    while (cursor < bytes.byteLength) {
      const size = bytes[cursor]!;
      cursor += 1;
      if (size === 0) break;
      cursor += size;
    }
    return cursor;
  };

  let offset = 13;
  const packed = bytes[10]!;
  if (packed & 0x80) {
    offset += 3 * (1 << ((packed & 0x07) + 1));
  }
  let frames = 0;
  while (offset < bytes.byteLength) {
    const marker = bytes[offset]!;
    offset += 1;
    if (marker === 0x3b) break;
    if (marker === 0x21) {
      // Extension: label byte followed by data sub-blocks.
      offset += 1;
      offset = skipSubBlocks(offset);
      continue;
    }
    if (marker === 0x2c) {
      if (offset + 9 > bytes.byteLength) break;
      const imagePacked = bytes[offset + 8]!;
      offset += 9;
      if (imagePacked & 0x80) {
        offset += 3 * (1 << ((imagePacked & 0x07) + 1));
      }
      // LZW minimum code size, then image data sub-blocks.
      offset += 1;
      offset = skipSubBlocks(offset);
      frames += 1;
      continue;
    }
    break;
  }
  return frames;
}

export function isAnimatedGifBytes(bytes: Uint8Array): boolean {
  return countGifFrames(bytes) > 1;
}

function pathQueryValueFromUrl(url: URL): string | null {
  for (const name of PATH_QUERY_PARAM_NAMES) {
    if (SIGNATURE_QUERY_PARAMS.has(name)) continue;
    const values = url.searchParams.getAll(name);
    for (const value of values) {
      const trimmed = value.trim();
      if (!trimmed) continue;
      return safeDecodeUriComponent(trimmed).replace(/\\/gu, "/");
    }
  }
  return null;
}

export function fileNameFromUrl(src: string): string | null {
  if (!src) return null;
  try {
    const url = new URL(src, currentDocumentBaseUrl());
    if (url.protocol === "data:" || url.protocol === "blob:") return null;
    const queryPath = pathQueryValueFromUrl(url);
    const segment =
      queryPath?.split("/").filter(Boolean).pop() ??
      url.pathname.split("/").filter(Boolean).pop() ??
      "";
    const decoded = safeDecodeUriComponent(segment).trim();
    return trimToLength(decoded, MAX_FILE_NAME_LENGTH);
  } catch {
    return null;
  }
}

export function canonicalPathFromUrl(src: string): string | null {
  if (!src) return null;
  try {
    const url = new URL(src, currentDocumentBaseUrl());
    if (url.protocol === "file:") {
      const normalized = normalizeCanonicalPath(
        safeDecodeUriComponent(url.pathname),
      );
      if (!normalized || normalized === "/") return null;
      return trimToLength(normalized, MAX_CANONICAL_PATH_LENGTH);
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return null;
    }

    const queryPath = pathQueryValueFromUrl(url);
    if (!queryPath) {
      // Remote HTTP(S) identities rely on weakUrlKey (which retains all
      // non-signature query params) rather than a query-stripped path that
      // would collide content endpoints such as /attachments/content?path=a.
      return null;
    }
    const basePath = normalizeCanonicalPath(
      safeDecodeUriComponent(url.pathname),
    );
    const extractedPath = normalizeCanonicalPath(
      safeDecodeUriComponent(queryPath),
    );
    if (!extractedPath || extractedPath === "/") {
      return basePath && basePath !== "/"
        ? trimToLength(basePath, MAX_CANONICAL_PATH_LENGTH)
        : null;
    }
    const combined =
      basePath && basePath !== "/"
        ? `${basePath}/${extractedPath.replace(/^\/+/u, "")}`
        : extractedPath;
    const normalized = normalizeCanonicalPath(combined);
    if (!normalized || normalized === "/") return null;
    return trimToLength(normalized, MAX_CANONICAL_PATH_LENGTH);
  } catch {
    return null;
  }
}

function parseSourceKind(
  value: string | null | undefined,
): ImageOriginRef["sourceKind"] | null {
  if (!value) return null;
  const normalized = value.trim().toLowerCase().replace(/_/gu, "-");
  if (normalized === "filepreview") return "file-preview";
  if (normalized === "gitdiff") return "git-diff";
  if (normalized === "tooloutput") return "tool-output";
  return SOURCE_KINDS.includes(normalized as ImageOriginRef["sourceKind"])
    ? (normalized as ImageOriginRef["sourceKind"])
    : null;
}

function inferSourceKind(
  img: HTMLImageElement,
): ImageOriginRef["sourceKind"] {
  const explicit = parseSourceKind(readDataAttr(img, DATA_SOURCE_KIND_ATTRS));
  if (explicit) return explicit;

  const ancestor = img.closest(
    "[data-source-kind], [data-image-source-kind], [data-markup-source]",
  );
  if (ancestor) {
    const inherited = parseSourceKind(
      readDataAttr(ancestor, DATA_SOURCE_KIND_ATTRS),
    );
    if (inherited) return inherited;
  }

  const selectorCandidates: ReadonlyArray<{
    kind: ImageOriginRef["sourceKind"];
    selector: string;
  }> = [
    {
      kind: "git-diff",
      selector:
        "[data-git-diff], [data-diff-viewer], [data-diff-file], [data-diff-image], [data-file-diff]",
    },
    {
      kind: "tool-output",
      selector:
        "[data-tool-output], [data-tool-call], [data-message-role='tool'], [data-message-part='tool-output']",
    },
    {
      kind: "file-preview",
      selector:
        "[data-file-preview], [data-file-viewer], [data-image-preview], [data-preview-kind='image']",
    },
    {
      kind: "attachment",
      selector:
        "[data-attachment], [data-attachment-preview], [data-composer-attachment]",
    },
    {
      kind: "gallery",
      selector: "[data-gallery], [data-image-gallery], [role='gallery']",
    },
    {
      kind: "markdown",
      selector:
        "[data-markdown], [data-message-content], [data-message-role='assistant'], [data-message-role='user']",
    },
  ];

  for (const candidate of selectorCandidates) {
    try {
      if (img.closest(candidate.selector)) return candidate.kind;
    } catch {
      // Ignore unsupported selectors in older embedded webviews.
    }
  }

  const hint = [
    typeof img.className === "string" ? img.className : "",
    img.getAttribute("aria-label") ?? "",
    img.alt ?? "",
  ]
    .join(" ")
    .toLowerCase();
  if (
    /(?:^|[^a-z])git[- ]?diff(?:[^a-z]|$)/u.test(hint) ||
    /(?:^|[^a-z])diff(?:[^a-z]|$)/u.test(hint)
  ) {
    return "git-diff";
  }
  if (/tool[- ]?output|工具输出/u.test(hint)) return "tool-output";
  if (/attachment|附件/u.test(hint)) return "attachment";
  if (/gallery|画廊|图库/u.test(hint)) return "gallery";
  if (/file preview|文件预览|preview/u.test(hint)) return "file-preview";
  return "unknown";
}

function frameTimestampFromElement(img: HTMLImageElement): number | null {
  const raw = readDataAttr(img, [
    "data-frame-timestamp-ms",
    "data-frame-time-ms",
    "data-timestamp-ms",
  ]);
  if (!raw) return null;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  return parsed;
}

export function extractImageContext(
  img: HTMLImageElement,
): ImageElementContext {
  const currentSrc = (img.currentSrc || "").trim();
  const src = (currentSrc || img.src || "").trim();
  const explicitName = readDataAttr(img, DATA_FILE_NAME_ATTRS);
  const fromUrl = fileNameFromUrl(src);
  const alt = trimToLength(img.alt, MAX_FILE_NAME_LENGTH);
  let fileName = explicitName ?? fromUrl ?? alt;
  if (fileName) {
    const basename = fileName.replace(/\\/gu, "/").split("/").pop() ?? "";
    fileName = trimToLength(basename, MAX_FILE_NAME_LENGTH);
  }

  const attrPath = readDataAttr(img, DATA_CANONICAL_PATH_ATTRS);
  const canonicalPath = attrPath
    ? trimToLength(
        normalizeCanonicalPath(attrPath),
        MAX_CANONICAL_PATH_LENGTH,
      )
    : canonicalPathFromUrl(src);

  const mimeType =
    normalizeImageMimeType(readDataAttr(img, DATA_MIME_ATTRS)) ??
    mimeTypeFromDataUrl(src) ??
    mimeTypeFromExtension(fileName);

  return {
    src,
    currentSrc,
    fileName,
    canonicalPath,
    sourceKind: inferSourceKind(img),
    width: clampDimension(img.naturalWidth || img.width),
    height: clampDimension(img.naturalHeight || img.height),
    mimeType,
    frameTimestampMs: frameTimestampFromElement(img),
  };
}

function decodeBase64(base64: string): Uint8Array | null {
  if (typeof atob !== "function") return null;
  try {
    const commaIndex = base64.startsWith("data:") ? base64.indexOf(",") : -1;
    const payload = commaIndex >= 0 ? base64.slice(commaIndex + 1) : base64;
    const binary = atob(payload.replace(/\s+/gu, ""));
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
  } catch {
    return null;
  }
}

function bytesToBlob(bytes: Uint8Array, type: string): Blob {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return new Blob([buffer], { type });
}

function isSecurityError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    (error as { name?: unknown }).name === "SecurityError"
  );
}

async function hashImageBytes(
  bytes: Uint8Array,
  mimeType: string | null,
): Promise<string | null> {
  try {
    if (mimeType === "image/svg+xml") {
      const text = new TextDecoder("utf-8").decode(bytes);
      const normalized = normalizeSvgText(text);
      return await computeSha256HexFromBytes(
        new TextEncoder().encode(normalized),
      );
    }
    return await computeSha256HexFromBytes(bytes);
  } catch {
    return null;
  }
}

function sameOriginFetchOptions(src: string): RequestInit | undefined {
  let url: URL;
  try {
    url = new URL(src, currentDocumentBaseUrl());
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return undefined;
  }
  let currentOrigin: string;
  try {
    currentOrigin = new URL(currentDocumentBaseUrl()).origin;
  } catch {
    currentOrigin = "";
  }
  if (currentOrigin && url.origin === currentOrigin) {
    return { credentials: "same-origin", cache: "force-cache" };
  }
  return { mode: "cors", credentials: "omit", cache: "force-cache" };
}

function readDHashFromSource(source: CanvasImageSource): string | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = 9;
  canvas.height = 8;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  context.drawImage(source, 0, 0, 9, 8);
  const rgba = context.getImageData(0, 0, 9, 8).data;
  return computeDHashFromRgba(rgba, 9, 8);
}

async function loadImageFromBlob(blob: Blob): Promise<HTMLImageElement | null> {
  if (
    typeof document === "undefined" ||
    typeof URL === "undefined" ||
    typeof URL.createObjectURL !== "function"
  ) {
    return null;
  }
  const objectUrl = URL.createObjectURL(blob);
  try {
    return await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = document.createElement("img");
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error("image decode failed"));
      image.src = objectUrl;
    });
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export async function fingerprintImage({
  img,
  proxyImage,
}: FingerprintImageArgs): Promise<ImageFingerprintResult> {
  const context = extractImageContext(img);
  const src = context.src;
  let mimeType = context.mimeType;
  let resolvedBlob: Blob | null = null;
  let resolvedBytes: Uint8Array | null = null;
  let usedProxy = false;
  let proxyResult: ProxyImageResult | null = null;
  let fetchFailed = false;
  let isAnimatedGif = false;
  let frameTimestampDegraded = false;
  let frameDegradedReason: string | null = null;

  if (src) {
    try {
      const response = await fetch(src, sameOriginFetchOptions(src));
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const rawBlob = await response.blob();
      if (rawBlob.size === 0) {
        throw new Error("empty image response");
      }
      const bytes = new Uint8Array(await rawBlob.arrayBuffer());
      const detectedType = detectImageMimeType(bytes);
      if (!detectedType) {
        // A 200 HTML login page or JSON error must never become editorSrc /
        // safeBlob / resolvedBlob.
        throw new Error("response is not a verified image");
      }
      resolvedBytes = bytes;
      resolvedBlob = bytesToBlob(bytes, detectedType);
      mimeType = detectedType;
    } catch {
      fetchFailed = true;
    }
  }

  if (
    !resolvedBytes &&
    fetchFailed &&
    proxyImage &&
    /^https?:\/\//iu.test(src)
  ) {
    try {
      proxyResult = await proxyImage(src);
      if (proxyResult.ok && proxyResult.base64) {
        const decoded = decodeBase64(proxyResult.base64);
        if (decoded && decoded.byteLength > 0) {
          const detectedType = detectImageMimeType(decoded);
          if (detectedType) {
            resolvedBytes = decoded;
            resolvedBlob = bytesToBlob(decoded, detectedType);
            mimeType = detectedType;
            usedProxy = true;
          } else {
            proxyResult = null;
          }
        }
      }
    } catch {
      proxyResult = null;
    }
  }

  if (resolvedBytes) {
    mimeType = detectImageMimeType(resolvedBytes) ?? mimeType;
  } else {
    mimeType =
      normalizeImageMimeType(mimeType) ??
      context.mimeType ??
      mimeTypeFromExtension(context.fileName);
  }

  if (resolvedBytes && mimeType === "image/gif") {
    isAnimatedGif = isAnimatedGifBytes(resolvedBytes);
    if (isAnimatedGif && context.frameTimestampMs === null) {
      frameTimestampDegraded = true;
      frameDegradedReason =
        "动图未提供帧时间戳，已保守降级：不计算 dHash，避免不同帧误套批注";
    }
  }

  let contentHash: string | null = null;
  if (resolvedBytes) {
    contentHash = await hashImageBytes(resolvedBytes, mimeType);
  }
  if (
    !contentHash &&
    proxyResult?.contentHash &&
    /^[a-f0-9]{64}$/iu.test(proxyResult.contentHash)
  ) {
    contentHash = proxyResult.contentHash.toLowerCase();
  }

  if (!img.complete && typeof img.decode === "function") {
    try {
      await img.decode();
    } catch {
      // Continue with whatever the element already decoded.
    }
  }
  if (!context.width || !context.height) {
    context.width = clampDimension(img.naturalWidth);
    context.height = clampDimension(img.naturalHeight);
  }

  let dHash: string | null = null;
  let directDrawTainted = false;
  let fallbackDrawTainted = false;
  if (!frameTimestampDegraded) {
    try {
      dHash = readDHashFromSource(img);
    } catch (error) {
      if (isSecurityError(error)) {
        directDrawTainted = true;
      }
    }

    if (!dHash && resolvedBlob) {
      const decodedImage = await loadImageFromBlob(resolvedBlob);
      if (decodedImage) {
        try {
          dHash = readDHashFromSource(decodedImage);
        } catch (error) {
          if (isSecurityError(error)) fallbackDrawTainted = true;
        }
      }
    }
  }
  const isCorsTainted = directDrawTainted || fallbackDrawTainted;

  const hasSafeBytes = resolvedBlob !== null && resolvedBytes !== null;
  const safeBlob = hasSafeBytes ? resolvedBlob : null;
  const editorSrc: string | Blob = safeBlob ?? src;
  const weakUrlKey = trimToLength(
    stripSignatureParams(src),
    MAX_CANONICAL_PATH_LENGTH,
  );

  const fingerprint: ImageFingerprintInput = {
    contentHash,
    dHash,
    canonicalPath: context.canonicalPath,
    weakUrlKey,
    fileName: context.fileName,
    width: context.width,
    height: context.height,
    frameTimestampMs: context.frameTimestampMs,
    mimeType,
    isCorsTainted,
  };

  return {
    ...fingerprint,
    fingerprint,
    context,
    editorSrc,
    editorCrossOrigin: null,
    safeBlob,
    usedProxy,
    isAnimatedGif,
    frameTimestampDegraded,
    frameDegradedReason,
  };
}
