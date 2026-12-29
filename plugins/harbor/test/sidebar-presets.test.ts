import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { APPEARANCE_DEFAULTS, resolveAppearance } from "../lib/domain/appearance.ts";
import { resolveHarborPreferences } from "../lib/domain/preferences.ts";
import {
  SIDEBAR_PRESETS,
  SIDEBAR_PRESET_BLOCK_KEYS,
  blocksToAppearancePatch,
  detectActiveSidebarPreset,
  diffPresetBlocks,
  extractPresetBlocksFromPreferences,
  extractPresetSnapshot,
  getSidebarPreset,
  matchSidebarPreset,
  resolveSidebarCapabilities,
} from "../lib/domain/sidebar-presets.ts";
import {
  featuresSurfaceModeFromLayout,
  isSidebarSectionVisible,
  pinnedScopeFromLayout,
  resolveSidebarSectionLayout,
} from "../lib/domain/sidebar-section-layout.ts";
import { layoutRowStatusLabel, layoutStatusDisplay } from "../lib/domain/status-slot.ts";
import {
  isSidebarRowCompact,
  resolveSidebarRowLayout,
} from "../lib/domain/thread-row-layout.ts";
import { appearancePatchSchema } from "../lib/schemas/settings.ts";
import type { UserSidebarPreset } from "../lib/schemas/sidebar-preset.ts";

describe("sidebar presets and element capabilities", () => {
  it("validates all 5 built-in presets and detects active vs custom states", () => {
    assert.deepEqual(
      SIDEBAR_PRESETS.map((preset) => preset.id),
      [
        "work-cockpit",
        "workspace-board",
        "focus-stream",
        "clean-slate",
        "clean-workspaces",
      ],
    );
    assert.equal(SIDEBAR_PRESET_BLOCK_KEYS.length, 37);

    for (const preset of SIDEBAR_PRESETS) {
      const parsed = appearancePatchSchema.safeParse(preset.appearance);
      assert.equal(
        parsed.success,
        true,
        `Preset ${preset.id} patch must be schema-valid`,
      );

      const merged = resolveAppearance({
        ...APPEARANCE_DEFAULTS,
        ...preset.appearance,
      });
      const prefs = resolveHarborPreferences(merged);
      assert.equal(
        detectActiveSidebarPreset(prefs, preset.sidebarMode),
        preset.id,
      );
      assert.equal(
        matchSidebarPreset({ preferences: prefs, sidebarMode: preset.sidebarMode })
          .kind,
        "builtin",
      );
    }

    const workCockpit = getSidebarPreset("work-cockpit");
    const cockpitSections = resolveSidebarSectionLayout(
      workCockpit.appearance.sidebarSectionLayout,
    );
    assert.equal(featuresSurfaceModeFromLayout(cockpitSections), "always");
    const workLayout = resolveSidebarRowLayout(workCockpit.appearance.sidebarRowLayout);
    assert.equal(workCockpit.appearance.worktreeGrouping, "flat");
    assert.equal(isSidebarRowCompact(workLayout), false);
    assert.equal(layoutStatusDisplay(workLayout), "dot");
    assert.equal(layoutRowStatusLabel(workLayout), "smart");

    const cleanSlate = getSidebarPreset("clean-slate");
    const cleanSections = resolveSidebarSectionLayout(
      cleanSlate.appearance.sidebarSectionLayout,
    );
    const cleanLayout = resolveSidebarRowLayout(cleanSlate.appearance.sidebarRowLayout);
    assert.equal(cleanSlate.sidebarMode, "threads");
    assert.equal(cleanSlate.appearance.worktreeGrouping, "flat");
    assert.equal(layoutStatusDisplay(cleanLayout), "dot");
    assert.equal(isSidebarRowCompact(cleanLayout), true);
    assert.equal(featuresSurfaceModeFromLayout(cleanSections), "off");
    assert.equal(isSidebarSectionVisible(cleanSections, "modeSwitcher"), false);
    assert.equal(pinnedScopeFromLayout(cleanSections), "active-group");
    assert.equal(isSidebarSectionVisible(cleanSections, "snoozed"), true);
    assert.equal(isSidebarSectionVisible(cleanSections, "settled"), false);
    assert.equal(cleanSlate.appearance.projectBadgeDisplay, "dot");

    const workspaceBoard = getSidebarPreset("workspace-board");
    const wsSections = resolveSidebarSectionLayout(
      workspaceBoard.appearance.sidebarSectionLayout,
    );
    assert.equal(workspaceBoard.sidebarMode, "workspaces");
    assert.equal(featuresSurfaceModeFromLayout(wsSections), "auto");
    assert.equal(workspaceBoard.appearance.dedupeWorktreeRows, true);

    const cleanWorkspaces = getSidebarPreset("clean-workspaces");
    const cleanWsSections = resolveSidebarSectionLayout(
      cleanWorkspaces.appearance.sidebarSectionLayout,
    );
    assert.equal(cleanWorkspaces.sidebarMode, "workspaces");
    assert.equal(featuresSurfaceModeFromLayout(cleanWsSections), "off");
    assert.equal(isSidebarSectionVisible(cleanWsSections, "modeSwitcher"), false);
    assert.equal(isSidebarSectionVisible(cleanWsSections, "groupTabs"), true);
    assert.equal(cleanWorkspaces.appearance.workspaceRowLayout, "single-line");
    assert.equal(cleanWorkspaces.appearance.workspaceActionsVisibility, "hover");
    assert.equal(cleanWorkspaces.appearance.workspaceShowBranch, false);
    assert.equal(cleanWorkspaces.appearance.workspaceShowLastActive, false);
    assert.equal(cleanWorkspaces.appearance.diffDisplayMode, "compact");
    assert.equal(cleanWorkspaces.appearance.dedupeWorktreeRows, true);

    const focusStream = getSidebarPreset("focus-stream");
    const focusSections = resolveSidebarSectionLayout(
      focusStream.appearance.sidebarSectionLayout,
    );
    const focusLayout = resolveSidebarRowLayout(focusStream.appearance.sidebarRowLayout);
    assert.equal(focusStream.sidebarMode, "focus");
    assert.equal(isSidebarRowCompact(focusLayout), true);
    assert.equal(featuresSurfaceModeFromLayout(focusSections), "auto");
    assert.equal(pinnedScopeFromLayout(focusSections), "active-group");
    assert.equal(layoutRowStatusLabel(focusLayout), "smart");

    const tweaked = resolveHarborPreferences(
      resolveAppearance({
        ...APPEARANCE_DEFAULTS,
        ...focusStream.appearance,
        projectShowRollup: false,
      }),
    );
    assert.equal(
      detectActiveSidebarPreset(tweaked, focusStream.sidebarMode),
      "custom",
    );
  });

  it("extracts snapshots without personal palette/pageSize and matches user presets first", () => {
    const personalPrefs = resolveHarborPreferences(
      resolveAppearance({
        ...APPEARANCE_DEFAULTS,
        palettePreset: "High contrast",
        pageSize: 12,
        sidebarRowLayout: {
          top: ["pin", "title:wrap", "spacer", "time:time-only"],
          middle: [],
          bottom: [],
          hidden: ["status:dot"],
          keep: [],
        },
        showGroupHeaders: false,
      }),
    );
    const snapshot = extractPresetSnapshot({
      preferences: personalPrefs,
      sidebarMode: "focus",
      viewOrder: {
        projectSort: "updated-desc",
        threadSort: "status",
        worktreeSort: "name-asc",
        organizationMode: "machine",
        scopeStrip: "labels",
      },
    });
    const patch = blocksToAppearancePatch(snapshot.blocks);
    assert.equal("palettePreset" in patch, false);
    assert.equal("pageSize" in patch, false);
    assert.equal(
      layoutStatusDisplay(
        resolveSidebarRowLayout(
          patch.sidebarRowLayout as Record<string, unknown>,
        ),
      ),
      "off",
    );
    assert.equal(patch.showGroupHeaders, false);

    const blocksOnly = extractPresetBlocksFromPreferences(personalPrefs);
    assert.deepEqual(snapshot.blocks, blocksOnly);

    const userPreset: UserSidebarPreset = {
      id: "custom-focus",
      name: "Custom Focus",
      description: "Saved profile",
      snapshot,
      createdAt: 100,
      updatedAt: 100,
    };

    const matched = matchSidebarPreset({
      preferences: personalPrefs,
      sidebarMode: "focus",
      userPresets: [userPreset],
      viewOrder: snapshot.viewOrder,
    });
    assert.equal(matched.kind, "user");
    if (matched.kind === "user") {
      assert.equal(matched.preset.id, "custom-focus");
    }

    const mismatchedOrder = matchSidebarPreset({
      preferences: personalPrefs,
      sidebarMode: "focus",
      userPresets: [userPreset],
      viewOrder: {
        projectSort: "manual",
        threadSort: "manual",
        worktreeSort: "manual",
        organizationMode: "project",
        scopeStrip: "auto",
      },
    });
    assert.equal(mismatchedOrder.kind, "custom");
  });

  it("reports explicit compatibility constraints across sidebar modes and dependent blocks", () => {
    const treePrefs = resolveHarborPreferences(
      resolveAppearance({
        ...APPEARANCE_DEFAULTS,
        sidebarSectionLayout: {
          top: ["pinned:all-groups"],
          before: [],
          after: ["snoozed", "settled"],
          bottom: ["modeSwitcher:full"],
          hidden: ["featuresSwitch:auto", "groupTabs:always", "working"],
        },
        showGroupHeaders: false,
        worktreeGrouping: "flat",
        sidebarRowLayout: {
          top: ["status:dot", "pin", "title:truncate", "spacer", "time:smart"],
          middle: [],
          bottom: ["host:remote-icon", "children:chip"],
          hidden: [],
          keep: [],
        },
      }),
    );
    const treeCaps = resolveSidebarCapabilities({
      sidebarMode: "threads",
      preferences: treePrefs,
      hostCount: 1,
    });
    assert.equal(treeCaps.sidebarMode, "threads");
    assert.equal(treeCaps.featuresModuleActive, false);
    assert.ok(treeCaps.featuresModuleNote !== null);
    assert.equal(treeCaps.worktreeGroupingApplicable, true);
    assert.equal(treeCaps.showWorkingSectionApplicable, true);
    assert.equal(treeCaps.showPinnedSectionApplicable, true);
    assert.equal(treeCaps.groupManageButtonApplicable, false);
    assert.equal(treeCaps.hideAllGroupTabApplicable, false);
    assert.equal(treeCaps.groupHeaderElementsApplicable, false);
    assert.equal(treeCaps.defaultChildExpansionApplicable, false);
    assert.equal(treeCaps.dedupeWorktreeRowsApplicable, false);
    assert.ok(treeCaps.dedupeWorktreeRowsNote !== null);
    assert.ok(treeCaps.groupManageButtonNote !== null);
    assert.ok(treeCaps.hideAllGroupTabNote !== null);
    assert.ok(treeCaps.groupHeaderElementsNote !== null);
    assert.ok(treeCaps.defaultChildExpansionNote !== null);
    assert.ok(treeCaps.remoteHostNote !== null);

    const focusPrefs = resolveHarborPreferences(
      resolveAppearance({
        ...APPEARANCE_DEFAULTS,
        showGroupHeaders: true,
        worktreeGrouping: "always",
      }),
    );
    const focusCaps = resolveSidebarCapabilities({
      sidebarMode: "focus",
      preferences: focusPrefs,
      hostCount: 2,
    });
    assert.equal(focusCaps.sidebarMode, "focus");
    assert.equal(focusCaps.featuresModuleActive, true);
    assert.equal(focusCaps.worktreeGroupingApplicable, false);
    assert.equal(focusCaps.showWorkingSectionApplicable, false);
    assert.equal(focusCaps.groupHeaderElementsApplicable, false);
    assert.equal(focusCaps.groupManageButtonApplicable, true);
    assert.equal(focusCaps.hideAllGroupTabApplicable, true);
    assert.equal(focusCaps.defaultChildExpansionApplicable, true);
    assert.equal(focusCaps.dedupeWorktreeRowsApplicable, false);
    assert.ok(focusCaps.worktreeGroupingNote !== null);
    assert.ok(focusCaps.showWorkingSectionNote !== null);
    assert.equal(focusCaps.remoteHostNote, null);

    const workspacePrefs = resolveHarborPreferences(
      resolveAppearance({
        ...APPEARANCE_DEFAULTS,
        worktreeLabel: "branch-only",
        workspaceHostScope: "remote-only",
        sidebarRowLayout: {
          top: ["status:dot", "title:truncate", "spacer", "time:smart"],
          middle: [],
          bottom: ["host:always"],
          hidden: [],
          keep: [],
        },
      }),
    );
    const workspaceCaps = resolveSidebarCapabilities({
      sidebarMode: "workspaces",
      preferences: workspacePrefs,
      hostCount: 1,
    });
    assert.equal(workspaceCaps.sidebarMode, "workspaces");
    assert.equal(workspaceCaps.showPinnedSectionApplicable, false);
    assert.equal(workspaceCaps.projectBadgeApplicable, false);
    assert.equal(workspaceCaps.workspaceHostStyleApplicable, true);
    assert.equal(workspaceCaps.workspaceHostStyleNote, null);
    assert.equal(workspaceCaps.workspaceBranchSubtitleApplicable, false);
    assert.ok(workspaceCaps.workspaceBranchSubtitleNote !== null);
    assert.ok(workspaceCaps.remoteHostNote !== null);

    const workspaceHostOffPrefs = resolveHarborPreferences(
      resolveAppearance({
        ...APPEARANCE_DEFAULTS,
        workspaceHostScope: "off",
      }),
    );
    const workspaceHostOffCaps = resolveSidebarCapabilities({
      sidebarMode: "workspaces",
      preferences: workspaceHostOffPrefs,
      hostCount: 1,
    });
    assert.equal(workspaceHostOffCaps.workspaceHostStyleApplicable, false);
    assert.ok(workspaceHostOffCaps.workspaceHostStyleNote !== null);
    assert.equal(workspaceHostOffCaps.remoteHostNote, null);
  });

  it("diffs customized preset blocks against a baseline in stable Studio order", () => {
    const baseline = getSidebarPreset("work-cockpit").appearance;
    const modifiedPrefs = resolveHarborPreferences(
      resolveAppearance({
        ...APPEARANCE_DEFAULTS,
        ...baseline,
        sidebarTextSize: "large",
        sidebarRowLayout: {
          top: ["status:dot", "title:truncate", "spacer", "time:smart"],
          middle: [],
          bottom: [],
          keep: [],
        },
      }),
    );
    const current = extractPresetBlocksFromPreferences(modifiedPrefs);
    const diffs = diffPresetBlocks(current, baseline);
    assert.equal(diffs.length, 2);
    assert.deepEqual(
      diffs.map((item) => item.key),
      ["sidebarTextSize", "sidebarRowLayout"],
    );
    assert.equal(diffs[0]?.value, "large");
    assert.equal(diffs[0]?.baselineValue, "default");
  });
});
