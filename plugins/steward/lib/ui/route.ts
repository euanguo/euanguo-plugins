export type StewardInboxTab = "needs_you" | "active" | "closed";
export type StewardRoutinesMode = "list" | "calendar";

export const STEWARD_RESERVED_SEGMENTS = [
  "chats",
  "inbox",
  "routines",
  "console",
  "steward",
  "channel",
] as const;

export type StewardReservedSegment = (typeof STEWARD_RESERVED_SEGMENTS)[number];

export type StewardAppRoute =
  | { readonly view: "root" }
  | { readonly view: "chats" }
  | { readonly view: "inbox"; readonly tab: StewardInboxTab }
  | { readonly view: "routines"; readonly mode: StewardRoutinesMode }
  | { readonly view: "console" }
  | {
      readonly view: "steward";
      readonly slug: string | null;
      readonly chatId: string | null;
      readonly legacy: boolean;
    }
  | { readonly view: "channel"; readonly channelId: string };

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

export function isStewardReservedSegment(segment: string): segment is StewardReservedSegment {
  return (STEWARD_RESERVED_SEGMENTS as readonly string[]).includes(segment);
}

export function isRootSubPath(subPath: string | null | undefined): boolean {
  const trimmed = (subPath ?? "").trim().replace(/^\/+|\/+$/g, "");
  return trimmed.length === 0;
}

function splitStewardSegments(subPath: string | null | undefined): string[] {
  const trimmed = (subPath ?? "").trim().replace(/^\/+|\/+$/g, "");
  if (!trimmed) return [];
  return trimmed
    .split("/")
    .filter(Boolean)
    .map((segment) => safeDecodeSegment(segment).trim());
}

function parseInboxTab(segment: string | undefined): StewardInboxTab {
  if (segment === "active" || segment === "closed" || segment === "needs_you") {
    return segment;
  }
  return "needs_you";
}

function parseRoutinesMode(segment: string | undefined): StewardRoutinesMode {
  if (segment === "calendar") return "calendar";
  return "list";
}

/**
 * Parse the percent-encoded `subPath` of the Steward nav panel into a unified
 * 4-domain workbench route.
 *
 * Canonical routes:
 * - `""` -> root landing
 * - `chats` -> mobile conversations home
 * - `inbox[/needs_you|active|closed]` -> global cross-steward inbox
 * - `routines[/list|calendar]` -> global cross-steward schedules
 * - `console` -> global governance / health / usage console
 * - `steward/<slug>[/chat/<chatId>]` -> steward workspace
 * - `channel/<channelId>` -> collaborative channel bridge
 *
 * Backward compatibility: legacy bookmarkable `<slug>[/chat/<chatId>]` links
 * keep resolving to the steward workspace as long as `<slug>` is not one of
 * the reserved top-level segments.
 */
export function parseStewardRoute(
  subPath: string | null | undefined,
): StewardAppRoute {
  const segments = splitStewardSegments(subPath);
  const first = segments[0];
  if (!first) {
    return { view: "root" };
  }

  if (first === "chats") {
    return { view: "chats" };
  }
  if (first === "inbox") {
    return { view: "inbox", tab: parseInboxTab(segments[1]) };
  }
  if (first === "routines") {
    return { view: "routines", mode: parseRoutinesMode(segments[1]) };
  }
  if (first === "console") {
    return { view: "console" };
  }
  if (first === "channel") {
    const channelId = segments[1] ?? "";
    if (!channelId) {
      return { view: "chats" };
    }
    return { view: "channel", channelId };
  }
  if (first === "steward") {
    const slug = segments[1] || null;
    const chatId =
      segments[2] === "chat" && segments[3] ? segments[3] : null;
    return { view: "steward", slug, chatId, legacy: false };
  }

  // Legacy `/<slug>[/chat/<chatId>]` links remain readable for old bookmarks.
  const slug = first;
  const chatId =
    segments[1] === "chat" && segments[2] ? segments[2] : null;
  return { view: "steward", slug, chatId, legacy: true };
}

/**
 * Build an unencoded `subPath` suitable for
 * `useBbNavigate().toPluginPanel("steward", { subPath })`.
 */
export function buildStewardRoute(route: StewardAppRoute): string | undefined {
  switch (route.view) {
    case "root":
      return undefined;
    case "chats":
      return "chats";
    case "inbox":
      return route.tab === "needs_you" ? "inbox" : `inbox/${route.tab}`;
    case "routines":
      return route.mode === "calendar" ? "routines/calendar" : "routines";
    case "console":
      return "console";
    case "channel": {
      const channelId = route.channelId.trim();
      if (!channelId) return undefined;
      return `channel/${channelId}`;
    }
    case "steward": {
      const slug = route.slug?.trim();
      if (!slug) return undefined;
      const chatId = route.chatId?.trim();
      return chatId
        ? `steward/${slug}/chat/${chatId}`
        : `steward/${slug}`;
    }
  }
}

export function isStewardTopLevelRoute(route: StewardAppRoute): boolean {
  return (
    route.view === "chats" ||
    route.view === "inbox" ||
    route.view === "routines" ||
    route.view === "console"
  );
}

export function isStewardSecondaryRoute(route: StewardAppRoute): boolean {
  return route.view === "steward" || route.view === "channel";
}

export function normalizeStewardTopLevelRoute(
  route: StewardAppRoute,
): StewardAppRoute | null {
  if (route.view === "inbox") {
    return { view: "inbox", tab: route.tab };
  }
  if (route.view === "routines") {
    return { view: "routines", mode: route.mode };
  }
  if (route.view === "chats" || route.view === "console") {
    return route;
  }
  return null;
}

export function stewardRoutesEqual(
  a: StewardAppRoute,
  b: StewardAppRoute,
): boolean {
  if (a.view !== b.view) return false;
  switch (a.view) {
    case "root":
    case "chats":
    case "console":
      return true;
    case "inbox":
      return b.view === "inbox" && a.tab === b.tab;
    case "routines":
      return b.view === "routines" && a.mode === b.mode;
    case "steward":
      return (
        b.view === "steward" &&
        a.slug === b.slug &&
        a.chatId === b.chatId
      );
    case "channel":
      return b.view === "channel" && a.channelId === b.channelId;
  }
}

/**
 * Legacy two-field steward target parser kept for existing cards/headers and
 * backward-compatible callers. New code should prefer `parseStewardRoute`.
 */
export function parseStewardSubPath(subPath: string | null | undefined): StewardRoute {
  const segments = splitStewardSegments(subPath);
  const first = segments[0];
  if (!first) {
    return { slug: null, chatId: null };
  }
  if (first === "steward") {
    const slug = segments[1] || null;
    if (!slug) return { slug: null, chatId: null };
    const chatId = segments[2] === "chat" && segments[3] ? segments[3] : null;
    return { slug, chatId };
  }
  if (isStewardReservedSegment(first)) {
    return { slug: null, chatId: null };
  }
  const slug = first;
  if (!slug) {
    return { slug: null, chatId: null };
  }
  if (segments[1] === "chat") {
    const chatId = segments[2] || null;
    return { slug, chatId };
  }
  return { slug, chatId: null };
}

/**
 * Build a canonical unencoded `subPath` (`steward/<slug>[/chat/<chatId>]`).
 * The `steward/` namespace prefix guarantees that slugs equal to a reserved
 * top-level segment (e.g. pure-CJK names fall back to slug `"steward"`) never
 * collide with global views or get mistaken for a chat id.
 *
 * Segments stay unencoded because `useBbNavigate().toPluginPanel("steward",
 * { subPath })` encodes each `/`-separated segment itself.
 */
export function buildStewardSubPath(route: {
  readonly slug: string | null;
  readonly chatId?: string | null;
}): string | undefined {
  const slug = route.slug?.trim();
  if (!slug) return undefined;
  const chatId = route.chatId?.trim();
  return buildStewardRoute({
    view: "steward",
    slug,
    chatId: chatId || null,
    legacy: false,
  });
}

export function isSameStewardRoute(a: StewardRoute, b: StewardRoute): boolean {
  return a.slug === b.slug && a.chatId === b.chatId;
}
