import { z } from "zod";
import { WorkflowSpecSchema } from "./compile-spec.ts";
import type { WorkflowActionDefinition } from "./action-types.ts";
import {
  EpochMsSchema, GateTierSchema, GitObjectIdSchema, GitRefSchema, NodeExecStatusSchema, PresetScopeSchema,
  PresetSummarySchema, RunStatusSchema, Sha256HexSchema, WritablePresetScopeSchema,
} from "./domain-types.ts";
import { WorkflowGraphSchema } from "./graph-ir.ts";
import { SliceRewriteNoticeSchema } from "./graph-slice.ts";
import {
  NodeIdSchema, PresetIdSchema, RunIdSchema,
} from "./ids.ts";
/**
 * Preset and run actions. Merged into the single `WORKFLOW_ACTIONS` registry in
 * `contracts.ts`; every entry owns exactly one input and output schema.
 */
export const PolicyViolationSummarySchema = z.strictObject({
  code: z.string().min(1).max(120),
  message: z.string().min(1).max(4000),
  nodeIds: z.array(NodeIdSchema).max(128).optional(),
});
export const GraphHashSchema = Sha256HexSchema;
export const RunStatusSummarySchema = z.strictObject({
  runId: RunIdSchema,
  title: z.string().trim().min(1).max(160),
  status: RunStatusSchema,
  presetId: PresetIdSchema.nullable(),
  presetScope: PresetScopeSchema.nullable(),
  graphHash: GraphHashSchema,
  graphVersion: z.number().int().positive(),
  graph: WorkflowGraphSchema,
  originThreadId: z.string().min(1).max(120).nullable(),
  environmentPath: z.string().min(1).max(4096),
  runInput: z.record(z.string(), z.unknown()),
  /** The exact project, branch, and diff anchor the run froze (#P2-9). */
  projectId: z.string().min(1).max(120).optional(),
  baseBranch: z.string().min(1).max(200).optional(),
  baseSha: GitObjectIdSchema.nullable().optional(),
  createdAt: EpochMsSchema,
  updatedAt: EpochMsSchema,
});
/** Where a draft run should live; shared by `run.create` and `run.synthesize`. */
const RunTargetInputSchema = z.strictObject({
  projectId: z.string().trim().min(1).max(120).optional(),
  projectKey: z.string().trim().min(1).max(120).optional(),
  repoPath: z.string().trim().min(1).max(4096).optional(),
  environmentPath: z.string().trim().min(1).max(4096).optional(),
  environmentId: z.string().trim().min(1).max(120).nullable().optional(),
  hostId: z.string().trim().min(1).max(120).optional(),
  baseBranch: z.string().trim().min(1).max(200).optional(),
  originThreadId: z.string().trim().min(1).max(120).nullable().optional(),
  title: z.string().trim().min(1).max(160).optional(),
  runInput: z.record(z.string(), z.unknown()).optional(),
});
/** Gate tiers this graph needs but the policy cannot run (#P0-5). */
const MissingGateTiersSchema = z.array(GateTierSchema).max(3).optional();
export const NodeExecutionSummarySchema = z.strictObject({
  execId: z.string().min(1).max(160),
  nodeId: NodeIdSchema,
  status: NodeExecStatusSchema,
  visitIndex: z.number().int().nonnegative(),
  attempt: z.number().int().nonnegative(),
  parentExecId: z.string().min(1).max(160).nullable(),
  itemKey: z.string().min(1).max(120).nullable(),
  threadId: z.string().min(1).max(120).nullable(),
  providerId: z.string().min(1).max(120).nullable(),
  model: z.string().min(1).max(200).nullable(),
  vendorFamily: z.string().min(1).max(120).nullable(),
  quotaPoolKey: z.string().min(1).max(120).nullable(),
  fence: z.number().int().nonnegative(),
  error: z.string().max(4000).nullable(),
  outputSummary: z.string().max(4000).nullable(),
  startedAt: EpochMsSchema.nullable(),
  finishedAt: EpochMsSchema.nullable(),
});
export const RunControlOutputSchema = z.strictObject({
  status: RunStatusSchema,
});
export const PRESET_AND_RUN_ACTIONS = {
  "preset.list": {
    input: z.strictObject({
      scope: PresetScopeSchema.optional(),
      projectKey: z.string().trim().min(1).max(120).optional(),
      repoPath: z.string().trim().min(1).max(4096).optional() }),
    output: z.strictObject({
      presets: z.array(PresetSummarySchema).max(256) }),
    access: "read",
    cliPath: "workflow-harness preset list",
    summary: "List workflow presets across physical scopes." },
  "preset.get": {
    input: z.strictObject({
      id: PresetIdSchema,
      scope: PresetScopeSchema.optional(),
      projectKey: z.string().trim().min(1).max(120).optional(),
      repoPath: z.string().trim().min(1).max(4096).optional() }),
    output: z.strictObject({
      preset: z.strictObject({
        id: PresetIdSchema,
        title: z.string().trim().min(1).max(160),
        description: z.string().trim().max(2000).optional(),
        scope: PresetScopeSchema,
        spec: WorkflowSpecSchema,
        graph: WorkflowGraphSchema }) }),
    access: "read",
    cliPath: "workflow-harness preset get",
    summary: "Read one preset with its compiled graph." },
  "preset.save": {
    input: z.strictObject({
      id: PresetIdSchema,
      title: z.string().trim().min(1).max(160),
      description: z.string().trim().max(2000).optional(),
      scope: WritablePresetScopeSchema,
      spec: WorkflowSpecSchema,
      overwrite: z.boolean().optional(),
      projectKey: z.string().trim().min(1).max(120).optional(),
      repoPath: z.string().trim().min(1).max(4096).optional() }),
    output: z.strictObject({
      id: PresetIdSchema,
      scope: WritablePresetScopeSchema,
      savedAt: EpochMsSchema }),
    access: "operator",
    cliPath: "workflow-harness preset save",
    summary: "Write a preset into a writable scope." },
  "preset.delete": {
    input: z.strictObject({
      id: PresetIdSchema,
      scope: WritablePresetScopeSchema,
      projectKey: z.string().trim().min(1).max(120).optional(),
      repoPath: z.string().trim().min(1).max(4096).optional() }),
    output: z.strictObject({ deleted: z.boolean() }),
    access: "operator",
    cliPath: "workflow-harness preset delete",
    summary: "Delete one preset from a writable scope." },
  "preset.validate": {
    input: z.strictObject({
      graph: WorkflowGraphSchema,
      projectId: z.string().trim().min(1).max(120).optional() }),
    output: z.strictObject({
      ok: z.boolean(),
      violations: z.array(PolicyViolationSummarySchema).max(256),
      warnings: z.array(z.string().max(2000)).max(256) }),
    access: "read",
    cliPath: "workflow-harness preset validate",
    summary: "Run the full static policy proof on a graph." },
  "run.synthesize": {
    input: RunTargetInputSchema.extend({
      request: z.string().trim().min(1).max(20_000),
      spec: WorkflowSpecSchema.optional(),
      basePresetId: PresetIdSchema.optional(),
      basePresetScope: PresetScopeSchema.optional(),
      startFromNodeId: NodeIdSchema.optional(),
      diffBaseRef: GitRefSchema.optional() }),
    output: z.strictObject({
      runId: RunIdSchema,
      graph: WorkflowGraphSchema,
      graphHash: GraphHashSchema,
      violations: z.array(PolicyViolationSummarySchema).max(256),
      rewrites: z.array(SliceRewriteNoticeSchema).max(64).optional(),
      missingGateTiers: MissingGateTiersSchema }),
    access: "operator",
    cliPath: "workflow-harness run synthesize",
    summary: "Compile a real AI-synthesized spec or sliced preset draft awaiting approval." },
  "run.create": {
    input: RunTargetInputSchema.extend({
      presetId: PresetIdSchema,
      presetScope: PresetScopeSchema.optional(),
      startFromNodeId: NodeIdSchema.optional(),
      diffBaseRef: GitRefSchema.optional() }),
    output: z.strictObject({
      runId: RunIdSchema,
      graphHash: GraphHashSchema,
      status: RunStatusSchema,
      graph: WorkflowGraphSchema,
      rewrites: z.array(SliceRewriteNoticeSchema).max(64).optional(),
      requiresDiffBase: z.boolean().optional(),
      missingGateTiers: MissingGateTiersSchema }),
    access: "operator",
    cliPath: "workflow-harness run create",
    summary: "Create a draft run from one preset (full or sliced from startFromNodeId)." },
  "run.approve_graph": {
    input: z.strictObject({
      runId: RunIdSchema,
      graphHash: GraphHashSchema,
      editedGraph: WorkflowGraphSchema.optional() }),
    output: RunControlOutputSchema,
    access: "ui_only_human",
    cliPath: "workflow-harness run approve-graph",
    summary: "Approve the exact frozen graph hash from the client." },
  "run.start": {
    input: z.strictObject({ runId: RunIdSchema }),
    output: z.strictObject({
      runId: RunIdSchema,
      status: RunStatusSchema }),
    access: "operator",
    cliPath: "workflow-harness run start",
    summary: "Start an approved run and freeze its policy snapshot." },
  "run.status": {
    input: z.strictObject({ runId: RunIdSchema }),
    output: z.strictObject({
      run: RunStatusSummarySchema,
      nodes: z.array(NodeExecutionSummarySchema).max(256) }),
    access: "read",
    cliPath: "workflow-harness run status",
    summary: "Read one run and its node execution frontier." },
  "run.list": {
    input: z.strictObject({
      projectId: z.string().trim().min(1).max(120).optional(),
      status: RunStatusSchema.optional(),
      limit: z.number().int().min(1).max(100).optional() }),
    output: z.strictObject({
      runs: z.array(RunStatusSummarySchema).max(100) }),
    access: "read",
    cliPath: "workflow-harness run list",
    summary: "List recent runs, optionally filtered." },
  "run.pause": {
    input: z.strictObject({
      runId: RunIdSchema,
      reason: z.string().trim().max(2000).optional() }),
    output: RunControlOutputSchema,
    access: "operator",
    cliPath: "workflow-harness run pause",
    summary: "Pause scheduling after the current node settles." },
  "run.resume": { input: z.strictObject({ runId: RunIdSchema }), output: RunControlOutputSchema, access: "operator", cliPath: "workflow-harness run resume", summary: "Resume a paused run." },
  "run.cancel": {
    input: z.strictObject({
      runId: RunIdSchema,
      reason: z.string().trim().max(2000).optional() }),
    output: RunControlOutputSchema,
    access: "operator",
    cliPath: "workflow-harness run cancel",
    summary: "Cancel a run and fence late submissions." },
  "run.retry_node": {
    input: z.strictObject({
      runId: RunIdSchema,
      nodeId: NodeIdSchema,
      visitIndex: z.number().int().nonnegative().optional(),
      reason: z.string().trim().max(2000).optional() }),
    output: z.strictObject({
      accepted: z.boolean(),
      nodeExecId: z.string().min(1).max(120).nullable() }),
    access: "operator",
    cliPath: "workflow-harness run retry-node",
    summary: "Queue one fresh attempt for a failed node visit." },
  "run.rollback": {
    input: z.strictObject({
      runId: RunIdSchema,
      targetSha: GitObjectIdSchema.optional() }),
    output: z.strictObject({
      status: RunStatusSchema,
      headSha: GitObjectIdSchema.nullable() }),
    access: "operator",
    cliPath: "workflow-harness run rollback",
    summary: "Roll the checkout back through the MutationGate." } } as const satisfies Readonly<Record<string, WorkflowActionDefinition>>;
