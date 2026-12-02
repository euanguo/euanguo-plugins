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
import type { HarborPreferences } from "./preferences.ts";
import {
  findSidebarRowItemPlacement,
  isSidebarRowItemVisible,
  sameStoredSidebarRowLayout,
  storedSidebarRowLayout,
} from "./thread-row-layout.ts";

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
  dedupeWorktreeRows: true,
};

export const SIDEBAR_PRESETS: readonly SidebarPresetDefinition[] = [
  {
    id: "work-cockpit",
    label: "Work Cockpit",
    tagline:
      "Multi-repo Features, grouped projects, adaptive worktrees, and 2-line detailed thread rows.",
    summaryChips: ["Features", "Project Tree", "2-line rows", "Remote host"],
    sidebarMode: "threads",
    appearance: {
      ...FULL_BLOCKS_BASE,
    },
  },
  {
    id: "dual-host-focus",
    label: "Dual-Host Focus",
    tagline:
      "Clean worktree hierarchy across devices with crisp 1-line threads and zero redundant chrome.",
    summaryChips: ["Always worktrees", "1-line compact", "Diff + PR", "Remote host"],
    sidebarMode: "threads",
    appearance: {
      ...FULL_BLOCKS_BASE,
      sidebarRowLayout: {
        top: [
          "status:dot",
          "pin",
          "title:truncate",
          "spacer",
          "host:remote",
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
      },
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
    tagline:
      "Cross-project Needs-you / Working / Unread / Recent triage in scannable 1-line rows.",
    summaryChips: ["Focus lanes", "1-line compact", "Project + Branch", "Quiet chrome"],
    sidebarMode: "focus",
    appearance: {
      ...FULL_BLOCKS_BASE,
      sidebarRowLayout: {
        top: [
          "status:dot",
          "pin",
          "title:truncate",
          "spacer",
          "project:cross-project",
          "branch:compact",
          "host:remote",
          "pullRequest",
          "children:tree",
          "time:smart",
        ],
        middle: [],
        bottom: [],
        hidden: ["conflict", "diff", "subagents", "provider"],
        keep: [],
      },
      showFeaturesSurface: "auto",
      showGroupTabs: false,
      worktreeGrouping: "flat",
      showWorkingSection: true,
      showInactiveWorktrees: false,
      showFeatureLinkRow: false,
    },
  },
  {
    id: "ultra-zen",
    label: "Ultra Zen",
    tagline:
      "Distraction-free conversation stream with minimal row chrome and bottom switcher hidden.",
    summaryChips: ["Focus stream", "Text-first", "No bottom bar", "Chip children"],
    sidebarMode: "focus",
    appearance: {
      ...FULL_BLOCKS_BASE,
      sidebarRowLayout: {
        top: ["pin", "title:truncate", "spacer", "children:chip", "time:smart"],
        middle: [],
        bottom: [],
        hidden: [
          "status:dot",
          "project:cross-project",
          "branch:wide",
          "conflict",
          "host:remote",
          "diff",
          "pullRequest",
          "subagents",
          "provider",
        ],
        keep: [],
      },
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
    sidebarTextSize: preferences.sidebarTextSize,
    sidebarRowLayout: storedSidebarRowLayout(preferences.sidebarRowLayout),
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
  readonly preferences: HarborPreferences;
  readonly hostCount?: number;
}): SidebarElementCapabilities {
  const { sidebarMode, preferences, hostCount } = input;
  const isTree = sidebarMode === "threads";
  const isWorkspaces = sidebarMode === "workspaces";
  const isFocus = sidebarMode === "focus";
  const { showGroupTabs, showGroupHeaders, worktreeGrouping, sidebarRowLayout } =
    preferences;
  const dedupeApplicable = isTree && worktreeGrouping !== "flat";
  const childPlacement = findSidebarRowItemPlacement(sidebarRowLayout, "children");
  const childTreeActive =
    childPlacement.visible && (childPlacement.form ?? "tree") === "tree";
  const hostPlacement = findSidebarRowItemPlacement(sidebarRowLayout, "host");
  const hostRemoteMode =
    hostPlacement.visible && (hostPlacement.form ?? "remote") === "remote";
  const branchVisible = isSidebarRowItemVisible(sidebarRowLayout, "branch");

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
    remoteHostNote:
      hostRemoteMode && hostCount !== undefined && hostCount <= 1
        ? "Only one machine is currently detected, so Remote-only stays quiet until another host appears."
        : null,
  };
}
