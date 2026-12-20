import { z } from "zod";
import { defineAction, toRpcMethodName } from "./action-types.ts";
import { CommitOutputSchema, DetectedGatesSummarySchema, RESOURCE_ACTIONS } from "./contracts-resources.ts";
import {
  BlockingSeveritySchema, FindingSeveritySchema, FindingStateSchema, GateLedgerRecordSchema,
  GateTierSchema, GitObjectIdSchema, GitRefSchema, PhaseStatusSchema, ReasoningLevelSchema,
  ReviewRoundRecordSchema,
  SessionAuditSchema, SessionCommitRecordSchema, SessionEventRecordSchema,
  SessionPhaseViewSchema, SessionStatusSchema, SessionSummarySchema,
  SessionWorktreeRecordSchema, TierScopeSchema,
} from "./domain-types.ts";
import {
  CapabilityProfileIdSchema, PhaseIdSchema, PlaybookIdSchema, SessionIdSchema,
} from "./ids.ts";
import { PlaybookSpecSchema } from "./playbook.ts";

/** Single-source v2 action registry powering RPC, CLI, agent tools, and Wave-2 UI hooks. */

export { toRpcMethodName, type ActionAccess, type ActionSpec } from "./action-types.ts";

const TargetOverrideFields = {
  projectId: z.string().trim().min(1).max(160).optional(),
  projectKey: z.string().trim().min(1).max(160).optional(),
  hostId: z.string().trim().min(1).max(160).optional(),
  environmentId: z.string().trim().min(1).max(160).optional(),
  repoPath: z.string().trim().min(1).max(4096).optional(),
  baseBranch: z.string().trim().min(1).max(180).optional(),
  threadId: z.string().trim().min(1).max(160).optional(),
};

export const SessionDetailSchema = z.strictObject({
  session: SessionSummarySchema,
  phases: z.array(SessionPhaseViewSchema).max(32),
  playbook: PlaybookSpecSchema.nullable(),
  gateLedgers: z.array(GateLedgerRecordSchema).max(100),
  reviewRounds: z.array(ReviewRoundRecordSchema).max(64),
  findings: z.array(FindingStateSchema).max(512),
  worktrees: z.array(SessionWorktreeRecordSchema).max(64),
  commits: z.array(SessionCommitRecordSchema).max(128),
  events: z.array(SessionEventRecordSchema).max(200),
  audit: SessionAuditSchema,
  siblingActiveSessions: z.array(SessionSummarySchema).max(16).optional(),
});

export const WORKFLOW_ACTIONS = {
  "session.start": defineAction({
    input: z.strictObject({
      title: z.string().trim().min(1).max(200).optional(),
      task: z.string().trim().min(1).max(16_000),
      playbookId: PlaybookIdSchema.optional(),
      playbookScope: TierScopeSchema.optional(),
      phaseId: PhaseIdSchema.optional(),
      ...TargetOverrideFields,
    }),
    output: z.strictObject({
      session: SessionSummarySchema,
      routingSkill: z.string().nullable(),
      audit: SessionAuditSchema,
    }),
    access: "agent",
    retryable: false,
    summary: "Start or bind a workflow session with an optional playbook",
    cliPath: "workflow-harness session start",
    agentTool: "wh_session",
  }),
  "session.status": defineAction({
    input: z.strictObject({
      sessionId: SessionIdSchema.optional(),
      threadId: z.string().trim().min(1).max(160).optional(),
      repoPath: z.string().trim().min(1).max(4096).optional(),
    }),
    output: SessionDetailSchema,
    access: "agent",
    retryable: true,
    summary: "Inspect full session cockpit state and honest live git audit",
    cliPath: "workflow-harness session status",
    agentTool: "wh_session",
    cliPositional: (token) => ({ sessionId: token }),
  }),
  "session.list": defineAction({
    input: z.strictObject({
      projectId: z.string().trim().min(1).max(160).optional(),
      status: SessionStatusSchema.optional(),
      limit: z.number().int().min(1).max(200).optional(),
    }),
    output: z.strictObject({
      sessions: z.array(SessionSummarySchema).max(200),
      total: z.number().int().nonnegative(),
    }),
    access: "agent",
    retryable: true,
    summary: "List workflow sessions",
    cliPath: "workflow-harness session list",
    agentTool: "wh_session",
  }),
  "session.advance": defineAction({
    input: z.strictObject({
      sessionId: SessionIdSchema,
      phaseId: PhaseIdSchema,
      status: PhaseStatusSchema.optional(),
      note: z.string().trim().max(4000).optional(),
    }),
    output: z.strictObject({
      session: SessionSummarySchema,
      phases: z.array(SessionPhaseViewSchema).max(32),
      activePhaseGuidance: z.string().nullable(),
    }),
    access: "agent",
    retryable: false,
    summary: "Move, jump, skip, or revisit any playbook phase with a reason",
    cliPath: "workflow-harness session advance",
    agentTool: "wh_session",
    cliPositional: (token) => ({ sessionId: token }),
  }),
  "session.decision": defineAction({
    input: z.strictObject({
      sessionId: SessionIdSchema,
      key: z.string().trim().min(1).max(120),
      value: z.string().trim().min(1).max(4000),
      reason: z.string().trim().max(4000).optional(),
    }),
    output: z.strictObject({ session: SessionSummarySchema }),
    access: "agent",
    retryable: false,
    summary: "Record an explicit architecture or routing decision",
    cliPath: "workflow-harness session decision",
    agentTool: "wh_session",
    cliPositional: (token) => ({ sessionId: token }),
  }),
  "session.finish": defineAction({
    input: z.strictObject({
      sessionId: SessionIdSchema,
      status: z.enum(["completed", "abandoned", "paused"]),
      summary: z.string().trim().max(4000).optional(),
      cancelRunningGates: z.boolean().optional(),
    }),
    output: z.strictObject({
      session: SessionSummarySchema,
      audit: SessionAuditSchema,
      uncleanedWorktrees: z.array(SessionWorktreeRecordSchema).max(64).optional(),
      cancelledReviewRoundIds: z.array(z.string().max(96)).max(64).optional(),
      cancelledGateLedgerIds: z.array(z.string().max(96)).max(64).optional(),
      warnings: z.array(z.string().max(512)).max(32).optional(),
    }),
    access: "agent",
    retryable: false,
    summary: "Complete, pause, or abandon a session",
    cliPath: "workflow-harness session finish",
    agentTool: "wh_session",
    cliPositional: (token) => ({ sessionId: token }),
  }),
  "session.approve_signoff": defineAction({
    input: z.strictObject({
      sessionId: SessionIdSchema,
      note: z.string().trim().max(2000).optional(),
    }),
    output: z.strictObject({ session: SessionSummarySchema, audit: SessionAuditSchema }),
    access: "ui_only_human",
    retryable: false,
    summary: "Grant human UI delivery sign-off for a session",
    cliPath: "workflow-harness session approve-signoff",
    cliPositional: (token) => ({ sessionId: token }),
  }),
  "gate.run": defineAction({
    input: z.strictObject({
      sessionId: SessionIdSchema.optional(),
      tier: GateTierSchema,
      waitSec: z.number().int().min(1).max(60).optional(),
      timeoutSec: z.number().int().min(10).max(21_600).optional(),
      force: z.boolean().optional(),
      reuseIfFresh: z.boolean().optional(),
      ...TargetOverrideFields,
    }),
    output: z.strictObject({
      sessionId: SessionIdSchema,
      ledger: GateLedgerRecordSchema,
      waited: z.boolean(),
      reused: z.boolean().optional(),
    }),
    access: "agent",
    retryable: false,
    summary: "Run project gates with sync wait (<=60s) and async host-job handoff",
    cliPath: "workflow-harness gate run",
    agentTool: "wh_gate",
  }),
  "gate.status": defineAction({
    input: z.strictObject({
      sessionId: SessionIdSchema.optional(),
      ledgerId: z.string().trim().min(1).max(96).optional(),
      tier: GateTierSchema.optional(),
    }),
    output: z.strictObject({
      ledgers: z.array(GateLedgerRecordSchema).max(100),
      latest: GateLedgerRecordSchema.nullable(),
    }),
    access: "agent",
    retryable: true,
    summary: "Check gate ledger status and poll running background jobs",
    cliPath: "workflow-harness gate status",
    agentTool: "wh_gate",
    cliPositional: (token) => (token.startsWith("gate_") ? { ledgerId: token } : { sessionId: token }),
  }),
  "gate.cancel": defineAction({
    input: z.strictObject({
      sessionId: SessionIdSchema.optional(),
      ledgerId: z.string().trim().min(1).max(96),
      reason: z.string().trim().max(500).optional(),
    }),
    output: z.strictObject({
      sessionId: SessionIdSchema,
      ledger: GateLedgerRecordSchema,
      cancelled: z.boolean(),
    }),
    access: "agent",
    retryable: false,
    summary: "Cancel a running background gate job and kill its process group",
    cliPath: "workflow-harness gate cancel",
    cliPositional: (token) => ({ ledgerId: token }),
    agentTool: "wh_gate",
  }),
  "gate.detect": defineAction({
    input: z.strictObject({
      repoPath: z.string().trim().min(1).max(4096),
      projectId: z.string().trim().min(1).max(160).optional(),
      hostId: z.string().trim().min(1).max(160).optional(),
    }),
    output: DetectedGatesSummarySchema,
    access: "agent",
    retryable: true,
    summary: "Detect fast/milestone/holdout gate commands from repo metadata",
    cliPath: "workflow-harness gate detect",
    agentTool: "wh_gate",
  }),
  "review.start": defineAction({
    input: z.strictObject({
      sessionId: SessionIdSchema.optional(),
      seats: z.array(z.string().trim().min(1).max(120)).min(1).max(6).optional(),
      profile: CapabilityProfileIdSchema.optional(),
      model: z.string().trim().min(1).max(200).optional(),
      providerId: z.string().trim().min(1).max(120).optional(),
      reasoningLevel: ReasoningLevelSchema.optional(),
      diffBaseRef: GitRefSchema.optional(),
      minBlockingSeverity: BlockingSeveritySchema.optional(),
      heterogeneity: z.enum(["prefer", "require", "none"]).optional(),
      skills: z.array(z.string().trim().min(1).max(200)).max(16).optional(),
      instructions: z.string().trim().max(4000).optional(),
      softTimeoutMin: z.number().int().min(1).max(240).optional(),
      ...TargetOverrideFields,
    }),
    output: z.strictObject({
      sessionId: SessionIdSchema,
      round: ReviewRoundRecordSchema,
    }),
    access: "agent",
    retryable: false,
    summary: "Spawn heterogeneous read-only blind review seats",
    cliPath: "workflow-harness review start",
    agentTool: "wh_review",
  }),
  "review.status": defineAction({
    input: z.strictObject({
      sessionId: SessionIdSchema.optional(),
      roundId: z.string().trim().min(1).max(96).optional(),
    }),
    output: z.strictObject({
      rounds: z.array(ReviewRoundRecordSchema).max(64),
      latest: ReviewRoundRecordSchema.nullable(),
    }),
    access: "agent",
    retryable: true,
    summary: "Check review round and seat status",
    cliPath: "workflow-harness review status",
    agentTool: "wh_review",
    cliPositional: (token) => (token.startsWith("rev_") ? { roundId: token } : { sessionId: token }),
  }),
  "review.cancel": defineAction({
    input: z.strictObject({
      sessionId: SessionIdSchema.optional(),
      roundId: z.string().trim().min(1).max(96),
      reason: z.string().trim().max(2000).optional(),
    }),
    output: z.strictObject({ round: ReviewRoundRecordSchema }),
    access: "agent",
    retryable: false,
    summary: "Cancel a running blind-review round and stop active seats",
    cliPath: "workflow-harness review cancel",
    agentTool: "wh_review",
    cliPositional: (token) => ({ roundId: token }),
  }),
  "review.findings": defineAction({
    input: z.strictObject({
      sessionId: SessionIdSchema,
      findingKey: z.string().trim().min(1).max(128).optional(),
      status: z.enum(["open", "waived", "closed", "all"]).optional(),
      severity: FindingSeveritySchema.optional(),
      limit: z.number().int().min(1).max(200).optional(),
      offset: z.number().int().min(0).max(10_000).optional(),
    }),
    output: z.strictObject({
      findings: z.array(FindingStateSchema).max(512),
      total: z.number().int().nonnegative(),
      openP0: z.number().int().nonnegative(),
      openP1: z.number().int().nonnegative(),
      openP2: z.number().int().nonnegative(),
      openP3: z.number().int().nonnegative(),
    }),
    access: "agent",
    retryable: true,
    summary: "List reduced findings for a session",
    cliPath: "workflow-harness review findings",
    agentTool: "wh_review",
    cliPositional: (token) => ({ sessionId: token }),
  }),
  "review.dispute": defineAction({
    input: z.strictObject({
      sessionId: SessionIdSchema,
      findingKey: z.string().trim().min(1).max(128),
      reason: z.string().trim().min(8).max(4000),
    }),
    output: z.strictObject({ finding: FindingStateSchema }),
    access: "agent",
    retryable: false,
    summary: "Open one evidence-backed dispute on a finding",
    cliPath: "workflow-harness review dispute",
    agentTool: "wh_review",
  }),
  "review.waive": defineAction({
    input: z.strictObject({
      sessionId: SessionIdSchema,
      findingKey: z.string().trim().min(1).max(128),
      reason: z.string().trim().min(8).max(4000),
    }),
    output: z.strictObject({ finding: FindingStateSchema }),
    access: "ui_only_human",
    retryable: false,
    summary: "Waive a finding (P0 waivers strictly require verified UI)",
    cliPath: "workflow-harness review waive",
  }),
  "workspace.checkpoint": defineAction({
    input: z.strictObject({
      sessionId: SessionIdSchema.optional(),
      label: z.string().trim().min(1).max(120).optional(),
      ...TargetOverrideFields,
    }),
    output: z.strictObject({ sessionId: SessionIdSchema, sha: GitObjectIdSchema }),
    access: "agent",
    retryable: false,
    summary: "Create a local rollback checkpoint commit object",
    cliPath: "workflow-harness workspace checkpoint",
    agentTool: "wh_workspace",
  }),
  "workspace.rollback": defineAction({
    input: z.strictObject({
      sessionId: SessionIdSchema,
      targetSha: GitObjectIdSchema.optional(),
    }),
    output: z.strictObject({ headSha: GitObjectIdSchema }),
    access: "agent",
    retryable: false,
    summary: "Reset the session checkout to a checkpoint SHA",
    cliPath: "workflow-harness workspace rollback",
    agentTool: "wh_workspace",
  }),
  "workspace.worktree_create": defineAction({
    input: z.strictObject({
      sessionId: SessionIdSchema.optional(),
      label: z.string().trim().min(1).max(120),
      baseRef: z.string().trim().min(1).max(200).optional(),
      seedMode: z.enum(["head", "working_tree_snapshot"]).optional(),
      ...TargetOverrideFields,
    }),
    output: z.strictObject({ sessionId: SessionIdSchema, worktree: SessionWorktreeRecordSchema }),
    access: "agent",
    retryable: false,
    summary: "Create an isolated plugin-managed git worktree",
    cliPath: "workflow-harness workspace worktree-create",
    agentTool: "wh_workspace",
  }),
  "workspace.worktree_merge": defineAction({
    input: z.strictObject({
      sessionId: SessionIdSchema,
      worktreeId: z.string().trim().min(1).max(96),
      message: z.string().trim().min(1).max(4000).optional(),
      strategy: z.enum(["reverse_merge_self_heal", "fail_fast"]).optional(),
    }),
    output: z.strictObject({
      merged: z.boolean(),
      headSha: GitObjectIdSchema.nullable(),
      conflicts: z.array(z.string()).max(1000),
      worktree: SessionWorktreeRecordSchema,
    }),
    access: "agent",
    retryable: false,
    summary: "Merge a managed worktree with pre/post Anti-Goodhart and protected-glob checks",
    cliPath: "workflow-harness workspace worktree-merge",
    agentTool: "wh_workspace",
  }),
  "workspace.worktree_cleanup": defineAction({
    input: z.strictObject({
      sessionId: SessionIdSchema,
      worktreeId: z.string().trim().min(1).max(96),
      deleteBranch: z.boolean().optional(),
    }),
    output: z.strictObject({ cleaned: z.boolean(), branchDeleted: z.boolean() }),
    access: "agent",
    retryable: false,
    summary: "Remove a managed worktree and optionally its branch",
    cliPath: "workflow-harness workspace worktree-cleanup",
    agentTool: "wh_workspace",
  }),
  "workspace.worktree_list": defineAction({
    input: z.strictObject({
      sessionId: SessionIdSchema.optional(),
      ...TargetOverrideFields,
    }),
    output: z.strictObject({
      sessionId: SessionIdSchema,
      worktrees: z.array(SessionWorktreeRecordSchema).max(64),
    }),
    access: "agent",
    retryable: true,
    summary: "List managed worktrees for a session",
    cliPath: "workflow-harness workspace worktree-list",
    agentTool: "wh_workspace",
  }),
  "workspace.commit": defineAction({
    input: z.strictObject({
      sessionId: SessionIdSchema.optional(),
      message: z.string().trim().min(1).max(4000),
      paths: z.array(z.string().trim().min(1).max(512)).max(256).optional(),
      requireGateTier: GateTierSchema.optional(),
      requireZeroBlockingFindings: z.boolean().optional(),
      ...TargetOverrideFields,
    }),
    output: CommitOutputSchema,
    access: "agent",
    retryable: false,
    summary: "Commit locally (no push) after gate fingerprint, protected-glob, and finding guards",
    cliPath: "workflow-harness workspace commit",
    agentTool: "wh_workspace",
  }),
  ...RESOURCE_ACTIONS,
} as const;

export type WorkflowActionName = keyof typeof WORKFLOW_ACTIONS;
export const WORKFLOW_ACTION_NAMES = Object.keys(WORKFLOW_ACTIONS) as readonly WorkflowActionName[];

export const workflowHarnessRpcContract = Object.fromEntries(
  WORKFLOW_ACTION_NAMES.map((name) => [
    toRpcMethodName(name),
    {
      input: WORKFLOW_ACTIONS[name].input,
      output: WORKFLOW_ACTIONS[name].output,
      experimental_retryable: WORKFLOW_ACTIONS[name].retryable,
      experimental_description: WORKFLOW_ACTIONS[name].summary,
    },
  ]),
) as {
  readonly [K in WorkflowActionName as `wh.${K}`]: {
    readonly input: (typeof WORKFLOW_ACTIONS)[K]["input"];
    readonly output: (typeof WORKFLOW_ACTIONS)[K]["output"];
    readonly experimental_retryable: (typeof WORKFLOW_ACTIONS)[K]["retryable"];
    readonly experimental_description: (typeof WORKFLOW_ACTIONS)[K]["summary"];
  };
};
