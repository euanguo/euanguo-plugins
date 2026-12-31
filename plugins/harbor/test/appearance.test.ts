import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  APPEARANCE_DEFAULTS,
  APPEARANCE_KEYS,
  APPEARANCE_KV_KEY,
  normalizeAppearanceValue,
  resolveAppearance,
  validAppearanceValue,
} from "../lib/domain/appearance.ts";

describe("appearance:v2 domain model", () => {
  it("stores under appearance:v2 with curated keys only and zero hex overrides", () => {
    assert.equal(APPEARANCE_KV_KEY, "appearance:v2");
    assert.equal(APPEARANCE_KEYS.length, 48);
    for (const key of APPEARANCE_KEYS) {
      assert.equal(key.endsWith("Color"), false);
    }
    assert.equal("workspaceShowQuickActions" in APPEARANCE_DEFAULTS, false);
    assert.equal("rowLayout" in APPEARANCE_DEFAULTS, false);
    assert.equal("rowDetails" in APPEARANCE_DEFAULTS, false);
    assert.equal("rowDensity" in APPEARANCE_DEFAULTS, false);
    assert.equal("statusDisplay" in APPEARANCE_DEFAULTS, false);
    assert.equal("showFeaturesSurface" in APPEARANCE_DEFAULTS, false);
    assert.equal("showModeSwitcher" in APPEARANCE_DEFAULTS, false);
    assert.deepEqual(APPEARANCE_DEFAULTS.sidebarRowLayout, {});
    assert.deepEqual(APPEARANCE_DEFAULTS.sidebarSectionLayout, {});
  });

  it("ignores removed legacy keys without migration shims", () => {
    const resolved = resolveAppearance({
      palettePreset: "Custom",
      rowLayout: "one-line",
      rowDetails: "hover",
      workingColor: "#123456",
      showPinAction: false,
      rowDensity: "compact",
      statusDisplay: "icon",
      rowShowBranch: false,
      sidebarRowLayout: {
        top: ["status:icon", "title:wrap"],
        middle: [],
        bottom: [],
        hidden: ["time"],
        keep: [],
      },
      featureRowShowRepoCount: false,
      featureRowShowHub: "no",
      pageSize: 12,
    });

    assert.equal(resolved.palettePreset, "Default");
    assert.equal(resolved.featureRowShowRepoCount, false);
    assert.equal(resolved.featureRowShowHub, true);
    assert.equal(resolved.pageSize, 12);
    assert.equal("workingColor" in resolved, false);
    assert.equal("rowLayout" in resolved, false);
    assert.equal("rowDensity" in resolved, false);
    assert.equal("statusDisplay" in resolved, false);
    assert.equal("rowShowBranch" in resolved, false);
    assert.deepEqual(resolved.sidebarRowLayout.top, [
      "status:icon",
      "title:wrap",
      "pin",
    ]);
    assert.deepEqual(resolved.sidebarRowLayout.hidden?.includes("time:smart"), true);
  });

  it("validates strict domain bounds and normalizes finite numbers & templates", () => {
    assert.equal(validAppearanceValue("pageSize", 1), true);
    assert.equal(validAppearanceValue("pageSize", 100), true);
    assert.equal(validAppearanceValue("pageSize", 0), false);
    assert.equal(validAppearanceValue("pageSize", 101), false);
    assert.equal(validAppearanceValue("pageSize", 12.5), false);
    assert.equal(validAppearanceValue("palettePreset", "Custom"), false);
    assert.equal(validAppearanceValue("featureBranchTemplate", ""), false);
    assert.equal(validAppearanceValue("featureRowShowHub", true), true);
    assert.equal(validAppearanceValue("featureRowShowHub", "no"), false);
    assert.equal(
      normalizeAppearanceValue("featureRowShowDisclosure", false),
      false,
    );
    assert.equal(
      normalizeAppearanceValue("featureRowShowDisclosure", 1),
      undefined,
    );
    assert.equal(
      validAppearanceValue("featureBranchTemplate", "bad\u0000name"),
      false,
    );
    assert.equal(validAppearanceValue("sidebarRowLayout", {}), true);
    assert.equal(
      validAppearanceValue("sidebarRowLayout", {
        top: ["status:icon", "title:wrap"],
        hidden: ["branch:compact"],
      }),
      true,
    );
    assert.equal(validAppearanceValue("sidebarRowLayout", { top: "bad" }), false);
    assert.equal(
      normalizeAppearanceValue("sidebarRowLayout", "invalid"),
      undefined,
    );
    assert.equal(validAppearanceValue("projectBadgeDisplay", "swatch"), true);
    assert.equal(validAppearanceValue("projectBadgeDisplay", "emoji"), false);
    assert.equal(validAppearanceValue("headerWorkspaceTabs", "always"), true);
    assert.equal(validAppearanceValue("headerWorkspaceTabs", "never"), false);
    assert.equal(validAppearanceValue("sidebarSectionLayout", {}), true);
    assert.equal(
      validAppearanceValue("sidebarSectionLayout", {
        top: ["pinned:active-group", "groupTabs:with-groups"],
        hidden: ["featuresSwitch:auto", "modeSwitcher:compact"],
      }),
      true,
    );
    assert.equal(
      validAppearanceValue("sidebarSectionLayout", { top: "bad" }),
      false,
    );
    assert.equal(normalizeAppearanceValue("sidebarSectionLayout", "bad"), undefined);
    assert.equal(validAppearanceValue("dedupeWorktreeRows", false), true);
    assert.equal(normalizeAppearanceValue("dedupeWorktreeRows", false), false);
    assert.equal(normalizeAppearanceValue("dedupeWorktreeRows", "yes"), undefined);
    assert.equal(validAppearanceValue("hideAllGroupTabWhenGrouped", true), true);
    assert.equal(normalizeAppearanceValue("hideAllGroupTabWhenGrouped", true), true);
    assert.equal(normalizeAppearanceValue("hideAllGroupTabWhenGrouped", "yes"), undefined);
    assert.equal(validAppearanceValue("sidebarTextSize", "compact"), true);
    assert.equal(validAppearanceValue("sidebarTextSize", "default"), true);
    assert.equal(validAppearanceValue("sidebarTextSize", "large"), true);
    assert.equal(validAppearanceValue("sidebarTextSize", "xl"), false);
    assert.equal(normalizeAppearanceValue("sidebarTextSize", "large"), "large");
    assert.equal(normalizeAppearanceValue("sidebarTextSize", "huge"), undefined);

    assert.equal(validAppearanceValue("workspaceRowLayout", "single-line"), true);
    assert.equal(validAppearanceValue("workspaceRowLayout", "three-line"), false);
    assert.equal(validAppearanceValue("workspaceGlyphMode", "merged"), true);
    assert.equal(validAppearanceValue("workspaceGlyphMode", "stacked"), false);
    assert.equal(validAppearanceValue("botStatusDisplay", "badge"), true);
    assert.equal(validAppearanceValue("botStatusDisplay", "separate"), true);
    assert.equal(validAppearanceValue("botStatusDisplay", "hidden"), false);
    assert.equal(validAppearanceValue("workspaceActionsVisibility", "hover"), true);
    assert.equal(validAppearanceValue("workspaceActionsVisibility", "never"), false);
    assert.equal(validAppearanceValue("workspaceHostScope", "remote-only"), true);
    assert.equal(validAppearanceValue("workspaceHostScope", "none"), false);
    assert.equal(validAppearanceValue("workspaceHostStyle", "label"), true);
    assert.equal(validAppearanceValue("workspaceHostStyle", "pill"), false);
    assert.equal(validAppearanceValue("diffDisplayMode", "major-only"), true);
    assert.equal(validAppearanceValue("diffDisplayMode", "summary"), false);
    assert.equal(normalizeAppearanceValue("diffDisplayMode", "compact"), "compact");
    assert.equal(normalizeAppearanceValue("diffDisplayMode", "bad"), undefined);
    assert.equal(validAppearanceValue("workspaceShowBranch", false), true);
    assert.equal(validAppearanceValue("workspaceShowPullRequest", false), true);
    assert.equal(validAppearanceValue("workspaceShowDiff", false), true);
    assert.equal(validAppearanceValue("workspaceShowLastActive", false), true);
    assert.equal(validAppearanceValue("workspaceShowConflict", false), true);
    assert.equal(normalizeAppearanceValue("workspaceShowDiff", "yes"), undefined);

    assert.equal(normalizeAppearanceValue("pageSize", 0), 1);
    assert.equal(normalizeAppearanceValue("pageSize", 999), 100);
    assert.equal(normalizeAppearanceValue("pageSize", Number.NaN), undefined);
    assert.equal(
      normalizeAppearanceValue("featureBranchTemplate", "  feat/{slug} "),
      "feat/{slug}",
    );
    assert.equal(
      normalizeAppearanceValue("featureDefaultBase", "  main "),
      "main",
    );
    assert.equal(
      normalizeAppearanceValue("featureDefaultBase", "bad\tbase"),
      undefined,
    );
  });
});
