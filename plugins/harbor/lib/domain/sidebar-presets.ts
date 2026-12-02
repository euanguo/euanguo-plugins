/**
 * Curated built-in presets, custom user preset helpers, and cross-block
 * compatibility rules.
 *
 * Presets apply directly onto `appearance:v2` and `viewPreferences` instead of
 * hiding behind an override layer: any individual block toggle remains truthful
 * and flipping a block transitions the active preset status cleanly to `"custom"`.
 */

import type {
  AppearanceKey,
  HostBadgeMode,
  SidebarMode,
  SidebarPresetId,
} from "../schemas/settings.ts";
import type {
  SidebarPresetAppearance,
  SidebarPresetSnapshot,
  SidebarPresetViewOrder,
  UserSidebarPreset,
} from "../schemas/sidebar-preset.ts";
import type { HarborPreferences } from "./preferences.ts";

export interface SidebarPresetDefinition {
  readonly id: SidebarPresetId;
  readonly label: string;
  readonly tagline: string;
  readonly summaryChips: readonly string[];
  readonly sidebarMode: SidebarMode;
  readonly appearance: SidebarPresetAppearance;
}

const FULL_BLOCKS_BASE: SidebarPresetAppearance = {
  rowDensity: "detailed",
  sidebarTextSize: "default",
  statusDisplay: "dot",
  worktreeLabel: "alias-over-branch",
  defaultChildExpansion: "expanded",
  showQuickActions: true,
  featureRowShowRepoCount: true,
  featureRowShowNewThread: true,
  featureRowShowHub: true,
  featureRowShowDisclosure: true,
  showFeaturesSurface: "always",
  showGroupTabs: true,
  worktreeGrouping: "multi-only",
  showPinnedSection: true,
  showWorkingSection: false,
  showParkedShelves: true,
  rowHostDisplay: "remote-only",
  rowShowBranch: true,
  rowShowDiffCounts: true,
  rowShowPullRequest: true,
  rowShowProvider: true,
  rowShowTime: true,
  rowStatusLabel: "smart",
  rowShowProjectBadge: true,
  showModeSwitcher: true,
  showBulkSelectButton: true,
  showGroupManageButton: true,
  headerWorkspaceTabs: "auto",
  enableHoverPreview: true,
  showGroupHeaders: true,
  groupShowIcon: true,
  groupShowRollup: true,
  projectBadgeDisplay: "icon",
  projectShowRollup: true,
  projectShowQuickActions: true,
  showInactiveWorktrees: true,
  showFeatureLinkRow: true,
  workspaceShowThreadCount: true,
  workspaceShowQuickActions: true,
  rowShowSubagents: true,
  rowShowChildThreads: "tree",
  rowShowPinBadge: true,
  rowShowConflictBadge: true,
  dedupeWorktreeRows: true,
};

export const SIDEBAR_PRESETS: readonly SidebarPresetDefinition[] = [
  {
    id: "work-cockpit",
    label: "Work Cockpit",
    tagline: "Multi-repo Features, grouped projects, adaptive worktrees, and rich detail.",
    summaryChips: ["Features", "Project Tree", "Detailed rows", "Remote host"],
    sidebarMode: "threads",
    appearance: {
      ...FULL_BLOCKS_BASE,
    },
  },
  {
    id: "dual-host-focus",
    label: "Dual-Host Focus",
    tagline: "Clean worktree hierarchy across devices with 1-line threads and zero redundant chrome.",
    summaryChips: ["Always worktrees", "Compact rows", "Worktree diff", "Remote host"],
    sidebarMode: "threads",
    appearance: {
      ...FULL_BLOCKS_BASE,
      rowDensity: "compact",
      showFeaturesSurface: "auto",
      worktreeGrouping: "always",
      showInactiveWorktrees: false,
      showFeatureLinkRow: false,
      dedupeWorktreeRows: true,
    },
  },
  {
    id: "minimal-inbox",
    label: "Minimal Inbox",
    tagline: "Cross-project Needs-you / Working / Unread / Recent triage in 1-line rows.",
    summaryChips: ["Focus lanes", "1-line compact", "Branch + Host", "Quiet chrome"],
    sidebarMode: "focus",
    appearance: {
      ...FULL_BLOCKS_BASE,
      rowDensity: "compact",
      showFeaturesSurface: "auto",
      showGroupTabs: false,
      worktreeGrouping: "flat",
      showWorkingSection: true,
      rowShowDiffCounts: false,
      rowShowProvider: false,
      rowShowSubagents: false,
      showInactiveWorktrees: false,
      showFeatureLinkRow: false,
    },
  },
  {
    id: "ultra-zen",
    label: "Ultra Zen",
    tagline: "Distraction-free conversation stream with hidden status marks and minimal chrome.",
    summaryChips: ["Focus stream", "Text-first", "No bottom bar", "Chip children"],
    sidebarMode: "focus",
    appearance: {
      ...FULL_BLOCKS_BASE,
      rowDensity: "compact",
      statusDisplay: "off",
      showFeaturesSurface: "off",
      showGroupTabs: false,
      worktreeGrouping: "flat",
      showPinnedSection: false,
      showWorkingSection: true,
      showParkedShelves: false,
      showModeSwitcher: false,
      showBulkSelectButton: false,
      showGroupManageButton: false,
      headerWorkspaceTabs: "off",
      enableHoverPreview: false,
      showGroupHeaders: false,
      projectBadgeDisplay: "dot",
      showInactiveWorktrees: false,
      showFeatureLinkRow: false,
      rowShowDiffCounts: false,
      rowShowPullRequest: false,
      rowShowProvider: false,
      rowShowSubagents: false,
      rowShowChildThreads: "chip-only",
      showQuickActions: false,
    },
  },
] as const;

export const SIDEBAR_PRESET_BLOCK_KEYS = Object.keys(
  FULL_BLOCKS_BASE,
) as readonly (keyof SidebarPresetAppearance)[];

export function getSidebarPreset(id: SidebarPresetId): SidebarPresetDefinition {
  const [fallback] = SIDEBAR_PRESETS;
  const found = SIDEBAR_PRESETS.find((preset) => preset.id === id);
  if (found !== undefined) return found;
  if (fallback === undefined) {
    throw new Error("SIDEBAR_PRESETS must declare at least one preset.");
  }
  return fallback;
}

export function extractPresetBlocksFromPreferences(
  preferences: HarborPreferences,
): SidebarPresetAppearance {
  return {
    rowDensity: preferences.rowDensity,
    sidebarTextSize: preferences.sidebarTextSize,
    statusDisplay: preferences.statusDisplay,
    worktreeLabel: preferences.worktreeLabel,
    defaultChildExpansion: preferences.defaultChildrenExpanded
      ? "expanded"
      : "collapsed",
    showQuickActions: preferences.showQuickActions,
    featureRowShowRepoCount: preferences.featureRowIcons.repoCount,
    featureRowShowNewThread: preferences.featureRowIcons.newThread,
    featureRowShowHub: preferences.featureRowIcons.hub,
    featureRowShowDisclosure: preferences.featureRowIcons.disclosure,
    showFeaturesSurface: preferences.showFeaturesSurface,
    showGroupTabs: preferences.showGroupTabs,
    worktreeGrouping: preferences.worktreeGrouping,
    showPinnedSection: preferences.showPinnedSection,
    showWorkingSection: preferences.showWorkingSection,
    showParkedShelves: preferences.showParkedShelves,
    rowHostDisplay: preferences.rowHostDisplay,
    rowShowBranch: preferences.rowShowBranch,
    rowShowDiffCounts: preferences.rowShowDiffCounts,
    rowShowPullRequest: preferences.rowShowPullRequest,
    rowShowProvider: preferences.rowShowProvider,
    rowShowTime: preferences.rowShowTime,
    rowStatusLabel: preferences.rowStatusLabel,
    rowShowProjectBadge: preferences.rowShowProjectBadge,
    showModeSwitcher: preferences.showModeSwitcher,
    showBulkSelectButton: preferences.showBulkSelectButton,
    showGroupManageButton: preferences.showGroupManageButton,
    headerWorkspaceTabs: preferences.headerWorkspaceTabs,
    enableHoverPreview: preferences.enableHoverPreview,
    showGroupHeaders: preferences.showGroupHeaders,
    groupShowIcon: preferences.groupShowIcon,
    groupShowRollup: preferences.groupShowRollup,
    projectBadgeDisplay: preferences.projectBadgeDisplay,
    projectShowRollup: preferences.projectShowRollup,
    projectShowQuickActions: preferences.projectShowQuickActions,
    showInactiveWorktrees: preferences.showInactiveWorktrees,
    showFeatureLinkRow: preferences.showFeatureLinkRow,
    workspaceShowThreadCount: preferences.workspaceShowThreadCount,
    workspaceShowQuickActions: preferences.workspaceShowQuickActions,
    rowShowSubagents: preferences.rowShowSubagents,
    rowShowChildThreads: preferences.rowShowChildThreads,
    rowShowPinBadge: preferences.rowShowPinBadge,
    rowShowConflictBadge: preferences.rowShowConflictBadge,
    dedupeWorktreeRows: preferences.dedupeWorktreeRows,
  };
}

export function extractPresetSnapshot(input: {
  readonly preferences: HarborPreferences;
  readonly sidebarMode: SidebarMode;
  readonly viewOrder?: SidebarPresetViewOrder | null;
}): SidebarPresetSnapshot {
  return {
    sidebarMode: input.sidebarMode,
    blocks: extractPresetBlocksFromPreferences(input.preferences),
    viewOrder: input.viewOrder ?? null,
  };
}

export function blocksToAppearancePatch(
  blocks: SidebarPresetAppearance,
): Partial<Record<AppearanceKey, unknown>> {
  const { defaultChildExpansion, ...rest } = blocks;
  return {
    ...rest,
    defaultChildExpansion,
  };
}

function samePresetBlocks(
  current: SidebarPresetAppearance,
  target: SidebarPresetAppearance,
): boolean {
  for (const key of SIDEBAR_PRESET_BLOCK_KEYS) {
    if (current[key] !== target[key]) return false;
  }
  return true;
}

export const SIDEBAR_BLOCK_LABELS: Readonly<
  Record<keyof SidebarPresetAppearance, string>
> = {
  rowDensity: "Row density",
  sidebarTextSize: "Text size",
  statusDisplay: "Status indicator",
  worktreeLabel: "Worktree label",
  defaultChildExpansion: "Child default state",
  showQuickActions: "Hover quick actions",
  featureRowShowRepoCount: "Feature repo count",
  featureRowShowNewThread: "Feature new thread",
  featureRowShowHub: "Feature Hub button",
  featureRowShowDisclosure: "Feature chevron",
  showFeaturesSurface: "Features cockpit",
  showGroupTabs: "Group tabs strip",
  worktreeGrouping: "Worktree hierarchy",
  showPinnedSection: "Pinned top section",
  showWorkingSection: "Active top strip",
  showParkedShelves: "Snoozed & Settled shelves",
  rowHostDisplay: "Machine badge",
  rowShowBranch: "Branch pill",
  rowShowDiffCounts: "Diff counts",
  rowShowPullRequest: "Pull request badge",
  rowShowProvider: "Agent provider",
  rowShowTime: "Timestamp / duration",
  rowStatusLabel: "Trailing status text",
  rowShowProjectBadge: "Project pill",
  showModeSwitcher: "Bottom mode bar",
  showBulkSelectButton: "Bulk select button",
  showGroupManageButton: "Group manager button",
  headerWorkspaceTabs: "Header workspace tabs",
  enableHoverPreview: "Hover card previews",
  showGroupHeaders: "Group headers",
  groupShowIcon: "Group icon",
  groupShowRollup: "Group counts",
  projectBadgeDisplay: "Project badge style",
  projectShowRollup: "Project status rollup",
  projectShowQuickActions: "Project hover actions",
  showInactiveWorktrees: "Inactive worktrees",
  showFeatureLinkRow: "In-Feature cross-links",
  workspaceShowThreadCount: "Workspace thread count",
  workspaceShowQuickActions: "Workspace quick actions",
  rowShowSubagents: "Subagent counter",
  rowShowChildThreads: "Child threads",
  rowShowPinBadge: "Pin badge",
  rowShowConflictBadge: "Conflict marker",
  dedupeWorktreeRows: "Dedupe worktree rows",
};

export interface PresetBlockDiff {
  readonly key: keyof SidebarPresetAppearance;
  readonly label: string;
  readonly value: SidebarPresetAppearance[keyof SidebarPresetAppearance];
  readonly baselineValue: SidebarPresetAppearance[keyof SidebarPresetAppearance];
}

/**
 * Computes every block key where `current` differs from `baseline` in stable
 * UI order so Studio diff pills and filter chips can display or revert each change.
 */
export function diffPresetBlocks(
  current: SidebarPresetAppearance,
  baseline: SidebarPresetAppearance,
): PresetBlockDiff[] {
  const diffs: PresetBlockDiff[] = [];
  for (const key of SIDEBAR_PRESET_BLOCK_KEYS) {
    if (current[key] !== baseline[key]) {
      diffs.push({
        key,
        label: SIDEBAR_BLOCK_LABELS[key],
        value: current[key],
        baselineValue: baseline[key],
      });
    }
  }
  return diffs;
}

function sameViewOrder(
  current: SidebarPresetViewOrder | null | undefined,
  target: SidebarPresetViewOrder | null | undefined,
): boolean {
  if (target === null || target === undefined) return true;
  if (current === null || current === undefined) return false;
  return (
    current.projectSort === target.projectSort &&
    current.threadSort === target.threadSort &&
    current.worktreeSort === target.worktreeSort &&
    current.organizationMode === target.organizationMode &&
    current.scopeStrip === target.scopeStrip
  );
}

/**
 * Derive which built-in preset matches the current configuration, or `"custom"`.
 */
export function detectActiveSidebarPreset(
  preferences: HarborPreferences,
  sidebarMode: SidebarMode,
): SidebarPresetId | "custom" {
  const currentBlocks = extractPresetBlocksFromPreferences(preferences);
  for (const preset of SIDEBAR_PRESETS) {
    if (preset.sidebarMode !== sidebarMode) continue;
    if (samePresetBlocks(currentBlocks, preset.appearance)) {
      return preset.id;
    }
  }
  return "custom";
}

export type ActivePresetMatch =
  | { readonly kind: "user"; readonly preset: UserSidebarPreset }
  | { readonly kind: "builtin"; readonly preset: SidebarPresetDefinition }
  | { readonly kind: "custom" };

/**
 * Resolve exact match across user-saved presets first, then built-in presets.
 */
export function matchSidebarPreset(input: {
  readonly preferences: HarborPreferences;
  readonly sidebarMode: SidebarMode;
  readonly userPresets?: readonly UserSidebarPreset[];
  readonly viewOrder?: SidebarPresetViewOrder | null;
}): ActivePresetMatch {
  const currentBlocks = extractPresetBlocksFromPreferences(input.preferences);
  if (input.userPresets !== undefined) {
    for (const userPreset of input.userPresets) {
      if (userPreset.snapshot.sidebarMode !== input.sidebarMode) continue;
      if (
        samePresetBlocks(currentBlocks, userPreset.snapshot.blocks) &&
        sameViewOrder(input.viewOrder, userPreset.snapshot.viewOrder)
      ) {
        return { kind: "user", preset: userPreset };
      }
    }
  }
  const builtinId = detectActiveSidebarPreset(
    input.preferences,
    input.sidebarMode,
  );
  if (builtinId !== "custom") {
    return { kind: "builtin", preset: getSidebarPreset(builtinId) };
  }
  return { kind: "custom" };
}

export interface SidebarElementCapabilities {
  readonly worktreeGroupingApplicable: boolean;
  readonly worktreeGroupingNote: string | null;
  readonly showWorkingSectionApplicable: boolean;
  readonly showWorkingSectionNote: string | null;
  readonly showPinnedSectionApplicable: boolean;
  readonly showPinnedSectionNote: string | null;
  readonly projectBadgeApplicable: boolean;
  readonly projectBadgeNote: string | null;
  readonly groupHeaderElementsApplicable: boolean;
  readonly groupHeaderElementsNote: string | null;
  readonly groupManageButtonApplicable: boolean;
  readonly groupManageButtonNote: string | null;
  readonly defaultChildExpansionApplicable: boolean;
  readonly defaultChildExpansionNote: string | null;
  readonly dedupeWorktreeRowsApplicable: boolean;
  readonly dedupeWorktreeRowsNote: string | null;
  readonly remoteHostNote: string | null;
}

/**
 * Explicit cross-block dependency rules so incompatible combinations explain
 * themselves directly instead of turning into silent no-ops.
 */
export function resolveSidebarCapabilities(input: {
  readonly sidebarMode: SidebarMode;
  readonly rowHostDisplay: HostBadgeMode;
  readonly hostCount?: number;
  readonly showGroupTabs?: boolean;
  readonly showGroupHeaders?: boolean;
  readonly worktreeGrouping?: HarborPreferences["worktreeGrouping"];
  readonly rowShowChildThreads?: HarborPreferences["rowShowChildThreads"];
}): SidebarElementCapabilities {
  const { sidebarMode, rowHostDisplay, hostCount } = input;
  const isTree = sidebarMode === "threads";
  const isWorkspaces = sidebarMode === "workspaces";
  const isFocus = sidebarMode === "focus";
  const showGroupTabs = input.showGroupTabs ?? true;
  const showGroupHeaders = input.showGroupHeaders ?? true;
  const worktreeGrouping = input.worktreeGrouping ?? "multi-only";
  const rowShowChildThreads = input.rowShowChildThreads ?? "tree";
  const dedupeApplicable = isTree && worktreeGrouping !== "flat";

  return {
    worktreeGroupingApplicable: isTree,
    worktreeGroupingNote: isTree
      ? null
      : isWorkspaces
        ? "Workspaces mode always lists checkout and worktree cards."
        : "Focus mode flattens rows into status lanes and shows branches inline.",
    showWorkingSectionApplicable: isTree,
    showWorkingSectionNote: isTree
      ? null
      : isFocus
        ? "Built directly into Focus mode as the Needs you and Working lanes."
        : "Workspaces mode surfaces live runs directly on workspace cards.",
    showPinnedSectionApplicable: !isWorkspaces,
    showPinnedSectionNote: isWorkspaces
      ? "Workspaces mode keeps rows anchored under their project."
      : null,
    projectBadgeApplicable: !isWorkspaces,
    projectBadgeNote: isWorkspaces
      ? "Shown on Focus, Active, and Pinned rows across projects."
      : "Shown in cross-project lists (Focus lanes, Active strip, and Pinned).",
    groupHeaderElementsApplicable: !isFocus && showGroupHeaders,
    groupHeaderElementsNote: isFocus
      ? "Focus mode organizes by status lanes rather than group headers."
      : showGroupHeaders
        ? null
        : "Turn on Group headers above to configure group header icons and rollups.",
    groupManageButtonApplicable: showGroupTabs,
    groupManageButtonNote: showGroupTabs
      ? null
      : "Turn on Group tabs strip above to display the Group Manager button.",
    defaultChildExpansionApplicable: rowShowChildThreads === "tree",
    defaultChildExpansionNote:
      rowShowChildThreads === "tree"
        ? null
        : rowShowChildThreads === "chip-only"
          ? "Child threads are compact count chips right now; switch Child threads to Tree to expand subthreads."
          : "Child threads are hidden; switch Child threads to Tree to configure initial expansion.",
    dedupeWorktreeRowsApplicable: dedupeApplicable,
    dedupeWorktreeRowsNote: dedupeApplicable
      ? null
      : "Applies inside Tree mode when threads are grouped under expandable worktree headers.",
    remoteHostNote:
      rowHostDisplay === "remote-only" && hostCount !== undefined && hostCount <= 1
        ? "Only one machine is currently detected, so remote badges stay quiet until another host appears."
        : null,
  };
}
