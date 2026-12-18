import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import {
  createCheckpoint,
  localCommitOnly,
  rollbackCheckpoint,
} from "../host/git/commit-checkpoint.ts";
import {
  captureScopedFileHashes,
  captureWorkspaceFingerprint,
  restoreScopedFiles,
} from "../host/git/fingerprint.ts";
import { runGit, snapshotGitMeta } from "../host/git/run-git.ts";
import { readRepoPresets, writeRepoPreset } from "../host/presets/repo-presets.ts";
import { sha256Hex } from "../host/support/hash.ts";

/**
 * Real-git security proof for the host physical layer.
 *
 * Every case builds a throwaway repository under the OS temp directory. The
 * hostile pieces (hooks, fsmonitor, ignored files, traversal ids, symlinks) are
 * installed exactly as an attacker or a careless agent would install them, and
 * the assertions are about files that must never appear and digests that must
 * change.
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

function makeRepo(): string {
  const repo = tempDir("wh-host-security-");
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

function makeExecutableScript(directory: string, name: string, body: string): string {
  const script = path.join(directory, name);
  writeFileSync(script, body);
  chmodSync(script, 0o755);
  return script;
}

after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

describe("K-02 · repository hooks and fsmonitor cannot execute", () => {
  it("localCommitOnly bypasses an executable pre-commit hook", async () => {
    const repo = makeRepo();
    const marker = path.join(tempDir("wh-hook-marker-"), "hook-fired");
    mkdirSync(path.join(repo, ".git", "hooks"), { recursive: true });
    const hook = path.join(repo, ".git", "hooks", "pre-commit");
    writeFileSync(
      hook,
      `#!/bin/sh\ntouch '${marker}'\necho "hook ran" >&2\nexit 1\n`,
    );
    chmodSync(hook, 0o755);

    writeFileSync(path.join(repo, "tracked.txt"), "changed by the harness\n");
    const commit = await localCommitOnly({
      repoPath: repo,
      runId: "run_host_hooks",
      message: "test: prove hooks are bypassed",
      allowPaths: [],
    });

    assert.match(commit.sha, /^[0-9a-f]{7,64}$/u);
    assert.equal(existsSync(marker), false);
    assert.equal(git(repo, "rev-parse", "HEAD").trim(), commit.sha);
  });

  it("hardened git ignores a malicious core.fsmonitor and metadata snapshots notice config edits", async () => {
    const repo = makeRepo();
    const marker = path.join(tempDir("wh-fsmonitor-marker-"), "fsmonitor-fired");
    const script = makeExecutableScript(
      tempDir("wh-fsmonitor-script-"),
      "fsmonitor.sh",
      `#!/bin/sh\ntouch '${marker}'\nprintf '\\n'\n`,
    );
    git(repo, "config", "core.fsmonitor", script);

    const before = await snapshotGitMeta(repo);
    writeFileSync(path.join(repo, "tracked.txt"), "dirty\n");
    const status = await runGit({
      cwd: repo,
      args: ["status", "--porcelain=v1"],
    });
    assert.equal(status.ok, true, status.stderr);
    assert.equal(existsSync(marker), false);

    git(repo, "config", "harness.tamper", "detected");
    const after = await snapshotGitMeta(repo);
    assert.notEqual(after.configDigest, before.configDigest);
    assert.notEqual(after.digest, before.digest);
    assert.equal(after.commonDir, before.commonDir);
  });
});

describe("K-04 · workspace fingerprints cover untracked and ignored content", () => {
  it("changes when an untracked file's content changes", async () => {
    const repo = makeRepo();
    mkdirSync(path.join(repo, "draft"), { recursive: true });
    writeFileSync(path.join(repo, "draft", "notes.txt"), "one\n");

    const first = await captureWorkspaceFingerprint({
      repoPath: repo,
      workspaceMode: "repo_tree_readonly",
    });
    writeFileSync(path.join(repo, "draft", "notes.txt"), "two\n");
    const second = await captureWorkspaceFingerprint({
      repoPath: repo,
      workspaceMode: "repo_tree_readonly",
    });

    assert.equal(first.algorithm, "sha256");
    // Same path set, different content: only the content digest may move.
    assert.equal(first.entryCount, second.entryCount);
    assert.notEqual(first.untrackedDigest, second.untrackedDigest);
    assert.match(second.gitMetaDigest, /^[0-9a-f]{64}$/u);
    assert.equal(typeof second.capturedAt, "number");
  });

  it("changes when an ignored file or an ignored directory's content changes", async () => {
    const repo = makeRepo();
    writeFileSync(path.join(repo, ".gitignore"), "*.log\nbuild/\n");
    git(repo, "add", ".gitignore");
    git(repo, "commit", "-qm", "ignore logs and build output");
    writeFileSync(path.join(repo, "debug.log"), "ignored-one\n");
    mkdirSync(path.join(repo, "build"), { recursive: true });
    writeFileSync(path.join(repo, "build", "artifact.txt"), "artifact-one\n");

    const first = await captureWorkspaceFingerprint({
      repoPath: repo,
      workspaceMode: "repo_tree_readonly",
    });
    writeFileSync(path.join(repo, "debug.log"), "ignored-two\n");
    const second = await captureWorkspaceFingerprint({
      repoPath: repo,
      workspaceMode: "repo_tree_readonly",
    });
    assert.ok(first.entryCount > 0);
    assert.notEqual(first.ignoredDigest, second.ignoredDigest);

    // `--ignored=matching` collapses `build/` into one entry; the content of
    // the directory still has to move the digest.
    writeFileSync(path.join(repo, "build", "artifact.txt"), "artifact-two\n");
    const third = await captureWorkspaceFingerprint({
      repoPath: repo,
      workspaceMode: "repo_tree_readonly",
    });
    assert.notEqual(second.ignoredDigest, third.ignoredDigest);
  });

  it("refuses a non-git directory instead of returning a fake hash", async () => {
    const plain = tempDir("wh-not-a-repo-");
    writeFileSync(path.join(plain, "file.txt"), "no git here\n");

    await assert.rejects(
      captureWorkspaceFingerprint({
        repoPath: plain,
        workspaceMode: "repo_tree_readonly",
      }),
      /NON_GIT_DIRECTORY/u,
    );
  });
});

describe("checkpoints, scoped hashes, and scoped restore", () => {
  it("creates and rolls back a checkpoint on real files", async () => {
    const repo = makeRepo();
    const hostDataDir = tempDir("wh-checkpoint-state-");
    writeFileSync(path.join(repo, "tracked.txt"), "checkpoint-content\n");

    const checkpoint = await createCheckpoint(
      { repoPath: repo, runId: "run_host_checkpoint", label: "before slice" },
      { hostDataDir },
    );
    assert.match(checkpoint.sha, /^[0-9a-f]{7,64}$/u);

    writeFileSync(path.join(repo, "tracked.txt"), "later-content\n");
    const rolled = await rollbackCheckpoint({ repoPath: repo, sha: checkpoint.sha });

    assert.equal(
      readFileSync(path.join(repo, "tracked.txt"), "utf8"),
      "checkpoint-content\n",
    );
    assert.equal(rolled.headSha, checkpoint.sha);
  });

  it("captures per-file hashes and restores only verified scoped files", async () => {
    const repo = makeRepo();
    writeFileSync(path.join(repo, "src", "app.ts"), "export const value = 2;\n");

    const captured = await captureScopedFileHashes({
      repoPath: repo,
      scopes: ["src/**"],
      includeUntracked: true,
    });
    const appFile = captured.files.find((file) => file.path === "src/app.ts");
    assert.ok(appFile);
    assert.equal(appFile.sha256, sha256Hex("export const value = 2;\n"));
    assert.equal(captured.digest, sha256Hex(`src/app.ts=${appFile.sha256}`));

    writeFileSync(path.join(repo, "src", "app.ts"), "export const value = 3;\n");
    const restored = await restoreScopedFiles({
      repoPath: repo,
      snapshot: [
        {
          path: "src/app.ts",
          sha256: appFile.sha256,
          contentBase64: Buffer.from("export const value = 2;\n").toString("base64"),
        },
      ],
    });

    assert.deepEqual(restored.restored, ["src/app.ts"]);
    assert.equal(
      readFileSync(path.join(repo, "src", "app.ts"), "utf8"),
      "export const value = 2;\n",
    );

    const escaped = await restoreScopedFiles({
      repoPath: repo,
      snapshot: [
        {
          path: "../escape.txt",
          sha256: sha256Hex("escape\n"),
          contentBase64: Buffer.from("escape\n").toString("base64"),
        },
      ],
    });
    assert.deepEqual(escaped.restored, []);
    assert.deepEqual(escaped.skipped, ["../escape.txt"]);
    assert.equal(existsSync(path.join(repo, "..", "escape.txt")), false);
  });
});

describe("project_repo presets stay inside <repo>/.bb/workflows", () => {
  it("rejects traversal ids, symlinked directories, and invalid JSON", () => {
    const repo = makeRepo();
    const outside = tempDir("wh-preset-outside-");
    writeFileSync(path.join(outside, "evil.json"), "{}");
    mkdirSync(path.join(repo, ".bb"), { recursive: true });
    symlinkSync(outside, path.join(repo, ".bb", "workflows"));

    assert.throws(
      () => writeRepoPreset({ repoPath: repo, id: "tdd-fix", json: '{"id":"tdd-fix"}' }),
      /PRESET_PATH_ESCAPE/u,
    );
    assert.deepEqual(readRepoPresets({ repoPath: repo }).presets, []);

    rmSync(path.join(repo, ".bb", "workflows"));
    const written = writeRepoPreset({
      repoPath: repo,
      id: "tdd-fix",
      json: '{"id":"tdd-fix","steps":[]}',
    });
    assert.equal(written.created, true);
    assert.equal(
      realpathSync(written.path),
      realpathSync(path.join(repo, ".bb", "workflows", "tdd-fix.json")),
    );

    const presets = readRepoPresets({ repoPath: repo });
    assert.equal(presets.presets.length, 1);
    assert.equal(presets.presets[0]?.id, "tdd-fix");

    assert.throws(
      () => writeRepoPreset({ repoPath: repo, id: "../evil", json: "{}" }),
      /INVALID_PRESET_ID/u,
    );
    assert.throws(
      () => writeRepoPreset({ repoPath: repo, id: "Upper-Case", json: "{}" }),
      /INVALID_PRESET_ID/u,
    );
    assert.throws(
      () => writeRepoPreset({ repoPath: repo, id: "broken", json: "not json" }),
      /INVALID_PRESET_JSON/u,
    );
  });
});
