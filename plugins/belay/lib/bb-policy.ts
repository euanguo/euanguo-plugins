import { z } from "zod";
import {
  AutoArchiveSeatsPolicySchema,
  BASE_PROTECTED_GLOBS,
  BelayProducerConfigSchema,
  GateRequirementTierSchema,
  SeatKeySchema,
  type AutoArchiveSeatsPolicy,
  type GateRequirementTier,
} from "../belay-core/domain/index.ts";

export const BlockingSeveritySchema = z.enum(["P0", "P1", "P2"]);
export type BlockingSeverity = z.infer<typeof BlockingSeveritySchema>;

/** Monotonic gate requirement ladder (`none < fast < milestone`). */
export const GATE_TIER_RANK: Readonly<Record<GateRequirementTier, number>> = {
  none: 0,
  fast: 1,
  milestone: 2,
};

export const BelayGatesPolicySchema = z.strictObject({
  fast: z.array(z.string().trim().min(1).max(1000)).max(32).default([]),
  milestone: z.array(z.string().trim().min(1).max(1000)).max(32).default([]),
  holdout: z.array(z.string().trim().min(1).max(1000)).max(32).default([]),
});
export type BelayGatesPolicy = z.infer<typeof BelayGatesPolicySchema>;

export const BelayGlobalPolicySchema = z.strictObject({
  protectedGlobs: z.array(z.string().trim().min(1).max(256)).max(128).default([...BASE_PROTECTED_GLOBS]),
  protectedBranches: z.array(z.string().trim().min(1).max(200)).max(64).default(["main", "master"]),
  requireSignoff: z.boolean().default(false),
  minBlockingSeverity: BlockingSeveritySchema.default("P1"),
  maxDeferredDebtPerBranch: z.number().int().nonnegative().max(100).default(3),
  softTimeoutMin: z.number().int().min(1).max(240).default(10),
  hardTimeoutMin: z.number().int().min(1).max(240).default(30),
  minSeatCount: z.number().int().min(1).max(6).default(1),
  minDistinctVendorFamilies: z.number().int().min(1).max(6).default(1),
  maxDisproveRoundsPerFinding: z.number().int().min(0).max(5).default(1),
  allowAutoCloseDisprovedP1: z.boolean().default(false),
  /** Minimum gate tier a guarded commit must satisfy on the exact current tree. */
  commitGateTier: GateRequirementTierSchema.default("fast"),
  /** Minimum gate tier required before `session.finish(status="completed")`. */
  finishGateTier: GateRequirementTierSchema.default("milestone"),
  /** Ratchet: once true, every session needs at least one PASS acceptance scenario. */
  requireAcceptanceScenarios: z.boolean().default(false),
  /** Operational preference: archive settled review seats (`all`/`clean_only`/`never`). */
  autoArchiveReviewSeats: AutoArchiveSeatsPolicySchema.default("all"),
  /** Operational preference: wake the origin thread on async gate/review settlement. */
  notifyParentOnAsyncSettle: z.boolean().default(true),
  gates: BelayGatesPolicySchema.default({ fast: [], milestone: [], holdout: [] }),
  producers: z
    .record(z.string().trim().min(1).max(120), BelayProducerConfigSchema)
    .default({}),
});
export type BelayGlobalPolicy = z.infer<typeof BelayGlobalPolicySchema>;

export const BelayProjectPolicySchema = z.strictObject({
  protectedGlobs: z.array(z.string().trim().min(1).max(256)).max(128).optional(),
  protectedBranches: z.array(z.string().trim().min(1).max(200)).max(64).optional(),
  requireSignoff: z.boolean().optional(),
  minBlockingSeverity: BlockingSeveritySchema.optional(),
  maxDeferredDebtPerBranch: z.number().int().nonnegative().max(100).optional(),
  softTimeoutMin: z.number().int().min(1).max(240).optional(),
  hardTimeoutMin: z.number().int().min(1).max(240).optional(),
  minSeatCount: z.number().int().min(1).max(6).optional(),
  minDistinctVendorFamilies: z.number().int().min(1).max(6).optional(),
  maxDisproveRoundsPerFinding: z.number().int().min(0).max(5).optional(),
  allowAutoCloseDisprovedP1: z.boolean().optional(),
  commitGateTier: GateRequirementTierSchema.optional(),
  finishGateTier: GateRequirementTierSchema.optional(),
  requireAcceptanceScenarios: z.boolean().optional(),
  autoArchiveReviewSeats: AutoArchiveSeatsPolicySchema.optional(),
  notifyParentOnAsyncSettle: z.boolean().optional(),
  gates: BelayGatesPolicySchema.partial().optional(),
  producers: z
    .record(z.string().trim().min(1).max(120), BelayProducerConfigSchema)
    .optional(),
});
export type BelayProjectPolicy = z.infer<typeof BelayProjectPolicySchema>;

export const EffectiveBelayPolicySchema = BelayGlobalPolicySchema;
export type EffectiveBelayPolicy = BelayGlobalPolicy;

export const DEFAULT_BELAY_GLOBAL_POLICY: BelayGlobalPolicy = {
  protectedGlobs: [...BASE_PROTECTED_GLOBS],
  protectedBranches: ["main", "master"],
  requireSignoff: false,
  minBlockingSeverity: "P1",
  maxDeferredDebtPerBranch: 3,
  softTimeoutMin: 10,
  hardTimeoutMin: 30,
  minSeatCount: 1,
  minDistinctVendorFamilies: 1,
  maxDisproveRoundsPerFinding: 1,
  allowAutoCloseDisprovedP1: false,
  commitGateTier: "fast",
  finishGateTier: "milestone",
  requireAcceptanceScenarios: false,
  autoArchiveReviewSeats: "all",
  notifyParentOnAsyncSettle: true,
  gates: { fast: [], milestone: [], holdout: [] },
  producers: {},
};

const BLOCKING_RANK: Readonly<Record<BlockingSeverity, number>> = {
  P0: 0,
  P1: 1,
  P2: 2,
};

/**
 * Monotonic blocking-severity tightening: higher rank is stricter (`P2` blocks P0+P1+P2),
 * so a project overlay can only raise the floor, never lower it.
 */
export function tightenBlockingSeverity(
  floor: BlockingSeverity,
  requested: BlockingSeverity | undefined,
): BlockingSeverity {
  if (requested === undefined) return floor;
  return BLOCKING_RANK[requested] > BLOCKING_RANK[floor] ? requested : floor;
}

function tightenGateTierRank(
  floor: GateRequirementTier,
  requested: GateRequirementTier | undefined,
): GateRequirementTier {
  if (requested === undefined) return floor;
  return GATE_TIER_RANK[requested] > GATE_TIER_RANK[floor] ? requested : floor;
}

/**
 * Monotonic gate-requirement tightening (`none < fast < milestone`). Shared with
 * `server/policy-guards.ts` so the project overlay and the trusted-config overlay can never drift.
 */
export function tightenGateTier(
  floor: GateRequirementTier,
  requested: GateRequirementTier | undefined,
): GateRequirementTier {
  return tightenGateTierRank(floor, requested);
}

export function mergeUniqueStrings(lists: readonly (readonly string[] | undefined)[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const list of lists) {
    if (!list) continue;
    for (const raw of list) {
      const value = raw.trim();
      if (value.length === 0 || seen.has(value)) continue;
      seen.add(value);
      out.push(value);
    }
  }
  return out;
}

/**
 * Monotonic policy merge: a project policy can ONLY tighten global floors —
 * never remove protected globs/branches, disable `requireSignoff`, loosen
 * `minBlockingSeverity`, or raise `maxDeferredDebtPerBranch` / timeout caps.
 */
export function mergeBelayPoliciesMonotonic(
  global: BelayGlobalPolicy,
  project: BelayProjectPolicy | null | undefined,
): EffectiveBelayPolicy {
  const g = BelayGlobalPolicySchema.parse(global);
  if (!project) {
    return {
      ...g,
      protectedGlobs: mergeUniqueStrings([BASE_PROTECTED_GLOBS, g.protectedGlobs]),
      protectedBranches: mergeUniqueStrings([g.protectedBranches]),
      minSeatCount: g.minSeatCount,
      minDistinctVendorFamilies: g.minDistinctVendorFamilies,
      maxDisproveRoundsPerFinding: g.maxDisproveRoundsPerFinding,
      allowAutoCloseDisprovedP1: g.allowAutoCloseDisprovedP1,
      commitGateTier: g.commitGateTier,
      finishGateTier: g.finishGateTier,
      requireAcceptanceScenarios: g.requireAcceptanceScenarios,
      autoArchiveReviewSeats: g.autoArchiveReviewSeats,
      notifyParentOnAsyncSettle: g.notifyParentOnAsyncSettle,
      gates: {
        fast: mergeUniqueStrings([g.gates.fast]),
        milestone: mergeUniqueStrings([g.gates.milestone]),
        holdout: mergeUniqueStrings([g.gates.holdout]),
      },
      producers: { ...g.producers },
    };
  }
  const p = BelayProjectPolicySchema.parse(project);
  // Higher numeric rank means a stricter blocking threshold (P2 blocks P0+P1+P2,
  // whereas P0 blocks only P0), so monotonic tightening takes the maximum rank.
  const minBlockingSeverity = tightenBlockingSeverity(g.minBlockingSeverity, p.minBlockingSeverity);
  const maxDeferredDebtPerBranch =
    p.maxDeferredDebtPerBranch !== undefined
      ? Math.min(g.maxDeferredDebtPerBranch, p.maxDeferredDebtPerBranch)
      : g.maxDeferredDebtPerBranch;
  const softTimeoutMin =
    p.softTimeoutMin !== undefined ? Math.min(g.softTimeoutMin, p.softTimeoutMin) : g.softTimeoutMin;
  const hardTimeoutMin =
    p.hardTimeoutMin !== undefined ? Math.min(g.hardTimeoutMin, p.hardTimeoutMin) : g.hardTimeoutMin;
  const minSeatCount =
    p.minSeatCount !== undefined ? Math.max(g.minSeatCount, p.minSeatCount) : g.minSeatCount;
  const minDistinctVendorFamilies =
    p.minDistinctVendorFamilies !== undefined
      ? Math.max(g.minDistinctVendorFamilies, p.minDistinctVendorFamilies)
      : g.minDistinctVendorFamilies;
  // Disproof budgets only tighten downward; auto-close of P1 requires the
  // global opt-in floor and can only be disabled further by a project overlay.
  const maxDisproveRoundsPerFinding =
    p.maxDisproveRoundsPerFinding !== undefined
      ? Math.min(g.maxDisproveRoundsPerFinding, p.maxDisproveRoundsPerFinding)
      : g.maxDisproveRoundsPerFinding;
  const allowAutoCloseDisprovedP1 =
    g.allowAutoCloseDisprovedP1 && p.allowAutoCloseDisprovedP1 !== false;
  // Gate requirement ladders only tighten; the acceptance-scenario ratchet is one-way
  // (`false -> true`) so a project can never disable a global requirement.
  const commitGateTier = tightenGateTierRank(g.commitGateTier, p.commitGateTier);
  const finishGateTier = tightenGateTierRank(g.finishGateTier, p.finishGateTier);
  const requireAcceptanceScenarios = g.requireAcceptanceScenarios || p.requireAcceptanceScenarios === true;
  // Operational preferences (seat archiving / async wakeups) are project-overridable
  // and deliberately NOT part of the monotonic safety floor.
  const autoArchiveReviewSeats: AutoArchiveSeatsPolicy =
    p.autoArchiveReviewSeats ?? g.autoArchiveReviewSeats;
  const notifyParentOnAsyncSettle = p.notifyParentOnAsyncSettle ?? g.notifyParentOnAsyncSettle;
  // Producers are argv-only configs: global registrations are preserved as the
  // monotonic floor; project policy may supplement new producer ids but cannot
  // replace/weaken a globally registered producer.
  const producers = { ...g.producers };
  for (const [id, config] of Object.entries(p.producers ?? {})) {
    if (!Object.hasOwn(producers, id)) producers[id] = config;
  }

  return {
    protectedGlobs: mergeUniqueStrings([BASE_PROTECTED_GLOBS, g.protectedGlobs, p.protectedGlobs]),
    protectedBranches: mergeUniqueStrings([g.protectedBranches, p.protectedBranches]),
    requireSignoff: g.requireSignoff || p.requireSignoff === true,
    minBlockingSeverity,
    maxDeferredDebtPerBranch,
    softTimeoutMin: Math.min(softTimeoutMin, hardTimeoutMin),
    hardTimeoutMin,
    minSeatCount,
    minDistinctVendorFamilies,
    maxDisproveRoundsPerFinding,
    allowAutoCloseDisprovedP1,
    commitGateTier,
    finishGateTier,
    requireAcceptanceScenarios,
    autoArchiveReviewSeats,
    notifyParentOnAsyncSettle,
    gates: {
      fast: mergeUniqueStrings([g.gates.fast, p.gates?.fast]),
      milestone: mergeUniqueStrings([g.gates.milestone, p.gates?.milestone]),
      holdout: mergeUniqueStrings([g.gates.holdout, p.gates?.holdout]),
    },
    producers,
  };
}

export const SeatProfileIdSchema = z
  .string()
  .trim()
  .regex(/^[a-z0-9][a-z0-9_-]{1,47}$/u, "expected kebab/snake profile id");

export const SeatProfileSchema = z.strictObject({
  id: SeatProfileIdSchema,
  label: z.string().trim().min(1).max(120),
  description: z.string().trim().min(1).max(400),
  seatKey: SeatKeySchema,
  providerId: z.string().trim().min(1).max(120),
  model: z.string().trim().min(1).max(200),
  reasoningLevel: z.string().trim().min(1).max(40).optional(),
  vendorFamily: z.string().trim().min(1).max(64).optional(),
  enabled: z.boolean().default(true),
});
export type SeatProfile = z.infer<typeof SeatProfileSchema>;

export const DEFAULT_SEAT_PROFILES: readonly SeatProfile[] = [
  {
    id: "review-primary",
    label: "Primary Blind Reviewer",
    description: "Independent read-only seat focusing on correctness, regressions, and contracts.",
    seatKey: "seat-primary",
    providerId: "pi",
    model: "auto",
    reasoningLevel: "high",
    enabled: true,
  },
  {
    id: "review-secondary",
    label: "Secondary Blind Reviewer",
    description: "Heterogeneous second seat focusing on security, edge cases, and Anti-Goodhart checks.",
    seatKey: "seat-secondary",
    providerId: "codex",
    model: "auto",
    reasoningLevel: "high",
    enabled: true,
  },
];

export {
  BUILTIN_BELAY_RECIPES,
  BelayRecipeSchema,
  BelayRecipeStepSchema,
  findBuiltinRecipe,
  type BelayRecipe,
  type BelayRecipeStep,
} from "./belay-recipes.ts";
