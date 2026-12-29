import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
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
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { afterEach, describe, it } from "node:test";
import Database from "better-sqlite3";
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import hostEntry from "../host.ts";
import {
  DEFAULT_IGNORE_GLOBS,
  DEFAULT_MAX_FILE_MB,
  DEFAULT_WAN_CHUNK_BYTES,
  DEFAULT_WIRE_GUARD_MB,
  MAX_WAN_CHUNK_BYTES,
  METERED_WIRE_GUARD_MB,
  MIB,
  normalizeRemoteUrl,
} from "../src/shared/policy-rules.ts";
import type { GangwaySettingsSnapshot } from "../src/shared/types.ts";
import { ApprovalBridge } from "../src/server/policy/approval.ts";
import { PolicyGate } from "../src/server/policy/gate.ts";
import { GangwayStore, type SqliteDatabase } from "../src/server/storage.ts";
import { TopologyRegistry } from "../src/server/topology/registry.ts";
import { TransferCoordinator } from "../src/server/transfer/coordinator.ts";
import {
  ActiveInputBudgetLimiter,
  BbHostRpcTransport,
  type HostRpcCallOptions,
  type HostRpcClient,
  type HostRpcInput,
  type HostRpcMethodName,
  type HostRpcOutput,
} from "../src/server/transfer/transport.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix = "gw-seam-"): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function git(cwd: string, args: string[]): string {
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
    },
  }).trim();
}

function initRepo(dir: string, branch = "main"): void {
  mkdirSync(dir, { recursive: true });
  git(dir, ["init", "-b", branch]);
  git(dir, ["config", "user.name", "Test User"]);
  git(dir, ["config", "user.email", "test@example.com"]);
}

function commitFile(dir: string, relPath: string, content: string | Buffer, message: string): string {
  const full = path.join(dir, relPath);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, content);
  git(dir, ["add", "--", relPath]);
  git(dir, ["commit", "-m", message]);
  return git(dir, ["rev-parse", "HEAD"]);
}

function createStoreWithDriver(driver: "node:sqlite" | "better-sqlite3"): {
  store: GangwayStore;
  close(): void;
} {
  if (driver === "better-sqlite3") {
    const raw = new Database(":memory:");
    raw.pragma("journal_mode = WAL");
    const db: SqliteDatabase = {
      exec: (sql) => raw.exec(sql),
      prepare: (sql) => {
        const stmt = raw.prepare(sql);
        return {
          run: (...params) => stmt.run(...params),
          get: (...params) => stmt.get(...params),
          all: (...params) => stmt.all(...params),
        };
      },
      transaction: <F extends (...params: any[]) => unknown>(fn: F) =>
        raw.transaction(fn) as unknown as (...params: Parameters<F>) => ReturnType<F>,
    };
    return { store: new GangwayStore(db), close: () => raw.close() };
  }

  const raw = new DatabaseSync(":memory:");
  const db: SqliteDatabase = {
    exec: (sql) => raw.exec(sql),
    prepare: (sql) => {
      const stmt = raw.prepare(sql);
      return {
        run: (...params) => stmt.run(...(params as SQLInputValue[])),
        get: (...params) => stmt.get(...(params as SQLInputValue[])),
        all: (...params) => stmt.all(...(params as SQLInputValue[])),
      };
    },
    transaction: <F extends (...params: any[]) => unknown>(fn: F) => {
      return (...params: Parameters<F>): ReturnType<F> => {
        raw.exec("BEGIN");
        try {
          const result = fn(...params) as ReturnType<F>;
          raw.exec("COMMIT");
          return result;
        } catch (err) {
          raw.exec("ROLLBACK");
          throw err;
        }
      };
    },
  };
  return { store: new GangwayStore(db), close: () => raw.close() };
}

function createHarnessPair() {
  const srcData = makeTempDir("gw-src-data-");
  const dstData = makeTempDir("gw-dst-data-");
  const srcHarness = experimental_createHostEntryHarness(hostEntry, {
    experimental_paths: { dataDir: srcData, tempDir: makeTempDir("gw-src-tmp-") },
  });
  const dstHarness = experimental_createHostEntryHarness(hostEntry, {
    experimental_paths: { dataDir: dstData, tempDir: makeTempDir("gw-dst-tmp-") },
  });
  const harnesses = new Map([
    ["host_alpha", srcHarness],
    ["host_beta", dstHarness],
  ]);
  const hostClient: HostRpcClient = {
    async call<M extends HostRpcMethodName>(
      method: M,
      input: HostRpcInput<M>,
      options: HostRpcCallOptions,
    ): Promise<HostRpcOutput<M>> {
      const target = harnesses.get(options.hostId);
      if (!target) throw new Error(`Unknown host: ${options.hostId}`);
      return (await target.experimental_call(
        method as never,
        input as never,
      )) as HostRpcOutput<M>;
    },
  };
  return {
    srcData,
    dstData,
    srcHarness,
    get dstHarness() {
      return harnesses.get("host_beta")!;
    },
    restartDstHarness() {
      const fresh = experimental_createHostEntryHarness(hostEntry, {
        experimental_paths: { dataDir: dstData, tempDir: makeTempDir("gw-dst-tmp-") },
      });
      harnesses.set("host_beta", fresh);
      return fresh;
    },
    hostClient,
    async dispose() {
      await srcHarness.experimental_dispose();
      await harnesses.get("host_beta")?.experimental_dispose();
    },
  };
}

function makeSettings(overrides: Partial<GangwaySettingsSnapshot> = {}): GangwaySettingsSnapshot {
  return {
    throttleProfile: "auto",
    wireGuardMb: DEFAULT_WIRE_GUARD_MB,
    meteredWireGuardMb: METERED_WIRE_GUARD_MB,
    maxFileMb: DEFAULT_MAX_FILE_MB,
    defaultIgnoreGlobs: DEFAULT_IGNORE_GLOBS,
    allowedCloneRoots: [],
    ...overrides,
  };
}

describe("seam-integration: real HostEntry + GangwayStore + TopologyRegistry + TransferCoordinator", () => {
  for (const driver of ["node:sqlite", "better-sqlite3"] as const) {
    it(`[${driver}] syncs M/D/R/untracked to isolated_worktree and fails with conflict_cas on real CAS mismatch`, async () => {
      const srcRepo = makeTempDir("gw-m-src-");
      const dstRepo = makeTempDir("gw-m-dst-");
      initRepo(srcRepo);
      commitFile(srcRepo, "tracked.txt", "v1\n", "add tracked");
      commitFile(srcRepo, "del.txt", "delete-me\n", "add del");
      commitFile(srcRepo, "old-name.txt", "rename-payload\n", "add rename source");

      rmSync(dstRepo, { recursive: true, force: true });
      git(path.dirname(dstRepo), ["clone", srcRepo, dstRepo]);
      git(dstRepo, ["config", "user.name", "Test User"]);
      git(dstRepo, ["config", "user.email", "test@example.com"]);

      // Dirty target main working tree with unrelated edit to confirm isolated_worktree
      // baselines against target HEAD tree rather than dirty main working tree.
      writeFileSync(path.join(dstRepo, "tracked.txt"), "dst-dirty-main\n");

      // Source WIP: M + D + R + untracked
      writeFileSync(path.join(srcRepo, "tracked.txt"), "v2-wip\n");
      rmSync(path.join(srcRepo, "del.txt"));
      git(srcRepo, ["mv", "old-name.txt", "new-name.txt"]);
      writeFileSync(path.join(srcRepo, "untracked.txt"), "fresh-untracked\n");

      const pair = createHarnessPair();
      const { store, close } = createStoreWithDriver(driver);

      try {
        const coordinator = new TransferCoordinator({
          store,
          transport: new BbHostRpcTransport({ rpcClient: pair.hostClient, sleep: async () => {} }),
          hostClient: pair.hostClient,
          policyGate: new PolicyGate(),
          settingsProvider: () => makeSettings(),
          pollIntervalMs: 10,
        });

        const okRes = await coordinator.executeSync({
          direction: "push",
          mode: "files",
          destination: "isolated_worktree",
          sourceHostId: "host_alpha",
          sourceRepoPath: srcRepo,
          targetHostId: "host_beta",
          targetRepoPath: dstRepo,
          caller: "agent",
        });
        assert.equal(okRes.status, "completed", okRes.message);
        const wtPath = okRes.job?.worktreePath;
        assert.ok(wtPath && existsSync(wtPath));
        assert.equal(readFileSync(path.join(wtPath, "tracked.txt"), "utf8"), "v2-wip\n");
        assert.equal(existsSync(path.join(wtPath, "del.txt")), false);
        assert.equal(existsSync(path.join(wtPath, "old-name.txt")), false);
        assert.equal(readFileSync(path.join(wtPath, "new-name.txt"), "utf8"), "rename-payload\n");
        assert.equal(readFileSync(path.join(wtPath, "untracked.txt"), "utf8"), "fresh-untracked\n");
        // Target main working tree stays completely untouched.
        assert.equal(readFileSync(path.join(dstRepo, "tracked.txt"), "utf8"), "dst-dirty-main\n");

        // Now inject a real target mutation right after createIsolatedWorktree so applyFileDelta hits CAS conflict.
        const tamperClient: HostRpcClient = {
          async call(method, input, options) {
            const out = await pair.hostClient.call(method, input, options);
            if (method === "createIsolatedWorktree") {
              const wt = out as HostRpcOutput<"createIsolatedWorktree">;
              writeFileSync(path.join(wt.worktreePath, "tracked.txt"), "concurrent-edit\n");
            }
            return out;
          },
        };
        const conflictCoordinator = new TransferCoordinator({
          store,
          transport: new BbHostRpcTransport({ rpcClient: tamperClient, sleep: async () => {} }),
          hostClient: tamperClient,
          policyGate: new PolicyGate(),
          settingsProvider: () => makeSettings(),
          pollIntervalMs: 10,
        });
        const conflictRes = await conflictCoordinator.executeSync({
          direction: "push",
          mode: "files",
          destination: "isolated_worktree",
          sourceHostId: "host_alpha",
          sourceRepoPath: srcRepo,
          targetHostId: "host_beta",
          targetRepoPath: dstRepo,
          caller: "agent",
        });
        assert.equal(conflictRes.status, "failed");
        assert.equal(conflictRes.job?.errorCategory, "conflict_cas");
        assert.ok(conflictRes.message.includes("tracked.txt"));
        assert.ok(conflictRes.job?.errorMessage?.includes("tracked.txt"));
      } finally {
        await pair.dispose();
        close();
      }
    });
  }

  it("marks same-template repos with different remotes as ambiguous through real scanRepos -> TopologyRegistry", async () => {
    const rootA = makeTempDir("gw-tpl-a-");
    const rootB = makeTempDir("gw-tpl-b-");
    const repoA = path.join(rootA, "acme-app");
    const repoB = path.join(rootB, "acme-web");
    initRepo(repoA);
    commitFile(repoA, "README.md", "# starter\n", "starter root");
    git(repoA, ["remote", "add", "origin", "git@github.com:org-a/acme-app.git"]);

    git(rootB, ["clone", repoA, repoB]);
    git(repoB, ["remote", "set-url", "origin", "https://github.com/org-b/acme-web.git"]);

    // Verify normalizeRemoteUrl strict idempotence on both forms.
    const normA = normalizeRemoteUrl("git@github.com:Org-A/Acme-App.git");
    assert.equal(normA, "github.com/org-a/acme-app");
    assert.equal(normalizeRemoteUrl(normA), normA);

    const pair = createHarnessPair();
    const { store, close } = createStoreWithDriver("better-sqlite3");
    try {
      store.updateMachineConfig({
        hostId: "host_alpha",
        label: "Alpha",
        role: "primary",
        allowedCloneRoots: [rootA],
      });
      store.updateMachineConfig({
        hostId: "host_beta",
        label: "Beta",
        role: "worker",
        allowedCloneRoots: [rootB],
      });

      const registry = new TopologyRegistry({
        store,
        hostClient: pair.hostClient,
        options: { ttlMs: 1_000, remoteTimeoutMs: 5_000 },
      });

      const topo = await registry.getTopology({ forceRefresh: true });
      assert.equal(topo.repos.length, 1);
      assert.equal(topo.repos[0]?.status, "ambiguous");
      const remotes = topo.repos[0]!.instances.map((i) => i.fingerprint.normalizedRemoteUrl).sort();
      assert.deepEqual(remotes, ["github.com/org-a/acme-app", "github.com/org-b/acme-web"]);

      // Ambiguous peers MUST NOT leak into thread summary peers list.
      const summary = await registry.getThreadRepoSummary({
        threadId: "thr_sample0001",
        localHostId: "host_alpha",
        localRepoPath: repoA,
      });
      assert.deepEqual(summary.peers, []);
    } finally {
      await pair.dispose();
      close();
    }
  });

  it("migrates a 5-commit repo with shallow strategy into an empty dir with gangway.diet=true", async () => {
    const srcRepo = makeTempDir("gw-sh-src-");
    const cloneRoot = makeTempDir("gw-sh-root-");
    const targetDir = path.join(cloneRoot, "shallow-target");
    initRepo(srcRepo);
    for (let i = 1; i <= 5; i += 1) {
      commitFile(srcRepo, "history.txt", `step-${i}\n`.repeat(50), `commit ${i}`);
    }

    const pair = createHarnessPair();
    const { store, close } = createStoreWithDriver("better-sqlite3");
    try {
      store.updateMachineConfig({
        hostId: "host_beta",
        label: "Beta",
        role: "worker",
        allowedCloneRoots: [cloneRoot],
      });
      const coordinator = new TransferCoordinator({
        store,
        transport: new BbHostRpcTransport({ rpcClient: pair.hostClient, sleep: async () => {} }),
        hostClient: pair.hostClient,
        policyGate: new PolicyGate(),
        settingsProvider: () => makeSettings({ allowedCloneRoots: [cloneRoot] }),
        pollIntervalMs: 10,
      });

      const res = await coordinator.executeMigration({
        strategy: "shallow",
        shallowDepth: 2,
        sourceHostId: "host_alpha",
        sourceRepoPath: srcRepo,
        targetHostId: "host_beta",
        targetRepoPath: targetDir,
        caller: "ui",
      });
      assert.equal(res.status, "completed", res.message);
      assert.equal(existsSync(path.join(targetDir, ".git")), true);
      assert.equal(git(targetDir, ["config", "--get", "gangway.diet"]), "true");
      assert.equal(git(targetDir, ["rev-list", "--count", "HEAD"]), "2");
      assert.equal(
        readFileSync(path.join(targetDir, "history.txt"), "utf8"),
        "step-5\n".repeat(50),
      );
    } finally {
      await pair.dispose();
      close();
    }
  });

  it("migrates a clean repo via code_only into a new dir and blocks escaping/dangling symlinks", async () => {
    const srcRepo = makeTempDir("gw-co-src-");
    const cloneRoot = makeTempDir("gw-co-root-");
    const outsideRoot = makeTempDir("gw-co-out-");
    const targetDir = path.join(cloneRoot, "code-only-target");
    initRepo(srcRepo);
    commitFile(srcRepo, "src/index.ts", "export const ok = true;\n", "add source");
    commitFile(srcRepo, "README.md", "# clean repo\n", "add readme");
    // Ensure secret file is ignored even if present untracked.
    writeFileSync(path.join(srcRepo, ".env"), "TOKEN=hidden\n");

    const pair = createHarnessPair();
    const { store, close } = createStoreWithDriver("better-sqlite3");
    try {
      store.updateMachineConfig({
        hostId: "host_beta",
        label: "Beta",
        role: "worker",
        allowedCloneRoots: [cloneRoot],
      });
      const coordinator = new TransferCoordinator({
        store,
        transport: new BbHostRpcTransport({ rpcClient: pair.hostClient, sleep: async () => {} }),
        hostClient: pair.hostClient,
        policyGate: new PolicyGate(),
        settingsProvider: () => makeSettings({ allowedCloneRoots: [cloneRoot] }),
        pollIntervalMs: 10,
      });

      const res = await coordinator.executeMigration({
        strategy: "code_only",
        sourceHostId: "host_alpha",
        sourceRepoPath: srcRepo,
        targetHostId: "host_beta",
        targetRepoPath: targetDir,
        caller: "ui",
      });
      assert.equal(res.status, "completed", res.message);
      assert.equal(
        readFileSync(path.join(targetDir, "src/index.ts"), "utf8"),
        "export const ok = true;\n",
      );
      assert.equal(readFileSync(path.join(targetDir, "README.md"), "utf8"), "# clean repo\n");
      assert.equal(existsSync(path.join(targetDir, ".env")), false);
      assert.equal(git(targetDir, ["config", "--get", "gangway.diet"]), "true");

      // Escaping symlink target must be rejected with path_outside_root.
      symlinkSync(outsideRoot, path.join(cloneRoot, "escape-dir"));
      const escapeRes = await coordinator.executeMigration({
        strategy: "code_only",
        sourceHostId: "host_alpha",
        sourceRepoPath: srcRepo,
        targetHostId: "host_beta",
        targetRepoPath: path.join(cloneRoot, "escape-dir", "pwned"),
        caller: "ui",
      });
      assert.equal(escapeRes.status, "failed");
      assert.equal(escapeRes.error?.category, "path_outside_root");
      assert.equal(existsSync(path.join(outsideRoot, "pwned")), false);

      // Dangling symlink target must also be rejected (realpathNearestExisting P2 fix).
      symlinkSync(path.join(outsideRoot, "nonexistent-target"), path.join(cloneRoot, "dangling-link"));
      const danglingRes = await coordinator.executeMigration({
        strategy: "code_only",
        sourceHostId: "host_alpha",
        sourceRepoPath: srcRepo,
        targetHostId: "host_beta",
        targetRepoPath: path.join(cloneRoot, "dangling-link", "sub"),
        caller: "ui",
      });
      assert.equal(danglingRes.status, "failed");
      assert.equal(danglingRes.error?.category, "path_outside_root");
    } finally {
      await pair.dispose();
      close();
    }
  });

  it("filters tracked secret diffs in readDiff(working_tree) and diffs untracked files in readDiff(file)", async () => {
    const repo = makeTempDir("gw-sec-diff-");
    initRepo(repo);
    commitFile(repo, "app.ts", "export const v = 1;\n", "add app");
    commitFile(repo, ".env", "API_KEY=old-secret\n", "add tracked env");
    writeFileSync(path.join(repo, "app.ts"), "export const v = 2;\n");
    writeFileSync(path.join(repo, ".env"), "API_KEY=super-secret-leak\n");
    writeFileSync(path.join(repo, "new-note.md"), "# brand new\nhello\n");

    const pair = createHarnessPair();
    try {
      const wt = await pair.srcHarness.experimental_call("readDiff", {
        repoPath: repo,
        target: "working_tree",
      });
      assert.equal(wt.isBinary, false);
      assert.ok(wt.patch?.includes("app.ts"));
      assert.equal(wt.patch?.includes(".env"), false);
      assert.equal(wt.patch?.includes("super-secret-leak"), false);

      const untracked = await pair.srcHarness.experimental_call("readDiff", {
        repoPath: repo,
        target: "file",
        filePath: "new-note.md",
      });
      assert.equal(untracked.isBinary, false);
      assert.ok(untracked.patch?.includes("+hello"));
      assert.ok(untracked.patch?.includes("new-note.md"));
    } finally {
      await pair.dispose();
    }
  });

  it("resumes mid-transfer with dynamic chunk downgrade (512K -> 128K-256K), exact traffic ledger, and triggers metered 5 MiB guard", async () => {
    const srcRepo = makeTempDir("gw-res-src-");
    const dstRepo = makeTempDir("gw-res-dst-");
    const cloneRoot = makeTempDir("gw-res-root-");
    initRepo(srcRepo);
    commitFile(srcRepo, "seed.txt", "seed\n", "seed");

    rmSync(dstRepo, { recursive: true, force: true });
    git(path.dirname(dstRepo), ["clone", srcRepo, dstRepo]);

    // Add ~2.1 MiB of truly incompressible random content so double-hop Base64 wire bytes exceed default 5 MiB metered guard.
    const bigBuf = randomBytes(2100 * 1024);
    commitFile(srcRepo, "payload.bin", bigBuf, "add large binary");

    const pair = createHarnessPair();
    const { store, close } = createStoreWithDriver("better-sqlite3");
    try {
      store.updateMachineConfig({
        hostId: "host_beta",
        label: "Beta",
        role: "worker",
        allowedCloneRoots: [cloneRoot],
        metered: true,
      });

      // Verify metered 5 MiB wire guard fires on real commit byte estimate (1.6M * 2 * 1.33 = ~4.2M? Use 3M guard for test or 2M binary -> doubleHop wire > 5 MiB!).
      const approvalCalls: number[] = [];
      const approvalBridge = new ApprovalBridge({
        store,
        ui: {
          async requestInput(req) {
            approvalCalls.push(
              (req.payload as { estimatedWireBytes: number }).estimatedWireBytes,
            );
            return { outcome: "cancelled" };
          },
        },
      });
      const gatedCoordinator = new TransferCoordinator({
        store,
        transport: new BbHostRpcTransport({ rpcClient: pair.hostClient, sleep: async () => {} }),
        hostClient: pair.hostClient,
        policyGate: new PolicyGate(),
        approvalBridge,
        settingsProvider: () =>
          makeSettings({
            throttleProfile: "metered-cellular",
            meteredWireGuardMb: 5,
            allowedCloneRoots: [cloneRoot],
          }),
        pollIntervalMs: 10,
      });
      const migBlocked = await gatedCoordinator.executeMigration({
        strategy: "full",
        sourceHostId: "host_alpha",
        sourceRepoPath: srcRepo,
        targetHostId: "host_beta",
        targetRepoPath: path.join(cloneRoot, "blocked-mig"),
        threadId: "thr_sample0001",
        caller: "ui",
      });
      assert.equal(migBlocked.status, "cancelled");
      assert.ok(approvalCalls.length === 1 && approvalCalls[0]! > 5 * MIB);

      // P2: estimateTransfer with sourceBranch === "HEAD" returns real commit bytes BEFORE sync completes.
      const preEst = await gatedCoordinator.estimateTransfer({
        sourceHostId: "host_alpha",
        sourceRepoPath: srcRepo,
        targetHostId: "host_beta",
        targetRepoPath: dstRepo,
        mode: "commits",
        sourceBranch: "HEAD",
      });
      assert.ok(preEst.commitCount >= 1 && preEst.rawBytes > MIB);

      // Now switch host_beta back to unmetered so `auto` starts at 512 KiB chunks, fail on chunk #1,
      // confirm host.dispose() preserves paused artifacts, then resume with `relay-safe`
      // and verify remaining chunks shrink to 128K-256K and traffic ledger stays exact!
      store.updateMachineConfig({
        hostId: "host_beta",
        label: "Beta",
        role: "worker",
        allowedCloneRoots: [cloneRoot],
        metered: false,
      });
      const readLengthsRun1: number[] = [];
      const readLengthsRun2: number[] = [];
      let activeRun = 1;
      let failOnceOnWrite = true;

      const faultClient: HostRpcClient = {
        async call(method, input, options) {
          if (method === "readChunk") {
            const req = input as HostRpcInput<"readChunk">;
            if (activeRun === 1) readLengthsRun1.push(req.lengthBytes);
            else readLengthsRun2.push(req.lengthBytes);
          }
          if (method === "writeChunk" && activeRun === 1) {
            const req = input as HostRpcInput<"writeChunk">;
            if (req.chunkIndex === 1 && failOnceOnWrite) {
              failOnceOnWrite = false;
              throw new Error("ETIMEDOUT: simulated mid-transfer drop");
            }
          }
          if (method === "writeChunk" && activeRun === 2) {
            const req = input as HostRpcInput<"writeChunk">;
            if (req.chunkIndex === 2) {
              // Fail once during resume too (P1-6: must preserve run2 incremental bytes!).
              activeRun = 3;
              throw new Error("ETIMEDOUT: simulated drop during resume");
            }
          }
          if (method === "readChunk" && activeRun === 3) {
            readLengthsRun2.push((input as HostRpcInput<"readChunk">).lengthBytes);
          }
          return pair.hostClient.call(method, input, options);
        },
      };

      let fakeClockMs = 1_700_000_000_000;
      const coordinator = new TransferCoordinator({
        store,
        transport: new BbHostRpcTransport({
          rpcClient: faultClient,
          sleep: async () => {},
          now: () => {
            fakeClockMs += 1;
            return fakeClockMs;
          },
        }),
        hostClient: faultClient,
        policyGate: new PolicyGate(),
        settingsProvider: () =>
          makeSettings({
            throttleProfile: "auto",
            wireGuardMb: 20,
            meteredWireGuardMb: 20,
            allowedCloneRoots: [cloneRoot],
          }),
        pollIntervalMs: 10,
      });

      const run1 = await coordinator.executeSync({
        direction: "pull",
        mode: "commits",
        destination: "isolated_ref",
        sourceHostId: "host_alpha",
        sourceRepoPath: srcRepo,
        targetHostId: "host_beta",
        targetRepoPath: dstRepo,
        sourceBranch: "main",
        caller: "agent",
      });
      assert.equal(run1.status, "paused", run1.message);
      assert.ok(run1.job);
      assert.equal(readLengthsRun1[0], 512 * 1024);

      const pausedDir = path.join(pair.dstData, "transfers", run1.job.jobId);
      assert.equal(existsSync(pausedDir), true);

      // P1-1: host.dispose() must NOT delete paused transfer artifacts; restart target worker to simulate 5-min idle cycle.
      await pair.dstHarness.experimental_dispose();
      assert.equal(existsSync(pausedDir), true);
      pair.restartDstHarness();

      // Run 2: resume with `relay-safe` -> fails at chunk #2, must log incremental bytes!
      activeRun = 2;
      const run2 = await coordinator.resumeJob(run1.job.jobId, { profile: "relay-safe" });
      assert.equal(run2.status, "paused");
      assert.ok(
        readLengthsRun2[0]! >= DEFAULT_WAN_CHUNK_BYTES &&
          readLengthsRun2[0]! <= MAX_WAN_CHUNK_BYTES,
        `expected resumed chunk in [128K, 256K], got ${readLengthsRun2[0]}`,
      );
      assert.ok(
        (run2.job?.rawBytes ?? 0) > (run1.job?.rawBytes ?? 0),
        "resumeJob failure must preserve incremental rawBytes from run 2",
      );

      // Run 3: finish resume!
      const run3 = await coordinator.resumeJob(run1.job.jobId, { profile: "relay-safe" });
      assert.equal(run3.status, "completed", run3.message);
      assert.ok(run3.job);

      const ledger = store.getTrafficLedgerSummary(30);
      assert.equal(ledger.totalJobs, 3);
      assert.equal(ledger.totalRawBytes, run3.job.rawBytes);
      assert.equal(ledger.totalWireBytes, run3.job.wireBytesTransferred);

      // P2: sourceBranch === "HEAD" and unborn HEAD must succeed cleanly without refs/heads/HEAD or fatal errors.
      const unbornDir = makeTempDir("gw-unborn-");
      initRepo(unbornDir);
      const unbornRes = await coordinator.executeSync({
        direction: "pull",
        mode: "commits",
        destination: "isolated_ref",
        sourceHostId: "host_alpha",
        sourceRepoPath: unbornDir,
        targetHostId: "host_beta",
        targetRepoPath: dstRepo,
        sourceBranch: "HEAD",
        caller: "agent",
      });
      assert.equal(unbornRes.status, "noop", unbornRes.message);

      // After run3 landed the commit in dstRepo's refs/gangway/*, estimateTransfer accurately reports 0 pending commits.
      const headEst = await coordinator.estimateTransfer({
        sourceHostId: "host_alpha",
        sourceRepoPath: srcRepo,
        targetHostId: "host_beta",
        targetRepoPath: dstRepo,
        mode: "commits",
        sourceBranch: "HEAD",
      });
      assert.equal(headEst.commitCount, 0);
      assert.equal(headEst.rawBytes, 0);

      // Verify ActiveInputBudgetLimiter.onAbort calls drain() (P2).
      const limiter = new ActiveInputBudgetLimiter(100);
      const releaseHeld = await limiter.acquire(50);
      const bigAbort = new AbortController();
      const bigWaiter = limiter.acquire(80, bigAbort.signal);
      const smallWaiter = limiter.acquire(50);
      bigAbort.abort(new Error("cancelled big waiter"));
      await assert.rejects(() => bigWaiter, /cancelled big waiter/);
      const releaseSmall = await smallWaiter;
      releaseSmall();
      releaseHeld();
      assert.equal(limiter.getInUseBytes(), 0);
    } finally {
      await pair.dispose();
      close();
    }
  });

  it("R2 P1-3: executeSync with default isolated_worktree + directOverwrite applies directly over dirty target without CONFLICT_CAS", async () => {
    const srcRepo = makeTempDir("gw-r2-dir-src-");
    const dstRepo = makeTempDir("gw-r2-dir-dst-");
    initRepo(srcRepo);
    commitFile(srcRepo, "app.ts", "export const v = 1;\n", "initial");

    rmSync(dstRepo, { recursive: true, force: true });
    git(path.dirname(dstRepo), ["clone", srcRepo, dstRepo]);

    // Dirty BOTH source (v = 2) and target (v = 0). If executeSync wrongly passed
    // baseRef: "HEAD" to collectFileManifest, target hash would mismatch disk (v = 0)
    // and applyFileDelta would fail with CONFLICT_CAS.
    writeFileSync(path.join(srcRepo, "app.ts"), "export const v = 2;\n");
    writeFileSync(path.join(dstRepo, "app.ts"), "export const v = 0;\n");

    const pair = createHarnessPair();
    const { store, close } = createStoreWithDriver("better-sqlite3");
    try {
      const coordinator = new TransferCoordinator({
        store,
        transport: new BbHostRpcTransport({ rpcClient: pair.hostClient, sleep: async () => {} }),
        hostClient: pair.hostClient,
        policyGate: new PolicyGate(),
        settingsProvider: () => makeSettings(),
        pollIntervalMs: 10,
      });

      const res = await coordinator.executeSync({
        direction: "pull",
        mode: "files",
        destination: "isolated_worktree",
        directOverwrite: true,
        approvalAlreadyGranted: true,
        sourceHostId: "host_alpha",
        sourceRepoPath: srcRepo,
        targetHostId: "host_beta",
        targetRepoPath: dstRepo,
        caller: "cli",
      });

      assert.equal(res.status, "completed", res.message);
      assert.equal(res.job?.destination, "direct_worktree");
      assert.equal(readFileSync(path.join(dstRepo, "app.ts"), "utf8"), "export const v = 2;\n");
    } finally {
      await pair.dispose();
      close();
    }
  });
});
