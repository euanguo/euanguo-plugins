import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  DEFAULT_GLOBAL_SETTINGS,
  type GateCommandResult,
  type ProjectConfig,
  type RunRecord,
  type WaveRecord,
  projectConfigSchema,
  runRecordSchema,
  waveRecordSchema,
} from "../lib/schemas.ts";
import {
  SPEC_HARNESS_MIGRATIONS,
  createSpecHarnessStore,
} from "../server/db.ts";
import { executeOperatorAction } from "../server/operator-actions.ts";
import {
  buildDiffReviewPrompt,
  buildIncrementalReverifyPrompt,
} from "../server/prompts.ts";
import { BLIND_REVIEW_WITHHELD_MESSAGE } from "../server/review-panel.ts";
import { createSpecHarnessRuntime } from "../server/runtime.ts";
import { BUILT_IN_STAGE_PLAYBOOKS } from "../server/stage-playbooks.ts";

interface MockEnvState {
  currentBranch: string;
  headSha: string;
  dirtyCount: number;
  dirtyFiles?: string[];
  fingerprintHash: string;
  localCommitOk: boolean;
  onArchiveOpenSpec?: () => void;
  runGatesFromCommands?: boolean;
  scanAntiGoodhartPassed: boolean;
  mockThreadStatus: "idle" | "active" | "error";
  nextRunGatesQueue: Array<{
    results: GateCommandResult[];
    passed: boolean;
    executedCount?: number;
    unconfigured?: boolean;
  }>;
  sideEffectHashByWorktree: Record<string, string>;
  prepareConflictFiles: string[] | null;
  mockThreads: Record<
    string,
    {
      status?: string;
      updatedAt?: number;
      outputText?: string;
      projectId?: string;
      parentThreadId?: string | null;
      deletedAt?: number | null;
      archivedAt?: number | null;
      pluginMetadata?: Record<string, unknown> | null;
      failSendRemaining?: number;
    }
  >;
}

function createGuardMockEnv(projectOverrides?: Partial<ProjectConfig>) {
  const db = new DatabaseSync(":memory:");
  for (const sql of SPEC_HARNESS_MIGRATIONS) db.exec(sql);
  const store = createSpecHarnessStore(db);

  const now = Date.now();
  const baseProject = projectConfigSchema.parse({
    projectKey: "gitdir_sample0001",
    bbProjectId: "proj_sample0001",
    displayName: "acme-app",
    identitySource: "git-common-dir",
    normalizedRemote: "github.com/example/acme-app",
    commonDir: "/repos/acme-app/.git",
    workspacePath: "/repos/acme-app",
    hostId: "host_local",
    openspecRoot: "/repos/acme-app/openspec",
    specLocation: "in_repo",
    defaultTrack: "standard",
    defaultEntryMode: "auto",
    modelCascadeOverride: null,
    fastGates: [],
    milestoneGates: [],
    createdAt: now,
    updatedAt: now,
    ...projectOverrides,
  });
  store.upsertProject(baseProject);

  const state: MockEnvState = {
    currentBranch: "main",
    headSha: "abc1234",
    dirtyCount: 0,
    fingerprintHash: "fp_initial_01",
    localCommitOk: true,
    scanAntiGoodhartPassed: true,
    mockThreadStatus: "idle",
    nextRunGatesQueue: [],
    sideEffectHashByWorktree: {},
    prepareConflictFiles: null,
    mockThreads: {},
  };

  const calls = {
    spawns: [] as Array<Record<string, unknown>>,
    sends: [] as Array<Record<string, unknown>>,
    hostCalls: [] as Array<{ method: string; input: Record<string, unknown> }>,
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
            if (method === "inspectWorkspace") {
              const expectedBranch =
                typeof input.expectedBranch === "string" ? input.expectedBranch : null;
              return {
                isGit: true,
                commonDir: "/repos/acme-app/.git",
                repositoryRoot: "/repos/acme-app",
                remoteUrl: "https://github.com/example/acme-app.git",
                branch: state.currentBranch,
                branchMatches: expectedBranch ? state.currentBranch === expectedBranch : true,
                headSha: state.headSha,
                ...(state.dirtyFiles !== undefined ? { dirtyFiles: state.dirtyFiles } : {}),
                openspecDetected: true,
                openspecCliAvailable: true,
                openspecRoot: "/repos/acme-app/openspec",
                specLocation: "in_repo",
              };
            }
            if (method === "listOpenSpecChanges") {
              return {
                openspecRoot: "/repos/acme-app/openspec",
                specLocation: "in_repo",
                changes: [
                  {
                    id: "order-guard-refactor",
                    title: "Order Guard Refactor",
                    taskItems: ["Implement guard"],
                  },
                ],
              };
            }
            if (method === "captureTreeFingerprint") {
              return {
                isGit: true,
                branch: state.currentBranch,
                headSha: state.headSha,
                dirtyCount: state.dirtyFiles ? state.dirtyFiles.length : state.dirtyCount,
                ...(state.dirtyFiles !== undefined ? { dirtyFiles: state.dirtyFiles } : {}),
                statusHash: state.fingerprintHash,
                diffHash: state.fingerprintHash,
                combinedHash: state.fingerprintHash,
              };
            }
            if (method === "captureScopedFileHashes") {
              const scopeFilter = Array.isArray(input.scopeFilter)
                ? input.scopeFilter.map(String)
                : [];
              return {
                combinedHash: `scoped:${scopeFilter.join(",")}`,
                fileHashes:
                  scopeFilter.length > 0 ? { [`${scopeFilter[0]}/file.ts`]: "h1" } : {},
              };
            }
            if (method === "readDiff") {
              return {
                baseSha: typeof input.baseSha === "string" ? input.baseSha : state.headSha,
                headSha: state.headSha,
                stat: "src/core.ts | 10 ++++++++++",
                statusShort: " M src/core.ts",
                changedFiles: ["src/core.ts"],
                deletedFiles: [],
                untrackedFiles: [],
                addedLines: 10,
                deletedLines: 0,
                baseRefInvalid: false,
                lineMetricsIncomplete: false,
                unifiedDiff: "+export const ok = true;",
                truncated: false,
              };
            }
            if (method === "runGates") {
              const queued = state.nextRunGatesQueue.shift();
              if (queued) {
                return {
                  results: queued.results,
                  passed: queued.passed,
                  executedCount: queued.executedCount ?? queued.results.length,
                  unconfigured: queued.unconfigured ?? false,
                  executedAt: Date.now(),
                };
              }
              if (state.runGatesFromCommands) {
                const cmds = Array.isArray(input.commands)
                  ? (input.commands as Array<{ id: string; name: string; command: string; required?: boolean }>)
                  : [];
                const results = cmds.map((c) => ({
                  id: c.id,
                  name: c.name,
                  command: c.command,
                  required: c.required !== false,
                  passed: true,
                  exitCode: 0,
                  durationMs: 8,
                  timedOut: false,
                  outputTail: "ok",
                }));
                return {
                  kind: input.kind ?? "fast",
                  results,
                  passed: true,
                  executedCount: results.length,
                  unconfigured: results.length === 0,
                  ranAt: Date.now(),
                };
              }
              return {
                results: [
                  {
                    id: "gate_default",
                    name: "unit",
                    command: "npm test",
                    required: true,
                    passed: true,
                    exitCode: 0,
                    durationMs: 12,
                    timedOut: false,
                    outputTail: "ok",
                  },
                ],
                passed: true,
                executedCount: 1,
                unconfigured: false,
                executedAt: Date.now(),
              };
            }
            if (method === "listHoldouts") {
              return { slots: [] };
            }
            if (method === "runHoldouts") {
              return {
                results: [],
                passed: true,
                executedCount: 0,
                unconfigured: true,
                executedAt: Date.now(),
              };
            }
            if (method === "scanAntiGoodhart") {
              return {
                passed: state.scanAntiGoodhartPassed,
                changedFiles: ["src/core.ts"],
                violations: state.scanAntiGoodhartPassed
                  ? []
                  : [
                      {
                        ruleId: "test-skip-added",
                        severity: "error",
                        file: "src/core.ts",
                        message: "Skipped test assertion",
                      },
                    ],
                summary: state.scanAntiGoodhartPassed ? "OK" : "Scope violation detected",
              };
            }
            if (method === "verifyScopedFiles") {
              return { passed: true, failedCommands: [], output: "verified" };
            }
            if (method === "createSliceWorktree") {
              const runId = String(input.runId ?? "run");
              const waveKey = String(input.waveKey ?? "w");
              return {
                ok: true,
                worktreePath: `/work/spec-harness-worktrees/${runId}/${waveKey}`,
                branchName: `sh/${runId}/${waveKey}`,
                baseSha: state.headSha,
                error: null,
              };
            }
            if (method === "inspectSliceWorktree") {
              const wp = String(input.worktreePath ?? "");
              return {
                exists: true,
                branch: "sh/slice",
                headSha: state.headSha,
                dirtyCount: 0,
                statusShort: "",
                commitsAhead: 1,
                sideEffectHash: state.sideEffectHashByWorktree[wp] ?? `se_${wp}`,
                changedFiles: ["src/core.ts"],
                error: null,
              };
            }
            if (method === "prepareAndReverseMergeSlice") {
              if (state.prepareConflictFiles && state.prepareConflictFiles.length > 0) {
                return {
                  ok: false,
                  sliceHeadSha: null,
                  integrationHeadSha: state.headSha,
                  reverseMerged: false,
                  hasConflicts: true,
                  conflictFiles: [...state.prepareConflictFiles],
                  error: "Simulated reverse-merge conflict",
                };
              }
              return {
                ok: true,
                sliceHeadSha: "slice_sha_1",
                integrationHeadSha: state.headSha,
                reverseMerged: true,
                hasConflicts: false,
                conflictFiles: [],
                error: null,
              };
            }
            if (method === "mergeSliceIntoIntegration") {
              return {
                ok: true,
                beforeSha: state.headSha,
                mergedSha: `merged_${String(input.waveKey ?? "w")}_sha`,
                conflictFiles: [],
                error: null,
              };
            }
            if (method === "cleanupSliceWorktree") {
              return { ok: true, removed: true, retainedReason: null };
            }
            if (method === "checkCommitReady") {
              const expectedBranch =
                typeof input.expectedBranch === "string" ? input.expectedBranch : null;
              if (expectedBranch && expectedBranch !== state.currentBranch) {
                return {
                  ok: false,
                  headSha: state.headSha,
                  branch: state.currentBranch,
                  error: `Branch mismatch: expected "${expectedBranch}", got "${state.currentBranch}"`,
                };
              }
              return { ok: true, headSha: state.headSha, branch: state.currentBranch, error: null };
            }
            if (method === "validateOpenSpec") {
              return { passed: true, output: "valid" };
            }
            if (method === "archiveOpenSpec") {
              state.onArchiveOpenSpec?.();
              return {
                passed: true,
                output: "archived",
                archivePath: "openspec/changes/archive/order-guard-refactor",
              };
            }
            if (method === "localCommit") {
              const expectedBranch =
                typeof input.expectedBranch === "string" ? input.expectedBranch : null;
              if (expectedBranch && expectedBranch !== state.currentBranch) {
                return {
                  committed: false,
                  sha: null,
                  message: `Branch mismatch: expected "${expectedBranch}", got "${state.currentBranch}"`,
                  error: `Branch mismatch: expected "${expectedBranch}"`,
                };
              }
              return {
                ok: state.localCommitOk,
                commitSha: state.localCommitOk ? "commit_final_sha" : null,
                nothingToCommit: false,
                error: state.localCommitOk ? null : "commit failed",
              };
            }
            return { ok: true };
          },
        };
      },
    },
    sdk: {
      projects: {
        async get() {
          return {
            id: "proj_sample0001",
            name: "acme-app",
            gitRemoteUrl: "https://github.com/example/acme-app.git",
            sources: [
              { id: "src_1", path: "/repos/acme-app", hostId: "host_local", isDefault: true },
            ],
          };
        },
      },
      environments: {
        async list() {
          return [{ id: "env_primary", path: "/repos/acme-app", hostId: "host_local" }];
        },
      },
      hosts: {
        async list() {
          return [{ id: "host_local", lifecycle: { phase: "active" } }];
        },
      },
      skills: {
        async list() {
          return { skills: [] };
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
              capabilities: { permissionModes: ["full"] },
            },
          ];
        },
        async models(args?: { providerId?: string }) {
          if (args?.providerId === "pi") {
            return { models: [{ model: "deepseek-v4" }], modelLoadError: null };
          }
          if (args?.providerId === "codex") {
            return { models: [{ model: "gpt-5.4" }], modelLoadError: null };
          }
          return { models: [], modelLoadError: null };
        },
      },
      threads: {
        async get(args: { threadId: string }) {
          const custom = state.mockThreads[args.threadId];
          return {
            id: args.threadId,
            status: custom?.status ?? state.mockThreadStatus,
            updatedAt: custom?.updatedAt ?? 1_700_000_000_000,
            projectId: custom?.projectId ?? "proj_sample0001",
            originKind: null,
            deletedAt: custom?.deletedAt ?? null,
            archivedAt: custom?.archivedAt ?? null,
            parentThreadId: custom?.parentThreadId ?? null,
            sourceThreadId: null,
          };
        },
        async getPluginMetadata(args: { threadId: string }) {
          return state.mockThreads[args.threadId]?.pluginMetadata ?? null;
        },
        async experimental_listAncestors(args?: { threadIds?: string[] }) {
          const ids = Array.isArray(args?.threadIds) ? args.threadIds : [];
          return {
            threads: ids.map((tid) => {
              const parentId = state.mockThreads[tid]?.parentThreadId;
              return {
                threadId: tid,
                ancestorIds: parentId ? [parentId] : [],
              };
            }),
          };
        },
        async send(args: Record<string, unknown>) {
          const tid = typeof args.threadId === "string" ? args.threadId : "";
          const custom = state.mockThreads[tid];
          if (custom && (custom.failSendRemaining ?? 0) > 0) {
            custom.failSendRemaining = (custom.failSendRemaining ?? 1) - 1;
            throw new Error("Transient thread send failure");
          }
          calls.sends.push(args);
          return { id: tid };
        },
        async spawn(args: Record<string, unknown>) {
          spawnCounter += 1;
          calls.spawns.push(args);
          const id = `thr_guard_spawn_${spawnCounter}`;
          state.mockThreads[id] = {
            ...state.mockThreads[id],
            parentThreadId:
              typeof args.parentThreadId === "string" ? args.parentThreadId : null,
            pluginMetadata:
              args.pluginMetadata && typeof args.pluginMetadata === "object"
                ? (args.pluginMetadata as Record<string, unknown>)
                : null,
          };
          return { id };
        },
        async retry() {
          return { ok: true };
        },
        async stop() {
          return { ok: true };
        },
        async output(args?: { threadId?: string }) {
          return {
            output:
              (args?.threadId ? state.mockThreads[args.threadId]?.outputText : undefined) ??
              "Done",
          };
        },
        async experimental_headState() {
          return { contextWindowUsage: { usedTokens: 1000 } };
        },
      },
    },
  } as unknown as BbPluginApi;

  const runtime = createSpecHarnessRuntime({
    bb: mockBb,
    store,
    parentNoticeRetryDelayMs: 5,
  });

  return { db, store, runtime, mockBb, state, calls };
}

function seedRun(
  store: ReturnType<typeof createSpecHarnessStore>,
  overrides: Partial<RunRecord> = {},
): RunRecord {
  const now = Date.now();
  const run = runRecordSchema.parse({
    id: `run_guard_${Math.random().toString(36).slice(2, 8)}`,
    projectKey: "gitdir_sample0001",
    projectName: "acme-app",
    bbProjectId: "proj_sample0001",
    environmentId: "env_primary",
    environmentPath: "/repos/acme-app",
    hostId: "host_local",
    openspecRoot: "/repos/acme-app/openspec",
    specLocation: "in_repo",
    changeId: "order-guard-refactor",
    title: "Order Guard Refactor",
    track: "standard",
    stage: "waves",
    status: "running",
    baseSha: "abc1234",
    baseBranch: "main",
    currentWaveIndex: 0,
    activeThreadId: null,
    activeModelStage: "worker",
    activeCandidateId: null,
    activeProviderId: null,
    activeModel: null,
    lastWorkerProviderId: null,
    lastWorkerModel: null,
    reviewRound: 0,
    premiseStrikes: 0,
    lastPremiseHash: null,
    tokensUsed: 0,
    specStatus: "skipped",
    planStatus: "approved",
    planSummary: "Plan",
    activeSince: now,
    startedAt: now,
    updatedAt: now,
    ...overrides,
  });
  store.insertRun(run);
  return run;
}

function makeWave(overrides: Partial<WaveRecord> & Pick<WaveRecord, "id" | "runId" | "seq" | "waveKey" | "title">): WaveRecord {
  const now = Date.now();
  return waveRecordSchema.parse({
    threadId: null,
    checkpointId: null,
    worktreePath: null,
    branchName: null,
    baseSha: "abc1234",
    mergedSha: null,
    lastActivityAt: now,
    lastSideEffectHash: null,
    stalledAt: null,
    summary: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  });
}

describe("Route B Wave 2 guards", () => {
  it("1. dirty workspace auto-upgrades to worktree, blocks strict when worktree disabled, and blocks non-strict dirty archive_commit", async () => {
    const env = createGuardMockEnv();
    try {
      env.store.saveSettings({
        ...DEFAULT_GLOBAL_SETTINGS,
        autoCommitOnArchive: true,
        failover: {
          ...DEFAULT_GLOBAL_SETTINGS.failover,
          parallelIsolation: "auto",
          enableParallelWorktrees: true,
        },
        cascades: {
          ...DEFAULT_GLOBAL_SETTINGS.cascades,
          spec_review: [{ id: "sr1", providerId: "pi", model: "deepseek-v4", enabled: true }],
          plan: [{ id: "pl1", providerId: "pi", model: "deepseek-v4", enabled: true }],
          worker: [{ id: "wk1", providerId: "pi", model: "deepseek-v4", enabled: true }],
        },
      });
      env.state.dirtyCount = 3;

      const autoStarted = await env.runtime.startRun({
        bbProjectId: "proj_sample0001",
        changeId: "order-guard-refactor",
        track: "standard",
        skipPlan: true,
        autoDispatch: false,
        waves: [{ title: "Slice A", allowedScope: ["src/**"] }],
      });
      assert.equal(autoStarted.run.optionsOverride?.parallelIsolation, "worktree");
      assert.ok(autoStarted.events.some((e) => e.kind === "workspace.dirty_auto_worktree"));

      // Disabling worktrees forces in_place fallback -> strict track rejects dirty workspace at start
      env.store.saveSettings({
        ...env.store.getSettings(),
        failover: {
          ...env.store.getSettings().failover,
          enableParallelWorktrees: false,
          parallelIsolation: "in_place",
        },
      });
      await assert.rejects(
        () =>
          env.runtime.startRun({
            bbProjectId: "proj_sample0001",
            changeId: "order-guard-refactor",
            track: "strict",
            autoDispatch: false,
          }),
        /工作区不干净.*strict/,
      );

      // Non-strict records dirty_at_start and blocks at archive_commit before committing user files
      const nonStrictDirty = await env.runtime.startRun({
        bbProjectId: "proj_sample0001",
        changeId: "order-guard-refactor",
        track: "standard",
        skipPlan: true,
        autoDispatch: false,
        optionsOverride: {
          parallelIsolation: "in_place",
          efficiency: { parentDeliverySignOff: "off" },
        },
        waves: [{ title: "Slice B", allowedScope: ["src/**"] }],
      });
      assert.ok(nonStrictDirty.events.some((e) => e.kind === "workspace.dirty_at_start"));

      env.store.updateRun({
        ...nonStrictDirty.run,
        stage: "archive_commit",
        status: "running",
      });
      env.calls.hostCalls.length = 0;
      const blockedArchive = await env.runtime.advanceRun(nonStrictDirty.run.id, true);
      assert.equal(blockedArchive.run.status, "blocked");
      assert.match(blockedArchive.run.blockedReason ?? "", /启动时已有未提交改动/);
      assert.equal(
        env.calls.hostCalls.some((c) => c.method === "localCommit" || c.method === "archiveOpenSpec"),
        false,
      );
    } finally {
      env.runtime.dispose();
      env.db.close();
    }
  });

  it("2. simplify code change invalidates verifiedFingerprint -> routes to fast_gate without loop; archive_commit blocks branch switch & fingerprint drift", async () => {
    const env = createGuardMockEnv({
      fastGates: [
        {
          id: "fg_unit",
          name: "unit",
          command: "npm test",
          enabled: true,
          required: true,
          timeoutSec: 60,
        },
      ],
      milestoneGates: [
        {
          id: "mg_unit",
          name: "milestone",
          command: "npm test",
          enabled: true,
          required: true,
          timeoutSec: 60,
        },
      ],
    });
    try {
      env.store.saveSettings({
        ...DEFAULT_GLOBAL_SETTINGS,
        cascades: {
          ...DEFAULT_GLOBAL_SETTINGS.cascades,
          diff_review: [{ id: "rev1", providerId: "pi", model: "deepseek-v4", enabled: true }],
          simplify: [{ id: "sim1", providerId: "pi", model: "deepseek-v4", enabled: true }],
        },
      });
      const simplifyRun = seedRun(env.store, {
        id: "run_simplify_reverify",
        track: "standard",
        stage: "simplify",
        status: "running",
        verifiedFingerprint: {
          isGit: true,
          branch: "main",
          headSha: "abc1234",
          dirtyCount: 0,
          statusHash: "fp_initial_01",
          diffHash: "fp_initial_01",
          combinedHash: "fp_initial_01",
        },
        optionsOverride: {
          parallelReviewers: 1,
          efficiency: { parentDeliverySignOff: "off" },
        },
      });
      const dispatched = await env.runtime.advanceRun(simplifyRun.id, true);
      assert.ok(dispatched.run.activeThreadId);

      // Simplify edits code -> fingerprint mutates before submit
      env.state.fingerprintHash = "fp_after_simplify_02";
      const afterSimplify = await env.runtime.submitWave({
        runId: simplifyRun.id,
        callerThreadId: dispatched.run.activeThreadId ?? undefined,
        summary: "Simplified helpers",
      });
      assert.equal(afterSimplify.run.stage, "fast_gate");
      assert.equal(afterSimplify.run.verifiedFingerprint, null);
      assert.ok(afterSimplify.events.some((e) => e.kind === "simplify.completed"));

      // Drive fast_gate -> review -> milestone_gate -> archive_commit -> completed without looping back into simplify
      env.state.nextRunGatesQueue.push(
        {
          results: [
            {
              id: "fg_unit",
              name: "unit",
              command: "npm test",
              required: true,
              passed: true,
              exitCode: 0,
              durationMs: 10,
              timedOut: false,
              outputTail: "ok",
            },
          ],
          passed: true,
          executedCount: 1,
        },
        {
          results: [
            {
              id: "mg_unit",
              name: "milestone",
              command: "npm test",
              required: true,
              passed: true,
              exitCode: 0,
              durationMs: 10,
              timedOut: false,
              outputTail: "ok",
            },
          ],
          passed: true,
          executedCount: 1,
        },
      );
      const afterFast = await env.runtime.advanceRun(simplifyRun.id, true);
      assert.equal(afterFast.run.stage, "review");
      let afterComplete = await env.runtime.submitReview({
        runId: simplifyRun.id,
        callerThreadId: afterFast.run.activeThreadId ?? undefined,
        verdict: { verdict: "pass", summary: "Clean", findings: [], closures: [] },
      });
      for (let i = 0; i < 4 && afterComplete.run.stage !== "completed" && afterComplete.run.status === "running"; i += 1) {
        afterComplete = await env.runtime.advanceRun(simplifyRun.id, true);
      }
      assert.equal(afterComplete.run.stage, "completed", `blockedReason=${afterComplete.run.blockedReason}`);
      assert.equal(
        env.calls.spawns.filter(
          (s) =>
            String((s.pluginMetadata as Record<string, unknown> | undefined)?.stage ?? "") ===
            "simplify",
        ).length,
        1,
      );

      // Archive anti-drift 1: branch switched (even with identical SHA/fingerprint)
      const branchDriftRun = seedRun(env.store, {
        id: "run_archive_branch_drift",
        stage: "archive_commit",
        status: "running",
        baseBranch: "main",
        verifiedFingerprint: {
          isGit: true,
          branch: "main",
          headSha: "abc1234",
          dirtyCount: 0,
          statusHash: "fp_after_simplify_02",
          diffHash: "fp_after_simplify_02",
          combinedHash: "fp_after_simplify_02",
        },
        optionsOverride: {
          parallelReviewers: 1,
          efficiency: { parentDeliverySignOff: "off" },
        },
      });
      env.state.currentBranch = "hotfix-other";
      env.calls.hostCalls.length = 0;
      const blockedBranch = await env.runtime.advanceRun(branchDriftRun.id, true);
      assert.equal(blockedBranch.run.status, "blocked");
      assert.match(blockedBranch.run.blockedReason ?? "", /分支.*不一致/);
      const inspectCall = env.calls.hostCalls.find((c) => c.method === "inspectWorkspace");
      assert.equal(inspectCall?.input.expectedBranch, "main");
      assert.equal(
        env.calls.hostCalls.some((c) => c.method === "archiveOpenSpec" || c.method === "localCommit"),
        false,
      );

      // Archive anti-drift 2: verifiedFingerprint mutated post-verification (branch restored to main)
      env.state.currentBranch = "main";
      env.state.fingerprintHash = "fp_drifted_untracked_03";
      const fpDriftRun = seedRun(env.store, {
        id: "run_archive_fp_drift",
        stage: "archive_commit",
        status: "running",
        baseBranch: "main",
        verifiedFingerprint: {
          isGit: true,
          branch: "main",
          headSha: "abc1234",
          dirtyCount: 0,
          statusHash: "fp_after_simplify_02",
          diffHash: "fp_after_simplify_02",
          combinedHash: "fp_after_simplify_02",
        },
        optionsOverride: {
          parallelReviewers: 1,
          efficiency: { parentDeliverySignOff: "off" },
        },
      });
      env.calls.hostCalls.length = 0;
      const blockedFp = await env.runtime.advanceRun(fpDriftRun.id, true);
      assert.equal(blockedFp.run.status, "blocked");
      assert.match(blockedFp.run.blockedReason ?? "", /指纹.*漂移/);
      assert.equal(
        env.calls.hostCalls.some((c) => c.method === "archiveOpenSpec" || c.method === "localCommit"),
        false,
      );
    } finally {
      env.runtime.dispose();
      env.db.close();
    }
  });

  it("3. blocks empty required gates, keeps optional failures non-blocking, preserves & clears remediation commands, and isolates worktree Diff Guard by slice", async () => {
    const env = createGuardMockEnv({
      fastGates: [
        {
          id: "fg_csv",
          name: "csv-spec",
          command: "npm run test:csv",
          enabled: true,
          required: true,
          timeoutSec: 60,
        },
        {
          id: "fg_opt",
          name: "lint-advisory",
          command: "npm run lint:advisory",
          enabled: true,
          required: false,
          timeoutSec: 60,
        },
      ],
    });
    try {
      env.store.saveSettings({
        ...DEFAULT_GLOBAL_SETTINGS,
        failover: {
          ...DEFAULT_GLOBAL_SETTINGS.failover,
          enableParallelWorktrees: true,
          parallelIsolation: "worktree",
        },
        cascades: {
          ...DEFAULT_GLOBAL_SETTINGS.cascades,
          worker: [{ id: "wk1", providerId: "pi", model: "deepseek-v4", enabled: true }],
          remediation: [{ id: "rem1", providerId: "pi", model: "deepseek-v4", enabled: true }],
          diff_review: [{ id: "rev1", providerId: "pi", model: "deepseek-v4", enabled: true }],
        },
      });

      // Case A: Required gate configured, 0 checks executed -> blocked_unconfigured
      const emptyGateRun = seedRun(env.store, {
        id: "run_empty_required_gate",
        stage: "fast_gate",
        status: "running",
      });
      env.state.nextRunGatesQueue.push({
        results: [],
        passed: true,
        executedCount: 0,
        unconfigured: true,
      });
      const blockedEmpty = await env.runtime.advanceRun(emptyGateRun.id, true);
      assert.equal(blockedEmpty.run.status, "blocked");
      assert.ok(blockedEmpty.events.some((e) => e.kind === "gate.fast"));

      // Case B: Optional gate fails while required gate passes -> passes with warning, no pending entries
      const optWarnRun = seedRun(env.store, {
        id: "run_optional_gate_warn",
        stage: "fast_gate",
        status: "running",
        optionsOverride: {
          parallelReviewers: 1,
          efficiency: { parentDeliverySignOff: "off" },
        },
      });
      env.state.nextRunGatesQueue.push({
        results: [
          {
            id: "fg_csv",
            name: "csv-spec",
            command: "npm run test:csv",
            required: true,
            passed: true,
            exitCode: 0,
            durationMs: 10,
            timedOut: false,
            outputTail: "csv ok",
          },
          {
            id: "fg_opt",
            name: "lint-advisory",
            command: "npm run lint:advisory",
            required: false,
            passed: false,
            exitCode: 1,
            durationMs: 5,
            timedOut: false,
            outputTail: "advisory warning",
          },
        ],
        passed: false,
        executedCount: 2,
      });
      const warnPassed = await env.runtime.advanceRun(optWarnRun.id, true);
      assert.equal(warnPassed.run.stage, "review");
      const warnEvent = warnPassed.events.find((e) => e.kind === "gate.fast");
      assert.ok((warnEvent?.payload?.warnings as string[] | undefined)?.length);
      assert.equal(
        warnPassed.run.checkLedger?.entries.filter((e) => e.pending).length ?? 0,
        0,
      );

      // Case C: always_fresh remediation retains failing CSV command and clears after fast_gate passes
      const freshRun = seedRun(env.store, {
        id: "run_fresh_pending_cmd",
        stage: "fast_gate",
        status: "running",
        optionsOverride: {
          parallelReviewers: 1,
          efficiency: { warmWorkerFixMode: "always_fresh", parentDeliverySignOff: "off" },
        },
      });
      env.state.nextRunGatesQueue.push({
        results: [
          {
            id: "fg_csv",
            name: "csv-spec",
            command: "npm run test:csv",
            required: true,
            passed: false,
            exitCode: 1,
            durationMs: 25,
            timedOut: false,
            outputTail: "CSV assertion failed",
          },
        ],
        passed: false,
        executedCount: 1,
      });
      const afterCsvFail = await env.runtime.advanceRun(freshRun.id, true);
      assert.equal(afterCsvFail.run.stage, "remediation");
      assert.ok(afterCsvFail.run.activeThreadId);
      assert.ok(
        afterCsvFail.run.checkLedger?.entries.some(
          (e) => e.pending && e.pendingCommand?.command.includes("npm run test:csv"),
        ),
      );
      const afterRem = await env.runtime.submitWave({
        runId: freshRun.id,
        callerThreadId: afterCsvFail.run.activeThreadId ?? undefined,
        summary: "Fixed CSV edge case",
      });
      assert.equal(afterRem.run.stage, "fast_gate");
      env.state.nextRunGatesQueue.push({
        results: [
          {
            id: "fg_csv",
            name: "csv-spec",
            command: "npm run test:csv",
            required: true,
            passed: true,
            exitCode: 0,
            durationMs: 12,
            timedOut: false,
            outputTail: "CSV passed",
          },
        ],
        passed: true,
        executedCount: 1,
      });
      const afterReGate = await env.runtime.advanceRun(freshRun.id, true);
      assert.equal(afterReGate.run.stage, "review");
      assert.equal(
        afterReGate.run.checkLedger?.entries.filter((e) => e.pending).length ?? 0,
        0,
      );

      // Case D: Worktree Diff Guard isolates 2-strike by scopeKey: waveKey & avoids double-count on send rollback
      const dgRun = seedRun(env.store, {
        id: "run_dg_scope_isolation",
        track: "standard",
        stage: "waves",
        status: "waiting_agent",
      });
      env.store.replaceRunWaves(dgRun.id, [
        makeWave({
          id: "w_dg_a",
          runId: dgRun.id,
          seq: 1,
          waveKey: "wa",
          title: "Slice A",
          executionMode: "parallel_slices",
          isolationHint: "worktree",
          maxConcurrency: 2,
          taskItems: ["a"],
          allowedScope: ["src/a/**"],
          worktreePath: "/work/spec-harness-worktrees/run_dg_scope_isolation/wa",
          branchName: "sh/run_dg_scope_isolation/wa",
          baseSha: "abc1234",
          mergeStatus: "none",
          status: "running",
          threadId: "thr_wa",
          activeCandidateId: "wk1",
          activeProviderId: "pi",
          activeModel: "deepseek-v4",
          attemptedCandidateIds: ["wk1"],
        }),
        makeWave({
          id: "w_dg_b",
          runId: dgRun.id,
          seq: 2,
          waveKey: "wb",
          title: "Slice B",
          executionMode: "parallel_slices",
          isolationHint: "worktree",
          maxConcurrency: 2,
          taskItems: ["b"],
          allowedScope: ["src/b/**"],
          worktreePath: "/work/spec-harness-worktrees/run_dg_scope_isolation/wb",
          branchName: "sh/run_dg_scope_isolation/wb",
          baseSha: "abc1234",
          mergeStatus: "none",
          status: "running",
          threadId: "thr_wb",
          activeCandidateId: "wk1",
          activeProviderId: "pi",
          activeModel: "deepseek-v4",
          attemptedCandidateIds: ["wk1"],
        }),
      ]);

      // First failure on wa + transient send failure rollback -> falls back cleanly with strikes=1 (NO double-count!)
      env.state.scanAntiGoodhartPassed = false;
      env.state.mockThreads.thr_wa = { failSendRemaining: 1 };
      await env.runtime.submitWave({
        runId: dgRun.id,
        callerThreadId: "thr_wa",
        summary: "wa attempt 1 (send fails)",
      });
      const afterSendRollback = env.store.getRun(dgRun.id);
      const waEntryAfter1 = afterSendRollback?.checkLedger?.entries.find((e) => e.scopeKey === "wa");
      assert.equal(waEntryAfter1?.strikes, 1);

      // Sibling wb passes Diff Guard & fast_gate -> must NOT wipe wa's strike counter
      env.state.scanAntiGoodhartPassed = true;
      await env.runtime.submitWave({
        runId: dgRun.id,
        callerThreadId: "thr_wb",
        summary: "wb ok",
      });
      const afterWbPass = env.store.getRun(dgRun.id);
      assert.equal(
        afterWbPass?.checkLedger?.entries.find((e) => e.scopeKey === "wa")?.strikes,
        1,
      );

      // Retry wa with identical Diff Guard failure -> trips 2-strike breaker ONLY for wa
      const failedWa = env.store.listWaves(dgRun.id).find((w) => w.waveKey === "wa");
      const currentDgRun = env.store.getRun(dgRun.id);
      assert.ok(failedWa && currentDgRun);
      env.store.upsertWave({ ...failedWa, status: "running", mergeStatus: "none" });
      env.store.updateRun({ ...currentDgRun, status: "waiting_agent", blockedReason: null });
      env.state.scanAntiGoodhartPassed = false;
      const afterWa2 = await env.runtime.submitWave({
        runId: dgRun.id,
        callerThreadId: "thr_wa",
        summary: "wa attempt 2",
      });
      assert.equal(afterWa2.run.status, "blocked");
      assert.equal(afterWa2.run.premiseStrikes, 2);
      assert.equal(
        afterWa2.run.checkLedger?.entries.find((e) => e.scopeKey === "wa")?.strikes,
        2,
      );
      assert.match(afterWa2.run.blockedReason ?? "", /failed pre-merge Diff Guard/);
    } finally {
      env.runtime.dispose();
      env.db.close();
    }
  });

  it("4. strict review enforces seat sufficiency (review.seats_short), redacts unvoted peer votes, and decouples delivery signoff from notifications", async () => {
    const env = createGuardMockEnv();
    try {
      env.store.saveSettings({
        ...DEFAULT_GLOBAL_SETTINGS,
        parentMilestoneNotifications: "off",
        failover: {
          ...DEFAULT_GLOBAL_SETTINGS.failover,
          parallelReviewers: 2,
          heterogeneousReview: false,
        },
        cascades: {
          ...DEFAULT_GLOBAL_SETTINGS.cascades,
          diff_review: [{ id: "rev1", providerId: "pi", model: "deepseek-v4", enabled: true }],
        },
      });

      const shortRun = seedRun(env.store, {
        id: "run_strict_seats_short",
        track: "strict",
        stage: "review",
        status: "running",
      });
      const shortRes = await env.runtime.advanceRun(shortRun.id, true);
      assert.equal(shortRes.run.status, "blocked");
      assert.ok(shortRes.events.some((e) => e.kind === "review.seats_short"));
      assert.equal(env.calls.spawns.length, 0);

      // Add second review candidate and test blind-review redaction
      env.store.saveSettings({
        ...env.store.getSettings(),
        cascades: {
          ...DEFAULT_GLOBAL_SETTINGS.cascades,
          diff_review: [
            { id: "rev1", providerId: "pi", model: "deepseek-v4", enabled: true },
            { id: "rev2", providerId: "codex", model: "gpt-5.4", enabled: true },
          ],
        },
      });
      const blindRun = seedRun(env.store, {
        id: "run_blind_review_iso",
        track: "strict",
        stage: "review",
        status: "running",
        originThreadId: "thr_parent_lead",
      });
      const dispatched = await env.runtime.advanceRun(blindRun.id, true);
      const slot0 = dispatched.reviewVotes.find((v) => v.slotIndex === 0);
      const slot1 = dispatched.reviewVotes.find((v) => v.slotIndex === 1);
      assert.ok(slot0 && slot1);

      await env.runtime.submitReview({
        runId: blindRun.id,
        callerThreadId: slot0.threadId,
        verdict: {
          verdict: "fail",
          summary: "Hidden blocker detail",
          findings: [
            {
              severity: "P1",
              dimension: "code",
              file: "src/core.ts",
              line: 10,
              title: "Secret flaw",
              detail: "Should stay hidden from unvoted peer",
              fix: "Fix it",
            },
          ],
          closures: [],
        },
      });

      const peerDetail = await env.runtime.getRunDetail(blindRun.id, { callerThreadId: slot1.threadId });
      assert.equal(peerDetail?.reviewVotes.find((v) => v.slotIndex === 0)?.summary, null);
      assert.ok(
        peerDetail?.events.some(
          (e) => e.kind === "review.vote_received" && e.message === BLIND_REVIEW_WITHHELD_MESSAGE,
        ),
      );
      const unvotedPeerView = await executeOperatorAction({
        action: "status",
        params: { runId: blindRun.id, detail: "detailed" },
        ctx: { bb: env.mockBb, runtime: env.runtime, threadId: slot1.threadId },
      });
      assert.equal(JSON.stringify(unvotedPeerView).includes("Hidden blocker detail"), false);

      const parentDetail = await env.runtime.getRunDetail(blindRun.id, { callerThreadId: "thr_parent_lead" });
      assert.equal(
        parentDetail?.reviewVotes.find((v) => v.slotIndex === 0)?.summary,
        "Hidden blocker detail",
      );
      const parentView = await executeOperatorAction({
        action: "status",
        params: { runId: blindRun.id, detail: "detailed" },
        ctx: { bb: env.mockBb, runtime: env.runtime, threadId: "thr_parent_lead" },
      });
      assert.equal(JSON.stringify(parentView).includes(BLIND_REVIEW_WITHHELD_MESSAGE), false);

      // External unrelated inspector thread MUST NOT be treated as an unvoted reviewer seat
      const externalDetail = await env.runtime.getRunDetail(blindRun.id, { callerThreadId: "thr_ops_inspector" });
      assert.equal(
        externalDetail?.reviewVotes.find((v) => v.slotIndex === 0)?.summary,
        "Hidden blocker detail",
      );
      assert.equal(
        externalDetail?.events.some((e) => e.message === BLIND_REVIEW_WITHHELD_MESSAGE),
        false,
      );
      const externalView = await executeOperatorAction({
        action: "status",
        params: { runId: blindRun.id, detail: "detailed" },
        ctx: { bb: env.mockBb, runtime: env.runtime, threadId: "thr_ops_inspector" },
      });
      assert.equal(JSON.stringify(externalView).includes(BLIND_REVIEW_WITHHELD_MESSAGE), false);

      // Delivery sign-off still triggers with originThreadId=null and parentMilestoneNotifications="off"
      const signOffRun = seedRun(env.store, {
        id: "run_signoff_decoupled",
        track: "standard",
        stage: "milestone_gate",
        status: "running",
        originThreadId: null,
      });
      const afterMilestone = await env.runtime.advanceRun(signOffRun.id, true);
      assert.equal(afterMilestone.run.stage, "archive_commit");
      assert.equal(afterMilestone.run.status, "waiting_approval");
      assert.equal(afterMilestone.run.parentOversightStatus, "awaiting_delivery_signoff");
    } finally {
      env.runtime.dispose();
      env.db.close();
    }
  });

  it("5. enforces parentLeadAutonomy blocked directives and blocks agent threads from raising hit budget caps without humanConfirmed", async () => {
    const env = createGuardMockEnv();
    try {
      env.store.saveSettings({
        ...DEFAULT_GLOBAL_SETTINGS,
        parentMilestoneNotifications: "milestones",
        parentLeadAutonomy: "conservative",
        budget: {
          ...DEFAULT_GLOBAL_SETTINGS.budget,
          maxReviewRounds: 4,
          maxDurationMin: 30,
          maxTokens: 100_000,
        },
      });
      const parentId = "thr_parent_lead";
      const noticeRun = seedRun(env.store, {
        id: "run_autonomy_directive",
        originThreadId: parentId,
        status: "running",
        stage: "archive_commit",
        optionsOverride: { efficiency: { parentDeliverySignOff: "off" } },
      });
      env.state.localCommitOk = false;
      const blocked1 = await env.runtime.advanceRun(noticeRun.id, true);
      assert.equal(blocked1.run.status, "blocked");
      await new Promise((r) => setTimeout(r, 40));
      const extractSendText = (entry: Record<string, unknown> | undefined): string => {
        const input = entry?.input;
        if (Array.isArray(input)) {
          return input.map((p) => String((p as Record<string, unknown>)?.text ?? "")).join("\n");
        }
        return String(entry?.message ?? "");
      };
      const conservativeMsg = extractSendText(env.calls.sends.at(-1));
      assert.match(conservativeMsg, /parentLeadAutonomy=conservative/);
      assert.match(conservativeMsg, /STOP and wait/);
      assert.match(conservativeMsg, /Do NOT autonomously run mutating recovery/);
      assert.match(conservativeMsg, /Spec Amendments/);
      assert.ok(conservativeMsg.length < 900, `conservative directive too long: ${conservativeMsg.length}`);

      env.store.saveSettings({
        ...env.store.getSettings(),
        parentLeadAutonomy: "autonomous",
      });
      const noticeRun2 = seedRun(env.store, {
        id: "run_autonomy_directive_2",
        originThreadId: parentId,
        status: "running",
        stage: "archive_commit",
        optionsOverride: { efficiency: { parentDeliverySignOff: "off" } },
      });
      const blocked2 = await env.runtime.advanceRun(noticeRun2.id, true);
      assert.equal(blocked2.run.status, "blocked");
      await new Promise((r) => setTimeout(r, 40));
      const autonomousMsg = extractSendText(env.calls.sends.at(-1));
      assert.match(autonomousMsg, /parentLeadAutonomy=autonomous/);
      assert.match(autonomousMsg, /wave\.replan_slice/);
      assert.match(autonomousMsg, /NEVER self-raise budgets\/rounds via `run\.update_options`/);
      assert.match(autonomousMsg, /change child `parentNotifications`/);
      assert.ok(autonomousMsg.length < 950, `autonomous directive too long: ${autonomousMsg.length}`);

      // Budget guard on run.update_options: ceiling reached -> agent call rejected, humanConfirmed/UI allowed
      const cappedRun = seedRun(env.store, {
        id: "run_budget_cap_guard",
        reviewRound: 4,
        blockedReason: "Exceeded maxReviewRounds=4",
      });

      await assert.rejects(
        () =>
          executeOperatorAction({
            action: "run.update_options",
            params: { runId: cappedRun.id, options: { maxReviewRounds: 8 } },
            ctx: { bb: env.mockBb, runtime: env.runtime, threadId: parentId },
          }),
        /cannot self-approve raising budget limits/,
      );

      // Allowed: non-budget option from agent thread
      await executeOperatorAction({
        action: "run.update_options",
        params: { runId: cappedRun.id, options: { parallelIsolation: "worktree" } },
        ctx: { bb: env.mockBb, runtime: env.runtime, threadId: parentId },
      });
      assert.equal(env.store.getRun(cappedRun.id)?.optionsOverride?.parallelIsolation, "worktree");

      // Allowed: humanConfirmed: true from agent thread
      await executeOperatorAction({
        action: "run.update_options",
        params: { runId: cappedRun.id, options: { maxReviewRounds: 6 }, humanConfirmed: true },
        ctx: { bb: env.mockBb, runtime: env.runtime, threadId: parentId },
      });
      assert.equal(env.store.getRun(cappedRun.id)?.optionsOverride?.maxReviewRounds, 6);

      // CLI call without threadId & without humanConfirmed MUST ALSO be rejected (no BB_THREAD_ID bypass)
      await assert.rejects(
        () =>
          executeOperatorAction({
            action: "run.update_options",
            params: { runId: cappedRun.id, options: { maxReviewRounds: 7 } },
            ctx: { bb: env.mockBb, runtime: env.runtime, allowNoThread: true, callerSource: "cli" },
          }),
        /cannot self-approve raising budget limits/,
      );

      // Allowed: UI direct call (callerSource: "human_ui")
      await env.runtime.updateRunOptions({
        runId: cappedRun.id,
        options: { maxReviewRounds: 7 },
        callerSource: "human_ui",
      });
      assert.equal(env.store.getRun(cappedRun.id)?.optionsOverride?.maxReviewRounds, 7);

      // Budget guard on settings.update: non-human_ui cannot raise global budget ceiling while an active/blocked run hits it
      const globalCappedRun = seedRun(env.store, {
        id: "run_global_budget_cap",
        reviewRound: 4,
        status: "blocked",
        blockedReason: "Exceeded maxReviewRounds=4",
      });
      assert.equal(globalCappedRun.optionsOverride ?? null, null);
      await assert.rejects(
        () =>
          executeOperatorAction({
            action: "settings.update",
            params: { budget: { maxReviewRounds: 8 } },
            ctx: { bb: env.mockBb, runtime: env.runtime, threadId: parentId, callerSource: "agent_tool" },
          }),
        /cannot raise global budget limits/i,
      );
      await assert.rejects(
        () =>
          executeOperatorAction({
            action: "settings.update",
            params: { budget: { maxReviewRounds: 8 } },
            ctx: { bb: env.mockBb, runtime: env.runtime, allowNoThread: true, callerSource: "cli" },
          }),
        /cannot raise global budget limits/i,
      );
      await executeOperatorAction({
        action: "settings.update",
        params: { budget: { maxReviewRounds: 8 } },
        ctx: { bb: env.mockBb, runtime: env.runtime, allowNoThread: true, callerSource: "human_ui" },
      });
      assert.equal(env.store.getSettings().budget.maxReviewRounds, 8);
    } finally {
      env.runtime.dispose();
      env.db.close();
    }
  });

  it("6. isolates per-wave verifyCommands from persistent gateObligations[fast] across multi-wave runs and simplify/remediation returns", async () => {
    const env = createGuardMockEnv({ fastGates: [] });
    try {
      env.state.runGatesFromCommands = true;
      env.store.saveSettings({
        ...DEFAULT_GLOBAL_SETTINGS,
        cascades: {
          ...DEFAULT_GLOBAL_SETTINGS.cascades,
          worker: [{ id: "wk1", providerId: "pi", model: "deepseek-v4", enabled: true }],
          diff_review: [{ id: "rev1", providerId: "pi", model: "deepseek-v4", enabled: true }],
          simplify: [{ id: "sim1", providerId: "pi", model: "deepseek-v4", enabled: true }],
        },
      });
      const multiRun = seedRun(env.store, {
        id: "run_multi_wave_verify_isolation",
        track: "standard",
        stage: "waves",
        status: "running",
        optionsOverride: {
          parallelReviewers: 1,
          efficiency: { parentDeliverySignOff: "off", simplifyPolicy: "always" },
        },
      });
      env.store.replaceRunWaves(multiRun.id, [
        makeWave({
          id: "w_mw_1",
          runId: multiRun.id,
          seq: 1,
          waveKey: "w1",
          title: "Wave 1 with echo",
          allowedScope: ["src/a/**"],
          verifyCommands: ["echo w1"],
          status: "pending",
        }),
        makeWave({
          id: "w_mw_2",
          runId: multiRun.id,
          seq: 2,
          waveKey: "w2",
          title: "Wave 2 with different verifyCommands",
          dependsOn: ["w1"],
          allowedScope: ["src/b/**"],
          verifyCommands: ["echo w2"],
          status: "pending",
        }),
        makeWave({
          id: "w_mw_3",
          runId: multiRun.id,
          seq: 3,
          waveKey: "w3",
          title: "Wave 3 without verifyCommands",
          dependsOn: ["w2"],
          allowedScope: ["src/c/**"],
          verifyCommands: [],
          status: "pending",
        }),
      ]);

      // Wave 1 runs & passes with verifyCommands: ["echo w1"]
      const d1 = await env.runtime.advanceRun(multiRun.id, true);
      const w1Thread = d1.waves.find((w) => w.waveKey === "w1")?.threadId;
      assert.ok(w1Thread);
      const afterW1 = await env.runtime.submitWave({
        runId: multiRun.id,
        callerThreadId: w1Thread,
        summary: "W1 done",
      });
      assert.equal(afterW1.waves.find((w) => w.waveKey === "w1")?.status, "passed");
      assert.equal(afterW1.run.stage, "waves");
      // Persistent gateObligations[fast] MUST NOT contain wave_verify_1
      const persistedFastObl = afterW1.run.gateObligations?.find((o) => o.kind === "fast");
      assert.equal(persistedFastObl?.required, false);
      assert.deepEqual(persistedFastObl?.requiredChecks ?? [], []);

      // Wave 2 (verifyCommands: ["echo w2"]) passes without requiring wave 1's "echo w1"
      const w2Thread = afterW1.waves.find((w) => w.waveKey === "w2")?.threadId;
      assert.ok(w2Thread);
      const afterW2 = await env.runtime.submitWave({
        runId: multiRun.id,
        callerThreadId: w2Thread,
        summary: "W2 done",
      });
      assert.equal(afterW2.waves.find((w) => w.waveKey === "w2")?.status, "passed");
      assert.equal(afterW2.run.stage, "waves", `blockedReason=${afterW2.run.blockedReason}`);

      // Wave 3 (verifyCommands: []) passes without blocked_unconfigured!
      const w3Thread = afterW2.waves.find((w) => w.waveKey === "w3")?.threadId;
      assert.ok(w3Thread);
      const afterW3 = await env.runtime.submitWave({
        runId: multiRun.id,
        callerThreadId: w3Thread,
        summary: "W3 done",
      });
      assert.equal(afterW3.run.stage, "review", `blockedReason=${afterW3.run.blockedReason}`);

      // Review passes -> simplify edits code -> returns through fast_gate -> diff_guard -> review without blocked_unconfigured!
      const revThread = afterW3.run.activeThreadId;
      assert.ok(revThread);
      const inSimplify = await env.runtime.submitReview({
        runId: multiRun.id,
        callerThreadId: revThread,
        verdict: { verdict: "pass", summary: "OK", findings: [], closures: [] },
      });
      assert.equal(inSimplify.run.stage, "simplify");
      env.state.fingerprintHash = "fp_simplify_changed";
      const fastEventsBeforeSimplify = env.store
        .listEvents(multiRun.id, 100)
        .filter((e) => e.kind === "gate.fast").length;
      const afterSimplify = await env.runtime.submitWave({
        runId: multiRun.id,
        callerThreadId: inSimplify.run.activeThreadId ?? undefined,
        summary: "Refactored helper",
      });
      assert.equal(afterSimplify.run.stage, "review", `blockedReason=${afterSimplify.run.blockedReason}`);
      assert.equal(afterSimplify.run.status, "waiting_agent");
      const fastEventsAfterSimplify = afterSimplify.events.filter((e) => e.kind === "gate.fast");
      assert.equal(fastEventsAfterSimplify.length, fastEventsBeforeSimplify + 1);
      assert.equal(
        (fastEventsAfterSimplify[0]?.payload as { verdict?: string } | undefined)?.verdict,
        "not_applicable",
      );
    } finally {
      env.runtime.dispose();
      env.db.close();
    }
  });

  it("7. refreshes verifiedFingerprint on in_repo archiveOpenSpec for commit retry while blocking post-archive drift; keeps auto->in_place after serial wave dirty", async () => {
    const env = createGuardMockEnv();
    try {
      env.store.saveSettings({
        ...DEFAULT_GLOBAL_SETTINGS,
        autoCommitOnArchive: true,
        failover: {
          ...DEFAULT_GLOBAL_SETTINGS.failover,
          parallelIsolation: "auto",
          enableParallelWorktrees: true,
        },
        cascades: {
          ...DEFAULT_GLOBAL_SETTINGS.cascades,
          worker: [{ id: "wk1", providerId: "pi", model: "deepseek-v4", enabled: true }],
        },
      });

      // Part A (Defect 3): in_repo archiveOpenSpec mutates tree fingerprint + first localCommit fails -> resume succeeds; drift after archive still blocks
      env.state.fingerprintHash = "fp_pre_archive";
      env.state.localCommitOk = false;
      env.state.onArchiveOpenSpec = () => {
        env.state.fingerprintHash = "fp_post_archive";
      };
      const archRetryRun = seedRun(env.store, {
        id: "run_inrepo_arch_fp_sync",
        track: "lite",
        stage: "archive_commit",
        status: "running",
        specLocation: "in_repo",
        verifiedFingerprint: {
          isGit: true,
          branch: "main",
          headSha: "abc1234",
          dirtyCount: 0,
          statusHash: "fp_pre_archive",
          diffHash: "fp_pre_archive",
          combinedHash: "fp_pre_archive",
        },
        optionsOverride: { efficiency: { parentDeliverySignOff: "off" } },
      });
      const firstAttempt = await env.runtime.advanceRun(archRetryRun.id, true);
      assert.equal(firstAttempt.run.status, "blocked");
      assert.ok(firstAttempt.run.openspecArchivedAt);
      assert.equal(firstAttempt.run.verifiedFingerprint?.combinedHash, "fp_post_archive");

      // Post-archive external tampering MUST still be blocked on resume
      env.state.fingerprintHash = "fp_post_archive_tampered";
      env.state.localCommitOk = true;
      const blockedDrift = await env.runtime.resumeRun(archRetryRun.id);
      assert.equal(blockedDrift.run.status, "blocked");
      assert.match(blockedDrift.run.blockedReason ?? "", /指纹.*漂移/);

      // Restoring clean post-archive fingerprint allows resume to commit & complete idempotently
      env.state.fingerprintHash = "fp_post_archive";
      const completedAfterFix = await env.runtime.resumeRun(archRetryRun.id);
      assert.equal(completedAfterFix.run.stage, "completed");
      assert.equal(completedAfterFix.run.status, "completed");

      // Part B (Defect 4): clean start + serial w1 passes leaving dirtyCount > 0 -> downstream parallel_slices(in_place) under auto MUST NOT upgrade to worktree
      env.state.onArchiveOpenSpec = undefined;
      env.state.dirtyCount = 0;
      const autoInPlaceRun = await env.runtime.startRun({
        bbProjectId: "proj_sample0001",
        changeId: "order-guard-refactor",
        track: "standard",
        skipPlan: true,
        autoDispatch: false,
        optionsOverride: { parallelIsolation: "auto" },
        waves: [
          { waveKey: "w1", title: "Serial foundation", executionMode: "serial", allowedScope: ["src/core/**"] },
          {
            waveKey: "w2a",
            title: "In-place slice A",
            dependsOn: ["w1"],
            executionMode: "parallel_slices",
            isolationHint: "in_place",
            allowedScope: ["src/a/**"],
          },
          {
            waveKey: "w2b",
            title: "In-place slice B",
            dependsOn: ["w1"],
            executionMode: "parallel_slices",
            isolationHint: "in_place",
            allowedScope: ["src/b/**"],
          },
        ],
      });
      const w1Disp = await env.runtime.advanceRun(autoInPlaceRun.run.id, true);
      const w1 = w1Disp.waves.find((w) => w.waveKey === "w1");
      assert.ok(w1?.threadId);
      env.state.dirtyCount = 2; // Wave 1 leaves uncommitted edits in shared workspace
      const afterW1 = await env.runtime.submitWave({
        runId: autoInPlaceRun.run.id,
        callerThreadId: w1.threadId,
        summary: "Serial w1 edits complete",
      });
      assert.notEqual(afterW1.run.optionsOverride?.parallelIsolation, "worktree");
      assert.equal(afterW1.waves.find((w) => w.waveKey === "w2a")?.isolationMode, "in_place");
      assert.equal(afterW1.waves.find((w) => w.waveKey === "w2b")?.isolationMode, "in_place");
    } finally {
      env.runtime.dispose();
      env.db.close();
    }
  });

  it("8. recovers dirty_at_start in_place archive_commit after cleaning unrelated files and uses full union scope after awaiting_milestone_review remediation", async () => {
    const env = createGuardMockEnv();
    try {
      env.store.saveSettings({
        ...DEFAULT_GLOBAL_SETTINGS,
        autoCommitOnArchive: true,
        cascades: {
          ...DEFAULT_GLOBAL_SETTINGS.cascades,
          worker: [{ id: "wk1", providerId: "pi", model: "deepseek-v4", enabled: true }],
          remediation: [{ id: "rem1", providerId: "pi", model: "deepseek-v4", enabled: true }],
          diff_review: [{ id: "rev1", providerId: "pi", model: "deepseek-v4", enabled: true }],
        },
      });

      // Part A (Defect 7): own in_repo openspec/changes/<changeId>/ is NOT flagged as dirty_at_start; unrelated.txt IS flagged and recovers once cleaned
      env.state.dirtyFiles = ["openspec/changes/order-guard-refactor/proposal.md"];
      const ownSpecOnly = await env.runtime.startRun({
        bbProjectId: "proj_sample0001",
        changeId: "order-guard-refactor",
        track: "standard",
        skipPlan: true,
        autoDispatch: false,
        optionsOverride: { parallelIsolation: "in_place" },
        waves: [{ title: "Only own openspec dirty", allowedScope: ["src/**"] }],
      });
      assert.equal(ownSpecOnly.events.some((e) => e.kind === "workspace.dirty_at_start"), false);

      env.state.dirtyFiles = [
        "openspec/changes/order-guard-refactor/proposal.md",
        "unrelated.txt",
      ];
      const dirtyStartRun = await env.runtime.startRun({
        bbProjectId: "proj_sample0001",
        changeId: "order-guard-refactor",
        track: "standard",
        skipPlan: true,
        autoDispatch: false,
        optionsOverride: {
          parallelIsolation: "in_place",
          efficiency: { parentDeliverySignOff: "off" },
        },
        waves: [{ title: "Dirty external file", allowedScope: ["src/**"] }],
      });
      const dirtyEvt = dirtyStartRun.events.find((e) => e.kind === "workspace.dirty_at_start");
      assert.ok(dirtyEvt);
      assert.deepEqual(dirtyEvt.payload?.dirtyFiles, ["unrelated.txt"]);

      env.store.updateRun({
        ...dirtyStartRun.run,
        stage: "archive_commit",
        status: "running",
      });
      const blockedDirty = await env.runtime.advanceRun(dirtyStartRun.run.id, true);
      assert.equal(blockedDirty.run.status, "blocked");
      assert.match(blockedDirty.run.blockedReason ?? "", /unrelated\.txt/);

      // User cleans/commits unrelated.txt (run's own src/core.ts may remain dirty for localCommit)
      env.state.dirtyFiles = ["src/core.ts"];
      const recoveredArchive = await env.runtime.resumeRun(dirtyStartRun.run.id);
      assert.equal(recoveredArchive.run.stage, "completed", `blockedReason=${recoveredArchive.run.blockedReason}`);
      assert.equal(recoveredArchive.run.status, "completed");

      // Part B (Defect 8): w1 (serial) + w2 (in_place) enter awaiting_milestone_review (reviewRound=0) -> oversight.request_remediation -> diff_guard uses run.baseSha + union allowedScope
      env.state.dirtyFiles = [];
      const milestoneRun = seedRun(env.store, {
        id: "run_milestone_rem_union_scope",
        track: "standard",
        stage: "review",
        status: "waiting_approval",
        baseSha: "base_sha_root",
        reviewRound: 0,
        parentOversightStatus: "awaiting_milestone_review",
        optionsOverride: {
          parallelReviewers: 1,
          efficiency: { parentMilestoneReviewMode: "checkpoint", parentDeliverySignOff: "off" },
        },
      });
      env.store.insertCheckpoint({
        id: "cp_w1_root",
        runId: milestoneRun.id,
        waveId: "w_ms_1",
        headSha: "base_sha_root",
        stashTreeSha: "stash_w1_root",
        branchName: "main",
        untrackedFiles: [],
        untrackedHashes: {},
        createdAt: Date.now() - 2000,
        restoredAt: null,
      });
      env.store.insertCheckpoint({
        id: "cp_w2_inplace",
        runId: milestoneRun.id,
        waveId: "w_ms_2",
        headSha: "after_w1_sha",
        stashTreeSha: "stash_w2_inplace",
        branchName: "main",
        untrackedFiles: [],
        untrackedHashes: {},
        createdAt: Date.now() - 1000,
        restoredAt: null,
      });
      env.store.replaceRunWaves(milestoneRun.id, [
        makeWave({
          id: "w_ms_1",
          runId: milestoneRun.id,
          seq: 1,
          waveKey: "w1",
          title: "Serial wave 1",
          executionMode: "serial",
          isolationMode: "serial",
          allowedScope: ["src/a/**"],
          checkpointId: "cp_w1_root",
          status: "passed",
        }),
        makeWave({
          id: "w_ms_2",
          runId: milestoneRun.id,
          seq: 2,
          waveKey: "w2",
          title: "In-place wave 2",
          dependsOn: ["w1"],
          executionMode: "parallel_slices",
          isolationMode: "in_place",
          allowedScope: ["src/b/**"],
          checkpointId: "cp_w2_inplace",
          status: "passed",
        }),
      ]);
      env.store.updateRun({ ...milestoneRun, currentWaveIndex: 1 });

      const afterReqRem = await env.runtime.requestParentRemediation({
        runId: milestoneRun.id,
        callerSource: "agent_tool",
        summary: "Fix bug in w1 file",
        findings: [
          {
            severity: "P1",
            dimension: "convergence",
            file: "src/a/foo.ts",
            line: 5,
            title: "Fix w1 validation",
            detail: "Fix missing check in w1 file",
            fix: "Update src/a/foo.ts",
          },
        ],
      });
      assert.equal(afterReqRem.run.stage, "remediation");
      assert.ok(afterReqRem.run.activeThreadId);

      const scansBefore = env.calls.hostCalls.filter((c) => c.method === "scanAntiGoodhart").length;
      const afterRemSubmit = await env.runtime.submitWave({
        runId: milestoneRun.id,
        callerThreadId: afterReqRem.run.activeThreadId ?? undefined,
        summary: "Fixed src/a/foo.ts",
      });
      assert.equal(afterRemSubmit.run.stage, "review", `blockedReason=${afterRemSubmit.run.blockedReason}`);
      const scanCall = env.calls.hostCalls.filter((c) => c.method === "scanAntiGoodhart")[scansBefore];
      assert.equal(scanCall?.input.baseSha, "stash_w1_root");
      assert.deepEqual(scanCall?.input.allowedScope, ["src/a/**", "src/b/**", "openspec/**"]);
    } finally {
      env.runtime.dispose();
      env.db.close();
    }
  });

  it("9. reconcileInterruptedRuns resumes interrupted Host stages and nudges stalled agent threads once before blocking with parent notice", async () => {
    const env = createGuardMockEnv();
    try {
      env.store.saveSettings({
        ...DEFAULT_GLOBAL_SETTINGS,
        autoDispatch: false,
        parentMilestoneNotifications: "milestones",
        cascades: {
          ...DEFAULT_GLOBAL_SETTINGS.cascades,
          plan: [{ id: "pl1", providerId: "pi", model: "deepseek-v4", enabled: true }],
          worker: [{ id: "wk1", providerId: "pi", model: "deepseek-v4", enabled: true }],
          diff_review: [{ id: "rv1", providerId: "pi", model: "deepseek-v4", enabled: true }],
        },
      });

      const hostRun = seedRun(env.store, {
        id: "run_reconcile_host",
        track: "lite",
        stage: "fast_gate",
        status: "running",
        activeThreadId: null,
      });
      const agentRun = seedRun(env.store, {
        id: "run_reconcile_agent",
        track: "standard",
        stage: "plan",
        status: "waiting_agent",
        activeThreadId: "thr_stalled_plan",
        activeModelStage: "plan",
        originThreadId: "thr_reconcile_parent",
      });
      env.state.mockThreads.thr_stalled_plan = { status: "idle", updatedAt: Date.now() };
      env.state.mockThreads.thr_reconcile_parent = { status: "idle", updatedAt: Date.now() };

      const first = await env.runtime.reconcileInterruptedRuns();
      assert.ok(first.resumedHostRuns.includes(hostRun.id));
      assert.ok(first.recoveredAgentRuns.includes(agentRun.id));
      assert.equal(env.store.getRun(hostRun.id)?.stage, "review");
      assert.ok(
        env.store.listEvents(hostRun.id, 50).some((e) => e.kind === "run.reconciled_on_startup"),
      );
      const workerNudges = env.calls.sends.filter((send) => send.threadId === "thr_stalled_plan");
      assert.equal(workerNudges.length, 1);
      assert.match(JSON.stringify(workerNudges[0]?.input ?? ""), /Service Restart Recovery/);
      assert.equal(env.store.getRun(agentRun.id)?.status, "waiting_agent");
      assert.ok(
        env.store
          .listEvents(agentRun.id, 50)
          .some((e) => e.kind === "run.reconciled_thread_nudged"),
      );

      // Second reconcile still sees the thread idle -> no second nudge, mark run blocked and notify parent.
      const second = await env.runtime.reconcileInterruptedRuns();
      assert.ok(second.blockedRuns.includes(agentRun.id));
      assert.equal(
        env.calls.sends.filter((send) => send.threadId === "thr_stalled_plan").length,
        1,
      );
      const blockedRun = env.store.getRun(agentRun.id);
      assert.equal(blockedRun?.status, "blocked");
      assert.match(blockedRun?.blockedReason ?? "", /Service restart recovery/);
      assert.ok(
        env.store.listEvents(agentRun.id, 50).some((e) => e.kind === "run.reconciled_blocked"),
      );
      await env.runtime.flushParentNotifications();
      assert.ok(
        env.calls.sends.some(
          (send) =>
            send.threadId === "thr_reconcile_parent" &&
            JSON.stringify(send.input ?? "").includes("运行阻塞"),
        ),
      );
    } finally {
      env.runtime.dispose();
      env.db.close();
    }
  });

  it("10. defaults standard review to 1 seat, strict to 2 seats, respects explicit parallelReviewers, and injects Round 2+ anti-moving-goalposts discipline", async () => {
    const env = createGuardMockEnv();
    try {
      env.store.saveSettings({
        ...DEFAULT_GLOBAL_SETTINGS,
        cascades: {
          ...DEFAULT_GLOBAL_SETTINGS.cascades,
          diff_review: [
            { id: "rv_pi", providerId: "pi", model: "deepseek-v4", enabled: true },
            { id: "rv_codex", providerId: "codex", model: "gpt-5.4", enabled: true },
          ],
        },
      });

      const standardRun = seedRun(env.store, {
        id: "run_review_default_standard",
        track: "standard",
        stage: "review",
        status: "running",
        reviewRound: 0,
      });
      const standardDispatched = await env.runtime.advanceRun(standardRun.id, true);
      assert.equal(standardDispatched.reviewVotes.length, 1);

      const strictRun = seedRun(env.store, {
        id: "run_review_default_strict",
        track: "strict",
        stage: "review",
        status: "running",
        reviewRound: 0,
      });
      const strictDispatched = await env.runtime.advanceRun(strictRun.id, true);
      assert.equal(strictDispatched.reviewVotes.length, 2);

      const explicitTwoRun = seedRun(env.store, {
        id: "run_review_explicit_two",
        track: "standard",
        stage: "review",
        status: "running",
        reviewRound: 0,
        optionsOverride: { parallelReviewers: 2 },
      });
      const explicitDispatched = await env.runtime.advanceRun(explicitTwoRun.id, true);
      assert.equal(explicitDispatched.reviewVotes.length, 2);

      const round1Prompt = buildDiffReviewPrompt({
        run: standardRun,
        findings: [],
        diffStat: "",
        unifiedDiff: "",
        diffTruncated: false,
      });
      assert.doesNotMatch(round1Prompt, /Anti-Moving-Goalposts/);
      const round2Run = env.store.getRun(standardRun.id);
      assert.ok(round2Run);
      const round2Prompt = buildDiffReviewPrompt({
        run: { ...round2Run, reviewRound: 2 },
        findings: [],
        diffStat: "",
        unifiedDiff: "",
        diffTruncated: false,
      });
      assert.match(round2Prompt, /Anti-Moving-Goalposts/);
      assert.match(round2Prompt, /untouched legacy code/);
      const incrementalPrompt = buildIncrementalReverifyPrompt({
        run: round2Run,
        targetRound: 2,
        reuseCount: 1,
        findings: [],
        deltaStat: "",
        deltaUnifiedDiff: "",
        deltaTruncated: false,
        diffRenderMode: "inline",
        deltaChangedFiles: [],
        deltaDeletedFiles: [],
        deltaUntrackedFiles: [],
        deltaBaseSha: null,
        waves: [],
      });
      assert.match(incrementalPrompt, /Anti-Moving-Goalposts/);
      assert.match(BUILT_IN_STAGE_PLAYBOOKS.review.content, /Re-Verification Discipline \(Round 2\+ Anti-Moving-Goalposts\)/);
      assert.match(BUILT_IN_STAGE_PLAYBOOKS.plan.content, /high-fan-in shared files/i);
      assert.match(BUILT_IN_STAGE_PLAYBOOKS.plan.content, /Single-Run Scope Hygiene/i);
    } finally {
      env.runtime.dispose();
      env.db.close();
    }
  });

  it("11. worktree merge conflict self-heals twice on the original worker thread, then fails on the 3rd conflict preserving the worktree", async () => {
    const env = createGuardMockEnv();
    try {
      env.store.saveSettings({
        ...DEFAULT_GLOBAL_SETTINGS,
        autoDispatch: false,
        cascades: {
          ...DEFAULT_GLOBAL_SETTINGS.cascades,
          worker: [{ id: "wk1", providerId: "pi", model: "deepseek-v4", enabled: true }],
        },
      });
      const run = seedRun(env.store, {
        id: "run_conflict_self_heal",
        track: "standard",
        stage: "waves",
        status: "waiting_agent",
        activeThreadId: "thr_conflict_worker",
        activeModelStage: "worker",
      });
      env.store.replaceRunWaves(run.id, [
        makeWave({
          id: "wave_conflict_1",
          runId: run.id,
          seq: 1,
          waveKey: "w1",
          title: "Worktree slice",
          executionMode: "parallel_slices",
          isolationMode: "worktree",
          worktreePath: "/work/spec-harness-worktrees/run_conflict_self_heal/w1",
          branchName: "sh/run_conflict/w1",
          allowedScope: ["src/core.ts"],
          status: "running",
          threadId: "thr_conflict_worker",
        }),
      ]);
      env.state.mockThreads.thr_conflict_worker = { status: "idle", updatedAt: Date.now() };
      env.state.prepareConflictFiles = ["src/shared.ts"];

      for (let attempt = 1; attempt <= 2; attempt += 1) {
        const result = await env.runtime.submitWave({
          runId: run.id,
          callerThreadId: "thr_conflict_worker",
          summary: `Attempt ${attempt}`,
        });
        assert.equal(result.run.status, "waiting_agent");
        const wave = result.waves[0];
        assert.equal(wave?.status, "running");
        assert.equal(wave?.mergeStatus, "conflict");
        const sends = env.calls.sends.filter((send) => send.threadId === "thr_conflict_worker");
        assert.equal(sends.length, attempt);
        const text = JSON.stringify(sends[attempt - 1]?.input ?? "");
        assert.match(text, new RegExp(`Attempt ${attempt}/2`));
        assert.match(text, /git merge/);
        assert.match(text, /src\/shared\.ts/);
        assert.match(text, /spec_harness_submit_wave/);
      }

      const third = await env.runtime.submitWave({
        runId: run.id,
        callerThreadId: "thr_conflict_worker",
        summary: "Attempt 3",
      });
      assert.equal(third.run.status, "blocked");
      assert.match(third.run.blockedReason ?? "", /self-heal limit \(3\/2\)/);
      assert.equal(third.waves[0]?.status, "failed");
      assert.equal(
        third.waves[0]?.worktreePath,
        "/work/spec-harness-worktrees/run_conflict_self_heal/w1",
      );
      assert.equal(
        env.calls.sends.filter((send) => send.threadId === "thr_conflict_worker").length,
        2,
      );
      const conflictAttempts = third.events
        .filter((e) => e.kind === "wave.merge_conflict" && typeof e.payload?.attempt === "number")
        .map((e) => e.payload?.attempt);
      assert.deepEqual(conflictAttempts.sort(), [1, 2, 3]);
    } finally {
      env.runtime.dispose();
      env.db.close();
    }
  });

  it("12. startRun preflight health check records a non-blocking warning for cooled-down review candidates", async () => {
    const env = createGuardMockEnv();
    try {
      env.store.saveSettings({
        ...DEFAULT_GLOBAL_SETTINGS,
        cascades: {
          ...DEFAULT_GLOBAL_SETTINGS.cascades,
          plan: [{ id: "pl1", providerId: "codex", model: "gpt-5.4", enabled: true }],
          worker: [{ id: "wk1", providerId: "codex", model: "gpt-5.4", enabled: true }],
          remediation: [{ id: "rem1", providerId: "codex", model: "gpt-5.4", enabled: true }],
          diff_review: [{ id: "rev1", providerId: "pi", model: "deepseek-v4", enabled: true }],
        },
      });
      env.store.upsertModelHealth({
        key: "host_local::pi::deepseek-v4",
        hostId: "host_local",
        providerId: "pi",
        model: "deepseek-v4",
        quotaPoolKey: null,
        consecutiveFailures: 3,
        cooldownUntil: Date.now() + 300_000,
        lastError: "OAuth token expired",
        updatedAt: Date.now(),
      });

      const started = await env.runtime.startRun({
        bbProjectId: "proj_sample0001",
        changeId: "order-guard-refactor",
        track: "standard",
        skipPlan: true,
        autoDispatch: false,
        waves: [{ title: "Health check slice", allowedScope: ["src/core.ts"] }],
      });
      assert.equal(started.run.status, "running");
      const warning = started.events.find((e) => e.kind === "run.preflight_health_warning");
      assert.ok(warning, "expected run.preflight_health_warning event");
      const affectedStages = warning.payload?.affectedStages;
      assert.ok(Array.isArray(affectedStages));
      assert.ok((affectedStages as string[]).includes("diff_review"));
      const warnings = warning.payload?.warnings as Array<Record<string, unknown>>;
      assert.ok(
        warnings.some(
          (w) =>
            w.stage === "diff_review" &&
            w.model === "deepseek-v4" &&
            String(w.reason).includes("OAuth token expired"),
        ),
      );
      assert.match(warning.message, /bb spec-harness cascade upsert/);
      assert.match(warning.message, /bb spec-harness doctor/);
      assert.ok(
        started.events.some((e) => e.kind === "project.gates_unconfigured_hint"),
      );
    } finally {
      env.runtime.dispose();
      env.db.close();
    }
  });
});
