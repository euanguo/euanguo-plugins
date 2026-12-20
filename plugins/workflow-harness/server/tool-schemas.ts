import { z } from "zod";
import {
  BlockingSeveritySchema, FindingSeveritySchema, GateTierSchema, PhaseStatusSchema,
  ReasoningLevelSchema, ReviewVerdictOutputSchema, SessionStatusSchema, TierScopeSchema,
} from "../lib/domain-types.ts";
import { GateCommandsSchema } from "../lib/policy-schema.ts";

/** Pure Zod input schemas for the 4+1 Agent-First tools. */

const FormatSchema = z.enum(["concise", "detailed"]).optional();
const TargetFields = {
  projectId: z.string().trim().min(1).max(160).optional(),
  repoPath: z.string().trim().min(1).max(4096).optional(),
};

export const whSessionToolSchema = z.strictObject({
  action: z.enum(["start", "status", "list", "advance", "decision", "finish", "catalog", "playbooks", "packs"]),
  sessionId: z.string().trim().min(1).max(64).optional(),
  title: z.string().trim().min(1).max(200).optional(),
  task: z.string().trim().min(1).max(16_000).optional(),
  playbookId: z.string().trim().min(1).max(64).optional(),
  playbookScope: TierScopeSchema.optional(),
  phaseId: z.string().trim().min(1).max(48).optional(),
  phaseStatus: PhaseStatusSchema.optional(),
  note: z.string().trim().max(4000).optional(),
  decisionKey: z.string().trim().min(1).max(120).optional(),
  decisionValue: z.string().trim().max(4000).optional(),
  finishStatus: z.enum(["completed", "abandoned", "paused"]).optional(),
  cancelRunningGates: z.boolean().optional(),
  sessionStatus: SessionStatusSchema.optional(),
  sections: z.array(z.enum(["projects", "providers", "skills", "openspec"])).max(4).optional(),
  query: z.string().trim().max(120).optional(),
  limit: z.number().int().min(1).max(100).optional(),
  format: FormatSchema,
  ...TargetFields,
});

export const whGateToolSchema = z.strictObject({
  action: z.enum(["run", "status", "cancel", "detect", "set_project_gates"]),
  sessionId: z.string().trim().min(1).max(64).optional(),
  ledgerId: z.string().trim().min(1).max(96).optional(),
  tier: GateTierSchema.optional(),
  waitSec: z.number().int().min(1).max(60).optional(),
  timeoutSec: z.number().int().min(10).max(21_600).optional(),
  force: z.boolean().optional(),
  reuseIfFresh: z.boolean().optional(),
  reason: z.string().trim().max(500).optional(),
  gates: GateCommandsSchema.optional(),
  format: FormatSchema,
  ...TargetFields,
});

export const whReviewToolSchema = z.strictObject({
  action: z.enum(["start", "status", "cancel", "findings", "dispute"]),
  sessionId: z.string().trim().min(1).max(64).optional(),
  roundId: z.string().trim().min(1).max(96).optional(),
  seats: z.array(z.string().trim().min(1).max(120)).min(1).max(6).optional(),
  profile: z.string().trim().min(1).max(48).optional(),
  model: z.string().trim().min(1).max(200).optional(),
  providerId: z.string().trim().min(1).max(120).optional(),
  reasoningLevel: ReasoningLevelSchema.optional(),
  diffBaseRef: z.string().trim().min(1).max(200).optional(),
  minBlockingSeverity: BlockingSeveritySchema.optional(),
  heterogeneity: z.enum(["prefer", "require", "none"]).optional(),
  skills: z.array(z.string().trim().min(1).max(200)).max(16).optional(),
  instructions: z.string().trim().max(4000).optional(),
  softTimeoutMin: z.number().int().min(1).max(240).optional(),
  statusFilter: z.enum(["open", "waived", "closed", "all"]).optional(),
  severity: FindingSeveritySchema.optional(),
  limit: z.number().int().min(1).max(200).optional(),
  offset: z.number().int().min(0).max(10_000).optional(),
  findingKey: z.string().trim().min(1).max(128).optional(),
  reason: z.string().trim().min(8).max(4000).optional(),
  format: FormatSchema,
  ...TargetFields,
});

export const whWorkspaceToolSchema = z.strictObject({
  action: z.enum(["checkpoint", "rollback", "worktree_create", "worktree_list", "worktree_merge", "worktree_cleanup", "commit"]),
  sessionId: z.string().trim().min(1).max(64).optional(),
  label: z.string().trim().min(1).max(120).optional(),
  targetSha: z.string().trim().min(7).max(64).optional(),
  worktreeId: z.string().trim().min(1).max(96).optional(),
  baseRef: z.string().trim().min(1).max(200).optional(),
  seedMode: z.enum(["head", "working_tree_snapshot"]).optional(),
  strategy: z.enum(["reverse_merge_self_heal", "fail_fast"]).optional(),
  deleteBranch: z.boolean().optional(),
  message: z.string().trim().min(1).max(4000).optional(),
  paths: z.array(z.string().trim().min(1).max(512)).max(256).optional(),
  requireGateTier: GateTierSchema.optional(),
  requireZeroBlockingFindings: z.boolean().optional(),
  format: FormatSchema,
  ...TargetFields,
});

export const whSubmitReviewToolSchema = z.strictObject({
  roundId: z.string().trim().min(1).max(96),
  seatKey: z.string().trim().min(1).max(64),
  fence: z.number().int().min(1),
  output: z.union([ReviewVerdictOutputSchema, z.looseObject({}), z.string().min(2)]),
});
