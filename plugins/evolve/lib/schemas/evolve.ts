import { z } from "zod";

export const projectIdentitySourceSchema = z.enum([
  "git-remote",
  "git-common-dir",
  "bb-project",
  "directory",
]);

export const workspaceTopologySchema = z.enum([
  "single-repo",
  "composite-workspace",
  "plain-directory",
]);
export type WorkspaceTopology = z.infer<typeof workspaceTopologySchema>;

export const memberMountKindSchema = z.enum(["dir", "symlink"]);
export type MemberMountKind = z.infer<typeof memberMountKindSchema>;

export const workspaceMemberRoleSchema = z.enum([
  "primary",
  "reference",
  "muted",
]);
export type WorkspaceMemberRole = z.infer<typeof workspaceMemberRoleSchema>;

export const activationReasonSchema = z.enum([
  "explicit-enabled",
  "explicit-disabled",
  "inherited-member",
  "default-mode",
]);
export type ActivationReason = z.infer<typeof activationReasonSchema>;

export const worktreeRecordSchema = z.object({
  worktreeKey: z.string(),
  projectKey: z.string(),
  hostId: z.string(),
  environmentId: z.string().nullable(),
  alias: z.string().nullable().default(null),
  path: z.string(),
  branch: z.string().nullable(),
  isMainWorktree: z.boolean(),
  lastSeenAt: z.number(),
  codegraphStatus: z.enum(["unindexed", "indexing", "ready", "error", "unavailable"]),
  codegraphNodeCount: z.number().int().nonnegative(),
  codegraphEdgeCount: z.number().int().nonnegative(),
  codegraphFileCount: z.number().int().nonnegative(),
  codegraphUpdatedAt: z.number().nullable(),
  codegraphError: z.string().nullable(),
});
export type WorktreeRecord = z.infer<typeof worktreeRecordSchema>;

export const workspaceMemberRecordSchema = z.object({
  workspaceProjectKey: z.string(),
  memberProjectKey: z.string(),
  memberDisplayName: z.string(),
  dirName: z.string(),
  memberPath: z.string(),
  memberWorktreeKey: z.string(),
  mountKind: memberMountKindSchema,
  roleOverride: workspaceMemberRoleSchema.nullable(),
  effectiveRole: workspaceMemberRoleSchema,
  branch: z.string().nullable(),
  enabled: z.boolean(),
  isImplicitMember: z.boolean().default(false),
  codegraphStatus: worktreeRecordSchema.shape.codegraphStatus.default("unindexed"),
  lastSeenAt: z.number(),
});
export type WorkspaceMemberRecord = z.infer<typeof workspaceMemberRecordSchema>;

export const memoryTierSchema = z.enum(["hot", "warm", "fuzzy", "deep"]);
export type MemoryTier = z.infer<typeof memoryTierSchema>;

export const memoryRecordKindSchema = z.enum(["atomic", "fuzzy"]);
export type MemoryRecordKind = z.infer<typeof memoryRecordKindSchema>;

export const memorySynthesisModeSchema = z.enum(["extractive", "llm"]);
export type MemorySynthesisMode = z.infer<typeof memorySynthesisModeSchema>;

export const memoryFuzzyMemberStateSchema = z.enum([
  "folded",
  "promoted",
  "detached",
]);
export type MemoryFuzzyMemberState = z.infer<typeof memoryFuzzyMemberStateSchema>;

export const episodicByTierSchema = z.object({
  total: z.number().int().nonnegative().default(0),
  hot: z.number().int().nonnegative().default(0),
  warm: z.number().int().nonnegative().default(0),
  fuzzy: z.number().int().nonnegative().default(0),
  deep: z.number().int().nonnegative().default(0),
  stale: z.number().int().nonnegative().default(0),
  superseded: z.number().int().nonnegative().default(0),
  bloated: z.number().int().nonnegative().default(0),
});
export type EpisodicByTierDto = z.infer<typeof episodicByTierSchema>;

export const memoryTopicSummarySchema = z.object({
  topic: z.string(),
  total: z.number().int().nonnegative(),
  hot: z.number().int().nonnegative(),
  warm: z.number().int().nonnegative(),
  fuzzy: z.number().int().nonnegative(),
  deep: z.number().int().nonnegative(),
  keywords: z.array(z.string()),
  fuzzyIds: z.array(z.string()),
});
export type MemoryTopicSummaryDto = z.infer<typeof memoryTopicSummarySchema>;

export const storageSlotSummarySchema = z.object({
  key: z.string(),
  label: z.string(),
  exists: z.boolean(),
  bytes: z.number().int().nonnegative(),
  path: z.string(),
});
export type StorageSlotSummaryDto = z.infer<typeof storageSlotSummarySchema>;

export const projectExternalStorageStatusSchema = z.object({
  evolveRoot: z.string(),
  defaultEvolveRoot: z.string(),
  customEvolveRoot: z.string().nullable(),
  isCustomRoot: z.boolean(),
  totalBytes: z.number().int().nonnegative(),
  slots: z.array(storageSlotSummarySchema),
});
export type ProjectExternalStorageStatusDto = z.infer<
  typeof projectExternalStorageStatusSchema
>;

export const projectSummarySchema = z.object({
  projectKey: z.string(),
  displayName: z.string(),
  customDisplayName: z.string().nullable().default(null),
  bbProjectId: z.string().nullable(),
  identitySource: projectIdentitySourceSchema,
  topology: workspaceTopologySchema.default("single-repo"),
  normalizedRemote: z.string().nullable(),
  commonDir: z.string().nullable(),
  evolveRoot: z.string(),
  customEvolveRoot: z.string().nullable().default(null),
  defaultEvolveRoot: z.string().optional(),
  storageStatus: projectExternalStorageStatusSchema.optional(),
  memoryCount: z.number().int().nonnegative(),
  topicsCount: z.number().int().nonnegative().default(0),
  episodicByTier: episodicByTierSchema.optional(),
  wikiCount: z.number().int().nonnegative(),
  overlayCount: z.number().int().nonnegative(),
  activeOverlayCount: z.number().int().nonnegative(),
  pendingCandidateCount: z.number().int().nonnegative(),
  openSessionCount: z.number().int().nonnegative(),
  worktrees: z.array(worktreeRecordSchema),
  members: z.array(workspaceMemberRecordSchema).default([]),
  enabled: z.boolean().default(true),
  isImplicitMember: z.boolean().default(false),
  activationReason: activationReasonSchema.default("default-mode"),
  updatedAt: z.number(),
});
export type ProjectSummary = z.infer<typeof projectSummarySchema>;

const memoryItemCoreFields = {
  id: z.string(),
  content: z.string(),
  type: z.string(),
  scene: z.string(),
  session: z.string(),
  priority: z.number(),
  status: z.enum(["active", "superseded", "archived"]),
  tier: memoryTierSchema.optional(),
  recordKind: memoryRecordKindSchema.optional(),
  topic: z.string().optional(),
  tags: z.array(z.string()).optional(),
  synthesisMode: memorySynthesisModeSchema.optional(),
  tierUpdatedAt: z.string().optional(),
  cooldownUntil: z.string().optional(),
  fuzzyMemberCount: z.number().int().nonnegative().optional(),
  fuzzyTotalMemberCount: z.number().int().nonnegative().optional(),
  parentFuzzyIds: z.array(z.string()).optional(),
  exactValues: z.array(z.string()).optional(),
  supersededBy: z.string().optional(),
  sourceMessageIds: z.array(z.string()),
  createdAt: z.string(),
  updatedAt: z.string(),
  version: z.number(),
  score: z.number().optional(),
};

export const memoryItemCompactSchema = z.object(memoryItemCoreFields);

export const memoryFuzzyMemberSchema = z.object({
  fuzzyId: z.string(),
  memberId: z.string(),
  state: memoryFuzzyMemberStateSchema,
  addedAt: z.string(),
  promotedAt: z.string().optional(),
  member: memoryItemCompactSchema.optional(),
});
export type MemoryFuzzyMemberDto = z.infer<typeof memoryFuzzyMemberSchema>;

export const memoryItemSchema = memoryItemCompactSchema.extend({
  expandedMembers: z
    .array(memoryItemCompactSchema.extend({ score: z.number() }))
    .optional(),
});
export type MemoryItemDto = z.infer<typeof memoryItemSchema>;

export const memoryTierPromotionEventSchema = z.object({
  id: z.string(),
  fromTier: memoryTierSchema,
  toTier: memoryTierSchema,
  reason: z.enum(["read", "feedback"]),
  parentFuzzyIds: z.array(z.string()),
  archivedFuzzyIds: z.array(z.string()),
  releasedMemberIds: z.array(z.string()),
});
export type MemoryTierPromotionEventDto = z.infer<
  typeof memoryTierPromotionEventSchema
>;

export const memoryUsageSummarySchema = z.object({
  searchHits: z.number().int().nonnegative().default(0),
  readCount: z.number().int().nonnegative(),
  helpfulCount: z.number().int().nonnegative(),
  ineffectiveCount: z.number().int().nonnegative(),
  conflictCount: z.number().int().nonnegative(),
  lastReadAt: z.string().nullable().default(null),
  lastFeedbackAt: z.string().nullable().default(null),
});
export type MemoryUsageSummaryDto = z.infer<typeof memoryUsageSummarySchema>;

export const memorySourceItemSchema = z.object({
  id: z.string(),
  content: z.string(),
  role: z.string().optional(),
  timestamp: z.union([z.string(), z.number()]).optional(),
  session: z.string().optional(),
});
export type MemorySourceItemDto = z.infer<typeof memorySourceItemSchema>;

export const memoryHistoryItemSchema = z.object({
  id: z.string(),
  version: z.number(),
  content: z.string(),
  type: z.string(),
  scene: z.string(),
  session: z.string(),
  priority: z.number(),
  updatedAt: z.string(),
  archivedAt: z.string(),
  reason: z.enum(["update", "delete"]),
});
export type MemoryHistoryItemDto = z.infer<typeof memoryHistoryItemSchema>;

export const knowledgeLineageEdgeSchema = z.object({
  id: z.string(),
  fromId: z.string(),
  fromKind: z.enum(["memory", "wiki"]),
  toId: z.string(),
  toKind: z.enum(["memory", "wiki"]),
  relation: z.string(),
  scope: z.enum(["project", "global"]),
  rationale: z.string().nullable().optional(),
  createdAt: z.string(),
});
export type KnowledgeLineageEdgeDto = z.infer<typeof knowledgeLineageEdgeSchema>;

export const memoryDetailSchema = z.object({
  record: memoryItemSchema,
  fuzzyMembers: z.array(memoryFuzzyMemberSchema).default([]),
  parents: z.array(memoryItemCompactSchema).default([]),
  usage: memoryUsageSummarySchema.nullable().default(null),
  history: z.array(memoryHistoryItemSchema).default([]),
  sources: z.array(memorySourceItemSchema).default([]),
  lineage: z.object({
    consolidates: z.array(knowledgeLineageEdgeSchema).default([]),
    consolidatedInto: z.array(knowledgeLineageEdgeSchema).default([]),
    tierPromotions: z.array(knowledgeLineageEdgeSchema).default([]),
    supersedes: z.array(knowledgeLineageEdgeSchema).default([]),
    supersededBy: z.array(knowledgeLineageEdgeSchema).default([]),
  }),
  promotion: memoryTierPromotionEventSchema.nullable().default(null),
});
export type MemoryDetailDto = z.infer<typeof memoryDetailSchema>;

export const consolidationModeSchema = z.enum(["auto", "extractive", "llm"]);
export type ConsolidationMode = z.infer<typeof consolidationModeSchema>;

export const consolidateActionSchema = z.object({
  action: z.enum(["create", "absorb", "upgrade_llm"]),
  fuzzyId: z.string(),
  topic: z.string(),
  tags: z.array(z.string()),
  synthesisMode: memorySynthesisModeSchema,
  memberIds: z.array(z.string()),
  addedMemberIds: z.array(z.string()),
  summaryPreview: z.string(),
  fallbackReason: z.string().optional(),
});

export const consolidateReportSchema = z.object({
  mode: consolidationModeSchema,
  effectiveMode: z.enum(["extractive", "llm", "mixed"]),
  dryRun: z.boolean(),
  generatedAt: z.string(),
  compactSummary: z.string(),
  summary: z.object({
    scannedAtomic: z.number().int().nonnegative(),
    classifiedUpdated: z.number().int().nonnegative(),
    demotedToWarm: z.number().int().nonnegative(),
    foldCandidates: z.number().int().nonnegative(),
    skippedConflicts: z.number().int().nonnegative(),
    fuzzyCreated: z.number().int().nonnegative(),
    fuzzyUpdated: z.number().int().nonnegative(),
    fuzzyUpgradedLlm: z.number().int().nonnegative(),
    membersFolded: z.number().int().nonnegative(),
    multiAssignedMembers: z.number().int().nonnegative(),
  }),
  actions: z.array(consolidateActionSchema),
  demotedIds: z.array(z.string()),
  skippedConflictIds: z.array(z.string()),
  llmConflictsDetected: z.array(
    z.object({
      fuzzyTopic: z.string(),
      memberIds: z.array(z.string()),
    }),
  ),
});
export type ConsolidateReportDto = z.infer<typeof consolidateReportSchema>;

export const candidateKindSchema = z.enum([
  "constraint",
  "decision",
  "pitfall",
  "preference",
  "fact",
  "workflow_issue",
  "deterministic_check",
  "rule_overlay",
]);
export type CandidateKind = z.infer<typeof candidateKindSchema>;

export const candidateStatusSchema = z.enum([
  "pending",
  "approved_memory",
  "promoted_overlay",
  "promoted_wiki",
  "rejected",
]);
export type CandidateStatus = z.infer<typeof candidateStatusSchema>;

export const candidateItemSchema = z.object({
  id: z.string(),
  projectKey: z.string(),
  worktreeKey: z.string().nullable(),
  threadId: z.string().nullable(),
  source: z.enum(["deterministic", "closeout-llm", "upstream-harvest", "manual"]),
  kind: candidateKindSchema,
  title: z.string(),
  content: z.string(),
  evidence: z.string().nullable(),
  suggestedTargetProjectKey: z.string().nullable().default(null),
  status: candidateStatusSchema,
  createdAt: z.number(),
  resolvedAt: z.number().nullable(),
});
export type CandidateItemDto = z.infer<typeof candidateItemSchema>;

export const wikiPageSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  type: z.string(),
  path: z.string(),
  snippet: z.string(),
  updatedAt: z.string(),
  tags: z.array(z.string()),
  links: z.array(z.string()),
  sources: z.array(z.string()),
  score: z.number().optional(),
});
export type WikiPageSummaryDto = z.infer<typeof wikiPageSummarySchema>;

export const wikiChangeItemSchema = z.object({
  id: z.string(),
  entry: z.string(),
  operation: z.enum(["create", "update", "promote", "retire"]),
  state: z.enum(["pending", "applied"]),
  before: z.string().nullable(),
  after: z.string(),
  beforeSha256: z.string().nullable(),
  afterSha256: z.string(),
  patch: z.string(),
  sources: z.array(z.string()),
  appliedAt: z.string().nullable().default(null),
});
export type WikiChangeItemDto = z.infer<typeof wikiChangeItemSchema>;

export const wikiPageDetailSchema = wikiPageSummarySchema.extend({
  body: z.string(),
  backlinks: z.array(z.string()).default([]),
  pendingChanges: z.array(wikiChangeItemSchema).default([]),
});
export type WikiPageDetailDto = z.infer<typeof wikiPageDetailSchema>;

export const knowledgeConflictSchema = z.object({
  conflictId: z.string(),
  leftId: z.string(),
  rightId: z.string(),
  leftKind: z.string(),
  rightKind: z.string(),
  relation: z.string(),
  reason: z.string(),
  score: z.number(),
  detectedBy: z.string(),
  status: z.enum([
    "open",
    "contested",
    "resolved_superseded",
    "resolved_merged",
    "dismissed",
  ]),
  evidence: z.array(z.string()),
  resolutionRationale: z.string().nullable().default(null),
  detectedAt: z.string(),
  resolvedAt: z.string().nullable().default(null),
});
export type KnowledgeConflictDto = z.infer<typeof knowledgeConflictSchema>;

export const knowledgeLintFindingSchema = z.object({
  id: z.string(),
  severity: z.enum(["P0", "P1", "P2"]),
  category: z.string(),
  message: z.string(),
  suggestedAction: z.string().default(""),
  targets: z.array(z.string()),
});
export type KnowledgeLintFindingDto = z.infer<typeof knowledgeLintFindingSchema>;

export const knowledgeHealthSnapshotSchema = z.object({
  generatedAt: z.string(),
  totalQueries: z.number().int().nonnegative(),
  zeroHitQueriesCount: z.number().int().nonnegative(),
  truncatedQueriesCount: z.number().int().nonnegative(),
  wikiFreshnessAvg: z.number(),
  episodicFreshnessAvg: z.number(),
  feedback: z.object({
    total: z.number().int().nonnegative(),
    adopted: z.number().int().nonnegative(),
    helpful: z.number().int().nonnegative(),
    ineffective: z.number().int().nonnegative(),
    conflict: z.number().int().nonnegative(),
  }),
  lintSummary: z.object({
    p0: z.number().int().nonnegative(),
    p1: z.number().int().nonnegative(),
    p2: z.number().int().nonnegative(),
    wikiActive: z.number().int().nonnegative(),
    episodicActive: z.number().int().nonnegative(),
    episodicTotal: z.number().int().nonnegative().default(0),
    episodicHot: z.number().int().nonnegative().default(0),
    episodicWarm: z.number().int().nonnegative().default(0),
    episodicFuzzy: z.number().int().nonnegative().default(0),
    episodicDeep: z.number().int().nonnegative().default(0),
  }),
  topQueries: z.array(
    z.object({
      query: z.string(),
      count: z.number().int().nonnegative(),
      avgHits: z.number(),
      zeroHits: z.number().int().nonnegative(),
      lastSeen: z.string(),
    }),
  ),
  zeroHitQueries: z.array(
    z.object({
      query: z.string(),
      count: z.number().int().nonnegative(),
      lastSeen: z.string(),
    }),
  ),
  hotspots: z.array(
    z.object({
      id: z.string(),
      kind: z.string(),
      title: z.string(),
      searchHits: z.number().int().nonnegative(),
      readCount: z.number().int().nonnegative(),
      freshness: z.number(),
    }),
  ),
  promotionCandidates: z
    .array(
      z.object({
        id: z.string(),
        scope: z.string(),
        type: z.string(),
        scene: z.string(),
        snippet: z.string(),
        searchHits: z.number().int().nonnegative(),
        readCount: z.number().int().nonnegative(),
        helpfulCount: z.number().int().nonnegative(),
        adoptedCount: z.number().int().nonnegative(),
      }),
    )
    .default([]),
  lineageEdges: z.array(knowledgeLineageEdgeSchema).default([]),
  lintFindings: z.array(knowledgeLintFindingSchema),
  conflicts: z.array(knowledgeConflictSchema),
  pendingWikiChanges: z.array(wikiChangeItemSchema),
  exporters: z.array(
    z.object({
      name: z.string(),
      description: z.string().nullable(),
    }),
  ),
});
export type KnowledgeHealthSnapshotDto = z.infer<
  typeof knowledgeHealthSnapshotSchema
>;

export const effectiveInjectionPreviewSchema = z.object({
  instructions: z.string(),
  injectedChars: z.number().int().nonnegative(),
  budgetChars: z.number().int().positive(),
  activeOverlayCount: z.number().int().nonnegative(),
  wikiConstraintCount: z.number().int().nonnegative(),
  memoryCount: z.number().int().nonnegative(),
  openSessionCount: z.number().int().nonnegative(),
});
export type EffectiveInjectionPreviewDto = z.infer<
  typeof effectiveInjectionPreviewSchema
>;

export const ruleOverlaySchema = z.object({
  id: z.string(),
  title: z.string(),
  content: z.string(),
  enabled: z.boolean(),
  priority: z.number().int(),
  scopePaths: z.array(z.string()),
  sourceCandidateId: z.string().nullable(),
  updatedAt: z.number(),
});
export type RuleOverlayDto = z.infer<typeof ruleOverlaySchema>;

export const skillItemSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  source: z.enum(["upstream-bundled", "plugin-native", "project-override"]),
  packagePath: z.string(),
  boundCommit: z.string().nullable(),
  disableModelInvocation: z.boolean(),
});
export type SkillItemDto = z.infer<typeof skillItemSchema>;

export const workflowSessionSchema = z.object({
  id: z.string(),
  objective: z.string(),
  definitionOfDone: z.string(),
  status: z.enum(["open", "completed"]),
  revision: z.number().int(),
  createdAt: z.string(),
  completedAt: z.string().nullable(),
  continuationAction: z.string().nullable(),
  steps: z.array(
    z.object({
      id: z.string(),
      command: z.string(),
      status: z.string(),
      runId: z.string().nullable(),
    }),
  ),
  runCount: z.number().int().nonnegative(),
});
export type WorkflowSessionDto = z.infer<typeof workflowSessionSchema>;

export const workflowArtifactSummarySchema = z.object({
  id: z.string(),
  path: z.string(),
  runId: z.string(),
  kind: z.string(),
  role: z.string(),
  alias: z.string().nullable(),
  sha256: z.string(),
  derivedFrom: z.array(z.string()).default([]),
});
export type WorkflowArtifactSummaryDto = z.infer<
  typeof workflowArtifactSummarySchema
>;

export const workflowRunDetailSchema = z.object({
  id: z.string(),
  owner: z.string(),
  stepId: z.string(),
  status: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  verdict: z.string().nullable(),
  summary: z.string().nullable(),
  command: z.string(),
  goal: z.string(),
  queryCount: z.number().int().nonnegative(),
  readIds: z.array(z.string()).default([]),
  feedbackCount: z.number().int().nonnegative(),
  priorsReuseIds: z.array(z.string()).default([]),
  artifacts: z.array(workflowArtifactSummarySchema).default([]),
});
export type WorkflowRunDetailDto = z.infer<typeof workflowRunDetailSchema>;

export const workflowSessionDetailSchema = workflowSessionSchema.extend({
  orchestrationRevision: z.number().int(),
  goals: z
    .array(
      z.object({
        id: z.string(),
        goal: z.string(),
        doneWhen: z.string().nullable(),
        status: z.string().nullable(),
      }),
    )
    .default([]),
  boundaryContract: z
    .object({
      inScope: z.array(z.string()).default([]),
      outOfScope: z.array(z.string()).default([]),
      constraints: z.array(z.string()).default([]),
      definitionOfDone: z.string().nullable(),
    })
    .nullable()
    .default(null),
  steps: z.array(
    z.object({
      id: z.string(),
      command: z.string(),
      status: z.string(),
      runId: z.string().nullable(),
      decision: z.string().nullable(),
      confidence: z.number().nullable(),
      decisionRef: z.string().nullable(),
    }),
  ),
  runs: z.array(workflowRunDetailSchema).default([]),
  artifacts: z.array(workflowArtifactSummarySchema).default([]),
});
export type WorkflowSessionDetailDto = z.infer<
  typeof workflowSessionDetailSchema
>;

export const workflowArtifactContentSchema = z.object({
  id: z.string(),
  path: z.string(),
  runId: z.string(),
  kind: z.string(),
  role: z.string(),
  alias: z.string().nullable(),
  sha256: z.string(),
  content: z.string(),
  byteSize: z.number().int().nonnegative(),
  truncated: z.boolean().default(false),
});
export type WorkflowArtifactContentDto = z.infer<
  typeof workflowArtifactContentSchema
>;

export const skillLearningEntrySchema = z.object({
  id: z.string(),
  title: z.string(),
  exposures: z.number().int().nonnegative().default(0),
  clean: z.number().int().nonnegative().default(0),
  nonClean: z.number().int().nonnegative().default(0),
  recommendation: z.string().default("keep"),
});

export const skillHealthSummarySchema = z.object({
  skillName: z.string(),
  entryPath: z.string(),
  total: z.number().int().nonnegative(),
  inline: z.number().int().nonnegative(),
  observedRuns: z.number().int().nonnegative(),
  consolidateRecommended: z.boolean(),
  reasons: z.array(z.string()).default([]),
  validated: z.boolean().nullable().default(null),
  validationWarnings: z.array(z.string()).default([]),
  workingTreeDirty: z.boolean().default(false),
  learnings: z.array(skillLearningEntrySchema).default([]),
});
export type SkillHealthSummaryDto = z.infer<typeof skillHealthSummarySchema>;

export const governanceThreadSpawnResultSchema = z.object({
  threadId: z.string(),
  projectId: z.string(),
  title: z.string(),
});
export type GovernanceThreadSpawnResultDto = z.infer<
  typeof governanceThreadSpawnResultSchema
>;

export const extractorProbeResultSchema = z.object({
  ok: z.boolean(),
  latencyMs: z.number().int().nonnegative(),
  providerId: z.string().nullable(),
  model: z.string().nullable(),
  output: z.string(),
  error: z.string().nullable(),
});
export type ExtractorProbeResultDto = z.infer<
  typeof extractorProbeResultSchema
>;

export const contextGatePreviewSchema = z.object({
  query: z.string(),
  constraints: z.array(memoryItemSchema),
  references: z.array(wikiPageSummarySchema),
  episodic: z.array(memoryItemSchema),
  totalHits: z.number().int().nonnegative(),
});
export type ContextGatePreviewDto = z.infer<typeof contextGatePreviewSchema>;

export const projectStorageUpdateResultSchema = z.object({
  project: projectSummarySchema,
  migratedItems: z.array(z.string()),
  skippedExisting: z.array(z.string()),
  attachedExistingStore: z.boolean(),
});
export type ProjectStorageUpdateResultDto = z.infer<
  typeof projectStorageUpdateResultSchema
>;

export const codeSymbolHitSchema = z.object({
  id: z.string(),
  name: z.string(),
  qualifiedName: z.string().nullable(),
  kind: z.string(),
  filePath: z.string(),
  startLine: z.number().int(),
  endLine: z.number().int(),
  score: z.number(),
  signature: z.string().nullable(),
  sourceRepo: z.string().optional(),
  sourceProjectKey: z.string().optional(),
  sourceWorktreeKey: z.string().optional(),
});
export type CodeSymbolHitDto = z.infer<typeof codeSymbolHitSchema>;

export const codeNeighborSchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.string(),
  filePath: z.string(),
  startLine: z.number().int(),
  edgeKind: z.string(),
});
export type CodeNeighborDto = z.infer<typeof codeNeighborSchema>;

export const codegraphOverviewSchema = z.object({
  indexed: z.boolean(),
  stats: z.object({
    files: z.number().int().nonnegative(),
    symbols: z.number().int().nonnegative(),
    edges: z.number().int().nonnegative(),
  }),
  kindCounts: z.array(
    z.object({
      kind: z.string(),
      count: z.number().int().nonnegative(),
    }),
  ),
  hubs: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      qualifiedName: z.string(),
      kind: z.string(),
      filePath: z.string(),
      startLine: z.number().int(),
      endLine: z.number().int(),
      callers: z.number().int().nonnegative(),
      sourceRepo: z.string().optional(),
      sourceWorktreeKey: z.string().optional(),
    }),
  ),
  files: z.array(
    z.object({
      path: z.string(),
      language: z.string(),
      symbols: z.number().int().nonnegative(),
      sourceRepo: z.string().optional(),
    }),
  ),
  fileEdges: z.array(
    z.object({
      from: z.string(),
      to: z.string(),
      weight: z.number().int().nonnegative(),
    }),
  ),
});
export type CodeGraphOverviewDto = z.infer<typeof codegraphOverviewSchema>;

export const captureRecordSchema = z.object({
  id: z.string(),
  projectKey: z.string(),
  worktreeKey: z.string().nullable(),
  threadId: z.string(),
  threadTitle: z.string().nullable(),
  trigger: z.enum(["thread.idle", "thread.archived", "manual"]),
  dirtyFilesCount: z.number().int().nonnegative(),
  summary: z.string(),
  extractedWithModel: z.boolean(),
  candidateCount: z.number().int().nonnegative(),
  createdAt: z.number(),
});
export type CaptureRecordDto = z.infer<typeof captureRecordSchema>;

export const upstreamCapabilitiesSchema = z.object({
  memory: z.boolean(),
  memoryConsolidate: z.boolean().default(false),
  wiki: z.boolean(),
  kb: z.boolean(),
  closeout: z.boolean(),
  workflowRuntime: z.boolean(),
  workflowSkills: z.boolean(),
  knowledgeLint: z.boolean(),
  knowledgeTelemetry: z.boolean().default(false),
  knowledgeExport: z.boolean().default(false),
  wikiChange: z.boolean().default(false),
  skillLearnings: z.boolean().default(false),
  codegraphEntrypointPresent: z.boolean(),
});
export type UpstreamCapabilitiesDto = z.infer<typeof upstreamCapabilitiesSchema>;

export const runtimeDiagnosticsSchema = z.object({
  upstreamName: z.string(),
  upstreamVersion: z.string(),
  upstreamCommit: z.string(),
  upstreamLoaded: z.boolean(),
  upstreamError: z.string().nullable(),
  upstreamCapabilities: upstreamCapabilitiesSchema.optional(),
  jiebaAvailable: z.boolean(),
  codegraphAvailable: z.boolean(),
  codegraphError: z.string().nullable(),
  pluginRoot: z.string(),
  storageRoot: z.string(),
});
export type EvolveRuntimeDiagnosticsDto = z.infer<typeof runtimeDiagnosticsSchema>;

export const closeoutModeSchema = z.enum([
  "capture_only",
  "threshold_model",
  "always_model",
]);
export type CloseoutMode = z.infer<typeof closeoutModeSchema>;

export const closeoutTriggerPolicySchema = z.enum([
  "terminal_only",
  "idle_and_terminal",
]);
export type CloseoutTriggerPolicy = z.infer<typeof closeoutTriggerPolicySchema>;

export const projectActivationModeSchema = z.enum([
  "all_except_excluded",
  "allowlist",
]);
export type ProjectActivationMode = z.infer<typeof projectActivationModeSchema>;

export const evolveSettingsSchema = z.object({
  closeoutMode: closeoutModeSchema,
  closeoutTriggerPolicy: closeoutTriggerPolicySchema.default("terminal_only"),
  autoCaptureOnIdle: z.boolean().default(false),
  autoSettleLowRiskMemories: z.boolean().default(false),
  batchCompareOnCloseout: z.boolean().default(true),
  autoConsolidateOnWrite: z.boolean().default(true),
  ignoreEphemeralWorkspaces: z.boolean().default(true),
  autoRouteTempWorkspaceCandidates: z.boolean().default(true),
  pendingCandidateTtlDays: z.number().int().min(0).max(365).default(14),
  maxCandidatesPerCloseout: z.number().int().min(1).max(15).default(5),
  contextBudgetChars: z.number().int().min(1000).max(28000),
  maxInjectedMemories: z.number().int().min(1).max(30),
  extractorProviderId: z.string().nullable(),
  extractorModel: z.string().nullable(),
  extractorReasoningLevel: z.string().nullable().default(null),
  activationMode: projectActivationModeSchema.default("all_except_excluded"),
  enabledProjectKeys: z.array(z.string()).default([]),
  disabledProjectKeys: z.array(z.string()).default([]),
});
export type EvolveSettingsDto = z.infer<typeof evolveSettingsSchema>;

export const backlogCleanupModeSchema = z.enum([
  "dedupe",
  "clear_idle",
  "expire_stale",
  "clear_all",
]);
export type BacklogCleanupMode = z.infer<typeof backlogCleanupModeSchema>;

export const backlogCleanupResultSchema = z.object({
  mode: backlogCleanupModeSchema,
  scannedCount: z.number().int().nonnegative(),
  rejectedCount: z.number().int().nonnegative(),
  keptCount: z.number().int().nonnegative(),
  dirtySnapshotCount: z.number().int().nonnegative(),
  idleNoiseCount: z.number().int().nonnegative(),
  duplicateCount: z.number().int().nonnegative(),
  staleExpiredCount: z.number().int().nonnegative().default(0),
  affectedProjects: z.array(z.string()),
});
export type BacklogCleanupResultDto = z.infer<typeof backlogCleanupResultSchema>;

export const federatedMemberSummarySchema = z.object({
  dirName: z.string(),
  memberProjectKey: z.string(),
  memberDisplayName: z.string(),
  effectiveRole: workspaceMemberRoleSchema,
  enabled: z.boolean(),
  injectedOverlayCount: z.number().int().nonnegative(),
});
export type FederatedMemberSummaryDto = z.infer<typeof federatedMemberSummarySchema>;

export const threadContextSnapshotSchema = z.object({
  threadId: z.string(),
  projectKey: z.string().nullable(),
  projectName: z.string().nullable(),
  projectEnabled: z.boolean().default(true),
  topology: workspaceTopologySchema.default("single-repo"),
  federatedMembers: z.array(federatedMemberSummarySchema).default([]),
  worktreeKey: z.string().nullable(),
  worktreePath: z.string().nullable(),
  worktreeBranch: z.string().nullable(),
  worktreeAlias: z.string().nullable().default(null),
  evolveRoot: z.string().nullable(),
  zeroIntrusionVerified: z.boolean(),
  injectedInstructions: z.string(),
  injectedChars: z.number().int().nonnegative(),
  budgetChars: z.number().int().positive().default(10_000),
  injectedSkills: z.array(z.string()),
  activeOverlays: z.array(ruleOverlaySchema),
  topConstraints: z.array(memoryItemSchema),
  pendingCandidates: z.number().int().nonnegative(),
  pendingCandidateItems: z.array(candidateItemSchema).default([]),
  recentCaptures: z.array(captureRecordSchema),
  boundSessionId: z.string().nullable(),
  codegraphStatus: z.string().nullable(),
});
export type ThreadContextSnapshotDto = z.infer<typeof threadContextSnapshotSchema>;
