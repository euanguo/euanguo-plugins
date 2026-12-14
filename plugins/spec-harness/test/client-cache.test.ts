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

function makeRun(id: string): RunRecord {
  return {
    id,
    projectKey: "key_proj_sample0001",
    projectName: "acme-app",
    bbProjectId: "proj_sample0001",
    environmentId: "env_primary",
    environmentPath: "/work/acme-app",
    hostId: "local",
    changeId: `chg-${id}`,
    title: `Deliver ${id}`,
    track: "standard",
    stage: "waves",
    status: "waiting_agent",
    baseSha: "abc1234",
    currentWaveIndex: 0,
    activeThreadId: "thr_sample0001",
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
    blockedReason: null,
    startedAt: 1000,
    updatedAt: 2000,
    completedAt: null,
  };
}

function makeRunDetail(id: string): RunDetail {
  return {
    run: makeRun(id),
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

function makeDashboard(runIds: string[]): DashboardData {
  return {
    runs: runIds.map((id) => ({
      run: makeRun(id),
      openBlockingFindings: 0,
      openTotalFindings: 0,
      pendingAmendments: 0,
      pendingClarifications: 0,
      awaitingPlanApproval: false,
      wavesCompleted: 0,
      wavesTotal: 1,
    })),
    projects: [makeProject()],
    bbProjects: [{ id: "proj_sample0001", name: "acme-app", projectKey: "key_proj_sample0001" }],
    settings: DEFAULT_GLOBAL_SETTINGS,
    modelHealth: [],
    totalNeedsAttention: 0,
  };
}

describe("Spec Harness client cache store", () => {
  it("hydrates warm-start localStorage snapshots at 0ms and refreshes without blanking UI", async () => {
    let clock = 10_000;
    const storage = createMemoryStorage();
    const initialDash = makeDashboard(["run_warm_1"]);
    const initialRun = makeRunDetail("run_warm_1");
    storage.setItem(
      "sh:cache:v1:dashboard",
      JSON.stringify({ savedAt: clock - 2_000, data: initialDash }),
    );
    storage.setItem(
      "sh:cache:v1:lastRun",
      JSON.stringify({ savedAt: clock - 2_000, data: initialRun }),
    );

    const store = createSpecHarnessClientStore({ storage, now: () => clock });

    // Immediate 0ms warm data before any RPC
    const warmDashSlice = store.getDashboardSlice();
    assert.equal(warmDashSlice.data?.runs.length, 1);
    assert.equal(warmDashSlice.loading, false);
    assert.equal(warmDashSlice.fetchedAt, 0);

    const warmRunSlice = store.getRunDetailSlice("run_warm_1");
    assert.equal(warmRunSlice.data?.run.id, "run_warm_1");
    assert.equal(warmRunSlice.loading, false);

    // Background refresh keeps data visible (loading=false, refreshing=true)
    let resolveRpc!: (val: DashboardData) => void;
    let dashCalls = 0;
    const rpc: SpecHarnessRpcLike = {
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
    const midSlice = store.getDashboardSlice();
    assert.equal(midSlice.loading, false);
    assert.equal(midSlice.refreshing, true);
    assert.equal(midSlice.data?.runs[0]?.run.id, "run_warm_1");

    resolveRpc(makeDashboard(["run_warm_1", "run_warm_2"]));
    await p1;

    assert.equal(dashCalls, 1);
    assert.equal(store.getDashboardSlice().data?.runs.length, 2);
    assert.equal(store.getDashboardSlice().refreshing, false);

    // Within TTL -> zero extra RPCs
    clock += CACHE_TTLS.dashboardMs - 1_000;
    await store.ensureDashboard(rpc);
    assert.equal(dashCalls, 1);

    // Past TTL -> triggers silent revalidate
    clock += 2_000;
    const p2 = store.ensureDashboard(rpc);
    resolveRpc(makeDashboard(["run_warm_1", "run_warm_2"]));
    await p2;
    assert.equal(dashCalls, 2);
  });

  it("deduplicates concurrent in-flight requests for the same slice", async () => {
    const storage = createMemoryStorage();
    const store = createSpecHarnessClientStore({ storage, now: () => 50_000 });

    let calls = 0;
    let release!: (d: DashboardData) => void;
    const rpc: SpecHarnessRpcLike = {
      call() {
        calls += 1;
        return new Promise<DashboardData>((r) => {
          release = r;
        });
      },
    } as unknown as SpecHarnessRpcLike;

    const [p1, p2, p3] = [
      store.ensureDashboard(rpc),
      store.ensureDashboard(rpc),
      store.ensureDashboard(rpc),
    ];
    assert.equal(calls, 1);
    assert.equal(store.getDashboardSlice().loading, true);

    release(makeDashboard(["run_dedup"]));
    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    assert.equal(r1?.runs[0]?.run.id, "run_dedup");
    assert.equal(r2?.runs[0]?.run.id, "run_dedup");
    assert.equal(r3?.runs[0]?.run.id, "run_dedup");
  });

  it("enforces bounded LRU eviction and purges deleted runs from cache & storage", async () => {
    const storage = createMemoryStorage();
    const store = createSpecHarnessClientStore({ storage, now: () => 100_000 });

    const rpc: SpecHarnessRpcLike = {
      async call(method: string, input: Record<string, unknown>) {
        if (method === "getDashboard") return makeDashboard(["run_24", "run_23"]);
        if (method === "getRunDetail") return makeRunDetail(String(input.runId));
        if (method === "getRunWorkspacePreview") {
          const preview: RunWorkspacePreview = {
            changeId: `chg-${String(input.runId)}`,
            changeInfo: null,
            diffStat: "a.ts | 2 ++",
            statusShort: " M a.ts",
            changedFiles: ["a.ts"],
            deletedFiles: [],
            truncated: false,
          };
          return preview;
        }
        throw new Error(`Unexpected: ${method}`);
      },
    } as unknown as SpecHarnessRpcLike;

    await store.ensureDashboard(rpc);
    for (let i = 0; i < 25; i++) {
      await store.ensureRunDetail(rpc, `run_${i}`);
    }
    // Cap is 20 -> oldest 5 evicted, newest retained
    assert.equal(store.getRunDetailSlice("run_0").data, null);
    assert.equal(store.getRunDetailSlice("run_4").data, null);
    assert.equal(store.getRunDetailSlice("run_24").data?.run.id, "run_24");

    await store.ensureWorkspacePreview(rpc, "run_24");
    assert.ok(store.getWorkspacePreviewSlice("run_24").data);
    assert.ok(storage.getItem("sh:cache:v1:lastRun")?.includes("run_24"));

    // Evict run_24 -> removed from runDetails, previews, dashboard runs, and localStorage lastRun
    store.evictRun("run_24");
    assert.equal(store.getRunDetailSlice("run_24").data, null);
    assert.equal(store.getWorkspacePreviewSlice("run_24").data, null);
    assert.equal(storage.getItem("sh:cache:v1:lastRun"), null);
    assert.deepEqual(
      store.getDashboardSlice().data?.runs.map((r) => r.run.id),
      ["run_23"],
    );
  });

  it("scopes realtime invalidation to affected runs and latest snapshots without eager git diff storms", async () => {
    const storage = createMemoryStorage();
    const store = createSpecHarnessClientStore({ storage, now: () => 200_000 });
    const rpcLog: Array<{ method: string; input: Record<string, unknown> }> = [];

    const rpc: SpecHarnessRpcLike = {
      async call(method: string, input: Record<string, unknown>) {
        rpcLog.push({ method, input });
        if (method === "getDashboard") return makeDashboard(["run_a", "run_b"]);
        if (method === "getRunDetail") return makeRunDetail(String(input.runId));
        if (method === "getRunWorkspacePreview") {
          return {
            changeId: `chg-${String(input.runId)}`,
            changeInfo: null,
            diffStat: "",
            statusShort: "",
            changedFiles: [],
            deletedFiles: [],
            truncated: false,
          };
        }
        if (method === "getThreadSnapshot") {
          const tid = String(input.threadId);
          const snap: ThreadHarnessSnapshot = {
            threadId: tid,
            projectKey: "key_proj_sample0001",
            project: makeProject(),
            activeRun: tid === "thr_a" ? makeRunDetail("run_a") : null,
            isManagedThread: false,
            openspecChanges: [],
          };
          return snap;
        }
        if (method === "getProjectWorkspaceInfo") {
          const bbId = String(input.bbProjectId);
          const info: ProjectWorkspaceInfoData = {
            project: makeProject(bbId),
            holdouts: [],
            effectiveCascades: DEFAULT_GLOBAL_SETTINGS.cascades,
            effectiveStageSkills: DEFAULT_GLOBAL_SETTINGS.stageSkills,
            detectedGates: [],
            openspecDetected: true,
            openspecCliAvailable: true,
            changes: [],
          };
          return info;
        }
        throw new Error(`Unexpected: ${method}`);
      },
    } as unknown as SpecHarnessRpcLike;

    await store.ensureRunDetail(rpc, "run_a");
    await store.ensureRunDetail(rpc, "run_b");
    await store.ensureWorkspacePreview(rpc, "run_a");
    await store.ensureThreadSnapshot(rpc, { threadId: "thr_a" });
    await store.ensureThreadSnapshot(rpc, { threadId: "thr_other" });
    await store.ensureThreadSnapshot(rpc, { threadId: "thr_latest" });
    await store.ensureProjectWorkspaceInfo(rpc, "proj_old");
    await store.ensureProjectWorkspaceInfo(rpc, "proj_latest");

    rpcLog.length = 0;

    // Trigger realtime for run_a: should refresh dashboard, run_a, thr_a (matches run_a) and thr_latest,
    // NOT run_b, NOT thr_other, and NOT eager getRunWorkspacePreview (only marks preview stale!)
    store.handleRunRealtime(rpc, "run_a");
    await new Promise((r) => setTimeout(r, 10));

    assert.ok(rpcLog.some((c) => c.method === "getDashboard"));
    assert.ok(rpcLog.some((c) => c.method === "getRunDetail" && c.input.runId === "run_a"));
    assert.ok(!rpcLog.some((c) => c.method === "getRunDetail" && c.input.runId === "run_b"));
    assert.ok(!rpcLog.some((c) => c.method === "getRunWorkspacePreview"));
    assert.equal(store.getWorkspacePreviewSlice("run_a").fetchedAt, 0);
    assert.ok(rpcLog.some((c) => c.method === "getThreadSnapshot" && c.input.threadId === "thr_a"));
    assert.ok(rpcLog.some((c) => c.method === "getThreadSnapshot" && c.input.threadId === "thr_latest"));
    assert.ok(!rpcLog.some((c) => c.method === "getThreadSnapshot" && c.input.threadId === "thr_other"));

    // Settings realtime refreshes only latest projectInfo and marks older stale
    rpcLog.length = 0;
    store.handleSettingsRealtime(rpc);
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(
      rpcLog.some((c) => c.method === "getProjectWorkspaceInfo" && c.input.bbProjectId === "proj_latest"),
    );
    assert.ok(
      !rpcLog.some((c) => c.method === "getProjectWorkspaceInfo" && c.input.bbProjectId === "proj_old"),
    );
    assert.equal(store.getProjectWorkspaceInfoSlice("proj_old").fetchedAt, 0);
  });
});
