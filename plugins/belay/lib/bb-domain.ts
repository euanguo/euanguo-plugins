import { z } from "zod";
import {
  AcceptanceScenarioSchema,
  AntiGoodhartReportSchema,
  AuditStatusSchema,
  CommitRecordSchema,
  DebtRecordSchema,
  DecisionRecordSchema,
  FindingSeveritySchema,
  GateLedgerRecordSchema,
  MinBlockingSeveritySchema,
  ReversibilitySchema,
  ReviewFindingRecordSchema,
  ReviewRoundRecordSchema,
  ReviewSeatRecordSchema,
  SessionIdSchema,
  SessionRecordSchema,
  Sha256HexSchema,
  WorktreeRecordSchema,
} from "../belay-core/domain/index.ts";
import { BelayGlobalPolicySchema, BelayProjectPolicySchema, EffectiveBelayPolicySchema } from "./bb-policy.ts";

export const BelaySignoffSchema = z.strictObject({
  approvedAt: z.number().int().nonnegative(),
  actorId: z.string().trim().min(1).max(160),
  note: z.string().trim().max(2000).nullable(),
  reversibility: ReversibilitySchema.optional(),
});
export type BelaySignoff = z.infer<typeof BelaySignoffSchema>;

export const BelaySessionMetaSchema = z.strictObject({
  sessionId: SessionIdSchema,
  projectId: z.string().trim().min(1).max(160).nullable(),
  hostId: z.string().trim().min(1).max(160).nullable(),
  environmentId: z.string().trim().min(1).max(160).nullable(),
  originThreadId: z.string().trim().min(1).max(160).nullable(),
  playbookId: z.string().trim().min(1).max(120).nullable(),
  signoff: BelaySignoffSchema.nullable(),
  updatedAt: z.number().int().nonnegative(),
});
export type BelaySessionMeta = z.infer<typeof BelaySessionMetaSchema>;

export const BelayFindingWaiverSchema = z.strictObject({
  sessionId: SessionIdSchema,
  findingKey: z.string().trim().min(1).max(128),
  waivedSeverity: FindingSeveritySchema,
  reason: z.string().trim().min(8).max(4000),
  waivedBy: z.string().trim().min(1).max(160),
  waivedAt: z.number().int().nonnegative(),
});
export type BelayFindingWaiver = z.infer<typeof BelayFindingWaiverSchema>;

export const BelayStoredEventViewSchema = z.strictObject({
  eventId: z.string().trim().min(1).max(128),
  sessionId: SessionIdSchema,
  eventType: z.string().trim().min(1).max(120),
  payload: z.record(z.string(), z.unknown()),
  createdAt: z.number().int().nonnegative(),
});
export type BelayStoredEventView = z.infer<typeof BelayStoredEventViewSchema>;

export const BelaySeatViewSchema = ReviewSeatRecordSchema.omit({ nonceHash: true }).extend({
  vendorFamily: z.string().trim().min(1).max(64).nullable(),
  lens: ReviewSeatRecordSchema.shape.lens,
  guidanceTrust: ReviewSeatRecordSchema.shape.guidanceTrust,
  instructionsDigest: ReviewSeatRecordSchema.shape.instructionsDigest,
  skillNames: ReviewSeatRecordSchema.shape.skillNames,
  disproofs: ReviewSeatRecordSchema.shape.disproofs,
  actorId: z.string().trim().min(1).max(160).nullable(),
  hasActiveToken: z.boolean(),
});
export type BelaySeatView = z.infer<typeof BelaySeatViewSchema>;

export const BelayRoundDetailSchema = ReviewRoundRecordSchema.extend({
  intent: ReviewRoundRecordSchema.shape.intent,
  mode: ReviewRoundRecordSchema.shape.mode,
  targetFindingKeys: ReviewRoundRecordSchema.shape.targetFindingKeys,
  allowAutoCloseDisprovedP1: z.boolean().optional(),
  repoPath: z.string().trim().min(1).max(4096),
  treeContentDigest: Sha256HexSchema.nullable(),
  minBlockingSeverity: MinBlockingSeveritySchema,
  /** Resolved server-side diff window (`wave` default, `session`, or explicit base ref). */
  diffScope: z.enum(["wave", "session", "explicit"]).optional(),
  /** Atomic async-settle claim timestamps (Core `notified_at` / `terminal_handled_at`). */
  notifiedAt: z.number().int().nonnegative().nullable().optional(),
  terminalHandledAt: z.number().int().nonnegative().nullable().optional(),
  rubricVersion: z.string().trim().min(1).max(64),
  softTimeoutMin: z.number().int().positive(),
  hardTimeoutMin: z.number().int().positive(),
  seats: z.array(BelaySeatViewSchema).max(16),
});
export type BelayRoundDetail = z.infer<typeof BelayRoundDetailSchema>;

export const BelayCircuitBreakerViewSchema = z.strictObject({
  status: z.enum(["CLOSED", "HALF_OPEN", "TRIPPED"]),
  lastProgressDigest: z.string().nullable(),
  seenProgressDigests: z.array(z.string()),
  /** Interactive-mode failure-state keys `${digest}::${errorSignature}` (cursor-bounded). */
  seenFailedKeys: z.array(z.string()).optional(),
  passedScenarioIds: z.array(z.string()),
  everPassedScenarioIds: z.array(z.string()),
  lastErrorSignature: z.string().nullable(),
  consecutiveNoProgressCount: z.number().int().nonnegative(),
  consecutiveSameErrorCount: z.number().int().nonnegative(),
  tripReason: z.enum(["OSCILLATION_DETECTED", "NO_PROGRESS_LIMIT", "REPEATED_ERROR_LIMIT"]).nullable(),
  tripDetail: z.string().nullable(),
  totalIterations: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
});
export type BelayCircuitBreakerView = z.infer<typeof BelayCircuitBreakerViewSchema>;

export const BelaySessionAuditSchema = z.strictObject({
  auditStatus: AuditStatusSchema,
  scenarioCounts: z.strictObject({
    total: z.number().int().nonnegative(),
    pass: z.number().int().nonnegative(),
    stale: z.number().int().nonnegative().default(0),
    fail: z.number().int().nonnegative(),
    blocked: z.number().int().nonnegative(),
  }),
  staleScenarioIds: z.array(z.string()).max(200).optional(),
  staleGateTiers: z.array(z.string()).max(16).optional(),
  missingRequiredGateTiers: z.array(z.string()).max(16).optional(),
  /** Gate tiers the effective policy requires before commit / finish. */
  commitGateTier: z.enum(["none", "fast", "milestone"]).optional(),
  finishGateTier: z.enum(["none", "fast", "milestone"]).optional(),
  requireAcceptanceScenarios: z.boolean().optional(),
  /** True when the owning host was unreachable and the audit is ledger-only. */
  hostOffline: z.boolean().optional(),
  protectedViolations: z.array(z.string()).max(200).optional(),
  openBlockingFindings: z.number().int().nonnegative(),
  openDebtCount: z.number().int().nonnegative(),
  activeRoundCount: z.number().int().nonnegative(),
  activeWorktreeCount: z.number().int().nonnegative(),
  hasSignoff: z.boolean(),
});
export type BelaySessionAudit = z.infer<typeof BelaySessionAuditSchema>;

export const BelayGateLedgerViewSchema = GateLedgerRecordSchema.extend({
  repoPath: z.string().trim().min(1).max(4096),
  treeContentDigest: Sha256HexSchema.nullable(),
  commandsDigest: z.string().trim().min(1).max(128),
  commands: z.array(z.union([z.string(), z.array(z.string())])),
  /** Async-settle delivery claim (null = unclaimed). */
  notifiedAt: z.number().int().nonnegative().nullable().optional(),
  terminalHandledAt: z.number().int().nonnegative().nullable().optional(),
});

export const BelayCommitViewSchema = CommitRecordSchema.extend({
  branch: z.string().trim().min(1).max(200),
});

export const BelayWorktreeViewSchema = WorktreeRecordSchema.extend({
  label: z.string().trim().min(1).max(120),
});

export const BelaySessionDetailSchema = z.strictObject({
  session: SessionRecordSchema,
  meta: BelaySessionMetaSchema,
  audit: BelaySessionAuditSchema,
  scenarios: z.array(AcceptanceScenarioSchema).max(200),
  debts: z.array(DebtRecordSchema).max(200),
  gateLedgers: z.array(BelayGateLedgerViewSchema).max(100),
  reviewRounds: z.array(BelayRoundDetailSchema).max(64),
  findings: z.array(ReviewFindingRecordSchema).max(500),
  waivers: z.array(BelayFindingWaiverSchema).max(500),
  commits: z.array(BelayCommitViewSchema).max(200),
  worktrees: z.array(BelayWorktreeViewSchema).max(64),
  events: z.array(BelayStoredEventViewSchema).max(200),
  breaker: BelayCircuitBreakerViewSchema,
  decisions: z.array(DecisionRecordSchema).max(500),
  /** Present only when an `audit` request forwarded `baseRef`/`scopeGlobs`/`strictLangs`. */
  antiGoodhart: AntiGoodhartReportSchema.optional(),
});
export type BelaySessionDetail = z.infer<typeof BelaySessionDetailSchema>;

export const BelayPolicyBundleSchema = z.strictObject({
  global: BelayGlobalPolicySchema,
  project: BelayProjectPolicySchema.nullable(),
  effective: EffectiveBelayPolicySchema,
});
export type BelayPolicyBundle = z.infer<typeof BelayPolicyBundleSchema>;

export const BelayCatalogProjectSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  defaultPath: z.string().nullable(),
  defaultHostId: z.string().nullable(),
  environments: z.array(
    z.strictObject({
      id: z.string(),
      name: z.string(),
      path: z.string(),
      hostId: z.string(),
      baseBranch: z.string().nullable(),
      status: z.string().nullable(),
    }),
  ),
});

export const BelayCatalogProviderSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  available: z.boolean(),
  models: z.array(
    z.strictObject({
      model: z.string(),
      displayName: z.string(),
      isDefault: z.boolean(),
      reasoningLevels: z.array(z.string()),
      defaultReasoningLevel: z.string().nullable(),
    }),
  ),
});

export const BelaySessionListItemSchema = SessionRecordSchema.extend({
  originThreadId: z.string().nullable(),
  projectId: z.string().nullable(),
});
export type BelaySessionListItem = z.infer<typeof BelaySessionListItemSchema>;

export const BelayCatalogOutputSchema = z.strictObject({
  projects: z.array(BelayCatalogProjectSchema),
  providers: z.array(BelayCatalogProviderSchema),
  skills: z.array(
    z.strictObject({
      name: z.string(),
      description: z.string().nullable(),
    }),
  ),
  activeEnvironmentId: z.string().nullable().optional(),
});
export type BelayCatalogOutput = z.infer<typeof BelayCatalogOutputSchema>;
