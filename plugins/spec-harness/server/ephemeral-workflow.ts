import { randomUUID } from "node:crypto";
import {
  type DifficultyTier,
  type EfficiencyConfig,
  type EfficiencyPatch,
  type EntryMode,
  type EphemeralProfileOverrides,
  type EphemeralRatchetEvent,
  type EphemeralRatchetTrigger,
  type EphemeralRunProfile,
  type EphemeralRunProfileInput,
  type FailoverPolicy,
  type ModelStage,
  type RunOptionsOverride,
  type Track,
  type WaveRecord,
  stripUndefinedFields,
} from "../lib/schemas.ts";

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

export interface SanitizedEphemeralProfileResult {
  readonly profile: EphemeralRunProfile;
  readonly nextTrack: Track;
  readonly mergedOptionsOverride: RunOptionsOverride | null;
}

/**
 * Validates and clamps an LLM- or operator-supplied ephemeral workflow profile against
 * Spec Harness's non-negotiable Host Safety Floor:
 *
 * Immutable Host Safety Floor:
 * 1. Host Fast Gates, Anti-Goodhart Diff Guard (Tier-1 protectedGlobs), physical read-only
 *    review fingerprinting, p0WaiverPolicy (default human_ui_only), and no-git-push can NEVER
 *    be disabled by any ephemeral profile.
 * 2. parallelReviewers is always clamped to [1, 3] (and >= 2 on high_risk_arch or strict).
 * 3. Explicit strict runs (`entryMode === "explicit" && currentTrack === "strict"`) cannot
 *    be silently downgraded by an agent-proposed ephemeral profile.
 * 4. `high_risk_arch` enforces minimum verification rigor (parallelReviewers >= 2,
 *    runWaveVerifyCommands = true, outOfScopeReviewMode = "per_slice_judge",
 *    parentDeliverySignOff !== "off").
 * 5. Previously fired E3 ratchets are preserved monotonically across profile updates.
 */
export function sanitizeAndClampEphemeralProfile(params: {
  readonly input: EphemeralRunProfileInput;
  readonly source: EphemeralRunProfile["source"];
  readonly entryMode: EntryMode;
  readonly currentTrack: Track;
  readonly existingOptionsOverride?: RunOptionsOverride | null;
  readonly existingProfile?: EphemeralRunProfile | null;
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
    allowTrackChange,
    now,
  } = params;

  const floorClamps: string[] = [];
  const rawOverrides: EphemeralProfileOverrides = input.profileOverrides ?? {};
  const cleanSignals = input.difficultySignals
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 8);
  const difficultyTier: DifficultyTier = input.difficultyTier;

  // 1. Track resolution with explicit-entrypoint protection & safety-floor rules
  let nextTrack: Track = currentTrack;
  const requestedTrack = rawOverrides.track;
  if (requestedTrack) {
    if (!allowTrackChange) {
      if (requestedTrack !== currentTrack) {
        floorClamps.push(
          `track kept at "${currentTrack}" (stage already past planning; cannot switch to "${requestedTrack}")`,
        );
      }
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
    if (difficultyTier === "trivial_direct" || difficultyTier === "focused") {
      nextTrack = "lite";
    } else if (difficultyTier === "high_risk_arch") {
      nextTrack = "strict";
    } else {
      nextTrack = "standard";
    }
  }

  // high_risk_arch must never silently run on lite
  if (difficultyTier === "high_risk_arch" && nextTrack === "lite") {
    nextTrack = allowTrackChange ? "standard" : currentTrack;
    floorClamps.push(
      `difficultyTier="high_risk_arch" cannot run on "lite" track; raised to "${nextTrack}"`,
    );
  }

  // 2. Clamp bounded override knobs
  let parallelReviewers = rawOverrides.parallelReviewers;
  if (parallelReviewers !== undefined) {
    const clamped = Math.max(1, Math.min(3, Math.floor(parallelReviewers)));
    if (clamped !== parallelReviewers) {
      floorClamps.push(`parallelReviewers clamped ${parallelReviewers} -> ${clamped}`);
    }
    parallelReviewers = clamped;
  }

  const requireDualReviewFloor =
    source !== "operator_override" &&
    (difficultyTier === "high_risk_arch" ||
      (entryMode === "explicit" && currentTrack === "strict") ||
      nextTrack === "strict");
  if (requireDualReviewFloor && (parallelReviewers === undefined || parallelReviewers < 2)) {
    if (parallelReviewers !== undefined && parallelReviewers < 2) {
      floorClamps.push(
        `parallelReviewers raised ${parallelReviewers} -> 2 (safety floor for ${difficultyTier === "high_risk_arch" ? "high_risk_arch" : "strict"})`,
      );
    }
    parallelReviewers = 2;
  }

  let parallelIsolation = rawOverrides.parallelIsolation;
  if (
    source !== "operator_override" &&
    (nextTrack === "strict" || difficultyTier === "high_risk_arch") &&
    parallelIsolation === "in_place"
  ) {
    parallelIsolation = "worktree";
    floorClamps.push(
      'parallelIsolation clamped "in_place" -> "worktree" (strict/high_risk_arch requires isolated slice worktrees)',
    );
  }

  const maxWaveConcurrency =
    rawOverrides.maxWaveConcurrency !== undefined
      ? Math.max(1, Math.min(4, Math.floor(rawOverrides.maxWaveConcurrency)))
      : undefined;

  const maxReviewRounds =
    rawOverrides.maxReviewRounds !== undefined
      ? Math.max(1, Math.min(10, Math.floor(rawOverrides.maxReviewRounds)))
      : undefined;

  const cleanEff: EfficiencyPatch = rawOverrides.efficiency
    ? { ...stripUndefinedFields(rawOverrides.efficiency) }
    : {};

  // High-risk / explicit-strict efficiency floor clamps
  if (source !== "operator_override") {
    if (difficultyTier === "high_risk_arch") {
      if (cleanEff.runWaveVerifyCommands === false) {
        cleanEff.runWaveVerifyCommands = true;
        floorClamps.push("runWaveVerifyCommands forced true for high_risk_arch");
      }
      if (cleanEff.outOfScopeReviewMode === "review_panel") {
        cleanEff.outOfScopeReviewMode = "per_slice_judge";
        floorClamps.push('outOfScopeReviewMode clamped to "per_slice_judge" for high_risk_arch');
      }
      if (cleanEff.parentDeliverySignOff === "off") {
        cleanEff.parentDeliverySignOff = "always";
        floorClamps.push('parentDeliverySignOff clamped "off" -> "always" for high_risk_arch');
      }
      if (cleanEff.parentMilestoneReviewMode === "off") {
        cleanEff.parentMilestoneReviewMode = "advisory";
        floorClamps.push('parentMilestoneReviewMode clamped "off" -> "advisory" for high_risk_arch');
      }
    }
    if (
      entryMode === "explicit" &&
      currentTrack === "strict" &&
      cleanEff.parentDeliverySignOff === "off"
    ) {
      cleanEff.parentDeliverySignOff = "non_lite";
      floorClamps.push(
        'parentDeliverySignOff cannot be set to "off" on explicit strict run (clamped to "non_lite")',
      );
    }
  }

  // Build normalized overrides object
  const clampedOverrides: EphemeralProfileOverrides = {
    track: nextTrack,
    ...(parallelReviewers !== undefined ? { parallelReviewers } : {}),
    ...(parallelIsolation !== undefined ? { parallelIsolation } : {}),
    ...(maxWaveConcurrency !== undefined ? { maxWaveConcurrency } : {}),
    ...(maxReviewRounds !== undefined ? { maxReviewRounds } : {}),
    ...(Object.keys(cleanEff).length > 0 ? { efficiency: cleanEff } : {}),
  };

  // Merge into existing RunOptionsOverride without clobbering unrelated fields (budgets, etc.)
  const mergedEff: EfficiencyPatch | undefined =
    Object.keys(cleanEff).length > 0 || existingOptionsOverride?.efficiency
      ? {
          ...(existingOptionsOverride?.efficiency ?? {}),
          ...cleanEff,
        }
      : undefined;

  const mergedOptionsRaw: RunOptionsOverride = {
    ...(existingOptionsOverride ?? {}),
    ...(parallelReviewers !== undefined ? { parallelReviewers } : {}),
    ...(parallelIsolation !== undefined ? { parallelIsolation } : {}),
    ...(maxWaveConcurrency !== undefined ? { maxWaveConcurrency } : {}),
    ...(maxReviewRounds !== undefined ? { maxReviewRounds } : {}),
    ...(mergedEff && Object.keys(mergedEff).length > 0 ? { efficiency: mergedEff } : {}),
  };

  const mergedOptionsOverride =
    Object.keys(mergedOptionsRaw).length > 0 ? mergedOptionsRaw : null;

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
    const curOos = nextEff.outOfScopeReviewMode ?? effectiveEfficiency.outOfScopeReviewMode;
    if (curOos === "review_panel" && effectiveFailover.parallelIsolation !== "in_place") {
      nextEff.outOfScopeReviewMode = "per_slice_judge";
      appliedChanges.push("outOfScopeReviewMode: review_panel -> per_slice_judge");
    }
  } else if (trigger === "p0_finding_detected") {
    ensureDualReview();
    ensureDeliverySignOff();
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
