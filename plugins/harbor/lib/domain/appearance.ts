/**
 * The appearance settings (`appearance:v2`): curated sidebar, color preset, and
 * workspace defaults stored in a single plugin KV row.
 *
 * Upgraded directly without migration decoders or legacy key shims: unknown
 * keys or malformed values fall back cleanly to `APPEARANCE_DEFAULTS`.
 */

import {
  DEFAULT_FEATURE_BASE_BRANCH,
  DEFAULT_FEATURE_BRANCH_TEMPLATE,
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  MIN_PAGE_SIZE,
} from "./constants.ts";
import type {
  AppearanceKey,
  AppearanceValues,
} from "../schemas/settings.ts";
import { resolvePageSize } from "./paging.ts";
import {
  CHILD_EXPANSION_OPTIONS,
  DIFF_DISPLAY_MODES,
  HEADER_WORKSPACE_TABS_OPTIONS,
  HOST_BADGE_SCOPES,
  HOST_BADGE_STYLES,
  PALETTE_PRESET_OPTIONS,
  PROJECT_BADGE_DISPLAY_OPTIONS,
  SIDEBAR_TEXT_SIZE_OPTIONS,
  WORKSPACE_ACTIONS_VISIBILITIES,
  WORKSPACE_GLYPH_MODES,
  BOT_STATUS_DISPLAY_MODES,
  WORKSPACE_META_ALIGN_OPTIONS,
  WORKSPACE_OWNERSHIP_OPTIONS,
  WORKSPACE_ROW_LAYOUT_OPTIONS,
  WORKTREE_GROUPING_OPTIONS,
  WORKTREE_LABEL_OPTIONS,
  normalizeFeatureBranchTemplate,
  normalizeFeatureDefaultBase,
} from "./preferences.ts";
import { normalizeStoredSidebarRowLayout } from "./thread-row-layout.ts";
import { normalizeStoredSidebarSectionLayout } from "./sidebar-section-layout.ts";

/** The key the whole record lives under. One kv row, read and written whole. */
export const APPEARANCE_KV_KEY = "appearance:v2";

export type { AppearanceKey, AppearanceValues };

export const APPEARANCE_DEFAULTS: Readonly<AppearanceValues> = {
  palettePreset: "Default",
  sidebarTextSize: "default",
  sidebarRowLayout: {},
  sidebarSectionLayout: {},
  worktreeLabel: "alias-over-branch",
  defaultChildExpansion: "expanded",
  showQuickActions: true,
  pageSize: DEFAULT_PAGE_SIZE,
  autoProjectIcons: true,
  workspaceOwnership: "filesystem",
  showTitleAttention: false,
  showUnregisteredWorktrees: false,
  groupByRepository: false,
  featureBranchTemplate: DEFAULT_FEATURE_BRANCH_TEMPLATE,
  featureDefaultBase: DEFAULT_FEATURE_BASE_BRANCH,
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

export const APPEARANCE_KEYS = Object.keys(
  APPEARANCE_DEFAULTS,
) as readonly AppearanceKey[];

function isOption<const Options extends readonly string[]>(
  value: unknown,
  options: Options,
): value is Options[number] {
  return typeof value === "string" && options.includes(value);
}

/**
 * Strict validation for one appearance value against its schema rules.
 */
export function validAppearanceValue(
  key: AppearanceKey,
  value: unknown,
): boolean {
  switch (key) {
    case "palettePreset":
      return isOption(value, PALETTE_PRESET_OPTIONS);
    case "sidebarTextSize":
      return isOption(value, SIDEBAR_TEXT_SIZE_OPTIONS);
    case "sidebarRowLayout":
      return normalizeStoredSidebarRowLayout(value) !== null;
    case "sidebarSectionLayout":
      return normalizeStoredSidebarSectionLayout(value) !== null;
    case "worktreeLabel":
      return isOption(value, WORKTREE_LABEL_OPTIONS);
    case "defaultChildExpansion":
      return isOption(value, CHILD_EXPANSION_OPTIONS);
    case "workspaceOwnership":
      return isOption(value, WORKSPACE_OWNERSHIP_OPTIONS);
    case "worktreeGrouping":
      return isOption(value, WORKTREE_GROUPING_OPTIONS);
    case "headerWorkspaceTabs":
      return isOption(value, HEADER_WORKSPACE_TABS_OPTIONS);
    case "projectBadgeDisplay":
      return isOption(value, PROJECT_BADGE_DISPLAY_OPTIONS);
    case "workspaceRowLayout":
      return isOption(value, WORKSPACE_ROW_LAYOUT_OPTIONS);
    case "workspaceMetaAlign":
      return isOption(value, WORKSPACE_META_ALIGN_OPTIONS);
    case "workspaceGlyphMode":
      return isOption(value, WORKSPACE_GLYPH_MODES);
    case "botStatusDisplay":
      return isOption(value, BOT_STATUS_DISPLAY_MODES);
    case "workspaceActionsVisibility":
      return isOption(value, WORKSPACE_ACTIONS_VISIBILITIES);
    case "workspaceHostScope":
      return isOption(value, HOST_BADGE_SCOPES);
    case "workspaceHostStyle":
      return isOption(value, HOST_BADGE_STYLES);
    case "diffDisplayMode":
      return isOption(value, DIFF_DISPLAY_MODES);
    case "pageSize":
      return (
        typeof value === "number" &&
        Number.isInteger(value) &&
        value >= MIN_PAGE_SIZE &&
        value <= MAX_PAGE_SIZE
      );
    case "featureBranchTemplate":
      return normalizeFeatureBranchTemplate(value) !== null;
    case "featureDefaultBase":
      return normalizeFeatureDefaultBase(value) !== null;
    case "showQuickActions":
    case "autoProjectIcons":
    case "showTitleAttention":
    case "showUnregisteredWorktrees":
    case "groupByRepository":
    case "featureRowShowRepoCount":
    case "featureRowShowNewThread":
    case "featureRowShowHub":
    case "featureRowShowDisclosure":
    case "showBulkSelectButton":
    case "showGroupManageButton":
    case "hideAllGroupTabWhenGrouped":
    case "enableHoverPreview":
    case "showGroupHeaders":
    case "groupShowIcon":
    case "groupShowRollup":
    case "projectShowRollup":
    case "projectShowQuickActions":
    case "showInactiveWorktrees":
    case "showFeatureLinkRow":
    case "workspaceShowBranch":
    case "workspaceShowThreadCount":
    case "workspaceShowPullRequest":
    case "workspaceShowDiff":
    case "workspaceShowLastActive":
    case "workspaceShowConflict":
    case "dedupeWorktreeRows":
      return typeof value === "boolean";
  }
}

/**
 * Normalizes a candidate value into a valid stored entry, or `undefined` when
 * the value cannot be coerced.
 */
export function normalizeAppearanceValue<K extends AppearanceKey>(
  key: K,
  value: unknown,
): AppearanceValues[K] | undefined {
  if (key === "pageSize") {
    if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
    return resolvePageSize(value) as AppearanceValues[K];
  }
  if (key === "sidebarRowLayout") {
    return (normalizeStoredSidebarRowLayout(value) ?? undefined) as
      | AppearanceValues[K]
      | undefined;
  }
  if (key === "sidebarSectionLayout") {
    return (normalizeStoredSidebarSectionLayout(value) ?? undefined) as
      | AppearanceValues[K]
      | undefined;
  }
  if (key === "featureBranchTemplate") {
    return (normalizeFeatureBranchTemplate(value) ?? undefined) as
      | AppearanceValues[K]
      | undefined;
  }
  if (key === "featureDefaultBase") {
    return (normalizeFeatureDefaultBase(value) ?? undefined) as
      | AppearanceValues[K]
      | undefined;
  }
  return validAppearanceValue(key, value)
    ? (value as AppearanceValues[K])
    : undefined;
}

/**
 * Resolves a stored or untrusted appearance object over `APPEARANCE_DEFAULTS`.
 * Unknown keys and invalid values are ignored; finite `pageSize` is clamped.
 */
export function resolveAppearance(raw: unknown): AppearanceValues {
  const values: AppearanceValues = { ...APPEARANCE_DEFAULTS };
  if (typeof raw !== "object" || raw === null) return values;
  const record = raw as Record<string, unknown>;
  for (const key of APPEARANCE_KEYS) {
    const normalized = normalizeAppearanceValue(key, record[key]);
    if (normalized !== undefined) {
      (values as Record<AppearanceKey, unknown>)[key] = normalized;
    }
  }
  return values;
}
