export const CONCIERGE_PANEL_PATH = "concierge";

export type InboxTab = "needs_you" | "running" | "briefings";
export type RoutinesTab = "schedules" | "sources";

export type ConciergeRoute =
  | { readonly view: "chats" }
  | { readonly view: "inbox"; readonly tab?: InboxTab }
  | { readonly view: "routines"; readonly tab?: RoutinesTab }
  | { readonly view: "console" }
  | { readonly view: "agent"; readonly agentId: string }
  | { readonly view: "channel"; readonly channelId: string };

export function isTopLevelRoute(route: ConciergeRoute): boolean {
  return (
    route.view === "chats" ||
    route.view === "inbox" ||
    route.view === "routines" ||
    route.view === "console"
  );
}

export function isRootSubPath(subPath: string): boolean {
  return subPath.split("/").every((segment) => segment.length === 0);
}

export function normalizeRoute(route: ConciergeRoute): ConciergeRoute {
  if (route.view === "inbox") {
    return { view: "inbox", tab: route.tab ?? "needs_you" };
  }
  if (route.view === "routines") {
    return { view: "routines", tab: route.tab ?? "schedules" };
  }
  return route;
}

export function routesEqual(a: ConciergeRoute, b: ConciergeRoute): boolean {
  const na = normalizeRoute(a);
  const nb = normalizeRoute(b);
  if (na.view !== nb.view) return false;
  switch (na.view) {
    case "chats":
    case "console":
      return true;
    case "inbox":
      return nb.view === "inbox" && na.tab === nb.tab;
    case "routines":
      return nb.view === "routines" && na.tab === nb.tab;
    case "agent":
      return nb.view === "agent" && na.agentId === nb.agentId;
    case "channel":
      return nb.view === "channel" && na.channelId === nb.channelId;
  }
}

export function parseConciergeSubPath(subPath: string): ConciergeRoute {
  const parts = subPath
    .split("/")
    .filter((segment) => segment.length > 0)
    .map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    });

  if (parts.length === 0 || parts[0] === "chats") {
    return { view: "chats" };
  }
  if (parts[0] === "inbox") {
    if (parts[1] === "running") {
      return { view: "inbox", tab: "running" };
    }
    if (parts[1] === "briefings") {
      return { view: "inbox", tab: "briefings" };
    }
    return { view: "inbox", tab: "needs_you" };
  }
  // Legacy top-level path aliases preserved for bookmarks and deep links
  if (parts[0] === "today" || parts[0] === "tasks") {
    return { view: "inbox", tab: "needs_you" };
  }
  if (parts[0] === "briefings") {
    return { view: "inbox", tab: "briefings" };
  }
  if (parts[0] === "routines") {
    if (parts[1] === "sources") {
      return { view: "routines", tab: "sources" };
    }
    return { view: "routines", tab: "schedules" };
  }
  if (parts[0] === "sources") {
    return { view: "routines", tab: "sources" };
  }
  if (parts[0] === "console" || parts[0] === "usage") {
    return { view: "console" };
  }
  if (parts[0] === "agent" && parts[1]) {
    return { view: "agent", agentId: parts[1] };
  }
  if (parts[0] === "channel" && parts[1]) {
    return { view: "channel", channelId: parts[1] };
  }
  return { view: "chats" };
}

export function formatConciergeSubPath(route: ConciergeRoute): string {
  switch (route.view) {
    case "chats":
      return "chats";
    case "inbox":
      if (route.tab === "running") return "inbox/running";
      if (route.tab === "briefings") return "inbox/briefings";
      return "inbox";
    case "routines":
      if (route.tab === "sources") return "routines/sources";
      return "routines";
    case "console":
      return "console";
    case "agent":
      return `agent/${encodeURIComponent(route.agentId)}`;
    case "channel":
      return `channel/${encodeURIComponent(route.channelId)}`;
  }
}
