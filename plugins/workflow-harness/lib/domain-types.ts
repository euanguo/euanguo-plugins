import { z } from "zod";
import {
  CapabilityProfileIdSchema, PhaseIdSchema, PlaybookIdSchema, SeatKeySchema, SessionIdSchema,
} from "./ids.ts";
/** Layer 0 v2 domain types shared by kernel, server, host, and UI. */
export const FINDING_SEVERITIES = ["P0", "P1", "P2", "P3"] as const;
export const FindingSeveritySchema = z.enum(FINDING_SEVERITIES);
export type FindingSeverity = z.infer<typeof FindingSeveritySchema>;
export const BLOCKING_SEVERITIES = ["P0", "P1", "P2"] as const;
export const BlockingSeveritySchema = z.enum(BLOCKING_SEVERITIES);
export type BlockingSeverity = z.infer<typeof BlockingSeveritySchema>;
export const FINDING_STATUSES = ["open", "waived", "closed"] as const;
export const FindingStatusSchema = z.enum(FINDING_STATUSES);
export type FindingStatus = z.infer<typeof FindingStatusSchema>;
export const GATE_TIERS = ["fast", "milestone", "holdout"] as const;
export const GateTierSchema = z.enum(GATE_TIERS);
export type GateTier = z.infer<typeof GateTierSchema>;
export const TIER_SCOPES = ["builtin", "global", "project_external", "project_repo"] as const;
export const TierScopeSchema = z.enum(TIER_SCOPES);
export type TierScope = z.infer<typeof TierScopeSchema>;
export const WRITABLE_SCOPES = ["global", "project_external", "project_repo"] as const;
export const WritableScopeSchema = z.enum(WRITABLE_SCOPES);
export type WritableScope = z.infer<typeof WritableScopeSchema>;
/** `shared_checkout` stays accepted only because `host/git/fingerprint.ts` types its parameter with it. */
export const WorkspaceModeSchema = z.enum(["repo_tree_readonly", "scoped_inplace", "worktree", "shared_checkout"]);
export type WorkspaceMode = z.infer<typeof WorkspaceModeSchema>;
export const PackWorkspaceModeSchema = z.enum(["repo_tree_readonly", "scoped_inplace", "worktree"]);
export type PackWorkspaceMode = z.infer<typeof PackWorkspaceModeSchema>;
export const SessionStatusSchema = z.enum(["active", "paused", "awaiting_signoff", "completed", "abandoned"]);
export type SessionStatus = z.infer<typeof SessionStatusSchema>;
export const PhaseKindSchema = z.enum(["think", "build", "verify", "review", "deliver"]);
export type PhaseKind = z.infer<typeof PhaseKindSchema>;
export const PhaseStatusSchema = z.enum(["pending", "active", "completed", "skipped"]);
export type PhaseStatus = z.infer<typeof PhaseStatusSchema>;
export const AuditStatusSchema = z.enum([
  "verified",
  "gate_failed",
  "stale_gate",
  "unverified_commit",
  "open_blocking_findings",
  "protected_violation",
]);
export type AuditStatus = z.infer<typeof AuditStatusSchema>;
export const ReviewCoverageSchema = z.enum(["none", "running", "incomplete", "failed", "passed", "cancelled"]);
export type ReviewCoverage = z.infer<typeof ReviewCoverageSchema>;
export const UiOnlyLockKindSchema = z.enum(["p0_waiver", "policy_relaxation", "delivery_signoff"]);
export type UiOnlyLockKind = z.infer<typeof UiOnlyLockKindSchema>;
export const ReviewRoundStatusSchema = z.enum(["running", "passed", "failed", "incomplete", "cancelled"]);
export type ReviewRoundStatus = z.infer<typeof ReviewRoundStatusSchema>;
export const ReviewSeatStatusSchema = z.enum(["pending", "running", "submitted", "failed", "stale", "timed_out", "cancelled"]);
export type ReviewSeatStatus = z.infer<typeof ReviewSeatStatusSchema>;
export const GateLedgerStatusSchema = z.enum(["running", "passed", "failed", "unconfigured", "cancelled"]);
export type GateLedgerStatus = z.infer<typeof GateLedgerStatusSchema>;
export const WorktreeStateSchema = z.enum(["creating", "active", "kept", "merged", "cleaned"]);
export type WorktreeState = z.infer<typeof WorktreeStateSchema>;
export const Sha256HexSchema = z.string().regex(/^[0-9a-f]{64}$/u, "expected lowercase sha256 hex digest");
export const GitObjectIdSchema = z.string().regex(/^[0-9a-f]{7,64}$/u, "expected git object id");
export const GitRefSchema = z.string().trim().min(1).max(200)
  .regex(/^[A-Za-z0-9._/~^@-]+$/u, "expected safe git ref or commit")
  .refine((ref) => !ref.startsWith("-") && !ref.includes(".."), "unsafe git ref");
export const RepoScopePatternSchema = z.string().trim().min(1).max(512);
export const EpochMsSchema = z.number().int().nonnegative();
export const TreeFingerprintSchema = z.strictObject({
  algorithm: z.literal("sha256"),
  statusDigest: Sha256HexSchema,
  ignoredDigest: Sha256HexSchema,
  untrackedDigest: Sha256HexSchema,
  gitMetaDigest: Sha256HexSchema,
  externalSpecDigest: Sha256HexSchema.optional(),
  entryCount: z.number().int().nonnegative(),
  capturedAt: EpochMsSchema,
});
export type TreeFingerprint = z.infer<typeof TreeFingerprintSchema>;
export type FingerprintDriftField = "status" | "untracked" | "gitMeta" | "externalSpec" | "ignored" | "entryCount";
/** Compare two tree captures; `.gitignore`d entries are ignored unless `includeIgnored` is set. */
export function diffTreeFingerprints(
  before: TreeFingerprint,
  after: TreeFingerprint,
  options: { readonly includeIgnored?: boolean } = {},
): readonly FingerprintDriftField[] {
  const drift: FingerprintDriftField[] = [];
  if (before.statusDigest !== after.statusDigest) drift.push("status");
  if (before.untrackedDigest !== after.untrackedDigest) drift.push("untracked");
  if (before.gitMetaDigest !== after.gitMetaDigest) drift.push("gitMeta");
  if (before.externalSpecDigest !== after.externalSpecDigest) drift.push("externalSpec");
  if (options.includeIgnored === true) {
    if (before.ignoredDigest !== after.ignoredDigest) drift.push("ignored");
    if (before.entryCount !== after.entryCount) drift.push("entryCount");
  }
  return drift;
}
/** Forgiving key grammar so reviewers can cite real file/symbol identifiers (`server/gate-service.ts:42`). */
export const FINDING_KEY_PATTERN = /^[a-z0-9][a-z0-9._:/-]{0,127}$/iu;
export const FindingKeySchema = z.string().regex(FINDING_KEY_PATTERN, "finding key must match ^[a-z0-9][a-z0-9._:/-]{0,127}$");
export const FindingPayloadSchema = z.strictObject({
  findingKey: FindingKeySchema,
  chainKey: FindingKeySchema.optional(),
  severity: FindingSeveritySchema,
  status: FindingStatusSchema,
  title: z.string().trim().min(1).max(240),
  detail: z.string().trim().min(1).max(8000),
  file: z.string().min(1).max(1024).optional(),
  line: z.number().int().min(1).optional(),
  proof: z.string().max(8000).optional(),
  symbolAnchor: z.string().trim().max(160).nullable().optional(),
});
export type FindingPayload = z.infer<typeof FindingPayloadSchema>;
export const CLOSURE_PROOF_MIN_LEN = 8;
export const ReviewClosureSchema = z.strictObject({
  findingKey: FindingKeySchema,
  proof: z.string().trim().min(CLOSURE_PROOF_MIN_LEN).max(8000),
});
export type ReviewClosure = z.infer<typeof ReviewClosureSchema>;
export const ReviewVerdictOutputSchema = z.strictObject({
  verdict: z.enum(["pass", "fail"]),
  summary: z.string().trim().min(1).max(4000),
  findings: z.array(FindingPayloadSchema).max(256),
  closures: z.array(ReviewClosureSchema).max(256),
});
export type ReviewVerdictOutput = z.infer<typeof ReviewVerdictOutputSchema>;
export const FindingStateSchema = z.strictObject({
  findingKey: z.string().min(1).max(128),
  chainKey: z.string().min(1).max(128),
  severity: FindingSeveritySchema,
  status: FindingStatusSchema,
  title: z.string().min(1).max(240),
  detail: z.string().min(1).max(8000),
  file: z.string().max(1024).nullable(),
  line: z.number().int().min(1).nullable(),
  proof: z.string().max(8000).nullable(),
  symbolAnchor: z.string().trim().max(160).nullable().optional(),
  raisedBy: z.array(z.string().max(160)).max(64),
  disputeCount: z.number().int().min(0).max(3),
  disputeReason: z.string().max(4000).nullable().optional(),
  waiveReason: z.string().max(4000).nullable().optional(),
  closedBy: z.string().max(160).nullable(),
  updatedAt: EpochMsSchema,
});
export type FindingState = z.infer<typeof FindingStateSchema>;
export const ReasoningLevelSchema = z.enum(["none", "low", "medium", "high", "xhigh", "max"]);
export type ReasoningLevel = z.infer<typeof ReasoningLevelSchema>;
export const ModelCandidateSchema = z.strictObject({
  providerId: z.string().trim().min(1).max(120),
  model: z.string().trim().min(1).max(200),
  reasoningLevel: ReasoningLevelSchema.optional(),
});
export type ModelCandidate = z.infer<typeof ModelCandidateSchema>;
export const CapabilityProfileSchema = z.strictObject({
  id: CapabilityProfileIdSchema,
  label: z.string().trim().min(1).max(120),
  description: z.string().trim().max(2000).optional(),
  modelCascade: z.array(ModelCandidateSchema).min(1).max(12),
  skills: z.array(z.string().trim().min(1).max(200)).max(32),
  quotaPoolKey: z.string().trim().min(1).max(120).optional(),
  maxConcurrency: z.number().int().min(1).max(32).optional(),
});
export type CapabilityProfile = z.infer<typeof CapabilityProfileSchema>;
export const RELAXATION_WARNING_FIELDS = [
  "maxReviewSeats",
  "maxOpenWorktrees",
  "maxActiveDurationMin",
  "gateReuseMaxAgeMin",
  "blockTestDeletion",
  "protectedGlobs",
  "uiOnlyLocks",
  "gates",
] as const;
export const RelaxationWarningSchema = z.strictObject({
  field: z.enum(RELAXATION_WARNING_FIELDS),
  applied: z.boolean(),
  requested: z.string().max(2000),
  effective: z.string().max(2000),
  message: z.string().min(1).max(2000),
});
export type RelaxationWarning = z.infer<typeof RelaxationWarningSchema>;
export const GateCommandResultSchema = z.strictObject({
  command: z.string().min(1).max(1000),
  exitCode: z.number().int().nullable(),
  durationMs: z.number().int().nonnegative(),
  timedOut: z.boolean(),
  failureExcerpt: z.string().max(1000).nullable().optional(),
});
export type GateCommandResult = z.infer<typeof GateCommandResultSchema>;
export const GateLedgerRecordSchema = z.strictObject({
  id: z.string().min(1).max(96),
  sessionId: SessionIdSchema,
  tier: GateTierSchema,
  status: GateLedgerStatusSchema,
  commands: z.array(z.string().min(1).max(1000)).max(32),
  commandSetHash: Sha256HexSchema.nullable(),
  treeFingerprint: TreeFingerprintSchema.nullable(),
  headSha: GitObjectIdSchema.nullable(),
  exitCode: z.number().int().nullable(),
  timedOut: z.boolean(),
  durationMs: z.number().int().nonnegative(),
  outputTail: z.string().max(200_000),
  spillPath: z.string().max(4096).nullable(),
  jobId: z.string().max(120).nullable(),
  commandResults: z.array(GateCommandResultSchema).max(32).optional(),
  reusedFromLedgerId: z.string().max(96).nullable().optional(),
  callerThreadId: z.string().max(160).nullable().optional(),
  createdAt: EpochMsSchema,
  finishedAt: EpochMsSchema.nullable(),
});
export type GateLedgerRecord = z.infer<typeof GateLedgerRecordSchema>;
export const ReviewSeatRecordSchema = z.strictObject({
  id: z.string().min(1).max(96),
  roundId: z.string().min(1).max(96),
  sessionId: SessionIdSchema,
  seatKey: SeatKeySchema,
  angle: z.string().max(1000),
  fence: z.number().int().min(1),
  status: ReviewSeatStatusSchema,
  threadId: z.string().max(160).nullable(),
  providerId: z.string().max(120).nullable(),
  model: z.string().max(200).nullable(),
  vendorFamily: z.string().max(80).nullable(),
  degraded: z.boolean(),
  verdict: ReviewVerdictOutputSchema.nullable(),
  error: z.string().max(4000).nullable(),
  startedAt: EpochMsSchema,
  finishedAt: EpochMsSchema.nullable(),
  softDeadlineAt: EpochMsSchema.nullable().optional(),
  hardDeadlineAt: EpochMsSchema.nullable().optional(),
  nudgedAt: EpochMsSchema.nullable().optional(),
  cascadeReason: z.string().max(1000).nullable().optional(),
});
export type ReviewSeatRecord = z.infer<typeof ReviewSeatRecordSchema>;
export const ReviewRoundRecordSchema = z.strictObject({
  id: z.string().min(1).max(96),
  sessionId: SessionIdSchema,
  status: ReviewRoundStatusSchema,
  diffBaseRef: z.string().max(200),
  repoPath: z.string().max(4096).nullable(),
  profileId: z.string().max(64).nullable(),
  heterogeneity: z.enum(["prefer", "require", "none"]).nullable(),
  skillNames: z.array(z.string().max(200)).max(32).nullable(),
  minBlockingSeverity: BlockingSeveritySchema,
  beforeFingerprint: TreeFingerprintSchema.nullable(),
  readonlyDigest: Sha256HexSchema.nullable(),
  summary: z.string().max(4000).nullable(),
  spillPath: z.string().max(4096).nullable(),
  notified: z.boolean(),
  createdAt: EpochMsSchema,
  finishedAt: EpochMsSchema.nullable(),
  instructions: z.string().max(4000).nullable().optional(),
  isolationMode: z.enum(["snapshot", "inplace"]).nullable().optional(),
  snapshotPath: z.string().max(4096).nullable().optional(),
  snapshotTreeSha: GitObjectIdSchema.nullable().optional(),
  prevRoundId: z.string().max(96).nullable().optional(),
  prevRoundTreeSha: GitObjectIdSchema.nullable().optional(),
  diffSpillPath: z.string().max(4096).nullable().optional(),
  softTimeoutMin: z.number().int().nullable().optional(),
  hardTimeoutMin: z.number().int().nullable().optional(),
  roundHardCapAt: EpochMsSchema.nullable().optional(),
  seats: z.array(ReviewSeatRecordSchema).max(64),
});
export type ReviewRoundRecord = z.infer<typeof ReviewRoundRecordSchema>;
export const SessionCommitRecordSchema = z.strictObject({
  id: z.string().min(1).max(96),
  sessionId: SessionIdSchema,
  sha: GitObjectIdSchema,
  message: z.string().max(4000),
  paths: z.array(z.string().max(512)).max(256),
  gateLedgerId: z.string().max(96).nullable(),
  createdAt: EpochMsSchema,
});
export type SessionCommitRecord = z.infer<typeof SessionCommitRecordSchema>;
export const SessionWorktreeRecordSchema = z.strictObject({
  id: z.string().min(1).max(96),
  sessionId: SessionIdSchema,
  label: z.string().max(120),
  path: z.string().max(4096),
  branch: z.string().max(180),
  state: WorktreeStateSchema,
  headSha: GitObjectIdSchema.nullable(),
  environmentId: z.string().max(160).nullable().optional(),
  backing: z.enum(["bb_environment", "legacy_host"]).optional(),
  createdAt: EpochMsSchema,
  updatedAt: EpochMsSchema,
});
export type SessionWorktreeRecord = z.infer<typeof SessionWorktreeRecordSchema>;
export const SessionEventRecordSchema = z.strictObject({
  seq: z.number().int().nonnegative(),
  sessionId: SessionIdSchema,
  eventType: z.string().min(1).max(80),
  actor: z.string().min(1).max(160),
  payload: z.record(z.string(), z.unknown()),
  createdAt: EpochMsSchema,
});
export type SessionEventRecord = z.infer<typeof SessionEventRecordSchema>;
export const SessionPhaseViewSchema = z.strictObject({
  phaseId: PhaseIdSchema,
  title: z.string().max(160),
  kind: PhaseKindSchema,
  status: PhaseStatusSchema,
  visitCount: z.number().int().nonnegative(),
  note: z.string().max(4000).nullable(),
  optional: z.boolean(),
  skillPackId: z.string().max(64).nullable(),
  requireGateTier: GateTierSchema.nullable(),
  requireZeroBlockingFindings: z.boolean(),
  requireHumanSignoff: z.boolean(),
  allowMultiCommit: z.boolean(),
  updatedAt: EpochMsSchema,
});
export type SessionPhaseView = z.infer<typeof SessionPhaseViewSchema>;
export const SessionAuditSchema = z.strictObject({
  auditStatus: AuditStatusSchema,
  headSha: GitObjectIdSchema.nullable(),
  baseSha: GitObjectIdSchema.nullable(),
  latestGreenGateSha: GitObjectIdSchema.nullable(),
  verifiedTreeMatches: z.boolean(),
  openP0: z.number().int().nonnegative(),
  openP1: z.number().int().nonnegative(),
  openP2: z.number().int().nonnegative(),
  openP3: z.number().int().nonnegative(),
  openBlocking: z.number().int().nonnegative(),
  missingGateTiers: z.array(GateTierSchema).max(8),
  failedGateTiers: z.array(GateTierSchema).max(8),
  reviewCoverage: ReviewCoverageSchema,
  protectedViolations: z.array(z.string().max(512)).max(64),
  signoffRequired: z.boolean(),
  signoffApproved: z.boolean(),
  reason: z.string().max(1000),
});
export type SessionAudit = z.infer<typeof SessionAuditSchema>;
export const SessionSummarySchema = z.strictObject({
  sessionId: SessionIdSchema,
  projectId: z.string().min(1).max(160),
  projectKey: z.string().min(1).max(160),
  hostId: z.string().min(1).max(160),
  environmentId: z.string().max(160),
  repoPath: z.string().min(1).max(4096),
  baseBranch: z.string().min(1).max(180),
  baseSha: GitObjectIdSchema.nullable(),
  originThreadId: z.string().max(160).nullable(),
  title: z.string().min(1).max(200),
  task: z.string().max(16_000),
  playbookId: PlaybookIdSchema.nullable(),
  playbookScope: TierScopeSchema.nullable(),
  activePhaseId: PhaseIdSchema.nullable(),
  status: SessionStatusSchema,
  signoffApprovedAt: EpochMsSchema.nullable(),
  signoffNote: z.string().max(2000).nullable(),
  decisions: z.array(z.strictObject({
    key: z.string().min(1).max(120),
    value: z.string().max(4000),
    reason: z.string().max(4000).nullable(),
    at: EpochMsSchema,
  })).max(200),
  parentSessionId: SessionIdSchema.nullable().optional(),
  waveLabel: z.string().max(80).nullable().optional(),
  scopeGlobs: z.array(z.string().max(512)).max(32).optional(),
  createdAt: EpochMsSchema,
  updatedAt: EpochMsSchema,
});
export type SessionSummary = z.infer<typeof SessionSummarySchema>;
export const WaveLaneSummarySchema = z.strictObject({
  sessionId: SessionIdSchema,
  title: z.string().max(200),
  originThreadId: z.string().max(160).nullable(),
  repoPath: z.string().min(1).max(4096),
  waveLabel: z.string().max(80).nullable(),
  status: SessionStatusSchema,
  auditStatus: AuditStatusSchema,
  openBlockingCount: z.number().int().nonnegative(),
  runningGates: z.number().int().nonnegative(),
  runningReviews: z.number().int().nonnegative(),
  uncleanedWorktrees: z.number().int().nonnegative(),
  updatedAt: EpochMsSchema,
});
export type WaveLaneSummary = z.infer<typeof WaveLaneSummarySchema>;
