import { z } from "zod";
import {
  SIDEBAR_ROW_COLLAPSIBLE_LINES,
  SIDEBAR_ROW_ITEM_FORMS,
  SIDEBAR_ROW_ITEM_IDS,
  SIDEBAR_ROW_LINES,
  type SidebarRowCollapsibleLine,
  type SidebarRowItemForm,
  type SidebarRowItemId,
  type SidebarRowLine,
} from "../domain/constants.ts";

export {
  SIDEBAR_ROW_COLLAPSIBLE_LINES,
  SIDEBAR_ROW_ITEM_FORMS,
  SIDEBAR_ROW_ITEM_IDS,
  SIDEBAR_ROW_LINES,
  type SidebarRowCollapsibleLine,
  type SidebarRowItemForm,
  type SidebarRowItemId,
  type SidebarRowLine,
};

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
