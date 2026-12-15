import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  createOpenSpecChange,
  listOpenSpecChangesUnified,
  readOpenSpecChange,
  resolveEffectiveOpenSpecRoot,
  runOpenSpecArchive,
  runOpenSpecValidate,
  sanitizeProjectSpecSlug,
  updateOpenSpecFile,
} from "../host/openspec-bridge.ts";

function initTempGitRepo(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "sh-ext-spec-repo-"));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "example@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Example Bot"], { cwd: dir });
  writeFileSync(path.join(dir, "README.md"), "# Sample App\n", "utf8");
  execFileSync("git", ["add", "README.md"], { cwd: dir });
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir });
  return dir;
}

describe("External-First OpenSpec Storage Engine (Zero Target-Repo Intrusion)", () => {
  it("defaults clean repos to managed external storage, supports full CRUD/validate/archive, and leaves git status clean", async () => {
    const repoDir = initTempGitRepo();
    const hostDataDir = mkdtempSync(path.join(os.tmpdir(), "sh-ext-host-data-"));
    try {
      const baseOpts = {
        cwd: repoDir,
        hostDataDir,
        projectKey: "git:example/acme-app",
        storageMode: "external" as const,
      };

      // 1. Clean repo resolves to managed external root (not inside repoDir)
      const initial = resolveEffectiveOpenSpecRoot(baseOpts);
      assert.equal(initial.specLocation, "external_managed");
      assert.equal(initial.isExternalSpec, true);
      assert.equal(initial.exists, false);
      assert.ok(initial.openspecRoot.startsWith(path.join(hostDataDir, "spec-harness", "specs")));

      // 2. Create change externally -> target repo stays 100% clean
      const created = createOpenSpecChange({
        ...baseOpts,
        changeId: "add-retry-guard",
        title: "Retry Guard",
        proposal: "# Retry Guard\n\n## Why\nPrevent cascading retries.\n",
        design: "# Design\n\nUse bounded exponential backoff.\n",
        tasks: "- [ ] 1. Add backoff helper\n- [x] 2. Wire config\n",
        specFiles: {
          "retry/spec.md": "## ADDED Requirements\n- Retry at most 3 times.\n",
        },
      });
      assert.equal(created.specLocation, "external_managed");
      assert.equal(created.isExternalSpec, true);
      assert.ok(existsSync(path.join(created.changePath, "proposal.md")));
      assert.ok(existsSync(path.join(created.changePath, "design.md")));
      assert.ok(existsSync(path.join(created.changePath, "tasks.md")));
      assert.ok(existsSync(path.join(created.changePath, "specs", "retry", "spec.md")));
      assert.equal(existsSync(path.join(repoDir, "openspec")), false);

      const gitStatusBefore = execFileSync("git", ["status", "--porcelain"], {
        cwd: repoDir,
        encoding: "utf8",
      }).trim();
      assert.equal(gitStatusBefore, "");

      // 3. List & Read & Update external change
      const listed = await listOpenSpecChangesUnified(baseOpts);
      assert.equal(listed.specLocation, "external_managed");
      assert.equal(listed.isExternalSpec, true);
      assert.equal(listed.changes.length, 1);
      assert.equal(listed.changes[0]?.id, "add-retry-guard");
      assert.equal(listed.changes[0]?.tasksTotal, 2);
      assert.equal(listed.changes[0]?.tasksCompleted, 1);

      const updated = updateOpenSpecFile({
        ...baseOpts,
        changeId: "add-retry-guard",
        relativePath: "tasks.md",
        content: "- [x] 1. Add backoff helper\n- [x] 2. Wire config\n",
      });
      assert.ok(updated.bytesWritten > 0);

      const readBack = readOpenSpecChange({ ...baseOpts, changeId: "add-retry-guard" });
      assert.equal(readBack.exists, true);
      assert.match(readBack.files.tasks ?? "", /\[x\] 1\. Add backoff helper/);
      assert.match(readBack.files.specs["retry/spec.md"] ?? "", /Retry at most 3 times/);

      // 4. Reject path traversal & symlink escape attempts
      assert.throws(
        () =>
          updateOpenSpecFile({
            ...baseOpts,
            changeId: "add-retry-guard",
            relativePath: "../../outside.md",
            content: "nope",
          }),
        /Invalid OpenSpec relative file path/i,
      );

      const outsideFile = path.join(hostDataDir, "secret.md");
      writeFileSync(outsideFile, "top secret", "utf8");
      // Replace allowed filename `design.md` with a symlink pointing outside the change dir -> must be blocked
      rmSync(path.join(created.changePath, "design.md"), { force: true });
      symlinkSync(outsideFile, path.join(created.changePath, "design.md"));
      assert.throws(
        () =>
          updateOpenSpecFile({
            ...baseOpts,
            changeId: "add-retry-guard",
            relativePath: "design.md",
            content: "overwrite",
          }),
        /Refusing to write outside OpenSpec change directory/i,
      );
      assert.equal(readFileSync(outsideFile, "utf8"), "top secret");

      // 5. Custom external path (non-`openspec` basename) uses native validator & non-destructive archive
      const customExt = mkdtempSync(path.join(os.tmpdir(), "sh-custom-specs-"));
      try {
        const customOpts = {
          cwd: repoDir,
          hostDataDir,
          projectKey: "git:example/acme-app",
          explicitRoot: customExt,
          storageMode: "external" as const,
        };
        // Pre-seed canonical spec to verify non-destructive delta merge
        mkdirSync(path.join(customExt, "specs", "retry"), { recursive: true });
        writeFileSync(
          path.join(customExt, "specs", "retry", "spec.md"),
          "## Existing Requirement\n- Preserve idempotency key.\n",
          "utf8",
        );

        createOpenSpecChange({
          ...customOpts,
          changeId: "add-jitter",
          title: "Add Jitter",
          proposal: "# Add Jitter\n\nAvoid thundering herd.\n",
          tasks: "- [x] 1. Add jitter\n",
          specFiles: {
            "retry/spec.md": "## ADDED Requirements\n- Apply +/- 20% jitter.\n",
          },
        });

        const val = await runOpenSpecValidate(customOpts, "add-jitter");
        assert.equal(val.passed, true);
        assert.equal(val.isExternalSpec, true);

        const arch = await runOpenSpecArchive(customOpts, "add-jitter");
        assert.equal(arch.passed, true);
        assert.equal(arch.isExternalSpec, true);
        assert.ok(arch.archivePath && existsSync(arch.archivePath));
        assert.equal(existsSync(path.join(customExt, "changes", "add-jitter")), false);

        // Verify canonical spec preserved existing requirement AND merged new delta
        const mergedSpec = readFileSync(
          path.join(customExt, "specs", "retry", "spec.md"),
          "utf8",
        );
        assert.match(mergedSpec, /Preserve idempotency key/);
        assert.match(mergedSpec, /Apply \+\/- 20% jitter/);
      } finally {
        rmSync(customExt, { recursive: true, force: true });
      }

      // Target Git repo MUST still be 100% untouched
      const gitStatusAfter = execFileSync("git", ["status", "--porcelain"], {
        cwd: repoDir,
        encoding: "utf8",
      }).trim();
      assert.equal(gitStatusAfter, "");
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(hostDataDir, { recursive: true, force: true });
    }
  });

  it("stays backward-compatible with existing in-repo openspec/, respects explicit overrides, and prevents project slug collisions", () => {
    const repoDir = initTempGitRepo();
    const hostDataDir = mkdtempSync(path.join(os.tmpdir(), "sh-ext-compat-data-"));
    try {
      mkdirSync(path.join(repoDir, "openspec", "changes"), { recursive: true });

      // Existing `<repo>/openspec/` is automatically discovered when no managed external dir exists yet
      const compat = resolveEffectiveOpenSpecRoot({
        cwd: repoDir,
        hostDataDir,
        projectKey: "git:example/legacy-app",
        storageMode: "external",
      });
      assert.equal(compat.specLocation, "in_repo");
      assert.equal(compat.isExternalSpec, false);
      assert.equal(compat.exists, true);

      // Explicit `"external"` sentinel forces managed external storage even when `<repo>/openspec/` exists
      const forcedExt = resolveEffectiveOpenSpecRoot({
        cwd: repoDir,
        hostDataDir,
        projectKey: "git:example/legacy-app",
        explicitRoot: "external",
        storageMode: "external",
      });
      assert.equal(forcedExt.specLocation, "external_managed");
      assert.equal(forcedExt.isExternalSpec, true);

      // Distinct project keys with similar characters never collide
      assert.notEqual(
        sanitizeProjectSpecSlug("org/acme-app"),
        sanitizeProjectSpecSlug("org_acme-app"),
      );
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(hostDataDir, { recursive: true, force: true });
    }
  });
});
