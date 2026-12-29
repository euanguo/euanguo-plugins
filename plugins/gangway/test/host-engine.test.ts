import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import type {
  ExperimentalHostWatchEvent,
  ExperimentalHostWatchListener,
} from "@get-bb/plugin-sdk/host";
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import hostEntry from "../host.ts";
import { normalizeRemoteUrl } from "../src/shared/policy-rules.ts";
import { isRealPathWithinAllowedRoots, runGit, withRepoMutex } from "../src/host/git-exec.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix = "gangway-test-"): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

function git(cwd: string, args: string[], envExtra?: Record<string, string>): string {
  return execFileSync("git", ["-c", "core.quotepath=false", ...args], {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      LC_ALL: "C",
      GIT_AUTHOR_NAME: "Test User",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test User",
      GIT_COMMITTER_EMAIL: "test@example.com",
      ...envExtra,
    },
  }).trim();
}

function initRepo(dir: string, branch = "main"): void {
  mkdirSync(dir, { recursive: true });
  git(dir, ["init", "-b", branch]);
  git(dir, ["config", "user.name", "Test User"]);
  git(dir, ["config", "user.email", "test@example.com"]);
}

function commitFile(
  dir: string,
  relPath: string,
  content: string | Buffer,
  message: string,
  mode?: number,
): string {
  const full = path.join(dir, relPath);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, content);
  if (mode !== undefined) chmodSync(full, mode);
  git(dir, ["add", "--", relPath]);
  git(dir, ["commit", "-m", message]);
  return git(dir, ["rev-parse", "HEAD"]);
}

function sha256(buf: Buffer | string): string {
  return createHash("sha256").update(buf).digest("hex");
}

async function waitForBundleDone(
  harness: ReturnType<typeof experimental_createHostEntryHarness<typeof hostEntry.contract, NonNullable<typeof hostEntry.experimental_signals>>>,
  jobId: string,
) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const status = await harness.experimental_call("bundleJobStatus", { jobId });
    if (status.phase !== "packing" && status.phase !== "queued") {
      return status;
    }
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error(`Timed out waiting for bundle job ${jobId}`);
}

describe("host-engine: harness, capabilities & watcher", () => {
  it("runs probeCapabilities and watchRepo/unwatchRepo forwarding signals cleanly", async () => {
    const dataDir = makeTempDir("gw-data-");
    const tempDir = makeTempDir("gw-tmp-");
    const repoDir = makeTempDir("gw-repo-");
    initRepo(repoDir);

    let emitEvent: ((ev: ExperimentalHostWatchEvent) => void | Promise<void>) | null = null;
    let watchDisposed = 0;

    const harness = experimental_createHostEntryHarness(hostEntry, {
      experimental_paths: { dataDir, tempDir },
      experimental_watch: async (_opts, listener: ExperimentalHostWatchListener) => {
        emitEvent = listener;
        return {
          dispose: async () => {
            watchDisposed += 1;
          },
        };
      },
    });

    try {
      const caps = await harness.experimental_call("probeCapabilities", {});
      assert.equal(caps.nodeVersion, process.version);
      assert.ok(caps.gitVersion?.includes("git version"));
      assert.ok(caps.supportedEncodings.includes("gzip"));
      assert.ok(caps.supportedEncodings.includes("identity"));

      const watched = await harness.experimental_call("watchRepo", {
        watchId: "w-1",
        repoPath: repoDir,
      });
      assert.equal(watched.active, true);
      const listener = emitEvent as ExperimentalHostWatchListener | null;
      assert.ok(listener);

      await listener({
        kind: "changed",
        changes: [{ path: "src/app.ts", type: "update" }],
      });
      await listener({ kind: "rescan-required" });
      await listener({ kind: "watch-error", message: "fd limit reached" });

      const signals = harness.experimental_getSignals();
      assert.equal(signals.length, 3);
      assert.equal(signals[0]?.signal, "repoChanged");
      assert.equal(signals[0]?.payload.kind, "changed");
      assert.equal(signals[1]?.signal, "repoChanged");
      if (signals[1]?.signal === "repoChanged") {
        assert.equal(signals[1].payload.kind, "rescan-required");
      }
      assert.equal(signals[2]?.signal, "repoChanged");
      if (signals[2]?.signal === "repoChanged") {
        assert.equal(signals[2].payload.kind, "watch-error");
      }

      const unwatched = await harness.experimental_call("unwatchRepo", { watchId: "w-1" });
      assert.equal(unwatched.disposed, true);
      assert.equal(watchDisposed, 1);

      // Re-watch and verify harness dispose releases remaining watches cleanly
      await harness.experimental_call("watchRepo", { watchId: "w-2", repoPath: repoDir });
    } finally {
      await harness.experimental_dispose();
    }

    assert.equal(watchDisposed, 2);
    assert.equal(harness.experimental_getRetainedWorkerLeaseCount(), 0);
  });
});

describe("host-engine: scanRepos, fingerprint, inspectRepo & readDiff", () => {
  it("normalizes SSH/HTTPS remotes consistently and distinguishes distinct orgs", () => {
    assert.equal(
      normalizeRemoteUrl("git@github.com:Example-Org/Acme-App.git"),
      "github.com/example-org/acme-app",
    );
    assert.equal(
      normalizeRemoteUrl("https://GitHub.COM/Example-Org/Acme-App"),
      "github.com/example-org/acme-app",
    );
    assert.equal(
      normalizeRemoteUrl("ssh://git@github.com:22/Example-Org/Acme-App.git/"),
      "github.com/example-org/acme-app",
    );
    assert.equal(
      normalizeRemoteUrl("github.com/example-org/acme-app"),
      "github.com/example-org/acme-app",
    );
    assert.equal(
      normalizeRemoteUrl("https://user:secret@github.com/org-a/app.git"),
      "github.com/org-a/app",
    );
    assert.equal(
      normalizeRemoteUrl("https://git.example.com:8443/Org/Repo.git"),
      "git.example.com:8443/org/repo",
    );
    assert.equal(
      normalizeRemoteUrl("git.example.com:8443/Org/Repo.git"),
      "git.example.com:8443/org/repo",
    );
    assert.equal(normalizeRemoteUrl("file:///repos/acme-app"), null);
    assert.notEqual(
      normalizeRemoteUrl("https://github.com/org-a/app.git"),
      normalizeRemoteUrl("https://github.com/org-b/app.git"),
    );
  });

  it("scans unborn, multi-root orphan, shallow/diet repos, skips ignored dirs and escaping symlinks", async () => {
    const root = makeTempDir("gw-scan-");
    const outside = makeTempDir("gw-outside-");
    const dataDir = makeTempDir("gw-data-");

    // 1. Unborn empty repo
    const unborn = path.join(root, "unborn-app");
    initRepo(unborn);

    // 2. Multi-root orphan repo with distinct remote org-a
    const multi = path.join(root, "acme-app");
    initRepo(multi);
    const root1 = commitFile(multi, "a.txt", "hello\n", "root 1");
    git(multi, ["remote", "add", "origin", "git@github.com:org-a/acme-app.git"]);
    git(multi, ["checkout", "--orphan", "orphan-docs"]);
    git(multi, ["rm", "-rf", "."]);
    const root2 = commitFile(multi, "docs.md", "docs\n", "root 2");
    git(multi, ["checkout", "main"]);
    git(multi, ["config", "gangway.diet", "true"]);

    // 3. Same-template repo with different remote org-b
    const templateClone = path.join(root, "acme-web");
    git(root, ["clone", multi, templateClone]);
    git(templateClone, ["remote", "set-url", "origin", "https://github.com/org-b/acme-web.git"]);

    // 4. Shallow clone
    const shallowSrc = path.join(root, "shallow-src");
    initRepo(shallowSrc);
    commitFile(shallowSrc, "f.txt", "v1\n", "c1");
    commitFile(shallowSrc, "f.txt", "v2\n", "c2");
    commitFile(shallowSrc, "f.txt", "v3\n", "c3");
    const shallow = path.join(root, "shallow-copy");
    git(root, ["clone", "--depth=1", `file://${shallowSrc}`, shallow]);

    // 5. Ignored node_modules nested repo & escaping symlink
    const nmRepo = path.join(root, "node_modules", "ignored-repo");
    initRepo(nmRepo);
    const extRepo = path.join(outside, "external-repo");
    initRepo(extRepo);
    symlinkSync(extRepo, path.join(root, "escape-link"));

    const harness = experimental_createHostEntryHarness(hostEntry, {
      experimental_paths: { dataDir, tempDir: makeTempDir("gw-tmp-") },
    });

    try {
      const scanned = await harness.experimental_call("scanRepos", {
        searchRoots: [root],
        maxDepth: 3,
        maxRepos: 20,
      });

      const byName = new Map(scanned.repos.map((r) => [r.displayName, r]));
      assert.equal(byName.has("ignored-repo"), false);
      assert.equal(byName.has("external-repo"), false);
      assert.equal(byName.has("escape-link"), false);

      const unbornInfo = byName.get("unborn-app")!;
      assert.ok(unbornInfo);
      assert.deepEqual(unbornInfo.fingerprint.rootCommitShas, []);
      assert.equal(unbornInfo.fingerprint.headSha, null);

      const multiInfo = byName.get("acme-app")!;
      assert.ok(multiInfo);
      assert.deepEqual(
        multiInfo.fingerprint.rootCommitShas,
        [root1, root2].sort(),
      );
      assert.equal(multiInfo.fingerprint.normalizedRemoteUrl, "github.com/org-a/acme-app");
      assert.equal(multiInfo.fingerprint.dietMode, true);

      const webInfo = byName.get("acme-web")!;
      assert.ok(webInfo);
      assert.equal(webInfo.fingerprint.normalizedRemoteUrl, "github.com/org-b/acme-web");
      assert.notEqual(
        webInfo.fingerprint.normalizedRemoteUrl,
        multiInfo.fingerprint.normalizedRemoteUrl,
      );

      const shallowInfo = byName.get("shallow-copy")!;
      assert.ok(shallowInfo);
      assert.equal(shallowInfo.fingerprint.isShallow, true);

      // maxRepos truncation check
      const limited = await harness.experimental_call("scanRepos", {
        searchRoots: [root],
        maxDepth: 3,
        maxRepos: 2,
      });
      assert.equal(limited.repos.length, 2);
      assert.equal(limited.truncated, true);

      // inspectRepo priority ordering & maxRefs
      git(multi, ["branch", "feat-old"]);
      const headSha = git(multi, ["rev-parse", "HEAD"]);
      git(multi, ["update-ref", "refs/gangway/host-a/main", headSha]);
      const inspected = await harness.experimental_call("inspectRepo", {
        repoPath: multi,
        includeRefs: true,
        maxRefs: 3,
      });
      assert.equal(inspected.refs.length, 3);
      assert.equal(inspected.refs[0]?.name, "refs/heads/main");
      assert.equal(inspected.refs[0]?.isHead, true);
      assert.equal(inspected.refs[1]?.name, "refs/gangway/host-a/main");
      assert.ok(inspected.haveShas.length <= 3);
    } finally {
      await harness.experimental_dispose();
    }
  });

  it("reads commits, working_tree, Chinese UTF-8 file diff, binary NUL detection, and truncation", async () => {
    const repo = makeTempDir("gw-diff-");
    initRepo(repo);
    const c1 = commitFile(repo, "说明文档.txt", "第一行\n", "initial");
    const c2 = commitFile(repo, "说明文档.txt", "第一行\n第二行\n", "second");
    commitFile(repo, "bin.dat", Buffer.from([1, 2, 0, 3, 4]), "add binary");

    writeFileSync(path.join(repo, "说明文档.txt"), "第一行\n第二行\n" + "内容行".repeat(600) + "\n");
    writeFileSync(path.join(repo, "bin.dat"), Buffer.from([9, 8, 0, 7, 6]));
    writeFileSync(path.join(repo, ".env"), "API_KEY=secret\n");

    const harness = experimental_createHostEntryHarness(hostEntry, {
      experimental_paths: { dataDir: makeTempDir("gw-data-"), tempDir: makeTempDir("gw-tmp-") },
    });

    try {
      const commits = await harness.experimental_call("readDiff", {
        repoPath: repo,
        target: "commits",
        baseShas: [c1, "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef"],
      });
      assert.equal(commits.aheadCount, 2);
      assert.equal(commits.behindCount, 0);
      assert.ok(commits.commits.some((c) => c.sha === c2));

      const wtStat = await harness.experimental_call("readDiff", {
        repoPath: repo,
        target: "working_tree",
        statOnly: true,
      });
      assert.ok(wtStat.patch?.includes("说明文档.txt"));

      const fileDiff = await harness.experimental_call("readDiff", {
        repoPath: repo,
        target: "file",
        filePath: "说明文档.txt",
        maxBytes: 1024,
      });
      assert.equal(fileDiff.isBinary, false);
      assert.equal(fileDiff.truncated, true);
      assert.ok(fileDiff.patch && Buffer.byteLength(fileDiff.patch, "utf8") <= 1024);

      const binDiff = await harness.experimental_call("readDiff", {
        repoPath: repo,
        target: "file",
        filePath: "bin.dat",
      });
      assert.equal(binDiff.isBinary, true);
      assert.equal(binDiff.patch, null);

      await assert.rejects(
        () => harness.experimental_call("readDiff", {
          repoPath: repo,
          target: "file",
          filePath: ".env",
        }),
        /SECRET_BLOCKED/,
      );
    } finally {
      await harness.experimental_dispose();
    }
  });
});

describe("host-engine: bundles, chunking, CAS, cloneFromBundle, deleteRef & cleanup", () => {
  it("packs async bundle filtering bad haveShas, streams chunks idempotently, applies CAS, detects empty bundle, clones safely, and cleans LRU", async () => {
    const src = makeTempDir("gw-src-");
    const dst = makeTempDir("gw-dst-");
    const allowedRoot = makeTempDir("gw-clones-");
    const outsideRoot = makeTempDir("gw-outside-");
    const srcData = makeTempDir("gw-src-data-");
    const dstData = makeTempDir("gw-dst-data-");

    initRepo(src);
    const c1 = commitFile(src, "app.txt", "v1\n".repeat(400), "c1");
    rmSync(dst, { recursive: true, force: true });
    git(path.dirname(dst), ["clone", src, dst]);
    git(dst, ["config", "user.name", "Test User"]);
    git(dst, ["config", "user.email", "test@example.com"]);

    const c2 = commitFile(src, "app.txt", "v2\n".repeat(400) + "extra\n", "c2");
    const blobOid = git(src, ["rev-parse", "HEAD:app.txt"]);

    const srcHarness = experimental_createHostEntryHarness(hostEntry, {
      experimental_paths: { dataDir: srcData, tempDir: makeTempDir("gw-t1-") },
    });
    const dstHarness = experimental_createHostEntryHarness(hostEntry, {
      experimental_paths: { dataDir: dstData, tempDir: makeTempDir("gw-t2-") },
    });

    try {
      // 1. Incremental bundle with unknown SHA + blob OID in haveShas (must NOT fatal!)
      const start = await srcHarness.experimental_call("startBundleJob", {
        jobId: "job-inc",
        repoPath: src,
        wantRefs: ["refs/heads/main"],
        haveShas: [c1, blobOid, "1111111111111111111111111111111111111111"],
      });
      assert.equal(start.phase, "packing");

      const done = await waitForBundleDone(srcHarness, "job-inc");
      assert.equal(done.phase, "completed");
      assert.equal(done.empty, false);
      assert.ok(done.rawBytes > 0);
      assert.ok(done.bundleSha256);
      const leaseDeadline = Date.now() + 2_000;
      while (srcHarness.experimental_getRetainedWorkerLeaseCount() > 0 && Date.now() < leaseDeadline) {
        await new Promise((r) => setTimeout(r, 10));
      }
      assert.equal(srcHarness.experimental_getRetainedWorkerLeaseCount(), 0);

      // 2. Empty bundle when target already has HEAD
      await srcHarness.experimental_call("startBundleJob", {
        jobId: "job-empty",
        repoPath: src,
        wantRefs: ["refs/heads/main"],
        haveShas: [c2],
      });
      const emptyDone = await waitForBundleDone(srcHarness, "job-empty");
      assert.equal(emptyDone.phase, "completed");
      assert.equal(emptyDone.empty, true);
      assert.equal(emptyDone.rawBytes, 0);
      assert.equal(emptyDone.bundleSha256, null);

      // 3. Stream chunks in small pieces + test idempotent resume + digest mismatch rejection
      const chunkLen = 1024;
      const chunks: Awaited<ReturnType<typeof srcHarness.experimental_call<"readChunk">>>[] = [];
      let offset = 0;
      let idx = 0;
      while (true) {
        const ch = await srcHarness.experimental_call("readChunk", {
          jobId: "job-inc",
          artifactKind: "bundle",
          chunkIndex: idx,
          offsetBytes: offset,
          lengthBytes: chunkLen,
        });
        chunks.push(ch);
        offset += ch.byteLength;
        idx += 1;
        if (ch.eof) break;
      }
      assert.equal(offset, done.rawBytes);

      // Reject corrupt chunk digest
      await assert.rejects(
        () => dstHarness.experimental_call("writeChunk", {
          jobId: "job-inc",
          artifactKind: "bundle",
          chunkIndex: 0,
          totalChunks: chunks.length,
          chunkSha256: "0".repeat(64),
          payloadBase64: chunks[0]!.payloadBase64,
        }),
        /CHUNK_DIGEST_MISMATCH/,
      );

      for (const ch of chunks) {
        const wr = await dstHarness.experimental_call("writeChunk", {
          jobId: "job-inc",
          artifactKind: "bundle",
          chunkIndex: ch.chunkIndex,
          totalChunks: chunks.length,
          chunkSha256: ch.chunkSha256,
          payloadBase64: ch.payloadBase64,
        });
        assert.equal(wr.accepted, true);
        assert.equal(wr.alreadyPresent, false);
      }
      // Resend chunk 0 => idempotent alreadyPresent: true
      const dup = await dstHarness.experimental_call("writeChunk", {
        jobId: "job-inc",
        artifactKind: "bundle",
        chunkIndex: 0,
        totalChunks: chunks.length,
        chunkSha256: chunks[0]!.chunkSha256,
        payloadBase64: chunks[0]!.payloadBase64,
      });
      assert.equal(dup.alreadyPresent, true);

      // 4. Reject non-gangway ref update
      await assert.rejects(
        () => dstHarness.experimental_call("applyBundle", {
          jobId: "job-inc",
          repoPath: dst,
          expectedBundleSha256: done.bundleSha256!,
          refUpdates: [{ sourceRef: "refs/heads/main", targetRef: "refs/heads/main", expectedOldSha: null }],
        }),
        /POLICY_DENIED/,
      );

      // 5. Apply cleanly into refs/gangway/host-a/main with expectedOldSha: null
      const applied = await dstHarness.experimental_call("applyBundle", {
        jobId: "job-inc",
        repoPath: dst,
        expectedBundleSha256: done.bundleSha256!,
        refUpdates: [
          { sourceRef: "refs/heads/main", targetRef: "refs/gangway/host-a/main", expectedOldSha: null },
        ],
      });
      assert.equal(applied.appliedRefs[0]?.newSha, c2);

      // 6. CAS guard blocks silent overwrite when expectedOldSha is null or wrong
      await assert.rejects(
        () => dstHarness.experimental_call("applyBundle", {
          jobId: "job-inc",
          repoPath: dst,
          expectedBundleSha256: done.bundleSha256!,
          refUpdates: [
            { sourceRef: "refs/heads/main", targetRef: "refs/gangway/host-a/main", expectedOldSha: null },
          ],
        }),
        /CONFLICT_CAS/,
      );

      // 7. deleteRef safety
      await assert.rejects(
        () => dstHarness.experimental_call("deleteRef", { repoPath: dst, refName: "refs/heads/main" }),
        /POLICY_DENIED/,
      );
      const del = await dstHarness.experimental_call("deleteRef", {
        repoPath: dst,
        refName: "refs/gangway/host-a/main",
      });
      assert.equal(del.deleted, true);

      // 8. Full bundle + cloneFromBundle + symlink escape block + dietMode
      await srcHarness.experimental_call("startBundleJob", {
        jobId: "job-full",
        repoPath: src,
        wantRefs: ["refs/heads/main"],
        haveShas: [],
      });
      const fullDone = await waitForBundleDone(srcHarness, "job-full");
      assert.equal(fullDone.phase, "completed");
      assert.ok(fullDone.bundleSha256);

      // Self-contained shallowDepth=1 bundle must clone cleanly into an empty dir with zero prerequisites
      await srcHarness.experimental_call("startBundleJob", {
        jobId: "job-shallow",
        repoPath: src,
        wantRefs: ["refs/heads/main"],
        haveShas: [],
        shallowDepth: 1,
      });
      const shallowDone = await waitForBundleDone(srcHarness, "job-shallow");
      assert.equal(shallowDone.phase, "completed");
      assert.ok(shallowDone.rawBytes > 0 && shallowDone.rawBytes <= fullDone.rawBytes);
      assert.ok(shallowDone.bundleSha256);

      const shallowCloneDest = path.join(allowedRoot, "shallow-migrated-app");
      const shallowCloned = await srcHarness.experimental_call("cloneFromBundle", {
        jobId: "job-shallow",
        targetRepoPath: shallowCloneDest,
        allowedCloneRoots: [allowedRoot],
        expectedBundleSha256: shallowDone.bundleSha256,
        dietMode: true,
      });
      assert.equal(shallowCloned.dietMode, true);
      assert.equal(git(shallowCloneDest, ["config", "--get", "gangway.diet"]), "true");
      assert.equal(git(shallowCloneDest, ["rev-list", "--count", "HEAD"]), "1");
      assert.equal(
        readFileSync(path.join(shallowCloneDest, "app.txt"), "utf8"),
        readFileSync(path.join(src, "app.txt"), "utf8"),
      );

      const cloneDest = path.join(allowedRoot, "migrated-app");
      const cloned = await srcHarness.experimental_call("cloneFromBundle", {
        jobId: "job-full",
        targetRepoPath: cloneDest,
        allowedCloneRoots: [allowedRoot],
        expectedBundleSha256: fullDone.bundleSha256!,
        dietMode: true,
      });
      assert.equal(cloned.headSha, c2);
      assert.equal(cloned.dietMode, true);
      assert.equal(git(cloneDest, ["config", "--get", "gangway.diet"]), "true");

      // Symlink parent escape blocked
      symlinkSync(outsideRoot, path.join(allowedRoot, "sneaky-link"));
      await assert.rejects(
        () => srcHarness.experimental_call("cloneFromBundle", {
          jobId: "job-full",
          targetRepoPath: path.join(allowedRoot, "sneaky-link", "pwned"),
          allowedCloneRoots: [allowedRoot],
          expectedBundleSha256: fullDone.bundleSha256!,
        }),
        /PATH_OUTSIDE_ROOT/,
      );

      // Outside root blocked
      await assert.rejects(
        () => srcHarness.experimental_call("cloneFromBundle", {
          jobId: "job-full",
          targetRepoPath: path.join(outsideRoot, "direct-escape"),
          allowedCloneRoots: [allowedRoot],
          expectedBundleSha256: fullDone.bundleSha256!,
        }),
        /PATH_OUTSIDE_ROOT/,
      );

      // 9. cleanupTransfers respects preserveJobIds and maxAgeMs/maxTotalBytes
      const oldDir = path.join(srcData, "transfers", "job-old");
      mkdirSync(oldDir, { recursive: true });
      writeFileSync(path.join(oldDir, "blob.bin"), Buffer.alloc(4096, 1));
      const oldDate = new Date(Date.now() - 10_000);
      utimesSync(path.join(oldDir, "blob.bin"), oldDate, oldDate);
      utimesSync(oldDir, oldDate, oldDate);

      const gc = await srcHarness.experimental_call("cleanupTransfers", {
        preserveJobIds: ["job-full", "job-inc"],
        maxAgeMs: 5_000,
      });
      assert.ok(gc.removedCount >= 1);
      assert.equal(existsSync(oldDir), false);
      assert.equal(existsSync(path.join(srcData, "transfers", "job-full")), true);
      assert.equal(existsSync(path.join(srcData, "transfers", "job-inc")), true);
    } finally {
      await srcHarness.experimental_dispose();
      await dstHarness.experimental_dispose();
    }
  });
});

describe("host-engine: file manifest, delta patch/full, worktrees & mutex/retry", () => {
  it("handles NFC/NFD Chinese paths, chmod 0755, deletions, secrets, submodules, LFS, binary, symlinks, patch-vs-full & CAS", async () => {
    const src = makeTempDir("gw-dsrc-");
    const subRepo = makeTempDir("gw-sub-");
    const outside = makeTempDir("gw-out-");
    const dataDir = makeTempDir("gw-ddata-");

    initRepo(subRepo);
    const subHead = commitFile(subRepo, "sub.txt", "sub\n", "sub init");

    initRepo(src);
    const largeLines = Array.from({ length: 400 }, (_, i) => `line-${i}-payload-content-alpha-beta`).join("\n") + "\n";
    commitFile(src, "large.txt", largeLines, "add large");
    commitFile(src, "remove-me.txt", "bye\n", "add removable");
    commitFile(src, "run.sh", "#!/bin/sh\necho old\n", "add script", 0o755);
    commitFile(src, ".gitattributes", "*.bin filter=lfs diff=lfs merge=lfs -text\n", "add gitattributes");
    git(src, ["update-index", "--add", "--cacheinfo", `160000,${subHead},vendor-sub`]);
    git(src, ["commit", "-m", "add submodule gitlink"]);
    const baseSha = git(src, ["rev-parse", "HEAD"]);
    const baseLargeOid = git(src, ["rev-parse", "HEAD:large.txt"]);

    // Modify large.txt with 1 small line change -> patch should beat 0.65 * full
    writeFileSync(path.join(src, "large.txt"), largeLines + "ONE_SMALL_ADDITION\n");
    // Delete remove-me.txt
    rmSync(path.join(src, "remove-me.txt"));
    // Update executable script
    writeFileSync(path.join(src, "run.sh"), "#!/bin/sh\necho new\n");
    chmodSync(path.join(src, "run.sh"), 0o755);
    // Add Chinese path (NFD input if normalized)
    const chineseNfc = "笔记/示例文件.txt".normalize("NFC");
    const chineseNfd = "café.txt".normalize("NFD");
    mkdirSync(path.join(src, "笔记"), { recursive: true });
    writeFileSync(path.join(src, chineseNfc), "中文内容\n");
    writeFileSync(path.join(src, chineseNfd), "coffee\n");
    // Add LFS file, binary file, .env (secret), .env.example (safe), escaping symlink, ignored file
    writeFileSync(path.join(src, "asset.bin"), Buffer.from([0x01, 0x00, 0x02]));
    writeFileSync(path.join(src, ".env"), "SECRET=123\n");
    writeFileSync(path.join(src, ".env.example"), "SECRET=changeme\n");
    writeFileSync(path.join(outside, "leak.txt"), "top-secret");
    symlinkSync(path.join(outside, "leak.txt"), path.join(src, "evil-link.txt"));
    mkdirSync(path.join(src, "node_modules", "pkg"), { recursive: true });
    writeFileSync(path.join(src, "node_modules", "pkg", "index.js"), "ignored");

    const harness = experimental_createHostEntryHarness(hostEntry, {
      experimental_paths: { dataDir, tempDir: makeTempDir("gw-dtmp-") },
    });

    try {
      const manifest = await harness.experimental_call("collectFileManifest", {
        repoPath: src,
        includeUntracked: true,
      });

      assert.ok(manifest.skippedSecretCount >= 1);
      assert.ok(manifest.skippedIgnoredCount >= 1);
      const byPath = new Map(manifest.entries.map((e) => [e.relativePathNfc, e]));
      assert.equal(byPath.has(".env"), false);
      assert.equal(byPath.has(".env.example"), true);
      assert.equal(byPath.has("evil-link.txt"), false);
      assert.equal(byPath.get("asset.bin")?.isLfs, true);
      assert.equal(byPath.get("asset.bin")?.isBinary, true);
      assert.equal(byPath.get("run.sh")?.mode, "100755");
      assert.equal(byPath.get("remove-me.txt")?.status, "D");
      assert.equal(byPath.get("café.txt")?.relativePathNfc, "café.txt".normalize("NFC"));
      assert.equal(byPath.get("large.txt")?.baseBlobOid, baseLargeOid);

      // Submodule gitlink modified => explicitly skipped & counted
      git(src, ["clone", subRepo, path.join(src, "vendor-sub")]);
      commitFile(path.join(src, "vendor-sub"), "dirty.txt", "changed\n", "sub commit");
      const manifestSub = await harness.experimental_call("collectFileManifest", {
        repoPath: src,
        includeUntracked: true,
      });
      assert.ok(manifestSub.skippedSubmoduleCount >= 1);

      // maxFileBytes guard
      await assert.rejects(
        () => harness.experimental_call("packFileDelta", {
          jobId: "job-too-big",
          repoPath: src,
          paths: ["large.txt"],
          maxFileBytes: 100,
        }),
        /SIZE_GUARD/,
      );

      // Pack delta with knownTargetBaseOids so large.txt uses patch
      const packed = await harness.experimental_call("packFileDelta", {
        jobId: "job-delta",
        repoPath: src,
        paths: ["large.txt", "remove-me.txt", "run.sh", chineseNfc, ".env", ".env.example"],
        knownTargetBaseOids: { "large.txt": baseLargeOid },
        preferredEncoding: "zstd",
      });
      assert.equal(packed.patchCount, 1);
      assert.deepEqual(packed.skippedSecretPaths, [".env"]);
      assert.equal(packed.fileCount, 5);

      // Apply to staging_patch
      const staged = await harness.experimental_call("applyFileDelta", {
        jobId: "job-delta",
        repoPath: src,
        expectedArtifactSha256: packed.artifactSha256,
        encoding: packed.encoding,
        destination: "staging_patch",
      });
      assert.ok(staged.stagingPatchPath && existsSync(staged.stagingPatchPath));

      // Create isolated worktree and apply delta + verify chmod + deletion + CAS conflict
      const wt = await harness.experimental_call("createIsolatedWorktree", {
        worktreeId: "wt-delta-1",
        jobId: "job-delta",
        repoPath: src,
        baseRef: baseSha,
      });
      assert.ok(existsSync(wt.worktreePath));

      // Tamper remove-me.txt in target worktree to verify deletion CAS conflict!
      writeFileSync(path.join(wt.worktreePath, "remove-me.txt"), "modified-locally\n");
      const applied = await harness.experimental_call("applyFileDelta", {
        jobId: "job-delta",
        repoPath: src,
        targetWorktreePath: wt.worktreePath,
        expectedArtifactSha256: packed.artifactSha256,
        encoding: packed.encoding,
        destination: "isolated_worktree",
        expectedTargetHashes: {
          "remove-me.txt": sha256("bye\n"),
        },
      });
      assert.deepEqual(applied.conflicts, ["remove-me.txt"]);
      assert.equal(existsSync(path.join(wt.worktreePath, "remove-me.txt")), true);
      assert.ok(readFileSync(path.join(wt.worktreePath, "large.txt"), "utf8").endsWith("ONE_SMALL_ADDITION\n"));
      assert.equal(statSync(path.join(wt.worktreePath, "run.sh")).mode & 0o111, 0o111);
      assert.equal(readFileSync(path.join(wt.worktreePath, chineseNfc), "utf8"), "中文内容\n");
      assert.equal(existsSync(path.join(wt.worktreePath, ".env")), false);
      assert.equal(existsSync(path.join(wt.worktreePath, ".env.example")), true);

      // Case-insensitive collision preflight check
      writeFileSync(path.join(src, "CaseItem.ts"), "a\n");
      const caseCollided = await harness.experimental_call("packFileDelta", {
        jobId: "job-case",
        repoPath: src,
        paths: ["CaseItem.ts", "caseitem.ts"],
        preferredEncoding: "gzip",
      });
      await assert.rejects(
        () => harness.experimental_call("applyFileDelta", {
          jobId: "job-case",
          repoPath: src,
          targetWorktreePath: wt.worktreePath,
          expectedArtifactSha256: caseCollided.artifactSha256,
          encoding: caseCollided.encoding,
          destination: "isolated_worktree",
        }),
        /CASE_COLLISION/,
      );

      // Worktree list & safe removal
      const list = await harness.experimental_call("listManagedWorktrees", { repoPath: src });
      assert.equal(list.worktrees.length, 1);
      assert.equal(list.worktrees[0]?.worktreeId, "wt-delta-1");

      await assert.rejects(
        () => harness.experimental_call("removeIsolatedWorktree", {
          worktreeId: "wt-delta-1",
          repoPath: src,
          worktreePath: outside,
        }),
        /PATH_OUTSIDE_ROOT/,
      );

      const removed = await harness.experimental_call("removeIsolatedWorktree", {
        worktreeId: "wt-delta-1",
        repoPath: src,
        worktreePath: wt.worktreePath,
      });
      assert.equal(removed.removed, true);
      assert.equal(removed.pruned, true);
      assert.equal(existsSync(wt.worktreePath), false);
    } finally {
      await harness.experimental_dispose();
    }
  });

  it("serializes mutating operations via withRepoMutex and retries transient index.lock", async () => {
    const repo = makeTempDir("gw-mutex-");
    initRepo(repo);
    commitFile(repo, "a.txt", "init\n", "init");

    const events: string[] = [];
    await Promise.all([
      withRepoMutex(repo, async () => {
        events.push("start-1");
        await new Promise((r) => setTimeout(r, 40));
        events.push("end-1");
      }),
      withRepoMutex(repo, async () => {
        events.push("start-2");
        events.push("end-2");
      }),
    ]);
    assert.deepEqual(events, ["start-1", "end-1", "start-2", "end-2"]);

    // Transient index.lock retry
    const lockPath = path.join(repo, ".git", "index.lock");
    writeFileSync(path.join(repo, "b.txt"), "new\n");
    writeFileSync(lockPath, "");
    const timer = setTimeout(() => {
      rmSync(lockPath, { force: true });
    }, 80);
    try {
      const res = await runGit({
        cwd: repo,
        args: ["add", "b.txt"],
        retryIndexLock: true,
      });
      assert.equal(res.exitCode, 0);
    } finally {
      clearTimeout(timer);
      rmSync(lockPath, { force: true });
    }
  });

  it("Final Seal: rejects non-empty code_only migration target, malicious patch headers, filters readDiff paths, and canonicalizes macOS /var <-> /private/var roots", async () => {
    const tmp = makeTempDir("gw-seal-host-");
    const dataDir = path.join(tmp, "data");
    const srcRepo = path.join(tmp, "src");
    const existingTarget = path.join(tmp, "existing-target");
    mkdirSync(dataDir, { recursive: true });
    initRepo(srcRepo);
    commitFile(srcRepo, "readme.md", "line1\nline2\nline3\nline4\nline5\nline6\nline7\nline8\n", "init");

    // Seed existing non-empty directory that code_only migration MUST NOT overwrite.
    mkdirSync(existingTarget, { recursive: true });
    writeFileSync(path.join(existingTarget, "app.ts"), "export const keepMe = true;\n");

    const harness = experimental_createHostEntryHarness(hostEntry, {
      experimental_paths: { dataDir, tempDir: path.join(tmp, "tmp") },
    });

    const packed = await harness.experimental_call("packFileDelta", {
      jobId: "mig_code_only_guard",
      repoPath: srcRepo,
      paths: ["readme.md"],
      preferredEncoding: "identity",
    });

    await assert.rejects(
      () =>
        harness.experimental_call("applyFileDelta", {
          jobId: "mig_code_only_guard",
          repoPath: existingTarget,
          expectedArtifactSha256: packed.artifactSha256,
          encoding: packed.encoding,
          destination: "direct_worktree",
          createTargetDir: true,
          allowedCloneRoots: [tmp],
          initGitRepo: true,
          dietMode: true,
        }),
      /TARGET_NOT_EMPTY/,
    );
    assert.equal(
      readFileSync(path.join(existingTarget, "app.ts"), "utf8"),
      "export const keepMe = true;\n",
    );

    const wt = await harness.experimental_call("createIsolatedWorktree", {
      worktreeId: "wt_patch_guard",
      jobId: null,
      repoPath: srcRepo,
      baseRef: "HEAD",
    });
    const makeFrame = (entryPath: string, patchText: string) => {
      const payload = Buffer.from(patchText, "utf8");
      const headerJson = Buffer.from(
        JSON.stringify({
          version: 1,
          entries: [
            {
              path: entryPath,
              status: "M",
              mode: "100644",
              kind: "patch",
              byteLength: payload.length,
              sha256: createHash("sha256").update("x").digest("hex"),
              baseBlobOid: null,
            },
          ],
        }),
        "utf8",
      );
      const lenBuf = Buffer.alloc(4);
      lenBuf.writeUInt32BE(headerJson.length, 0);
      return Buffer.concat([Buffer.from("GWD1", "ascii"), lenBuf, headerJson, payload]);
    };
    const maliciousCases = [
      {
        name: "wrong target .env",
        patch: [
          "diff --git a/.env b/.env",
          "new file mode 100644",
          "--- /dev/null",
          "+++ b/.env",
          "@@ -0,0 +1 @@",
          "+SECRET=leaked",
          "",
        ].join("\n"),
      },
      {
        name: "symlink mode 120000",
        patch: [
          "diff --git a/readme.md b/readme.md",
          "new file mode 120000",
          "--- /dev/null",
          "+++ b/readme.md",
          "@@ -0,0 +1 @@",
          "+/etc/passwd",
          "",
        ].join("\n"),
      },
      {
        name: "multi-file smuggle",
        patch: [
          "diff --git a/readme.md b/readme.md",
          "--- a/readme.md",
          "+++ b/readme.md",
          "@@ -1 +1 @@",
          "-line1",
          "+line1-mod",
          "diff --git a/.env b/.env",
          "new file mode 100644",
          "--- /dev/null",
          "+++ b/.env",
          "@@ -0,0 +1 @@",
          "+EVIL=1",
          "",
        ].join("\n"),
      },
    ];
    for (let i = 0; i < maliciousCases.length; i += 1) {
      const mc = maliciousCases[i]!;
      const frame = makeFrame("readme.md", mc.patch);
      const jobId = `mal_patch_${i}`;
      const artifactSha = createHash("sha256").update(frame).digest("hex");
      await harness.experimental_call("writeChunk", {
        jobId,
        artifactKind: "delta",
        chunkIndex: 0,
        totalChunks: 1,
        chunkSha256: artifactSha,
        payloadBase64: frame.toString("base64"),
      });
      await assert.rejects(
        () =>
          harness.experimental_call("applyFileDelta", {
            jobId,
            repoPath: srcRepo,
            targetWorktreePath: wt.worktreePath,
            expectedArtifactSha256: artifactSha,
            encoding: "identity",
            destination: "isolated_worktree",
          }),
        /INVALID_PATCH/,
        `expected INVALID_PATCH for case: ${mc.name}`,
      );
      assert.equal(existsSync(path.join(wt.worktreePath, ".env")), false);
    }

    // readDiff(working_tree) must strictly honor input.paths.
    commitFile(srcRepo, "a.ts", "export const a = 1;\n", "add a");
    commitFile(srcRepo, "b.ts", "export const b = 1;\n", "add b");
    writeFileSync(path.join(srcRepo, "a.ts"), "export const a = 2;\n");
    writeFileSync(path.join(srcRepo, "b.ts"), "export const b = 2;\n");
    const filteredDiff = await harness.experimental_call("readDiff", {
      repoPath: srcRepo,
      target: "working_tree",
      paths: ["a.ts"],
      statOnly: false,
      maxBytes: 16_384,
    });
    assert.ok(filteredDiff.patch?.includes("a.ts"));
    assert.equal(filteredDiff.patch?.includes("b.ts"), false);

    // macOS /var <-> /private/var canonicalization.
    const realTmp = path.join(tmp, "canon-root");
    mkdirSync(path.join(realTmp, "app"), { recursive: true });
    if (process.platform === "darwin" && tmp.startsWith("/var/")) {
      const privRoot = `/private${tmp}`;
      assert.equal(isRealPathWithinAllowedRoots(path.join(tmp, "canon-root", "app"), [privRoot]), true);
      assert.equal(isRealPathWithinAllowedRoots(path.join(privRoot, "canon-root", "app"), [tmp]), true);
    } else if (process.platform === "darwin" && tmp.startsWith("/private/var/")) {
      const aliasRoot = tmp.slice("/private".length);
      assert.equal(isRealPathWithinAllowedRoots(path.join(aliasRoot, "canon-root", "app"), [tmp]), true);
      assert.equal(isRealPathWithinAllowedRoots(path.join(tmp, "canon-root", "app"), [aliasRoot]), true);
    }
    const aliasLink = path.join(tmp, "alias-link");
    symlinkSync(realTmp, aliasLink);
    assert.equal(isRealPathWithinAllowedRoots(path.join(aliasLink, "app"), [realTmp]), true);
    assert.equal(isRealPathWithinAllowedRoots(path.join(realTmp, "..", "escape"), [realTmp]), false);
    assert.equal(isRealPathWithinAllowedRoots(`${realTmp}\0evil`, [realTmp]), false);
    await harness.experimental_dispose();
  });

  it("R2 P1-4/P2-B/P2-C: applies patch for spaced paths, falls back to full for quoted paths, blocks .git/ paths, and rejects bare CR / dual dev-null / empty patch headers", async () => {
    const tmp = makeTempDir("gw-r2-delta-");
    const dataDir = path.join(tmp, "data");
    const srcRepo = path.join(tmp, "src");
    mkdirSync(dataDir, { recursive: true });
    initRepo(srcRepo);

    const spacedRel = "dir with spaces/my file.txt";
    const baseLines = Array.from({ length: 40 }, (_, i) => `line-${i + 1}: stable content value`).join("\n") + "\n";
    commitFile(srcRepo, spacedRel, baseLines, "add spaced file");
    const spacedBlobOid = execFileSync("git", ["rev-parse", `HEAD:${spacedRel}`], {
      cwd: srcRepo,
      encoding: "utf8",
    }).trim();
    const modifiedSpaced = baseLines.replace("line-20: stable content value", "line-20: UPDATED CONTENT VALUE");
    writeFileSync(path.join(srcRepo, spacedRel), modifiedSpaced);

    const quotedRel = 'dir/weird"file.txt';
    commitFile(srcRepo, quotedRel, baseLines, "add quoted file");
    const quotedBlobOid = execFileSync("git", ["rev-parse", `HEAD:${quotedRel}`], {
      cwd: srcRepo,
      encoding: "utf8",
    }).trim();
    const modifiedQuoted = baseLines.replace("line-10: stable content value", "line-10: QUOTED UPDATED");
    writeFileSync(path.join(srcRepo, quotedRel), modifiedQuoted);

    const harness = experimental_createHostEntryHarness(hostEntry, {
      experimental_paths: { dataDir, tempDir: path.join(tmp, "tmp") },
    });
    try {
      const wt = await harness.experimental_call("createIsolatedWorktree", {
        worktreeId: "wt_r2_spaced",
        jobId: null,
        repoPath: srcRepo,
        baseRef: "HEAD",
      });

      // 1. Spaced path selects kind: "patch" (trailing `\t` on ---/+++ headers) and applies cleanly.
      const packedSpaced = await harness.experimental_call("packFileDelta", {
        jobId: "r2_spaced_patch",
        repoPath: srcRepo,
        paths: [spacedRel],
        knownTargetBaseOids: { [spacedRel]: spacedBlobOid },
        preferredEncoding: "identity",
      });
      assert.equal(packedSpaced.patchCount, 1);
      await harness.experimental_call("applyFileDelta", {
        jobId: "r2_spaced_patch",
        repoPath: srcRepo,
        targetWorktreePath: wt.worktreePath,
        expectedArtifactSha256: packedSpaced.artifactSha256,
        encoding: packedSpaced.encoding,
        destination: "isolated_worktree",
      });
      assert.equal(readFileSync(path.join(wt.worktreePath, spacedRel), "utf8"), modifiedSpaced);

      // 2. Quoted path (`"`) falls back to kind: "full" (patchCount === 0) and applies cleanly.
      const packedQuoted = await harness.experimental_call("packFileDelta", {
        jobId: "r2_quoted_full",
        repoPath: srcRepo,
        paths: [quotedRel],
        knownTargetBaseOids: { [quotedRel]: quotedBlobOid },
        preferredEncoding: "identity",
      });
      assert.equal(packedQuoted.patchCount, 0);
      await harness.experimental_call("applyFileDelta", {
        jobId: "r2_quoted_full",
        repoPath: srcRepo,
        targetWorktreePath: wt.worktreePath,
        expectedArtifactSha256: packedQuoted.artifactSha256,
        encoding: packedQuoted.encoding,
        destination: "isolated_worktree",
      });
      assert.equal(readFileSync(path.join(wt.worktreePath, quotedRel), "utf8"), modifiedQuoted);

      // 3. `.git/` paths (case-insensitive, nested) blocked in packFileDelta AND applyFileDelta.
      await assert.rejects(
        () =>
          harness.experimental_call("packFileDelta", {
            jobId: "r2_pack_git_block",
            repoPath: srcRepo,
            paths: [".git/hooks/post-checkout"],
            preferredEncoding: "identity",
          }),
        /GIT_DIR_BLOCKED/,
      );

      const makeFrame = (entryPath: string, kind: "full" | "patch", payloadText: string) => {
        const payload = Buffer.from(payloadText, "utf8");
        const headerJson = Buffer.from(
          JSON.stringify({
            version: 1,
            entries: [
              {
                path: entryPath,
                status: "A",
                mode: "100755",
                kind,
                byteLength: payload.length,
                sha256: createHash("sha256").update(payload).digest("hex"),
                baseBlobOid: null,
              },
            ],
          }),
          "utf8",
        );
        const lenBuf = Buffer.alloc(4);
        lenBuf.writeUInt32BE(headerJson.length, 0);
        return Buffer.concat([Buffer.from("GWD1", "ascii"), lenBuf, headerJson, payload]);
      };

      const targetDirect = path.join(tmp, "direct-dst");
      initRepo(targetDirect);
      for (const [idx, badPath] of [".git/hooks/post-checkout", "sub/.git/HEAD", ".GIT/config"].entries()) {
        const frame = makeFrame(badPath, "full", "#!/bin/sh\necho pwned\n");
        const jobId = `r2_git_dir_${idx}`;
        const sha = createHash("sha256").update(frame).digest("hex");
        await harness.experimental_call("writeChunk", {
          jobId,
          artifactKind: "delta",
          chunkIndex: 0,
          totalChunks: 1,
          chunkSha256: sha,
          payloadBase64: frame.toString("base64"),
        });
        await assert.rejects(
          () =>
            harness.experimental_call("applyFileDelta", {
              jobId,
              repoPath: targetDirect,
              expectedArtifactSha256: sha,
              encoding: "identity",
              destination: "direct_worktree",
            }),
          /GIT_DIR_BLOCKED/,
        );
      }
      assert.equal(existsSync(path.join(targetDirect, ".git", "hooks", "post-checkout")), false);
      assert.equal(existsSync(path.join(targetDirect, "sub", ".git", "HEAD")), false);

      // 4. Bare `\r`, dual `/dev/null`, and header-only empty patch are rejected with INVALID_PATCH.
      const invalidPatches = [
        {
          name: "bare CR",
          patch: `diff --git a/${spacedRel} b/${spacedRel}\n--- a/${spacedRel}\t\n+++ b/${spacedRel}\t\n@@ -1 +1 @@\n-old\rline\n+newline\n`,
        },
        {
          name: "dual /dev/null",
          patch: `diff --git a/${spacedRel} b/${spacedRel}\n--- /dev/null\n+++ /dev/null\n@@ -0,0 +1 @@\n+x\n`,
        },
        {
          name: "empty header-only patch",
          patch: `diff --git a/${spacedRel} b/${spacedRel}\nindex 1111111..2222222 100644\n--- a/${spacedRel}\t\n+++ b/${spacedRel}\t\n`,
        },
      ];
      for (let i = 0; i < invalidPatches.length; i += 1) {
        const frame = makeFrame(spacedRel, "patch", invalidPatches[i]!.patch);
        const jobId = `r2_inv_patch_${i}`;
        const sha = createHash("sha256").update(frame).digest("hex");
        await harness.experimental_call("writeChunk", {
          jobId,
          artifactKind: "delta",
          chunkIndex: 0,
          totalChunks: 1,
          chunkSha256: sha,
          payloadBase64: frame.toString("base64"),
        });
        await assert.rejects(
          () =>
            harness.experimental_call("applyFileDelta", {
              jobId,
              repoPath: srcRepo,
              targetWorktreePath: wt.worktreePath,
              expectedArtifactSha256: sha,
              encoding: "identity",
              destination: "isolated_worktree",
            }),
          /INVALID_PATCH/,
          `expected INVALID_PATCH for ${invalidPatches[i]!.name}`,
        );
      }
    } finally {
      await harness.experimental_dispose();
    }
  });

  it("Phases 1-3: includes refs/remotes in haveShas, estimates exact bundle size without disk writes, batches target blob reads, removes completed jobs immediately, and enforces relay URL SSRF guard", async () => {
    const tmp = makeTempDir("gw-p13-host-");
    const dataDir = path.join(tmp, "data");
    const srcRepo = path.join(tmp, "src");
    const dstRepo = path.join(tmp, "dst");
    mkdirSync(dataDir, { recursive: true });
    initRepo(srcRepo);
    const c1 = commitFile(srcRepo, "a.ts", "export const a = 1;\n".repeat(40), "c1");
    const c2 = commitFile(srcRepo, "b.ts", "export const b = 2;\n".repeat(40), "c2");
    git(srcRepo, ["clone", srcRepo, dstRepo]);
    // Keep dst HEAD at c1, while c2 is only reachable via refs/remotes/origin/main.
    git(dstRepo, ["reset", "--hard", c1]);
    git(dstRepo, ["update-ref", "refs/remotes/origin/feature", c2]);

    // Add 4 loose commits on src on top of c2.
    for (let i = 0; i < 4; i += 1) {
      commitFile(srcRepo, `mod-${i}.ts`, `export const m${i} = "${"x".repeat(400)}";\n`, `loose ${i}`);
    }

    const harness = experimental_createHostEntryHarness(hostEntry, {
      experimental_paths: { dataDir, tempDir: path.join(tmp, "tmp") },
    });

    try {
      // 1. inspectRepo includes refs/remotes/* in haveShas when includeHaveShas: true.
      const dstInfo = await harness.experimental_call("inspectRepo", {
        repoPath: dstRepo,
        includeRefs: false,
        includeHaveShas: true,
      });
      assert.ok(dstInfo.haveShas.includes(c2), "expected refs/remotes/origin/feature SHA in haveShas");

      // 2. Zero-disk exact bundle estimate matches real bundle size closely (approximate === false).
      const est = await harness.experimental_call("inspectRepo", {
        repoPath: srcRepo,
        includeRefs: false,
        estimateWantRef: "HEAD",
        estimateHaveShas: dstInfo.haveShas,
      });
      assert.equal(est.estimatedCommitCount, 4);
      assert.equal(est.estimatedCommitApproximate, false);
      assert.ok((est.estimatedCommitBytes ?? 0) > 100);

      await harness.experimental_call("startBundleJob", {
        jobId: "job-exact-cmp",
        repoPath: srcRepo,
        wantRefs: ["HEAD"],
        haveShas: dstInfo.haveShas,
      });
      let status = await harness.experimental_call("bundleJobStatus", { jobId: "job-exact-cmp" });
      for (let i = 0; i < 40 && (status.phase === "queued" || status.phase === "packing"); i += 1) {
        await new Promise((r) => setTimeout(r, 25));
        status = await harness.experimental_call("bundleJobStatus", { jobId: "job-exact-cmp" });
      }
      assert.equal(status.phase, "completed");
      assert.ok((status.uncompressedBytes ?? 0) >= status.rawBytes);
      const diffRatio =
        Math.abs((est.estimatedCommitBytes ?? 0) - status.rawBytes) /
        Math.max(1, status.rawBytes);
      assert.ok(diffRatio < 0.05, `expected exact bundle estimate within 5%, got ratio ${diffRatio}`);

      // 3. Batch blob probing via collectFileManifest(probePaths) returns exact SHA-256 & OIDs.
      const probed = await harness.experimental_call("collectFileManifest", {
        repoPath: srcRepo,
        probePaths: ["a.ts", "b.ts", "mod-0.ts", "missing.ts"],
      });
      assert.equal(probed.entries.length, 3);
      const aEntry = probed.entries.find((e) => e.relativePathNfc === "a.ts");
      assert.ok(aEntry?.baseBlobOid);
      assert.equal(aEntry?.sha256, sha256("export const a = 1;\n".repeat(40)));

      // 4. cleanupTransfers({ removeJobIds }) immediately deletes completed jobs while preserving active ones.
      await harness.experimental_call("writeChunk", {
        jobId: "job-keep",
        artifactKind: "delta",
        chunkIndex: 0,
        totalChunks: 1,
        chunkSha256: sha256("keep"),
        payloadBase64: Buffer.from("keep").toString("base64"),
      });
      const gc = await harness.experimental_call("cleanupTransfers", {
        preserveJobIds: ["job-keep"],
        removeJobIds: ["job-exact-cmp", "job-keep"],
      });
      assert.equal(gc.removedCount, 1);
      assert.equal(existsSync(path.join(dataDir, "transfers", "job-exact-cmp")), false);
      assert.equal(existsSync(path.join(dataDir, "transfers", "job-keep")), true);

      // 5. SSRF URL guard rejects non-Gangway relay paths.
      await assert.rejects(
        () =>
          harness.experimental_call("probeHttpRelay", {
            url: "http://169.254.169.254/latest/meta-data",
            ticket: "0123456789abcdef0123456789abcdef",
          }),
        /outside allowed Gangway transfer routes/,
      );
      await assert.rejects(
        () =>
          harness.experimental_call("probeHttpRelay", {
            url: "file:///etc/passwd",
            ticket: "0123456789abcdef0123456789abcdef",
          }),
        /http or https/,
      );
    } finally {
      await harness.experimental_dispose();
    }
  });
});
