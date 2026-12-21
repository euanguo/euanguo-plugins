import { z } from "zod";
import { ReversibilitySchema } from "./decision.ts";
import { FindingSeveritySchema } from "./evidence.ts";
import {
  CommitIdSchema,
  FindingKeySchema,
  GateLedgerIdSchema,
  GitCommitShaSchema,
  GitRefSchema,
  ReviewRoundIdSchema,
  SessionIdSchema,
  Sha256HexSchema,
  WorktreeIdSchema,
} from "./ids.ts";

// ---------------------------------------------------------------------------
// Gate Execution & Detached Job Schemas
// ---------------------------------------------------------------------------

export const GATE_TIERS = ["fast", "milestone", "holdout"] as const;
export const GateTierSchema = z.enum(GATE_TIERS);
export type GateTier = z.infer<typeof GateTierSchema>;

export const GATE_STATUSES = ["running", "passed", "failed", "cancelled", "timed_out"] as const;
export const GateStatusSchema = z.enum(GATE_STATUSES);
export type GateStatus = z.infer<typeof GateStatusSchema>;

export const GateCommandResultSchema = z.strictObject({
  command: z.string().min(1).max(2000),
  exitCode: z.number().int().nullable(),
  durationMs: z.number().int().nonnegative(),
  timedOut: z.boolean(),
  failureExcerpt: z.string().max(1000).nullable().optional(),
});
export type GateCommandResult = z.infer<typeof GateCommandResultSchema>;

export const GateLedgerRecordSchema = z.strictObject({
  ledgerId: GateLedgerIdSchema,
  sessionId: SessionIdSchema,
  tier: GateTierSchema,
  status: GateStatusSchema,
  jobId: z.string().trim().min(1).max(128).nullable(),
  headSha: GitCommitShaSchema.nullable(),
  treeFingerprintDigest: Sha256HexSchema.nullable(),
  commandResults: z.array(GateCommandResultSchema),
  logPath: z.string().trim().min(1).max(4096).nullable(),
  createdAt: z.number().int().nonnegative(),
  finishedAt: z.number().int().nonnegative().nullable(),
});
export type GateLedgerRecord = z.infer<typeof GateLedgerRecordSchema>;

export const HostJobProgressSchema = z.strictObject({
  jobId: z.string().trim().min(1).max(128),
  ledgerId: GateLedgerIdSchema,
  phase: z.enum(["started", "output", "finished"]),
  at: z.number().int().nonnegative(),
  progressPct: z.number().min(0).max(100).optional(),
  status: GateStatusSchema.optional(),
  exitCode: z.number().int().nullable().optional(),
  timedOut: z.boolean().optional(),
  outputTail: z.string().optional(),
  logPath: z.string().trim().min(1).max(4096).optional(),
  commandResults: z.array(GateCommandResultSchema).optional(),
});
export type HostJobProgress = z.infer<typeof HostJobProgressSchema>;

// ---------------------------------------------------------------------------
// Blind Review Round, Seat (nonceHash only — never plaintext nonce), Findings
// ---------------------------------------------------------------------------

export const CLOSURE_PROOF_MIN_LEN = 12;

export const REVIEW_ROUND_STATUSES = ["running", "passed", "failed", "cancelled"] as const;
export const ReviewRoundStatusSchema = z.enum(REVIEW_ROUND_STATUSES);
export type ReviewRoundStatus = z.infer<typeof ReviewRoundStatusSchema>;

export const REVIEW_SEAT_STATUSES = ["running", "submitted", "failed", "cancelled"] as const;
export const ReviewSeatStatusSchema = z.enum(REVIEW_SEAT_STATUSES);
export type ReviewSeatStatus = z.infer<typeof ReviewSeatStatusSchema>;

export const REVIEW_ISOLATION_MODES = ["snapshot", "inplace"] as const;
export const ReviewIsolationModeSchema = z.enum(REVIEW_ISOLATION_MODES);
export type ReviewIsolationMode = z.infer<typeof ReviewIsolationModeSchema>;

export const REVIEW_ROUND_MODES = ["review", "disprove"] as const;
export const ReviewRoundModeSchema = z.enum(REVIEW_ROUND_MODES);
export type ReviewRoundMode = z.infer<typeof ReviewRoundModeSchema>;

/** Caller-selectable diff window for a review round (explicit `diffBaseRef` wins over both). */
export const REVIEW_DIFF_SCOPES = ["wave", "session"] as const;
export const ReviewDiffScopeInputSchema = z.enum(REVIEW_DIFF_SCOPES);
export type ReviewDiffScopeInput = z.infer<typeof ReviewDiffScopeInputSchema>;

/** Persisted `belay_review_rounds.diff_scope` (resolved server-side, never forged by callers). */
const STORED_REVIEW_DIFF_SCOPES = ["wave", "session", "explicit"] as const;
export const StoredReviewDiffScopeSchema = z.enum(STORED_REVIEW_DIFF_SCOPES);
export type StoredReviewDiffScope = z.infer<typeof StoredReviewDiffScopeSchema>;

export const REVIEW_FINDING_STATUSES = [
  "open",
  "fixed",
  "disputed",
  "disproved_candidate",
  "closed",
] as const;
export const ReviewFindingStatusSchema = z.enum(REVIEW_FINDING_STATUSES);
export type ReviewFindingStatus = z.infer<typeof ReviewFindingStatusSchema>;

export const FINDING_RESOLUTION_KINDS = ["fixed_closure", "disproved", "ui_waiver"] as const;
export const FindingResolutionKindSchema = z.enum(FINDING_RESOLUTION_KINDS);
export type FindingResolutionKind = z.infer<typeof FindingResolutionKindSchema>;

export const DISPROOF_EVIDENCE_KINDS = [
  "unreachable_path",
  "guard_exists",
  "contract_mismatch",
  "repro_failed",
  "other",
] as const;
export const DisproofEvidenceKindSchema = z.enum(DISPROOF_EVIDENCE_KINDS);
export type DisproofEvidenceKind = z.infer<typeof DisproofEvidenceKindSchema>;

const RelativeEvidenceFileSchema = z
  .string()
  .trim()
  .min(1)
  .max(4096)
  .refine((value) => {
    if (value.startsWith("/") || value.includes("\\") || value.includes("\0")) return false;
    if (/^[A-Za-z]:/u.test(value)) return false;
    return !value.split("/").some((segment) => segment === "..");
  }, "file must be a relative POSIX path without traversal");

export const DisproofEvidenceSchema = z.strictObject({
  kind: DisproofEvidenceKindSchema,
  file: RelativeEvidenceFileSchema,
  quote: z
    .string()
    .max(2000)
    .refine((value) => value.replace(/\s+/gu, "").length >= 20, "quote must be >= 20 non-ws chars"),
  rationale: z
    .string()
    .max(4000)
    .refine(
      (value) => value.replace(/\s+/gu, "").length >= 40,
      "rationale must be >= 40 non-ws chars",
    ),
  commandExcerpt: z.string().max(1000).optional(),
});
export type DisproofEvidence = z.infer<typeof DisproofEvidenceSchema>;

export const DISPROOF_VERDICTS = ["disproved", "confirmed", "inconclusive"] as const;
export const DisproofVerdictSchema = z.enum(DISPROOF_VERDICTS);
export type DisproofVerdict = z.infer<typeof DisproofVerdictSchema>;

export const ReviewDisproofSubmissionSchema = z
  .strictObject({
    findingKey: FindingKeySchema,
    verdict: DisproofVerdictSchema,
    evidence: DisproofEvidenceSchema.optional(),
    note: z.string().trim().max(2000).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.verdict === "disproved" && value.evidence === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["evidence"],
        message: "evidence is required when verdict is disproved",
      });
    }
  });
export type ReviewDisproofSubmission = z.infer<typeof ReviewDisproofSubmissionSchema>;

export const LensTagSchema = z
  .string()
  .trim()
  .regex(/^[a-z0-9][a-z0-9._-]{0,47}$/u, "invalid lens tag");
export type LensTag = z.infer<typeof LensTagSchema>;
export const DEFAULT_LENS_TAG: LensTag = "general";

export const SeatKeySchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u, "invalid seat key");

export const GuidanceTrustSchema = z.enum(["trusted", "untrusted_agent"]);
export type GuidanceTrust = z.infer<typeof GuidanceTrustSchema>;

export const LensVerdictStatusSchema = z.enum(["running", "passed", "failed", "cancelled"]);
export type LensVerdictStatus = z.infer<typeof LensVerdictStatusSchema>;

export const LensVerdictSchema = z.strictObject({
  lens: LensTagSchema,
  status: LensVerdictStatusSchema,
  seatKeys: z.array(SeatKeySchema).min(1),
});
export type LensVerdict = z.infer<typeof LensVerdictSchema>;

export const ReviewSubmittedFindingSchema = z.strictObject({
  findingKey: FindingKeySchema.optional(),
  defectClass: z.string().trim().min(1).max(80),
  severity: FindingSeveritySchema,
  title: z.string().trim().min(1).max(240),
  detail: z.string().trim().min(1).max(4000),
  file: z.string().trim().min(1).max(4096).optional(),
  line: z.number().int().positive().optional(),
  symbol: z.string().trim().min(1).max(240).optional(),
  evidence: z.string().trim().min(1).max(2000).optional(),
});
export type ReviewSubmittedFinding = z.infer<typeof ReviewSubmittedFindingSchema>;

export const ReviewClosureSchema = z.strictObject({
  findingKey: FindingKeySchema,
  proof: z.string().trim().min(1).max(2000),
});
export type ReviewClosure = z.infer<typeof ReviewClosureSchema>;

export const ReviewSubmissionSchema = z.strictObject({
  roundId: ReviewRoundIdSchema,
  seatKey: SeatKeySchema,
  verdict: z.enum(["pass", "fail"]),
  summary: z.string().trim().min(1).max(4000),
  findings: z.array(ReviewSubmittedFindingSchema),
  closures: z.array(ReviewClosureSchema).default([]),
  disproofs: z.array(ReviewDisproofSubmissionSchema).max(20).default([]),
});
export type ReviewSubmission = z.infer<typeof ReviewSubmissionSchema>;

export const ReviewFindingRecordSchema = z.strictObject({
  findingKey: FindingKeySchema,
  sessionId: SessionIdSchema,
  roundId: ReviewRoundIdSchema,
  defectClass: z.string().trim().min(1).max(80),
  severity: FindingSeveritySchema,
  status: ReviewFindingStatusSchema,
  title: z.string().trim().min(1).max(240),
  detail: z.string().trim().min(1).max(4000),
  file: z.string().trim().min(1).max(4096).nullable(),
  line: z.number().int().positive().nullable(),
  symbol: z.string().trim().min(1).max(240).nullable(),
  evidence: z.array(z.string().min(1).max(2000)),
  raisedBy: z.array(SeatKeySchema).min(1),
  raisedByLenses: z.array(LensTagSchema).optional(),
  corroboratedCount: z.number().int().nonnegative().optional(),
  corroboratedLensCount: z.number().int().nonnegative().optional(),
  disputeCount: z.number().int().nonnegative(),
  disputeReason: z.string().trim().min(8).max(2000).nullable(),
  closureProof: z.string().trim().min(1).max(2000).nullable(),
  closedBy: z.string().trim().min(1).max(120).nullable(),
  resolutionKind: FindingResolutionKindSchema.nullable().optional(),
  disproofEvidence: z.array(DisproofEvidenceSchema).optional(),
  disprovedBy: z.array(SeatKeySchema).optional(),
  disproveAttempts: z.number().int().nonnegative().optional(),
  updatedAt: z.number().int().nonnegative(),
});
export type ReviewFindingRecord = z.infer<typeof ReviewFindingRecordSchema>;

export const ReviewRoundRecordSchema = z.strictObject({
  roundId: ReviewRoundIdSchema,
  sessionId: SessionIdSchema,
  status: ReviewRoundStatusSchema,
  isolationMode: ReviewIsolationModeSchema,
  snapshotPath: z.string().trim().min(1).max(4096).nullable(),
  snapshotTreeSha: GitCommitShaSchema.nullable(),
  headSha: GitCommitShaSchema.nullable(),
  requiredSeats: z.array(SeatKeySchema).min(1),
  intent: z.string().trim().max(500).nullable().optional(),
  mode: ReviewRoundModeSchema.optional(),
  targetFindingKeys: z.array(FindingKeySchema).optional(),
  summary: z.string().trim().max(4000).nullable(),
  createdAt: z.number().int().nonnegative(),
  finishedAt: z.number().int().nonnegative().nullable(),
});
export type ReviewRoundRecord = z.infer<typeof ReviewRoundRecordSchema>;

/**
 * Seat metadata persisted in the durable ledger.
 * Security invariant: stores SHA-256 `nonceHash` only — NEVER a plaintext `nonce`.
 */
export const ReviewSeatRecordSchema = z.strictObject({
  roundId: ReviewRoundIdSchema,
  seatKey: SeatKeySchema,
  providerId: z.string().trim().min(1).max(120),
  model: z.string().trim().min(1).max(200),
  vendorFamily: z.string().trim().min(1).max(64).nullable().optional(),
  lens: LensTagSchema.optional(),
  guidanceTrust: GuidanceTrustSchema.optional(),
  instructionsDigest: Sha256HexSchema.nullable().optional(),
  skillNames: z.array(z.string().trim().min(1).max(120)).optional(),
  status: ReviewSeatStatusSchema,
  nonceHash: Sha256HexSchema.nullable(),
  verdict: z.enum(["pass", "fail"]).nullable(),
  summary: z.string().trim().max(4000).nullable(),
  disproofs: z.array(ReviewDisproofSubmissionSchema).optional(),
  submittedAt: z.number().int().nonnegative().nullable(),
});
export type ReviewSeatRecord = z.infer<typeof ReviewSeatRecordSchema>;

// ---------------------------------------------------------------------------
// Worktree, Commit, Checkpoint & Diff Summary Schemas
// ---------------------------------------------------------------------------

export const WORKTREE_STATUSES = ["active", "merged", "cleaned"] as const;
export const WorktreeStatusSchema = z.enum(WORKTREE_STATUSES);
export type WorktreeStatus = z.infer<typeof WorktreeStatusSchema>;

export const WorktreeRecordSchema = z.strictObject({
  worktreeId: WorktreeIdSchema,
  sessionId: SessionIdSchema,
  repoPath: z.string().trim().min(1).max(4096),
  worktreePath: z.string().trim().min(1).max(4096),
  branch: GitRefSchema,
  baseSha: GitCommitShaSchema,
  headSha: GitCommitShaSchema.nullable(),
  status: WorktreeStatusSchema,
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
});
export type WorktreeRecord = z.infer<typeof WorktreeRecordSchema>;

export const CommitRecordSchema = z.strictObject({
  commitId: CommitIdSchema,
  sessionId: SessionIdSchema,
  repoPath: z.string().trim().min(1).max(4096),
  sha: GitCommitShaSchema,
  parentSha: GitCommitShaSchema.nullable(),
  message: z.string().trim().min(1).max(4000),
  paths: z.array(z.string().trim().min(1).max(4096)),
  gateLedgerId: GateLedgerIdSchema.nullable(),
  reversibility: ReversibilitySchema.optional(),
  createdAt: z.number().int().nonnegative(),
});
export type CommitRecord = z.infer<typeof CommitRecordSchema>;

export const VerifyTreeInvariantInputSchema = z.strictObject({
  repoPath: z.string().trim().min(1).max(4096),
  expectedTreeSha: GitCommitShaSchema,
  expectedTreeContentDigest: Sha256HexSchema.optional(),
});
export type VerifyTreeInvariantInput = z.infer<typeof VerifyTreeInvariantInputSchema>;

export const VerifyTreeInvariantResultSchema = z.strictObject({
  ok: z.boolean(),
  expectedTreeSha: GitCommitShaSchema,
  actualTreeSha: GitCommitShaSchema.nullable(),
  dirty: z.boolean(),
  untrackedCount: z.number().int().nonnegative(),
  actualTreeContentDigest: Sha256HexSchema,
  reasons: z.array(z.string().trim().min(1).max(1000)),
});
export type VerifyTreeInvariantResult = z.infer<typeof VerifyTreeInvariantResultSchema>;

export const CheckpointRecordSchema = z.strictObject({
  checkpointId: z.string().trim().min(1).max(128),
  refName: GitRefSchema,
  sha: GitCommitShaSchema,
  label: z.string().trim().min(1).max(200),
  createdAt: z.number().int().nonnegative(),
});
export type CheckpointRecord = z.infer<typeof CheckpointRecordSchema>;

export const DIFF_FILE_STATUSES = [
  "added",
  "modified",
  "deleted",
  "renamed",
  "copied",
  "untracked",
] as const;
export const DiffFileStatusSchema = z.enum(DIFF_FILE_STATUSES);
export type DiffFileStatus = z.infer<typeof DiffFileStatusSchema>;

export const DiffFileSummarySchema = z.strictObject({
  path: z.string().trim().min(1).max(4096),
  status: DiffFileStatusSchema,
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  renamedFrom: z.string().trim().min(1).max(4096).optional(),
});
export type DiffFileSummary = z.infer<typeof DiffFileSummarySchema>;

export const DIFF_MODES = ["stat", "indexed", "inline"] as const;
export const DiffModeSchema = z.enum(DIFF_MODES);
export type DiffMode = z.infer<typeof DiffModeSchema>;

export const GIT_OPERATION_KINDS = [
  "merge",
  "rebase",
  "cherry_pick",
  "revert",
  "bisect",
  "am",
] as const;
export const GitOperationKindSchema = z.enum(GIT_OPERATION_KINDS);
export type GitOperationKind = z.infer<typeof GitOperationKindSchema>;
