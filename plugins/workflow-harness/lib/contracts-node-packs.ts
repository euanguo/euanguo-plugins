import { z } from "zod";
import type { WorkflowActionDefinition } from "./action-types.ts";
import { GraphHashSchema } from "./contracts-presets.ts";
import {
  EpochMsSchema, PresetScopeSchema, RunStatusSchema, WorkspaceModeSchema, WritablePresetScopeSchema,
} from "./domain-types.ts";
import { WorkflowGraphSchema } from "./graph-ir.ts";
import { CapabilityProfileIdSchema, NodeIdSchema, PresetIdSchema, RunIdSchema } from "./ids.ts";
import {
  NodePackExecutionModeSchema, NodePackNodeSchema, NodePackScopeSchema,
} from "./node-pack.ts";

/**
 * Node pack actions, kept in their own contract file so both the preset/run
 * table and this one stay well under the structural wall.
 *
 * `builtin` is readable but never writable, and `dynamic` does not exist here:
 * a pack always has one physical home.
 */

const LocationFields = {
  projectKey: z.string().trim().min(1).max(120).optional(),
  repoPath: z.string().trim().min(1).max(4096).optional(),
};

const SkillsSchema = z.array(z.string().trim().min(1).max(200)).max(32);
const TitleSchema = z.string().trim().min(1).max(120);

export const NodePackSummarySchema = z.strictObject({
  id: PresetIdSchema, title: TitleSchema,
  description: z.string().trim().max(400).optional(),
  scope: NodePackScopeSchema, executionMode: NodePackExecutionModeSchema,
  nodeKind: z.enum(["agent", "fanout"]),
  profile: CapabilityProfileIdSchema.nullable(),
  workspaceMode: WorkspaceModeSchema.nullable(),
  skillCount: z.number().int().nonnegative(), skills: SkillsSchema,
  /** The node itself, so a list read can power the canvas `(+)` menu. */
  node: NodePackNodeSchema });

export type NodePackSummary = z.infer<typeof NodePackSummarySchema>;

const FromPresetSchema = z.strictObject({
  presetId: PresetIdSchema, presetScope: PresetScopeSchema.optional(), nodeId: NodeIdSchema });

export const NODE_PACK_ACTIONS = {
  "node_pack.list": {
    input: z.strictObject({ scope: NodePackScopeSchema.optional(), ...LocationFields }),
    output: z.strictObject({ packs: z.array(NodePackSummarySchema).max(256) }),
    access: "read",
    cliPath: "workflow-harness node-pack list",
    summary: "List single-node skill packs across the four physical scopes." },
  "node_pack.get": {
    input: z.strictObject({ id: PresetIdSchema, scope: NodePackScopeSchema.optional(), ...LocationFields }),
    output: z.strictObject({
      pack: z.strictObject({
        id: PresetIdSchema, title: TitleSchema,
        description: z.string().trim().max(400).optional(),
        scope: NodePackScopeSchema, executionMode: NodePackExecutionModeSchema,
        node: NodePackNodeSchema }) }),
    access: "read",
    cliPath: "workflow-harness node-pack get",
    summary: "Read one node pack with its node, skills, and instructions." },
  "node_pack.save": {
    input: z.strictObject({
      id: PresetIdSchema, title: TitleSchema,
      description: z.string().trim().max(400).optional(),
      scope: WritablePresetScopeSchema, executionMode: NodePackExecutionModeSchema,
      node: NodePackNodeSchema, overwrite: z.boolean().optional(), ...LocationFields }),
    output: z.strictObject({ id: PresetIdSchema, scope: WritablePresetScopeSchema, savedAt: EpochMsSchema }),
    access: "operator",
    cliPath: "workflow-harness node-pack save",
    summary: "Write a single-node skill pack into a writable scope." },
  "node_pack.delete": {
    input: z.strictObject({ id: PresetIdSchema, scope: WritablePresetScopeSchema, ...LocationFields }),
    output: z.strictObject({ deleted: z.boolean() }),
    access: "operator",
    cliPath: "workflow-harness node-pack delete",
    summary: "Delete one node pack from a writable scope." },
  "node_pack.run": {
    input: z
      .strictObject({
        /** Stored pack id; omitted only when `fromPreset` supplies the node. */
        id: PresetIdSchema.optional(),
        scope: NodePackScopeSchema.optional(),
        /** Run one node lifted out of a workflow preset instead of a stored pack. */
        fromPreset: FromPresetSchema.optional(),
        projectId: z.string().trim().min(1).max(120).optional(),
        hostId: z.string().trim().min(1).max(120).optional(),
        environmentId: z.string().trim().min(1).max(120).nullable().optional(),
        environmentPath: z.string().trim().min(1).max(4096).optional(),
        baseBranch: z.string().trim().min(1).max(200).optional(),
        originThreadId: z.string().trim().min(1).max(120).nullable().optional(),
        title: z.string().trim().min(1).max(160).optional(),
        task: z.string().trim().min(1).max(20_000).optional(),
        runInput: z.record(z.string(), z.unknown()).optional(),
        ...LocationFields })
      .refine((value) => value.id !== undefined || value.fromPreset !== undefined, {
        message:
          "provide `id` for a stored node pack or `fromPreset` to lift one node out of a preset",
      }),
    output: z.strictObject({ runId: RunIdSchema, graphHash: GraphHashSchema, status: RunStatusSchema, graph: WorkflowGraphSchema }),
    access: "operator",
    cliPath: "workflow-harness node-pack run",
    summary: "Compile one node pack into a one-node graph and open it for approval." },
} as const satisfies Readonly<Record<string, WorkflowActionDefinition>>;
