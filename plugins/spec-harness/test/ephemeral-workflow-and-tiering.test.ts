import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  DEFAULT_EFFICIENCY_CONFIG,
  DEFAULT_FAILOVER_POLICY,
  DEFAULT_GLOBAL_SETTINGS,
  type GlobalSettings,
  type ModelCandidate,
  type RunRecord,
} from "../lib/schemas.ts";
import registerPlugin from "../server.ts";
import {
  SPEC_HARNESS_MIGRATIONS,
  createSpecHarnessStore,
} from "../server/db.ts";
import {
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
              return {
                ok: true,
                restoredFiles: ["src/core.ts"],
                removedUntrackedFiles: [],
                error: null,
              };
            case "cleanupSliceWorktree":
              return cleanupWorktreeOk
                ? { ok: true, error: null }
                : { ok: false, error: "dirty worktree refuses non-forced cleanup" };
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
  };
}

describe("M1: Ephemeral Workflow Profile & Host Safety Floor", () => {
  it("clamps high_risk_arch and protects explicit strict runs against agent downgrades", () => {
    const now = Date.now();
    // high_risk_arch trying to request lite, 1 reviewer, in_place, and disabling verification/oversight
    const clampedHighRisk = sanitizeAndClampEphemeralProfile({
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

    assert.equal(clampedHighRisk.nextTrack, "standard");
    assert.equal(clampedHighRisk.profile.profileOverrides.parallelReviewers, 2);
    assert.equal(clampedHighRisk.profile.profileOverrides.parallelIsolation, "worktree");
    assert.equal(clampedHighRisk.profile.profileOverrides.efficiency?.runWaveVerifyCommands, true);
    assert.equal(
      clampedHighRisk.profile.profileOverrides.efficiency?.outOfScopeReviewMode,
      "per_slice_judge",
    );
    assert.equal(
      clampedHighRisk.profile.profileOverrides.efficiency?.parentDeliverySignOff,
      "always",
    );
    assert.equal(
      clampedHighRisk.profile.profileOverrides.efficiency?.parentMilestoneReviewMode,
      "advisory",
    );
    assert.ok(clampedHighRisk.profile.floorClamps.length >= 6);

    // Explicit strict run cannot be downgraded by plan_agent or parent_chat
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
    assert.equal(strictProtected.profile.profileOverrides.parallelReviewers, 2);
    assert.equal(
      strictProtected.profile.profileOverrides.efficiency?.parentDeliverySignOff,
      "non_lite",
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

  it("evaluates E3 upgrade ratchets monotonically and idempotently", () => {
    const now = Date.now();
    // 1. diff_size_exceeded on lite upgrades parallelReviewers 1->2 and parentDeliverySignOff -> always
    const diffRes = evaluateE3UpgradeRatchet({
      trigger: "diff_size_exceeded",
      reason: "7 files / 310 lines",
      currentTrack: "lite",
      existingProfile: null,
      existingOptionsOverride: null,
      effectiveFailover: { ...DEFAULT_FAILOVER_POLICY, parallelReviewers: 1 },
      effectiveEfficiency: { ...DEFAULT_EFFICIENCY_CONFIG, parentDeliverySignOff: "non_lite" },
      changedFilesCount: 7,
      changedLinesCount: 310,
      now,
    });
    assert.equal(diffRes.triggered, true);
    assert.equal(diffRes.nextOptionsOverride?.parallelReviewers, 2);
    assert.equal(diffRes.nextOptionsOverride?.efficiency?.parentDeliverySignOff, "always");

    // Re-running with already-upgraded options is a no-op (monotonic & idempotent)
    const diffRepeat = evaluateE3UpgradeRatchet({
      trigger: "diff_size_exceeded",
      reason: "7 files / 310 lines again",
      currentTrack: "lite",
      existingProfile: diffRes.nextProfile,
      existingOptionsOverride: diffRes.nextOptionsOverride,
      effectiveFailover: { ...DEFAULT_FAILOVER_POLICY, parallelReviewers: 2 },
      effectiveEfficiency: { ...DEFAULT_EFFICIENCY_CONFIG, parentDeliverySignOff: "always" },
      changedFilesCount: 7,
      changedLinesCount: 310,
      now: now + 1000,
    });
    assert.equal(diffRepeat.triggered, false);

    // 2. Large diff on standard upgrades simplifyPolicy -> always
    const stdSimp = evaluateE3UpgradeRatchet({
      trigger: "diff_size_exceeded",
      reason: "9 files / 460 lines",
      currentTrack: "standard",
      existingProfile: null,
      existingOptionsOverride: null,
      effectiveFailover: { ...DEFAULT_FAILOVER_POLICY, parallelReviewers: 2 },
      effectiveEfficiency: { ...DEFAULT_EFFICIENCY_CONFIG, simplifyPolicy: "conditional" },
      changedFilesCount: 9,
      changedLinesCount: 460,
      now,
    });
    assert.equal(stdSimp.triggered, true);
    assert.equal(stdSimp.nextOptionsOverride?.efficiency?.simplifyPolicy, "always");

    // 3. p0_finding_detected upgrades single_primary -> full_panel
    const p0Res = evaluateE3UpgradeRatchet({
      trigger: "p0_finding_detected",
      reason: "P0 race condition",
      currentTrack: "standard",
      existingProfile: null,
      existingOptionsOverride: null,
      effectiveFailover: { ...DEFAULT_FAILOVER_POLICY, parallelReviewers: 1 },
      effectiveEfficiency: {
        ...DEFAULT_EFFICIENCY_CONFIG,
        reviewReverifyPanelMode: "single_primary",
        parentDeliverySignOff: "off",
      },
      now,
    });
    assert.equal(p0Res.triggered, true);
    assert.equal(p0Res.nextOptionsOverride?.parallelReviewers, 2);
    assert.equal(p0Res.nextOptionsOverride?.efficiency?.reviewReverifyPanelMode, "full_panel");
    assert.equal(p0Res.nextOptionsOverride?.efficiency?.parentDeliverySignOff, "always");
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

    // Approve plan with optional operator ephemeralProfile override (maxReviewRounds: 4)
    const approved = await env.runtime.approvePlan({
      runId: started.run.id,
      note: "Looks good",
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

    // Submit w1 -> Fast Gate + Diff Guard pass -> enters review -> E3 diff_size_exceeded fires BEFORE spawning review panel!
    const afterSubmit = await env.runtime.submitWave({
      runId: started.run.id,
      callerThreadId: w1Thread,
      summary: "Done",
    });
    assert.equal(afterSubmit.run.stage, "review");
    assert.equal(afterSubmit.run.optionsOverride?.parallelReviewers, 2);
    assert.equal(afterSubmit.run.optionsOverride?.efficiency?.parentDeliverySignOff, "always");
    assert.ok(
      afterSubmit.run.ephemeralProfile?.ratchets.some((r) => r.trigger === "diff_size_exceeded"),
    );
    // Round 1 blind review immediately spawned TWO heterogeneous reviewers!
    assert.equal(afterSubmit.reviewVotes.length, 2);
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
