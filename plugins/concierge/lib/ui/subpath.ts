export const CONCIERGE_PANEL_PATH = "concierge";

export type ConciergeRoute =
  | { readonly view: "today" }
  | { readonly view: "tasks" }
  | { readonly view: "briefings" }
  | { readonly view: "routines" }
  | { readonly view: "usage" }
  | { readonly view: "agent"; readonly agentId: string }
  | { readonly view: "channel"; readonly channelId: string };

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

  if (parts.length === 0 || parts[0] === "today") {
    return { view: "today" };
  }
  if (parts[0] === "tasks") {
    return { view: "tasks" };
  }
  if (parts[0] === "briefings") {
    return { view: "briefings" };
  }
  if (parts[0] === "routines") {
    return { view: "routines" };
  }
  if (parts[0] === "usage") {
    return { view: "usage" };
  }
  if (parts[0] === "agent" && parts[1]) {
    return { view: "agent", agentId: parts[1] };
  }
  if (parts[0] === "channel" && parts[1]) {
    return { view: "channel", channelId: parts[1] };
  }
  return { view: "today" };
}

export function formatConciergeSubPath(route: ConciergeRoute): string {
  switch (route.view) {
    case "today":
      return "";
    case "tasks":
      return "tasks";
    case "briefings":
      return "briefings";
    case "routines":
      return "routines";
    case "usage":
      return "usage";
    case "agent":
      return `agent/${encodeURIComponent(route.agentId)}`;
    case "channel":
      return `channel/${encodeURIComponent(route.channelId)}`;
  }
}
