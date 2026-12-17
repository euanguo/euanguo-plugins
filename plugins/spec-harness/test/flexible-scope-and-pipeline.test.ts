import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  DEFAULT_ANTI_GOODHART_CONFIG,
  DEFAULT_GLOBAL_SETTINGS,
  type GateCommand,
  type RunRecord,
} from "../lib/schemas.ts";
import { SPEC_HARNESS_MIGRATIONS, createSpecHarnessStore } from "../server/db.ts";
import { buildDiffReviewPrompt } from "../server/prompts.ts";
import { createSpecHarnessRuntime } from "../server/runtime.ts";

function createPipelineTestEnv() {
  const db = new DatabaseSync(":memory:");
  for (const sql of SPEC_HARNESS_MIGRATIONS) db.exec(sql);
  const store = createSpecHarnessStore(db);

  const calls = {
    spawns: [] as Array<Record<string, unknown>>,
    sends: [] as Array<Record<string, unknown>>,
    hostCalls: [] as Array<{ readonly method: string; readonly input: Record<string, unknown> }>,
    fingerprintHash: "fp_worktree_v1",
    nextScanReport: null as null | {
      readonly passed: boolean;
      readonly scannedFiles: number;
      readonly violations: Array<{
        readonly ruleId: string;
        readonly severity: "error" | "warn";
        readonly file: string;
        readonly line: number | null;
        readonly message: string;
        readonly excerpt: string;
      }>;
      readonly ranAt: number;
    },
    failGateCommandId: null as string | null,
    mockThreads: {} as Record<
      string,
      {
        status: string;
        updatedAt: number;
        archivedAt?: null;
        runtime?: { displayStatus?: string };
      }
    >,
  };

  let spawnCounter = 0;
  const mockBb = {
    realtime: { publish() {} },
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
                dirtyCount: 0,
                statusHash: calls.fingerprintHash,
                diffHash: calls.fingerprintHash,
                combinedHash: calls.fingerprintHash,
              };
            }
            if (method === "readDiff") {
              return {
                baseSha: "abc1234",
                headSha: "def5678",
                stat: "packages/db/src/document-ops.ts | 12 ++++++++++++",
                statusShort: " M packages/db/src/document-ops.ts",
                changedFiles: ["packages/db/src/document-ops.ts"],
                deletedFiles: [],
                untrackedFiles: [],
                addedLines: 12,
                deletedLines: 0,
                baseRefInvalid: false,
                lineMetricsIncomplete: false,
                unifiedDiff: "+export function restoreTimestamps() {}",
                truncated: false,
              };
            }
            if (method === "createSliceWorktree") {
              const waveKey = String(input.waveKey ?? "w");
              return {
                ok: true,
                worktreePath: `/work/sh-wt/${String(input.runId)}/${waveKey}`,
                branchName: `sh/${String(input.runId)}/${waveKey}`,
                baseSha: "abc1234",
                error: null,
              };
            }
            if (method === "inspectSliceWorktree") {
              return {
                exists: true,
                branch: "sh/slice",
                headSha: "abc1234",
                dirtyCount: 0,
                statusShort: "",
                commitsAhead: 0,
                sideEffectHash: "se_unchanged",
                changedFiles: [],
                error: null,
              };
            }
            if (method === "prepareAndReverseMergeSlice") {
              return {
                ok: true,
                sliceHeadSha: "slice_sha_100",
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
                mergedSha: `merged_${String(input.waveKey)}_sha`,
                conflictFiles: [],
                error: null,
              };
            }
            if (method === "rollbackIntegrationMerge") {
              return { ok: true, restoredSha: "abc1234", error: null };
            }
            if (method === "cleanupSliceWorktree") {
              return { ok: true, removed: true, retainedReason: null };
            }
            if (method === "scanAntiGoodhart") {
              if (calls.nextScanReport) {
                return calls.nextScanReport;
              }
              return {
                passed: true,
                scannedFiles: 1,
                violations: [],
                ranAt: Date.now(),
              };
            }
            if (method === "runGates") {
              const cmds = (input.commands as GateCommand[] | undefined) ?? [];
              const results = cmds.map((c) => {
                const failed = calls.failGateCommandId === c.id;
                return {
                  id: c.id,
                  name: c.name,
                  command: c.command,
                  passed: !failed,
                  required: c.required,
                  exitCode: failed ? 1 : 0,
                  durationMs: 12,
                  timedOut: false,
                  outputTail: failed ? "Simulated verify failure" : "ok",
                };
              });
              return {
                kind: input.kind ?? "fast",
                passed: results.every((r) => !r.required || r.passed),
                treeTampered: false,
                beforeFingerprint: null,
                afterFingerprint: null,
                results,
                ranAt: Date.now(),
              };
            }
            return { ok: true };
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
              id: "worker-prov",
              displayName: "Worker Provider",
              available: true,
              capabilities: { permissionModes: ["full", "auto"] },
            },
            {
              id: "judge-prov",
              displayName: "Judge Provider",
              available: true,
              capabilities: { permissionModes: ["full", "auto"] },
            },
          ];
        },
        async models(args?: { providerId?: string }) {
          if (args?.providerId === "worker-prov") {
            return {
              models: [{ model: "deepseek-v4", displayName: "DeepSeek V4" }],
              modelLoadError: null,
            };
          }
          if (args?.providerId === "judge-prov") {
            return {
              models: [{ model: "gemini-4-hydrogen", displayName: "Gemini 4" }],
              modelLoadError: null,
            };
          }
          return { models: [], modelLoadError: null };
        },
      },
      threads: {
        async spawn(payload: Record<string, unknown>) {
          spawnCounter += 1;
          const id = `thr_sample_${spawnCounter}`;
          calls.spawns.push(payload);
          calls.mockThreads[id] = { status: "idle", updatedAt: Date.now(), archivedAt: null };
          return { id };
        },
        async send(payload: Record<string, unknown>) {
          calls.sends.push(payload);
          return { ok: true };
        },
        async get(params: { threadId: string }) {
          const t = calls.mockThreads[params.threadId];
          if (!t) throw new Error(`thread not found: ${params.threadId}`);
          return {
            id: params.threadId,
            status: t.status,
            updatedAt: t.updatedAt,
            archivedAt: t.archivedAt ?? null,
            ...(t.runtime ? { runtime: t.runtime } : {}),
          };
        },
        async stop() {
          return { ok: true };
        },
        async experimental_headState() {
          return { contextWindowUsage: { usedTokens: 1000 } };
        },
      },
      skills: {
        async list() {
          return { skills: [] };
        },
      },
    },
  } as unknown as BbPluginApi;

  store.saveSettings({
    ...DEFAULT_GLOBAL_SETTINGS,
    cascades: {
      ...DEFAULT_GLOBAL_SETTINGS.cascades,
      worker: [
        {
          id: "c_worker",
          providerId: "worker-prov",
          model: "deepseek-v4",
          enabled: true,
        },
      ],
      diff_review: [
        {
          id: "c_judge",
          providerId: "judge-prov",
          model: "gemini-4-hydrogen",
          enabled: true,
        },
      ],
    },
  });

  store.upsertProject({
    projectKey: "proj_acme",
    displayName: "acme-app",
    bbProjectId: "bb_proj_acme",
    identitySource: "explicit-directory",
    normalizedRemote: "github.com/example/acme-app",
    commonDir: "/work/acme-app/.git",
    workspacePath: "/work/acme-app",
    hostId: "host_local",
    defaultTrack: "standard",
    openspecRoot: "/work/specs/acme-app/openspec",
    fastGates: [
      {
        id: "gate_typecheck",
        name: "Typecheck",
        command: "npm run typecheck",
        timeoutSec: 90,
        required: true,
        enabled: true,
      },
    ],
    milestoneGates: [],
    antiGoodhartOverride: {
      ...DEFAULT_ANTI_GOODHART_CONFIG,
      scopeEnforcementMode: "flexible",
    },
    cascadeOverrides: {},
    stageSkillsOverrides: {},
    updatedAt: Date.now(),
  });

  const runtime = createSpecHarnessRuntime({ bb: mockBb, store });
  return { store, runtime, calls };
}

function seedWorktreeRun(
  store: ReturnType<typeof createSpecHarnessStore>,
  id: string,
): RunRecord {
  const now = Date.now();
  const run: RunRecord = {
    id,
    projectKey: "proj_acme",
    projectName: "acme-app",
    bbProjectId: "bb_proj_acme",
    environmentId: "env_primary",
    environmentPath: "/work/acme-app",
    hostId: "host_local",
    openspecRoot: "/work/specs/acme-app/openspec",
    specLocation: "external_managed",
    changeId: "flexible-scope-demo",
    title: "Flexible Scope Demo",
    track: "standard",
    stage: "waves",
    status: "running",
    baseSha: "abc1234",
    currentWaveIndex: 0,
    activeThreadId: null,
    originThreadId: null,
    lastParentNoticeKey: null,
    activeModelStage: null,
    activeCandidateId: null,
    activeProviderId: null,
    activeModel: null,
    lastWorkerProviderId: null,
    lastWorkerModel: null,
    reviewPreFingerprint: null,
    reviewRound: 0,
    premiseStrikes: 0,
    lastPremiseHash: null,
    tokensUsed: 0,
    attemptedCandidateIds: [],
    compactedThreadIds: [],
    autoApprovePlan: true,
    planStatus: "approved",
    planSummary: "demo",
    maxWaveConcurrency: 2,
    effectiveConcurrency: 2,
    preflight: null,
    holdoutGate: null,
    milestoneGate: null,
    commitSha: null,
    blockedReason: null,
    optionsOverride: { parallelIsolation: "worktree" },
    startedAt: now,
    updatedAt: now,
    completedAt: null,
  };
  store.insertRun(run);
  return run;
}

describe("3-Tier Flexible Scope, Per-Slice Scope Judge, Host VerifyCommands & Thread-Aware Liveness", () => {
  it("dispatches read-only Per-Slice Scope Judge on justified out-of-scope edits, rejects -> warm-fixes -> approves -> runs deduplicated verifyCommands before fastGates, and surfaces justifications to Review Panel", async () => {
    const env = createPipelineTestEnv();
    const run = seedWorktreeRun(env.store, "run_flex_judge");
    env.store.updateRun({
      ...run,
      optionsOverride: {
        parallelIsolation: "worktree",
        efficiency: { outOfScopeReviewMode: "per_slice_judge" },
      },
    });
    const now = Date.now();

    env.store.replaceRunWaves(run.id, [
      {
        id: "w_flex_1a",
        runId: run.id,
        seq: 1,
        waveKey: "w1a",
        title: "Importer timestamps",
        dependsOn: [],
        executionMode: "parallel_slices",
        isolationHint: "worktree",
        isolationMode: null,
        maxConcurrency: 2,
        taskItems: ["Restore original timestamps on import"],
        allowedScope: ["apps/server/src/services/import/**"],
        exemplars: [],
        negativeCases: [],
        verifyCommands: [
          "npm test -- import.test.ts",
          "npm   run   typecheck", // duplicate of fastGate -> must be deduplicated!
        ],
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
        createdAt: now,
        updatedAt: now,
      },
      {
        id: "w_flex_1b",
        runId: run.id,
        seq: 2,
        waveKey: "w1b",
        title: "Unrelated sibling",
        dependsOn: [],
        executionMode: "parallel_slices",
        isolationHint: "worktree",
        isolationMode: null,
        maxConcurrency: 2,
        taskItems: ["Independent work"],
        allowedScope: ["apps/web/**"],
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
        createdAt: now,
        updatedAt: now,
      },
    ]);

    const dispatched = await env.runtime.advanceRun(run.id, true);
    const sliceA = dispatched.waves.find((w) => w.waveKey === "w1a");
    const sliceB = dispatched.waves.find((w) => w.waveKey === "w1b");
    assert.ok(sliceA?.threadId && sliceA.worktreePath);
    assert.ok(sliceB?.threadId);

    // 1. Worker submits with justified out-of-scope edit to packages/db/src/document-ops.ts
    env.calls.nextScanReport = {
      passed: true,
      scannedFiles: 2,
      violations: [
        {
          ruleId: "out-of-scope-justified",
          severity: "warn",
          file: "packages/db/src/document-ops.ts",
          line: null,
          message:
            "Declared out-of-scope architectural edit (db_repository): Expose timestamp restore seam in DB repository",
          excerpt: "Expose timestamp restore seam in DB repository",
        },
      ],
      ranAt: Date.now(),
    };

    const mergesBeforeSubmit = env.calls.hostCalls.filter(
      (c) => c.method === "mergeSliceIntoIntegration",
    ).length;

    const afterSubmit = await env.runtime.submitWave({
      runId: run.id,
      callerThreadId: sliceA.threadId,
      summary: "Added DB seam instead of raw SQL",
      outOfScopeJustifications: [
        {
          file: "packages/db/src/document-ops.ts",
          reason: "Expose timestamp restore seam in DB repository instead of raw SQL in service",
          category: "db_repository",
        },
      ],
    });

    // Integration MUST NOT be merged yet while Scope Judge runs; sibling B remains untouched!
    const mergesAfterJudgeDispatch = env.calls.hostCalls.filter(
      (c) => c.method === "mergeSliceIntoIntegration",
    ).length;
    assert.equal(mergesAfterJudgeDispatch, mergesBeforeSubmit);

    const pendingA = afterSubmit.waves.find((w) => w.waveKey === "w1a");
    const untouchedB = afterSubmit.waves.find((w) => w.waveKey === "w1b");
    assert.equal(pendingA?.mergeStatus, "pending_scope_review");
    assert.equal(pendingA?.scopeJudgeStatus, "running");
    assert.ok(pendingA?.scopeJudgeThreadId);
    assert.equal(untouchedB?.status, "running");

    // 2. Scope Judge rejects -> wakes warm worker in worktree without ever touching integration!
    const sendsBeforeReject = env.calls.sends.length;
    const afterReject = await env.runtime.submitReview({
      runId: run.id,
      callerThreadId: pendingA.scopeJudgeThreadId,
      verdict: {
        verdict: "fail",
        summary: "Missing ISO timestamp validation in restoreTimestamps",
        findings: [
          {
            severity: "P1",
            dimension: "code",
            file: "packages/db/src/document-ops.ts",
            line: 12,
            title: "Missing timestamp format guard",
            detail: "Accepts unvalidated timestamp string",
            fix: "Validate ISO string before updating",
          },
        ],
        closures: [],
      },
    });
    assert.equal(env.calls.sends.length, sendsBeforeReject + 1);
    const warmText = String(
      ((env.calls.sends[sendsBeforeReject]?.input as Array<{ text?: string }>) ?? [])[0]?.text ??
        "",
    );
    assert.match(warmText, /Per-Slice Out-of-Scope Architectural Judge Feedback/);
    assert.match(warmText, /Missing timestamp format guard/);
    assert.equal(afterReject.waves.find((w) => w.waveKey === "w1a")?.scopeJudgeStatus, "rejected");

    // 3. Worker fixes & resubmits -> new Scope Judge approves -> merges + runs verifyCommands BEFORE fastGates!
    const afterResubmit = await env.runtime.submitWave({
      runId: run.id,
      callerThreadId: sliceA.threadId,
      summary: "Added ISO guard to DB seam",
      outOfScopeJustifications: [
        {
          file: "packages/db/src/document-ops.ts",
          reason: "Expose validated timestamp restore seam in DB repository",
          category: "db_repository",
        },
      ],
    });
    const judgeThread2 = afterResubmit.waves.find((w) => w.waveKey === "w1a")?.scopeJudgeThreadId;
    assert.ok(judgeThread2);

    const hostIdxBeforeApprove = env.calls.hostCalls.length;
    const afterApprove = await env.runtime.submitReview({
      runId: run.id,
      callerThreadId: judgeThread2,
      verdict: {
        verdict: "pass",
        summary: "Clean DB repository seam with ISO validation.",
        findings: [],
        closures: [],
      },
    });

    const approvedA = afterApprove.waves.find((w) => w.waveKey === "w1a");
    assert.equal(approvedA?.status, "passed");
    assert.equal(approvedA?.mergeStatus, "merged");
    assert.equal(approvedA?.scopeJudgeStatus, "approved");

    // Verify Host executed deduplicated wave.verifyCommands (verifyCleanTree: false) BEFORE fastGates (verifyCleanTree: true)
    const gateCalls = env.calls.hostCalls
      .slice(hostIdxBeforeApprove)
      .filter((c) => c.method === "runGates");
    assert.equal(gateCalls.length, 2);
    const verifyCallCmds = (gateCalls[0]?.input.commands as GateCommand[]) ?? [];
    assert.equal(verifyCallCmds.length, 1);
    assert.equal(verifyCallCmds[0]?.command, "npm test -- import.test.ts");
    assert.equal(gateCalls[0]?.input.verifyCleanTree, false);
    const fastCallCmds = (gateCalls[1]?.input.commands as GateCommand[]) ?? [];
    assert.equal(fastCallCmds.length, 1);
    assert.equal(fastCallCmds[0]?.command, "npm run typecheck");
    assert.equal(gateCalls[1]?.input.verifyCleanTree, true);

    // Final Review Panel prompt surfaces declared out-of-scope edits prominently!
    const reviewPrompt = buildDiffReviewPrompt({
      run: afterApprove.run,
      findings: [],
      diffStat: "packages/db/src/document-ops.ts | 12 +++",
      unifiedDiff: "+export function restoreTimestamps() {}",
      diffTruncated: false,
      waves: afterApprove.waves,
    });
    assert.match(reviewPrompt, /### Declared Out-of-Scope Architectural Edits/);
    assert.match(reviewPrompt, /packages\/db\/src\/document-ops\.ts/);
  });

  it("fails closed when Per-Slice Scope Judge mutates worktree even if it votes pass, and short-circuits on failed wave verifyCommand", async () => {
    const env = createPipelineTestEnv();
    const run = seedWorktreeRun(env.store, "run_flex_tamper");
    env.store.updateRun({
      ...run,
      optionsOverride: {
        parallelIsolation: "worktree",
        efficiency: { outOfScopeReviewMode: "per_slice_judge" },
      },
    });
    const now = Date.now();
    env.store.replaceRunWaves(run.id, [
      {
        id: "w_tamp_1",
        runId: run.id,
        seq: 1,
        waveKey: "w1a",
        title: "Slice with verifyCommand",
        dependsOn: [],
        executionMode: "parallel_slices",
        isolationHint: "worktree",
        isolationMode: null,
        maxConcurrency: 2,
        taskItems: ["Implement feature"],
        allowedScope: ["apps/server/**"],
        exemplars: [],
        negativeCases: [],
        verifyCommands: ["npm test -- feature.test.ts"],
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
        createdAt: now,
        updatedAt: now,
      },
      {
        id: "w_tamp_2",
        runId: run.id,
        seq: 2,
        waveKey: "w1b",
        title: "Parallel sibling slice",
        dependsOn: [],
        executionMode: "parallel_slices",
        isolationHint: "worktree",
        isolationMode: null,
        maxConcurrency: 2,
        taskItems: ["Independent work"],
        allowedScope: ["apps/web/**"],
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
        createdAt: now,
        updatedAt: now,
      },
    ]);

    const dispatched = await env.runtime.advanceRun(run.id, true);
    const slice = dispatched.waves.find((w) => w.waveKey === "w1a");
    assert.ok(slice?.threadId && slice.worktreePath);

    env.calls.nextScanReport = {
      passed: true,
      scannedFiles: 1,
      violations: [
        {
          ruleId: "out-of-scope-justified",
          severity: "warn",
          file: "packages/core/src/errors.ts",
          line: null,
          message: "Declared out-of-scope edit",
          excerpt: "Add error code",
        },
      ],
      ranAt: Date.now(),
    };

    const afterSub = await env.runtime.submitWave({
      runId: run.id,
      callerThreadId: slice.threadId,
      summary: "Added core error code",
      outOfScopeJustifications: [
        {
          file: "packages/core/src/errors.ts",
          reason: "Register official error code in shared core package",
          category: "shared_contract",
        },
      ],
    });
    const judgeId = afterSub.waves[0]?.scopeJudgeThreadId;
    assert.ok(judgeId);

    // Simulate Judge mutating the read-only worktree before voting pass -> MUST FAIL CLOSED!
    env.calls.fingerprintHash = "fp_worktree_MUTATED";
    const afterTamperedJudge = await env.runtime.submitReview({
      runId: run.id,
      callerThreadId: judgeId,
      verdict: { verdict: "pass", summary: "Looks fine", findings: [], closures: [] },
    });
    assert.equal(afterTamperedJudge.waves[0]?.scopeJudgeStatus, "rejected");
    assert.notEqual(afterTamperedJudge.waves[0]?.mergeStatus, "merged");

    // Now test failing wave.verifyCommand short-circuits BEFORE fastGates and rolls back integration
    env.calls.nextScanReport = { passed: true, scannedFiles: 1, violations: [], ranAt: Date.now() };
    env.calls.failGateCommandId = "wave_verify_1";
    const callsBeforeFail = env.calls.hostCalls.length;
    await env.runtime.submitWave({
      runId: run.id,
      callerThreadId: slice.threadId,
      summary: "In-scope retry with failing verifyCommand",
    });
    const postCalls = env.calls.hostCalls.slice(callsBeforeFail);
    assert.equal(postCalls.filter((c) => c.method === "runGates").length, 1);
    assert.ok(postCalls.some((c) => c.method === "rollbackIntegrationMerge"));
  });

  it("avoids false wave.stalled while worker thread is active or awaiting Scope Judge, and still flags genuinely frozen waves", async () => {
    const env = createPipelineTestEnv();
    const run = seedWorktreeRun(env.store, "run_liveness_aware");
    const staleAnchor = Date.now() - 900_000; // 15m > 600s timeout
    env.store.updateRun({
      ...run,
      status: "waiting_agent",
      activeThreadId: "thr_active_reader",
    });
    env.store.replaceRunWaves(run.id, [
      {
        id: "w_live_active",
        runId: run.id,
        seq: 1,
        waveKey: "w1a",
        title: "Active deep reader",
        dependsOn: [],
        executionMode: "parallel_slices",
        isolationMode: "worktree",
        maxConcurrency: 2,
        taskItems: [],
        allowedScope: ["src/a/**"],
        exemplars: [],
        negativeCases: [],
        verifyCommands: [],
        status: "running",
        threadId: "thr_active_reader",
        checkpointId: null,
        worktreePath: "/work/sh-wt/run_liveness_aware/w1a",
        branchName: "sh/run_liveness_aware/w1a",
        baseSha: "abc1234",
        mergedSha: null,
        mergeStatus: "none",
        activeCandidateId: null,
        activeProviderId: null,
        activeModel: null,
        attemptedCandidateIds: [],
        lastActivityAt: staleAnchor,
        lastSideEffectHash: "se_unchanged",
        stalledAt: null,
        fastGate: null,
        diffGuard: null,
        summary: null,
        createdAt: staleAnchor,
        updatedAt: staleAnchor,
      },
      {
        id: "w_live_judging",
        runId: run.id,
        seq: 2,
        waveKey: "w1b",
        title: "Waiting on Scope Judge",
        dependsOn: [],
        executionMode: "parallel_slices",
        isolationMode: "worktree",
        maxConcurrency: 2,
        taskItems: [],
        allowedScope: ["src/b/**"],
        exemplars: [],
        negativeCases: [],
        verifyCommands: [],
        status: "running",
        threadId: "thr_idle_judged",
        checkpointId: null,
        worktreePath: "/work/sh-wt/run_liveness_aware/w1b",
        branchName: "sh/run_liveness_aware/w1b",
        baseSha: "abc1234",
        mergedSha: null,
        mergeStatus: "pending_scope_review",
        scopeJudgeStatus: "running",
        scopeJudgeThreadId: "thr_judge_live",
        activeCandidateId: null,
        activeProviderId: null,
        activeModel: null,
        attemptedCandidateIds: [],
        lastActivityAt: staleAnchor,
        lastSideEffectHash: "se_unchanged",
        stalledAt: null,
        fastGate: null,
        diffGuard: null,
        summary: null,
        createdAt: staleAnchor,
        updatedAt: staleAnchor,
      },
      {
        id: "w_live_frozen",
        runId: run.id,
        seq: 3,
        waveKey: "w1c",
        title: "Truly frozen worker",
        dependsOn: [],
        executionMode: "parallel_slices",
        isolationMode: "worktree",
        maxConcurrency: 2,
        taskItems: [],
        allowedScope: ["src/c/**"],
        exemplars: [],
        negativeCases: [],
        verifyCommands: [],
        status: "running",
        threadId: "thr_frozen",
        checkpointId: null,
        worktreePath: "/work/sh-wt/run_liveness_aware/w1c",
        branchName: "sh/run_liveness_aware/w1c",
        baseSha: "abc1234",
        mergedSha: null,
        mergeStatus: "none",
        activeCandidateId: null,
        activeProviderId: null,
        activeModel: null,
        attemptedCandidateIds: [],
        lastActivityAt: staleAnchor,
        lastSideEffectHash: "se_unchanged",
        stalledAt: null,
        fastGate: null,
        diffGuard: null,
        summary: null,
        createdAt: staleAnchor,
        updatedAt: staleAnchor,
      },
    ]);

    env.calls.mockThreads.thr_active_reader = { status: "active", updatedAt: Date.now() - 5_000 };
    env.calls.mockThreads.thr_idle_judged = { status: "idle", updatedAt: staleAnchor };
    env.calls.mockThreads.thr_frozen = { status: "idle", updatedAt: staleAnchor };

    const probe = await env.runtime.probeWaveLiveness(run.id);
    assert.deepEqual(probe.stalledWaveIds, ["w_live_frozen"]);
    assert.equal(probe.detail.waves.find((w) => w.id === "w_live_active")?.stalledAt, null);
    assert.equal(probe.detail.waves.find((w) => w.id === "w_live_judging")?.stalledAt, null);
    assert.ok(probe.detail.waves.find((w) => w.id === "w_live_frozen")?.stalledAt);

    // Also covers runtime.displayStatus === "active" exemption (< 2 * timeoutMs) and > 2 * timeoutMs reminder
    env.calls.mockThreads.thr_active_reader = {
      status: "idle",
      runtime: { displayStatus: "active" },
      updatedAt: Date.now() - 5_000,
    };
    const probeDisplayActive = await env.runtime.probeWaveLiveness(run.id);
    assert.equal(
      probeDisplayActive.detail.waves.find((w) => w.id === "w_live_active")?.stalledAt,
      null,
    );

    // Exceeding 2 * timeoutMs (1200s) with zero file changes emits lightweight stalled reminder even if thread active
    const overDoubleAnchor = Date.now() - 1_300_000;
    const activeWaveRow = env.store.listWaves(run.id).find((w) => w.id === "w_live_active");
    assert.ok(activeWaveRow);
    env.store.upsertWave({
      ...activeWaveRow,
      lastActivityAt: overDoubleAnchor,
      stalledAt: null,
    });
    const probeOverDouble = await env.runtime.probeWaveLiveness(run.id);
    assert.ok(probeOverDouble.stalledWaveIds.includes("w_live_active"));
    assert.ok(probeOverDouble.detail.waves.find((w) => w.id === "w_live_active")?.stalledAt);
  });

  it("prevents duplicate Scope Judge spawns when worker thread goes idle or re-submits while Judge is running", async () => {
    const env = createPipelineTestEnv();
    const run = seedWorktreeRun(env.store, "run_scope_judge_idempotent");
    env.store.updateRun({
      ...run,
      status: "waiting_agent",
      activeThreadId: "thr_slice_worker_a",
      optionsOverride: {
        parallelIsolation: "worktree",
        efficiency: { outOfScopeReviewMode: "per_slice_judge" },
      },
    });
    env.store.replaceRunWaves(run.id, [
      {
        id: "w_sj_a",
        runId: run.id,
        seq: 1,
        waveKey: "w1a",
        title: "Slice A",
        dependsOn: [],
        executionMode: "parallel_slices",
        isolationMode: "worktree",
        maxConcurrency: 2,
        taskItems: ["Implement slice A"],
        allowedScope: ["packages/service/src/**"],
        exemplars: [],
        negativeCases: [],
        verifyCommands: [],
        status: "running",
        threadId: "thr_slice_worker_a",
        checkpointId: null,
        worktreePath: "/work/sh-wt/run_scope_judge_idempotent/w1a",
        branchName: "sh/run_scope_judge_idempotent/w1a",
        baseSha: "abc1234",
        mergedSha: null,
        mergeStatus: "none",
        activeCandidateId: null,
        activeProviderId: null,
        activeModel: null,
        attemptedCandidateIds: [],
        lastActivityAt: Date.now(),
        lastSideEffectHash: null,
        stalledAt: null,
        fastGate: null,
        diffGuard: null,
        summary: null,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
    ]);
    env.calls.mockThreads.thr_slice_worker_a = {
      status: "active",
      updatedAt: Date.now(),
      archivedAt: null,
    };

    env.calls.nextScanReport = {
      passed: true,
      scannedFiles: 2,
      violations: [
        {
          ruleId: "out-of-scope-justified",
          severity: "warn",
          file: "packages/db/src/document-ops.ts",
          line: 10,
          message: "Declared cross-layer edit",
          excerpt: "packages/db/src/document-ops.ts",
        },
      ],
      ranAt: Date.now(),
    };

    const spawnsBefore = env.calls.spawns.length;
    const afterFirstSubmit = await env.runtime.submitWave({
      runId: run.id,
      callerThreadId: "thr_slice_worker_a",
      summary: "Submitted slice A with justified cross-layer edit",
      outOfScopeJustifications: [
        {
          file: "packages/db/src/document-ops.ts",
          reason: "Expose shared helper in DB repository instead of duplicating logic",
          category: "db_repository",
        },
      ],
    });
    const firstJudgeId = afterFirstSubmit.waves[0]?.scopeJudgeThreadId;
    assert.equal(afterFirstSubmit.waves[0]?.scopeJudgeStatus, "running");
    assert.ok(firstJudgeId);
    assert.equal(
      env.calls.spawns.slice(spawnsBefore).filter(
        (s) => (s.pluginMetadata as Record<string, unknown> | undefined)?.role === "scope_judge",
      ).length,
      1,
    );

    // Worker finishes turn 10s later and fires handleThreadIdle -> MUST NOT spawn a second Scope Judge!
    await env.runtime.handleThreadIdle({
      threadId: "thr_slice_worker_a",
      lastAssistantText: "Submitted slice A and waiting for review.",
      threadUpdatedAt: Date.now(),
    });
    // Direct duplicate submitWave from worker while Judge is still running -> idempotent no-op!
    const afterDupSubmit = await env.runtime.submitWave({
      runId: run.id,
      callerThreadId: "thr_slice_worker_a",
      summary: "Duplicate submit while judge pending",
    });

    assert.equal(
      env.calls.spawns.slice(spawnsBefore).filter(
        (s) => (s.pluginMetadata as Record<string, unknown> | undefined)?.role === "scope_judge",
      ).length,
      1,
    );
    assert.equal(afterDupSubmit.waves[0]?.scopeJudgeStatus, "running");
    assert.equal(afterDupSubmit.waves[0]?.scopeJudgeThreadId, firstJudgeId);
  });
});
