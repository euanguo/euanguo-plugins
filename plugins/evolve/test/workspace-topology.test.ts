import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import {
  MAX_COMPOSITE_CHILD_REPOS,
  resolveWorkspaceFacts,
} from "../host/workspace-facts.ts";
import { computeProjectIdentity } from "../lib/domain/project-identity.ts";

function initBareOrLocalRepo(dir: string, remoteUrl?: string): void {
  mkdirSync(dir, { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@example.com"], {
    cwd: dir,
  });
  execFileSync("git", ["config", "user.name", "Evolve Test"], { cwd: dir });
  writeFileSync(path.join(dir, "README.md"), "# sample\n", "utf8");
  execFileSync("git", ["add", "README.md"], { cwd: dir });
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir });
  if (remoteUrl) {
    execFileSync("git", ["remote", "add", "origin", remoteUrl], { cwd: dir });
  }
}

describe("pure filesystem workspace topology discovery", () => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), "evolve-topo-"));
  after(() => {
    rmSync(tempRoot, { recursive: true, force: true });
  });

  it("identifies composite-workspace with dir worktrees and symlink reference repos, then keeps projectKey stable as members grow", async () => {
    const reposRoot = path.join(tempRoot, "repos");
    const repoA = path.join(reposRoot, "acme-web");
    const repoB = path.join(reposRoot, "acme-api");
    const repoRef = path.join(reposRoot, "acme-sdk");
    initBareOrLocalRepo(repoA, "https://github.com/example-org/acme-web.git");
    initBareOrLocalRepo(repoB, "git@github.com:example-org/acme-api.git");
    initBareOrLocalRepo(repoRef, "https://github.com/example-org/acme-sdk.git");

    // 1. Start with an empty non-Git container workspace folder
    const containerWorkspace = path.join(tempRoot, "containers", "task-checkout");
    mkdirSync(containerWorkspace, { recursive: true });

    const [emptyFact] = await resolveWorkspaceFacts([containerWorkspace]);
    assert.ok(emptyFact);
    assert.equal(emptyFact.isDirectory, true);
    assert.equal(emptyFact.childRepos?.length ?? 0, 0);

    const idBeforeMount = computeProjectIdentity({
      bbProjectId: "proj_container_1",
      bbProjectName: "Container",
      environmentPath: containerWorkspace,
      hostFact: emptyFact,
    });
    assert.equal(idBeforeMount.identitySource, "directory");
    assert.equal(idBeforeMount.topology, "plain-directory");

    // 2. Mount two linked worktrees (dir) + one read-only reference symlink + a plain docs folder
    execFileSync(
      "git",
      ["worktree", "add", "-q", "-b", "feat/checkout", path.join(containerWorkspace, "acme-web")],
      { cwd: repoA },
    );
    execFileSync(
      "git",
      ["worktree", "add", "-q", "-b", "feat/checkout", path.join(containerWorkspace, "acme-api")],
      { cwd: repoB },
    );
    symlinkSync(repoRef, path.join(containerWorkspace, "acme-sdk"), "dir");
    mkdirSync(path.join(containerWorkspace, "scratch-notes"), { recursive: true });

    const [compositeFact] = await resolveWorkspaceFacts([containerWorkspace]);
    assert.ok(compositeFact);
    assert.equal(compositeFact.childReposTruncated, false);
    assert.equal(compositeFact.childRepos?.length, 3);

    const byDir = new Map(
      (compositeFact.childRepos ?? []).map((c) => [c.dirName, c]),
    );
    assert.equal(byDir.get("acme-web")?.mountKind, "dir");
    assert.equal(byDir.get("acme-web")?.branch, "feat/checkout");
    assert.equal(byDir.get("acme-web")?.isLinkedWorktree, true);
    assert.equal(byDir.get("acme-api")?.mountKind, "dir");
    assert.equal(byDir.get("acme-sdk")?.mountKind, "symlink");
    assert.equal(byDir.get("acme-sdk")?.isMainWorktree, true);
    assert.equal(byDir.has("scratch-notes"), false);

    // Crucial invariant: projectKey stays identical before vs after mounting child repos!
    const idAfterMount = computeProjectIdentity({
      bbProjectId: "proj_container_1",
      bbProjectName: "Container",
      environmentPath: containerWorkspace,
      hostFact: compositeFact,
    });
    assert.equal(idAfterMount.projectKey, idBeforeMount.projectKey);
    assert.equal(idAfterMount.identitySource, "directory");
    assert.equal(idAfterMount.topology, "composite-workspace");
    assert.equal(idAfterMount.displayName, "task-checkout");

    // 3. Separate sibling directory under the SAME container bbProjectId never collides!
    const siblingWorkspace = path.join(tempRoot, "containers", "task-billing");
    mkdirSync(siblingWorkspace, { recursive: true });
    const [siblingFact] = await resolveWorkspaceFacts([siblingWorkspace]);
    const siblingId = computeProjectIdentity({
      bbProjectId: "proj_container_1",
      bbProjectName: "Container",
      environmentPath: siblingWorkspace,
      hostFact: siblingFact,
    });
    assert.notEqual(siblingId.projectKey, idAfterMount.projectKey);
    assert.equal(siblingId.identitySource, "directory");
  });

  it("keeps single Git monorepos with nested sub-repos strictly single-repo (never scans inside .git repo)", async () => {
    const monorepo = path.join(tempRoot, "monorepo-app");
    initBareOrLocalRepo(monorepo, "https://github.com/example-org/monorepo-app.git");
    initBareOrLocalRepo(
      path.join(monorepo, "packages", "embedded-lib"),
      "https://github.com/example-org/embedded-lib.git",
    );

    const [fact] = await resolveWorkspaceFacts([monorepo]);
    assert.ok(fact);
    assert.equal(fact.childRepos?.length ?? 0, 0);
    assert.equal(fact.childReposTruncated, false);

    const id = computeProjectIdentity({
      environmentPath: monorepo,
      hostFact: fact,
    });
    assert.equal(id.topology, "single-repo");
    assert.equal(id.identitySource, "git-remote");
  });

  it("degrades mega-folders exceeding MAX_COMPOSITE_CHILD_REPOS to plain-directory to prevent context explosion", async () => {
    const megaRoot = path.join(tempRoot, "all-projects");
    mkdirSync(megaRoot, { recursive: true });
    for (let i = 1; i <= MAX_COMPOSITE_CHILD_REPOS + 1; i += 1) {
      initBareOrLocalRepo(path.join(megaRoot, `repo-${String(i).padStart(2, "0")}`));
    }

    const [fact] = await resolveWorkspaceFacts([megaRoot]);
    assert.ok(fact);
    assert.equal(fact.childReposTruncated, true);
    assert.equal(fact.childRepos?.length ?? 0, 0);

    const id = computeProjectIdentity({
      environmentPath: megaRoot,
      hostFact: fact,
    });
    assert.equal(id.topology, "plain-directory");
    assert.equal(id.identitySource, "directory");
  });
});
