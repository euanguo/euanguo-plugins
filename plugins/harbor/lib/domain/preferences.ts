import {
  CHILD_EXPANSION_OPTIONS,
  DEFAULT_FEATURE_BASE_BRANCH,
  DEFAULT_FEATURE_BRANCH_TEMPLATE,
  DIFF_DISPLAY_MODES,
  DIFF_MAJOR_THRESHOLD,
  FEATURE_ROW_ICON_OPTIONS,
  HEADER_WORKSPACE_TABS_OPTIONS,
  HOST_BADGE_SCOPES,
  HOST_BADGE_STYLES,
  MAX_FEATURE_TEMPLATE_LENGTH,
  PALETTE_PRESET_OPTIONS,
  PROJECT_BADGE_DISPLAY_OPTIONS,
  SIDEBAR_TEXT_SIZE_OPTIONS,
  WORKSPACE_ACTIONS_VISIBILITIES,
  WORKSPACE_GLYPH_MODES,
  BOT_STATUS_DISPLAY_MODES,
  WORKSPACE_META_ALIGN_OPTIONS,
  WORKSPACE_OWNERSHIP_OPTIONS,
  WORKSPACE_ROW_BADGE_OPTIONS,
  WORKSPACE_ROW_LAYOUT_OPTIONS,
  WORKTREE_GROUPING_OPTIONS,
  WORKTREE_LABEL_OPTIONS,
  type BotStatusDisplayMode,
  type WorkspaceRowBadge,
} from "./constants.ts";
import type {
  ChildExpansionOption,
  DiffDisplayMode,
  FeatureRowIcon,
  HeaderWorkspaceTabsMode,
  HostBadgeScope,
  HostBadgeStyle,
  PalettePreset,
  ProjectBadgeDisplayMode,
  SidebarTextSize,
  StoredSidebarRowLayout,
  StoredSidebarSectionLayout,
  WorkspaceActionsVisibility,
  WorkspaceGlyphMode,
  WorkspaceMetaAlign,
  WorkspaceOwnershipMode,
  WorkspaceRowLayoutMode,
  WorktreeGroupingMode,
  WorktreeLabelOption,
} from "../schemas/settings.ts";
import { resolvePageSize } from "./paging.ts";
import {
  type SidebarRowLayout,
  normalizeStoredSidebarRowLayout,
  resolveSidebarRowLayout,
} from "./thread-row-layout.ts";
import {
  type SidebarSectionLayout,
  normalizeStoredSidebarSectionLayout,
  resolveSidebarSectionLayout,
} from "./sidebar-section-layout.ts";

export {
  CHILD_EXPANSION_OPTIONS,
  DEFAULT_FEATURE_BASE_BRANCH,
  DEFAULT_FEATURE_BRANCH_TEMPLATE,
  DIFF_DISPLAY_MODES,
  DIFF_MAJOR_THRESHOLD,
  FEATURE_ROW_ICON_OPTIONS,
  HEADER_WORKSPACE_TABS_OPTIONS,
  HOST_BADGE_SCOPES,
  HOST_BADGE_STYLES,
  MAX_FEATURE_TEMPLATE_LENGTH,
  PALETTE_PRESET_OPTIONS,
  PROJECT_BADGE_DISPLAY_OPTIONS,
  SIDEBAR_TEXT_SIZE_OPTIONS,
  WORKSPACE_ACTIONS_VISIBILITIES,
  WORKSPACE_GLYPH_MODES,
  BOT_STATUS_DISPLAY_MODES,
  WORKSPACE_META_ALIGN_OPTIONS,
  WORKSPACE_OWNERSHIP_OPTIONS,
  WORKSPACE_ROW_BADGE_OPTIONS,
  WORKSPACE_ROW_LAYOUT_OPTIONS,
  WORKTREE_GROUPING_OPTIONS,
  WORKTREE_LABEL_OPTIONS,
  type BotStatusDisplayMode,
  type ChildExpansionOption,
  type DiffDisplayMode,
  type FeatureRowIcon,
  type HeaderWorkspaceTabsMode,
  type HostBadgeScope,
  type HostBadgeStyle,
  type PalettePreset,
  type ProjectBadgeDisplayMode,
  type SidebarRowLayout,
  type SidebarSectionLayout,
  type SidebarTextSize,
  type StoredSidebarRowLayout,
  type StoredSidebarSectionLayout,
  type WorkspaceActionsVisibility,
  type WorkspaceGlyphMode,
  type WorkspaceMetaAlign,
  type WorkspaceOwnershipMode,
  type WorkspaceRowBadge,
  type WorkspaceRowLayoutMode,
  type WorktreeGroupingMode,
  type WorktreeLabelOption,
};

const CONTROL_CHARACTER = /[\u0000-\u001F\u007F]/u;

export const SEMANTIC_COLOR_ROLES = [
  "working",
  "workflow",
  "agent",
  "command",
  "plan",
  "goal",
  "waiting",
  "unread",
  "error",
  "inactive",
  "stale",
  "prReview",
  "prChecks",
  "prReady",
  "prMerged",
  "prDraft",
  "prBlocked",
  "prClosed",
] as const;

export type SemanticColorRole = (typeof SEMANTIC_COLOR_ROLES)[number];
export type SemanticPalette = Readonly<Record<SemanticColorRole, string>>;

export type FeatureRowIconAppearanceKey =
  | "featureRowShowRepoCount"
  | "featureRowShowNewThread"
  | "featureRowShowHub"
  | "featureRowShowDisclosure";

export type FeatureRowIconGlyph =
  | "FolderGit"
  | "Plus"
  | "Layers"
  | "ChevronDown";

export interface FeatureRowIconDescriptor {
  readonly id: FeatureRowIcon;
  readonly appearanceKey: FeatureRowIconAppearanceKey;
  readonly icon: FeatureRowIconGlyph;
  readonly shortLabel: string;
  readonly label: string;
  readonly hint: string;
}

export type FeatureRowIconsPreference = Readonly<
  Record<FeatureRowIcon, boolean>
>;

export const FEATURE_ROW_ICON_ITEMS: readonly FeatureRowIconDescriptor[] = [
  {
    id: "repoCount",
    appearanceKey: "featureRowShowRepoCount",
    icon: "FolderGit",
    shortLabel: "Repository count",
    label: "Repository count",
    hint: "Show the member repository badge on each row; hidden counts remain in hover previews and Feature Hub.",
  },
  {
    id: "newThread",
    appearanceKey: "featureRowShowNewThread",
    icon: "Plus",
    shortLabel: "New conversation",
    label: "New conversation (+)",
    hint: "Show the + button inline; when hidden, start conversations from the right-click menu.",
  },
  {
    id: "hub",
    appearanceKey: "featureRowShowHub",
    icon: "Layers",
    shortLabel: "Feature Hub",
    label: "Feature Hub",
    hint: "Show the Feature Hub button inline; when hidden, open it from the right-click menu.",
  },
  {
    id: "disclosure",
    appearanceKey: "featureRowShowDisclosure",
    icon: "ChevronDown",
    shortLabel: "Expand / collapse",
    label: "Expand / collapse arrow",
    hint: "Show the repository chevron inline; when hidden, expand or collapse from the right-click menu.",
  },
];

export const ALL_FEATURE_ROW_ICONS_PATCH: Readonly<
  Record<FeatureRowIconAppearanceKey, true>
> = {
  featureRowShowRepoCount: true,
  featureRowShowNewThread: true,
  featureRowShowHub: true,
  featureRowShowDisclosure: true,
};

const FEATURE_ROW_ICON_APPEARANCE_KEYS: Readonly<
  Record<FeatureRowIcon, FeatureRowIconAppearanceKey>
> = {
  repoCount: "featureRowShowRepoCount",
  newThread: "featureRowShowNewThread",
  hub: "featureRowShowHub",
  disclosure: "featureRowShowDisclosure",
};

/** Build a partial `appearance:v2` patch for one Feature row icon visibility flag. */
export function featureRowIconPatch(
  icon: FeatureRowIcon,
  visible: boolean,
): Partial<Record<FeatureRowIconAppearanceKey, boolean>> {
  return { [FEATURE_ROW_ICON_APPEARANCE_KEYS[icon]]: visible };
}

/** Count how many of the 4 Feature row icons are currently shown inline. */
export function visibleFeatureRowIconCount(
  icons: FeatureRowIconsPreference,
): number {
  let count = 0;
  for (const item of FEATURE_ROW_ICON_ITEMS) {
    if (icons[item.id]) count += 1;
  }
  return count;
}

export type WorkspaceRowBadgeAppearanceKey =
  | "workspaceShowBranch"
  | "workspaceShowThreadCount"
  | "workspaceShowPullRequest"
  | "workspaceShowDiff"
  | "workspaceShowLastActive"
  | "workspaceShowConflict";

export interface WorkspaceRowBadgeDescriptor {
  readonly id: WorkspaceRowBadge;
  readonly appearanceKey: WorkspaceRowBadgeAppearanceKey;
  readonly label: string;
  readonly hint: string;
}

export const WORKSPACE_ROW_BADGE_ITEMS: readonly WorkspaceRowBadgeDescriptor[] = [
  {
    id: "branch",
    appearanceKey: "workspaceShowBranch",
    label: "Workspace branch",
    hint: "Branch subtitle on two-line workspace cards",
  },
  {
    id: "threadCount",
    appearanceKey: "workspaceShowThreadCount",
    label: "Workspace thread count",
    hint: "Conversation badge on Workspaces",
  },
  {
    id: "pullRequest",
    appearanceKey: "workspaceShowPullRequest",
    label: "Workspace PR badge",
    hint: "Pull request number and state on Workspaces",
  },
  {
    id: "diff",
    appearanceKey: "workspaceShowDiff",
    label: "Workspace diff counts",
    hint: "Uncommitted line changes on Workspaces",
  },
  {
    id: "lastActive",
    appearanceKey: "workspaceShowLastActive",
    label: "Workspace last active",
    hint: "Relative activity age on two-line workspace cards",
  },
  {
    id: "conflict",
    appearanceKey: "workspaceShowConflict",
    label: "Workspace conflict marker",
    hint: "Warning when active threads share a workspace",
  },
];

const WORKSPACE_ROW_BADGE_APPEARANCE_KEYS: Readonly<
  Record<WorkspaceRowBadge, WorkspaceRowBadgeAppearanceKey>
> = {
  branch: "workspaceShowBranch",
  threadCount: "workspaceShowThreadCount",
  pullRequest: "workspaceShowPullRequest",
  diff: "workspaceShowDiff",
  lastActive: "workspaceShowLastActive",
  conflict: "workspaceShowConflict",
};

/** Build a partial `appearance:v2` patch for one Workspace row badge flag. */
export function workspaceRowBadgePatch(
  badge: WorkspaceRowBadge,
  visible: boolean,
): Partial<Record<WorkspaceRowBadgeAppearanceKey, boolean>> {
  return { [WORKSPACE_ROW_BADGE_APPEARANCE_KEYS[badge]]: visible };
}

/** Count how many of the 6 Workspace card metadata badges are enabled. */
export function visibleWorkspaceRowBadgeCount(
  preferences: Pick<HarborPreferences, WorkspaceRowBadgeAppearanceKey>,
): number {
  let count = 0;
  for (const item of WORKSPACE_ROW_BADGE_ITEMS) {
    if (preferences[item.appearanceKey]) count += 1;
  }
  return count;
}

export interface HarborPreferences {
  palettePreset: PalettePreset;
  colors: SemanticPalette;
  /** Reading size scale for the Harbor sidebar (`compact` | `default` | `large`). */
  sidebarTextSize: SidebarTextSize;
  /** Lane-based sidebar row layout composition (`top` | `middle` | `bottom` | `hidden`). */
  sidebarRowLayout: SidebarRowLayout;
  /** Macro sidebar section layout (`top` | `before` | `after` | `bottom` | `hidden`). */
  sidebarSectionLayout: SidebarSectionLayout;
  /** How a worktree row divides the alias and the branch. */
  worktreeLabel: WorktreeLabelOption;
  defaultChildrenExpanded: boolean;
  /** Unified switch for hover Pin, Snooze, and Settle actions. */
  showQuickActions: boolean;
  /** How many rows one page holds across paged sidebar lists. */
  pageSize: number;
  /** Whether a project's detected favicon or logo replaces its letter badge. */
  autoProjectIcons: boolean;
  /** Whether the tree follows filesystem ownership or bb's claimed project. */
  workspaceOwnership: WorkspaceOwnershipMode;
  /** Whether repository-recorded worktrees with no bb environment are shown. */
  showUnregisteredWorktrees: boolean;
  /** Whether one repository is grouped as one row across projects. */
  groupByRepository: boolean;
  /** Whether attention chips appear in bb's window title bar. */
  showTitleAttention: boolean;
  /** Default branch template suggested when creating features. */
  featureBranchTemplate: string;
  /** Default base branch for feature worktrees (empty string auto-detects). */
  featureDefaultBase: string;
  /** Which trailing icons stay visible on Feature rows vs collapsing into right-click/hover. */
  featureRowIcons: FeatureRowIconsPreference;
  /** How worktrees are structured inside Project Tree mode. */
  worktreeGrouping: WorktreeGroupingMode;
  /** Whether the toolbar bulk thread-selection toggle button is rendered. */
  showBulkSelectButton: boolean;
  /** Whether the toolbar Group Manager button is rendered beside Group tabs. */
  showGroupManageButton: boolean;
  /** Hide the "All" scope tab when organizing by project groups and no ungrouped projects exist. */
  hideAllGroupTabWhenGrouped: boolean;
  /** When the conversation tab strip appears above thread timelines. */
  headerWorkspaceTabs: HeaderWorkspaceTabsMode;
  /** Whether rich hover preview cards open on project, workspace, and feature rows. */
  enableHoverPreview: boolean;
  /** Whether Group / Machine section headers are drawn above projects. */
  showGroupHeaders: boolean;
  /** Whether icons are shown inside group headers. */
  groupShowIcon: boolean;
  /** Whether folded group headers show attention rollup pills. */
  groupShowRollup: boolean;
  /** Visual style for project left badges (`icon | swatch | dot | off`). */
  projectBadgeDisplay: ProjectBadgeDisplayMode;
  /** Whether project headers show attention rollup pills. */
  projectShowRollup: boolean;
  /** Whether project headers display inline +, menu, and chevron buttons. */
  projectShowQuickActions: boolean;
  /** Whether folded `N inactive worktrees` sections appear under projects. */
  showInactiveWorktrees: boolean;
  /** Whether `In N Feature` link lines appear below project workspaces/threads. */
  showFeatureLinkRow: boolean;
  /** Layout density for Workspaces mode cards (`single-line` | `two-line`). */
  workspaceRowLayout: WorkspaceRowLayoutMode;
  /** Horizontal alignment for second-line metadata on two-line Workspace cards (`left` | `spread` | `right`). */
  workspaceMetaAlign: WorkspaceMetaAlign;
  /** Leading glyph style on Workspaces mode cards (`separate` | `merged`). */
  workspaceGlyphMode: WorkspaceGlyphMode;
  /** How Bot thread rows render their status dot (`badge` on avatar top-right, or `separate` column). */
  botStatusDisplay: BotStatusDisplayMode;
  /** Visibility rule for inline quick actions on Workspace & worktree group rows. */
  workspaceActionsVisibility: WorkspaceActionsVisibility;
  /** Host badge visibility rule on Workspaces & worktree group rows. */
  workspaceHostScope: HostBadgeScope;
  /** Host badge presentation style on Workspaces & worktree group rows. */
  workspaceHostStyle: HostBadgeStyle;
  /** Whether two-line workspace cards show branch subtitles below aliases. */
  workspaceShowBranch: boolean;
  /** Whether Workspaces cards show conversation count badges. */
  workspaceShowThreadCount: boolean;
  /** Whether Workspaces cards & group rows show linked pull requests. */
  workspaceShowPullRequest: boolean;
  /** Whether Workspaces cards & group rows show uncommitted diff counts. */
  workspaceShowDiff: boolean;
  /** Whether two-line workspace cards show relative last-active age. */
  workspaceShowLastActive: boolean;
  /** Whether Workspaces cards & group rows show shared-checkout conflict warnings. */
  workspaceShowConflict: boolean;
  /** Formatting style for uncommitted diff counts across sidebar rows and previews. */
  diffDisplayMode: DiffDisplayMode;
  /** Suppress repeated branch and diff badges when nested inside a worktree header. */
  dedupeWorktreeRows: boolean;
}

const DEFAULT_PALETTE = {
  working: "#34A853",
  workflow: "#8B5CF6",
  agent: "#0891B2",
  command: "#EA6A20",
  plan: "#6366F1",
  goal: "#DB3F8D",
  waiting: "var(--warning-text, var(--warning, #F59E0B))",
  unread: "var(--primary, #3B82F6)",
  error: "var(--destructive, #EF4444)",
  inactive:
    "color-mix(in srgb, var(--muted-foreground, #A1A8B3) 72%, transparent)",
  stale: "color-mix(in srgb, var(--muted-foreground, #69717D) 50%, transparent)",
  prReview: "var(--primary, #3B82F6)",
  prChecks: "var(--warning-text, var(--warning, #F59E0B))",
  prReady: "#34A853",
  prMerged: "var(--pr-merged, #A855F7)",
  prDraft: "var(--muted-foreground, #94A3B8)",
  prBlocked: "var(--destructive, #EF4444)",
  prClosed: "var(--muted-foreground, #64748B)",
} as const satisfies SemanticPalette;

const HIGH_CONTRAST_PALETTE = {
  working: "#00C853",
  workflow: "#AA55FF",
  agent: "#00B8D4",
  command: "#FF6D00",
  plan: "#536DFE",
  goal: "#FF4081",
  waiting: "#FFAB00",
  unread: "#2979FF",
  error: "#FF1744",
  inactive: "#B0B5BD",
  stale: "#666B73",
  prReview: "#2979FF",
  prChecks: "#FFAB00",
  prReady: "#00C853",
  prMerged: "#D500F9",
  prDraft: "#A0A0A0",
  prBlocked: "#FF1744",
  prClosed: "#707070",
} as const satisfies SemanticPalette;

const COLORBLIND_FRIENDLY_PALETTE = {
  working: "#009E73",
  workflow: "#CC79A7",
  agent: "#56B4E9",
  command: "#E69F00",
  plan: "#0072B2",
  goal: "#F0E442",
  waiting: "#E69F00",
  unread: "#0072B2",
  error: "#D55E00",
  inactive: "#999999",
  stale: "#565656",
  prReview: "#56B4E9",
  prChecks: "#E69F00",
  prReady: "#009E73",
  prMerged: "#CC79A7",
  prDraft: "#999999",
  prBlocked: "#D55E00",
  prClosed: "#4D4D4D",
} as const satisfies SemanticPalette;

export const PALETTE_PRESETS: Readonly<Record<PalettePreset, SemanticPalette>> =
  {
    Default: DEFAULT_PALETTE,
    "High contrast": HIGH_CONTRAST_PALETTE,
    "Colorblind-friendly": COLORBLIND_FRIENDLY_PALETTE,
  };

export function normalizeFeatureBranchTemplate(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > MAX_FEATURE_TEMPLATE_LENGTH ||
    CONTROL_CHARACTER.test(trimmed)
  ) {
    return null;
  }
  return trimmed;
}

export function normalizeFeatureDefaultBase(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (
    trimmed.length > MAX_FEATURE_TEMPLATE_LENGTH ||
    CONTROL_CHARACTER.test(trimmed)
  ) {
    return null;
  }
  return trimmed;
}

export function resolvePalette(preset: PalettePreset): SemanticPalette {
  return PALETTE_PRESETS[preset];
}

export function resolveHarborPreferences(
  values: Readonly<Record<string, unknown>> | undefined,
): HarborPreferences {
  const palettePreset = readOption(
    values?.palettePreset,
    PALETTE_PRESET_OPTIONS,
    "Default",
  );
  const normalizedRowLayout = normalizeStoredSidebarRowLayout(
    values?.sidebarRowLayout,
  );
  const normalizedSectionLayout = normalizeStoredSidebarSectionLayout(
    values?.sidebarSectionLayout,
  );

  return {
    palettePreset,
    colors: resolvePalette(palettePreset),
    sidebarTextSize: readOption(
      values?.sidebarTextSize,
      SIDEBAR_TEXT_SIZE_OPTIONS,
      "default",
    ),
    sidebarRowLayout: resolveSidebarRowLayout(normalizedRowLayout ?? {}),
    sidebarSectionLayout: resolveSidebarSectionLayout(
      normalizedSectionLayout ?? {},
    ),
    worktreeLabel: readOption(
      values?.worktreeLabel,
      WORKTREE_LABEL_OPTIONS,
      "alias-over-branch",
    ),
    defaultChildrenExpanded:
      readOption(
        values?.defaultChildExpansion,
        CHILD_EXPANSION_OPTIONS,
        "expanded",
      ) === "expanded",
    showQuickActions: readBoolean(values?.showQuickActions, true),
    pageSize: resolvePageSize(values?.pageSize),
    autoProjectIcons: readBoolean(values?.autoProjectIcons, true),
    workspaceOwnership: readOption(
      values?.workspaceOwnership,
      WORKSPACE_OWNERSHIP_OPTIONS,
      "filesystem",
    ),
    showUnregisteredWorktrees: readBoolean(
      values?.showUnregisteredWorktrees,
      false,
    ),
    groupByRepository: readBoolean(values?.groupByRepository, false),
    showTitleAttention: readBoolean(values?.showTitleAttention, false),
    featureBranchTemplate:
      normalizeFeatureBranchTemplate(values?.featureBranchTemplate) ??
      DEFAULT_FEATURE_BRANCH_TEMPLATE,
    featureDefaultBase:
      normalizeFeatureDefaultBase(values?.featureDefaultBase) ??
      DEFAULT_FEATURE_BASE_BRANCH,
    featureRowIcons: {
      repoCount: readBoolean(values?.featureRowShowRepoCount, true),
      newThread: readBoolean(values?.featureRowShowNewThread, true),
      hub: readBoolean(values?.featureRowShowHub, true),
      disclosure: readBoolean(values?.featureRowShowDisclosure, true),
    },
    worktreeGrouping: readOption(
      values?.worktreeGrouping,
      WORKTREE_GROUPING_OPTIONS,
      "flat",
    ),
    showBulkSelectButton: readBoolean(values?.showBulkSelectButton, true),
    showGroupManageButton: readBoolean(values?.showGroupManageButton, true),
    hideAllGroupTabWhenGrouped: readBoolean(
      values?.hideAllGroupTabWhenGrouped,
      false,
    ),
    headerWorkspaceTabs: readOption(
      values?.headerWorkspaceTabs,
      HEADER_WORKSPACE_TABS_OPTIONS,
      "auto",
    ),
    enableHoverPreview: readBoolean(values?.enableHoverPreview, true),
    showGroupHeaders: readBoolean(values?.showGroupHeaders, true),
    groupShowIcon: readBoolean(values?.groupShowIcon, true),
    groupShowRollup: readBoolean(values?.groupShowRollup, true),
    projectBadgeDisplay: readOption(
      values?.projectBadgeDisplay,
      PROJECT_BADGE_DISPLAY_OPTIONS,
      "icon",
    ),
    projectShowRollup: readBoolean(values?.projectShowRollup, true),
    projectShowQuickActions: readBoolean(values?.projectShowQuickActions, true),
    showInactiveWorktrees: readBoolean(values?.showInactiveWorktrees, true),
    showFeatureLinkRow: readBoolean(values?.showFeatureLinkRow, true),
    workspaceRowLayout: readOption(
      values?.workspaceRowLayout,
      WORKSPACE_ROW_LAYOUT_OPTIONS,
      "two-line",
    ),
    workspaceMetaAlign: readOption(
      values?.workspaceMetaAlign,
      WORKSPACE_META_ALIGN_OPTIONS,
      "spread",
    ),
    workspaceGlyphMode: readOption(
      values?.workspaceGlyphMode,
      WORKSPACE_GLYPH_MODES,
      "separate",
    ),
    botStatusDisplay: readOption(
      values?.botStatusDisplay,
      BOT_STATUS_DISPLAY_MODES,
      "badge",
    ),
    workspaceActionsVisibility: readOption(
      values?.workspaceActionsVisibility,
      WORKSPACE_ACTIONS_VISIBILITIES,
      "always",
    ),
    workspaceHostScope: readOption(
      values?.workspaceHostScope,
      HOST_BADGE_SCOPES,
      "remote-only",
    ),
    workspaceHostStyle: readOption(
      values?.workspaceHostStyle,
      HOST_BADGE_STYLES,
      "icon",
    ),
    workspaceShowBranch: readBoolean(values?.workspaceShowBranch, false),
    workspaceShowThreadCount: readBoolean(values?.workspaceShowThreadCount, true),
    workspaceShowPullRequest: readBoolean(values?.workspaceShowPullRequest, true),
    workspaceShowDiff: readBoolean(values?.workspaceShowDiff, true),
    workspaceShowLastActive: readBoolean(values?.workspaceShowLastActive, true),
    workspaceShowConflict: readBoolean(values?.workspaceShowConflict, true),
    diffDisplayMode: readOption(
      values?.diffDisplayMode,
      DIFF_DISPLAY_MODES,
      "full",
    ),
    dedupeWorktreeRows: readBoolean(values?.dedupeWorktreeRows, true),
  };
}

function readBoolean(value: unknown, fallback: boolean) {
  return typeof value === "boolean" ? value : fallback;
}

function readOption<const Options extends readonly string[]>(
  value: unknown,
  options: Options,
  fallback: Options[number],
): Options[number] {
  return typeof value === "string" && options.includes(value)
    ? (value as Options[number])
    : fallback;
}

export function harborPreferenceStyle(
  preferences: HarborPreferences,
): Readonly<Record<string, string>> {
  const { colors } = preferences;
  return {
    "--harbor-status-working": colors.working,
    "--harbor-status-workflow": colors.workflow,
    "--harbor-status-agent": colors.agent,
    "--harbor-status-command": colors.command,
    "--harbor-status-plan": colors.plan,
    "--harbor-status-goal": colors.goal,
    "--harbor-status-waiting": colors.waiting,
    "--harbor-status-unread": colors.unread,
    "--harbor-status-error": colors.error,
    "--harbor-status-inactive": colors.inactive,
    "--harbor-status-stale": colors.stale,
    "--harbor-pr-review": colors.prReview,
    "--harbor-pr-checks": colors.prChecks,
    "--harbor-pr-ready": colors.prReady,
    "--harbor-pr-merged": colors.prMerged,
    "--harbor-pr-draft": colors.prDraft,
    "--harbor-pr-blocked": colors.prBlocked,
    "--harbor-pr-closed": colors.prClosed,
  };
}
