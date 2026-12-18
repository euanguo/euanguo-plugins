import { z } from "zod";
import {
  toRpcMethodName,
  type WorkflowActionDefinition,
  type WorkflowRpcContract,
} from "./action-types.ts";
import { PRESET_AND_RUN_ACTIONS } from "./contracts-presets.ts";
import {
  ArtifactStatusSchema,
  ArtifactSummarySchema,
  CapabilityProfileSchema,
  RunStatusSchema,
} from "./domain-types.ts";
import {
  EffectivePolicySchema,
  GlobalPolicySchema,
  ProjectPolicySchema,
} from "./policy.ts";
import {
  CapabilityProfileIdSchema,
  NodeIdSchema,
  OpaqueIdSchema,
  RunIdSchema,
} from "./ids.ts";

/**
 * Single-source action registry.
 *
 * Every operator, CLI, and UI capability is one entry with one input schema and
 * one output schema. `workflowHarnessRpcContract` is derived from this table, so
 * there is no second place to forget an action or drift a payload shape.
 *
 * The preset/run half lives in `contracts-presets.ts` and is merged here; the
 * result is still one exported registry.
 */

export type {
  WorkflowActionAccess,
  WorkflowActionDefinition,
  WorkflowRpcContract,
  WorkflowRpcMethodContract,
} from "./action-types.ts";
export { toRpcMethodName } from "./action-types.ts";
export {
  GraphHashSchema,
  NodeExecutionSummarySchema,
  PolicyViolationSummarySchema,
  RunControlOutputSchema,
  RunStatusSummarySchema,
} from "./contracts-presets.ts";

const GATE_AND_ARTIFACT_ACTIONS = {
  "gate.approve": {
    input: z.strictObject({
      runId: RunIdSchema,
      nodeId: NodeIdSchema,
      visitIndex: z.number().int().nonnegative().optional(),
      note: z.string().trim().max(4000).optional(),
    }),
    output: z.strictObject({
      gateId: OpaqueIdSchema,
      status: RunStatusSchema,
    }),
    access: "ui_only_human",
    cliPath: "workflow-harness gate approve",
    summary: "Approve a human gate from the client.",
  },
  "gate.reject": {
    input: z.strictObject({
      runId: RunIdSchema,
      nodeId: NodeIdSchema,
      visitIndex: z.number().int().nonnegative().optional(),
      note: z.string().trim().max(4000).optional(),
    }),
    output: z.strictObject({
      gateId: OpaqueIdSchema,
      status: RunStatusSchema,
    }),
    access: "ui_only_human",
    cliPath: "workflow-harness gate reject",
    summary: "Reject a human gate from the client.",
  },
  "gate.answer": {
    input: z.strictObject({
      runId: RunIdSchema,
      nodeId: NodeIdSchema,
      visitIndex: z.number().int().nonnegative().optional(),
      answers: z.record(z.string(), z.unknown()),
    }),
    output: z.strictObject({
      gateId: OpaqueIdSchema,
      status: RunStatusSchema,
    }),
    access: "ui_only_human",
    cliPath: "workflow-harness gate answer",
    summary: "Answer a clarification or input-form gate.",
  },

  "artifact.list": {
    input: z.strictObject({
      runId: RunIdSchema,
      kind: z.string().trim().min(1).max(64).optional(),
      status: ArtifactStatusSchema.optional(),
    }),
    output: z.strictObject({
      artifacts: z.array(ArtifactSummarySchema).max(1000),
    }),
    access: "read",
    cliPath: "workflow-harness artifact list",
    summary: "List artifacts produced by a run.",
  },
  "artifact.read": {
    input: z.strictObject({
      runId: RunIdSchema,
      artifactId: OpaqueIdSchema,
    }),
    output: z.strictObject({
      artifact: ArtifactSummarySchema.extend({ payload: z.unknown() }),
    }),
    access: "read",
    cliPath: "workflow-harness artifact read",
    summary: "Read one artifact payload.",
  },
  "artifact.pin": {
    input: z.strictObject({
      runId: RunIdSchema,
      artifactId: OpaqueIdSchema,
      pinned: z.boolean(),
    }),
    output: z.strictObject({
      artifactId: OpaqueIdSchema,
      status: ArtifactStatusSchema,
    }),
    access: "operator",
    cliPath: "workflow-harness artifact pin",
    summary: "Pin or unpin an artifact against retention.",
  },
  "artifact.waive": {
    input: z.strictObject({
      runId: RunIdSchema,
      artifactId: OpaqueIdSchema,
      reason: z.string().trim().min(1).max(4000),
    }),
    output: z.strictObject({
      artifactId: OpaqueIdSchema,
      status: ArtifactStatusSchema,
    }),
    access: "ui_only_human",
    cliPath: "workflow-harness artifact waive",
    summary:
      "Waive a finding from the client; P0 waivers never happen in a thread.",
  },

  "profile.list": {
    input: z.strictObject({}),
    output: z.strictObject({
      profiles: z.array(CapabilityProfileSchema).max(64),
    }),
    access: "read",
    cliPath: "workflow-harness profile list",
    summary: "List capability profiles and their model cascades.",
  },
  "profile.upsert": {
    input: z.strictObject({ profile: CapabilityProfileSchema }),
    output: z.strictObject({ id: CapabilityProfileIdSchema }),
    access: "operator",
    cliPath: "workflow-harness profile upsert",
    summary: "Create or replace a capability profile.",
  },
  "profile.reset_cooldown": {
    input: z.strictObject({
      profileId: CapabilityProfileIdSchema,
      poolKey: z.string().trim().min(1).max(120).optional(),
    }),
    output: z.strictObject({ cleared: z.boolean() }),
    access: "operator",
    cliPath: "workflow-harness profile reset-cooldown",
    summary: "Clear a quota-pool cooldown for a profile.",
  },

  "policy.get": {
    input: z.strictObject({
      projectId: z.string().trim().min(1).max(120).optional(),
    }),
    output: z.strictObject({
      global: GlobalPolicySchema,
      project: ProjectPolicySchema.nullable(),
      effective: EffectivePolicySchema,
    }),
    access: "read",
    cliPath: "workflow-harness policy get",
    summary: "Read global, project, and merged effective policy.",
  },
  "policy.update": {
    input: z.strictObject({
      projectId: z.string().trim().min(1).max(120),
      project: ProjectPolicySchema,
    }),
    output: z.strictObject({ effective: EffectivePolicySchema }),
    access: "operator",
    cliPath: "workflow-harness policy update",
    summary: "Replace a project policy overlay and return merge warnings.",
  },

  "migration.import_spec_harness": {
    input: z.strictObject({
      specHarnessDbPath: z.string().trim().min(1).max(4096).optional(),
      projectKey: z.string().trim().min(1).max(120).optional(),
      dryRun: z.boolean().optional(),
    }),
    output: z.strictObject({
      dryRun: z.boolean(),
      sourceFound: z.boolean(),
      importedProfiles: z.array(z.strictObject({
        id: z.string().min(1).max(48),
        label: z.string().min(1).max(120),
        candidates: z.array(z.string().min(1).max(340)).max(12),
      })).max(16),
      importedPolicies: z.array(z.strictObject({
        projectId: z.string().min(1).max(120),
        fast: z.array(z.string().min(1).max(1000)).max(32),
        milestone: z.array(z.string().min(1).max(1000)).max(32),
        holdout: z.array(z.string().min(1).max(1000)).max(32),
        protectedGlobs: z.array(z.string().min(1).max(512)).max(256),
      })).max(64),
      importedHoldoutsCount: z.number().int().nonnegative(),
      warnings: z.array(z.string().min(1).max(2000)).max(64),
    }),
    access: "operator",
    cliPath: "workflow-harness migrate-spec-harness",
    summary:
      "Read the legacy spec-harness SQLite DB read-only and import cascades, gates, holdouts, and protected globs (dry run by default).",
  },
} as const satisfies Readonly<Record<string, WorkflowActionDefinition>>;

/** Every orthogonal action the plugin exposes, in one table. */
export const WORKFLOW_ACTIONS = {
  ...PRESET_AND_RUN_ACTIONS,
  ...GATE_AND_ARTIFACT_ACTIONS,
} as const satisfies Readonly<Record<string, WorkflowActionDefinition>>;

export type WorkflowActionName = keyof typeof WORKFLOW_ACTIONS;

export const WORKFLOW_ACTION_NAMES = Object.keys(
  WORKFLOW_ACTIONS,
) as readonly WorkflowActionName[];

/** The RPC surface, derived with zero schema duplication. */
export const workflowHarnessRpcContract: WorkflowRpcContract =
  Object.fromEntries(
    Object.entries(WORKFLOW_ACTIONS).map(([actionName, action]) => [
      toRpcMethodName(actionName),
      {
        input: action.input,
        output: action.output,
        experimental_description: action.summary,
      },
    ]),
  );

export const WORKFLOW_RPC_METHOD_NAMES = Object.keys(
  workflowHarnessRpcContract,
) as readonly string[];
