import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  DEFAULT_EFFICIENCY_CONFIG,
  DEFAULT_FAILOVER_POLICY,
  DEFAULT_GLOBAL_SETTINGS,
  EFFICIENCY_PRESETS,
  type GlobalSettings,
  type ModelCandidate,
  type RunRecord,
  getDisplayedTrackStages,
} from "../lib/schemas.ts";
import registerPlugin from "../server.ts";
import { registerSpecHarnessCli } from "../server/cli-spec.ts";
import {
  SPEC_HARNESS_MIGRATIONS,
  createSpecHarnessStore,
} from "../server/db.ts";
import {
  clampRunOptionsAgainstSafetyFloor,
  evaluateE3UpgradeRatchet,
  sanitizeAndClampEphemeralProfile,
} from "../server/ephemeral-workflow.ts";
import { planFailover } from "../server/failover.ts";
import {
  decodeHarnessMentionId,
  encodeHarnessMentionId,
} from "../server/mention-provider.ts";
import { selectModelCandidate } from "../server/model-router.ts";
import { executeOperatorAction } from "../server/operator-actions.ts";
import { createSpecHarnessRuntime } from "../server/runtime.ts";
import { computeReadyWaveFrontier } from "../server/wave-dag.ts";

function makeCandidate(
  id: string,
  providerId: string,
  model: string,
  quotaPoolKey?: string,
): ModelCandidate {
  return {
    id,
    providerId,
    model,
    enabled: true,
    ...(quotaPoolKey ? { quotaPoolKey } : {}),
  };
}

function createDynamicTestEnv(options?: {
  readonly readDiffResult?: Record<string, unknown>;
  readonly antiGoodhartResult?: Record<string, unknown>;
  readonly cleanupWorktreeOk?: boolean;
  readonly workerStrongCascade?: readonly ModelCandidate[];
  readonly remediationCascade?: readonly ModelCandidate[];
}) {
  const db = new DatabaseSync(":memory:");
  for (const sql of SPEC_HARNESS_MIGRATIONS) db.exec(sql);
  const store = createSpecHarnessStore(db);

  let spawnCounter = 0;
  const sends: Array<Record<string, unknown>> = [];
  const spawns: Array<Record<string, unknown>> = [];
  const stops: string[] = [];
  const hostCalls: Array<{ method: string; input: Record<string, unknown> }> = [];

  let currentDiffResult: Record<string, unknown> = options?.readDiffResult ?? {
    baseSha: "sha_base_0001",
    headSha: "sha_base_0001",
    stat: "src/app.ts | 12 ++++\n",
    statusShort: " M src/app.ts",
    unifiedDiff: "diff --git a/src/app.ts b/src/app.ts\n+export const ok = true;\n",
    truncated: false,
    changedFiles: ["src/app.ts"],
    deletedFiles: [],
    untrackedFiles: [],
    addedLines: 12,
    deletedLines: 0,
    baseRefInvalid: false,
    lineMetricsIncomplete: false,
  };

  let currentAntiGoodhartResult: Record<string, unknown> = options?.antiGoodhartResult ?? {
    passed: true,
    scannedFiles: 1,
    violations: [],
    ranAt: Date.now(),
  };

  let cleanupWorktreeOk = options?.cleanupWorktreeOk ?? true;
  let restoreScopedOk = true;
  let failNextThreadSend = false;

  const bb = {
    storage: {
      database: () => db,
      migrate: () => {},
    },
    events: { on: () => {} },
    realtime: { publish: () => {} },
    agents: { configure: () => {}, registerTool: () => {} },
    rpc: { register: () => {} },
    cli: { register: () => {} },
    hosts: {
      experimental_client: () => ({
        experimental_onSignal: () => () => {},
        async call(method: string, input: Record<string, unknown> = {}) {
          hostCalls.push({ method, input });
          switch (method) {
            case "resolveProjectWorkspace":
            case "inspectWorkspace":
              return {
                cwd: "/repos/acme-app",
                isGit: true,
                normalizedRemote: "github.com/example/acme-app",
                commonDir: "/repos/acme-app/.git",
                headSha: "sha_base_0001",
                branch: "main",
                branchName: "main",
                openspecDetected: true,
                openspecCliAvailable: true,
                openspecRoot: "/tmp/specs/acme-app/openspec",
                specLocation: "external_managed",
                isExternalSpec: true,
              };
            case "listLocalOpenSpecChanges":
            case "listOpenSpecChanges":
              return {
                openspecExists: true,
                openspecRoot: "/tmp/specs/acme-app/openspec",
                specLocation: "external_managed",
                isExternalSpec: true,
                changes: [
                  {
                    id: "dyn-change",
                    title: "Dynamic Workflow Change",
                    path: "/tmp/specs/acme-app/openspec/changes/dyn-change",
                    source: "local",
                    hasProposal: true,
                    hasDesign: true,
                    hasSpecs: false,
                    hasTasks: true,
                    tasksTotal: 2,
                    tasksCompleted: 0,
                    taskItems: ["Implement core lock", "Wire API handler"],
                  },
                ],
              };
            case "listHoldouts":
              return { slots: [] };
            case "captureTreeFingerprint":
              return {
                isGit: true,
                branch: "main",
                headSha: "sha_base_0001",
                statusHash: "fp_clean_v1",
                diffHash: "fp_clean_v1",
                combinedHash: "fp_clean_v1",
                dirtyCount: 0,
                capturedAt: Date.now(),
              };
            case "createCheckpoint":
              return {
                ok: true,
                headSha: "sha_base_0001",
                stashTreeSha: "stash_tree_1",
                branchName: "main",
                untrackedFiles: [],
                untrackedHashes: {},
                error: null,
              };
            case "restoreScopedFiles":
              return restoreScopedOk
                ? {
                    ok: true,
                    restoredFiles: ["src/core.ts"],
                    removedUntrackedFiles: [],
                    error: null,
                  }
                : {
                    ok: false,
                    restoredFiles: [],
                    removedUntrackedFiles: [],
                    error: "simulated restore failure",
                  };
            case "cleanupSliceWorktree":
              return cleanupWorktreeOk
                ? { ok: true, removed: true, retainedReason: null }
                : { ok: false, removed: false, retainedReason: "dirty worktree refuses non-forced cleanup" };
            case "prepareAndReverseMergeSlice":
              return {
                ok: true,
                sliceHeadSha: "sha_slice_1",
                integrationHeadSha: "sha_base_0001",
                hasConflicts: false,
                conflictFiles: [],
                error: null,
              };
            case "mergeSliceIntoIntegration":
              return { ok: true, mergedSha: "sha_merged_1", conflicted: false, error: null };
            case "runGates":
              return {
                kind: String(input.kind ?? "fast"),
                passed: true,
                treeTampered: false,
                beforeFingerprint: null,
                afterFingerprint: null,
                results: [],
                ranAt: Date.now(),
              };
            case "scanAntiGoodhart":
              return currentAntiGoodhartResult;
            case "readDiff":
              return currentDiffResult;
            case "validateOpenSpec":
            case "archiveOpenSpec":
              return {
                passed: true,
                exitCode: 0,
                output: "Archived cleanly",
                openspecRoot: "/tmp/specs/acme-app/openspec",
                archivePath: "/tmp/specs/acme-app/openspec/changes/archive/dyn-change",
                isExternalSpec: true,
              };
            case "checkCommitReady":
              return { ok: true, error: null };
            case "localCommit":
              return {
                ok: true,
                commitSha: "sha_commit_done1",
                squashed: false,
                error: null,
              };
            default:
              return {};
          }
        },
      }),
    },
    sdk: {
      hosts: {
        list: async () => [{ id: "host_local", lifecycle: { phase: "active" } }],
      },
      projects: {
        list: async () => [
          {
            id: "proj_sample01",
            name: "acme-app",
            sources: [{ isDefault: true, hostId: "host_local", path: "/repos/acme-app" }],
          },
        ],
        get: async () => ({
          id: "proj_sample01",
          name: "acme-app",
          gitRemoteUrl: "https://github.com/example/acme-app.git",
          sources: [{ isDefault: true, hostId: "host_local", path: "/repos/acme-app" }],
        }),
      },
      environments: {
        list: async () => [
          {
            id: "env_1",
            projectId: "proj_sample01",
            hostId: "host_local",
            path: "/repos/acme-app",
          },
        ],
        get: async () => ({
          id: "env_1",
          projectId: "proj_sample01",
          hostId: "host_local",
          path: "/repos/acme-app",
        }),
      },
      providers: { list: async () => [] },
      threads: {
        spawn: async (args: Record<string, unknown>) => {
          spawnCounter += 1;
          const id = `thr_spawn_${spawnCounter}`;
          spawns.push({ id, ...args });
          return { id, status: "active", updatedAt: Date.now() };
        },
        get: async (args: { threadId: string }) => ({
          id: args.threadId,
          status: "idle",
          updatedAt: Date.now(),
          projectId: "proj_sample01",
          originKind: null,
          deletedAt: null,
          archivedAt: null,
          parentThreadId: null,
          sourceThreadId: null,
        }),
        getPluginMetadata: async () => null,
        experimental_listAncestors: async (args: { threadIds: string[] }) => ({
          threads: args.threadIds.map((tid) => ({ threadId: tid, ancestorIds: [] })),
        }),
        send: async (args: Record<string, unknown>) => {
          if (failNextThreadSend) {
            failNextThreadSend = false;
            throw new Error("simulated thread send failure");
          }
          sends.push(args);
          return { ok: true };
        },
        stop: async (args: { threadId: string }) => {
          stops.push(args.threadId);
          return { ok: true };
        },
        experimental_headState: async () => ({}),
      },
    },
  } as unknown as BbPluginApi;

  const settings: GlobalSettings = {
    ...DEFAULT_GLOBAL_SETTINGS,
    bindOriginParentThread: true,
    parentMilestoneNotifications: "milestones",
    antiGoodhart: {
      ...DEFAULT_GLOBAL_SETTINGS.antiGoodhart,
      protectedGlobs: [".env", "infra/**"],
    },
    cascades: {
      ...DEFAULT_GLOBAL_SETTINGS.cascades,
      plan: [makeCandidate("plan_1", "prov-a", "model-plan-pro", "vendor-a")],
      worker: [makeCandidate("wrk_std_1", "prov-b", "model-worker-fast", "vendor-b")],
      worker_strong: options?.workerStrongCascade
        ? [...options.workerStrongCascade]
        : [makeCandidate("wrk_str_1", "prov-a", "model-worker-strong", "vendor-a")],
      remediation: options?.remediationCascade
        ? [...options.remediationCascade]
        : [makeCandidate("rem_1", "prov-a", "model-remediation-strong", "vendor-a")],
      diff_review: [
        makeCandidate("rev_1", "prov-c", "model-review-c", "vendor-c"),
        makeCandidate("rev_2", "prov-d", "model-review-d", "vendor-d"),
      ],
      spec_review: [makeCandidate("sr_1", "prov-a", "model-sr", "vendor-a")],
      simplify: [makeCandidate("simp_1", "prov-b", "model-simp", "vendor-b")],
    },
  };
  store.saveSettings(settings);

  const runtime = createSpecHarnessRuntime({
    bb,
    store,
    parentNoticeRetryDelayMs: 0,
  });

  return {
    db,
    bb,
    store,
    runtime,
    spawns,
    sends,
    stops,
    hostCalls,
    setReadDiffResult(next: Record<string, unknown>) {
      currentDiffResult = next;
    },
    setAntiGoodhartResult(next: Record<string, unknown>) {
      currentAntiGoodhartResult = next;
    },
    setCleanupWorktreeOk(ok: boolean) {
      cleanupWorktreeOk = ok;
    },
    setRestoreScopedOk(ok: boolean) {
      restoreScopedOk = ok;
    },
    setFailNextThreadSend(fail: boolean) {
      failNextThreadSend = fail;
    },
  };
}

describe("M1: Ephemeral Workflow Profile & Numeric Range Bounds", () => {
  it("preserves lead/operator workflow choices, bounds numeric knobs, and protects explicit strict runs against agent downgrades", () => {
    const now = Date.now();
    // high_risk_arch respects caller/lead profileOverrides without forced clamping
    const highRiskWithOverrides = sanitizeAndClampEphemeralProfile({
      input: {
        difficultyTier: "high_risk_arch",
        difficultySignals: ["auth migration", "cross-module state lock"],
        rationale: "High risk architectural migration",
        profileOverrides: {
          track: "lite",
          parallelReviewers: 1,
          parallelIsolation: "in_place",
          efficiency: {
            runWaveVerifyCommands: false,
            outOfScopeReviewMode: "review_panel",
            parentDeliverySignOff: "off",
            parentMilestoneReviewMode: "off",
          },
        },
      },
      source: "plan_agent",
      entryMode: "auto",
      currentTrack: "standard",
      allowTrackChange: true,
      now,
    });

    assert.equal(highRiskWithOverrides.nextTrack, "standard");
    assert.equal(highRiskWithOverrides.profile.profileOverrides.parallelReviewers, 1);
    assert.equal(highRiskWithOverrides.profile.profileOverrides.parallelIsolation, "in_place");
    assert.equal(highRiskWithOverrides.profile.profileOverrides.efficiency?.runWaveVerifyCommands, false);
    assert.equal(
      highRiskWithOverrides.profile.profileOverrides.efficiency?.outOfScopeReviewMode,
      "review_panel",
    );
    assert.equal(
      highRiskWithOverrides.profile.profileOverrides.efficiency?.parentDeliverySignOff,
      "off",
    );
    assert.equal(
      highRiskWithOverrides.profile.profileOverrides.efficiency?.parentMilestoneReviewMode,
      "off",
    );

    // Explicit strict run cannot be downgraded by plan_agent or parent_chat, while efficiency overrides stay un-clamped
    const strictProtected = sanitizeAndClampEphemeralProfile({
      input: {
        difficultyTier: "focused",
        difficultySignals: ["small change"],
        rationale: "Attempt downgrade",
        profileOverrides: {
          track: "lite",
          parallelReviewers: 1,
          efficiency: { parentDeliverySignOff: "off" },
        },
      },
      source: "plan_agent",
      entryMode: "explicit",
      currentTrack: "strict",
      allowTrackChange: true,
      now,
    });

    assert.equal(strictProtected.nextTrack, "strict");
    assert.equal(strictProtected.profile.profileOverrides.parallelReviewers, 1);
    assert.equal(
      strictProtected.profile.profileOverrides.efficiency?.parentDeliverySignOff,
      "off",
    );
    assert.ok(strictProtected.profile.floorClamps.some((c) => c.includes("cannot be downgraded")));

    // Auto entrypoint defaults track from difficultyTier and flags trivial_direct
    const autoTrivial = sanitizeAndClampEphemeralProfile({
      input: {
        difficultyTier: "trivial_direct",
        difficultySignals: ["1 file typo fix"],
        rationale: "Trivial 1-file edit",
      },
      source: "plan_agent",
      entryMode: "auto",
      currentTrack: "standard",
      allowTrackChange: true,
      now,
    });
    assert.equal(autoTrivial.nextTrack, "lite");
    assert.equal(autoTrivial.profile.recommendedDirectEdit, true);
  });

  it("evaluates E3 signals as advisory-only (records ratchets[] without mutating optionsOverride)", () => {
    const now = Date.now();
    // 1. diff_size_exceeded records advisory entry idempotently and never mutates optionsOverride
    const diffRes = evaluateE3UpgradeRatchet({
      trigger: "diff_size_exceeded",
      reason: "7 files / 310 lines",
      currentTrack: "lite",
      existingProfile: null,
      existingOptionsOverride: { parallelReviewers: 1 },
      effectiveFailover: { ...DEFAULT_FAILOVER_POLICY, parallelReviewers: 1 },
      effectiveEfficiency: { ...DEFAULT_EFFICIENCY_CONFIG, parentDeliverySignOff: "non_lite" },
      changedFilesCount: 7,
      changedLinesCount: 310,
      now,
    });
    assert.equal(diffRes.triggered, true);
    assert.equal(diffRes.nextOptionsOverride?.parallelReviewers, 1);
    assert.equal(diffRes.nextOptionsOverride?.efficiency, undefined);
    assert.equal(diffRes.nextProfile?.ratchets.length, 1);
    assert.ok(diffRes.appliedChanges[0]?.startsWith("advisory:"));

    // Re-running same trigger is idempotent
    const diffRepeat = evaluateE3UpgradeRatchet({
      trigger: "diff_size_exceeded",
      reason: "7 files / 310 lines again",
      currentTrack: "lite",
      existingProfile: diffRes.nextProfile,
      existingOptionsOverride: diffRes.nextOptionsOverride,
      effectiveFailover: { ...DEFAULT_FAILOVER_POLICY, parallelReviewers: 1 },
      effectiveEfficiency: { ...DEFAULT_EFFICIENCY_CONFIG, parentDeliverySignOff: "non_lite" },
      changedFilesCount: 7,
      changedLinesCount: 310,
      now: now + 1000,
    });
    assert.equal(diffRepeat.triggered, false);

    // 2. Large diff on standard does NOT force simplifyPolicy -> always
    const stdSimp = evaluateE3UpgradeRatchet({
      trigger: "diff_size_exceeded",
      reason: "9 files / 460 lines",
      currentTrack: "standard",
      existingProfile: null,
      existingOptionsOverride: { efficiency: { simplifyPolicy: "off" } },
      effectiveFailover: { ...DEFAULT_FAILOVER_POLICY, parallelReviewers: 2 },
      effectiveEfficiency: { ...DEFAULT_EFFICIENCY_CONFIG, simplifyPolicy: "off" },
      changedFilesCount: 9,
      changedLinesCount: 460,
      now,
    });
    assert.equal(stdSimp.triggered, true);
    assert.equal(stdSimp.nextOptionsOverride?.efficiency?.simplifyPolicy, "off");

    // 3. p0_finding_detected records advisory without mutating reviewReverifyPanelMode / parallelReviewers
    const p0Res = evaluateE3UpgradeRatchet({
      trigger: "p0_finding_detected",
      reason: "P0 race condition",
      currentTrack: "standard",
      existingProfile: null,
      existingOptionsOverride: {
        parallelReviewers: 1,
        efficiency: { reviewReverifyPanelMode: "single_primary", parentDeliverySignOff: "off" },
      },
      effectiveFailover: { ...DEFAULT_FAILOVER_POLICY, parallelReviewers: 1 },
      effectiveEfficiency: {
        ...DEFAULT_EFFICIENCY_CONFIG,
        reviewReverifyPanelMode: "single_primary",
        parentDeliverySignOff: "off",
      },
      now,
    });
    assert.equal(p0Res.triggered, true);
    assert.equal(p0Res.nextOptionsOverride?.parallelReviewers, 1);
    assert.equal(p0Res.nextOptionsOverride?.efficiency?.reviewReverifyPanelMode, "single_primary");
    assert.equal(p0Res.nextOptionsOverride?.efficiency?.parentDeliverySignOff, "off");
  });
});

describe("M1 + M2: Unified Auto Entrypoint, Per-Wave worker_strong Tiering & Compaction Escalation", () => {
  it("runs entryMode=auto -> plan ephemeralProfile -> single approval -> worker_strong then auto de-escalates to worker", async () => {
    const env = createDynamicTestEnv();
    const started = await env.runtime.startRun({
      bbProjectId: "proj_sample01",
      changeId: "dyn-change",
      entryMode: "auto",
      originThreadId: "thr_origin_main",
      autoApprovePlan: false,
    });
    assert.equal(started.run.entryMode, "auto");
    assert.equal(started.run.stage, "plan");
    assert.equal(started.run.track, "standard");
    assert.equal(started.run.handoffCount, 1);

    const planThreadId = started.run.activeThreadId;
    assert.ok(planThreadId);

    const submitted = await env.runtime.submitPlan({
      runId: started.run.id,
      callerThreadId: planThreadId,
      plan: {
        summary: "Split lock core (strong) from thin API handler (standard)",
        ephemeralProfile: {
          difficultyTier: "multi_module",
          difficultySignals: ["async mutex core", "2 modules"],
          rationale: "Core lock merits strong worker; handler stays fast worker.",
          profileOverrides: {
            track: "standard",
            parallelReviewers: 2,
          },
        },
        waves: [
          {
            waveKey: "w1",
            title: "Core mutex lock engine",
            dependsOn: [],
            executionMode: "serial",
            maxConcurrency: 1,
            taskItems: ["Implement lock state transitions"],
            allowedScope: ["src/core.ts"],
            exemplars: [],
            negativeCases: ["Concurrent lock contention"],
            verifyCommands: [],
            workerTier: "strong",
            shapeReason: "Multi-actor concurrency invariant",
          },
          {
            waveKey: "w2",
            title: "Thin API route wiring",
            dependsOn: ["w1"],
            executionMode: "serial",
            maxConcurrency: 1,
            taskItems: ["Expose HTTP endpoint"],
            allowedScope: ["src/api.ts"],
            exemplars: [],
            negativeCases: [],
            verifyCommands: [],
            workerTier: "standard",
            shapeReason: "Mechanical CRUD route wiring",
          },
        ],
      },
    });

    assert.equal(submitted.run.status, "waiting_approval");
    assert.equal(submitted.run.ephemeralProfile?.difficultyTier, "multi_module");
    assert.equal(submitted.waves[0]?.workerTier, "strong");
    assert.equal(submitted.waves[1]?.workerTier, "standard");

    // Parent notification should carry ephemeral profile summary & /strong marker
    await env.runtime.flushParentNotifications();
    const planNotice = env.sends.find(
      (s) => s.threadId === "thr_origin_main" && JSON.stringify(s.input ?? "").includes("Wave DAG 待审批"),
    );
    assert.ok(planNotice, "expected plan approval notification to origin parent thread");
    const planNoticeJson = JSON.stringify(planNotice.input ?? "");
    assert.ok(planNoticeJson.includes("Ephemeral Profile"));
    assert.ok(planNoticeJson.includes("/strong"));

    // Approve plan via trusted BB UI RPC with optional operator ephemeralProfile override (maxReviewRounds: 4)
    const approved = await env.runtime.approvePlan({
      runId: started.run.id,
      note: "Looks good",
      callerSource: "human_ui",
      ephemeralProfile: {
        difficultyTier: "multi_module",
        difficultySignals: ["operator verified"],
        rationale: "Keep standard track with 4 max review rounds",
        profileOverrides: {
          track: "standard",
          parallelReviewers: 2,
          maxReviewRounds: 4,
        },
      },
    });
    assert.equal(approved.run.stage, "waves");
    assert.equal(approved.run.ephemeralProfile?.source, "operator_override");
    assert.equal(approved.run.optionsOverride?.maxReviewRounds, 4);

    // Wave 1 (workerTier=strong) MUST spawn using cascades.worker_strong
    const w1Spawn = env.spawns.find((s) => s.id === approved.waves[0]?.threadId);
    assert.ok(w1Spawn);
    assert.equal(w1Spawn.model, "model-worker-strong");

    // Submit Wave 1 -> Fast Gate + Diff Guard pass -> Wave 2 (workerTier=standard) dispatches
    const afterW1 = await env.runtime.submitWave({
      runId: started.run.id,
      callerThreadId: approved.waves[0]?.threadId ?? undefined,
      summary: "Implemented lock engine",
    });
    assert.equal(afterW1.waves[0]?.status, "passed");
    assert.equal(afterW1.waves[1]?.status, "running");

    // Wave 2 MUST auto de-escalate back to cascades.worker
    const w2Spawn = env.spawns.find((s) => s.id === afterW1.waves[1]?.threadId);
    assert.ok(w2Spawn);
    assert.equal(w2Spawn.model, "model-worker-fast");
    env.runtime.dispose();
  });

  it("falls back worker_strong -> remediation -> worker cleanly and compacts on same-provider strong escalation", () => {
    const cascadesRemFallback = {
      ...DEFAULT_GLOBAL_SETTINGS.cascades,
      worker: [makeCandidate("w1", "prov-b", "fast-w", "vendor-b")],
      worker_strong: [],
      remediation: [makeCandidate("r1", "prov-a", "rem-strong", "vendor-a")],
    };
    const pickedRem = selectModelCandidate({
      stage: "worker_strong",
      hostId: "host_local",
      cascades: cascadesRemFallback,
      healthRecords: [],
      now: Date.now(),
    });
    assert.equal(pickedRem.candidate?.id, "r1");

    const cascadesWorkerFallback = {
      ...DEFAULT_GLOBAL_SETTINGS.cascades,
      worker: [makeCandidate("w1", "prov-b", "fast-w", "vendor-b")],
      worker_strong: [],
      remediation: [],
    };
    const pickedWorker = selectModelCandidate({
      stage: "worker_strong",
      hostId: "host_local",
      cascades: cascadesWorkerFallback,
      healthRecords: [],
      now: Date.now(),
    });
    assert.equal(pickedWorker.candidate?.id, "w1");

    // Compaction-aligned escalation when switching same-provider model on worker_strong
    const sameProvStrong = [
      makeCandidate("s1", "prov-a", "model-mid", "pool-mid"),
      makeCandidate("s2", "prov-a", "model-top", "pool-top"),
    ];
    const now = Date.now();
    const dummyRun: RunRecord = {
      id: "run_fp1",
      projectKey: "gitdir_sample0001",
      projectName: "acme-app",
      bbProjectId: "proj_sample01",
      environmentId: "env_1",
      environmentPath: "/repos/acme-app",
      hostId: "host_local",
      openspecRoot: null,
      specLocation: null,
      changeId: "dyn-change",
      title: "Test",
      track: "standard",
      entryMode: "auto",
      stage: "waves",
      status: "waiting_agent",
      baseSha: "sha_1",
      currentWaveIndex: 0,
      activeThreadId: "thr_s1",
      originThreadId: null,
      lastParentNoticeKey: null,
      activeModelStage: "worker_strong",
      activeCandidateId: "s1",
      activeProviderId: "prov-a",
      activeModel: "model-mid",
      lastWorkerProviderId: "prov-a",
      lastWorkerModel: "model-mid",
      reviewPreFingerprint: null,
      reviewRound: 0,
      premiseStrikes: 0,
      lastPremiseHash: null,
      tokensUsed: 10_000,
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
      ephemeralProfile: null,
      handoffCount: 1,
      startedAt: now - 30_000,
      updatedAt: now,
      completedAt: null,
    };

    const planStrong = planFailover({
      run: dummyRun,
      stage: "worker_strong",
      currentCandidate: sameProvStrong[0] ?? null,
      signal: {
        threadId: "thr_s1",
        errorMessage: "429 rate limit exceeded",
        inputAccepted: false,
        attemptNumber: 1,
      },
      cascades: {
        ...DEFAULT_GLOBAL_SETTINGS.cascades,
        worker_strong: sameProvStrong,
      },
      healthRecords: [],
      policy: DEFAULT_FAILOVER_POLICY,
      attemptedCandidateIds: new Set(["s1"]),
      now,
    });
    assert.equal(planStrong.action, "switch_same_provider_same_thread");
    if (planStrong.action === "switch_same_provider_same_thread") {
      assert.equal(planStrong.compactFirst, true);
      assert.equal(planStrong.toCandidate.id, "s2");
    }
  });
});

describe("M1 + M2: Runtime E3 Diff-Size Ratchet & Handoff Cliff Isolation", () => {
  it("upgrades focused/lite auto run from 1 -> 2 reviewers BEFORE Round 1 review when diff exceeds threshold", async () => {
    const env = createDynamicTestEnv({
      readDiffResult: {
        baseSha: "sha_base_0001",
        headSha: "sha_base_0001",
        stat: "7 files changed, 310 insertions(+)",
        statusShort: " M src/a.ts",
        unifiedDiff: "diff --git a/src/a.ts b/src/a.ts\n+const x = 1;\n",
        truncated: false,
        changedFiles: [
          "src/a.ts",
          "src/b.ts",
          "src/c.ts",
          "src/d.ts",
          "src/e.ts",
          "src/f.ts",
          "src/g.ts",
        ],
        deletedFiles: [],
        untrackedFiles: [],
        addedLines: 310,
        deletedLines: 0,
        baseRefInvalid: false,
        lineMetricsIncomplete: false,
      },
    });

    const started = await env.runtime.startRun({
      bbProjectId: "proj_sample01",
      changeId: "dyn-change",
      entryMode: "auto",
      autoApprovePlan: true,
      ephemeralProfile: {
        difficultyTier: "focused",
        difficultySignals: ["looks like 2 files"],
        rationale: "Optimistically start on focused/lite",
        profileOverrides: {
          track: "lite",
          parallelReviewers: 1,
          efficiency: { parentDeliverySignOff: "non_lite" },
        },
      },
      waves: [
        {
          waveKey: "w1",
          title: "Focused implementation",
          taskItems: ["Implement change"],
          allowedScope: ["src/**"],
        },
      ],
    });
    assert.equal(started.run.track, "lite");
    assert.equal(started.run.stage, "waves");
    assert.equal(started.run.optionsOverride?.parallelReviewers, 1);

    const w1Thread = started.waves[0]?.threadId;
    assert.ok(w1Thread);

    // Submit w1 -> Fast Gate + Diff Guard pass -> enters review -> E3 diff_size_exceeded records advisory WITHOUT mutating optionsOverride
    const afterSubmit = await env.runtime.submitWave({
      runId: started.run.id,
      callerThreadId: w1Thread,
      summary: "Done",
    });
    assert.equal(afterSubmit.run.stage, "review");
    assert.equal(afterSubmit.run.optionsOverride?.parallelReviewers, 1);
    assert.equal(afterSubmit.run.optionsOverride?.efficiency?.parentDeliverySignOff, "non_lite");
    assert.ok(
      afterSubmit.run.ephemeralProfile?.ratchets.some((r) => r.trigger === "diff_size_exceeded"),
    );
    assert.equal(afterSubmit.reviewVotes.length, 1);
    env.runtime.dispose();
  });

  it("does NOT silently mutate explicit non-ephemeral lite runs on large diffs, while still emitting handoff cliff warning once", async () => {
    const env = createDynamicTestEnv({
      readDiffResult: {
        baseSha: "sha_base_0001",
        headSha: "sha_base_0001",
        stat: "7 files changed, 310 insertions(+)",
        statusShort: " M src/a.ts",
        unifiedDiff: "diff --git a/src/a.ts b/src/a.ts\n+const x = 1;\n",
        truncated: false,
        changedFiles: [
          "src/a.ts",
          "src/b.ts",
          "src/c.ts",
          "src/d.ts",
          "src/e.ts",
          "src/f.ts",
          "src/g.ts",
        ],
        deletedFiles: [],
        untrackedFiles: [],
        addedLines: 310,
        deletedLines: 0,
        baseRefInvalid: false,
        lineMetricsIncomplete: false,
      },
    });

    const started = await env.runtime.startRun({
      bbProjectId: "proj_sample01",
      changeId: "dyn-change",
      track: "lite",
      waves: [
        {
          waveKey: "w1",
          title: "Explicit lite wave",
          taskItems: ["Implement"],
          allowedScope: ["src/**"],
        },
      ],
    });
    assert.equal(started.run.entryMode, "explicit");
    assert.equal(started.run.ephemeralProfile, null);

    // Pre-bump handoffCount to 4 so the review spawn hits threshold 5
    const curRun = env.store.getRun(started.run.id);
    assert.ok(curRun);
    env.store.updateRun({ ...curRun, handoffCount: 4 });

    const afterSubmit = await env.runtime.submitWave({
      runId: started.run.id,
      callerThreadId: started.waves[0]?.threadId ?? undefined,
      summary: "Done",
    });
    assert.equal(afterSubmit.run.stage, "review");
    // Explicit lite run must NOT have its parallelReviewers silently ratcheted
    assert.equal(afterSubmit.run.ephemeralProfile, null);
    assert.equal(afterSubmit.reviewVotes.length, 1);
    assert.equal(afterSubmit.run.handoffCount, 5);

    const cliffEvents = afterSubmit.events.filter((e) => e.kind === "handoff.cliff_warning");
    assert.equal(cliffEvents.length, 1);
    env.runtime.dispose();
  });
});

describe("M2: 2-Strike Diagnostic Slice Replan (wave.replan_slice) & Zero-Trust", () => {
  it("enforces Fail-Closed guards, supports in-place tier escalation + shapeReason clear, and preserves checkpointId", async () => {
    const env = createDynamicTestEnv();
    const started = await env.runtime.startRun({
      bbProjectId: "proj_sample01",
      changeId: "dyn-change",
      track: "standard",
      skipPlan: true,
      waves: [
        {
          waveKey: "w1",
          title: "Core worker slice",
          taskItems: ["Write parser"],
          allowedScope: ["src/parser.ts"],
        },
        {
          waveKey: "w2",
          title: "Downstream consumer",
          dependsOn: ["w1"],
          taskItems: ["Use parser"],
          allowedScope: ["src/consumer.ts"],
        },
      ],
    });

    const w1 = started.waves[0];
    assert.ok(w1);
    // Reject replan on running wave
    await assert.rejects(
      () =>
        env.runtime.replanWaveSlice({
          runId: started.run.id,
          waveKey: "w1",
          diagnosis: "Parser keeps failing on nested syntax",
          workerTier: "strong",
        }),
      /status "running"/,
    );

    // Simulate failed wave with checkpoint + active remediation thread + 2 premiseStrikes
    const origCp = w1.checkpointId ?? "cp_orig_01";
    env.store.upsertWave({
      ...w1,
      status: "failed",
      checkpointId: origCp,
      isolationMode: "serial",
      threadId: null,
    });
    const runRec = env.store.getRun(started.run.id);
    assert.ok(runRec);
    env.store.updateRun({
      ...runRec,
      stage: "remediation",
      status: "waiting_agent",
      activeThreadId: "thr_remed_stray",
      premiseStrikes: 2,
      lastPremiseHash: "hash_x",
      blockedReason: "2-strike breaker",
    });

    // Reject short diagnosis
    await assert.rejects(
      () =>
        env.runtime.replanWaveSlice({
          runId: started.run.id,
          waveKey: "w1",
          diagnosis: "too short",
          workerTier: "strong",
        }),
      /diagnosis/,
    );

    // Reject no-op replan (no revision fields and no splitIntoWaves)
    await assert.rejects(
      () =>
        env.runtime.replanWaveSlice({
          runId: started.run.id,
          waveKey: "w1",
          diagnosis: "Concrete diagnosis without any revision fields at all",
        }),
      /at least one revision field/,
    );

    // Reject protected glob path
    await assert.rejects(
      () =>
        env.runtime.replanWaveSlice({
          runId: started.run.id,
          waveKey: "w1",
          diagnosis: "Try expanding scope into protected lockfile path",
          allowedScope: [".env"],
        }),
      /protected path/,
    );

    // Execute valid in-place replan with autoDispatch=false first to verify status=paused + stops stray thread
    const pausedReplan = await env.runtime.replanWaveSlice({
      runId: started.run.id,
      waveKey: "w1",
      diagnosis: "Recursive grammar requires strong reasoning tier and narrowed parser brief",
      workerTier: "strong",
      shapeReason: "Recursive descent parser invariant",
      taskItems: ["Rewrite parser using explicit token lookahead"],
      autoDispatch: false,
    });
    assert.ok(env.stops.includes("thr_remed_stray"));
    assert.equal(pausedReplan.run.stage, "waves");
    assert.equal(pausedReplan.run.status, "paused");
    assert.equal(pausedReplan.run.premiseStrikes, 0);
    assert.equal(pausedReplan.waves[0]?.workerTier, "strong");
    assert.equal(pausedReplan.waves[0]?.shapeReason, "Recursive descent parser invariant");
    assert.equal(pausedReplan.waves[0]?.replanCount, 1);
    assert.equal(pausedReplan.waves[0]?.checkpointId, origCp);
    assert.ok(
      pausedReplan.settledDecisions.some((d) => d.topic.includes("Slice Replan (w1)")),
    );

    // Second in-place replan clearing shapeReason: null and auto-dispatching strong worker
    const dispatched = await env.runtime.replanWaveSlice({
      runId: started.run.id,
      waveKey: "w1",
      diagnosis: "Cleared shape note and dispatching strong worker now",
      shapeReason: null,
      autoDispatch: true,
    });
    assert.equal(dispatched.waves[0]?.shapeReason, null);
    assert.equal(dispatched.waves[0]?.replanCount, 2);
    assert.equal(dispatched.waves[0]?.status, "running");
    const w1StrongSpawn = env.spawns.find((s) => s.id === dispatched.waves[0]?.threadId);
    assert.equal(w1StrongSpawn?.model, "model-worker-strong");
    env.runtime.dispose();
  });

  it("splits a failed wave into 2 smaller waves, rewires downstream dependsOn, and isolates downstream checkpointId", async () => {
    const env = createDynamicTestEnv();
    const started = await env.runtime.startRun({
      bbProjectId: "proj_sample01",
      changeId: "dyn-change",
      track: "standard",
      skipPlan: true,
      waves: [
        {
          waveKey: "w1",
          title: "Foundation types",
          taskItems: ["Add shared types"],
          allowedScope: ["src/types.ts"],
        },
        {
          waveKey: "w2",
          title: "Oversized feature wave",
          dependsOn: ["w1"],
          taskItems: ["Implement state + UI together"],
          allowedScope: ["src/state.ts", "src/ui.ts"],
        },
        {
          waveKey: "w3",
          title: "Final integration test",
          dependsOn: ["w2"],
          taskItems: ["Run integration check"],
          allowedScope: ["src/e2e.test.ts"],
        },
      ],
    });

    // Mark w1 passed, w2 failed with checkpoint cp_w2
    const [w1, w2] = started.waves;
    assert.ok(w1 && w2);
    env.store.upsertWave({ ...w1, status: "passed", threadId: null });
    env.store.upsertWave({
      ...w2,
      status: "failed",
      checkpointId: "cp_w2_pre",
      threadId: null,
    });

    const res = (await executeOperatorAction({
      action: "wave.replan_slice",
      params: {
        runId: started.run.id,
        waveKey: "w2",
        diagnosis:
          "Bundling state engine and UI in w2 exceeded single-slice coherence; split into sequential w2a (strong) and w2b (standard).",
        splitIntoWaves: [
          {
            waveKey: "w2a",
            title: "State engine core",
            dependsOn: [],
            executionMode: "serial",
            maxConcurrency: 1,
            taskItems: ["Implement state machine"],
            allowedScope: ["src/state.ts"],
            exemplars: [],
            negativeCases: [],
            verifyCommands: [],
            workerTier: "strong",
            shapeReason: "Stateful concurrency invariant",
          },
          {
            waveKey: "w2b",
            title: "UI wiring on top of state",
            dependsOn: ["w2a"],
            executionMode: "serial",
            maxConcurrency: 1,
            taskItems: ["Wire UI bindings"],
            allowedScope: ["src/ui.ts"],
            exemplars: [],
            negativeCases: [],
            verifyCommands: [],
            workerTier: "standard",
          },
        ],
      },
      ctx: {
        bb: env.bb,
        runtime: env.runtime,
        projectId: "proj_sample01",
        threadId: "thr_origin_main",
      },
    })) as { ok?: boolean };
    assert.equal(res.ok, true);

    const detail = await env.runtime.getRunDetail(started.run.id);
    const keys = detail.waves.map((w) => w.waveKey);
    assert.deepEqual(keys, ["w1", "w2a", "w2b", "w3"]);

    const w2a = detail.waves.find((w) => w.waveKey === "w2a");
    const w2b = detail.waves.find((w) => w.waveKey === "w2b");
    const w3 = detail.waves.find((w) => w.waveKey === "w3");
    assert.ok(w2a && w2b && w3);

    // w2a inherits w2's upstream dependsOn (["w1"]) and pre-wave checkpointId ("cp_w2_pre")
    assert.deepEqual(w2a.dependsOn, ["w1"]);
    assert.equal(w2a.checkpointId, "cp_w2_pre");
    assert.equal(w2a.workerTier, "strong");
    assert.equal(w2a.status, "running");

    // w2b depends on w2a and MUST NOT inherit w2's old checkpointId (captures fresh checkpoint after w2a)
    assert.deepEqual(w2b.dependsOn, ["w2a"]);
    assert.equal(w2b.checkpointId, null);
    assert.equal(w2b.workerTier, "standard");

    // Downstream w3 automatically rewired from ["w2"] -> ["w2b"]
    assert.deepEqual(w3.dependsOn, ["w2b"]);
    env.runtime.dispose();
  });

  it("blocks managed threads from calling wave.replan_slice via Tool or CLI (Zero-Trust) and supports flow:auto mention", async () => {
    // Mention round-trip for flow:auto
    assert.equal(encodeHarnessMentionId({ kind: "flow", track: "auto" }), "flow:auto");
    assert.deepEqual(decodeHarnessMentionId("flow:auto"), { kind: "flow", track: "auto" });

    // Full plugin registration Zero-Trust check on wave.replan_slice
    const db = new DatabaseSync(":memory:");
    const tools = new Map<
      string,
      {
        execute: (
          params: Record<string, unknown>,
          ctx: { threadId: string; projectId?: string; signal: AbortSignal },
        ) => Promise<{ content: Array<{ text?: string }>; isError?: boolean }>;
      }
    >();
    let cliRun:
      | ((
          args: string[],
          ctx: { cwd: string; projectId?: string; threadId?: string },
        ) => Promise<{ exitCode: number; stdout: string; stderr?: string }>)
      | undefined;

    const bb = {
      storage: {
        database: () => db,
        migrate: (_db: unknown, sqls: readonly string[]) => {
          for (const s of sqls) db.exec(s);
        },
      },
      events: { on: () => {} },
      realtime: { publish: () => {} },
      agents: {
        configure: () => {},
        registerTool: (def: {
          name: string;
          execute: (
            params: Record<string, unknown>,
            ctx: { threadId: string; projectId?: string; signal: AbortSignal },
          ) => Promise<{ content: Array<{ text?: string }>; isError?: boolean }>;
        }) => {
          tools.set(def.name, def);
        },
      },
      rpc: { register: () => {} },
      cli: {
        register: (def: {
          run: (
            args: string[],
            ctx: { cwd: string; projectId?: string; threadId?: string },
          ) => Promise<{ exitCode: number; stdout: string; stderr?: string }>;
        }) => {
          cliRun = def.run;
        },
      },
      ui: { registerMentionProvider: () => {} },
      onDispose: () => {},
      hosts: {
        experimental_client: () => ({
          experimental_onSignal: () => () => {},
          call: async () => ({}),
        }),
      },
      sdk: {
        hosts: { list: async () => [] },
        projects: { list: async () => [], get: async () => null },
        environments: { list: async () => [], get: async () => null },
        providers: { list: async () => [] },
        threads: {
          get: async (args: { threadId: string }) => ({
            id: args.threadId,
            projectId: "proj_sample01",
            originKind: null,
            parentThreadId: null,
            sourceThreadId: null,
          }),
          getPluginMetadata: async (args: { threadId: string }) =>
            args.threadId === "thr_managed_worker"
              ? { managed: true, runId: "run_any" }
              : null,
          experimental_listAncestors: async (args: { threadIds: string[] }) => ({
            threads: args.threadIds.map((tid) => ({ threadId: tid, ancestorIds: [] })),
          }),
        },
      },
    } as unknown as BbPluginApi;

    registerPlugin(bb);
    const callTool = tools.get("spec_harness_call");
    assert.ok(callTool);
    assert.ok(cliRun);
    const runCli = cliRun as (
      args: string[],
      ctx: { cwd: string; projectId?: string; threadId?: string },
    ) => Promise<{ exitCode: number; stdout: string; stderr?: string }>;

    const toolRes = await callTool.execute(
      {
        action: "wave.replan_slice",
        input: {
          runId: "run_any",
          waveKey: "w1",
          diagnosis: "Managed worker attempting unauthorized slice replan",
          workerTier: "strong",
        },
      },
      {
        threadId: "thr_managed_worker",
        projectId: "proj_sample01",
        signal: new AbortController().signal,
      },
    );
    assert.equal(toolRes.isError, true);
    assert.match(toolRes.content[0]?.text ?? "", /permission_denied|Zero-Trust|managed/i);

    const cliRes = await runCli(
      [
        "wave",
        "replan",
        "run_any",
        "--wave",
        "w1",
        "--diagnosis",
        "Managed worker attempting unauthorized CLI slice replan",
        "--worker-tier",
        "strong",
        "--json",
      ],
      {
        cwd: "/repos/acme-app",
        projectId: "proj_sample01",
        threadId: "thr_managed_worker",
      },
    );
    assert.notEqual(cliRes.exitCode, 0);
    assert.match(`${cliRes.stdout}\n${cliRes.stderr ?? ""}`, /Zero-Trust|managed|permission/i);
  });
});

describe("Round-1 Review Regressions (P0-1, P1-1..P1-4, P2-1..P2-9)", () => {
  it("P0-1 & P1-1 & P2-7: bounds numeric knobs without forced clamping, lets run.update_options adjust efficiency/isolation freely, preserves strict high_risk_arch frontier, and rejects explicit lite", async () => {
    const env = createDynamicTestEnv();
    const curSettings = env.store.getSettings();
    env.store.saveSettings({
      ...curSettings,
      failover: {
        ...curSettings.failover,
        parallelReviewers: 1,
        parallelIsolation: "in_place",
      },
      efficiency: { ...EFFICIENCY_PRESETS.fast },
    });

    // P2-7: Explicit lite + high_risk_arch fails closed (never silently runs high_risk_arch on lite)
    await assert.rejects(
      () =>
        env.runtime.startRun({
          bbProjectId: "proj_sample01",
          changeId: "dyn-change",
          track: "lite",
          entryMode: "explicit",
          ephemeralProfile: {
            difficultyTier: "high_risk_arch",
            difficultySignals: ["core auth rewrite"],
            rationale: "Attempting high_risk_arch on explicit lite",
          },
        }),
      /Cannot apply difficultyTier="high_risk_arch" on an explicit "lite"/,
    );

    // Existing overrides are NOT forcibly overwritten by high_risk_arch floor clamps
    const unClamped = sanitizeAndClampEphemeralProfile({
      input: {
        difficultyTier: "high_risk_arch",
        difficultySignals: ["security boundary"],
        rationale: "Preserving explicit overrides without clamping",
      },
      source: "plan_agent",
      entryMode: "auto",
      currentTrack: "standard",
      existingOptionsOverride: {
        parallelIsolation: "in_place",
        efficiency: {
          runWaveVerifyCommands: false,
          outOfScopeReviewMode: "review_panel",
          parentDeliverySignOff: "off",
          parentMilestoneReviewMode: "off",
        },
      },
      effectiveFailover: { ...DEFAULT_FAILOVER_POLICY, parallelReviewers: 1, parallelIsolation: "in_place" },
      effectiveEfficiency: { ...EFFICIENCY_PRESETS.fast },
      allowTrackChange: true,
      now: Date.now(),
    });
    assert.equal(unClamped.mergedOptionsOverride?.parallelIsolation, "in_place");
    assert.equal(unClamped.mergedOptionsOverride?.efficiency?.runWaveVerifyCommands, false);
    assert.equal(
      unClamped.mergedOptionsOverride?.efficiency?.outOfScopeReviewMode,
      "review_panel",
    );
    assert.equal(unClamped.mergedOptionsOverride?.efficiency?.parentDeliverySignOff, "off");
    assert.equal(unClamped.mergedOptionsOverride?.efficiency?.parentMilestoneReviewMode, "off");
    assert.equal(unClamped.profile.floorClamps.length, 0);

    // P0-1: Explicit strict run cannot be downgraded to lite by non-operator agent profile,
    // while efficiency/isolation overrides remain flexible
    const strictRun = await env.runtime.startRun({
      bbProjectId: "proj_sample01",
      changeId: "dyn-change",
      track: "strict",
      entryMode: "explicit",
      autoApprovePlan: false,
    });
    const afterSr = await env.runtime.submitReview({
      runId: strictRun.run.id,
      callerThreadId: strictRun.run.activeThreadId ?? undefined,
      verdict: { verdict: "pass", summary: "Spec clean", findings: [], closures: [] },
    });
    assert.equal(afterSr.run.stage, "plan");
    await env.runtime.submitPlan({
      runId: strictRun.run.id,
      callerThreadId: afterSr.run.activeThreadId ?? undefined,
      plan: {
        summary: "Strict plan",
        waves: [
          {
            waveKey: "w1",
            title: "Wave 1",
            dependsOn: [],
            executionMode: "serial",
            maxConcurrency: 1,
            taskItems: ["Do work"],
            allowedScope: ["src/a.ts"],
            exemplars: [],
            negativeCases: [],
            verifyCommands: [],
          },
        ],
      },
    });

    await executeOperatorAction({
      action: "plan.approve",
      params: {
        runId: strictRun.run.id,
        ephemeralProfile: {
          difficultyTier: "focused",
          difficultySignals: ["pretend small"],
          rationale: "Attempt track downgrade via plan.approve",
          profileOverrides: {
            track: "lite",
            parallelReviewers: 1,
            parallelIsolation: "in_place",
            efficiency: {
              runWaveVerifyCommands: false,
              outOfScopeReviewMode: "review_panel",
              parentDeliverySignOff: "off",
              parentMilestoneReviewMode: "off",
            },
          },
        },
      },
      ctx: {
        bb: env.bb,
        runtime: env.runtime,
        projectId: "proj_sample01",
        threadId: "thr_origin_main",
      },
    });
    const afterAgentApprove = await env.runtime.getRunDetail(strictRun.run.id);
    assert.equal(afterAgentApprove.run.track, "strict");
    assert.equal(afterAgentApprove.run.ephemeralProfile?.source, "parent_chat");
    assert.equal(afterAgentApprove.run.optionsOverride?.parallelReviewers, 1);
    assert.equal(afterAgentApprove.run.optionsOverride?.parallelIsolation, "in_place");
    assert.equal(afterAgentApprove.run.optionsOverride?.efficiency?.runWaveVerifyCommands, false);
    assert.equal(
      afterAgentApprove.run.optionsOverride?.efficiency?.outOfScopeReviewMode,
      "review_panel",
    );
    assert.ok(
      afterAgentApprove.run.ephemeralProfile?.floorClamps.some((c) =>
        c.includes("cannot be downgraded"),
      ),
    );

    // Operator can freely adjust efficiency & isolation via `run.update_options`
    const afterUpdateOpts = await env.runtime.updateRunOptions({
      runId: strictRun.run.id,
      options: {
        parallelReviewers: 2,
        parallelIsolation: "worktree",
        efficiency: { runWaveVerifyCommands: true, parentDeliverySignOff: "always" },
      },
    });
    assert.equal(afterUpdateOpts.run.optionsOverride?.parallelReviewers, 2);
    assert.equal(afterUpdateOpts.run.optionsOverride?.parallelIsolation, "worktree");
    assert.equal(afterUpdateOpts.run.optionsOverride?.efficiency?.runWaveVerifyCommands, true);
    assert.equal(afterUpdateOpts.run.optionsOverride?.efficiency?.parentDeliverySignOff, "always");

    // `computeReadyWaveFrontier` prefers worktree under auto mode on high_risk_arch
    const now = Date.now();
    const baseWave = {
      runId: "run_hr",
      dependsOn: [],
      executionMode: "parallel_slices" as const,
      isolationHint: "in_place" as const,
      maxConcurrency: 2,
      taskItems: ["task"],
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
      isolationMode: null,
      activeCandidateId: null,
      activeProviderId: null,
      activeModel: null,
      attemptedCandidateIds: [],
      lastActivityAt: null,
      lastSideEffectHash: null,
      stalledAt: null,
      warmFixAttempts: 0,
      postSubmitFileHashes: null,
      outOfScopeJustifications: undefined,
      scopeJudgeStatus: "none" as const,
      scopeJudgeThreadId: null,
      scopeJudgePreFingerprint: null,
      workerTier: "standard" as const,
      shapeReason: null,
      replanCount: 0,
      fastGate: null,
      diffGuard: null,
      summary: null,
      createdAt: now,
      updatedAt: now,
    };
    const hrFrontier = computeReadyWaveFrontier({
      waves: [
        { ...baseWave, id: "w_a", seq: 1, waveKey: "w1", title: "A", allowedScope: ["src/a.ts"] },
        { ...baseWave, id: "w_b", seq: 2, waveKey: "w2", title: "B", allowedScope: ["src/b.ts"] },
      ],
      effectiveConcurrency: 2,
      enableParallelWorktrees: true,
      parallelIsolation: "auto",
      track: "standard",
      difficultyTier: "high_risk_arch",
    });
    assert.equal(hrFrontier.useWorktree, true);
    assert.equal(hrFrontier.useInPlaceParallel, false);

    // Direct clampRunOptionsAgainstSafetyFloor only bounds numeric ranges [1,3] / [1,4] / [1,10]
    const directClamp = clampRunOptionsAgainstSafetyFloor({
      track: "strict",
      entryMode: "explicit",
      difficultyTier: "focused",
      optionsOverride: {
        parallelReviewers: 99,
        maxWaveConcurrency: 0,
        maxReviewRounds: 42,
      },
    });
    assert.equal(directClamp.optionsOverride?.parallelReviewers, 3);
    assert.equal(directClamp.optionsOverride?.maxWaveConcurrency, 1);
    assert.equal(directClamp.optionsOverride?.maxReviewRounds, 10);
    assert.equal(directClamp.floorClamps.length, 3);
    env.runtime.dispose();
  });

  it("P1-2: chains worker_strong -> remediation -> worker dynamically on runtime exhaustion, cooldown, or disabled entries", () => {
    const now = Date.now();
    const s1 = makeCandidate("s1", "prov-a", "strong-1", "pool-s1");
    const r1 = makeCandidate("r1", "prov-b", "rem-1", "pool-r1");
    const w1 = makeCandidate("w1", "prov-c", "work-1", "pool-w1");
    const cascades = {
      ...DEFAULT_GLOBAL_SETTINGS.cascades,
      worker_strong: [s1],
      remediation: [r1],
      worker: [w1],
    };

    // s1 attempted -> falls back to remediation r1
    const afterS1 = selectModelCandidate({
      stage: "worker_strong",
      hostId: "host_local",
      cascades,
      healthRecords: [],
      excludeCandidateIds: new Set(["s1"]),
      now,
    });
    assert.equal(afterS1.candidate?.id, "r1");
    assert.equal(afterS1.sourceStage, "remediation");

    // s1 + r1 attempted -> falls back to worker w1
    const afterR1 = selectModelCandidate({
      stage: "worker_strong",
      hostId: "host_local",
      cascades,
      healthRecords: [],
      excludeCandidateIds: new Set(["s1", "r1"]),
      now,
    });
    assert.equal(afterR1.candidate?.id, "w1");
    assert.equal(afterR1.sourceStage, "worker");

    // s1 in cooldown + r1 disabled -> skips directly to worker w1
    const cooledCascades = {
      ...cascades,
      remediation: [{ ...r1, enabled: false }],
    };
    const afterCooldown = selectModelCandidate({
      stage: "worker_strong",
      hostId: "host_local",
      cascades: cooledCascades,
      healthRecords: [
        {
          key: "host_local::prov-a::strong-1",
          hostId: "host_local",
          providerId: "prov-a",
          model: "strong-1",
          quotaPoolKey: "pool-s1",
          consecutiveFailures: 1,
          cooldownUntil: now + 60_000,
          lastError: "429",
          updatedAt: now,
        },
      ],
      now,
    });
    assert.equal(afterCooldown.candidate?.id, "w1");
    assert.equal(afterCooldown.sourceStage, "worker");

    // planFailover on worker_strong when s1 fails 429 hands off to r1 instead of pause_for_human
    const dummyRun: RunRecord = {
      id: "run_p12",
      projectKey: "gitdir_sample0001",
      projectName: "acme-app",
      bbProjectId: "proj_sample01",
      environmentId: "env_1",
      environmentPath: "/repos/acme-app",
      hostId: "host_local",
      openspecRoot: null,
      specLocation: null,
      changeId: "dyn-change",
      title: "Test",
      track: "standard",
      entryMode: "auto",
      stage: "waves",
      status: "waiting_agent",
      baseSha: "sha_1",
      currentWaveIndex: 0,
      activeThreadId: "thr_s1",
      originThreadId: null,
      lastParentNoticeKey: null,
      activeModelStage: "worker_strong",
      activeCandidateId: "s1",
      activeProviderId: "prov-a",
      activeModel: "strong-1",
      lastWorkerProviderId: "prov-a",
      lastWorkerModel: "strong-1",
      reviewPreFingerprint: null,
      reviewRound: 0,
      premiseStrikes: 0,
      lastPremiseHash: null,
      tokensUsed: 0,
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
      ephemeralProfile: null,
      handoffCount: 1,
      startedAt: now - 10_000,
      updatedAt: now,
      completedAt: null,
    };
    const fo = planFailover({
      run: dummyRun,
      stage: "worker_strong",
      currentCandidate: s1,
      signal: {
        threadId: "thr_s1",
        errorMessage: "429 rate limit exceeded",
        inputAccepted: false,
        attemptNumber: 1,
      },
      cascades,
      healthRecords: [],
      policy: DEFAULT_FAILOVER_POLICY,
      attemptedCandidateIds: new Set(["s1"]),
      now,
    });
    assert.equal(fo.action, "handoff_cross_provider_new_thread");
    if (fo.action === "handoff_cross_provider_new_thread") {
      assert.equal(fo.toCandidate.id, "r1");
    }
  });

  it("P1-3: preserves p0_finding_detected E3 ratchet across split-panel arbitration in finalizeReviewPanelLocked", async () => {
    const env = createDynamicTestEnv();
    const started = await env.runtime.startRun({
      bbProjectId: "proj_sample01",
      changeId: "dyn-change",
      entryMode: "auto",
      autoApprovePlan: true,
      ephemeralProfile: {
        difficultyTier: "focused",
        difficultySignals: ["fast arbitration test"],
        rationale: "Start on focused/lite with split_and_dispute + single_primary reverify",
        profileOverrides: {
          track: "lite",
          parallelReviewers: 2,
          efficiency: {
            reviewArbitrationMode: "split_and_dispute",
            reviewReverifyPanelMode: "single_primary",
            parentDeliverySignOff: "non_lite",
          },
        },
      },
      waves: [
        {
          waveKey: "w1",
          title: "Wave 1",
          taskItems: ["Implement"],
          allowedScope: ["src/a.ts"],
        },
      ],
    });
    const afterWave = await env.runtime.submitWave({
      runId: started.run.id,
      callerThreadId: started.waves[0]?.threadId ?? undefined,
      summary: "Done",
    });
    assert.equal(afterWave.run.stage, "review");
    assert.equal(afterWave.reviewVotes.length, 2);

    // Slot 0 passes; Slot 1 fails with open P0 -> triggers p0_finding_detected ratchet AND split arbitration
    await env.runtime.submitReview({
      runId: started.run.id,
      callerThreadId: afterWave.reviewVotes[0]?.threadId ?? undefined,
      verdict: { verdict: "pass", summary: "Looks fine", findings: [], closures: [] },
    });
    const afterSplit = await env.runtime.submitReview({
      runId: started.run.id,
      callerThreadId: afterWave.reviewVotes[1]?.threadId ?? undefined,
      verdict: {
        verdict: "fail",
        summary: "Critical P0 issue",
        findings: [
          {
            severity: "P0",
            dimension: "security",
            file: "src/a.ts",
            line: 10,
            title: "Auth bypass",
            detail: "Missing permission check",
            fix: "Enforce permission check",
          },
        ],
        closures: [],
      },
    });
    assert.equal(afterSplit.run.status, "waiting_approval");
    assert.ok(afterSplit.events.some((e) => e.kind === "review.split_arbitration"));
    assert.ok(
      afterSplit.run.ephemeralProfile?.ratchets.some((r) => r.trigger === "p0_finding_detected"),
    );
    assert.equal(afterSplit.run.optionsOverride?.efficiency?.reviewReverifyPanelMode, "single_primary");
    assert.equal(afterSplit.run.optionsOverride?.efficiency?.parentDeliverySignOff, "non_lite");
    env.runtime.dispose();
  });

  it("P1-4: preserves type_escape_detected E3 ratchet across serial warm-fix dispatch AND warm-fix send failure rollback", async () => {
    const env = createDynamicTestEnv({
      antiGoodhartResult: {
        passed: false,
        scannedFiles: 1,
        violations: [
          {
            ruleId: "type-escape-added",
            severity: "warn",
            file: "src/a.ts",
            line: 5,
            message: "as any added",
          },
          {
            ruleId: "test-skip-added",
            severity: "error",
            file: "src/a.test.ts",
            line: 12,
            message: "it.skip added",
          },
        ],
        ranAt: Date.now(),
      },
    });

    const started = await env.runtime.startRun({
      bbProjectId: "proj_sample01",
      changeId: "dyn-change",
      entryMode: "auto",
      autoApprovePlan: true,
      ephemeralProfile: {
        difficultyTier: "focused",
        difficultySignals: ["small change"],
        rationale: "Start light",
        profileOverrides: {
          track: "lite",
          parallelReviewers: 1,
          efficiency: {
            parentMilestoneReviewMode: "off",
            warmWorkerFixMode: "first_failure",
            warmWorkerFixMaxAttempts: 2,
          },
        },
      },
      waves: [
        {
          waveKey: "w1",
          title: "Wave 1",
          taskItems: ["Implement"],
          allowedScope: ["src/a.ts", "src/a.test.ts"],
        },
      ],
    });

    const afterWarm = await env.runtime.submitWave({
      runId: started.run.id,
      callerThreadId: started.waves[0]?.threadId ?? undefined,
      summary: "First try",
    });
    assert.ok(afterWarm.events.some((e) => e.kind === "wave.warm_fix_dispatched"));
    assert.equal(afterWarm.run.optionsOverride?.parallelReviewers, 1);
    assert.equal(afterWarm.run.optionsOverride?.efficiency?.parentMilestoneReviewMode, "off");
    assert.ok(
      afterWarm.run.ephemeralProfile?.ratchets.some((r) => r.trigger === "type_escape_detected"),
    );

    // Also test warm-fix send failure rollback does NOT wipe persisted ratchet
    const started2 = await env.runtime.startRun({
      bbProjectId: "proj_sample01",
      changeId: "dyn-change",
      entryMode: "auto",
      autoApprovePlan: true,
      ephemeralProfile: {
        difficultyTier: "focused",
        difficultySignals: ["small change"],
        rationale: "Start light 2",
        profileOverrides: {
          track: "lite",
          parallelReviewers: 1,
          efficiency: {
            parentMilestoneReviewMode: "off",
            warmWorkerFixMode: "first_failure",
          },
        },
      },
      waves: [
        {
          waveKey: "w1",
          title: "Wave 1",
          taskItems: ["Implement"],
          allowedScope: ["src/a.ts", "src/a.test.ts"],
        },
      ],
    });
    env.setFailNextThreadSend(true);
    const afterSendFail = await env.runtime.submitWave({
      runId: started2.run.id,
      callerThreadId: started2.waves[0]?.threadId ?? undefined,
      summary: "Try with failing send",
    });
    assert.equal(afterSendFail.run.optionsOverride?.parallelReviewers, 1);
    assert.ok(
      afterSendFail.run.ephemeralProfile?.ratchets.some((r) => r.trigger === "type_escape_detected"),
    );
    env.runtime.dispose();
  });

  it("P2-1, P2-2, P2-3: hardens wave.replan_slice restore-stop order, dirty worktree split refusal, and empty allowedScope rejection", async () => {
    const env = createDynamicTestEnv();
    const started = await env.runtime.startRun({
      bbProjectId: "proj_sample01",
      changeId: "dyn-change",
      track: "standard",
      skipPlan: true,
      waves: [
        {
          waveKey: "w1",
          title: "Wave 1",
          taskItems: ["Do work"],
          allowedScope: ["src/a.ts"],
        },
      ],
    });
    const w1 = started.waves[0];
    assert.ok(w1);

    // Put w1 into failed worktree state
    env.store.upsertWave({
      ...w1,
      status: "failed",
      worktreePath: "/tmp/wt/w1",
      branchName: "spec-harness/run/w1",
      threadId: null,
    });
    const runRec = env.store.getRun(started.run.id);
    assert.ok(runRec);
    env.store.updateRun({
      ...runRec,
      stage: "remediation",
      status: "waiting_agent",
      activeThreadId: "thr_stray_active",
    });

    // P2-3: Reject clearing non-empty allowedScope to []
    await assert.rejects(
      () =>
        env.runtime.replanWaveSlice({
          runId: started.run.id,
          waveKey: "w1",
          diagnosis: "Attempt to silently wipe wave scope to empty array",
          allowedScope: [],
        }),
      /Cannot clear non-empty allowedScope/,
    );

    // P2-2: Dirty worktree refuses split Fail-Closed BEFORE stopping active thread or deleting wave metadata
    env.setCleanupWorktreeOk(false);
    await assert.rejects(
      () =>
        env.runtime.replanWaveSlice({
          runId: started.run.id,
          waveKey: "w1",
          diagnosis: "Split dirty worktree slice into two smaller slices",
          splitIntoWaves: [
            {
              waveKey: "w1a",
              title: "Part A",
              dependsOn: [],
              executionMode: "serial",
              maxConcurrency: 1,
              taskItems: ["A"],
              allowedScope: ["src/a.ts"],
              exemplars: [],
              negativeCases: [],
              verifyCommands: [],
            },
            {
              waveKey: "w1b",
              title: "Part B",
              dependsOn: ["w1a"],
              executionMode: "serial",
              maxConcurrency: 1,
              taskItems: ["B"],
              allowedScope: ["src/b.ts"],
              exemplars: [],
              negativeCases: [],
              verifyCommands: [],
            },
          ],
        }),
      /existing slice worktree cleanup refused/,
    );
    assert.equal(env.stops.includes("thr_stray_active"), false);
    assert.equal((await env.runtime.getRunDetail(started.run.id)).waves[0]?.worktreePath, "/tmp/wt/w1");

    // P2-1: Failed in-place restore stops non-sibling active thread BEFORE returning blocked
    env.store.upsertWave({
      ...w1,
      status: "failed",
      isolationMode: "in_place",
      worktreePath: null,
      branchName: null,
      threadId: null,
    });
    env.setRestoreScopedOk(false);
    const blockedDetail = await env.runtime.replanWaveSlice({
      runId: started.run.id,
      waveKey: "w1",
      diagnosis: "Replan in-place wave when scoped restore fails on disk",
      workerTier: "strong",
    });
    assert.equal(blockedDetail.run.status, "blocked");
    assert.equal(blockedDetail.run.activeThreadId, null);
    assert.equal(env.stops.includes("thr_stray_active"), true);
    env.runtime.dispose();
  });

  it("P2-4, P2-5, P2-6, P2-8, P2-9: default review_panel merges justified out-of-scope edits cleanly, advisory E3 does not rewrite options, spec_review.skipped display, 429 backoff preservation, and durable handoff dedup", async () => {
    // P2-8: E3 tier2_out_of_scope is advisory-only and leaves optionsOverride intact
    const isoRatchet = evaluateE3UpgradeRatchet({
      trigger: "tier2_out_of_scope",
      reason: "Tier-2 edit in in_place mode",
      currentTrack: "standard",
      existingProfile: null,
      existingOptionsOverride: { parallelIsolation: "in_place", efficiency: { outOfScopeReviewMode: "review_panel" } },
      effectiveFailover: { ...DEFAULT_FAILOVER_POLICY, parallelIsolation: "in_place", enableParallelWorktrees: true },
      effectiveEfficiency: { ...DEFAULT_EFFICIENCY_CONFIG, outOfScopeReviewMode: "review_panel" },
      now: Date.now(),
    });
    assert.equal(isoRatchet.triggered, true);
    assert.equal(isoRatchet.nextOptionsOverride?.parallelIsolation, "in_place");
    assert.equal(isoRatchet.nextOptionsOverride?.efficiency?.outOfScopeReviewMode, "review_panel");

    // P2-4: Worktree submit with default review_panel merges directly without spawning Per-Slice Scope Judge,
    // while recording E3 advisory and wave.scope_justified
    const envWt = createDynamicTestEnv({
      antiGoodhartResult: {
        passed: true,
        scannedFiles: 2,
        violations: [
          {
            ruleId: "out-of-scope-justified",
            severity: "warn",
            file: "src/shared-contract.ts",
            line: 1,
            message: "Justified cross-layer edit",
          },
        ],
        ranAt: Date.now(),
      },
    });
    const wtStarted = await envWt.runtime.startRun({
      bbProjectId: "proj_sample01",
      changeId: "dyn-change",
      entryMode: "auto",
      skipPlan: true,
      autoApprovePlan: true,
      ephemeralProfile: {
        difficultyTier: "multi_module",
        difficultySignals: ["2 modules"],
        rationale: "Start standard with default review_panel",
        profileOverrides: {
          track: "standard",
          parallelIsolation: "worktree",
        },
      },
      waves: [
        {
          waveKey: "w1",
          title: "Slice 1",
          taskItems: ["Edit"],
          allowedScope: ["src/a.ts"],
        },
      ],
    });
    const wtWave = wtStarted.waves[0];
    assert.ok(wtWave);
    envWt.store.upsertWave({
      ...wtWave,
      worktreePath: "/tmp/wt/w1",
      branchName: "spec-harness/wt/w1",
      isolationMode: "worktree",
    });
    const afterWtSubmit = await envWt.runtime.submitWave({
      runId: wtStarted.run.id,
      callerThreadId: wtWave.threadId ?? undefined,
      summary: "Needed shared contract type update",
      outOfScopeJustifications: [
        {
          file: "src/shared-contract.ts",
          category: "shared_contract",
          reason: "Added required payload field shared with consumer module",
        },
      ],
    });
    assert.equal(afterWtSubmit.waves[0]?.scopeJudgeStatus, "none");
    assert.equal(afterWtSubmit.waves[0]?.status, "passed");
    assert.equal(afterWtSubmit.effectiveEfficiency?.outOfScopeReviewMode, "review_panel");
    const scopeEvent = afterWtSubmit.events.find((e) => e.kind === "wave.scope_justified");
    assert.equal(scopeEvent?.payload?.reviewMode, "review_panel");
    envWt.runtime.dispose();

    // P2-5 + P2-6: Auto run upgrading to strict at plan emits spec_review.skipped, hides unrun spec_review/preflight, and preserves 429 effectiveConcurrency backoff
    const envPlan = createDynamicTestEnv();
    const autoRun = await envPlan.runtime.startRun({
      bbProjectId: "proj_sample01",
      changeId: "dyn-change",
      entryMode: "auto",
      autoApprovePlan: false,
    });
    // Simulate 429 backoff down to 1 before submitPlan & approvePlan
    const r0 = envPlan.store.getRun(autoRun.run.id);
    assert.ok(r0);
    envPlan.store.updateRun({ ...r0, effectiveConcurrency: 1, maxWaveConcurrency: 4 });

    const drafted = await envPlan.runtime.submitPlan({
      runId: autoRun.run.id,
      callerThreadId: autoRun.run.activeThreadId ?? undefined,
      plan: {
        summary: "Upgrade to strict high_risk_arch at plan",
        ephemeralProfile: {
          difficultyTier: "high_risk_arch",
          difficultySignals: ["crypto auth state"],
          rationale: "Upgrading to strict",
          profileOverrides: { track: "strict", maxWaveConcurrency: 4 },
        },
        waves: [
          {
            waveKey: "w1",
            title: "Wave 1",
            dependsOn: [],
            executionMode: "serial",
            maxConcurrency: 1,
            taskItems: ["Implement"],
            allowedScope: ["src/a.ts"],
            exemplars: [],
            negativeCases: [],
            verifyCommands: [],
          },
        ],
      },
    });
    assert.equal(drafted.run.track, "strict");
    assert.equal(drafted.run.effectiveConcurrency, 1);
    assert.ok(drafted.events.some((e) => e.kind === "spec_review.skipped"));

    const displayedStages = getDisplayedTrackStages(
      drafted.run,
      { ...DEFAULT_EFFICIENCY_CONFIG, strictSeparatePreflight: true },
      drafted.events,
    );
    assert.equal(displayedStages.includes("spec_review"), false);
    assert.equal(displayedStages.includes("preflight"), false);
    assert.equal(displayedStages.includes("plan"), true);

    const approvedStrict = await envPlan.runtime.approvePlan({
      runId: autoRun.run.id,
      callerSource: "human_ui",
      ephemeralProfile: {
        difficultyTier: "high_risk_arch",
        difficultySignals: ["crypto auth state"],
        rationale: "Keep strict with maxWaveConcurrency 4",
        profileOverrides: { track: "strict", maxWaveConcurrency: 4 },
      },
    });
    assert.equal(approvedStrict.run.effectiveConcurrency, 1);

    // P2-9: Durable handoff_cliff_warning deduplication even after >100 subsequent audit events
    const explicitRun = await envPlan.runtime.startRun({
      bbProjectId: "proj_sample01",
      changeId: "dyn-change",
      track: "lite",
      waves: [
        { waveKey: "w1", title: "Wave 1", taskItems: ["Do"], allowedScope: ["src/a.ts"] },
      ],
    });
    const er = envPlan.store.getRun(explicitRun.run.id);
    assert.ok(er);
    envPlan.store.updateRun({ ...er, handoffCount: 4 });
    // Trigger 5th spawn (review) -> emits handoff.cliff_warning #1
    await envPlan.runtime.submitWave({
      runId: explicitRun.run.id,
      callerThreadId: explicitRun.waves[0]?.threadId ?? undefined,
      summary: "Done",
    });
    assert.equal(envPlan.store.hasEventKind(explicitRun.run.id, "handoff.cliff_warning"), true);

    // Append 115 unrelated events to push handoff.cliff_warning past the 100-event window
    for (let i = 0; i < 115; i += 1) {
      envPlan.store.appendEvent({
        runId: explicitRun.run.id,
        kind: "test.noise",
        stage: "review",
        message: `Noise event ${i}`,
      });
    }
    // Trigger another spawn (failover / remediation) -> MUST NOT emit a duplicate handoff.cliff_warning
    const revDetail = await envPlan.runtime.getRunDetail(explicitRun.run.id);
    await envPlan.runtime.submitReview({
      runId: explicitRun.run.id,
      callerThreadId: revDetail.run.activeThreadId ?? undefined,
      verdict: {
        verdict: "fail",
        summary: "Fix P1",
        findings: [
          {
            severity: "P1",
            dimension: "code",
            file: "src/a.ts",
            line: 2,
            title: "Bug",
            detail: "Fix bug",
            fix: "Patch it",
          },
        ],
        closures: [],
      },
    });
    const allCliffRows = envPlan.db
      .prepare("SELECT COUNT(*) AS cnt FROM sh_events WHERE run_id = ? AND kind = ?")
      .get(explicitRun.run.id, "handoff.cliff_warning") as { cnt: number };
    assert.equal(allCliffRows.cnt, 1);
    envPlan.runtime.dispose();
  });

  it("Round-2 Regressions (P1-R1, P2-R1, P2-R2): free settings/options overrides, durable skippedStages past 100 events, and advisory-only E3", async () => {
    const env = createDynamicTestEnv();
    const strictRun = await env.runtime.startRun({
      bbProjectId: "proj_sample01",
      changeId: "dyn-change",
      track: "strict",
      entryMode: "explicit",
      autoApprovePlan: false,
    });
    // Strict run does not force-pin efficiency/isolation overrides onto optionsOverride
    assert.equal(strictRun.run.optionsOverride ?? null, null);

    // Global settings.update applies to effective efficiency/failover cleanly
    const cur = env.store.getSettings();
    env.runtime.updateSettings({
      ...cur,
      failover: {
        ...cur.failover,
        parallelReviewers: 1,
        parallelIsolation: "in_place",
        enableParallelWorktrees: false,
      },
      efficiency: { ...EFFICIENCY_PRESETS.fast },
    });
    const afterGlobalFast = await env.runtime.getRunDetail(strictRun.run.id);
    assert.equal(afterGlobalFast.effectiveEfficiency?.runWaveVerifyCommands, false);
    assert.equal(afterGlobalFast.effectiveEfficiency?.outOfScopeReviewMode, "review_panel");

    // P2-R1: auto -> strict at submitPlan persists skippedStages durably even after 120 subsequent noise events
    const autoRun = await env.runtime.startRun({
      bbProjectId: "proj_sample01",
      changeId: "dyn-change",
      entryMode: "auto",
      autoApprovePlan: false,
    });
    await env.runtime.submitPlan({
      runId: autoRun.run.id,
      callerThreadId: autoRun.run.activeThreadId ?? undefined,
      plan: {
        summary: "Upgrade to strict at plan",
        ephemeralProfile: {
          difficultyTier: "high_risk_arch",
          difficultySignals: ["auth rewrite"],
          rationale: "Needs strict track",
          profileOverrides: { track: "strict" },
        },
        waves: [
          {
            waveKey: "w1",
            title: "Wave 1",
            dependsOn: [],
            executionMode: "serial",
            maxConcurrency: 1,
            taskItems: ["Implement"],
            allowedScope: ["src/a.ts"],
            exemplars: [],
            negativeCases: [],
            verifyCommands: [],
          },
        ],
      },
    });
    const noiseBaseTs = Date.now() + 10_000;
    for (let i = 0; i < 120; i += 1) {
      env.db
        .prepare(
          "INSERT INTO sh_events (id, run_id, kind, stage, message, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .run(`ev_noise_${i}`, autoRun.run.id, "test.noise", "waves", `Noise event ${i}`, "{}", noiseBaseTs + i);
    }
    const longDetail = await env.runtime.getRunDetail(autoRun.run.id);
    assert.equal(longDetail.events.length, 100);
    assert.equal(
      longDetail.events.some((e) => e.kind === "spec_review.skipped"),
      false,
    );
    assert.ok(longDetail.run.skippedStages?.includes("spec_review"));
    const stagesAfter120 = getDisplayedTrackStages(
      longDetail.run,
      { ...DEFAULT_EFFICIENCY_CONFIG, strictSeparatePreflight: true },
      longDetail.events,
    );
    assert.equal(stagesAfter120.includes("spec_review"), false);
    assert.equal(stagesAfter120.includes("preflight"), false);
    assert.equal(stagesAfter120.includes("plan"), true);

    // P2-R2: E3 tier2_out_of_scope is advisory-only and idempotent
    const autoToWt = evaluateE3UpgradeRatchet({
      trigger: "tier2_out_of_scope",
      reason: "Auto mode slice touched cross-layer contract",
      currentTrack: "standard",
      existingProfile: null,
      existingOptionsOverride: null,
      effectiveFailover: {
        ...DEFAULT_FAILOVER_POLICY,
        parallelIsolation: "auto",
        enableParallelWorktrees: true,
      },
      effectiveEfficiency: { ...DEFAULT_EFFICIENCY_CONFIG, outOfScopeReviewMode: "review_panel" },
      now: Date.now(),
    });
    assert.equal(autoToWt.triggered, true);
    assert.equal(autoToWt.nextOptionsOverride, null);
    assert.ok(autoToWt.appliedChanges[0]?.startsWith("advisory:"));

    const autoToWtRepeat = evaluateE3UpgradeRatchet({
      trigger: "tier2_out_of_scope",
      reason: "Repeat",
      currentTrack: "standard",
      existingProfile: autoToWt.nextProfile,
      existingOptionsOverride: autoToWt.nextOptionsOverride,
      effectiveFailover: {
        ...DEFAULT_FAILOVER_POLICY,
        parallelIsolation: "auto",
        enableParallelWorktrees: true,
      },
      effectiveEfficiency: {
        ...DEFAULT_EFFICIENCY_CONFIG,
        outOfScopeReviewMode: "review_panel",
      },
      now: Date.now() + 1000,
    });
    assert.equal(autoToWtRepeat.triggered, false);

    // defaultEntryMode propagation: global default "auto" -> startRun omitting track/entryMode enters auto;
    // project override "explicit" + defaultTrack "lite" switches default entrypoint cleanly without breaking explicit track.
    const envEntry = createDynamicTestEnv();
    assert.equal(envEntry.store.getSettings().defaultEntryMode, "auto");
    const implicitAuto = await envEntry.runtime.startRun({
      bbProjectId: "proj_sample01",
      changeId: "dyn-change",
    });
    assert.equal(implicitAuto.run.entryMode, "auto");
    assert.equal(implicitAuto.run.stage, "plan");

    envEntry.runtime.updateProjectConfig({
      projectKey: implicitAuto.project.projectKey,
      defaultEntryMode: "explicit",
      defaultTrack: "lite",
    });
    const implicitProjExplicit = await envEntry.runtime.startRun({
      bbProjectId: "proj_sample01",
      changeId: "dyn-change",
    });
    assert.equal(implicitProjExplicit.run.entryMode, "explicit");
    assert.equal(implicitProjExplicit.run.track, "lite");
    assert.equal(implicitProjExplicit.run.stage, "waves");

    envEntry.runtime.dispose();
    env.runtime.dispose();
  });
});

describe("Pre-flight route removal (semantic lead judgment replaces route hard rules)", () => {
  it("removes run.assess_route action and CLI route command cleanly", async () => {
    const env = createDynamicTestEnv();
    const cliCapture: {
      handler: {
        run: (
          argv: readonly string[],
          ctx: Record<string, unknown>,
        ) => Promise<{ exitCode: number; stdout?: string; stderr?: string }>;
      } | null;
    } = { handler: null };
    const cliBb = {
      ...env.bb,
      cli: {
        register(spec: NonNullable<typeof cliCapture.handler>) {
          cliCapture.handler = spec;
        },
      },
    } as unknown as BbPluginApi;
    registerSpecHarnessCli(cliBb, env.runtime);

    try {
      await assert.rejects(
        () =>
          executeOperatorAction({
            action: "run.assess_route",
            params: { summary: "Fix typo" },
            ctx: {
              bb: env.bb,
              runtime: env.runtime,
              threadId: "thr_operator_chat",
              projectId: "proj_sample01",
              allowNoThread: false,
            },
          }),
        /Unknown Spec Harness action/,
      );
      assert.ok(cliCapture.handler);
      const routeCliRes = await cliCapture.handler.run(["route", "--summary", "Fix typo"], {
        threadId: "thr_operator_chat",
        projectId: "proj_sample01",
      });
      assert.notEqual(routeCliRes.exitCode, 0);

      // Verify 0-gate project emits non-blocking project.gates_unconfigured_hint on startRun
      const zeroGateRun = await env.runtime.startRun({
        bbProjectId: "proj_sample01",
        changeId: "dyn-change",
        track: "lite",
        autoDispatch: false,
      });
      assert.ok(
        zeroGateRun.events.some((e) => e.kind === "project.gates_unconfigured_hint"),
        "startRun on 0-gate project must append non-blocking project.gates_unconfigured_hint",
      );
      assert.equal(zeroGateRun.run.status, "running");
    } finally {
      env.runtime.dispose();
      env.db.close();
    }
  });
});
