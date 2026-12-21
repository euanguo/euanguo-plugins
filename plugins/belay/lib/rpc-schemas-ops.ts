import { z } from "zod";
import {
  AcceptanceScenarioSchema,
  AcceptanceVerdictSchema,
  DebtIdSchema,
  DebtKindSchema,
  DebtRecordSchema,
  DecisionEvidenceRefSchema,
  DecisionIdSchema,
  DecisionInputSchema,
  DecisionKindSchema,
  DecisionOutcomeSchema,
  DecisionRecordSchema,
  FindingKeySchema,
  GateLedgerIdSchema,
  GateTierSchema,
  GitCommitShaSchema,
  GitRefSchema,
  LensTagSchema,
  ReviewFindingRecordSchema,
  ReviewIsolationModeSchema,
  ReviewRoundIdSchema,
  ReversibilitySchema,
  ReviewRoundModeSchema,
  ScenarioIdSchema,
  SessionIdSchema,
  SeatKeySchema,
  SessionRecordSchema,
  WorktreeIdSchema,
} from "../belay-core/domain/index.ts";
import {
  BelayCircuitBreakerViewSchema,
  BelayFindingWaiverSchema,
  BelayGateLedgerViewSchema,
  BelayPolicyBundleSchema,
  BelayRoundDetailSchema,
  BelaySessionMetaSchema,
  BelayWorktreeViewSchema,
} from "./bb-domain.ts";
import {
  BelayGlobalPolicySchema,
  BelayProjectPolicySchema,
  SeatProfileSchema,
} from "./bb-policy.ts";

export type BelayActionAccess = "standard" | "ui_only_high_authority";

export interface BelayActionSpec<
  I extends z.ZodType = z.ZodType,
  O extends z.ZodType = z.ZodType,
> {
  readonly input: I;
  readonly output: O;
  readonly access: BelayActionAccess;
  readonly retryable: boolean;
  readonly summary: string;
}

export function defineBelayAction<I extends z.ZodType, O extends z.ZodType>(
  spec: BelayActionSpec<I, O>,
): BelayActionSpec<I, O> {
  return spec;
}

export const BelayTargetFields = {
  projectId: z.string().trim().min(1).max(160).optional(),
  hostId: z.string().trim().min(1).max(160).optional(),
  environmentId: z.string().trim().min(1).max(160).optional(),
  repoPath: z.string().trim().min(1).max(4096).optional(),
  threadId: z.string().trim().min(1).max(160).optional(),
};

export const ReviewSeatSpecInputSchema = z.strictObject({
  seatKey: SeatKeySchema,
  providerId: z.string().trim().min(1).max(120),
  model: z.string().trim().min(1).max(200),
  reasoningLevel: z.string().trim().min(1).max(40).optional(),
  lens: LensTagSchema.optional(),
  reviewGuidanceId: z.string().trim().min(1).max(64).optional(),
  instructions: z.string().max(4_000).optional(),
  instructionsFile: z.string().trim().min(1).max(512).optional(),
  skillNames: z.array(z.string().trim().min(1).max(120)).max(5).optional(),
});

/** Standard mutation and UI-only high-authority RPC action specs. */
export const BELAY_MUTATION_ACTIONS = {
  "session.init": defineBelayAction({
    input: z.strictObject({
      title: z.string().trim().min(1).max(240),
      targetBranch: z.string().trim().min(1).max(200).optional(),
      baseSha: GitCommitShaSchema.nullable().optional(),
      playbookId: z.string().trim().min(1).max(120).optional(),
      ...BelayTargetFields,
    }),
    output: z.strictObject({ session: SessionRecordSchema, meta: BelaySessionMetaSchema }),
    access: "standard",
    retryable: false,
    summary: "Initialize a new Belay verification session on the target repository",
  }),
  "session.resume": defineBelayAction({
    input: z.strictObject({
      sessionId: SessionIdSchema.optional(),
      format: z.enum(["concise", "detailed"]).optional(),
      ...BelayTargetFields,
    }),
    output: z.strictObject({
      sessionId: SessionIdSchema,
      format: z.enum(["concise", "detailed"]),
      text: z.string(),
      byteLength: z.number().int().nonnegative(),
      folded: z.boolean(),
      spillPath: z.string().nullable(),
    }),
    access: "standard",
    retryable: true,
    summary: "Render the deterministic bounded resume capsule (Dead-End Guard included)",
  }),
  "decision.add": defineBelayAction({
    input: z.strictObject({
      sessionId: SessionIdSchema.optional(),
      decision: DecisionInputSchema,
      ...BelayTargetFields,
    }),
    output: z.strictObject({
      decision: DecisionRecordSchema,
      warning: z.string().nullable(),
    }),
    access: "standard",
    retryable: false,
    summary: "Append an immutable decision (actorKind derived server-side; zero event dual-write)",
  }),
  "decision.list": defineBelayAction({
    input: z.strictObject({
      sessionId: SessionIdSchema.optional(),
      kind: DecisionKindSchema.optional(),
      outcome: DecisionOutcomeSchema.optional(),
      reversibility: ReversibilitySchema.optional(),
      activeOnly: z.boolean().optional(),
      limit: z.number().int().min(1).max(500).optional(),
      ...BelayTargetFields,
    }),
    output: z.strictObject({ decisions: z.array(DecisionRecordSchema).max(500) }),
    access: "standard",
    retryable: true,
    summary: "List immutable decisions for a session with optional filters",
  }),
  "session.finish": defineBelayAction({
    input: z.strictObject({
      sessionId: SessionIdSchema.optional(),
      status: z.enum(["completed", "paused", "abandoned"]),
      summary: z.string().trim().max(4000).optional(),
      ...BelayTargetFields,
    }),
    output: z.strictObject({
      session: SessionRecordSchema,
      cancelledRoundIds: z.array(z.string()).max(64),
      warnings: z.array(z.string()).max(64),
    }),
    access: "standard",
    retryable: false,
    summary: "Complete (when verified), pause, or abandon a Belay session",
  }),
  "scenario.add": defineBelayAction({
    input: z.strictObject({
      sessionId: SessionIdSchema.optional(),
      scenarioId: ScenarioIdSchema,
      title: z.string().trim().min(1).max(240),
      expectedProducer: z.string().trim().min(1).max(120),
      requiredChecks: z.array(z.string().trim().min(1).max(120)).min(1).max(64),
      ...BelayTargetFields,
    }),
    output: z.strictObject({ scenario: AcceptanceScenarioSchema }),
    access: "standard",
    retryable: false,
    summary: "Register a flat PASS/FAIL/BLOCKED acceptance scenario on a session",
  }),
  "accept.run": defineBelayAction({
    input: z.strictObject({
      sessionId: SessionIdSchema.optional(),
      scenarioId: ScenarioIdSchema,
      producerId: z.string().trim().min(1).max(120).optional(),
      artifactPath: z.string().trim().min(1).max(4096).optional(),
      ...BelayTargetFields,
    }),
    output: z.strictObject({
      scenario: AcceptanceScenarioSchema,
      verdict: AcceptanceVerdictSchema,
      reasons: z.array(z.string()).max(64),
      receiptDigest: z.string().nullable(),
      drifted: z.boolean(),
      timedOut: z.boolean(),
    }),
    access: "standard",
    retryable: false,
    summary: "Execute a registered host acceptance producer and assess its receipt",
  }),
  "accept.verify": defineBelayAction({
    input: z.strictObject({
      sessionId: SessionIdSchema.optional(),
      scenarioId: ScenarioIdSchema,
      receiptPath: z.string().trim().min(1).max(4096),
      artifactPath: z.string().trim().min(1).max(4096).optional(),
      ...BelayTargetFields,
    }),
    output: z.strictObject({
      scenario: AcceptanceScenarioSchema,
      verdict: AcceptanceVerdictSchema,
      reasons: z.array(z.string()).max(64),
      receiptDigest: z.string(),
      signatureValid: z.boolean(),
    }),
    access: "standard",
    retryable: false,
    summary: "Verify a signed Ed25519 external evidence receipt against the out-of-repo keyring",
  }),
  "debt.add": defineBelayAction({
    input: z.strictObject({
      sessionId: SessionIdSchema.optional(),
      kind: DebtKindSchema,
      scopeRef: z.string().trim().min(1).max(256),
      reason: z.string().trim().min(8).max(2000),
      ...BelayTargetFields,
    }),
    output: z.strictObject({ debt: DebtRecordSchema }),
    access: "standard",
    retryable: false,
    summary: "Record deferrable cross-session debt bound to (repoPath, targetBranch)",
  }),
  "debt.resolve": defineBelayAction({
    input: z.strictObject({
      sessionId: SessionIdSchema.optional(),
      debtId: DebtIdSchema,
      evidenceId: z.string().trim().min(1).max(256),
      ...BelayTargetFields,
    }),
    output: z.strictObject({ debt: DebtRecordSchema, resolvedBy: z.string() }),
    access: "standard",
    retryable: false,
    summary: "Resolve branch debt strictly with matching verified PASS evidence",
  }),
  "gate.run": defineBelayAction({
    input: z.strictObject({
      sessionId: SessionIdSchema.optional(),
      tier: GateTierSchema,
      waitSec: z.number().int().min(0).max(60).optional(),
      force: z.boolean().optional(),
      timeoutMs: z.number().int().min(1000).max(21_600_000).optional(),
      ...BelayTargetFields,
    }),
    output: z.strictObject({ ledger: BelayGateLedgerViewSchema, reused: z.boolean() }),
    access: "standard",
    retryable: false,
    summary: "Run a host-verified gate tier against clean trusted .belay/config.json",
  }),
  "gate.cancel": defineBelayAction({
    input: z.strictObject({
      sessionId: SessionIdSchema.optional(),
      ledgerId: GateLedgerIdSchema,
      ...BelayTargetFields,
    }),
    output: z.strictObject({ ledger: BelayGateLedgerViewSchema }),
    access: "standard",
    retryable: false,
    summary: "Cancel a running host gate job",
  }),
  "review.start": defineBelayAction({
    input: z.strictObject({
      sessionId: SessionIdSchema.optional(),
      seats: z.array(ReviewSeatSpecInputSchema).min(1).max(6).optional(),
      profileIds: z.array(z.string().trim().min(1).max(48)).min(1).max(6).optional(),
      isolationMode: ReviewIsolationModeSchema.optional(),
      mode: ReviewRoundModeSchema.optional(),
      targetFindingKeys: z.array(FindingKeySchema).min(1).max(10).optional(),
      softTimeoutMin: z.number().int().min(1).max(240).optional(),
      hardTimeoutMin: z.number().int().min(1).max(240).optional(),
      intent: z.string().trim().max(500).optional(),
      diffBaseRef: GitRefSchema.optional(),
      ...BelayTargetFields,
    }),
    output: z.strictObject({ round: BelayRoundDetailSchema }),
    access: "standard",
    retryable: false,
    summary: "Start a blind review round with hashed one-time seat tokens",
  }),
  "review.cancel": defineBelayAction({
    input: z.strictObject({
      sessionId: SessionIdSchema.optional(),
      roundId: ReviewRoundIdSchema,
      reason: z.string().trim().max(2000).optional(),
      ...BelayTargetFields,
    }),
    output: z.strictObject({
      round: BelayRoundDetailSchema,
      cancelledActors: z.array(z.string()).max(16),
      warnings: z.array(z.string()).max(32),
    }),
    access: "standard",
    retryable: false,
    summary: "Cancel a running blind-review round and clean up its snapshot",
  }),
  "review.dispute": defineBelayAction({
    input: z.strictObject({
      sessionId: SessionIdSchema,
      findingKey: FindingKeySchema,
      reason: z.string().trim().min(8).max(2000),
    }),
    output: z.strictObject({ finding: ReviewFindingRecordSchema }),
    access: "standard",
    retryable: false,
    summary: "Record an evidence-backed dispute on a review finding",
  }),
  "workspace.checkpoint": defineBelayAction({
    input: z.strictObject({
      sessionId: SessionIdSchema.optional(),
      label: z.string().trim().min(1).max(200).optional(),
      ...BelayTargetFields,
    }),
    output: z.strictObject({
      checkpointId: z.string(),
      refName: z.string(),
      sha: GitCommitShaSchema,
      label: z.string(),
      createdAt: z.number().int().nonnegative(),
    }),
    access: "standard",
    retryable: false,
    summary: "Create a non-mutating checkpoint commit under refs/belay/checkpoints",
  }),
  "workspace.rollback": defineBelayAction({
    input: z.strictObject({
      sessionId: SessionIdSchema.optional(),
      targetSha: GitCommitShaSchema.optional(),
      ...BelayTargetFields,
    }),
    output: z.strictObject({ headSha: GitCommitShaSchema }),
    access: "standard",
    retryable: false,
    summary: "Rollback HEAD to a recorded checkpoint or ancestor commit",
  }),
  "workspace.worktree_cleanup": defineBelayAction({
    input: z.strictObject({
      sessionId: SessionIdSchema,
      worktreeId: WorktreeIdSchema,
      deleteBranch: z.boolean().optional(),
      force: z.boolean().optional(),
      ...BelayTargetFields,
    }),
    output: z.strictObject({
      worktree: BelayWorktreeViewSchema,
      cleaned: z.boolean(),
      branchDeleted: z.boolean(),
    }),
    access: "standard",
    retryable: false,
    summary: "Clean up a managed slice worktree and optionally delete its branch",
  }),
  // ---- UI-ONLY High-Authority actions (structurally excluded from ALL agent tools) ----
  "profile.upsert": defineBelayAction({
    input: z.strictObject({ profile: SeatProfileSchema }),
    output: z.strictObject({ profile: SeatProfileSchema }),
    access: "ui_only_high_authority",
    retryable: false,
    summary: "UI-only: create or update a blind-review seat profile",
  }),
  "review.waive": defineBelayAction({
    input: z.strictObject({
      sessionId: SessionIdSchema,
      findingKey: FindingKeySchema,
      reason: z.string().trim().min(8).max(4000),
    }),
    output: z.strictObject({
      finding: ReviewFindingRecordSchema,
      waiver: BelayFindingWaiverSchema,
    }),
    access: "ui_only_high_authority",
    retryable: false,
    summary: "UI-only: waive a P0/P1 review finding (auto-revoked if severity escalates or reopened)",
  }),
  "debt.waive": defineBelayAction({
    input: z.strictObject({
      sessionId: SessionIdSchema,
      debtId: DebtIdSchema,
      reason: z.string().trim().min(8).max(2000),
    }),
    output: z.strictObject({ debt: DebtRecordSchema, resolvedBy: z.string() }),
    access: "ui_only_high_authority",
    retryable: false,
    summary: "UI-only: waive open branch debt via verified AuthorityPort",
  }),
  "session.approve_signoff": defineBelayAction({
    input: z.strictObject({
      sessionId: SessionIdSchema,
      note: z.string().trim().max(2000).optional(),
    }),
    output: z.strictObject({ meta: BelaySessionMetaSchema }),
    access: "ui_only_high_authority",
    retryable: false,
    summary: "UI-only: record verified human delivery sign-off",
  }),
  "loop.reset_breaker": defineBelayAction({
    input: z.strictObject({
      sessionId: SessionIdSchema,
    }),
    output: z.strictObject({ breaker: BelayCircuitBreakerViewSchema }),
    access: "ui_only_high_authority",
    retryable: false,
    summary: "UI-only: reset a TRIPPED circuit breaker via verified AuthorityPort",
  }),
  "policy.update": defineBelayAction({
    input: z.strictObject({
      scope: z.enum(["global", "project"]),
      projectId: z.string().trim().min(1).max(160).optional(),
      global: BelayGlobalPolicySchema.optional(),
      project: BelayProjectPolicySchema.optional(),
    }),
    output: BelayPolicyBundleSchema,
    access: "ui_only_high_authority",
    retryable: false,
    summary: "UI-only: update global or project Belay policy (monotonic merge enforced)",
  }),
  "decision.supersede": defineBelayAction({
    input: z.strictObject({
      sessionId: SessionIdSchema.optional(),
      supersedesId: DecisionIdSchema,
      kind: DecisionKindSchema,
      outcome: DecisionOutcomeSchema,
      reversibility: ReversibilitySchema,
      title: z.string().trim().min(1).max(120),
      rationale: z.string().trim().min(4).max(600),
      evidenceRef: DecisionEvidenceRefSchema.nullable().optional(),
      ...BelayTargetFields,
    }),
    output: z.strictObject({
      decision: DecisionRecordSchema,
      warning: z.string().nullable(),
    }),
    access: "ui_only_high_authority",
    retryable: false,
    summary:
      "UI-only: supersede protected decisions via AuthorityPort with actorKind derived server-side",
  }),
} as const;
