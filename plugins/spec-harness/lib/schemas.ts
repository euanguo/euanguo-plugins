import { z } from "zod";

export const TRACKS = ["lite", "standard", "strict"] as const;
export const trackSchema = z.enum(TRACKS);
export type Track = z.infer<typeof trackSchema>;

export const SPEC_STORAGE_MODES = ["external", "repo"] as const;
export const specStorageModeSchema = z.enum(SPEC_STORAGE_MODES);
export type SpecStorageMode = z.infer<typeof specStorageModeSchema>;

export const PARENT_NOTIFICATION_MODES = ["milestones", "off", "raw_auto"] as const;
export const parentNotificationModeSchema = z.enum(PARENT_NOTIFICATION_MODES);
export type ParentNotificationMode = z.infer<typeof parentNotificationModeSchema>;

export const PARENT_LEAD_AUTONOMY_MODES = ["autonomous", "conservative"] as const;
export const parentLeadAutonomyModeSchema = z.enum(PARENT_LEAD_AUTONOMY_MODES);
export type ParentLeadAutonomyMode = z.infer<typeof parentLeadAutonomyModeSchema>;

export const PARALLEL_ISOLATION_MODES = ["auto", "in_place", "worktree"] as const;
export const parallelIsolationModeSchema = z.enum(PARALLEL_ISOLATION_MODES);
export type ParallelIsolationMode = z.infer<typeof parallelIsolationModeSchema>;

export const WAVE_ISOLATION_MODES = ["serial", "in_place", "worktree"] as const;
export const waveIsolationModeSchema = z.enum(WAVE_ISOLATION_MODES);
export type WaveIsolationMode = z.infer<typeof waveIsolationModeSchema>;

export const SPEC_LOCATIONS = [
  "external_managed",
  "external_custom",
  "in_repo",
] as const;
export const specLocationSchema = z.enum(SPEC_LOCATIONS);
export type SpecLocation = z.infer<typeof specLocationSchema>;

export const RUN_STAGES = [
  "spec_review",
  "preflight",
  "plan",
  "waves",
  "fast_gate",
  "diff_guard",
  "holdout_gate",
  "review",
  "remediation",
  "simplify",
  "milestone_gate",
  "archive_commit",
  "completed",
] as const;
export const runStageSchema = z.enum(RUN_STAGES);
export type RunStage = z.infer<typeof runStageSchema>;

export const TRACK_STAGES: Record<Track, readonly RunStage[]> = {
  lite: [
    "waves",
    "fast_gate",
    "diff_guard",
    "review",
    "remediation",
    "archive_commit",
    "completed",
  ],
  standard: [
    "plan",
    "waves",
    "fast_gate",
    "diff_guard",
    "review",
    "remediation",
    "milestone_gate",
    "archive_commit",
    "completed",
  ],
  strict: [
    "spec_review",
    "preflight",
    "plan",
    "waves",
    "fast_gate",
    "diff_guard",
    "holdout_gate",
    "review",
    "remediation",
    "simplify",
    "milestone_gate",
    "archive_commit",
    "completed",
  ],
};

export const RUN_STATUSES = [
  "running",
  "waiting_agent",
  "waiting_approval",
  "paused",
  "blocked",
  "completed",
  "failed",
] as const;
export const runStatusSchema = z.enum(RUN_STATUSES);
export type RunStatus = z.infer<typeof runStatusSchema>;

export const ENTRY_MODES = ["auto", "explicit"] as const;
export const entryModeSchema = z.enum(ENTRY_MODES);
export type EntryMode = z.infer<typeof entryModeSchema>;

export const DIFFICULTY_TIERS = [
  "trivial_direct",
  "focused",
  "multi_module",
  "high_risk_arch",
] as const;
export const difficultyTierSchema = z.enum(DIFFICULTY_TIERS);
export type DifficultyTier = z.infer<typeof difficultyTierSchema>;

export const WAVE_WORKER_TIERS = ["standard", "strong"] as const;
export const waveWorkerTierSchema = z
  .enum(WAVE_WORKER_TIERS)
  .describe(
    "Per-wave execution model tier routed by TASK SHAPE (never by risk): 'standard' (default cost-efficient worker pool for known-cause fixes, CRUD, tests, mechanical refactors) or 'strong' (routes to worker_strong -> remediation -> worker for concurrency races, deep shared-API refactors, or unenumerable edge-case logic).",
  );
export type WaveWorkerTier = z.infer<typeof waveWorkerTierSchema>;

export const MODEL_STAGES = [
  "plan",
  "spec_review",
  "preflight",
  "worker",
  "worker_strong",
  "diff_review",
  "simplify",
  "remediation",
] as const;
export const modelStageSchema = z.enum(MODEL_STAGES);
export type ModelStage = z.infer<typeof modelStageSchema>;

export const PERMISSION_MODES = ["accept-edits", "auto", "full"] as const;
export const permissionModeSchema = z.enum(PERMISSION_MODES);
export type PermissionMode = z.infer<typeof permissionModeSchema>;

export const modelCandidateSchema = z.object({
  id: z.string().min(1),
  providerId: z.string().min(1),
  model: z.string().min(1),
  label: z.string().optional(),
  reasoningLevel: z.string().optional(),
  serviceTier: z.string().optional(),
  permissionMode: permissionModeSchema.optional(),
  enabled: z.boolean().default(true),
  compactOnSwitch: z.boolean().optional(),
  maxRetries: z.number().int().min(0).max(5).optional(),
  cooldownMs: z.number().int().min(1_000).max(86_400_000).optional(),
  quotaPoolKey: z.string().optional(),
});
export type ModelCandidate = z.infer<typeof modelCandidateSchema>;

export const stageModelCascadesSchema = z.object({
  plan: z.array(modelCandidateSchema).default([]),
  spec_review: z.array(modelCandidateSchema).default([]),
  preflight: z.array(modelCandidateSchema).default([]),
  worker: z.array(modelCandidateSchema).default([]),
  worker_strong: z.array(modelCandidateSchema).default([]),
  diff_review: z.array(modelCandidateSchema).default([]),
  simplify: z.array(modelCandidateSchema).default([]),
  remediation: z.array(modelCandidateSchema).default([]),
});
export type StageModelCascades = z.infer<typeof stageModelCascadesSchema>;

export const stageSkillsSchema = z.object({
  plan: z.array(z.string().min(1)).default([]),
  spec_review: z.array(z.string().min(1)).default([]),
  preflight: z.array(z.string().min(1)).default([]),
  worker: z.array(z.string().min(1)).default([]),
  worker_strong: z.array(z.string().min(1)).default([]),
  diff_review: z.array(z.string().min(1)).default([]),
  simplify: z.array(z.string().min(1)).default([]),
  remediation: z.array(z.string().min(1)).default([]),
});
export type StageSkillsConfig = z.infer<typeof stageSkillsSchema>;

export const availableSkillItemSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable().default(null),
  filePath: z.string(),
  scope: z.string(),
  pluginId: z.string().nullable().default(null),
});
export type AvailableSkillItem = z.infer<typeof availableSkillItemSchema>;

export const modelHealthRecordSchema = z.object({
  key: z.string(),
  hostId: z.string(),
  providerId: z.string(),
  model: z.string(),
  quotaPoolKey: z.string().nullable(),
  consecutiveFailures: z.number().int().nonnegative(),
  cooldownUntil: z.number().int().nullable(),
  lastError: z.string().nullable(),
  updatedAt: z.number().int(),
});
export type ModelHealthRecord = z.infer<typeof modelHealthRecordSchema>;

export const providerModelCatalogItemSchema = z.object({
  model: z.string(),
  displayName: z.string(),
  description: z.string().default(""),
  isDefault: z.boolean().default(false),
  reasoningLevels: z.array(z.string()).default([]),
  defaultReasoningLevel: z.string().nullable().default(null),
  serviceTiers: z.array(z.string()).default([]),
});
export type ProviderModelCatalogItem = z.infer<typeof providerModelCatalogItemSchema>;

export const providerCatalogEntrySchema = z.object({
  providerId: z.string(),
  name: z.string(),
  available: z.boolean(),
  permissionModes: z.array(permissionModeSchema),
  models: z.array(providerModelCatalogItemSchema),
  error: z.string().nullable().default(null),
});
export type ProviderCatalogEntry = z.infer<typeof providerCatalogEntrySchema>;

export const gateCommandSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  command: z.string().min(1),
  cwdRelative: z.string().optional(),
  timeoutSec: z.number().int().min(5).max(1800).default(180),
  required: z.boolean().default(true),
  enabled: z.boolean().default(true),
});
export type GateCommand = z.infer<typeof gateCommandSchema>;

export const gateCommandResultSchema = z.object({
  id: z.string(),
  name: z.string(),
  command: z.string(),
  cwdRelative: z.string().nullable().optional(),
  timeoutSec: z.number().int().min(1).optional(),
  passed: z.boolean(),
  required: z.boolean(),
  exitCode: z.number().int(),
  durationMs: z.number().int().nonnegative(),
  timedOut: z.boolean().default(false),
  outputTail: z.string(),
});
export type GateCommandResult = z.infer<typeof gateCommandResultSchema>;

export const treeFingerprintSchema = z.object({
  isGit: z.boolean(),
  branch: z.string().nullable(),
  headSha: z.string().nullable(),
  dirtyCount: z.number().int().nonnegative(),
  dirtyFiles: z.array(z.string()).optional(),
  statusHash: z.string(),
  diffHash: z.string(),
  combinedHash: z.string(),
});
export type TreeFingerprint = z.infer<typeof treeFingerprintSchema>;

export const gateRunSummarySchema = z.object({
  kind: z.enum(["fast", "milestone", "holdout"]),
  passed: z.boolean(),
  treeTampered: z.boolean().default(false),
  executedCount: z.number().int().nonnegative().optional(),
  unconfigured: z.boolean().optional(),
  notApplicableReason: z.string().nullable().optional(),
  beforeFingerprint: treeFingerprintSchema.nullable().default(null),
  afterFingerprint: treeFingerprintSchema.nullable().default(null),
  results: z.array(gateCommandResultSchema),
  ranAt: z.number().int(),
});
export type GateRunSummary = z.infer<typeof gateRunSummarySchema>;

export const GATE_OBLIGATION_KINDS = ["fast", "milestone", "holdout"] as const;
export const gateObligationKindSchema = z.enum(GATE_OBLIGATION_KINDS);
export type GateObligationKind = z.infer<typeof gateObligationKindSchema>;

export const gateCheckRequirementSchema = z.object({
  id: z.string().min(1),
  command: z.string().min(1),
  cwdRelative: z.string().nullable().default(null),
});
export type GateCheckRequirement = z.infer<typeof gateCheckRequirementSchema>;

export const gateObligationSchema = z.object({
  kind: gateObligationKindSchema,
  required: z.boolean(),
  reason: z.string().nullable().default(null),
  source: z.enum(["default", "declared"]).default("default"),
  requiredChecks: z.array(gateCheckRequirementSchema).optional(),
  updatedAt: z.number().int(),
});
export type GateObligation = z.infer<typeof gateObligationSchema>;

export const gateNotApplicableDeclarationSchema = z.object({
  kind: gateObligationKindSchema,
  reason: z
    .string()
    .trim()
    .min(4)
    .describe("Concrete, verifiable reason this gate kind does not apply to this run."),
});
export type GateNotApplicableDeclaration = z.infer<typeof gateNotApplicableDeclarationSchema>;

export const CHECK_LEDGER_KINDS = [
  "fast",
  "milestone",
  "holdout",
  "diff_guard",
  "spec_review",
  "plan",
] as const;
export const checkLedgerKindSchema = z.enum(CHECK_LEDGER_KINDS);
export type CheckLedgerKind = z.infer<typeof checkLedgerKindSchema>;

export const checkLedgerEntrySchema = z.object({
  checkId: z.string().min(1),
  kind: checkLedgerKindSchema,
  label: z.string(),
  scopeKey: z.string().nullable().optional(),
  retired: z.boolean().optional(),
  replacedBy: z.array(z.string()).optional(),
  resolvedReplacementScopes: z.array(z.string()).optional(),
  strikes: z.number().int().nonnegative().default(0),
  reasonKey: z.string().nullable().default(null),
  pending: z.boolean().default(false),
  pendingCommand: gateCommandSchema.nullable().default(null),
  lastReason: z.string().nullable().default(null),
  lastFailedAt: z.number().int().nullable().default(null),
  lastPassedAt: z.number().int().nullable().default(null),
});
export type CheckLedgerEntry = z.infer<typeof checkLedgerEntrySchema>;

export const checkLedgerSchema = z.object({
  entries: z.array(checkLedgerEntrySchema).default([]),
});
export type CheckLedger = z.infer<typeof checkLedgerSchema>;

export const ANTI_GOODHART_RULE_IDS = [
  "test-skip-added",
  "test-file-deleted",
  "assertion-drop",
  "threshold-downgrade",
  "protected-path",
  "out-of-scope",
  "type-escape-added",
] as const;
export const antiGoodhartRuleIdSchema = z.enum(ANTI_GOODHART_RULE_IDS);
export type AntiGoodhartRuleId = z.infer<typeof antiGoodhartRuleIdSchema>;

export const SCOPE_ENFORCEMENT_MODES = ["flexible", "strict"] as const;
export const scopeEnforcementModeSchema = z.enum(SCOPE_ENFORCEMENT_MODES);
export type ScopeEnforcementMode = z.infer<typeof scopeEnforcementModeSchema>;

export const ANTI_GOODHART_ENFORCEMENT_MODES = ["audit_warn", "strict_block"] as const;
export const antiGoodhartEnforcementModeSchema = z.enum(ANTI_GOODHART_ENFORCEMENT_MODES);
export type AntiGoodhartEnforcementMode = z.infer<typeof antiGoodhartEnforcementModeSchema>;

export const OUT_OF_SCOPE_CATEGORIES = [
  "shared_contract",
  "db_repository",
  "cross_layer_fix",
  "consumer_test",
  "other",
] as const;
export const outOfScopeCategorySchema = z.enum(OUT_OF_SCOPE_CATEGORIES);
export type OutOfScopeCategory = z.infer<typeof outOfScopeCategorySchema>;

export const outOfScopeJustificationSchema = z.object({
  file: z
    .string()
    .trim()
    .min(1)
    .describe(
      "Exact repo-relative path of the edited file outside nominal allowedScope (no wildcards).",
    ),
  reason: z
    .string()
    .trim()
    .min(8)
    .describe(
      "Concrete architectural justification (>= 8 chars) explaining why editing this file directly is cleaner than working around it inside nominal allowedScope.",
    ),
  category: outOfScopeCategorySchema
    .default("cross_layer_fix")
    .describe(
      "Category of the cross-boundary edit: 'shared_contract', 'db_repository', 'cross_layer_fix', 'consumer_test', or 'other'.",
    ),
});
export type OutOfScopeJustification = z.infer<typeof outOfScopeJustificationSchema>;

export const antiGoodhartCustomRuleSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  pattern: z.string().min(1),
  flags: z.string().default("i"),
  fileGlob: z.string().optional(),
  severity: z.enum(["error", "warn"]).default("error"),
  message: z.string().min(1),
  enabled: z.boolean().default(true),
});
export type AntiGoodhartCustomRule = z.infer<typeof antiGoodhartCustomRuleSchema>;

export const antiGoodhartConfigSchema = z.object({
  enabled: z.boolean().default(true),
  enforcementMode: antiGoodhartEnforcementModeSchema.default("audit_warn"),
  scopeEnforcementMode: scopeEnforcementModeSchema.default("flexible"),
  disabledBuiltins: z.array(antiGoodhartRuleIdSchema).default([]),
  protectedGlobs: z.array(z.string()).default([]),
  maxDisableCommentDelta: z.number().int().min(0).max(50).default(2),
  customRules: z.array(antiGoodhartCustomRuleSchema).default([]),
});
export type AntiGoodhartConfig = z.infer<typeof antiGoodhartConfigSchema>;

export const antiGoodhartViolationSchema = z.object({
  ruleId: z.string(),
  severity: z.enum(["error", "warn"]),
  file: z.string(),
  line: z.number().int().positive().nullable().default(null),
  message: z.string(),
  excerpt: z.string().default(""),
});
export type AntiGoodhartViolation = z.infer<typeof antiGoodhartViolationSchema>;

export const antiGoodhartReportSchema = z.object({
  passed: z.boolean(),
  scannedFiles: z.number().int().nonnegative(),
  violations: z.array(antiGoodhartViolationSchema),
  ranAt: z.number().int(),
});
export type AntiGoodhartReport = z.infer<typeof antiGoodhartReportSchema>;

export const holdoutSlotSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().default(""),
  command: z.string().min(1),
  scriptContent: z.string().default(""),
  timeoutSec: z.number().int().min(5).max(1800).default(180),
  enabled: z.boolean().default(true),
  updatedAt: z.number().int(),
});
export type HoldoutSlot = z.infer<typeof holdoutSlotSchema>;

export const budgetConfigSchema = z.object({
  maxTokens: z.number().int().min(10_000).max(100_000_000).default(1_500_000),
  maxDurationMin: z.number().int().min(5).max(1_440).default(120),
  maxReviewRounds: z.number().int().min(1).max(20).default(3),
  maxPremiseStrikes: z.number().int().min(1).max(10).default(2),
});
export type BudgetConfig = z.infer<typeof budgetConfigSchema>;

export const failoverPolicySchema = z.object({
  defaultMaxRetries: z.number().int().min(0).max(5).default(1),
  defaultCooldownMs: z.number().int().min(5_000).max(86_400_000).default(300_000),
  compactOnSameProviderSwitch: z.boolean().default(false),
  pauseOnMidTurnDirtyFailover: z.boolean().default(false),
  heterogeneousReview: z.boolean().default(true),
  parallelReviewers: z.number().int().min(1).max(3).default(1),
  enableParallelWorktrees: z.boolean().default(true),
  parallelIsolation: parallelIsolationModeSchema.default("auto"),
  maxWaveConcurrency: z.number().int().min(1).max(4).default(4),
  waveStuckTimeoutSec: z.number().int().min(60).max(3600).default(600),
  handoffTranscriptMaxChars: z.number().int().min(1_000).max(24_000).default(8_000),
});
export type FailoverPolicy = z.infer<typeof failoverPolicySchema>;

export const REVIEW_REUSE_MODES = ["incremental_reuse", "fresh_per_round"] as const;
export const reviewReuseModeSchema = z.enum(REVIEW_REUSE_MODES);
export type ReviewReuseMode = z.infer<typeof reviewReuseModeSchema>;

export const REVIEW_REVERIFY_PANEL_MODES = [
  "full_panel",
  "raising_plus_one",
  "single_primary",
] as const;
export const reviewReverifyPanelModeSchema = z.enum(REVIEW_REVERIFY_PANEL_MODES);
export type ReviewReverifyPanelMode = z.infer<typeof reviewReverifyPanelModeSchema>;

export const WARM_WORKER_FIX_MODES = ["first_failure", "always_fresh"] as const;
export const warmWorkerFixModeSchema = z.enum(WARM_WORKER_FIX_MODES);
export type WarmWorkerFixMode = z.infer<typeof warmWorkerFixModeSchema>;

export const REVIEW_DIFF_MODES = ["auto", "inline_full", "index_only"] as const;
export const reviewDiffModeSchema = z.enum(REVIEW_DIFF_MODES);
export type ReviewDiffMode = z.infer<typeof reviewDiffModeSchema>;

export const SIMPLIFY_POLICIES = ["conditional", "always", "off"] as const;
export const simplifyPolicySchema = z.enum(SIMPLIFY_POLICIES);
export type SimplifyPolicy = z.infer<typeof simplifyPolicySchema>;

export const REVIEW_ARBITRATION_MODES = [
  "on_dispute",
  "split_and_dispute",
  "off",
] as const;
export const reviewArbitrationModeSchema = z.enum(REVIEW_ARBITRATION_MODES);
export type ReviewArbitrationMode = z.infer<typeof reviewArbitrationModeSchema>;

export const P0_WAIVER_POLICIES = ["human_ui_only", "ui_or_explicit_chat"] as const;
export const p0WaiverPolicySchema = z.enum(P0_WAIVER_POLICIES);
export type P0WaiverPolicy = z.infer<typeof p0WaiverPolicySchema>;

export const OUT_OF_SCOPE_REVIEW_MODES = ["per_slice_judge", "review_panel"] as const;
export const outOfScopeReviewModeSchema = z.enum(OUT_OF_SCOPE_REVIEW_MODES);
export type OutOfScopeReviewMode = z.infer<typeof outOfScopeReviewModeSchema>;

export const PARENT_MILESTONE_REVIEW_MODES = ["off", "advisory", "checkpoint"] as const;
export const parentMilestoneReviewModeSchema = z.enum(PARENT_MILESTONE_REVIEW_MODES);
export type ParentMilestoneReviewMode = z.infer<typeof parentMilestoneReviewModeSchema>;

export const PARENT_DELIVERY_SIGNOFF_MODES = ["off", "non_lite", "always"] as const;
export const parentDeliverySignOffModeSchema = z.enum(PARENT_DELIVERY_SIGNOFF_MODES);
export type ParentDeliverySignOffMode = z.infer<typeof parentDeliverySignOffModeSchema>;

export const PARENT_OVERSIGHT_STATUSES = [
  "none",
  "awaiting_milestone_review",
  "milestone_approved",
  "awaiting_delivery_signoff",
  "delivery_approved",
] as const;
export const parentOversightStatusSchema = z.enum(PARENT_OVERSIGHT_STATUSES);
export type ParentOversightStatus = z.infer<typeof parentOversightStatusSchema>;

export const EFFICIENCY_PRESET_IDS = ["balanced", "fast", "strict_audit"] as const;
export const efficiencyPresetIdSchema = z.enum(EFFICIENCY_PRESET_IDS);
export type EfficiencyPresetId = z.infer<typeof efficiencyPresetIdSchema>;

export const efficiencyConfigSchema = z.object({
  reviewReuseMode: reviewReuseModeSchema.default("incremental_reuse"),
  reviewMaxReuseRounds: z.number().int().min(0).max(10).default(3),
  reviewReuseMaxDeltaBytes: z.number().int().min(0).max(200_000).default(40_000),
  reviewReverifyPanelMode: reviewReverifyPanelModeSchema.default("full_panel"),
  warmWorkerFixMode: warmWorkerFixModeSchema.default("first_failure"),
  warmWorkerFixMaxAttempts: z.number().int().min(0).max(3).default(2),
  reviewDiffMode: reviewDiffModeSchema.default("auto"),
  reviewDiffInlineMaxBytes: z.number().int().min(4_000).max(120_000).default(20_000),
  strictSeparatePreflight: z.boolean().default(false),
  simplifyPolicy: simplifyPolicySchema.default("off"),
  simplifyMinChangedLines: z.number().int().min(0).max(20_000).default(200),
  simplifyMinChangedFiles: z.number().int().min(0).max(500).default(5),
  reviewArbitrationMode: reviewArbitrationModeSchema.default("on_dispute"),
  outOfScopeReviewMode: outOfScopeReviewModeSchema.default("review_panel"),
  runWaveVerifyCommands: z.boolean().default(true),
  parentMilestoneReviewMode: parentMilestoneReviewModeSchema.default("advisory"),
  parentDeliverySignOff: parentDeliverySignOffModeSchema.default("non_lite"),
});
export type EfficiencyConfig = z.infer<typeof efficiencyConfigSchema>;

// Default-free partial patch schema shared across Global / Project / Per-Run overrides
// so omitted keys are never silently reset to schema defaults.
export const efficiencyPatchSchema = z.object({
  reviewReuseMode: reviewReuseModeSchema.optional(),
  reviewMaxReuseRounds: z.number().int().min(0).max(10).optional(),
  reviewReuseMaxDeltaBytes: z.number().int().min(0).max(200_000).optional(),
  reviewReverifyPanelMode: reviewReverifyPanelModeSchema.optional(),
  warmWorkerFixMode: warmWorkerFixModeSchema.optional(),
  warmWorkerFixMaxAttempts: z.number().int().min(0).max(3).optional(),
  reviewDiffMode: reviewDiffModeSchema.optional(),
  reviewDiffInlineMaxBytes: z.number().int().min(4_000).max(120_000).optional(),
  strictSeparatePreflight: z.boolean().optional(),
  simplifyPolicy: simplifyPolicySchema.optional(),
  simplifyMinChangedLines: z.number().int().min(0).max(20_000).optional(),
  simplifyMinChangedFiles: z.number().int().min(0).max(500).optional(),
  reviewArbitrationMode: reviewArbitrationModeSchema.optional(),
  outOfScopeReviewMode: outOfScopeReviewModeSchema.optional(),
  runWaveVerifyCommands: z.boolean().optional(),
  parentMilestoneReviewMode: parentMilestoneReviewModeSchema.optional(),
  parentDeliverySignOff: parentDeliverySignOffModeSchema.optional(),
});
export type EfficiencyPatch = z.infer<typeof efficiencyPatchSchema>;

export const EFFICIENCY_PRESETS: Record<EfficiencyPresetId, EfficiencyConfig> = {
  balanced: {
    reviewReuseMode: "incremental_reuse",
    reviewMaxReuseRounds: 3,
    reviewReuseMaxDeltaBytes: 40_000,
    reviewReverifyPanelMode: "full_panel",
    warmWorkerFixMode: "first_failure",
    warmWorkerFixMaxAttempts: 2,
    reviewDiffMode: "auto",
    reviewDiffInlineMaxBytes: 20_000,
    strictSeparatePreflight: false,
    simplifyPolicy: "off",
    simplifyMinChangedLines: 200,
    simplifyMinChangedFiles: 5,
    reviewArbitrationMode: "on_dispute",
    outOfScopeReviewMode: "review_panel",
    runWaveVerifyCommands: true,
    parentMilestoneReviewMode: "advisory",
    parentDeliverySignOff: "non_lite",
  },
  fast: {
    reviewReuseMode: "incremental_reuse",
    reviewMaxReuseRounds: 4,
    reviewReuseMaxDeltaBytes: 60_000,
    reviewReverifyPanelMode: "raising_plus_one",
    warmWorkerFixMode: "first_failure",
    warmWorkerFixMaxAttempts: 2,
    reviewDiffMode: "index_only",
    reviewDiffInlineMaxBytes: 12_000,
    strictSeparatePreflight: false,
    simplifyPolicy: "off",
    simplifyMinChangedLines: 400,
    simplifyMinChangedFiles: 8,
    reviewArbitrationMode: "split_and_dispute",
    outOfScopeReviewMode: "review_panel",
    runWaveVerifyCommands: false,
    parentMilestoneReviewMode: "off",
    parentDeliverySignOff: "off",
  },
  strict_audit: {
    reviewReuseMode: "fresh_per_round",
    reviewMaxReuseRounds: 0,
    reviewReuseMaxDeltaBytes: 0,
    reviewReverifyPanelMode: "full_panel",
    warmWorkerFixMode: "always_fresh",
    warmWorkerFixMaxAttempts: 0,
    reviewDiffMode: "inline_full",
    reviewDiffInlineMaxBytes: 120_000,
    strictSeparatePreflight: true,
    simplifyPolicy: "always",
    simplifyMinChangedLines: 0,
    simplifyMinChangedFiles: 0,
    reviewArbitrationMode: "off",
    outOfScopeReviewMode: "per_slice_judge",
    runWaveVerifyCommands: true,
    parentMilestoneReviewMode: "checkpoint",
    parentDeliverySignOff: "non_lite",
  },
};

export const DEFAULT_EFFICIENCY_CONFIG: EfficiencyConfig = EFFICIENCY_PRESETS.balanced;

export function stripUndefinedFields<T extends Record<string, unknown>>(obj: T): Partial<T> {
  const out: Partial<T> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      (out as Record<string, unknown>)[k] = v;
    }
  }
  return out;
}

export function resolveEffectiveEfficiency(
  globalEfficiency: EfficiencyConfig | null | undefined,
  projectOverride: EfficiencyPatch | null | undefined,
  runOverride: EfficiencyPatch | null | undefined,
): EfficiencyConfig {
  return {
    ...DEFAULT_EFFICIENCY_CONFIG,
    ...(globalEfficiency ? stripUndefinedFields(globalEfficiency) : {}),
    ...(projectOverride ? stripUndefinedFields(projectOverride) : {}),
    ...(runOverride ? stripUndefinedFields(runOverride) : {}),
  };
}

export function detectEfficiencyPreset(
  config: EfficiencyConfig,
): EfficiencyPresetId | "custom" {
  for (const presetId of EFFICIENCY_PRESET_IDS) {
    const preset = EFFICIENCY_PRESETS[presetId];
    const matches = (Object.keys(preset) as Array<keyof EfficiencyConfig>).every(
      (k) => config[k] === preset[k],
    );
    if (matches) return presetId;
  }
  return "custom";
}

/**
 * Derives the active ordered stage list for UI progress bars based on the run's track,
 * effective efficiency configuration, live stage, and audit events (so merged inline
 * preflight or conditionally skipped simplify stages are never falsely shown as completed).
 */
export function getDisplayedTrackStages(
  run: Pick<RunRecord, "track" | "stage"> & { readonly skippedStages?: readonly RunStage[] },
  efficiency: EfficiencyConfig = DEFAULT_EFFICIENCY_CONFIG,
  events?: ReadonlyArray<{ readonly kind: string; readonly stage: RunStage | null }>,
): RunStage[] {
  const stages: RunStage[] = [...TRACK_STAGES[run.track]];
  const skippedSet = new Set<RunStage>(run.skippedStages ?? []);
  if (
    run.track === "lite" &&
    !stages.includes("plan") &&
    (run.stage === "plan" || Boolean(events?.some((e) => e.stage === "plan")))
  ) {
    stages.unshift("plan");
  }
  const specReviewRan =
    run.stage === "spec_review" ||
    Boolean(events?.some((e) => e.stage === "spec_review"));
  const specReviewSkipped =
    skippedSet.has("spec_review") ||
    Boolean(events?.some((e) => e.kind === "spec_review.skipped"));
  if (run.track === "strict" && specReviewSkipped && !specReviewRan) {
    const idx = stages.indexOf("spec_review");
    if (idx >= 0) stages.splice(idx, 1);
  }
  const preflightStageRan =
    run.stage === "preflight" ||
    Boolean(events?.some((e) => e.stage === "preflight"));
  if (
    run.track === "strict" &&
    (!efficiency.strictSeparatePreflight ||
      specReviewSkipped ||
      skippedSet.has("preflight")) &&
    !preflightStageRan
  ) {
    const idx = stages.indexOf("preflight");
    if (idx >= 0) stages.splice(idx, 1);
  }
  const simplifySkipped =
    skippedSet.has("simplify") ||
    Boolean(events?.some((e) => e.kind === "simplify.skipped"));
  if (
    run.track === "strict" &&
    run.stage !== "simplify" &&
    (efficiency.simplifyPolicy === "off" || simplifySkipped)
  ) {
    const idx = stages.indexOf("simplify");
    if (idx >= 0) stages.splice(idx, 1);
  }
  if (
    (run.stage === "simplify" ||
      (run.track === "standard" &&
        efficiency.simplifyPolicy === "always" &&
        !simplifySkipped)) &&
    !stages.includes("simplify")
  ) {
    const msIdx = stages.indexOf("milestone_gate");
    const acIdx = stages.indexOf("archive_commit");
    const insertAt = msIdx >= 0 ? msIdx : acIdx >= 0 ? acIdx : stages.length;
    stages.splice(insertAt, 0, "simplify");
  }
  if (!stages.includes(run.stage)) {
    const canonicalIdx = RUN_STAGES.indexOf(run.stage);
    const insertAt = stages.findIndex((s) => RUN_STAGES.indexOf(s) > canonicalIdx);
    if (insertAt >= 0) stages.splice(insertAt, 0, run.stage);
    else stages.push(run.stage);
  }
  return stages;
}

export const globalSettingsSchema = z.object({
  defaultEntryMode: entryModeSchema.default("auto"),
  defaultTrack: trackSchema.default("standard"),
  autoDispatch: z.boolean().default(true),
  autoAdvanceOnIdle: z.boolean().default(true),
  autoCommitOnArchive: z.boolean().default(true),
  autoApprovePlan: z.boolean().default(false),
  enableBuiltInStagePlaybooks: z.boolean().default(true),
  bindOriginParentThread: z.boolean().default(true),
  parentMilestoneNotifications: parentNotificationModeSchema.default("milestones"),
  parentLeadAutonomy: parentLeadAutonomyModeSchema.default("autonomous"),
  parentProgressHeartbeatMin: z.number().int().min(0).max(240).default(0),
  specStorageMode: specStorageModeSchema.default("external"),
  externalSpecsBaseDir: z.string().nullable().default(null),
  p0WaiverPolicy: p0WaiverPolicySchema.default("human_ui_only"),
  cascades: stageModelCascadesSchema.default({
    plan: [],
    spec_review: [],
    preflight: [],
    worker: [],
    worker_strong: [],
    diff_review: [],
    simplify: [],
    remediation: [],
  }),
  stageSkills: stageSkillsSchema.default({
    plan: [],
    spec_review: [],
    preflight: [],
    worker: [],
    worker_strong: [],
    diff_review: [],
    simplify: [],
    remediation: [],
  }),
  budget: budgetConfigSchema.default({
    maxTokens: 1_500_000,
    maxDurationMin: 120,
    maxReviewRounds: 3,
    maxPremiseStrikes: 2,
  }),
  failover: failoverPolicySchema.default({
    defaultMaxRetries: 1,
    defaultCooldownMs: 300_000,
    compactOnSameProviderSwitch: false,
    pauseOnMidTurnDirtyFailover: false,
    heterogeneousReview: true,
    parallelReviewers: 1,
    enableParallelWorktrees: true,
    parallelIsolation: "auto",
    maxWaveConcurrency: 4,
    waveStuckTimeoutSec: 600,
    handoffTranscriptMaxChars: 8_000,
  }),
  efficiency: efficiencyConfigSchema.default(DEFAULT_EFFICIENCY_CONFIG),
  antiGoodhart: antiGoodhartConfigSchema.default({
    enabled: true,
    enforcementMode: "audit_warn",
    scopeEnforcementMode: "flexible",
    disabledBuiltins: [],
    protectedGlobs: [],
    maxDisableCommentDelta: 2,
    customRules: [],
  }),
});
export type GlobalSettings = z.infer<typeof globalSettingsSchema>;

export const projectConfigSchema = z.object({
  projectKey: z.string().min(1),
  displayName: z.string().min(1),
  bbProjectId: z.string().nullable().default(null),
  identitySource: z.string().default("explicit-directory"),
  normalizedRemote: z.string().nullable().default(null),
  commonDir: z.string().nullable().default(null),
  workspacePath: z.string().nullable().default(null),
  hostId: z.string().nullable().default(null),
  defaultEntryMode: entryModeSchema.nullable().optional(),
  defaultTrack: trackSchema.nullable().default(null),
  parallelIsolationOverride: parallelIsolationModeSchema.nullable().optional(),
  efficiencyOverride: efficiencyPatchSchema.nullable().optional(),
  openspecRoot: z.string().nullable().default(null),
  fastGates: z.array(gateCommandSchema).default([]),
  milestoneGates: z.array(gateCommandSchema).default([]),
  antiGoodhartOverride: antiGoodhartConfigSchema.nullable().default(null),
  cascadeOverrides: z
    .partialRecord(modelStageSchema, z.array(modelCandidateSchema))
    .default({}),
  stageSkillsOverrides: z
    .partialRecord(modelStageSchema, z.array(z.string().min(1)))
    .default({}),
  updatedAt: z.number().int(),
});
export type ProjectConfig = z.infer<typeof projectConfigSchema>;

export const findingSeveritySchema = z
  .enum(["P0", "P1", "P2"])
  .describe(
    "Defect severity: 'P0' (critical blocker: data loss/security/crash/deadlock), 'P1' (blocker: functional bug/missing spec/regression/Anti-Goodhart bypass), or 'P2' (non-blocking: unrequested spec drift/maintainability).",
  );
export type FindingSeverity = z.infer<typeof findingSeveritySchema>;

export const findingDimensionSchema = z
  .enum(["spec", "code", "convergence", "security", "goodhart"])
  .describe(
    "Audit dimension: 'spec' (requirement gap or unrequested behavior), 'code' (logic/bug/edge case), 'convergence' (cross-wave integration/architecture), 'security' (trust boundary/auth/injection), or 'goodhart' (weakened tests/checks).",
  );
export type FindingDimension = z.infer<typeof findingDimensionSchema>;

export const findingStatusSchema = z.enum(["open", "fixed", "waived"]);
export type FindingStatus = z.infer<typeof findingStatusSchema>;

export const FINDING_DISPUTE_STATUSES = [
  "none",
  "disputed",
  "upheld",
  "pending_p0_waiver",
] as const;
export const findingDisputeStatusSchema = z.enum(FINDING_DISPUTE_STATUSES);
export type FindingDisputeStatus = z.infer<typeof findingDisputeStatusSchema>;

export const FINDING_DISPUTE_CATEGORIES = [
  "false_positive",
  "intentional_design",
  "spec_conflict",
  "panel_split",
] as const;
export const findingDisputeCategorySchema = z.enum(FINDING_DISPUTE_CATEGORIES);
export type FindingDisputeCategory = z.infer<typeof findingDisputeCategorySchema>;

export const findingRecordSchema = z.object({
  id: z.string(),
  runId: z.string(),
  chainKey: z.string(),
  severity: findingSeveritySchema,
  maxSeverity: findingSeveritySchema,
  dimension: findingDimensionSchema,
  file: z.string().nullable(),
  line: z.number().int().positive().nullable(),
  title: z.string(),
  detail: z.string(),
  fix: z.string().default(""),
  status: findingStatusSchema,
  closureProof: z.string().nullable(),
  disputeStatus: findingDisputeStatusSchema.optional(),
  disputeCount: z.number().int().nonnegative().optional(),
  disputeCategory: findingDisputeCategorySchema.nullable().optional(),
  disputeEvidence: z.string().nullable().optional(),
  disputeRebuttal: z.string().nullable().optional(),
  disputeByThreadId: z.string().nullable().optional(),
  disputedAt: z.number().int().nullable().optional(),
  arbitrationNote: z.string().nullable().optional(),
  pendingWaiverReason: z.string().nullable().optional(),
  pendingWaiverByThreadId: z.string().nullable().optional(),
  pendingWaiverAt: z.number().int().nullable().optional(),
  reviewRound: z.number().int().nonnegative(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
});
export type FindingRecord = z.infer<typeof findingRecordSchema>;

export const amendmentStatusSchema = z.enum(["pending", "approved", "rejected"]);
export type AmendmentStatus = z.infer<typeof amendmentStatusSchema>;

export const amendmentRecordSchema = z.object({
  id: z.string(),
  runId: z.string(),
  waveId: z.string().nullable(),
  targetFile: z.string(),
  reason: z.string(),
  proposedChange: z.string(),
  impact: z.string().default(""),
  scopeAdditions: z.array(z.string()).default([]).optional(),
  targetWaveKey: z.string().nullable().optional(),
  status: amendmentStatusSchema,
  decisionNote: z.string().nullable(),
  createdAt: z.number().int(),
  decidedAt: z.number().int().nullable(),
});
export type AmendmentRecord = z.infer<typeof amendmentRecordSchema>;

export const decisionClassSchema = z.enum(["user-directed", "user-approved"]);
export type DecisionClass = z.infer<typeof decisionClassSchema>;

export const clarificationOptionSchema = z.object({
  label: z
    .string()
    .min(1)
    .describe("Short human-readable choice label (e.g. 'Fail closed (Recommended)')."),
  description: z
    .string()
    .default("")
    .describe("Brief trade-off or behavioral impact of choosing this option."),
  recommended: z
    .boolean()
    .default(false)
    .describe("Set true on the single recommended option."),
});
export type ClarificationOption = z.infer<typeof clarificationOptionSchema>;

export const clarificationStatusSchema = z.enum(["pending", "answered", "dismissed"]);
export type ClarificationStatus = z.infer<typeof clarificationStatusSchema>;

export const clarificationRecordSchema = z.object({
  id: z.string(),
  runId: z.string(),
  stage: runStageSchema,
  question: z.string(),
  context: z.string().default(""),
  options: z.array(clarificationOptionSchema).default([]),
  recommendedOption: z.string().nullable().default(null),
  status: clarificationStatusSchema,
  answer: z.string().nullable().default(null),
  decisionClass: decisionClassSchema.nullable().default(null),
  createdAt: z.number().int(),
  answeredAt: z.number().int().nullable().default(null),
});
export type ClarificationRecord = z.infer<typeof clarificationRecordSchema>;

export const settledDecisionSourceSchema = z.enum([
  "clarification",
  "amendment",
  "operator",
  "arbitration",
]);
export type SettledDecisionSource = z.infer<typeof settledDecisionSourceSchema>;

export const settledDecisionSchema = z.object({
  id: z.string(),
  runId: z.string(),
  topic: z.string(),
  decision: z.string(),
  rationale: z.string().default(""),
  source: settledDecisionSourceSchema,
  sourceId: z.string().nullable().default(null),
  decisionClass: decisionClassSchema,
  createdAt: z.number().int(),
});
export type SettledDecisionRecord = z.infer<typeof settledDecisionSchema>;

export const settledDecisionInputSchema = z.object({
  topic: z.string().trim().min(1).max(160),
  decision: z.string().trim().min(1).max(1000),
  rationale: z.string().trim().max(1000).optional(),
  decisionClass: decisionClassSchema.optional(),
});
export type SettledDecisionInput = z.infer<typeof settledDecisionInputSchema>;

export const REVIEW_LENSES = [
  "general",
  "spec-and-edge",
  "security-and-regressions",
  "convergence",
] as const;
export const reviewLensSchema = z.enum(REVIEW_LENSES);
export type ReviewLens = z.infer<typeof reviewLensSchema>;

export const reviewVoteStatusSchema = z.enum(["running", "submitted", "failed"]);
export type ReviewVoteStatus = z.infer<typeof reviewVoteStatusSchema>;

export const reviewVoteRecordSchema = z.object({
  id: z.string(),
  runId: z.string(),
  reviewRound: z.number().int().positive(),
  slotIndex: z.number().int().nonnegative(),
  threadId: z.string(),
  candidateId: z.string(),
  providerId: z.string(),
  model: z.string(),
  vendorFamily: z.string(),
  lens: reviewLensSchema,
  status: reviewVoteStatusSchema,
  verdict: z.enum(["pass", "fail"]).nullable().default(null),
  summary: z.string().nullable().default(null),
  findingsCount: z.number().int().nonnegative().default(0),
  reusedFromThreadId: z.string().nullable().optional(),
  reuseCount: z.number().int().nonnegative().optional(),
  incrementalDelta: z.boolean().optional(),
  preSendUpdatedAt: z.number().int().nullable().optional(),
  priorOutputHash: z.string().nullable().optional(),
  error: z.string().nullable().default(null),
  createdAt: z.number().int(),
  completedAt: z.number().int().nullable().default(null),
});
export type ReviewVoteRecord = z.infer<typeof reviewVoteRecordSchema>;

export const planStatusSchema = z.enum(["none", "draft", "approved", "skipped"]);
export type PlanStatus = z.infer<typeof planStatusSchema>;

export const WAVE_EXECUTION_MODES = [
  "serial",
  "parallel_slices",
  "exclusive_singleton",
] as const;
export const waveExecutionModeSchema = z
  .enum(WAVE_EXECUTION_MODES)
  .describe(
    "'serial' (default, runs sequentially on integration checkout), 'parallel_slices' (runs concurrently with sibling parallel_slices waves either in-place in the shared workspace or in isolated Git worktrees according to parallelIsolation/isolationHint — emit separate sibling waves with disjoint non-empty allowedScope), or 'exclusive_singleton' (exclusive lock for DB migrations, lockfiles, E2E browsers, or fixed-port harnesses).",
  );
export type WaveExecutionMode = z.infer<typeof waveExecutionModeSchema>;

export const checkpointRecordSchema = z.object({
  id: z.string(),
  runId: z.string(),
  waveId: z.string().nullable(),
  headSha: z.string(),
  stashTreeSha: z.string().nullable(),
  branchName: z.string().nullable(),
  untrackedFiles: z.array(z.string()).default([]),
  untrackedHashes: z.record(z.string(), z.string()).optional(),
  createdAt: z.number().int(),
  restoredAt: z.number().int().nullable(),
});
export type CheckpointRecord = z.infer<typeof checkpointRecordSchema>;

export const waveStatusSchema = z.enum([
  "pending",
  "running",
  "passed",
  "failed",
  "rolled_back",
]);
export type WaveStatus = z.infer<typeof waveStatusSchema>;

export const WAVE_MERGE_STATUSES = [
  "none",
  "merging",
  "pending_scope_review",
  "merged",
  "conflict",
  "rolled_back",
] as const;
export const waveMergeStatusSchema = z.enum(WAVE_MERGE_STATUSES);
export type WaveMergeStatus = z.infer<typeof waveMergeStatusSchema>;

export const SCOPE_JUDGE_STATUSES = [
  "none",
  "running",
  "approved",
  "rejected",
] as const;
export const scopeJudgeStatusSchema = z.enum(SCOPE_JUDGE_STATUSES);
export type ScopeJudgeStatus = z.infer<typeof scopeJudgeStatusSchema>;

export const waveRecordSchema = z.object({
  id: z.string(),
  runId: z.string(),
  seq: z.number().int().positive(),
  waveKey: z.string().default(""),
  title: z.string(),
  dependsOn: z.array(z.string()).default([]),
  executionMode: waveExecutionModeSchema.default("serial"),
  isolationHint: parallelIsolationModeSchema.optional(),
  isolationMode: waveIsolationModeSchema.nullable().optional(),
  maxConcurrency: z.number().int().min(1).max(4).default(1),
  taskItems: z.array(z.string()).default([]),
  allowedScope: z.array(z.string()).default([]),
  exemplars: z.array(z.string()).default([]),
  negativeCases: z.array(z.string()).default([]),
  verifyCommands: z.array(z.string()).default([]),
  workerTier: waveWorkerTierSchema.optional(),
  shapeReason: z.string().nullable().optional(),
  replanCount: z.number().int().nonnegative().optional(),
  status: waveStatusSchema,
  threadId: z.string().nullable(),
  checkpointId: z.string().nullable(),
  worktreePath: z.string().nullable().default(null),
  branchName: z.string().nullable().default(null),
  baseSha: z.string().nullable().default(null),
  mergedSha: z.string().nullable().default(null),
  mergeStatus: waveMergeStatusSchema.default("none"),
  activeCandidateId: z.string().nullable().default(null),
  activeProviderId: z.string().nullable().default(null),
  activeModel: z.string().nullable().default(null),
  attemptedCandidateIds: z.array(z.string()).default([]),
  lastActivityAt: z.number().int().nullable().default(null),
  lastSideEffectHash: z.string().nullable().default(null),
  stalledAt: z.number().int().nullable().default(null),
  warmFixAttempts: z.number().int().nonnegative().optional(),
  postSubmitFileHashes: z.record(z.string(), z.string()).nullable().optional(),
  outOfScopeJustifications: z.array(outOfScopeJustificationSchema).default([]).optional(),
  scopeJudgeThreadId: z.string().nullable().optional(),
  scopeJudgeStatus: scopeJudgeStatusSchema.optional(),
  scopeJudgePreFingerprint: treeFingerprintSchema.nullable().optional(),
  scopeJudgeSummary: z.string().nullable().optional(),
  fastGate: gateRunSummarySchema.nullable().default(null),
  diffGuard: antiGoodhartReportSchema.nullable().default(null),
  summary: z.string().nullable().default(null),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
});
export type WaveRecord = z.infer<typeof waveRecordSchema>;

export const auditEventRecordSchema = z.object({
  id: z.string(),
  runId: z.string(),
  kind: z.string(),
  stage: runStageSchema.nullable(),
  message: z.string(),
  payload: z.record(z.string(), z.unknown()).default({}),
  createdAt: z.number().int(),
});
export type AuditEventRecord = z.infer<typeof auditEventRecordSchema>;

export const preflightReportSchema = z.object({
  summary: z.string(),
  exemplars: z.array(z.string()).default([]),
  callers: z.array(z.string()).default([]),
  risks: z.array(z.string()).default([]),
  negativeCases: z.array(z.string()).default([]),
  recordedAt: z.number().int(),
});
export type PreflightReport = z.infer<typeof preflightReportSchema>;

export const planPreflightInputSchema = z
  .object({
    summary: z
      .string()
      .trim()
      .optional()
      .describe("Optional concise grounding summary covering blast radius and isolation-safe verify commands."),
    exemplars: z
      .array(z.string().trim().min(1))
      .default([])
      .describe("2-4 repo exemplar paths/patterns that workers should follow."),
    callers: z
      .array(z.string().trim().min(1))
      .default([])
      .describe("Upstream callers, shared schemas/barrels, and writers of shared lifecycle state."),
    risks: z
      .array(z.string().trim().min(1))
      .default([])
      .describe("Merge hotspots, trust boundaries, persisted-data compatibility, and worktree tooling constraints."),
    negativeCases: z
      .array(z.string().trim().min(1))
      .default([])
      .describe("Concrete boundary, error, and security negative scenarios workers must verify."),
  })
  .describe(
    "Optional grounded codebase discovery recorded during single-pass planning or Express Handoff (recommended when preflight stage was merged into plan, e.g. on standard track).",
  );
export type PlanPreflightInput = z.infer<typeof planPreflightInputSchema>;

export const reviewSnapshotSchema = z.object({
  round: z.number().int().positive(),
  baseSha: z.string().min(1),
  untrackedHashes: z.record(z.string(), z.string()).default({}),
  capturedAt: z.number().int(),
});
export type ReviewSnapshot = z.infer<typeof reviewSnapshotSchema>;

export const EPHEMERAL_RATCHET_TRIGGERS = [
  "diff_size_exceeded",
  "tier2_out_of_scope",
  "type_escape_detected",
  "p0_finding_detected",
  "two_strike_breaker",
  "handoff_cliff_warning",
] as const;
export const ephemeralRatchetTriggerSchema = z.enum(EPHEMERAL_RATCHET_TRIGGERS);
export type EphemeralRatchetTrigger = z.infer<typeof ephemeralRatchetTriggerSchema>;

export const ephemeralRatchetEventSchema = z.object({
  id: z.string(),
  trigger: ephemeralRatchetTriggerSchema,
  reason: z.string(),
  appliedChanges: z.array(z.string()).default([]),
  triggeredAt: z.number().int(),
});
export type EphemeralRatchetEvent = z.infer<typeof ephemeralRatchetEventSchema>;

export const ephemeralProfileOverridesSchema = z.object({
  track: trackSchema.optional(),
  parallelReviewers: z.number().int().min(1).max(3).optional(),
  parallelIsolation: parallelIsolationModeSchema.optional(),
  maxWaveConcurrency: z.number().int().min(1).max(4).optional(),
  maxReviewRounds: z.number().int().min(1).max(10).optional(),
  efficiency: efficiencyPatchSchema.optional(),
});
export type EphemeralProfileOverrides = z.infer<typeof ephemeralProfileOverridesSchema>;

export const ephemeralRunProfileInputSchema = z
  .object({
    difficultyTier: difficultyTierSchema.describe(
      "Grounded difficulty classification: 'trivial_direct' (1-2 files best done directly in chat), 'focused' (2-5 files single module), 'multi_module' (cross-module parallel slices), or 'high_risk_arch' (core auth/schema/concurrency/high-blast-radius).",
    ),
    difficultySignals: z
      .array(z.string().trim().min(1).max(200))
      .min(1)
      .max(8)
      .describe(
        "1-8 concrete grounded repo observations justifying this ephemeral workflow profile (e.g. touched file count, shared schema/auth seam, concurrency/migration presence).",
      ),
    rationale: z
      .string()
      .trim()
      .min(6)
      .max(600)
      .describe("1-2 sentence plain-language summary explaining why these per-run workflow knobs fit this task."),
    recommendedDirectEdit: z
      .boolean()
      .optional()
      .describe("Set true when difficultyTier is 'trivial_direct' to advise handling 1-2 file trivial edits directly in main chat."),
    profileOverrides: ephemeralProfileOverridesSchema
      .optional()
      .describe(
        "Bounded per-run workflow overrides (Host enforces non-negotiable safety floors: fast_gate, diff_guard, >=1 blind reviewer, p0WaiverPolicy, no git push).",
      ),
  })
  .describe(
    "Optional bounded per-run ephemeral workflow profile synthesized by the strong lead/planner model based on grounded task difficulty (Host enforces valid numeric bounds and explicit-strict anti-downgrade; E3 runtime risk signals are advisory only).",
  );
export type EphemeralRunProfileInput = z.infer<typeof ephemeralRunProfileInputSchema>;

export const ephemeralRunProfileSchema = z.object({
  source: z.enum(["parent_chat", "plan_agent", "operator_override"]),
  difficultyTier: difficultyTierSchema,
  difficultySignals: z.array(z.string()).default([]),
  rationale: z.string(),
  recommendedDirectEdit: z.boolean().default(false),
  profileOverrides: ephemeralProfileOverridesSchema.default({}),
  floorClamps: z.array(z.string()).default([]),
  ratchets: z.array(ephemeralRatchetEventSchema).default([]),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
});
export type EphemeralRunProfile = z.infer<typeof ephemeralRunProfileSchema>;

export const runOptionsOverrideSchema = z.object({
  maxTokens: z.number().int().min(10_000).max(100_000_000).optional(),
  maxDurationMin: z.number().int().min(5).max(1_440).optional(),
  maxReviewRounds: z.number().int().min(1).max(20).optional(),
  maxPremiseStrikes: z.number().int().min(1).max(10).optional(),
  parallelReviewers: z.number().int().min(1).max(3).optional(),
  enableParallelWorktrees: z.boolean().optional(),
  parallelIsolation: parallelIsolationModeSchema.optional(),
  maxWaveConcurrency: z.number().int().min(1).max(4).optional(),
  efficiency: efficiencyPatchSchema.optional(),
});
export type RunOptionsOverride = z.infer<typeof runOptionsOverrideSchema>;

export const runRecordSchema = z.object({
  id: z.string(),
  projectKey: z.string(),
  projectName: z.string(),
  bbProjectId: z.string(),
  environmentId: z.string().nullable(),
  environmentPath: z.string(),
  hostId: z.string(),
  openspecRoot: z.string().nullable().default(null),
  specLocation: specLocationSchema.nullable().default(null),
  changeId: z.string(),
  title: z.string(),
  track: trackSchema,
  stage: runStageSchema,
  status: runStatusSchema,
  baseSha: z.string().nullable(),
  baseBranch: z.string().nullable().optional(),
  currentWaveIndex: z.number().int().nonnegative(),
  activeThreadId: z.string().nullable(),
  originThreadId: z.string().nullable().default(null),
  lastParentNoticeKey: z.string().nullable().default(null),
  lastParentProgressAt: z.number().int().nullable().optional(),
  parentOversightStatus: parentOversightStatusSchema.default("none").optional(),
  parentReviewFocus: z.array(z.string()).default([]).optional(),
  parentOversightNote: z.string().nullable().default(null).optional(),
  parentOversightUpdatedAt: z.number().int().nullable().default(null).optional(),
  activeModelStage: modelStageSchema.nullable(),
  activeCandidateId: z.string().nullable(),
  activeProviderId: z.string().nullable(),
  activeModel: z.string().nullable(),
  lastWorkerProviderId: z.string().nullable(),
  lastWorkerModel: z.string().nullable(),
  reviewPreFingerprint: treeFingerprintSchema.nullable().default(null),
  lastReviewSnapshot: reviewSnapshotSchema.nullable().optional(),
  reviewRound: z.number().int().nonnegative(),
  premiseStrikes: z.number().int().nonnegative(),
  lastPremiseHash: z.string().nullable(),
  tokensUsed: z.number().int().nonnegative(),
  attemptedCandidateIds: z.array(z.string()).default([]),
  compactedThreadIds: z.array(z.string()).default([]),
  autoApprovePlan: z.boolean().default(false),
  planStatus: planStatusSchema.default("none"),
  planSummary: z.string().nullable().default(null),
  maxWaveConcurrency: z.number().int().min(1).max(4).default(4),
  effectiveConcurrency: z.number().int().min(1).max(4).default(4),
  preflight: preflightReportSchema.nullable().default(null),
  verifiedFingerprint: treeFingerprintSchema.nullable().optional(),
  gateObligations: z.array(gateObligationSchema).optional(),
  checkLedger: checkLedgerSchema.nullable().optional(),
  holdoutGate: gateRunSummarySchema.nullable().default(null),
  milestoneGate: gateRunSummarySchema.nullable().default(null),
  commitSha: z.string().nullable().default(null),
  blockedReason: z.string().nullable().default(null),
  activeDurationMs: z.number().int().nonnegative().optional(),
  activeSince: z.number().int().nullable().optional(),
  optionsOverride: runOptionsOverrideSchema.nullable().optional(),
  entryMode: entryModeSchema.optional(),
  ephemeralProfile: ephemeralRunProfileSchema.nullable().optional(),
  handoffCount: z.number().int().nonnegative().optional(),
  skippedStages: z.array(runStageSchema).optional(),
  wipCommitCount: z.number().int().nonnegative().optional(),
  openspecArchivedAt: z.number().int().nullable().optional(),
  startedAt: z.number().int(),
  updatedAt: z.number().int(),
  completedAt: z.number().int().nullable().default(null),
});
export type RunRecord = z.infer<typeof runRecordSchema>;

export const runSummarySchema = z.object({
  run: runRecordSchema,
  openBlockingFindings: z.number().int().nonnegative(),
  openTotalFindings: z.number().int().nonnegative(),
  pendingAmendments: z.number().int().nonnegative(),
  pendingClarifications: z.number().int().nonnegative().default(0),
  pendingArbitrations: z.number().int().nonnegative().optional(),
  pendingP0Waivers: z.number().int().nonnegative().optional(),
  awaitingParentOversight: z.boolean().optional(),
  awaitingPlanApproval: z.boolean().default(false),
  wavesCompleted: z.number().int().nonnegative(),
  wavesTotal: z.number().int().nonnegative(),
});
export type RunSummary = z.infer<typeof runSummarySchema>;

export const openspecChangeInfoSchema = z.object({
  id: z.string(),
  title: z.string(),
  path: z.string(),
  source: z.enum(["local", "store"]),
  hasProposal: z.boolean(),
  hasDesign: z.boolean(),
  hasSpecs: z.boolean(),
  hasTasks: z.boolean(),
  tasksTotal: z.number().int().nonnegative(),
  tasksCompleted: z.number().int().nonnegative(),
  taskItems: z.array(z.string()).default([]),
});
export type OpenSpecChangeInfo = z.infer<typeof openspecChangeInfoSchema>;

export const gateProgressPayloadSchema = z.object({
  runId: z.string(),
  kind: z.enum(["fast", "milestone", "holdout"]),
  gateId: z.string(),
  gateName: z.string(),
  phase: z.enum(["starting", "finished"]),
  passed: z.boolean().optional(),
  durationMs: z.number().int().nonnegative().optional(),
});
export type GateProgressPayload = z.infer<typeof gateProgressPayloadSchema>;

export const runThreadRecordSchema = z.object({
  threadId: z.string(),
  runId: z.string(),
  stage: runStageSchema,
  providerId: z.string(),
  model: z.string(),
  reviewRound: z.number().int().nullable().optional(),
  createdAt: z.number().int(),
});
export type RunThreadRecord = z.infer<typeof runThreadRecordSchema>;

export const bbProjectOptionSchema = z.object({
  id: z.string(),
  name: z.string(),
  projectKey: z.string().nullable().default(null),
});
export type BbProjectOption = z.infer<typeof bbProjectOptionSchema>;

export const detectedGateSuggestionSchema = z.object({
  name: z.string(),
  command: z.string(),
  kind: z.enum(["fast", "milestone"]),
  source: z.string(),
});
export type DetectedGateSuggestion = z.infer<typeof detectedGateSuggestionSchema>;

export const runWorkspacePreviewSchema = z.object({
  changeId: z.string(),
  openspecRoot: z.string().nullable().default(null),
  specLocation: specLocationSchema.nullable().default(null),
  isExternalSpec: z.boolean().default(false),
  changeInfo: openspecChangeInfoSchema.nullable().default(null),
  diffStat: z.string().default(""),
  statusShort: z.string().default(""),
  changedFiles: z.array(z.string()).default([]),
  deletedFiles: z.array(z.string()).default([]),
  truncated: z.boolean().default(false),
});
export type RunWorkspacePreview = z.infer<typeof runWorkspacePreviewSchema>;

export const runDetailSchema = z.object({
  run: runRecordSchema,
  project: projectConfigSchema,
  waves: z.array(waveRecordSchema),
  checkpoints: z.array(checkpointRecordSchema),
  findings: z.array(findingRecordSchema),
  amendments: z.array(amendmentRecordSchema),
  clarifications: z.array(clarificationRecordSchema).default([]),
  settledDecisions: z.array(settledDecisionSchema).default([]),
  reviewVotes: z.array(reviewVoteRecordSchema).default([]),
  events: z.array(auditEventRecordSchema),
  threads: z.array(runThreadRecordSchema).default([]),
  holdouts: z.array(holdoutSlotSchema),
  modelHealth: z.array(modelHealthRecordSchema),
  effectiveCascades: stageModelCascadesSchema,
  effectiveStageSkills: stageSkillsSchema.default({
    plan: [],
    spec_review: [],
    preflight: [],
    worker: [],
    worker_strong: [],
    diff_review: [],
    simplify: [],
    remediation: [],
  }),
  budget: budgetConfigSchema.default({
    maxTokens: 1_500_000,
    maxDurationMin: 120,
    maxReviewRounds: 3,
    maxPremiseStrikes: 2,
  }),
  effectiveEfficiency: efficiencyConfigSchema.optional(),
  p0WaiverPolicy: p0WaiverPolicySchema.optional(),
});
export type RunDetail = z.infer<typeof runDetailSchema>;

export const dashboardDataSchema = z.object({
  settings: globalSettingsSchema,
  projects: z.array(projectConfigSchema),
  bbProjects: z.array(bbProjectOptionSchema).default([]),
  runs: z.array(runSummarySchema),
  modelHealth: z.array(modelHealthRecordSchema),
  totalNeedsAttention: z.number().int().nonnegative(),
});
export type DashboardData = z.infer<typeof dashboardDataSchema>;

export const threadHarnessSnapshotSchema = z.object({
  threadId: z.string(),
  projectKey: z.string().nullable(),
  project: projectConfigSchema.nullable(),
  activeRun: runDetailSchema.nullable(),
  isManagedThread: z.boolean(),
  openspecChanges: z.array(openspecChangeInfoSchema).default([]),
});
export type ThreadHarnessSnapshot = z.infer<typeof threadHarnessSnapshotSchema>;

export const DEFAULT_BUDGET_CONFIG: BudgetConfig = {
  maxTokens: 1_500_000,
  maxDurationMin: 120,
  maxReviewRounds: 3,
  maxPremiseStrikes: 2,
};

export const DEFAULT_FAILOVER_POLICY: FailoverPolicy = {
  defaultMaxRetries: 1,
  defaultCooldownMs: 300_000,
  compactOnSameProviderSwitch: false,
  pauseOnMidTurnDirtyFailover: false,
  heterogeneousReview: true,
  parallelReviewers: 1,
  enableParallelWorktrees: true,
  parallelIsolation: "auto",
  maxWaveConcurrency: 4,
  waveStuckTimeoutSec: 600,
  handoffTranscriptMaxChars: 8_000,
};

export const DEFAULT_ANTI_GOODHART_CONFIG: AntiGoodhartConfig = {
  enabled: true,
  enforcementMode: "audit_warn",
  scopeEnforcementMode: "flexible",
  disabledBuiltins: [],
  protectedGlobs: [],
  maxDisableCommentDelta: 2,
  customRules: [],
};

export const DEFAULT_STAGE_MODEL_CASCADES: StageModelCascades = {
  plan: [],
  spec_review: [],
  preflight: [],
  worker: [],
  worker_strong: [],
  diff_review: [],
  simplify: [],
  remediation: [],
};

export const DEFAULT_STAGE_SKILLS: StageSkillsConfig = {
  plan: [],
  spec_review: [],
  preflight: [],
  worker: [],
  worker_strong: [],
  diff_review: [],
  simplify: [],
  remediation: [],
};

export const DEFAULT_GLOBAL_SETTINGS: GlobalSettings = {
  defaultEntryMode: "auto",
  defaultTrack: "standard",
  autoDispatch: true,
  autoAdvanceOnIdle: true,
  autoCommitOnArchive: true,
  autoApprovePlan: false,
  enableBuiltInStagePlaybooks: true,
  bindOriginParentThread: true,
  parentMilestoneNotifications: "milestones",
  parentLeadAutonomy: "autonomous",
  parentProgressHeartbeatMin: 0,
  specStorageMode: "external",
  externalSpecsBaseDir: null,
  p0WaiverPolicy: "human_ui_only",
  cascades: DEFAULT_STAGE_MODEL_CASCADES,
  stageSkills: DEFAULT_STAGE_SKILLS,
  budget: DEFAULT_BUDGET_CONFIG,
  failover: DEFAULT_FAILOVER_POLICY,
  efficiency: DEFAULT_EFFICIENCY_CONFIG,
  antiGoodhart: DEFAULT_ANTI_GOODHART_CONFIG,
};

export function createEmptyCascades(): StageModelCascades {
  return {
    plan: [],
    spec_review: [],
    preflight: [],
    worker: [],
    worker_strong: [],
    diff_review: [],
    simplify: [],
    remediation: [],
  };
}
