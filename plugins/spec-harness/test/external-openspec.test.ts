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
  copyTreeStrictPreservingHidden,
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
        /Refusing symlink path component inside OpenSpec directory/i,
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

  it("blocks every symlink and dangling-symlink bypass across create, read, update, and archive (P1-1)", async () => {
    const repoDir = initTempGitRepo();
    const hostDataDir = mkdtempSync(path.join(os.tmpdir(), "sh-sym-host-"));
    const outsideDir = mkdtempSync(path.join(os.tmpdir(), "sh-sym-outside-"));
    try {
      const outsideSecret = path.join(outsideDir, "secret.txt");
      const outsideVictim = path.join(outsideDir, "victim.md");
      const outsideNewFile = path.join(outsideDir, "never-created.md");
      writeFileSync(outsideSecret, "TOP_SECRET_DATA", "utf8");
      writeFileSync(outsideVictim, "ORIGINAL_VICTIM", "utf8");

      // 1. Dangling symlink at config.yaml -> createOpenSpecChange must refuse & not create outsideNewFile
      const root1 = path.join(outsideDir, "root-config-dangling");
      mkdirSync(root1, { recursive: true });
      symlinkSync(outsideNewFile, path.join(root1, "config.yaml"));
      assert.throws(
        () =>
          createOpenSpecChange({
            cwd: repoDir,
            hostDataDir,
            projectKey: "git:example/sym-1",
            explicitRoot: root1,
            changeId: "chg-1",
          }),
        /symlink/i,
      );
      assert.equal(existsSync(outsideNewFile), false);

      // 2. Symlinked changes/ directory -> createOpenSpecChange must refuse
      const root2 = path.join(outsideDir, "root-changes-sym");
      mkdirSync(root2, { recursive: true });
      symlinkSync(outsideDir, path.join(root2, "changes"));
      assert.throws(
        () =>
          createOpenSpecChange({
            cwd: repoDir,
            hostDataDir,
            projectKey: "git:example/sym-2",
            explicitRoot: root2,
            changeId: "chg-2",
          }),
        /symlink/i,
      );
      assert.equal(existsSync(path.join(outsideDir, "chg-2")), false);

      // 3. Symlinked changes/<id> directory -> updateOpenSpecFile & readOpenSpecChange must refuse
      const root3 = path.join(outsideDir, "root-chg-sym");
      mkdirSync(path.join(root3, "changes"), { recursive: true });
      symlinkSync(outsideDir, path.join(root3, "changes", "chg-3"));
      assert.throws(
        () =>
          updateOpenSpecFile({
            cwd: repoDir,
            hostDataDir,
            projectKey: "git:example/sym-3",
            explicitRoot: root3,
            changeId: "chg-3",
            relativePath: "tasks.md",
            content: "PWNED",
          }),
        /symlink/i,
      );
      assert.equal(existsSync(path.join(outsideDir, "tasks.md")), false);
      assert.throws(
        () =>
          readOpenSpecChange({
            cwd: repoDir,
            hostDataDir,
            projectKey: "git:example/sym-3",
            explicitRoot: root3,
            changeId: "chg-3",
          }),
        /symlink/i,
      );

      // 4. Dangling symlink at design.md & live symlink at proposal.md inside valid change
      const root4 = path.join(outsideDir, "root-file-sym");
      const opts4 = {
        cwd: repoDir,
        hostDataDir,
        projectKey: "git:example/sym-4",
        explicitRoot: root4,
      };
      const ch4 = createOpenSpecChange({ ...opts4, changeId: "chg-4" });
      symlinkSync(outsideNewFile, path.join(ch4.changePath, "design.md"));
      assert.throws(
        () =>
          updateOpenSpecFile({
            ...opts4,
            changeId: "chg-4",
            relativePath: "design.md",
            content: "SHOULD_NOT_CREATE",
          }),
        /symlink/i,
      );
      assert.equal(existsSync(outsideNewFile), false);

      rmSync(path.join(ch4.changePath, "proposal.md"), { force: true });
      symlinkSync(outsideSecret, path.join(ch4.changePath, "proposal.md"));
      assert.throws(
        () => readOpenSpecChange({ ...opts4, changeId: "chg-4" }),
        /symlink/i,
      );

      // 5. Symlinked canonical specs target & symlinked changes/archive during native archive
      const root5 = path.join(outsideDir, "root-arch-sym");
      const opts5 = {
        cwd: repoDir,
        hostDataDir,
        projectKey: "git:example/sym-5",
        explicitRoot: root5,
      };
      createOpenSpecChange({
        ...opts5,
        changeId: "chg-5",
        specFiles: { "cap/spec.md": "## ADDED\n- Delta\n" },
      });
      mkdirSync(path.join(root5, "specs", "cap"), { recursive: true });
      symlinkSync(outsideVictim, path.join(root5, "specs", "cap", "spec.md"));
      await assert.rejects(
        () => runOpenSpecArchive(opts5, "chg-5"),
        /symlink/i,
      );
      assert.equal(readFileSync(outsideVictim, "utf8"), "ORIGINAL_VICTIM");

      // Clean victim symlink, then test symlinked changes/archive
      rmSync(path.join(root5, "specs", "cap", "spec.md"), { force: true });
      symlinkSync(outsideDir, path.join(root5, "changes", "archive"));
      await assert.rejects(
        () => runOpenSpecArchive(opts5, "chg-5"),
        /symlink/i,
      );
      assert.equal(existsSync(path.join(root5, "changes", "chg-5")), true);
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(hostDataDir, { recursive: true, force: true });
      rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  it("default managed external change passes real openspec validate --strict and archive --yes (P1-3) and enforces read budgets (P2-4)", async () => {
    const repoDir = initTempGitRepo();
    const hostDataDir = mkdtempSync(path.join(os.tmpdir(), "sh-cli-int-host-"));
    try {
      const baseOpts = {
        cwd: repoDir,
        hostDataDir,
        projectKey: "git:example/cli-e2e",
        storageMode: "external" as const,
      };
      // Default creation WITHOUT specFiles -> writes `.openspec.yaml` (`skip_specs: true`)
      const created = createOpenSpecChange({
        ...baseOpts,
        changeId: "refactor-cache-layer",
        title: "Refactor Cache Layer",
        tasks: "- [x] 1. Simplify cache eviction\n",
      });
      assert.ok(existsSync(path.join(created.changePath, ".openspec.yaml")));

      const val = await runOpenSpecValidate(baseOpts, "refactor-cache-layer");
      assert.equal(val.passed, true, `Expected validate to pass, got: ${val.output}`);
      assert.equal(val.exitCode, 0);

      const arch = await runOpenSpecArchive(baseOpts, "refactor-cache-layer");
      assert.equal(arch.passed, true, `Expected archive to pass, got: ${arch.output}`);
      assert.equal(arch.exitCode, 0);
      assert.equal(existsSync(path.join(repoDir, "openspec")), false);

      // P2-4: Bounded UTF-8 byte & file-count read limits
      const manySpecs: Record<string, string> = {};
      for (let i = 0; i < 70; i += 1) {
        manySpecs[`cap-${i}/spec.md`] = `中文规格内容 ${i} `.repeat(200);
      }
      createOpenSpecChange({
        ...baseOpts,
        changeId: "large-spec-change",
        title: "Large Spec Change",
        specFiles: manySpecs,
      });
      const readRes = readOpenSpecChange({ ...baseOpts, changeId: "large-spec-change" });
      assert.equal(readRes.truncated, true);
      assert.ok(Object.keys(readRes.files.specs).length <= 64);
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(hostDataDir, { recursive: true, force: true });
    }
  });

  it("stays backward-compatible with existing in-repo openspec/, respects explicit overrides, blocks unsafe sentinel fallback (P2-1), and prevents slug collisions", () => {
    const repoDir = initTempGitRepo();
    const hostDataDir = mkdtempSync(path.join(os.tmpdir(), "sh-ext-compat-data-"));
    try {
      mkdirSync(path.join(repoDir, "openspec", "changes"), { recursive: true });

      const compat = resolveEffectiveOpenSpecRoot({
        cwd: repoDir,
        hostDataDir,
        projectKey: "git:example/legacy-app",
        storageMode: "external",
      });
      assert.equal(compat.specLocation, "in_repo");
      assert.equal(compat.isExternalSpec, false);
      assert.equal(compat.exists, true);

      const forcedExt = resolveEffectiveOpenSpecRoot({
        cwd: repoDir,
        hostDataDir,
        projectKey: "git:example/legacy-app",
        explicitRoot: "external",
        storageMode: "external",
      });
      assert.equal(forcedExt.specLocation, "external_managed");
      assert.equal(forcedExt.isExternalSpec, true);

      // Explicit root matching the managed external path (e.g. run.openspecRoot passed to preview)
      // must remain classified as external_managed rather than external_custom.
      const snapshottedManaged = resolveEffectiveOpenSpecRoot({
        cwd: repoDir,
        hostDataDir,
        projectKey: "git:example/legacy-app",
        explicitRoot: forcedExt.openspecRoot,
        storageMode: "external",
      });
      assert.equal(snapshottedManaged.specLocation, "external_managed");
      assert.equal(snapshottedManaged.isExternalSpec, true);

      // P2-1: explicit "external" without hostDataDir/projectKey must throw (never fall back to <cwd>/external)
      assert.throws(
        () =>
          resolveEffectiveOpenSpecRoot({
            cwd: repoDir,
            explicitRoot: "external",
            storageMode: "external",
          }),
        /requires hostDataDir/i,
      );

      assert.notEqual(
        sanitizeProjectSpecSlug("org/acme-app"),
        sanitizeProjectSpecSlug("org_acme-app"),
      );
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(hostDataDir, { recursive: true, force: true });
    }
  });

  it("keeps source change intact on canonical merge failure (P2-6) and preserves raw binary + hidden files without truncation (P2-7)", async () => {
    const repoDir = initTempGitRepo();
    const customExt = mkdtempSync(path.join(os.tmpdir(), "sh-tx-arch-"));
    try {
      const opts = {
        cwd: repoDir,
        projectKey: "git:example/tx-arch",
        explicitRoot: customExt,
        storageMode: "external" as const,
      };
      const ch = createOpenSpecChange({
        ...opts,
        changeId: "tx-change",
        title: "Transactional Archive",
        specFiles: {
          "cap/spec.md": "## ADDED Requirements\n- Must remain atomic.\n",
        },
      });

      // P2-6: Pre-create a directory at canonical `specs/cap/spec.md` -> archive MUST reject
      // AND preserve `changes/tx-change` intact with zero archive folder created!
      mkdirSync(path.join(customExt, "specs", "cap", "spec.md"), { recursive: true });
      await assert.rejects(() => runOpenSpecArchive(opts, "tx-change"), /non-file/i);
      assert.equal(existsSync(ch.changePath), true);
      assert.equal(existsSync(path.join(customExt, "changes", "archive")), false);

      // P2-7: Raw binary copy preserves non-UTF-8 bytes & hidden files (`.openspec.yaml`) bit-for-bit,
      // and fails closed instead of silently truncating files above maxFileBytes.
      const binaryBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0xfe, 0x00, 0x80]);
      writeFileSync(path.join(ch.changePath, "fixture.bin"), binaryBytes);
      const copyDst = path.join(customExt, "changes", "archive", "copied-bin");
      copyTreeStrictPreservingHidden(customExt, ch.changePath, copyDst);
      const copiedBin = readFileSync(path.join(copyDst, "fixture.bin"));
      assert.equal(Buffer.compare(copiedBin, binaryBytes), 0);
      assert.equal(existsSync(path.join(copyDst, ".openspec.yaml")), true);

      // Oversized file during copy must throw Fail-Closed instead of truncating
      const tinyDst = path.join(customExt, "changes", "archive", "copied-oversize");
      assert.throws(
        () => copyTreeStrictPreservingHidden(customExt, ch.changePath, tinyDst, 0, 8),
        /exceeds archive copy limit|refusing silent truncation/i,
      );
    } finally {
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(customExt, { recursive: true, force: true });
    }
  });
});
