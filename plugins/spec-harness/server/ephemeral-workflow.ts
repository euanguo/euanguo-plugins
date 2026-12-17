import { randomUUID } from "node:crypto";
import {
  DEFAULT_EFFICIENCY_CONFIG,
  DEFAULT_FAILOVER_POLICY,
  type DifficultyTier,
  type EfficiencyConfig,
  type EfficiencyPatch,
  type EfficiencyPresetId,
  type EntryMode,
  type EphemeralProfileOverrides,
  type EphemeralRatchetEvent,
  type EphemeralRatchetTrigger,
  type EphemeralRunProfile,
  type EphemeralRunProfileInput,
  type FailoverPolicy,
  type ModelStage,
  type ParentDeliverySignOffMode,
  type ParentMilestoneReviewMode,
  type RunOptionsOverride,
  type SimplifyPolicy,
  type Track,
  type WaveRecord,
  stripUndefinedFields,
} from "../lib/schemas.ts";

export type AutoRouteDecision = "direct" | "harness";
export type AutoRouteTrack = "direct" | Track;

export interface AssessAutoRouteInput {
  readonly summary?: string;
  readonly estimatedFiles?: number;
  readonly estimatedLines?: number;
  readonly crossModule?: boolean;
  readonly needsParallel?: boolean;
  readonly highRiskSignals?: readonly string[];
  readonly explicitTrack?: Track | null;
  readonly forceHarness?: boolean;
}

export interface AssessAutoRouteResult {
  readonly decision: AutoRouteDecision;
  readonly recommendedTrack: AutoRouteTrack;
  readonly difficultyTier: DifficultyTier;
  readonly reasons: readonly string[];
  readonly suggestedEfficiencyPreset: EfficiencyPresetId;
  readonly guidance: string;
}

const HIGH_RISK_SUMMARY_EN_RE =
  /\b(?:migrations?|migrate|auth(?:entication|orization)?|rbac|acl|permissions?|security|crypto(?:graphy)?|secrets?|state[\s_-]*machines?|concurren(?:cy|t)|mutex|deadlock|race[\s_-]*condition|schema[\s_-]*change|db[\s_-]*schema|database[\s_-]*migration|public[\s_-]*contracts?|breaking[\s_-]*changes?|billing|payment)\b/gi;
const HIGH_RISK_SUMMARY_CJK_RE =
  /(?:迁移|鉴权|权限|安全漏洞|安全策略|加密|状态机|并发|死锁|竞态|锁机制|数据库结构|表结构|破坏性变更|公共契约|支付|结算核心)/g;

/**
 * Deterministic pre-OpenSpec task router ("Auto Direct" first-class citizenship).
 * Evaluates whether a task should be handled directly in the main chat thread
 * (no OpenSpec, no Harness) or routed into Spec Harness (`lite` / `standard` / `strict`).
 */
export function assessAutoRoute(
  input: AssessAutoRouteInput = {},
): AssessAutoRouteResult {
  const summary = (input.summary ?? "").trim();
  const estimatedFiles =
    typeof input.estimatedFiles === "number" && Number.isFinite(input.estimatedFiles)
      ? Math.max(0, Math.floor(input.estimatedFiles))
      : 1;
  const estimatedLines =
    typeof input.estimatedLines === "number" && Number.isFinite(input.estimatedLines)
      ? Math.max(0, Math.floor(input.estimatedLines))
      : 80;
  const crossModule = input.crossModule === true;
  const needsParallel = input.needsParallel === true;
  const cleanSignals = (input.highRiskSignals ?? [])
    .map((s) => s.trim())
    .filter(Boolean);
  const explicitTrack = input.explicitTrack ?? null;
  const forceHarness = input.forceHarness === true;

  const summaryKeywordMatches = Array.from(
    new Set([
      ...(summary.match(HIGH_RISK_SUMMARY_EN_RE) ?? []).map((m) => m.toLowerCase()),
      ...(summary.match(HIGH_RISK_SUMMARY_CJK_RE) ?? []),
    ]),
  );
  const hasHighRisk = cleanSignals.length > 0 || summaryKeywordMatches.length > 0;
  const reasons: string[] = [];

  if (cleanSignals.length > 0) {
    reasons.push(`High-risk signal(s): ${cleanSignals.join(", ")}.`);
  }
  if (summaryKeywordMatches.length > 0) {
    reasons.push(
      `Summary matched high-risk keyword(s): ${summaryKeywordMatches.join(", ")}.`,
    );
  }
  if (crossModule) {
    reasons.push("Requires cross-module contract coordination.");
  }
  if (needsParallel) {
    reasons.push("Benefits from multi-slice parallel execution.");
  }

  // 1. Respect explicit user track / forceHarness first while still surfacing risk floor
  if (explicitTrack !== null || forceHarness) {
    if (explicitTrack !== null) {
      reasons.unshift(`Explicit track "${explicitTrack}" requested.`);
    } else {
      reasons.unshift("Harness execution explicitly forced (forceHarness=true).");
    }

    if (hasHighRisk) {
      const safeTrack: Track =
        explicitTrack === "standard" || explicitTrack === "strict"
          ? explicitTrack
          : "strict";
      if (explicitTrack === "lite") {
        reasons.push(
          'High-risk tier ("high_risk_arch") cannot run on "lite" track; raised recommendation to "standard".',
        );
      }
      return {
        decision: "harness",
        recommendedTrack: explicitTrack === "lite" ? "standard" : safeTrack,
        difficultyTier: "high_risk_arch",
        reasons,
        suggestedEfficiencyPreset: "strict_audit",
        guidance: `Run inside Spec Harness on "${explicitTrack === "lite" ? "standard" : safeTrack}" track (high_risk_arch safety floor active: >= 2 reviewers, worktree isolation, per-slice scope audit).`,
      };
    }

    if (explicitTrack !== null) {
      const tier: DifficultyTier =
        explicitTrack === "strict"
          ? "high_risk_arch"
          : explicitTrack === "lite"
            ? "focused"
            : crossModule || needsParallel || estimatedFiles > 5
              ? "multi_module"
              : "focused";
      const preset: EfficiencyPresetId =
        explicitTrack === "strict"
          ? "strict_audit"
          : explicitTrack === "lite"
            ? "fast"
            : "balanced";
      reasons.push(
        `Estimated scope: ${estimatedFiles} file(s), ~${estimatedLines} line(s).`,
      );
      return {
        decision: "harness",
        recommendedTrack: explicitTrack,
        difficultyTier: tier,
        reasons,
        suggestedEfficiencyPreset: preset,
        guidance: `Honor explicit "${explicitTrack}" track via Spec Harness (spec.create -> run.start).`,
      };
    }

    // forceHarness === true without explicitTrack and without high-risk signals
    const isLiteScale = !crossModule && !needsParallel && estimatedFiles <= 5;
    reasons.push(
      `Estimated scope: ${estimatedFiles} file(s), ~${estimatedLines} line(s).`,
    );
    return {
      decision: "harness",
      recommendedTrack: isLiteScale ? "lite" : "standard",
      difficultyTier: isLiteScale
        ? estimatedFiles <= 2 && estimatedLines <= 120
          ? "trivial_direct"
          : "focused"
        : "multi_module",
      reasons,
      suggestedEfficiencyPreset: isLiteScale ? "fast" : "balanced",
      guidance: isLiteScale
        ? 'Create external OpenSpec and start Spec Harness on "lite" (entryMode="auto") as forced by caller.'
        : 'Create external OpenSpec and start Spec Harness on "standard" (entryMode="auto").',
    };
  }

  // 2. High-risk keywords/signals unconditionally route to strict / high_risk_arch
  if (hasHighRisk) {
    reasons.push(
      `Estimated scope: ${estimatedFiles} file(s), ~${estimatedLines} line(s).`,
    );
    return {
      decision: "harness",
      recommendedTrack: "strict",
      difficultyTier: "high_risk_arch",
      reasons,
      suggestedEfficiencyPreset: "strict_audit",
      guidance:
        'High-risk surface detected: create external OpenSpec and start Spec Harness on "strict" (or entryMode="auto" with high_risk_arch safety floor: >= 2 blind reviewers, worktree isolation, wave verify + fast gates).',
    };
  }

  // 3. Auto Direct first-class path: small, localized, zero-risk tasks skip OpenSpec & Harness
  if (!crossModule && !needsParallel && estimatedFiles <= 2 && estimatedLines <= 120) {
    reasons.push(
      `Localized low-risk change (${estimatedFiles} file(s) <= 2, ~${estimatedLines} line(s) <= 120, no cross-module contract or parallel slice needs).`,
    );
    return {
      decision: "direct",
      recommendedTrack: "direct",
      difficultyTier: "trivial_direct",
      reasons,
      suggestedEfficiencyPreset: "fast",
      guidance:
        "Direct mode: do NOT create an OpenSpec change or start Spec Harness. Implement directly in the main thread and run local verification checks (tests/typecheck/lint).",
    };
  }

  // 4. Single-module focused work -> lite; multi-module / parallel / >5 files -> standard
  if (!crossModule && !needsParallel && estimatedFiles <= 5) {
    reasons.push(
      `Single-module focused scope (${estimatedFiles} file(s) <= 5, ~${estimatedLines} line(s)) with no cross-module or parallel needs.`,
    );
    return {
      decision: "harness",
      recommendedTrack: "lite",
      difficultyTier: "focused",
      reasons,
      suggestedEfficiencyPreset: "fast",
      guidance:
        'Create external OpenSpec and start Spec Harness with entryMode="auto" (resolves to "lite" track, single-pass fast review + fast gates).',
    };
  }

  reasons.push(
    `Multi-slice / broader scope (${estimatedFiles} file(s), ~${estimatedLines} line(s)${crossModule ? ", cross-module" : ""}${needsParallel ? ", parallelizable" : ""}).`,
  );
  return {
    decision: "harness",
    recommendedTrack: "standard",
    difficultyTier: "multi_module",
    reasons,
    suggestedEfficiencyPreset: "balanced",
    guidance:
      'Create external OpenSpec and start Spec Harness with entryMode="auto" (resolves to "standard" track with Wave DAG + blind review).',
  };
}

/**
 * Quesma Terminal-Bench (2026) observed a sharp cliff at >= 6 hand-offs
 * (3-5 hand-offs: 90% resolve @ $2.41 vs 6+: 50% @ $9.51). Warn at 5.
 */
export const HANDOFF_CLIFF_WARNING_THRESHOLD = 5;

/**
 * E3 Monotonic Upgrade Ratchet thresholds:
 * When real diff/scope/finding evidence exceeds an optimistic ephemeral profile,
 * Host upgrades rigor monotonically (never silently downgrades).
 */
export const DIFF_RATCHET_FILES_THRESHOLD = 6;
export const DIFF_RATCHET_LINES_THRESHOLD = 250;
export const DIFF_SIMPLIFY_RATCHET_FILES_THRESHOLD = 8;
export const DIFF_SIMPLIFY_RATCHET_LINES_THRESHOLD = 400;

export function resolveWaveModelStage(
  wave?: Pick<WaveRecord, "workerTier"> | null,
): ModelStage {
  return wave?.workerTier === "strong" ? "worker_strong" : "worker";
}

function trackRank(track: Track): number {
  switch (track) {
    case "lite":
      return 0;
    case "standard":
      return 1;
    case "strict":
      return 2;
  }
}

function difficultyTierRank(tier: DifficultyTier): number {
  switch (tier) {
    case "trivial_direct":
      return 0;
    case "focused":
      return 1;
    case "multi_module":
      return 2;
    case "high_risk_arch":
      return 3;
  }
}

function deliverySignOffRank(mode: ParentDeliverySignOffMode | undefined): number {
  switch (mode) {
    case "always":
      return 2;
    case "non_lite":
      return 1;
    default:
      return 0;
  }
}

function milestoneReviewRank(mode: ParentMilestoneReviewMode | undefined): number {
  switch (mode) {
    case "checkpoint":
      return 2;
    case "advisory":
      return 1;
    default:
      return 0;
  }
}

function simplifyPolicyRank(mode: SimplifyPolicy | undefined): number {
  switch (mode) {
    case "always":
      return 2;
    case "conditional":
      return 1;
    default:
      return 0;
  }
}

export interface SanitizedEphemeralProfileResult {
  readonly profile: EphemeralRunProfile;
  readonly nextTrack: Track;
  readonly mergedOptionsOverride: RunOptionsOverride | null;
}

export interface SafetyFloorClampResult {
  readonly optionsOverride: RunOptionsOverride | null;
  readonly floorClamps: readonly string[];
}

/**
 * Unconditionally enforces Spec Harness's Host Safety Floor against the EFFECTIVE merged
 * configuration (global + project defaults + existing run overrides + incoming patch).
 *
 * Applies regardless of caller source (`plan_agent`, `parent_chat`, `operator_override`,
 * `run.update_options`, `startRun`) so neither an optimistic profile nor an inherited `fast`
 * preset can silently bypass minimum verification rigor on `high_risk_arch` or `strict` runs.
 */
export function clampRunOptionsAgainstSafetyFloor(params: {
  readonly track: Track;
  readonly entryMode: EntryMode;
  readonly currentTrack?: Track;
  readonly difficultyTier?: DifficultyTier | null;
  readonly optionsOverride: RunOptionsOverride | null | undefined;
  readonly existingOptionsOverride?: RunOptionsOverride | null;
  readonly existingProfile?: EphemeralRunProfile | null;
  readonly effectiveFailover?: FailoverPolicy;
  readonly effectiveEfficiency?: EfficiencyConfig;
}): SafetyFloorClampResult {
  const {
    track,
    currentTrack = track,
    difficultyTier = null,
    optionsOverride,
    existingOptionsOverride = null,
    existingProfile = null,
    effectiveFailover = DEFAULT_FAILOVER_POLICY,
    effectiveEfficiency = DEFAULT_EFFICIENCY_CONFIG,
  } = params;

  const floorClamps: string[] = [];
  const next: RunOptionsOverride = optionsOverride ? { ...optionsOverride } : {};
  const nextEff: EfficiencyPatch = optionsOverride?.efficiency
    ? { ...stripUndefinedFields(optionsOverride.efficiency) }
    : {};

  // 1. Always bound numeric knobs within valid Host ranges
  if (next.parallelReviewers !== undefined) {
    const clamped = Math.max(1, Math.min(3, Math.floor(next.parallelReviewers)));
    if (clamped !== next.parallelReviewers) {
      floorClamps.push(`parallelReviewers clamped ${next.parallelReviewers} -> ${clamped}`);
    }
    next.parallelReviewers = clamped;
  }
  if (next.maxWaveConcurrency !== undefined) {
    const clamped = Math.max(1, Math.min(4, Math.floor(next.maxWaveConcurrency)));
    if (clamped !== next.maxWaveConcurrency) {
      floorClamps.push(`maxWaveConcurrency clamped ${next.maxWaveConcurrency} -> ${clamped}`);
    }
    next.maxWaveConcurrency = clamped;
  }
  if (next.maxReviewRounds !== undefined) {
    const clamped = Math.max(1, Math.min(10, Math.floor(next.maxReviewRounds)));
    if (clamped !== next.maxReviewRounds) {
      floorClamps.push(`maxReviewRounds clamped ${next.maxReviewRounds} -> ${clamped}`);
    }
    next.maxReviewRounds = clamped;
  }

  // 2. Unconditional Safety Floor for high_risk_arch OR strict track against EFFECTIVE config
  // Monotonic: once a run is on `strict` (explicit OR auto-elevated), its safety floor can never be stripped.
  const requireHighRiskFloor =
    difficultyTier === "high_risk_arch" ||
    track === "strict" ||
    currentTrack === "strict";

  if (requireHighRiskFloor) {
    const floorReason = difficultyTier === "high_risk_arch" ? "high_risk_arch" : "strict";

    // P1-R1: Unconditionally PIN every safety-floor field into run optionsOverride (preserving any
    // stronger setting, recording floorClamps only when raising a weaker effective value) so later
    // global/project settings changes (e.g. `settings.update` -> fast) can NEVER weaken an active
    // strict or high_risk_arch run.
    const effReviewers = next.parallelReviewers ?? effectiveFailover.parallelReviewers;
    if (effReviewers < 2) {
      floorClamps.push(
        `parallelReviewers raised ${effReviewers} -> 2 (safety floor for ${floorReason})`,
      );
      next.parallelReviewers = 2;
    } else {
      next.parallelReviewers = effReviewers;
    }

    const effEnableWorktrees =
      next.enableParallelWorktrees ?? effectiveFailover.enableParallelWorktrees;
    if (effEnableWorktrees === false) {
      floorClamps.push(`enableParallelWorktrees forced true (safety floor for ${floorReason})`);
    }
    next.enableParallelWorktrees = true;

    const effIsolation = next.parallelIsolation ?? effectiveFailover.parallelIsolation;
    if (effIsolation !== "worktree") {
      floorClamps.push(
        `parallelIsolation pinned "${effIsolation}" -> "worktree" (safety floor for ${floorReason})`,
      );
    }
    next.parallelIsolation = "worktree";

    const effRunWaveVerify =
      nextEff.runWaveVerifyCommands ?? effectiveEfficiency.runWaveVerifyCommands;
    if (effRunWaveVerify === false) {
      floorClamps.push(`runWaveVerifyCommands forced true (safety floor for ${floorReason})`);
    }
    nextEff.runWaveVerifyCommands = true;

    const effOutOfScope =
      nextEff.outOfScopeReviewMode ?? effectiveEfficiency.outOfScopeReviewMode;
    if (effOutOfScope !== "per_slice_judge") {
      floorClamps.push(
        `outOfScopeReviewMode pinned "${effOutOfScope}" -> "per_slice_judge" (safety floor for ${floorReason})`,
      );
    }
    nextEff.outOfScopeReviewMode = "per_slice_judge";

    const effSignOff =
      nextEff.parentDeliverySignOff ?? effectiveEfficiency.parentDeliverySignOff;
    if (effSignOff === "off") {
      const targetSignOff = difficultyTier === "high_risk_arch" ? "always" : "non_lite";
      nextEff.parentDeliverySignOff = targetSignOff;
      floorClamps.push(
        `parentDeliverySignOff pinned "off" -> "${targetSignOff}" (safety floor for ${floorReason})`,
      );
    } else {
      nextEff.parentDeliverySignOff = effSignOff;
    }

    const effOversight =
      nextEff.parentMilestoneReviewMode ?? effectiveEfficiency.parentMilestoneReviewMode;
    if (effOversight === "off") {
      nextEff.parentMilestoneReviewMode = "advisory";
      floorClamps.push(
        `parentMilestoneReviewMode pinned "off" -> "advisory" (safety floor for ${floorReason})`,
      );
    } else {
      nextEff.parentMilestoneReviewMode = effOversight;
    }
  }

  // 3. Monotonic E3 Ratchet Non-Downgrade Floor (SSOT across plan updates, run.update_options, and settings re-pin):
  // Once any E3 runtime ratchet has fired on a run, neither subsequent profile updates nor `run.update_options`
  // (including `efficiencyPreset: "fast"`) may weaken any control previously raised/pinned by E3 ratchets.
  if ((existingProfile?.ratchets?.length ?? 0) > 0 && existingOptionsOverride) {
    if (existingOptionsOverride.parallelReviewers !== undefined) {
      const effReviewers = next.parallelReviewers ?? effectiveFailover.parallelReviewers;
      if (effReviewers < existingOptionsOverride.parallelReviewers) {
        floorClamps.push(
          `parallelReviewers kept at ${existingOptionsOverride.parallelReviewers} (cannot weaken E3-ratcheted reviewers to ${effReviewers})`,
        );
        next.parallelReviewers = existingOptionsOverride.parallelReviewers;
      }
    }
    if (existingOptionsOverride.parallelIsolation === "worktree") {
      const effIso = next.parallelIsolation ?? effectiveFailover.parallelIsolation;
      if (effIso !== "worktree") {
        floorClamps.push(
          `parallelIsolation kept at "worktree" (cannot weaken E3-ratcheted isolation to "${effIso}")`,
        );
        next.parallelIsolation = "worktree";
        next.enableParallelWorktrees = true;
      } else if (next.enableParallelWorktrees === false) {
        floorClamps.push("enableParallelWorktrees kept true (E3-ratcheted worktree isolation)");
        next.enableParallelWorktrees = true;
      }
    }
    const prevEff = existingOptionsOverride.efficiency;
    if (prevEff) {
      if (prevEff.outOfScopeReviewMode === "per_slice_judge") {
        const effScopeReview =
          nextEff.outOfScopeReviewMode ?? effectiveEfficiency.outOfScopeReviewMode;
        if (effScopeReview !== "per_slice_judge") {
          floorClamps.push(
            `outOfScopeReviewMode kept at "per_slice_judge" (cannot weaken E3-ratcheted mode to "${effScopeReview}")`,
          );
          nextEff.outOfScopeReviewMode = "per_slice_judge";
        }
      }
      if (prevEff.parentDeliverySignOff !== undefined) {
        const effSignOff =
          nextEff.parentDeliverySignOff ?? effectiveEfficiency.parentDeliverySignOff;
        if (deliverySignOffRank(effSignOff) < deliverySignOffRank(prevEff.parentDeliverySignOff)) {
          floorClamps.push(
            `parentDeliverySignOff kept at "${prevEff.parentDeliverySignOff}" (cannot weaken E3-ratcheted sign-off to "${effSignOff}")`,
          );
          nextEff.parentDeliverySignOff = prevEff.parentDeliverySignOff;
        }
      }
      if (prevEff.parentMilestoneReviewMode !== undefined) {
        const effMilestone =
          nextEff.parentMilestoneReviewMode ?? effectiveEfficiency.parentMilestoneReviewMode;
        if (
          milestoneReviewRank(effMilestone) <
          milestoneReviewRank(prevEff.parentMilestoneReviewMode)
        ) {
          floorClamps.push(
            `parentMilestoneReviewMode kept at "${prevEff.parentMilestoneReviewMode}" (cannot weaken E3-ratcheted oversight to "${effMilestone}")`,
          );
          nextEff.parentMilestoneReviewMode = prevEff.parentMilestoneReviewMode;
        }
      }
      if (prevEff.simplifyPolicy !== undefined) {
        const effSimplify = nextEff.simplifyPolicy ?? effectiveEfficiency.simplifyPolicy;
        if (simplifyPolicyRank(effSimplify) < simplifyPolicyRank(prevEff.simplifyPolicy)) {
          floorClamps.push(
            `simplifyPolicy kept at "${prevEff.simplifyPolicy}" (cannot weaken E3-ratcheted simplify policy to "${effSimplify}")`,
          );
          nextEff.simplifyPolicy = prevEff.simplifyPolicy;
        }
      }
      if (prevEff.reviewReverifyPanelMode === "full_panel") {
        const effPanel =
          nextEff.reviewReverifyPanelMode ?? effectiveEfficiency.reviewReverifyPanelMode;
        if (effPanel !== "full_panel") {
          floorClamps.push(
            `reviewReverifyPanelMode kept at "full_panel" (cannot weaken E3-ratcheted reverify panel to "${effPanel}")`,
          );
          nextEff.reviewReverifyPanelMode = "full_panel";
        }
      }
      if (prevEff.runWaveVerifyCommands === true) {
        const effVerify =
          nextEff.runWaveVerifyCommands ?? effectiveEfficiency.runWaveVerifyCommands;
        if (effVerify === false) {
          floorClamps.push(
            "runWaveVerifyCommands kept true (cannot disable E3-ratcheted wave verification)",
          );
          nextEff.runWaveVerifyCommands = true;
        }
      }
    }
  }

  if (Object.keys(nextEff).length > 0) {
    next.efficiency = nextEff;
  } else {
    delete next.efficiency;
  }

  return {
    optionsOverride: Object.keys(next).length > 0 ? next : null,
    floorClamps,
  };
}

/**
 * Validates and clamps an LLM- or operator-supplied ephemeral workflow profile against
 * Spec Harness's non-negotiable Host Safety Floor:
 *
 * Immutable Host Safety Floor (enforced unconditionally across all sources):
 * 1. Host Fast Gates, Anti-Goodhart Diff Guard (Tier-1 protectedGlobs), physical read-only
 *    review fingerprinting, p0WaiverPolicy (default human_ui_only), and no-git-push can NEVER
 *    be disabled by any ephemeral profile.
 * 2. parallelReviewers is always clamped to [1, 3] (and >= 2 on high_risk_arch or strict).
 * 3. Explicit strict runs (`entryMode === "explicit" && currentTrack === "strict"`) cannot
 *    be downgraded to lite/standard regardless of caller source.
 * 4. `high_risk_arch` never runs on `lite` (raised to `standard` when track switching is
 *    allowed, or rejected Fail-Closed when explicit `lite` forbids track change) and pins
 *    effective rigor (parallelReviewers >= 2, parallelIsolation = "worktree",
 *    runWaveVerifyCommands = true, outOfScopeReviewMode = "per_slice_judge",
 *    parentDeliverySignOff !== "off", parentMilestoneReviewMode !== "off").
 * 5. Previously fired E3 ratchets are preserved monotonically across profile updates.
 */
export function sanitizeAndClampEphemeralProfile(params: {
  readonly input: EphemeralRunProfileInput;
  readonly source: EphemeralRunProfile["source"];
  readonly entryMode: EntryMode;
  readonly currentTrack: Track;
  readonly existingOptionsOverride?: RunOptionsOverride | null;
  readonly existingProfile?: EphemeralRunProfile | null;
  readonly effectiveFailover?: FailoverPolicy;
  readonly effectiveEfficiency?: EfficiencyConfig;
  readonly allowTrackChange: boolean;
  readonly now: number;
}): SanitizedEphemeralProfileResult {
  const {
    input,
    source,
    entryMode,
    currentTrack,
    existingOptionsOverride,
    existingProfile,
    effectiveFailover = DEFAULT_FAILOVER_POLICY,
    effectiveEfficiency = DEFAULT_EFFICIENCY_CONFIG,
    allowTrackChange,
    now,
  } = params;

  const floorClamps: string[] = [];
  const rawOverrides: EphemeralProfileOverrides = input.profileOverrides ?? {};
  const cleanSignals = input.difficultySignals
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 8);

  const hasExistingHighRisk =
    existingProfile?.difficultyTier === "high_risk_arch" || currentTrack === "strict";
  const hasExistingRatchets = (existingProfile?.ratchets?.length ?? 0) > 0;

  // Monotonic difficultyTier guard: once elevated to high_risk_arch (or ratcheted), never downgrade tier.
  let difficultyTier: DifficultyTier = input.difficultyTier;
  if (
    existingProfile &&
    (hasExistingHighRisk || hasExistingRatchets) &&
    difficultyTierRank(difficultyTier) < difficultyTierRank(existingProfile.difficultyTier)
  ) {
    floorClamps.push(
      `difficultyTier kept at "${existingProfile.difficultyTier}" (elevated high-risk/ratcheted run cannot be downgraded to "${difficultyTier}")`,
    );
    difficultyTier = existingProfile.difficultyTier;
  }

  // 1. Track resolution with unconditional strict/high-risk monotonic non-downgrade rules
  let nextTrack: Track = currentTrack;
  const requestedTrack = rawOverrides.track;
  if (requestedTrack) {
    if (!allowTrackChange) {
      if (requestedTrack !== currentTrack) {
        floorClamps.push(
          `track kept at "${currentTrack}" (track switching disallowed; cannot switch to "${requestedTrack}")`,
        );
      }
    } else if (
      (currentTrack === "strict" || hasExistingHighRisk || hasExistingRatchets) &&
      trackRank(requestedTrack) < trackRank(currentTrack)
    ) {
      floorClamps.push(
        `track "${currentTrack}" cannot be downgraded to "${requestedTrack}" (${source}, monotonic safety floor)`,
      );
    } else if (
      entryMode === "explicit" &&
      source !== "operator_override" &&
      trackRank(requestedTrack) < trackRank(currentTrack)
    ) {
      floorClamps.push(
        `explicit "${currentTrack}" entrypoint cannot be downgraded to "${requestedTrack}" by ${source}`,
      );
    } else {
      nextTrack = requestedTrack;
    }
  } else if (allowTrackChange && entryMode === "auto") {
    // Sensible automatic track default from difficulty tier when caller omitted explicit track
    const derivedTrack: Track =
      difficultyTier === "trivial_direct" || difficultyTier === "focused"
        ? "lite"
        : difficultyTier === "high_risk_arch"
          ? "strict"
          : "standard";
    if (
      (currentTrack === "strict" || hasExistingHighRisk || hasExistingRatchets) &&
      trackRank(derivedTrack) < trackRank(currentTrack)
    ) {
      floorClamps.push(
        `track "${currentTrack}" cannot be downgraded to "${derivedTrack}" (monotonic safety floor)`,
      );
    } else {
      nextTrack = derivedTrack;
    }
  }

  // high_risk_arch must NEVER run on lite (P2-7 Fail-Closed when track cannot change)
  if (difficultyTier === "high_risk_arch" && nextTrack === "lite") {
    if (!allowTrackChange) {
      throw new Error(
        'Cannot apply difficultyTier="high_risk_arch" on an explicit "lite" run where track switching is disallowed; start with entryMode="auto" or track="standard"/"strict".',
      );
    }
    nextTrack = "standard";
    floorClamps.push(
      'difficultyTier="high_risk_arch" cannot run on "lite" track; raised to "standard"',
    );
  }

  // 2. Merge existing overrides + incoming profile overrides, then clamp against EFFECTIVE config
  const incomingEff: EfficiencyPatch = rawOverrides.efficiency
    ? { ...stripUndefinedFields(rawOverrides.efficiency) }
    : {};
  const mergedEff: EfficiencyPatch | undefined =
    Object.keys(incomingEff).length > 0 || existingOptionsOverride?.efficiency
      ? {
          ...(existingOptionsOverride?.efficiency ?? {}),
          ...incomingEff,
        }
      : undefined;

  const preClampOptions: RunOptionsOverride = {
    ...(existingOptionsOverride ?? {}),
    ...(rawOverrides.parallelReviewers !== undefined
      ? { parallelReviewers: rawOverrides.parallelReviewers }
      : {}),
    ...(rawOverrides.parallelIsolation !== undefined
      ? { parallelIsolation: rawOverrides.parallelIsolation }
      : {}),
    ...(rawOverrides.maxWaveConcurrency !== undefined
      ? { maxWaveConcurrency: rawOverrides.maxWaveConcurrency }
      : {}),
    ...(rawOverrides.maxReviewRounds !== undefined
      ? { maxReviewRounds: rawOverrides.maxReviewRounds }
      : {}),
    ...(mergedEff && Object.keys(mergedEff).length > 0 ? { efficiency: mergedEff } : {}),
  };

  const floorResult = clampRunOptionsAgainstSafetyFloor({
    track: nextTrack,
    entryMode,
    currentTrack,
    difficultyTier,
    optionsOverride: Object.keys(preClampOptions).length > 0 ? preClampOptions : null,
    existingOptionsOverride: existingOptionsOverride ?? null,
    existingProfile: existingProfile ?? null,
    effectiveFailover,
    effectiveEfficiency,
  });
  floorClamps.push(...floorResult.floorClamps);

  const mergedOptionsOverride = floorResult.optionsOverride;
  const clampedEff: EfficiencyPatch | undefined = mergedOptionsOverride?.efficiency;

  // Build normalized profileOverrides reflecting clamped safety-floor values
  const clampedOverrides: EphemeralProfileOverrides = {
    track: nextTrack,
    ...(mergedOptionsOverride?.parallelReviewers !== undefined
      ? { parallelReviewers: mergedOptionsOverride.parallelReviewers }
      : {}),
    ...(mergedOptionsOverride?.parallelIsolation !== undefined
      ? { parallelIsolation: mergedOptionsOverride.parallelIsolation }
      : {}),
    ...(mergedOptionsOverride?.maxWaveConcurrency !== undefined
      ? { maxWaveConcurrency: mergedOptionsOverride.maxWaveConcurrency }
      : {}),
    ...(mergedOptionsOverride?.maxReviewRounds !== undefined
      ? { maxReviewRounds: mergedOptionsOverride.maxReviewRounds }
      : {}),
    ...(clampedEff && Object.keys(clampedEff).length > 0 ? { efficiency: clampedEff } : {}),
  };

  const profile: EphemeralRunProfile = {
    source,
    difficultyTier,
    difficultySignals:
      cleanSignals.length > 0
        ? cleanSignals
        : [`${difficultyTier} profile (${nextTrack} track)`],
    rationale: input.rationale.trim(),
    recommendedDirectEdit:
      Boolean(input.recommendedDirectEdit) || difficultyTier === "trivial_direct",
    profileOverrides: clampedOverrides,
    floorClamps,
    ratchets: [...(existingProfile?.ratchets ?? [])],
    createdAt: existingProfile?.createdAt ?? now,
    updatedAt: now,
  };

  return {
    profile,
    nextTrack,
    mergedOptionsOverride,
  };
}

export interface E3RatchetEvaluationResult {
  readonly triggered: boolean;
  readonly event: EphemeralRatchetEvent | null;
  readonly nextProfile: EphemeralRunProfile | null;
  readonly nextOptionsOverride: RunOptionsOverride | null;
  readonly appliedChanges: readonly string[];
}

/**
 * E3 Monotonic Runtime Upgrade Ratchet (arXiv:2607.13034):
 *
 * Optimistic upfront difficulty estimates govern cost, NEVER correctness.
 * Whenever Host observes objective runtime evidence that real complexity exceeds
 * the starting profile, this function monotonically upgrades verification/oversight
 * rigor (and NEVER downgrades). Each trigger is idempotent and recorded in
 * `profile.ratchets[]` for full operator transparency.
 */
export function evaluateE3UpgradeRatchet(params: {
  readonly trigger: EphemeralRatchetTrigger;
  readonly reason: string;
  readonly currentTrack: Track;
  readonly existingProfile: EphemeralRunProfile | null | undefined;
  readonly existingOptionsOverride: RunOptionsOverride | null | undefined;
  readonly effectiveFailover: FailoverPolicy;
  readonly effectiveEfficiency: EfficiencyConfig;
  readonly changedFilesCount?: number;
  readonly changedLinesCount?: number;
  readonly now: number;
}): E3RatchetEvaluationResult {
  const {
    trigger,
    reason,
    currentTrack,
    existingProfile,
    existingOptionsOverride,
    effectiveFailover,
    effectiveEfficiency,
    changedFilesCount = 0,
    changedLinesCount = 0,
    now,
  } = params;

  const priorRatchets = existingProfile?.ratchets ?? [];
  // Handoff cliff warning fires once per run once threshold is crossed.
  if (trigger === "handoff_cliff_warning") {
    if (priorRatchets.some((r) => r.trigger === "handoff_cliff_warning")) {
      return {
        triggered: false,
        event: null,
        nextProfile: existingProfile ?? null,
        nextOptionsOverride: existingOptionsOverride ?? null,
        appliedChanges: [],
      };
    }
    const event: EphemeralRatchetEvent = {
      id: `rat_${randomUUID().slice(0, 8)}`,
      trigger,
      reason,
      appliedChanges: [
        "warn: handoff count reached threshold (>= 5); consolidate or replan slice before spawning more threads",
      ],
      triggeredAt: now,
    };
    const nextProfile = attachRatchetToProfile(existingProfile, currentTrack, event, now);
    return {
      triggered: true,
      event,
      nextProfile,
      nextOptionsOverride: existingOptionsOverride ?? null,
      appliedChanges: event.appliedChanges,
    };
  }

  const nextOptions: RunOptionsOverride = {
    ...(existingOptionsOverride ?? {}),
    ...(existingOptionsOverride?.efficiency
      ? { efficiency: { ...existingOptionsOverride.efficiency } }
      : {}),
  };
  const nextEff: EfficiencyPatch = { ...(nextOptions.efficiency ?? {}) };
  const appliedChanges: string[] = [];

  const ensureDualReview = () => {
    const currentEffective =
      nextOptions.parallelReviewers ??
      (currentTrack === "lite" ? 1 : effectiveFailover.parallelReviewers);
    if (currentEffective < 2) {
      nextOptions.parallelReviewers = 2;
      appliedChanges.push(`parallelReviewers: ${currentEffective} -> 2`);
    }
  };

  const ensureDeliverySignOff = () => {
    const cur = nextEff.parentDeliverySignOff ?? effectiveEfficiency.parentDeliverySignOff;
    if (cur === "off" || (currentTrack === "lite" && cur === "non_lite")) {
      nextEff.parentDeliverySignOff = "always";
      appliedChanges.push(`parentDeliverySignOff: ${cur} -> always`);
    }
  };

  const ensureMilestoneAdvisory = () => {
    const cur =
      nextEff.parentMilestoneReviewMode ?? effectiveEfficiency.parentMilestoneReviewMode;
    if (cur === "off") {
      nextEff.parentMilestoneReviewMode = "advisory";
      appliedChanges.push("parentMilestoneReviewMode: off -> advisory");
    }
  };

  const ensureWorktreeIsolation = () => {
    const curIso = nextOptions.parallelIsolation ?? effectiveFailover.parallelIsolation;
    // P2-R2: Upgrade BOTH explicit "in_place" AND "auto" (which permits per-wave isolationHint:"in_place"
    // on standard/lite) to pinned "worktree" so subsequent frontier layers always use worktrees and per_slice_judge.
    if (
      (curIso === "in_place" || curIso === "auto") &&
      effectiveFailover.enableParallelWorktrees !== false
    ) {
      nextOptions.parallelIsolation = "worktree";
      appliedChanges.push(`parallelIsolation: ${curIso} -> worktree`);
    }
  };

  if (trigger === "diff_size_exceeded") {
    const crossedBase =
      changedFilesCount >= DIFF_RATCHET_FILES_THRESHOLD ||
      changedLinesCount >= DIFF_RATCHET_LINES_THRESHOLD;
    const crossedSimplify =
      changedFilesCount >= DIFF_SIMPLIFY_RATCHET_FILES_THRESHOLD ||
      changedLinesCount >= DIFF_SIMPLIFY_RATCHET_LINES_THRESHOLD;
    if (crossedBase) {
      ensureDualReview();
      ensureDeliverySignOff();
    }
    if (crossedSimplify) {
      const curSimp = nextEff.simplifyPolicy ?? effectiveEfficiency.simplifyPolicy;
      if (currentTrack === "strict" && curSimp === "off") {
        nextEff.simplifyPolicy = "conditional";
        appliedChanges.push("simplifyPolicy: off -> conditional");
      } else if (currentTrack === "standard" && curSimp !== "always") {
        nextEff.simplifyPolicy = "always";
        appliedChanges.push(`simplifyPolicy: ${curSimp} -> always`);
      }
    }
  } else if (trigger === "tier2_out_of_scope" || trigger === "type_escape_detected") {
    ensureMilestoneAdvisory();
    ensureDualReview();
    ensureWorktreeIsolation();
    const curOos = nextEff.outOfScopeReviewMode ?? effectiveEfficiency.outOfScopeReviewMode;
    const effectiveIsoAfter = nextOptions.parallelIsolation ?? effectiveFailover.parallelIsolation;
    if (curOos === "review_panel" && effectiveIsoAfter !== "in_place") {
      nextEff.outOfScopeReviewMode = "per_slice_judge";
      appliedChanges.push("outOfScopeReviewMode: review_panel -> per_slice_judge");
    }
  } else if (trigger === "p0_finding_detected") {
    ensureDualReview();
    ensureDeliverySignOff();
    ensureWorktreeIsolation();
    const curReverify =
      nextEff.reviewReverifyPanelMode ?? effectiveEfficiency.reviewReverifyPanelMode;
    if (curReverify === "single_primary") {
      nextEff.reviewReverifyPanelMode = "full_panel";
      appliedChanges.push("reviewReverifyPanelMode: single_primary -> full_panel");
    }
  } else if (trigger === "two_strike_breaker") {
    ensureMilestoneAdvisory();
    ensureDeliverySignOff();
  }

  if (appliedChanges.length === 0) {
    return {
      triggered: false,
      event: null,
      nextProfile: existingProfile ?? null,
      nextOptionsOverride: existingOptionsOverride ?? null,
      appliedChanges: [],
    };
  }

  if (Object.keys(nextEff).length > 0) {
    nextOptions.efficiency = nextEff;
  }

  const event: EphemeralRatchetEvent = {
    id: `rat_${randomUUID().slice(0, 8)}`,
    trigger,
    reason,
    appliedChanges,
    triggeredAt: now,
  };

  const nextProfile = attachRatchetToProfile(existingProfile, currentTrack, event, now, nextOptions);

  return {
    triggered: true,
    event,
    nextProfile,
    nextOptionsOverride: nextOptions,
    appliedChanges,
  };
}

function attachRatchetToProfile(
  existingProfile: EphemeralRunProfile | null | undefined,
  currentTrack: Track,
  event: EphemeralRatchetEvent,
  now: number,
  updatedOverrides?: RunOptionsOverride,
): EphemeralRunProfile {
  const base: EphemeralRunProfile = existingProfile ?? {
    source: "operator_override",
    difficultyTier:
      currentTrack === "lite"
        ? "focused"
        : currentTrack === "strict"
          ? "high_risk_arch"
          : "multi_module",
    difficultySignals: [`Initialized from ${currentTrack} track defaults`],
    rationale: `Runtime E3 upgrade ratchet activated on ${currentTrack} track.`,
    recommendedDirectEdit: false,
    profileOverrides: { track: currentTrack },
    floorClamps: [],
    ratchets: [],
    createdAt: now,
    updatedAt: now,
  };

  const mergedOverrides: EphemeralProfileOverrides = updatedOverrides
    ? {
        ...base.profileOverrides,
        ...(updatedOverrides.parallelReviewers !== undefined
          ? { parallelReviewers: updatedOverrides.parallelReviewers }
          : {}),
        ...(updatedOverrides.parallelIsolation !== undefined
          ? { parallelIsolation: updatedOverrides.parallelIsolation }
          : {}),
        ...(updatedOverrides.maxWaveConcurrency !== undefined
          ? { maxWaveConcurrency: updatedOverrides.maxWaveConcurrency }
          : {}),
        ...(updatedOverrides.maxReviewRounds !== undefined
          ? { maxReviewRounds: updatedOverrides.maxReviewRounds }
          : {}),
        ...(updatedOverrides.efficiency
          ? {
              efficiency: {
                ...(base.profileOverrides.efficiency ?? {}),
                ...updatedOverrides.efficiency,
              },
            }
          : {}),
      }
    : base.profileOverrides;

  return {
    ...base,
    profileOverrides: mergedOverrides,
    ratchets: [...base.ratchets, event].slice(-12),
    updatedAt: now,
  };
}
