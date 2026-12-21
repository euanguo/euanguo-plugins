import { z } from "zod";
import {
  AntiGoodhartRuleIdSchema,
  BenchmarkRequirementSchema,
  DebtKindSchema,
  DecisionInputSchema,
  DecisionKindSchema,
  DecisionOutcomeSchema,
  FindingKeySchema,
  FindingSeveritySchema,
  GateLedgerIdSchema,
  GateTierSchema,
  GitCommitShaSchema,
  GitRefSchema,
  LensTagSchema,
  MinBlockingSeveritySchema,
  ReviewClosureSchema,
  ReviewDisproofSubmissionSchema,
  ReviewFindingStatusSchema,
  ReviewIsolationModeSchema,
  ReviewRoundIdSchema,
  ReversibilitySchema,
  ReviewRoundModeSchema,
  ReviewSubmittedFindingSchema,
  ScenarioIdSchema,
  SeatKeySchema,
  SessionIdSchema,
  Sha256HexSchema,
  WorktreeIdSchema,
} from "../belay-core/domain/index.ts";

/**
 * Pure Zod schemas for Belay's 4+1 Agent-First tools (`docs/AGENT_TOOL_DESIGN.md`).
 * High-authority UI-only actions (`review.waive`, `debt.waive`,
 * `session.approve_signoff` / `session.signoff`, `loop.reset_breaker`, `policy.update`,
 * `decision.supersede`) and arbitrary shell execution are structurally excluded
 * from every tool schema. `belay_session` carries `resume`, `decision_add`, and
 * `decision_list`; `DecisionInputSchema` strictly omits `actorKind`.
 */
const FormatSchema = z.enum(["concise", "detailed"]).optional();

const TargetFields = {
  projectId: z.string().trim().min(1).max(160).optional(),
  repoPath: z.string().trim().min(1).max(4096).optional(),
};

/** Mirrors mirrored-Core `CommitJustification` (argv-only Anti-Goodhart excuse). */
const CommitJustificationSchema = z.strictObject({
  ruleId: AntiGoodhartRuleIdSchema,
  path: z.string().trim().min(1).max(4096),
  reason: z.string().trim().min(8).max(2000),
});

export const belaySessionToolSchema = z.strictObject({
  action: z.enum([
    "init",
    "status",
    "list",
    "finish",
    "skills",
    "resume",
    "decision_add",
    "decision_list",
  ]),
  sessionId: SessionIdSchema.optional(),
  decision: DecisionInputSchema.optional(),
  decisionKind: DecisionKindSchema.optional(),
  decisionOutcome: DecisionOutcomeSchema.optional(),
  decisionReversibility: ReversibilitySchema.optional(),
  activeOnly: z.boolean().optional(),
  /** Canonical `decision_list` aliases documented by `getBelayToolActionUsage`. */
  kind: DecisionKindSchema.optional(),
  outcome: DecisionOutcomeSchema.optional(),
  reversibility: ReversibilitySchema.optional(),
  onlyActive: z.boolean().optional(),
  /** `skills`: `list` (default) or `audit` of a specific directory. */
  op: z.enum(["list", "audit"]).optional(),
  dirPath: z.string().trim().min(1).max(4096).optional(),
  /** `resume`: caller-selected blocking floor — only ever tightened against policy. */
  minBlockingSeverity: MinBlockingSeveritySchema.optional(),
  title: z.string().trim().min(1).max(240).optional(),
  targetBranch: z.string().trim().min(1).max(200).optional(),
  baseSha: GitCommitShaSchema.optional(),
  playbookId: z.string().trim().min(1).max(120).optional(),
  /** Terminal session status for `action="finish"` (mirrors the canonical `status=` hint). */
  status: z.enum(["completed", "paused", "abandoned"]).optional(),
  summary: z.string().trim().max(4000).optional(),
  includeGlobal: z.boolean().optional(),
  limit: z.number().int().min(1).max(100).optional(),
  format: FormatSchema,
  ...TargetFields,
});

export const belayVerifyToolSchema = z.strictObject({
  action: z.enum([
    "audit",
    "gate_run",
    "gate_status",
    "gate_cancel",
    "scenario_add",
    "scenario_list",
    "accept_run",
    "accept_verify",
  ]),
  sessionId: SessionIdSchema.optional(),
  tier: GateTierSchema.optional(),
  ledgerId: GateLedgerIdSchema.optional(),
  /** `audit`: forwarded to the host Anti-Goodhart evaluator (never widens policy). */
  baseRef: GitRefSchema.optional(),
  scopeGlobs: z.array(z.string().trim().min(1).max(512)).min(1).max(64).optional(),
  strictLangs: z.boolean().optional(),
  waitSec: z.number().int().min(0).max(60).optional(),
  force: z.boolean().optional(),
  scenarioId: ScenarioIdSchema.optional(),
  title: z.string().trim().min(1).max(240).optional(),
  expectedProducer: z.string().trim().min(1).max(120).optional(),
  requiredChecks: z.array(z.string().trim().min(1).max(120)).min(1).max(64).optional(),
  seam: z.string().trim().min(1).max(120).optional(),
  catches: z.array(z.string().trim().min(1).max(200)).max(8).optional(),
  misses: z.array(z.string().trim().min(1).max(200)).max(8).optional(),
  benchmarkRequirement: BenchmarkRequirementSchema.optional(),
  producerId: z.string().trim().min(1).max(120).optional(),
  receiptPath: z.string().trim().min(1).max(4096).optional(),
  artifactPath: z.string().trim().min(1).max(4096).optional(),
  format: FormatSchema,
  ...TargetFields,
});

const SeatSpecSchema = z.strictObject({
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

export const belayReviewToolSchema = z.strictObject({
  action: z.enum(["start", "status", "cancel", "findings", "dispute"]),
  sessionId: SessionIdSchema.optional(),
  roundId: ReviewRoundIdSchema.optional(),
  seats: z.array(SeatSpecSchema).min(1).max(6).optional(),
  profileIds: z.array(z.string().trim().min(1).max(48)).min(1).max(6).optional(),
  isolationMode: ReviewIsolationModeSchema.optional(),
  mode: ReviewRoundModeSchema.optional(),
  targetFindingKeys: z.array(FindingKeySchema).min(1).max(10).optional(),
  softTimeoutMin: z.number().int().min(1).max(240).optional(),
  hardTimeoutMin: z.number().int().min(1).max(240).optional(),
  intent: z.string().trim().max(500).optional(),
  diffBaseRef: GitRefSchema.optional(),
  /** Diff window when `diffBaseRef` is omitted (`wave` default, or the whole `session`). */
  diffScope: z.enum(["wave", "session"]).optional(),
  findingKey: FindingKeySchema.optional(),
  statusFilter: ReviewFindingStatusSchema.optional(),
  severity: FindingSeveritySchema.optional(),
  lensFilter: LensTagSchema.optional(),
  /** Canonical `findings` aliases documented by `getBelayToolActionUsage`. */
  status: ReviewFindingStatusSchema.optional(),
  lens: LensTagSchema.optional(),
  reason: z.string().trim().min(8).max(2000).optional(),
  limit: z.number().int().min(1).max(200).optional(),
  format: FormatSchema,
  ...TargetFields,
});

export const belayWorkspaceToolSchema = z.strictObject({
  action: z.enum([
    "fingerprint",
    "checkpoint",
    "rollback",
    "worktree_create",
    "worktree_list",
    "worktree_merge",
    "worktree_cleanup",
    "commit",
    "verify_tree",
    "debt_add",
    "debt_list",
  ]),
  sessionId: SessionIdSchema.optional(),
  label: z.string().trim().min(1).max(200).optional(),
  targetSha: GitCommitShaSchema.optional(),
  worktreeId: WorktreeIdSchema.optional(),
  baseRef: GitRefSchema.optional(),
  deleteBranch: z.boolean().optional(),
  force: z.boolean().optional(),
  message: z.string().trim().min(1).max(4000).optional(),
  paths: z.array(z.string().trim().min(1).max(512)).max(256).optional(),
  expectedHeadSha: GitCommitShaSchema.optional(),
  expectedTreeSha: GitCommitShaSchema.optional(),
  expectedTreeContentDigest: Sha256HexSchema.optional(),
  justifications: z.array(CommitJustificationSchema).max(64).optional(),
  reversibility: ReversibilitySchema.optional(),
  kind: DebtKindSchema.optional(),
  scopeRef: z.string().trim().min(1).max(256).optional(),
  reason: z.string().trim().min(8).max(2000).optional(),
  onlyOpen: z.boolean().optional(),
  format: FormatSchema,
  ...TargetFields,
});

/** Mounted ONLY on active managed blind-review seat threads. */
export const belaySubmitReviewToolSchema = z.strictObject({
  roundId: ReviewRoundIdSchema,
  seatKey: SeatKeySchema,
  verdict: z.enum(["pass", "fail"]),
  summary: z.string().trim().min(1).max(4000),
  findings: z.array(ReviewSubmittedFindingSchema),
  closures: z.array(ReviewClosureSchema).default([]),
  disproofs: z.array(ReviewDisproofSubmissionSchema).max(20).default([]),
});
