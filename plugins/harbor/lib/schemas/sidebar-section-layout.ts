import { z } from "zod";

export const SIDEBAR_SECTION_ZONES = [
  "top",
  "before",
  "after",
  "bottom",
  "hidden",
] as const;
export type SidebarSectionZone = (typeof SIDEBAR_SECTION_ZONES)[number];

export const SIDEBAR_SECTION_IDS = [
  "featuresSwitch",
  "pinned",
  "groupTabs",
  "working",
  "snoozed",
  "settled",
  "modeSwitcher",
] as const;
export type SidebarSectionId = (typeof SIDEBAR_SECTION_IDS)[number];

export const SIDEBAR_SECTION_FORMS = [
  "always",
  "auto",
  "all-groups",
  "active-group",
  "with-groups",
  "full",
  "compact",
] as const;
export type SidebarSectionForm = (typeof SIDEBAR_SECTION_FORMS)[number];

export const sidebarSectionZoneSchema = z.enum(SIDEBAR_SECTION_ZONES);

export const storedSidebarSectionLayoutSchema = z.object({
  top: z.array(z.string()).readonly().optional(),
  before: z.array(z.string()).readonly().optional(),
  after: z.array(z.string()).readonly().optional(),
  bottom: z.array(z.string()).readonly().optional(),
  hidden: z.array(z.string()).readonly().optional(),
});

export type StoredSidebarSectionLayout = Readonly<
  z.infer<typeof storedSidebarSectionLayoutSchema>
>;
