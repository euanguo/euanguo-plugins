import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_BUDGET_CONFIG,
  DEFAULT_EFFICIENCY_CONFIG,
  EFFICIENCY_PRESETS,
  type AmendmentRecord,
  type AntiGoodhartReport,
  type AuditEventRecord,
  type FindingRecord,
  type GateRunSummary,
  type ReviewVoteRecord,
  type RunRecord,
  type Track,
  type WaveRecord,
  detectEfficiencyPreset,
  efficiencyConfigSchema,
  getDisplayedTrackStages,
  resolveEffectiveEfficiency,
} from "../lib/schemas.ts";
import {
  applyDiffGuardReport,
  applyGateSummary,
  applyReasonStrike,
  checkIdForGate,
  evaluateGateOutcome,
  markReasonCheckPassed,
  maxLedgerStrikes,
  mergePendingCommands,
  pendingCommandsFor,
} from "../server/check-ledger.ts";
import {
  BLIND_REVIEW_WITHHELD_MESSAGE,
  aggregateReviewPanel,
  checkReviewSeatSufficiency,
  redactBlindReview,
} from "../server/review-panel.ts";
import {
  computeActiveDurationMs,
  computePremiseHash,
  evaluateBudget,
  evaluateTransition,
  getInitialStage,
  shouldRunSimplify,
} from "../server/state-machine.ts";

function makeRun(overrides: Partial<RunRecord> = {}): RunRecord {
  const track: Track = overrides.track ?? "standard";
  const now = 1_700_000_000_000;
  return {
    id: "run_sample001",
    projectKey: "gitdir_sample0001",
    projectName: "acme-app",
    bbProjectId: "proj_sample0001",
    environmentId: "env_primary",
    environmentPath: "/repos/acme-app",
    hostId: "host_local",
    openspecRoot: null,
    specLocation: null,
    changeId: "add-retry-policy",
    title: "Add Retry Policy",
    track,
    stage: overrides.stage ?? getInitialStage(track),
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
    startedAt: now,
    updatedAt: now,
    completedAt: null,
    ...overrides,
  };
}

function makeWave(seq: number, status: WaveRecord["status"] = "pending"): WaveRecord {
  const now = 1_700_000_000_000;
  return {
    id: `wave_${seq}`,
    runId: "run_sample001",
    seq,
    waveKey: `w${seq}`,
    title: `Wave ${seq}`,
    dependsOn: [],
    executionMode: "serial",
    maxConcurrency: 1,
    taskItems: [],
    allowedScope: [],
    exemplars: [],
    negativeCases: [],
    verifyCommands: [],
    status,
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
  };
}

const PASS_GATE = (kind: "fast" | "milestone" | "holdout"): GateRunSummary => ({
  kind,
  passed: true,
  treeTampered: false,
  executedCount: 1,
  beforeFingerprint: null,
  afterFingerprint: null,
  results: [
    {
      id: "g1",
      name: "ok",
      command: "true",
      passed: true,
      required: true,
      exitCode: 0,
      durationMs: 1,
      timedOut: false,
      outputTail: "",
    },
  ],
  ranAt: 1_700_000_001_000,
});

const FAIL_GATE = (kind: "fast" | "milestone" | "holdout", name = "unit"): GateRunSummary => ({
  kind,
  passed: false,
  treeTampered: false,
  beforeFingerprint: null,
  afterFingerprint: null,
  results: [
    {
      id: "g1",
      name,
      command: "npm test",
      passed: false,
      required: true,
      exitCode: 1,
      durationMs: 1200,
      timedOut: false,
      outputTail: "AssertionError at line 42",
    },
  ],
  ranAt: 1_700_000_001_000,
});

const PASS_GUARD: AntiGoodhartReport = {
  passed: true,
  scannedFiles: 3,
  violations: [],
  ranAt: 1_700_000_001_000,
};

describe("state-machine", () => {
  it("completes lite track end-to-end without preflight or milestone gate", () => {
    const waves = [makeWave(1, "running")];
    let run = makeRun({ track: "lite" });
    assert.equal(run.stage, "waves");

    const now = run.startedAt + 10_000;
    const step = (event: Parameters<typeof evaluateTransition>[0]["event"]) => {
      const dec = evaluateTransition({
        run,
        waves,
        findings: [],
        amendments: [],
        budget: DEFAULT_BUDGET_CONFIG,
        event,
        now,
      });
      run = {
        ...run,
        stage: dec.nextStage,
        status: dec.nextStatus,
        currentWaveIndex: dec.nextWaveIndex,
        reviewRound: dec.nextReviewRound,
        premiseStrikes: dec.nextPremiseStrikes,
        lastPremiseHash: dec.nextPremiseHash,
      };
      return dec;
    };

    assert.equal(step({ type: "wave_submitted" }).nextStage, "fast_gate");
    assert.equal(step({ type: "fast_gate_finished", report: PASS_GATE("fast") }).nextStage, "diff_guard");
    assert.equal(step({ type: "diff_guard_finished", report: PASS_GUARD }).nextStage, "review");
    assert.equal(
      step({ type: "review_finished", passed: true, treeTampered: false }).nextStage,
      "archive_commit",
    );
    assert.equal(
      step({ type: "archive_commit_finished", passed: true }).nextStage,
      "completed",
    );
    assert.equal(run.status, "completed");
  });

  it("advances strict track across multiple waves, holdout, simplify, and milestone gate", () => {
    const waves = [makeWave(1, "running"), makeWave(2, "pending")];
    let run = makeRun({ track: "strict" });
    assert.equal(run.stage, "spec_review");

    const now = run.startedAt + 10_000;
    const step = (event: Parameters<typeof evaluateTransition>[0]["event"]) => {
      const dec = evaluateTransition({
        run,
        waves,
        findings: [],
        amendments: [],
        budget: DEFAULT_BUDGET_CONFIG,
        efficiency: { ...DEFAULT_EFFICIENCY_CONFIG, simplifyPolicy: "conditional" },
        event,
        now,
      });
      run = {
        ...run,
        stage: dec.nextStage,
        status: dec.nextStatus,
        currentWaveIndex: dec.nextWaveIndex,
        reviewRound: dec.nextReviewRound,
      };
      return dec;
    };

    // By default (strictSeparatePreflight=false), strict merges preflight into single-pass plan
    assert.equal(step({ type: "spec_review_passed" }).nextStage, "plan");
    // Plan pauses in waiting_approval by default when autoApprove=false
    const draftPlan = step({ type: "plan_submitted", autoApprove: false });
    assert.equal(draftPlan.nextStage, "plan");
    assert.equal(draftPlan.nextStatus, "waiting_approval");
    // Approving plan advances to waves
    assert.equal(step({ type: "plan_approved" }).nextStage, "waves");
    assert.equal(step({ type: "wave_submitted" }).nextStage, "fast_gate");
    assert.equal(step({ type: "fast_gate_finished", report: PASS_GATE("fast") }).nextStage, "diff_guard");

    // Wave 1 done -> advances to Wave 2
    waves[0].status = "passed";
    const toWave2 = step({ type: "diff_guard_finished", report: PASS_GUARD });
    assert.equal(toWave2.nextStage, "waves");
    assert.equal(toWave2.nextWaveIndex, 1);

    waves[1].status = "running";
    assert.equal(step({ type: "wave_submitted" }).nextStage, "fast_gate");
    assert.equal(step({ type: "fast_gate_finished", report: PASS_GATE("fast") }).nextStage, "diff_guard");
    waves[1].status = "passed";
    assert.equal(step({ type: "diff_guard_finished", report: PASS_GUARD }).nextStage, "holdout_gate");
    assert.equal(step({ type: "holdout_gate_finished", report: PASS_GATE("holdout") }).nextStage, "review");
    assert.equal(
      step({ type: "review_finished", passed: true, treeTampered: false }).nextStage,
      "simplify",
    );
    assert.equal(step({ type: "simplify_completed" }).nextStage, "milestone_gate");
    assert.equal(
      step({ type: "milestone_gate_finished", report: PASS_GATE("milestone") }).nextStage,
      "archive_commit",
    );
    assert.equal(step({ type: "archive_commit_finished", passed: true }).nextStage, "completed");
  });

  it("enforces Fail-Closed invariants: open P0/P1 findings and review tree tampering block advancement", () => {
    const run = makeRun({ stage: "review", track: "standard" });
    const blocking: FindingRecord[] = [
      {
        id: "fnd_1",
        runId: run.id,
        chainKey: "code:src/a.ts:123",
        severity: "P1",
        maxSeverity: "P1",
        dimension: "code",
        file: "src/a.ts",
        line: 12,
        title: "Missing error boundary",
        detail: "Unhandled rejection",
        fix: "Catch and surface error",
        status: "open",
        closureProof: null,
        reviewRound: 1,
        createdAt: run.startedAt,
        updatedAt: run.startedAt,
      },
    ];

    // Even if passed=true was passed in error, open P1 forces remediation!
    const dec = evaluateTransition({
      run,
      waves: [makeWave(1, "passed")],
      findings: blocking,
      amendments: [],
      budget: DEFAULT_BUDGET_CONFIG,
      event: { type: "review_finished", passed: true, treeTampered: false },
      now: run.startedAt + 1000,
    });
    assert.equal(dec.nextStage, "remediation");
    assert.equal(dec.nextStatus, "running");

    // Read-only review mutating workspace immediately blocks run
    const tampered = evaluateTransition({
      run,
      waves: [makeWave(1, "passed")],
      findings: [],
      amendments: [],
      budget: DEFAULT_BUDGET_CONFIG,
      event: { type: "review_finished", passed: true, treeTampered: true },
      now: run.startedAt + 1000,
    });
    assert.equal(tampered.nextStatus, "blocked");
    assert.match(tampered.blockedReason ?? "", /tree changed/i);
  });

  it("halts progression when a pending spec amendment awaits approval", () => {
    const run = makeRun({ stage: "waves" });
    const pending: AmendmentRecord[] = [
      {
        id: "amd_1",
        runId: run.id,
        waveId: "wave_1",
        targetFile: "openspec/changes/add-retry-policy/design.md",
        reason: "API signature changed",
        proposedChange: "Update timeout field to milliseconds",
        impact: "Client retry helper",
        status: "pending",
        decisionNote: null,
        createdAt: run.startedAt,
        decidedAt: null,
      },
    ];

    const dec = evaluateTransition({
      run,
      waves: [makeWave(1, "running")],
      findings: [],
      amendments: pending,
      budget: DEFAULT_BUDGET_CONFIG,
      event: { type: "wave_submitted" },
      now: run.startedAt + 1000,
    });
    assert.equal(dec.nextStatus, "waiting_approval");
    assert.equal(dec.nextStage, "waves");
  });

  it("halts progression when a pending clarification awaits operator answer and auto-approves plan when opted in", () => {
    const planRun = makeRun({ stage: "plan", track: "standard" });
    const halted = evaluateTransition({
      run: planRun,
      waves: [makeWave(1, "pending")],
      findings: [],
      amendments: [],
      clarifications: [
        {
          id: "clr_1",
          runId: planRun.id,
          stage: "plan",
          question: "Should legacy v1 tokens be rejected immediately?",
          context: "Both v1 and v2 parsers exist in repo",
          options: [{ label: "Keep v1 for 30 days", description: "", recommended: true }],
          recommendedOption: "Keep v1 for 30 days",
          status: "pending",
          answer: null,
          decisionClass: null,
          createdAt: planRun.startedAt,
          answeredAt: null,
        },
      ],
      budget: DEFAULT_BUDGET_CONFIG,
      event: { type: "plan_submitted", autoApprove: true },
      now: planRun.startedAt + 1000,
    });
    assert.equal(halted.nextStatus, "waiting_approval");
    assert.equal(halted.nextStage, "plan");

    const autoGo = evaluateTransition({
      run: planRun,
      waves: [makeWave(1, "pending")],
      findings: [],
      amendments: [],
      clarifications: [],
      budget: DEFAULT_BUDGET_CONFIG,
      event: { type: "plan_submitted", autoApprove: true },
      now: planRun.startedAt + 2000,
    });
    assert.equal(autoGo.nextStage, "waves");
    assert.equal(autoGo.nextStatus, "running");
  });

  it("trips 2-strike premise circuit breaker on repeated identical gate failure", () => {
    let run = makeRun({ stage: "fast_gate" });
    const waves = [makeWave(1, "running")];
    const now = run.startedAt + 5000;

    // Strike 1 routes to remediation
    const first = evaluateTransition({
      run,
      waves,
      findings: [],
      amendments: [],
      budget: { ...DEFAULT_BUDGET_CONFIG, maxPremiseStrikes: 2 },
      event: { type: "fast_gate_finished", report: FAIL_GATE("fast", "typecheck") },
      now,
    });
    assert.equal(first.nextStage, "remediation");
    assert.equal(first.nextPremiseStrikes, 1);

    // Strike 2 with same normalized failure trips circuit breaker
    run = {
      ...run,
      stage: "fast_gate",
      premiseStrikes: first.nextPremiseStrikes,
      lastPremiseHash: first.nextPremiseHash,
      checkLedger: first.nextCheckLedger,
    };
    const second = evaluateTransition({
      run,
      waves,
      findings: [],
      amendments: [],
      budget: { ...DEFAULT_BUDGET_CONFIG, maxPremiseStrikes: 2 },
      event: { type: "fast_gate_finished", report: FAIL_GATE("fast", "typecheck") },
      now: now + 5000,
    });
    assert.equal(second.nextStatus, "blocked");
    assert.equal(second.nextPremiseStrikes, 2);
    assert.match(second.blockedReason ?? "", /2-strike/i);

    assert.equal(
      computePremiseHash("fast_gate", "Failed at line 12 sha abcdef1234"),
      computePremiseHash("fast_gate", "Failed at line 99 sha 9876543210"),
    );
  });

  it("enforces token and wall-clock budget ceilings", () => {
    const run = makeRun({ tokensUsed: 2_000_000 });
    const check = evaluateBudget(run, DEFAULT_BUDGET_CONFIG, run.startedAt + 1000);
    assert.equal(check.exceeded, true);
    assert.match(check.reason ?? "", /Token budget/i);
    const d = evaluateTransition({
      run: makeRun({ track: "strict", stage: "waves" }),
      waves: [makeWave(1, "passed"), makeWave(2, "pending")],
      findings: [],
      amendments: [],
      budget: DEFAULT_BUDGET_CONFIG,
      event: { type: "all_waves_passed" },
      now: 1_700_000_005_000,
    });
    assert.equal(d.nextStatus, "blocked");
    assert.equal(d.nextStage, "waves");

    const ok = evaluateTransition({
      run: makeRun({ track: "strict", stage: "waves" }),
      waves: [makeWave(1, "passed"), makeWave(2, "passed")],
      findings: [],
      amendments: [],
      budget: DEFAULT_BUDGET_CONFIG,
      event: { type: "all_waves_passed" },
      now: 1_700_000_005_000,
    });
    assert.equal(ok.nextStatus, "running");
    assert.equal(ok.nextStage, "holdout_gate");
  });

  it("starts standard track directly at plan (merging preflight) while keeping legacy preflight->plan transition safe", () => {
    assert.equal(getInitialStage("lite"), "waves");
    assert.equal(getInitialStage("standard"), "plan");
    assert.equal(getInitialStage("strict"), "spec_review");

    // Backwards compatibility: an existing standard run already sitting in preflight still transitions to plan
    const legacyStandard = makeRun({ track: "standard", stage: "preflight" });
    const dec = evaluateTransition({
      run: legacyStandard,
      waves: [makeWave(1, "pending")],
      findings: [],
      amendments: [],
      budget: DEFAULT_BUDGET_CONFIG,
      event: { type: "preflight_completed" },
      now: legacyStandard.startedAt + 1000,
    });
    assert.equal(dec.nextStage, "plan");
    assert.equal(dec.nextStatus, "running");
  });

  it("P1-1: never discards passed review when budget ceiling hits and excludes paused/approval idle time from activeDurationMs", () => {
    const start = 1_700_000_000_000;
    // 1. Run waited 5 hours paused/waiting_approval, only 15 min active -> must NOT exceed 120m budget!
    const pausedRun = makeRun({
      startedAt: start,
      activeDurationMs: 15 * 60_000,
      activeSince: null,
      status: "waiting_approval",
    });
    assert.equal(computeActiveDurationMs(pausedRun, start + 5 * 3_600_000), 15 * 60_000);
    assert.equal(
      evaluateBudget(
        pausedRun,
        { ...DEFAULT_BUDGET_CONFIG, maxDurationMin: 120 },
        start + 5 * 3_600_000,
      ).exceeded,
      false,
    );

    // 2. Active execution exceeds 120m right as review_finished(passed=true) arrives ->
    // MUST preserve nextStage="milestone_gate" and nextReviewRound (never discard passed review back to "review")!
    const overRun = makeRun({
      track: "standard",
      stage: "review",
      status: "waiting_agent",
      reviewRound: 1,
      startedAt: start,
      activeDurationMs: 125 * 60_000,
      activeSince: start + 125 * 60_000,
    });
    const decision = evaluateTransition({
      run: overRun,
      waves: [makeWave(1, "passed")],
      findings: [],
      amendments: [],
      budget: { ...DEFAULT_BUDGET_CONFIG, maxDurationMin: 120 },
      event: { type: "review_finished", passed: true, treeTampered: false },
      now: start + 126 * 60_000,
    });
    assert.equal(decision.nextStage, "milestone_gate");
    assert.equal(decision.nextReviewRound, 2);
    assert.equal(decision.nextStatus, "blocked");
    assert.match(decision.blockedReason ?? "", /Duration ceiling reached.*active/i);

    // 3. P0-2: diff_guard_finished MUST block instead of advancing to review when another wave is still failed!
    const diffGuardRun = makeRun({
      track: "standard",
      stage: "diff_guard",
      currentWaveIndex: 0,
    });
    const failedRemaining = evaluateTransition({
      run: diffGuardRun,
      waves: [makeWave(1, "passed"), makeWave(2, "failed")],
      findings: [],
      amendments: [],
      budget: DEFAULT_BUDGET_CONFIG,
      event: {
        type: "diff_guard_finished",
        report: { passed: true, scannedFiles: 1, violations: [], ranAt: start + 2000 },
      },
      now: start + 2000,
    });
    assert.equal(failedRemaining.nextStage, "waves");
    assert.equal(failedRemaining.nextStatus, "blocked");
    assert.match(failedRemaining.blockedReason ?? "", /failed wave/i);

    // 4. P2-R2-4: diff_guard_finished MUST block IMMEDIATELY when BOTH a failed wave AND a pending wave exist (failed checked BEFORE pending)
    const failedAndPending = evaluateTransition({
      run: diffGuardRun,
      waves: [makeWave(1, "passed"), makeWave(2, "failed"), makeWave(3, "pending")],
      findings: [],
      amendments: [],
      budget: DEFAULT_BUDGET_CONFIG,
      event: {
        type: "diff_guard_finished",
        report: { passed: true, scannedFiles: 1, violations: [], ranAt: start + 2500 },
      },
      now: start + 2500,
    });
    assert.equal(failedAndPending.nextStage, "waves");
    assert.equal(failedAndPending.nextStatus, "blocked");
    assert.match(failedAndPending.blockedReason ?? "", /failed wave/i);

    // 5. P2-5: Legacy active row with activeSince=null falls back to updatedAt (not ancient startedAt)
    const legacyActive = makeRun({
      startedAt: start - 10 * 3_600_000,
      updatedAt: start,
      activeDurationMs: 0,
      activeSince: null,
      status: "waiting_agent",
    });
    assert.equal(computeActiveDurationMs(legacyActive, start + 5 * 60_000), 5 * 60_000);
  });

  it("supports configurable 3-layer efficiency resolution, strictSeparatePreflight, conditional simplify, and maxReviewRounds=3 default", () => {
    assert.equal(DEFAULT_BUDGET_CONFIG.maxReviewRounds, 3);
    assert.equal(detectEfficiencyPreset(DEFAULT_EFFICIENCY_CONFIG), "balanced");
    assert.equal(detectEfficiencyPreset(EFFICIENCY_PRESETS.fast), "fast");
    assert.equal(detectEfficiencyPreset(EFFICIENCY_PRESETS.strict_audit), "strict_audit");
    assert.equal(
      detectEfficiencyPreset({ ...DEFAULT_EFFICIENCY_CONFIG, reviewDiffInlineMaxBytes: 30_000 }),
      "custom",
    );

    // 3-layer resolution: Global -> Project -> Per-Run
    const resolved = resolveEffectiveEfficiency(
      EFFICIENCY_PRESETS.balanced,
      { reviewDiffMode: "index_only", simplifyPolicy: "always" },
      { reviewDiffMode: "inline_full", warmWorkerFixMaxAttempts: 2 },
    );
    assert.equal(resolved.reviewDiffMode, "inline_full");
    assert.equal(resolved.simplifyPolicy, "always");
    assert.equal(resolved.warmWorkerFixMaxAttempts, 2);
    assert.equal(resolved.reviewReverifyPanelMode, "full_panel");

    // strictSeparatePreflight=true restores dedicated preflight stage before plan
    const now = 1_700_000_010_000;
    const strictSpecRun = makeRun({ track: "strict", stage: "spec_review" });
    const separateDec = evaluateTransition({
      run: strictSpecRun,
      waves: [],
      findings: [],
      amendments: [],
      budget: DEFAULT_BUDGET_CONFIG,
      efficiency: { ...DEFAULT_EFFICIENCY_CONFIG, strictSeparatePreflight: true },
      event: { type: "spec_review_passed" },
      now,
    });
    assert.equal(separateDec.nextStage, "preflight");

    assert.equal(DEFAULT_EFFICIENCY_CONFIG.outOfScopeReviewMode, "review_panel");
    assert.equal(DEFAULT_EFFICIENCY_CONFIG.simplifyPolicy, "off");

    // Default simplifyPolicy="off" skips simplify even for large strict diffs
    const strictReviewRun = makeRun({ track: "strict", stage: "review" });
    const defaultOffDec = evaluateTransition({
      run: strictReviewRun,
      waves: [makeWave(1, "passed")],
      findings: [],
      amendments: [],
      budget: DEFAULT_BUDGET_CONFIG,
      efficiency: DEFAULT_EFFICIENCY_CONFIG,
      diffMetrics: { changedFilesCount: 10, changedLinesCount: 500 },
      event: { type: "review_finished", passed: true, treeTampered: false },
      now,
    });
    assert.equal(defaultOffDec.nextStage, "milestone_gate");
    assert.equal(defaultOffDec.simplifySkippedReason, "simplifyPolicy=off");

    // Conditional simplify matrix (when opted in)
    const condEff = { ...DEFAULT_EFFICIENCY_CONFIG, simplifyPolicy: "conditional" as const };
    const smallDiffDec = evaluateTransition({
      run: strictReviewRun,
      waves: [makeWave(1, "passed")],
      findings: [],
      amendments: [],
      budget: DEFAULT_BUDGET_CONFIG,
      efficiency: condEff,
      diffMetrics: { changedFilesCount: 2, changedLinesCount: 80 },
      event: { type: "review_finished", passed: true, treeTampered: false },
      now,
    });
    assert.equal(smallDiffDec.nextStage, "milestone_gate");
    assert.match(smallDiffDec.simplifySkippedReason ?? "", /below threshold/i);

    const largeLinesDec = evaluateTransition({
      run: strictReviewRun,
      waves: [makeWave(1, "passed")],
      findings: [],
      amendments: [],
      budget: DEFAULT_BUDGET_CONFIG,
      efficiency: condEff,
      diffMetrics: { changedFilesCount: 1, changedLinesCount: 240 },
      event: { type: "review_finished", passed: true, treeTampered: false },
      now,
    });
    assert.equal(largeLinesDec.nextStage, "simplify");
    assert.equal(largeLinesDec.simplifySkippedReason, null);

    const manyFilesDec = evaluateTransition({
      run: strictReviewRun,
      waves: [makeWave(1, "passed")],
      findings: [],
      amendments: [],
      budget: DEFAULT_BUDGET_CONFIG,
      efficiency: condEff,
      diffMetrics: { changedFilesCount: 5, changedLinesCount: 25 },
      event: { type: "review_finished", passed: true, treeTampered: false },
      now,
    });
    assert.equal(manyFilesDec.nextStage, "simplify");

    // standard track opts into simplify only when simplifyPolicy="always"; lite always skips
    assert.equal(
      shouldRunSimplify("standard", DEFAULT_EFFICIENCY_CONFIG, {
        changedFilesCount: 20,
        changedLinesCount: 1000,
      }).run,
      false,
    );
    assert.equal(
      shouldRunSimplify(
        "standard",
        { ...DEFAULT_EFFICIENCY_CONFIG, simplifyPolicy: "always" },
        { changedFilesCount: 1, changedLinesCount: 5 },
      ).run,
      true,
    );
    assert.equal(
      shouldRunSimplify(
        "strict",
        { ...DEFAULT_EFFICIENCY_CONFIG, simplifyPolicy: "off" },
        { changedFilesCount: 20, changedLinesCount: 1000 },
      ).run,
      false,
    );
    assert.equal(
      shouldRunSimplify(
        "lite",
        { ...DEFAULT_EFFICIENCY_CONFIG, simplifyPolicy: "always" },
        { changedFilesCount: 20, changedLinesCount: 1000 },
      ).run,
      false,
    );

    // P2-10: 4 KB UI lower bound (4000 bytes) parses cleanly without Zod rejection
    assert.equal(
      efficiencyConfigSchema.parse({ reviewDiffInlineMaxBytes: 4_000 }).reviewDiffInlineMaxBytes,
      4_000,
    );

    // P2-11 & P2-N2: Dynamic displayed stages reflect merged inline preflight AND conditionally skipped simplify
    const strictMergedStages = getDisplayedTrackStages(
      { track: "strict", stage: "waves" },
      { ...DEFAULT_EFFICIENCY_CONFIG, simplifyPolicy: "conditional" },
      [{ kind: "stage.transition", stage: "plan" }],
    );
    assert.ok(!strictMergedStages.includes("preflight"));
    assert.ok(strictMergedStages.includes("simplify"));

    // Conditionally skipped simplify MUST disappear from milestone_gate progress bar once simplify.skipped fired
    const strictSkippedSimplifyStages = getDisplayedTrackStages(
      { track: "strict", stage: "milestone_gate" },
      DEFAULT_EFFICIENCY_CONFIG,
      [{ kind: "simplify.skipped", stage: "milestone_gate" }],
    );
    assert.ok(!strictSkippedSimplifyStages.includes("preflight"));
    assert.ok(!strictSkippedSimplifyStages.includes("simplify"));

    // Dedicated preflight that actually ran remains visible even if settings later toggle
    const strictDedicatedRanStages = getDisplayedTrackStages(
      { track: "strict", stage: "waves" },
      DEFAULT_EFFICIENCY_CONFIG,
      [{ kind: "stage.dispatched", stage: "preflight" }],
    );
    assert.ok(strictDedicatedRanStages.includes("preflight"));

    const strictSeparateStages = getDisplayedTrackStages(
      { track: "strict", stage: "spec_review" },
      { ...DEFAULT_EFFICIENCY_CONFIG, strictSeparatePreflight: true, simplifyPolicy: "off" },
    );
    assert.ok(strictSeparateStages.includes("preflight"));
    assert.ok(!strictSeparateStages.includes("simplify"));

    const stdAlwaysSimplifyStages = getDisplayedTrackStages(
      { track: "standard", stage: "simplify" },
      { ...DEFAULT_EFFICIENCY_CONFIG, simplifyPolicy: "always" },
    );
    assert.ok(stdAlwaysSimplifyStages.includes("simplify"));
    assert.ok(stdAlwaysSimplifyStages.indexOf("simplify") > 0);
  });

  it("enforces check-ledger invariants: zero-item blocking, cwd-scoped check IDs, optional warnings, isolated Diff Guard scopes, and blocked duration exclusion", () => {
    const now = 1_700_000_100_000;

    // 1. checkIdForGate separates same gateId/command across different cwdRelative while preserving cwd-less compatibility
    const rootId = checkIdForGate("fast", "unit", "npm test");
    const rootIdNull = checkIdForGate("fast", "unit", "npm test", null);
    const pkgId = checkIdForGate("fast", "unit", "npm test", "packages/core");
    assert.equal(rootId, rootIdNull);
    assert.notEqual(rootId, pkgId);

    // 2. evaluateGateOutcome ALWAYS blocks zero executed checks when obligation is required/missing (even if legacy host says passed:true)
    const legacyZeroPass: GateRunSummary = {
      kind: "fast",
      passed: true,
      treeTampered: false,
      beforeFingerprint: null,
      afterFingerprint: null,
      results: [],
      ranAt: now,
    };
    assert.equal(evaluateGateOutcome({ summary: legacyZeroPass }).verdict, "blocked_unconfigured");
    assert.equal(
      evaluateGateOutcome({
        summary: legacyZeroPass,
        obligation: {
          kind: "fast",
          required: false,
          reason: "docs-only change",
          source: "declared",
          updatedAt: now,
        },
      }).verdict,
      "not_applicable",
    );

    // 3. state-machine blocks empty gate when executedCount=0 or obligation is required, and excludes blocked time from activeDurationMs
    const blockedRun = makeRun({
      stage: "fast_gate",
      status: "blocked",
      activeDurationMs: 60_000,
      activeSince: now - 300_000,
    });
    assert.equal(computeActiveDurationMs(blockedRun, now), 60_000);

    const emptyFastDec = evaluateTransition({
      run: makeRun({ stage: "fast_gate" }),
      waves: [makeWave(1, "running")],
      findings: [],
      amendments: [],
      budget: DEFAULT_BUDGET_CONFIG,
      event: {
        type: "fast_gate_finished",
        report: { ...legacyZeroPass, passed: false, executedCount: 0, unconfigured: true },
      },
      now,
    });
    assert.equal(emptyFastDec.nextStatus, "blocked");
    assert.equal(emptyFastDec.nextStage, "fast_gate");

    // 4. Optional gate failure emits warnings & passes without adding strikes or pendingCommands
    const optionalSummary: GateRunSummary = {
      kind: "fast",
      passed: true,
      treeTampered: false,
      executedCount: 2,
      beforeFingerprint: null,
      afterFingerprint: null,
      results: [
        {
          id: "req",
          name: "typecheck",
          command: "npm run typecheck",
          passed: true,
          required: true,
          exitCode: 0,
          durationMs: 100,
          timedOut: false,
          outputTail: "",
        },
        {
          id: "opt",
          name: "optional-lint",
          command: "npm run lint",
          passed: false,
          required: false,
          exitCode: 1,
          durationMs: 50,
          timedOut: false,
          outputTail: "lint warning",
        },
      ],
      ranAt: now,
    };
    const optOutcome = evaluateGateOutcome({ summary: optionalSummary });
    assert.equal(optOutcome.verdict, "passed");
    assert.ok(optOutcome.warnings && optOutcome.warnings.length === 1);
    const afterOpt = applyGateSummary({
      ledger: null,
      kind: "fast",
      summary: optionalSummary,
      now,
    });
    assert.equal(afterOpt.failingCheckIds.length, 0);
    assert.equal(pendingCommandsFor(afterOpt.ledger, "fast").length, 0);

    // 5. Required failure retains pendingCommand, merges ahead of newly configured commands, and survives unrelated Fast Gate pass
    const reqFailSummary = FAIL_GATE("fast", "csv-behavior");
    const afterReqFail = applyGateSummary({
      ledger: null,
      kind: "fast",
      summary: reqFailSummary,
      now,
    });
    const mergedCmds = mergePendingCommands(pendingCommandsFor(afterReqFail.ledger, "fast"), [
      {
        id: "new-gate",
        name: "lint",
        command: "npm run lint",
        timeoutSec: 60,
        required: true,
        enabled: true,
      },
    ]);
    assert.equal(mergedCmds[0]?.command, "npm test");
    assert.equal(mergedCmds[1]?.command, "npm run lint");

    // Diff Guard scope isolation: Slice A failure is NOT cleared by Fast Gate pass or Slice B pass
    const dgFailReport: AntiGoodhartReport = {
      passed: false,
      scannedFiles: 1,
      violations: [
        {
          ruleId: "test-skip-added",
          severity: "error",
          file: "test/a.test.ts",
          line: 3,
          message: "skip added",
          excerpt: "skip directive",
        },
      ],
      ranAt: now,
    };
    const dgAfterA = applyDiffGuardReport({
      ledger: afterReqFail.ledger,
      report: dgFailReport,
      scopeKey: "w1a",
      now,
    });
    const dgAfterBPass = applyDiffGuardReport({
      ledger: dgAfterA.ledger,
      report: PASS_GUARD,
      scopeKey: "w1b",
      now: now + 100,
    });
    const sliceAEntry = dgAfterBPass.ledger.entries.find(
      (e) => e.kind === "diff_guard" && e.scopeKey === "w1a",
    );
    assert.equal(sliceAEntry?.strikes, 1);
    assert.equal(sliceAEntry?.pending, true);

    // State machine: Fast Gate pass after Diff Guard failure #1 MUST NOT zero Diff Guard strike -> 2nd identical Diff Guard failure trips 2-strike!
    let dgRun = makeRun({
      stage: "diff_guard",
      checkLedger: dgAfterBPass.ledger,
    });
    const afterFastPass = evaluateTransition({
      run: { ...dgRun, stage: "fast_gate" },
      waves: [makeWave(1, "running")],
      findings: [],
      amendments: [],
      budget: { ...DEFAULT_BUDGET_CONFIG, maxPremiseStrikes: 2 },
      event: {
        type: "fast_gate_finished",
        report: {
          kind: "fast",
          passed: true,
          treeTampered: false,
          executedCount: 1,
          beforeFingerprint: null,
          afterFingerprint: null,
          results: [
            {
              id: "g1",
              name: "typecheck",
              command: "npm test",
              passed: true,
              required: true,
              exitCode: 0,
              durationMs: 10,
              timedOut: false,
              outputTail: "",
            },
          ],
          ranAt: now + 200,
        },
      },
      now: now + 200,
    });
    assert.equal(afterFastPass.nextStage, "diff_guard");
    assert.equal(afterFastPass.nextPremiseStrikes, 1);

    // Second un-scoped diff_guard failure on same rule increments to 2 and trips breaker
    const unScopedDg1 = applyDiffGuardReport({
      ledger: null,
      report: dgFailReport,
      now,
    });
    dgRun = makeRun({ stage: "fast_gate", checkLedger: unScopedDg1.ledger });
    const fastBeforeDg2 = evaluateTransition({
      run: dgRun,
      waves: [makeWave(1, "running")],
      findings: [],
      amendments: [],
      budget: { ...DEFAULT_BUDGET_CONFIG, maxPremiseStrikes: 2 },
      event: {
        type: "fast_gate_finished",
        report: {
          kind: "fast",
          passed: true,
          treeTampered: false,
          executedCount: 1,
          beforeFingerprint: null,
          afterFingerprint: null,
          results: [
            {
              id: "g_ok",
              name: "ok",
              command: "true",
              passed: true,
              required: true,
              exitCode: 0,
              durationMs: 1,
              timedOut: false,
              outputTail: "",
            },
          ],
          ranAt: now + 300,
        },
      },
      now: now + 300,
    });
    assert.equal(fastBeforeDg2.nextStage, "diff_guard");
    const dg2 = evaluateTransition({
      run: { ...dgRun, stage: fastBeforeDg2.nextStage, checkLedger: fastBeforeDg2.nextCheckLedger },
      waves: [makeWave(1, "running")],
      findings: [],
      amendments: [],
      budget: { ...DEFAULT_BUDGET_CONFIG, maxPremiseStrikes: 2 },
      event: { type: "diff_guard_finished", report: dgFailReport },
      now: now + 400,
    });
    assert.equal(dg2.nextStatus, "blocked");
    assert.match(dg2.blockedReason ?? "", /2-strike/i);

    // 6. markReasonCheckPassed clears only matching kind while preserving other pending entries
    const withSpecStrike = applyReasonStrike({
      ledger: dgAfterBPass.ledger,
      kind: "spec_review",
      label: "Spec review",
      reasonKey: "hash_spec",
      reason: "missing tasks",
      now,
    });
    const clearedSpec = markReasonCheckPassed({
      ledger: withSpecStrike.ledger,
      kind: "spec_review",
      now: now + 500,
    });
    assert.equal(
      clearedSpec.entries.find((e) => e.kind === "spec_review")?.pending,
      false,
    );
    assert.equal(
      clearedSpec.entries.find((e) => e.kind === "diff_guard" && e.scopeKey === "w1a")?.pending,
      true,
    );

    // 7. Warn-only Anti-Goodhart reports (audit_warn mode) NEVER accumulate strikes or trigger 2-strike breaker
    const warnOnlyReport: AntiGoodhartReport = {
      passed: true,
      scannedFiles: 2,
      violations: [
        {
          ruleId: "test-skip-added",
          severity: "warn",
          file: "test/foo.test.ts",
          line: 10,
          message: "Added .skip",
          excerpt: "it.skip",
        },
        {
          ruleId: "out-of-scope",
          severity: "warn",
          file: "src/shared.ts",
          line: null,
          message: "Out of scope",
          excerpt: "src/shared.ts",
        },
      ],
      ranAt: now + 600,
    };
    const afterWarnOnly = applyDiffGuardReport({
      ledger: null,
      report: warnOnlyReport,
      now: now + 600,
    });
    assert.equal(afterWarnOnly.failingCheckIds.length, 0);
    assert.equal(maxLedgerStrikes(afterWarnOnly.ledger), 0);
    assert.equal(afterWarnOnly.ledger.entries.some((e) => e.pending), false);
  });

  it("enforces strict review seat sufficiency, requiredSlots vote check, and blind-review redaction", () => {
    const now = 1_700_000_200_000;
    const shortCheck = checkReviewSeatSufficiency({
      availableSeats: 1,
      requiredSlots: 2,
      track: "strict",
    });
    assert.equal(shortCheck.sufficient, false);
    assert.match(shortCheck.reason ?? "", /never downgrades to a single reviewer/i);

    const voteA: ReviewVoteRecord = {
      id: "rv_a",
      runId: "run_sample001",
      reviewRound: 1,
      slotIndex: 0,
      threadId: "thr_rev_a",
      candidateId: "c_a",
      providerId: "pi",
      model: "model-a",
      vendorFamily: "deepseek",
      lens: "spec-and-edge",
      status: "running",
      verdict: null,
      summary: null,
      findingsCount: 0,
      error: null,
      createdAt: now,
      completedAt: null,
    };
    const voteB: ReviewVoteRecord = {
      ...voteA,
      id: "rv_b",
      slotIndex: 1,
      threadId: "thr_rev_b",
      candidateId: "c_b",
      providerId: "codex",
      model: "gpt-5.4",
      vendorFamily: "openai",
      lens: "security-and-regressions",
      status: "submitted",
      verdict: "fail",
      summary: "Secret P1 finding detail",
      findingsCount: 1,
      completedAt: now + 100,
    };

    // Required 2 seats with only 1 vote recorded fails closed
    const singleVotePanel = aggregateReviewPanel({
      runId: "run_sample001",
      reviewRound: 1,
      existingFindings: [],
      votes: [
        {
          vote: { ...voteB, status: "submitted", verdict: "pass" },
          payload: { verdict: "pass", summary: "Clean", findings: [], closures: [] },
        },
      ],
      treeTampered: false,
      requiredSlots: 2,
      now,
    });
    assert.equal(singleVotePanel.effectivePassed, false);
    assert.match(singleVotePanel.gapErrors.join(" "), /Insufficient qualified review seats: 1\/2/);

    // Blind review redacts peer conclusions for an unvoted current-round reviewer
    const events: AuditEventRecord[] = [
      {
        id: "evt_1",
        runId: "run_sample001",
        kind: "review.vote_received",
        stage: "review",
        message: "Reviewer #2 voted FAIL: Secret P1 finding detail",
        payload: { reviewRound: 1, verdict: "fail" },
        createdAt: now + 100,
      },
    ];
    const unvotedView = redactBlindReview({
      votes: [voteA, voteB],
      events,
      currentRound: 1,
      callerThreadId: "thr_rev_a",
      reviewerThreadIds: ["thr_rev_a", "thr_rev_b"],
    });
    assert.equal(unvotedView.redacted, true);
    assert.equal(unvotedView.votes[1]?.verdict, null);
    assert.equal(unvotedView.votes[1]?.summary, null);
    assert.equal(unvotedView.events[0]?.message, BLIND_REVIEW_WITHHELD_MESSAGE);

    const votedView = redactBlindReview({
      votes: [voteA, voteB],
      events,
      currentRound: 1,
      callerThreadId: "thr_rev_b",
      reviewerThreadIds: ["thr_rev_a", "thr_rev_b"],
    });
    assert.equal(votedView.redacted, false);
    assert.equal(votedView.votes[1]?.summary, "Secret P1 finding detail");
  });
});
