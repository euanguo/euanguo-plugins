import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  computeProjectIdentity,
  normalizeRemoteUrl,
} from "../lib/domain/project-identity.ts";

describe("project-identity", () => {
  it("normalizes ssh, https, and trailing .git remote URLs identically", () => {
    const a = normalizeRemoteUrl("git@github.com:example-org/Acme-App.git");
    const b = normalizeRemoteUrl("https://github.com/example-org/acme-app.git");
    const c = normalizeRemoteUrl("https://github.com/example-org/acme-app/");
    assert.equal(a, "github.com/example-org/acme-app");
    assert.equal(b, a);
    assert.equal(c, a);
  });

  it("folds main repo and linked worktrees with or without remote into same projectKey", () => {
    const mainLocal = computeProjectIdentity({
      bbProjectId: "proj_main",
      bbProjectName: "acme-app",
      environmentPath: "/repos/acme-app",
      hostFact: {
        path: "/repos/acme-app",
        realPath: "/repos/acme-app",
        isDirectory: true,
        isMainWorktree: true,
        isLinkedWorktree: false,
        isNestedRepository: false,
        repositoryRoot: "/repos/acme-app",
        commonDir: "/repos/acme-app/.git",
        remoteUrl: null,
        worktrees: [
          {
            path: "/repos/acme-app",
            branch: "main",
            head: null,
            detached: false,
            prunable: false,
          },
          {
            path: "/repos/acme-app-wt-auth",
            branch: "feat/auth",
            head: null,
            detached: false,
            prunable: false,
          },
        ],
      },
    });

    const linkedLocal = computeProjectIdentity({
      bbProjectId: null,
      bbProjectName: null,
      environmentPath: "/repos/acme-app-wt-auth",
      hostFact: {
        path: "/repos/acme-app-wt-auth",
        realPath: "/repos/acme-app-wt-auth",
        isDirectory: true,
        isMainWorktree: false,
        isLinkedWorktree: true,
        isNestedRepository: false,
        repositoryRoot: "/repos/acme-app-wt-auth",
        commonDir: "/repos/acme-app/.git",
        remoteUrl: null,
        worktrees: [
          {
            path: "/repos/acme-app",
            branch: "main",
            head: null,
            detached: false,
            prunable: false,
          },
          {
            path: "/repos/acme-app-wt-auth",
            branch: "feat/auth",
            head: null,
            detached: false,
            prunable: false,
          },
        ],
      },
    });

    assert.equal(mainLocal.projectKey, linkedLocal.projectKey);
    assert.equal(mainLocal.identitySource, "git-common-dir");
    assert.equal(linkedLocal.identitySource, "git-common-dir");
    assert.notEqual(mainLocal.worktreeKey, linkedLocal.worktreeKey);
    assert.equal(mainLocal.worktreeBranch, "main");
    assert.equal(linkedLocal.worktreeBranch, "feat/auth");
    assert.equal(mainLocal.isMainWorktree, true);
    assert.equal(linkedLocal.isMainWorktree, false);
  });

  it("falls back to remote repo or path basename for ASCII slug when bbProjectName is CJK", () => {
    const withRemote = computeProjectIdentity({
      bbProjectId: "proj_cjk_1",
      bbProjectName: "订单通知改造",
      environmentPath: "/repos/worktree-ignored",
      hostFact: {
        path: "/repos/worktree-ignored",
        realPath: "/repos/worktree-ignored",
        isDirectory: true,
        isMainWorktree: true,
        isLinkedWorktree: false,
        isNestedRepository: false,
        repositoryRoot: "/repos/worktree-ignored",
        commonDir: "/repos/worktree-ignored/.git",
        remoteUrl: "https://github.com/example-org/sample-portal.git",
        worktrees: [
          {
            path: "/repos/worktree-ignored",
            branch: "main",
            head: null,
            detached: false,
            prunable: false,
          },
        ],
      },
    });
    assert.match(withRemote.projectKey, /^sample-portal-[0-9a-f]{12}$/);
    assert.equal(withRemote.displayName, "订单通知改造");
    assert.equal(withRemote.identitySource, "git-remote");

    const localOnly = computeProjectIdentity({
      bbProjectId: "proj_cjk_2",
      bbProjectName: "结算流程重构",
      environmentPath: "/repos/sandbox-repo",
      hostFact: null,
    });
    assert.match(localOnly.projectKey, /^sandbox-repo-[0-9a-f]{12}$/);
    assert.equal(localOnly.displayName, "结算流程重构");
    assert.equal(localOnly.identitySource, "bb-project");

    // Misfiled BB project pointing at same Git remote still produces identical projectKey
    const misfiled = computeProjectIdentity({
      bbProjectId: "proj_other",
      bbProjectName: "wrong-bb-label",
      environmentPath: "/repos/sample-portal-wt",
      hostFact: {
        path: "/repos/sample-portal-wt",
        realPath: "/repos/sample-portal-wt",
        isDirectory: true,
        isMainWorktree: false,
        isLinkedWorktree: true,
        isNestedRepository: false,
        repositoryRoot: "/repos/sample-portal-wt",
        commonDir: "/repos/sample-portal/.git",
        remoteUrl: "git@github.com:example-org/sample-portal.git",
        worktrees: [],
      },
    });
    assert.equal(misfiled.projectKey, withRemote.projectKey);
    assert.equal(misfiled.topology, "single-repo");
  });

  it("isolates confirmed non-Git container child directories by realPath instead of collapsing into bbProjectId", () => {
    const dirA = computeProjectIdentity({
      bbProjectId: "proj_container",
      bbProjectName: "Workspaces",
      bbProjectSourcePath: "/work/workspaces",
      environmentPath: "/work/workspaces/checkout-v2",
      hostFact: {
        path: "/work/workspaces/checkout-v2",
        realPath: "/work/workspaces/checkout-v2",
        isDirectory: true,
        isMainWorktree: false,
        isLinkedWorktree: false,
        isNestedRepository: false,
        repositoryRoot: null,
        commonDir: null,
        remoteUrl: null,
        worktrees: [],
        childRepos: [
          {
            dirName: "acme-web",
            path: "/work/workspaces/checkout-v2/acme-web",
            realPath: "/work/workspaces/checkout-v2/acme-web",
            mountKind: "dir",
            repositoryRoot: "/work/workspaces/checkout-v2/acme-web",
            commonDir: "/repos/acme-web/.git",
            remoteUrl: "https://github.com/example-org/acme-web.git",
            branch: "feat/checkout",
            isMainWorktree: false,
            isLinkedWorktree: true,
          },
        ],
        childReposTruncated: false,
      },
    });
    const dirB = computeProjectIdentity({
      bbProjectId: "proj_container",
      bbProjectName: "Workspaces",
      bbProjectSourcePath: "/work/workspaces",
      environmentPath: "/work/workspaces/billing-refactor",
      hostFact: {
        path: "/work/workspaces/billing-refactor",
        realPath: "/work/workspaces/billing-refactor",
        isDirectory: true,
        isMainWorktree: false,
        isLinkedWorktree: false,
        isNestedRepository: false,
        repositoryRoot: null,
        commonDir: null,
        remoteUrl: null,
        worktrees: [],
        childRepos: [],
        childReposTruncated: false,
      },
    });
    assert.notEqual(dirA.projectKey, dirB.projectKey);
    assert.equal(dirA.identitySource, "directory");
    assert.equal(dirA.topology, "composite-workspace");
    assert.equal(dirA.displayName, "checkout-v2");
    assert.equal(dirB.identitySource, "directory");
    assert.equal(dirB.topology, "plain-directory");
    assert.equal(dirB.displayName, "billing-refactor");

    // Even when host is offline (hostFact: null), bbProjectSourcePath hierarchy prevents container collapse
    const offlineChild = computeProjectIdentity({
      bbProjectId: "proj_container",
      bbProjectName: "Workspaces",
      bbProjectSourcePath: "/work/workspaces",
      environmentPath: "/work/workspaces/checkout-v2",
      hostFact: null,
    });
    assert.equal(offlineChild.projectKey, dirA.projectKey);
  });

  it("folds BB Personal space per-thread sandboxes into one canonical plain-directory project", () => {
    const thrA = computeProjectIdentity({
      bbProjectId: "proj_personal",
      bbProjectName: "Personal",
      bbProjectKind: "personal",
      workspaceProvisionType: "personal",
      environmentPath: "/work/personal/workspaces/thr_111",
      hostFact: {
        path: "/work/personal/workspaces/thr_111",
        realPath: "/work/personal/workspaces/thr_111",
        isDirectory: true,
        isMainWorktree: false,
        isLinkedWorktree: false,
        isNestedRepository: false,
        repositoryRoot: null,
        commonDir: null,
        remoteUrl: null,
        worktrees: [],
        childRepos: [
          {
            dirName: "cloned-repo",
            path: "/work/personal/workspaces/thr_111/cloned-repo",
            realPath: "/work/personal/workspaces/thr_111/cloned-repo",
            mountKind: "dir",
            repositoryRoot: "/work/personal/workspaces/thr_111/cloned-repo",
            commonDir: "/work/personal/workspaces/thr_111/cloned-repo/.git",
            remoteUrl: "https://github.com/example/cloned-repo.git",
            branch: "main",
            isMainWorktree: true,
            isLinkedWorktree: false,
          },
        ],
        childReposTruncated: false,
      },
    });
    const thrB = computeProjectIdentity({
      bbProjectId: "proj_personal",
      bbProjectName: "Personal",
      workspaceProvisionType: "personal",
      environmentPath: "/work/personal/workspaces/thr_222",
      hostFact: null,
    });

    assert.equal(thrA.projectKey, thrB.projectKey);
    assert.equal(thrA.identitySource, "bb-project");
    assert.equal(thrA.topology, "plain-directory");
    assert.equal(thrA.displayName, "Personal");
    assert.equal(thrA.normalizedRemote, null);
  });
});
