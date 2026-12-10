/**
 * Shared declarative appearance control specs and layout choice codecs used by
 * both the sidebar Quick View Popover and Settings / Harbor Studio panels.
 */
import type { AppearanceKey } from "@/lib/domain/appearance";
import {
  SIDEBAR_TEXT_SIZE_OPTIONS,
  WORKTREE_GROUPING_OPTIONS,
  type SidebarRowItemForm,
  type SidebarRowItemId,
} from "@/lib/domain/constants";
import type { HarborPreferences } from "@/lib/domain/preferences";
import type { SidebarElementCapabilities } from "@/lib/domain/sidebar-presets";
import {
  findSidebarSectionPlacement,
  moveSidebarSection,
  setSidebarSectionForm,
  setSidebarSectionVisible,
  type SidebarSectionLayout,
} from "@/lib/domain/sidebar-section-layout";
import {
  findSidebarRowItemPlacement,
  moveSidebarRowToken,
  resolveSidebarRowLayout,
  setSidebarRowTokenForm,
  toggleSidebarRowItemVisibility,
  type SidebarRowLayout,
} from "@/lib/domain/thread-row-layout";

export interface ControlOption<T extends string = string> {
  readonly value: T;
  readonly label: string;
}

export interface StudioBoolSpec {
  readonly id: string;
  readonly patchKey: AppearanceKey;
  readonly group: "containers" | "features" | "defaults";
  readonly label: string;
  readonly hint: string;
  readonly searchTerms?: string;
  readonly read: (prefs: HarborPreferences) => boolean;
  readonly isDisabled?: (caps: SidebarElementCapabilities) => boolean;
  readonly resolveHint?: (caps: SidebarElementCapabilities) => string | undefined;
}

export const TEXT_SIZE_SEGMENT_OPTIONS: readonly ControlOption[] = SIDEBAR_TEXT_SIZE_OPTIONS.map(
  (value) => ({
    value,
    label: value === "compact" ? "Compact" : value === "large" ? "Large" : "Default",
  }),
);

export const WORKTREE_GROUPING_SEGMENT_OPTIONS: readonly ControlOption[] =
  WORKTREE_GROUPING_OPTIONS.map((value) => ({
    value,
    label: value === "flat" ? "Flat" : value === "always" ? "Always" : "Multi-only",
  }));

export const PROJECT_BADGE_SEGMENT_OPTIONS: readonly ControlOption[] = [
  { value: "icon", label: "Icon" },
  { value: "swatch", label: "Swatch" },
  { value: "dot", label: "Dot" },
  { value: "off", label: "Off" },
];

export const WORKTREE_LABEL_SEGMENT_OPTIONS: readonly ControlOption[] = [
  { value: "alias-over-branch", label: "Alias first" },
  { value: "alias-and-branch", label: "Both" },
  { value: "branch-only", label: "Branch only" },
];

export const HEADER_TABS_SEGMENT_OPTIONS: readonly ControlOption[] = [
  { value: "auto", label: "Auto" },
  { value: "always", label: "Always" },
  { value: "off", label: "Off" },
];

export const CHILD_EXPANSION_SEGMENT_OPTIONS: readonly ControlOption[] = [
  { value: "expanded", label: "Expanded" },
  { value: "collapsed", label: "Collapsed" },
];

export const WORKSPACE_OWNERSHIP_SEGMENT_OPTIONS: readonly ControlOption[] = [
  { value: "filesystem", label: "Filesystem" },
  { value: "claimed", label: "Claimed only" },
];

export const STUDIO_BOOL_SPECS: readonly StudioBoolSpec[] = [
  {
    id: "showGroupHeaders",
    patchKey: "showGroupHeaders",
    group: "containers",
    label: "Group headers",
    hint: "Collapsible group/machine dividers",
    read: (p) => p.showGroupHeaders,
  },
  {
    id: "groupShowIcon",
    patchKey: "groupShowIcon",
    group: "containers",
    label: "Group icons",
    hint: "Custom icon before group title",
    resolveHint: (c) => c.groupHeaderElementsNote ?? undefined,
    isDisabled: (c) => !c.groupHeaderElementsApplicable,
    read: (p) => p.groupShowIcon,
  },
  {
    id: "groupShowRollup",
    patchKey: "groupShowRollup",
    group: "containers",
    label: "Group counts",
    hint: "Folded status tallies",
    resolveHint: (c) => c.groupHeaderElementsNote ?? undefined,
    isDisabled: (c) => !c.groupHeaderElementsApplicable,
    read: (p) => p.groupShowRollup,
  },
  {
    id: "hideAllGroupTabWhenGrouped",
    patchKey: "hideAllGroupTabWhenGrouped",
    group: "containers",
    label: "Hide All tab when grouped",
    hint: "Omit All tab when zero ungrouped projects exist",
    resolveHint: (c) => c.hideAllGroupTabNote ?? undefined,
    isDisabled: (c) => !c.hideAllGroupTabApplicable,
    read: (p) => p.hideAllGroupTabWhenGrouped,
  },
  {
    id: "projectShowRollup",
    patchKey: "projectShowRollup",
    group: "containers",
    label: "Project rollup",
    hint: "Counts when project is folded",
    read: (p) => p.projectShowRollup,
  },
  {
    id: "projectShowQuickActions",
    patchKey: "projectShowQuickActions",
    group: "containers",
    label: "Project hover actions",
    hint: "Add chat, menu & chevron buttons",
    read: (p) => p.projectShowQuickActions,
  },
  {
    id: "dedupeWorktreeRows",
    patchKey: "dedupeWorktreeRows",
    group: "containers",
    label: "Dedupe worktree rows",
    hint: "Omit repeated branch/diff under worktrees",
    resolveHint: (c) => c.dedupeWorktreeRowsNote ?? undefined,
    isDisabled: (c) => !c.dedupeWorktreeRowsApplicable,
    read: (p) => p.dedupeWorktreeRows,
  },
  {
    id: "showInactiveWorktrees",
    patchKey: "showInactiveWorktrees",
    group: "containers",
    label: "Inactive worktrees",
    hint: "Folded drawer for quiet worktrees",
    read: (p) => p.showInactiveWorktrees,
  },
  {
    id: "workspaceShowThreadCount",
    patchKey: "workspaceShowThreadCount",
    group: "containers",
    label: "Workspace thread count",
    hint: "Conversation badge on Workspaces",
    read: (p) => p.workspaceShowThreadCount,
  },
  {
    id: "workspaceShowQuickActions",
    patchKey: "workspaceShowQuickActions",
    group: "containers",
    label: "Workspace actions",
    hint: "New chat & context menu buttons",
    read: (p) => p.workspaceShowQuickActions,
  },
  {
    id: "showFeatureLinkRow",
    patchKey: "showFeatureLinkRow",
    group: "features",
    label: "In-Feature cross-links",
    hint: "Links from project trees to Features",
    isDisabled: (c) => !c.featuresModuleActive,
    read: (p) => p.showFeatureLinkRow,
  },
  {
    id: "featureRowShowRepoCount",
    patchKey: "featureRowShowRepoCount",
    group: "features",
    label: "Feature repo count",
    hint: "Repo tally badge on Feature rows",
    isDisabled: (c) => !c.featuresModuleActive,
    read: (p) => p.featureRowIcons.repoCount,
  },
  {
    id: "featureRowShowNewThread",
    patchKey: "featureRowShowNewThread",
    group: "features",
    label: "Feature new chat",
    hint: "Quick + button on Feature rows",
    isDisabled: (c) => !c.featuresModuleActive,
    read: (p) => p.featureRowIcons.newThread,
  },
  {
    id: "featureRowShowHub",
    patchKey: "featureRowShowHub",
    group: "features",
    label: "Feature Hub button",
    hint: "Open Feature cockpit inline",
    isDisabled: (c) => !c.featuresModuleActive,
    read: (p) => p.featureRowIcons.hub,
  },
  {
    id: "featureRowShowDisclosure",
    patchKey: "featureRowShowDisclosure",
    group: "features",
    label: "Feature chevron",
    hint: "Inline expand/collapse arrow",
    isDisabled: (c) => !c.featuresModuleActive,
    read: (p) => p.featureRowIcons.disclosure,
  },
];

export const QUICK_ONE_LINE_LAYOUT = resolveSidebarRowLayout({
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
  hidden: ["project:cross-project", "branch:wide", "conflict", "subagents", "provider"],
  keep: [],
});

export type QuickPinnedChoice = "all-top" | "tab-top" | "tab-stream" | "off";
export type QuickFeaturesChoice = "always" | "auto" | "off";
export type QuickModeBarChoice = "full" | "compact" | "off";

export function readPinnedChoice(layout: SidebarSectionLayout): QuickPinnedChoice {
  const p = findSidebarSectionPlacement(layout, "pinned");
  if (p.zone === "hidden") return "off";
  if (p.token.form === "active-group") {
    return p.zone === "before" || p.zone === "after" ? "tab-stream" : "tab-top";
  }
  return "all-top";
}

export function applyPinnedChoiceLayout(
  layout: SidebarSectionLayout,
  choice: QuickPinnedChoice,
): SidebarSectionLayout {
  if (choice === "off") return setSidebarSectionVisible(layout, "pinned", false);
  const current = findSidebarSectionPlacement(layout, "pinned");
  const targetZone = choice === "tab-stream" ? "before" : "top";
  const targetForm = choice === "all-top" ? "all-groups" : "active-group";
  const moved =
    current.zone === targetZone
      ? layout
      : moveSidebarSection(
          layout,
          "pinned",
          targetZone,
          targetZone === "top" ? Math.min(1, layout.top.length) : 0,
        );
  return setSidebarSectionForm(moved, "pinned", targetForm);
}

export function applySectionVisibilityForm(
  layout: SidebarSectionLayout,
  id: "featuresSwitch" | "modeSwitcher",
  choice: string,
): SidebarSectionLayout {
  if (choice === "off") return setSidebarSectionVisible(layout, id, false);
  return setSidebarSectionForm(setSidebarSectionVisible(layout, id, true), id, choice as never);
}

export function applyRowTokenChoice(
  layout: SidebarRowLayout,
  id: Exclude<SidebarRowItemId, "spacer" | "title">,
  next: string,
  defaultLine: "top" | "bottom",
): SidebarRowLayout {
  if (next === "off") {
    return moveSidebarRowToken(layout, id, "hidden", Number.POSITIVE_INFINITY);
  }
  const placement = findSidebarRowItemPlacement(layout, id);
  const ensured = placement.visible
    ? layout
    : toggleSidebarRowItemVisibility(layout, id, true, defaultLine);
  return setSidebarRowTokenForm(ensured, id, next as SidebarRowItemForm);
}
