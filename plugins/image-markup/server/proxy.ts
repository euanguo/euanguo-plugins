import type { LookupAddress, LookupOptions } from "node:dns";
import * as dns from "node:dns/promises";
import * as http from "node:http";
import type { IncomingHttpHeaders, IncomingMessage } from "node:http";
import { isIP } from "node:net";
import type { LookupFunction } from "node:net";
import * as https from "node:https";
import { MAX_IMAGE_PROXY_BYTES } from "../lib/constants.ts";
import { computeSha256HexFromBytes } from "../lib/image-identity.ts";
import {
  proxyImageInputSchema,
  proxyImageOutputSchema,
} from "../lib/rpc-contract.ts";
import type { ProxyImageResult } from "../lib/types.ts";

const PROXY_TIMEOUT_MS = 8_000;
const MAX_REDIRECT_HOPS = 3;
const MAX_URL_LENGTH = 4096;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const IMAGE_MIME_PATTERN = /^image\/[a-z0-9][a-z0-9.+-]*$/u;

interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

export interface ProxyImageOptions {
  signal?: AbortSignal;
}

export interface ProxyImageInternalDeps {
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  isBlockedIp?: (address: string) => boolean;
  isBlockedHost?: (hostname: string) => boolean;
}

class ProxyFailure extends Error {
  readonly contentType: string | null;

  constructor(message: string, contentType: string | null = null) {
    super(message);
    this.name = "ProxyFailure";
    this.contentType = contentType;
  }
}

function ipv4FromOctets(
  a: number,
  b: number,
  c: number,
  d: number,
): number {
  return (((a << 24) | (b << 16) | (c << 8) | d) >>> 0);
}

const BLOCKED_IPV4_RANGES: ReadonlyArray<{
  readonly base: number;
  readonly prefix: number;
}> = [
  { base: ipv4FromOctets(0, 0, 0, 0), prefix: 8 },
  { base: ipv4FromOctets(127, 0, 0, 0), prefix: 8 },
  { base: ipv4FromOctets(10, 0, 0, 0), prefix: 8 },
  { base: ipv4FromOctets(172, 16, 0, 0), prefix: 12 },
  { base: ipv4FromOctets(192, 168, 0, 0), prefix: 16 },
  { base: ipv4FromOctets(169, 254, 0, 0), prefix: 16 },
  { base: ipv4FromOctets(100, 64, 0, 0), prefix: 10 },
  { base: ipv4FromOctets(192, 0, 0, 0), prefix: 24 },
  { base: ipv4FromOctets(198, 18, 0, 0), prefix: 15 },
  { base: ipv4FromOctets(224, 0, 0, 0), prefix: 4 },
  { base: ipv4FromOctets(240, 0, 0, 0), prefix: 4 },
];

function parseIpv4(address: string): number | null {
  const parts = address.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^(?:0|[1-9]\d{0,2})$/u.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    value = ((value << 8) | octet) >>> 0;
  }
  return value;
}

function parseIpv4Bytes(address: string): [number, number, number, number] | null {
  const value = parseIpv4(address);
  if (value === null) return null;
  return [
    (value >>> 24) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 8) & 0xff,
    value & 0xff,
  ];
}

function parseIpv6Bytes(address: string): Uint8Array | null {
  if (address.includes("%")) return null;
  let normalized = address.toLowerCase();
  if (!normalized.includes(":")) return null;

  const lastColon = normalized.lastIndexOf(":");
  const tail = normalized.slice(lastColon + 1);
  if (tail.includes(".")) {
    const ipv4Bytes = parseIpv4Bytes(tail);
    if (!ipv4Bytes) return null;
    const high = ((ipv4Bytes[0] << 8) | ipv4Bytes[1])
      .toString(16)
      .padStart(4, "0");
    const low = ((ipv4Bytes[2] << 8) | ipv4Bytes[3])
      .toString(16)
      .padStart(4, "0");
    normalized = `${normalized.slice(0, lastColon + 1)}${high}:${low}`;
  }

  const sections = normalized.split("::");
  if (sections.length > 2) return null;
  const left =
    sections[0] && sections[0].length > 0
      ? sections[0].split(":")
      : [];
  const right =
    sections.length === 2 && sections[1] && sections[1].length > 0
      ? sections[1].split(":")
      : [];

  let groups: string[];
  if (sections.length === 2) {
    const explicitCount = left.length + right.length;
    if (explicitCount >= 8) return null;
    groups = [
      ...left,
      ...Array<string>(8 - explicitCount).fill("0"),
      ...right,
    ];
  } else {
    if (left.length !== 8) return null;
    groups = left;
  }

  const bytes = new Uint8Array(16);
  for (let index = 0; index < 8; index += 1) {
    const group = groups[index]!;
    if (!/^[0-9a-f]{1,4}$/u.test(group)) return null;
    const value = Number.parseInt(group, 16);
    bytes[index * 2] = (value >>> 8) & 0xff;
    bytes[index * 2 + 1] = value & 0xff;
  }
  return bytes;
}

function matchesIpv4Cidr(
  value: number,
  base: number,
  prefix: number,
): boolean {
  const mask =
    prefix <= 0
      ? 0
      : prefix >= 32
        ? 0xffffffff
        : (0xffffffff << (32 - prefix)) >>> 0;
  return ((value & mask) >>> 0) === ((base & mask) >>> 0);
}

function isBlockedIpv4(value: number): boolean {
  return BLOCKED_IPV4_RANGES.some((range) =>
    matchesIpv4Cidr(value, range.base, range.prefix),
  );
}

export function isPrivateOrReservedIp(address: string): boolean {
  const family = isIP(address);
  if (family === 4) {
    const value = parseIpv4(address);
    return value === null ? true : isBlockedIpv4(value);
  }
  if (family !== 6) return true;

  const bytes = parseIpv6Bytes(address);
  if (!bytes) return true;

  const embeddedTailIpv4 = () =>
    ipv4FromOctets(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!);

  // ::/128 (unspecified) and ::1/128 (loopback)
  if (bytes.every((byte) => byte === 0)) return true;
  if (
    bytes.slice(0, 15).every((byte) => byte === 0) &&
    bytes[15] === 1
  ) {
    return true;
  }

  // ::ffff:0:0/96 (IPv4-mapped IPv6)
  if (
    bytes.slice(0, 10).every((byte) => byte === 0) &&
    bytes[10] === 0xff &&
    bytes[11] === 0xff
  ) {
    return isBlockedIpv4(embeddedTailIpv4());
  }

  // ::ffff:0:0:0/96 (IPv4-translated IPv6, RFC 2765)
  if (
    bytes.slice(0, 8).every((byte) => byte === 0) &&
    bytes[8] === 0xff &&
    bytes[9] === 0xff &&
    bytes[10] === 0 &&
    bytes[11] === 0
  ) {
    return isBlockedIpv4(embeddedTailIpv4());
  }

  // ::/96 (deprecated IPv4-compatible IPv6)
  if (bytes.slice(0, 12).every((byte) => byte === 0)) {
    return true;
  }

  // 64:ff9b::/96 (NAT64 well-known prefix, RFC 6052)
  if (
    bytes[0] === 0x00 &&
    bytes[1] === 0x64 &&
    bytes[2] === 0xff &&
    bytes[3] === 0x9b &&
    bytes.slice(4, 12).every((byte) => byte === 0)
  ) {
    return isBlockedIpv4(embeddedTailIpv4());
  }

  // 64:ff9b:1::/48 (NAT64 local-use prefix, RFC 8215)
  if (
    bytes[0] === 0x00 &&
    bytes[1] === 0x64 &&
    bytes[2] === 0xff &&
    bytes[3] === 0x9b &&
    bytes[4] === 0x00 &&
    bytes[5] === 0x01
  ) {
    return true;
  }

  // 100::/64 (discard-only prefix, RFC 6666)
  if (
    bytes[0] === 0x01 &&
    bytes[1] === 0x00 &&
    bytes.slice(2, 8).every((byte) => byte === 0)
  ) {
    return true;
  }

  // 2001:0::/32 (Teredo, RFC 4380)
  if (
    bytes[0] === 0x20 &&
    bytes[1] === 0x01 &&
    bytes[2] === 0x00 &&
    bytes[3] === 0x00
  ) {
    return true;
  }

  // 2001:2::/48 (benchmarking, RFC 5180)
  if (
    bytes[0] === 0x20 &&
    bytes[1] === 0x01 &&
    bytes[2] === 0x00 &&
    bytes[3] === 0x02 &&
    bytes[4] === 0x00 &&
    bytes[5] === 0x00
  ) {
    return true;
  }

  // 2001:db8::/32 (documentation, RFC 3849)
  if (
    bytes[0] === 0x20 &&
    bytes[1] === 0x01 &&
    bytes[2] === 0x0d &&
    bytes[3] === 0xb8
  ) {
    return true;
  }

  // 2002::/16 (6to4, RFC 3056) — embedded IPv4 is in bytes[2..5]
  if (bytes[0] === 0x20 && bytes[1] === 0x02) {
    const embedded6to4 = ipv4FromOctets(
      bytes[2]!,
      bytes[3]!,
      bytes[4]!,
      bytes[5]!,
    );
    return isBlockedIpv4(embedded6to4);
  }

  // fc00::/7 (unique local), fe80::/10 (link-local), fec0::/10 (deprecated site-local), ff00::/8 (multicast)
  if ((bytes[0]! & 0xfe) === 0xfc) return true;
  if (bytes[0] === 0xfe && (bytes[1]! & 0xc0) === 0x80) return true;
  if (bytes[0] === 0xfe && (bytes[1]! & 0xc0) === 0xc0) return true;
  if (bytes[0] === 0xff) return true;
  return false;
}

function normalizeHostname(hostname: string): string {
  let host = hostname.trim().toLowerCase();
  if (host.startsWith("[") && host.endsWith("]")) {
    host = host.slice(1, -1);
  }
  while (host.endsWith(".")) {
    host = host.slice(0, -1);
  }
  return host;
}

function isBlockedHostname(hostname: string): boolean {
  return hostname === "localhost" || hostname.endsWith(".localhost");
}

function raceWithSignal<T>(
  promise: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(new Error("aborted"));
  }
  return new Promise<T>((resolve, reject) => {
    const handleAbort = () => reject(new Error("aborted"));
    signal.addEventListener("abort", handleAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", handleAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", handleAbort);
        reject(error);
      },
    );
  });
}

function validateProxyUrl(rawUrl: string): URL {
  if (rawUrl.length > MAX_URL_LENGTH) {
    throw new ProxyFailure("图片 URL 过长");
  }
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new ProxyFailure("图片 URL 无效");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ProxyFailure("仅支持 HTTP(S) 图片 URL");
  }
  if (url.username || url.password) {
    throw new ProxyFailure("图片 URL 不允许携带凭据");
  }
  const hostname = normalizeHostname(url.hostname);
  if (!hostname) {
    throw new ProxyFailure("图片 URL 缺少主机名");
  }
  return url;
}

async function resolveSafeAddresses(
  url: URL,
  signal: AbortSignal,
  isBlockedIp: (address: string) => boolean,
  isBlockedHost: (hostname: string) => boolean,
): Promise<ResolvedAddress[]> {
  const hostname = normalizeHostname(url.hostname);
  if (!hostname) {
    throw new ProxyFailure("图片 URL 缺少主机名");
  }
  if (isBlockedHost(hostname)) {
    throw new ProxyFailure("禁止访问本机、内网或保留地址");
  }

  const literalFamily = isIP(hostname);
  if (literalFamily === 4 || literalFamily === 6) {
    if (isBlockedIp(hostname)) {
      throw new ProxyFailure("禁止访问本机、内网或保留地址");
    }
    return [{ address: hostname, family: literalFamily }];
  }

  let records: LookupAddress[];
  try {
    records = await raceWithSignal(
      dns.lookup(hostname, { all: true, verbatim: true }),
      signal,
    );
  } catch {
    if (signal.aborted) throw new ProxyFailure("图片代理请求超时");
    throw new ProxyFailure("图片域名解析失败");
  }
  if (records.length === 0) {
    throw new ProxyFailure("图片域名未解析到可用地址");
  }

  const addresses: ResolvedAddress[] = [];
  for (const record of records) {
    if (record.family !== 4 && record.family !== 6) {
      throw new ProxyFailure("图片域名解析结果无效");
    }
    if (isBlockedIp(record.address)) {
      throw new ProxyFailure("禁止访问本机、内网或保留地址");
    }
    addresses.push({
      address: record.address,
      family: record.family,
    });
  }
  return addresses;
}

function createPinnedLookup(
  addresses: readonly ResolvedAddress[],
): LookupFunction {
  return ((
    _hostname: string,
    options: LookupOptions,
    callback: (
      error: NodeJS.ErrnoException | null,
      address: string | LookupAddress[],
      family?: number,
    ) => void,
  ) => {
    if (options && typeof options === "object" && options.all) {
      callback(
        null,
        addresses.map((entry) => ({
          address: entry.address,
          family: entry.family,
        })),
      );
      return;
    }
    const primary = addresses[0]!;
    callback(null, primary.address, primary.family);
  }) as unknown as LookupFunction;
}

function requestOnce(
  url: URL,
  addresses: readonly ResolvedAddress[],
  signal: AbortSignal,
): Promise<IncomingMessage> {
  return new Promise<IncomingMessage>((resolve, reject) => {
    const transport = url.protocol === "https:" ? https : http;
    const request = transport.request(
      url,
      {
        method: "GET",
        agent: false,
        headers: {
          Accept: "image/*",
          "Accept-Encoding": "identity",
          "User-Agent": "BB-Image-Markup-Proxy/1.0",
        },
        lookup: createPinnedLookup(addresses),
        signal,
      },
      (response) => {
        resolve(response);
      },
    );
    request.on("error", reject);
    request.end();
  });
}

function firstHeader(
  value: string | string[] | undefined,
): string | null {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && value.length > 0) {
    return value[0] ?? null;
  }
  return null;
}

function normalizeImageContentType(
  headers: IncomingHttpHeaders,
): string | null {
  const raw = firstHeader(headers["content-type"]);
  if (!raw) return null;
  const mime = raw.split(";")[0]?.trim().toLowerCase() ?? "";
  return IMAGE_MIME_PATTERN.test(mime) ? mime : null;
}

function discardResponse(response: IncomingMessage): void {
  response.on("error", () => {});
  response.destroy();
}

function isPngMagic(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  );
}

function isJpegMagic(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  );
}

function isGifMagic(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 6) return false;
  const header = String.fromCharCode(
    bytes[0]!,
    bytes[1]!,
    bytes[2]!,
    bytes[3]!,
    bytes[4]!,
    bytes[5]!,
  );
  return header === "GIF87a" || header === "GIF89a";
}

function isWebpMagic(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 12) return false;
  return (
    bytes[0] === 0x52 && // R
    bytes[1] === 0x49 && // I
    bytes[2] === 0x46 && // F
    bytes[3] === 0x46 && // F
    bytes[8] === 0x57 && // W
    bytes[9] === 0x45 && // E
    bytes[10] === 0x42 && // B
    bytes[11] === 0x50 // P
  );
}

function isBmpMagic(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d;
}

function isIcoMagic(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x00 &&
    bytes[1] === 0x00 &&
    (bytes[2] === 0x01 || bytes[2] === 0x02) &&
    bytes[3] === 0x00
  );
}

const AVIF_BRANDS = new Set(["avif", "avis", "mif1", "msf1"]);

function isAvifMagic(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 12) return false;
  const box = String.fromCharCode(
    bytes[4]!,
    bytes[5]!,
    bytes[6]!,
    bytes[7]!,
  );
  if (box !== "ftyp") return false;
  const brand = String.fromCharCode(
    bytes[8]!,
    bytes[9]!,
    bytes[10]!,
    bytes[11]!,
  );
  return AVIF_BRANDS.has(brand);
}

function isTiffMagic(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 4) return false;
  return (
    (bytes[0] === 0x49 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x2a &&
      bytes[3] === 0x00) ||
    (bytes[0] === 0x4d &&
      bytes[1] === 0x4d &&
      bytes[2] === 0x00 &&
      bytes[3] === 0x2a)
  );
}

function looksLikeMarkupPayload(bytes: Uint8Array): boolean {
  const sample = Buffer.from(
    bytes.buffer,
    bytes.byteOffset,
    Math.min(bytes.byteLength, 256),
  )
    .toString("utf8")
    .replace(/^\uFEFF/u, "")
    .trimStart()
    .toLowerCase();
  return (
    sample.startsWith("<!doctype") ||
    sample.startsWith("<html") ||
    sample.startsWith("<script") ||
    sample.startsWith("<svg") ||
    sample.startsWith("<?xml") ||
    sample.startsWith("<head") ||
    sample.startsWith("<body")
  );
}

export function isValidImageMagicBytes(
  bytes: Uint8Array,
  contentType: string,
): boolean {
  if (bytes.byteLength === 0) return false;
  if (looksLikeMarkupPayload(bytes)) return false;

  switch (contentType) {
    case "image/png":
    case "image/apng":
      return isPngMagic(bytes);
    case "image/jpeg":
    case "image/jpg":
    case "image/pjpeg":
      return isJpegMagic(bytes);
    case "image/gif":
      return isGifMagic(bytes);
    case "image/webp":
      return isWebpMagic(bytes);
    case "image/bmp":
    case "image/x-ms-bmp":
      return isBmpMagic(bytes);
    case "image/x-icon":
    case "image/vnd.microsoft.icon":
      return isIcoMagic(bytes);
    case "image/avif":
    case "image/avif-sequence":
      return isAvifMagic(bytes);
    case "image/tiff":
      return isTiffMagic(bytes);
    default:
      return (
        isPngMagic(bytes) ||
        isJpegMagic(bytes) ||
        isGifMagic(bytes) ||
        isWebpMagic(bytes) ||
        isBmpMagic(bytes) ||
        isIcoMagic(bytes) ||
        isAvifMagic(bytes) ||
        isTiffMagic(bytes)
      );
  }
}

async function readBoundedBody(
  response: IncomingMessage,
  contentType: string,
  maxBytes: number,
): Promise<Buffer> {
  const limitMb = Math.max(1, Math.round(maxBytes / (1024 * 1024)));
  const contentLengthHeader = firstHeader(
    response.headers["content-length"],
  );
  if (contentLengthHeader && /^\d+$/u.test(contentLengthHeader.trim())) {
    const declaredLength = Number(contentLengthHeader.trim());
    if (declaredLength > maxBytes) {
      discardResponse(response);
      throw new ProxyFailure(
        `图片大小超过 ${limitMb} MiB 上限`,
        contentType,
      );
    }
  }

  const chunks: Buffer[] = [];
  let byteLength = 0;
  for await (const chunk of response) {
    const bytes = Buffer.isBuffer(chunk)
      ? chunk
      : Buffer.from(chunk as Uint8Array);
    byteLength += bytes.byteLength;
    if (byteLength > maxBytes) {
      discardResponse(response);
      throw new ProxyFailure(
        `图片大小超过 ${limitMb} MiB 上限`,
        contentType,
      );
    }
    chunks.push(bytes);
  }
  return Buffer.concat(chunks, byteLength);
}

function proxyFailureResult(
  error: unknown,
  fallbackContentType: string | null = null,
): ProxyImageResult {
  const contentType =
    error instanceof ProxyFailure
      ? error.contentType
      : fallbackContentType;
  const message =
    error instanceof ProxyFailure
      ? error.message
      : "图片代理失败";
  return proxyImageOutputSchema.parse({
    ok: false,
    contentType,
    contentHash: null,
    base64: null,
    byteLength: 0,
    error: message,
  });
}

export async function executeProxyImage(
  rawUrl: string,
  options: ProxyImageOptions = {},
  deps: ProxyImageInternalDeps = {},
): Promise<ProxyImageResult> {
  const parsedInput = proxyImageInputSchema.safeParse({ url: rawUrl });
  if (!parsedInput.success) {
    return proxyFailureResult(
      new ProxyFailure("图片 URL 无效"),
    );
  }

  const timeoutMs = deps.timeoutMs ?? PROXY_TIMEOUT_MS;
  const maxBytes = deps.maxBytes ?? MAX_IMAGE_PROXY_BYTES;
  const maxRedirects = deps.maxRedirects ?? MAX_REDIRECT_HOPS;
  const isBlockedIp = deps.isBlockedIp ?? isPrivateOrReservedIp;
  const isBlockedHost = deps.isBlockedHost ?? isBlockedHostname;

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  timer.unref?.();

  const externalSignal = options.signal;
  const handleExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(timer);
      return proxyFailureResult(
        new ProxyFailure("图片代理请求已取消"),
      );
    }
    externalSignal.addEventListener("abort", handleExternalAbort, {
      once: true,
    });
  }

  try {
    let currentUrl = validateProxyUrl(parsedInput.data.url);
    let redirectCount = 0;

    while (true) {
      const addresses = await resolveSafeAddresses(
        currentUrl,
        controller.signal,
        isBlockedIp,
        isBlockedHost,
      );
      const response = await requestOnce(
        currentUrl,
        addresses,
        controller.signal,
      );
      const statusCode = response.statusCode ?? 0;

      if (REDIRECT_STATUSES.has(statusCode)) {
        const location = firstHeader(response.headers.location);
        discardResponse(response);
        if (!location) {
          throw new ProxyFailure(
            `HTTP ${statusCode} 重定向缺少 Location`,
          );
        }
        if (redirectCount >= maxRedirects) {
          throw new ProxyFailure("图片重定向次数超过上限");
        }
        let nextUrl: URL;
        try {
          nextUrl = new URL(location, currentUrl);
        } catch {
          throw new ProxyFailure("图片重定向地址无效");
        }
        nextUrl = validateProxyUrl(nextUrl.href);
        redirectCount += 1;
        currentUrl = nextUrl;
        continue;
      }

      if (statusCode < 200 || statusCode >= 300) {
        discardResponse(response);
        throw new ProxyFailure(`图片请求失败（HTTP ${statusCode}）`);
      }

      const contentType = normalizeImageContentType(response.headers);
      if (!contentType) {
        discardResponse(response);
        throw new ProxyFailure(
          "响应 Content-Type 必须是 image/*",
        );
      }

      if (contentType === "image/svg+xml" || contentType.endsWith("+xml")) {
        discardResponse(response);
        throw new ProxyFailure(
          "出于安全考虑，图片代理默认拒绝 SVG/XML 图像",
          contentType,
        );
      }

      const contentEncoding = firstHeader(
        response.headers["content-encoding"],
      );
      if (
        contentEncoding &&
        contentEncoding.trim().toLowerCase() !== "identity"
      ) {
        discardResponse(response);
        throw new ProxyFailure(
          "不支持压缩编码的图片响应",
          contentType,
        );
      }

      const body = await readBoundedBody(response, contentType, maxBytes);
      if (body.byteLength === 0) {
        throw new ProxyFailure("图片响应内容为空", contentType);
      }

      const bodyBytes = new Uint8Array(
        body.buffer,
        body.byteOffset,
        body.byteLength,
      );
      if (!isValidImageMagicBytes(bodyBytes, contentType)) {
        throw new ProxyFailure(
          "响应内容与图片格式签名不匹配，已拒绝非位图或伪装内容",
          contentType,
        );
      }

      const contentHash = await computeSha256HexFromBytes(bodyBytes);
      return proxyImageOutputSchema.parse({
        ok: true,
        contentType,
        contentHash,
        base64: body.toString("base64"),
        byteLength: body.byteLength,
        error: null,
      });
    }
  } catch (error) {
    if (timedOut) {
      return proxyFailureResult(
        new ProxyFailure("图片代理请求超时"),
      );
    }
    if (externalSignal?.aborted) {
      return proxyFailureResult(
        new ProxyFailure("图片代理请求已取消"),
      );
    }
    return proxyFailureResult(error);
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener(
      "abort",
      handleExternalAbort,
    );
  }
}

export async function proxyImage(
  rawUrl: string,
  options: ProxyImageOptions = {},
): Promise<ProxyImageResult> {
  return executeProxyImage(rawUrl, options);
}
