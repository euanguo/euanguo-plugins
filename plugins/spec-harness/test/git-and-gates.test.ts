import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { evaluateAntiGoodhartDiff } from "../host/anti-goodhart.ts";
import {
  deleteHostHoldout,
  detectProjectGates,
  executeHostGates,
  executeHostHoldouts,
  listHostHoldouts,
  saveHostHoldout,
} from "../host/gate-runner.ts";
import {
  captureTreeFingerprint,
  createCheckpoint,
  localCommitOnly,
  readWorkspaceDiff,
  rollbackCheckpoint,
} from "../host/git-ops.ts";
import { listOpenSpecChangesLocal } from "../host/openspec-bridge.ts";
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
      // Untracked newly created test file MUST be synthesized into unifiedDiff so Anti-Goodhart catches it!
      const guard = evaluateAntiGoodhartDiff({
        unifiedDiff: diff.unifiedDiff,
        changedFiles: diff.changedFiles,
        deletedFiles: diff.deletedFiles,
        config: DEFAULT_ANTI_GOODHART_CONFIG,
      });
      assert.equal(guard.passed, false);
      assert.ok(guard.violations.some((v) => v.ruleId === "test-skip-added"));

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
});
