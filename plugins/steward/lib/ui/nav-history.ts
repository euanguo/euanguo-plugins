import {
  buildStewardRoute,
  isStewardTopLevelRoute,
  normalizeStewardTopLevelRoute,
  parseStewardRoute,
  stewardRoutesEqual,
  type StewardAppRoute,
} from "./route.ts";

export const MAX_NAV_SOURCE_DEPTH = 20;
export const LAST_VISITED_ROUTE_STORAGE_KEY = "steward.lastVisitedRoute";

const navSourceStack: StewardAppRoute[] = [];
let activeRoute: StewardAppRoute = { view: "root" };

export function getActiveStewardRoute(): StewardAppRoute {
  return activeRoute;
}

export function setActiveStewardRoute(route: StewardAppRoute): void {
  activeRoute = route;
}

function getDefaultStorage(): Storage | null {
  try {
    if (typeof localStorage === "undefined") return null;
    return localStorage;
  } catch {
    return null;
  }
}

function resolveStorage(storage?: Storage | null): Storage | null {
  return storage === undefined ? getDefaultStorage() : storage;
}

/**
 * Push the current top-level source view onto the LIFO stack before opening a
 * secondary route (steward chat or `#channel`). Adjacent duplicates are
 * collapsed and the stack is capped to keep history bounded.
 */
export function pushNavSource(route: StewardAppRoute): void {
  const normalized = normalizeStewardTopLevelRoute(route);
  if (!normalized) return;
  const top = navSourceStack[navSourceStack.length - 1];
  if (top && stewardRoutesEqual(top, normalized)) return;
  navSourceStack.push(normalized);
  if (navSourceStack.length > MAX_NAV_SOURCE_DEPTH) {
    navSourceStack.splice(0, navSourceStack.length - MAX_NAV_SOURCE_DEPTH);
  }
}

export function popNavSource(
  fallback: StewardAppRoute = { view: "chats" },
): StewardAppRoute {
  const popped = navSourceStack.pop();
  if (popped) return popped;
  const normalized = normalizeStewardTopLevelRoute(fallback);
  return normalized ?? { view: "chats" };
}

export function peekNavSource(): StewardAppRoute | null {
  return navSourceStack[navSourceStack.length - 1] ?? null;
}

export function clearNavSources(): void {
  navSourceStack.length = 0;
}

export function resetNavHistoryForTests(): void {
  navSourceStack.length = 0;
  activeRoute = { view: "root" };
}

/**
 * Persist the last desktop secondary destination (`steward/<slug>` or
 * `channel/<id>`) so the desktop root landing can restore it after restart.
 */
export function recordLastVisitedRoute(
  route: StewardAppRoute,
  storage?: Storage | null,
): void {
  if (route.view !== "steward" && route.view !== "channel") return;
  if (route.view === "steward" && !route.slug?.trim()) return;
  const subPath = buildStewardRoute(route);
  if (!subPath) return;
  const target = resolveStorage(storage);
  if (!target) return;
  try {
    target.setItem(
      LAST_VISITED_ROUTE_STORAGE_KEY,
      JSON.stringify({ subPath }),
    );
  } catch {
    // Ignore storage quota/privacy errors; restore is a convenience only.
  }
}

export function readLastVisitedRoute(
  storage?: Storage | null,
): StewardAppRoute | null {
  const target = resolveStorage(storage);
  if (!target) return null;
  let raw: string | null = null;
  try {
    raw = target.getItem(LAST_VISITED_ROUTE_STORAGE_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }
  const subPath = (parsed as Record<string, unknown>).subPath;
  if (typeof subPath !== "string" || !subPath.trim()) return null;
  const route = parseStewardRoute(subPath);
  if (route.view === "channel" && route.channelId) return route;
  if (route.view === "steward" && route.slug) return route;
  return null;
}

export function clearLastVisitedRoute(storage?: Storage | null): void {
  const target = resolveStorage(storage);
  if (!target) return;
  try {
    target.removeItem(LAST_VISITED_ROUTE_STORAGE_KEY);
  } catch {
    // Ignore storage errors.
  }
}

export function isTopLevelNavSource(route: StewardAppRoute): boolean {
  return isStewardTopLevelRoute(route);
}
