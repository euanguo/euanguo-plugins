import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { APPEARANCE_DEFAULTS, resolveAppearance } from "../lib/domain/appearance.ts";
import { resolveHarborPreferences } from "../lib/domain/preferences.ts";
import {
  SIDEBAR_PRESETS,
  detectActiveSidebarPreset,
  getSidebarPreset,
  resolveSidebarCapabilities,
} from "../lib/domain/sidebar-presets.ts";
import { appearancePatchSchema } from "../lib/schemas/settings.ts";

describe("sidebar presets and element capabilities", () => {
  it("validates every preset patch and detects active vs custom states cleanly", () => {
    for (const preset of SIDEBAR_PRESETS) {
      const parsed = appearancePatchSchema.safeParse(preset.appearance);
      assert.equal(parsed.success, true, `Preset ${preset.id} patch must be schema-valid`);

      const merged = resolveAppearance({
        ...APPEARANCE_DEFAULTS,
        ...preset.appearance,
      });
      const prefs = resolveHarborPreferences(merged);
      assert.equal(
        detectActiveSidebarPreset(prefs, preset.sidebarMode),
        preset.id,
      );
    }

    const dualHost = getSidebarPreset("dual-host-focus");
    const tweaked = resolveHarborPreferences(
      resolveAppearance({
        ...APPEARANCE_DEFAULTS,
        ...dualHost.appearance,
        rowDensity: "compact",
      }),
    );
    assert.equal(detectActiveSidebarPreset(tweaked, dualHost.sidebarMode), "custom");
  });

  it("reports explicit compatibility constraints across sidebar modes", () => {
    const treeCaps = resolveSidebarCapabilities({
      sidebarMode: "threads",
      rowHostDisplay: "remote-only",
      hostCount: 1,
    });
    assert.equal(treeCaps.worktreeGroupingApplicable, true);
    assert.equal(treeCaps.showWorkingSectionApplicable, true);
    assert.equal(treeCaps.showPinnedSectionApplicable, true);
    assert.ok(treeCaps.remoteHostNote !== null);

    const focusCaps = resolveSidebarCapabilities({
      sidebarMode: "focus",
      rowHostDisplay: "remote-only",
      hostCount: 2,
    });
    assert.equal(focusCaps.worktreeGroupingApplicable, false);
    assert.equal(focusCaps.showWorkingSectionApplicable, false);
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
});
