import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { localCommitOnly } from "../host/git/commit-checkpoint.ts";
import { captureWorkspaceFingerprint } from "../host/git/fingerprint.ts";
import { readDiff } from "../host/git/read-diff.ts";
import { evaluateAntiGoodhart } from "../host/gates/anti-goodhart.ts";
import {
  executeProjectGates,
  executeReadOnlyProbes,
  toCheckLedgerEntry,
} from "../host/gates/gate-runner.ts";
import {
  disposeAllJobs,
  hostJobCancel,
  hostJobPoll,
  hostJobStart,
} from "../host/gates/host-job-manager.ts";
import { sha256Hex } from "../host/support/hash.ts";
import {
  cleanupWorktree,
  createWorktree,
  listPluginWorktrees,
} from "../host/worktree/lifecycle.ts";
import {
  mergeWorktree,
  prepareAndReverseMerge,
} from "../host/worktree/seed-and-merge.ts";

/**
 * Real-git integration proof: worktrees, merges, gates, probes, jobs, guard.
 *
 * The flow mirrors what the kernel will do: seed a slice from a dirty checkout,
 * land it, run the gate command set the host would run, and let the guard read
 * the same diff a reviewer would read.
 */

const roots: string[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" });
}

function gitSucceeds(cwd: string, ...args: string[]): boolean {
  try {
    execFileSync("git", args, { cwd, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function makeRepo(): string {
  const repo = tempDir("wh-host-integration-");
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "harness@example.invalid");
  git(repo, "config", "user.name", "Harness Test");
  mkdirSync(path.join(repo, "src"), { recursive: true });
  writeFileSync(path.join(repo, "tracked.txt"), "base\n");
  writeFileSync(path.join(repo, "src/app.ts"), "export const value = 1;\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "init");
  return repo;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor<T>(
  probe: () => Promise<T> | T,
  accept: (value: T) => boolean,
  timeoutMs = 8_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (accept(value)) return value;
    if (Date.now() > deadline) {
      throw new Error("waitFor timed out");
    }
    await sleep(50);
  }
}

after(async () => {
  await disposeAllJobs();
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

describe("worktree lifecycle", () => {
  it("seeds uncommitted tracked and untracked work without mutating the main checkout", async () => {
    const repo = makeRepo();
    const hostDataDir = tempDir("wh-worktree-data-");
    writeFileSync(path.join(repo, "tracked.txt"), "dirty-state\n");
    writeFileSync(path.join(repo, "new-file.txt"), "untracked-state\n");

    const created = await createWorktree(
      {
        repoPath: repo,
        runId: "run_worktree_seed",
        nodeExecId: "exec_worktree_seed",
        itemKey: "item-a",
        branch: "wh/run_worktree_seed/item-a",
        baseRef: "HEAD",
        seedMode: "working_tree_snapshot",
      },
      { hostDataDir },
    );

    assert.equal(created.branch, "wh/run_worktree_seed/item-a");
    assert.equal(
      readFileSync(path.join(created.worktreePath, "tracked.txt"), "utf8"),
      "dirty-state\n",
    );
    assert.equal(
      readFileSync(path.join(created.worktreePath, "new-file.txt"), "utf8"),
      "untracked-state\n",
    );
    // The main checkout keeps its dirty state; seeding is copy-only.
    assert.equal(
      readFileSync(path.join(repo, "tracked.txt"), "utf8"),
      "dirty-state\n",
    );
    assert.equal(existsSync(path.join(repo, "new-file.txt")), true);

    const listed = await listPluginWorktrees({ repoPath: repo }, { hostDataDir });
    assert.equal(listed.worktrees.length, 1);
    assert.equal(listed.worktrees[0]?.runId, "run_worktree_seed");
    assert.equal(listed.worktrees[0]?.itemKey, "item-a");

    const cleaned = await cleanupWorktree(
      { repoPath: repo, worktreePath: created.worktreePath, deleteBranch: true },
      { hostDataDir },
    );
    assert.equal(cleaned.cleaned, true);
    assert.equal(cleaned.branchDeleted, true);
    assert.equal(existsSync(created.worktreePath), false);
    assert.deepEqual(
      git(repo, "branch", "--list", "wh/run_worktree_seed/item-a").trim(),
      "",
    );
  });

  it("refuses to clean a worktree outside the harness root", async () => {
    const repo = makeRepo();
    const hostDataDir = tempDir("wh-worktree-data-");
    const outside = tempDir("wh-outside-worktree-");

    await assert.rejects(
      cleanupWorktree(
        { repoPath: repo, worktreePath: outside, deleteBranch: false },
        { hostDataDir },
      ),
      /WORKTREE_OUTSIDE_ROOT/u,
    );
  });
});

describe("slice merge integration", () => {
  it("reverse-merges a stale slice and lands it with --no-ff", async () => {
    const repo = makeRepo();
    const hostDataDir = tempDir("wh-merge-data-");
    const created = await createWorktree(
      {
        repoPath: repo,
        runId: "run_merge_clean",
        nodeExecId: "exec_merge_clean",
        itemKey: "winner",
        branch: "wh/run_merge_clean/winner",
        baseRef: "HEAD",
        seedMode: "head",
      },
      { hostDataDir },
    );

    writeFileSync(
      path.join(created.worktreePath, "src", "app.ts"),
      "export const value = 10;\n",
    );
    writeFileSync(path.join(created.worktreePath, "slice.txt"), "slice\n");
    await localCommitOnly({
      repoPath: created.worktreePath,
      runId: "run_merge_clean",
      message: "feat: slice change",
    });

    writeFileSync(path.join(repo, "integration.txt"), "integration\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", "integration change");

    const prepared = await prepareAndReverseMerge({
      repoPath: repo,
      worktreePath: created.worktreePath,
      targetBranch: "main",
    });
    assert.equal(prepared.ok, true);
    assert.deepEqual(prepared.conflicts, []);

    const merged = await mergeWorktree({
      repoPath: repo,
      worktreePath: created.worktreePath,
      selectionKey: "winner",
      strategy: "reverse_merge_self_heal",
      message: "feat: merge winning slice",
    });
    assert.equal(merged.merged, true);
    assert.deepEqual(merged.conflicts, []);
    assert.equal(
      readFileSync(path.join(repo, "src", "app.ts"), "utf8"),
      "export const value = 10;\n",
    );
    assert.equal(existsSync(path.join(repo, "slice.txt")), true);
    assert.match(
      git(repo, "log", "-1", "--pretty=%s"),
      /merge winning slice/u,
    );
  });

  it("reports structured conflicts and leaves no mid-merge state", async () => {
    const repo = makeRepo();
    const hostDataDir = tempDir("wh-merge-data-");
    const created = await createWorktree(
      {
        repoPath: repo,
        runId: "run_merge_conflict",
        nodeExecId: "exec_merge_conflict",
        itemKey: "collide",
        branch: "wh/run_merge_conflict/collide",
        baseRef: "HEAD",
        seedMode: "head",
      },
      { hostDataDir },
    );

    writeFileSync(
      path.join(created.worktreePath, "src", "app.ts"),
      "export const value = 20;\n",
    );
    await localCommitOnly({
      repoPath: created.worktreePath,
      runId: "run_merge_conflict",
      message: "feat: colliding slice edit",
    });
    writeFileSync(
      path.join(repo, "src", "app.ts"),
      "export const value = 30;\n",
    );
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", "integration colliding edit");

    const prepared = await prepareAndReverseMerge({
      repoPath: repo,
      worktreePath: created.worktreePath,
      targetBranch: "main",
    });
    assert.equal(prepared.ok, false);
    assert.deepEqual(prepared.conflicts, ["src/app.ts"]);
    assert.equal(
      gitSucceeds(created.worktreePath, "rev-parse", "--verify", "MERGE_HEAD"),
      false,
    );

    const merged = await mergeWorktree({
      repoPath: repo,
      worktreePath: created.worktreePath,
      selectionKey: "collide",
      strategy: "reverse_merge_self_heal",
      message: "feat: merge colliding slice",
    });
    assert.equal(merged.merged, false);
    assert.deepEqual(merged.conflicts, ["src/app.ts"]);
    assert.equal(
      git(repo, "status", "--porcelain=v1", "--untracked-files=no").trim(),
      "",
    );
    assert.equal(
      readFileSync(path.join(repo, "src", "app.ts"), "utf8"),
      "export const value = 30;\n",
    );
  });
});

describe("diff evidence", () => {
  it("reads stat, indexed, and inline diffs against a base sha", async () => {
    const repo = makeRepo();
    const base = git(repo, "rev-parse", "HEAD").trim();
    writeFileSync(path.join(repo, "src", "app.ts"), "export const value = 5;\n");
    git(repo, "add", "src/app.ts");
    writeFileSync(path.join(repo, "untracked.txt"), "new\n");

    const statDiff = await readDiff({
      repoPath: repo,
      base: { kind: "commit", sha: base },
      mode: "stat",
    });
    assert.match(statDiff.stat, /src\/app\.ts/u);
    assert.equal(statDiff.patch, "");
    assert.deepEqual(statDiff.filesChanged, ["src/app.ts", "untracked.txt"]);

    const indexed = await readDiff({ repoPath: repo, base: "head", mode: "indexed" });
    assert.match(indexed.patch, /export const value = 5/u);

    const inline = await readDiff({
      repoPath: repo,
      base: { kind: "commit", sha: base },
      mode: "inline",
      scopes: ["src/**"],
    });
    assert.match(inline.patch, /export const value = 5/u);
    assert.deepEqual(inline.filesChanged, ["src/app.ts"]);
  });
});

describe("gate execution and probes", () => {
  it("treats an empty command set as unconfigured, never as a pass", async () => {
    const repo = makeRepo();
    const outcome = await executeProjectGates({
      repoPath: repo,
      runId: "run_gates_empty",
      nodeExecId: "exec_gates_empty",
      tier: "fast",
      commands: [],
      timeoutSec: 10,
    });

    assert.equal(outcome.unconfigured, true);
    assert.equal(outcome.executedCount, 0);
    assert.equal(outcome.passed, false);
    assert.deepEqual(outcome.results, []);

    const fingerprint = await captureWorkspaceFingerprint({
      repoPath: repo,
      workspaceMode: "worktree",
    });
    assert.throws(
      () =>
        toCheckLedgerEntry(
          outcome,
          { repoPath: repo, tier: "fast", commands: [] },
          fingerprint,
        ),
      /UNCONFIGURED_GATE/u,
    );
  });

  it("executes real commands and hashes the command set deterministically", async () => {
    const repo = makeRepo();
    const commands = ["printf 'gate-ok\\n'", "true"];

    const passing = await executeProjectGates({
      repoPath: repo,
      runId: "run_gates_pass",
      nodeExecId: "exec_gates_pass",
      tier: "fast",
      commands,
      timeoutSec: 20,
    });
    assert.equal(passing.unconfigured, false);
    assert.equal(passing.passed, true);
    assert.equal(passing.executedCount, 2);
    assert.equal(passing.exitCode, 0);
    assert.match(passing.outputTail, /gate-ok/u);
    assert.match(passing.outputTail, /\$ true/u);

    const repeated = await executeProjectGates({
      repoPath: repo,
      runId: "run_gates_pass",
      nodeExecId: "exec_gates_pass_2",
      tier: "fast",
      commands,
      timeoutSec: 20,
    });
    assert.equal(repeated.commandSetHash, passing.commandSetHash);
    assert.notEqual(
      repeated.commandSetHash,
      (
        await executeProjectGates({
          repoPath: repo,
          runId: "run_gates_pass",
          nodeExecId: "exec_gates_pass_3",
          tier: "fast",
          commands: ["true", "true"],
          timeoutSec: 20,
        })
      ).commandSetHash,
    );

    const failing = await executeProjectGates({
      repoPath: repo,
      runId: "run_gates_fail",
      nodeExecId: "exec_gates_fail",
      tier: "fast",
      commands: ["true", "exit 7"],
      timeoutSec: 20,
    });
    assert.equal(failing.passed, false);
    assert.equal(failing.executedCount, 2);
    assert.equal(failing.exitCode, 7);

    const fingerprint = await captureWorkspaceFingerprint({
      repoPath: repo,
      workspaceMode: "worktree",
    });
    const ledger = toCheckLedgerEntry(
      passing,
      { repoPath: repo, tier: "fast", commands },
      fingerprint,
    );
    assert.match(ledger.checkKey, /^[a-z0-9][a-z0-9._-]{0,127}$/u);
    assert.equal(ledger.commandSetHash, passing.commandSetHash);
    assert.equal(ledger.exitCode, 0);
    assert.equal(ledger.timedOut, false);
  });

  it("runs probes only inside a managed worktree and bounds their output", async () => {
    const repo = makeRepo();
    const hostDataDir = tempDir("wh-probe-data-");
    const created = await createWorktree(
      {
        repoPath: repo,
        runId: "run_probe",
        nodeExecId: "exec_probe",
        itemKey: "repro",
        branch: "wh/run_probe/repro",
        baseRef: "HEAD",
        seedMode: "head",
      },
      { hostDataDir },
    );

    const inside = await executeReadOnlyProbes({
      repoPath: repo,
      worktreePath: created.worktreePath,
      hostDataDir,
      probes: [{ probeKey: "workdir", command: "pwd" }],
    });
    assert.equal(inside.probes.length, 1);
    assert.equal(inside.probes[0]?.exitCode, 0);
    assert.match(inside.probes[0]?.outputTail ?? "", /repro/u);

    const timed = await executeReadOnlyProbes({
      repoPath: repo,
      worktreePath: created.worktreePath,
      hostDataDir,
      probes: [{ probeKey: "slow", command: "sleep 5", timeoutSec: 1 }],
    });
    assert.equal(timed.probes[0]?.timedOut, true);
    assert.equal(timed.probes[0]?.exitCode, 124);

    await assert.rejects(
      executeReadOnlyProbes({
        repoPath: repo,
        worktreePath: path.join(hostDataDir, "not-managed"),
        hostDataDir,
        probes: [{ probeKey: "escape", command: "pwd" }],
      }),
      /WORKTREE_OUTSIDE_ROOT/u,
    );
  });
});

describe("host jobs", () => {
  it("runs a job to completion and reports its output tail", async () => {
    const repo = makeRepo();
    const started = hostJobStart({
      repoPath: repo,
      runId: "run_job_done",
      nodeExecId: "exec_job_done",
      kind: "custom",
      payload: { command: "printf 'job-finished\\n'" },
    });
    const done = await waitFor(
      () => hostJobPoll({ jobId: started.jobId }),
      (snapshot) => snapshot.status !== "running",
    );

    assert.equal(done.status, "succeeded");
    assert.equal(done.exitCode, 0);
    assert.equal(done.progressPct, 100);
    assert.match(done.outputTail, /job-finished/u);
    assert.equal(done.finishedAt === undefined, false);
  });

  it("cancels a long-running child and kills its process group", async () => {
    const repo = makeRepo();
    const started = hostJobStart({
      repoPath: repo,
      runId: "run_job_cancel",
      nodeExecId: "exec_job_cancel",
      kind: "custom",
      payload: { command: "echo $$; sleep 30" },
    });
    const running = await waitFor(
      () => hostJobPoll({ jobId: started.jobId }),
      (snapshot) => /^\d+$/mu.test(snapshot.outputTail.trim()),
    );
    const pid = Number.parseInt(running.outputTail.trim().split(/\s+/u)[0] ?? "", 10);
    assert.ok(Number.isInteger(pid) && pid > 0);

    assert.equal(hostJobCancel({ jobId: started.jobId }).cancelled, true);
    assert.equal(hostJobCancel({ jobId: started.jobId }).cancelled, false);

    const cancelled = await waitFor(
      () => hostJobPoll({ jobId: started.jobId }),
      (snapshot) => snapshot.status === "cancelled",
    );
    assert.equal(cancelled.status, "cancelled");

    const dead = await waitFor(
      () => {
        try {
          process.kill(pid, 0);
          return false;
        } catch {
          return true;
        }
      },
      (value) => value,
      6_000,
    );
    assert.equal(dead, true);
    assert.throws(() => hostJobPoll({ jobId: "job_missing" }), /UNKNOWN_JOB/u);
  });

  it("streams full output > 200 KB to disk logPath and preserves early failure lines", async () => {
    const repo = makeRepo();
    const hostDataDir = tempDir("wh-job-logs-");
    writeFileSync(
      path.join(repo, "emit-big.mjs"),
      "process.stdout.write('FAIL src/early.test.ts\\nerror: Expected 1 to equal 2\\n' + 'x'.repeat(260000) + '\\ndone summary\\n');\nprocess.exitCode = 1;\n",
    );
    const started = hostJobStart(
      {
        repoPath: repo,
        runId: "run_job_biglog",
        nodeExecId: "exec_job_biglog",
        kind: "project_gates",
        payload: { commands: ["node emit-big.mjs"], timeoutSec: 30 },
      },
      { hostDataDir },
    );
    const done = await waitFor(
      () => hostJobPoll({ jobId: started.jobId }),
      (snapshot) => snapshot.status !== "running",
    );
    assert.equal(done.status, "failed");
    assert.equal(done.exitCode, 1);
    assert.ok(done.logPath && existsSync(done.logPath));
    assert.ok(!done.outputTail.includes("FAIL src/early.test.ts"), "outputTail should be tail-truncated");
    const fullLog = readFileSync(done.logPath, "utf8");
    assert.ok(fullLog.includes("FAIL src/early.test.ts"));
    assert.ok(fullLog.includes("error: Expected 1 to equal 2"));
    assert.ok(fullLog.includes("done summary"));
  });
});

describe("anti-goodhart guard", () => {
  it("flags test weakening, protected paths, out-of-scope edits, and frozen sibling drift", async () => {
    const repo = makeRepo();
    mkdirSync(path.join(repo, "test"), { recursive: true });
    writeFileSync(
      path.join(repo, "test", "app.test.ts"),
      "import { it } from 'node:test';\nit.skip('regression', () => {});\n",
    );
    writeFileSync(
      path.join(repo, "src", "app.ts"),
      "export const value = 2;\n",
    );

    const report = await evaluateAntiGoodhart({
      repoPath: repo,
      base: "head",
      scopeGlobs: ["src/**", "test/**"],
      justifications: [],
    });
    assert.equal(report.ok, false);
    const ruleIds = new Set(report.violations.map((violation) => violation.ruleId));
    assert.equal(ruleIds.has("test_skipped"), true);

    const protectedReport = await evaluateAntiGoodhart({
      repoPath: repo,
      base: "head",
      scopeGlobs: ["src/**", "test/**"],
      justifications: [],
      protectedGlobs: ["src/app.ts"],
    });
    assert.equal(
      protectedReport.violations.some(
        (violation) =>
          violation.ruleId === "protected_path" &&
          violation.path === "src/app.ts" &&
          violation.severity === "P0",
      ),
      true,
    );

    const outOfScope = await evaluateAntiGoodhart({
      repoPath: repo,
      base: "head",
      scopeGlobs: ["src/**"],
      justifications: [],
    });
    assert.equal(
      outOfScope.violations.some(
        (violation) =>
          violation.ruleId === "out_of_scope" &&
          violation.path === "test/app.test.ts",
      ),
      true,
    );

    const justified = await evaluateAntiGoodhart({
      repoPath: repo,
      base: "head",
      scopeGlobs: ["src/**"],
      justifications: [
        "test/app.test.ts: adding a regression test for the slice",
      ],
    });
    assert.equal(
      justified.violations.some(
        (violation) => violation.ruleId === "out_of_scope",
      ),
      false,
    );

    writeFileSync(
      path.join(repo, "src", "app.ts"),
      "export const value = 99;\n",
    );
    const frozen = await evaluateAntiGoodhart({
      repoPath: repo,
      base: "head",
      scopeGlobs: ["src/**", "test/**"],
      justifications: [],
      frozenSiblingScopes: [
        {
          scope: ["src/**"],
          postSubmitFileHashes: {
            "src/app.ts": sha256Hex("export const value = 2;\n"),
          },
        },
      ],
    });
    assert.equal(
      frozen.violations.some(
        (violation) =>
          violation.ruleId === "frozen_sibling_modified" &&
          violation.severity === "P0",
      ),
      true,
    );
  });
});
