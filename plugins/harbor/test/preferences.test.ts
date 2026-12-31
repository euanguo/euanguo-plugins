import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ALL_FEATURE_ROW_ICONS_PATCH,
  DEFAULT_FEATURE_BASE_BRANCH,
  DEFAULT_FEATURE_BRANCH_TEMPLATE,
  FEATURE_ROW_ICON_ITEMS,
  FEATURE_ROW_ICON_OPTIONS,
  featureRowIconPatch,
  harborPreferenceStyle,
  PALETTE_PRESET_OPTIONS,
  PALETTE_PRESETS,
  resolveHarborPreferences,
  resolvePalette,
  SEMANTIC_COLOR_ROLES,
  visibleFeatureRowIconCount,
  visibleWorkspaceRowBadgeCount,
  WORKSPACE_ROW_BADGE_ITEMS,
  WORKSPACE_ROW_BADGE_OPTIONS,
  workspaceRowBadgePatch,
} from "../lib/domain/preferences.ts";

import {
  DEFAULT_SIDEBAR_ROW_LAYOUT,
  findSidebarRowItemPlacement,
  isSidebarRowCompact,
  resolveSidebarRowLayout,
} from "../lib/domain/thread-row-layout.ts";
import {
  DEFAULT_SIDEBAR_SECTION_LAYOUT,
  featuresSurfaceModeFromLayout,
  findSidebarSectionPlacement,
  isSidebarSectionVisible,
  pinnedScopeFromLayout,
  resolveSidebarSectionLayout,
} from "../lib/domain/sidebar-section-layout.ts";

describe("resolveHarborPreferences", () => {
  it("falls back to slim appearance:v2 defaults when undefined", () => {
    const prefs = resolveHarborPreferences(undefined);
    assert.equal(prefs.palettePreset, "Default");
    assert.equal(prefs.sidebarTextSize, "default");
    assert.deepEqual(prefs.sidebarRowLayout, DEFAULT_SIDEBAR_ROW_LAYOUT);
    assert.equal(isSidebarRowCompact(prefs.sidebarRowLayout), false);
    assert.equal(prefs.worktreeLabel, "alias-over-branch");
    assert.equal(prefs.defaultChildrenExpanded, true);
    assert.equal(prefs.showQuickActions, true);
    assert.equal(prefs.pageSize, 5);
    assert.equal(prefs.autoProjectIcons, true);
    assert.equal(prefs.workspaceOwnership, "filesystem");
    assert.equal(prefs.showUnregisteredWorktrees, false);
    assert.equal(prefs.groupByRepository, false);
    assert.equal(prefs.showTitleAttention, false);
    assert.equal(prefs.featureBranchTemplate, DEFAULT_FEATURE_BRANCH_TEMPLATE);
    assert.equal(prefs.featureDefaultBase, DEFAULT_FEATURE_BASE_BRANCH);
    assert.deepEqual(prefs.featureRowIcons, {
      repoCount: true,
      newThread: true,
      hub: true,
      disclosure: true,
    });
    assert.deepEqual(prefs.sidebarSectionLayout, DEFAULT_SIDEBAR_SECTION_LAYOUT);
    assert.equal(featuresSurfaceModeFromLayout(prefs.sidebarSectionLayout), "always");
    assert.equal(isSidebarSectionVisible(prefs.sidebarSectionLayout, "groupTabs"), true);
    assert.equal(prefs.worktreeGrouping, "flat");
    assert.equal(isSidebarSectionVisible(prefs.sidebarSectionLayout, "pinned"), true);
    assert.equal(isSidebarSectionVisible(prefs.sidebarSectionLayout, "bots"), true);
    assert.equal(isSidebarSectionVisible(prefs.sidebarSectionLayout, "working"), false);
    assert.equal(isSidebarSectionVisible(prefs.sidebarSectionLayout, "snoozed"), true);
    assert.equal(isSidebarSectionVisible(prefs.sidebarSectionLayout, "settled"), true);
    assert.equal(isSidebarSectionVisible(prefs.sidebarSectionLayout, "modeSwitcher"), true);
    assert.equal(prefs.showBulkSelectButton, true);
    assert.equal(prefs.showGroupManageButton, true);
    assert.equal(prefs.hideAllGroupTabWhenGrouped, false);
    assert.equal(prefs.headerWorkspaceTabs, "auto");
    assert.equal(prefs.enableHoverPreview, true);
    assert.equal(prefs.showGroupHeaders, true);
    assert.equal(prefs.groupShowIcon, true);
    assert.equal(prefs.groupShowRollup, true);
    assert.equal(prefs.projectBadgeDisplay, "icon");
    assert.equal(prefs.projectShowRollup, true);
    assert.equal(prefs.projectShowQuickActions, true);
    assert.equal(prefs.showInactiveWorktrees, true);
    assert.equal(prefs.showFeatureLinkRow, true);
    assert.equal(prefs.workspaceRowLayout, "two-line");
    assert.equal(prefs.workspaceGlyphMode, "separate");
    assert.equal(prefs.botStatusDisplay, "badge");
    assert.equal(prefs.workspaceActionsVisibility, "always");
    assert.equal(prefs.workspaceHostScope, "remote-only");
    assert.equal(prefs.workspaceHostStyle, "icon");
    assert.equal(prefs.workspaceShowBranch, false);
    assert.equal(prefs.workspaceShowThreadCount, true);
    assert.equal(prefs.workspaceShowPullRequest, true);
    assert.equal(prefs.workspaceShowDiff, true);
    assert.equal(prefs.workspaceShowLastActive, true);
    assert.equal(prefs.workspaceShowConflict, true);
    assert.equal(prefs.diffDisplayMode, "full");
    assert.equal(prefs.dedupeWorktreeRows, true);
  });

  it("resolves explicit composable sidebar overrides cleanly", () => {
    const customStoredLayout = {
      top: ["pin", "title:wrap", "spacer", "time:time-only"],
      middle: ["host:always"],
      bottom: [],
      hidden: [
        "status",
        "branch",
        "diff",
        "pullRequest",
        "provider",
        "project",
        "subagents",
        "children",
        "conflict",
      ],
      keep: ["middle" as const],
    };
    const customStoredSectionLayout = {
      top: ["pinned:active-group", "featuresSwitch:auto"],
      before: ["working"],
      after: ["snoozed"],
      bottom: [],
      hidden: ["groupTabs:always", "settled", "modeSwitcher:compact"],
    };
    const prefs = resolveHarborPreferences({
      sidebarRowLayout: customStoredLayout,
      sidebarSectionLayout: customStoredSectionLayout,
      worktreeGrouping: "always",
      showBulkSelectButton: false,
      showGroupManageButton: false,
      hideAllGroupTabWhenGrouped: true,
      headerWorkspaceTabs: "off",
      enableHoverPreview: false,
      showGroupHeaders: false,
      groupShowIcon: false,
      groupShowRollup: false,
      projectBadgeDisplay: "dot",
      projectShowRollup: false,
      projectShowQuickActions: false,
      showInactiveWorktrees: false,
      showFeatureLinkRow: false,
      workspaceRowLayout: "single-line",
      workspaceGlyphMode: "merged",
      workspaceActionsVisibility: "hover",
      workspaceHostScope: "always",
      workspaceHostStyle: "label",
      workspaceShowBranch: true,
      workspaceShowThreadCount: false,
      workspaceShowPullRequest: false,
      workspaceShowDiff: false,
      workspaceShowLastActive: false,
      workspaceShowConflict: false,
      diffDisplayMode: "major-only",
      dedupeWorktreeRows: false,
    });
    assert.equal(featuresSurfaceModeFromLayout(prefs.sidebarSectionLayout), "auto");
    assert.equal(isSidebarSectionVisible(prefs.sidebarSectionLayout, "groupTabs"), false);
    assert.equal(prefs.worktreeGrouping, "always");
    assert.equal(pinnedScopeFromLayout(prefs.sidebarSectionLayout), "active-group");
    assert.equal(findSidebarSectionPlacement(prefs.sidebarSectionLayout, "working").zone, "before");
    assert.equal(isSidebarSectionVisible(prefs.sidebarSectionLayout, "snoozed"), true);
    assert.equal(isSidebarSectionVisible(prefs.sidebarSectionLayout, "settled"), false);
    assert.equal(isSidebarSectionVisible(prefs.sidebarSectionLayout, "modeSwitcher"), false);
    assert.deepEqual(
      prefs.sidebarSectionLayout,
      resolveSidebarSectionLayout(customStoredSectionLayout),
    );
    assert.deepEqual(
      prefs.sidebarRowLayout,
      resolveSidebarRowLayout(customStoredLayout),
    );
    assert.equal(findSidebarRowItemPlacement(prefs.sidebarRowLayout, "host").form, "always");
    assert.equal(findSidebarRowItemPlacement(prefs.sidebarRowLayout, "status").visible, false);
    assert.equal(prefs.showBulkSelectButton, false);
    assert.equal(prefs.showGroupManageButton, false);
    assert.equal(prefs.hideAllGroupTabWhenGrouped, true);
    assert.equal(prefs.headerWorkspaceTabs, "off");
    assert.equal(prefs.enableHoverPreview, false);
    assert.equal(prefs.showGroupHeaders, false);
    assert.equal(prefs.groupShowIcon, false);
    assert.equal(prefs.groupShowRollup, false);
    assert.equal(prefs.projectBadgeDisplay, "dot");
    assert.equal(prefs.projectShowRollup, false);
    assert.equal(prefs.projectShowQuickActions, false);
    assert.equal(prefs.showInactiveWorktrees, false);
    assert.equal(prefs.showFeatureLinkRow, false);
    assert.equal(prefs.workspaceRowLayout, "single-line");
    assert.equal(prefs.workspaceGlyphMode, "merged");
    assert.equal(prefs.workspaceActionsVisibility, "hover");
    assert.equal(prefs.workspaceHostScope, "always");
    assert.equal(prefs.workspaceHostStyle, "label");
    assert.equal(prefs.workspaceShowBranch, true);
    assert.equal(prefs.workspaceShowThreadCount, false);
    assert.equal(prefs.workspaceShowPullRequest, false);
    assert.equal(prefs.workspaceShowDiff, false);
    assert.equal(prefs.workspaceShowLastActive, false);
    assert.equal(prefs.workspaceShowConflict, false);
    assert.equal(prefs.diffDisplayMode, "major-only");
    assert.equal(prefs.dedupeWorktreeRows, false);
  });

  it("falls back safely on invalid composable preference values", () => {
    const prefs = resolveHarborPreferences({
      worktreeGrouping: "invalid",
      sidebarRowLayout: "not-an-object",
      sidebarSectionLayout: "bad",
      projectBadgeDisplay: "emoji",
      headerWorkspaceTabs: 123,
      workspaceRowLayout: "three-line",
      workspaceGlyphMode: "stacked",
      botStatusDisplay: "hidden",
      workspaceActionsVisibility: "sometimes",
      workspaceHostScope: "never",
      workspaceHostStyle: "badge",
      diffDisplayMode: "minimal",
      workspaceShowBranch: "no",
      dedupeWorktreeRows: "sometimes",
    });
    assert.equal(prefs.worktreeGrouping, "flat");
    assert.equal(prefs.sidebarTextSize, "default");
    assert.deepEqual(prefs.sidebarRowLayout, DEFAULT_SIDEBAR_ROW_LAYOUT);
    assert.deepEqual(prefs.sidebarSectionLayout, DEFAULT_SIDEBAR_SECTION_LAYOUT);
    assert.equal(prefs.projectBadgeDisplay, "icon");
    assert.equal(prefs.headerWorkspaceTabs, "auto");
    assert.equal(prefs.workspaceRowLayout, "two-line");
    assert.equal(prefs.workspaceGlyphMode, "separate");
    assert.equal(prefs.botStatusDisplay, "badge");
    assert.equal(prefs.workspaceActionsVisibility, "always");
    assert.equal(prefs.workspaceHostScope, "remote-only");
    assert.equal(prefs.workspaceHostStyle, "icon");
    assert.equal(prefs.diffDisplayMode, "full");
    assert.equal(prefs.workspaceShowBranch, false);
    assert.equal(prefs.dedupeWorktreeRows, true);
  });

  it("ignores malformed or removed legacy keys safely", () => {
    const malformed = resolveHarborPreferences({
      palettePreset: "Custom",
      rowDensity: "three-line",
      sidebarTextSize: "giant",
      statusDisplay: "spinner",
      rowShowBranch: false,
      sidebarRowLayout: { top: 42 },
      worktreeLabel: "unknown",
      defaultChildExpansion: "maybe",
      workspaceOwnership: "bb claims",
      showQuickActions: "no",
      pageSize: Number.NaN,
      autoProjectIcons: 1,
      showTitleAttention: "yes",
      featureBranchTemplate: "bad\u0007name",
      featureDefaultBase: "main\nnext",
      featureRowShowRepoCount: "false",
      featureRowShowNewThread: 0,
      featureRowShowHub: null as unknown as boolean,
      featureRowShowDisclosure: "hide",
    });

    assert.equal(malformed.palettePreset, "Default");
    assert.deepEqual(malformed.sidebarRowLayout, DEFAULT_SIDEBAR_ROW_LAYOUT);
    assert.equal(malformed.sidebarTextSize, "default");
    assert.equal(malformed.worktreeLabel, "alias-over-branch");
    assert.equal(malformed.defaultChildrenExpanded, true);
    assert.equal(malformed.workspaceOwnership, "filesystem");
    assert.equal(malformed.showQuickActions, true);
    assert.equal(malformed.pageSize, 5);
    assert.equal(malformed.autoProjectIcons, true);
    assert.equal(malformed.showTitleAttention, false);
    assert.equal(
      malformed.featureBranchTemplate,
      DEFAULT_FEATURE_BRANCH_TEMPLATE,
    );
    assert.equal(malformed.featureDefaultBase, DEFAULT_FEATURE_BASE_BRANCH);
    assert.deepEqual(malformed.featureRowIcons, {
      repoCount: true,
      newThread: true,
      hub: true,
      disclosure: true,
    });
  });

  it("resolves valid compact/expanded options, booleans, and clamped pageSize", () => {
    const prefs = resolveHarborPreferences({
      palettePreset: "High contrast",
      sidebarTextSize: "large",
      sidebarRowLayout: {
        top: ["status:icon", "title:wrap"],
        middle: [],
        bottom: [],
        keep: [],
      },
      worktreeLabel: "alias-and-branch",
      defaultChildExpansion: "collapsed",
      showQuickActions: false,
      pageSize: 25,
      autoProjectIcons: false,
      workspaceOwnership: "claimed",
      showUnregisteredWorktrees: true,
      groupByRepository: true,
      showTitleAttention: true,
      featureBranchTemplate: "  topic/{slug} ",
      featureDefaultBase: " main ",
      featureRowShowRepoCount: false,
      featureRowShowNewThread: false,
      featureRowShowHub: true,
      featureRowShowDisclosure: false,
    });

    assert.equal(prefs.palettePreset, "High contrast");
    assert.equal(prefs.sidebarTextSize, "large");
    assert.equal(
      findSidebarRowItemPlacement(prefs.sidebarRowLayout, "status").form,
      "icon",
    );
    assert.equal(
      findSidebarRowItemPlacement(prefs.sidebarRowLayout, "title").form,
      "wrap",
    );
    assert.equal(prefs.worktreeLabel, "alias-and-branch");
    assert.equal(prefs.defaultChildrenExpanded, false);
    assert.equal(prefs.showQuickActions, false);
    assert.equal(prefs.pageSize, 25);
    assert.equal(prefs.autoProjectIcons, false);
    assert.equal(prefs.workspaceOwnership, "claimed");
    assert.equal(prefs.showUnregisteredWorktrees, true);
    assert.equal(prefs.groupByRepository, true);
    assert.equal(prefs.showTitleAttention, true);
    assert.equal(prefs.featureBranchTemplate, "topic/{slug}");
    assert.equal(prefs.featureDefaultBase, "main");
    assert.deepEqual(prefs.featureRowIcons, {
      repoCount: false,
      newThread: false,
      hub: true,
      disclosure: false,
    });
  });

  it("clamps out-of-range pageSize values cleanly", () => {
    assert.equal(resolveHarborPreferences({ pageSize: 0 }).pageSize, 1);
    assert.equal(resolveHarborPreferences({ pageSize: -10 }).pageSize, 1);
    assert.equal(resolveHarborPreferences({ pageSize: 5000 }).pageSize, 100);
  });

  it("exposes exactly the 3 curated palettes with all semantic color roles", () => {
    assert.deepEqual(PALETTE_PRESET_OPTIONS, [
      "Default",
      "High contrast",
      "Colorblind-friendly",
    ]);

    for (const preset of PALETTE_PRESET_OPTIONS) {
      const palette = resolvePalette(preset);
      assert.deepEqual(palette, PALETTE_PRESETS[preset]);
      for (const role of SEMANTIC_COLOR_ROLES) {
        assert.equal(typeof palette[role], "string");
        assert.ok(palette[role].length > 0);
      }
    }
  });

  it("projects resolved palette colors onto CSS custom properties", () => {
    const prefs = resolveHarborPreferences({
      palettePreset: "Colorblind-friendly",
    });
    const style = harborPreferenceStyle(prefs) as Record<string, string>;
    assert.equal(
      style["--harbor-status-working"],
      PALETTE_PRESETS["Colorblind-friendly"].working,
    );
    assert.equal(
      style["--harbor-pr-merged"],
      PALETTE_PRESETS["Colorblind-friendly"].prMerged,
    );
  });

  it("maps Feature row icon visibility patches and counts inline icons cleanly", () => {
    assert.deepEqual(FEATURE_ROW_ICON_OPTIONS, [
      "repoCount",
      "newThread",
      "hub",
      "disclosure",
    ]);
    assert.equal(FEATURE_ROW_ICON_ITEMS.length, 4);
    assert.deepEqual(featureRowIconPatch("repoCount", false), {
      featureRowShowRepoCount: false,
    });
    assert.deepEqual(featureRowIconPatch("newThread", false), {
      featureRowShowNewThread: false,
    });
    assert.deepEqual(featureRowIconPatch("hub", true), {
      featureRowShowHub: true,
    });
    assert.deepEqual(featureRowIconPatch("disclosure", false), {
      featureRowShowDisclosure: false,
    });
    assert.equal(
      visibleFeatureRowIconCount({
        repoCount: false,
        newThread: true,
        hub: false,
        disclosure: true,
      }),
      2,
    );
    const resetPrefs = resolveHarborPreferences(ALL_FEATURE_ROW_ICONS_PATCH);
    assert.equal(visibleFeatureRowIconCount(resetPrefs.featureRowIcons), 4);
  });

  it("maps Workspace row badge patches and counts enabled badges", () => {
    assert.deepEqual(WORKSPACE_ROW_BADGE_OPTIONS, [
      "branch",
      "threadCount",
      "pullRequest",
      "diff",
      "lastActive",
      "conflict",
    ]);
    assert.equal(WORKSPACE_ROW_BADGE_ITEMS.length, 6);
    assert.deepEqual(workspaceRowBadgePatch("branch", false), {
      workspaceShowBranch: false,
    });
    assert.deepEqual(workspaceRowBadgePatch("lastActive", false), {
      workspaceShowLastActive: false,
    });
    const prefs = resolveHarborPreferences({
      workspaceShowBranch: false,
      workspaceShowDiff: false,
    });
    assert.equal(visibleWorkspaceRowBadgeCount(prefs), 4);
  });
});
