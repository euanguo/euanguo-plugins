import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  DEFAULT_EFFICIENCY_CONFIG,
  DEFAULT_GLOBAL_SETTINGS,
  EFFICIENCY_PRESETS,
  type RunRecord,
  runDetailSchema,
} from "../lib/schemas.ts";
import {
  SPEC_HARNESS_MIGRATIONS,
  createSpecHarnessStore,
} from "../server/db.ts";
import {
  buildDiffReviewPrompt,
  buildIncrementalReverifyPrompt,
  buildSpecReviewPrompt,
  buildWaveWorkerPrompt,
} from "../server/prompts.ts";
import { summarizeRunDetail } from "../server/operator-actions.ts";
import { createSpecHarnessRuntime } from "../server/runtime.ts";

interface RecordedCalls {
  readonly sends: Array<Record<string, unknown>>;
  readonly spawns: Array<Record<string, unknown>>;
  readonly retries: Array<Record<string, unknown>>;
  readonly stops: Array<Record<string, unknown>>;
  readonly hostCalls: Array<{ readonly method: string; readonly input: Record<string, unknown> }>;
  fingerprintHash: string;
  dirtyCount: number;
  mockThreadStatus: "idle" | "active" | "error";
  spawnNonceVerifiedInsideSpawn: boolean;
  nextFastGatePassed: boolean;
  nextRollbackCheckpointOk: boolean;
  nextRestoreScopedOk: boolean;
  nextScanAntiGoodhartPassed: boolean;
  nextScanViolationRuleId: string;
  nextLocalCommitOk: boolean;
  failNextCaptureScopedHashes: boolean;
  scopedHashValue: string;
  sideEffectHashByWorktree: Record<string, string>;
  nextReadDiffOverride: {
    readonly baseSha?: string | null;
    readonly stat?: string;
    readonly changedFiles?: string[];
    readonly deletedFiles?: string[];
    readonly untrackedFiles?: string[];
    readonly addedLines?: number;
    readonly deletedLines?: number;
    readonly baseRefInvalid?: boolean;
    readonly lineMetricsIncomplete?: boolean;
    readonly unifiedDiff?: string;
    readonly truncated?: boolean;
  } | null;
  mockThreads: Record<
    string,
    {
      status?: string;
      updatedAt?: number;
      outputText?: string;
      projectId?: string;
      originKind?: string | null;
      deletedAt?: number | null;
      archivedAt?: number | null;
      parentThreadId?: string | null;
      sourceThreadId?: string | null;
      ancestorIds?: string[];
      pluginMetadata?: Record<string, unknown> | null;
      failSpawnAsParent?: boolean;
      failGetError?: string | null;
      failSendRemaining?: number;
    }
  >;
}

function createMockEnv(options?: {
  readonly providersListThrows?: boolean;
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
    stops: [],
    hostCalls: [],
    fingerprintHash: "fp_hash_initial",
    dirtyCount: 0,
    mockThreadStatus: "idle",
    spawnNonceVerifiedInsideSpawn: false,
    nextFastGatePassed: true,
    nextRollbackCheckpointOk: true,
    nextRestoreScopedOk: true,
    nextScanAntiGoodhartPassed: true,
    nextScanViolationRuleId: "out-of-scope",
    nextLocalCommitOk: true,
    failNextCaptureScopedHashes: false,
    scopedHashValue: "scoped_hash_v1",
    sideEffectHashByWorktree: {},
    nextReadDiffOverride: null,
    mockThreads: {},
  };
  let failSpawnProviderId: string | null = null;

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
          async call(method: string, input: Record<string, unknown> = {}) {
            calls.hostCalls.push({ method, input });
            if (method === "captureTreeFingerprint") {
              return {
                isGit: true,
                branch: "main",
                headSha: "abc1234",
                dirtyCount: calls.dirtyCount,
                statusHash: calls.fingerprintHash,
                diffHash: calls.fingerprintHash,
                combinedHash: calls.fingerprintHash,
              };
            }
            if (method === "captureScopedFileHashes") {
              if (calls.failNextCaptureScopedHashes) {
                throw new Error("Host RPC timeout during captureScopedFileHashes");
              }
              const scopeFilter = Array.isArray(input.scopeFilter)
                ? input.scopeFilter.map(String)
                : [];
              return {
                combinedHash: `${calls.scopedHashValue}:${scopeFilter.join(",")}`,
                fileHashes: scopeFilter.length > 0 ? { [`${scopeFilter[0]}/file.ts`]: calls.scopedHashValue } : {},
              };
            }
            if (method === "readDiff") {
              const ov = calls.nextReadDiffOverride;
              return {
                baseSha: ov?.baseSha ?? (typeof input.baseSha === "string" ? input.baseSha : "abc1234"),
                headSha: "abc1234",
                stat: ov?.stat ?? "src/retry.ts | 10 ++++++++++",
                statusShort: " M src/retry.ts",
                changedFiles: ov?.changedFiles ?? ["src/retry.ts"],
                deletedFiles: ov?.deletedFiles ?? [],
                untrackedFiles: ov?.untrackedFiles ?? [],
                addedLines: ov?.addedLines ?? 10,
                deletedLines: ov?.deletedLines ?? 0,
                baseRefInvalid: ov?.baseRefInvalid ?? false,
                lineMetricsIncomplete: ov?.lineMetricsIncomplete ?? false,
                unifiedDiff: ov?.unifiedDiff ?? "+export const ok = true;",
                truncated: ov?.truncated ?? false,
              };
            }
            if (method === "listHoldouts") {
              return { slots: [] };
            }
            if (method === "runGates") {
              const passed = calls.nextFastGatePassed;
              return {
                kind: "fast",
                passed,
                treeTampered: false,
                beforeFingerprint: null,
                afterFingerprint: null,
                results: passed
                  ? []
                  : [
                      {
                        id: "g_fast",
                        name: "unit-test",
                        command: "npm test",
                        passed: false,
                        exitCode: 1,
                        durationMs: 120,
                        timedOut: false,
                        required: true,
                        outputTail: "AssertionError: expected true",
                      },
                    ],
                ranAt: Date.now(),
              };
            }
            if (method === "scanAntiGoodhart") {
              const passed = calls.nextScanAntiGoodhartPassed;
              return {
                passed,
                scannedFiles: 1,
                violations: passed
                  ? []
                  : [
                      {
                        ruleId: calls.nextScanViolationRuleId,
                        severity: "error",
                        file: "src/b/tampered.ts",
                        line: null,
                        message: "Simulated anti-goodhart violation",
                        excerpt: "src/b/tampered.ts",
                      },
                    ],
                ranAt: Date.now(),
              };
            }
            if (method === "validateOpenSpec" || method === "archiveOpenSpec") {
              return { passed: true, output: "ok" };
            }
            if (method === "localCommit") {
              if (!calls.nextLocalCommitOk) {
                return { ok: false, commitSha: null, squashed: false, error: "pre-commit hook failed" };
              }
              calls.dirtyCount = 0;
              return {
                ok: true,
                commitSha: "deadbeef1234",
                squashed: Boolean(input.squashToBaseSha),
                error: null,
              };
            }
            if (method === "checkCommitReady") {
              return { ok: true, error: null };
            }
            if (method === "unwindWipCommits") {
              calls.dirtyCount = 1;
              return { ok: true, restoredSha: String(input.baseSha ?? "abc1234"), unwound: true, error: null };
            }
            if (method === "restoreScopedFiles") {
              if (!calls.nextRestoreScopedOk) {
                return {
                  ok: false,
                  restoredFiles: [],
                  removedUntrackedFiles: [],
                  error: "git checkout failed on locked file",
                };
              }
              return { ok: true, restoredFiles: ["src/a.ts"], removedUntrackedFiles: [], error: null };
            }
            if (method === "createCheckpoint") {
              return {
                ok: true,
                headSha: "cp_head_sha_001",
                stashTreeSha: null,
                branchName: "main",
                untrackedFiles: [],
                error: null,
              };
            }
            if (method === "createSliceWorktree") {
              const runId = String(input.runId ?? "run");
              const waveKey = String(input.waveKey ?? "w");
              const worktreePath = `/work/spec-harness-worktrees/${runId}/${waveKey}`;
              return {
                ok: true,
                worktreePath,
                branchName: `sh/${runId}/${waveKey}`,
                baseSha: "abc1234",
                error: null,
              };
            }
            if (method === "inspectSliceWorktree") {
              const wp = String(input.worktreePath ?? "");
              const hash = calls.sideEffectHashByWorktree[wp] ?? `se_init_${wp}`;
              return {
                exists: true,
                branch: "sh/slice",
                headSha: "abc1234",
                dirtyCount: 0,
                statusShort: "",
                commitsAhead: 0,
                sideEffectHash: hash,
                changedFiles: [],
                error: null,
              };
            }
            if (method === "prepareAndReverseMergeSlice") {
              return {
                ok: true,
                sliceHeadSha: "slice_sha_999",
                integrationHeadSha: "abc1234",
                reverseMerged: true,
                hasConflicts: false,
                conflictFiles: [],
                error: null,
              };
            }
            if (method === "mergeSliceIntoIntegration") {
              return {
                ok: true,
                beforeSha: "abc1234",
                mergedSha: `merged_${String(input.waveKey ?? "w")}_sha`,
                conflictFiles: [],
                error: null,
              };
            }
            if (method === "rollbackIntegrationMerge") {
              return {
                ok: true,
                restoredSha: String(input.beforeSha ?? "abc1234"),
                error: null,
              };
            }
            if (method === "cleanupSliceWorktree") {
              return {
                ok: true,
                removed: true,
                retainedReason: null,
              };
            }
            if (method === "rollbackCheckpoint") {
              if (!calls.nextRollbackCheckpointOk) {
                return {
                  ok: false,
                  restoredHeadSha: null,
                  error: "stash apply conflict",
                };
              }
              return {
                ok: true,
                restoredHeadSha: String(input.headSha ?? "abc1234"),
                error: null,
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
      skills: {
        async list() {
          return {
            skills: [
              {
                id: "sk_ce_review",
                name: "ce-code-review",
                description: "Compound Engineering Code Review",
                filePath: "/home/u/.skills/ce-code-review/SKILL.md",
                scope: "bb-user",
                pluginId: null,
              },
            ],
          };
        },
      },
      providers: {
        async list() {
          if (options?.providersListThrows) {
            throw new Error("Host provider RPC unreachable");
          }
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
            {
              id: "antigravity-pro",
              displayName: "Antigravity Pro",
              available: true,
              capabilities: { permissionModes: ["auto", "full"] },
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
          const custom = calls.mockThreads[args.threadId];
          if (custom?.failGetError) {
            throw new Error(custom.failGetError);
          }
          if (custom) {
            return {
              id: args.threadId,
              status: custom.status ?? calls.mockThreadStatus,
              updatedAt: custom.updatedAt ?? 1_700_000_000_000,
              projectId: custom.projectId ?? "proj_sample0001",
              originKind: custom.originKind ?? null,
              deletedAt: custom.deletedAt ?? null,
              archivedAt: custom.archivedAt ?? null,
              parentThreadId: custom.parentThreadId ?? null,
              sourceThreadId: custom.sourceThreadId ?? null,
            };
          }
          return {
            id: args.threadId,
            status: calls.mockThreadStatus,
            updatedAt: 1_700_000_000_000,
            projectId: "proj_sample0001",
            originKind: null,
            deletedAt: null,
            archivedAt: null,
            parentThreadId: null,
            sourceThreadId: null,
          };
        },
        async getPluginMetadata(args: { threadId: string }) {
          return calls.mockThreads[args.threadId]?.pluginMetadata ?? null;
        },
        async experimental_listAncestors(args: { threadIds: string[] }) {
          return {
            threads: args.threadIds.map((tid) => ({
              threadId: tid,
              ancestorIds: calls.mockThreads[tid]?.ancestorIds ?? [],
            })),
          };
        },
        async send(args: Record<string, unknown>) {
          const targetId = typeof args.threadId === "string" ? args.threadId : "";
          const custom = calls.mockThreads[targetId];
          if (custom && (custom.failSendRemaining ?? 0) > 0) {
            custom.failSendRemaining = (custom.failSendRemaining ?? 1) - 1;
            throw new Error("Transient thread send failure");
          }
          calls.sends.push(args);
          return { id: args.threadId };
        },
        async spawn(args: Record<string, unknown>) {
          const parentId = typeof args.parentThreadId === "string" ? args.parentThreadId : null;
          if (parentId && calls.mockThreads[parentId]?.failSpawnAsParent) {
            throw new Error(`Parent thread ${parentId} not found or deleted`);
          }
          if (failSpawnProviderId && args.providerId === failSpawnProviderId) {
            throw new Error(`OAuth token expired for provider ${failSpawnProviderId}`);
          }
          spawnCounter += 1;
          calls.spawns.push(args);
          // Simulate bb.agents.configure firing synchronously INSIDE threads.spawn!
          const meta = args.pluginMetadata as
            | {
                managed?: boolean;
                runId?: string;
                stage?: string;
                spawnNonce?: string;
                waveId?: string;
              }
            | undefined;
          if (
            meta?.managed &&
            meta.runId &&
            meta.stage &&
            meta.spawnNonce &&
            runtimeRef?.verifyPendingSpawnNonce(
              meta.spawnNonce,
              meta.runId,
              meta.stage,
              meta.waveId ?? null,
            ) &&
            !runtimeRef?.verifyPendingSpawnNonce(
              meta.spawnNonce,
              meta.runId,
              meta.stage,
              "wave_wrong_mismatch",
            )
          ) {
            calls.spawnNonceVerifiedInsideSpawn = true;
          }
          return { id: `thr_spawned_${spawnCounter}` };
        },
        async retry(args: Record<string, unknown>) {
          calls.retries.push(args);
          return { ok: true };
        },
        async stop(args: Record<string, unknown>) {
          calls.stops.push(args);
          return { ok: true };
        },
        async output(args?: { threadId?: string }) {
          const tid = args?.threadId ?? "";
          const custom = calls.mockThreads[tid];
          return {
            output: custom?.outputText ?? "Completed step 1 of wave implementation.",
          };
        },
        async experimental_headState() {
          return { contextWindowUsage: { usedTokens: 4200 } };
        },
      },
    },
  } as unknown as BbPluginApi;

  const runtime = createSpecHarnessRuntime({
    bb: mockBb,
    store,
    parentNoticeRetryDelayMs: 5,
  });
  runtimeRef = runtime;
  return {
    db,
    store,
    runtime,
    calls,
    setFailSpawnProviderId(pid: string | null) {
      failSpawnProviderId = pid;
    },
  };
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
    openspecRoot: null,
    specLocation: null,
    changeId: "add-cache",
    title: "Add Cache",
    track: "strict",
    stage: "waves",
    status: "waiting_agent",
    baseSha: "abc1234",
    currentWaveIndex: 0,
    activeThreadId: "thr_sample0001",
    originThreadId: null,
    lastParentNoticeKey: null,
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
    autoApprovePlan: false,
    planStatus: "none",
    planSummary: null,
    maxWaveConcurrency: 4,
    effectiveConcurrency: 4,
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
      const prompt = buildSpecReviewPrompt({
        run,
        findings: [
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
        ],
      });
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
        stageSkillsOverrides: {},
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

  it("M1: enforces Clarification Gate -> Settled Decisions (with blind-review provenance isolation) and Plan DAG approval gate", async () => {
    const { db, store, runtime, calls } = createMockEnv();
    try {
      store.saveSettings({
        ...DEFAULT_GLOBAL_SETTINGS,
        cascades: {
          ...DEFAULT_GLOBAL_SETTINGS.cascades,
          worker: [{ id: "w1", providerId: "pi", model: "deepseek-v4", enabled: true }],
          plan: [{ id: "p1", providerId: "codex", model: "gpt-5.4", enabled: true }],
        },
      });
      const run = seedActiveRun(store, {
        track: "standard",
        stage: "plan",
        status: "waiting_agent",
        activeThreadId: "thr_planner_1",
        activeModelStage: "plan",
        autoApprovePlan: false,
      });

      // 1. Planner raises a material ambiguity -> pauses in waiting_approval
      const clr = await runtime.askClarification({
        runId: run.id,
        callerThreadId: "thr_planner_1",
        question: "Should retry backoff cap at 30s or 60s?",
        context: "Spec mentions exponential backoff without max cap.",
        options: [
          { label: "Cap at 30s", description: "Matches gateway timeout", recommended: true },
          { label: "Cap at 60s", description: "Allows longer recovery", recommended: false },
        ],
      });
      assert.equal(store.getRun(run.id)?.status, "waiting_approval");

      // 2. Operator picks recommended option -> locks Settled Decision and wakes idle planner thread
      calls.mockThreadStatus = "idle";
      const answered = await runtime.answerClarification({
        runId: run.id,
        clarificationId: clr.id,
        answer: "Cap at 30s",
      });
      assert.equal(answered.run.status, "waiting_agent");
      assert.equal(answered.settledDecisions.length, 1);
      assert.equal(answered.settledDecisions[0]?.decisionClass, "user-approved");
      assert.equal(calls.sends.length, 1);
      assert.equal(calls.sends[0]?.threadId, "thr_planner_1");

      // Verify CE blind-review isolation: worker sees [user-approved], blind reviewer sees neutral spec only
      const workerPrompt = buildWaveWorkerPrompt({
        run: answered.run,
        wave: {
          id: "wave_1",
          runId: run.id,
          seq: 1,
          waveKey: "w1",
          title: "Retry helper",
          dependsOn: [],
          executionMode: "serial",
          maxConcurrency: 1,
          taskItems: ["Implement backoff"],
          allowedScope: ["src/retry.ts"],
          exemplars: [],
          negativeCases: [],
          verifyCommands: [],
          status: "pending",
          threadId: null,
          checkpointId: null,
          worktreePath: null,
          branchName: null,
          baseSha: null,
          mergedSha: null,
          mergeStatus: "none",
          activeCandidateId: null,
          activeProviderId: null,
          activeModel: null,
          attemptedCandidateIds: [],
          lastActivityAt: null,
          lastSideEffectHash: null,
          stalledAt: null,
          fastGate: null,
          diffGuard: null,
          summary: null,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        },
        settledDecisions: answered.settledDecisions,
      });
      assert.match(workerPrompt, /user-approved/);
      const blindPrompt = buildDiffReviewPrompt({
        run: answered.run,
        findings: [],
        settledDecisions: answered.settledDecisions,
        diffStat: "src/retry.ts | 5 +++++",
        unifiedDiff: "+const MAX_MS = 30000;",
        diffTruncated: false,
      });
      assert.match(blindPrompt, /Cap at 30s/);
      assert.doesNotMatch(blindPrompt, /user-approved|user-directed/);

      // 3. Planner submits DAG -> pauses for operator DAG approval (autoApprovePlan=false)
      const drafted = await runtime.submitPlan({
        runId: run.id,
        callerThreadId: "thr_planner_1",
        plan: {
          summary: "Serial schema foundation then 2 disjoint slices",
          waves: [
            {
              waveKey: "w1",
              title: "Shared types",
              dependsOn: [],
              executionMode: "serial",
              maxConcurrency: 1,
              taskItems: ["Define types"],
              allowedScope: ["src/types/**"],
              exemplars: [],
              negativeCases: [],
              verifyCommands: [],
            },
            {
              waveKey: "w2",
              title: "Retry engine",
              dependsOn: ["w1"],
              executionMode: "parallel_slices",
              maxConcurrency: 2,
              taskItems: ["Add retry"],
              allowedScope: ["src/retry/**"],
              exemplars: [],
              negativeCases: [],
              verifyCommands: [],
            },
          ],
        },
      });
      assert.equal(drafted.run.stage, "plan");
      assert.equal(drafted.run.status, "waiting_approval");
      assert.equal(drafted.run.planStatus, "draft");
      assert.equal(drafted.waves.length, 2);

      // 4. Operator approves DAG -> transitions to waves and dispatches worker
      const approved = await runtime.approvePlan({ runId: run.id, note: "DAG looks clean" });
      assert.equal(approved.run.stage, "waves");
      assert.equal(approved.run.status, "waiting_agent");
      assert.equal(approved.run.planStatus, "approved");
      assert.equal(calls.spawns.length, 1);
    } finally {
      runtime.dispose();
      db.close();
    }
  });

  it("M1 review P1-1 & P2-2: single-reviewer cross-provider failover syncs sh_review_votes and approvePlan/rejectPlan enforce draft guard", async () => {
    const { db, store, runtime, calls } = createMockEnv();
    try {
      store.saveSettings({
        ...DEFAULT_GLOBAL_SETTINGS,
        failover: {
          ...DEFAULT_GLOBAL_SETTINGS.failover,
          heterogeneousReview: true,
          parallelReviewers: 1,
        },
        cascades: {
          ...DEFAULT_GLOBAL_SETTINGS.cascades,
          diff_review: [
            { id: "r_pi", providerId: "pi", model: "deepseek-v4", enabled: true },
            { id: "r_codex", providerId: "codex", model: "gpt-5.4", enabled: true },
          ],
        },
      });

      // P2-2: approvePlan & rejectPlan reject un-drafted waiting_agent plan stage!
      const planningRun = seedActiveRun(store, {
        id: "run_plan_guard",
        track: "standard",
        stage: "plan",
        status: "waiting_agent",
        planStatus: "none",
        activeThreadId: "thr_planner_live",
      });
      await assert.rejects(
        () => runtime.approvePlan({ runId: planningRun.id }),
        /expected draft \+ waiting_approval/i,
      );
      await assert.rejects(
        () => runtime.rejectPlan({ runId: planningRun.id, feedback: "premature" }),
        /Cannot reject plan/i,
      );

      // P1-1: Lite track (1 reviewer) fails over cross-provider -> sh_review_votes updates to new threadId and accepts verdict!
      const liteRun = seedActiveRun(store, {
        id: "run_lite_failover",
        track: "lite",
        stage: "review",
        status: "running",
        activeThreadId: null,
        lastWorkerProviderId: "antigravity-pro",
        lastWorkerModel: "gemini-4-hydrogen",
      });

      const dispatched = await runtime.advanceRun(liteRun.id, true);
      assert.equal(dispatched.reviewVotes.length, 1);
      const origThreadId = dispatched.reviewVotes[0]?.threadId;
      assert.ok(origThreadId);
      assert.equal(dispatched.run.activeThreadId, origThreadId);

      // Primary reviewer (pi) hits 401 -> cross-provider handoff spawns codex thread B
      await runtime.handleTurnFailed({
        sourceEvent: "turn.failed",
        threadId: origThreadId,
        requestId: "req_rev_401",
        attemptNumber: 1,
        inputAccepted: false,
        httpStatusCode: 401,
        errorMessage: "unauthorized",
      });

      const afterFailover = await runtime.getRunDetail(liteRun.id);
      const newThreadId = afterFailover.run.activeThreadId;
      assert.ok(newThreadId && newThreadId !== origThreadId);
      assert.equal(afterFailover.reviewVotes[0]?.threadId, newThreadId);
      assert.equal(afterFailover.reviewVotes[0]?.providerId, "codex");
      assert.equal(afterFailover.reviewVotes[0]?.vendorFamily, "openai");
      assert.equal(calls.spawns.length, 2);

      // New reviewer thread B submits PASS verdict cleanly without throwing "No matching active review vote found"
      const finalized = await runtime.submitReview({
        runId: liteRun.id,
        callerThreadId: newThreadId,
        verdict: { verdict: "pass", summary: "Clean after cross-provider handoff", findings: [], closures: [] },
      });
      assert.equal(finalized.run.stage, "completed");
      assert.equal(finalized.run.commitSha, "deadbeef1234");
    } finally {
      runtime.dispose();
      db.close();
    }
  });

  it("M1: dispatches parallel heterogeneous blind review panel, injects stage skills, and waits for all reviewers", async () => {
    const { db, store, runtime, calls } = createMockEnv();
    try {
      store.saveSettings({
        ...DEFAULT_GLOBAL_SETTINGS,
        failover: {
          ...DEFAULT_GLOBAL_SETTINGS.failover,
          heterogeneousReview: true,
          parallelReviewers: 2,
        },
        efficiency: {
          ...DEFAULT_EFFICIENCY_CONFIG,
          simplifyPolicy: "always",
        },
        stageSkills: {
          ...DEFAULT_GLOBAL_SETTINGS.stageSkills,
          diff_review: ["ce-code-review"],
        },
        cascades: {
          ...DEFAULT_GLOBAL_SETTINGS.cascades,
          worker: [{ id: "w_ds", providerId: "pi", model: "deepseek-v4", enabled: true }],
          diff_review: [
            { id: "r_same", providerId: "pi", model: "deepseek-v4", enabled: true },
            { id: "r_openai", providerId: "codex", model: "gpt-5.4", enabled: true },
            { id: "r_google", providerId: "antigravity-pro", model: "gemini-4-hydrogen", enabled: true },
          ],
        },
      });

      const run = seedActiveRun(store, {
        track: "strict",
        stage: "review",
        status: "running",
        activeThreadId: null,
        lastWorkerProviderId: "pi",
        lastWorkerModel: "deepseek-v4",
      });

      const dispatched = await runtime.advanceRun(run.id, true);
      assert.equal(dispatched.run.status, "waiting_agent");
      assert.equal(dispatched.reviewVotes.length, 2);
      assert.equal(calls.spawns.length, 2);
      // Each review seat carries its own reviewLens in pluginMetadata for per-lens playbook injection
      const seatLenses = calls.spawns
        .slice(-2)
        .map((spawn) => (spawn.pluginMetadata as { reviewLens?: string } | undefined)?.reviewLens);
      assert.deepEqual(
        [...seatLenses].sort(),
        ["security-and-regressions", "spec-and-edge"],
      );
      // Both reviewers avoid worker's deepseek family and use distinct families (openai + google)
      assert.deepEqual(
        dispatched.reviewVotes.map((v) => v.vendorFamily),
        ["openai", "google"],
      );
      // Mounted stage skill path injected into prompt
      assert.match(
        String(calls.spawns[0]?.prompt ?? ""),
        /\/home\/u\/\.skills\/ce-code-review\/SKILL\.md/,
      );

      const vote0 = dispatched.reviewVotes[0];
      const vote1 = dispatched.reviewVotes[1];
      assert.ok(vote0 && vote1);

      // Reviewer #1 submits PASS -> still waiting for Reviewer #2!
      const afterFirst = await runtime.submitReview({
        runId: run.id,
        callerThreadId: vote0.threadId,
        verdict: { verdict: "pass", summary: "Spec & edge checks clean", findings: [], closures: [] },
      });
      assert.equal(afterFirst.run.stage, "review");
      assert.equal(afterFirst.run.status, "waiting_agent");

      // Reviewer #2 submits PASS -> panel finalizes and advances to simplify (strict track)
      const afterSecond = await runtime.submitReview({
        runId: run.id,
        callerThreadId: vote1.threadId,
        verdict: { verdict: "pass", summary: "Security & callers clean", findings: [], closures: [] },
      });
      assert.equal(afterSecond.run.stage, "simplify");
    } finally {
      runtime.dispose();
      db.close();
    }
  });

  it("M2: dispatches parallel worktree slices with unmanaged host env, merges & verifies sequentially, unlocks Dynamic Frontier, and advances to review", async () => {
    const { db, store, runtime, calls } = createMockEnv();
    try {
      store.saveSettings({
        ...DEFAULT_GLOBAL_SETTINGS,
        failover: {
          ...DEFAULT_GLOBAL_SETTINGS.failover,
          enableParallelWorktrees: true,
          parallelIsolation: "worktree",
          maxWaveConcurrency: 4,
          parallelReviewers: 1,
        },
        cascades: {
          ...DEFAULT_GLOBAL_SETTINGS.cascades,
          worker: [
            { id: "w_pi", providerId: "pi", model: "deepseek-v4", quotaPoolKey: "pool-pi", enabled: true },
            { id: "w_codex", providerId: "codex", model: "gpt-5.4", quotaPoolKey: "pool-codex", enabled: true },
          ],
          diff_review: [
            { id: "r_google", providerId: "antigravity-pro", model: "gemini-4-hydrogen", enabled: true },
          ],
        },
      });

      const run = seedActiveRun(store, {
        id: "run_m2_dag",
        track: "standard",
        stage: "waves",
        status: "running",
        activeThreadId: null,
        maxWaveConcurrency: 4,
        effectiveConcurrency: 4,
      });

      const now = Date.now();
      const baseWave = {
        runId: run.id,
        taskItems: ["Implement slice"],
        exemplars: [],
        negativeCases: [],
        verifyCommands: [],
        threadId: null,
        checkpointId: null,
        worktreePath: null,
        branchName: null,
        baseSha: null,
        mergedSha: null,
        mergeStatus: "none" as const,
        activeCandidateId: null,
        activeProviderId: null,
        activeModel: null,
        attemptedCandidateIds: [],
        lastActivityAt: null,
        lastSideEffectHash: null,
        stalledAt: null,
        fastGate: null,
        diffGuard: null,
        summary: null,
        createdAt: now,
        updatedAt: now,
      };
      store.replaceRunWaves(run.id, [
        {
          ...baseWave,
          id: "wave_m2_1",
          seq: 1,
          waveKey: "w1",
          title: "Shared Foundation",
          dependsOn: [],
          executionMode: "serial",
          maxConcurrency: 1,
          allowedScope: ["src/shared/**"],
          status: "passed",
        },
        {
          ...baseWave,
          id: "wave_m2_2",
          seq: 2,
          waveKey: "w2",
          title: "API Slice",
          dependsOn: ["w1"],
          executionMode: "parallel_slices",
          maxConcurrency: 3,
          allowedScope: ["src/api/**"],
          status: "pending",
        },
        {
          ...baseWave,
          id: "wave_m2_3",
          seq: 3,
          waveKey: "w3",
          title: "UI Slice",
          dependsOn: ["w1"],
          executionMode: "parallel_slices",
          maxConcurrency: 3,
          allowedScope: ["src/ui/**"],
          status: "pending",
        },
        {
          ...baseWave,
          id: "wave_m2_4",
          seq: 4,
          waveKey: "w4",
          title: "API Docs Slice",
          dependsOn: ["w2"],
          executionMode: "parallel_slices",
          maxConcurrency: 3,
          allowedScope: ["docs/api/**"],
          status: "pending",
        },
      ]);

      // 1. Advance dispatches w2 and w3 concurrently in isolated host worktrees spread across pi + codex
      const dispatched = await runtime.advanceRun(run.id, true);
      assert.equal(dispatched.run.status, "waiting_agent");
      assert.equal(calls.spawns.length, 2);
      const w2 = dispatched.waves.find((w) => w.waveKey === "w2");
      const w3 = dispatched.waves.find((w) => w.waveKey === "w3");
      assert.ok(w2?.threadId && w2.worktreePath);
      assert.ok(w3?.threadId && w3.worktreePath);
      assert.notEqual(w2.activeProviderId, w3.activeProviderId);
      assert.deepEqual(calls.spawns[0]?.environment, {
        type: "host",
        hostId: "host_local",
        workspace: { type: "unmanaged", path: w2.worktreePath },
      });

      // 2. w2 finishes -> reverse-merge + integration merge + Fast Gate + Diff Guard + cleanup -> Dynamic Frontier immediately unlocks w4 while w3 is still running!
      const afterW2 = await runtime.submitWave({
        runId: run.id,
        callerThreadId: w2.threadId,
        summary: "API slice complete",
      });
      const w2Done = afterW2.waves.find((w) => w.waveKey === "w2");
      const w4Unlocked = afterW2.waves.find((w) => w.waveKey === "w4");
      assert.equal(w2Done?.status, "passed");
      assert.equal(w2Done?.mergeStatus, "merged");
      assert.equal(w2Done?.worktreePath, null);
      assert.equal(w4Unlocked?.status, "running");
      assert.ok(w4Unlocked?.threadId && w4Unlocked.worktreePath);

      // 3. w3 and w4 submit -> all waves pass -> transitions to review!
      await runtime.submitWave({
        runId: run.id,
        callerThreadId: w3.threadId,
        summary: "UI slice complete",
      });
      const afterAll = await runtime.submitWave({
        runId: run.id,
        callerThreadId: w4Unlocked.threadId,
        summary: "API docs slice complete",
      });
      assert.equal(afterAll.run.stage, "review");
      assert.ok(afterAll.waves.every((w) => w.status === "passed"));
    } finally {
      runtime.dispose();
      db.close();
    }
  });

  it("M2: rolls back failed per-merge Fast Gate while preserving worktree, supports retryFailedWave, 429 backoff + same-worktree failover, liveness probe, and Pause Safely", async () => {
    const { db, store, runtime, calls } = createMockEnv();
    try {
      store.saveSettings({
        ...DEFAULT_GLOBAL_SETTINGS,
        failover: {
          ...DEFAULT_GLOBAL_SETTINGS.failover,
          enableParallelWorktrees: true,
          maxWaveConcurrency: 4,
          waveStuckTimeoutSec: 60,
        },
        efficiency: {
          ...DEFAULT_EFFICIENCY_CONFIG,
          warmWorkerFixMode: "always_fresh",
        },
        cascades: {
          ...DEFAULT_GLOBAL_SETTINGS.cascades,
          worker: [
            { id: "w_pi", providerId: "pi", model: "deepseek-v4", quotaPoolKey: "pool-pi", enabled: true },
            { id: "w_codex", providerId: "codex", model: "gpt-5.4", quotaPoolKey: "pool-codex", enabled: true },
            { id: "w_google", providerId: "antigravity-pro", model: "gemini-4-hydrogen", quotaPoolKey: "pool-google", enabled: true },
          ],
        },
      });

      const run = seedActiveRun(store, {
        id: "run_m2_resilience",
        track: "standard",
        stage: "waves",
        status: "running",
        activeThreadId: null,
        maxWaveConcurrency: 4,
        effectiveConcurrency: 4,
      });

      const now = Date.now();
      const mkSlice = (seq: number, key: string, scope: string) => ({
        id: `wave_r_${seq}`,
        runId: run.id,
        seq,
        waveKey: key,
        title: `Slice ${key}`,
        dependsOn: [],
        executionMode: "parallel_slices" as const,
        maxConcurrency: 4,
        taskItems: ["Work"],
        allowedScope: [scope],
        exemplars: [],
        negativeCases: [],
        verifyCommands: [],
        status: "pending" as const,
        threadId: null,
        checkpointId: null,
        worktreePath: null,
        branchName: null,
        baseSha: null,
        mergedSha: null,
        mergeStatus: "none" as const,
        activeCandidateId: null,
        activeProviderId: null,
        activeModel: null,
        attemptedCandidateIds: [],
        lastActivityAt: null,
        lastSideEffectHash: null,
        stalledAt: null,
        fastGate: null,
        diffGuard: null,
        summary: null,
        createdAt: now,
        updatedAt: now,
      });
      store.replaceRunWaves(run.id, [
        mkSlice(1, "w1", "src/a/**"),
        mkSlice(2, "w2", "src/b/**"),
      ]);

      const dispatched = await runtime.advanceRun(run.id, true);
      const w1 = dispatched.waves.find((w) => w.waveKey === "w1");
      const w2 = dispatched.waves.find((w) => w.waveKey === "w2");
      assert.ok(w1?.threadId && w1.worktreePath);
      assert.ok(w2?.threadId && w2.worktreePath);

      // 1. 429 rate-limit on w1 steps down effectiveConcurrency 4 -> 2 and hands off w1 into SAME worktreePath!
      await runtime.handleTurnFailed({
        sourceEvent: "turn.failed",
        threadId: w1.threadId,
        requestId: "req_429_slice",
        attemptNumber: 1,
        inputAccepted: true,
        errorCategory: "rate-limit",
        httpStatusCode: 429,
        errorMessage: "Too many requests",
      });
      const after429 = await runtime.getRunDetail(run.id);
      assert.equal(after429.run.effectiveConcurrency, 2);
      const w1HandedOff = after429.waves.find((w) => w.waveKey === "w1");
      assert.ok(w1HandedOff?.threadId && w1HandedOff.threadId !== w1.threadId);
      assert.equal(w1HandedOff.worktreePath, w1.worktreePath);
      const lastSpawnEnv = calls.spawns[calls.spawns.length - 1]?.environment as {
        workspace?: { path?: string };
      };
      assert.equal(lastSpawnEnv?.workspace?.path, w1.worktreePath);

      // 2. Side-effect liveness probe flags w2 stalled when unchanged past waveStuckTimeoutSec
      store.upsertWave({
        ...w2,
        lastActivityAt: Date.now() - 120_000,
        lastSideEffectHash: `se_init_${w2.worktreePath}`,
      });
      const probeStalled = await runtime.probeWaveLiveness(run.id);
      assert.ok(probeStalled.stalledWaveIds.includes(w2.id));
      assert.ok(probeStalled.detail.waves.find((w) => w.id === w2.id)?.stalledAt);

      // Side-effect hash advances -> probe clears stalledAt!
      calls.sideEffectHashByWorktree[w2.worktreePath] = "se_progressed_hash";
      const probeCleared = await runtime.probeWaveLiveness(run.id);
      assert.equal(probeCleared.stalledWaveIds.length, 0);
      assert.equal(probeCleared.detail.waves.find((w) => w.id === w2.id)?.stalledAt, null);

      // 3. Pause Safely stops active slice threads via bb.sdk.threads.stop while keeping worktrees intact!
      const paused = await runtime.pauseRun(run.id, "Check before merge");
      assert.equal(paused.run.status, "paused");
      assert.equal(calls.stops.length, 2);
      assert.ok(paused.waves.every((w) => Boolean(w.worktreePath)));

      // Resume re-dispatches slices into their preserved worktrees
      const resumed = await runtime.resumeRun(run.id);
      assert.equal(resumed.run.status, "waiting_agent");
      const w1Resumed = resumed.waves.find((w) => w.waveKey === "w1");
      const w2Resumed = resumed.waves.find((w) => w.waveKey === "w2");
      assert.ok(w1Resumed?.threadId && w2Resumed?.threadId);

      // 4. w1 fails per-merge Fast Gate -> rollbackIntegrationMerge runs, worktree preserved, w2 still running!
      calls.nextFastGatePassed = false;
      const afterFail = await runtime.submitWave({
        runId: run.id,
        callerThreadId: w1Resumed.threadId,
        summary: "Broken tests",
      });
      const w1Failed = afterFail.waves.find((w) => w.waveKey === "w1");
      assert.equal(w1Failed?.status, "failed");
      assert.equal(w1Failed?.mergeStatus, "rolled_back");
      assert.equal(w1Failed?.worktreePath, w1.worktreePath);
      assert.ok(calls.hostCalls.some((c) => c.method === "rollbackIntegrationMerge"));
      assert.equal(afterFail.run.status, "waiting_agent");

      // 5. retryFailedWave re-queues w1 in its preserved worktree; now Fast Gate passes -> succeeds!
      calls.nextFastGatePassed = true;
      const retried = await runtime.retryFailedWave({ runId: run.id, waveId: w1.id });
      const w1Retried = retried.waves.find((w) => w.waveKey === "w1");
      assert.equal(w1Retried?.status, "running");
      assert.ok(w1Retried?.threadId);
      assert.equal(w1Retried.worktreePath, w1.worktreePath);

      const finalAfterRetry = await runtime.submitWave({
        runId: run.id,
        callerThreadId: w1Retried.threadId,
        summary: "Fixed tests",
      });
      assert.equal(finalAfterRetry.waves.find((w) => w.waveKey === "w1")?.status, "passed");
    } finally {
      runtime.dispose();
      db.close();
    }
  });

  it("M2 review F2/F3/F7: rollbackWave & deleteRun stop active slice threads and clean worktrees; catalog failure fails closed", async () => {
    const { db, store, runtime, calls } = createMockEnv();
    try {
      store.saveSettings({
        ...DEFAULT_GLOBAL_SETTINGS,
        failover: {
          ...DEFAULT_GLOBAL_SETTINGS.failover,
          enableParallelWorktrees: true,
          maxWaveConcurrency: 4,
        },
        cascades: {
          ...DEFAULT_GLOBAL_SETTINGS.cascades,
          worker: [
            { id: "w_pi", providerId: "pi", model: "deepseek-v4", enabled: true },
            { id: "w_codex", providerId: "codex", model: "gpt-5.4", enabled: true },
          ],
        },
      });

      const run = seedActiveRun(store, {
        id: "run_m2_rb_del",
        track: "standard",
        stage: "waves",
        status: "running",
        activeThreadId: null,
        maxWaveConcurrency: 4,
        effectiveConcurrency: 4,
      });

      const now = Date.now();
      const mkSlice = (seq: number, key: string, scope: string) => ({
        id: `wave_rb_${seq}`,
        runId: run.id,
        seq,
        waveKey: key,
        title: `Slice ${key}`,
        dependsOn: [],
        executionMode: "parallel_slices" as const,
        maxConcurrency: 4,
        taskItems: ["Work"],
        allowedScope: [scope],
        exemplars: [],
        negativeCases: [],
        verifyCommands: [],
        status: "pending" as const,
        threadId: null,
        checkpointId: null,
        worktreePath: null,
        branchName: null,
        baseSha: null,
        mergedSha: null,
        mergeStatus: "none" as const,
        activeCandidateId: null,
        activeProviderId: null,
        activeModel: null,
        attemptedCandidateIds: [],
        lastActivityAt: null,
        lastSideEffectHash: null,
        stalledAt: null,
        fastGate: null,
        diffGuard: null,
        summary: null,
        createdAt: now,
        updatedAt: now,
      });
      store.replaceRunWaves(run.id, [
        mkSlice(1, "w1", "src/a/**"),
        mkSlice(2, "w2", "src/b/**"),
      ]);
      store.insertCheckpoint({
        id: "cp_rb_1",
        runId: run.id,
        waveId: "wave_rb_1",
        headSha: "abc1234",
        stashTreeSha: null,
        branchName: "main",
        untrackedFiles: [],
        createdAt: now,
        restoredAt: null,
      });

      await runtime.advanceRun(run.id, true);
      assert.equal(calls.spawns.length, 2);

      // N1: If rollbackCheckpoint fails AFTER stopping active threads, run MUST transition to
      // "blocked" (never deadlocked in waiting_agent with stopped threads) and emit failure event!
      calls.nextRollbackCheckpointOk = false;
      await assert.rejects(
        () => runtime.rollbackWave({ runId: run.id, checkpointId: "cp_rb_1" }),
        /Git rollback failed: stash apply conflict/i,
      );
      const afterFailedRollback = await runtime.getRunDetail(run.id);
      assert.equal(afterFailedRollback.run.status, "blocked");
      assert.equal(afterFailedRollback.run.activeThreadId, null);
      assert.match(afterFailedRollback.run.blockedReason ?? "", /stash apply conflict/i);
      assert.ok(afterFailedRollback.waves.every((w) => w.status === "pending" && w.threadId === null));
      assert.ok(afterFailedRollback.events.some((e) => e.kind === "checkpoint.rollback_failed"));

      // Resume waves, then verify F2: successful rollbackWave stops running threads & detaches/cleans worktrees!
      calls.nextRollbackCheckpointOk = true;
      await runtime.resumeRun(run.id);
      const stopsBeforeRollback = calls.stops.length;
      const rolled = await runtime.rollbackWave({ runId: run.id, checkpointId: "cp_rb_1" });
      assert.equal(rolled.run.status, "paused");
      assert.equal(calls.stops.length - stopsBeforeRollback, 2);
      assert.ok(rolled.waves.every((w) => w.worktreePath === null && w.branchName === null));
      assert.equal(
        calls.hostCalls.filter((c) => c.method === "cleanupSliceWorktree").length,
        2,
      );

      // Re-dispatch waves, then F3: deleteRun stops active threads & cleans worktrees before deleting DB rows!
      await runtime.resumeRun(run.id);
      const stopsBeforeDelete = calls.stops.length;
      const cleanupsBeforeDelete = calls.hostCalls.filter(
        (c) => c.method === "cleanupSliceWorktree",
      ).length;
      const deleted = await runtime.deleteRun(run.id);
      assert.equal(deleted, true);
      assert.equal(calls.stops.length - stopsBeforeDelete, 2);
      assert.equal(
        calls.hostCalls.filter((c) => c.method === "cleanupSliceWorktree").length -
          cleanupsBeforeDelete,
        2,
      );
      assert.equal(store.getRun(run.id), null);
    } finally {
      runtime.dispose();
      db.close();
    }

    // F7: Live provider catalog failure MUST fail closed instead of dispatching unverified candidates!
    const catFail = createMockEnv({ providersListThrows: true });
    try {
      catFail.store.saveSettings({
        ...DEFAULT_GLOBAL_SETTINGS,
        cascades: {
          ...DEFAULT_GLOBAL_SETTINGS.cascades,
          worker: [{ id: "w_pi", providerId: "pi", model: "deepseek-v4", enabled: true }],
        },
      });
      const r = seedActiveRun(catFail.store, {
        id: "run_cat_fail",
        stage: "waves",
        status: "running",
        activeThreadId: null,
      });
      const after = await catFail.runtime.advanceRun(r.id, true);
      assert.equal(after.run.status, "blocked");
      assert.match(after.run.blockedReason ?? "", /catalog_unavailable/i);
      assert.equal(catFail.calls.spawns.length, 0);
      assert.ok(after.events.some((e) => e.kind === "catalog.unavailable"));
    } finally {
      catFail.runtime.dispose();
      catFail.db.close();
    }

    // Serial wave dispatch must preserve checkpointId on sh_waves so resume never takes a duplicate checkpoint
    const cpEnv = createMockEnv();
    try {
      cpEnv.store.saveSettings({
        ...DEFAULT_GLOBAL_SETTINGS,
        cascades: {
          ...DEFAULT_GLOBAL_SETTINGS.cascades,
          worker: [{ id: "w_pi", providerId: "pi", model: "deepseek-v4", enabled: true }],
        },
      });
      const r = seedActiveRun(cpEnv.store, {
        id: "run_cp_preserve",
        stage: "waves",
        status: "running",
        activeThreadId: null,
      });
      const afterDispatch = await cpEnv.runtime.advanceRun(r.id, true);
      assert.equal(afterDispatch.checkpoints.length, 1);
      assert.equal(afterDispatch.waves[0]?.checkpointId, afterDispatch.checkpoints[0]?.id);
      await cpEnv.runtime.pauseRun(r.id, "pause check");
      const afterResume = await cpEnv.runtime.resumeRun(r.id);
      assert.equal(afterResume.checkpoints.length, 1);
      assert.equal(afterResume.waves[0]?.checkpointId, afterDispatch.checkpoints[0]?.id);
    } finally {
      cpEnv.runtime.dispose();
      cpEnv.db.close();
    }

    // Single-pass standard submitPlan persists inline preflight grounding for downstream workers
    const spEnv = createMockEnv();
    try {
      spEnv.store.saveSettings({
        ...DEFAULT_GLOBAL_SETTINGS,
        cascades: {
          ...DEFAULT_GLOBAL_SETTINGS.cascades,
          plan: [{ id: "p_pi", providerId: "pi", model: "deepseek-v4", enabled: true }],
          worker: [{ id: "w_pi", providerId: "pi", model: "deepseek-v4", enabled: true }],
        },
      });
      const r = seedActiveRun(spEnv.store, {
        id: "run_single_pass_plan",
        track: "standard",
        stage: "plan",
        status: "waiting_agent",
        activeThreadId: "thr_plan_sp",
        activeModelStage: "plan",
        autoApprovePlan: true,
        preflight: null,
      });
      const submitted = await spEnv.runtime.submitPlan({
        runId: r.id,
        callerThreadId: "thr_plan_sp",
        plan: {
          summary: "Single-pass plan with inline grounding",
          preflight: {
            exemplars: ["src/existing.ts"],
            callers: ["src/router.ts"],
            risks: ["index.ts hotspot"],
            negativeCases: ["rejects empty id"],
          },
          waves: [
            {
              waveKey: "w1",
              title: "Implement core",
              dependsOn: [],
              executionMode: "serial",
              maxConcurrency: 1,
              taskItems: ["Implement helper"],
              allowedScope: ["src/core.ts"],
              exemplars: [],
              negativeCases: [],
              verifyCommands: ["npm test"],
            },
          ],
        },
      });
      assert.equal(submitted.run.stage, "waves");
      assert.deepEqual(submitted.run.preflight?.exemplars, ["src/existing.ts"]);
      assert.deepEqual(submitted.run.preflight?.callers, ["src/router.ts"]);
      assert.deepEqual(submitted.run.preflight?.risks, ["index.ts hotspot"]);
      assert.deepEqual(submitted.run.preflight?.negativeCases, ["rejects empty id"]);
      // P2-2: inline preflight grounding must also backfill newly built wave exemplars & negativeCases
      assert.deepEqual(submitted.waves[0]?.exemplars, ["src/existing.ts"]);
      assert.deepEqual(submitted.waves[0]?.negativeCases, ["rejects empty id"]);
    } finally {
      spEnv.runtime.dispose();
      spEnv.db.close();
    }
  });

  it("binds origin parent thread with parentNotifications='off', sends deduplicated curated milestone notices, and falls back safely if parent dies", async () => {
    const env = createMockEnv();
    try {
      env.store.saveSettings({
        ...DEFAULT_GLOBAL_SETTINGS,
        bindOriginParentThread: true,
        parentMilestoneNotifications: "milestones",
        cascades: {
          ...DEFAULT_GLOBAL_SETTINGS.cascades,
          plan: [{ id: "p_pi", providerId: "pi", model: "deepseek-v4", enabled: true }],
          worker: [{ id: "w_pi", providerId: "pi", model: "deepseek-v4", enabled: true }],
          diff_review: [{ id: "r_codex", providerId: "codex", model: "gpt-5.4", enabled: true }],
        },
      });
      env.calls.mockThreads.thr_origin_main = {
        status: "idle",
        projectId: "proj_sample0001",
      };

      // 1. Seed a standard run bound to thr_origin_main -> stage thread spawns under parent with parentNotifications='off'
      const run = seedActiveRun(env.store, {
        id: "run_parent_bind",
        track: "standard",
        stage: "plan",
        status: "running",
        activeThreadId: null,
        originThreadId: "thr_origin_main",
        lastParentNoticeKey: null,
        autoApprovePlan: false,
      });

      const afterDispatch = await env.runtime.advanceRun(run.id, true);
      await env.runtime.flushParentNotifications();
      assert.equal(env.calls.spawns.length, 1);
      assert.equal(env.calls.spawns[0]?.parentThreadId, "thr_origin_main");
      assert.equal(env.calls.spawns[0]?.parentNotifications, "off");
      // Intermediate waiting_agent dispatch sends ZERO noise messages to parent
      assert.equal(env.calls.sends.length, 0);

      // Thread snapshot for origin parent thread automatically resolves the bound Run
      const snap = await env.runtime.getThreadSnapshot({
        threadId: "thr_origin_main",
        projectId: "proj_sample0001",
      });
      assert.equal(snap.activeRun?.run.id, run.id);

      // 2. Submitting draft plan enters waiting_approval -> sends exactly ONE curated notice to thr_origin_main
      const planThreadId = afterDispatch.run.activeThreadId;
      assert.ok(planThreadId);
      await env.runtime.submitPlan({
        runId: run.id,
        callerThreadId: planThreadId,
        plan: {
          summary: "Clean single wave plan",
          waves: [
            {
              waveKey: "w1",
              title: "Implement feature",
              dependsOn: [],
              executionMode: "serial",
              maxConcurrency: 1,
              taskItems: ["Do work"],
              allowedScope: ["src/a.ts"],
              exemplars: [],
              negativeCases: [],
              verifyCommands: ["npm test"],
            },
          ],
        },
      });
      await env.runtime.flushParentNotifications();
      assert.equal(env.calls.sends.length, 1);
      assert.equal(env.calls.sends[0]?.threadId, "thr_origin_main");
      assert.equal(env.calls.sends[0]?.senderThreadId, planThreadId);
      assert.equal(env.calls.sends[0]?.originPluginId, "spec-harness");
      const firstSentInput = env.calls.sends[0]?.input as
        | Array<{ text?: string; visibility?: string }>
        | undefined;
      assert.match(String(firstSentInput?.[0]?.text ?? ""), /Wave DAG 待审批/);
      assert.equal(firstSentInput?.[1]?.visibility, "agent-only");
      assert.match(String(firstSentInput?.[1]?.text ?? ""), /plan\.approve/);

      // Re-publishing same waiting_approval state must NOT duplicate parent notification
      const firstPlanNoticeKey = env.store.getRun(run.id)?.lastParentNoticeKey;
      assert.ok(firstPlanNoticeKey);
      await env.runtime.advanceRun(run.id, false);
      await env.runtime.flushParentNotifications();
      assert.equal(env.calls.sends.length, 1);

      // P1-1 + P2-1: Rejecting plan and resubmitting a revised plan with the EXACT SAME topology
      // (even differing only in digits/paths) MUST produce a distinct SHA-256 noticeKey and notify parent again!
      const rejected = await env.runtime.rejectPlan({
        runId: run.id,
        feedback: "Narrow allowedScope to docs/2025/a.ts",
      });
      await env.runtime.flushParentNotifications();
      assert.equal(rejected.run.lastParentNoticeKey, null);
      const revisedPlanThreadId = rejected.run.activeThreadId;
      assert.ok(revisedPlanThreadId);
      await env.runtime.submitPlan({
        runId: run.id,
        callerThreadId: revisedPlanThreadId,
        plan: {
          summary: "Fix 2 files in docs/2024",
          waves: [
            {
              waveKey: "w1",
              title: "Implement feature",
              dependsOn: [],
              executionMode: "serial",
              maxConcurrency: 1,
              taskItems: ["Do work"],
              allowedScope: ["docs/2024/a.ts"],
              exemplars: [],
              negativeCases: [],
              verifyCommands: ["npm test"],
            },
          ],
        },
      });
      await env.runtime.flushParentNotifications();
      assert.equal(env.calls.sends.length, 2);
      const key2024 = env.store.getRun(run.id)?.lastParentNoticeKey;

      const rejected2 = await env.runtime.rejectPlan({
        runId: run.id,
        feedback: "Update year 2025",
      });
      await env.runtime.flushParentNotifications();
      const revisedPlanThreadId2 = rejected2.run.activeThreadId;
      assert.ok(revisedPlanThreadId2);
      await env.runtime.submitPlan({
        runId: run.id,
        callerThreadId: revisedPlanThreadId2,
        plan: {
          summary: "Fix 3 files in docs/2025",
          waves: [
            {
              waveKey: "w1",
              title: "Implement feature",
              dependsOn: [],
              executionMode: "serial",
              maxConcurrency: 1,
              taskItems: ["Do work"],
              allowedScope: ["docs/2025/a.ts"],
              exemplars: [],
              negativeCases: [],
              verifyCommands: ["npm test"],
            },
          ],
        },
      });
      await env.runtime.flushParentNotifications();
      assert.equal(env.calls.sends.length, 3);
      const key2025 = env.store.getRun(run.id)?.lastParentNoticeKey;
      assert.ok(key2024 && key2025 && key2024 !== key2025);

      // P2-2: Single transient send failure on a quiet waiting_approval/blocked milestone auto-retries WITHOUT needing another event!
      const savedCascades = env.store.getSettings().cascades;
      env.store.saveSettings({
        ...env.store.getSettings(),
        cascades: { ...savedCascades, plan: [], worker: [] },
      });
      env.calls.mockThreads.thr_auto_retry_parent = {
        status: "idle",
        projectId: "proj_sample0001",
        failSendRemaining: 1,
      };
      const autoRetryRun = seedActiveRun(env.store, {
        id: "run_notify_auto_retry",
        track: "standard",
        stage: "plan",
        status: "running",
        activeThreadId: null,
        originThreadId: "thr_auto_retry_parent",
        lastParentNoticeKey: null,
      });
      const sendsBeforeAutoRetry = env.calls.sends.length;
      await env.runtime.advanceRun(autoRetryRun.id, true);
      await env.runtime.flushParentNotifications();
      assert.equal(env.calls.sends.length, sendsBeforeAutoRetry + 1);
      assert.ok(env.store.getRun(autoRetryRun.id)?.lastParentNoticeKey);

      // P1-1 (blocked -> advanceRun -> same blocker MUST also reset key and re-notify!)
      await env.runtime.advanceRun(autoRetryRun.id, true);
      await env.runtime.flushParentNotifications();
      assert.equal(env.calls.sends.length, sendsBeforeAutoRetry + 2);

      // P2-3 + P1-1: Exhausting all 3 transient send failures leaves lastParentNoticeKey null; resumeRun retries cleanly
      env.calls.mockThreads.thr_retry_parent = {
        status: "idle",
        projectId: "proj_sample0001",
        failSendRemaining: 3,
      };
      const retryRun = seedActiveRun(env.store, {
        id: "run_notify_retry",
        track: "standard",
        stage: "plan",
        status: "running",
        activeThreadId: null,
        originThreadId: "thr_retry_parent",
        lastParentNoticeKey: null,
      });
      const sendsBeforeRetry = env.calls.sends.length;
      await env.runtime.advanceRun(retryRun.id, true);
      await env.runtime.flushParentNotifications();
      assert.equal(env.store.getRun(retryRun.id)?.status, "blocked");
      assert.equal(env.calls.sends.length, sendsBeforeRetry);
      assert.equal(env.store.getRun(retryRun.id)?.lastParentNoticeKey, null);
      // Resuming & hitting blocker retries delivery -> succeeds and persists noticeKey
      await env.runtime.resumeRun(retryRun.id);
      await env.runtime.flushParentNotifications();
      assert.equal(env.calls.sends.length, sendsBeforeRetry + 1);
      assert.ok(env.store.getRun(retryRun.id)?.lastParentNoticeKey);
      // Resuming again & re-blocking on identical reason resets key and sends a fresh notice
      await env.runtime.resumeRun(retryRun.id);
      await env.runtime.flushParentNotifications();
      assert.equal(env.calls.sends.length, sendsBeforeRetry + 2);
      // Restore cascades for remaining checks
      env.store.saveSettings({
        ...env.store.getSettings(),
        cascades: savedCascades,
      });

      // P2-2 / P2-3: Transient socket error AND generic "Host not found" during spawn error MUST preserve originThreadId
      env.calls.mockThreads.thr_transient_parent = {
        status: "idle",
        projectId: "proj_sample0001",
        failSpawnAsParent: true,
        failGetError: "Host not found",
      };
      const transientRun = seedActiveRun(env.store, {
        id: "run_transient_get",
        track: "standard",
        stage: "plan",
        status: "running",
        activeThreadId: null,
        originThreadId: "thr_transient_parent",
        lastParentNoticeKey: null,
      });
      await assert.rejects(() => env.runtime.advanceRun(transientRun.id, true), /Parent thread/);
      assert.equal(env.store.getRun(transientRun.id)?.originThreadId, "thr_transient_parent");

      // 3. When origin parent thread is confirmed deleted mid-run, spawnStageThread falls back to top-level spawn cleanly
      env.calls.mockThreads.thr_origin_main = {
        status: "idle",
        projectId: "proj_sample0001",
        deletedAt: Date.now(),
        failSpawnAsParent: true,
      };
      const approved = await env.runtime.approvePlan({ runId: run.id });
      await env.runtime.flushParentNotifications();
      assert.equal(approved.run.stage, "waves");
      assert.equal(approved.run.status, "waiting_agent");
      assert.equal(approved.run.originThreadId, null);
      const lastSpawn = env.calls.spawns[env.calls.spawns.length - 1];
      assert.equal(lastSpawn?.parentThreadId, undefined);
      assert.ok(approved.events.some((e) => e.kind === "parent.binding_fallback"));

      // P1-2: Global bindOriginParentThread=false MUST NOT override a run that explicitly bound originThreadId!
      env.store.saveSettings({
        ...env.store.getSettings(),
        bindOriginParentThread: false,
        parentMilestoneNotifications: "milestones",
      });
      env.calls.mockThreads.thr_per_run_override = { status: "idle", projectId: "proj_sample0001" };
      const overrideRun = seedActiveRun(env.store, {
        id: "run_per_run_override",
        track: "standard",
        stage: "plan",
        status: "running",
        activeThreadId: null,
        originThreadId: "thr_per_run_override",
        lastParentNoticeKey: null,
      });
      await env.runtime.advanceRun(overrideRun.id, true);
      const overrideSpawn = env.calls.spawns[env.calls.spawns.length - 1];
      assert.equal(overrideSpawn?.parentThreadId, "thr_per_run_override");
      assert.equal(overrideSpawn?.parentNotifications, "off");

      // 4. raw_auto mode passes parentNotifications='auto' to threads.spawn and suppresses duplicate Host notices
      env.store.saveSettings({
        ...env.store.getSettings(),
        bindOriginParentThread: true,
        parentMilestoneNotifications: "raw_auto",
      });
      env.calls.mockThreads.thr_raw_parent = { status: "idle", projectId: "proj_sample0001" };
      const rawRun = seedActiveRun(env.store, {
        id: "run_raw_auto",
        track: "standard",
        stage: "plan",
        status: "running",
        activeThreadId: null,
        originThreadId: "thr_raw_parent",
        lastParentNoticeKey: null,
      });
      await env.runtime.advanceRun(rawRun.id, true);
      const rawSpawn = env.calls.spawns[env.calls.spawns.length - 1];
      assert.equal(rawSpawn?.parentThreadId, "thr_raw_parent");
      assert.equal(rawSpawn?.parentNotifications, "auto");
    } finally {
      env.runtime.dispose();
      env.db.close();
    }
  });

  it("P0-1: parallel blind review Slot 0 idle after submit NEVER fail-closes while Slot 1 runs, and re-dispatch clears stale votes", async () => {
    const env = createMockEnv();
    try {
      env.store.saveSettings({
        ...DEFAULT_GLOBAL_SETTINGS,
        failover: {
          ...DEFAULT_GLOBAL_SETTINGS.failover,
          parallelReviewers: 2,
          heterogeneousReview: false,
        },
        cascades: {
          ...DEFAULT_GLOBAL_SETTINGS.cascades,
          diff_review: [
            { id: "rev_a", providerId: "pi", model: "deepseek-v4", enabled: true },
            { id: "rev_b", providerId: "codex", model: "gpt-5.4", enabled: true },
          ],
        },
      });
      const run = seedActiveRun(env.store, {
        id: "run_p01_panel",
        track: "standard",
        stage: "review",
        status: "running",
        reviewRound: 0,
        activeThreadId: null,
        optionsOverride: { efficiency: { parentDeliverySignOff: "off" } },
      });

      // Pre-seed a stale vote row for round 1 to prove fresh dispatch clears stale round votes
      env.store.upsertReviewVote({
        id: "vote_stale",
        runId: run.id,
        reviewRound: 1,
        slotIndex: 0,
        threadId: "thr_stale_old",
        candidateId: "rev_a",
        providerId: "pi",
        model: "deepseek-v4",
        vendorFamily: "deepseek",
        lens: "spec-and-edge",
        status: "submitted",
        verdict: "fail",
        summary: "stale",
        findingsCount: 1,
        error: null,
        createdAt: Date.now() - 10_000,
        completedAt: Date.now() - 9_000,
      });

      const dispatched = await env.runtime.advanceRun(run.id, true);
      const votes = dispatched.reviewVotes.filter((v) => v.reviewRound === 1);
      assert.equal(votes.length, 2);
      assert.equal(votes.some((v) => v.id === "vote_stale"), false);
      const slot0 = votes.find((v) => v.slotIndex === 0);
      const slot1 = votes.find((v) => v.slotIndex === 1);
      assert.ok(slot0 && slot1);

      // Slot 0 submits PASS while Slot 1 is still running -> activeThreadId must advance to Slot 1!
      const afterSlot0 = await env.runtime.submitReview({
        runId: run.id,
        callerThreadId: slot0.threadId,
        verdict: { verdict: "pass", summary: "Slot 0 clean", findings: [], closures: [] },
      });
      assert.equal(afterSlot0.run.stage, "review");
      assert.equal(afterSlot0.run.status, "waiting_agent");
      assert.equal(afterSlot0.run.activeThreadId, slot1.threadId);

      // Slot 0 now emits thread.idle with non-JSON text -> MUST be ignored idempotently (NO fail-closed remediation)!
      await env.runtime.handleThreadIdle({
        threadId: slot0.threadId,
        lastAssistantText: "Done submitting my review.",
      });
      const midState = env.store.getRun(run.id);
      assert.equal(midState?.stage, "review");
      assert.equal(midState?.status, "waiting_agent");
      assert.equal(midState?.activeThreadId, slot1.threadId);

      // Slot 1 submits PASS -> panel finalizes cleanly and advances to milestone_gate!
      const afterSlot1 = await env.runtime.submitReview({
        runId: run.id,
        callerThreadId: slot1.threadId,
        verdict: { verdict: "pass", summary: "Slot 1 clean", findings: [], closures: [] },
      });
      assert.equal(afterSlot1.run.stage, "completed");
      assert.equal(afterSlot1.run.status, "completed");
    } finally {
      env.runtime.dispose();
      env.db.close();
    }
  });

  it("P0-2 & in_place: auto runs post-foundation parallel slices in-place with 1x Frontier Barrier gate; explicit worktree mode auto-commits WIP and squashes on archive", async () => {
    const env = createMockEnv();
    try {
      env.store.saveSettings({
        ...DEFAULT_GLOBAL_SETTINGS,
        autoCommitOnArchive: true,
        failover: {
          ...DEFAULT_GLOBAL_SETTINGS.failover,
          enableParallelWorktrees: true,
          parallelIsolation: "auto",
          maxWaveConcurrency: 4,
          parallelReviewers: 1,
        },
        cascades: {
          ...DEFAULT_GLOBAL_SETTINGS.cascades,
          worker: [
            { id: "w_pi", providerId: "pi", model: "deepseek-v4", quotaPoolKey: "pool-pi", enabled: true },
            { id: "w_codex", providerId: "codex", model: "gpt-5.4", quotaPoolKey: "pool-codex", enabled: true },
          ],
          diff_review: [{ id: "r_g", providerId: "antigravity-pro", model: "gemini-4-hydrogen", enabled: true }],
        },
      });

      // Part A: in_place parallel under auto after passed serial w1
      const inPlaceRun = seedActiveRun(env.store, {
        id: "run_inplace_demo",
        track: "standard",
        stage: "waves",
        status: "running",
        activeThreadId: null,
        maxWaveConcurrency: 4,
        effectiveConcurrency: 4,
      });
      const now = Date.now();
      const baseW = {
        runId: inPlaceRun.id,
        taskItems: ["Implement slice"],
        exemplars: [],
        negativeCases: [],
        verifyCommands: [],
        threadId: null,
        checkpointId: null,
        worktreePath: null,
        branchName: null,
        baseSha: null,
        mergedSha: null,
        mergeStatus: "none" as const,
        activeCandidateId: null,
        activeProviderId: null,
        activeModel: null,
        attemptedCandidateIds: [],
        lastActivityAt: null,
        lastSideEffectHash: null,
        stalledAt: null,
        fastGate: null,
        diffGuard: null,
        summary: null,
        createdAt: now,
        updatedAt: now,
      };
      env.store.replaceRunWaves(inPlaceRun.id, [
        { ...baseW, id: "w_ip_1", seq: 1, waveKey: "w1", title: "Foundation", dependsOn: [], executionMode: "serial", maxConcurrency: 1, allowedScope: ["src/shared/**"], status: "passed" },
        { ...baseW, id: "w_ip_2a", seq: 2, waveKey: "w2a", title: "Slice A", dependsOn: ["w1"], executionMode: "parallel_slices", isolationHint: "in_place", maxConcurrency: 2, allowedScope: ["src/a/**"], status: "pending" },
        { ...baseW, id: "w_ip_2b", seq: 3, waveKey: "w2b", title: "Slice B", dependsOn: ["w1"], executionMode: "parallel_slices", isolationHint: "in_place", maxConcurrency: 2, allowedScope: ["src/b/**"], status: "pending" },
      ]);

      const d1 = await env.runtime.advanceRun(inPlaceRun.id, true);
      const w2a = d1.waves.find((w) => w.waveKey === "w2a");
      const w2b = d1.waves.find((w) => w.waveKey === "w2b");
      assert.equal(w2a?.isolationMode, "in_place");
      assert.equal(w2b?.isolationMode, "in_place");
      assert.equal(w2a?.worktreePath, null);
      assert.equal(w2b?.worktreePath, null);
      assert.equal(
        env.calls.hostCalls.filter((c) => c.method === "createSliceWorktree").length,
        0,
      );

      // Submit w2a -> runs slice-scoped scanAntiGoodhart, does NOT run full fast gate yet (waiting on w2b at Frontier Barrier!)
      assert.ok(w2a?.threadId && w2b?.threadId);
      const gatesBeforeW2a = env.calls.hostCalls.filter((c) => c.method === "runGates").length;
      const after2a = await env.runtime.submitWave({
        runId: inPlaceRun.id,
        callerThreadId: w2a.threadId,
        summary: "Slice A done",
      });
      assert.equal(after2a.waves.find((w) => w.waveKey === "w2a")?.status, "passed");
      assert.equal(after2a.run.stage, "waves");
      assert.equal(env.calls.hostCalls.filter((c) => c.method === "runGates").length, gatesBeforeW2a);
      const sliceScans = env.calls.hostCalls.filter(
        (c) => c.method === "scanAntiGoodhart" && Array.isArray(c.input.scopeFilter),
      );
      assert.equal(sliceScans.length, 1);

      // Submit w2b -> Frontier Barrier runs 1x Host Fast Gate + Diff Guard and advances to review!
      const after2b = await env.runtime.submitWave({
        runId: inPlaceRun.id,
        callerThreadId: w2b.threadId,
        summary: "Slice B done",
      });
      assert.equal(after2b.run.stage, "review");
      assert.equal(
        env.calls.hostCalls.filter((c) => c.method === "runGates").length,
        gatesBeforeW2a + 1,
      );

      // Part B: Explicit worktree mode on dirty prior foundation wave -> auto WIP localCommit + archive squashToBaseSha!
      env.calls.dirtyCount = 3;
      const wtRun = seedActiveRun(env.store, {
        id: "run_wt_wip_squash",
        track: "lite",
        stage: "waves",
        status: "running",
        baseSha: "base_sha_0001",
        activeThreadId: null,
        maxWaveConcurrency: 2,
        effectiveConcurrency: 2,
        optionsOverride: { parallelIsolation: "worktree" },
      });
      env.store.replaceRunWaves(wtRun.id, [
        { ...baseW, runId: wtRun.id, id: "w_wt_1", seq: 1, waveKey: "w1", title: "Foundation", dependsOn: [], executionMode: "serial", maxConcurrency: 1, allowedScope: ["src/shared/**"], status: "passed" },
        { ...baseW, runId: wtRun.id, id: "w_wt_2a", seq: 2, waveKey: "w2a", title: "WT A", dependsOn: ["w1"], executionMode: "parallel_slices", maxConcurrency: 2, allowedScope: ["src/a/**"], status: "pending" },
        { ...baseW, runId: wtRun.id, id: "w_wt_2b", seq: 3, waveKey: "w2b", title: "WT B", dependsOn: ["w1"], executionMode: "parallel_slices", maxConcurrency: 2, allowedScope: ["src/b/**"], status: "pending" },
      ]);
      const wtDispatched = await env.runtime.advanceRun(wtRun.id, true);
      assert.equal(wtDispatched.run.wipCommitCount, 1);
      assert.ok(
        env.calls.hostCalls.some(
          (c) => c.method === "localCommit" && String(c.input.message ?? "").includes("wip foundation"),
        ),
      );
      const wtA = wtDispatched.waves.find((w) => w.waveKey === "w2a");
      const wtB = wtDispatched.waves.find((w) => w.waveKey === "w2b");
      assert.ok(wtA?.threadId && wtB?.threadId && wtA.worktreePath && wtB.worktreePath);
      await env.runtime.submitWave({ runId: wtRun.id, callerThreadId: wtA.threadId, summary: "A" });
      const wtReview = await env.runtime.submitWave({ runId: wtRun.id, callerThreadId: wtB.threadId, summary: "B" });
      assert.equal(wtReview.run.stage, "review");
      const revThread = wtReview.run.activeThreadId;
      assert.ok(revThread);
      const wtDone = await env.runtime.submitReview({
        runId: wtRun.id,
        callerThreadId: revThread,
        verdict: { verdict: "pass", summary: "ok", findings: [], closures: [] },
      });
      assert.equal(wtDone.run.stage, "completed");
      assert.ok(
        env.calls.hostCalls.some(
          (c) => c.method === "localCommit" && c.input.squashToBaseSha === "base_sha_0001",
        ),
      );
    } finally {
      env.runtime.dispose();
      env.db.close();
    }
  });

  it("P0-3, P1-4 & P1-3: atomic Amendment scopeAdditions, sibling overlap guard, run.update_options isolation, and progress heartbeat", async () => {
    const env = createMockEnv();
    try {
      env.store.saveSettings({
        ...DEFAULT_GLOBAL_SETTINGS,
        bindOriginParentThread: true,
        parentMilestoneNotifications: "milestones",
        parentProgressHeartbeatMin: 1,
        failover: {
          ...DEFAULT_GLOBAL_SETTINGS.failover,
          parallelIsolation: "in_place",
          maxWaveConcurrency: 2,
        },
        cascades: {
          ...DEFAULT_GLOBAL_SETTINGS.cascades,
          worker: [{ id: "w_pi", providerId: "pi", model: "deepseek-v4", enabled: true }],
        },
      });
      env.calls.mockThreads.thr_parent_hb = { status: "idle", projectId: "proj_sample0001" };

      const run = seedActiveRun(env.store, {
        id: "run_p03_p14",
        track: "standard",
        stage: "waves",
        status: "waiting_agent",
        originThreadId: "thr_parent_hb",
        activeThreadId: "thr_w1",
        lastParentProgressAt: Date.now() - 120_000,
      });
      const now = Date.now();
      const baseW = {
        runId: run.id,
        taskItems: ["Work"],
        exemplars: [],
        negativeCases: [],
        verifyCommands: [],
        checkpointId: null,
        worktreePath: null,
        branchName: null,
        baseSha: null,
        mergedSha: null,
        mergeStatus: "none" as const,
        activeCandidateId: "w_pi",
        activeProviderId: "pi",
        activeModel: "deepseek-v4",
        attemptedCandidateIds: [],
        lastActivityAt: now,
        lastSideEffectHash: null,
        stalledAt: null,
        fastGate: null,
        diffGuard: null,
        summary: null,
        createdAt: now,
        updatedAt: now,
      };
      env.store.replaceRunWaves(run.id, [
        { ...baseW, id: "wave_a", seq: 1, waveKey: "w1", title: "Slice A", dependsOn: [], executionMode: "parallel_slices", isolationMode: "in_place", maxConcurrency: 2, allowedScope: ["src/a/**"], status: "running", threadId: "thr_w1" },
        { ...baseW, id: "wave_b", seq: 2, waveKey: "w2", title: "Slice B", dependsOn: [], executionMode: "parallel_slices", isolationMode: "in_place", maxConcurrency: 2, allowedScope: ["src/b/**"], status: "running", threadId: "thr_w2" },
      ]);
      env.calls.mockThreads.thr_w1 = { status: "idle", projectId: "proj_sample0001" };

      // 1. Worker w1 proposes amendment requesting structured scopeAdditions -> operator approval atomically updates w1.allowedScope!
      const amd = await env.runtime.proposeAmendment({
        runId: run.id,
        callerThreadId: "thr_w1",
        targetFile: "tasks.md",
        reason: "Stale protocol test assertion needs update",
        proposedChange: "Include src/protocol.test.ts in w1",
        scopeAdditions: ["src/protocol.test.ts"],
      });
      assert.deepEqual(amd.scopeAdditions, ["src/protocol.test.ts"]);
      assert.equal(amd.targetWaveKey, "w1");
      await env.runtime.flushParentNotifications();

      const approved = await env.runtime.decideAmendment({
        runId: run.id,
        amendmentId: amd.id,
        status: "approved",
        note: "Approved scope unlock",
      });
      const updatedW1 = approved.waves.find((w) => w.waveKey === "w1");
      assert.ok(updatedW1?.allowedScope.includes("src/protocol.test.ts"));
      assert.ok(approved.events.some((e) => e.kind === "wave.scope_expanded"));
      // Worker w1 was woken with expanded scope message
      assert.ok(env.calls.sends.some((s) => s.threadId === "thr_w1"));

      // 2. wave.expand_scope MUST reject overlap with concurrent running sibling wave w2 (`src/b/**`) and protected globs
      await assert.rejects(
        () =>
          env.runtime.expandWaveScope({
            runId: run.id,
            waveKey: "w1",
            paths: ["src/b/file.ts"],
          }),
        /overlaps active concurrent wave/i,
      );
      await assert.rejects(
        () =>
          env.runtime.expandWaveScope({
            runId: run.id,
            waveKey: "w1",
            paths: ["../escape.ts"],
          }),
        /Invalid scope path/i,
      );

      // 3. run.update_options overrides per-run settings without mutating global settings
      const beforeGlobalDuration = env.store.getSettings().budget.maxDurationMin;
      const updatedOpts = await env.runtime.updateRunOptions({
        runId: run.id,
        options: { maxDurationMin: 240, parallelReviewers: 1, parallelIsolation: "worktree" },
      });
      assert.equal(updatedOpts.run.optionsOverride?.maxDurationMin, 240);
      assert.equal(updatedOpts.run.optionsOverride?.parallelReviewers, 1);
      assert.equal(env.store.getSettings().budget.maxDurationMin, beforeGlobalDuration);

      // 4. Progress heartbeat fires once on real progress event when >= parentProgressHeartbeatMin elapsed
      const parentSendsBefore = env.calls.sends.filter((s) => s.threadId === "thr_parent_hb").length;
      const expanded = await env.runtime.expandWaveScope({
        runId: run.id,
        waveKey: "w1",
        paths: ["src/extra.ts"],
        reason: "Heartbeat check",
      });
      assert.ok(expanded.waves.find((w) => w.waveKey === "w1")?.allowedScope.includes("src/extra.ts"));
      // Simulate >= parentProgressHeartbeatMin elapsed since last parent notice/heartbeat
      env.store.setRunLastParentProgressAt(run.id, Date.now() - 120_000);
      await env.runtime.submitWave({
        runId: run.id,
        callerThreadId: "thr_w1",
        summary: "Slice A finished",
      });
      await env.runtime.flushParentNotifications();
      const parentSendsAfter = env.calls.sends.filter((s) => s.threadId === "thr_parent_hb");
      assert.equal(parentSendsAfter.length, parentSendsBefore + 1);
      const hbPayload = parentSendsAfter[parentSendsAfter.length - 1];
      assert.equal(hbPayload?.originPluginId, "spec-harness");
      const hbInput = hbPayload?.input as Array<{ text?: string; visibility?: string }> | undefined;
      assert.match(String(hbInput?.[0]?.text ?? ""), /进度心跳/);
      assert.equal(hbInput?.[1]?.visibility, "agent-only");
    } finally {
      env.runtime.dispose();
      env.db.close();
    }
  });

  it("Round-1 runtime regressions (P0-1/P0-2/P1-1..P1-10/P2-3..P2-9): remediation amendment wake, parallel sibling resume, merge/strict scope, GAP lock, budget gate, WIP fail-closed & unwind, restoreScopedFiles, 429 preservation, sender fallback", async () => {
    const env = createMockEnv();
    try {
      env.store.saveSettings({
        ...DEFAULT_GLOBAL_SETTINGS,
        bindOriginParentThread: true,
        parentMilestoneNotifications: "milestones",
        autoCommitOnArchive: false,
        failover: {
          ...DEFAULT_GLOBAL_SETTINGS.failover,
          parallelReviewers: 2,
          heterogeneousReview: false,
          parallelIsolation: "in_place",
          maxWaveConcurrency: 4,
        },
        cascades: {
          ...DEFAULT_GLOBAL_SETTINGS.cascades,
          worker: [{ id: "w_pi", providerId: "pi", model: "deepseek-v4", enabled: true }],
          remediation: [{ id: "rem_pi", providerId: "pi", model: "deepseek-v4", enabled: true }],
          diff_review: [
            { id: "r_a", providerId: "pi", model: "deepseek-v4", enabled: true },
            { id: "r_b", providerId: "codex", model: "gpt-5.4", enabled: true },
          ],
        },
      });

      const now = Date.now();
      const baseW = {
        taskItems: ["Task"],
        exemplars: [],
        negativeCases: [],
        verifyCommands: [],
        checkpointId: null,
        worktreePath: null,
        branchName: null,
        baseSha: null,
        mergedSha: null,
        mergeStatus: "none" as const,
        activeCandidateId: "w_pi",
        activeProviderId: "pi",
        activeModel: "deepseek-v4",
        attemptedCandidateIds: [],
        lastActivityAt: now,
        lastSideEffectHash: null,
        stalledAt: null,
        fastGate: null,
        diffGuard: null,
        summary: null,
        createdAt: now,
        updatedAt: now,
      };

      // 1. P1-1: Amendment in remediation keeps waveId=null & wakes remediation thread (NOT old passed wave thread!)
      const remRun = seedActiveRun(env.store, {
        id: "run_r1_rem_amd",
        track: "standard",
        stage: "remediation",
        status: "waiting_agent",
        activeThreadId: "thr_remediation_active",
        currentWaveIndex: 0,
      });
      env.store.replaceRunWaves(remRun.id, [
        { ...baseW, runId: remRun.id, id: "w_old_passed", seq: 1, waveKey: "w1", title: "Old", dependsOn: [], executionMode: "serial", maxConcurrency: 1, allowedScope: ["src/old.ts"], status: "passed", threadId: "thr_old_worker" },
      ]);
      env.calls.mockThreads.thr_remediation_active = { status: "idle", projectId: "proj_sample0001" };
      env.calls.mockThreads.thr_old_worker = { status: "idle", projectId: "proj_sample0001" };
      const remAmd = await env.runtime.proposeAmendment({
        runId: remRun.id,
        callerThreadId: "thr_remediation_active",
        targetFile: "design.md",
        reason: "Spec mismatch discovered during remediation",
        proposedChange: "Clarify retry timeout unit",
      });
      assert.equal(remAmd.waveId, null);
      const sendsBeforeRemApprove = env.calls.sends.length;
      await env.runtime.decideAmendment({
        runId: remRun.id,
        amendmentId: remAmd.id,
        status: "approved",
      });
      const remWakeSend = env.calls.sends[sendsBeforeRemApprove];
      assert.equal(remWakeSend?.threadId, "thr_remediation_active");
      assert.equal(env.store.getRun(remRun.id)?.activeThreadId, "thr_remediation_active");

      // 2. P1-2, P1-3, P1-4: Parallel frontier amendment stops sibling, merges scopeAdditions, rejects bad targetWaveKey, and resumes BOTH siblings!
      const parRun = seedActiveRun(env.store, {
        id: "run_r1_par_amd",
        track: "standard",
        stage: "waves",
        status: "waiting_agent",
        activeThreadId: "thr_par_a",
      });
      env.store.replaceRunWaves(parRun.id, [
        { ...baseW, runId: parRun.id, id: "w_par_a", seq: 1, waveKey: "w2a", title: "A", dependsOn: [], executionMode: "parallel_slices", isolationMode: "in_place", maxConcurrency: 2, allowedScope: ["src/a/**"], status: "running", threadId: "thr_par_a" },
        { ...baseW, runId: parRun.id, id: "w_par_b", seq: 2, waveKey: "w2b", title: "B", dependsOn: [], executionMode: "parallel_slices", isolationMode: "in_place", maxConcurrency: 2, allowedScope: ["src/b/**"], status: "running", threadId: "thr_par_b" },
      ]);
      env.calls.mockThreads.thr_par_a = { status: "idle", projectId: "proj_sample0001" };
      env.calls.mockThreads.thr_par_b = { status: "idle", projectId: "proj_sample0001" };
      const stopsBeforeParAmd = env.calls.stops.length;
      const parAmd = await env.runtime.proposeAmendment({
        runId: parRun.id,
        callerThreadId: "thr_par_a",
        targetFile: "tasks.md",
        reason: "Need extra file",
        proposedChange: "Include src/x.ts",
        scopeAdditions: ["src/x.ts"],
      });
      // Sibling B was cleanly stopped during waiting_approval (P1-2)
      assert.ok(
        env.calls.stops.slice(stopsBeforeParAmd).some((s) => s.threadId === "thr_par_b"),
      );
      // Bad explicit targetWaveKey -> Fail-Closed (P1-4)
      await assert.rejects(
        () =>
          env.runtime.decideAmendment({
            runId: parRun.id,
            amendmentId: parAmd.id,
            status: "approved",
            targetWaveKey: "nonexistent_wave",
          }),
        /explicit target wave "nonexistent_wave" not found/i,
      );
      // Approve with additional applyScopeAdditions -> MERGED with amendment's own scopeAdditions (P1-3) + wakes BOTH w2a & w2b (P1-2)!
      const sendsBeforeParApprove = env.calls.sends.length;
      const parApproved = await env.runtime.decideAmendment({
        runId: parRun.id,
        amendmentId: parAmd.id,
        status: "approved",
        applyScopeAdditions: ["src/y.ts"],
      });
      const updatedA = parApproved.waves.find((w) => w.waveKey === "w2a");
      assert.ok(updatedA?.allowedScope.includes("src/x.ts"));
      assert.ok(updatedA?.allowedScope.includes("src/y.ts"));
      const wakeTargets = env.calls.sends.slice(sendsBeforeParApprove).map((s) => s.threadId);
      assert.ok(wakeTargets.includes("thr_par_a"));
      assert.ok(wakeTargets.includes("thr_par_b"));

      // 3. P1-5: Failed review slot CANNOT be overwritten to submitted by late submitReview
      const revRun = seedActiveRun(env.store, {
        id: "run_r1_gap_lock",
        track: "standard",
        stage: "review",
        status: "waiting_agent",
        reviewRound: 0,
        activeThreadId: "thr_rev_0",
      });
      env.store.upsertReviewVote({
        id: "vote_gap_0",
        runId: revRun.id,
        reviewRound: 1,
        slotIndex: 0,
        threadId: "thr_rev_0",
        candidateId: "r_a",
        providerId: "pi",
        model: "deepseek-v4",
        vendorFamily: "deepseek",
        lens: "spec-and-edge",
        status: "failed",
        verdict: null,
        summary: null,
        findingsCount: 0,
        error: "exhausted",
        createdAt: now,
        completedAt: now,
      });
      env.store.upsertReviewVote({
        id: "vote_gap_1",
        runId: revRun.id,
        reviewRound: 1,
        slotIndex: 1,
        threadId: "thr_rev_1",
        candidateId: "r_b",
        providerId: "codex",
        model: "gpt-5.4",
        vendorFamily: "openai",
        lens: "security-and-regressions",
        status: "running",
        verdict: null,
        summary: null,
        findingsCount: 0,
        error: null,
        createdAt: now,
        completedAt: null,
      });
      await assert.rejects(
        () =>
          env.runtime.submitReview({
            runId: revRun.id,
            callerThreadId: "thr_rev_0",
            verdict: { verdict: "pass", summary: "late spoof", findings: [], closures: [] },
          }),
        /already "failed"/i,
      );

      // 4. P1-6 & P2-4 & P2-6: Budget gate blocks resumeRun until updateRunOptions raises limit; updateRunOptions preserves 429 backoff; getRunDetail returns live activeDurationMs
      const budgetRun = seedActiveRun(env.store, {
        id: "run_r1_budget_gate",
        track: "lite",
        stage: "waves",
        status: "blocked",
        activeDurationMs: 130 * 60_000,
        activeSince: null,
        maxWaveConcurrency: 4,
        effectiveConcurrency: 2,
        optionsOverride: { maxWaveConcurrency: 4 },
        blockedReason: "Duration ceiling reached",
      });
      // P2-6: Updating maxDurationMin must NOT clobber 429 effectiveConcurrency=2 back to 4!
      const afterUnrelatedOpt = await env.runtime.updateRunOptions({
        runId: budgetRun.id,
        options: { parallelReviewers: 1 },
      });
      assert.equal(afterUnrelatedOpt.run.effectiveConcurrency, 2);
      // P1-6: Resuming WITHOUT raising maxDurationMin stays blocked!
      const stillBlocked = await env.runtime.resumeRun(budgetRun.id);
      assert.equal(stillBlocked.run.status, "blocked");
      assert.match(stillBlocked.run.blockedReason ?? "", /Duration ceiling reached/i);
      // Raising maxDurationMin allows resume!
      await env.runtime.updateRunOptions({
        runId: budgetRun.id,
        options: { maxDurationMin: 240 },
      });
      const resumedOk = await env.runtime.resumeRun(budgetRun.id);
      assert.equal(resumedOk.run.status, "waiting_agent");
      // P2-4: live activeDurationMs reflects active clock
      assert.ok((resumedOk.run.activeDurationMs ?? 0) >= 130 * 60_000);

      // 5. P1-7 & P1-10 & P2-7: archive_commit with autoCommitOnArchive=false unwinds WIP commits; retryFailedWave on in_place calls restoreScopedFiles; liveness probes in_place with scopeFilter
      const ipRetryRun = seedActiveRun(env.store, {
        id: "run_r1_ip_retry",
        track: "standard",
        stage: "waves",
        status: "blocked",
        activeThreadId: null,
      });
      env.store.replaceRunWaves(ipRetryRun.id, [
        { ...baseW, runId: ipRetryRun.id, id: "w_ip_fail", seq: 1, waveKey: "w2a", title: "Failed IP", dependsOn: [], executionMode: "parallel_slices", isolationMode: "in_place", maxConcurrency: 2, allowedScope: ["src/a/**"], status: "failed", threadId: null },
      ]);
      const restoresBefore = env.calls.hostCalls.filter((c) => c.method === "restoreScopedFiles").length;
      await env.runtime.retryFailedWave({ runId: ipRetryRun.id, waveId: "w_ip_fail" });
      assert.equal(
        env.calls.hostCalls.filter((c) => c.method === "restoreScopedFiles").length,
        restoresBefore + 1,
      );

      // P1-7: autoCommitOnArchive=false with wipCommitCount=2 calls unwindWipCommits cleanly
      const unwindRun = seedActiveRun(env.store, {
        id: "run_r1_unwind",
        track: "lite",
        stage: "archive_commit",
        status: "running",
        baseSha: "base_sha_unwind",
        baseBranch: "main",
        wipCommitCount: 2,
        activeThreadId: null,
      });
      const unwindBefore = env.calls.hostCalls.filter((c) => c.method === "unwindWipCommits").length;
      const afterUnwind = await env.runtime.advanceRun(unwindRun.id, true);
      assert.equal(afterUnwind.run.stage, "completed");
      assert.equal(afterUnwind.run.wipCommitCount, 0);
      assert.equal(
        env.calls.hostCalls.filter((c) => c.method === "unwindWipCommits").length,
        unwindBefore + 1,
      );
    } finally {
      env.runtime.dispose();
      env.db.close();
    }
  });

  it("Round-2 runtime regressions (P0-R2-1, P1-R2-2..P1-R2-5, P2-R2-1..P2-R2-2, P2-R2-5): frozen sibling hashes, serial baseline, maxReviewRounds >=, passed-sibling scope guard, Fail-Closed restore, un-wakeable proposing wave, single-counted duration, durable openspecArchivedAt & scoped hash liveness", async () => {
    const env = createMockEnv();
    try {
      env.store.saveSettings({
        ...DEFAULT_GLOBAL_SETTINGS,
        autoCommitOnArchive: true,
        budget: { ...DEFAULT_GLOBAL_SETTINGS.budget, maxReviewRounds: 1 },
        failover: {
          ...DEFAULT_GLOBAL_SETTINGS.failover,
          enableParallelWorktrees: true,
          parallelIsolation: "auto",
          parallelReviewers: 1,
          maxWaveConcurrency: 4,
        },
        cascades: {
          ...DEFAULT_GLOBAL_SETTINGS.cascades,
          worker: [
            { id: "w_pi", providerId: "pi", model: "deepseek-v4", quotaPoolKey: "pool-pi", enabled: true },
            { id: "w_cx", providerId: "codex", model: "gpt-5.4", quotaPoolKey: "pool-cx", enabled: true },
          ],
          diff_review: [{ id: "r_g", providerId: "antigravity-pro", model: "gemini-4-hydrogen", enabled: true }],
        },
      });
      const now = Date.now();
      const baseW = {
        taskItems: ["Work"],
        exemplars: [],
        negativeCases: [],
        verifyCommands: [],
        checkpointId: null,
        worktreePath: null,
        branchName: null,
        baseSha: null,
        mergedSha: null,
        mergeStatus: "none" as const,
        activeCandidateId: null,
        activeProviderId: null,
        activeModel: null,
        attemptedCandidateIds: [],
        lastActivityAt: now,
        lastSideEffectHash: null,
        stalledAt: null,
        postSubmitFileHashes: null,
        fastGate: null,
        diffGuard: null,
        summary: null,
        createdAt: now,
        updatedAt: now,
      };

      // 1. P0-R2-1 + P1-R2-3 + P2-R2-5: in_place slice B freezes postSubmitFileHashes, slice A submit passes frontierAllowedScope + frozenSiblingScopes,
      // expandWaveScope rejects overlapping already-passed in_place sibling, and probeWaveLiveness uses captureScopedFileHashes (untruncated)!
      const ipRun = seedActiveRun(env.store, {
        id: "run_r2_inplace_guard",
        track: "standard",
        stage: "waves",
        status: "running",
        activeThreadId: null,
      });
      env.store.replaceRunWaves(ipRun.id, [
        { ...baseW, runId: ipRun.id, id: "w_r2_a", seq: 1, waveKey: "w2a", title: "A", dependsOn: [], executionMode: "parallel_slices", isolationHint: "in_place", maxConcurrency: 2, allowedScope: ["src/a/**"], status: "pending", threadId: null },
        { ...baseW, runId: ipRun.id, id: "w_r2_b", seq: 2, waveKey: "w2b", title: "B", dependsOn: [], executionMode: "parallel_slices", isolationHint: "in_place", maxConcurrency: 2, allowedScope: ["src/b/**"], status: "pending", threadId: null },
      ]);
      const ipDispatched = await env.runtime.advanceRun(ipRun.id, true);
      const wA = ipDispatched.waves.find((w) => w.waveKey === "w2a");
      const wB = ipDispatched.waves.find((w) => w.waveKey === "w2b");
      assert.equal(wA?.isolationMode, "in_place");
      assert.ok(wA?.threadId && wB?.threadId);

      // P2-R2-5: probeWaveLiveness uses captureScopedFileHashes (NOT truncated readDiff)
      const scopedCallsBefore = env.calls.hostCalls.filter((c) => c.method === "captureScopedFileHashes").length;
      const readDiffBefore = env.calls.hostCalls.filter((c) => c.method === "readDiff").length;
      await env.runtime.probeWaveLiveness(ipRun.id);
      assert.equal(
        env.calls.hostCalls.filter((c) => c.method === "captureScopedFileHashes").length,
        scopedCallsBefore + 2,
      );
      assert.equal(env.calls.hostCalls.filter((c) => c.method === "readDiff").length, readDiffBefore);

      // Submit w2a -> freezes postSubmitFileHashes on w2a
      const afterA = await env.runtime.submitWave({
        runId: ipRun.id,
        callerThreadId: wA.threadId,
        summary: "A done",
      });
      assert.ok(afterA.waves.find((w) => w.waveKey === "w2a")?.postSubmitFileHashes);

      // P1-R2-3: expandWaveScope on w2b into already-passed same-frontier in_place sibling w2a MUST be rejected!
      await assert.rejects(
        () =>
          env.runtime.expandWaveScope({
            runId: ipRun.id,
            waveKey: "w2b",
            paths: ["src/a/stolen.ts"],
          }),
        /already-passed in-place frontier sibling/i,
      );

      // Submit w2b -> scanAntiGoodhart receives BOTH frontierAllowedScope AND frozenSiblingScopes for w2a!
      const scansBeforeB = env.calls.hostCalls.filter((c) => c.method === "scanAntiGoodhart").length;
      await env.runtime.submitWave({
        runId: ipRun.id,
        callerThreadId: wB.threadId,
        summary: "B done",
      });
      const bSliceScan = env.calls.hostCalls.filter((c) => c.method === "scanAntiGoodhart")[scansBeforeB];
      assert.ok(bSliceScan);
      assert.ok(Array.isArray(bSliceScan.input.frontierAllowedScope));
      assert.ok(Array.isArray(bSliceScan.input.frozenSiblingScopes));
      assert.equal(
        (bSliceScan.input.frozenSiblingScopes as Array<{ waveKey: string }>)[0]?.waveKey,
        "w2a",
      );

      // 2. P0-R2-1: Serial wave W2 with pre-wave checkpoint diffs against cp2 + ONLY W2.allowedScope (never re-opening W1!)
      const serialRun = seedActiveRun(env.store, {
        id: "run_r2_serial_baseline",
        track: "lite",
        stage: "waves",
        status: "running",
        specLocation: "external_managed",
        activeThreadId: null,
      });
      env.store.insertCheckpoint({
        id: "cp_serial_w2",
        runId: serialRun.id,
        waveId: "w_ser_2",
        headSha: "head_w2_sha",
        stashTreeSha: "stash_w2_sha",
        branchName: "main",
        untrackedFiles: ["src/w1/untracked.txt"],
        untrackedHashes: { "src/w1/untracked.txt": "hash_w1" },
        createdAt: now,
        restoredAt: null,
      });
      env.store.replaceRunWaves(serialRun.id, [
        { ...baseW, runId: serialRun.id, id: "w_ser_1", seq: 1, waveKey: "w1", title: "W1", dependsOn: [], executionMode: "serial", isolationMode: "serial", maxConcurrency: 1, allowedScope: ["src/w1/**"], status: "passed", threadId: "thr_ser_1" },
        { ...baseW, runId: serialRun.id, id: "w_ser_2", seq: 2, waveKey: "w2", title: "W2", dependsOn: ["w1"], executionMode: "serial", isolationMode: "serial", maxConcurrency: 1, allowedScope: ["src/w2/**"], status: "running", threadId: "thr_ser_2", checkpointId: "cp_serial_w2" },
      ]);
      env.store.updateRun({
        ...serialRun,
        stage: "diff_guard",
        status: "running",
        currentWaveIndex: 1,
        updatedAt: now,
      });
      const scansBeforeSerial = env.calls.hostCalls.filter((c) => c.method === "scanAntiGoodhart").length;
      await env.runtime.advanceRun(serialRun.id, true);
      const serialScan = env.calls.hostCalls.filter((c) => c.method === "scanAntiGoodhart")[scansBeforeSerial];
      assert.equal(serialScan?.input.baseSha, "stash_w2_sha");
      assert.deepEqual(serialScan?.input.allowedScope, ["src/w2/**"]);

      // 3. P1-R2-2: reviewRound === maxReviewRounds (1/1) blocks resumeRun AND advanceRun until maxReviewRounds is raised
      const revCapRun = seedActiveRun(env.store, {
        id: "run_r2_rev_cap",
        track: "lite",
        stage: "review",
        status: "blocked",
        reviewRound: 1,
        activeThreadId: null,
        blockedReason: "Review failed and reached maxReviewRounds (1/1).",
      });
      const spawnsBeforeCap = env.calls.spawns.length;
      const capResume = await env.runtime.resumeRun(revCapRun.id);
      assert.equal(capResume.run.status, "blocked");
      assert.match(capResume.run.blockedReason ?? "", /Maximum review rounds reached/i);
      const capAdvance = await env.runtime.advanceRun(revCapRun.id, true);
      assert.equal(capAdvance.run.status, "blocked");
      assert.equal(env.calls.spawns.length, spawnsBeforeCap);
      await env.runtime.updateRunOptions({ runId: revCapRun.id, options: { maxReviewRounds: 2 } });
      const capRaised = await env.runtime.resumeRun(revCapRun.id);
      assert.equal(capRaised.run.status, "waiting_agent");
      assert.equal(env.calls.spawns.length, spawnsBeforeCap + 1);

      // 4. P1-R2-4: Failed restoreScopedFiles MUST fail closed on retryFailedWave, resumeRun, and report failure on slice_guard_failed
      env.calls.nextRestoreScopedOk = false;
      const dirtyRun = seedActiveRun(env.store, {
        id: "run_r2_restore_fail",
        track: "standard",
        stage: "waves",
        status: "blocked",
        activeThreadId: null,
      });
      env.store.replaceRunWaves(dirtyRun.id, [
        { ...baseW, runId: dirtyRun.id, id: "w_rf_1", seq: 1, waveKey: "w2a", title: "Dirty IP", dependsOn: [], executionMode: "parallel_slices", isolationMode: "in_place", maxConcurrency: 2, allowedScope: ["src/a/**"], status: "failed", threadId: null },
      ]);
      const spawnsBeforeDirty = env.calls.spawns.length;
      const failedRetry = await env.runtime.retryFailedWave({ runId: dirtyRun.id, waveId: "w_rf_1" });
      assert.equal(failedRetry.run.status, "blocked");
      assert.match(failedRetry.run.blockedReason ?? "", /scoped restore failed/i);
      assert.equal(failedRetry.waves[0]?.status, "failed");
      assert.equal(env.calls.spawns.length, spawnsBeforeDirty);
      // Pause -> resume with failing restoreScopedFiles also fails closed!
      const dirtyWave = failedRetry.waves[0];
      assert.ok(dirtyWave);
      env.store.upsertWave({ ...dirtyWave, status: "running", threadId: "thr_paused_ip" });
      env.store.updateRun({ ...failedRetry.run, status: "paused", updatedAt: Date.now() });
      const failedResume = await env.runtime.resumeRun(dirtyRun.id);
      assert.equal(failedResume.run.status, "blocked");
      assert.match(failedResume.run.blockedReason ?? "", /failed to restore in-place wave/i);
      assert.equal(env.calls.spawns.length, spawnsBeforeDirty);
      // slice_guard_failed must NOT falsely claim "surgically restored" when restore fails!
      env.calls.nextScanAntiGoodhartPassed = false;
      env.store.updateRun({ ...failedResume.run, status: "waiting_agent", activeThreadId: "thr_paused_ip", updatedAt: Date.now() });
      const failedGuard = await env.runtime.submitWave({
        runId: dirtyRun.id,
        callerThreadId: "thr_paused_ip",
        summary: "bad slice",
      });
      assert.equal(failedGuard.run.status, "blocked");
      assert.match(failedGuard.run.blockedReason ?? "", /scoped restore FAILED/i);
      assert.doesNotMatch(failedGuard.run.blockedReason ?? "", /surgically restored/i);
      env.calls.nextRestoreScopedOk = true;
      env.calls.nextScanAntiGoodhartPassed = true;

      // 5. P1-R2-5: decideAmendment when proposing wave thread is un-wakeable (status="error") resets & re-dispatches proposing wave + sibling (zero deadlock!)
      const unwakeRun = seedActiveRun(env.store, {
        id: "run_r2_unwake_proposer",
        track: "standard",
        stage: "waves",
        status: "waiting_approval",
        activeThreadId: "thr_dead_prop",
      });
      env.calls.mockThreads.thr_dead_prop = { status: "error" };
      env.calls.mockThreads.thr_dead_sib = { status: "error" };
      env.store.replaceRunWaves(unwakeRun.id, [
        { ...baseW, runId: unwakeRun.id, id: "w_unw_a", seq: 1, waveKey: "w2a", title: "Proposer", dependsOn: [], executionMode: "parallel_slices", isolationMode: "worktree", worktreePath: "/work/wt/w2a", maxConcurrency: 2, allowedScope: ["src/a/**"], status: "running", threadId: "thr_dead_prop" },
        { ...baseW, runId: unwakeRun.id, id: "w_unw_b", seq: 2, waveKey: "w2b", title: "Sibling", dependsOn: [], executionMode: "parallel_slices", isolationMode: "worktree", worktreePath: "/work/wt/w2b", maxConcurrency: 2, allowedScope: ["src/b/**"], status: "running", threadId: "thr_dead_sib" },
      ]);
      env.store.insertAmendment({
        id: "amd_unw_1",
        runId: unwakeRun.id,
        waveId: "w_unw_a",
        targetFile: "tasks.md",
        reason: "Need extra file",
        proposedChange: "Add helper",
        impact: "low",
        scopeAdditions: ["src/a/extra.ts"],
        targetWaveKey: "w2a",
        status: "pending",
        decisionNote: null,
        createdAt: now,
        decidedAt: null,
      });
      const afterUnwakeAmd = await env.runtime.decideAmendment({
        runId: unwakeRun.id,
        amendmentId: "amd_unw_1",
        status: "approved",
      });
      const redispA = afterUnwakeAmd.waves.find((w) => w.waveKey === "w2a");
      const redispB = afterUnwakeAmd.waves.find((w) => w.waveKey === "w2b");
      assert.equal(afterUnwakeAmd.run.status, "waiting_agent");
      assert.equal(redispA?.status, "running");
      assert.equal(redispB?.status, "running");
      assert.notEqual(redispA?.threadId, "thr_dead_prop");
      assert.notEqual(redispB?.threadId, "thr_dead_sib");

      // 6. P2-R2-1: summarizeRunDetail(await getRunDetail(id)) MUST NOT double-count activeDurationMs!
      const clockStart = Date.now() - 60_000;
      const clockRun = seedActiveRun(env.store, {
        id: "run_r2_clock_idempotent",
        track: "lite",
        stage: "waves",
        status: "waiting_agent",
        activeDurationMs: 0,
        activeSince: clockStart,
        startedAt: clockStart,
        updatedAt: clockStart,
      });
      const liveDetail = await env.runtime.getRunDetail(clockRun.id);
      const summary = summarizeRunDetail(liveDetail, "concise");
      // Must be ~60,000ms (single-counted), NEVER ~120,000ms (double-counted)!
      assert.ok(summary.activeDurationMs >= 59_000 && summary.activeDurationMs < 75_000);

      // 7. P2-R2-2: Durable openspecArchivedAt survives >100 audit events during archive_commit retries!
      const archRun = seedActiveRun(env.store, {
        id: "run_r2_durable_archive",
        track: "lite",
        stage: "archive_commit",
        status: "running",
        activeThreadId: null,
      });
      env.calls.nextLocalCommitOk = false;
      const firstArchAttempt = await env.runtime.advanceRun(archRun.id, true);
      assert.equal(firstArchAttempt.run.status, "blocked");
      assert.ok(firstArchAttempt.run.openspecArchivedAt);
      // Append 120 unrelated audit events so archive.openspec_archived falls past listEvents(100) window
      for (let i = 0; i < 120; i += 1) {
        env.store.appendEvent({
          runId: archRun.id,
          kind: "heartbeat.tick",
          stage: "archive_commit",
          message: `noise event #${i}`,
        });
      }
      env.calls.nextLocalCommitOk = true;
      const validateBeforeRetry = env.calls.hostCalls.filter((c) => c.method === "validateOpenSpec").length;
      const archCallsBeforeRetry = env.calls.hostCalls.filter((c) => c.method === "archiveOpenSpec").length;
      const secondArchAttempt = await env.runtime.resumeRun(archRun.id);
      assert.equal(secondArchAttempt.run.stage, "completed");
      assert.equal(secondArchAttempt.run.status, "completed");
      // Must NOT re-run validateOpenSpec and MUST pass allowAlreadyArchived: true!
      assert.equal(
        env.calls.hostCalls.filter((c) => c.method === "validateOpenSpec").length,
        validateBeforeRetry,
      );
      const retryArchCall = env.calls.hostCalls.filter((c) => c.method === "archiveOpenSpec")[archCallsBeforeRetry];
      assert.equal(retryArchCall?.input.allowAlreadyArchived, true);
    } finally {
      env.runtime.dispose();
      env.db.close();
    }
  });

  it("Round-3 runtime regressions (P0-R3-1, P1-R3-1, P1-R3-2, P1-R3-3): serial retry preserves checkpointId, remediation clears frozen sibling hashes, restore-failed blocked run recovers cleanly on resume, and postSubmitFileHashes capture fails closed", async () => {
    const env = createMockEnv();
    try {
      env.store.saveSettings({
        ...DEFAULT_GLOBAL_SETTINGS,
        failover: {
          ...DEFAULT_GLOBAL_SETTINGS.failover,
          enableParallelWorktrees: true,
          parallelIsolation: "auto",
          parallelReviewers: 1,
          maxWaveConcurrency: 4,
        },
        cascades: {
          ...DEFAULT_GLOBAL_SETTINGS.cascades,
          worker: [
            { id: "w_pi", providerId: "pi", model: "deepseek-v4", quotaPoolKey: "pool-pi", enabled: true },
            { id: "w_cx", providerId: "codex", model: "gpt-5.4", quotaPoolKey: "pool-cx", enabled: true },
          ],
          remediation: [{ id: "rem_pi", providerId: "pi", model: "deepseek-v4", enabled: true }],
          diff_review: [{ id: "r_g", providerId: "antigravity-pro", model: "gemini-4-hydrogen", enabled: true }],
        },
      });
      const now = Date.now();
      const baseW = {
        taskItems: ["Implement"],
        exemplars: [],
        negativeCases: [],
        verifyCommands: [],
        checkpointId: null,
        worktreePath: null,
        branchName: null,
        baseSha: null,
        mergedSha: null,
        mergeStatus: "none" as const,
        activeCandidateId: null,
        activeProviderId: null,
        activeModel: null,
        attemptedCandidateIds: [],
        lastActivityAt: now,
        lastSideEffectHash: null,
        stalledAt: null,
        postSubmitFileHashes: null,
        fastGate: null,
        diffGuard: null,
        summary: null,
        createdAt: now,
        updatedAt: now,
      };

      // 1. P0-R3-1: Retrying a failed serial wave MUST preserve original checkpointId (never create a new dirty checkpoint!)
      const serRetryRun = seedActiveRun(env.store, {
        id: "run_r3_serial_retry",
        track: "lite",
        stage: "waves",
        status: "blocked",
        specLocation: "external_managed",
        activeThreadId: null,
      });
      env.store.insertCheckpoint({
        id: "cp_orig_ser",
        runId: serRetryRun.id,
        waveId: "w_r3_ser",
        headSha: "orig_head_sha",
        stashTreeSha: "orig_stash_sha",
        branchName: "main",
        untrackedFiles: [],
        untrackedHashes: {},
        createdAt: now,
        restoredAt: null,
      });
      env.store.replaceRunWaves(serRetryRun.id, [
        { ...baseW, runId: serRetryRun.id, id: "w_r3_ser", seq: 1, waveKey: "w1", title: "Serial W1", dependsOn: [], executionMode: "serial", isolationMode: "serial", maxConcurrency: 1, allowedScope: ["src/w1/**"], status: "failed", threadId: null, checkpointId: "cp_orig_ser" },
      ]);
      const cpCallsBefore = env.calls.hostCalls.filter((c) => c.method === "createCheckpoint").length;
      const retriedSer = await env.runtime.retryFailedWave({ runId: serRetryRun.id, waveId: "w_r3_ser" });
      assert.equal(retriedSer.waves[0]?.checkpointId, "cp_orig_ser");
      assert.equal(
        env.calls.hostCalls.filter((c) => c.method === "createCheckpoint").length,
        cpCallsBefore,
      );
      const serThreadId = retriedSer.waves[0]?.threadId;
      assert.ok(serThreadId);
      const scansBeforeSerSubmit = env.calls.hostCalls.filter((c) => c.method === "scanAntiGoodhart").length;
      await env.runtime.submitWave({ runId: serRetryRun.id, callerThreadId: serThreadId, summary: "fixed" });
      const serScan = env.calls.hostCalls.filter((c) => c.method === "scanAntiGoodhart")[scansBeforeSerSubmit];
      assert.equal(serScan?.input.baseSha, "orig_stash_sha");
      assert.deepEqual(serScan?.input.allowedScope, ["src/w1/**"]);

      // 2. P1-R3-1: in_place Barrier fast_gate failure -> remediation clears postSubmitFileHashes -> remediation diff_guard does NOT pass stale frozenSiblingScopes!
      const remRun = seedActiveRun(env.store, {
        id: "run_r3_inplace_rem",
        track: "standard",
        stage: "waves",
        status: "running",
        activeThreadId: null,
      });
      env.store.replaceRunWaves(remRun.id, [
        { ...baseW, runId: remRun.id, id: "w_rem_a", seq: 1, waveKey: "w2a", title: "A", dependsOn: [], executionMode: "parallel_slices", isolationHint: "in_place", maxConcurrency: 2, allowedScope: ["src/a/**"], status: "pending", threadId: null },
        { ...baseW, runId: remRun.id, id: "w_rem_b", seq: 2, waveKey: "w2b", title: "B", dependsOn: [], executionMode: "parallel_slices", isolationHint: "in_place", maxConcurrency: 2, allowedScope: ["src/b/**"], status: "pending", threadId: null },
      ]);
      const remDisp = await env.runtime.advanceRun(remRun.id, true);
      const remWA = remDisp.waves.find((w) => w.waveKey === "w2a");
      const remWB = remDisp.waves.find((w) => w.waveKey === "w2b");
      assert.ok(remWA?.threadId && remWB?.threadId);
      await env.runtime.submitWave({ runId: remRun.id, callerThreadId: remWA.threadId, summary: "A done" });
      // Fail Barrier fast_gate -> routes to remediation!
      env.calls.nextFastGatePassed = false;
      const inRem = await env.runtime.submitWave({ runId: remRun.id, callerThreadId: remWB.threadId, summary: "B done" });
      assert.equal(inRem.run.stage, "remediation");
      assert.equal(inRem.run.status, "waiting_agent");
      // Remediation dispatch MUST have cleared postSubmitFileHashes on both slices!
      assert.equal(inRem.waves.every((w) => w.postSubmitFileHashes == null), true);
      // Submit remediation with green fast_gate -> diff_guard MUST NOT pass stale frozenSiblingScopes!
      env.calls.nextFastGatePassed = true;
      const scansBeforeRemSubmit = env.calls.hostCalls.filter((c) => c.method === "scanAntiGoodhart").length;
      const afterRem = await env.runtime.submitWave({
        runId: remRun.id,
        callerThreadId: inRem.run.activeThreadId ?? undefined,
        summary: "remediated failing test",
      });
      assert.equal(afterRem.run.stage, "review");
      const remDiffScan = env.calls.hostCalls.filter((c) => c.method === "scanAntiGoodhart")[scansBeforeRemSubmit];
      assert.equal(remDiffScan?.input.frozenSiblingScopes, undefined);

      // 3. P1-R3-2: Failed restore on paused resume blocks run without deadlocking; subsequent resumeRun after cleanup recovers and dispatches fresh thread!
      const recoverRun = seedActiveRun(env.store, {
        id: "run_r3_restore_recover",
        track: "standard",
        stage: "waves",
        status: "paused",
        activeThreadId: null,
      });
      env.store.insertCheckpoint({
        id: "cp_rec_ip",
        runId: recoverRun.id,
        waveId: "w_rec_a",
        headSha: "rec_head",
        stashTreeSha: "rec_stash",
        branchName: "main",
        untrackedFiles: [],
        untrackedHashes: {},
        createdAt: now,
        restoredAt: null,
      });
      env.store.replaceRunWaves(recoverRun.id, [
        { ...baseW, runId: recoverRun.id, id: "w_rec_a", seq: 1, waveKey: "w2a", title: "Paused IP", dependsOn: [], executionMode: "parallel_slices", isolationHint: "in_place", isolationMode: "in_place", maxConcurrency: 2, allowedScope: ["src/a/**"], status: "running", threadId: "thr_old_stopped", checkpointId: "cp_rec_ip" },
      ]);
      env.calls.nextRestoreScopedOk = false;
      const blockedOnRestore = await env.runtime.resumeRun(recoverRun.id);
      assert.equal(blockedOnRestore.run.status, "blocked");
      assert.equal(blockedOnRestore.waves[0]?.status, "running");
      // Operator cleans workspace -> restore now succeeds -> resumeRun recovers & dispatches NEW thread while preserving checkpointId!
      env.calls.nextRestoreScopedOk = true;
      const recovered = await env.runtime.resumeRun(recoverRun.id);
      assert.equal(recovered.run.status, "waiting_agent");
      assert.equal(recovered.waves[0]?.status, "running");
      assert.notEqual(recovered.waves[0]?.threadId, "thr_old_stopped");
      assert.equal(recovered.waves[0]?.checkpointId, "cp_rec_ip");

      // 4. P1-R3-3: captureScopedFileHashes failure during in_place submitWave FAILS CLOSED (never marks passed);
      // and missing postSubmitFileHashes on an already-passed sibling blocks the next sibling Fail-Closed!
      const freezeFailRun = seedActiveRun(env.store, {
        id: "run_r3_freeze_fail_closed",
        track: "standard",
        stage: "waves",
        status: "running",
        activeThreadId: null,
      });
      env.store.replaceRunWaves(freezeFailRun.id, [
        { ...baseW, runId: freezeFailRun.id, id: "w_ff_a", seq: 1, waveKey: "w2a", title: "A", dependsOn: [], executionMode: "parallel_slices", isolationHint: "in_place", maxConcurrency: 2, allowedScope: ["src/a/**"], status: "pending", threadId: null },
        { ...baseW, runId: freezeFailRun.id, id: "w_ff_b", seq: 2, waveKey: "w2b", title: "B", dependsOn: [], executionMode: "parallel_slices", isolationHint: "in_place", maxConcurrency: 2, allowedScope: ["src/b/**"], status: "pending", threadId: null },
      ]);
      const ffDisp = await env.runtime.advanceRun(freezeFailRun.id, true);
      const ffA = ffDisp.waves.find((w) => w.waveKey === "w2a");
      const ffB = ffDisp.waves.find((w) => w.waveKey === "w2b");
      assert.ok(ffA?.threadId && ffB?.threadId);
      env.calls.failNextCaptureScopedHashes = true;
      const afterFreezeFail = await env.runtime.submitWave({
        runId: freezeFailRun.id,
        callerThreadId: ffA.threadId,
        summary: "A done but freeze fails",
      });
      env.calls.failNextCaptureScopedHashes = false;
      assert.equal(afterFreezeFail.waves.find((w) => w.waveKey === "w2a")?.status, "failed");
      assert.ok(afterFreezeFail.events.some((e) => e.kind === "wave.post_submit_freeze_failed"));

      // Simulate corrupted DB where w2a is marked passed with postSubmitFileHashes=null -> submitting w2b MUST Fail-Closed with sibling-freeze-missing!
      const corruptedA = afterFreezeFail.waves.find((w) => w.waveKey === "w2a");
      assert.ok(corruptedA);
      env.store.upsertWave({ ...corruptedA, status: "passed", postSubmitFileHashes: null });
      const afterMissingFreeze = await env.runtime.submitWave({
        runId: freezeFailRun.id,
        callerThreadId: ffB.threadId,
        summary: "B submits with missing sibling freeze",
      });
      assert.equal(afterMissingFreeze.waves.find((w) => w.waveKey === "w2b")?.status, "failed");
      assert.ok(
        afterMissingFreeze.waves
          .find((w) => w.waveKey === "w2b")
          ?.diffGuard?.violations.some((v) => v.ruleId === "sibling-freeze-missing"),
      );
    } finally {
      env.runtime.dispose();
      env.db.close();
    }
  });

  it("Round-4 runtime regressions (P0-R4-1, P1-R4-1, P2-R4-1): tamper-failed Barrier keeps frozen hashes through remediation & serial retry, mixed in_place frontier unifies or rejects checkpoints, and post-wave remediation preserves pre-run untracked/stash baseline", async () => {
    const env = createMockEnv();
    try {
      env.store.saveSettings({
        ...DEFAULT_GLOBAL_SETTINGS,
        failover: {
          ...DEFAULT_GLOBAL_SETTINGS.failover,
          enableParallelWorktrees: true,
          parallelIsolation: "auto",
          parallelReviewers: 1,
          maxWaveConcurrency: 4,
        },
        cascades: {
          ...DEFAULT_GLOBAL_SETTINGS.cascades,
          worker: [
            { id: "w_pi", providerId: "pi", model: "deepseek-v4", quotaPoolKey: "pool-pi", enabled: true },
            { id: "w_cx", providerId: "codex", model: "gpt-5.4", quotaPoolKey: "pool-cx", enabled: true },
          ],
          remediation: [{ id: "rem_pi", providerId: "pi", model: "deepseek-v4", enabled: true }],
          diff_review: [{ id: "r_g", providerId: "antigravity-pro", model: "gemini-4-hydrogen", enabled: true }],
        },
      });
      const now = Date.now();
      const baseW = {
        taskItems: ["Work"],
        exemplars: [],
        negativeCases: [],
        verifyCommands: [],
        checkpointId: null,
        worktreePath: null,
        branchName: null,
        baseSha: null,
        mergedSha: null,
        mergeStatus: "none" as const,
        activeCandidateId: null,
        activeProviderId: null,
        activeModel: null,
        attemptedCandidateIds: [],
        lastActivityAt: now,
        lastSideEffectHash: null,
        stalledAt: null,
        postSubmitFileHashes: null,
        fastGate: null,
        diffGuard: null,
        summary: null,
        createdAt: now,
        updatedAt: now,
      };

      // 1. P0-R4-1 (Part A): Barrier diff_guard failing with sibling-scope-tampered MUST retain postSubmitFileHashes
      // across remediation dispatch AND enforce frozenSiblingScopes on the post-remediation diff_guard until it passes!
      const tamperRun = seedActiveRun(env.store, {
        id: "run_r4_tamper_retain",
        track: "standard",
        stage: "diff_guard",
        status: "running",
        currentWaveIndex: 1,
        activeThreadId: null,
      });
      env.store.insertCheckpoint({
        id: "cp_r4_tamp",
        runId: tamperRun.id,
        waveId: "w_tamp_a",
        headSha: "tamp_head",
        stashTreeSha: "tamp_stash",
        branchName: "main",
        untrackedFiles: [],
        untrackedHashes: {},
        createdAt: now,
        restoredAt: null,
      });
      env.store.replaceRunWaves(tamperRun.id, [
        { ...baseW, runId: tamperRun.id, id: "w_tamp_a", seq: 1, waveKey: "w2a", title: "A", dependsOn: [], executionMode: "parallel_slices", isolationMode: "in_place", maxConcurrency: 2, allowedScope: ["src/a/**"], status: "passed", threadId: "thr_ta", checkpointId: "cp_r4_tamp", postSubmitFileHashes: { "src/a/a.ts": "file:10:hash_a" } },
        { ...baseW, runId: tamperRun.id, id: "w_tamp_b", seq: 2, waveKey: "w2b", title: "B", dependsOn: [], executionMode: "parallel_slices", isolationMode: "in_place", maxConcurrency: 2, allowedScope: ["src/b/**"], status: "passed", threadId: "thr_tb", checkpointId: "cp_r4_tamp", postSubmitFileHashes: { "src/b/b.ts": "file:10:hash_b" } },
      ]);
      env.calls.nextScanAntiGoodhartPassed = false;
      env.calls.nextScanViolationRuleId = "sibling-scope-tampered";
      const afterTamperFail = await env.runtime.advanceRun(tamperRun.id, true);
      assert.equal(afterTamperFail.run.stage, "remediation");
      // Passed sibling w2a MUST STILL retain its frozen postSubmitFileHashes after tamper-triggered remediation dispatch!
      assert.deepEqual(
        afterTamperFail.waves.find((w) => w.waveKey === "w2a")?.postSubmitFileHashes,
        { "src/a/a.ts": "file:10:hash_a" },
      );
      // Submit remediation -> post-remediation diff_guard MUST STILL pass frozenSiblingScopes for w2a, and clear ONLY after passing!
      env.calls.nextScanAntiGoodhartPassed = true;
      env.calls.nextScanViolationRuleId = "out-of-scope";
      const scansBeforeRemPass = env.calls.hostCalls.filter((c) => c.method === "scanAntiGoodhart").length;
      const afterTamperRem = await env.runtime.submitWave({
        runId: tamperRun.id,
        callerThreadId: afterTamperFail.run.activeThreadId ?? undefined,
        summary: "Reverted tampered file in src/a/a.ts",
      });
      assert.equal(afterTamperRem.run.stage, "review");
      const postRemScan = env.calls.hostCalls.filter((c) => c.method === "scanAntiGoodhart")[scansBeforeRemPass];
      assert.ok(postRemScan);
      assert.ok(Array.isArray(postRemScan.input.frozenSiblingScopes));
      assert.equal(
        (postRemScan.input.frozenSiblingScopes as Array<{ waveKey: string }>)[0]?.waveKey,
        "w2a",
      );
      // Now that Barrier diff_guard passed, postSubmitFileHashes are cleanly consumed!
      assert.equal(afterTamperRem.waves.find((w) => w.waveKey === "w2a")?.postSubmitFileHashes, null);

      // 1b. P0-R4-1 (Part B): Serial retry diff_guard MUST Fail-Closed (`sibling-freeze-missing`) if a same-checkpoint
      // passed in-place sibling is missing postSubmitFileHashes!
      const missingSerRun = seedActiveRun(env.store, {
        id: "run_r4_serial_missing_freeze",
        track: "standard",
        stage: "diff_guard",
        status: "running",
        currentWaveIndex: 1,
        activeThreadId: null,
      });
      env.store.insertCheckpoint({
        id: "cp_r4_miss",
        runId: missingSerRun.id,
        waveId: "w_m_a",
        headSha: "miss_head",
        stashTreeSha: "miss_stash",
        branchName: "main",
        untrackedFiles: [],
        untrackedHashes: {},
        createdAt: now,
        restoredAt: null,
      });
      env.store.replaceRunWaves(missingSerRun.id, [
        { ...baseW, runId: missingSerRun.id, id: "w_m_a", seq: 1, waveKey: "w2a", title: "A", dependsOn: [], executionMode: "parallel_slices", isolationMode: "in_place", maxConcurrency: 2, allowedScope: ["src/a/**"], status: "passed", threadId: "thr_ma", checkpointId: "cp_r4_miss", postSubmitFileHashes: null },
        { ...baseW, runId: missingSerRun.id, id: "w_m_b", seq: 2, waveKey: "w2b", title: "B retry", dependsOn: [], executionMode: "parallel_slices", isolationMode: "serial", maxConcurrency: 2, allowedScope: ["src/b/**"], status: "running", threadId: "thr_mb", checkpointId: "cp_r4_miss" },
      ]);
      const afterMissSer = await env.runtime.advanceRun(missingSerRun.id, true);
      assert.equal(afterMissSer.waves.find((w) => w.waveKey === "w2b")?.status, "failed");
      assert.ok(
        afterMissSer.waves
          .find((w) => w.waveKey === "w2b")
          ?.diffGuard?.violations.some((v) => v.ruleId === "sibling-freeze-missing"),
      );

      // 2. P1-R4-1: Mixed in_place ready batch (one cp1, one null) unifies BOTH onto cp1 without creating a new checkpoint;
      // conflicting non-null checkpoints (cp1 vs cp2) Fail-Closed (`blocked` + `checkpoint.conflict`)!
      const mixedCpRun = seedActiveRun(env.store, {
        id: "run_r4_mixed_cp",
        track: "standard",
        stage: "waves",
        status: "running",
        activeThreadId: null,
      });
      env.store.insertCheckpoint({
        id: "cp_r4_shared",
        runId: mixedCpRun.id,
        waveId: "w_mx_b",
        headSha: "shared_head",
        stashTreeSha: "shared_stash",
        branchName: "main",
        untrackedFiles: [],
        untrackedHashes: {},
        createdAt: now,
        restoredAt: null,
      });
      env.store.replaceRunWaves(mixedCpRun.id, [
        { ...baseW, runId: mixedCpRun.id, id: "w_mx_b", seq: 1, waveKey: "w2b", title: "B resumed", dependsOn: [], executionMode: "parallel_slices", isolationHint: "in_place", maxConcurrency: 2, allowedScope: ["src/b/**"], status: "pending", threadId: null, checkpointId: "cp_r4_shared" },
        { ...baseW, runId: mixedCpRun.id, id: "w_mx_c", seq: 2, waveKey: "w2c", title: "C fresh", dependsOn: [], executionMode: "parallel_slices", isolationHint: "in_place", maxConcurrency: 2, allowedScope: ["src/c/**"], status: "pending", threadId: null, checkpointId: null },
      ]);
      const cpBeforeMix = env.calls.hostCalls.filter((c) => c.method === "createCheckpoint").length;
      const afterMixed = await env.runtime.advanceRun(mixedCpRun.id, true);
      assert.equal(
        env.calls.hostCalls.filter((c) => c.method === "createCheckpoint").length,
        cpBeforeMix,
      );
      assert.equal(afterMixed.waves.find((w) => w.waveKey === "w2b")?.checkpointId, "cp_r4_shared");
      assert.equal(afterMixed.waves.find((w) => w.waveKey === "w2c")?.checkpointId, "cp_r4_shared");

      // Conflicting non-null checkpoints -> Fail-Closed!
      const conflictCpRun = seedActiveRun(env.store, {
        id: "run_r4_conflict_cp",
        track: "standard",
        stage: "waves",
        status: "running",
        activeThreadId: null,
      });
      env.store.replaceRunWaves(conflictCpRun.id, [
        { ...baseW, runId: conflictCpRun.id, id: "w_cf_1", seq: 1, waveKey: "w2a", title: "A", dependsOn: [], executionMode: "parallel_slices", isolationHint: "in_place", maxConcurrency: 2, allowedScope: ["src/a/**"], status: "pending", threadId: null, checkpointId: "cp_conflict_1" },
        { ...baseW, runId: conflictCpRun.id, id: "w_cf_2", seq: 2, waveKey: "w2b", title: "B", dependsOn: [], executionMode: "parallel_slices", isolationHint: "in_place", maxConcurrency: 2, allowedScope: ["src/b/**"], status: "pending", threadId: null, checkpointId: "cp_conflict_2" },
      ]);
      const spawnsBeforeConflict = env.calls.spawns.length;
      const afterConflict = await env.runtime.advanceRun(conflictCpRun.id, true);
      assert.equal(afterConflict.run.status, "blocked");
      assert.match(afterConflict.run.blockedReason ?? "", /conflicting checkpoints/i);
      assert.equal(env.calls.spawns.length, spawnsBeforeConflict);

      // 3. P2-R4-1: Post-wave remediation diff_guard (all waves passed, reviewRound=1) preserves earliest checkpoint's
      // stashTreeSha and untrackedHashes so pre-existing user untracked files never trigger false out-of-scope!
      const postRemRun = seedActiveRun(env.store, {
        id: "run_r4_post_wave_rem",
        track: "standard",
        stage: "diff_guard",
        status: "running",
        baseSha: "run_start_head",
        reviewRound: 1,
        currentWaveIndex: 1,
        activeThreadId: null,
      });
      env.store.insertCheckpoint({
        id: "cp_r4_earliest",
        runId: postRemRun.id,
        waveId: "w_pr_1",
        headSha: "run_start_head",
        stashTreeSha: "run_start_stash",
        branchName: "main",
        untrackedFiles: ["notes/user-draft.md"],
        untrackedHashes: { "notes/user-draft.md": "file:12:abc123" },
        createdAt: now - 10_000,
        restoredAt: null,
      });
      env.store.insertCheckpoint({
        id: "cp_r4_later",
        runId: postRemRun.id,
        waveId: "w_pr_2",
        headSha: "run_start_head",
        stashTreeSha: "later_stash",
        branchName: "main",
        untrackedFiles: ["notes/user-draft.md", "src/w1/new.ts"],
        untrackedHashes: { "notes/user-draft.md": "file:12:abc123", "src/w1/new.ts": "file:5:def" },
        createdAt: now - 5_000,
        restoredAt: null,
      });
      env.store.replaceRunWaves(postRemRun.id, [
        { ...baseW, runId: postRemRun.id, id: "w_pr_1", seq: 1, waveKey: "w1", title: "W1", dependsOn: [], executionMode: "serial", isolationMode: "serial", maxConcurrency: 1, allowedScope: ["src/w1/**"], status: "passed", threadId: "thr_pr1", checkpointId: "cp_r4_earliest" },
        { ...baseW, runId: postRemRun.id, id: "w_pr_2", seq: 2, waveKey: "w2", title: "W2", dependsOn: ["w1"], executionMode: "parallel_slices", isolationMode: "in_place", maxConcurrency: 2, allowedScope: ["src/w2/**"], status: "passed", threadId: "thr_pr2", checkpointId: "cp_r4_later" },
      ]);
      const scansBeforePostRem = env.calls.hostCalls.filter((c) => c.method === "scanAntiGoodhart").length;
      await env.runtime.advanceRun(postRemRun.id, true);
      const postWaveScan = env.calls.hostCalls.filter((c) => c.method === "scanAntiGoodhart")[scansBeforePostRem];
      assert.equal(postWaveScan?.input.baseSha, "run_start_stash");
      assert.deepEqual(postWaveScan?.input.ignoreUntrackedHashes, { "notes/user-draft.md": "file:12:abc123" });

      // 4. P1-R5-1: Serial retry of w2b (sharing cp with passed in_place w2a) failing diff_guard on NON-tamper rule ->
      // remediation MUST preserve w2a.postSubmitFileHashes so post-remediation diff_guard does NOT deadlock on sibling-freeze-missing!
      const serRemRun = seedActiveRun(env.store, {
        id: "run_r5_serial_rem_nodeadlock",
        track: "standard",
        stage: "diff_guard",
        status: "running",
        currentWaveIndex: 1,
        activeThreadId: null,
        optionsOverride: { efficiency: { warmWorkerFixMode: "always_fresh" } },
      });
      env.store.insertCheckpoint({
        id: "cp_r5_shared",
        runId: serRemRun.id,
        waveId: "w_r5_a",
        headSha: "r5_head",
        stashTreeSha: "r5_stash",
        branchName: "main",
        untrackedFiles: [],
        untrackedHashes: {},
        createdAt: now,
        restoredAt: null,
      });
      env.store.replaceRunWaves(serRemRun.id, [
        { ...baseW, runId: serRemRun.id, id: "w_r5_a", seq: 1, waveKey: "w2a", title: "A passed", dependsOn: [], executionMode: "parallel_slices", isolationMode: "in_place", maxConcurrency: 2, allowedScope: ["src/a/**"], status: "passed", threadId: "thr_r5_a", checkpointId: "cp_r5_shared", postSubmitFileHashes: { "src/a/a.ts": "file:10:hash_r5_a" } },
        { ...baseW, runId: serRemRun.id, id: "w_r5_b", seq: 2, waveKey: "w2b", title: "B serial retry", dependsOn: [], executionMode: "parallel_slices", isolationMode: "serial", maxConcurrency: 2, allowedScope: ["src/b/**"], status: "running", threadId: "thr_r5_b", checkpointId: "cp_r5_shared" },
      ]);
      // Non-tamper diff_guard failure (e.g. test-skip-added in w2b) -> routes to remediation
      env.calls.nextScanAntiGoodhartPassed = false;
      env.calls.nextScanViolationRuleId = "test-skip-added";
      const afterNonTamperSer = await env.runtime.advanceRun(serRemRun.id, true);
      assert.equal(afterNonTamperSer.run.stage, "remediation");
      // w2a MUST keep its frozen postSubmitFileHashes while serial retry w2b is still not passed!
      assert.deepEqual(
        afterNonTamperSer.waves.find((w) => w.waveKey === "w2a")?.postSubmitFileHashes,
        { "src/a/a.ts": "file:10:hash_r5_a" },
      );
      // Remediation fixes w2b and submits -> diff_guard checks w2a frozen hash cleanly and PASSES -> advances to review!
      env.calls.nextScanAntiGoodhartPassed = true;
      env.calls.nextScanViolationRuleId = "out-of-scope";
      const scansBeforeR5Pass = env.calls.hostCalls.filter((c) => c.method === "scanAntiGoodhart").length;
      const afterR5Rem = await env.runtime.submitWave({
        runId: serRemRun.id,
        callerThreadId: afterNonTamperSer.run.activeThreadId ?? undefined,
        summary: "Removed .skip in src/b/b.test.ts",
      });
      assert.equal(afterR5Rem.run.stage, "review");
      const r5Scan = env.calls.hostCalls.filter((c) => c.method === "scanAntiGoodhart")[scansBeforeR5Pass];
      assert.ok(r5Scan);
      assert.ok(Array.isArray(r5Scan.input.frozenSiblingScopes));
      assert.equal(
        (r5Scan.input.frozenSiblingScopes as Array<{ waveKey: string }>)[0]?.waveKey,
        "w2a",
      );
      // Consumed cleanly once serial retry diff_guard passed!
      assert.equal(afterR5Rem.waves.find((w) => w.waveKey === "w2a")?.postSubmitFileHashes, null);

      // 5. P2-R5-1: Pure-worktree run captures a pre-run baseline checkpoint before worktree dispatch,
      // AND mismatched earliestCp.headSha !== run.baseSha does NOT mix untrackedHashes!
      const pureWtRun = seedActiveRun(env.store, {
        id: "run_r5_pure_wt_cp",
        track: "standard",
        stage: "waves",
        status: "running",
        baseSha: "cp_head_sha_001",
        activeThreadId: null,
      });
      env.store.replaceRunWaves(pureWtRun.id, [
        { ...baseW, runId: pureWtRun.id, id: "w_pwt_a", seq: 1, waveKey: "w1a", title: "WT A", dependsOn: [], executionMode: "parallel_slices", maxConcurrency: 2, allowedScope: ["src/a/**"], status: "pending", threadId: null },
        { ...baseW, runId: pureWtRun.id, id: "w_pwt_b", seq: 2, waveKey: "w1b", title: "WT B", dependsOn: [], executionMode: "parallel_slices", maxConcurrency: 2, allowedScope: ["src/b/**"], status: "pending", threadId: null },
      ]);
      const wtDispatched = await env.runtime.advanceRun(pureWtRun.id, true);
      assert.equal(wtDispatched.checkpoints.length, 1);
      assert.equal(wtDispatched.checkpoints[0]?.headSha, "cp_head_sha_001");

      // Mismatched earliestCp.headSha !== run.baseSha MUST NOT mix untrackedHashes with run.baseSha!
      const mismatchRun = seedActiveRun(env.store, {
        id: "run_r5_mismatch_cp",
        track: "standard",
        stage: "diff_guard",
        status: "running",
        baseSha: "original_base_sha",
        reviewRound: 1,
        currentWaveIndex: 0,
        activeThreadId: null,
      });
      env.store.insertCheckpoint({
        id: "cp_r5_mismatch",
        runId: mismatchRun.id,
        waveId: "w_mm_1",
        headSha: "different_later_sha",
        stashTreeSha: "later_stash",
        branchName: "main",
        untrackedFiles: ["later.txt"],
        untrackedHashes: { "later.txt": "file:4:xyz" },
        createdAt: now,
        restoredAt: null,
      });
      env.store.replaceRunWaves(mismatchRun.id, [
        { ...baseW, runId: mismatchRun.id, id: "w_mm_1", seq: 1, waveKey: "w1", title: "W1", dependsOn: [], executionMode: "serial", isolationMode: "serial", maxConcurrency: 1, allowedScope: ["src/w1/**"], status: "passed", threadId: "thr_mm1", checkpointId: "cp_r5_mismatch" },
      ]);
      const scansBeforeMismatch = env.calls.hostCalls.filter((c) => c.method === "scanAntiGoodhart").length;
      await env.runtime.advanceRun(mismatchRun.id, true);
      const mismatchScan = env.calls.hostCalls.filter((c) => c.method === "scanAntiGoodhart")[scansBeforeMismatch];
      assert.equal(mismatchScan?.input.baseSha, "original_base_sha");
      assert.equal(mismatchScan?.input.ignoreUntrackedHashes, undefined);
    } finally {
      env.runtime.dispose();
      env.db.close();
    }
  });

  it("Context & Efficiency Suite (Opt 1–5): incremental review reuse + 4 escape hatches, warm worker in-place fix + 2-strike integrity, tiered diff indexing, and conditional simplify", async () => {
    const env = createMockEnv({
      modelsByProvider: {
        pi: [{ model: "deepseek-v4" }],
        codex: [{ model: "gpt-5.4" }],
        "antigravity-pro": [{ model: "gemini-4-hydrogen" }],
      },
    });
    try {
      const now = Date.now();
      env.store.saveSettings({
        ...DEFAULT_GLOBAL_SETTINGS,
        failover: {
          ...DEFAULT_GLOBAL_SETTINGS.failover,
          heterogeneousReview: true,
          parallelReviewers: 2,
          enableParallelWorktrees: true,
          parallelIsolation: "auto",
        },
        efficiency: { ...EFFICIENCY_PRESETS.balanced, parentDeliverySignOff: "off" },
        cascades: {
          ...DEFAULT_GLOBAL_SETTINGS.cascades,
          worker: [{ id: "w_ds", providerId: "pi", model: "deepseek-v4", enabled: true }],
          remediation: [{ id: "rem_ds", providerId: "pi", model: "deepseek-v4", enabled: true }],
          diff_review: [
            { id: "r_openai", providerId: "codex", model: "gpt-5.4", enabled: true },
            { id: "r_google", providerId: "antigravity-pro", model: "gemini-4-hydrogen", enabled: true },
          ],
          simplify: [{ id: "s_ds", providerId: "pi", model: "deepseek-v4", enabled: true }],
        },
      });
      const baseW = {
        dependsOn: [] as string[],
        executionMode: "serial" as const,
        maxConcurrency: 1,
        taskItems: ["implement"],
        allowedScope: ["src/core/**"],
        exemplars: [] as string[],
        negativeCases: [] as string[],
        verifyCommands: [] as string[],
        checkpointId: null as string | null,
        worktreePath: null as string | null,
        branchName: null as string | null,
        baseSha: "abc1234",
        mergedSha: null as string | null,
        mergeStatus: "none" as const,
        activeCandidateId: "w_ds",
        activeProviderId: "pi",
        activeModel: "deepseek-v4",
        attemptedCandidateIds: ["w_ds"],
        lastActivityAt: now,
        lastSideEffectHash: null as string | null,
        stalledAt: null as number | null,
        warmFixAttempts: 0,
        fastGate: null,
        diffGuard: null,
        summary: null as string | null,
        createdAt: now,
        updatedAt: now,
      };

      // ─── 1. Opt 1: Round 2+ Incremental Review Thread Reuse (full_panel) + Escape Hatches ───
      const revRun = seedActiveRun(env.store, {
        id: "run_eff_opt1",
        track: "standard",
        stage: "review",
        status: "running",
        activeThreadId: null,
        lastWorkerProviderId: "pi",
        lastWorkerModel: "deepseek-v4",
      });
      env.store.replaceRunWaves(revRun.id, [
        { ...baseW, runId: revRun.id, id: "w_opt1_1", seq: 1, waveKey: "w1", title: "Core API", status: "passed", threadId: "thr_w_opt1" },
      ]);

      const r1 = await env.runtime.advanceRun(revRun.id, true);
      assert.equal(r1.reviewVotes.length, 2);
      assert.ok(r1.run.lastReviewSnapshot?.round === 1);
      const r1v0 = r1.reviewVotes.find((v) => v.slotIndex === 0);
      const r1v1 = r1.reviewVotes.find((v) => v.slotIndex === 1);
      assert.ok(r1v0 && r1v1);
      assert.equal(r1v0.incrementalDelta, false);

      // Slot 0 raises P1; Slot 1 passes -> routes to remediation
      await env.runtime.submitReview({
        runId: revRun.id,
        callerThreadId: r1v0.threadId,
        verdict: {
          verdict: "fail",
          summary: "Missing null check",
          findings: [
            {
              severity: "P1",
              dimension: "code",
              file: "src/core/retry.ts",
              line: 12,
              title: "Unhandled null",
              detail: "Throws when input is null",
              fix: "Guard null input",
            },
          ],
          closures: [],
        },
      });
      const afterR1 = await env.runtime.submitReview({
        runId: revRun.id,
        callerThreadId: r1v1.threadId,
        verdict: { verdict: "pass", summary: "Security ok", findings: [], closures: [] },
      });
      assert.equal(afterR1.run.stage, "remediation");
      assert.equal(afterR1.run.reviewRound, 1);
      const openFindingId = afterR1.findings.find((f) => f.status === "open")?.id;
      assert.ok(openFindingId);

      // Remediation completes -> passes fast_gate & diff_guard -> dispatches Review Round 2!
      const spawnsBeforeR2 = env.calls.spawns.length;
      const sendsBeforeR2 = env.calls.sends.length;
      const afterRem = await env.runtime.submitWave({
        runId: revRun.id,
        callerThreadId: afterR1.run.activeThreadId ?? undefined,
        summary: "Added null guard",
      });
      assert.equal(afterRem.run.stage, "review");
      assert.equal(afterRem.run.status, "waiting_agent");
      // ZERO new spawns in Round 2 — BOTH Round 1 reviewer threads reused via threads.send!
      assert.equal(env.calls.spawns.length, spawnsBeforeR2);
      assert.equal(env.calls.sends.length, sendsBeforeR2 + 2);
      const r2Votes = env.store.listReviewVotesForRound(revRun.id, 2).map((e) => e.vote);
      assert.equal(r2Votes.length, 2);
      assert.ok(r2Votes.every((v) => v.incrementalDelta === true && v.reuseCount === 1));
      assert.equal(r2Votes[0]?.threadId, r1v0.threadId);
      assert.equal(r2Votes[1]?.threadId, r1v1.threadId);
      const r2SendText = String(
        ((env.calls.sends[sendsBeforeR2]?.input as Array<{ text?: string }>) ?? [])[0]?.text ?? "",
      );
      assert.match(r2SendText, /Incremental Re-Verification \(Round #2 \| Reused Thread #1/);
      assert.ok(r2SendText.includes(openFindingId));

      // Submit closures on reused threads -> passes cleanly to completed!
      await env.runtime.submitReview({
        runId: revRun.id,
        callerThreadId: r1v0.threadId,
        verdict: {
          verdict: "pass",
          summary: "Verified null guard fix",
          findings: [],
          closures: [{ findingId: openFindingId, proof: "Null guard verified at src/core/retry.ts:12" }],
        },
      });
      const afterR2 = await env.runtime.submitReview({
        runId: revRun.id,
        callerThreadId: r1v1.threadId,
        verdict: { verdict: "pass", summary: "No regressions", findings: [], closures: [] },
      });
      assert.equal(afterR2.run.stage, "completed");

      // ─── 1b. Escape Hatches (delta > maxDeltaBytes, dead thread, single_primary) ───
      const ehRun = seedActiveRun(env.store, {
        id: "run_eff_escape",
        track: "standard",
        stage: "review",
        status: "running",
        reviewRound: 1,
        activeThreadId: null,
        lastReviewSnapshot: {
          round: 1,
          baseSha: "snap_r1",
          untrackedHashes: {},
          capturedAt: now,
        },
        optionsOverride: {
          efficiency: {
            reviewReuseMaxDeltaBytes: 100,
            reviewReverifyPanelMode: "single_primary",
          },
        },
      });
      env.store.upsertReviewVote(
        {
          id: "rv_eh_0",
          runId: ehRun.id,
          reviewRound: 1,
          slotIndex: 0,
          threadId: "thr_eh_prev_0",
          candidateId: "r_openai",
          providerId: "codex",
          model: "gpt-5.4",
          vendorFamily: "openai",
          lens: "spec-and-edge",
          status: "submitted",
          verdict: "fail",
          summary: "Found bug",
          findingsCount: 1,
          reuseCount: 0,
          incrementalDelta: false,
          error: null,
          createdAt: now,
          completedAt: now,
        },
        {
          verdict: "fail",
          summary: "Found bug",
          findings: [
            { severity: "P1", dimension: "code", title: "Bug", detail: "Broken", fix: "Fix bug" },
          ],
          closures: [],
        },
      );
      env.store.upsertReviewVote(
        {
          id: "rv_eh_1",
          runId: ehRun.id,
          reviewRound: 1,
          slotIndex: 1,
          threadId: "thr_eh_prev_1",
          candidateId: "r_google",
          providerId: "antigravity-pro",
          model: "gemini-4-hydrogen",
          vendorFamily: "google",
          lens: "security-and-regressions",
          status: "submitted",
          verdict: "pass",
          summary: "Clean",
          findingsCount: 0,
          reuseCount: 0,
          incrementalDelta: false,
          error: null,
          createdAt: now,
          completedAt: now,
        },
        { verdict: "pass", summary: "Clean", findings: [], closures: [] },
      );
      // Delta exceeds 100 bytes -> falls back to fresh spawn AND single_primary trims panel to 1!
      env.calls.nextReadDiffOverride = {
        unifiedDiff: `+${"x".repeat(500)}`,
        changedFiles: ["src/core/a.ts"],
        untrackedFiles: [],
      };
      const spawnsBeforeEh = env.calls.spawns.length;
      const ehDispatched = await env.runtime.advanceRun(ehRun.id, true);
      env.calls.nextReadDiffOverride = null;
      assert.equal(env.calls.spawns.length, spawnsBeforeEh + 1);
      const ehR2Votes = env.store.listReviewVotesForRound(ehRun.id, 2).map((e) => e.vote);
      assert.equal(ehR2Votes.length, 1);
      assert.equal(ehR2Votes[0]?.incrementalDelta, false);
      assert.equal(ehR2Votes[0]?.candidateId, "r_openai");
      assert.equal(ehDispatched.run.status, "waiting_agent");

      // ─── 2. Opt 2: Serial Warm Worker Fix + 2-Strike Integrity + Worktree Warm Fix ───
      const warmSerRun = seedActiveRun(env.store, {
        id: "run_eff_warm_serial",
        track: "standard",
        stage: "waves",
        status: "running",
        activeThreadId: null,
      });
      env.store.replaceRunWaves(warmSerRun.id, [
        { ...baseW, runId: warmSerRun.id, id: "w_ws_1", seq: 1, waveKey: "w1", title: "Serial wave", status: "pending", threadId: null },
      ]);
      const wsDispatched = await env.runtime.advanceRun(warmSerRun.id, true);
      const wsThreadId = wsDispatched.run.activeThreadId;
      assert.ok(wsThreadId);
      const wsCpId = wsDispatched.waves[0]?.checkpointId;
      assert.ok(wsCpId);

      // 1st Fast Gate failure -> wakes original worker thread in-place (NO remediation spawn!)
      env.calls.nextFastGatePassed = false;
      const spawnsBeforeWarm = env.calls.spawns.length;
      const sendsBeforeWarm = env.calls.sends.length;
      const afterWarm1 = await env.runtime.submitWave({
        runId: warmSerRun.id,
        callerThreadId: wsThreadId,
        summary: "Attempt 1",
      });
      assert.equal(afterWarm1.run.stage, "waves");
      assert.equal(afterWarm1.run.status, "waiting_agent");
      assert.equal(afterWarm1.run.activeThreadId, wsThreadId);
      assert.equal(afterWarm1.run.premiseStrikes, 1);
      assert.equal(afterWarm1.waves[0]?.warmFixAttempts, 1);
      assert.equal(afterWarm1.waves[0]?.checkpointId, wsCpId);
      assert.equal(env.calls.spawns.length, spawnsBeforeWarm);
      assert.equal(env.calls.sends.length, sendsBeforeWarm + 1);
      assert.ok(afterWarm1.events.some((e) => e.kind === "wave.warm_fix_dispatched"));

      // 2nd IDENTICAL Fast Gate failure -> hits warmFixMaxAttempts=1 AND 2-Strike circuit breaker -> blocked!
      const afterWarm2 = await env.runtime.submitWave({
        runId: warmSerRun.id,
        callerThreadId: wsThreadId,
        summary: "Attempt 2 still failing same check",
      });
      assert.equal(afterWarm2.run.status, "blocked");
      assert.match(afterWarm2.run.blockedReason ?? "", /2-strike/i);
      env.calls.nextFastGatePassed = true;

      // Worktree slice per-merge Fast Gate first failure -> clean rollback + wakes slice thread in worktree!
      const warmWtRun = seedActiveRun(env.store, {
        id: "run_eff_warm_wt",
        track: "standard",
        stage: "waves",
        status: "running",
        activeThreadId: null,
      });
      env.store.replaceRunWaves(warmWtRun.id, [
        { ...baseW, runId: warmWtRun.id, id: "w_wwt_a", seq: 1, waveKey: "w1a", title: "Slice A", executionMode: "parallel_slices", maxConcurrency: 2, allowedScope: ["src/a/**"], status: "pending", threadId: null },
        { ...baseW, runId: warmWtRun.id, id: "w_wwt_b", seq: 2, waveKey: "w1b", title: "Slice B", executionMode: "parallel_slices", maxConcurrency: 2, allowedScope: ["src/b/**"], status: "pending", threadId: null },
      ]);
      const wwtDispatched = await env.runtime.advanceRun(warmWtRun.id, true);
      const sliceA = wwtDispatched.waves.find((w) => w.waveKey === "w1a");
      assert.ok(sliceA?.threadId && sliceA.worktreePath);
      env.calls.nextFastGatePassed = false;
      const sendsBeforeWtWarm = env.calls.sends.length;
      const afterWtWarm1 = await env.runtime.submitWave({
        runId: warmWtRun.id,
        callerThreadId: sliceA.threadId,
        summary: "Slice A broken test",
      });
      const sliceAAfter1 = afterWtWarm1.waves.find((w) => w.waveKey === "w1a");
      assert.equal(sliceAAfter1?.status, "running");
      assert.equal(sliceAAfter1?.warmFixAttempts, 1);
      assert.equal(env.calls.sends.length, sendsBeforeWtWarm + 1);
      const wtWarmText = String(
        ((env.calls.sends[sendsBeforeWtWarm]?.input as Array<{ text?: string }>) ?? [])[0]?.text ?? "",
      );
      assert.match(wtWarmText, /Warm-Thread In-Place Fix \(Wave w1a \| Attempt 1\/2\)/);
      assert.ok(wtWarmText.includes(sliceA.worktreePath));

      // 2nd identical failure on Slice A trips 2-Strike circuit breaker (maxPremiseStrikes=2) -> marks failed with preserved worktree!
      const afterWtWarm2 = await env.runtime.submitWave({
        runId: warmWtRun.id,
        callerThreadId: sliceA.threadId,
        summary: "Slice A still broken",
      });
      assert.equal(afterWtWarm2.waves.find((w) => w.waveKey === "w1a")?.status, "failed");
      env.calls.nextFastGatePassed = true;

      // ─── 3. Opt 3: Tiered Diff Indexing (> 20KB auto switches to wave-grouped index) ───
      const idxRun = seedActiveRun(env.store, {
        id: "run_eff_diff_index",
        track: "standard",
        stage: "review",
        status: "running",
        activeThreadId: null,
        optionsOverride: { parallelReviewers: 1 },
      });
      env.store.replaceRunWaves(idxRun.id, [
        { ...baseW, runId: idxRun.id, id: "w_idx_1", seq: 1, waveKey: "w1", title: "Auth Layer", allowedScope: ["src/auth/**"], status: "passed", threadId: "thr_idx1" },
      ]);
      env.calls.nextReadDiffOverride = {
        stat: "src/auth/login.ts | 300 +++\nsrc/auth/new-guard.ts | 120 +++",
        changedFiles: ["src/auth/login.ts", "src/auth/new-guard.ts", "README.md"],
        deletedFiles: [],
        untrackedFiles: ["src/auth/new-guard.ts"],
        addedLines: 420,
        deletedLines: 0,
        unifiedDiff: `+${"A".repeat(25_000)}`,
        truncated: false,
      };
      const spawnsBeforeIdx = env.calls.spawns.length;
      await env.runtime.advanceRun(idxRun.id, true);
      env.calls.nextReadDiffOverride = null;
      const idxPrompt = String(env.calls.spawns[spawnsBeforeIdx]?.prompt ?? "");
      assert.match(idxPrompt, /Wave-Grouped Changed Files Index/);
      assert.match(idxPrompt, /Wave w1 — Auth Layer/);
      assert.match(idxPrompt, /`src\/auth\/new-guard\.ts` \[NEW UNTRACKED\] \[HIGH-RISK\]/);
      assert.ok(!idxPrompt.includes("A".repeat(5_000)));

      // ─── 4. Opt 4: Strict Conditional Simplify skips below threshold & runs above threshold ───
      const strictSmallRun = seedActiveRun(env.store, {
        id: "run_eff_strict_small",
        track: "strict",
        stage: "review",
        status: "running",
        activeThreadId: null,
        optionsOverride: {
          parallelReviewers: 1,
          efficiency: { simplifyPolicy: "conditional" },
        },
      });
      env.calls.nextReadDiffOverride = {
        changedFiles: ["src/small.ts"],
        addedLines: 25,
        deletedLines: 5,
        unifiedDiff: "+const x = 1;",
      };
      const ssDispatched = await env.runtime.advanceRun(strictSmallRun.id, true);
      const ssDone = await env.runtime.submitReview({
        runId: strictSmallRun.id,
        callerThreadId: ssDispatched.run.activeThreadId ?? undefined,
        verdict: { verdict: "pass", summary: "Clean", findings: [], closures: [] },
      });
      env.calls.nextReadDiffOverride = null;
      assert.equal(ssDone.run.stage, "completed");
      assert.ok(ssDone.events.some((e) => e.kind === "simplify.skipped"));

      const strictBigRun = seedActiveRun(env.store, {
        id: "run_eff_strict_big",
        track: "strict",
        stage: "review",
        status: "running",
        activeThreadId: null,
        optionsOverride: {
          parallelReviewers: 1,
          efficiency: { simplifyPolicy: "conditional" },
        },
      });
      env.calls.nextReadDiffOverride = {
        changedFiles: ["src/big.ts"],
        addedLines: 260,
        deletedLines: 10,
        unifiedDiff: "+const big = true;",
      };
      const sbDispatched = await env.runtime.advanceRun(strictBigRun.id, true);
      const sbAfterReview = await env.runtime.submitReview({
        runId: strictBigRun.id,
        callerThreadId: sbDispatched.run.activeThreadId ?? undefined,
        verdict: { verdict: "pass", summary: "Clean", findings: [], closures: [] },
      });
      env.calls.nextReadDiffOverride = null;
      assert.equal(sbAfterReview.run.stage, "simplify");

      // ─── 5. Blind review prompt injects Automated Audit Signals from wave.diffGuard warns ───
      const promptWithWaveWarns = buildDiffReviewPrompt({
        run: strictBigRun,
        findings: [],
        waves: [
          {
            id: "w_warn_1",
            runId: strictBigRun.id,
            seq: 1,
            waveKey: "w1",
            title: "Wave with warn signals",
            dependsOn: [],
            executionMode: "serial",
            maxConcurrency: 1,
            taskItems: [],
            allowedScope: ["src/**"],
            exemplars: [],
            negativeCases: [],
            verifyCommands: [],
            status: "passed",
            threadId: null,
            checkpointId: null,
            worktreePath: null,
            branchName: null,
            baseSha: null,
            mergedSha: null,
            mergeStatus: "none",
            activeCandidateId: null,
            activeProviderId: null,
            activeModel: null,
            attemptedCandidateIds: [],
            lastActivityAt: null,
            lastSideEffectHash: null,
            stalledAt: null,
            fastGate: null,
            diffGuard: {
              passed: true,
              scannedFiles: 1,
              violations: [
                {
                  ruleId: "assertion-drop",
                  severity: "warn",
                  file: "test/calc.test.ts",
                  line: 22,
                  message: "Test assertions dropped in test/calc.test.ts",
                  excerpt: "-3 / +1 assertions",
                },
              ],
              ranAt: Date.now(),
            },
            summary: null,
            createdAt: Date.now(),
            updatedAt: Date.now(),
          },
        ],
        diffStat: "test/calc.test.ts | 4 ++--",
        unifiedDiff: "-expect(a).toBe(1);\n-expect(b).toBe(2);",
        diffTruncated: false,
      });
      assert.match(promptWithWaveWarns, /## Automated Audit Signals \(Verify Semantically\)/);
      assert.match(promptWithWaveWarns, /\[assertion-drop\] `test\/calc\.test\.ts:22`/);
    } finally {
      env.runtime.dispose();
      env.db.close();
    }
  });

  it("Round-1 Review Regressions (P1-1, P2-1..P2-8, P2-12, P2-14): no post-remediation warm wake, no slotIndex misattribution, stale reuse idle/reconcile guard, unlimited delta/invalid baseRef, worktree 2-strike & budget guard", async () => {
    const env = createMockEnv({
      modelsByProvider: {
        pi: [{ model: "deepseek-v4" }],
        codex: [{ model: "gpt-5.4" }],
        "antigravity-pro": [{ model: "gemini-4-hydrogen" }],
      },
    });
    try {
      const now = Date.now();
      env.store.saveSettings({
        ...DEFAULT_GLOBAL_SETTINGS,
        failover: {
          ...DEFAULT_GLOBAL_SETTINGS.failover,
          heterogeneousReview: true,
          parallelReviewers: 2,
          enableParallelWorktrees: true,
          parallelIsolation: "auto",
        },
        efficiency: { ...EFFICIENCY_PRESETS.balanced, parentDeliverySignOff: "off" },
        cascades: {
          ...DEFAULT_GLOBAL_SETTINGS.cascades,
          worker: [{ id: "w_ds", providerId: "pi", model: "deepseek-v4", enabled: true }],
          remediation: [{ id: "rem_ds", providerId: "pi", model: "deepseek-v4", enabled: true }],
          diff_review: [
            { id: "r_openai", providerId: "codex", model: "gpt-5.4", enabled: true },
            { id: "r_google", providerId: "antigravity-pro", model: "gemini-4-hydrogen", enabled: true },
          ],
          simplify: [{ id: "s_ds", providerId: "pi", model: "deepseek-v4", enabled: true }],
        },
      });
      const baseW = {
        dependsOn: [] as string[],
        executionMode: "serial" as const,
        maxConcurrency: 1,
        taskItems: ["implement"],
        allowedScope: ["src/auth"],
        exemplars: [] as string[],
        negativeCases: [] as string[],
        verifyCommands: [] as string[],
        checkpointId: null as string | null,
        worktreePath: null as string | null,
        branchName: null as string | null,
        baseSha: "abc1234",
        mergedSha: null as string | null,
        mergeStatus: "none" as const,
        activeCandidateId: "w_ds",
        activeProviderId: "pi",
        activeModel: "deepseek-v4",
        attemptedCandidateIds: ["w_ds"],
        lastActivityAt: now,
        lastSideEffectHash: null as string | null,
        stalledAt: null as number | null,
        warmFixAttempts: 0,
        fastGate: null,
        diffGuard: null,
        summary: null as string | null,
        createdAt: now,
        updatedAt: now,
      };

      // P2-12: runDetailSchema default budget uses maxReviewRounds=3
      assert.equal(runDetailSchema.shape.budget.parse(undefined).maxReviewRounds, 3);

      // ─── P1-1: Post-remediation gate failure MUST NEVER wake stale wave worker ───
      const p1Run = seedActiveRun(env.store, {
        id: "run_r1_p1_no_stale_wake",
        track: "standard",
        stage: "diff_guard",
        status: "running",
        activeThreadId: null,
      });
      env.store.replaceRunWaves(p1Run.id, [
        { ...baseW, runId: p1Run.id, id: "w_p1", seq: 1, waveKey: "w1", title: "Auth", isolationMode: "serial", status: "running", threadId: "thr_orig_worker" },
      ]);
      // 1st failure: non-warm-fixable diff-truncated -> routes to fresh remediation & marks wave failed
      env.calls.nextScanAntiGoodhartPassed = false;
      env.calls.nextScanViolationRuleId = "diff-truncated";
      const afterFirstFail = await env.runtime.advanceRun(p1Run.id, true);
      assert.equal(afterFirstFail.run.stage, "remediation");
      assert.notEqual(afterFirstFail.run.activeThreadId, "thr_orig_worker");
      assert.equal(afterFirstFail.waves[0]?.status, "failed");

      // Remediation submits -> fast_gate passes -> diff_guard fails on ordinary out-of-scope
      // MUST route to fresh remediation (NOT wake thr_orig_worker back into waves!)
      env.calls.nextScanViolationRuleId = "out-of-scope";
      const sendsBeforeRemSubmit = env.calls.sends.length;
      const afterRemSubmit = await env.runtime.submitWave({
        runId: p1Run.id,
        callerThreadId: afterFirstFail.run.activeThreadId ?? undefined,
        summary: "Remediation attempt",
      });
      assert.equal(afterRemSubmit.run.stage, "remediation");
      assert.notEqual(afterRemSubmit.run.activeThreadId, "thr_orig_worker");
      assert.equal(env.calls.sends.length, sendsBeforeRemSubmit);
      assert.equal(afterRemSubmit.waves[0]?.warmFixAttempts, 0);
      env.calls.nextScanAntiGoodhartPassed = true;

      // ─── P2-1: Narrowed Round 2 (single_primary selected B@slot0) -> Round 3 MUST still pick B, NEVER A ───
      const p21Run = seedActiveRun(env.store, {
        id: "run_r1_p21_slot_align",
        track: "standard",
        stage: "review",
        status: "running",
        reviewRound: 2,
        activeThreadId: null,
        lastReviewSnapshot: { round: 2, baseSha: "snap_r2", untrackedHashes: {}, capturedAt: now },
        optionsOverride: {
          efficiency: { reviewReverifyPanelMode: "single_primary" },
        },
      });
      // Round 2 had only B (r_google) at slotIndex 0, and B raised a P1
      env.store.upsertReviewVote(
        {
          id: "rv_p21_r2_b",
          runId: p21Run.id,
          reviewRound: 2,
          slotIndex: 0,
          threadId: "thr_p21_b",
          candidateId: "r_google",
          providerId: "antigravity-pro",
          model: "gemini-4-hydrogen",
          vendorFamily: "google",
          lens: "security-and-regressions",
          status: "submitted",
          verdict: "fail",
          summary: "Still missing auth check",
          findingsCount: 1,
          reuseCount: 0,
          incrementalDelta: false,
          error: null,
          createdAt: now,
          completedAt: now,
        },
        {
          verdict: "fail",
          summary: "Still missing auth check",
          findings: [
            { severity: "P1", dimension: "security", title: "Auth bypass", detail: "Missing check", fix: "Enforce auth" },
          ],
          closures: [],
        },
      );
      await env.runtime.advanceRun(p21Run.id, true);
      const r3Votes = env.store.listReviewVotesForRound(p21Run.id, 3).map((e) => e.vote);
      assert.equal(r3Votes.length, 1);
      assert.equal(r3Votes[0]?.candidateId, "r_google");
      assert.equal(r3Votes[0]?.threadId, "thr_p21_b");

      // ─── P2-2: Stale Round N-1 idle ignored; reconcileOnStartup with stale output marks GAP (never fake PASS!) ───
      const p22Run = seedActiveRun(env.store, {
        id: "run_r1_p22_stale_reuse",
        track: "standard",
        stage: "review",
        status: "running",
        reviewRound: 1,
        activeThreadId: null,
        lastReviewSnapshot: { round: 1, baseSha: "snap_r1", untrackedHashes: {}, capturedAt: now },
        optionsOverride: { parallelReviewers: 1 },
      });
      const oldPassJson = JSON.stringify({
        verdict: "pass",
        summary: "Prior round output",
        findings: [],
        closures: [],
      });
      env.calls.mockThreads.thr_p22_rev = {
        status: "idle",
        updatedAt: 5_000,
        outputText: oldPassJson,
      };
      env.store.upsertReviewVote(
        {
          id: "rv_p22_r1",
          runId: p22Run.id,
          reviewRound: 1,
          slotIndex: 0,
          threadId: "thr_p22_rev",
          candidateId: "r_openai",
          providerId: "codex",
          model: "gpt-5.4",
          vendorFamily: "openai",
          lens: "general",
          status: "submitted",
          verdict: "fail",
          summary: "Old fail",
          findingsCount: 1,
          reuseCount: 0,
          incrementalDelta: false,
          error: null,
          createdAt: now,
          completedAt: now,
        },
        { verdict: "fail", summary: "Old fail", findings: [], closures: [] },
      );
      const p22Dispatched = await env.runtime.advanceRun(p22Run.id, true);
      assert.equal(p22Dispatched.run.stage, "review");
      const p22Vote = env.store.listReviewVotesForRound(p22Run.id, 2)[0]?.vote;
      assert.equal(p22Vote?.incrementalDelta, true);
      assert.equal(p22Vote?.preSendUpdatedAt, 5_000);
      assert.ok(p22Vote?.priorOutputHash);

      // Delayed stale thread.idle with updatedAt <= 5000 MUST be ignored (run stays waiting_agent in review!)
      await env.runtime.handleThreadIdle({
        threadId: "thr_p22_rev",
        lastAssistantText: oldPassJson,
        threadUpdatedAt: 5_000,
      });
      assert.equal(env.store.getRun(p22Run.id)?.stage, "review");
      assert.equal(env.store.getRun(p22Run.id)?.status, "waiting_agent");

      // Startup reconcile seeing thread still idle at updatedAt=5000 with oldPassJson MUST Fail-Closed GAP (NOT pass!)
      await env.runtime.reconcileOnStartup();
      const afterReconcile = env.store.getRun(p22Run.id);
      assert.equal(afterReconcile?.stage, "review");
      assert.equal(afterReconcile?.status, "blocked");
      assert.equal(env.store.listReviewVotesForRound(p22Run.id, 2)[0]?.vote.status, "failed");

      // ─── P2-3: Inline incremental prompt surfaces deleted files even when unifiedDiff is empty ───
      const incWithDeleted = buildIncrementalReverifyPrompt({
        run: p22Run,
        targetRound: 2,
        reuseCount: 1,
        findings: [],
        deltaStat: "",
        deltaUnifiedDiff: "",
        deltaTruncated: false,
        diffRenderMode: "inline",
        deltaChangedFiles: ["src/deleted-untracked.ts"],
        deltaDeletedFiles: ["src/deleted-untracked.ts"],
        deltaUntrackedFiles: [],
        deltaBaseSha: "snap_r1",
        waves: [],
      });
      assert.ok(incWithDeleted.includes("src/deleted-untracked.ts"));
      assert.ok(!incWithDeleted.includes("(no file delta since previous review round)"));

      // ─── P2-4 & P2-5: reviewReuseMaxDeltaBytes=0 allows large truncated delta; baseRefInvalid rejects reuse ───
      const p24Run = seedActiveRun(env.store, {
        id: "run_r1_p24_unlimited",
        track: "standard",
        stage: "review",
        status: "running",
        reviewRound: 1,
        activeThreadId: null,
        lastReviewSnapshot: { round: 1, baseSha: "snap_r1", untrackedHashes: {}, capturedAt: now },
        optionsOverride: {
          parallelReviewers: 1,
          efficiency: { reviewReuseMaxDeltaBytes: 0 },
        },
      });
      env.store.upsertReviewVote(
        {
          id: "rv_p24_r1",
          runId: p24Run.id,
          reviewRound: 1,
          slotIndex: 0,
          threadId: "thr_p24_rev",
          candidateId: "r_openai",
          providerId: "codex",
          model: "gpt-5.4",
          vendorFamily: "openai",
          lens: "general",
          status: "submitted",
          verdict: "fail",
          summary: "Fail",
          findingsCount: 1,
          reuseCount: 0,
          incrementalDelta: false,
          error: null,
          createdAt: now,
          completedAt: now,
        },
        { verdict: "fail", summary: "Fail", findings: [], closures: [] },
      );
      env.calls.nextReadDiffOverride = {
        unifiedDiff: `+${"Z".repeat(70_000)}`,
        changedFiles: ["src/huge.ts"],
        truncated: true,
        baseRefInvalid: false,
      };
      await env.runtime.advanceRun(p24Run.id, true);
      const p24Vote = env.store.listReviewVotesForRound(p24Run.id, 2)[0]?.vote;
      assert.equal(p24Vote?.incrementalDelta, true);
      assert.equal(p24Vote?.threadId, "thr_p24_rev");

      // baseRefInvalid=true MUST refuse reuse even with reviewReuseMaxDeltaBytes=0!
      const p25Run = seedActiveRun(env.store, {
        id: "run_r1_p25_bad_ref",
        track: "standard",
        stage: "review",
        status: "running",
        reviewRound: 1,
        activeThreadId: null,
        lastReviewSnapshot: { round: 1, baseSha: "pruned_sha", untrackedHashes: {}, capturedAt: now },
        optionsOverride: {
          parallelReviewers: 1,
          efficiency: { reviewReuseMaxDeltaBytes: 0 },
        },
      });
      env.store.upsertReviewVote(
        {
          id: "rv_p25_r1",
          runId: p25Run.id,
          reviewRound: 1,
          slotIndex: 0,
          threadId: "thr_p25_rev",
          candidateId: "r_openai",
          providerId: "codex",
          model: "gpt-5.4",
          vendorFamily: "openai",
          lens: "general",
          status: "submitted",
          verdict: "fail",
          summary: "Fail",
          findingsCount: 1,
          reuseCount: 0,
          incrementalDelta: false,
          error: null,
          createdAt: now,
          completedAt: now,
        },
        { verdict: "fail", summary: "Fail", findings: [], closures: [] },
      );
      env.calls.nextReadDiffOverride = {
        unifiedDiff: "",
        changedFiles: [],
        truncated: true,
        baseRefInvalid: true,
      };
      await env.runtime.advanceRun(p25Run.id, true);
      env.calls.nextReadDiffOverride = null;
      const p25Vote = env.store.listReviewVotesForRound(p25Run.id, 2)[0]?.vote;
      assert.equal(p25Vote?.incrementalDelta, false);
      assert.notEqual(p25Vote?.threadId, "thr_p25_rev");

      // ─── P2-6 & P2-7: Worktree diff-truncated rejects warm fix; Worktree 2-strike stops warm loop; Budget exceeded blocks warm fix ───
      const p26WtRun = seedActiveRun(env.store, {
        id: "run_r1_p26_wt_guards",
        track: "standard",
        stage: "waves",
        status: "running",
        activeThreadId: null,
        optionsOverride: {
          maxPremiseStrikes: 2,
          efficiency: { warmWorkerFixMaxAttempts: 3 },
        },
      });
      env.store.replaceRunWaves(p26WtRun.id, [
        { ...baseW, runId: p26WtRun.id, id: "w_p26_a", seq: 1, waveKey: "w1a", title: "A", executionMode: "parallel_slices", maxConcurrency: 2, allowedScope: ["src/a/**"], status: "pending", threadId: null },
        { ...baseW, runId: p26WtRun.id, id: "w_p26_b", seq: 2, waveKey: "w1b", title: "B", executionMode: "parallel_slices", maxConcurrency: 2, allowedScope: ["src/b/**"], status: "pending", threadId: null },
      ]);
      const p26Disp = await env.runtime.advanceRun(p26WtRun.id, true);
      const wtA = p26Disp.waves.find((w) => w.waveKey === "w1a");
      const wtB = p26Disp.waves.find((w) => w.waveKey === "w1b");
      assert.ok(wtA?.threadId && wtB?.threadId);

      // Slice A hits diff-truncated -> MUST refuse warm fix immediately and mark failed
      env.calls.nextScanAntiGoodhartPassed = false;
      env.calls.nextScanViolationRuleId = "diff-truncated";
      const afterWtTrunc = await env.runtime.submitWave({
        runId: p26WtRun.id,
        callerThreadId: wtA.threadId,
        summary: "Oversized diff",
      });
      assert.equal(afterWtTrunc.waves.find((w) => w.waveKey === "w1a")?.status, "failed");
      assert.equal(afterWtTrunc.waves.find((w) => w.waveKey === "w1a")?.warmFixAttempts, 0);
      env.calls.nextScanAntiGoodhartPassed = true;

      // Slice B hits same Fast Gate failure twice -> warmWorkerFixMaxAttempts=3, but 2-Strike (max=2) stops 2nd warm fix!
      env.calls.nextFastGatePassed = false;
      const afterWtB1 = await env.runtime.submitWave({
        runId: p26WtRun.id,
        callerThreadId: wtB.threadId,
        summary: "B fail 1",
      });
      assert.equal(afterWtB1.waves.find((w) => w.waveKey === "w1b")?.status, "running");
      assert.equal(afterWtB1.waves.find((w) => w.waveKey === "w1b")?.warmFixAttempts, 1);
      const afterWtB2 = await env.runtime.submitWave({
        runId: p26WtRun.id,
        callerThreadId: wtB.threadId,
        summary: "B fail 2 same error",
      });
      assert.equal(afterWtB2.waves.find((w) => w.waveKey === "w1b")?.status, "failed");
      env.calls.nextFastGatePassed = true;

      // P2-7: Serial warm fix MUST refuse to send when token budget is already exhausted
      const p27BudgetRun = seedActiveRun(env.store, {
        id: "run_r1_p27_budget_warm",
        track: "standard",
        stage: "fast_gate",
        status: "running",
        tokensUsed: 2_000_000,
        activeThreadId: null,
      });
      env.store.replaceRunWaves(p27BudgetRun.id, [
        { ...baseW, runId: p27BudgetRun.id, id: "w_p27", seq: 1, waveKey: "w1", title: "Over budget", isolationMode: "serial", status: "running", threadId: "thr_p27_w" },
      ]);
      env.calls.nextFastGatePassed = false;
      const sendsBeforeBudget = env.calls.sends.length;
      const afterBudgetGate = await env.runtime.advanceRun(p27BudgetRun.id, true);
      env.calls.nextFastGatePassed = true;
      assert.equal(afterBudgetGate.run.status, "blocked");
      assert.equal(env.calls.sends.length, sendsBeforeBudget);

      // ─── P2-8 & P2-N4: Indexed prompt uses matchesAnyGlob, keeps lock/lockfile HIGH-RISK, avoids author/tokenizer false positives ───
      const idxPromptP28 = buildDiffReviewPrompt({
        run: p1Run,
        findings: [],
        diffStat: "6 files changed",
        unifiedDiff: "",
        diffTruncated: false,
        diffRenderMode: "indexed",
        changedFiles: [
          "src/auth/login.ts",
          "src/lock.ts",
          "src/lock-manager.ts",
          "src/lockfile.ts",
          "src/author.ts",
          "src/tokenizer.ts",
        ],
        deletedFiles: [],
        untrackedFiles: [],
        waves: [
          { ...baseW, runId: p1Run.id, id: "w_p28", seq: 1, waveKey: "w1", title: "Auth Dir", allowedScope: ["src/auth"], status: "passed", threadId: null },
        ],
      });
      assert.match(idxPromptP28, /Wave w1 — Auth Dir[\s\S]*`src\/auth\/login\.ts` \[HIGH-RISK\]/);
      assert.ok(idxPromptP28.includes("`src/lock.ts` [HIGH-RISK]"));
      assert.ok(idxPromptP28.includes("`src/lock-manager.ts` [HIGH-RISK]"));
      assert.ok(idxPromptP28.includes("`src/lockfile.ts` [HIGH-RISK]"));
      assert.ok(idxPromptP28.includes("- `src/author.ts`"));
      assert.ok(!idxPromptP28.includes("`src/author.ts` [HIGH-RISK]"));
      assert.ok(!idxPromptP28.includes("`src/tokenizer.ts` [HIGH-RISK]"));

      // ─── P2-N1: Startup reconcile accepts a legitimately completed new turn (updatedAt > preSendUpdatedAt) even with identical text ───
      const p2n1Run = seedActiveRun(env.store, {
        id: "run_r2_p2n1_reconcile_same_text",
        track: "standard",
        stage: "review",
        status: "running",
        reviewRound: 1,
        activeThreadId: null,
        lastReviewSnapshot: { round: 1, baseSha: "snap_r1", untrackedHashes: {}, capturedAt: now },
        optionsOverride: { parallelReviewers: 1, efficiency: { parentDeliverySignOff: "off" } },
      });
      env.calls.mockThreads.thr_p2n1_rev = {
        status: "idle",
        updatedAt: 5_000,
        outputText: oldPassJson,
      };
      env.store.upsertReviewVote(
        {
          id: "rv_p2n1_r1",
          runId: p2n1Run.id,
          reviewRound: 1,
          slotIndex: 0,
          threadId: "thr_p2n1_rev",
          candidateId: "r_openai",
          providerId: "codex",
          model: "gpt-5.4",
          vendorFamily: "openai",
          lens: "general",
          status: "submitted",
          verdict: "fail",
          summary: "Old fail",
          findingsCount: 1,
          reuseCount: 0,
          incrementalDelta: false,
          error: null,
          createdAt: now,
          completedAt: now,
        },
        { verdict: "fail", summary: "Old fail", findings: [], closures: [] },
      );
      await env.runtime.advanceRun(p2n1Run.id, true);
      // Advance updatedAt to 6000 (> preSendUpdatedAt 5000) while keeping identical valid pass JSON
      env.calls.mockThreads.thr_p2n1_rev = {
        status: "idle",
        updatedAt: 6_000,
        outputText: oldPassJson,
      };
      await env.runtime.reconcileOnStartup();
      assert.equal(env.store.getRun(p2n1Run.id)?.stage, "completed");

      // ─── P2-N3: Worktree Diff Guard premiseHash distinguishes different ruleId/file failures (no false 2-Strike collision) ───
      const p2n3Run = seedActiveRun(env.store, {
        id: "run_r2_p2n3_wt_diff_premise",
        track: "standard",
        stage: "waves",
        status: "running",
        activeThreadId: null,
        optionsOverride: {
          maxPremiseStrikes: 2,
          efficiency: { warmWorkerFixMaxAttempts: 3 },
        },
      });
      env.store.replaceRunWaves(p2n3Run.id, [
        { ...baseW, runId: p2n3Run.id, id: "w_p2n3_a", seq: 1, waveKey: "w1a", title: "A", executionMode: "parallel_slices", maxConcurrency: 2, allowedScope: ["src/a/**"], status: "pending", threadId: null },
        { ...baseW, runId: p2n3Run.id, id: "w_p2n3_b", seq: 2, waveKey: "w1b", title: "B", executionMode: "parallel_slices", maxConcurrency: 2, allowedScope: ["src/b/**"], status: "pending", threadId: null },
      ]);
      const p2n3Disp = await env.runtime.advanceRun(p2n3Run.id, true);
      const p2n3A = p2n3Disp.waves.find((w) => w.waveKey === "w1a");
      assert.ok(p2n3A?.threadId);
      env.calls.nextScanAntiGoodhartPassed = false;
      env.calls.nextScanViolationRuleId = "out-of-scope";
      const afterDiff1 = await env.runtime.submitWave({
        runId: p2n3Run.id,
        callerThreadId: p2n3A.threadId,
        summary: "Diff guard fail 1 (out-of-scope)",
      });
      assert.equal(afterDiff1.waves.find((w) => w.waveKey === "w1a")?.status, "running");
      assert.equal(afterDiff1.waves.find((w) => w.waveKey === "w1a")?.warmFixAttempts, 1);

      // 2nd failure is a DIFFERENT Diff Guard rule -> MUST NOT collide in 2-Strike, allows 2nd warm fix!
      env.calls.nextScanViolationRuleId = "threshold-downgrade";
      const afterDiff2 = await env.runtime.submitWave({
        runId: p2n3Run.id,
        callerThreadId: p2n3A.threadId,
        summary: "Diff guard fail 2 (threshold-downgrade)",
      });
      assert.equal(afterDiff2.waves.find((w) => w.waveKey === "w1a")?.status, "running");
      assert.equal(afterDiff2.waves.find((w) => w.waveKey === "w1a")?.warmFixAttempts, 2);
      env.calls.nextScanAntiGoodhartPassed = true;

      // ─── P2-N5: Legacy in-flight remediation run whose wave was still 'running' MUST NOT wake old wave worker ───
      const p2n5Run = seedActiveRun(env.store, {
        id: "run_r2_p2n5_legacy_rem",
        track: "standard",
        stage: "remediation",
        status: "waiting_agent",
        activeThreadId: "thr_legacy_rem",
      });
      env.store.replaceRunWaves(p2n5Run.id, [
        { ...baseW, runId: p2n5Run.id, id: "w_p2n5", seq: 1, waveKey: "w1", title: "Legacy", isolationMode: "serial", status: "running", threadId: "thr_legacy_old_worker" },
      ]);
      env.calls.nextScanAntiGoodhartPassed = false;
      env.calls.nextScanViolationRuleId = "out-of-scope";
      const sendsBeforeLegacyRem = env.calls.sends.length;
      const afterLegacyRem = await env.runtime.submitWave({
        runId: p2n5Run.id,
        callerThreadId: "thr_legacy_rem",
        summary: "Legacy remediation fix",
      });
      env.calls.nextScanAntiGoodhartPassed = true;
      assert.equal(afterLegacyRem.run.stage, "remediation");
      assert.notEqual(afterLegacyRem.run.activeThreadId, "thr_legacy_old_worker");
      assert.equal(env.calls.sends.length, sendsBeforeLegacyRem);
      assert.equal(afterLegacyRem.waves[0]?.status, "failed");

      // ─── Review single-channel spawn failure backfill + Automated Audit Signals injection ───
      const backfillRun = seedActiveRun(env.store, {
        id: "run_review_spawn_backfill",
        track: "standard",
        stage: "review",
        status: "running",
        activeThreadId: null,
        lastWorkerProviderId: "pi",
        lastWorkerModel: "deepseek-v4",
      });
      env.store.replaceRunWaves(backfillRun.id, [
        {
          ...baseW,
          runId: backfillRun.id,
          id: "w_bf",
          seq: 1,
          waveKey: "w1",
          title: "Wave with warn signal",
          status: "passed",
          threadId: null,
          diffGuard: {
            passed: true,
            scannedFiles: 2,
            violations: [
              {
                ruleId: "test-skip-added",
                severity: "warn",
                file: "test/example.test.ts",
                line: 7,
                message: "Added .skip in test/example.test.ts",
                excerpt: "it.skip(...)",
              },
            ],
            ranAt: Date.now(),
          },
        },
      ]);
      // Ensure 3 candidates exist in diff_review: codex, antigravity-pro (OAuth fails on spawn), pi (healthy backfill)
      env.store.saveSettings({
        ...env.store.getSettings(),
        failover: {
          ...env.store.getSettings().failover,
          parallelReviewers: 2,
          heterogeneousReview: true,
        },
        cascades: {
          ...env.store.getSettings().cascades,
          diff_review: [
            { id: "r_cx", providerId: "codex", model: "gpt-5.4", quotaPoolKey: "pool-cx", enabled: true },
            { id: "r_ag", providerId: "antigravity-pro", model: "gemini-4-hydrogen", quotaPoolKey: "pool-ag", enabled: true },
            { id: "r_pi", providerId: "pi", model: "deepseek-v4", quotaPoolKey: "pool-pi", enabled: true },
          ],
        },
      });
      env.setFailSpawnProviderId("antigravity-pro");
      const spawnsBeforeBf = env.calls.spawns.length;
      const afterBackfill = await env.runtime.advanceRun(backfillRun.id, true);
      env.setFailSpawnProviderId(null);
      assert.equal(afterBackfill.run.status, "waiting_agent");
      assert.equal(afterBackfill.reviewVotes.length, 2);
      assert.ok(afterBackfill.reviewVotes.every((v) => v.status === "running"));
      assert.deepEqual(
        afterBackfill.reviewVotes.map((v) => v.candidateId).sort(),
        ["r_cx", "r_pi"],
      );
      const reviewPrompts = env.calls.spawns
        .slice(spawnsBeforeBf)
        .map((s) => String(s.prompt ?? ""));
      assert.ok(
        reviewPrompts.some((p) => p.includes("## Automated Audit Signals (Verify Semantically)")),
        "Spawned review prompt must include Automated Audit Signals header",
      );
      assert.ok(
        reviewPrompts.some((p) => p.includes("[test-skip-added] `test/example.test.ts:7`")),
      );
    } finally {
      env.runtime.dispose();
      env.db.close();
    }
  });
});
