import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CACHE_TTLS,
  type ProjectWorkspaceInfoData,
  type SimpleStorageLike,
  type SpecHarnessRpcLike,
  createSpecHarnessClientStore,
} from "../lib/client-cache.ts";
import {
  DEFAULT_GLOBAL_SETTINGS,
  type DashboardData,
  type ProjectConfig,
  type RunDetail,
  type RunRecord,
  type RunWorkspacePreview,
  type ThreadHarnessSnapshot,
} from "../lib/schemas.ts";

function createMemoryStorage(): SimpleStorageLike & {
  readonly map: Map<string, string>;
} {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

function makeProject(bbProjectId = "proj_sample0001"): ProjectConfig {
  return {
    projectKey: `key_${bbProjectId}`,
    displayName: "acme-app",
    bbProjectId,
    identitySource: "explicit-directory",
    normalizedRemote: "github.com/example/acme-app",
    commonDir: "/work/acme-app/.git",
    workspacePath: "/work/acme-app",
    hostId: null,
    defaultTrack: null,
    openspecRoot: "openspec",
    fastGates: [],
    milestoneGates: [],
    antiGoodhartOverride: null,
    cascadeOverrides: {},
    stageSkillsOverrides: {},
    updatedAt: 1000,
  };
}

function makeRun(id: string, status: RunRecord["status"] = "waiting_agent"): RunRecord {
  return {
    id,
    projectKey: "key_proj_sample0001",
    projectName: "acme-app",
    bbProjectId: "proj_sample0001",
    environmentId: "env_primary",
    environmentPath: "/work/acme-app",
    hostId: "local",
    openspecRoot: null,
    specLocation: null,
    changeId: `chg-${id}`,
    title: `Deliver ${id}`,
    track: "standard",
    stage: "waves",
    status,
    baseSha: "abc1234",
    currentWaveIndex: 0,
    activeThreadId: "thr_sample0001",
    originThreadId: null,
    lastParentNoticeKey: null,
    activeModelStage: "worker",
    activeCandidateId: "mc_1",
    activeProviderId: "pi",
    activeModel: "demo-model",
    lastWorkerProviderId: "pi",
    lastWorkerModel: "demo-model",
    reviewPreFingerprint: null,
    reviewRound: 0,
    premiseStrikes: 0,
    lastPremiseHash: null,
    tokensUsed: 1200,
    attemptedCandidateIds: [],
    compactedThreadIds: [],
    autoApprovePlan: false,
    planStatus: "approved",
    planSummary: null,
    maxWaveConcurrency: 2,
    effectiveConcurrency: 2,
    preflight: null,
    holdoutGate: null,
    milestoneGate: null,
    commitSha: null,
    blockedReason: status === "blocked" ? "needs attention" : null,
    startedAt: 1000,
    updatedAt: 2000,
    completedAt: null,
  };
}

function makeRunDetail(id: string, status: RunRecord["status"] = "waiting_agent"): RunDetail {
  return {
    run: makeRun(id, status),
    project: makeProject(),
    waves: [],
    findings: [],
    amendments: [],
    clarifications: [],
    settledDecisions: [],
    reviewVotes: [],
    checkpoints: [],
    threads: [],
    events: [],
    holdouts: [],
    modelHealth: [],
    effectiveCascades: DEFAULT_GLOBAL_SETTINGS.cascades,
    effectiveStageSkills: DEFAULT_GLOBAL_SETTINGS.stageSkills,
    budget: DEFAULT_GLOBAL_SETTINGS.budget,
  };
}

function makeDashboard(
  runs: Array<{
    id: string;
    status?: RunRecord["status"];
    pendingAmendments?: number;
    pendingClarifications?: number;
  }>,
): DashboardData {
  const summaries = runs.map((entry) => ({
    run: makeRun(entry.id, entry.status ?? "waiting_agent"),
    openBlockingFindings: 0,
    openTotalFindings: 0,
    pendingAmendments: entry.pendingAmendments ?? 0,
    pendingClarifications: entry.pendingClarifications ?? 0,
    awaitingPlanApproval: false,
    wavesCompleted: 0,
    wavesTotal: 1,
  }));
  const totalNeedsAttention = summaries.reduce((acc, s) => {
    if (
      s.run.status === "blocked" ||
      s.run.status === "waiting_approval" ||
      s.run.status === "failed"
    ) {
      return acc + 1;
    }
    return acc + s.pendingAmendments + s.pendingClarifications;
  }, 0);
  return {
    runs: summaries,
    projects: [makeProject()],
    bbProjects: [
      { id: "proj_sample0001", name: "acme-app", projectKey: "key_proj_sample0001" },
    ],
    settings: DEFAULT_GLOBAL_SETTINGS,
    modelHealth: [],
    totalNeedsAttention,
  };
}

describe("Spec Harness client cache store", () => {
  it("hydrates valid warm-start snapshots at 0ms and refreshes silently without blanking UI", async () => {
    let clock = 10_000;
    const storage = createMemoryStorage();
    const initialDash = makeDashboard([{ id: "run_warm_1" }]);
    const initialRun = makeRunDetail("run_warm_1");
    storage.setItem(
      "sh:cache:v1:dashboard",
      JSON.stringify({ savedAt: clock - 2_000, data: initialDash }),
    );
    storage.setItem(
      "sh:cache:v1:lastRun",
      JSON.stringify({ savedAt: clock - 2_000, data: initialRun }),
    );
    storage.setItem(
      "sh:cache:v1:catalog",
      JSON.stringify({
        savedAt: clock - 1_000,
        data: {
          key: "default",
          providers: [
            {
              providerId: "pi",
              name: "Pi",
              available: true,
              permissionModes: ["full"],
              models: [],
              error: null,
            },
          ],
        },
      }),
    );

    const store = createSpecHarnessClientStore({ storage, now: () => clock });

    // Immediate 0ms warm data before any RPC
    assert.equal(store.getDashboardSlice().data?.runs.length, 1);
    assert.equal(store.getDashboardSlice().loading, false);
    assert.equal(store.getDashboardSlice().fetchedAt, 0);
    assert.equal(store.getRunDetailSlice("run_warm_1").data?.run.id, "run_warm_1");
    // Warm catalog also marks fetchedAt=0 so live providers revalidate once
    assert.equal(store.getProviderCatalogSlice().data?.length, 1);
    assert.equal(store.getProviderCatalogSlice().fetchedAt, 0);

    let resolveRpc!: (val: DashboardData) => void;
    let dashCalls = 0;
    const rpc = {
      call(method: string) {
        if (method === "getDashboard") {
          dashCalls += 1;
          return new Promise<DashboardData>((r) => {
            resolveRpc = r;
          });
        }
        throw new Error(`Unexpected RPC: ${method}`);
      },
    } as unknown as SpecHarnessRpcLike;

    const p1 = store.ensureDashboard(rpc);
    assert.equal(store.getDashboardSlice().loading, false);
    assert.equal(store.getDashboardSlice().refreshing, true);
    assert.equal(store.getDashboardSlice().data?.runs[0]?.run.id, "run_warm_1");

    resolveRpc(makeDashboard([{ id: "run_warm_1" }, { id: "run_warm_2" }]));
    await p1;

    assert.equal(dashCalls, 1);
    assert.equal(store.getDashboardSlice().data?.runs.length, 2);

    // Within TTL -> zero extra RPCs
    clock += CACHE_TTLS.dashboardMs - 1_000;
    await store.ensureDashboard(rpc);
    assert.equal(dashCalls, 1);

    // Past TTL -> triggers silent revalidate
    clock += 2_000;
    const p2 = store.ensureDashboard(rpc);
    resolveRpc(makeDashboard([{ id: "run_warm_1" }, { id: "run_warm_2" }]));
    await p2;
    assert.equal(dashCalls, 2);
  });

  it("self-heals corrupt, schema-mismatched, or future-timestamp warm-start localStorage entries", () => {
    const clock = 50_000;
    const storage = createMemoryStorage();
    // Corrupt schema dashboard
    storage.setItem(
      "sh:cache:v1:dashboard",
      JSON.stringify({ savedAt: clock - 1_000, data: { settings: {} } }),
    );
    // Malformed JSON lastRun
    storage.setItem("sh:cache:v1:lastRun", "{not valid json");
    // Future timestamp catalog (clock skew)
    storage.setItem(
      "sh:cache:v1:catalog",
      JSON.stringify({ savedAt: clock + 60_000, data: { key: "default", providers: [] } }),
    );

    const store = createSpecHarnessClientStore({ storage, now: () => clock });
    assert.equal(store.getDashboardSlice().data, null);
    assert.equal(store.getProviderCatalogSlice().data, null);
    assert.equal(storage.getItem("sh:cache:v1:dashboard"), null);
    assert.equal(storage.getItem("sh:cache:v1:lastRun"), null);
    assert.equal(storage.getItem("sh:cache:v1:catalog"), null);
  });

  it("deduplicates concurrent non-force calls, lets force=true supersede stale in-flight, and recovers from sync throws", async () => {
    const storage = createMemoryStorage();
    const store = createSpecHarnessClientStore({ storage, now: () => 50_000 });

    const resolvers: Array<(d: DashboardData) => void> = [];
    let calls = 0;
    let shouldSyncThrow = false;
    const rpc = {
      call() {
        if (shouldSyncThrow) {
          throw new Error("synchronous rpc bridge error");
        }
        calls += 1;
        return new Promise<DashboardData>((r) => {
          resolvers.push(r);
        });
      },
    } as unknown as SpecHarnessRpcLike;

    // 1. Non-force deduplication
    const [p1, p2] = [store.ensureDashboard(rpc), store.ensureDashboard(rpc)];
    assert.equal(calls, 1);

    // 2. force=true starts a fresh request even while p1 is in-flight
    const pForce = store.ensureDashboard(rpc, true);
    assert.equal(calls, 2);

    // Newer force response resolves first -> wins
    resolvers[1]?.(makeDashboard([{ id: "run_newer" }]));
    await pForce;
    assert.equal(store.getDashboardSlice().data?.runs[0]?.run.id, "run_newer");

    // Older superseded response resolves late -> MUST NOT overwrite newer data
    resolvers[0]?.(makeDashboard([{ id: "run_stale" }]));
    await Promise.all([p1, p2]);
    assert.equal(store.getDashboardSlice().data?.runs[0]?.run.id, "run_newer");

    // 3. Synchronous throw inside fetcher does not permanently wedge the slice
    shouldSyncThrow = true;
    await store.ensureDashboard(rpc, true);
    assert.match(store.getDashboardSlice().error ?? "", /synchronous rpc bridge error/);

    shouldSyncThrow = false;
    const pRecover = store.ensureDashboard(rpc, true);
    resolvers[2]?.(makeDashboard([{ id: "run_recovered" }]));
    await pRecover;
    assert.equal(store.getDashboardSlice().error, null);
    assert.equal(store.getDashboardSlice().data?.runs[0]?.run.id, "run_recovered");
  });

  it("handles run.deleted cleanly without 404 loops, drops late in-flight resurrection, and clears 404 ghost data", async () => {
    const storage = createMemoryStorage();
    const store = createSpecHarnessClientStore({
      storage,
      now: () => 100_000,
      coalesceMs: 10,
    });
    const rpcLog: Array<{ method: string; input: Record<string, unknown> }> = [];
    let holdRunDetail: ((d: RunDetail) => void) | null = null;
    let failNotFound = false;

    const rpc = {
      call(method: string, input: Record<string, unknown>) {
        rpcLog.push({ method, input });
        if (method === "getDashboard") {
          return Promise.resolve(
            makeDashboard([
              { id: "run_del", status: "blocked" },
              {
                id: "run_keep",
                status: "waiting_agent",
                pendingAmendments: 2,
                pendingClarifications: 1,
              },
            ]),
          );
        }
        if (method === "getRunDetail") {
          if (failNotFound) {
            return Promise.reject(new Error("Spec Harness run not found: run_ghost"));
          }
          if (holdRunDetail === null && input.runId === "run_race") {
            return new Promise<RunDetail>((r) => {
              holdRunDetail = r;
            });
          }
          return Promise.resolve(makeRunDetail(String(input.runId), "blocked"));
        }
        if (method === "getThreadSnapshot") {
          const snap: ThreadHarnessSnapshot = {
            threadId: String(input.threadId),
            projectKey: "key_proj_sample0001",
            project: makeProject(),
            activeRun: makeRunDetail("run_del", "blocked"),
            isManagedThread: false,
            openspecChanges: [],
          };
          return Promise.resolve(snap);
        }
        throw new Error(`Unexpected: ${method}`);
      },
    } as unknown as SpecHarnessRpcLike;

    await store.ensureDashboard(rpc);
    await store.ensureRunDetail(rpc, "run_del");
    await store.ensureThreadSnapshot(rpc, { threadId: "thr_1", projectId: "proj_sample0001" });
    assert.equal(store.getDashboardSlice().data?.totalNeedsAttention, 4);

    // Start an in-flight fetch for run_race, then evict it BEFORE response arrives
    const racePromise = store.ensureRunDetail(rpc, "run_race");
    store.evictRun("run_race");
    (holdRunDetail as ((d: RunDetail) => void) | null)?.(makeRunDetail("run_race"));
    await racePromise;
    assert.equal(store.getRunDetailSlice("run_race").data, null);

    // Emit realtime run.deleted for run_del
    rpcLog.length = 0;
    store.scheduleRunRealtime(rpc, { runId: "run_del", reason: "run.deleted" });

    // Immediate eviction: runDetails, dashboard runs + recomputed attention (matching server formula),
    // threadSnapshot activeRun, localStorage
    assert.equal(store.getRunDetailSlice("run_del").data, null);
    assert.equal(store.getDashboardSlice().data?.totalNeedsAttention, 3);
    assert.deepEqual(
      store.getDashboardSlice().data?.runs.map((r) => r.run.id),
      ["run_keep"],
    );
    assert.equal(store.getThreadSnapshotSlice("thr_1").data?.activeRun, null);
    assert.equal(storage.getItem("sh:cache:v1:lastRun"), null);

    // Even if run_del is still retained by a mounted view and reconnect fires, tombstone prevents 404 fetch
    const relDel = store.retainActive("run", "run_del");
    rpcLog.length = 0;
    store.handleReconnect(rpc);
    await new Promise((r) => setTimeout(r, 30));
    relDel();
    assert.ok(!rpcLog.some((c) => c.method === "getRunDetail" && c.input.runId === "run_del"));

    // Slow in-flight getThreadSnapshot returning an already-evicted run MUST strip activeRun
    await store.ensureThreadSnapshot(rpc, { threadId: "thr_slow_tombstone" }, true);
    assert.equal(store.getThreadSnapshotSlice("thr_slow_tombstone").data?.activeRun, null);

    // 404 on getRunDetail clears stale cached run instead of keeping ghost data
    await store.ensureRunDetail(rpc, "run_ghost");
    assert.ok(store.getRunDetailSlice("run_ghost").data);
    failNotFound = true;
    await store.ensureRunDetail(rpc, "run_ghost", true);
    assert.equal(store.getRunDetailSlice("run_ghost").data, null);
    assert.match(store.getRunDetailSlice("run_ghost").error ?? "", /run not found/i);
    assert.equal(storage.getItem("sh:cache:v1:lastRun"), null);
  });

  it("refreshes actively retained resources (A->B->A), batches multi-run bursts, and unifies threadId keys", async () => {
    const storage = createMemoryStorage();
    const store = createSpecHarnessClientStore({
      storage,
      now: () => 200_000,
      coalesceMs: 15,
    });
    const rpcLog: Array<{ method: string; input: Record<string, unknown> }> = [];

    const rpc = {
      async call(method: string, input: Record<string, unknown>) {
        rpcLog.push({ method, input });
        if (method === "getDashboard") {
          return makeDashboard([{ id: "run_a" }, { id: "run_b" }]);
        }
        if (method === "getRunDetail") return makeRunDetail(String(input.runId));
        if (method === "getRunWorkspacePreview") {
          const p: RunWorkspacePreview = {
            changeId: `chg-${String(input.runId)}`,
            openspecRoot: null,
            specLocation: "external_managed",
            isExternalSpec: true,
            changeInfo: null,
            diffStat: "a.ts | 1 +",
            statusShort: " M a.ts",
            changedFiles: ["a.ts"],
            deletedFiles: [],
            truncated: false,
          };
          return p;
        }
        if (method === "getThreadSnapshot") {
          const snap: ThreadHarnessSnapshot = {
            threadId: String(input.threadId),
            projectKey: "key_proj_sample0001",
            project: makeProject(),
            activeRun: makeRunDetail("run_a"),
            isManagedThread: false,
            openspecChanges: [],
          };
          return snap;
        }
        if (method === "getProjectWorkspaceInfo") {
          const info: ProjectWorkspaceInfoData = {
            project: makeProject(String(input.bbProjectId)),
            holdouts: [],
            effectiveCascades: DEFAULT_GLOBAL_SETTINGS.cascades,
            effectiveStageSkills: DEFAULT_GLOBAL_SETTINGS.stageSkills,
            detectedGates: [],
            openspecDetected: true,
            openspecCliAvailable: true,
            openspecRoot: "/work/host-data/spec-harness/specs/acme/openspec",
            specLocation: "external_managed",
            isExternalSpec: true,
            changes: [],
          };
          return info;
        }
        throw new Error(`Unexpected: ${method}`);
      },
    } as unknown as SpecHarnessRpcLike;

    // ThreadTab (projectId: null) and ContextCardRow (projectId: "proj_sample0001") share 1 entry
    await store.ensureThreadSnapshot(rpc, { threadId: "thr:with:colon", projectId: "proj_sample0001" });
    await store.ensureThreadSnapshot(rpc, { threadId: "thr:with:colon", projectId: null });
    assert.equal(rpcLog.filter((c) => c.method === "getThreadSnapshot").length, 1);

    // Visit A -> B -> retain A (simulating switching back to A where B is at Map tail)
    await store.ensureRunDetail(rpc, "run_a");
    await store.ensureRunDetail(rpc, "run_b");
    await store.ensureWorkspacePreview(rpc, "run_a");
    const relA = store.retainActive("run", "run_a");
    const relPreviewA = store.retainActive("preview", "run_a");

    // Multi-run burst within coalesce window
    rpcLog.length = 0;
    const relB = store.retainActive("run", "run_b");
    store.scheduleRunRealtime(rpc, { runId: "run_a", reason: "wave.submitted" });
    store.scheduleRunRealtime(rpc, { runId: "run_b", reason: "wave.submitted" });
    await new Promise((r) => setTimeout(r, 35));

    assert.ok(rpcLog.some((c) => c.method === "getRunDetail" && c.input.runId === "run_a"));
    assert.ok(rpcLog.some((c) => c.method === "getRunDetail" && c.input.runId === "run_b"));
    // Active preview for run_a auto-refreshed live!
    assert.ok(
      rpcLog.some((c) => c.method === "getRunWorkspacePreview" && c.input.runId === "run_a"),
    );

    // Release B so only A is active; reconnect refreshes A (NOT B) and marks B stale
    relB();
    rpcLog.length = 0;
    store.handleReconnect(rpc);
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(rpcLog.some((c) => c.method === "getRunDetail" && c.input.runId === "run_a"));
    assert.ok(!rpcLog.some((c) => c.method === "getRunDetail" && c.input.runId === "run_b"));
    assert.equal(store.getRunDetailSlice("run_b").fetchedAt, 0);

    relA();
    relPreviewA();
  });
});
