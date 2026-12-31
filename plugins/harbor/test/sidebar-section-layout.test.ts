import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_SIDEBAR_SECTION_LAYOUT,
  DEFAULT_STORED_SECTION_LAYOUT,
  featuresSurfaceModeFromLayout,
  findSidebarSectionPlacement,
  groupTabsVisibilityFromLayout,
  isDefaultSidebarSectionLayout,
  isSidebarSectionVisible,
  modeSwitcherStyleFromLayout,
  moveSidebarSection,
  normalizeStoredSidebarSectionLayout,
  pinnedScopeFromLayout,
  resolveSidebarSectionLayout,
  sameStoredSidebarSectionLayout,
  setSidebarSectionForm,
  setSidebarSectionVisible,
  storedSidebarSectionLayout,
} from "../lib/domain/sidebar-section-layout.ts";

describe("sidebar section macro layout domain", () => {
  it("resolves sparse empty object to canonical defaults and serializes default sparsely", () => {
    const resolved = resolveSidebarSectionLayout({});
    assert.deepEqual(resolved, DEFAULT_SIDEBAR_SECTION_LAYOUT);
    assert.equal(isDefaultSidebarSectionLayout(resolved), true);
    assert.deepEqual(storedSidebarSectionLayout(resolved), {});
    assert.equal(featuresSurfaceModeFromLayout(resolved), "always");
    assert.equal(pinnedScopeFromLayout(resolved), "all-groups");
    assert.equal(groupTabsVisibilityFromLayout(resolved), "always");
    assert.equal(modeSwitcherStyleFromLayout(resolved), "full");
    assert.equal(isSidebarSectionVisible(resolved, "working"), false);
    assert.equal(isSidebarSectionVisible(resolved, "snoozed"), true);
    assert.equal(isSidebarSectionVisible(resolved, "settled"), true);
  });

  it("supports moving Pinned above Features, inside Before list, or toggling forms independently", () => {
    const pinnedFirst = moveSidebarSection(
      DEFAULT_SIDEBAR_SECTION_LAYOUT,
      "pinned",
      "top",
      0,
    );
    assert.deepEqual(
      pinnedFirst.top.map((t) => t.id),
      ["pinned", "bots", "featuresSwitch", "groupTabs"],
    );

    const scopedPins = setSidebarSectionForm(pinnedFirst, "pinned", "active-group");
    assert.equal(pinnedScopeFromLayout(scopedPins), "active-group");

    const movedToStream = moveSidebarSection(scopedPins, "pinned", "before", 0);
    assert.equal(findSidebarSectionPlacement(movedToStream, "pinned").zone, "before");
    assert.equal(pinnedScopeFromLayout(movedToStream), "active-group");

    const hiddenFeatures = setSidebarSectionVisible(
      movedToStream,
      "featuresSwitch",
      false,
    );
    assert.equal(featuresSurfaceModeFromLayout(hiddenFeatures), "off");
    assert.equal(isSidebarSectionVisible(hiddenFeatures, "featuresSwitch"), false);

    const hiddenSettled = setSidebarSectionVisible(hiddenFeatures, "settled", false);
    assert.equal(isSidebarSectionVisible(hiddenSettled, "snoozed"), true);
    assert.equal(isSidebarSectionVisible(hiddenSettled, "settled"), false);

    const compactModeBar = setSidebarSectionForm(
      hiddenSettled,
      "modeSwitcher",
      "compact",
    );
    assert.equal(modeSwitcherStyleFromLayout(compactModeBar), "compact");

    const hiddenModeBar = setSidebarSectionVisible(
      compactModeBar,
      "modeSwitcher",
      false,
    );
    assert.equal(modeSwitcherStyleFromLayout(hiddenModeBar), "off");

    const restoredModeBar = setSidebarSectionVisible(
      hiddenModeBar,
      "modeSwitcher",
      true,
    );
    assert.equal(
      findSidebarSectionPlacement(restoredModeBar, "modeSwitcher").zone,
      "bottom",
    );
    assert.equal(modeSwitcherStyleFromLayout(restoredModeBar), "compact");
  });

  it("normalizes corrupt or duplicate payloads without losing omitted default blocks", () => {
    assert.equal(normalizeStoredSidebarSectionLayout("bad"), null);
    assert.equal(normalizeStoredSidebarSectionLayout(["top"]), null);
    assert.equal(normalizeStoredSidebarSectionLayout({ top: 123 }), null);

    const normalized = normalizeStoredSidebarSectionLayout({
      top: ["pinned:active-group", "pinned:all-groups", "unknownBlock"],
      hidden: ["settled"],
    });
    assert.ok(normalized !== null);
    const resolved = resolveSidebarSectionLayout(normalized);
    assert.equal(findSidebarSectionPlacement(resolved, "pinned").zone, "top");
    assert.equal(pinnedScopeFromLayout(resolved), "active-group");
    assert.equal(isSidebarSectionVisible(resolved, "settled"), false);
    // Omitted blocks still materialize safely from defaults:
    assert.equal(isSidebarSectionVisible(resolved, "featuresSwitch"), true);
    assert.equal(
      findSidebarSectionPlacement(resolved, "modeSwitcher").zone,
      "bottom",
    );

    assert.equal(
      sameStoredSidebarSectionLayout({}, DEFAULT_STORED_SECTION_LAYOUT),
      true,
    );
  });
});
