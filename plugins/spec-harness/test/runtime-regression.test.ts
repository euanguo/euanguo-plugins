import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { DEFAULT_GLOBAL_SETTINGS, type RunRecord } from "../lib/schemas.ts";
import {
  SPEC_HARNESS_MIGRATIONS,
  createSpecHarnessStore,
} from "../server/db.ts";
import { buildSpecReviewPrompt } from "../server/prompts.ts";
import { createSpecHarnessRuntime } from "../server/runtime.ts";

interface RecordedCalls {
  readonly sends: Array<Record<string, unknown>>;
  readonly spawns: Array<Record<string, unknown>>;
  readonly retries: Array<Record<string, unknown>>;
  fingerprintHash: string;
  mockThreadStatus: "idle" | "active" | "error";
  spawnNonceVerifiedInsideSpawn: boolean;
}

function createMockEnv(options?: {
  readonly modelsByProvider?: Record<
    string,
    Array<{
      readonly model: string;
      readonly displayName?: string;
      readonly isDefault?: boolean;
      readonly defaultReasoningEffort?: string;
    }>
  >;
}) {
  const db = new DatabaseSync(":memory:");
  for (const sql of SPEC_HARNESS_MIGRATIONS) db.exec(sql);
  const store = createSpecHarnessStore(db);

  const calls: RecordedCalls = {
    sends: [],
    spawns: [],
    retries: [],
    fingerprintHash: "fp_hash_initial",
    mockThreadStatus: "idle",
    spawnNonceVerifiedInsideSpawn: false,
  };

  let spawnCounter = 0;
  let runtimeRef: ReturnType<typeof createSpecHarnessRuntime> | null = null;
  const mockBb = {
    realtime: {
      publish() {},
    },
    hosts: {
      experimental_client() {
        return {
          experimental_onSignal() {
            return () => {};
          },
          async call(method: string) {
            if (method === "captureTreeFingerprint") {
              return {
                isGit: true,
                branch: "main",
                headSha: "abc1234",
                dirtyCount: 0,
                statusHash: calls.fingerprintHash,
                diffHash: calls.fingerprintHash,
                combinedHash: calls.fingerprintHash,
              };
            }
            if (method === "readDiff") {
              return {
                baseSha: "abc1234",
                headSha: "abc1234",
                stat: "src/retry.ts | 10 ++++++++++",
                statusShort: " M src/retry.ts",
                changedFiles: ["src/retry.ts"],
                deletedFiles: [],
                unifiedDiff: "+export const ok = true;",
                truncated: false,
              };
            }
            if (method === "listHoldouts") {
              return { slots: [] };
            }
            if (method === "runGates") {
              return {
                kind: "fast",
                passed: true,
                treeTampered: false,
                beforeFingerprint: null,
                afterFingerprint: null,
                results: [],
                ranAt: Date.now(),
              };
            }
            if (method === "scanAntiGoodhart") {
              return {
                passed: true,
                scannedFiles: 1,
                violations: [],
                ranAt: Date.now(),
              };
            }
            throw new Error(`Unexpected host method in mock: ${method}`);
          },
        };
      },
    },
    sdk: {
      hosts: {
        async list() {
          return [{ id: "host_local", lifecycle: { phase: "active" } }];
        },
      },
      providers: {
        async list() {
          return [
            {
              id: "pi",
              displayName: "Pi",
              available: true,
              capabilities: { permissionModes: ["full"] },
            },
            {
              id: "codex",
              displayName: "Codex",
              available: true,
              capabilities: { permissionModes: ["accept-edits", "auto", "full"] },
            },
          ];
        },
        async models(args?: { providerId?: string }) {
          const pid = args?.providerId ?? "";
          return {
            models: options?.modelsByProvider?.[pid] ?? [],
            modelLoadError: null,
          };
        },
      },
      threads: {
        async get(args: { threadId: string }) {
          return { id: args.threadId, status: calls.mockThreadStatus };
        },
        async send(args: Record<string, unknown>) {
          calls.sends.push(args);
          return { id: args.threadId };
        },
        async spawn(args: Record<string, unknown>) {
          spawnCounter += 1;
          calls.spawns.push(args);
          // Simulate bb.agents.configure firing synchronously INSIDE threads.spawn!
          const meta = args.pluginMetadata as
            | { managed?: boolean; runId?: string; stage?: string; spawnNonce?: string }
            | undefined;
          if (
            meta?.managed &&
            meta.runId &&
            meta.stage &&
            meta.spawnNonce &&
            runtimeRef?.verifyPendingSpawnNonce(meta.spawnNonce, meta.runId, meta.stage)
          ) {
            calls.spawnNonceVerifiedInsideSpawn = true;
          }
          return { id: `thr_spawned_${spawnCounter}` };
        },
        async retry(args: Record<string, unknown>) {
          calls.retries.push(args);
          return { ok: true };
        },
        async output() {
          return { output: "Completed step 1 of wave implementation." };
        },
        async experimental_headState() {
          return { contextWindowUsage: { usedTokens: 4200 } };
        },
      },
    },
  } as unknown as BbPluginApi;

  const runtime = createSpecHarnessRuntime({ bb: mockBb, store });
  runtimeRef = runtime;
  return { db, store, runtime, calls };
}

function seedActiveRun(
  store: ReturnType<typeof createSpecHarnessStore>,
  overrides: Partial<RunRecord> = {},
): RunRecord {
  const now = Date.now();
  const run: RunRecord = {
    id: "run_reg_1",
    projectKey: "gitdir_sample0001",
    projectName: "acme-app",
    bbProjectId: "proj_sample0001",
    environmentId: "env_primary",
    environmentPath: "/repos/acme-app",
    hostId: "host_local",
    changeId: "add-cache",
    title: "Add Cache",
    track: "strict",
    stage: "waves",
    status: "waiting_agent",
    baseSha: "abc1234",
    currentWaveIndex: 0,
    activeThreadId: "thr_sample0001",
    activeModelStage: "worker",
    activeCandidateId: "m1",
    activeProviderId: "pi",
    activeModel: "model-a",
    lastWorkerProviderId: "pi",
    lastWorkerModel: "model-a",
    reviewPreFingerprint: null,
    reviewRound: 0,
    premiseStrikes: 0,
    lastPremiseHash: null,
    tokensUsed: 0,
    attemptedCandidateIds: [],
    compactedThreadIds: [],
    preflight: null,
    holdoutGate: null,
    milestoneGate: null,
    commitSha: null,
    blockedReason: null,
    startedAt: now - 10_000,
    updatedAt: now - 1000,
    completedAt: null,
    ...overrides,
  };
  store.insertRun(run);
  return run;
}

describe("runtime regression suite", () => {
  it("deduplicates paired turn.failed + thread.failed events and reuses same thread for same-provider switch", async () => {
    const { db, store, runtime, calls } = createMockEnv();
    try {
      store.saveSettings({
        ...DEFAULT_GLOBAL_SETTINGS,
        cascades: {
          ...DEFAULT_GLOBAL_SETTINGS.cascades,
          worker: [
            { id: "m1", providerId: "pi", model: "model-a", enabled: true },
            { id: "m2", providerId: "pi", model: "model-b", enabled: true },
            { id: "m3", providerId: "codex", model: "gpt-5.4", enabled: true },
          ],
        },
      });
      seedActiveRun(store);

      // 1. Primary turn.failed fires (401 auth failure on model-a)
      await runtime.handleTurnFailed({
        sourceEvent: "turn.failed",
        threadId: "thr_sample0001",
        requestId: "req_100",
        attemptNumber: 1,
        inputAccepted: false,
        httpStatusCode: 401,
        errorMessage: "unauthorized",
      });

      // 2. Paired thread.failed arrives immediately after for same thread -> MUST be ignored!
      await runtime.handleTurnFailed({
        sourceEvent: "thread.failed",
        threadId: "thr_sample0001",
        attemptNumber: 1,
        inputAccepted: true,
        errorCategory: "unknown",
        errorMessage: "unauthorized",
      });

      assert.equal(calls.sends.length, 1);
      assert.equal(calls.spawns.length, 0);
      assert.equal(calls.sends[0]?.threadId, "thr_sample0001");
      assert.equal(calls.sends[0]?.model, "model-b");
      assert.equal(calls.sends[0]?.permissionMode, "full");
      assert.equal(store.getRun("run_reg_1")?.activeModel, "model-b");
    } finally {
      runtime.dispose();
      db.close();
    }
  });

  it("spawns successor thread reusing environmentId with Handoff Capsule on cross-provider failover", async () => {
    const { db, store, runtime, calls } = createMockEnv();
    try {
      store.saveSettings({
        ...DEFAULT_GLOBAL_SETTINGS,
        cascades: {
          ...DEFAULT_GLOBAL_SETTINGS.cascades,
          worker: [
            { id: "m1", providerId: "pi", model: "model-a", enabled: true },
            { id: "m2", providerId: "codex", model: "gpt-5.4", enabled: true },
          ],
        },
      });
      seedActiveRun(store);

      await runtime.handleTurnFailed({
        sourceEvent: "turn.failed",
        threadId: "thr_sample0001",
        requestId: "req_200",
        attemptNumber: 1,
        inputAccepted: true,
        httpStatusCode: 429,
        errorCategory: "rate-limit",
      });

      assert.equal(calls.sends.length, 0);
      assert.equal(calls.spawns.length, 1);
      const spawnArg = calls.spawns[0];
      assert.deepEqual(spawnArg?.environment, {
        type: "reuse",
        environmentId: "env_primary",
      });
      assert.equal(spawnArg?.providerId, "codex");
      assert.equal(spawnArg?.model, "gpt-5.4");
      assert.match(String(spawnArg?.prompt ?? ""), /@thread:thr_sample0001/);
      assert.match(String(spawnArg?.prompt ?? ""), /Completed step 1/);
      assert.equal(store.getRun("run_reg_1")?.activeThreadId, "thr_spawned_1");
    } finally {
      runtime.dispose();
      db.close();
    }
  });

  it("fails closed properly when spec_review goes idle without structured verdict", async () => {
    const { db, store, runtime } = createMockEnv();
    try {
      seedActiveRun(store, {
        stage: "spec_review",
        activeModelStage: "spec_review",
      });

      await runtime.handleThreadIdle({
        threadId: "thr_sample0001",
        lastAssistantText: "Sure, the spec seems okay I guess.",
      });

      const updated = store.getRun("run_reg_1");
      assert.equal(updated?.stage, "spec_review");
      assert.equal(updated?.status, "blocked");
      assert.match(updated?.blockedReason ?? "", /Spec review blocked/i);
      assert.equal(updated?.tokensUsed, 4200);
    } finally {
      runtime.dispose();
      db.close();
    }
  });

  it("blocks review pass when workspace Git tree mutates during read-only review", async () => {
    const { db, store, runtime, calls } = createMockEnv();
    try {
      seedActiveRun(store, {
        stage: "review",
        activeModelStage: "diff_review",
        reviewPreFingerprint: {
          isGit: true,
          branch: "main",
          headSha: "abc1234",
          dirtyCount: 0,
          statusHash: "fp_before",
          diffHash: "fp_before",
          combinedHash: "fp_before",
        },
      });

      // Simulate sneaky edit during review pass
      calls.fingerprintHash = "fp_tampered_after";

      await runtime.submitReview({
        runId: "run_reg_1",
        verdict: {
          verdict: "pass",
          summary: "All good",
          findings: [],
          closures: [],
        },
      });

      const updated = store.getRun("run_reg_1");
      assert.equal(updated?.stage, "review");
      assert.equal(updated?.status, "blocked");
      assert.match(updated?.blockedReason ?? "", /tree changed during read-only review/i);
    } finally {
      runtime.dispose();
      db.close();
    }
  });

  it("P0-1/P0-2: authenticates first-turn spawn via pluginMetadata nonce and rejects unauthorized stale/paused callers", async () => {
    const { db, store, runtime, calls } = createMockEnv();
    try {
      store.saveSettings({
        ...DEFAULT_GLOBAL_SETTINGS,
        cascades: {
          ...DEFAULT_GLOBAL_SETTINGS.cascades,
          worker: [{ id: "m1", providerId: "codex", model: "gpt-5.4", enabled: true }],
        },
      });
      seedActiveRun(store, {
        stage: "review",
        status: "waiting_agent",
        activeThreadId: "thr_reviewer_active",
      });

      // Stale worker thread trying to self-approve during review stage MUST be rejected!
      await assert.rejects(
        () =>
          runtime.submitReview({
            runId: "run_reg_1",
            callerThreadId: "thr_old_worker",
            verdict: { verdict: "pass", summary: "self-approve", findings: [], closures: [] },
          }),
        /Unauthorized caller thread/i,
      );

      // Paused run rejects submitWave from active thread so operator pause cannot be overridden!
      await runtime.pauseRun("run_reg_1", "Manual inspection");
      const pausedRun = store.getRun("run_reg_1");
      assert.ok(pausedRun);
      store.updateRun({
        ...pausedRun,
        stage: "waves",
        activeThreadId: "thr_worker_active",
      });
      await assert.rejects(
        () =>
          runtime.submitWave({
            runId: "run_reg_1",
            callerThreadId: "thr_worker_active",
            summary: "Trying to override pause",
          }),
        /not waiting_agent/i,
      );

      // Resuming dispatches spawn with valid pending nonce verified inside threads.spawn
      await runtime.resumeRun("run_reg_1", true);
      assert.equal(calls.spawnNonceVerifiedInsideSpawn, true);
      const spawnMeta = calls.spawns[0]?.pluginMetadata as { spawnNonce?: string } | undefined;
      assert.ok(spawnMeta?.spawnNonce);
      // Nonce is revoked once spawn returns
      assert.equal(
        runtime.verifyPendingSpawnNonce(spawnMeta.spawnNonce, "run_reg_1", "waves"),
        false,
      );
    } finally {
      runtime.dispose();
      db.close();
    }
  });

  it("P0-3/P1-5: wakes idle active thread on amendment approval and injects open findings into spec_review prompt", async () => {
    const { db, store, runtime, calls } = createMockEnv();
    try {
      const run = seedActiveRun(store, {
        stage: "waves",
        status: "waiting_agent",
        activeThreadId: "thr_sample0001",
      });

      const amd = await runtime.proposeAmendment({
        runId: run.id,
        callerThreadId: "thr_sample0001",
        targetFile: "openspec/changes/add-cache/design.md",
        reason: "TTL units clarified",
        proposedChange: "Use milliseconds for TTL",
      });
      assert.equal(store.getRun(run.id)?.status, "waiting_approval");

      // Approving wakes the idle active thread via threads.send and resumes waiting_agent
      calls.mockThreadStatus = "idle";
      await runtime.decideAmendment({
        runId: run.id,
        amendmentId: amd.id,
        status: "approved",
        note: "Approved ms units",
      });
      assert.equal(store.getRun(run.id)?.status, "waiting_agent");
      assert.equal(calls.sends.length, 1);
      assert.equal(calls.sends[0]?.threadId, "thr_sample0001");

      // Duplicate decision is rejected cleanly
      await assert.rejects(
        () =>
          runtime.decideAmendment({
            runId: run.id,
            amendmentId: amd.id,
            status: "rejected",
          }),
        /not found/i,
      );

      // P1-5: buildSpecReviewPrompt includes open finding IDs and closure instructions
      const prompt = buildSpecReviewPrompt(run, [
        {
          id: "fnd_spec_1",
          runId: run.id,
          chainKey: "spec:proposal:1",
          severity: "P1",
          maxSeverity: "P1",
          dimension: "spec",
          file: "openspec/changes/add-cache/proposal.md",
          line: 12,
          title: "Missing eviction bound",
          detail: "Max cache size unspecified",
          fix: "Add maxEntries requirement",
          status: "open",
          closureProof: null,
          reviewRound: 1,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        },
      ]);
      assert.match(prompt, /fnd_spec_1/);
      assert.match(prompt, /closures/);
    } finally {
      runtime.dispose();
      db.close();
    }
  });

  it("P1-4: reconcileOnStartup resumes interrupted host stages cleanly", async () => {
    const { db, store, runtime } = createMockEnv();
    try {
      store.saveSettings({
        ...DEFAULT_GLOBAL_SETTINGS,
        autoDispatch: false,
      });
      seedActiveRun(store, {
        track: "lite",
        stage: "fast_gate",
        status: "running",
        activeThreadId: null,
      });

      await runtime.reconcileOnStartup();
      // fast_gate (pass) -> diff_guard (pass) -> review (autoDispatch=false stops at review)
      assert.equal(store.getRun("run_reg_1")?.stage, "review");
    } finally {
      runtime.dispose();
      db.close();
    }
  });

  it("supports cold-start seedRecommendedCascades, copyModelCascade, resetProjectCascadeOverride, switchNextModel, and deleteRun", async () => {
    const { db, store, runtime, calls } = createMockEnv({
      modelsByProvider: {
        pi: [
          {
            model: "model-alpha",
            displayName: "Model Alpha",
            isDefault: true,
            defaultReasoningEffort: "high",
          },
          {
            model: "model-alpha-lite",
            displayName: "Model Alpha Lite",
          },
        ],
        codex: [
          {
            model: "model-beta",
            displayName: "Model Beta",
            isDefault: true,
            defaultReasoningEffort: "xhigh",
          },
        ],
      },
    });

    try {
      // 1. Cold-start seed generates heterogeneous worker & review cascades
      const seeded = await runtime.seedRecommendedCascades({ overwrite: true });
      assert.equal(seeded.settings.cascades.worker.length, 2);
      assert.equal(seeded.settings.cascades.worker[0]?.providerId, "pi");
      assert.equal(seeded.settings.cascades.worker[0]?.model, "model-alpha");
      // diff_review rotates so #1 is heterogeneous (codex/model-beta)
      assert.equal(seeded.settings.cascades.diff_review[0]?.providerId, "codex");
      assert.equal(seeded.settings.cascades.diff_review[0]?.model, "model-beta");

      // 2. Copy cascade to another stage & reset project override
      const copied = await runtime.copyModelCascade({
        fromStage: "diff_review",
        toStage: "simplify",
      });
      assert.equal(copied.settings.cascades.simplify.length, 2);
      assert.equal(copied.settings.cascades.simplify[0]?.providerId, "codex");

      store.upsertProject({
        projectKey: "gitdir_sample0001",
        displayName: "acme-app",
        bbProjectId: "proj_sample0001",
        identitySource: "git-common-dir",
        normalizedRemote: null,
        commonDir: null,
        workspacePath: "/work/acme-app",
        hostId: "host_local",
        defaultTrack: null,
        openspecRoot: null,
        fastGates: [],
        milestoneGates: [],
        antiGoodhartOverride: null,
        cascadeOverrides: {},
        updatedAt: Date.now(),
      });
      await runtime.copyModelCascade({
        fromStage: "worker",
        toStage: "worker",
        projectKey: "gitdir_sample0001",
      });
      assert.ok(store.getProject("gitdir_sample0001")?.cascadeOverrides.worker);
      const resetRes = runtime.resetProjectCascadeOverride({
        projectKey: "gitdir_sample0001",
        stage: "worker",
      });
      assert.equal(resetRes.project.cascadeOverrides.worker, undefined);

      // 3. Manual switchNextModel (cross-provider handoff when #2 is codex)
      const workerFirst = seeded.settings.cascades.worker[0];
      assert.ok(workerFirst);
      seedActiveRun(store, {
        stage: "waves",
        status: "waiting_agent",
        activeThreadId: "thr_active_worker",
        activeModelStage: "worker",
        activeCandidateId: workerFirst.id,
        activeProviderId: "pi",
        activeModel: "model-alpha",
      });
      store.recordRunThread({
        threadId: "thr_active_worker",
        runId: "run_reg_1",
        stage: "waves",
        providerId: "pi",
        model: "model-alpha",
      });

      const switched = await runtime.switchNextModel({
        runId: "run_reg_1",
        reason: "Manual operator model switch",
      });
      assert.equal(switched.run.activeProviderId, "codex");
      assert.equal(switched.run.activeModel, "model-beta");
      assert.equal(calls.spawns.length, 1);
      assert.equal(switched.threads.length, 2);
      assert.ok(switched.budget.maxTokens > 0);
      assert.ok(switched.events.some((e) => e.kind === "failover.manual"));

      // 4. Delete run cleanly removes run & child records
      const removed = await runtime.deleteRun("run_reg_1");
      assert.equal(removed, true);
      assert.equal(store.getRun("run_reg_1"), null);
      assert.equal(store.listRunThreads("run_reg_1").length, 0);
    } finally {
      runtime.dispose();
      db.close();
    }
  });
});
