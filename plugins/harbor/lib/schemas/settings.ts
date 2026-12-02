/**
 * Shared Zod schemas and inferred DTO types for Harbor settings and preferences.
 */
import { z } from "zod";
import { featureStateSchema } from "./feature.ts";
import { groupIconSchema } from "./sidebar.ts";

export const AGENT_ACCESS_TIERS = ["off", "read-only", "full"] as const;
export const agentAccessTierSchema = z.enum(AGENT_ACCESS_TIERS);
export type AgentAccessTier = z.infer<typeof agentAccessTierSchema>;

export const PALETTE_PRESET_OPTIONS = [
  "Default",
  "High contrast",
  "Colorblind-friendly",
] as const;
export const ROW_DENSITY_OPTIONS = ["compact", "detailed"] as const;
export const SIDEBAR_TEXT_SIZE_OPTIONS = ["compact", "default", "large"] as const;
export const STATUS_DISPLAY_OPTIONS = ["dot", "icon", "off"] as const;
export const ROW_STATUS_LABEL_MODES = ["smart", "always", "off"] as const;
export const FEATURES_SURFACE_MODES = ["auto", "always", "off"] as const;
export const WORKTREE_LABEL_OPTIONS = [
  "alias-over-branch",
  "alias-and-branch",
  "branch-only",
] as const;
export const CHILD_EXPANSION_OPTIONS = ["expanded", "collapsed"] as const;
export const CHILD_THREAD_DISPLAY_OPTIONS = ["tree", "chip-only", "off"] as const;
export const PROJECT_BADGE_DISPLAY_OPTIONS = ["icon", "swatch", "dot", "off"] as const;
export const HEADER_WORKSPACE_TABS_OPTIONS = ["auto", "always", "off"] as const;
export const WORKSPACE_OWNERSHIP_OPTIONS = ["filesystem", "claimed"] as const;

export const PROJECT_SORT_MODES = [
  "manual",
  "name-asc",
  "name-desc",
  "threads-desc",
  "updated-desc",
  "status",
] as const;
export const THREAD_SORT_MODES = [
  "manual",
  "created-desc",
  "created-asc",
  "updated-desc",
  "updated-asc",
  "attention-desc",
  "name-asc",
  "status",
] as const;
export const WORKTREE_SORT_MODES = [
  "manual",
  "name-asc",
  "updated-desc",
  "threads-desc",
  "status",
] as const;
export const ORGANIZATION_MODES = ["project", "machine"] as const;
export const SIDEBAR_MODES = ["threads", "workspaces", "focus"] as const;
export const SCOPE_STRIP_MODES = ["auto", "labels"] as const;
export const WORKTREE_GROUPING_OPTIONS = ["multi-only", "always", "flat"] as const;
export const HOST_BADGE_MODES = ["off", "remote-only", "always"] as const;
export const SIDEBAR_PRESET_IDS = [
  "work-cockpit",
  "dual-host-focus",
  "minimal-inbox",
  "ultra-zen",
] as const;

export type PalettePreset = (typeof PALETTE_PRESET_OPTIONS)[number];
export type RowDensity = (typeof ROW_DENSITY_OPTIONS)[number];
export type SidebarTextSize = (typeof SIDEBAR_TEXT_SIZE_OPTIONS)[number];
export type StatusDisplay = (typeof STATUS_DISPLAY_OPTIONS)[number];
export type RowStatusLabelMode = (typeof ROW_STATUS_LABEL_MODES)[number];
export type FeaturesSurfaceMode = (typeof FEATURES_SURFACE_MODES)[number];
export type WorktreeLabelOption = (typeof WORKTREE_LABEL_OPTIONS)[number];
export type ChildExpansionOption = (typeof CHILD_EXPANSION_OPTIONS)[number];
export type ChildThreadDisplayMode = (typeof CHILD_THREAD_DISPLAY_OPTIONS)[number];
export type ProjectBadgeDisplayMode = (typeof PROJECT_BADGE_DISPLAY_OPTIONS)[number];
export type HeaderWorkspaceTabsMode = (typeof HEADER_WORKSPACE_TABS_OPTIONS)[number];
export type WorkspaceOwnershipMode =
  (typeof WORKSPACE_OWNERSHIP_OPTIONS)[number];
export type WorktreeGroupingMode = (typeof WORKTREE_GROUPING_OPTIONS)[number];
export type HostBadgeMode = (typeof HOST_BADGE_MODES)[number];
export type SidebarPresetId = (typeof SIDEBAR_PRESET_IDS)[number];

export type ProjectSortMode = (typeof PROJECT_SORT_MODES)[number];
export type ThreadSortMode = (typeof THREAD_SORT_MODES)[number];
export type WorktreeSortMode = (typeof WORKTREE_SORT_MODES)[number];
export type OrganizationMode = (typeof ORGANIZATION_MODES)[number];
export type SidebarMode = (typeof SIDEBAR_MODES)[number];
export type ScopeStripMode = (typeof SCOPE_STRIP_MODES)[number];

export const FEATURE_ROW_ICON_OPTIONS = [
  "repoCount",
  "newThread",
  "hub",
  "disclosure",
] as const;
export type FeatureRowIcon = (typeof FEATURE_ROW_ICON_OPTIONS)[number];

export const DEFAULT_PAGE_SIZE = 5;
export const MIN_PAGE_SIZE = 1;
export const MAX_PAGE_SIZE = 100;
export const DEFAULT_FEATURE_BRANCH_TEMPLATE = "feat/{slug}";
export const DEFAULT_FEATURE_BASE_BRANCH = "";
export const MAX_FEATURE_TEMPLATE_LENGTH = 200;

const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/u;

/** Accepts legacy booleans (`true` -> `"always"`, `false` -> `"off"`) cleanly. */
export const featuresSurfaceModeSchema = z.preprocess(
  (value) => (value === true ? "always" : value === false ? "off" : value),
  z.enum(FEATURES_SURFACE_MODES),
);

export const appearanceSchema = z.object({
  palettePreset: z.enum(PALETTE_PRESET_OPTIONS).default("Default"),
  rowDensity: z.enum(ROW_DENSITY_OPTIONS).default("detailed"),
  sidebarTextSize: z.enum(SIDEBAR_TEXT_SIZE_OPTIONS).default("default"),
  statusDisplay: z.enum(STATUS_DISPLAY_OPTIONS).default("dot"),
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
  showFeaturesSurface: featuresSurfaceModeSchema.default("always"),
  showGroupTabs: z.boolean().default(true),
  worktreeGrouping: z.enum(WORKTREE_GROUPING_OPTIONS).default("multi-only"),
  showPinnedSection: z.boolean().default(true),
  showWorkingSection: z.boolean().default(false),
  showParkedShelves: z.boolean().default(true),
  rowHostDisplay: z.enum(HOST_BADGE_MODES).default("remote-only"),
  rowShowBranch: z.boolean().default(true),
  rowShowDiffCounts: z.boolean().default(true),
  rowShowPullRequest: z.boolean().default(true),
  rowShowProvider: z.boolean().default(true),
  rowShowTime: z.boolean().default(true),
  rowStatusLabel: z.enum(ROW_STATUS_LABEL_MODES).default("smart"),
  rowShowProjectBadge: z.boolean().default(true),
  showModeSwitcher: z.boolean().default(true),
  showBulkSelectButton: z.boolean().default(true),
  showGroupManageButton: z.boolean().default(true),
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
  workspaceShowThreadCount: z.boolean().default(true),
  workspaceShowQuickActions: z.boolean().default(true),
  rowShowSubagents: z.boolean().default(true),
  rowShowChildThreads: z.enum(CHILD_THREAD_DISPLAY_OPTIONS).default("tree"),
  rowShowPinBadge: z.boolean().default(true),
  rowShowConflictBadge: z.boolean().default(true),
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
