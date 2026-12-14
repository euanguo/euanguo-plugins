import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  computeProjectIdentity,
  normalizeGitRemote,
} from "../lib/project-identity.ts";

describe("project-identity", () => {
  it("normalizes SCP and HTTPS git remotes to identical canonical form", () => {
    assert.equal(
      normalizeGitRemote("git@github.com:example-org/acme-app.git"),
      "github.com/example-org/acme-app",
    );
    assert.equal(
      normalizeGitRemote("https://github.com/Example-Org/acme-app.git/"),
      "github.com/example-org/acme-app",
    );
  });

  it("maps linked Git worktrees sharing git-common-dir to the same projectKey", () => {
    const mainWt = computeProjectIdentity({
      bbProjectId: "proj_sample0001",
      bbProjectName: "acme-app",
      gitCommonDir: "/repos/acme-app/.git",
      repositoryRoot: "/repos/acme-app",
      environmentPath: "/repos/acme-app",
    });
    const featureWt = computeProjectIdentity({
      bbProjectId: "proj_sample0001",
      bbProjectName: "acme-app",
      gitCommonDir: "/repos/acme-app/.git",
      repositoryRoot: "/repos/acme-app-wt-checkout",
      environmentPath: "/repos/acme-app-wt-checkout",
    });

    assert.equal(mainWt.source, "git-common-dir");
    assert.equal(mainWt.projectKey, featureWt.projectKey);
  });

  it("isolates distinct non-Git multi-repo container directories without cross-talk", () => {
    const wsA = computeProjectIdentity({
      bbProjectId: "proj_sample0001",
      bbProjectName: "workspace-a",
      environmentPath: "/work/container-a",
    });
    const wsB = computeProjectIdentity({
      bbProjectId: "proj_sample0002",
      bbProjectName: "workspace-b",
      environmentPath: "/work/container-b",
    });

    assert.equal(wsA.source, "explicit-directory");
    assert.equal(wsB.source, "explicit-directory");
    assert.notEqual(wsA.projectKey, wsB.projectKey);
  });
});
