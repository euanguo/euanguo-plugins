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
import { appearancePatchSchema } from "../lib/schemas/settings.ts";
import type { UserSidebarPreset } from "../lib/schemas/sidebar-preset.ts";

describe("sidebar presets and element capabilities", () => {
  it("validates all 4 built-in presets including ultra-zen and detects active vs custom states", () => {
    assert.deepEqual(
      SIDEBAR_PRESETS.map((preset) => preset.id),
      ["work-cockpit", "dual-host-focus", "minimal-inbox", "ultra-zen"],
    );
    assert.equal(SIDEBAR_PRESET_BLOCK_KEYS.length, 44);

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
    assert.equal(workCockpit.appearance.showFeaturesSurface, "always");
    assert.equal(workCockpit.appearance.rowStatusLabel, "smart");

    const ultraZen = getSidebarPreset("ultra-zen");
    assert.equal(ultraZen.appearance.statusDisplay, "off");
    assert.equal(ultraZen.appearance.showFeaturesSurface, "off");
    assert.equal(ultraZen.appearance.showModeSwitcher, false);
    assert.equal(ultraZen.appearance.showPinnedSection, false);
    assert.equal(ultraZen.appearance.projectBadgeDisplay, "dot");
    assert.equal(ultraZen.appearance.headerWorkspaceTabs, "off");

    const dualHost = getSidebarPreset("dual-host-focus");
    assert.equal(dualHost.appearance.rowDensity, "compact");
    assert.equal(dualHost.appearance.showFeaturesSurface, "auto");
    assert.equal(dualHost.appearance.dedupeWorktreeRows, true);

    const minimalInbox = getSidebarPreset("minimal-inbox");
    assert.equal(minimalInbox.appearance.showFeaturesSurface, "auto");
    assert.equal(minimalInbox.appearance.rowStatusLabel, "smart");
    const tweaked = resolveHarborPreferences(
      resolveAppearance({
        ...APPEARANCE_DEFAULTS,
        ...dualHost.appearance,
        rowShowSubagents: false,
      }),
    );
    assert.equal(detectActiveSidebarPreset(tweaked, dualHost.sidebarMode), "custom");
  });

  it("extracts snapshots without personal palette/pageSize and matches user presets first", () => {
    const personalPrefs = resolveHarborPreferences(
      resolveAppearance({
        ...APPEARANCE_DEFAULTS,
        palettePreset: "High contrast",
        pageSize: 12,
        rowDensity: "compact",
        statusDisplay: "off",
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
    assert.equal(patch.statusDisplay, "off");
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
    const treeCaps = resolveSidebarCapabilities({
      sidebarMode: "threads",
      rowHostDisplay: "remote-only",
      hostCount: 1,
      showGroupTabs: false,
      showGroupHeaders: false,
      worktreeGrouping: "flat",
      rowShowChildThreads: "chip-only",
    });
    assert.equal(treeCaps.worktreeGroupingApplicable, true);
    assert.equal(treeCaps.showWorkingSectionApplicable, true);
    assert.equal(treeCaps.showPinnedSectionApplicable, true);
    assert.equal(treeCaps.groupManageButtonApplicable, false);
    assert.equal(treeCaps.groupHeaderElementsApplicable, false);
    assert.equal(treeCaps.defaultChildExpansionApplicable, false);
    assert.equal(treeCaps.dedupeWorktreeRowsApplicable, false);
    assert.ok(treeCaps.dedupeWorktreeRowsNote !== null);
    assert.ok(treeCaps.groupManageButtonNote !== null);
    assert.ok(treeCaps.groupHeaderElementsNote !== null);
    assert.ok(treeCaps.defaultChildExpansionNote !== null);
    assert.ok(treeCaps.remoteHostNote !== null);

    const focusCaps = resolveSidebarCapabilities({
      sidebarMode: "focus",
      rowHostDisplay: "remote-only",
      hostCount: 2,
      showGroupTabs: true,
      showGroupHeaders: true,
      worktreeGrouping: "always",
      rowShowChildThreads: "tree",
    });
    assert.equal(focusCaps.worktreeGroupingApplicable, false);
    assert.equal(focusCaps.showWorkingSectionApplicable, false);
    assert.equal(focusCaps.groupHeaderElementsApplicable, false);
    assert.equal(focusCaps.groupManageButtonApplicable, true);
    assert.equal(focusCaps.defaultChildExpansionApplicable, true);
    assert.equal(focusCaps.dedupeWorktreeRowsApplicable, false);
    assert.ok(focusCaps.worktreeGroupingNote !== null);
    assert.ok(focusCaps.showWorkingSectionNote !== null);
    assert.equal(focusCaps.remoteHostNote, null);

    const workspaceCaps = resolveSidebarCapabilities({
      sidebarMode: "workspaces",
      rowHostDisplay: "always",
      hostCount: 2,
    });
    assert.equal(workspaceCaps.showPinnedSectionApplicable, false);
    assert.equal(workspaceCaps.projectBadgeApplicable, false);
  });

  it("diffs customized preset blocks against a baseline in stable Studio order", () => {
    const baseline = getSidebarPreset("work-cockpit").appearance;
    const modifiedPrefs = resolveHarborPreferences(
      resolveAppearance({
        ...APPEARANCE_DEFAULTS,
        ...baseline,
        sidebarTextSize: "large",
        rowDensity: "compact",
      }),
    );
    const current = extractPresetBlocksFromPreferences(modifiedPrefs);
    const diffs = diffPresetBlocks(current, baseline);
    assert.equal(diffs.length, 2);
    assert.deepEqual(
      diffs.map((item) => item.key),
      ["rowDensity", "sidebarTextSize"],
    );
    assert.equal(diffs[0]?.value, "compact");
    assert.equal(diffs[0]?.baselineValue, "detailed");
    assert.equal(diffs[1]?.value, "large");
    assert.equal(diffs[1]?.baselineValue, "default");
  });
});
