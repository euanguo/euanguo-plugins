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
    assert.equal(APPEARANCE_KEYS.length, 53);
    for (const key of APPEARANCE_KEYS) {
      assert.equal(key.endsWith("Color"), false);
    }
    assert.equal("rowLayout" in APPEARANCE_DEFAULTS, false);
    assert.equal("rowDetails" in APPEARANCE_DEFAULTS, false);
  });

  it("ignores removed v1 keys without migration shims", () => {
    const resolved = resolveAppearance({
      palettePreset: "Custom",
      rowLayout: "one-line",
      rowDetails: "hover",
      workingColor: "#123456",
      showPinAction: false,
      rowDensity: "compact",
      featureRowShowRepoCount: false,
      featureRowShowHub: "no",
      pageSize: 12,
    });

    assert.equal(resolved.palettePreset, "Default");
    assert.equal(resolved.rowDensity, "compact");
    assert.equal(resolved.featureRowShowRepoCount, false);
    assert.equal(resolved.featureRowShowHub, true);
    assert.equal(resolved.pageSize, 12);
    assert.equal("workingColor" in resolved, false);
    assert.equal("rowLayout" in resolved, false);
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
    assert.equal(validAppearanceValue("statusDisplay", "off"), true);
    assert.equal(validAppearanceValue("statusDisplay", "spinner"), false);
    assert.equal(validAppearanceValue("projectBadgeDisplay", "swatch"), true);
    assert.equal(validAppearanceValue("projectBadgeDisplay", "emoji"), false);
    assert.equal(validAppearanceValue("headerWorkspaceTabs", "always"), true);
    assert.equal(validAppearanceValue("headerWorkspaceTabs", "never"), false);
    assert.equal(validAppearanceValue("rowShowChildThreads", "chip-only"), true);
    assert.equal(validAppearanceValue("rowShowChildThreads", "flat"), false);
    assert.equal(validAppearanceValue("rowStatusLabel", "smart"), true);
    assert.equal(validAppearanceValue("rowStatusLabel", "always"), true);
    assert.equal(validAppearanceValue("rowStatusLabel", "off"), true);
    assert.equal(validAppearanceValue("rowStatusLabel", "verbose"), false);
    assert.equal(validAppearanceValue("showFeaturesSurface", "auto"), true);
    assert.equal(normalizeAppearanceValue("showFeaturesSurface", true), "always");
    assert.equal(normalizeAppearanceValue("showFeaturesSurface", false), "off");
    assert.equal(normalizeAppearanceValue("showFeaturesSurface", "auto"), "auto");
    assert.equal(normalizeAppearanceValue("showFeaturesSurface", "bad"), undefined);
    assert.equal(normalizeAppearanceValue("showModeSwitcher", false), false);
    assert.equal(normalizeAppearanceValue("showModeSwitcher", "yes"), undefined);
    assert.equal(normalizeAppearanceValue("dedupeWorktreeRows", false), false);
    assert.equal(normalizeAppearanceValue("dedupeWorktreeRows", "yes"), undefined);
    assert.equal(validAppearanceValue("sidebarTextSize", "compact"), true);
    assert.equal(validAppearanceValue("sidebarTextSize", "default"), true);
    assert.equal(validAppearanceValue("sidebarTextSize", "large"), true);
    assert.equal(validAppearanceValue("sidebarTextSize", "xl"), false);
    assert.equal(normalizeAppearanceValue("sidebarTextSize", "large"), "large");
    assert.equal(normalizeAppearanceValue("sidebarTextSize", "huge"), undefined);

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
