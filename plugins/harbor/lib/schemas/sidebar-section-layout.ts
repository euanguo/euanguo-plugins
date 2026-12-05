import { z } from "zod";
import {
  SIDEBAR_SECTION_FORMS,
  SIDEBAR_SECTION_IDS,
  SIDEBAR_SECTION_ZONES,
  type SidebarSectionForm,
  type SidebarSectionId,
  type SidebarSectionZone,
} from "../domain/constants.ts";

export {
  SIDEBAR_SECTION_FORMS,
  SIDEBAR_SECTION_IDS,
  SIDEBAR_SECTION_ZONES,
  type SidebarSectionForm,
  type SidebarSectionId,
  type SidebarSectionZone,
};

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
