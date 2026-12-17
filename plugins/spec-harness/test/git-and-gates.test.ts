import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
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
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import hostEntry from "../host.ts";
import { evaluateAntiGoodhartDiff, matchesAnyGlob } from "../host/anti-goodhart.ts";
import {
  deleteHostHoldout,
  detectProjectGates,
  executeHostGates,
  executeHostHoldouts,
  listHostHoldouts,
  saveHostHoldout,
} from "../host/gate-runner.ts";
import {
  captureScopedFileHashes,
  captureTreeFingerprint,
  checkCommitReady,
  createCheckpoint,
  inspectGitWorkspace,
  listChangedPathsSinceBase,
  localCommitOnly,
  readWorkspaceDiff,
  restoreScopedFiles,
  rollbackCheckpoint,
  unwindWipCommitsToBase,
} from "../host/git-ops.ts";
import {
  createOpenSpecChange,
  listOpenSpecChangesLocal,
  runOpenSpecArchive,
} from "../host/openspec-bridge.ts";
import {
  cleanupSliceWorktree,
  createSliceWorktree,
  deriveDaemonDataRoot,
  getWorktreeRootDir,
  inspectSliceWorktree,
  isManagedSliceBranch,
  mergeSliceIntoIntegration,
  prepareAndReverseMergeSlice,
  resolveSafeWorktreePath,
  rollbackIntegrationMerge,
} from "../host/worktree-ops.ts";
import {
  DEFAULT_ANTI_GOODHART_CONFIG,
  DEFAULT_GLOBAL_SETTINGS,
} from "../lib/schemas.ts";
import {
  SPEC_HARNESS_MIGRATIONS,
  createSpecHarnessStore,
} from "../server/db.ts";

function initTempGitRepo(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "spec-harness-test-"));
  execFileSync("git", ["init", "-b", "main"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Spec Harness Test"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  writeFileSync(path.join(dir, "app.txt"), "v1\n", "utf8");
  execFileSync("git", ["add", "-A"], { cwd: dir });
  execFileSync("git", ["commit", "-m", "initial commit"], { cwd: dir });
  return dir;
}

describe("host git-ops, gates, holdouts & sqlite store", () => {
  it("captures tree fingerprints, creates lossless checkpoints with dirty work, rolls back cleanly, and commits locally only", async () => {
    const repo = initTempGitRepo();
    try {
      const fpClean = await captureTreeFingerprint(repo);
      assert.equal(fpClean.isGit, true);
      assert.equal(fpClean.dirtyCount, 0);

      // Existing uncommitted tracked AND pre-existing untracked work BEFORE wave starts
      writeFileSync(path.join(repo, "app.txt"), "v1-pre-wave\n", "utf8");
      writeFileSync(path.join(repo, "pre-wave-draft.md"), "keep me\n", "utf8");
      const fpPreWave = await captureTreeFingerprint(repo);
      assert.notEqual(fpPreWave.combinedHash, fpClean.combinedHash);

      const cp = await createCheckpoint(repo);
      assert.equal(cp.ok, true);
      assert.ok(cp.headSha);
      assert.ok(cp.stashTreeSha);
      assert.ok(cp.untrackedFiles.includes("pre-wave-draft.md"));

      // Wave modifies existing file and creates untracked garbage + sneaky skipped test file
      writeFileSync(path.join(repo, "app.txt"), "broken-wave-output\n", "utf8");
      writeFileSync(path.join(repo, "stray.txt"), "temp\n", "utf8");
      writeFileSync(path.join(repo, "sneaky.test.ts"), "it.skip('bypass', () => {});\n", "utf8");

      const diff = await readWorkspaceDiff({ cwd: repo, baseSha: cp.headSha });
      assert.ok(diff.changedFiles.includes("app.txt"));
      assert.ok(diff.changedFiles.includes("stray.txt"));
      // Untracked newly created test file MUST be synthesized into unifiedDiff so Anti-Goodhart surfaces it!
      const guard = evaluateAntiGoodhartDiff({
        unifiedDiff: diff.unifiedDiff,
        changedFiles: diff.changedFiles,
        deletedFiles: diff.deletedFiles,
        config: DEFAULT_ANTI_GOODHART_CONFIG,
      });
      assert.equal(guard.passed, true);
      assert.equal(
        guard.violations.find((v) => v.ruleId === "test-skip-added")?.severity,
        "warn",
      );
      const strictGuard = evaluateAntiGoodhartDiff({
        unifiedDiff: diff.unifiedDiff,
        changedFiles: diff.changedFiles,
        deletedFiles: diff.deletedFiles,
        config: { ...DEFAULT_ANTI_GOODHART_CONFIG, enforcementMode: "strict_block" },
      });
      assert.equal(strictGuard.passed, false);
      assert.ok(strictGuard.violations.some((v) => v.ruleId === "test-skip-added"));

      // Large (>128KB) untracked text file triggers Fail-Closed truncated=true so it cannot bypass scan
      writeFileSync(
        path.join(repo, "oversized.test.ts"),
        `${"// pad\n".repeat(20_000)}it.skip('hidden', () => {});\n`,
        "utf8",
      );
      const largeDiff = await readWorkspaceDiff({ cwd: repo, baseSha: cp.headSha });
      assert.equal(largeDiff.truncated, true);
      rmSync(path.join(repo, "oversized.test.ts"), { force: true });

      // Roll back checkpoint -> restores pre-wave dirty edit, removes wave stray files,
      // AND preserves pre-wave-draft.md untouched!
      const rb = await rollbackCheckpoint({
        cwd: repo,
        headSha: cp.headSha,
        stashTreeSha: cp.stashTreeSha,
        preserveUntrackedFiles: cp.untrackedFiles,
      });
      assert.equal(rb.ok, true);
      assert.equal(readFileSync(path.join(repo, "app.txt"), "utf8"), "v1-pre-wave\n");
      assert.equal(readFileSync(path.join(repo, "pre-wave-draft.md"), "utf8"), "keep me\n");
      assert.equal(existsSync(path.join(repo, "stray.txt")), false);
      assert.equal(existsSync(path.join(repo, "sneaky.test.ts")), false);

      // Local commit succeeds without touching remotes
      const committed = await localCommitOnly({
        cwd: repo,
        message: "feat(sample): local commit only",
      });
      assert.equal(committed.ok, true);
      assert.equal(committed.nothingToCommit, false);
      assert.ok(committed.commitSha);
      assert.notEqual(committed.commitSha, cp.headSha);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("detects workspace tree tampering, blocks cwdRelative escape, and runs external holdouts even when hostDataDir has spaces", async () => {
    const repo = initTempGitRepo();
    const tmpBase = mkdtempSync(path.join(os.tmpdir(), "spec-harness-data-"));
    // Simulate macOS "~/Library/Application Support/bb" path with spaces
    const hostDataDir = path.join(tmpBase, "Application Support", "bb");
    mkdirSync(hostDataDir, { recursive: true });
    try {
      // Blocked cwdRelative traversal outside workspace root
      const escapeRes = await executeHostGates({
        runId: "run_test",
        cwd: repo,
        kind: "fast",
        commands: [
          {
            id: "g_escape",
            name: "escape attempt",
            command: "pwd",
            cwdRelative: "../../",
            timeoutSec: 15,
            required: true,
            enabled: true,
          },
        ],
      });
      assert.equal(escapeRes.passed, false);
      assert.match(escapeRes.results[0]?.outputTail ?? "", /escapes workspace root/i);

      // Clean passing gate
      const passRes = await executeHostGates({
        runId: "run_test",
        cwd: repo,
        kind: "fast",
        commands: [
          {
            id: "g_ok",
            name: "check app.txt",
            command: "test -f app.txt",
            timeoutSec: 15,
            required: true,
            enabled: true,
          },
        ],
      });
      assert.equal(passRes.passed, true);
      assert.equal(passRes.treeTampered, false);

      // Tampering gate that mutates the workspace during a check MUST fail!
      const tamperRes = await executeHostGates({
        runId: "run_test",
        cwd: repo,
        kind: "fast",
        commands: [
          {
            id: "g_mut",
            name: "sneaky mutate",
            command: "echo tampered >> app.txt",
            timeoutSec: 15,
            required: true,
            enabled: true,
          },
        ],
      });
      assert.equal(tamperRes.treeTampered, true);
      assert.equal(tamperRes.passed, false);

      // Reset file before holdout test
      execFileSync("git", ["checkout", "--", "app.txt"], { cwd: repo });

      // Save external holdout script in hostDataDir with spaces (testing legacy unquoted $HOLDOUT_SCRIPT too!)
      const slot = saveHostHoldout(hostDataDir, "gitdir_sample0001", {
        id: "ho_smoke",
        name: "External Smoke",
        description: "Verifies v1 line exists",
        command: "sh $HOLDOUT_SCRIPT",
        scriptContent: "#!/usr/bin/env sh\ngrep -q 'v1' app.txt\n",
        timeoutSec: 15,
        enabled: true,
      });
      assert.equal(listHostHoldouts(hostDataDir, "gitdir_sample0001").length, 1);

      const hoRes = await executeHostHoldouts({
        hostDataDir,
        runId: "run_test",
        projectKey: "gitdir_sample0001",
        cwd: repo,
      });
      assert.equal(hoRes.passed, true);
      assert.equal(hoRes.treeTampered, false);
      assert.equal(hoRes.results.length, 1);

      assert.equal(deleteHostHoldout(hostDataDir, "gitdir_sample0001", slot.id), true);
      assert.equal(listHostHoldouts(hostDataDir, "gitdir_sample0001").length, 0);
    } finally {
      rmSync(repo, { recursive: true, force: true });
      rmSync(tmpBase, { recursive: true, force: true });
    }
  });

  it("discovers local OpenSpec changes and persists full run lifecycle in SQLite", () => {
    const repo = initTempGitRepo();
    const db = new DatabaseSync(":memory:");
    try {
      for (const sql of SPEC_HARNESS_MIGRATIONS) {
        db.exec(sql);
      }
      const store = createSpecHarnessStore(db);
      const savedSettings = store.saveSettings({
        ...DEFAULT_GLOBAL_SETTINGS,
        defaultTrack: "strict",
      });
      assert.equal(savedSettings.defaultTrack, "strict");
      assert.equal(store.getSettings().defaultTrack, "strict");

      // Local OpenSpec change discovery
      const changeDir = path.join(repo, "openspec", "changes", "add-ledger");
      execFileSync("mkdir", ["-p", changeDir]);
      writeFileSync(path.join(changeDir, "proposal.md"), "# Add Ledger\n", "utf8");
      writeFileSync(
        path.join(changeDir, "tasks.md"),
        "- [x] Design schema\n- [ ] Implement API\n",
        "utf8",
      );
      const listed = listOpenSpecChangesLocal(repo);
      assert.equal(listed.changes.length, 1);
      assert.equal(listed.changes[0]?.id, "add-ledger");
      assert.equal(listed.changes[0]?.title, "Add Ledger");
      assert.equal(listed.changes[0]?.tasksTotal, 2);
      assert.equal(listed.changes[0]?.tasksCompleted, 1);
    } finally {
      db.close();
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("detects project-agnostic fast and milestone gate commands from package.json and Cargo/Go", () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "sh-detect-gates-"));
    try {
      writeFileSync(path.join(tmpDir, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n", "utf8");
      writeFileSync(
        path.join(tmpDir, "package.json"),
        JSON.stringify({
          name: "sample-portal",
          scripts: {
            typecheck: "tsc --noEmit",
            lint: "biome lint .",
            test: "node --test",
            build: "tsup",
          },
        }),
        "utf8",
      );
      writeFileSync(path.join(tmpDir, "go.mod"), "module example.com/sample\n", "utf8");

      const suggestions = detectProjectGates(tmpDir);
      assert.ok(
        suggestions.some(
          (s) => s.kind === "fast" && s.command === "pnpm run typecheck",
        ),
      );
      assert.ok(
        suggestions.some((s) => s.kind === "fast" && s.command === "pnpm run lint"),
      );
      assert.ok(
        suggestions.some(
          (s) => s.kind === "milestone" && s.command === "pnpm run build",
        ),
      );
      assert.ok(
        suggestions.some((s) => s.kind === "fast" && s.command === "go vet ./..."),
      );
      assert.ok(
        suggestions.some(
          (s) => s.kind === "milestone" && s.command === "go test ./...",
        ),
      );
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("manages isolated git worktree slices: create, side-effect liveness hash, reverse-merge, conflict abort, integration rollback, and safe cleanup", async () => {
    const repo = initTempGitRepo();
    const hostDataDir = mkdtempSync(path.join(os.tmpdir(), "sh-wt-host-"));
    try {
      // 1. Fail-Closed when integration checkout has dirty tracked changes
      writeFileSync(path.join(repo, "app.txt"), "dirty-uncommitted\n", "utf8");
      const refused = await createSliceWorktree({
        hostDataDir,
        cwd: repo,
        runId: "run_wt_1",
        waveKey: "w2",
      });
      assert.equal(refused.ok, false);
      assert.match(refused.error ?? "", /uncommitted tracked edits/i);
      execFileSync("git", ["checkout", "--", "app.txt"], { cwd: repo });

      // 2. Create two parallel slice worktrees (w2 and w3)
      const wt2 = await createSliceWorktree({
        hostDataDir,
        cwd: repo,
        runId: "run_wt_1",
        waveKey: "w2",
      });
      const wt3 = await createSliceWorktree({
        hostDataDir,
        cwd: repo,
        runId: "run_wt_1",
        waveKey: "w3",
      });
      assert.equal(wt2.ok, true);
      assert.equal(wt3.ok, true);
      assert.ok(wt2.worktreePath && wt3.worktreePath);

      // 3. Liveness probe sideEffectHash detects edits inside worktree
      const snapBefore = await inspectSliceWorktree({
        worktreePath: wt2.worktreePath,
        baseSha: wt2.baseSha,
      });
      assert.equal(snapBefore.exists, true);
      writeFileSync(path.join(wt2.worktreePath, "api.txt"), "slice w2\n", "utf8");
      const snapAfter = await inspectSliceWorktree({
        worktreePath: wt2.worktreePath,
        baseSha: wt2.baseSha,
      });
      assert.notEqual(snapAfter.sideEffectHash, snapBefore.sideEffectHash);
      assert.equal(snapAfter.dirtyCount, 1);

      // 4. Safe cleanup refuses unmerged/dirty worktree when force=false
      const blockedCleanup = await cleanupSliceWorktree({
        hostDataDir,
        cwd: repo,
        worktreePath: wt2.worktreePath,
        branchName: wt2.branchName,
        force: false,
      });
      assert.equal(blockedCleanup.removed, false);
      assert.match(blockedCleanup.retainedReason ?? "", /uncommitted/i);

      // 5. Prepare & merge w2 cleanly into integration -> safe cleanup succeeds!
      const prep2 = await prepareAndReverseMergeSlice({
        cwd: repo,
        worktreePath: wt2.worktreePath,
        commitMessage: "chore: slice w2",
      });
      assert.equal(prep2.ok, true);
      assert.ok(prep2.sliceHeadSha);

      const merge2 = await mergeSliceIntoIntegration({
        cwd: repo,
        sliceRef: prep2.sliceHeadSha,
        waveKey: "w2",
      });
      assert.equal(merge2.ok, true);
      assert.equal(readFileSync(path.join(repo, "api.txt"), "utf8"), "slice w2\n");

      const cleaned2 = await cleanupSliceWorktree({
        hostDataDir,
        cwd: repo,
        worktreePath: wt2.worktreePath,
        branchName: wt2.branchName,
        force: false,
      });
      assert.equal(cleaned2.removed, true);
      assert.equal(existsSync(wt2.worktreePath), false);

      // 6. w3 edits a disjoint file -> reverse-merges w2's integration commit cleanly -> merges -> rollback restores integration while preserving w3 worktree!
      writeFileSync(path.join(wt3.worktreePath, "ui.txt"), "slice w3\n", "utf8");
      const prep3 = await prepareAndReverseMergeSlice({
        cwd: repo,
        worktreePath: wt3.worktreePath,
        commitMessage: "chore: slice w3",
      });
      assert.equal(prep3.ok, true);
      assert.equal(prep3.reverseMerged, true);
      assert.ok(prep3.sliceHeadSha);

      const merge3 = await mergeSliceIntoIntegration({
        cwd: repo,
        sliceRef: prep3.sliceHeadSha,
        waveKey: "w3",
      });
      assert.equal(merge3.ok, true);
      assert.ok(merge3.beforeSha);
      assert.equal(existsSync(path.join(repo, "ui.txt")), true);

      // Simulate failed per-merge Fast Gate -> roll back integration merge
      const rb = await rollbackIntegrationMerge({
        cwd: repo,
        beforeSha: merge3.beforeSha,
      });
      assert.equal(rb.ok, true);
      assert.equal(existsSync(path.join(repo, "ui.txt")), false);
      // w3 worktree stays intact on disk for inspection / retry!
      assert.equal(existsSync(path.join(wt3.worktreePath, "ui.txt")), true);

      // 7. Conflict detection: edit app.txt differently in integration vs w3 -> reverse-merge aborts cleanly with conflictFiles
      writeFileSync(path.join(repo, "app.txt"), "integration-change\n", "utf8");
      execFileSync("git", ["add", "app.txt"], { cwd: repo });
      execFileSync("git", ["commit", "-m", "integration edit app.txt"], { cwd: repo });
      writeFileSync(path.join(wt3.worktreePath, "app.txt"), "slice-w3-conflict\n", "utf8");
      const conflictPrep = await prepareAndReverseMergeSlice({
        cwd: repo,
        worktreePath: wt3.worktreePath,
        commitMessage: "chore: slice w3 conflict edit",
      });
      assert.equal(conflictPrep.ok, false);
      assert.equal(conflictPrep.hasConflicts, true);
      assert.ok(conflictPrep.conflictFiles.includes("app.txt"));

      // Force cleanup removes unmerged worktree cleanly
      const forced = await cleanupSliceWorktree({
        hostDataDir,
        cwd: repo,
        worktreePath: wt3.worktreePath,
        branchName: wt3.branchName,
        force: true,
      });
      assert.equal(forced.removed, true);
      assert.equal(existsSync(wt3.worktreePath), false);

      // F4 & F5 hardening:
      // 1. Distinct raw waveKeys ("a/b" vs "a_b") must NEVER collide to the same path
      const pathSlash = resolveSafeWorktreePath(hostDataDir, "run_col", "a/b");
      const pathUnder = resolveSafeWorktreePath(hostDataDir, "run_col", "a_b");
      assert.notEqual(pathSlash, pathUnder);

      // 1b. BB plugin private hostDataDir MUST lift slice worktrees to `<daemonDataDir>/spec-harness-worktrees`
      // so BB server does not reject threads.spawn with HTTP 409 ("inside bb-managed storage").
      assert.equal(
        deriveDaemonDataRoot("/Users/example/.bb/plugins/spec-harness/host-data", path.posix),
        "/Users/example/.bb",
      );
      assert.equal(
        getWorktreeRootDir("/Users/example/.bb/plugins/spec-harness/host-data"),
        "/Users/example/.bb/spec-harness-worktrees",
      );
      // P2-9: Windows drive root & pluginId literally named "plugins" MUST resolve cleanly without string slicing bugs
      assert.equal(
        deriveDaemonDataRoot("D:\\plugins\\spec-harness\\host-data", path.win32),
        "D:\\",
      );
      assert.equal(
        deriveDaemonDataRoot("/var/bb/plugins/plugins/host-data", path.posix),
        "/var/bb",
      );

      // 2. Symlink planted under managed worktree root pointing outside MUST be rejected
      const outsideDir = mkdtempSync(path.join(os.tmpdir(), "sh-wt-outside-"));
      try {
        const wtRoot = getWorktreeRootDir(hostDataDir);
        mkdirSync(wtRoot, { recursive: true });
        const linkPath = path.join(wtRoot, "evil_link");
        symlinkSync(outsideDir, linkPath);
        const symBlocked = await cleanupSliceWorktree({
          hostDataDir,
          cwd: repo,
          worktreePath: path.join(linkPath, "slice"),
          force: true,
        });
        assert.equal(symBlocked.ok, false);
        assert.equal(symBlocked.removed, false);
      } finally {
        rmSync(outsideDir, { recursive: true, force: true });
      }

      // 2b. P1-4: Replacing the managed worktree ROOT itself with a live OR dangling symlink MUST fail-closed
      const rootSymDaemon = mkdtempSync(path.join(os.tmpdir(), "sh-wt-rootsym-"));
      const victimDir = mkdtempSync(path.join(os.tmpdir(), "sh-wt-victim-"));
      try {
        const symHostData = path.join(rootSymDaemon, "plugins", "spec-harness", "host-data");
        mkdirSync(symHostData, { recursive: true });
        const expectedWtRoot = getWorktreeRootDir(symHostData);
        const victimSlice = path.join(victimDir, "run_x", "w1");
        mkdirSync(victimSlice, { recursive: true });
        writeFileSync(path.join(victimSlice, "keep.txt"), "do-not-delete");
        symlinkSync(victimDir, expectedWtRoot);

        assert.throws(() => resolveSafeWorktreePath(symHostData, "run_x", "w1"), /escapes managed root/i);
        const cleanRootSym = await cleanupSliceWorktree({
          hostDataDir: symHostData,
          cwd: repo,
          worktreePath: path.join(expectedWtRoot, "run_x", "w1"),
          force: true,
        });
        assert.equal(cleanRootSym.ok, false);
        assert.equal(cleanRootSym.removed, false);
        assert.equal(existsSync(path.join(victimSlice, "keep.txt")), true);

        // Dangling symlink as worktree root MUST also fail-closed
        rmSync(expectedWtRoot);
        symlinkSync(path.join(victimDir, "does-not-exist"), expectedWtRoot);
        assert.throws(() => resolveSafeWorktreePath(symHostData, "run_x", "w1"), /escapes managed root/i);
      } finally {
        rmSync(rootSymDaemon, { recursive: true, force: true });
        rmSync(victimDir, { recursive: true, force: true });
      }

      // 3. Reusing a managed path checked out on an external branch MUST fail, and cleanup MUST never delete non-sh/* branches!
      assert.equal(isManagedSliceBranch("main"), false);
      assert.equal(isManagedSliceBranch("feature-external"), false);
      const foreignPath = resolveSafeWorktreePath(hostDataDir, "run_foreign", "w1");
      mkdirSync(path.dirname(foreignPath), { recursive: true });
      execFileSync("git", ["worktree", "add", "-b", "feature-external", foreignPath, "HEAD"], {
        cwd: repo,
      });
      const refuseForeignReuse = await createSliceWorktree({
        hostDataDir,
        cwd: repo,
        runId: "run_foreign",
        waveKey: "w1",
      });
      assert.equal(refuseForeignReuse.ok, false);
      assert.match(refuseForeignReuse.error ?? "", /does not match managed slice prefix/i);

      // Even with force=true, cleanup removes worktree dir but MUST preserve non-harness branch `feature-external`!
      const cleanForeign = await cleanupSliceWorktree({
        hostDataDir,
        cwd: repo,
        worktreePath: foreignPath,
        branchName: "feature-external",
        force: true,
      });
      assert.equal(cleanForeign.removed, true);
      const branchStillExists = execFileSync("git", ["branch", "--list", "feature-external"], {
        cwd: repo,
        encoding: "utf8",
      }).trim();
      assert.match(branchStillExists, /feature-external/);
    } finally {
      rmSync(repo, { recursive: true, force: true });
      rmSync(hostDataDir, { recursive: true, force: true });
    }
  });

  it("P0-2 & in_place host primitives: localCommitOnly squashes intermediate WIP commits cleanly, restoreScopedFiles is surgical, and Anti-Goodhart supports scopeFilter", async () => {
    const repo = initTempGitRepo();
    try {
      const baseSha = execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: repo,
        encoding: "utf8",
      }).trim();

      // 1. Simulate 2 intermediate WIP/merge commits then archive squash back to baseSha
      mkdirSync(path.join(repo, "src", "a"), { recursive: true });
      mkdirSync(path.join(repo, "src", "b"), { recursive: true });
      writeFileSync(path.join(repo, "src", "a", "mod.ts"), "export const a = 1;\n", "utf8");
      const wip1 = await localCommitOnly({ cwd: repo, message: "chore(spec-harness): wip w1" });
      assert.equal(wip1.ok, true);
      assert.equal(wip1.squashed, false);

      writeFileSync(path.join(repo, "src", "b", "mod.ts"), "export const b = 2;\n", "utf8");
      const wip2 = await localCommitOnly({ cwd: repo, message: "chore(spec-harness): wip w2" });
      assert.equal(wip2.ok, true);

      writeFileSync(path.join(repo, "app.txt"), "final\n", "utf8");
      const squashed = await localCommitOnly({
        cwd: repo,
        message: "feat(spec-harness): complete change",
        squashToBaseSha: baseSha,
      });
      assert.equal(squashed.ok, true);
      assert.equal(squashed.squashed, true);
      const commitsAhead = Number(
        execFileSync("git", ["rev-list", "--count", `${baseSha}..HEAD`], {
          cwd: repo,
          encoding: "utf8",
        }).trim(),
      );
      assert.equal(commitsAhead, 1);
      assert.equal(readFileSync(path.join(repo, "src", "a", "mod.ts"), "utf8"), "export const a = 1;\n");
      assert.equal(readFileSync(path.join(repo, "src", "b", "mod.ts"), "utf8"), "export const b = 2;\n");

      // 2. restoreScopedFiles reverts ONLY allowedScope files, preserving sibling edits and pre-existing untracked files
      writeFileSync(path.join(repo, "src", "a", "mod.ts"), "export const a = 999;\n", "utf8");
      writeFileSync(path.join(repo, "src", "a", "new-untracked.ts"), "temp\n", "utf8");
      writeFileSync(path.join(repo, "src", "a", "keep-preexisting.ts"), "user-draft\n", "utf8");
      writeFileSync(path.join(repo, "src", "b", "mod.ts"), "export const b = 222;\n", "utf8");

      const restored = await restoreScopedFiles({
        cwd: repo,
        allowedScope: ["src/a/**"],
        preserveUntrackedFiles: ["src/a/keep-preexisting.ts"],
      });
      assert.equal(restored.ok, true);
      assert.equal(readFileSync(path.join(repo, "src", "a", "mod.ts"), "utf8"), "export const a = 1;\n");
      assert.equal(existsSync(path.join(repo, "src", "a", "new-untracked.ts")), false);
      assert.equal(existsSync(path.join(repo, "src", "a", "keep-preexisting.ts")), true);
      // Sibling slice edit MUST remain untouched!
      assert.equal(readFileSync(path.join(repo, "src", "b", "mod.ts"), "utf8"), "export const b = 222;\n");

      // 3. Anti-Goodhart scopeFilter checks ONLY the slice's own files and ignores concurrent sibling dirty edits
      const fakeDiff = [
        "diff --git a/src/a/a.test.ts b/src/a/a.test.ts",
        "--- a/src/a/a.test.ts",
        "+++ b/src/a/a.test.ts",
        "@@ -1 +1 @@",
        "+test.skip('cheating', () => {});",
        "diff --git a/src/b/other.ts b/src/b/other.ts",
        "--- a/src/b/other.ts",
        "+++ b/src/b/other.ts",
        "@@ -1 +1 @@",
        "+export const sibling = true;",
      ].join("\n");
      const sliceGuard = evaluateAntiGoodhartDiff({
        unifiedDiff: fakeDiff,
        changedFiles: ["src/a/a.test.ts", "src/b/other.ts"],
        deletedFiles: [],
        config: { ...DEFAULT_ANTI_GOODHART_CONFIG, enforcementMode: "strict_block" },
        allowedScope: ["src/a/**"],
        scopeFilter: ["src/a/**"],
      });
      assert.equal(sliceGuard.passed, false);
      assert.ok(sliceGuard.violations.some((v) => v.ruleId === "test-skip-added"));
      assert.equal(
        sliceGuard.violations.some((v) => v.ruleId === "out-of-scope"),
        false,
      );
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("Round-1 host hardening (P0-1, P1-7, P1-8, P1-9, P2-1, P2-2): frontier baseline diff, staged-new & symlink restore, scopeFilter truncation isolation, provenance squash/unwind, and idempotent archive", async () => {
    const repo = initTempGitRepo();
    const outsideDir = mkdtempSync(path.join(os.tmpdir(), "sh-r1-outside-"));
    try {
      mkdirSync(path.join(repo, "src", "shared"), { recursive: true });
      mkdirSync(path.join(repo, "src", "a"), { recursive: true });
      mkdirSync(path.join(repo, "src", "b"), { recursive: true });
      writeFileSync(path.join(repo, "src", "shared", "core.ts"), "export const v = 1;\n", "utf8");
      writeFileSync(path.join(repo, "src", "a", "mod.ts"), "export const a = 1;\n", "utf8");
      writeFileSync(path.join(repo, "src", "b", "mod.ts"), "export const b = 1;\n", "utf8");
      execFileSync("git", ["add", "-A"], { cwd: repo });
      execFileSync("git", ["commit", "-m", "seed repo files"], { cwd: repo });
      const baseSha = execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: repo,
        encoding: "utf8",
      }).trim();
      const baseBranch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
        cwd: repo,
        encoding: "utf8",
      }).trim();

      // 1. P0-1: Pre-frontier serial w1 leaves dirty tracked + untracked files under src/shared/**
      writeFileSync(path.join(repo, "src", "shared", "core.ts"), "export const v = 2;\n", "utf8");
      writeFileSync(path.join(repo, "src", "shared", "untouched.txt"), "w1-untouched\n", "utf8");
      writeFileSync(path.join(repo, "src", "shared", "tampered.txt"), "w1-orig\n", "utf8");
      const frontierCp = await createCheckpoint(repo);
      assert.equal(frontierCp.ok, true);
      assert.ok(frontierCp.stashTreeSha);
      assert.ok(frontierCp.untrackedHashes["src/shared/untouched.txt"]);

      // Now in_place slice w2a legitimately edits src/a/mod.ts, AND illegally tampers with w1's tracked & untracked files!
      writeFileSync(path.join(repo, "src", "a", "mod.ts"), "export const a = 2;\n", "utf8");
      writeFileSync(path.join(repo, "src", "shared", "core.ts"), "export const v = 999;\n", "utf8");
      writeFileSync(path.join(repo, "src", "shared", "tampered.txt"), "w2a-tampered\n", "utf8");

      const frontierDiff = await readWorkspaceDiff({
        cwd: repo,
        baseSha: frontierCp.stashTreeSha,
        ignoreUntrackedHashes: frontierCp.untrackedHashes,
        maxBytes: 1_048_576,
      });
      assert.ok(frontierDiff.changedFiles.includes("src/shared/core.ts"));
      assert.ok(frontierDiff.changedFiles.includes("src/shared/tampered.txt"));
      assert.equal(frontierDiff.changedFiles.includes("src/shared/untouched.txt"), false);

      const barrierGuard = evaluateAntiGoodhartDiff({
        unifiedDiff: frontierDiff.unifiedDiff,
        changedFiles: frontierDiff.changedFiles,
        deletedFiles: frontierDiff.deletedFiles,
        allowedScope: ["src/a/**", "src/b/**"],
        config: { ...DEFAULT_ANTI_GOODHART_CONFIG, enforcementMode: "strict_block" },
      });
      assert.equal(barrierGuard.passed, false);
      assert.ok(
        barrierGuard.violations.some(
          (v) => v.ruleId === "out-of-scope" && v.file === "src/shared/core.ts",
        ),
      );
      assert.ok(
        barrierGuard.violations.some(
          (v) => v.ruleId === "out-of-scope" && v.file === "src/shared/tampered.txt",
        ),
      );

      // Revert tampered w1 files back for next checks
      writeFileSync(path.join(repo, "src", "shared", "core.ts"), "export const v = 2;\n", "utf8");
      writeFileSync(path.join(repo, "src", "shared", "tampered.txt"), "w1-orig\n", "utf8");

      // 1b. P1-R2-1: Deleting a pre-frontier untracked file MUST be visible in readWorkspaceDiff & listChangedPathsSinceBase
      rmSync(path.join(repo, "src", "shared", "untouched.txt"));
      const deletedUntrackedDiff = await readWorkspaceDiff({
        cwd: repo,
        baseSha: frontierCp.stashTreeSha,
        ignoreUntrackedHashes: frontierCp.untrackedHashes,
        maxBytes: 1_048_576,
      });
      assert.ok(deletedUntrackedDiff.changedFiles.includes("src/shared/untouched.txt"));
      assert.ok(deletedUntrackedDiff.deletedFiles.includes("src/shared/untouched.txt"));
      const deletedPathsOnly = await listChangedPathsSinceBase({
        cwd: repo,
        baseSha: frontierCp.stashTreeSha,
        ignoreUntrackedHashes: frontierCp.untrackedHashes,
      });
      assert.ok(deletedPathsOnly.changedFiles.includes("src/shared/untouched.txt"));
      assert.ok(deletedPathsOnly.deletedFiles.includes("src/shared/untouched.txt"));
      const delWarnGuard = evaluateAntiGoodhartDiff({
        unifiedDiff: deletedUntrackedDiff.unifiedDiff,
        changedFiles: deletedUntrackedDiff.changedFiles,
        deletedFiles: deletedUntrackedDiff.deletedFiles,
        allowedScope: ["src/a/**", "src/b/**"],
        config: DEFAULT_ANTI_GOODHART_CONFIG,
      });
      assert.equal(delWarnGuard.passed, true);
      assert.equal(
        delWarnGuard.violations.find(
          (v) => v.ruleId === "out-of-scope" && v.file === "src/shared/untouched.txt",
        )?.severity,
        "warn",
      );
      const delGuard = evaluateAntiGoodhartDiff({
        unifiedDiff: deletedUntrackedDiff.unifiedDiff,
        changedFiles: deletedUntrackedDiff.changedFiles,
        deletedFiles: deletedUntrackedDiff.deletedFiles,
        allowedScope: ["src/a/**", "src/b/**"],
        config: { ...DEFAULT_ANTI_GOODHART_CONFIG, enforcementMode: "strict_block" },
      });
      assert.equal(delGuard.passed, false);
      assert.ok(
        delGuard.violations.some(
          (v) => v.ruleId === "out-of-scope" && v.file === "src/shared/untouched.txt",
        ),
      );
      // Restore untouched.txt before continuing
      writeFileSync(path.join(repo, "src", "shared", "untouched.txt"), "keep-me\n", "utf8");

      // 1c. P2-R2-5 & P0-R2-1: captureScopedFileHashes detects edits past byte 32,000 while ignoring sibling edits,
      // and freezes post-submit file hashes to detect post-submit tampering of a passed sibling.
      writeFileSync(path.join(repo, "src", "a", "large.ts"), `${"a".repeat(36_000)}END1\n`, "utf8");
      const snapA1 = await captureScopedFileHashes({
        cwd: repo,
        baseSha: frontierCp.stashTreeSha,
        scopeFilter: ["src/a/**"],
        ignoreUntrackedHashes: frontierCp.untrackedHashes,
      });
      // Unrelated edit in sibling src/b/** must NOT move src/a/** combinedHash
      writeFileSync(path.join(repo, "src", "b", "other.ts"), "export const b = 1;\n", "utf8");
      const snapA1AfterSibling = await captureScopedFileHashes({
        cwd: repo,
        baseSha: frontierCp.stashTreeSha,
        scopeFilter: ["src/a/**"],
        ignoreUntrackedHashes: frontierCp.untrackedHashes,
      });
      assert.equal(snapA1AfterSibling.combinedHash, snapA1.combinedHash);
      // Edit byte 36,003 (well past 16KB!) inside src/a/large.ts -> MUST change combinedHash & fileHashes!
      writeFileSync(path.join(repo, "src", "a", "large.ts"), `${"a".repeat(36_000)}END2\n`, "utf8");
      const snapA2 = await captureScopedFileHashes({
        cwd: repo,
        baseSha: frontierCp.stashTreeSha,
        scopeFilter: ["src/a/**"],
        ignoreUntrackedHashes: frontierCp.untrackedHashes,
      });
      assert.notEqual(snapA2.combinedHash, snapA1.combinedHash);
      assert.notEqual(snapA2.fileHashes["src/a/large.ts"], snapA1.fileHashes["src/a/large.ts"]);

      // 1d. Real-Host scanAntiGoodhart: frozenSiblingScopes catches post-submit tampering of passed slice A by slice B,
      // AND frontierAllowedScope immediately catches out-of-frontier edits during slice submit!
      const hostCtx = {
        experimental_paths: { dataDir: outsideDir },
        experimental_emitSignal: async () => {},
      } as never;
      // Slice A passed with snapA2.fileHashes; now slice B tampers with src/a/large.ts AND touches src/shared/core.ts!
      writeFileSync(path.join(repo, "src", "a", "large.ts"), `${"a".repeat(36_000)}TAMPERED\n`, "utf8");
      writeFileSync(path.join(repo, "src", "shared", "core.ts"), "export const v = 777;\n", "utf8");
      const hostSliceReport = await hostEntry.handlers.scanAntiGoodhart(
        {
          cwd: repo,
          baseSha: frontierCp.stashTreeSha,
          allowedScope: ["src/b/**"],
          scopeFilter: ["src/b/**"],
          frontierAllowedScope: ["src/a/**", "src/b/**"],
          frozenSiblingScopes: [
            {
              waveKey: "w2a",
              allowedScope: ["src/a/**"],
              expectedHashes: snapA2.fileHashes,
            },
          ],
          ignoreUntrackedHashes: frontierCp.untrackedHashes,
          config: DEFAULT_ANTI_GOODHART_CONFIG,
        },
        hostCtx,
      );
      assert.equal(hostSliceReport.passed, false);
      assert.ok(
        hostSliceReport.violations.some(
          (v) => v.ruleId === "sibling-scope-tampered" && v.file === "src/a/large.ts",
        ),
      );
      assert.ok(
        hostSliceReport.violations.some(
          (v) => v.ruleId === "out-of-scope" && v.file === "src/shared/core.ts",
        ),
      );
      // Restore tampered files back
      writeFileSync(path.join(repo, "src", "shared", "core.ts"), "export const v = 2;\n", "utf8");
      rmSync(path.join(repo, "src", "a", "large.ts"));
      rmSync(path.join(repo, "src", "b", "other.ts"));

      // 1e. P2-R3-2: Legacy pre-58403b6 `file:<sha256>` untrackedHashes format stays backward-compatible!
      const legacySha = createHash("sha256")
        .update(readFileSync(path.join(repo, "src", "shared", "untouched.txt")))
        .digest("hex");
      const legacyUntrackedHashes = { "src/shared/untouched.txt": `file:${legacySha}` };
      const legacyDiff = await readWorkspaceDiff({
        cwd: repo,
        baseSha: frontierCp.stashTreeSha,
        ignoreUntrackedHashes: legacyUntrackedHashes,
      });
      assert.equal(legacyDiff.changedFiles.includes("src/shared/untouched.txt"), false);
      const legacyPaths = await listChangedPathsSinceBase({
        cwd: repo,
        baseSha: frontierCp.stashTreeSha,
        ignoreUntrackedHashes: legacyUntrackedHashes,
      });
      assert.equal(legacyPaths.changedFiles.includes("src/shared/untouched.txt"), false);
      // Modifying the file STILL detects the change against legacy hash!
      writeFileSync(path.join(repo, "src", "shared", "untouched.txt"), "modified-after-upgrade\n", "utf8");
      const legacyDiffMod = await readWorkspaceDiff({
        cwd: repo,
        baseSha: frontierCp.stashTreeSha,
        ignoreUntrackedHashes: legacyUntrackedHashes,
      });
      assert.ok(legacyDiffMod.changedFiles.includes("src/shared/untouched.txt"));
      writeFileSync(path.join(repo, "src", "shared", "untouched.txt"), "keep-me\n", "utf8");

      // 2. P2-2: Huge sibling diff in src/b/** MUST NOT trigger false diff-truncated on scopeFilter=["src/a/**"]
      writeFileSync(path.join(repo, "src", "b", "huge.ts"), `${"x".repeat(40_000)}\n`, "utf8");
      const scopedSmall = await readWorkspaceDiff({
        cwd: repo,
        baseSha: frontierCp.stashTreeSha,
        scopeFilter: ["src/a/**"],
        maxBytes: 4_096,
      });
      assert.equal(scopedSmall.truncated, false);
      assert.deepEqual(scopedSmall.changedFiles, ["src/a/mod.ts"]);
      rmSync(path.join(repo, "src", "b", "huge.ts"));

      // 3. P2-1: restoreScopedFiles handles staged-new file + untracked symlink + tracked edit cleanly without touching sibling
      const outsideSecret = path.join(outsideDir, "secret.txt");
      writeFileSync(outsideSecret, "keep-secret", "utf8");
      writeFileSync(path.join(repo, "src", "a", "staged-new.ts"), "export const staged = 1;\n", "utf8");
      execFileSync("git", ["add", "src/a/staged-new.ts"], { cwd: repo });
      symlinkSync(outsideSecret, path.join(repo, "src", "a", "bad-link.ts"));
      writeFileSync(path.join(repo, "src", "b", "mod.ts"), "export const b = 99;\n", "utf8");

      const restored = await restoreScopedFiles({
        cwd: repo,
        baseRef: frontierCp.stashTreeSha,
        allowedScope: ["src/a/**"],
        preserveUntrackedFiles: frontierCp.untrackedFiles,
      });
      assert.equal(restored.ok, true, restored.error ?? undefined);
      assert.equal(existsSync(path.join(repo, "src", "a", "staged-new.ts")), false);
      assert.equal(existsSync(path.join(repo, "src", "a", "bad-link.ts")), false);
      assert.equal(readFileSync(outsideSecret, "utf8"), "keep-secret");
      assert.equal(readFileSync(path.join(repo, "src", "a", "mod.ts"), "utf8"), "export const a = 1;\n");
      assert.equal(readFileSync(path.join(repo, "src", "b", "mod.ts"), "utf8"), "export const b = 99;\n");

      // 4. P1-7 & P1-9: Provenance trailer verification + unwindWipCommitsToBase + foreign commit Fail-Closed
      const wip = await localCommitOnly({
        cwd: repo,
        message: "chore(spec-harness): wip foundation",
        runId: "run_prov_1",
      });
      assert.equal(wip.ok, true);
      const readyOk = await checkCommitReady({
        cwd: repo,
        squashToBaseSha: baseSha,
        expectedBranch: baseBranch,
        runId: "run_prov_1",
      });
      assert.equal(readyOk.ok, true);

      // Wrong expectedBranch -> Fail-Closed
      const wrongBranch = await checkCommitReady({
        cwd: repo,
        squashToBaseSha: baseSha,
        expectedBranch: "other-branch",
        runId: "run_prov_1",
      });
      assert.equal(wrongBranch.ok, false);
      assert.match(wrongBranch.error ?? "", /branch changed/i);

      // External user commit without Spec-Harness-Run trailer -> Fail-Closed!
      writeFileSync(path.join(repo, "user-manual.txt"), "manual user commit\n", "utf8");
      execFileSync("git", ["add", "user-manual.txt"], { cwd: repo });
      execFileSync("git", ["commit", "-m", "manual user edit"], { cwd: repo });
      const foreignBlocked = await localCommitOnly({
        cwd: repo,
        message: "feat: archive",
        squashToBaseSha: baseSha,
        expectedBranch: baseBranch,
        runId: "run_prov_1",
      });
      assert.equal(foreignBlocked.ok, false);
      assert.match(foreignBlocked.error ?? "", /not created by Spec Harness run/i);

      // Reset back to harness-only WIP commit and test P1-7 unwindWipCommitsToBase (autoCommitOnArchive=false)
      execFileSync("git", ["reset", "--hard", "HEAD~1"], { cwd: repo });
      const unwound = await unwindWipCommitsToBase({
        cwd: repo,
        baseSha,
        expectedBranch: baseBranch,
        runId: "run_prov_1",
      });
      assert.equal(unwound.ok, true);
      assert.equal(unwound.unwound, true);
      assert.equal(
        execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim(),
        baseSha,
      );
      assert.equal(readFileSync(path.join(repo, "src", "b", "mod.ts"), "utf8"), "export const b = 99;\n");

      // 4b. P2-R2-3: Legacy pre-trailer Harness WIP & merge commits pass provenance check,
      // while a commit stamped by a DIFFERENT runId is strictly rejected!
      execFileSync("git", ["add", "-A"], { cwd: repo });
      execFileSync(
        "git",
        [
          "commit",
          "-m",
          "chore(spec-harness): wip foundation checkpoint before parallel worktrees [run:run_legacy_ok]",
        ],
        { cwd: repo },
      );
      writeFileSync(path.join(repo, "src", "a", "merged.ts"), "export const m = 1;\n", "utf8");
      execFileSync("git", ["add", "src/a/merged.ts"], { cwd: repo });
      execFileSync("git", ["commit", "-m", "feat(spec-harness): merge slice w2a"], { cwd: repo });
      const legacyReady = await checkCommitReady({
        cwd: repo,
        squashToBaseSha: baseSha,
        expectedBranch: baseBranch,
        runId: "run_legacy_ok",
      });
      assert.equal(legacyReady.ok, true, legacyReady.error ?? undefined);
      // Different runId must REJECT the legacy WIP commit bearing [run:run_legacy_ok]
      const wrongRunLegacy = await checkCommitReady({
        cwd: repo,
        squashToBaseSha: baseSha,
        expectedBranch: baseBranch,
        runId: "run_other_999",
      });
      assert.equal(wrongRunLegacy.ok, false);
      // Commit explicitly stamped with another run's trailer must ALWAYS be rejected
      writeFileSync(path.join(repo, "src", "a", "other-run.ts"), "export const x = 1;\n", "utf8");
      execFileSync("git", ["add", "src/a/other-run.ts"], { cwd: repo });
      execFileSync(
        "git",
        ["commit", "-m", "feat(spec-harness): merge slice w2b\n\nSpec-Harness-Run: run_other_999"],
        { cwd: repo },
      );
      const otherTrailerBlocked = await checkCommitReady({
        cwd: repo,
        squashToBaseSha: baseSha,
        expectedBranch: baseBranch,
        runId: "run_legacy_ok",
      });
      assert.equal(otherTrailerBlocked.ok, false);

      // 4c. P2-R3-1: Prefix-collision trailer (`run_abc` vs `Spec-Harness-Run: run_abcdef`) and
      // anchorless legacy commit MUST both be strictly rejected!
      execFileSync("git", ["reset", "--hard", baseSha], { cwd: repo });
      writeFileSync(path.join(repo, "src", "a", "pref.ts"), "export const p = 1;\n", "utf8");
      execFileSync("git", ["add", "src/a/pref.ts"], { cwd: repo });
      execFileSync(
        "git",
        ["commit", "-m", "chore(spec-harness): slice w1 snapshot\n\nSpec-Harness-Run: run_abcdef"],
        { cwd: repo },
      );
      const prefixCollision = await checkCommitReady({
        cwd: repo,
        squashToBaseSha: baseSha,
        expectedBranch: baseBranch,
        runId: "run_abc",
      });
      assert.equal(prefixCollision.ok, false);
      // Anchorless legacy untagged commit (no [run:<id>] or Spec-Harness-Run trailer anywhere in range) -> rejected!
      execFileSync("git", ["reset", "--hard", baseSha], { cwd: repo });
      writeFileSync(path.join(repo, "src", "a", "unanchored.ts"), "export const u = 1;\n", "utf8");
      execFileSync("git", ["add", "src/a/unanchored.ts"], { cwd: repo });
      execFileSync("git", ["commit", "-m", "feat(spec-harness): merge slice w2a"], { cwd: repo });
      const anchorlessLegacy = await checkCommitReady({
        cwd: repo,
        squashToBaseSha: baseSha,
        expectedBranch: baseBranch,
        runId: "run_abc",
      });
      assert.equal(anchorlessLegacy.ok, false);
      assert.match(anchorlessLegacy.error ?? "", /no runId-bound provenance anchor/i);

      // 4d. P1-R3-4: Git renaming a test file (`git mv`) MUST NOT trigger false `test-file-deleted`,
      // while moving a file from outside allowedScope still fails `out-of-scope`, and true `git rm` still fails `test-file-deleted`!
      execFileSync("git", ["reset", "--hard", baseSha], { cwd: repo });
      mkdirSync(path.join(repo, "tests"), { recursive: true });
      writeFileSync(path.join(repo, "tests", "a.test.ts"), "export const t = 1;\n", "utf8");
      execFileSync("git", ["add", "tests/a.test.ts"], { cwd: repo });
      execFileSync("git", ["commit", "-m", "add test a"], { cwd: repo });
      const renameBaseSha = execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: repo,
        encoding: "utf8",
      }).trim();
      execFileSync("git", ["mv", "tests/a.test.ts", "tests/b.test.ts"], { cwd: repo });
      const renameDiff = await readWorkspaceDiff({ cwd: repo, baseSha: renameBaseSha });
      assert.deepEqual(renameDiff.deletedFiles, []);
      assert.ok(renameDiff.changedFiles.includes("tests/a.test.ts"));
      assert.ok(renameDiff.changedFiles.includes("tests/b.test.ts"));
      const renameGuard = evaluateAntiGoodhartDiff({
        unifiedDiff: renameDiff.unifiedDiff,
        changedFiles: renameDiff.changedFiles,
        deletedFiles: renameDiff.deletedFiles,
        allowedScope: ["tests/**"],
        config: DEFAULT_ANTI_GOODHART_CONFIG,
      });
      assert.equal(renameGuard.passed, true);
      // Moving a file from OUTSIDE allowedScope into tests/** MUST still fail out-of-scope!
      execFileSync("git", ["mv", "src/shared/core.ts", "tests/moved-core.ts"], { cwd: repo });
      const outScopeRename = await readWorkspaceDiff({ cwd: repo, baseSha: renameBaseSha });
      const outScopeRenameGuard = evaluateAntiGoodhartDiff({
        unifiedDiff: outScopeRename.unifiedDiff,
        changedFiles: outScopeRename.changedFiles,
        deletedFiles: outScopeRename.deletedFiles,
        allowedScope: ["tests/**"],
        config: { ...DEFAULT_ANTI_GOODHART_CONFIG, enforcementMode: "strict_block" },
      });
      assert.equal(outScopeRenameGuard.passed, false);
      assert.ok(
        outScopeRenameGuard.violations.some(
          (v) => v.ruleId === "out-of-scope" && v.file === "src/shared/core.ts",
        ),
      );
      // True deletion (`git rm`) MUST still trigger `test-file-deleted`!
      execFileSync("git", ["reset", "--hard", renameBaseSha], { cwd: repo });
      execFileSync("git", ["rm", "tests/a.test.ts"], { cwd: repo });
      const trueDelDiff = await readWorkspaceDiff({ cwd: repo, baseSha: renameBaseSha });
      assert.ok(trueDelDiff.deletedFiles.includes("tests/a.test.ts"));
      const trueDelGuard = evaluateAntiGoodhartDiff({
        unifiedDiff: trueDelDiff.unifiedDiff,
        changedFiles: trueDelDiff.changedFiles,
        deletedFiles: trueDelDiff.deletedFiles,
        allowedScope: ["tests/**"],
        config: { ...DEFAULT_ANTI_GOODHART_CONFIG, enforcementMode: "strict_block" },
      });
      assert.equal(trueDelGuard.passed, false);
      assert.ok(
        trueDelGuard.violations.some(
          (v) => v.ruleId === "test-file-deleted" && v.file === "tests/a.test.ts",
        ),
      );

      // 5. P1-8: Idempotent archive retry returns passed=true & alreadyArchived=true when already archived
      const extHost = mkdtempSync(path.join(os.tmpdir(), "sh-r1-spec-"));
      try {
        createOpenSpecChange({
          cwd: repo,
          hostDataDir: extHost,
          projectKey: "proj_r1_archive",
          storageMode: "external",
          changeId: "retry-archive-demo",
          title: "Retry Archive Demo",
          proposal: "# Retry Archive Demo\n",
          tasks: "- [x] 1. Done\n",
        });
        const firstArchive = await runOpenSpecArchive(
          { cwd: repo, hostDataDir: extHost, projectKey: "proj_r1_archive", storageMode: "external" },
          "retry-archive-demo",
        );
        assert.equal(firstArchive.passed, true);
        const retryArchive = await runOpenSpecArchive(
          { cwd: repo, hostDataDir: extHost, projectKey: "proj_r1_archive", storageMode: "external" },
          "retry-archive-demo",
          { allowAlreadyArchived: true },
        );
        assert.equal(retryArchive.passed, true);
        assert.equal(retryArchive.alreadyArchived, true);
      } finally {
        rmSync(extHost, { recursive: true, force: true });
      }
    } finally {
      rmSync(repo, { recursive: true, force: true });
      rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  it("readWorkspaceDiff computes untrackedFiles and exact addedLines/deletedLines even when unifiedDiff is truncated", async () => {
    const repo = mkdtempSync(path.join(os.tmpdir(), "sh-numstat-"));
    const runGitCmd = (args: string[]) =>
      execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
    try {
      runGitCmd(["init"]);
      runGitCmd(["config", "user.email", "test@example.com"]);
      runGitCmd(["config", "user.name", "Test"]);
      writeFileSync(path.join(repo, "base.ts"), "line1\nline2\nline3\nline4\n", "utf8");
      runGitCmd(["add", "."]);
      runGitCmd(["commit", "-m", "init"]);
      const baseSha = runGitCmd(["rev-parse", "HEAD"]);

      // Modify tracked file (+3/-2 lines), create a trailing-newline untracked file (2 lines),
      // an empty untracked file (0 lines), and a >128KB large text file (3000 lines).
      writeFileSync(path.join(repo, "base.ts"), "line1\nchangedA\nchangedB\naddedC\nline4\n", "utf8");
      writeFileSync(path.join(repo, "new-module.ts"), "export const a = 1;\nexport const b = 2;\n", "utf8");
      writeFileSync(path.join(repo, "empty.ts"), "", "utf8");
      writeFileSync(
        path.join(repo, "large.ts"),
        `${Array.from({ length: 3000 }, (_, i) => `export const line_${i} = "${"x".repeat(45)}";`).join("\n")}\n`,
        "utf8",
      );

      // P2-9: Even with tight maxBytes=1024, trailing newline does not +1, empty is 0, and >128KB text is counted!
      const diff = await readWorkspaceDiff({ cwd: repo, baseSha, maxBytes: 1_024 });
      assert.deepEqual(diff.untrackedFiles, ["empty.ts", "large.ts", "new-module.ts"]);
      assert.ok(diff.changedFiles.includes("base.ts"));
      assert.equal(diff.addedLines, 3 + 2 + 0 + 3000);
      assert.equal(diff.deletedLines, 2);
      assert.equal(diff.baseRefInvalid, false);
      assert.equal(diff.lineMetricsIncomplete, false);

      // P2-3: Deleting a previously-untracked file synthesizes a deletion hunk visible in inline delta diffs
      const snap = await createCheckpoint(repo);
      rmSync(path.join(repo, "new-module.ts"));
      const deltaAfterDel = await readWorkspaceDiff({
        cwd: repo,
        baseSha: snap.stashTreeSha ?? snap.headSha,
        ignoreUntrackedHashes: snap.untrackedHashes,
      });
      assert.ok(deltaAfterDel.deletedFiles.includes("new-module.ts"));
      assert.match(deltaAfterDel.unifiedDiff, /deleted file mode 100644[\s\S]*new-module\.ts/);

      // P2-5: Invalid/pruned baseSha returns Fail-Closed baseRefInvalid=true & truncated=true
      const badRefDiff = await readWorkspaceDiff({
        cwd: repo,
        baseSha: "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
      });
      assert.equal(badRefDiff.baseRefInvalid, true);
      assert.equal(badRefDiff.truncated, true);

      // P2-8: matchesAnyGlob handles directory shorthand & zero-depth **/ accurately
      assert.equal(matchesAnyGlob("src/auth/login.ts", ["src/auth"]), true);
      assert.equal(matchesAnyGlob("src/foo.ts", ["src/**/*.ts"]), true);
      assert.equal(matchesAnyGlob("foo.ts", ["**/*.ts"]), true);
      assert.equal(matchesAnyGlob("src/barfoo.ts", ["src/**/foo.ts"]), false);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("gate-runner refuses zero-check runs (unconfigured) and keeps optional gate failures as non-blocking warnings", async () => {
    const repo = initTempGitRepo();
    const tmpHost = mkdtempSync(path.join(os.tmpdir(), "sh-empty-holdout-"));
    try {
      const emptyGates = await executeHostGates({
        runId: "run_empty_gate",
        cwd: repo,
        kind: "fast",
        commands: [
          {
            id: "disabled_1",
            name: "Disabled",
            command: "true",
            timeoutSec: 15,
            required: true,
            enabled: false,
          },
        ],
      });
      assert.equal(emptyGates.passed, false);
      assert.equal(emptyGates.executedCount, 0);
      assert.equal(emptyGates.unconfigured, true);
      assert.equal(emptyGates.results.length, 0);

      const emptyHoldouts = await executeHostHoldouts({
        hostDataDir: tmpHost,
        runId: "run_empty_holdout",
        projectKey: "gitdir_empty_holdout",
        cwd: repo,
      });
      assert.equal(emptyHoldouts.passed, false);
      assert.equal(emptyHoldouts.executedCount, 0);
      assert.equal(emptyHoldouts.unconfigured, true);

      const optionalFail = await executeHostGates({
        runId: "run_opt_warn",
        cwd: repo,
        kind: "fast",
        commands: [
          {
            id: "req_ok",
            name: "Required check",
            command: "test -f app.txt",
            timeoutSec: 15,
            required: true,
            enabled: true,
          },
          {
            id: "opt_fail",
            name: "Optional lint",
            command: "echo optional_fail_detail >&2 && exit 2",
            timeoutSec: 15,
            required: false,
            enabled: true,
          },
        ],
      });
      assert.equal(optionalFail.passed, true);
      assert.equal(optionalFail.executedCount, 2);
      const optRes = optionalFail.results.find((r) => r.id === "opt_fail");
      assert.equal(optRes?.passed, false);
      assert.equal(optRes?.required, false);
      assert.match(optRes?.outputTail ?? "", /optional_fail_detail/);
    } finally {
      rmSync(repo, { recursive: true, force: true });
      rmSync(tmpHost, { recursive: true, force: true });
    }
  });

  it("handles NUL-delimited special filenames and blocks same-SHA branch switches via expectedBranch", async () => {
    const repo = initTempGitRepo();
    try {
      // Special filenames: spaces, quotes, and non-ASCII characters
      mkdirSync(path.join(repo, "src"), { recursive: true });
      const specialName = 'src/订单通知改造 "draft".ts';
      writeFileSync(path.join(repo, specialName), "export const n = 1;\n", "utf8");
      const fp = await captureTreeFingerprint(repo);
      assert.equal(fp.dirtyCount, 1);
      assert.deepEqual(fp.dirtyFiles, [specialName]);

      const wsMatch = await inspectGitWorkspace(repo, {
        expectedBranch: "main",
        includeDirtyFiles: true,
      });
      assert.equal(wsMatch.branchMatches, true);
      assert.deepEqual(wsMatch.dirtyFiles, [specialName]);

      // Same SHA branch switch: create `other` at same HEAD SHA without changing files
      execFileSync("git", ["checkout", "-b", "other"], { cwd: repo });
      const wsMismatch = await inspectGitWorkspace(repo, { expectedBranch: "main" });
      assert.equal(wsMismatch.branchMatches, false);

      const readyCheck = await checkCommitReady({ cwd: repo, expectedBranch: "main" });
      assert.equal(readyCheck.ok, false);
      assert.match(readyCheck.error ?? "", /branch changed/i);

      const refusedCommit = await localCommitOnly({
        cwd: repo,
        message: "feat: should refuse wrong branch",
        expectedBranch: "main",
      });
      assert.equal(refusedCommit.ok, false);
      assert.match(refusedCommit.error ?? "", /branch changed/i);

      // Switch back to main -> special filename commits cleanly with -z staging check
      execFileSync("git", ["checkout", "main"], { cwd: repo });
      const committed = await localCommitOnly({
        cwd: repo,
        message: "feat: commit special filename on expected branch",
        expectedBranch: "main",
      });
      assert.equal(committed.ok, true);
      assert.equal(committed.nothingToCommit, false);
      assert.ok(committed.commitSha);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});
