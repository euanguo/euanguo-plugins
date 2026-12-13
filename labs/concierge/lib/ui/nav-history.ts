import {
  readStorageJson,
  writeStorageJson,
} from "../../hooks/use-local-storage-state.ts";
import {
  type ConciergeRoute,
  isTopLevelRoute,
  normalizeRoute,
  routesEqual,
} from "./subpath.ts";

export type LastDesktopTarget =
  | { readonly view: "agent"; readonly agentId: string }
  | { readonly view: "channel"; readonly channelId: string };

export const MAX_NAV_ORIGIN_DEPTH = 20;
export const LAST_DESKTOP_TARGET_KEY = "concierge.lastDesktopTarget";

const navOriginStack: ConciergeRoute[] = [];
let activeRoute: ConciergeRoute = { view: "chats" };

export function getActiveConciergeRoute(): ConciergeRoute {
  return activeRoute;
}

export function setActiveConciergeRoute(route: ConciergeRoute): void {
  activeRoute = normalizeRoute(route);
}

export function pushNavOrigin(route: ConciergeRoute): void {
  if (!isTopLevelRoute(route)) return;
  const normalized = normalizeRoute(route);
  const top = navOriginStack[navOriginStack.length - 1];
  if (top && routesEqual(top, normalized)) return;
  navOriginStack.push(normalized);
  if (navOriginStack.length > MAX_NAV_ORIGIN_DEPTH) {
    navOriginStack.splice(0, navOriginStack.length - MAX_NAV_ORIGIN_DEPTH);
  }
}

export function popNavOrigin(
  fallback: ConciergeRoute = { view: "chats" },
): ConciergeRoute {
  const popped = navOriginStack.pop();
  return popped ?? normalizeRoute(fallback);
}

export function peekNavOrigin(): ConciergeRoute | null {
  return navOriginStack[navOriginStack.length - 1] ?? null;
}

export function resetNavHistoryForTests(): void {
  navOriginStack.length = 0;
  activeRoute = { view: "chats" };
}

export function recordLastDesktopTarget(
  route: ConciergeRoute,
  storage?: Storage | null,
): void {
  if (route.view !== "agent" && route.view !== "channel") return;
  const payload: LastDesktopTarget =
    route.view === "agent"
      ? { view: "agent", agentId: route.agentId }
      : { view: "channel", channelId: route.channelId };
  writeStorageJson(LAST_DESKTOP_TARGET_KEY, payload, storage);
}

export function readLastDesktopTarget(
  storage?: Storage | null,
): LastDesktopTarget | null {
  const raw = readStorageJson<unknown>(LAST_DESKTOP_TARGET_KEY, null, storage);
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as Record<string, unknown>;
  if (candidate.view === "agent" && typeof candidate.agentId === "string" && candidate.agentId) {
    return { view: "agent", agentId: candidate.agentId };
  }
  if (candidate.view === "channel" && typeof candidate.channelId === "string" && candidate.channelId) {
    return { view: "channel", channelId: candidate.channelId };
  }
  return null;
}
