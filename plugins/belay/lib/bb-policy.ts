import { z } from "zod";
import { BASE_PROTECTED_GLOBS } from "../belay-core/domain/index.ts";

export const BlockingSeveritySchema = z.enum(["P0", "P1", "P2"]);
export type BlockingSeverity = z.infer<typeof BlockingSeveritySchema>;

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
  gates: BelayGatesPolicySchema.default({ fast: [], milestone: [], holdout: [] }),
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
  gates: BelayGatesPolicySchema.partial().optional(),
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
  gates: { fast: [], milestone: [], holdout: [] },
};

const BLOCKING_RANK: Readonly<Record<BlockingSeverity, number>> = {
  P0: 0,
  P1: 1,
  P2: 2,
};

function mergeUniqueStrings(lists: readonly (readonly string[] | undefined)[]): string[] {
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
      gates: {
        fast: mergeUniqueStrings([g.gates.fast]),
        milestone: mergeUniqueStrings([g.gates.milestone]),
        holdout: mergeUniqueStrings([g.gates.holdout]),
      },
    };
  }
  const p = BelayProjectPolicySchema.parse(project);
  // Higher numeric rank means a stricter blocking threshold (P2 blocks P0+P1+P2,
  // whereas P0 blocks only P0), so monotonic tightening takes the maximum rank.
  const minBlockingSeverity =
    p.minBlockingSeverity && BLOCKING_RANK[p.minBlockingSeverity] > BLOCKING_RANK[g.minBlockingSeverity]
      ? p.minBlockingSeverity
      : g.minBlockingSeverity;
  const maxDeferredDebtPerBranch =
    p.maxDeferredDebtPerBranch !== undefined
      ? Math.min(g.maxDeferredDebtPerBranch, p.maxDeferredDebtPerBranch)
      : g.maxDeferredDebtPerBranch;
  const softTimeoutMin =
    p.softTimeoutMin !== undefined ? Math.min(g.softTimeoutMin, p.softTimeoutMin) : g.softTimeoutMin;
  const hardTimeoutMin =
    p.hardTimeoutMin !== undefined ? Math.min(g.hardTimeoutMin, p.hardTimeoutMin) : g.hardTimeoutMin;

  return {
    protectedGlobs: mergeUniqueStrings([BASE_PROTECTED_GLOBS, g.protectedGlobs, p.protectedGlobs]),
    protectedBranches: mergeUniqueStrings([g.protectedBranches, p.protectedBranches]),
    requireSignoff: g.requireSignoff || p.requireSignoff === true,
    minBlockingSeverity,
    maxDeferredDebtPerBranch,
    softTimeoutMin: Math.min(softTimeoutMin, hardTimeoutMin),
    hardTimeoutMin,
    gates: {
      fast: mergeUniqueStrings([g.gates.fast, p.gates?.fast]),
      milestone: mergeUniqueStrings([g.gates.milestone, p.gates?.milestone]),
      holdout: mergeUniqueStrings([g.gates.holdout, p.gates?.holdout]),
    },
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
  seatKey: z.string().trim().min(1).max(64),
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
    vendorFamily: "primary",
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
    vendorFamily: "secondary",
    enabled: true,
  },
];

export const BelayRecipeStepSchema = z.strictObject({
  id: z.string().trim().min(1).max(64),
  title: z.string().trim().min(1).max(120),
  tool: z.enum(["belay_session", "belay_verify", "belay_review", "belay_workspace"]),
  action: z.string().trim().min(1).max(64),
  guidance: z.string().trim().min(1).max(600),
});
export type BelayRecipeStep = z.infer<typeof BelayRecipeStepSchema>;

export const BelayRecipeSchema = z.strictObject({
  id: z.string().trim().regex(/^[a-z0-9][a-z0-9-]{1,63}$/u),
  title: z.string().trim().min(1).max(120),
  summary: z.string().trim().min(1).max(320),
  prompt: z.string().trim().min(1).max(2000),
  steps: z.array(BelayRecipeStepSchema).min(1).max(10),
});
export type BelayRecipe = z.infer<typeof BelayRecipeSchema>;

export const BUILTIN_BELAY_RECIPES: readonly BelayRecipe[] = [
  {
    id: "verified-delivery",
    title: "Verified Delivery",
    summary: "Session contract -> acceptance checks -> fast/milestone gates -> blind review -> guarded commit.",
    prompt: "Run a Belay verified delivery: initialize a session with acceptance scenarios, run gates, run blind review, resolve P0/P1 findings, and commit locally without pushing.",
    steps: [
      { id: "init", title: "Initialize session", tool: "belay_session", action: "init", guidance: "Create a session on the active branch and capture the base commit." },
      { id: "contract", title: "Register acceptance scenarios", tool: "belay_verify", action: "scenario_add", guidance: "Add flat PASS/FAIL/BLOCKED acceptance scenarios bound to registered producers." },
      { id: "gates", title: "Run gates", tool: "belay_verify", action: "gate_run", guidance: "Execute fast and milestone gates on the clean trusted config." },
      { id: "review", title: "Launch blind review", tool: "belay_review", action: "start", guidance: "Spawn read-only snapshot review seats; fix or dispute any P0/P1 findings." },
      { id: "commit", title: "Guarded commit & finish", tool: "belay_workspace", action: "commit", guidance: "Commit locally (no push) only after audit is verified, then finish the session." },
    ],
  },
  {
    id: "tdd-bugfix",
    title: "TDD Bugfix",
    summary: "Checkpoint -> reproduce with failing scenario -> minimal fix -> gate + targeted review.",
    prompt: "Execute a Belay TDD bugfix: checkpoint HEAD, register a failing acceptance scenario reproducing the bug, implement the smallest fix, verify PASS + fast gate, and commit locally.",
    steps: [
      { id: "checkpoint", title: "Save checkpoint", tool: "belay_workspace", action: "checkpoint", guidance: "Record a non-mutating rollback checkpoint before editing." },
      { id: "repro", title: "Register reproduction scenario", tool: "belay_verify", action: "scenario_add", guidance: "Encode the bug reproduction as a strict acceptance scenario." },
      { id: "accept", title: "Verify fix PASS", tool: "belay_verify", action: "accept_run", guidance: "Run the registered producer and require PASS with zero drift." },
      { id: "gate", title: "Run fast gate", tool: "belay_verify", action: "gate_run", guidance: "Run the fast gate tier before committing." },
      { id: "commit", title: "Guarded local commit", tool: "belay_workspace", action: "commit", guidance: "Commit locally after Anti-Goodhart checks pass." },
    ],
  },
  {
    id: "blind-review",
    title: "Blind Review",
    summary: "Isolated snapshot blind review with hashed one-time seat tokens and 5-class rubric.",
    prompt: "Start a Belay blind review round against a detached read-only snapshot, summarize findings by severity (P0-P3), and never waive P0/P1 findings from the agent.",
    steps: [
      { id: "status", title: "Check session & audit", tool: "belay_session", action: "status", guidance: "Reuse the active session or initialize one for the target branch." },
      { id: "start", title: "Start snapshot review", tool: "belay_review", action: "start", guidance: "Launch independent seats with isolationMode='snapshot'." },
      { id: "findings", title: "Inspect findings", tool: "belay_review", action: "findings", guidance: "Review deduplicated P0-P3 findings and evidence before fixing or disputing." },
    ],
  },
  {
    id: "skill-audit",
    title: "Skill Audit",
    summary: "Discover and audit agentskills.io L1-L3 bundles for safety, push, and prompt-injection rules.",
    prompt: "Run a Belay agentskills.io skill audit on the active workspace and report any error/warn findings with concrete remediation steps.",
    steps: [
      { id: "list", title: "Discover skills", tool: "belay_session", action: "skills", guidance: "List discovered repo/global skill bundles via the host adapter." },
      { id: "audit", title: "Inspect safety audit", tool: "belay_verify", action: "audit", guidance: "Summarize audit status and highlight blocking skill findings." },
    ],
  },
];

export function findBuiltinRecipe(recipeId: string): BelayRecipe | null {
  return BUILTIN_BELAY_RECIPES.find((recipe) => recipe.id === recipeId) ?? null;
}
