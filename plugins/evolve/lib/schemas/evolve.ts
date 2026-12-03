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
  memoryCount: z.number().int().nonnegative(),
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

export const memoryItemSchema = z.object({
  id: z.string(),
  content: z.string(),
  type: z.string(),
  scene: z.string(),
  session: z.string(),
  priority: z.number(),
  status: z.enum(["active", "superseded", "archived"]),
  sourceMessageIds: z.array(z.string()),
  createdAt: z.string(),
  updatedAt: z.string(),
  version: z.number(),
  score: z.number().optional(),
});
export type MemoryItemDto = z.infer<typeof memoryItemSchema>;

export const candidateKindSchema = z.enum([
  "constraint",
  "decision",
  "pitfall",
  "preference",
  "fact",
  "workflow_issue",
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

export const wikiPageDetailSchema = wikiPageSummarySchema.extend({
  body: z.string(),
});
export type WikiPageDetailDto = z.infer<typeof wikiPageDetailSchema>;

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
  wiki: z.boolean(),
  kb: z.boolean(),
  closeout: z.boolean(),
  workflowRuntime: z.boolean(),
  workflowSkills: z.boolean(),
  knowledgeLint: z.boolean(),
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

export const projectActivationModeSchema = z.enum([
  "all_except_excluded",
  "allowlist",
]);
export type ProjectActivationMode = z.infer<typeof projectActivationModeSchema>;

export const evolveSettingsSchema = z.object({
  closeoutMode: closeoutModeSchema,
  autoCaptureOnIdle: z.boolean(),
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
  evolveRoot: z.string().nullable(),
  zeroIntrusionVerified: z.boolean(),
  injectedInstructions: z.string(),
  injectedChars: z.number().int().nonnegative(),
  injectedSkills: z.array(z.string()),
  activeOverlays: z.array(ruleOverlaySchema),
  topConstraints: z.array(memoryItemSchema),
  pendingCandidates: z.number().int().nonnegative(),
  recentCaptures: z.array(captureRecordSchema),
  boundSessionId: z.string().nullable(),
  codegraphStatus: z.string().nullable(),
});
export type ThreadContextSnapshotDto = z.infer<typeof threadContextSnapshotSchema>;
