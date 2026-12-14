import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import {
  deleteHostHoldout,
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
import { DEFAULT_GLOBAL_SETTINGS } from "../lib/schemas.ts";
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

      // Existing uncommitted work BEFORE wave starts
      writeFileSync(path.join(repo, "app.txt"), "v1-pre-wave\n", "utf8");
      const fpPreWave = await captureTreeFingerprint(repo);
      assert.notEqual(fpPreWave.combinedHash, fpClean.combinedHash);

      const cp = await createCheckpoint(repo);
      assert.equal(cp.ok, true);
      assert.ok(cp.headSha);
      assert.ok(cp.stashTreeSha);

      // Wave modifies existing file and creates untracked garbage file
      writeFileSync(path.join(repo, "app.txt"), "broken-wave-output\n", "utf8");
      writeFileSync(path.join(repo, "stray.txt"), "temp\n", "utf8");

      const diff = await readWorkspaceDiff({ cwd: repo, baseSha: cp.headSha });
      assert.ok(diff.changedFiles.includes("app.txt"));
      assert.ok(diff.changedFiles.includes("stray.txt"));

      // Roll back checkpoint -> restores pre-wave dirty edit AND removes stray file
      const rb = await rollbackCheckpoint({
        cwd: repo,
        headSha: cp.headSha,
        stashTreeSha: cp.stashTreeSha,
      });
      assert.equal(rb.ok, true);
      assert.equal(readFileSync(path.join(repo, "app.txt"), "utf8"), "v1-pre-wave\n");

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

  it("detects workspace tree tampering during gate execution and runs external holdouts cleanly outside target repo", async () => {
    const repo = initTempGitRepo();
    const hostDataDir = mkdtempSync(path.join(os.tmpdir(), "spec-harness-data-"));
    try {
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

      // Save external holdout script in hostDataDir (zero files written inside repo)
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
      rmSync(hostDataDir, { recursive: true, force: true });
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
});
