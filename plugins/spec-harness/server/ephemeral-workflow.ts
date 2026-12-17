import { randomUUID } from "node:crypto";
import {
  DEFAULT_EFFICIENCY_CONFIG,
  DEFAULT_FAILOVER_POLICY,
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
 * E3 Advisory Risk Signal thresholds:
 * When real diff/scope/finding evidence exceeds an optimistic ephemeral profile,
 * Host surfaces transparent advisory signals to the parent Tech Lead and blind reviewers
 * without forcibly overwriting operator or lead workflow/efficiency settings.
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
 * Bounds numeric workflow knobs within valid Host ranges (`parallelReviewers` ∈ [1, 3],
 * `maxWaveConcurrency` ∈ [1, 4], `maxReviewRounds` ∈ [1, 10]) while leaving isolation,
 * review strategy, simplify policy, and oversight preferences under operator / lead control.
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
  const { optionsOverride } = params;

  const floorClamps: string[] = [];
  const next: RunOptionsOverride = optionsOverride ? { ...optionsOverride } : {};
  const nextEff: EfficiencyPatch = optionsOverride?.efficiency
    ? { ...stripUndefinedFields(optionsOverride.efficiency) }
    : {};

  // Bound numeric knobs within valid Host ranges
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
 * Validates and normalizes an LLM- or operator-supplied ephemeral workflow profile:
 * 1. Bounds numeric knobs (`parallelReviewers` ∈ [1, 3], `maxWaveConcurrency` ∈ [1, 4],
 *    `maxReviewRounds` ∈ [1, 10]).
 * 2. Protects explicit `strict` tracks from silent downgrade by non-operator agent profiles.
 * 3. Preserves operator/lead isolation, review, simplify, and oversight choices without forced clamping.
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

  const protectExplicitStrict =
    entryMode === "explicit" && currentTrack === "strict" && source !== "operator_override";

  let difficultyTier: DifficultyTier = input.difficultyTier;
  if (
    protectExplicitStrict &&
    existingProfile &&
    difficultyTierRank(difficultyTier) < difficultyTierRank(existingProfile.difficultyTier)
  ) {
    floorClamps.push(
      `difficultyTier kept at "${existingProfile.difficultyTier}" (explicit strict run cannot be downgraded by ${source})`,
    );
    difficultyTier = existingProfile.difficultyTier;
  }

  // 1. Track resolution (protects explicit tracks from silent non-operator agent downgrades)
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
    const derivedTrack: Track =
      difficultyTier === "trivial_direct" || difficultyTier === "focused"
        ? "lite"
        : difficultyTier === "high_risk_arch"
          ? "strict"
          : "standard";
    nextTrack = derivedTrack;
  }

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
 * E3 Transparent Risk Advisory (Advisory-Only):
 * Whenever Host observes runtime signals (diff growth, Tier-2 cross-boundary edits,
 * type escapes, open P0 findings, 2-strike breaker, or >=5 handoffs), it records a clear
 * advisory entry in `profile.ratchets[]` for parent Tech Lead & blind reviewer awareness
 * WITHOUT mutating `run.optionsOverride` or overriding operator workflow preferences.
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
    changedFilesCount = 0,
    changedLinesCount = 0,
    now,
  } = params;

  const priorRatchets = existingProfile?.ratchets ?? [];
  if (priorRatchets.some((r) => r.trigger === trigger)) {
    return {
      triggered: false,
      event: null,
      nextProfile: existingProfile ?? null,
      nextOptionsOverride: existingOptionsOverride ?? null,
      appliedChanges: [],
    };
  }

  let advisoryNotes: string[] = [];
  if (trigger === "handoff_cliff_warning") {
    advisoryNotes = [
      "warn: handoff count reached threshold (>= 5); consolidate or replan slice before spawning more threads",
    ];
  } else if (trigger === "diff_size_exceeded") {
    const crossedBase =
      changedFilesCount >= DIFF_RATCHET_FILES_THRESHOLD ||
      changedLinesCount >= DIFF_RATCHET_LINES_THRESHOLD;
    if (!crossedBase) {
      return {
        triggered: false,
        event: null,
        nextProfile: existingProfile ?? null,
        nextOptionsOverride: existingOptionsOverride ?? null,
        appliedChanges: [],
      };
    }
    const crossedSimplify =
      changedFilesCount >= DIFF_SIMPLIFY_RATCHET_FILES_THRESHOLD ||
      changedLinesCount >= DIFF_SIMPLIFY_RATCHET_LINES_THRESHOLD;
    advisoryNotes = [
      crossedSimplify
        ? `advisory: diff size (${changedFilesCount} file(s), ${changedLinesCount} line(s)) exceeded large-refactor threshold; inspect modularity & optional simplify pass manually if needed`
        : `advisory: diff size (${changedFilesCount} file(s), ${changedLinesCount} line(s)) exceeded baseline estimate; focus blind review on cross-file seams`,
    ];
  } else if (trigger === "tier2_out_of_scope") {
    advisoryNotes = [
      "advisory: declared cross-boundary edit(s) detected; verify necessity & callers in blind review",
    ];
  } else if (trigger === "type_escape_detected") {
    advisoryNotes = [
      "advisory: TypeScript cast escape (`as unknown as` / `as any`) detected; verify shared contract safety in blind review",
    ];
  } else if (trigger === "p0_finding_detected") {
    advisoryNotes = [
      "advisory: open P0 finding detected; verify full closure & regression proof before delivery",
    ];
  } else if (trigger === "two_strike_breaker") {
    advisoryNotes = [
      "advisory: 2-strike circuit breaker tripped; diagnose root cause before retrying or replanning",
    ];
  }

  if (advisoryNotes.length === 0) {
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
    appliedChanges: advisoryNotes,
    triggeredAt: now,
  };

  const nextProfile = attachRatchetToProfile(existingProfile, currentTrack, event, now);

  return {
    triggered: true,
    event,
    nextProfile,
    nextOptionsOverride: existingOptionsOverride ?? null,
    appliedChanges: advisoryNotes,
  };
}

function attachRatchetToProfile(
  existingProfile: EphemeralRunProfile | null | undefined,
  currentTrack: Track,
  event: EphemeralRatchetEvent,
  now: number,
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
    rationale: `Runtime E3 risk advisory recorded on ${currentTrack} track.`,
    recommendedDirectEdit: false,
    profileOverrides: { track: currentTrack },
    floorClamps: [],
    ratchets: [],
    createdAt: now,
    updatedAt: now,
  };

  return {
    ...base,
    ratchets: [...base.ratchets, event].slice(-12),
    updatedAt: now,
  };
}
