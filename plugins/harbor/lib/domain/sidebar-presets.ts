/**
 * Curated built-in presets, custom user preset helpers, and cross-block
 * compatibility rules using the lane-based `sidebarRowLayout` composition.
 */

import type {
  AppearanceKey,
  SidebarMode,
  SidebarPresetId,
} from "../schemas/settings.ts";
import type {
  SidebarPresetAppearance,
  SidebarPresetSnapshot,
  SidebarPresetViewOrder,
  UserSidebarPreset,
} from "../schemas/sidebar-preset.ts";
import { hostAxesFromLayout } from "./host-identity.ts";
import type { HarborPreferences } from "./preferences.ts";
import {
  findSidebarRowItemPlacement,
  isSidebarRowItemVisible,
  sameStoredSidebarRowLayout,
  storedSidebarRowLayout,
} from "./thread-row-layout.ts";
import {
  isSidebarSectionVisible,
  sameStoredSidebarSectionLayout,
  storedSidebarSectionLayout,
} from "./sidebar-section-layout.ts";

export interface SidebarPresetDefinition {
  readonly id: SidebarPresetId;
  readonly label: string;
  readonly tagline: string;
  readonly summaryChips: readonly string[];
  readonly sidebarMode: SidebarMode;
  readonly appearance: SidebarPresetAppearance;
}

const FULL_BLOCKS_BASE: SidebarPresetAppearance = {
  sidebarTextSize: "default",
  sidebarRowLayout: {},
  sidebarSectionLayout: {},
  worktreeLabel: "alias-over-branch",
  defaultChildExpansion: "expanded",
  showQuickActions: true,
  featureRowShowRepoCount: true,
  featureRowShowNewThread: true,
  featureRowShowHub: true,
  featureRowShowDisclosure: true,
  worktreeGrouping: "flat",
  showBulkSelectButton: true,
  showGroupManageButton: true,
  hideAllGroupTabWhenGrouped: false,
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
  workspaceRowLayout: "two-line",
  workspaceMetaAlign: "spread",
  workspaceGlyphMode: "separate",
  botStatusDisplay: "badge",
  workspaceActionsVisibility: "always",
  workspaceHostScope: "remote-only",
  workspaceHostStyle: "icon",
  workspaceShowBranch: false,
  workspaceShowThreadCount: true,
  workspaceShowPullRequest: true,
  workspaceShowDiff: true,
  workspaceShowLastActive: true,
  workspaceShowConflict: true,
  diffDisplayMode: "full",
  dedupeWorktreeRows: true,
};

const WORKSPACE_BOARD_ROW_LAYOUT: SidebarPresetAppearance["sidebarRowLayout"] = {
  top: [
    "status:dot",
    "pin",
    "title:truncate",
    "spacer",
    "host:remote-icon",
    "diff",
    "pullRequest",
    "children:tree",
    "time:smart",
  ],
  middle: [],
  bottom: [],
  hidden: [
    "project:cross-project",
    "branch:wide",
    "conflict",
    "subagents",
    "provider",
  ],
  keep: [],
};

export const SIDEBAR_PRESETS: readonly SidebarPresetDefinition[] = [
  {
    id: "work-cockpit",
    label: "Cockpit",
    tagline:
      "Complete Project Tree workspace with Features module, global Pinned bar, and rich 2-line thread cards.",
    summaryChips: ["Tree mode", "Features bar", "Global Pinned", "2-line detailed"],
    sidebarMode: "threads",
    appearance: {
      ...FULL_BLOCKS_BASE,
    },
  },
  {
    id: "workspace-board",
    label: "Workspaces",
    tagline:
      "Environment-first workspace overview highlighting branches, hosts, uncommitted diffs, and PR state.",
    summaryChips: ["Workspaces mode", "Diff + PR", "Remote host", "Environment cards"],
    sidebarMode: "workspaces",
    appearance: {
      ...FULL_BLOCKS_BASE,
      sidebarSectionLayout: {
        top: ["featuresSwitch:auto", "groupTabs:always"],
        before: [],
        after: ["snoozed", "settled"],
        bottom: ["modeSwitcher:full"],
        hidden: ["pinned:all-groups", "working"],
      },
      sidebarRowLayout: WORKSPACE_BOARD_ROW_LAYOUT,
      worktreeGrouping: "always",
      workspaceRowLayout: "single-line",
      workspaceActionsVisibility: "hover",
      workspaceShowBranch: false,
      workspaceShowLastActive: false,
      diffDisplayMode: "compact",
      dedupeWorktreeRows: true,
    },
  },
  {
    id: "focus-stream",
    label: "Focus Stream",
    tagline:
      "Cross-project status triage lanes paired with tab-scoped Pinned shortcuts and scannable 1-line rows.",
    summaryChips: ["Focus lanes", "Tab-scoped Pinned", "Project + Branch", "1-line crisp"],
    sidebarMode: "focus",
    appearance: {
      ...FULL_BLOCKS_BASE,
      sidebarSectionLayout: {
        top: ["featuresSwitch:auto", "pinned:active-group", "groupTabs:always"],
        before: [],
        after: ["snoozed"],
        bottom: ["modeSwitcher:full"],
        hidden: ["working", "settled"],
      },
      sidebarRowLayout: {
        top: [
          "status:dot",
          "pin",
          "title:truncate",
          "spacer",
          "project:cross-project",
          "branch:compact",
          "host:remote-icon",
          "pullRequest",
          "children:tree",
          "time:smart",
        ],
        middle: [],
        bottom: [],
        hidden: ["conflict", "diff", "subagents", "provider"],
        keep: [],
      },
      worktreeGrouping: "flat",
      showInactiveWorktrees: false,
      showFeatureLinkRow: false,
    },
  },
  {
    id: "clean-slate",
    label: "Clean Slate",
    tagline:
      "Streamlined Tree view with Features and bottom mode bar hidden while preserving live status indicators.",
    summaryChips: ["No Features", "No bottom bar", "Status dots kept", "Compact 1-line"],
    sidebarMode: "threads",
    appearance: {
      ...FULL_BLOCKS_BASE,
      sidebarSectionLayout: {
        top: ["pinned:active-group", "groupTabs:with-groups"],
        before: [],
        after: ["snoozed"],
        bottom: [],
        hidden: ["featuresSwitch:auto", "working", "settled", "modeSwitcher:compact"],
      },
      sidebarRowLayout: {
        top: [
          "status:dot",
          "pin",
          "title:truncate",
          "spacer",
          "branch:compact",
          "diff",
          "time:smart",
        ],
        middle: [],
        bottom: [],
        hidden: [
          "project:cross-project",
          "conflict",
          "host:remote-icon",
          "pullRequest",
          "subagents",
          "children:tree",
          "provider",
        ],
        keep: [],
      },
      worktreeGrouping: "flat",
      showBulkSelectButton: false,
      showGroupManageButton: false,
      projectBadgeDisplay: "dot",
      showInactiveWorktrees: false,
      showFeatureLinkRow: false,
      showQuickActions: true,
    },
  },
  {
    id: "clean-workspaces",
    label: "Clean Workspaces",
    tagline:
      "Streamlined Workspaces view with Features and bottom mode bar hidden while keeping group tabs and workspace cards.",
    summaryChips: ["Workspaces mode", "No Features", "No bottom bar", "Group tabs kept"],
    sidebarMode: "workspaces",
    appearance: {
      ...FULL_BLOCKS_BASE,
      sidebarSectionLayout: {
        top: ["groupTabs:always"],
        before: [],
        after: ["snoozed", "settled"],
        bottom: [],
        hidden: ["pinned:all-groups", "working", "featuresSwitch:auto", "modeSwitcher:full"],
      },
      sidebarRowLayout: WORKSPACE_BOARD_ROW_LAYOUT,
      worktreeGrouping: "always",
      workspaceRowLayout: "single-line",
      workspaceActionsVisibility: "hover",
      workspaceShowBranch: false,
      workspaceShowLastActive: false,
      diffDisplayMode: "compact",
      dedupeWorktreeRows: true,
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
    sidebarTextSize: preferences.sidebarTextSize,
    sidebarRowLayout: storedSidebarRowLayout(preferences.sidebarRowLayout),
    sidebarSectionLayout: storedSidebarSectionLayout(
      preferences.sidebarSectionLayout,
    ),
    worktreeLabel: preferences.worktreeLabel,
    defaultChildExpansion: preferences.defaultChildrenExpanded
      ? "expanded"
      : "collapsed",
    showQuickActions: preferences.showQuickActions,
    featureRowShowRepoCount: preferences.featureRowIcons.repoCount,
    featureRowShowNewThread: preferences.featureRowIcons.newThread,
    featureRowShowHub: preferences.featureRowIcons.hub,
    featureRowShowDisclosure: preferences.featureRowIcons.disclosure,
    worktreeGrouping: preferences.worktreeGrouping,
    showBulkSelectButton: preferences.showBulkSelectButton,
    showGroupManageButton: preferences.showGroupManageButton,
    hideAllGroupTabWhenGrouped: preferences.hideAllGroupTabWhenGrouped,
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
    workspaceRowLayout: preferences.workspaceRowLayout,
    workspaceMetaAlign: preferences.workspaceMetaAlign,
    workspaceGlyphMode: preferences.workspaceGlyphMode,
    botStatusDisplay: preferences.botStatusDisplay,
    workspaceActionsVisibility: preferences.workspaceActionsVisibility,
    workspaceHostScope: preferences.workspaceHostScope,
    workspaceHostStyle: preferences.workspaceHostStyle,
    workspaceShowBranch: preferences.workspaceShowBranch,
    workspaceShowThreadCount: preferences.workspaceShowThreadCount,
    workspaceShowPullRequest: preferences.workspaceShowPullRequest,
    workspaceShowDiff: preferences.workspaceShowDiff,
    workspaceShowLastActive: preferences.workspaceShowLastActive,
    workspaceShowConflict: preferences.workspaceShowConflict,
    diffDisplayMode: preferences.diffDisplayMode,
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

function sameBlockValue<K extends keyof SidebarPresetAppearance>(
  key: K,
  left: SidebarPresetAppearance[K],
  right: SidebarPresetAppearance[K],
): boolean {
  if (key === "sidebarRowLayout") {
    return sameStoredSidebarRowLayout(
      left as SidebarPresetAppearance["sidebarRowLayout"],
      right as SidebarPresetAppearance["sidebarRowLayout"],
    );
  }
  if (key === "sidebarSectionLayout") {
    return sameStoredSidebarSectionLayout(
      left as SidebarPresetAppearance["sidebarSectionLayout"],
      right as SidebarPresetAppearance["sidebarSectionLayout"],
    );
  }
  return left === right;
}

function samePresetBlocks(
  current: SidebarPresetAppearance,
  target: SidebarPresetAppearance,
): boolean {
  for (const key of SIDEBAR_PRESET_BLOCK_KEYS) {
    if (!sameBlockValue(key, current[key], target[key])) return false;
  }
  return true;
}

export const SIDEBAR_BLOCK_LABELS: Readonly<
  Record<keyof SidebarPresetAppearance, string>
> = {
  sidebarTextSize: "Text size",
  sidebarRowLayout: "Row layout & blocks",
  sidebarSectionLayout: "Sidebar sections",
  worktreeLabel: "Worktree label",
  defaultChildExpansion: "Child default state",
  showQuickActions: "Hover quick actions",
  featureRowShowRepoCount: "Feature repo count",
  featureRowShowNewThread: "Feature new thread",
  featureRowShowHub: "Feature Hub button",
  featureRowShowDisclosure: "Feature chevron",
  worktreeGrouping: "Worktree hierarchy",
  showBulkSelectButton: "Bulk select button",
  showGroupManageButton: "Group manager button",
  hideAllGroupTabWhenGrouped: "Hide All tab when grouped",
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
  workspaceRowLayout: "Workspace card layout",
  workspaceMetaAlign: "Workspace second-line align",
  workspaceGlyphMode: "Workspace leading icons",
  botStatusDisplay: "Bot status indicator",
  workspaceActionsVisibility: "Workspace quick actions",
  workspaceHostScope: "Workspace machine scope",
  workspaceHostStyle: "Workspace machine style",
  workspaceShowBranch: "Workspace branch subtitle",
  workspaceShowThreadCount: "Workspace thread count",
  workspaceShowPullRequest: "Workspace PR badge",
  workspaceShowDiff: "Workspace diff counts",
  workspaceShowLastActive: "Workspace last active",
  workspaceShowConflict: "Workspace conflict marker",
  diffDisplayMode: "Diff display mode",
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
    if (!sameBlockValue(key, current[key], baseline[key])) {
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
  readonly sidebarMode: SidebarMode;
  readonly featuresModuleActive: boolean;
  readonly featuresModuleNote: string | null;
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
  readonly hideAllGroupTabApplicable: boolean;
  readonly hideAllGroupTabNote: string | null;
  readonly defaultChildExpansionApplicable: boolean;
  readonly defaultChildExpansionNote: string | null;
  readonly dedupeWorktreeRowsApplicable: boolean;
  readonly dedupeWorktreeRowsNote: string | null;
  readonly workspaceHostStyleApplicable: boolean;
  readonly workspaceHostStyleNote: string | null;
  readonly workspaceMetaAlignApplicable: boolean;
  readonly workspaceMetaAlignNote: string | null;
  readonly workspaceBranchSubtitleApplicable: boolean;
  readonly workspaceBranchSubtitleNote: string | null;
  readonly remoteHostNote: string | null;
}

/**
 * Explicit cross-block dependency rules so incompatible combinations explain
 * themselves directly instead of turning into silent no-ops.
 */
export function resolveSidebarCapabilities(input: {
  readonly sidebarMode: SidebarMode;
  readonly preferences: HarborPreferences;
  readonly hostCount?: number;
}): SidebarElementCapabilities {
  const { sidebarMode, preferences, hostCount } = input;
  const isTree = sidebarMode === "threads";
  const isWorkspaces = sidebarMode === "workspaces";
  const isFocus = sidebarMode === "focus";
  const {
    sidebarSectionLayout,
    showGroupHeaders,
    worktreeGrouping,
    sidebarRowLayout,
  } = preferences;
  const featuresModuleActive = isSidebarSectionVisible(
    sidebarSectionLayout,
    "featuresSwitch",
  );
  const showGroupTabs = isSidebarSectionVisible(
    sidebarSectionLayout,
    "groupTabs",
  );
  const dedupeApplicable = isTree && worktreeGrouping !== "flat";
  const childPlacement = findSidebarRowItemPlacement(sidebarRowLayout, "children");
  const childTreeActive =
    childPlacement.visible && (childPlacement.form ?? "tree") === "tree";
  const hostRemoteMode = isWorkspaces
    ? preferences.workspaceHostScope === "remote-only"
    : hostAxesFromLayout(sidebarRowLayout).scope === "remote-only";
  const workspaceHostStyleApplicable = preferences.workspaceHostScope !== "off";
  const workspaceMetaAlignApplicable =
    preferences.workspaceRowLayout === "two-line";
  const workspaceBranchSubtitleApplicable =
    preferences.worktreeLabel === "alias-over-branch" ||
    preferences.worktreeLabel === "alias-and-branch";
  const branchVisible = isSidebarRowItemVisible(sidebarRowLayout, "branch");

  return {
    sidebarMode,
    featuresModuleActive,
    featuresModuleNote: featuresModuleActive
      ? null
      : "Features module is currently in Hidden; drag Features out of Hidden to configure Feature controls.",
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
      : "Move Group tabs out of Hidden in Sidebar Structure to show the Group Manager button.",
    hideAllGroupTabApplicable: showGroupTabs,
    hideAllGroupTabNote: showGroupTabs
      ? null
      : "Move Group tabs out of Hidden in Sidebar Structure to configure hiding the All tab.",
    defaultChildExpansionApplicable: childTreeActive,
    defaultChildExpansionNote: childTreeActive
      ? null
      : !childPlacement.visible
        ? "Child threads block is currently in Hidden; drag Children onto a visible row lane to configure expansion."
        : "Child threads block is set to Count pill only; switch its form menu to Expandable tree.",
    dedupeWorktreeRowsApplicable: dedupeApplicable,
    dedupeWorktreeRowsNote: dedupeApplicable
      ? !branchVisible
        ? "Note: Branch block is currently Hidden."
        : null
      : "Applies inside Tree mode when threads are grouped under expandable worktree headers.",
    workspaceHostStyleApplicable,
    workspaceHostStyleNote: workspaceHostStyleApplicable
      ? null
      : "Set Machine badge scope to Remote or All to choose Icon vs Name.",
    workspaceMetaAlignApplicable,
    workspaceMetaAlignNote: workspaceMetaAlignApplicable
      ? null
      : "Switch Workspace card layout to 2-line to align second-line metadata.",
    workspaceBranchSubtitleApplicable,
    workspaceBranchSubtitleNote: workspaceBranchSubtitleApplicable
      ? null
      : "Worktree label is set to Branch only, so there is no separate branch subtitle.",
    remoteHostNote:
      hostRemoteMode && hostCount !== undefined && hostCount <= 1
        ? "Only one machine is currently detected, so Remote-only stays quiet until another host appears."
        : null,
  };
}
