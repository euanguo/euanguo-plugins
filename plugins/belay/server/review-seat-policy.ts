import {
  BelayServiceError,
  type BelayServiceErrorCode,
} from "../belay-core/core/index.ts";
import { type LensTag, LensTagSchema } from "../belay-core/domain/index.ts";
import type { EffectiveBelayPolicy, SeatProfile } from "../lib/bb-policy.ts";
import type { BelayActionCaller } from "./action-runtime-types.ts";

export const REASONING_LEVEL_RANK = {
  minimal: 0,
  low: 1,
  medium: 2,
  high: 3,
  xhigh: 4,
  max: 5,
} as const;

export type ReasoningLevel = keyof typeof REASONING_LEVEL_RANK;

export interface RequestedReviewSeat {
  readonly seatKey: string;
  readonly providerId: string;
  readonly model: string;
  readonly reasoningLevel?: string | undefined;
  readonly lens?: LensTag | undefined;
  readonly reviewGuidanceId?: string | undefined;
  readonly instructions?: string | undefined;
  readonly instructionsFile?: string | undefined;
  readonly skillNames?: readonly string[] | undefined;
}

export interface ResolvedReviewSeat {
  readonly seatKey: string;
  readonly providerId: string;
  readonly model: string;
  readonly reasoningLevel?: string;
  readonly lens?: LensTag;
  readonly reviewGuidanceId?: string;
  readonly instructions?: string;
  readonly instructionsFile?: string;
  readonly skillNames?: readonly string[];
  readonly vendorFamily: string | null;
}

export interface ResolveReviewSeatsInput {
  readonly caller: BelayActionCaller;
  readonly requestedSeats?: readonly RequestedReviewSeat[] | undefined;
  readonly profileIds?: readonly string[] | undefined;
  readonly enabledProfiles: readonly SeatProfile[];
  readonly policy: EffectiveBelayPolicy;
}

function policyViolation(message: string): BelayServiceError {
  return new BelayServiceError("POLICY_VIOLATION" as BelayServiceErrorCode, message);
}

function reasoningRank(level: string): number | null {
  const trimmed = level.trim();
  return Object.hasOwn(REASONING_LEVEL_RANK, trimmed)
    ? REASONING_LEVEL_RANK[trimmed as ReasoningLevel]
    : null;
}

const LEGACY_PLACEHOLDER_VENDOR_FAMILIES = new Set(["primary", "secondary"]);

function normalizeVendorFamily(raw: string | undefined): string | null {
  const normalized = raw?.trim().toLowerCase() ?? "";
  if (normalized.length === 0 || LEGACY_PLACEHOLDER_VENDOR_FAMILIES.has(normalized)) {
    return null;
  }
  return normalized;
}

function resolveRequestedSeat(
  seat: RequestedReviewSeat,
  enabledProfiles: readonly SeatProfile[],
  requireConfiguredPair: boolean,
): ResolvedReviewSeat {
  const seatKey = seat.seatKey.trim();
  if (seatKey.length === 0) {
    throw policyViolation("Blind-review seatKey must be non-empty.");
  }
  const matched = enabledProfiles.find(
    (profile) => profile.providerId === seat.providerId && profile.model === seat.model,
  );
  if (requireConfiguredPair && matched === undefined) {
    const configured =
      enabledProfiles.length > 0
        ? enabledProfiles.map((p) => `${p.id}=${p.providerId}:${p.model}`).join(", ")
        : "(none)";
    throw policyViolation(
      `Agent cannot override blind-review seat with unconfigured model "${seat.providerId}:${seat.model}". Enabled profiles: ${configured}. Omit "seats" to use configured profiles, or configure this model in Belay Settings -> Seat Profiles.`,
    );
  }
  const requestedLevel = seat.reasoningLevel?.trim() ?? "";
  let reasoningLevel: string | undefined;
  if (requestedLevel.length > 0) {
    const requestedRank = reasoningRank(requestedLevel);
    if (requestedRank === null) {
      throw policyViolation(
        `Unknown reasoningLevel "${requestedLevel}" for seat "${seatKey}".`,
      );
    }
    if (matched?.reasoningLevel !== undefined) {
      const floorRank = reasoningRank(matched.reasoningLevel);
      if (floorRank === null) {
        throw policyViolation(
          `Seat profile "${matched.id}" has unknown reasoningLevel "${matched.reasoningLevel}".`,
        );
      }
      if (requestedRank < floorRank) {
        throw policyViolation(
          `Seat "${seatKey}" reasoningLevel "${requestedLevel}" is below profile floor "${matched.reasoningLevel}".`,
        );
      }
    }
    reasoningLevel = requestedLevel;
  } else if (matched?.reasoningLevel !== undefined) {
    const floorRank = reasoningRank(matched.reasoningLevel);
    if (floorRank === null) {
      throw policyViolation(
        `Seat profile "${matched.id}" has unknown reasoningLevel "${matched.reasoningLevel}".`,
      );
    }
    reasoningLevel = matched.reasoningLevel.trim();
  }
  return {
    seatKey,
    providerId: seat.providerId,
    model: seat.model,
    ...(reasoningLevel !== undefined ? { reasoningLevel } : {}),
    ...(seat.lens !== undefined ? { lens: LensTagSchema.parse(seat.lens) } : {}),
    ...(seat.reviewGuidanceId !== undefined ? { reviewGuidanceId: seat.reviewGuidanceId } : {}),
    ...(seat.instructions !== undefined ? { instructions: seat.instructions } : {}),
    ...(seat.instructionsFile !== undefined ? { instructionsFile: seat.instructionsFile } : {}),
    ...(seat.skillNames !== undefined ? { skillNames: [...seat.skillNames] } : {}),
    vendorFamily: normalizeVendorFamily(matched?.vendorFamily),
  };
}

function resolveProfileSeat(profile: SeatProfile): ResolvedReviewSeat {
  const level = profile.reasoningLevel?.trim() ?? "";
  if (level.length > 0 && reasoningRank(level) === null) {
    throw policyViolation(
      `Seat profile "${profile.id}" has unknown reasoningLevel "${profile.reasoningLevel ?? ""}".`,
    );
  }
  return {
    seatKey: profile.seatKey,
    providerId: profile.providerId,
    model: profile.model,
    ...(level.length > 0 ? { reasoningLevel: level } : {}),
    vendorFamily: normalizeVendorFamily(profile.vendorFamily),
  };
}

function assertUniqueSeatKeys(seats: readonly ResolvedReviewSeat[]): void {
  const seen = new Set<string>();
  for (const seat of seats) {
    if (seat.seatKey.length === 0) {
      throw policyViolation("Blind-review seatKey must be non-empty.");
    }
    if (seen.has(seat.seatKey)) {
      throw policyViolation(`Duplicate blind-review seatKey "${seat.seatKey}".`);
    }
    seen.add(seat.seatKey);
  }
}

/**
 * Unified blind-review seat resolver for both `seats[]` and `profileIds[]`:
 * enforces seat floors, distinct vendor families, reasoningLevel backfill /
 * anti-downgrade, and server-side `vendorFamily` resolution from seat profiles.
 */
export function resolveAndValidateReviewSeats(
  input: ResolveReviewSeatsInput,
): ResolvedReviewSeat[] {
  const { caller, requestedSeats, profileIds, enabledProfiles, policy } = input;
  const requireConfiguredPair = caller.kind === "agent_tool";
  let resolved: ResolvedReviewSeat[];

  if (requestedSeats !== undefined) {
    resolved = requestedSeats.map((seat) =>
      resolveRequestedSeat(seat, enabledProfiles, requireConfiguredPair),
    );
  } else {
    let chosen: SeatProfile[];
    if (profileIds !== undefined) {
      if (profileIds.length === 0) {
        throw policyViolation("profileIds must not be empty.");
      }
      const seenIds = new Set<string>();
      chosen = [];
      for (const id of profileIds) {
        if (seenIds.has(id)) {
          throw policyViolation(`Duplicate blind-review profileId "${id}".`);
        }
        seenIds.add(id);
        const profile = enabledProfiles.find((candidate) => candidate.id === id);
        if (profile === undefined) {
          throw policyViolation(`Blind-review profile "${id}" is disabled or does not exist.`);
        }
        chosen.push(profile);
      }
    } else {
      chosen = [...enabledProfiles];
    }
    resolved = chosen.map(resolveProfileSeat);
  }

  assertUniqueSeatKeys(resolved);
  if (enabledProfiles.length < policy.minSeatCount) {
    throw policyViolation(
      `Policy minSeatCount (${policy.minSeatCount}) exceeds enabled seat profiles (${enabledProfiles.length}).`,
    );
  }
  if (resolved.length < policy.minSeatCount) {
    throw policyViolation(
      `At least ${policy.minSeatCount} blind-review seat(s) are required by policy (requested ${resolved.length}).`,
    );
  }
  const distinctFamilies = new Set(
    resolved
      .map((seat) => seat.vendorFamily)
      .filter((family): family is string => family !== null && family.length > 0),
  );
  if (
    policy.minDistinctVendorFamilies > 1 &&
    distinctFamilies.size < policy.minDistinctVendorFamilies
  ) {
    throw policyViolation(
      `Policy requires at least ${policy.minDistinctVendorFamilies} distinct known vendorFamily value(s) across seats (found ${distinctFamilies.size}).`,
    );
  }
  return resolved;
}
