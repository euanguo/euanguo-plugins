import { z } from "zod";

export const SIDEBAR_ROW_LINES = ["top", "middle", "bottom", "hidden"] as const;
export type SidebarRowLine = (typeof SIDEBAR_ROW_LINES)[number];

export const SIDEBAR_ROW_COLLAPSIBLE_LINES = ["middle", "bottom"] as const;
export type SidebarRowCollapsibleLine =
  (typeof SIDEBAR_ROW_COLLAPSIBLE_LINES)[number];

export const SIDEBAR_ROW_ITEM_IDS = [
  "status",
  "title",
  "project",
  "branch",
  "host",
  "diff",
  "pullRequest",
  "subagents",
  "children",
  "provider",
  "pin",
  "conflict",
  "time",
  "spacer",
] as const;
export type SidebarRowItemId = (typeof SIDEBAR_ROW_ITEM_IDS)[number];

export const SIDEBAR_ROW_ITEM_FORMS = [
  "dot",
  "icon",
  "truncate",
  "wrap",
  "cross-project",
  "always",
  "wide",
  "compact",
  "remote",
  "tree",
  "chip",
  "smart",
  "time-only",
] as const;
export type SidebarRowItemForm = (typeof SIDEBAR_ROW_ITEM_FORMS)[number];

export const sidebarRowLineSchema = z.enum(SIDEBAR_ROW_LINES);
export const sidebarRowCollapsibleLineSchema = z.enum(
  SIDEBAR_ROW_COLLAPSIBLE_LINES,
);

export const storedSidebarRowLayoutSchema = z.object({
  top: z.array(z.string()).readonly().optional(),
  middle: z.array(z.string()).readonly().optional(),
  bottom: z.array(z.string()).readonly().optional(),
  hidden: z.array(z.string()).readonly().optional(),
  keep: z.array(sidebarRowCollapsibleLineSchema).readonly().optional(),
});

export type StoredSidebarRowLayout = Readonly<
  z.infer<typeof storedSidebarRowLayoutSchema>
>;
