/**
 * Curated sidebar presets, derived active-preset matching, and explicit
 * cross-element compatibility rules.
 *
 * Presets apply directly to `appearance:v2` and `viewPreferences` instead of
 * introducing a hidden override layer: every element switch below remains true
 * to its stored state and flipping any toggle turns the preset status cleanly
 * to `"custom"`.
 */

import type {
  AppearanceValues,
  HostBadgeMode,
  RowDensity,
  SidebarMode,
  SidebarPresetId,
  WorktreeGroupingMode,
} from "../schemas/settings.ts";
import type { HarborPreferences } from "./preferences.ts";

export interface SidebarPresetDefinition {
  readonly id: SidebarPresetId;
  readonly label: string;
  readonly tagline: string;
  readonly summaryChips: readonly string[];
  readonly sidebarMode: SidebarMode;
  readonly appearance: Readonly<
    Pick<
      AppearanceValues,
      | "showFeaturesSurface"
      | "showGroupTabs"
      | "worktreeGrouping"
      | "showPinnedSection"
      | "showWorkingSection"
      | "showParkedShelves"
      | "rowDensity"
      | "rowHostDisplay"
      | "rowShowBranch"
      | "rowShowDiffCounts"
      | "rowShowPullRequest"
      | "rowShowProvider"
      | "rowShowTime"
      | "rowShowProjectBadge"
    >
  >;
}

export const SIDEBAR_PRESETS: readonly SidebarPresetDefinition[] = [
  {
    id: "work-cockpit",
    label: "Work Cockpit",
    tagline: "Multi-repo Features + project groups + adaptive worktrees.",
    summaryChips: ["Features", "Project Tree", "Detailed rows", "Remote host"],
    sidebarMode: "threads",
    appearance: {
      showFeaturesSurface: true,
      showGroupTabs: true,
      worktreeGrouping: "multi-only",
      showPinnedSection: true,
      showWorkingSection: false,
      showParkedShelves: true,
      rowDensity: "detailed",
      rowHostDisplay: "remote-only",
      rowShowBranch: true,
      rowShowDiffCounts: true,
      rowShowPullRequest: true,
      rowShowProvider: true,
      rowShowTime: true,
      rowShowProjectBadge: true,
    },
  },
  {
    id: "dual-host-focus",
    label: "Dual-Host Focus",
    tagline: "Clean project & worktree hierarchy without multi-repo Feature chrome.",
    summaryChips: ["No Features bar", "Always worktrees", "Diff + PR", "Remote host"],
    sidebarMode: "threads",
    appearance: {
      showFeaturesSurface: false,
      showGroupTabs: true,
      worktreeGrouping: "always",
      showPinnedSection: true,
      showWorkingSection: false,
      showParkedShelves: true,
      rowDensity: "detailed",
      rowHostDisplay: "remote-only",
      rowShowBranch: true,
      rowShowDiffCounts: true,
      rowShowPullRequest: true,
      rowShowProvider: true,
      rowShowTime: true,
      rowShowProjectBadge: true,
    },
  },
  {
    id: "minimal-inbox",
    label: "Minimal Inbox",
    tagline: "Cross-project Needs-attention / Working / Recent triage in slim rows.",
    summaryChips: ["Focus lanes", "1-line compact", "Branch + Host", "Quiet chrome"],
    sidebarMode: "focus",
    appearance: {
      showFeaturesSurface: false,
      showGroupTabs: false,
      worktreeGrouping: "flat",
      showPinnedSection: true,
      showWorkingSection: true,
      showParkedShelves: true,
      rowDensity: "compact",
      rowHostDisplay: "remote-only",
      rowShowBranch: true,
      rowShowDiffCounts: false,
      rowShowPullRequest: true,
      rowShowProvider: false,
      rowShowTime: true,
      rowShowProjectBadge: true,
    },
  },
] as const;

export function getSidebarPreset(id: SidebarPresetId): SidebarPresetDefinition {
  const [fallback] = SIDEBAR_PRESETS;
  const found = SIDEBAR_PRESETS.find((preset) => preset.id === id);
  if (found !== undefined) return found;
  if (fallback === undefined) {
    throw new Error("SIDEBAR_PRESETS must declare at least one preset.");
  }
  return fallback;
}

/**
 * Derive which named preset matches the current configuration, or `"custom"`.
 */
export function detectActiveSidebarPreset(
  preferences: Pick<
    HarborPreferences,
    keyof SidebarPresetDefinition["appearance"]
  >,
  sidebarMode: SidebarMode,
): SidebarPresetId | "custom" {
  for (const preset of SIDEBAR_PRESETS) {
    if (preset.sidebarMode !== sidebarMode) continue;
    const entries = Object.entries(preset.appearance) as [
      keyof SidebarPresetDefinition["appearance"],
      boolean | RowDensity | WorktreeGroupingMode | HostBadgeMode,
    ][];
    if (entries.every(([key, value]) => preferences[key] === value)) {
      return preset.id;
    }
  }
  return "custom";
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
  readonly remoteHostNote: string | null;
}

/**
 * Explicit cross-element dependency rules so incompatible combinations are
 * explained directly instead of turning into silent no-ops.
 */
export function resolveSidebarCapabilities(input: {
  readonly sidebarMode: SidebarMode;
  readonly rowHostDisplay: HostBadgeMode;
  readonly hostCount?: number;
}): SidebarElementCapabilities {
  const { sidebarMode, rowHostDisplay, hostCount } = input;
  const isTree = sidebarMode === "threads";
  const isWorkspaces = sidebarMode === "workspaces";
  const isFocus = sidebarMode === "focus";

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
        ? "Built directly into Focus mode as the Working lane."
        : "Workspaces mode surfaces live runs directly on workspace cards.",
    showPinnedSectionApplicable: !isWorkspaces,
    showPinnedSectionNote: isWorkspaces
      ? "Workspaces mode keeps rows anchored under their project."
      : null,
    projectBadgeApplicable: !isWorkspaces,
    projectBadgeNote: isWorkspaces
      ? "Shown on Focus, Working, and Pinned rows across projects."
      : "Shown in cross-project lists (Focus lanes, Working strip, and Pinned).",
    remoteHostNote:
      rowHostDisplay === "remote-only" && hostCount !== undefined && hostCount <= 1
        ? "Only one machine is currently detected, so remote badges stay quiet until another host appears."
        : null,
  };
}
