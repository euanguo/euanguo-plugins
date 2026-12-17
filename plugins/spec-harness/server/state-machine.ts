import { createHash } from "node:crypto";
import {
  type AmendmentRecord,
  type AntiGoodhartReport,
  type BudgetConfig,
  type CheckLedger,
  type ClarificationRecord,
  DEFAULT_EFFICIENCY_CONFIG,
  type EfficiencyConfig,
  type FindingRecord,
  type GateObligation,
  type GateRunSummary,
  type ModelStage,
  type RunRecord,
  type RunStage,
  type RunStatus,
  TRACK_STAGES,
  type Track,
  type WaveRecord,
} from "../lib/schemas.ts";
import {
  applyDiffGuardReport,
  applyGateSummary,
  applyReasonStrike,
  checkLedgerOf,
  evaluateGateOutcome,
  markReasonCheckPassed,
  maxLedgerStrikes,
  resolveRetiredDiffGuardScopesForWaves,
  trippedCheckIds,
  unresolvedRetiredDiffGuardEntries,
} from "./check-ledger.ts";
import { hasBlockingFindings } from "./findings.ts";

export function getTrackStages(track: Track): readonly RunStage[] {
  return TRACK_STAGES[track];
}

export function getInitialStage(track: Track): RunStage {
  return TRACK_STAGES[track][0] ?? "waves";
}

export function trackHasStage(track: Track, stage: RunStage): boolean {
  return TRACK_STAGES[track].includes(stage);
}

export function stageToModelStage(stage: RunStage): ModelStage | null {
  switch (stage) {
    case "spec_review":
      return "spec_review";
    case "preflight":
      return "preflight";
    case "plan":
      return "plan";
    case "waves":
      return "worker";
    case "review":
      return "diff_review";
    case "remediation":
      return "remediation";
    case "simplify":
      return "simplify";
    case "fast_gate":
    case "diff_guard":
    case "holdout_gate":
    case "milestone_gate":
    case "archive_commit":
    case "completed":
      return null;
  }
}

export function isHostStage(stage: RunStage): boolean {
  return stageToModelStage(stage) === null && stage !== "completed";
}

export function computePremiseHash(stage: RunStage, reason: string): string {
  const normalized = reason
    .toLowerCase()
    .replace(/0x[0-9a-f]+/g, "<hex>")
    .replace(/\b[0-9a-f]{7,40}\b/g, "<sha>")
    .replace(/\b\d+\b/g, "<n>")
    .replace(/\s+/g, " ")
    .trim();
  return createHash("sha256")
    .update(`${stage}::${normalized}`)
    .digest("hex")
    .slice(0, 16);
}

export interface BudgetCheckResult {
  readonly exceeded: boolean;
  readonly reason: string | null;
}

export function computeActiveDurationMs(
  run: Pick<RunRecord, "startedAt"> &
    Partial<Pick<RunRecord, "status" | "activeDurationMs" | "activeSince" | "updatedAt">>,
  now: number,
): number {
  const base = Math.max(0, run.activeDurationMs ?? 0);
  const status = run.status;
  const isActive =
    status === undefined || status === "running" || status === "waiting_agent";
  if (!isActive) return base;
  const since = run.activeSince ?? run.updatedAt ?? run.startedAt;
  return base + Math.max(0, now - since);
}

export function evaluateBudget(
  run: Pick<RunRecord, "tokensUsed" | "startedAt" | "reviewRound" | "premiseStrikes"> &
    Partial<Pick<RunRecord, "status" | "activeDurationMs" | "activeSince" | "updatedAt">>,
  budget: BudgetConfig,
  now: number,
): BudgetCheckResult {
  if (run.tokensUsed >= budget.maxTokens) {
    return {
      exceeded: true,
      reason: `Token budget exceeded (${run.tokensUsed.toLocaleString()} / ${budget.maxTokens.toLocaleString()}).`,
    };
  }
  const elapsedMin = Math.floor(computeActiveDurationMs(run, now) / 60_000);
  if (elapsedMin >= budget.maxDurationMin) {
    return {
      exceeded: true,
      reason: `Duration ceiling reached (${elapsedMin}m / ${budget.maxDurationMin}m active).`,
    };
  }
  if (run.reviewRound > budget.maxReviewRounds) {
    return {
      exceeded: true,
      reason: `Maximum review rounds exceeded (${run.reviewRound} / ${budget.maxReviewRounds}).`,
    };
  }
  if (run.premiseStrikes >= budget.maxPremiseStrikes) {
    return {
      exceeded: true,
      reason: `2-strike premise circuit breaker tripped (${run.premiseStrikes}/${budget.maxPremiseStrikes} repeated failures on same root cause).`,
    };
  }
  return { exceeded: false, reason: null };
}

export function resolveEffectiveBudget(
  globalBudget: BudgetConfig,
  override: Pick<
    import("../lib/schemas.ts").RunOptionsOverride,
    "maxTokens" | "maxDurationMin" | "maxReviewRounds" | "maxPremiseStrikes"
  > | null | undefined,
): BudgetConfig {
  if (!override) return globalBudget;
  return {
    maxTokens: override.maxTokens ?? globalBudget.maxTokens,
    maxDurationMin: override.maxDurationMin ?? globalBudget.maxDurationMin,
    maxReviewRounds: override.maxReviewRounds ?? globalBudget.maxReviewRounds,
    maxPremiseStrikes: override.maxPremiseStrikes ?? globalBudget.maxPremiseStrikes,
  };
}

export interface HitBudgetCeilings {
  readonly exceeded: boolean;
  readonly reason: string | null;
  readonly reviewCap: boolean;
  readonly durationCap: boolean;
  readonly tokensCap: boolean;
  readonly strikesCap: boolean;
}

/** Detects which budget/round ceilings an active or blocked run has already reached. */
export function detectHitBudgetCeilings(
  run: Pick<RunRecord, "tokensUsed" | "startedAt" | "reviewRound" | "premiseStrikes"> &
    Partial<
      Pick<RunRecord, "status" | "activeDurationMs" | "activeSince" | "updatedAt" | "blockedReason">
    >,
  budget: BudgetConfig,
  now: number,
): HitBudgetCeilings {
  const evalResult = evaluateBudget(run, budget, now);
  const elapsedMin = Math.floor(computeActiveDurationMs(run, now) / 60_000);
  const blocked = run.blockedReason ?? "";
  return {
    exceeded: evalResult.exceeded,
    reason: evalResult.reason,
    reviewCap:
      run.reviewRound >= budget.maxReviewRounds ||
      /maxReviewRounds|maximum review rounds/i.test(blocked),
    durationCap:
      elapsedMin >= budget.maxDurationMin || /duration ceiling/i.test(blocked),
    tokensCap: run.tokensUsed >= budget.maxTokens || /token budget/i.test(blocked),
    strikesCap:
      run.premiseStrikes >= budget.maxPremiseStrikes ||
      /2-strike|premise circuit breaker/i.test(blocked),
  };
}

export type TransitionEvent =
  | { readonly type: "spec_review_passed" }
  | { readonly type: "spec_review_failed"; readonly reason: string }
  | { readonly type: "preflight_completed" }
  | { readonly type: "plan_submitted"; readonly autoApprove: boolean }
  | { readonly type: "plan_approved" }
  | { readonly type: "plan_failed"; readonly reason: string }
  | { readonly type: "wave_submitted" }
  | { readonly type: "all_waves_passed" }
  | {
      readonly type: "fast_gate_finished";
      readonly report: GateRunSummary;
      readonly obligation?: GateObligation | null;
    }
  | {
      readonly type: "diff_guard_finished";
      readonly report: AntiGoodhartReport;
    }
  | {
      readonly type: "holdout_gate_finished";
      readonly report: GateRunSummary;
      readonly obligation?: GateObligation | null;
    }
  | {
      readonly type: "review_finished";
      readonly passed: boolean;
      readonly treeTampered: boolean;
      readonly parseError?: string | null;
      readonly alreadyCountedRound?: boolean;
      readonly fromArbitratedRemediation?: boolean;
    }
  | { readonly type: "remediation_submitted" }
  | { readonly type: "simplify_completed"; readonly codeChanged?: boolean }
  | {
      readonly type: "milestone_gate_finished";
      readonly report: GateRunSummary;
      readonly obligation?: GateObligation | null;
    }
  | {
      readonly type: "archive_commit_finished";
      readonly passed: boolean;
      readonly reason?: string | null;
    };

export interface DiffMetrics {
  readonly changedFilesCount: number;
  readonly changedLinesCount: number;
}

export function shouldRunSimplify(
  track: Track,
  efficiency: EfficiencyConfig = DEFAULT_EFFICIENCY_CONFIG,
  diffMetrics?: DiffMetrics | null,
): { readonly run: boolean; readonly reason: string } {
  if (track === "lite") {
    return { run: false, reason: "lite track skips simplify pass" };
  }
  if (efficiency.simplifyPolicy === "off") {
    return { run: false, reason: "simplifyPolicy=off" };
  }
  if (efficiency.simplifyPolicy === "always") {
    return { run: true, reason: "simplifyPolicy=always" };
  }
  if (track !== "strict") {
    return {
      run: false,
      reason: "standard track skips conditional simplify by default (set simplifyPolicy=always to opt in)",
    };
  }
  if (!diffMetrics) {
    return {
      run: true,
      reason: "strict conditional simplify (metrics unavailable; defaulting to run)",
    };
  }
  const linesHit = diffMetrics.changedLinesCount >= efficiency.simplifyMinChangedLines;
  const filesHit = diffMetrics.changedFilesCount >= efficiency.simplifyMinChangedFiles;
  if (linesHit || filesHit) {
    return {
      run: true,
      reason: `changedLines=${diffMetrics.changedLinesCount} (min ${efficiency.simplifyMinChangedLines}), changedFiles=${diffMetrics.changedFilesCount} (min ${efficiency.simplifyMinChangedFiles})`,
    };
  }
  return {
    run: false,
    reason: `below threshold (changedLines=${diffMetrics.changedLinesCount} < ${efficiency.simplifyMinChangedLines} and changedFiles=${diffMetrics.changedFilesCount} < ${efficiency.simplifyMinChangedFiles})`,
  };
}

export interface TransitionDecision {
  readonly nextStage: RunStage;
  readonly nextStatus: RunStatus;
  readonly nextWaveIndex: number;
  readonly nextReviewRound: number;
  readonly nextPremiseStrikes: number;
  readonly nextPremiseHash: string | null;
  readonly nextCheckLedger: CheckLedger;
  readonly blockedReason: string | null;
  readonly auditMessage: string;
  readonly simplifySkippedReason?: string | null;
}

function recordFailureStrike(
  run: RunRecord,
  kind: "spec_review" | "plan",
  label: string,
  reason: string,
  now: number,
): { readonly ledger: CheckLedger; readonly strikes: number; readonly hash: string } {
  const hash = computePremiseHash(run.stage, reason);
  const applied = applyReasonStrike({
    ledger: checkLedgerOf(run.checkLedger),
    kind,
    label,
    reasonKey: hash,
    reason,
    now,
  });
  return { ledger: applied.ledger, strikes: applied.strikes, hash };
}

function ledgerProjection(
  ledger: CheckLedger,
  budget: BudgetConfig,
): {
  readonly strikes: number;
  readonly tripped: readonly string[];
} {
  return {
    strikes: maxLedgerStrikes(ledger),
    tripped: trippedCheckIds(ledger, budget.maxPremiseStrikes),
  };
}

function resolveEffectiveGateObligation(params: {
  readonly run: RunRecord;
  readonly kind: "fast" | "milestone" | "holdout";
  readonly explicitObligation?: GateObligation | null;
}): GateObligation | null {
  if (params.explicitObligation !== undefined) return params.explicitObligation;
  return (params.run.gateObligations ?? []).find((o) => o.kind === params.kind) ?? null;
}

function hasPendingAmendments(amendments: readonly AmendmentRecord[]): boolean {
  return amendments.some((a) => a.status === "pending");
}

function hasPendingClarifications(
  clarifications: readonly ClarificationRecord[] | undefined,
): boolean {
  return Boolean(clarifications?.some((c) => c.status === "pending"));
}

function postReviewPassedStage(
  track: Track,
  efficiency: EfficiencyConfig,
  diffMetrics?: DiffMetrics | null,
  alreadySimplified = false,
): { readonly nextStage: RunStage; readonly simplifySkippedReason: string | null } {
  if (alreadySimplified) {
    if (trackHasStage(track, "milestone_gate")) {
      return { nextStage: "milestone_gate", simplifySkippedReason: null };
    }
    return { nextStage: "archive_commit", simplifySkippedReason: null };
  }
  const simplifyDecision = shouldRunSimplify(track, efficiency, diffMetrics);
  if (simplifyDecision.run) {
    return { nextStage: "simplify", simplifySkippedReason: null };
  }
  const skippedNotice =
    trackHasStage(track, "simplify") || efficiency.simplifyPolicy === "off"
      ? simplifyDecision.reason
      : null;
  if (trackHasStage(track, "milestone_gate")) {
    return { nextStage: "milestone_gate", simplifySkippedReason: skippedNotice };
  }
  return { nextStage: "archive_commit", simplifySkippedReason: skippedNotice };
}

function postDiffGuardStage(
  run: RunRecord,
  waves: readonly WaveRecord[],
): {
  readonly nextStage: RunStage;
  readonly nextWaveIndex: number;
  readonly blockedReason: string | null;
} {
  // Fail-Closed (P0-2 & P2-R2-4): Check for ANY remaining failed or running wave BEFORE
  // dispatching unrelated pending waves so failures halt immediately instead of wasting budget.
  const failedWaves = waves.filter(
    (w, idx) => idx !== run.currentWaveIndex && w.status === "failed",
  );
  if (failedWaves.length > 0) {
    const failedIdx = waves.findIndex((w) => w.id === failedWaves[0]?.id);
    const failedKeys = failedWaves.map((w) => w.waveKey || `w${w.seq}`).join(", ");
    return {
      nextStage: "waves",
      nextWaveIndex: failedIdx >= 0 ? failedIdx : run.currentWaveIndex,
      blockedReason: `Fail-Closed: cannot advance while failed wave(s) remain (${failedKeys}). Retry failed wave(s) via wave.retry before proceeding.`,
    };
  }
  const runningWaves = waves.filter(
    (w, idx) => idx !== run.currentWaveIndex && w.status === "running",
  );
  if (runningWaves.length > 0) {
    return {
      nextStage: "waves",
      nextWaveIndex: run.currentWaveIndex,
      blockedReason: `Fail-Closed: wave(s) still running (${runningWaves.map((w) => w.waveKey || `w${w.seq}`).join(", ")}). Wait for all waves to finish before advancing.`,
    };
  }
  // Move to the next remaining pending/rolled_back wave before holdout/review.
  const nextPendingIndex = waves.findIndex(
    (w, idx) =>
      idx !== run.currentWaveIndex &&
      (w.status === "pending" || w.status === "rolled_back"),
  );
  if (nextPendingIndex >= 0) {
    return { nextStage: "waves", nextWaveIndex: nextPendingIndex, blockedReason: null };
  }
  if (trackHasStage(run.track, "holdout_gate")) {
    return {
      nextStage: "holdout_gate",
      nextWaveIndex: run.currentWaveIndex,
      blockedReason: null,
    };
  }
  return { nextStage: "review", nextWaveIndex: run.currentWaveIndex, blockedReason: null };
}

export function evaluateTransition(params: {
  readonly run: RunRecord;
  readonly waves: readonly WaveRecord[];
  readonly findings: readonly FindingRecord[];
  readonly amendments: readonly AmendmentRecord[];
  readonly clarifications?: readonly ClarificationRecord[];
  readonly budget: BudgetConfig;
  readonly efficiency?: EfficiencyConfig;
  readonly diffMetrics?: DiffMetrics | null;
  readonly alreadySimplified?: boolean;
  readonly event: TransitionEvent;
  readonly now: number;
}): TransitionDecision {
  const {
    run,
    waves,
    findings,
    amendments,
    clarifications,
    budget,
    efficiency = DEFAULT_EFFICIENCY_CONFIG,
    diffMetrics = null,
    alreadySimplified = false,
    event,
    now,
  } = params;

  const base = {
    nextWaveIndex: run.currentWaveIndex,
    nextReviewRound: run.reviewRound,
    nextPremiseStrikes: run.premiseStrikes,
    nextPremiseHash: run.lastPremiseHash,
    nextCheckLedger: checkLedgerOf(run.checkLedger),
  };

  if (run.stage === "completed") {
    return {
      ...base,
      nextStage: "completed",
      nextStatus: "completed",
      blockedReason: null,
      auditMessage: "Run is already completed.",
    };
  }

  // Pending spec amendments or clarification questions always halt automatic progression.
  if (hasPendingAmendments(amendments)) {
    return {
      ...base,
      nextStage: run.stage,
      nextStatus: "waiting_approval",
      blockedReason: "Pending spec amendment requires operator approval before advancing.",
      auditMessage: "Paused progression: pending spec amendment awaiting approval.",
    };
  }

  if (hasPendingClarifications(clarifications)) {
    return {
      ...base,
      nextStage: run.stage,
      nextStatus: "waiting_approval",
      blockedReason: "Pending requirement clarification awaits operator answer before advancing.",
      auditMessage: "Paused progression: pending clarification question awaiting answer.",
    };
  }

  // Evaluate the completed stage transition FIRST so already-earned passing verdicts
  // (e.g. a passed review or gate) are NEVER discarded by a duration/token ceiling.
  // Budget enforcement pauses BEFORE dispatching the next stage while preserving nextStage/nextReviewRound.
  const outcome = evaluateStageTransition({
    run,
    waves,
    findings,
    budget,
    efficiency,
    diffMetrics,
    alreadySimplified,
    event,
    now,
    base,
  });

  if (
    outcome.nextStatus === "running" &&
    outcome.nextStage !== "completed" &&
    outcome.nextStage !== "archive_commit"
  ) {
    const budgetCheck = evaluateBudget(
      {
        tokensUsed: run.tokensUsed,
        startedAt: run.startedAt,
        status: run.status,
        activeDurationMs: run.activeDurationMs,
        activeSince: run.activeSince,
        reviewRound: outcome.nextReviewRound,
        premiseStrikes: outcome.nextPremiseStrikes,
      },
      budget,
      now,
    );
    if (budgetCheck.exceeded) {
      return {
        ...outcome,
        nextStatus: "blocked",
        blockedReason: budgetCheck.reason,
        auditMessage: `${outcome.auditMessage} Halted before ${outcome.nextStage}: ${budgetCheck.reason}`,
      };
    }
  }

  return outcome;
}

function evaluateStageTransition(params: {
  readonly run: RunRecord;
  readonly waves: readonly WaveRecord[];
  readonly findings: readonly FindingRecord[];
  readonly budget: BudgetConfig;
  readonly efficiency: EfficiencyConfig;
  readonly diffMetrics: DiffMetrics | null;
  readonly alreadySimplified: boolean;
  readonly event: TransitionEvent;
  readonly now: number;
  readonly base: {
    readonly nextWaveIndex: number;
    readonly nextReviewRound: number;
    readonly nextPremiseStrikes: number;
    readonly nextPremiseHash: string | null;
    readonly nextCheckLedger: CheckLedger;
  };
}): TransitionDecision {
  const {
    run,
    waves,
    findings,
    budget,
    efficiency,
    diffMetrics,
    alreadySimplified,
    event,
    base,
    now,
  } = params;
  switch (event.type) {
    case "spec_review_passed": {
      if (run.stage !== "spec_review") {
        return {
          ...base,
          nextStage: run.stage,
          nextStatus: "blocked",
          blockedReason: `Unexpected spec_review_passed in stage ${run.stage}.`,
          auditMessage: `Rejected invalid transition spec_review_passed from ${run.stage}.`,
        };
      }
      const runSeparatePreflight =
        efficiency.strictSeparatePreflight && trackHasStage(run.track, "preflight");
      const nextStage = runSeparatePreflight
        ? "preflight"
        : trackHasStage(run.track, "plan")
          ? "plan"
          : "waves";
      const clearedLedger = markReasonCheckPassed({
        ledger: base.nextCheckLedger,
        kind: "spec_review",
        now,
      });
      return {
        ...base,
        nextStage,
        nextStatus: "running",
        nextPremiseStrikes: maxLedgerStrikes(clearedLedger),
        nextPremiseHash: null,
        nextCheckLedger: clearedLedger,
        blockedReason: null,
        auditMessage:
          nextStage === "plan" && trackHasStage(run.track, "preflight")
            ? "Spec review passed; advancing directly to single-pass Plan (preflight merged; set strictSeparatePreflight=true to separate)."
            : `Spec review passed; advancing to ${nextStage}.`,
      };
    }

    case "spec_review_failed": {
      const strike = recordFailureStrike(run, "spec_review", "Spec review", event.reason, now);
      return {
        ...base,
        nextStage: "spec_review",
        nextStatus: "blocked",
        nextPremiseStrikes: strike.strikes,
        nextPremiseHash: strike.hash,
        nextCheckLedger: strike.ledger,
        blockedReason: `Spec review blocked: ${event.reason}`,
        auditMessage: `Spec review failed: ${event.reason}`,
      };
    }

    case "preflight_completed": {
      if (run.stage !== "preflight") {
        return {
          ...base,
          nextStage: run.stage,
          nextStatus: "blocked",
          blockedReason: `Unexpected preflight_completed in stage ${run.stage}.`,
          auditMessage: `Rejected invalid transition preflight_completed from ${run.stage}.`,
        };
      }
      const nextStage = trackHasStage(run.track, "plan") ? "plan" : "waves";
      return {
        ...base,
        nextStage,
        nextStatus: "running",
        nextPremiseStrikes: maxLedgerStrikes(base.nextCheckLedger),
        nextPremiseHash: null,
        blockedReason: null,
        auditMessage:
          nextStage === "plan"
            ? "Preflight inspection recorded; advancing to Wave DAG planning."
            : "Preflight inspection recorded; starting wave execution.",
      };
    }

    case "plan_submitted": {
      if (run.stage !== "plan") {
        return {
          ...base,
          nextStage: run.stage,
          nextStatus: "blocked",
          blockedReason: `Unexpected plan_submitted in stage ${run.stage}.`,
          auditMessage: `Rejected invalid transition plan_submitted from ${run.stage}.`,
        };
      }
      const clearedPlanLedger = markReasonCheckPassed({
        ledger: base.nextCheckLedger,
        kind: "plan",
        now,
      });
      if (event.autoApprove) {
        return {
          ...base,
          nextStage: "waves",
          nextWaveIndex: 0,
          nextStatus: "running",
          nextPremiseStrikes: maxLedgerStrikes(clearedPlanLedger),
          nextPremiseHash: null,
          nextCheckLedger: clearedPlanLedger,
          blockedReason: null,
          auditMessage: "Wave DAG plan validated and auto-approved; starting wave execution.",
        };
      }
      return {
        ...base,
        nextStage: "plan",
        nextStatus: "waiting_approval",
        nextPremiseStrikes: maxLedgerStrikes(clearedPlanLedger),
        nextPremiseHash: null,
        nextCheckLedger: clearedPlanLedger,
        blockedReason:
          "Wave DAG execution plan is ready for operator review. Approve plan to start waves.",
        auditMessage: "Wave DAG plan validated; awaiting operator approval before wave execution.",
      };
    }

    case "plan_approved": {
      if (run.stage !== "plan") {
        return {
          ...base,
          nextStage: run.stage,
          nextStatus: "blocked",
          blockedReason: `Unexpected plan_approved in stage ${run.stage}.`,
          auditMessage: `Rejected invalid transition plan_approved from ${run.stage}.`,
        };
      }
      const clearedPlanLedger = markReasonCheckPassed({
        ledger: base.nextCheckLedger,
        kind: "plan",
        now,
      });
      return {
        ...base,
        nextStage: "waves",
        nextWaveIndex: 0,
        nextStatus: "running",
        nextPremiseStrikes: maxLedgerStrikes(clearedPlanLedger),
        nextPremiseHash: null,
        nextCheckLedger: clearedPlanLedger,
        blockedReason: null,
        auditMessage: "Operator approved Wave DAG plan; starting wave execution.",
      };
    }

    case "plan_failed": {
      const strike = recordFailureStrike(run, "plan", "Wave DAG plan", event.reason, now);
      return {
        ...base,
        nextStage: "plan",
        nextStatus: "blocked",
        nextPremiseStrikes: strike.strikes,
        nextPremiseHash: strike.hash,
        nextCheckLedger: strike.ledger,
        blockedReason: `Plan stage blocked: ${event.reason}`,
        auditMessage: `Plan stage failed: ${event.reason}`,
      };
    }

    case "wave_submitted": {
      if (run.stage !== "waves") {
        return {
          ...base,
          nextStage: run.stage,
          nextStatus: "blocked",
          blockedReason: `Unexpected wave_submitted in stage ${run.stage}.`,
          auditMessage: `Rejected invalid transition wave_submitted from ${run.stage}.`,
        };
      }
      return {
        ...base,
        nextStage: "fast_gate",
        nextStatus: "running",
        blockedReason: null,
        auditMessage: `Wave #${run.currentWaveIndex + 1} submitted; running host Fast Gates.`,
      };
    }

    case "all_waves_passed": {
      if (run.stage !== "waves") {
        return {
          ...base,
          nextStage: run.stage,
          nextStatus: "blocked",
          blockedReason: `Unexpected all_waves_passed in stage ${run.stage}.`,
          auditMessage: `Rejected invalid transition all_waves_passed from ${run.stage}.`,
        };
      }
      if (waves.some((w) => w.status !== "passed")) {
        return {
          ...base,
          nextStage: "waves",
          nextStatus: "blocked",
          blockedReason: "Fail-Closed: cannot advance past waves while unpassed waves remain.",
          auditMessage: "Fail-Closed: rejected all_waves_passed with incomplete waves.",
        };
      }
      const resolvedLedger = resolveRetiredDiffGuardScopesForWaves({
        ledger: base.nextCheckLedger,
        waves,
        now,
      });
      const unresolvedRetired = unresolvedRetiredDiffGuardEntries(resolvedLedger);
      if (unresolvedRetired.length > 0) {
        const reason = `Fail-Closed: retired slice obligation(s) remain unresolved after split [${unresolvedRetired
          .map(
            (entry) =>
              `${entry.checkId}@${entry.scopeKey ?? "<scope>"} -> ${(entry.replacedBy ?? []).join(",")}`,
          )
          .slice(0, 4)
          .join("; ")}]; all replacement slices must pass before advancing.`;
        return {
          ...base,
          nextStage: "waves",
          nextStatus: "blocked",
          nextPremiseStrikes: maxLedgerStrikes(resolvedLedger),
          nextPremiseHash: null,
          nextCheckLedger: resolvedLedger,
          blockedReason: reason,
          auditMessage: reason,
        };
      }
      const nextStage = trackHasStage(run.track, "holdout_gate") ? "holdout_gate" : "review";
      return {
        ...base,
        nextStage,
        nextStatus: "running",
        nextPremiseStrikes: maxLedgerStrikes(resolvedLedger),
        nextPremiseHash: null,
        nextCheckLedger: resolvedLedger,
        blockedReason: null,
        auditMessage: `All ${waves.length} DAG wave(s) merged and verified; advancing to ${nextStage}.`,
      };
    }

    case "fast_gate_finished": {
      if (run.stage !== "fast_gate") {
        return {
          ...base,
          nextStage: run.stage,
          nextStatus: "blocked",
          blockedReason: `Unexpected fast_gate_finished in stage ${run.stage}.`,
          auditMessage: `Rejected invalid fast_gate_finished from ${run.stage}.`,
        };
      }
      const fastObligation = resolveEffectiveGateObligation({
        run,
        kind: "fast",
        explicitObligation: event.obligation,
      });
      const gateOutcome = evaluateGateOutcome({
        summary: event.report,
        obligation: fastObligation,
      });
      if (gateOutcome.verdict === "blocked_unconfigured") {
        return {
          ...base,
          nextStage: "fast_gate",
          nextStatus: "blocked",
          nextPremiseStrikes: maxLedgerStrikes(base.nextCheckLedger),
          blockedReason: gateOutcome.reason,
          auditMessage: `Fail-Closed: Fast Gate cannot pass on an empty check set. ${gateOutcome.reason}`,
        };
      }
      const gateLedger = applyGateSummary({
        ledger: base.nextCheckLedger,
        kind: "fast",
        summary: event.report,
        now,
      }).ledger;
      if (gateOutcome.verdict === "failed" || event.report.treeTampered) {
        const legacyReason = event.report.treeTampered
          ? "Workspace tree mutated unexpectedly during Fast Gate execution."
          : `Fast Gate failed (${event.report.results
              .filter((r) => r.required && !r.passed)
              .map((r) => `${r.name} exit=${r.exitCode}`)
              .join(", ") || "check failed"}).`;
        const reason = event.report.treeTampered
          ? legacyReason
          : `Fast Gate failed (${gateOutcome.verdict === "failed" ? gateOutcome.reason : "check failed"}).`;
        const projection = ledgerProjection(gateLedger, budget);
        const tripped =
          projection.tripped.length > 0 || projection.strikes >= budget.maxPremiseStrikes;
        const failedWarningSuffix =
          gateOutcome.warnings && gateOutcome.warnings.length > 0
            ? ` 警告：${gateOutcome.warnings.join("；")}`
            : "";
        return {
          ...base,
          nextStage: tripped ? "fast_gate" : "remediation",
          nextStatus: tripped ? "blocked" : "running",
          nextPremiseStrikes: projection.strikes,
          nextPremiseHash: projection.tripped[0] ?? computePremiseHash(run.stage, legacyReason),
          nextCheckLedger: gateLedger,
          blockedReason: tripped
            ? `2-strike breaker tripped on Fast Gate${projection.tripped.length > 0 ? ` (${projection.tripped.join(", ")})` : ""}: ${reason}`
            : null,
          auditMessage:
            (tripped
              ? `Blocked by 2-strike breaker on Fast Gate: ${reason}`
              : `Fast Gate failed; routing to remediation. ${reason}`) + failedWarningSuffix,
        };
      }
      const fastWarnings =
        gateOutcome.warnings && gateOutcome.warnings.length > 0
          ? ` 警告：${gateOutcome.warnings.join("；")}`
          : "";
      return {
        ...base,
        nextStage: "diff_guard",
        nextStatus: "running",
        nextPremiseStrikes: maxLedgerStrikes(gateLedger),
        nextPremiseHash: null,
        nextCheckLedger: gateLedger,
        blockedReason: null,
        auditMessage:
          (gateOutcome.verdict === "not_applicable"
            ? `Fast Gate obligation not applicable (${gateOutcome.reason}); no checks executed, recorded as unproven instead of passed. Running Anti-Goodhart Diff Guard.`
            : "Fast Gates passed; running Anti-Goodhart Diff Guard.") + fastWarnings,
      };
    }

    case "diff_guard_finished": {
      if (run.stage !== "diff_guard") {
        return {
          ...base,
          nextStage: run.stage,
          nextStatus: "blocked",
          blockedReason: `Unexpected diff_guard_finished in stage ${run.stage}.`,
          auditMessage: `Rejected invalid diff_guard_finished from ${run.stage}.`,
        };
      }
      const guardLedger = applyDiffGuardReport({
        ledger: base.nextCheckLedger,
        report: event.report,
        now,
      }).ledger;
      if (!event.report.passed) {
        const errorViolations = event.report.violations.filter((v) => v.severity === "error");
        const reason = `Anti-Goodhart Diff Guard blocked (${errorViolations.length} error violation(s): ${errorViolations
          .slice(0, 3)
          .map((v) => `${v.ruleId}@${v.file}`)
          .join(", ")}).`;
        const projection = ledgerProjection(guardLedger, budget);
        const tripped =
          projection.tripped.length > 0 || projection.strikes >= budget.maxPremiseStrikes;
        return {
          ...base,
          nextStage: tripped ? "diff_guard" : "remediation",
          nextStatus: tripped ? "blocked" : "running",
          nextPremiseStrikes: projection.strikes,
          nextPremiseHash: projection.tripped[0] ?? computePremiseHash(run.stage, reason),
          nextCheckLedger: guardLedger,
          blockedReason: tripped
            ? `2-strike breaker tripped on Diff Guard${projection.tripped.length > 0 ? ` (${projection.tripped.join(", ")})` : ""}: ${reason}`
            : null,
          auditMessage: tripped
            ? `Blocked by 2-strike breaker on Diff Guard: ${reason}`
            : `Anti-Goodhart Diff Guard detected violations; routing to remediation.`,
        };
      }
      const next = postDiffGuardStage(run, waves);
      if (next.blockedReason) {
        return {
          ...base,
          nextStage: next.nextStage,
          nextWaveIndex: next.nextWaveIndex,
          nextStatus: "blocked",
          nextPremiseStrikes: maxLedgerStrikes(guardLedger),
          nextPremiseHash: null,
          nextCheckLedger: guardLedger,
          blockedReason: next.blockedReason,
          auditMessage: `Diff Guard passed, but progression blocked: ${next.blockedReason}`,
        };
      }
      return {
        ...base,
        nextStage: next.nextStage,
        nextWaveIndex: next.nextWaveIndex,
        nextStatus: "running",
        nextPremiseStrikes: maxLedgerStrikes(guardLedger),
        nextPremiseHash: null,
        nextCheckLedger: guardLedger,
        blockedReason: null,
        auditMessage:
          next.nextStage === "waves"
            ? `Diff Guard passed; advancing to Wave #${next.nextWaveIndex + 1}.`
            : `Diff Guard passed; advancing to ${next.nextStage}.`,
      };
    }

    case "holdout_gate_finished": {
      if (run.stage !== "holdout_gate") {
        return {
          ...base,
          nextStage: run.stage,
          nextStatus: "blocked",
          blockedReason: `Unexpected holdout_gate_finished in stage ${run.stage}.`,
          auditMessage: `Rejected invalid holdout_gate_finished from ${run.stage}.`,
        };
      }
      const holdoutObligation = resolveEffectiveGateObligation({
        run,
        kind: "holdout",
        explicitObligation: event.obligation,
      });
      const holdoutOutcome = evaluateGateOutcome({
        summary: event.report,
        obligation: holdoutObligation,
      });
      if (holdoutOutcome.verdict === "blocked_unconfigured") {
        return {
          ...base,
          nextStage: "holdout_gate",
          nextStatus: "blocked",
          nextPremiseStrikes: maxLedgerStrikes(base.nextCheckLedger),
          blockedReason: holdoutOutcome.reason,
          auditMessage: `Fail-Closed: Holdout cannot pass on an empty slot set. ${holdoutOutcome.reason}`,
        };
      }
      const holdoutLedger = applyGateSummary({
        ledger: base.nextCheckLedger,
        kind: "holdout",
        summary: event.report,
        now,
      }).ledger;
      if (holdoutOutcome.verdict === "failed" || event.report.treeTampered) {
        const legacyReason = event.report.treeTampered
          ? "Workspace tree mutated unexpectedly during external Holdout verification."
          : `External Holdout verification failed (${event.report.results
              .filter((r) => !r.passed)
              .map((r) => `${r.name} exit=${r.exitCode}`)
              .join(", ") || "holdout failed"}).`;
        const reason = event.report.treeTampered
          ? legacyReason
          : `External Holdout verification failed (${holdoutOutcome.verdict === "failed" ? holdoutOutcome.reason : "holdout failed"}).`;
        const projection = ledgerProjection(holdoutLedger, budget);
        const tripped =
          projection.tripped.length > 0 || projection.strikes >= budget.maxPremiseStrikes;
        const failedWarningSuffix =
          holdoutOutcome.warnings && holdoutOutcome.warnings.length > 0
            ? ` 警告：${holdoutOutcome.warnings.join("；")}`
            : "";
        return {
          ...base,
          nextStage: tripped ? "holdout_gate" : "remediation",
          nextStatus: tripped ? "blocked" : "running",
          nextPremiseStrikes: projection.strikes,
          nextPremiseHash: projection.tripped[0] ?? computePremiseHash(run.stage, legacyReason),
          nextCheckLedger: holdoutLedger,
          blockedReason: tripped
            ? `2-strike breaker tripped on Holdout${projection.tripped.length > 0 ? ` (${projection.tripped.join(", ")})` : ""}: ${reason}`
            : null,
          auditMessage:
            (tripped
              ? `Blocked by 2-strike breaker on Holdout: ${reason}`
              : `External Holdout failed; routing to remediation.`) + failedWarningSuffix,
        };
      }
      const holdoutWarnings =
        holdoutOutcome.warnings && holdoutOutcome.warnings.length > 0
          ? ` 警告：${holdoutOutcome.warnings.join("；")}`
          : "";
      return {
        ...base,
        nextStage: "review",
        nextStatus: "running",
        nextPremiseStrikes: maxLedgerStrikes(holdoutLedger),
        nextPremiseHash: null,
        nextCheckLedger: holdoutLedger,
        blockedReason: null,
        auditMessage:
          (holdoutOutcome.verdict === "not_applicable"
            ? `External Holdout obligation not applicable (${holdoutOutcome.reason}); no slots executed, recorded as unproven. Advancing to heterogeneous review.`
            : "External Holdout slots passed; advancing to heterogeneous review.") +
          holdoutWarnings,
      };
    }

    case "review_finished": {
      const allowedStage =
        run.stage === "review" ||
        (run.stage === "remediation" && event.fromArbitratedRemediation === true);
      if (!allowedStage) {
        return {
          ...base,
          nextStage: run.stage,
          nextStatus: "blocked",
          blockedReason: `Unexpected review_finished in stage ${run.stage}.`,
          auditMessage: `Rejected invalid review_finished from ${run.stage}.`,
        };
      }
      if (event.treeTampered) {
        return {
          ...base,
          nextStage: "review",
          nextStatus: "blocked",
          blockedReason:
            "Fail-Closed: workspace Git tree changed during read-only review pass. Roll back or inspect changes before retrying review.",
          auditMessage: "Fail-Closed: read-only review violated tree fingerprint invariant.",
        };
      }
      if (event.parseError) {
        return {
          ...base,
          nextStage: "review",
          nextStatus: "blocked",
          blockedReason: `Fail-Closed: review verdict was missing or malformed (${event.parseError}).`,
          auditMessage: `Fail-Closed review error: ${event.parseError}`,
        };
      }

      const nextRound = event.alreadyCountedRound ? run.reviewRound : run.reviewRound + 1;
      const blockingOpen = hasBlockingFindings(findings);

      // Fail-Closed invariant: NEVER pass review while any P0 or P1 finding remains open.
      if (!event.passed || blockingOpen) {
        if (nextRound >= budget.maxReviewRounds) {
          return {
            ...base,
            nextStage: "review",
            nextStatus: "blocked",
            nextReviewRound: nextRound,
            blockedReason: `Review failed with open blocking findings and reached maxReviewRounds (${nextRound}/${budget.maxReviewRounds}).`,
            auditMessage: `Halted: max review rounds (${budget.maxReviewRounds}) reached with open P0/P1 findings.`,
          };
        }
        return {
          ...base,
          nextStage: "remediation",
          nextStatus: "running",
          nextReviewRound: nextRound,
          blockedReason: null,
          auditMessage: `Review round #${nextRound} found blocking issues; routing to remediation.`,
        };
      }

      const postReview = postReviewPassedStage(
        run.track,
        efficiency,
        diffMetrics,
        alreadySimplified,
      );
      return {
        ...base,
        nextStage: postReview.nextStage,
        nextStatus: "running",
        nextReviewRound: nextRound,
        nextPremiseStrikes: maxLedgerStrikes(base.nextCheckLedger),
        nextPremiseHash: null,
        blockedReason: null,
        simplifySkippedReason: postReview.simplifySkippedReason,
        auditMessage: postReview.simplifySkippedReason
          ? `Review round #${nextRound} passed with zero blocking P0/P1 findings; skipped simplify (${postReview.simplifySkippedReason}) and advancing to ${postReview.nextStage}.`
          : `Review round #${nextRound} passed with zero blocking P0/P1 findings; advancing to ${postReview.nextStage}.`,
      };
    }

    case "remediation_submitted": {
      if (run.stage !== "remediation") {
        return {
          ...base,
          nextStage: run.stage,
          nextStatus: "blocked",
          blockedReason: `Unexpected remediation_submitted in stage ${run.stage}.`,
          auditMessage: `Rejected invalid remediation_submitted from ${run.stage}.`,
        };
      }
      // Remediation MUST re-enter host verification gates before review.
      return {
        ...base,
        nextStage: "fast_gate",
        nextStatus: "running",
        blockedReason: null,
        auditMessage: "Remediation submitted; re-running Fast Gates and Diff Guard.",
      };
    }

    case "simplify_completed": {
      if (run.stage !== "simplify") {
        return {
          ...base,
          nextStage: run.stage,
          nextStatus: "blocked",
          blockedReason: `Unexpected simplify_completed in stage ${run.stage}.`,
          auditMessage: `Rejected invalid simplify_completed from ${run.stage}.`,
        };
      }
      if (hasBlockingFindings(findings)) {
        return {
          ...base,
          nextStage: "remediation",
          nextStatus: "running",
          blockedReason: null,
          auditMessage: "Blocking findings reopened before milestone gate; returning to remediation.",
        };
      }
      if (event.codeChanged) {
        return {
          ...base,
          nextStage: "fast_gate",
          nextStatus: "running",
          blockedReason: null,
          auditMessage:
            "Simplify pass modified code; cleared verifiedFingerprint and routed back to fast_gate for full re-verification.",
        };
      }
      const nextStage = trackHasStage(run.track, "milestone_gate")
        ? "milestone_gate"
        : "archive_commit";
      return {
        ...base,
        nextStage,
        nextStatus: "running",
        blockedReason: null,
        auditMessage: `Simplify pass completed; advancing to ${nextStage}.`,
      };
    }

    case "milestone_gate_finished": {
      if (run.stage !== "milestone_gate") {
        return {
          ...base,
          nextStage: run.stage,
          nextStatus: "blocked",
          blockedReason: `Unexpected milestone_gate_finished in stage ${run.stage}.`,
          auditMessage: `Rejected invalid milestone_gate_finished from ${run.stage}.`,
        };
      }
      if (hasBlockingFindings(findings)) {
        return {
          ...base,
          nextStage: "remediation",
          nextStatus: "running",
          blockedReason: null,
          auditMessage: "Fail-Closed: open P0/P1 findings prohibit archive; returning to remediation.",
        };
      }
      const milestoneObligation = resolveEffectiveGateObligation({
        run,
        kind: "milestone",
        explicitObligation: event.obligation,
      });
      const milestoneOutcome = evaluateGateOutcome({
        summary: event.report,
        obligation: milestoneObligation,
      });
      if (milestoneOutcome.verdict === "blocked_unconfigured") {
        return {
          ...base,
          nextStage: "milestone_gate",
          nextStatus: "blocked",
          nextPremiseStrikes: maxLedgerStrikes(base.nextCheckLedger),
          blockedReason: milestoneOutcome.reason,
          auditMessage: `Fail-Closed: Milestone Gate cannot pass on an empty check set. ${milestoneOutcome.reason}`,
        };
      }
      const milestoneLedger = applyGateSummary({
        ledger: base.nextCheckLedger,
        kind: "milestone",
        summary: event.report,
        now,
      }).ledger;
      if (milestoneOutcome.verdict === "failed" || event.report.treeTampered) {
        const legacyReason = event.report.treeTampered
          ? "Workspace tree mutated unexpectedly during Milestone Gate."
          : `Milestone Gate failed (${event.report.results
              .filter((r) => r.required && !r.passed)
              .map((r) => `${r.name} exit=${r.exitCode}`)
              .join(", ") || "milestone check failed"}).`;
        const reason = event.report.treeTampered
          ? legacyReason
          : `Milestone Gate failed (${milestoneOutcome.verdict === "failed" ? milestoneOutcome.reason : "milestone check failed"}).`;
        const projection = ledgerProjection(milestoneLedger, budget);
        const tripped =
          projection.tripped.length > 0 || projection.strikes >= budget.maxPremiseStrikes;
        const failedWarningSuffix =
          milestoneOutcome.warnings && milestoneOutcome.warnings.length > 0
            ? ` 警告：${milestoneOutcome.warnings.join("；")}`
            : "";
        return {
          ...base,
          nextStage: tripped ? "milestone_gate" : "remediation",
          nextStatus: tripped ? "blocked" : "running",
          nextPremiseStrikes: projection.strikes,
          nextPremiseHash: projection.tripped[0] ?? computePremiseHash(run.stage, legacyReason),
          nextCheckLedger: milestoneLedger,
          blockedReason: tripped
            ? `2-strike breaker tripped on Milestone Gate${projection.tripped.length > 0 ? ` (${projection.tripped.join(", ")})` : ""}: ${reason}`
            : null,
          auditMessage:
            (tripped
              ? `Blocked by 2-strike breaker on Milestone Gate: ${reason}`
              : `Milestone Gate failed; routing to remediation.`) + failedWarningSuffix,
        };
      }
      const milestoneWarnings =
        milestoneOutcome.warnings && milestoneOutcome.warnings.length > 0
          ? ` 警告：${milestoneOutcome.warnings.join("；")}`
          : "";
      return {
        ...base,
        nextStage: "archive_commit",
        nextStatus: "running",
        nextPremiseStrikes: maxLedgerStrikes(milestoneLedger),
        nextPremiseHash: null,
        nextCheckLedger: milestoneLedger,
        blockedReason: null,
        auditMessage:
          (milestoneOutcome.verdict === "not_applicable"
            ? `Milestone obligation not applicable (${milestoneOutcome.reason}); no checks executed, recorded as unproven. Advancing to OpenSpec archive and local commit.`
            : "Milestone Gates passed; advancing to OpenSpec archive and local commit.") +
          milestoneWarnings,
      };
    }

    case "archive_commit_finished": {
      if (run.stage !== "archive_commit") {
        return {
          ...base,
          nextStage: run.stage,
          nextStatus: "blocked",
          blockedReason: `Unexpected archive_commit_finished in stage ${run.stage}.`,
          auditMessage: `Rejected invalid archive_commit_finished from ${run.stage}.`,
        };
      }
      if (hasBlockingFindings(findings)) {
        return {
          ...base,
          nextStage: "archive_commit",
          nextStatus: "blocked",
          blockedReason: "Fail-Closed: cannot complete archive_commit while P0/P1 findings remain open.",
          auditMessage: "Fail-Closed: blocked completion due to open P0/P1 findings.",
        };
      }
      if (!event.passed) {
        return {
          ...base,
          nextStage: "archive_commit",
          nextStatus: "blocked",
          blockedReason: event.reason ?? "OpenSpec archive or local commit failed.",
          auditMessage: `Archive/commit failed: ${event.reason ?? "unknown error"}`,
        };
      }
      return {
        ...base,
        nextStage: "completed",
        nextStatus: "completed",
        nextPremiseStrikes: maxLedgerStrikes(base.nextCheckLedger),
        nextPremiseHash: null,
        blockedReason: null,
        auditMessage: "OpenSpec archive validated and local Git commit completed.",
      };
    }
  }
}
