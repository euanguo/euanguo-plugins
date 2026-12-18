import { z } from "zod";
import {
  ConditionPathSchema,
  ConditionSchema,
} from "./condition.ts";
import {
  GateTierSchema,
  HumanGateKindSchema,
  RepoScopePatternSchema,
  WorkspaceModeSchema,
} from "./domain-types.ts";
import {
  CapabilityProfileIdSchema,
  NodeIdSchema,
} from "./ids.ts";

/**
 * The five orthogonal node primitives and their helper shapes.
 *
 * Kept apart from `graph-ir.ts` so the graph/edge helpers and the node schemas
 * stay under the 500-line structural wall without weakening any type.
 */

export const HeterogeneityPolicySchema = z.strictObject({
  /** Node ids whose vendor must not be reused (e.g. the implementer's vendor). */
  excludeVendorOf: z.array(NodeIdSchema).max(16).optional(),
  /** Seats in a fan-out must use different vendors from one another. */
  heterogeneousSeats: z.boolean().optional(),
  mode: z.enum(["prefer", "require"]),
  respectQuotaPool: z.boolean(),
  onExhausted: z.enum(["fail_run", "degrade_and_record"]),
});

export type HeterogeneityPolicy = z.infer<typeof HeterogeneityPolicySchema>;

const NodeOutputSourceSchema = z.strictObject({
  kind: z.literal("node_output"),
  nodeId: NodeIdSchema,
  visit: z
    .union([
      z.literal("latest"),
      z.literal("first"),
      z.number().int().min(0).max(1000),
    ])
    .optional(),
  path: ConditionPathSchema.optional(),
});

const GitDiffBaseSchema = z.union([
  z.enum(["run_base", "last_checkpoint"]),
  z.strictObject({
    kind: z.literal("node_visit_snapshot"),
    nodeId: NodeIdSchema,
  }),
]);

export const InputSourceSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("run_input") }),
  NodeOutputSourceSchema,
  z.strictObject({
    kind: z.literal("artifact"),
    artifactKind: z
      .string()
      .regex(/^[a-z][a-z0-9_]{0,63}$/u, "artifact kind"),
    filter: z.enum(["open", "latest", "all"]).optional(),
    /** Blind review reads artifacts without the approving provenance. */
    blindStripProvenance: z.boolean().optional(),
  }),
  z.strictObject({
    kind: z.literal("git_diff"),
    base: GitDiffBaseSchema,
    mode: z.enum(["stat", "indexed", "inline"]),
  }),
  z.strictObject({
    kind: z.literal("openspec_read"),
    changeIdFrom: ConditionPathSchema,
  }),
]);

export type InputSource = z.infer<typeof InputSourceSchema>;

export const InputBindingSchema = z.strictObject({
  as: z.string().trim().min(1).max(64),
  source: InputSourceSchema,
});

export type InputBinding = z.infer<typeof InputBindingSchema>;

export const AgentCommitReducerSchema = z.enum([
  "review_verdict",
  "expand_wave_plan",
  "replan_slice",
  "record_decisions",
]);

export type AgentCommitReducer = z.infer<typeof AgentCommitReducerSchema>;

export const ThreadReuseSchema = z.strictObject({
  mode: z.enum(["fresh", "reuse_last_visit"]),
  maxReuses: z.number().int().min(0).max(8),
  maxDeltaBytes: z.number().int().min(0).max(16_000_000).optional(),
});

export const AgentNodeSpecSchema = z.strictObject({
  kind: z.literal("agent"),
  id: NodeIdSchema,
  label: z.string().trim().min(1).max(160),
  profile: CapabilityProfileIdSchema,
  heterogeneity: HeterogeneityPolicySchema.optional(),
  /** Only leaf skills: orchestration-class skills are rejected by policy. */
  skills: z.array(z.string().trim().min(1).max(200)).max(32),
  workspaceMode: WorkspaceModeSchema,
  /** Required non-empty for `scoped_inplace`; static globs only. */
  allowedScope: z.array(RepoScopePatternSchema).max(64).optional(),
  inputs: z.array(InputBindingSchema).max(32),
  instructions: z.string().trim().min(1).max(20_000),
  outputSchema: z.record(z.string(), z.unknown()).optional(),
  commitReducer: AgentCommitReducerSchema.optional(),
  threadReuse: ThreadReuseSchema.optional(),
  timeoutSec: z.number().int().positive().max(86_400).optional(),
  maxRetries: z.number().int().min(0).max(5).optional(),
});

export type AgentNodeSpec = z.infer<typeof AgentNodeSpecSchema>;

export const FanoutItemSourceSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("static"),
    entries: z.array(z.record(z.string(), z.unknown())).min(1).max(32),
  }),
  z.strictObject({
    kind: z.literal("from_output"),
    nodeId: NodeIdSchema,
    path: ConditionPathSchema,
  }),
]);

export type FanoutItemSource = z.infer<typeof FanoutItemSourceSchema>;

export const ChildScopeBindingSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("static_per_item"),
    /** One non-empty scope list per fan-out item, pairwise disjoint. */
    scopes: z
      .array(z.array(RepoScopePatternSchema).min(1).max(64))
      .min(1)
      .max(32),
  }),
  z.strictObject({
    /** Dynamic scopes are only safe behind isolated worktrees. */
    kind: z.literal("from_item_field"),
    field: ConditionPathSchema,
  }),
]);

export type ChildScopeBinding = z.infer<typeof ChildScopeBindingSchema>;

export const FanoutJoinPolicySchema = z.enum([
  "all",
  "quorum",
  "keep_worktrees",
  "merge_worktrees",
  "collect",
]);

export type FanoutJoinPolicy = z.infer<typeof FanoutJoinPolicySchema>;

export const FanoutChildSchema = AgentNodeSpecSchema.omit({
  id: true,
  workspaceMode: true,
  allowedScope: true,
  commitReducer: true,
});

export type FanoutChildSpec = z.infer<typeof FanoutChildSchema>;

export const PreMergeGuardSchema = z.strictObject({
  antiGoodhart: z.boolean(),
  scopeJudgeProfile: CapabilityProfileIdSchema.optional(),
});

export const FanoutNodeSpecSchema = z.strictObject({
  kind: z.literal("fanout"),
  id: NodeIdSchema,
  label: z.string().trim().min(1).max(160),
  items: FanoutItemSourceSchema,
  maxConcurrency: z.number().int().min(1).max(32),
  workspaceMode: z.enum(["worktree", "repo_tree_readonly", "scoped_inplace"]),
  /** Inject uncommitted work into opponents' worktrees without touching HEAD. */
  worktreeSeedMode: z.enum(["head", "working_tree_snapshot"]).optional(),
  childScopeBinding: ChildScopeBindingSchema.optional(),
  joinPolicy: FanoutJoinPolicySchema,
  quorumCount: z.number().int().min(1).max(32).optional(),
  preMergeGuard: PreMergeGuardSchema.optional(),
  mergeConflictStrategy: z
    .enum(["reverse_merge_self_heal", "fail_fast"])
    .optional(),
  commitReducer: z.literal("review_verdict").optional(),
  child: FanoutChildSchema,
});

export type FanoutNodeSpec = z.infer<typeof FanoutNodeSpecSchema>;

export const HostExecOperationSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    /** The only primitive that can satisfy the zero-gate delivery lock. */
    kind: z.literal("project_gates"),
    tier: GateTierSchema,
  }),
  z.strictObject({
    kind: z.literal("read_only_probes"),
    probesFrom: z.strictObject({
      nodeId: NodeIdSchema,
      path: ConditionPathSchema,
    }),
  }),
  z.strictObject({ kind: z.literal("git_checkpoint") }),
  z.strictObject({
    kind: z.literal("git_local_commit"),
    messageTemplate: z.string().trim().min(1).max(1000),
  }),
  z.strictObject({
    kind: z.literal("merge_selected_worktree"),
    /** An artifact path naming the winning fan-out item. */
    selectionFrom: z.strictObject({
      nodeId: NodeIdSchema,
      path: ConditionPathSchema,
    }),
  }),
  z.strictObject({
    kind: z.literal("cleanup_worktrees"),
    fromNodeId: NodeIdSchema,
  }),
  z.strictObject({
    kind: z.literal("anti_goodhart_guard"),
    base: z.enum(["run_base", "last_checkpoint"]),
    scopeFrom: ConditionPathSchema.optional(),
    justificationsFrom: ConditionPathSchema.optional(),
  }),
  z.strictObject({
    kind: z.literal("openspec_op"),
    op: z.enum(["validate", "archive"]),
    changeIdFrom: ConditionPathSchema,
  }),
]);

export type HostExecOperation = z.infer<typeof HostExecOperationSchema>;

export const HostExecNodeSpecSchema = z.strictObject({
  kind: z.literal("host_exec"),
  id: NodeIdSchema,
  label: z.string().trim().min(1).max(160),
  workspaceMode: z.enum(["repo_tree_readonly", "shared_checkout"]),
  executionMode: z.enum(["sync_rpc", "async_host_job"]).optional(),
  operation: HostExecOperationSchema,
  timeoutSec: z.number().int().positive().max(86_400).optional(),
  maxRetries: z.number().int().min(0).max(3).optional(),
});

export type HostExecNodeSpec = z.infer<typeof HostExecNodeSpecSchema>;

export { HumanGateKindSchema, type HumanGateKind } from "./domain-types.ts";

export const HumanGatePolicySchema = z.enum([
  "ui_only",
  "chat_or_ui",
  "auto_if",
]);

export type HumanGatePolicy = z.infer<typeof HumanGatePolicySchema>;

export const HumanGateNodeSpecSchema = z.strictObject({
  kind: z.literal("human_gate"),
  id: NodeIdSchema,
  label: z.string().trim().min(1).max(160),
  gateKind: HumanGateKindSchema,
  policy: HumanGatePolicySchema,
  autoIf: ConditionSchema.optional(),
  payloadInputs: z.array(InputBindingSchema).max(16),
  formSchema: z.record(z.string(), z.unknown()).optional(),
});

export type HumanGateNodeSpec = z.infer<typeof HumanGateNodeSpecSchema>;

export const RouterRouteSchema = z.strictObject({
  when: ConditionSchema,
  to: NodeIdSchema,
  isLoopBack: z.boolean().optional(),
  label: z.string().trim().min(1).max(120).optional(),
});

export type RouterRoute = z.infer<typeof RouterRouteSchema>;

export const RouterMaxVisitsPolicySchema = z.enum([
  "escalate_human_gate",
  "fail_run",
]);

export const RouterNodeSpecSchema = z.strictObject({
  kind: z.literal("router"),
  id: NodeIdSchema,
  label: z.string().trim().min(1).max(160),
  routes: z.array(RouterRouteSchema).min(1).max(32),
  defaultTo: NodeIdSchema,
  maxVisits: z.number().int().min(1).max(1000),
  onMaxVisits: RouterMaxVisitsPolicySchema,
});

export type RouterNodeSpec = z.infer<typeof RouterNodeSpecSchema>;

export const WorkflowNodeSpecSchema = z.discriminatedUnion("kind", [
  AgentNodeSpecSchema,
  FanoutNodeSpecSchema,
  HostExecNodeSpecSchema,
  HumanGateNodeSpecSchema,
  RouterNodeSpecSchema,
]);

export type WorkflowNodeSpec = z.infer<typeof WorkflowNodeSpecSchema>;

/** Nodes a structured authoring block may embed directly (routers are structural). */
export type StructuredLeafNodeSpec =
  | AgentNodeSpec
  | FanoutNodeSpec
  | HostExecNodeSpec
  | HumanGateNodeSpec;

