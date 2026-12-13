import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { MAX_PACK_BYTES } from "../lib/constants.ts";
import { derivePackNameHintFromPath, normalizeRemotePackUrl } from "./pack-url.ts";

export { derivePackNameHintFromPath, normalizeRemotePackUrl };

export type RemotePackFetchResult =
  | { ok: true; text: string; bytes: number; finalUrl: string; filenameHint: string | null }
  | {
      ok: false;
      code:
        | "E_FETCH_HOST_SCHEME_FORBIDDEN"
        | "E_PACK_SIZE_EXCEEDED"
        | "E_REMOTE_FETCH_TIMEOUT"
        | "E_REMOTE_FETCH_FAILED";
      message: string;
      hint: string;
    };

function isForbiddenIpv4(ip: string): boolean {
  const parts = ip.split(".").map((n) => Number.parseInt(n, 10));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b, c] = parts as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  if (a >= 224) return true; // Multicast (224/4), reserved (240/4), broadcast
  return false;
}

function expandIpv6ToHextets(rawIp: string): number[] | null {
  const ip = rawIp.toLowerCase().split("%")[0]!;
  // Convert embedded IPv4 tail (e.g. `::ffff:a.b.c.d` or `64:ff9b::a.b.c.d`) to two hextets.
  const v4Match = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(ip);
  let normalized = ip;
  if (v4Match) {
    const octets = v4Match[1]!.split(".").map((n) => Number.parseInt(n, 10));
    if (octets.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return null;
    const hi = ((octets[0]! << 8) | octets[1]!).toString(16);
    const lo = ((octets[2]! << 8) | octets[3]!).toString(16);
    normalized = `${ip.slice(0, v4Match.index)}${hi}:${lo}`;
  }

  const halves = normalized.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":").filter(Boolean) : [];
  const right = halves[1] ? halves[1].split(":").filter(Boolean) : [];
  if (halves.length === 1 && left.length !== 8) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 0) return null;

  const groups = [
    ...left,
    ...(halves.length === 2 ? Array<string>(missing).fill("0") : []),
    ...right,
  ];
  if (groups.length !== 8) return null;
  const nums = groups.map((g) => Number.parseInt(g, 16));
  return nums.some((n) => Number.isNaN(n) || n < 0 || n > 0xffff) ? null : nums;
}

function isFakeIpTunnelIpv4(rawIp: string): boolean {
  const cleaned = rawIp.trim().split("%")[0]!;
  if (isIP(cleaned) !== 4) return false;
  const parts = cleaned.split(".").map((n) => Number.parseInt(n, 10));
  return parts.length === 4 && parts[0] === 198 && (parts[1] === 18 || parts[1] === 19);
}

export function isForbiddenIpAddress(rawIp: string): boolean {
  const cleaned = rawIp.trim().replace(/^\[|\]$/g, "").split("%")[0]!;
  const version = isIP(cleaned);
  if (version === 4) return isForbiddenIpv4(cleaned);
  if (version === 6) {
    const h = expandIpv6ToHextets(cleaned);
    if (!h) return true;
    const [h0, h1, h2, h3, h4, h5, h6, h7] = h as [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    // Unspecified (::), loopback (::1), IPv4-compatible (::/96)
    if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) return true;
    // IPv4-mapped (::ffff:0:0/96)
    if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0xffff) return true;
    // NAT64 well-known & local-use (64:ff9b::/96, 64:ff9b:1::/48)
    if (h0 === 0x0064 && h1 === 0xff9b) return true;
    // Discard-only (100::/64) & Documentation (2001:db8::/32)
    if (h0 === 0x0100 && h1 === 0 && h2 === 0 && h3 === 0) return true;
    if (h0 === 0x2001 && h1 === 0x0db8) return true;
    // Unique-local (fc00::/7), Link-local (fe80::/10), Multicast (ff00::/8)
    if ((h0 & 0xfe00) === 0xfc00) return true;
    if ((h0 & 0xffc0) === 0xfe80) return true;
    if ((h0 & 0xff00) === 0xff00) return true;
    // Embedded loopback check safety fallback
    if (h6 === 0 && h7 <= 1 && h0 === 0) return true;
    return false;
  }
  return true;
}

function isForbiddenHostname(hostname: string): boolean {
  const raw = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (!raw) return true;
  if (isIP(raw) !== 0) {
    return isForbiddenIpAddress(raw);
  }
  if (
    raw === "localhost" ||
    raw.endsWith(".localhost") ||
    raw.endsWith(".local") ||
    raw.endsWith(".internal") ||
    raw.endsWith(".corp") ||
    raw.endsWith(".intranet") ||
    raw.endsWith(".localdomain")
  ) {
    return true;
  }
  return false;
}

export function validateRemotePackUrl(rawUrl: string): URL | null {
  try {
    const url = new URL(rawUrl.trim());
    if (url.protocol !== "https:") return null;
    if (url.username || url.password) return null;
    if (isForbiddenHostname(url.hostname)) return null;
    return url;
  } catch {
    return null;
  }
}

export type DnsLookupFn = (
  hostname: string,
  options: { all: true },
) => Promise<Array<{ address: string; family: number }>>;

export async function fetchRemotePackText(
  rawUrl: string,
  options?: {
    fetchImpl?: typeof fetch;
    lookupImpl?: DnsLookupFn;
    timeoutMs?: number;
    maxBytes?: number;
  },
): Promise<RemotePackFetchResult> {
  const normalized = normalizeRemotePackUrl(rawUrl);
  const validated = normalized ? validateRemotePackUrl(normalized.url) : null;
  if (!normalized || !validated) {
    return {
      ok: false,
      code: "E_FETCH_HOST_SCHEME_FORBIDDEN",
      message: `Remote pack URL must use https:// on a public host (rejected: "${rawUrl.slice(0, 120)}")`,
      hint: "Use a public https:// pack/theme/shader URL (GitHub blob links are auto-converted; http://, file://, data:, loopback, and private hosts are forbidden).",
    };
  }

  const host = validated.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  const lookupFn: DnsLookupFn =
    options?.lookupImpl ??
    (options?.fetchImpl
      ? async () => [{ address: "93.184.216.34", family: 4 }]
      : (hostname, opts) => lookup(hostname, opts));

  if (isIP(host) === 0) {
    try {
      const records = await lookupFn(host, { all: true });
      // Allow desktop Fake-IP TUN proxies (198.18.0.0/15, RFC 2544) for validated public HTTPS hostnames;
      // literal 198.18.x.x URLs and all RFC1918/loopback/link-local/CGNAT/metadata IPs stay blocked.
      if (
        records.length === 0 ||
        records.some((rec) => isForbiddenIpAddress(rec.address) && !isFakeIpTunnelIpv4(rec.address))
      ) {
        return {
          ok: false,
          code: "E_FETCH_HOST_SCHEME_FORBIDDEN",
          message: `Remote host "${host}" resolved to a non-public IP address`,
          hint: "Public https:// pack hosts must resolve exclusively to public IP addresses.",
        };
      }
    } catch {
      return {
        ok: false,
        code: "E_REMOTE_FETCH_FAILED",
        message: `DNS resolution failed for "${host}"`,
        hint: "Verify the hostname is reachable or paste the JSON payload directly.",
      };
    }
  }

  const fetchFn = options?.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options?.timeoutMs ?? 12_000;
  const maxBytes = options?.maxBytes ?? MAX_PACK_BYTES;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchFn(validated.toString(), {
      method: "GET",
      redirect: "manual",
      headers: { accept: "application/json, text/css, text/plain;q=0.9" },
      signal: controller.signal,
    });

    if (response.status >= 300 && response.status < 400) {
      void response.body?.cancel().catch(() => {});
      return {
        ok: false,
        code: "E_FETCH_HOST_SCHEME_FORBIDDEN",
        message: `Redirects are not followed automatically (HTTP ${response.status})`,
        hint: "Provide the direct final https:// pack URL.",
      };
    }

    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      return {
        ok: false,
        code: "E_REMOTE_FETCH_FAILED",
        message: `Remote host returned HTTP ${response.status}`,
        hint: "Verify the pack URL is publicly accessible.",
      };
    }

    const contentLength = Number.parseInt(response.headers.get("content-length") ?? "", 10);
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      void response.body?.cancel().catch(() => {});
      return {
        ok: false,
        code: "E_PACK_SIZE_EXCEEDED",
        message: `Remote pack Content-Length (${contentLength} bytes) exceeds ${maxBytes} bytes`,
        hint: "Pack manifests must stay under 256 KiB.",
      };
    }

    const chunks: Uint8Array[] = [];
    let total = 0;

    if (response.body) {
      const reader = response.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > maxBytes) {
            void reader.cancel().catch(() => {});
            return {
              ok: false,
              code: "E_PACK_SIZE_EXCEEDED",
              message: `Remote pack body exceeded ${maxBytes} bytes limit`,
              hint: "Pack manifests must stay under 256 KiB.",
            };
          }
          chunks.push(value);
        }
      }
    } else {
      const text = await response.text();
      const encoded = new TextEncoder().encode(text);
      if (encoded.byteLength > maxBytes) {
        return {
          ok: false,
          code: "E_PACK_SIZE_EXCEEDED",
          message: `Remote pack body exceeded ${maxBytes} bytes limit`,
          hint: "Pack manifests must stay under 256 KiB.",
        };
      }
      return {
        ok: true,
        text,
        bytes: encoded.byteLength,
        finalUrl: validated.toString(),
        filenameHint: normalized.filenameHint,
      };
    }

    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }

    return {
      ok: true,
      text: new TextDecoder().decode(merged),
      bytes: total,
      finalUrl: validated.toString(),
      filenameHint: normalized.filenameHint,
    };
  } catch (error) {
    if (controller.signal.aborted || (error instanceof Error && error.name === "AbortError")) {
      return {
        ok: false,
        code: "E_REMOTE_FETCH_TIMEOUT",
        message: `Remote pack fetch timed out after ${timeoutMs}ms`,
        hint: "Retry or paste the JSON payload directly.",
      };
    }
    return {
      ok: false,
      code: "E_REMOTE_FETCH_FAILED",
      message: `Remote pack fetch failed: ${error instanceof Error ? error.message : String(error)}`,
      hint: "Verify network access or paste the pack JSON directly.",
    };
  } finally {
    clearTimeout(timer);
  }
}
