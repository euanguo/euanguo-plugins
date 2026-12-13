import { createHash } from "node:crypto";
import {
  type BriefingDraft,
  type SourceCursorState,
  type SourcePreflightResult,
  type SourceSyncResult,
  type SyncableSource,
  classifyByAge,
  clipText,
} from "./types.ts";

export interface ParsedFeedItem {
  readonly id: string;
  readonly title: string;
  readonly link: string | null;
  readonly summary: string;
  readonly publishedAtMs: number | null;
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/gu, "$1")
    .replace(/<[^>]+>/gu, " ")
    .replace(/&amp;/gu, "&")
    .replace(/&lt;/gu, "<")
    .replace(/&gt;/gu, ">")
    .replace(/&quot;/gu, '"')
    .replace(/&#39;|&apos;/gu, "'")
    .replace(/&#(\d+);/gu, (_m, n) => String.fromCodePoint(Number(n)))
    .replace(/\s+/gu, " ")
    .trim();
}

function extractTagValue(block: string, tagNames: readonly string[]): string {
  for (const tag of tagNames) {
    const escaped = tag.replace(":", "\\:");
    const re = new RegExp(`<${escaped}[^>]*>([\\s\\S]*?)<\\/${escaped}>`, "iu");
    const match = block.match(re);
    if (match?.[1]) {
      const cleaned = decodeXmlEntities(match[1]);
      if (cleaned) return cleaned;
    }
  }
  return "";
}

function extractAtomLink(block: string): string | null {
  const relAlt = block.match(
    /<link\b[^>]*rel=["']alternate["'][^>]*href=["']([^"']+)["'][^>]*\/?>/iu,
  );
  if (relAlt?.[1]) return relAlt[1].trim();
  const anyHref = block.match(/<link\b[^>]*href=["']([^"']+)["'][^>]*\/?>/iu);
  if (anyHref?.[1]) return anyHref[1].trim();
  const textLink = extractTagValue(block, ["link"]);
  return textLink || null;
}

/**
 * Parse RSS 2.0 / RSS 1.0 `<item>` and Atom `<entry>` blocks with zero third-party XML deps.
 */
export function parseFeedXml(xml: string): ParsedFeedItem[] {
  const items: ParsedFeedItem[] = [];
  const blockMatches = [
    ...xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/giu),
    ...xml.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/giu),
  ];

  for (const match of blockMatches) {
    const body = match[1] ?? "";
    const title = extractTagValue(body, ["title"]) || "(Untitled)";
    const link = extractAtomLink(body);
    const guid = extractTagValue(body, ["guid", "id"]) || link || title;
    const summary =
      extractTagValue(body, [
        "description",
        "summary",
        "content",
        "content:encoded",
      ]) || title;
    const rawDate = extractTagValue(body, [
      "pubDate",
      "published",
      "updated",
      "dc:date",
    ]);
    const parsedDate = rawDate ? Date.parse(rawDate) : Number.NaN;
    const idHash = createHash("sha256")
      .update(guid)
      .digest("hex")
      .slice(0, 16);

    items.push({
      id: idHash,
      title: clipText(title, 140),
      link,
      summary: clipText(summary, 360),
      publishedAtMs: Number.isNaN(parsedDate) ? null : parsedDate,
    });
  }

  return items;
}

export async function preflightRss(
  target: string,
): Promise<SourcePreflightResult> {
  let url: URL;
  try {
    url = new URL(target.trim());
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return {
        status: "failed",
        message: "RSS feed URL must use http or https.",
      };
    }
  } catch {
    return { status: "failed", message: "Invalid RSS feed URL." };
  }

  try {
    let res = await fetch(url, {
      method: "HEAD",
      signal: AbortSignal.timeout(6_000),
    });
    if (res.status === 405 || res.status === 501) {
      res = await fetch(url, {
        method: "GET",
        signal: AbortSignal.timeout(6_000),
      });
    }
    if (res.ok || res.status === 304) {
      return {
        status: "passed",
        message: `Feed reachable (${res.status} ${url.host})`,
      };
    }
    return {
      status: "failed",
      message: `Feed returned HTTP ${res.status} (${url.host})`,
    };
  } catch (err) {
    return {
      status: "failed",
      message: `Feed probe error: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export async function syncRss(
  source: SyncableSource,
  cursor: SourceCursorState,
  nowMs = Date.now(),
): Promise<SourceSyncResult> {
  const headers: Record<string, string> = {
    Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml",
  };
  if (cursor.etag) {
    headers["If-None-Match"] = cursor.etag;
  }
  if (cursor.lastModified) {
    headers["If-Modified-Since"] = cursor.lastModified;
  }

  const res = await fetch(source.target.trim(), {
    method: "GET",
    headers,
    signal: AbortSignal.timeout(12_000),
  });

  if (res.status === 304) {
    return {
      items: [],
      etag: res.headers.get("etag") ?? cursor.etag,
      lastModified: res.headers.get("last-modified") ?? cursor.lastModified,
      seen: cursor.seen,
      auditNote: "304 Not Modified (ETag cache hit)",
    };
  }

  if (!res.ok) {
    throw new Error(`RSS fetch failed with HTTP ${res.status}`);
  }

  const xml = await res.text();
  const parsed = parseFeedXml(xml);
  const seenSet = new Set(cursor.seen);
  const items: BriefingDraft[] = [];

  for (const entry of parsed.slice(0, 20)) {
    if (seenSet.has(entry.id)) continue;
    seenSet.add(entry.id);
    items.push({
      dedupeKey: `rss:${source.id}:${entry.id}`,
      horizon: classifyByAge(entry.publishedAtMs, nowMs),
      title: entry.title,
      summary: entry.summary,
      sourceUrl: entry.link,
      actions: [
        ...(entry.link
          ? [{ label: "Open Link", kind: "open_url" as const, payload: entry.link }]
          : []),
        { label: "Done", kind: "mark_done" as const, payload: entry.id },
      ],
    });
    if (items.length >= 15) break;
  }

  return {
    items,
    etag: res.headers.get("etag") ?? cursor.etag,
    lastModified: res.headers.get("last-modified") ?? cursor.lastModified,
    seen: Array.from(seenSet).slice(-500),
  };
}
