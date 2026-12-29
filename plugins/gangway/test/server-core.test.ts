import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { describe, it } from "node:test";
import {
  ensureTransfersDir,
  getSourceArtifactPath,
  probeHttpRelay,
  pullChunkHttp,
  pushChunkHttp,
} from "../src/host/transfer-store.ts";
import {
  APPROVAL_SUMMARY_MAX_BYTES,
  DEFAULT_IGNORE_GLOBS,
  DEFAULT_LAN_CHUNK_BYTES,
  DEFAULT_MAX_FILE_MB,
  DEFAULT_WAN_CHUNK_BYTES,
  DEFAULT_WIRE_GUARD_MB,
  MAX_LAN_CHUNK_BYTES,
  MAX_WAN_CHUNK_BYTES,
  METERED_WIRE_GUARD_MB,
  MIB,
  normalizeRemoteUrl,
} from "../src/shared/policy-rules.ts";
import type {
  GangwaySettingsSnapshot,
  HostCapabilities,
  RepoInstance,
  WorkingFileEntry,
} from "../src/shared/types.ts";
import { ApprovalBridge, buildApprovalSummary } from "../src/server/policy/approval.ts";
import { classifyError } from "../src/server/policy/error-classifier.ts";
import { PolicyGate } from "../src/server/policy/gate.ts";
import {
  applyGangwayMigrations,
  buildRepoInstanceId,
  GangwayStore,
  type SqliteDatabase,
  writeSpillFile,
} from "../src/server/storage.ts";
import { matchPeerRepos } from "../src/server/topology/fingerprint.ts";
import { TopologyRegistry } from "../src/server/topology/registry.ts";
import {
  BinaryRelayHub,
  RELAY_CHUNK_PATH,
  RELAY_PROBE_PATH,
} from "../src/server/transfer/binary-relay.ts";
import {
  AdaptiveCongestionController,
  computeCallTimeoutMs,
  MIN_AIMD_RATE_BPS,
  negotiateEncoding,
} from "../src/server/transfer/congestion.ts";
import { TransferCoordinator } from "../src/server/transfer/coordinator.ts";
import {
  ActiveInputBudgetLimiter,
  BbHostRpcTransport,
  type HostRpcClient,
  type HostRpcInput,
  type HostRpcMethodName,
  type HostRpcOutput,
  HttpBinaryRelayTransport,
  selectTransport,
} from "../src/server/transfer/transport.ts";

function sha256Hex(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

function defaultSettings(overrides: Partial<GangwaySettingsSnapshot> = {}): GangwaySettingsSnapshot {
  return {
    throttleProfile: "auto",
    wireGuardMb: DEFAULT_WIRE_GUARD_MB,
    meteredWireGuardMb: METERED_WIRE_GUARD_MB,
    maxFileMb: DEFAULT_MAX_FILE_MB,
    defaultIgnoreGlobs: DEFAULT_IGNORE_GLOBS,
    allowedCloneRoots: ["/repos"],
    ...overrides,
  };
}

function makeCaps(overrides: Partial<HostCapabilities> = {}): HostCapabilities {
  return {
    nodeVersion: "v24.0.0",
    platform: "darwin",
    arch: "arm64",
    supportedEncodings: ["zstd", "gzip", "identity"],
    gitVersion: "2.48.0",
    maxChunkBytes: MAX_LAN_CHUNK_BYTES,
    ...overrides,
  };
}

function makeRepoInstance(
  hostId: string,
  repoPath: string,
  overrides: {
    roots?: string[];
    remote?: string | null;
    displayName?: string;
    headSha?: string | null;
    currentBranch?: string | null;
    dirtyCount?: number;
    stale?: boolean;
  } = {},
): RepoInstance {
  return {
    instanceId: buildRepoInstanceId(hostId, repoPath),
    hostId,
    repoPath,
    displayName: overrides.displayName ?? "acme-app",
    managedEnvironmentId: null,
    projectId: null,
    fingerprint: {
      rootCommitShas: overrides.roots ?? ["aaaaaaa1111111"],
      normalizedRemoteUrl: overrides.remote ?? null,
      isShallow: false,
      dietMode: false,
      headSha: overrides.headSha ?? "bbbbbbb2222222",
      currentBranch: overrides.currentBranch ?? "main",
      defaultBranch: "main",
    },
    dirtyCount: overrides.dirtyCount ?? 0,
    untrackedCount: 0,
    lastScannedAtMs: 1_700_000_000_000,
    stale: overrides.stale ?? false,
  };
}

function createMemoryStore(nowFn?: () => number): { db: SqliteDatabase & { close(): void }; store: GangwayStore } {
  const raw = new DatabaseSync(":memory:");
  const db: SqliteDatabase & { close(): void } = {
    exec: (source) => raw.exec(source),
    prepare: (source) => {
      const stmt = raw.prepare(source);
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
    close: () => raw.close(),
  };
  const store = new GangwayStore(db, { now: nowFn });
  return { db, store };
}

describe("GangwayStore & SQLite migrations", () => {
  it("runs append-only migrations idempotently and supports all CRUD tables", () => {
    const now = 1_700_000_000_000;
    const { db, store } = createMemoryStore(() => now);
    // Re-running migrations is safe and idempotent.
    applyGangwayMigrations(db);

    const machine = store.updateMachineConfig({
      hostId: "host_alpha",
      label: "Alpha",
      role: "primary",
      allowedCloneRoots: ["/repos/acme"],
      metered: false,
    });
    assert.equal(machine.role, "primary");
    assert.deepEqual(machine.allowedCloneRoots, ["/repos/acme"]);

    const updated = store.updateMachineRuntime({
      hostId: "host_alpha",
      online: true,
      rttMs: 8.5,
      capabilities: makeCaps(),
    });
    assert.equal(updated.online, true);
    assert.equal(updated.rttMs, 8.5);
    assert.deepEqual(updated.allowedCloneRoots, ["/repos/acme"]);

    const instA = makeRepoInstance("host_alpha", "/repos/acme-app");
    const instB = makeRepoInstance("host_beta", "/repos/acme-app");
    store.upsertRepoInstances([instA, instB]);
    assert.equal(store.listRepoInstances().length, 2);
    assert.equal(store.markHostReposStale("host_beta"), 1);
    assert.equal(store.getRepoInstance("host_beta", "/repos/acme-app")?.stale, true);

    const link = store.addManualRepoLink({
      repoKey: "manual:acme-app",
      instanceAId: instB.instanceId,
      instanceBId: instA.instanceId,
    });
    assert.ok(store.findManualLinkForPair(instA.instanceId, instB.instanceId));
    assert.equal(store.removeManualRepoLink(link.linkId), true);

    // Authoritative thread_peer_bindings
    const binding = store.setThreadPeerBinding({
      threadId: "thr_sample0001",
      repoKey: "repo:root-aaaaaaa11111",
      peerHostId: "host_beta",
      peerRepoPath: "/repos/acme-app",
      peerBranch: "feat/sync",
      sticky: true,
    });
    assert.equal(binding.sticky, true);
    assert.equal(store.getThreadPeerBinding("thr_sample0001")?.peerHostId, "host_beta");
    assert.equal(store.deleteThreadPeerBinding("thr_sample0001"), true);

    // Managed worktrees
    store.upsertWorktree({
      worktreeId: "wt_001",
      jobId: "job_001",
      hostId: "host_beta",
      repoPath: "/repos/acme-app",
      worktreePath: "/var/data/gangway/worktrees/wt_001",
      refName: "refs/gangway/host_alpha/main",
      headSha: "ccccccc3333333",
      createdAtMs: now,
      managedByGangway: true,
    });
    assert.equal(store.listWorktrees({ hostId: "host_beta" }).length, 1);
    assert.equal(store.deleteWorktree("wt_001"), true);

    // Job + chunk bitmap
    store.createSyncJob({
      jobId: "job_001",
      direction: "pull",
      mode: "commits",
      destination: "isolated_ref",
      sourceHostId: "host_alpha",
      sourceRepoPath: "/repos/acme-app",
      targetHostId: "host_beta",
      targetRepoPath: "/repos/acme-app",
      sourceBranch: "main",
      targetRef: "refs/gangway/host_alpha/main",
      worktreePath: null,
      phase: "paused",
      encoding: "zstd",
      chunkSizeBytes: DEFAULT_WAN_CHUNK_BYTES,
      totalChunks: 2,
      completedChunks: 1,
      rawBytes: 1000,
      wireBytesTransferred: 1334,
      errorCategory: "offline",
      errorMessage: "peer offline",
      createdAtMs: now,
      updatedAtMs: now,
      completedAtMs: null,
    });
    assert.deepEqual(store.listActiveOrPausedJobIds(), ["job_001"]);
    store.upsertJobChunks([
      {
        jobId: "job_001",
        artifactKind: "bundle",
        chunkIndex: 0,
        offsetBytes: 0,
        lengthBytes: 512,
        chunkSha256: null,
        completed: false,
      },
      {
        jobId: "job_001",
        artifactKind: "bundle",
        chunkIndex: 1,
        offsetBytes: 512,
        lengthBytes: 488,
        chunkSha256: null,
        completed: false,
      },
    ]);
    store.markJobChunkCompleted("job_001", "bundle", 0, "a".repeat(64));
    assert.deepEqual([...store.getCompletedChunkSet("job_001", "bundle")], [0]);

    // Approval decisions
    store.recordApprovalPending({
      requestId: "appr_001",
      threadId: "thr_sample0001",
      jobId: "job_001",
      action: "transfer",
      summaryJson: JSON.stringify({ requestId: "appr_001" }),
    });
    store.recordApprovalDecision({
      requestId: "appr_001",
      threadId: "thr_sample0001",
      jobId: "job_001",
      action: "transfer",
      outcome: "approved",
      summaryJson: JSON.stringify({ requestId: "appr_001" }),
      decidedValueJson: JSON.stringify({ approved: true }),
    });
    assert.equal(store.getApprovalDecision("appr_001")?.outcome, "approved");
    assert.equal(store.listApprovalDecisions({ threadId: "thr_sample0001" }).length, 1);

    db.close();
  });

  it("aggregates rolling 30-day traffic ledger and excludes older entries", () => {
    const dayMs = 24 * 60 * 60 * 1000;
    const now = 1_700_000_000_000;
    const { db, store } = createMemoryStore(() => now);

    store.recordTraffic({
      jobId: "job_old",
      sourceHostId: "host_alpha",
      targetHostId: "host_beta",
      mode: "commits",
      encoding: "zstd",
      doubleHop: false,
      rawBytes: 9000,
      wireBytes: 9000,
      durationMs: 100,
      recordedAtMs: now - 31 * dayMs,
    });
    store.recordTraffic({
      jobId: "job_recent_1",
      sourceHostId: "host_alpha",
      targetHostId: "host_beta",
      mode: "files",
      encoding: "zstd",
      doubleHop: true,
      rawBytes: 1000,
      wireBytes: 600,
      durationMs: 80,
      recordedAtMs: now - 2 * dayMs,
    });
    store.recordTraffic({
      jobId: "job_recent_2",
      sourceHostId: "host_alpha",
      targetHostId: "host_beta",
      mode: "commits",
      encoding: "gzip",
      doubleHop: false,
      rawBytes: 500,
      wireBytes: 700,
      durationMs: 50,
      recordedAtMs: now - dayMs,
    });

    const summary = store.getTrafficLedgerSummary(30, 50, now);
    assert.equal(summary.totalJobs, 2);
    assert.equal(summary.totalRawBytes, 1500);
    assert.equal(summary.totalWireBytes, 1300);
    assert.equal(summary.savedBytes, 200);
    assert.equal(summary.byHostPair.length, 1);
    assert.equal(summary.byHostPair[0]?.jobCount, 2);
    assert.equal(summary.recentEntries.length, 2);
    assert.equal(summary.recentEntries[0]?.jobId, "job_recent_2");

    db.close();
  });

  it("writes spill files atomically and prunes oldest files past 40", () => {
    const tempDir = mkdtempSync(path.join(tmpdir(), "gangway-spill-"));
    try {
      const baseMs = 1_700_000_000_000;
      for (let i = 0; i < 45; i += 1) {
        const res = writeSpillFile(tempDir, {
          prefix: `diff-${i}`,
          extension: "patch",
          content: `payload-${i}`,
          nowMs: baseMs + i,
        });
        assert.equal(readFileSync(res.filePath, "utf8"), `payload-${i}`);
      }
      const files = readdirSync(path.join(tempDir, "spills")).filter(
        (n) => !n.startsWith(".tmp-"),
      );
      assert.equal(files.length, 40);
      assert.ok(files.some((f) => f.includes("diff-44")));
      assert.ok(!files.some((f) => f.includes("diff-0-")));
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe("Composite fingerprint pairing", () => {
  it("normalizes SSH and HTTPS remotes identically", () => {
    assert.equal(
      normalizeRemoteUrl("git@github.com:Example-Org/Acme-App.git"),
      "github.com/example-org/acme-app",
    );
    assert.equal(
      normalizeRemoteUrl("https://github.com/example-org/acme-app/"),
      "github.com/example-org/acme-app",
    );
    assert.equal(
      normalizeRemoteUrl("ssh://git@github.com:22/example-org/acme-app.git"),
      "github.com/example-org/acme-app",
    );
    assert.equal(normalizeRemoteUrl("file:///repos/acme-app"), null);
  });

  it("refuses auto-pair on shared root commit when remotes disagree (returns ambiguous)", () => {
    const a = makeRepoInstance("host_alpha", "/repos/template-a", {
      roots: ["deadbeef1111111"],
      remote: "git@github.com:org-a/app-one.git",
    });
    const b = makeRepoInstance("host_beta", "/repos/template-b", {
      roots: ["deadbeef1111111"],
      remote: "https://github.com/org-b/app-two.git",
    });

    const matches = matchPeerRepos([a, b]);
    assert.equal(matches.length, 1);
    assert.equal(matches[0]?.status, "ambiguous");
    assert.equal(matches[0]?.manualLinkId, null);
    assert.equal(matches[0]?.instances.length, 2);
  });

  it("matches manually linked repos even when remotes disagree", () => {
    const a = makeRepoInstance("host_alpha", "/repos/app-a", {
      roots: ["deadbeef1111111"],
      remote: "https://github.com/org-a/one.git",
    });
    const b = makeRepoInstance("host_beta", "/repos/app-b", {
      roots: ["deadbeef1111111"],
      remote: "https://github.com/org-b/two.git",
    });
    const { db, store } = createMemoryStore();
    const link = store.addManualRepoLink({
      repoKey: "manual:linked-pair",
      instanceAId: a.instanceId,
      instanceBId: b.instanceId,
    });
    const matches = matchPeerRepos([a, b], [link]);
    assert.equal(matches.length, 1);
    assert.equal(matches[0]?.status, "matched");
    assert.equal(matches[0]?.manualLinkId, link.linkId);
    db.close();
  });

  it("matches multi-root intersection without conflict and unborn repos with same remote", () => {
    const multiA = makeRepoInstance("host_alpha", "/repos/acme-app", {
      roots: ["1111111aaaaaaa", "2222222bbbbbbb"],
      remote: null,
    });
    const multiB = makeRepoInstance("host_beta", "/repos/acme-app", {
      roots: ["2222222bbbbbbb", "3333333ccccccc"],
      remote: "git@github.com:example/acme-app.git",
    });
    const unbornA = makeRepoInstance("host_alpha", "/repos/empty-app", {
      roots: [],
      remote: "git@github.com:example/empty-app.git",
      headSha: null,
    });
    const unbornB = makeRepoInstance("host_beta", "/repos/empty-app", {
      roots: [],
      remote: "https://github.com/example/empty-app.git",
      headSha: null,
    });
    const solo = makeRepoInstance("host_alpha", "/repos/solo-app", {
      roots: ["9999999fffffff"],
      remote: null,
    });

    const matches = matchPeerRepos([multiA, multiB, unbornA, unbornB, solo]);
    assert.equal(matches.filter((m) => m.status === "matched").length, 2);
    assert.equal(matches.filter((m) => m.status === "unmatched").length, 1);
    assert.equal(matches.find((m) => m.status === "unmatched")?.instances[0]?.repoPath, "/repos/solo-app");
  });

  it("keeps single-host clones unmatched without a second host", () => {
    const a1 = makeRepoInstance("host_alpha", "/repos/acme-a", {
      roots: ["1111111aaaaaaa"],
    });
    const a2 = makeRepoInstance("host_alpha", "/repos/acme-b", {
      roots: ["1111111aaaaaaa"],
    });
    const matches = matchPeerRepos([a1, a2]);
    assert.equal(matches.length, 1);
    assert.equal(matches[0]?.status, "unmatched");
  });
});

describe("TopologyRegistry SWR single-flight & 3s timeout", () => {
  it("coalesces concurrent probes, caches for 15s TTL, and invalidates targeted repo", async () => {
    let clock = 1_700_000_000_000;
    const { db, store } = createMemoryStore(() => clock);
    let inspectCalls = 0;

    const registry = new TopologyRegistry({
      store,
      hostClient: {
        async call<M extends "probeCapabilities" | "scanRepos" | "inspectRepo">(
          method: M,
          input: HostRpcInput<M>,
        ): Promise<HostRpcOutput<M>> {
          if (method === "probeCapabilities") {
            return makeCaps() as HostRpcOutput<M>;
          }
          if (method === "inspectRepo") {
            inspectCalls += 1;
            await new Promise((r) => setTimeout(r, 25));
            return {
              repo: {
                repoPath: (input as { repoPath: string }).repoPath,
                displayName: "acme-app",
                fingerprint: {
                  rootCommitShas: ["aaaaaaa1111111"],
                  normalizedRemoteUrl: null,
                  isShallow: false,
                  dietMode: false,
                  headSha: "bbbbbbb2222222",
                  currentBranch: "main",
                  defaultBranch: "main",
                },
                dirtyCount: 1,
                untrackedCount: 0,
                scannedAtMs: clock,
              },
              refs: [],
              haveShas: [],
            } as HostRpcOutput<M>;
          }
          return { repos: [], truncated: false } as HostRpcOutput<M>;
        },
      },
      options: { ttlMs: 15_000, remoteTimeoutMs: 3_000, now: () => clock },
    });

    const [r1, r2, r3] = await Promise.all([
      registry.inspectRepo({ hostId: "host_alpha", repoPath: "/repos/acme-app" }),
      registry.inspectRepo({ hostId: "host_alpha", repoPath: "/repos/acme-app" }),
      registry.inspectRepo({ hostId: "host_alpha", repoPath: "/repos/acme-app" }),
    ]);
    assert.equal(inspectCalls, 1);
    assert.equal(r1.stale, false);
    assert.equal(r2.instance?.instanceId, r3.instance?.instanceId);

    // Within 15s TTL -> served from cache.
    clock += 10_000;
    await registry.inspectRepo({ hostId: "host_alpha", repoPath: "/repos/acme-app" });
    assert.equal(inspectCalls, 1);

    // Targeted invalidation forces next call to re-probe.
    registry.handleRepoChanged("host_alpha", "/repos/acme-app");
    await registry.inspectRepo({ hostId: "host_alpha", repoPath: "/repos/acme-app" });
    assert.equal(inspectCalls, 2);

    db.close();
  });

  it("falls back to cached SQLite repo marked stale: true on remote timeout", async () => {
    const { db, store } = createMemoryStore();
    store.upsertRepoInstance(
      makeRepoInstance("host_beta", "/repos/acme-app", {
        stale: false,
        dirtyCount: 3,
      }),
    );

    const registry = new TopologyRegistry({
      store,
      hostClient: {
        async call(_method, _input, options) {
          await new Promise<void>((_, reject) => {
            const t = setTimeout(() => reject(new Error("late")), 5_000);
            options.signal?.addEventListener("abort", () => {
              clearTimeout(t);
              reject(options.signal?.reason ?? new Error("aborted"));
            });
          });
          throw new Error("unreachable");
        },
      },
      options: { ttlMs: 15_000, remoteTimeoutMs: 50 },
    });

    const result = await registry.inspectRepo({
      hostId: "host_beta",
      repoPath: "/repos/acme-app",
    });
    assert.equal(result.stale, true);
    assert.equal(result.instance?.dirtyCount, 3);
    assert.equal(result.instance?.stale, true);
    assert.equal(store.getMachine("host_beta")?.online, false);

    db.close();
  });

  it("probes capabilities, caps inspectRepo concurrency at 4, and keeps host online on single repo failure", async () => {
    const { db, store } = createMemoryStore();
    let inFlight = 0;
    let maxInFlight = 0;
    let probeCapsCalls = 0;

    const repoPaths = Array.from({ length: 8 }, (_, i) => `/repos/app-${i}`);
    const registry = new TopologyRegistry({
      store,
      sdk: {
        async listHosts() {
          return [{ id: "host_alpha", name: "Alpha", connected: true }];
        },
        async discoverRepos() {
          return {
            repos: repoPaths.map((p, i) => ({
              path: p,
              name: `app-${i}`,
              originUrl: null,
              projectId: null,
            })),
          };
        },
      },
      hostClient: {
        async call<M extends "probeCapabilities" | "scanRepos" | "inspectRepo">(
          method: M,
          input: HostRpcInput<M>,
        ): Promise<HostRpcOutput<M>> {
          if (method === "probeCapabilities") {
            probeCapsCalls += 1;
            return makeCaps({ supportedEncodings: ["zstd", "gzip", "identity"] }) as HostRpcOutput<M>;
          }
          if (method === "inspectRepo") {
            const repoPath = (input as { repoPath: string }).repoPath;
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            await new Promise((r) => setTimeout(r, 10));
            inFlight -= 1;
            if (repoPath === "/repos/app-3") {
              throw new Error("simulated unreadable repo");
            }
            return {
              repo: {
                repoPath,
                displayName: path.basename(repoPath),
                fingerprint: {
                  rootCommitShas: [`aaaaaaa${repoPath.slice(-1)}111111`],
                  normalizedRemoteUrl: null,
                  isShallow: false,
                  dietMode: false,
                  headSha: "bbbbbbb2222222",
                  currentBranch: "main",
                  defaultBranch: "main",
                },
                dirtyCount: 0,
                untrackedCount: 0,
                scannedAtMs: 1_700_000_000_000,
              },
              refs: [],
              haveShas: [],
            } as HostRpcOutput<M>;
          }
          return { repos: [], truncated: false } as HostRpcOutput<M>;
        },
      },
      options: { ttlMs: 15_000, remoteTimeoutMs: 3_000 },
    });

    const snapshot = await registry.getTopology({ forceRefresh: true });
    assert.equal(probeCapsCalls, 1);
    assert.ok(maxInFlight <= 4, `Expected inspectRepo concurrency <= 4, got ${maxInFlight}`);
    const alpha = snapshot.machines.find((m) => m.hostId === "host_alpha");
    assert.ok(alpha);
    assert.equal(alpha.online, true);
    assert.deepEqual(alpha.capabilities?.supportedEncodings, ["zstd", "gzip", "identity"]);
    assert.equal(snapshot.stale, true);
    assert.equal(snapshot.repos.length, 7);

    db.close();
  });
});

describe("AdaptiveCongestionController & encoding negotiation", () => {
  it("negotiates zstd -> gzip -> identity correctly", () => {
    assert.equal(
      negotiateEncoding(
        makeCaps({ supportedEncodings: ["zstd", "gzip", "identity"] }),
        makeCaps({ supportedEncodings: ["zstd", "gzip", "identity"] }),
      ),
      "zstd",
    );
    assert.equal(
      negotiateEncoding(
        makeCaps({ supportedEncodings: ["zstd", "gzip", "identity"] }),
        makeCaps({ supportedEncodings: ["gzip", "identity"] }),
      ),
      "gzip",
    );
    assert.equal(
      negotiateEncoding(
        makeCaps({ supportedEncodings: ["identity"] }),
        makeCaps({ supportedEncodings: ["zstd", "gzip", "identity"] }),
      ),
      "identity",
    );
  });

  it("never throttles Fast Lane (<128 KiB) and clamps timeoutMs to [120s, 300s]", () => {
    const ctrl = new AdaptiveCongestionController({ profile: "relay-safe", doubleHop: true });
    const fast = ctrl.getPlan(64 * 1024);
    assert.equal(fast.lane, "fast");
    assert.equal(fast.unthrottled, true);
    assert.equal(fast.interChunkDelayMs, 0);
    assert.ok(fast.timeoutMs >= 120_000 && fast.timeoutMs <= 300_000);

    assert.equal(computeCallTimeoutMs(100, 10_000_000), 120_000);
    assert.equal(computeCallTimeoutMs(100_000_000, 100_000), 300_000);
  });

  it("runs unthrottled 512K-1M on fast LAN and steps down to 128-256K with AIMD on RTT spike", () => {
    const ctrl = new AdaptiveCongestionController({ profile: "auto", doubleHop: true });
    ctrl.recordProbe({ rttMs: 5, throughputBps: 10 * MIB });
    const lanPlan = ctrl.getPlan(4 * MIB);
    assert.equal(lanPlan.unthrottled, true);
    assert.ok(lanPlan.chunkSizeBytes >= DEFAULT_LAN_CHUNK_BYTES);
    assert.ok(lanPlan.chunkSizeBytes <= MAX_LAN_CHUNK_BYTES);
    assert.equal(lanPlan.inFlight, 2);

    // Inject RTT spike (> 1.8x baseline and >= 15ms) over ~5 Mbps link.
    ctrl.recordChunkSample({
      rawBytes: 512 * 1024,
      wireBytes: 680 * 1024,
      rttMs: 120,
      durationMs: 1000,
    });
    const wanPlan = ctrl.getPlan(4 * MIB);
    assert.equal(wanPlan.unthrottled, false);
    assert.equal(wanPlan.inFlight, 1);
    assert.ok(wanPlan.chunkSizeBytes >= DEFAULT_WAN_CHUNK_BYTES);
    assert.ok(wanPlan.chunkSizeBytes <= MAX_WAN_CHUNK_BYTES);
    assert.ok(wanPlan.pipeBudgetBps !== null && wanPlan.pipeBudgetBps >= MIN_AIMD_RATE_BPS);
    // Double-hop halves effective rate.
    assert.equal(wanPlan.effectiveRateBps, Math.floor(wanPlan.pipeBudgetBps! / 2));
    assert.ok(wanPlan.interChunkDelayMs > 0);
    assert.ok(wanPlan.timeoutMs >= 120_000 && wanPlan.timeoutMs <= 300_000);

    // Repeated failures floor AIMD budget at 128 KB/s.
    for (let i = 0; i < 6; i += 1) {
      ctrl.recordChunkSample({
        rawBytes: 128 * 1024,
        wireBytes: 0,
        rttMs: 250,
        durationMs: 500,
        failed: true,
      });
    }
    assert.equal(ctrl.getPlan(4 * MIB).pipeBudgetBps, MIN_AIMD_RATE_BPS);

    // Explicit metered-cellular profile carries 5 MiB soft confirmation.
    const metered = new AdaptiveCongestionController({ profile: "metered-cellular" });
    assert.equal(metered.getPlan(2 * MIB).meteredSoftConfirmBytes, 5 * MIB);

    // Explicit lan-fast remains unthrottled even under elevated RTT.
    const lanFast = new AdaptiveCongestionController({ profile: "lan-fast" });
    lanFast.recordChunkSample({
      rawBytes: 512 * 1024,
      wireBytes: 512 * 1024,
      rttMs: 80,
      durationMs: 200,
    });
    assert.equal(lanFast.getPlan(4 * MIB).unthrottled, true);
  });
});

describe("TransferCoordinator end-to-end (in-memory dual HostRPC)", () => {
  it("supports chunked resume skipping completed & alreadyPresent chunks with zero retransmission", async () => {
    const { db, store } = createMemoryStore();
    const totalPayload = Buffer.alloc(400 * 1024); // 400 KiB -> multiple 128 KiB chunks
    for (let i = 0; i < totalPayload.byteLength; i += 1) {
      totalPayload[i] = i % 251;
    }
    const bundleSha = sha256Hex(totalPayload);

    const targetChunks = new Map<number, Buffer>();
    let failChunkIndexOnce = 1;
    let chunk0ReadCount = 0;
    let chunk0WriteCount = 0;
    let chunk1AlreadyPresentSeen = false;
    let lastCleanupPreserve: string[] = [];
    const appliedBundles: Array<{ targetRef: string; expectedOldSha: string | null }> = [];

    const rpcClient: HostRpcClient = {
      async call<M extends HostRpcMethodName>(
        method: M,
        input: HostRpcInput<M>,
        options: { hostId: string },
      ): Promise<HostRpcOutput<M>> {
        if (method === "probeCapabilities") {
          return makeCaps() as HostRpcOutput<M>;
        }
        if (method === "inspectRepo") {
          const isSrc = options.hostId === "host_alpha";
          return {
            repo: {
              repoPath: "/repos/acme-app",
              displayName: "acme-app",
              fingerprint: {
                rootCommitShas: ["aaaaaaa1111111"],
                normalizedRemoteUrl: null,
                isShallow: false,
                dietMode: false,
                headSha: isSrc ? "bbbbbbb2222222" : "aaaaaaa1111111",
                currentBranch: "main",
                defaultBranch: "main",
              },
              dirtyCount: 0,
              untrackedCount: 0,
              scannedAtMs: 1_700_000_000_000,
            },
            refs: [],
            haveShas: isSrc ? ["aaaaaaa1111111", "bbbbbbb2222222"] : ["aaaaaaa1111111"],
          } as HostRpcOutput<M>;
        }
        if (method === "startBundleJob") {
          return {
            jobId: (input as HostRpcInput<"startBundleJob">).jobId,
            phase: "packing",
            bundlePath: "/tmp/bundle.pack",
            rawBytes: totalPayload.byteLength,
            empty: false,
          } as HostRpcOutput<M>;
        }
        if (method === "bundleJobStatus") {
          return {
            jobId: (input as HostRpcInput<"bundleJobStatus">).jobId,
            phase: "completed",
            rawBytes: totalPayload.byteLength,
            bundleSha256: bundleSha,
            empty: false,
            errorMessage: null,
            updatedAtMs: Date.now(),
          } as HostRpcOutput<M>;
        }
        if (method === "readChunk") {
          const req = input as HostRpcInput<"readChunk">;
          if (req.chunkIndex === 0) chunk0ReadCount += 1;
          const slice = totalPayload.subarray(req.offsetBytes, req.offsetBytes + req.lengthBytes);
          return {
            jobId: req.jobId,
            chunkIndex: req.chunkIndex,
            byteLength: slice.byteLength,
            chunkSha256: sha256Hex(slice),
            payloadBase64: slice.toString("base64"),
            eof: req.offsetBytes + req.lengthBytes >= totalPayload.byteLength,
          } as HostRpcOutput<M>;
        }
        if (method === "writeChunk") {
          const req = input as HostRpcInput<"writeChunk">;
          if (req.chunkIndex === 0) chunk0WriteCount += 1;
          if (req.chunkIndex === failChunkIndexOnce) {
            failChunkIndexOnce = -1;
            // Simulate response lost AFTER target already persisted chunk #1!
            targetChunks.set(req.chunkIndex, Buffer.from(req.payloadBase64, "base64"));
            throw new Error("ETIMEDOUT: connection dropped after target write");
          }
          const alreadyPresent = targetChunks.has(req.chunkIndex);
          if (req.chunkIndex === 1 && alreadyPresent) {
            chunk1AlreadyPresentSeen = true;
          }
          if (!alreadyPresent) {
            targetChunks.set(req.chunkIndex, Buffer.from(req.payloadBase64, "base64"));
          }
          return {
            jobId: req.jobId,
            chunkIndex: req.chunkIndex,
            accepted: true,
            alreadyPresent,
            completedChunks: targetChunks.size,
          } as HostRpcOutput<M>;
        }
        if (method === "applyBundle") {
          const req = input as HostRpcInput<"applyBundle">;
          const reassembled = Buffer.concat(
            [...targetChunks.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1]),
          );
          assert.equal(sha256Hex(reassembled), req.expectedBundleSha256);
          for (const upd of req.refUpdates) {
            appliedBundles.push({
              targetRef: upd.targetRef,
              expectedOldSha: upd.expectedOldSha,
            });
          }
          return {
            jobId: req.jobId,
            appliedRefs: req.refUpdates.map((u) => ({
              targetRef: u.targetRef,
              newSha: "bbbbbbb2222222",
            })),
            empty: false,
          } as HostRpcOutput<M>;
        }
        if (method === "cleanupTransfers") {
          lastCleanupPreserve = (input as HostRpcInput<"cleanupTransfers">).preserveJobIds;
          return { removedCount: 0, reclaimedBytes: 0 } as HostRpcOutput<M>;
        }
        throw new Error(`Unexpected RPC call: ${method}`);
      },
    };

    const transport = new BbHostRpcTransport({
      rpcClient,
      sleep: async () => {},
    });
    const coordinator = new TransferCoordinator({
      store,
      transport,
      hostClient: rpcClient,
      policyGate: new PolicyGate(),
      settingsProvider: () => defaultSettings({ throttleProfile: "relay-safe" }),
      pollIntervalMs: 1,
    });

    // Run 1: fails at chunk #1 after chunk #0 completes.
    const firstRun = await coordinator.executeSync({
      direction: "pull",
      mode: "commits",
      destination: "isolated_ref",
      sourceHostId: "host_alpha",
      sourceRepoPath: "/repos/acme-app",
      targetHostId: "host_beta",
      targetRepoPath: "/repos/acme-app",
      sourceBranch: "main",
      caller: "agent",
    });
    assert.equal(firstRun.status, "paused");
    assert.ok(firstRun.job);
    assert.equal(firstRun.error?.category, "timeout");
    // GC MUST preserve paused job ID!
    assert.ok(lastCleanupPreserve.includes(firstRun.job.jobId));
    assert.equal(chunk0ReadCount, 1);
    assert.equal(chunk0WriteCount, 1);

    // Partial traffic MUST already be logged.
    const midLedger = store.getTrafficLedgerSummary(30);
    assert.equal(midLedger.totalJobs, 1);
    assert.ok(midLedger.totalRawBytes > 0);

    // Run 2: resume skips chunk #0 completely, sees alreadyPresent on chunk #1, completes!
    const resumed = await coordinator.resumeJob(firstRun.job.jobId, { profile: "relay-safe" });
    assert.equal(resumed.status, "completed");
    assert.equal(chunk0ReadCount, 1, "chunk #0 MUST NOT be re-read on resume");
    assert.equal(chunk0WriteCount, 1, "chunk #0 MUST NOT be re-written on resume");
    assert.equal(chunk1AlreadyPresentSeen, true, "chunk #1 MUST report alreadyPresent");
    assert.equal(appliedBundles.length, 1);
    assert.equal(appliedBundles[0]?.targetRef, "refs/gangway/host_alpha/main");
    assert.equal(appliedBundles[0]?.expectedOldSha, null);

    db.close();
  });

  it("handles empty bundle noop and pushes file delta to isolated worktree", async () => {
    const { db, store } = createMemoryStore();
    const deltaBytes = Buffer.from("delta-frame-content", "utf8");
    const deltaSha = sha256Hex(deltaBytes);
    const createdWorktrees: string[] = [];
    const appliedDeltas: string[] = [];

    const srcEntries: WorkingFileEntry[] = [
      {
        relativePathNfc: "src/app.ts",
        status: "M",
        mode: "100644",
        sizeBytes: 120,
        baseBlobOid: "1111111",
        sha256: "1".repeat(64),
        isBinary: false,
        isUntracked: false,
        isSubmodule: false,
        isLfs: false,
      },
      {
        relativePathNfc: "src/same.ts",
        status: "M",
        mode: "100644",
        sizeBytes: 50,
        baseBlobOid: "2222222",
        sha256: "2".repeat(64),
        isBinary: false,
        isUntracked: false,
        isSubmodule: false,
        isLfs: false,
      },
    ];
    const dstEntries: WorkingFileEntry[] = [
      {
        relativePathNfc: "src/same.ts",
        status: "M",
        mode: "100644",
        sizeBytes: 50,
        baseBlobOid: "2222222",
        sha256: "2".repeat(64),
        isBinary: false,
        isUntracked: false,
        isSubmodule: false,
        isLfs: false,
      },
    ];
    let packedPaths: string[] = [];

    const rpcClient: HostRpcClient = {
      async call<M extends HostRpcMethodName>(
        method: M,
        input: HostRpcInput<M>,
        options: { hostId: string },
      ): Promise<HostRpcOutput<M>> {
        if (method === "probeCapabilities") return makeCaps() as HostRpcOutput<M>;
        if (method === "inspectRepo") {
          return {
            repo: {
              repoPath: "/repos/acme-app",
              displayName: "acme-app",
              fingerprint: {
                rootCommitShas: ["aaaaaaa1111111"],
                normalizedRemoteUrl: null,
                isShallow: false,
                dietMode: false,
                headSha: "aaaaaaa1111111",
                currentBranch: "main",
                defaultBranch: "main",
              },
              dirtyCount: 1,
              untrackedCount: 0,
              scannedAtMs: 1_700_000_000_000,
            },
            refs: [],
            haveShas: ["aaaaaaa1111111"],
          } as HostRpcOutput<M>;
        }
        if (method === "startBundleJob") {
          return {
            jobId: (input as HostRpcInput<"startBundleJob">).jobId,
            phase: "completed",
            bundlePath: null,
            rawBytes: 0,
            empty: true,
          } as HostRpcOutput<M>;
        }
        if (method === "collectFileManifest") {
          const isSrc = options.hostId === "host_alpha";
          return {
            repoPath: "/repos/acme-app",
            headSha: "aaaaaaa1111111",
            entries: isSrc ? srcEntries : dstEntries,
            skippedSecretCount: 0,
            skippedIgnoredCount: 0,
            skippedSubmoduleCount: 0,
            truncated: false,
          } as HostRpcOutput<M>;
        }
        if (method === "packFileDelta") {
          const req = input as HostRpcInput<"packFileDelta">;
          packedPaths = [...req.paths];
          return {
            jobId: req.jobId,
            encoding: "zstd",
            rawBytes: 120,
            packedBytes: deltaBytes.byteLength,
            artifactSha256: deltaSha,
            fileCount: req.paths.length,
            patchCount: 0,
            skippedSecretPaths: [],
          } as HostRpcOutput<M>;
        }
        if (method === "readChunk") {
          const req = input as HostRpcInput<"readChunk">;
          const slice = deltaBytes.subarray(req.offsetBytes, req.offsetBytes + req.lengthBytes);
          return {
            jobId: req.jobId,
            chunkIndex: req.chunkIndex,
            byteLength: slice.byteLength,
            chunkSha256: sha256Hex(slice),
            payloadBase64: slice.toString("base64"),
            eof: true,
          } as HostRpcOutput<M>;
        }
        if (method === "writeChunk") {
          const req = input as HostRpcInput<"writeChunk">;
          return {
            jobId: req.jobId,
            chunkIndex: req.chunkIndex,
            accepted: true,
            alreadyPresent: false,
            completedChunks: 1,
          } as HostRpcOutput<M>;
        }
        if (method === "createIsolatedWorktree") {
          const req = input as HostRpcInput<"createIsolatedWorktree">;
          const wtPath = `/var/data/gangway/worktrees/${req.worktreeId}`;
          createdWorktrees.push(wtPath);
          return {
            worktreeId: req.worktreeId,
            jobId: req.jobId,
            repoPath: req.repoPath,
            worktreePath: wtPath,
            refName: req.baseRef,
            headSha: "aaaaaaa1111111",
            createdAtMs: Date.now(),
          } as HostRpcOutput<M>;
        }
        if (method === "applyFileDelta") {
          const req = input as HostRpcInput<"applyFileDelta">;
          appliedDeltas.push(req.targetWorktreePath ?? "");
          return {
            jobId: req.jobId,
            appliedCount: 1,
            deletedCount: 0,
            stagingPatchPath: null,
            targetPath: req.targetWorktreePath ?? req.repoPath,
            conflicts: [],
          } as HostRpcOutput<M>;
        }
        if (method === "cleanupTransfers") {
          return { removedCount: 0, reclaimedBytes: 0 } as HostRpcOutput<M>;
        }
        throw new Error(`Unexpected RPC: ${method}`);
      },
    };

    const coordinator = new TransferCoordinator({
      store,
      transport: new BbHostRpcTransport({ rpcClient, sleep: async () => {} }),
      hostClient: rpcClient,
      policyGate: new PolicyGate(),
      settingsProvider: () => defaultSettings(),
    });

    const emptyCommitRes = await coordinator.executeSync({
      direction: "pull",
      mode: "commits",
      destination: "isolated_ref",
      sourceHostId: "host_alpha",
      sourceRepoPath: "/repos/acme-app",
      targetHostId: "host_beta",
      targetRepoPath: "/repos/acme-app",
      caller: "agent",
    });
    assert.equal(emptyCommitRes.status, "noop");
    assert.equal(emptyCommitRes.job?.rawBytes, 0);

    const filePushRes = await coordinator.executeSync({
      direction: "push",
      mode: "files",
      destination: "isolated_worktree",
      sourceHostId: "host_alpha",
      sourceRepoPath: "/repos/acme-app",
      targetHostId: "host_beta",
      targetRepoPath: "/repos/acme-app",
      caller: "agent",
    });
    assert.equal(filePushRes.status, "completed");
    assert.deepEqual(packedPaths, ["src/app.ts"], "identical sha256 file MUST be deduplicated");
    assert.equal(createdWorktrees.length, 1);
    assert.equal(appliedDeltas[0], createdWorktrees[0]);
    assert.equal(store.listWorktrees({ hostId: "host_beta" }).length, 1);

    db.close();
  });

  it("migrates a repo and deduplicates projects.sources.add({ type: 'local_path' })", async () => {
    const { db, store } = createMemoryStore();
    store.updateMachineConfig({
      hostId: "host_beta",
      label: "Beta",
      role: "worker",
      allowedCloneRoots: ["/repos/mirrors"],
    });
    const bundleData = Buffer.from("full-migration-bundle", "utf8");
    const bundleSha = sha256Hex(bundleData);
    const existingSources: Array<{ hostId: string; path: string }> = [];
    let addSourceCalls = 0;

    const rpcClient: HostRpcClient = {
      async call<M extends HostRpcMethodName>(
        method: M,
        input: HostRpcInput<M>,
      ): Promise<HostRpcOutput<M>> {
        if (method === "probeCapabilities") return makeCaps() as HostRpcOutput<M>;
        if (method === "inspectRepo") {
          return {
            repo: {
              repoPath: "/repos/acme-app",
              displayName: "acme-app",
              fingerprint: {
                rootCommitShas: ["aaaaaaa1111111"],
                normalizedRemoteUrl: null,
                isShallow: false,
                dietMode: false,
                headSha: "bbbbbbb2222222",
                currentBranch: "main",
                defaultBranch: "main",
              },
              dirtyCount: 0,
              untrackedCount: 0,
              scannedAtMs: 1_700_000_000_000,
            },
            refs: [],
            haveShas: [],
          } as HostRpcOutput<M>;
        }
        if (method === "startBundleJob") {
          return {
            jobId: (input as HostRpcInput<"startBundleJob">).jobId,
            phase: "packing",
            bundlePath: "/tmp/mig.bundle",
            rawBytes: bundleData.byteLength,
            empty: false,
          } as HostRpcOutput<M>;
        }
        if (method === "bundleJobStatus") {
          return {
            jobId: (input as HostRpcInput<"bundleJobStatus">).jobId,
            phase: "completed",
            rawBytes: bundleData.byteLength,
            bundleSha256: bundleSha,
            empty: false,
            errorMessage: null,
            updatedAtMs: Date.now(),
          } as HostRpcOutput<M>;
        }
        if (method === "readChunk") {
          return {
            jobId: (input as HostRpcInput<"readChunk">).jobId,
            chunkIndex: 0,
            byteLength: bundleData.byteLength,
            chunkSha256: bundleSha,
            payloadBase64: bundleData.toString("base64"),
            eof: true,
          } as HostRpcOutput<M>;
        }
        if (method === "writeChunk") {
          return {
            jobId: (input as HostRpcInput<"writeChunk">).jobId,
            chunkIndex: 0,
            accepted: true,
            alreadyPresent: false,
            completedChunks: 1,
          } as HostRpcOutput<M>;
        }
        if (method === "cloneFromBundle") {
          const req = input as HostRpcInput<"cloneFromBundle">;
          return {
            jobId: req.jobId,
            targetRepoPath: req.targetRepoPath,
            headSha: "bbbbbbb2222222",
            currentBranch: "main",
            dietMode: Boolean(req.dietMode),
          } as HostRpcOutput<M>;
        }
        if (method === "cleanupTransfers") {
          return { removedCount: 0, reclaimedBytes: 0 } as HostRpcOutput<M>;
        }
        throw new Error(`Unexpected RPC: ${method}`);
      },
    };

    const coordinator = new TransferCoordinator({
      store,
      transport: new BbHostRpcTransport({ rpcClient, sleep: async () => {} }),
      hostClient: rpcClient,
      policyGate: new PolicyGate(),
      settingsProvider: () => defaultSettings({ allowedCloneRoots: ["/repos/mirrors"] }),
      projectsAdapter: {
        async listSources() {
          return existingSources;
        },
        async addLocalPathSource({ hostId, path: repoPath }) {
          addSourceCalls += 1;
          existingSources.push({ hostId, path: repoPath });
          return { sourceId: "src_1", added: true };
        },
      },
      pollIntervalMs: 1,
    });

    // Reject path outside allowedCloneRoots.
    const denied = await coordinator.executeMigration({
      strategy: "full",
      sourceHostId: "host_alpha",
      sourceRepoPath: "/repos/acme-app",
      targetHostId: "host_beta",
      targetRepoPath: "/etc/evil-repo",
      projectId: "proj_sample0001",
      caller: "ui",
    });
    assert.equal(denied.status, "denied");
    assert.equal(denied.error?.category, "path_outside_root");

    // First migration registers project source.
    const mig1 = await coordinator.executeMigration({
      strategy: "shallow",
      sourceHostId: "host_alpha",
      sourceRepoPath: "/repos/acme-app",
      targetHostId: "host_beta",
      targetRepoPath: "/repos/mirrors/acme-app",
      projectId: "proj_sample0001",
      caller: "ui",
    });
    assert.equal(mig1.status, "completed");
    assert.equal(mig1.sourceRegistered, true);
    assert.equal(addSourceCalls, 1);

    // Second migration targeting same path deduplicates sources.add!
    const mig2 = await coordinator.executeMigration({
      strategy: "shallow",
      sourceHostId: "host_alpha",
      sourceRepoPath: "/repos/acme-app",
      targetHostId: "host_beta",
      targetRepoPath: "/repos/mirrors/acme-app/",
      projectId: "proj_sample0001",
      caller: "ui",
    });
    assert.equal(mig2.status, "completed");
    assert.equal(mig2.sourceRegistered, false);
    assert.equal(addSourceCalls, 1);

    db.close();
  });
});

describe("PolicyGate, ApprovalBridge (<=16 KiB), ErrorClassifier & BudgetLimiter", () => {
  it("blocks agent directOverwrite/secrets, outside roots, and triggers approval above wire guard", async () => {
    const gate = new PolicyGate();
    const settings = defaultSettings({ wireGuardMb: 10, allowedCloneRoots: ["/repos/ok"] });

    const directDenied = gate.evaluate({
      action: "push",
      caller: "agent",
      sourceHostId: "host_alpha",
      targetHostId: "host_beta",
      directOverwrite: true,
      settings,
    });
    assert.equal(directDenied.allowed, false);
    assert.equal(directDenied.errorCategory, "policy_denied");

    const secretDenied = gate.evaluate({
      action: "pull",
      caller: "agent",
      sourceHostId: "host_alpha",
      targetHostId: "host_beta",
      paths: ["src/index.ts", ".env.local"],
      settings,
    });
    assert.equal(secretDenied.allowed, false);
    assert.equal(secretDenied.errorCategory, "secret_blocked");

    const rootDenied = gate.evaluate({
      action: "migrate",
      caller: "ui",
      sourceHostId: "host_alpha",
      targetHostId: "host_beta",
      targetRepoPath: "/repos/ok-evil/app",
      settings,
    });
    assert.equal(rootDenied.allowed, false);
    assert.equal(rootDenied.errorCategory, "path_outside_root");

    // 4 MiB compressed with double-hop & Base64 (~10.67 MiB) exceeds 10 MiB guard.
    const wireExceeded = gate.evaluate({
      action: "pull",
      caller: "agent",
      sourceHostId: "host_alpha",
      targetHostId: "host_beta",
      estimatedCompressedBytes: 4 * MIB,
      doubleHop: true,
      settings,
    });
    assert.equal(wireExceeded.allowed, false);
    assert.equal(wireExceeded.requiresApproval, true);
    assert.equal(wireExceeded.errorCategory, "size_guard");

    // ApprovalBridge caps payload <= 16 KiB and handles both thread & non-thread callers.
    const hugePaths = Array.from({ length: 500 }, (_, i) => `packages/mod-${i}/${"nested/".repeat(8)}file-${i}.ts`);
    const built = buildApprovalSummary({
      action: "transfer",
      tier: "tier2_approval",
      sourceHostId: "host_alpha",
      targetHostId: "host_beta",
      destination: "isolated_worktree",
      summary: "Large delta sync",
      estimatedWireBytes: wireExceeded.estimatedWireBytes,
      fileCount: hugePaths.length,
      commitCount: 3,
      samplePaths: hugePaths,
      reasons: wireExceeded.reasons,
    });
    assert.ok(built.byteLength <= APPROVAL_SUMMARY_MAX_BYTES, `Payload was ${built.byteLength} bytes`);
    assert.ok(built.payload.moreCount > 0);

    const { db, store } = createMemoryStore();
    let seenRequestPayloadBytes = 0;
    const bridge = new ApprovalBridge({
      store,
      ui: {
        async requestInput(req) {
          seenRequestPayloadBytes = Buffer.byteLength(JSON.stringify(req.payload), "utf8");
          return { outcome: "submitted", value: { approved: true } };
        },
      },
    });

    const noThread = await bridge.requestApproval({
      action: "transfer",
      tier: "tier2_approval",
      sourceHostId: "host_alpha",
      targetHostId: "host_beta",
      destination: "isolated_worktree",
      summary: "No thread",
      estimatedWireBytes: 25 * MIB,
      fileCount: hugePaths.length,
      commitCount: 1,
      samplePaths: hugePaths,
      reasons: ["Over guard"],
      threadId: null,
    });
    assert.equal(noThread.status, "requires_ui_dialog");

    const withThread = await bridge.requestApproval({
      action: "transfer",
      tier: "tier2_approval",
      sourceHostId: "host_alpha",
      targetHostId: "host_beta",
      destination: "isolated_worktree",
      summary: "In thread",
      estimatedWireBytes: 25 * MIB,
      fileCount: hugePaths.length,
      commitCount: 1,
      samplePaths: hugePaths,
      reasons: ["Over guard"],
      threadId: "thr_sample0001",
    });
    assert.equal(withThread.status, "approved");
    assert.ok(seenRequestPayloadBytes <= APPROVAL_SUMMARY_MAX_BYTES);
    assert.equal(store.getApprovalDecision(withThread.requestId)?.outcome, "approved");

    db.close();
  });

  it("classifies errors into 4-step safe-data messages and enforces transport fallback + budget", async () => {
    const offline = classifyError(new Error("ECONNREFUSED to peer"));
    assert.equal(offline.category, "offline");
    assert.ok(offline.dataReassurance.length > 0);
    assert.ok(offline.plainCause.length > 0);
    assert.ok(offline.primaryActionLabel.length > 0);
    assert.ok(offline.technicalDetail.includes("ECONNREFUSED"));

    assert.equal(classifyError(new Error("ENOSPC: no space left on device")).category, "disk_full");
    assert.equal(classifyError(new Error("CAS conflict: expectedOldSha mismatch")).category, "conflict_cas");
    assert.equal(classifyError(new Error("fatal: bad object abc")).category, "git_error");

    const dummyRpc: HostRpcClient = {
      async call() {
        throw new Error("unused");
      },
    };
    const selected = selectTransport({
      rpcClient: dummyRpc,
      preferBinaryRelay: true,
      binaryRelayReady: false,
    });
    assert.equal(selected.transport.kind, "bb-host-rpc");
    assert.ok(selected.fallbackReason?.includes("falling back to BbHostRpcTransport"));

    const limiter = new ActiveInputBudgetLimiter(100);
    const releaseA = await limiter.acquire(60);
    let bAcquired = false;
    const promiseB = limiter.acquire(60).then((rel) => {
      bAcquired = true;
      return rel;
    });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(bAcquired, false);
    releaseA();
    const releaseB = await promiseB;
    assert.equal(bAcquired, true);
    releaseB();
    assert.equal(limiter.getInUseBytes(), 0);
  });

  it("handles ApprovalBridge fallbackIsolated and omits alternativeIsolatedOption when already isolated", async () => {
    const { db, store } = createMemoryStore();
    const isolatedSummary = buildApprovalSummary({
      action: "migrate",
      tier: "tier2_approval",
      sourceHostId: "host_alpha",
      targetHostId: "host_beta",
      destination: "isolated_worktree",
      summary: "Migrate repo",
      estimatedWireBytes: 25 * MIB,
      fileCount: 10,
      commitCount: 2,
      samplePaths: ["src/index.ts"],
      reasons: ["Exceeds wire guard."],
    });
    assert.equal(isolatedSummary.payload.alternativeIsolatedOption, null);

    const bridge = new ApprovalBridge({
      store,
      ui: {
        async requestInput() {
          return {
            outcome: "submitted",
            value: { approved: false, fallbackIsolated: true },
          };
        },
      },
    });
    const res = await bridge.requestApproval({
      action: "direct_apply",
      tier: "tier2_approval",
      sourceHostId: "host_alpha",
      targetHostId: "host_beta",
      destination: "direct_worktree",
      summary: "Overwrite active checkout",
      estimatedWireBytes: 1024,
      fileCount: 1,
      commitCount: 0,
      samplePaths: ["src/a.ts"],
      reasons: ["Direct overwrite requested."],
      threadId: "thr_sample0001",
    });
    assert.equal(res.status, "rejected");
    assert.equal(res.fallbackIsolated, true);
    assert.ok(res.payload.alternativeIsolatedOption);

    db.close();
  });
});

describe("Final Seal regressions (P0-1, P0-3, P1-1, P1-4, P1-5)", () => {
  it("P0-1: executeMigration({ dryRun: true }) returns estimate with zero writes, jobs, or source registration", async () => {
    const { db, store } = createMemoryStore();
    const writeMethods: string[] = [];
    let sourceAdded = false;
    const client: HostRpcClient = {
      async call(method) {
        if (
          method === "startBundleJob" ||
          method === "packFileDelta" ||
          method === "cloneFromBundle" ||
          method === "applyFileDelta"
        ) {
          writeMethods.push(method);
        }
        if (method === "probeCapabilities") return makeCaps() as never;
        if (method === "inspectRepo") {
          return {
            repo: {
              repoPath: "/repos/acme-app",
              displayName: "acme-app",
              fingerprint: {
                rootCommitShas: ["a".repeat(40)],
                normalizedRemoteUrl: "github.com/example/acme-app",
                isShallow: false,
                dietMode: false,
                headSha: "b".repeat(40),
                currentBranch: "main",
                defaultBranch: "main",
              },
              dirtyCount: 0,
              untrackedCount: 0,
              scannedAtMs: Date.now(),
            },
            refs: [{ name: "refs/heads/main", sha: "b".repeat(40), isHead: true }],
            haveShas: ["b".repeat(40)],
            estimatedCommitCount: 3,
            estimatedCommitBytes: 4096,
          } as never;
        }
        throw new Error(`unexpected method ${method}`);
      },
    };
    const { transport } = selectTransport({ rpcClient: client });
    const coordinator = new TransferCoordinator({
      store,
      transport,
      hostClient: client,
      policyGate: new PolicyGate(),
      projectsAdapter: {
        async addLocalPathSource() {
          sourceAdded = true;
          return { added: true };
        },
      },
      settingsProvider: () => defaultSettings({ allowedCloneRoots: ["/repos"] }),
    });
    const res = await coordinator.executeMigration({
      strategy: "shallow",
      sourceHostId: "host_alpha",
      sourceRepoPath: "/repos/acme-app",
      targetHostId: "host_beta",
      targetRepoPath: "/repos/acme-app-copy",
      projectId: "proj_sample0001",
      dryRun: true,
      caller: "ui",
    });
    assert.equal(res.status, "dry_run");
    assert.equal(res.job, null);
    assert.ok((res.estimate?.estimatedWireBytes ?? 0) > 0);
    assert.deepEqual(writeMethods, []);
    assert.equal(store.listSyncJobs().length, 0);
    assert.equal(sourceAdded, false);
    db.close();
  });

  it("P0-3: non-thread approval tokens bind canonical digest, expire after 10m, and consume exactly once", async () => {
    let clockMs = 1_700_000_000_000;
    const { db, store } = createMemoryStore(() => clockMs);
    const bridge = new ApprovalBridge({ store, ui: null, now: () => clockMs });
    const binding = {
      action: "migrate" as const,
      sourceHostId: "host_alpha",
      sourceRepoPath: "/repos/acme-app",
      targetHostId: "host_beta",
      targetRepoPath: "/repos/acme-app-copy",
      strategy: "shallow",
      destination: "isolated_worktree",
    };

    const pending = await bridge.requestApproval({
      action: "migrate",
      tier: "tier2_approval",
      sourceHostId: "host_alpha",
      targetHostId: "host_beta",
      destination: "isolated_worktree",
      summary: "Migrate large repo",
      estimatedWireBytes: 30 * MIB,
      fileCount: 0,
      commitCount: 10,
      samplePaths: ["/repos/acme-app-copy"],
      reasons: ["Exceeds wire guard"],
      threadId: null,
      binding,
    });
    assert.equal(pending.status, "requires_ui_dialog");
    assert.equal(store.getApprovalDecision(pending.requestId)?.outcome, "pending");

    const resolved = bridge.resolvePendingApproval({
      requestId: pending.requestId,
      decision: "approved",
    });
    assert.equal(resolved.ok, true);

    // Tampered target path MUST be rejected.
    const tampered = bridge.consumeApprovedRequest({
      requestId: pending.requestId,
      binding: { ...binding, targetRepoPath: "/repos/evil-other" },
    });
    assert.equal(tampered.ok, false);

    // Exact binding succeeds once.
    const ok = bridge.consumeApprovedRequest({
      requestId: pending.requestId,
      binding,
    });
    assert.equal(ok.ok, true);
    assert.equal(store.getApprovalDecision(pending.requestId)?.outcome, "consumed");

    // Replay MUST fail.
    const replay = bridge.consumeApprovedRequest({
      requestId: pending.requestId,
      binding,
    });
    assert.equal(replay.ok, false);

    // Expiration check (10m TTL).
    const expiring = await bridge.requestApproval({
      action: "migrate",
      tier: "tier2_approval",
      sourceHostId: "host_alpha",
      targetHostId: "host_beta",
      destination: "isolated_worktree",
      summary: "Expire test",
      estimatedWireBytes: 30 * MIB,
      fileCount: 0,
      commitCount: 1,
      samplePaths: [],
      reasons: ["Over guard"],
      threadId: null,
      binding,
    });
    clockMs += 11 * 60 * 1000;
    const expiredResolve = bridge.resolvePendingApproval({
      requestId: expiring.requestId,
      decision: "approved",
    });
    assert.equal(expiredResolve.ok, false);
    db.close();
  });

  it("P1-1: TopologyRegistry ignores single non-Git personal dirs without flipping stale/offline and prunes deleted DB rows", async () => {
    const { db, store } = createMemoryStore();
    store.updateMachineRuntime({ hostId: "host_alpha", label: "Alpha", online: true });
    // Pre-seed a deleted repo row that MUST be pruned after a clean scan.
    store.upsertRepoInstance(
      makeRepoInstance("host_alpha", "/repos/deleted-old", { displayName: "deleted-old" }),
    );

    const projectSources = Array.from({ length: 25 }, (_, i) => ({
      hostId: "host_alpha",
      path: `/repos/repo-${i}`,
      type: "local_path" as const,
    }));
    projectSources.push({
      hostId: "host_alpha",
      path: "/repos/personal-workspace",
      type: "local_path",
    });

    const hostClient: HostRpcClient = {
      async call(method, input) {
        if (method === "probeCapabilities") return makeCaps() as never;
        if (method === "inspectRepo") {
          const rp = (input as { repoPath: string }).repoPath;
          if (rp.endsWith("personal-workspace")) {
            throw new Error(`GIT_FAILED: Not a git repository: ${rp}`);
          }
          return {
            repo: {
              repoPath: rp,
              displayName: path.basename(rp),
              fingerprint: {
                rootCommitShas: [sha256Hex(Buffer.from(rp)).slice(0, 40)],
                normalizedRemoteUrl: `github.com/example/${path.basename(rp)}`,
                isShallow: false,
                dietMode: false,
                headSha: "1".repeat(40),
                currentBranch: "main",
                defaultBranch: "main",
              },
              dirtyCount: 0,
              untrackedCount: 0,
              scannedAtMs: Date.now(),
            },
            refs: [],
            haveShas: [],
          } as never;
        }
        throw new Error(`unexpected ${method}`);
      },
    };

    const registry = new TopologyRegistry({
      store,
      hostClient: hostClient as never,
      sdk: {
        async listHosts() {
          return [{ id: "host_alpha", name: "Alpha", connected: true }];
        },
        async listProjects() {
          return [
            {
              id: "proj_sample0001",
              name: "Sample",
              gitRemoteUrl: null,
              sources: projectSources,
            },
          ];
        },
      },
    });
    const topo = await registry.getTopology({ forceRefresh: true });
    assert.equal(topo.repos.length, 25);
    assert.equal(topo.stale, false);
    assert.equal(topo.machines.find((m) => m.hostId === "host_alpha")?.online, true);
    assert.equal(store.getRepoInstance("host_alpha", "/repos/deleted-old"), null);
    db.close();
  });

  it("P1-4: packing timeout marks DB failed, resumeJob transitions missing-artifact jobs to failed, and prevents concurrent re-entry", async () => {
    const { db, store } = createMemoryStore();
    const client: HostRpcClient = {
      async call(method) {
        if (method === "probeCapabilities") return makeCaps() as never;
        if (method === "inspectRepo") {
          return {
            repo: {
              repoPath: "/repos/app",
              displayName: "app",
              fingerprint: {
                rootCommitShas: ["a".repeat(40)],
                normalizedRemoteUrl: "github.com/example/app",
                isShallow: false,
                dietMode: false,
                headSha: "b".repeat(40),
                currentBranch: "main",
                defaultBranch: "main",
              },
              dirtyCount: 0,
              untrackedCount: 0,
              scannedAtMs: Date.now(),
            },
            refs: [{ name: "refs/heads/main", sha: "b".repeat(40), isHead: true }],
            haveShas: [],
            estimatedCommitCount: 1,
            estimatedCommitBytes: 1024,
          } as never;
        }
        if (method === "startBundleJob") {
          const err = new Error("Packing timed out");
          err.name = "TimeoutError";
          throw err;
        }
        throw new Error(`unexpected ${method}`);
      },
    };
    const { transport } = selectTransport({ rpcClient: client });
    const coordinator = new TransferCoordinator({
      store,
      transport,
      hostClient: client,
      policyGate: new PolicyGate(),
      settingsProvider: () => defaultSettings(),
    });
    const failedPack = await coordinator.executeSync({
      direction: "pull",
      mode: "commits",
      destination: "isolated_ref",
      sourceHostId: "host_alpha",
      sourceRepoPath: "/repos/app",
      targetHostId: "host_beta",
      targetRepoPath: "/repos/app",
      caller: "ui",
    });
    assert.equal(failedPack.status, "failed");
    assert.equal(failedPack.job?.phase, "failed");

    // Pre-seed a stale paused job lacking prepared artifacts -> resumeJob must flip DB phase to "failed".
    store.createSyncJob(
      {
        jobId: "job_stale_paused",
        direction: "pull",
        mode: "commits",
        destination: "isolated_ref",
        sourceHostId: "host_alpha",
        sourceRepoPath: "/repos/app",
        targetHostId: "host_beta",
        targetRepoPath: "/repos/app",
        sourceBranch: "main",
        targetRef: null,
        worktreePath: null,
        phase: "paused",
        encoding: "zstd",
        chunkSizeBytes: 131072,
        totalChunks: 0,
        completedChunks: 0,
        rawBytes: 0,
        wireBytesTransferred: 0,
        errorCategory: "timeout",
        errorMessage: "old timeout",
        createdAtMs: Date.now(),
        updatedAtMs: Date.now(),
        completedAtMs: null,
      },
      { kind: "sync", doubleHop: false, commitPending: true },
    );
    const resumed = await coordinator.resumeJob("job_stale_paused");
    assert.equal(resumed.status, "failed");
    assert.equal(store.getSyncJob("job_stale_paused")?.phase, "failed");

    // Pre-probe offline error must return structured failed (never uncaught throw).
    const offlineClient: HostRpcClient = {
      async call() {
        throw new Error("ECONNREFUSED peer unreachable");
      },
    };
    const offlineCoord = new TransferCoordinator({
      store,
      transport: selectTransport({ rpcClient: offlineClient }).transport,
      hostClient: offlineClient,
      policyGate: new PolicyGate(),
      settingsProvider: () => defaultSettings({ allowedCloneRoots: ["/repos"] }),
    });
    const offlineSync = await offlineCoord.executeSync({
      direction: "pull",
      mode: "commits",
      destination: "isolated_ref",
      sourceHostId: "host_alpha",
      sourceRepoPath: "/repos/app",
      targetHostId: "host_beta",
      targetRepoPath: "/repos/app",
      caller: "ui",
    });
    assert.equal(offlineSync.status, "failed");
    assert.equal(offlineSync.error?.category, "offline");
    const offlineMig = await offlineCoord.executeMigration({
      strategy: "shallow",
      sourceHostId: "host_alpha",
      sourceRepoPath: "/repos/app",
      targetHostId: "host_beta",
      targetRepoPath: "/repos/app-copy",
      caller: "ui",
    });
    assert.equal(offlineMig.status, "failed");
    assert.equal(offlineMig.error?.category, "offline");

    // TARGET_NOT_EMPTY must classify as policy_denied with 4-step reassurance.
    const tne = classifyError(new Error("TARGET_NOT_EMPTY: /repos/app already exists"));
    assert.equal(tne.category, "policy_denied");
    assert.ok(tne.dataReassurance.includes("overwritten"));

    // Concurrent resumeJob(jobId) must reject the second re-entrant call without double probing.
    let probeCount = 0;
    let releaseProbe!: () => void;
    const gatePromise = new Promise<void>((r) => {
      releaseProbe = r;
    });
    store.createSyncJob(
      {
        jobId: "job_concurrent_resume",
        direction: "pull",
        mode: "commits",
        destination: "isolated_ref",
        sourceHostId: "host_alpha",
        sourceRepoPath: "/repos/app",
        targetHostId: "host_beta",
        targetRepoPath: "/repos/app",
        sourceBranch: "main",
        targetRef: null,
        worktreePath: null,
        phase: "paused",
        encoding: "zstd",
        chunkSizeBytes: 131072,
        totalChunks: 1,
        completedChunks: 0,
        rawBytes: 100,
        wireBytesTransferred: 0,
        errorCategory: "offline",
        errorMessage: "transient drop",
        createdAtMs: Date.now(),
        updatedAtMs: Date.now(),
        completedAtMs: null,
      },
      {
        kind: "sync",
        doubleHop: false,
        commitPending: true,
        bundleRawBytes: 100,
        bundleSha256: "a".repeat(64),
        bundleTransferred: true,
        bundleApplied: false,
        refUpdates: [],
      },
    );
    const slowClient: HostRpcClient = {
      async call(method) {
        if (method === "probeCapabilities") {
          probeCount += 1;
          await gatePromise;
          return makeCaps() as never;
        }
        if (method === "applyBundle") {
          return { jobId: "job_concurrent_resume", appliedRefs: [], empty: true } as never;
        }
        if (method === "cleanupTransfers") {
          return { removedCount: 0, reclaimedBytes: 0 } as never;
        }
        throw new Error(`unexpected ${method}`);
      },
    };
    const slowCoord = new TransferCoordinator({
      store,
      transport: selectTransport({ rpcClient: slowClient }).transport,
      hostClient: slowClient,
      policyGate: new PolicyGate(),
      settingsProvider: () => defaultSettings(),
    });
    const first = slowCoord.resumeJob("job_concurrent_resume");
    const second = await slowCoord.resumeJob("job_concurrent_resume");
    assert.equal(second.status, "paused");
    assert.ok(second.message.includes("already actively running"));
    releaseProbe();
    const firstRes = await first;
    assert.equal(firstRes.status, "completed");
    assert.equal(probeCount, 2); // 1 source + 1 target (single resume invocation)
    db.close();
  });

  it("P1-5: approved directOverwrite passes direct_worktree with CAS hashes and records destination honestly", async () => {
    const { db, store } = createMemoryStore();
    const capturedApplies: Array<{ destination: string; expectedTargetHashes?: unknown }> = [];
    let createdWorktree = false;
    const client: HostRpcClient = {
      async call(method, input) {
        if (method === "probeCapabilities") return makeCaps() as never;
        if (method === "collectFileManifest") {
          const rp = (input as { repoPath: string }).repoPath;
          const isSrc = rp.endsWith("/src");
          return {
            repoPath: rp,
            headSha: "a".repeat(40),
            entries: [
              {
                relativePathNfc: "a.ts",
                status: "M",
                mode: "100644",
                sizeBytes: 12,
                baseBlobOid: null,
                sha256: isSrc ? "1".repeat(64) : "2".repeat(64),
                isBinary: false,
                isUntracked: false,
                isSubmodule: false,
                isLfs: false,
              },
            ],
            skippedSecretCount: 0,
            skippedIgnoredCount: 0,
            skippedSubmoduleCount: 0,
            truncated: false,
          } as never;
        }
        if (method === "packFileDelta") {
          return {
            jobId: (input as { jobId: string }).jobId,
            encoding: "zstd",
            rawBytes: 12,
            packedBytes: 12,
            artifactSha256: "3".repeat(64),
            fileCount: 1,
            patchCount: 0,
            skippedSecretPaths: [],
          } as never;
        }
        if (method === "readChunk") {
          return {
            jobId: (input as { jobId: string }).jobId,
            chunkIndex: 0,
            byteLength: 12,
            chunkSha256: sha256Hex(Buffer.from("hello world!")),
            payloadBase64: Buffer.from("hello world!").toString("base64"),
            eof: true,
          } as never;
        }
        if (method === "writeChunk") {
          return {
            jobId: (input as { jobId: string }).jobId,
            chunkIndex: 0,
            accepted: true,
            alreadyPresent: false,
            completedChunks: 1,
          } as never;
        }
        if (method === "createIsolatedWorktree") {
          createdWorktree = true;
          throw new Error("should not create isolated worktree for approved directOverwrite");
        }
        if (method === "applyFileDelta") {
          const inp = input as { destination: string; expectedTargetHashes?: unknown };
          capturedApplies.push(inp);
          return {
            jobId: (input as { jobId: string }).jobId,
            appliedCount: 1,
            deletedCount: 0,
            stagingPatchPath: null,
            targetPath: "/repos/dst",
            conflicts: [],
          } as never;
        }
        if (method === "cleanupTransfers") {
          return { removedCount: 0, reclaimedBytes: 0 } as never;
        }
        throw new Error(`unexpected ${method}`);
      },
    };
    const { transport } = selectTransport({ rpcClient: client });
    const coordinator = new TransferCoordinator({
      store,
      transport,
      hostClient: client,
      policyGate: new PolicyGate(),
      approvalBridge: new ApprovalBridge({
        store,
        ui: {
          async requestInput() {
            return { outcome: "submitted", value: { approved: true } };
          },
        },
      }),
      settingsProvider: () => defaultSettings(),
    });
    const res = await coordinator.executeSync({
      direction: "pull",
      mode: "files",
      destination: "isolated_worktree",
      sourceHostId: "host_alpha",
      sourceRepoPath: "/repos/src",
      targetHostId: "host_beta",
      targetRepoPath: "/repos/dst",
      directOverwrite: true,
      caller: "cli",
      threadId: "thr_sample0001",
    });
    assert.equal(res.status, "completed");
    assert.equal(createdWorktree, false);
    assert.equal(res.job?.destination, "direct_worktree");
    assert.equal(capturedApplies[0]?.destination, "direct_worktree");
    assert.deepEqual(capturedApplies[0]?.expectedTargetHashes, { "a.ts": "2".repeat(64) });
    db.close();
  });

  it("R2 P1-2: offline remote host with empty allowedCloneRoots preserves SQLite cache and reports stale: true", async () => {
    const { db, store } = createMemoryStore();
    store.updateMachineRuntime({
      hostId: "host_beta",
      label: "Beta",
      online: false,
      lastSeenAtMs: Date.now() - 60_000,
    });
    store.upsertRepoInstance(
      makeRepoInstance("host_beta", "/repos/acme-app", { displayName: "acme-app" }),
    );
    const hostClient: HostRpcClient = {
      async call(method) {
        if (method === "probeCapabilities") {
          throw new Error("ECONNREFUSED: host_beta is offline");
        }
        throw new Error(`unexpected ${method}`);
      },
    };
    const registry = new TopologyRegistry({
      store,
      hostClient: hostClient as never,
      sdk: {
        async listHosts() {
          return [{ id: "host_beta", name: "Beta", connected: false }];
        },
        async listProjects() {
          return [];
        },
        async discoverRepos() {
          throw new Error("ECONNREFUSED: host_beta is offline");
        },
      },
      options: {
        defaultSearchRoots: () => [],
      },
    });
    const topo = await registry.getTopology({ forceRefresh: true });
    assert.equal(topo.stale, true);
    const betaInstances = topo.repos.flatMap((g) =>
      g.instances.filter((i) => i.hostId === "host_beta"),
    );
    assert.equal(betaInstances.length, 1);
    assert.equal(betaInstances[0]?.repoPath, "/repos/acme-app");
    assert.equal(betaInstances[0]?.stale, true);
    assert.ok(store.getRepoInstance("host_beta", "/repos/acme-app"));
    assert.equal(store.getRepoInstance("host_beta", "/repos/acme-app")?.stale, true);
    db.close();
  });
});

describe("Performance, Accuracy & Zero-Base64 HTTP Binary Relay (Phases 1-3)", () => {
  it("keeps steady WAN links unthrottled with inFlight=2, subtracts elapsedMs from pacing, and recovers after 3 clean chunks", () => {
    const ctrl = new AdaptiveCongestionController({ profile: "auto", doubleHop: false });
    // Steady WAN probe (146 ms RTT) must NOT lock into artificial sleep throttling.
    ctrl.recordProbe({ rttMs: 146, throughputBps: null });
    const steadyPlan = ctrl.getPlan(1024 * 1024);
    assert.equal(steadyPlan.unthrottled, true);
    assert.equal(steadyPlan.interChunkDelayMs, 0);
    assert.equal(steadyPlan.inFlight, 2);
    assert.equal(steadyPlan.chunkSizeBytes, MAX_WAN_CHUNK_BYTES);

    // Steady bulk chunk durations (without explicit rttMs) do NOT false-trigger RTT spikes.
    ctrl.recordChunkSample({ rawBytes: 256 * 1024, wireBytes: 256 * 1024, durationMs: 320 });
    ctrl.recordChunkSample({ rawBytes: 256 * 1024, wireBytes: 256 * 1024, durationMs: 360 });
    assert.equal(ctrl.getPlan(1024 * 1024).unthrottled, true);
    assert.equal(ctrl.getPlan(1024 * 1024).interChunkDelayMs, 0);

    // Duration collapse (> max(1500ms, 2.5x baseline)) triggers AIMD backoff.
    ctrl.recordChunkSample({ rawBytes: 256 * 1024, wireBytes: 256 * 1024, durationMs: 2200 });
    const backedOff = ctrl.getPlan(1024 * 1024);
    assert.equal(backedOff.unthrottled, false);
    assert.equal(backedOff.inFlight, 1);
    const rate = backedOff.effectiveRateBps!;
    const expectedTargetMs = Math.ceil((256 * 1024 / rate) * 1000);
    assert.equal(
      ctrl.computeInterChunkDelayMs(256 * 1024, 1024 * 1024, 400),
      Math.max(0, Math.min(10_000, expectedTargetMs - 400)),
    );
    assert.equal(ctrl.computeInterChunkDelayMs(256 * 1024, 1024 * 1024, expectedTargetMs + 500), 0);

    // 3 consecutive clean fast chunks recover back to unthrottled + inFlight=2.
    for (let i = 0; i < 3; i += 1) {
      ctrl.recordChunkSample({ rawBytes: 256 * 1024, wireBytes: 256 * 1024, durationMs: 100 });
    }
    const recovered = ctrl.getPlan(1024 * 1024);
    assert.equal(recovered.unthrottled, true);
    assert.equal(recovered.inFlight, 2);
  });

  it("reuses 15s dryRun estimate cache, records honest git-zlib/uncompressed ledger, and immediately cleans completed jobs", async () => {
    const { db, store } = createMemoryStore();
    let nowMs = 1_700_000_000_000;
    const bundleBytes = Buffer.alloc(160 * 1024, 0x42);
    const bundleSha = sha256Hex(bundleBytes);
    let probeCalls = 0;
    let inspectCalls = 0;
    const cleanupCalls: Array<{
      hostId: string;
      preserveJobIds: readonly string[];
      removeJobIds?: readonly string[];
    }> = [];

    const client: HostRpcClient = {
      async call(method, input, options) {
        if (method === "probeCapabilities") {
          probeCalls += 1;
          return makeCaps() as never;
        }
        if (method === "inspectRepo") {
          inspectCalls += 1;
          const req = input as HostRpcInput<"inspectRepo">;
          if (req.estimateWantRef) {
            return {
              repo: makeRepoInstance("host_alpha", "/repos/acme-app"),
              refs: [],
              haveShas: [],
              estimatedCommitCount: 5,
              estimatedCommitBytes: bundleBytes.length,
              estimatedCommitApproximate: false,
            } as never;
          }
          const isSrc = options.hostId === "host_alpha";
          return {
            repo: makeRepoInstance(options.hostId, "/repos/acme-app", {
              headSha: isSrc ? "b".repeat(40) : "a".repeat(40),
              currentBranch: "main",
            }),
            refs: [{ name: "refs/heads/main", sha: isSrc ? "b".repeat(40) : "a".repeat(40), isHead: true }],
            haveShas: [isSrc ? "b".repeat(40) : "a".repeat(40)],
          } as never;
        }
        if (method === "startBundleJob") {
          return { jobId: (input as HostRpcInput<"startBundleJob">).jobId, accepted: true } as never;
        }
        if (method === "bundleJobStatus") {
          return {
            jobId: (input as HostRpcInput<"bundleJobStatus">).jobId,
            phase: "completed",
            rawBytes: bundleBytes.length,
            uncompressedBytes: 900_000,
            bundleSha256: bundleSha,
            empty: false,
            errorMessage: null,
            updatedAtMs: nowMs,
          } as never;
        }
        if (method === "readChunk") {
          const req = input as HostRpcInput<"readChunk">;
          const slice = bundleBytes.subarray(req.offsetBytes, req.offsetBytes + req.lengthBytes);
          return {
            jobId: req.jobId,
            chunkIndex: req.chunkIndex,
            byteLength: slice.length,
            chunkSha256: sha256Hex(slice),
            payloadBase64: slice.toString("base64"),
            eof: req.offsetBytes + slice.length >= bundleBytes.length,
          } as never;
        }
        if (method === "writeChunk") {
          const req = input as HostRpcInput<"writeChunk">;
          return {
            jobId: req.jobId,
            chunkIndex: req.chunkIndex,
            accepted: true,
            alreadyPresent: false,
            completedChunks: req.chunkIndex + 1,
          } as never;
        }
        if (method === "applyBundle") {
          return {
            targetRef: "refs/gangway/host_alpha/main",
            oldSha: null,
            newSha: "b".repeat(40),
            commitCount: 5,
            noop: false,
          } as never;
        }
        if (method === "cleanupTransfers") {
          const req = input as HostRpcInput<"cleanupTransfers">;
          cleanupCalls.push({
            hostId: options.hostId,
            preserveJobIds: req.preserveJobIds,
            removeJobIds: req.removeJobIds,
          });
          return { removedCount: req.removeJobIds?.length ?? 0, reclaimedBytes: 0 } as never;
        }
        throw new Error(`unexpected method ${method}`);
      },
    };

    const { transport } = selectTransport({ rpcClient: client, now: () => nowMs });
    const coordinator = new TransferCoordinator({
      store,
      transport,
      hostClient: client,
      policyGate: new PolicyGate(),
      settingsProvider: () => defaultSettings(),
      isDoubleHop: () => false,
      now: () => nowMs,
    });

    const dryRes = await coordinator.executeSync({
      direction: "pull",
      mode: "commits",
      destination: "isolated_ref",
      sourceHostId: "host_alpha",
      sourceRepoPath: "/repos/acme-app",
      targetHostId: "host_beta",
      targetRepoPath: "/repos/acme-app",
      dryRun: true,
      caller: "cli",
    });
    assert.equal(dryRes.status, "dry_run");
    assert.equal(Boolean(dryRes.estimate?.approximate), false);
    const probesAfterDry = probeCalls;
    const inspectsAfterDry = inspectCalls;

    // Immediate real sync within 15s TTL reuses cached probe + inspect without duplicating them.
    nowMs += 2_000;
    const liveRes = await coordinator.executeSync({
      direction: "pull",
      mode: "commits",
      destination: "isolated_ref",
      sourceHostId: "host_alpha",
      sourceRepoPath: "/repos/acme-app",
      targetHostId: "host_beta",
      targetRepoPath: "/repos/acme-app",
      dryRun: false,
      caller: "cli",
    });
    assert.equal(liveRes.status, "completed");
    assert.equal(probeCalls, probesAfterDry);
    assert.equal(inspectCalls, inspectsAfterDry);
    assert.equal(liveRes.job?.encoding, "git-zlib");
    assert.equal(liveRes.job?.transportKind, "bb-host-rpc");

    const ledger = store.getTrafficLedgerSummary(30, 10);
    assert.equal(ledger.totalRawBytes, 900_000);
    assert.equal(ledger.totalPayloadBytes, bundleBytes.length);
    assert.ok((ledger.totalControlBytes ?? 0) > 0);
    assert.ok(ledger.savedBytes > 0);
    assert.equal(ledger.recentEntries[0]?.encoding, "git-zlib");

    // Completed job is explicitly passed via removeJobIds on both hosts.
    assert.ok(cleanupCalls.length >= 2);
    for (const c of cleanupCalls) {
      assert.deepEqual(c.removeJobIds, [liveRes.job!.jobId]);
      assert.equal(c.preserveJobIds.includes(liveRes.job!.jobId), false);
    }

    db.close();
  });

  it("picks the shared intersection root commit for repoKey across asymmetric clones", () => {
    const sharedRoot = "bbbb222233334444555566667777888899990000";
    const localExtraRoot = "aaaa111122223333444455556666777788889999";
    const groups = matchPeerRepos([
      makeRepoInstance("host_alpha", "/repos/acme-app", {
        roots: [localExtraRoot, sharedRoot],
        remote: null,
      }),
      makeRepoInstance("host_beta", "/repos/acme-app", {
        roots: [sharedRoot],
        remote: null,
      }),
      makeRepoInstance("host_gamma", "/repos/acme-app", {
        roots: [sharedRoot],
        remote: null,
      }),
    ]);
    assert.equal(groups.length, 1);
    assert.equal(groups[0]?.repoKey, `repo:root-${sharedRoot.slice(0, 12)}`);
  });

  it("transfers raw binary chunks end-to-end via HttpBinaryRelayTransport with ticket auth, HTTP 413 auto-halving, alreadyPresent fast-path, and fallback", async () => {
    const { db, store } = createMemoryStore();
    const tmpRoot = mkdtempSync(path.join(tmpdir(), "gw-relay-e2e-"));
    const srcDataDir = path.join(tmpRoot, "src-data");
    const dstDataDir = path.join(tmpRoot, "dst-data");
    const relayHub = new BinaryRelayHub({ maxChunkBytes: 512 * 1024 });

    let simulatedProxyBodyLimitBytes = Number.POSITIVE_INFINITY;
    let simulatedRejectAuth = false;
    let downloadGetCount = 0;

    const server = createServer(async (req, res) => {
      try {
        const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
        const pathname = reqUrl.pathname;
        const headers = new Map<string, string>();
        for (const [k, v] of Object.entries(req.headers)) {
          if (typeof v === "string") headers.set(k.toLowerCase(), v);
          else if (Array.isArray(v)) headers.set(k.toLowerCase(), v.join(", "));
        }
        const chunks: Buffer[] = [];
        for await (const part of req) {
          chunks.push(Buffer.isBuffer(part) ? part : Buffer.from(part));
        }
        const rawBody = Buffer.concat(chunks);

        if (simulatedRejectAuth) {
          res.writeHead(401, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "proxy_auth_required" }));
          return;
        }
        if (req.method === "PUT" && rawBody.byteLength > simulatedProxyBodyLimitBytes) {
          res.writeHead(413, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "proxy_payload_too_large" }));
          return;
        }

        const honoCtx = {
          req: {
            header: (name: string) => headers.get(name.toLowerCase()),
            arrayBuffer: async () =>
              rawBody.buffer.slice(rawBody.byteOffset, rawBody.byteOffset + rawBody.byteLength),
          },
        };

        let response: Response;
        if (req.method === "GET" && pathname === `/api/v1/plugins/gangway/http${RELAY_PROBE_PATH}`) {
          response = relayHub.handleProbe(honoCtx);
        } else if (
          req.method === "PUT" &&
          pathname === `/api/v1/plugins/gangway/http${RELAY_CHUNK_PATH}`
        ) {
          response = await relayHub.handleUploadChunk(honoCtx);
        } else if (
          req.method === "GET" &&
          pathname === `/api/v1/plugins/gangway/http${RELAY_CHUNK_PATH}`
        ) {
          downloadGetCount += 1;
          response = relayHub.handleDownloadChunk(honoCtx);
        } else {
          response = new Response("not found", { status: 404 });
        }

        const outBuf = Buffer.from(await response.arrayBuffer());
        const outHeaders: Record<string, string> = {};
        response.headers.forEach((value, key) => {
          outHeaders[key] = value;
        });
        res.writeHead(response.status, outHeaders);
        res.end(outBuf);
      } catch (err) {
        res.writeHead(500);
        res.end(String(err));
      }
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // 1. Ticket security checks: missing auth (401), binding mismatch (403), bad digest (422).
      const unauthProbe = await fetch(`${baseUrl}/api/v1/plugins/gangway/http${RELAY_PROBE_PATH}`);
      assert.equal(unauthProbe.status, 401);

      const uploadTicket = relayHub.mintUploadTicket({
        hostId: "host_alpha",
        jobId: "job_sec",
        artifactKind: "bundle",
        chunkIndex: 0,
        maxBytes: 1024,
      });
      const wrongBinding = await fetch(`${baseUrl}/api/v1/plugins/gangway/http${RELAY_CHUNK_PATH}`, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${uploadTicket.ticket}`,
          "X-Gangway-Job": "job_other",
          "X-Gangway-Kind": "bundle",
          "X-Gangway-Chunk": "0",
          "X-Gangway-Sha256": "0".repeat(64),
        },
        body: Buffer.from("hello"),
      });
      assert.equal(wrongBinding.status, 403);

      const badDigest = await fetch(`${baseUrl}/api/v1/plugins/gangway/http${RELAY_CHUNK_PATH}`, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${uploadTicket.ticket}`,
          "X-Gangway-Job": "job_sec",
          "X-Gangway-Kind": "bundle",
          "X-Gangway-Chunk": "0",
          "X-Gangway-Sha256": "f".repeat(64),
        },
        body: Buffer.from("hello"),
      });
      assert.equal(badDigest.status, 422);
      relayHub.releaseJob("job_sec");

      // Prepare 600 KiB source artifact on disk.
      const payload = Buffer.alloc(600 * 1024);
      for (let i = 0; i < payload.byteLength; i += 1) {
        payload[i] = (i * 31) % 256;
      }
      let rpcFallbackChunkCalls = 0;

      const makeRpcClient = (): HostRpcClient => ({
        async call(method, input, options) {
          if (method === "probeCapabilities") return makeCaps() as never;
          if (method === "probeHttpRelay") {
            return (await probeHttpRelay(input as HostRpcInput<"probeHttpRelay">, options.signal)) as never;
          }
          if (method === "pushChunkHttp") {
            return (await pushChunkHttp(srcDataDir, input as HostRpcInput<"pushChunkHttp">, options.signal)) as never;
          }
          if (method === "pullChunkHttp") {
            return (await pullChunkHttp(dstDataDir, input as HostRpcInput<"pullChunkHttp">, options.signal)) as never;
          }
          if (method === "readChunk") {
            rpcFallbackChunkCalls += 1;
            const req = input as HostRpcInput<"readChunk">;
            const slice = payload.subarray(req.offsetBytes, req.offsetBytes + req.lengthBytes);
            return {
              jobId: req.jobId,
              chunkIndex: req.chunkIndex,
              byteLength: slice.length,
              chunkSha256: sha256Hex(slice),
              payloadBase64: slice.toString("base64"),
              eof: req.offsetBytes + slice.length >= payload.length,
            } as never;
          }
          if (method === "writeChunk") {
            const req = input as HostRpcInput<"writeChunk">;
            return {
              jobId: req.jobId,
              chunkIndex: req.chunkIndex,
              accepted: true,
              alreadyPresent: false,
              completedChunks: req.chunkIndex + 1,
            } as never;
          }
          throw new Error(`unexpected method ${method}`);
        },
      });

      const writeSourceArtifact = (jobId: string) => {
        ensureTransfersDir(srcDataDir, jobId);
        writeFileSync(getSourceArtifactPath(srcDataDir, jobId, "bundle"), payload);
        const now = Date.now();
        store.createSyncJob({
          jobId,
          direction: "pull",
          mode: "commits",
          destination: "isolated_ref",
          sourceHostId: "host_alpha",
          sourceRepoPath: "/repos/acme-app",
          targetHostId: "host_beta",
          targetRepoPath: "/repos/acme-app",
          sourceBranch: "main",
          targetRef: null,
          worktreePath: null,
          phase: "transferring",
          encoding: "git-zlib",
          transportKind: "http-binary-relay",
          chunkSizeBytes: 512 * 1024,
          totalChunks: 0,
          completedChunks: 0,
          rawBytes: payload.length,
          wireBytesTransferred: 0,
          errorCategory: null,
          errorMessage: null,
          createdAtMs: now,
          updatedAtMs: now,
          completedAtMs: null,
        });
      };

      // 2. Full zero-Base64 binary transfer (`wireBytes === rawBytes`, buffer returns to 0 B).
      writeSourceArtifact("job_bin_1");
      const transport = new HttpBinaryRelayTransport({
        rpcClient: makeRpcClient(),
        relayHub,
        pluginId: "gangway",
        resolveHostBaseUrl: async () => [baseUrl],
      });
      await transport.probe({ sourceHostId: "host_alpha", targetHostId: "host_beta" });
      assert.equal(transport.isBinaryLikelyActive("host_alpha", "host_beta"), true);

      const ctrl1 = new AdaptiveCongestionController({ profile: "lan-fast" });
      const res1 = await transport.transferArtifact({
        jobId: "job_bin_1",
        artifactKind: "bundle",
        sourceHostId: "host_alpha",
        targetHostId: "host_beta",
        totalBytes: payload.length,
        doubleHop: false,
        store,
        congestion: ctrl1,
      });
      assert.equal(res1.transportKind, "http-binary-relay");
      assert.equal(res1.rawBytesTransferred, payload.length);
      assert.equal(res1.wireBytesTransferred, payload.length);
      assert.equal(relayHub.getBufferedBytes(), 0);
      assert.equal(rpcFallbackChunkCalls, 0);

      // Verify assembled bytes on target disk match source payload byte-for-byte.
      const chunkDir1 = path.join(dstDataDir, "transfers", "job_bin_1", "chunks-bundle");
      const assembled1 = Buffer.concat(
        Array.from({ length: res1.totalChunks }, (_, idx) =>
          readFileSync(path.join(chunkDir1, `chunk-${idx}.bin`)),
        ),
      );
      assert.deepEqual(assembled1, payload);

      // 3. Resume `alreadyPresent` fast-path skips HTTP GET completely when chunk files exist on disk.
      const getsBeforeResume = downloadGetCount;
      db.prepare("UPDATE sync_job_chunks SET completed = 0 WHERE job_id = ?").run("job_bin_1");
      const resResume = await transport.transferArtifact({
        jobId: "job_bin_1",
        artifactKind: "bundle",
        sourceHostId: "host_alpha",
        targetHostId: "host_beta",
        totalBytes: payload.length,
        doubleHop: false,
        store,
        congestion: new AdaptiveCongestionController({ profile: "lan-fast" }),
      });
      assert.equal(resResume.alreadyPresentChunks, 2);
      assert.equal(downloadGetCount, getsBeforeResume);

      // 4. HTTP 413 auto-halving (proxy cap 150 KiB halves 512K -> 256K -> 128K automatically).
      simulatedProxyBodyLimitBytes = 150 * 1024;
      writeSourceArtifact("job_bin_413");
      const res413 = await transport.transferArtifact({
        jobId: "job_bin_413",
        artifactKind: "bundle",
        sourceHostId: "host_alpha",
        targetHostId: "host_beta",
        totalBytes: payload.length,
        doubleHop: false,
        store,
        congestion: new AdaptiveCongestionController({ profile: "lan-fast" }),
      });
      assert.equal(res413.transportKind, "http-binary-relay");
      assert.equal(res413.chunkSizeBytes, 128 * 1024);
      assert.equal(res413.rawBytesTransferred, payload.length);
      assert.equal(res413.wireBytesTransferred, payload.length);
      assert.equal(relayHub.getBufferedBytes(), 0);

      // 5. Proxy 401 auth wall -> automatic fallback to BbHostRpcTransport + negative cache.
      simulatedProxyBodyLimitBytes = Number.POSITIVE_INFINITY;
      simulatedRejectAuth = true;
      writeSourceArtifact("job_bin_fallback");
      const fallbackTransport = new HttpBinaryRelayTransport({
        rpcClient: makeRpcClient(),
        relayHub,
        pluginId: "gangway",
        resolveHostBaseUrl: async () => [baseUrl],
      });
      const resFallback = await fallbackTransport.transferArtifact({
        jobId: "job_bin_fallback",
        artifactKind: "bundle",
        sourceHostId: "host_alpha",
        targetHostId: "host_beta",
        totalBytes: payload.length,
        doubleHop: false,
        store,
        congestion: new AdaptiveCongestionController({ profile: "lan-fast" }),
      });
      assert.equal(resFallback.transportKind, "bb-host-rpc");
      assert.equal(fallbackTransport.isBinaryLikelyActive("host_alpha", "host_beta"), false);
      assert.ok(rpcFallbackChunkCalls > 0);
      assert.ok(resFallback.wireBytesTransferred > payload.length);
    } finally {
      relayHub.dispose();
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(tmpRoot, { recursive: true, force: true });
      db.close();
    }
  });
});
