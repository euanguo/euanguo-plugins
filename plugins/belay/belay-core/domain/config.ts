import { z } from "zod";
import { MinBlockingSeveritySchema } from "./evidence.ts";

export const BASE_PROTECTED_GLOBS = [".belay/**", ".git/**"] as const;

export const GATE_REQUIREMENT_TIERS = ["none", "fast", "milestone"] as const;
export const GateRequirementTierSchema = z.enum(GATE_REQUIREMENT_TIERS);
export type GateRequirementTier = z.infer<typeof GateRequirementTierSchema>;

export const AUTO_ARCHIVE_SEATS_POLICIES = ["all", "clean_only", "never"] as const;
export const AutoArchiveSeatsPolicySchema = z.enum(AUTO_ARCHIVE_SEATS_POLICIES);
export type AutoArchiveSeatsPolicy = z.infer<typeof AutoArchiveSeatsPolicySchema>;

export const BelayGatesConfigSchema = z.strictObject({
  fast: z.array(z.string().trim().min(1)).optional(),
  milestone: z.array(z.string().trim().min(1)).optional(),
  holdout: z.array(z.string().trim().min(1)).optional(),
});
export type BelayGatesConfig = z.infer<typeof BelayGatesConfigSchema>;

export const BelayProducerConfigSchema = z.strictObject({
  /** Argv array (never a shell command string). */
  command: z.array(z.string().min(1)).min(1),
  cwd: z.string().trim().min(1).max(4096).optional(),
  reportPath: z.string().trim().min(1).max(4096).optional(),
  timeoutSec: z.number().int().positive().max(3600).optional(),
  artifactPath: z.string().trim().min(1).max(4096).optional(),
});
export type BelayProducerConfig = z.infer<typeof BelayProducerConfigSchema>;

export const BelayVerifierTemplateSchema = z.strictObject({
  argv: z.array(z.string().min(1)).min(1),
  timeoutSec: z.number().int().positive().max(3600),
  vendorFamily: z.string().trim().min(1).max(64).optional(),
  reasoningLevel: z.string().trim().min(1).max(40).optional(),
});
export type BelayVerifierTemplate = z.infer<typeof BelayVerifierTemplateSchema>;

export const BelayConfigSchema = z.strictObject({
  protectedGlobs: z.array(z.string().trim().min(1)).default([]),
  protectedBranches: z.array(z.string().trim().min(1)).default([]),
  maxDeferredDebtPerBranch: z.number().int().nonnegative().max(100).default(3),
  minBlockingSeverity: MinBlockingSeveritySchema.default("P1"),
  gates: BelayGatesConfigSchema.default({}),
  producers: z.record(z.string().trim().min(1).max(120), BelayProducerConfigSchema).default({}),
  verifierTemplates: z
    .record(z.string().trim().min(1).max(120), BelayVerifierTemplateSchema)
    .optional(),
  reviewGuidance: z
    .record(z.string().trim().min(1).max(64), z.string().trim().min(1).max(8000))
    .optional(),
  maxDisproveRoundsPerFinding: z.number().int().min(0).max(5).default(1),
  allowAutoCloseDisprovedP1: z.boolean().default(false),
  commitGateTier: GateRequirementTierSchema.default("fast"),
  finishGateTier: GateRequirementTierSchema.default("milestone"),
  requireAcceptanceScenarios: z.boolean().default(false),
  autoArchiveReviewSeats: AutoArchiveSeatsPolicySchema.default("all"),
  notifyParentOnAsyncSettle: z.boolean().default(true),
});
export type BelayConfig = z.infer<typeof BelayConfigSchema>;

export const DEFAULT_BELAY_CONFIG: BelayConfig = {
  protectedGlobs: [...BASE_PROTECTED_GLOBS],
  protectedBranches: [],
  maxDeferredDebtPerBranch: 3,
  minBlockingSeverity: "P1",
  gates: {},
  producers: {},
  maxDisproveRoundsPerFinding: 1,
  allowAutoCloseDisprovedP1: false,
  commitGateTier: "fast",
  finishGateTier: "milestone",
  requireAcceptanceScenarios: false,
  autoArchiveReviewSeats: "all",
  notifyParentOnAsyncSettle: true,
};

/** Always merges base protected globs (.belay/**, .git/**) with configured globs. */
export function resolveEffectiveProtectedGlobs(
  config: Pick<BelayConfig, "protectedGlobs">,
): readonly string[] {
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const glob of [...BASE_PROTECTED_GLOBS, ...config.protectedGlobs]) {
    const trimmed = glob.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    merged.push(trimmed);
  }
  return merged;
}
