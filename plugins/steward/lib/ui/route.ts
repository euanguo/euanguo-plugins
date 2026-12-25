export interface StewardRoute {
  readonly slug: string | null;
  readonly chatId: string | null;
}

function safeDecodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/**
 * Parse the percent-encoded `subPath` received by `navPanel` (`/plugins/steward/steward/*`).
 * Supported routes:
 * - `""` -> `{ slug: null, chatId: null }`
 * - `"<slug>"` -> `{ slug, chatId: null }` (Home Chat)
 * - `"<slug>/chat/<chatId>"` -> `{ slug, chatId }` (Topic / Schedule / Worker chat)
 */
export function parseStewardSubPath(subPath: string | null | undefined): StewardRoute {
  const trimmed = (subPath ?? "").trim().replace(/^\/+|\/+$/g, "");
  if (!trimmed) {
    return { slug: null, chatId: null };
  }
  const rawSegments = trimmed.split("/").filter(Boolean);
  if (rawSegments.length === 0) {
    return { slug: null, chatId: null };
  }
  const slug = safeDecodeSegment(rawSegments[0]).trim() || null;
  if (!slug) {
    return { slug: null, chatId: null };
  }
  if (rawSegments.length >= 3 && safeDecodeSegment(rawSegments[1]) === "chat") {
    const chatId = safeDecodeSegment(rawSegments[2]).trim() || null;
    return { slug, chatId };
  }
  return { slug, chatId: null };
}

/**
 * Build an unencoded `subPath` suitable for `useBbNavigate().toPluginPanel("steward", { subPath })`.
 * BB handles percent-encoding of each `/`-separated segment.
 */
export function buildStewardSubPath(route: {
  readonly slug: string | null;
  readonly chatId?: string | null;
}): string | undefined {
  const slug = route.slug?.trim();
  if (!slug) return undefined;
  const chatId = route.chatId?.trim();
  if (!chatId) return slug;
  return `${slug}/chat/${chatId}`;
}

export function isSameStewardRoute(a: StewardRoute, b: StewardRoute): boolean {
  return a.slug === b.slug && a.chatId === b.chatId;
}
