/**
 * Zod schemas and DTO types for user-created sidebar building-block presets.
 *
 * Presets snapshot visual & structural blocks (mode, shell chrome, hierarchy
 * headers, and row elements) plus optional sort/organization order while leaving
 * accessibility (`palettePreset`) and workspace/template settings intact.
 */
import { z } from "zod";
import {
  CHILD_EXPANSION_OPTIONS,
  CHILD_THREAD_DISPLAY_OPTIONS,
  HEADER_WORKSPACE_TABS_OPTIONS,
  HOST_BADGE_MODES,
  PROJECT_BADGE_DISPLAY_OPTIONS,
  ROW_DENSITY_OPTIONS,
  ROW_STATUS_LABEL_MODES,
  SIDEBAR_PRESET_IDS,
  SIDEBAR_TEXT_SIZE_OPTIONS,
  STATUS_DISPLAY_OPTIONS,
  WORKTREE_GROUPING_OPTIONS,
  WORKTREE_LABEL_OPTIONS,
  featuresSurfaceModeSchema,
  organizationModeSchema,
  projectSortSchema,
  scopeStripModeSchema,
  sidebarModeSchema,
  threadSortSchema,
  worktreeSortSchema,
} from "./settings.ts";

export const MAX_SIDEBAR_PRESETS = 24;
export const MAX_SIDEBAR_PRESET_ID_LENGTH = 64;
export const MAX_SIDEBAR_PRESET_NAME_LENGTH = 40;
export const MAX_SIDEBAR_PRESET_DESCRIPTION_LENGTH = 120;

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
  rowDensity: z.enum(ROW_DENSITY_OPTIONS),
  sidebarTextSize: z.enum(SIDEBAR_TEXT_SIZE_OPTIONS).default("default"),
  statusDisplay: z.enum(STATUS_DISPLAY_OPTIONS),
  worktreeLabel: z.enum(WORKTREE_LABEL_OPTIONS),
  defaultChildExpansion: z.enum(CHILD_EXPANSION_OPTIONS),
  showQuickActions: z.boolean(),
  featureRowShowRepoCount: z.boolean(),
  featureRowShowNewThread: z.boolean(),
  featureRowShowHub: z.boolean(),
  featureRowShowDisclosure: z.boolean(),
  showFeaturesSurface: featuresSurfaceModeSchema,
  showGroupTabs: z.boolean(),
  worktreeGrouping: z.enum(WORKTREE_GROUPING_OPTIONS),
  showPinnedSection: z.boolean(),
  showWorkingSection: z.boolean(),
  showParkedShelves: z.boolean(),
  rowHostDisplay: z.enum(HOST_BADGE_MODES),
  rowShowBranch: z.boolean(),
  rowShowDiffCounts: z.boolean(),
  rowShowPullRequest: z.boolean(),
  rowShowProvider: z.boolean(),
  rowShowTime: z.boolean(),
  rowStatusLabel: z.enum(ROW_STATUS_LABEL_MODES).default("smart"),
  rowShowProjectBadge: z.boolean(),
  showModeSwitcher: z.boolean(),
  showBulkSelectButton: z.boolean(),
  showGroupManageButton: z.boolean(),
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
  workspaceShowThreadCount: z.boolean(),
  workspaceShowQuickActions: z.boolean(),
  rowShowSubagents: z.boolean(),
  rowShowChildThreads: z.enum(CHILD_THREAD_DISPLAY_OPTIONS),
  rowShowPinBadge: z.boolean(),
  rowShowConflictBadge: z.boolean(),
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
