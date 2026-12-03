import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_PROJECT_ACTIVATION_SETTINGS,
  isProjectEnabled,
  setBulkProjectsActivation,
  switchActivationMode,
  toggleProjectActivation,
} from "../lib/domain/project-activation.ts";

describe("project-activation", () => {
  it("supports all_except_excluded exclusion and allowlist opt-in", () => {
    const k1 = "acme-app-111111111111";
    const k2 = "sample-portal-222222222222";
    const k3 = "sandbox-repo-333333333333";

    assert.equal(isProjectEnabled(k1, DEFAULT_PROJECT_ACTIVATION_SETTINGS), true);

    const excluded = toggleProjectActivation(
      DEFAULT_PROJECT_ACTIVATION_SETTINGS,
      k2,
      false,
    );
    assert.equal(isProjectEnabled(k1, excluded), true);
    assert.equal(isProjectEnabled(k2, excluded), false);

    // Switching to allowlist preserves currently enabled projects
    const allowlisted = switchActivationMode(excluded, "allowlist", [k1, k2, k3]);
    assert.equal(allowlisted.activationMode, "allowlist");
    assert.equal(isProjectEnabled(k1, allowlisted), true);
    assert.equal(isProjectEnabled(k2, allowlisted), false);
    assert.equal(isProjectEnabled(k3, allowlisted), true);

    // New unknown project in allowlist mode defaults to false
    assert.equal(isProjectEnabled("new-proj-444444444444", allowlisted), false);

    const toggledOff = toggleProjectActivation(allowlisted, k3, false);
    assert.equal(isProjectEnabled(k3, toggledOff), false);

    const bulkOff = setBulkProjectsActivation(allowlisted, [k1, k2, k3], false);
    assert.equal(isProjectEnabled(k1, bulkOff), false);
    assert.equal(isProjectEnabled(k3, bulkOff), false);

    const bulkOn = setBulkProjectsActivation(bulkOff, [k1, k2, k3], true);
    assert.equal(isProjectEnabled(k1, bulkOn), true);
    assert.equal(isProjectEnabled(k2, bulkOn), true);
  });
});
