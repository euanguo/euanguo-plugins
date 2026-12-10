import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  shouldShowAllGroupTab,
  shouldShowUngroupedTab,
} from "../lib/domain/groups.ts";

describe("the Ungrouped tab", () => {
  it("stays away until groups exist, because it would duplicate All", () => {
    assert.equal(shouldShowUngroupedTab(0, 3, 3), false);
  });

  it("stays away while nothing is ungrouped, because its tree is empty", () => {
    assert.equal(shouldShowUngroupedTab(2, 0, 2), false);
  });

  it("shows once groups exist and a project is in it", () => {
    assert.equal(shouldShowUngroupedTab(1, 1, 1), true);
    assert.equal(shouldShowUngroupedTab(9, 4, 13), true);
  });

  it("stays away while the view has no projects, even with a stale group snapshot", () => {
    assert.equal(shouldShowUngroupedTab(4, 0, 0), false);
    assert.equal(shouldShowUngroupedTab(4, 2, 0), false);
  });

  it("shows when the only ungrouped project has no thread or workspace yet", () => {
    assert.equal(shouldShowUngroupedTab(4, 1, 13), true);
  });
});

describe("the All group tab", () => {
  it("stays visible when hideWhenAllGrouped is off", () => {
    assert.equal(
      shouldShowAllGroupTab({
        hideWhenAllGrouped: false,
        organizationMode: "project",
        projectGroupCount: 3,
        ungroupedProjectCount: 0,
        projectCount: 8,
      }),
      true,
    );
  });

  it("hides only in project mode once groups exist and zero projects are ungrouped", () => {
    assert.equal(
      shouldShowAllGroupTab({
        hideWhenAllGrouped: true,
        organizationMode: "project",
        projectGroupCount: 3,
        ungroupedProjectCount: 0,
        projectCount: 8,
      }),
      false,
    );
  });

  it("stays visible or returns when ungrouped projects exist, groups are empty, or mode is machine", () => {
    assert.equal(
      shouldShowAllGroupTab({
        hideWhenAllGrouped: true,
        organizationMode: "project",
        projectGroupCount: 3,
        ungroupedProjectCount: 1,
        projectCount: 8,
      }),
      true,
    );
    assert.equal(
      shouldShowAllGroupTab({
        hideWhenAllGrouped: true,
        organizationMode: "project",
        projectGroupCount: 0,
        ungroupedProjectCount: 0,
        projectCount: 2,
      }),
      true,
    );
    assert.equal(
      shouldShowAllGroupTab({
        hideWhenAllGrouped: true,
        organizationMode: "project",
        projectGroupCount: 3,
        ungroupedProjectCount: 0,
        projectCount: 0,
      }),
      true,
    );
    assert.equal(
      shouldShowAllGroupTab({
        hideWhenAllGrouped: true,
        organizationMode: "machine",
        projectGroupCount: 3,
        ungroupedProjectCount: 0,
        projectCount: 8,
      }),
      true,
    );
  });
});
