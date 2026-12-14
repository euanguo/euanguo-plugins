import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { DEFAULT_GLOBAL_SETTINGS, type RunRecord } from "../lib/schemas.ts";
import {
  SPEC_HARNESS_MIGRATIONS,
  createSpecHarnessStore,
} from "../server/db.ts";
import { createSpecHarnessRuntime } from "../server/runtime.ts";

interface RecordedCalls {
  readonly sends: Array<Record<string, unknown>>;
  readonly spawns: Array<Record<string, unknown>>;
  readonly retries: Array<Record<string, unknown>>;
  fingerprintHash: string;
}

function createMockEnv() {
  const db = new DatabaseSync(":memory:");
  for (const sql of SPEC_HARNESS_MIGRATIONS) db.exec(sql);
  const store = createSpecHarnessStore(db);

  const calls: RecordedCalls = {
    sends: [],
    spawns: [],
    retries: [],
    fingerprintHash: "fp_hash_initial",
  };

  let spawnCounter = 0;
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
        async models() {
          return { models: [], modelLoadError: null };
        },
      },
      threads: {
        async send(args: Record<string, unknown>) {
          calls.sends.push(args);
          return { id: args.threadId };
        },
        async spawn(args: Record<string, unknown>) {
          spawnCounter += 1;
          calls.spawns.push(args);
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
          return { contextUsage: { totalTokens: 4200 } };
        },
      },
    },
  } as unknown as BbPluginApi;

  const runtime = createSpecHarnessRuntime({ bb: mockBb, store });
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
});
