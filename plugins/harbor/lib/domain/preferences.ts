import {
  CHILD_EXPANSION_OPTIONS,
  CHILD_THREAD_DISPLAY_OPTIONS,
  DEFAULT_FEATURE_BASE_BRANCH,
  DEFAULT_FEATURE_BRANCH_TEMPLATE,
  FEATURE_ROW_ICON_OPTIONS,
  FEATURES_SURFACE_MODES,
  HEADER_WORKSPACE_TABS_OPTIONS,
  HOST_BADGE_MODES,
  MAX_FEATURE_TEMPLATE_LENGTH,
  PALETTE_PRESET_OPTIONS,
  PROJECT_BADGE_DISPLAY_OPTIONS,
  ROW_DENSITY_OPTIONS,
  ROW_STATUS_LABEL_MODES,
  SIDEBAR_TEXT_SIZE_OPTIONS,
  STATUS_DISPLAY_OPTIONS,
  WORKSPACE_OWNERSHIP_OPTIONS,
  WORKTREE_GROUPING_OPTIONS,
  WORKTREE_LABEL_OPTIONS,
  type ChildExpansionOption,
  type ChildThreadDisplayMode,
  type FeatureRowIcon,
  type FeaturesSurfaceMode,
  type HeaderWorkspaceTabsMode,
  type HostBadgeMode,
  type PalettePreset,
  type ProjectBadgeDisplayMode,
  type RowDensity,
  type RowStatusLabelMode,
  type SidebarTextSize,
  type StatusDisplay,
  type WorkspaceOwnershipMode,
  type WorktreeGroupingMode,
  type WorktreeLabelOption,
} from "../schemas/settings.ts";
import { resolvePageSize } from "./paging.ts";

export {
  CHILD_EXPANSION_OPTIONS,
  CHILD_THREAD_DISPLAY_OPTIONS,
  DEFAULT_FEATURE_BASE_BRANCH,
  DEFAULT_FEATURE_BRANCH_TEMPLATE,
  FEATURE_ROW_ICON_OPTIONS,
  FEATURES_SURFACE_MODES,
  HEADER_WORKSPACE_TABS_OPTIONS,
  HOST_BADGE_MODES,
  MAX_FEATURE_TEMPLATE_LENGTH,
  PALETTE_PRESET_OPTIONS,
  PROJECT_BADGE_DISPLAY_OPTIONS,
  ROW_DENSITY_OPTIONS,
  ROW_STATUS_LABEL_MODES,
  SIDEBAR_TEXT_SIZE_OPTIONS,
  STATUS_DISPLAY_OPTIONS,
  WORKSPACE_OWNERSHIP_OPTIONS,
  WORKTREE_GROUPING_OPTIONS,
  WORKTREE_LABEL_OPTIONS,
  type ChildExpansionOption,
  type ChildThreadDisplayMode,
  type FeatureRowIcon,
  type FeaturesSurfaceMode,
  type HeaderWorkspaceTabsMode,
  type HostBadgeMode,
  type PalettePreset,
  type ProjectBadgeDisplayMode,
  type RowDensity,
  type RowStatusLabelMode,
  type SidebarTextSize,
  type StatusDisplay,
  type WorkspaceOwnershipMode,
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

export interface HarborPreferences {
  palettePreset: PalettePreset;
  colors: SemanticPalette;
  /** `compact` keeps a single line with hover details; `detailed` shows branch and row metadata. */
  rowDensity: RowDensity;
  /** Reading size scale for the Harbor sidebar (`compact` | `default` | `large`). */
  sidebarTextSize: SidebarTextSize;
  /** How a worktree row divides the alias and the branch. */
  worktreeLabel: WorktreeLabelOption;
  /** A dot is quieter and narrower than the state's own icon. */
  statusDisplay: StatusDisplay;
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
  /** When the Features cockpit switch & surface appear (`auto` shows when ongoing Features exist). */
  showFeaturesSurface: FeaturesSurfaceMode;
  /** Whether the horizontal Group tabs strip is drawn above the project/focus list. */
  showGroupTabs: boolean;
  /** How worktrees are structured inside Project Tree mode. */
  worktreeGrouping: WorktreeGroupingMode;
  /** Whether pinned conversations lift into a dedicated top section. */
  showPinnedSection: boolean;
  /** Whether active/attention threads collect into a Working strip in Tree mode. */
  showWorkingSection: boolean;
  /** Whether Snoozed and Settled shelves render at the bottom of the sidebar. */
  showParkedShelves: boolean;
  /** When host/device badges appear on rows and workspace headers. */
  rowHostDisplay: HostBadgeMode;
  /** Whether worktree/branch info appears on thread rows. */
  rowShowBranch: boolean;
  /** Whether uncommitted `+A -D` counts appear on workspaces and thread rows. */
  rowShowDiffCounts: boolean;
  /** Whether linked PR state chips appear on rows. */
  rowShowPullRequest: boolean;
  /** Whether agent provider icons and subagent counters appear on rows. */
  rowShowProvider: boolean;
  /** Whether relative time / running duration appears on rows. */
  rowShowTime: boolean;
  /** Whether text status pills appear in the trailing time slot (`smart` avoids duplicating dots). */
  rowStatusLabel: RowStatusLabelMode;
  /** Whether cross-project lists (`Focus`, `Pinned`, `Active`) show a compact project pill. */
  rowShowProjectBadge: boolean;
  /** Whether the bottom mode switcher strip (`Tree | Workspaces | Focus`) is rendered. */
  showModeSwitcher: boolean;
  /** Whether the toolbar bulk thread-selection toggle button is rendered. */
  showBulkSelectButton: boolean;
  /** Whether the toolbar Group Manager button is rendered beside Group tabs. */
  showGroupManageButton: boolean;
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
  /** Whether Workspaces cards show conversation count badges. */
  workspaceShowThreadCount: boolean;
  /** Whether Workspaces & worktree group rows render inline action buttons. */
  workspaceShowQuickActions: boolean;
  /** Whether active background subagent count badges appear on thread rows. */
  rowShowSubagents: boolean;
  /** How spawned child threads render (`tree | chip-only | off`). */
  rowShowChildThreads: ChildThreadDisplayMode;
  /** Whether pinned threads render inline pin icons. */
  rowShowPinBadge: boolean;
  /** Whether shared-workspace multi-thread conflict markers (`⚠`) render. */
  rowShowConflictBadge: boolean;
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

export function normalizeFeaturesSurfaceMode(
  value: unknown,
): FeaturesSurfaceMode | null {
  if (value === true) return "always";
  if (value === false) return "off";
  return typeof value === "string" &&
    FEATURES_SURFACE_MODES.includes(value as FeaturesSurfaceMode)
    ? (value as FeaturesSurfaceMode)
    : null;
}

export function resolvePalette(preset: PalettePreset): SemanticPalette {
  return PALETTE_PRESETS[preset];
}

export function resolveHarborPreferences(
  values: Readonly<Record<string, string | number | boolean>> | undefined,
): HarborPreferences {
  const palettePreset = readOption(
    values?.palettePreset,
    PALETTE_PRESET_OPTIONS,
    "Default",
  );

  return {
    palettePreset,
    colors: resolvePalette(palettePreset),
    rowDensity: readOption(values?.rowDensity, ROW_DENSITY_OPTIONS, "detailed"),
    sidebarTextSize: readOption(
      values?.sidebarTextSize,
      SIDEBAR_TEXT_SIZE_OPTIONS,
      "default",
    ),
    worktreeLabel: readOption(
      values?.worktreeLabel,
      WORKTREE_LABEL_OPTIONS,
      "alias-over-branch",
    ),
    statusDisplay: readOption(values?.statusDisplay, STATUS_DISPLAY_OPTIONS, "dot"),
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
    showFeaturesSurface:
      normalizeFeaturesSurfaceMode(values?.showFeaturesSurface) ?? "always",
    showGroupTabs: readBoolean(values?.showGroupTabs, true),
    worktreeGrouping: readOption(
      values?.worktreeGrouping,
      WORKTREE_GROUPING_OPTIONS,
      "multi-only",
    ),
    showPinnedSection: readBoolean(values?.showPinnedSection, true),
    showWorkingSection: readBoolean(values?.showWorkingSection, false),
    showParkedShelves: readBoolean(values?.showParkedShelves, true),
    rowHostDisplay: readOption(
      values?.rowHostDisplay,
      HOST_BADGE_MODES,
      "remote-only",
    ),
    rowShowBranch: readBoolean(values?.rowShowBranch, true),
    rowShowDiffCounts: readBoolean(values?.rowShowDiffCounts, true),
    rowShowPullRequest: readBoolean(values?.rowShowPullRequest, true),
    rowShowProvider: readBoolean(values?.rowShowProvider, true),
    rowShowTime: readBoolean(values?.rowShowTime, true),
    rowStatusLabel: readOption(
      values?.rowStatusLabel,
      ROW_STATUS_LABEL_MODES,
      "smart",
    ),
    rowShowProjectBadge: readBoolean(values?.rowShowProjectBadge, true),
    showModeSwitcher: readBoolean(values?.showModeSwitcher, true),
    showBulkSelectButton: readBoolean(values?.showBulkSelectButton, true),
    showGroupManageButton: readBoolean(values?.showGroupManageButton, true),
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
    workspaceShowThreadCount: readBoolean(values?.workspaceShowThreadCount, true),
    workspaceShowQuickActions: readBoolean(values?.workspaceShowQuickActions, true),
    rowShowSubagents: readBoolean(values?.rowShowSubagents, true),
    rowShowChildThreads: readOption(
      values?.rowShowChildThreads,
      CHILD_THREAD_DISPLAY_OPTIONS,
      "tree",
    ),
    rowShowPinBadge: readBoolean(values?.rowShowPinBadge, true),
    rowShowConflictBadge: readBoolean(values?.rowShowConflictBadge, true),
    dedupeWorktreeRows: readBoolean(values?.dedupeWorktreeRows, true),
  };
}

function readBoolean(
  value: string | number | boolean | undefined,
  fallback: boolean,
) {
  return typeof value === "boolean" ? value : fallback;
}

function readOption<const Options extends readonly string[]>(
  value: string | number | boolean | undefined,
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
