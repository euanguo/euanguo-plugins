/**
 * Shared Zod schemas and inferred DTO types for Harbor settings and preferences.
 */
import { z } from "zod";
import {
  AGENT_ACCESS_TIERS,
  CHILD_EXPANSION_OPTIONS,
  DEFAULT_FEATURE_BASE_BRANCH,
  DEFAULT_FEATURE_BRANCH_TEMPLATE,
  DEFAULT_PAGE_SIZE,
  DIFF_DISPLAY_MODES,
  FEATURE_ROW_ICON_OPTIONS,
  FEATURES_SURFACE_MODES,
  HEADER_WORKSPACE_TABS_OPTIONS,
  HOST_BADGE_SCOPES,
  HOST_BADGE_STYLES,
  MAX_FEATURE_TEMPLATE_LENGTH,
  MAX_PAGE_SIZE,
  MIN_PAGE_SIZE,
  ORGANIZATION_MODES,
  PALETTE_PRESET_OPTIONS,
  PROJECT_BADGE_DISPLAY_OPTIONS,
  PROJECT_SORT_MODES,
  SCOPE_STRIP_MODES,
  SIDEBAR_MODES,
  SIDEBAR_PRESET_IDS,
  SIDEBAR_TEXT_SIZE_OPTIONS,
  THREAD_SORT_MODES,
  WORKSPACE_ACTIONS_VISIBILITIES,
  WORKSPACE_GLYPH_MODES,
  BOT_STATUS_DISPLAY_MODES,
  WORKSPACE_META_ALIGN_OPTIONS,
  WORKSPACE_OWNERSHIP_OPTIONS,
  WORKSPACE_ROW_LAYOUT_OPTIONS,
  WORKTREE_GROUPING_OPTIONS,
  WORKTREE_LABEL_OPTIONS,
  WORKTREE_SORT_MODES,
} from "../domain/constants.ts";
import { featureStateSchema } from "./feature.ts";
import { groupIconSchema } from "./sidebar.ts";
import {
  storedSidebarRowLayoutSchema,
  type StoredSidebarRowLayout,
} from "./thread-row-layout.ts";
import {
  storedSidebarSectionLayoutSchema,
  type StoredSidebarSectionLayout,
} from "./sidebar-section-layout.ts";

export {
  AGENT_ACCESS_TIERS,
  CHILD_EXPANSION_OPTIONS,
  DEFAULT_FEATURE_BASE_BRANCH,
  DEFAULT_FEATURE_BRANCH_TEMPLATE,
  DEFAULT_PAGE_SIZE,
  DIFF_DISPLAY_MODES,
  FEATURE_ROW_ICON_OPTIONS,
  FEATURES_SURFACE_MODES,
  HEADER_WORKSPACE_TABS_OPTIONS,
  HOST_BADGE_SCOPES,
  HOST_BADGE_STYLES,
  MAX_FEATURE_TEMPLATE_LENGTH,
  MAX_PAGE_SIZE,
  MIN_PAGE_SIZE,
  ORGANIZATION_MODES,
  PALETTE_PRESET_OPTIONS,
  PROJECT_BADGE_DISPLAY_OPTIONS,
  PROJECT_SORT_MODES,
  SCOPE_STRIP_MODES,
  SIDEBAR_MODES,
  SIDEBAR_PRESET_IDS,
  SIDEBAR_TEXT_SIZE_OPTIONS,
  THREAD_SORT_MODES,
  WORKSPACE_ACTIONS_VISIBILITIES,
  WORKSPACE_GLYPH_MODES,
  BOT_STATUS_DISPLAY_MODES,
  WORKSPACE_META_ALIGN_OPTIONS,
  WORKSPACE_OWNERSHIP_OPTIONS,
  WORKSPACE_ROW_LAYOUT_OPTIONS,
  WORKTREE_GROUPING_OPTIONS,
  WORKTREE_LABEL_OPTIONS,
  WORKTREE_SORT_MODES,
  type StoredSidebarRowLayout,
  type StoredSidebarSectionLayout,
};

export const agentAccessTierSchema = z.enum(AGENT_ACCESS_TIERS);
export type AgentAccessTier = z.infer<typeof agentAccessTierSchema>;

export type PalettePreset = (typeof PALETTE_PRESET_OPTIONS)[number];
export type SidebarTextSize = (typeof SIDEBAR_TEXT_SIZE_OPTIONS)[number];
export type FeaturesSurfaceMode = (typeof FEATURES_SURFACE_MODES)[number];
export type WorktreeLabelOption = (typeof WORKTREE_LABEL_OPTIONS)[number];
export type ChildExpansionOption = (typeof CHILD_EXPANSION_OPTIONS)[number];
export type ProjectBadgeDisplayMode = (typeof PROJECT_BADGE_DISPLAY_OPTIONS)[number];
export type HeaderWorkspaceTabsMode = (typeof HEADER_WORKSPACE_TABS_OPTIONS)[number];
export type WorkspaceOwnershipMode =
  (typeof WORKSPACE_OWNERSHIP_OPTIONS)[number];
export type HostBadgeScope = (typeof HOST_BADGE_SCOPES)[number];
export type HostBadgeStyle = (typeof HOST_BADGE_STYLES)[number];
export type WorkspaceRowLayoutMode =
  (typeof WORKSPACE_ROW_LAYOUT_OPTIONS)[number];
export type WorkspaceMetaAlign = (typeof WORKSPACE_META_ALIGN_OPTIONS)[number];
export type WorkspaceGlyphMode = (typeof WORKSPACE_GLYPH_MODES)[number];
export type WorkspaceActionsVisibility =
  (typeof WORKSPACE_ACTIONS_VISIBILITIES)[number];
export type DiffDisplayMode = (typeof DIFF_DISPLAY_MODES)[number];
export type WorktreeGroupingMode = (typeof WORKTREE_GROUPING_OPTIONS)[number];
export type SidebarPresetId = (typeof SIDEBAR_PRESET_IDS)[number];

export type ProjectSortMode = (typeof PROJECT_SORT_MODES)[number];
export type ThreadSortMode = (typeof THREAD_SORT_MODES)[number];
export type WorktreeSortMode = (typeof WORKTREE_SORT_MODES)[number];
export type OrganizationMode = (typeof ORGANIZATION_MODES)[number];
export type SidebarMode = (typeof SIDEBAR_MODES)[number];
export type ScopeStripMode = (typeof SCOPE_STRIP_MODES)[number];

export type FeatureRowIcon = (typeof FEATURE_ROW_ICON_OPTIONS)[number];

const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/u;

export const appearanceSchema = z.object({
  palettePreset: z.enum(PALETTE_PRESET_OPTIONS).default("Default"),
  sidebarTextSize: z.enum(SIDEBAR_TEXT_SIZE_OPTIONS).default("default"),
  sidebarRowLayout: storedSidebarRowLayoutSchema.default({}),
  sidebarSectionLayout: storedSidebarSectionLayoutSchema.default({}),
  worktreeLabel: z.enum(WORKTREE_LABEL_OPTIONS).default("alias-over-branch"),
  defaultChildExpansion: z.enum(CHILD_EXPANSION_OPTIONS).default("expanded"),
  showQuickActions: z.boolean().default(true),
  pageSize: z
    .number()
    .int()
    .min(MIN_PAGE_SIZE)
    .max(MAX_PAGE_SIZE)
    .default(DEFAULT_PAGE_SIZE),
  autoProjectIcons: z.boolean().default(true),
  workspaceOwnership: z
    .enum(WORKSPACE_OWNERSHIP_OPTIONS)
    .default("filesystem"),
  showTitleAttention: z.boolean().default(false),
  showUnregisteredWorktrees: z.boolean().default(false),
  groupByRepository: z.boolean().default(false),
  featureBranchTemplate: z
    .string()
    .trim()
    .min(1)
    .max(MAX_FEATURE_TEMPLATE_LENGTH)
    .refine((value) => !CONTROL_CHAR_PATTERN.test(value), {
      message: "Branch template contains control characters.",
    })
    .default(DEFAULT_FEATURE_BRANCH_TEMPLATE),
  featureDefaultBase: z
    .string()
    .trim()
    .max(MAX_FEATURE_TEMPLATE_LENGTH)
    .refine((value) => !CONTROL_CHAR_PATTERN.test(value), {
      message: "Base branch contains control characters.",
    })
    .default(DEFAULT_FEATURE_BASE_BRANCH),
  featureRowShowRepoCount: z.boolean().default(true),
  featureRowShowNewThread: z.boolean().default(true),
  featureRowShowHub: z.boolean().default(true),
  featureRowShowDisclosure: z.boolean().default(true),
  worktreeGrouping: z.enum(WORKTREE_GROUPING_OPTIONS).default("flat"),
  showBulkSelectButton: z.boolean().default(true),
  showGroupManageButton: z.boolean().default(true),
  hideAllGroupTabWhenGrouped: z.boolean().default(false),
  headerWorkspaceTabs: z.enum(HEADER_WORKSPACE_TABS_OPTIONS).default("auto"),
  enableHoverPreview: z.boolean().default(true),
  showGroupHeaders: z.boolean().default(true),
  groupShowIcon: z.boolean().default(true),
  groupShowRollup: z.boolean().default(true),
  projectBadgeDisplay: z.enum(PROJECT_BADGE_DISPLAY_OPTIONS).default("icon"),
  projectShowRollup: z.boolean().default(true),
  projectShowQuickActions: z.boolean().default(true),
  showInactiveWorktrees: z.boolean().default(true),
  showFeatureLinkRow: z.boolean().default(true),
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
  workspaceShowThreadCount: z.boolean().default(true),
  workspaceShowPullRequest: z.boolean().default(true),
  workspaceShowDiff: z.boolean().default(true),
  workspaceShowLastActive: z.boolean().default(true),
  workspaceShowConflict: z.boolean().default(true),
  diffDisplayMode: z.enum(DIFF_DISPLAY_MODES).default("full"),
  dedupeWorktreeRows: z.boolean().default(true),
});

export type AppearanceValues = z.infer<typeof appearanceSchema>;
export type AppearanceKey = keyof AppearanceValues;

/**
 * A patch carries only the keys the caller actually set.
 *
 * `appearanceSchema.partial()` is not enough: every field has `.default()`, so
 * parsing `{ featureRowShowHub: false }` fills every other field with its
 * default. The server then writes that whole record back, undoing an earlier
 * icon toggle (and silently resetting unrelated appearance settings). Strip the
 * defaults before making the shape optional.
 */
const APPEARANCE_PATCH_SHAPE = Object.fromEntries(
  Object.entries(appearanceSchema.shape).map(([key, field]) => [
    key,
    (field instanceof z.ZodDefault ? field.removeDefault() : field).optional(),
  ]),
) as unknown as {
  [K in keyof AppearanceValues]: z.ZodOptional<z.ZodType<AppearanceValues[K]>>
};

export const appearancePatchSchema = z.object(APPEARANCE_PATCH_SHAPE);

export const projectSortSchema = z.enum(PROJECT_SORT_MODES);
export const threadSortSchema = z.enum(THREAD_SORT_MODES);
export const worktreeSortSchema = z.enum(WORKTREE_SORT_MODES);
export const organizationModeSchema = z.enum(ORGANIZATION_MODES);
export const sidebarModeSchema = z.enum(SIDEBAR_MODES);
export const scopeStripModeSchema = z.enum(SCOPE_STRIP_MODES);

export const viewPreferencesSchema = z.object({
  projectSort: projectSortSchema,
  threadSort: threadSortSchema,
  worktreeSort: worktreeSortSchema,
  organizationMode: organizationModeSchema,
  sidebarMode: sidebarModeSchema,
  scopeStrip: scopeStripModeSchema,
});

export type ViewPreferencesSnapshot = Readonly<
  z.infer<typeof viewPreferencesSchema>
>;

const countSchema = z.number().int().nonnegative();

export const nestMigrationCountsSchema = z.object({
  groups: countSchema,
  memberships: countSchema,
  manualOrders: countSchema,
  badgeColors: countSchema,
  lifecycle: countSchema,
  features: countSchema,
  featureBranches: countSchema,
  featureAdoptions: countSchema,
  featureBriefs: countSchema,
  featureDecisions: countSchema,
  featureRefs: countSchema,
});
export type NestMigrationCounts = Readonly<
  z.infer<typeof nestMigrationCountsSchema>
>;

export const nestMigrationGroupPreviewSchema = z.object({
  id: z.string(),
  name: z.string(),
  icon: groupIconSchema,
  memberCount: countSchema,
  alreadyExists: z.boolean(),
  willImport: z.boolean(),
});
export type NestMigrationGroupPreview = Readonly<
  z.infer<typeof nestMigrationGroupPreviewSchema>
>;

export const nestMigrationFeaturePreviewSchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  state: featureStateSchema,
  rootPath: z.string().nullable(),
  branchCount: countSchema,
  decisionCount: countSchema,
  refCount: countSchema,
  hasBrief: z.boolean(),
  alreadyExists: z.boolean(),
  willImport: z.boolean(),
});
export type NestMigrationFeaturePreview = Readonly<
  z.infer<typeof nestMigrationFeaturePreviewSchema>
>;

export const nestMigrationPreviewSchema = z.object({
  sourceFound: z.boolean(),
  sourcePath: z.string().nullable(),
  tipDismissed: z.boolean(),
  migratedBefore: z.boolean(),
  hasPendingData: z.boolean(),
  showTip: z.boolean(),
  pending: nestMigrationCountsSchema,
  existing: nestMigrationCountsSchema,
  groups: z.array(nestMigrationGroupPreviewSchema).readonly(),
  features: z.array(nestMigrationFeaturePreviewSchema).readonly(),
});
export type NestMigrationPreview = Readonly<
  z.infer<typeof nestMigrationPreviewSchema>
>;

export const nestMigrationApplyInputSchema = z.object({
  includeGroups: z.boolean().default(true),
  includeFeatures: z.boolean().default(true),
  includeExtras: z.boolean().default(true),
});
export type NestMigrationApplyInput = z.infer<
  typeof nestMigrationApplyInputSchema
>;

export const nestMigrationApplyResultSchema = z.object({
  status: z.enum([
    "migrated",
    "source-missing",
    "nothing-to-migrate",
    "skipped-error",
  ]),
  imported: nestMigrationCountsSchema,
  preview: nestMigrationPreviewSchema,
});
export type NestMigrationApplyResult = Readonly<
  z.infer<typeof nestMigrationApplyResultSchema>
>;
