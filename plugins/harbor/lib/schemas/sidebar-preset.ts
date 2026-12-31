/**
 * Zod schemas and DTO types for user-created sidebar building-block presets.
 *
 * Presets snapshot visual & structural blocks (mode, shell chrome, hierarchy
 * headers, and row elements) plus optional sort/organization order while leaving
 * accessibility (`palettePreset`) and workspace/template settings intact.
 */
import { z } from "zod";
import {
  MAX_SIDEBAR_PRESET_DESCRIPTION_LENGTH,
  MAX_SIDEBAR_PRESET_ID_LENGTH,
  MAX_SIDEBAR_PRESET_NAME_LENGTH,
  SIDEBAR_PRESET_IDS,
  BOT_STATUS_DISPLAY_MODES,
  CHILD_EXPANSION_OPTIONS,
  DIFF_DISPLAY_MODES,
  HEADER_WORKSPACE_TABS_OPTIONS,
  HOST_BADGE_SCOPES,
  HOST_BADGE_STYLES,
  PROJECT_BADGE_DISPLAY_OPTIONS,
  SIDEBAR_TEXT_SIZE_OPTIONS,
  WORKSPACE_ACTIONS_VISIBILITIES,
  WORKSPACE_GLYPH_MODES,
  WORKSPACE_META_ALIGN_OPTIONS,
  WORKSPACE_ROW_LAYOUT_OPTIONS,
  WORKTREE_GROUPING_OPTIONS,
  WORKTREE_LABEL_OPTIONS,
} from "../domain/constants.ts";
import {
  organizationModeSchema,
  projectSortSchema,
  scopeStripModeSchema,
  sidebarModeSchema,
  threadSortSchema,
  worktreeSortSchema,
} from "./settings.ts";
import { storedSidebarRowLayoutSchema } from "./thread-row-layout.ts";
import { storedSidebarSectionLayoutSchema } from "./sidebar-section-layout.ts";

export {
  MAX_SIDEBAR_PRESET_DESCRIPTION_LENGTH,
  MAX_SIDEBAR_PRESET_ID_LENGTH,
  MAX_SIDEBAR_PRESET_NAME_LENGTH,
};
export const MAX_SIDEBAR_PRESETS = 24;

const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/u;
const RESERVED_BUILTIN_IDS = new Set<string>(SIDEBAR_PRESET_IDS);

export function validCustomPresetId(value: string): boolean {
  const trimmed = value.trim();
  return (
    trimmed.length > 0 &&
    trimmed.length <= MAX_SIDEBAR_PRESET_ID_LENGTH &&
    trimmed === value &&
    trimmed !== "__proto__" &&
    trimmed !== "constructor" &&
    trimmed !== "prototype" &&
    !RESERVED_BUILTIN_IDS.has(trimmed) &&
    !CONTROL_CHAR_PATTERN.test(trimmed)
  );
}

export const sidebarPresetAppearanceSchema = z.object({
  sidebarTextSize: z.enum(SIDEBAR_TEXT_SIZE_OPTIONS).default("default"),
  sidebarRowLayout: storedSidebarRowLayoutSchema.default({}),
  sidebarSectionLayout: storedSidebarSectionLayoutSchema.default({}),
  worktreeLabel: z.enum(WORKTREE_LABEL_OPTIONS),
  defaultChildExpansion: z.enum(CHILD_EXPANSION_OPTIONS),
  showQuickActions: z.boolean(),
  featureRowShowRepoCount: z.boolean(),
  featureRowShowNewThread: z.boolean(),
  featureRowShowHub: z.boolean(),
  featureRowShowDisclosure: z.boolean(),
  worktreeGrouping: z.enum(WORKTREE_GROUPING_OPTIONS),
  showBulkSelectButton: z.boolean(),
  showGroupManageButton: z.boolean(),
  hideAllGroupTabWhenGrouped: z.boolean().default(false),
  headerWorkspaceTabs: z.enum(HEADER_WORKSPACE_TABS_OPTIONS),
  enableHoverPreview: z.boolean(),
  showGroupHeaders: z.boolean(),
  groupShowIcon: z.boolean(),
  groupShowRollup: z.boolean(),
  projectBadgeDisplay: z.enum(PROJECT_BADGE_DISPLAY_OPTIONS),
  projectShowRollup: z.boolean(),
  projectShowQuickActions: z.boolean(),
  showInactiveWorktrees: z.boolean(),
  showFeatureLinkRow: z.boolean(),
  workspaceRowLayout: z.enum(WORKSPACE_ROW_LAYOUT_OPTIONS).default("two-line"),
  workspaceMetaAlign: z.enum(WORKSPACE_META_ALIGN_OPTIONS).default("spread"),
  workspaceGlyphMode: z.enum(WORKSPACE_GLYPH_MODES).default("separate"),
  botStatusDisplay: z.enum(BOT_STATUS_DISPLAY_MODES).default("badge"),
  workspaceActionsVisibility: z
    .enum(WORKSPACE_ACTIONS_VISIBILITIES)
    .default("always"),
  workspaceHostScope: z.enum(HOST_BADGE_SCOPES).default("remote-only"),
  workspaceHostStyle: z.enum(HOST_BADGE_STYLES).default("icon"),
  workspaceShowBranch: z.boolean().default(false),
  workspaceShowThreadCount: z.boolean(),
  workspaceShowPullRequest: z.boolean().default(true),
  workspaceShowDiff: z.boolean().default(true),
  workspaceShowLastActive: z.boolean().default(true),
  workspaceShowConflict: z.boolean().default(true),
  diffDisplayMode: z.enum(DIFF_DISPLAY_MODES).default("full"),
  dedupeWorktreeRows: z.boolean().default(true),
});

export type SidebarPresetAppearance = Readonly<
  z.infer<typeof sidebarPresetAppearanceSchema>
>;

export const sidebarPresetViewOrderSchema = z.object({
  projectSort: projectSortSchema,
  threadSort: threadSortSchema,
  worktreeSort: worktreeSortSchema,
  organizationMode: organizationModeSchema,
  scopeStrip: scopeStripModeSchema,
});

export type SidebarPresetViewOrder = Readonly<
  z.infer<typeof sidebarPresetViewOrderSchema>
>;

export const sidebarPresetSnapshotSchema = z.object({
  sidebarMode: sidebarModeSchema,
  blocks: sidebarPresetAppearanceSchema,
  viewOrder: sidebarPresetViewOrderSchema.nullable().default(null),
});

export type SidebarPresetSnapshot = Readonly<
  z.infer<typeof sidebarPresetSnapshotSchema>
>;

export const customPresetIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(MAX_SIDEBAR_PRESET_ID_LENGTH)
  .refine(validCustomPresetId, {
    message: "Invalid or reserved sidebar preset id.",
  });

export const customPresetNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(MAX_SIDEBAR_PRESET_NAME_LENGTH)
  .refine((value) => !CONTROL_CHAR_PATTERN.test(value), {
    message: "Preset name contains control characters.",
  });

export const customPresetDescriptionSchema = z
  .string()
  .trim()
  .max(MAX_SIDEBAR_PRESET_DESCRIPTION_LENGTH)
  .refine((value) => !CONTROL_CHAR_PATTERN.test(value), {
    message: "Preset description contains control characters.",
  });

export const userSidebarPresetSchema = z.object({
  id: customPresetIdSchema,
  name: customPresetNameSchema,
  description: customPresetDescriptionSchema.default(""),
  snapshot: sidebarPresetSnapshotSchema,
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
});

export type UserSidebarPreset = Readonly<z.infer<typeof userSidebarPresetSchema>>;

export const saveSidebarPresetInputSchema = z.object({
  id: customPresetIdSchema.optional(),
  name: customPresetNameSchema,
  description: customPresetDescriptionSchema.optional(),
  snapshot: sidebarPresetSnapshotSchema,
});

export type SaveSidebarPresetInput = z.infer<typeof saveSidebarPresetInputSchema>;

export const renameSidebarPresetInputSchema = z.object({
  id: customPresetIdSchema,
  name: customPresetNameSchema,
  description: customPresetDescriptionSchema.optional(),
});

export type RenameSidebarPresetInput = z.infer<
  typeof renameSidebarPresetInputSchema
>;

export const deleteSidebarPresetInputSchema = z.object({
  id: customPresetIdSchema,
});
