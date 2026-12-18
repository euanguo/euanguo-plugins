import { z } from "zod";
import {
  toRpcMethodName, type WorkflowActionDefinition, type WorkflowRpcContract,
} from "./action-types.ts";
import { PRESET_AND_RUN_ACTIONS } from "./contracts-presets.ts";
import { NODE_PACK_ACTIONS } from "./contracts-node-packs.ts";
import {
  ArtifactStatusSchema, ArtifactSummarySchema, CapabilityProfileSchema, RunStatusSchema,
} from "./domain-types.ts";
import {
  EffectivePolicySchema, GlobalPolicySchema, ProjectPolicySchema,
} from "./policy.ts";
import {
  CapabilityProfileIdSchema, NodeIdSchema, OpaqueIdSchema, RunIdSchema,
} from "./ids.ts";

/** Live BB discovery plus host-side gate detection, read-only from the UI. */
const Commands = z.array(z.string().trim().min(1).max(1000)).max(32);
const CatalogEnvironmentSchema = z.strictObject({
  id: z.string().min(1).max(120), name: z.string().min(1).max(240), path: z.string().min(1).max(4096),
  hostId: z.string().min(1).max(120), baseBranch: z.string().min(1).max(200).nullable(),
  status: z.string().min(1).max(60).nullable(),
});
const CatalogProjectSchema = z.strictObject({
  id: z.string().min(1).max(120), name: z.string().min(1).max(240),
  defaultPath: z.string().min(1).max(4096).nullable(),
  defaultHostId: z.string().min(1).max(120).nullable(),
  environments: z.array(CatalogEnvironmentSchema).max(200),
});
const CatalogModelSchema = z.strictObject({
  model: z.string().min(1).max(200), displayName: z.string().min(1).max(240), isDefault: z.boolean(),
  reasoningLevels: z.array(z.string().min(1).max(40)).max(16),
  defaultReasoningLevel: z.string().min(1).max(40).nullable(),
});
const CatalogProviderSchema = z.strictObject({
  id: z.string().min(1).max(120), name: z.string().min(1).max(240), available: z.boolean(),
  models: z.array(CatalogModelSchema).max(500),
});
const CATALOG_ACTIONS = {
  "catalog.list": {
    input: z.strictObject({
      projectId: z.string().trim().min(1).max(120).optional(),
      hostId: z.string().trim().min(1).max(120).optional(),
      repoPath: z.string().trim().min(1).max(4096).optional(),
      includeModels: z.boolean().optional(),
      includeSkills: z.boolean().optional(),
      includeOpenSpec: z.boolean().optional(),
      /** Drop verbose descriptions and reasoning levels to keep the payload small. */
      compact: z.boolean().optional() }),
    output: z.strictObject({
      projects: z.array(CatalogProjectSchema).max(500),
      providers: z.array(CatalogProviderSchema).max(200),
      skills: z.array(z.strictObject({
        name: z.string().min(1).max(200), description: z.string().max(4000).nullable(), isClassB: z.boolean() })).max(2000),
      openspecChanges: z.array(z.string().min(1).max(200)).max(512),
      openspecRoot: z.string().max(4096).nullable().optional() }),
    access: "read",
    cliPath: "workflow-harness catalog list",
    summary: "List live BB projects, environments, providers, models, skills, and OpenSpec changes." },
  "policy.detect_gates": {
    input: z.strictObject({
      repoPath: z.string().trim().min(1).max(4096),
      hostId: z.string().trim().min(1).max(120).optional() }),
    output: z.strictObject({
      fast: Commands, milestone: Commands, holdout: Commands,
      detectedFrom: z.array(z.string().min(1).max(120)).max(16) }),
    access: "read",
    cliPath: "workflow-harness policy detect-gates",
    summary: "Detect fast, milestone, and holdout gate commands from a repository." } } as const satisfies Readonly<Record<string, WorkflowActionDefinition>>;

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
  WorkflowActionAccess, WorkflowActionDefinition, WorkflowRpcContract, WorkflowRpcMethodContract,
} from "./action-types.ts";
export { toRpcMethodName } from "./action-types.ts";
export {
  GraphHashSchema, NodeExecutionSummarySchema, PolicyViolationSummarySchema, RunControlOutputSchema,
  RunStatusSummarySchema,
} from "./contracts-presets.ts";

const GATE_AND_ARTIFACT_ACTIONS = {
  "gate.approve": {
    input: z.strictObject({
      runId: RunIdSchema,
      nodeId: NodeIdSchema,
      visitIndex: z.number().int().nonnegative().optional(),
      note: z.string().trim().max(4000).optional() }),
    output: z.strictObject({
      gateId: OpaqueIdSchema,
      status: RunStatusSchema }),
    access: "ui_only_human",
    cliPath: "workflow-harness gate approve",
    summary: "Approve a human gate from the client." },
  "gate.reject": {
    input: z.strictObject({
      runId: RunIdSchema,
      nodeId: NodeIdSchema,
      visitIndex: z.number().int().nonnegative().optional(),
      note: z.string().trim().max(4000).optional() }),
    output: z.strictObject({
      gateId: OpaqueIdSchema,
      status: RunStatusSchema }),
    access: "ui_only_human",
    cliPath: "workflow-harness gate reject",
    summary: "Reject a human gate from the client." },
  "gate.answer": {
    input: z.strictObject({
      runId: RunIdSchema,
      nodeId: NodeIdSchema,
      visitIndex: z.number().int().nonnegative().optional(),
      answers: z.record(z.string(), z.unknown()) }),
    output: z.strictObject({
      gateId: OpaqueIdSchema,
      status: RunStatusSchema }),
    access: "ui_only_human",
    cliPath: "workflow-harness gate answer",
    summary: "Answer a clarification or input-form gate." },

  "artifact.list": {
    input: z.strictObject({
      runId: RunIdSchema,
      kind: z.string().trim().min(1).max(64).optional(),
      status: ArtifactStatusSchema.optional() }),
    output: z.strictObject({
      artifacts: z.array(ArtifactSummarySchema).max(1000) }),
    access: "read",
    cliPath: "workflow-harness artifact list",
    summary: "List artifacts produced by a run." },
  "artifact.read": {
    input: z.strictObject({
      runId: RunIdSchema,
      artifactId: OpaqueIdSchema }),
    output: z.strictObject({
      artifact: ArtifactSummarySchema.extend({ payload: z.unknown() }) }),
    access: "read",
    cliPath: "workflow-harness artifact read",
    summary: "Read one artifact payload." },
  "artifact.pin": {
    input: z.strictObject({
      runId: RunIdSchema,
      artifactId: OpaqueIdSchema,
      pinned: z.boolean() }),
    output: z.strictObject({
      artifactId: OpaqueIdSchema,
      status: ArtifactStatusSchema }),
    access: "operator",
    cliPath: "workflow-harness artifact pin",
    summary: "Pin or unpin an artifact against retention." },
  "artifact.waive": {
    input: z.strictObject({
      runId: RunIdSchema,
      artifactId: OpaqueIdSchema,
      reason: z.string().trim().min(1).max(4000) }),
    output: z.strictObject({
      artifactId: OpaqueIdSchema,
      status: ArtifactStatusSchema }),
    access: "ui_only_human",
    cliPath: "workflow-harness artifact waive",
    summary:
      "Waive a finding from the client; P0 waivers never happen in a thread." },

  "profile.list": {
    input: z.strictObject({}),
    output: z.strictObject({
      profiles: z.array(CapabilityProfileSchema).max(64) }),
    access: "read",
    cliPath: "workflow-harness profile list",
    summary: "List capability profiles and their model cascades." },
  "profile.upsert": {
    input: z.strictObject({ profile: CapabilityProfileSchema }),
    output: z.strictObject({ id: CapabilityProfileIdSchema }),
    access: "operator",
    cliPath: "workflow-harness profile upsert",
    summary: "Create or replace a capability profile." },
  "profile.reset_cooldown": {
    input: z.strictObject({
      profileId: CapabilityProfileIdSchema,
      poolKey: z.string().trim().min(1).max(120).optional() }),
    output: z.strictObject({ cleared: z.boolean() }),
    access: "operator",
    cliPath: "workflow-harness profile reset-cooldown",
    summary: "Clear a quota-pool cooldown for a profile." },

  "policy.get": {
    input: z.strictObject({
      projectId: z.string().trim().min(1).max(120).optional() }),
    output: z.strictObject({
      global: GlobalPolicySchema,
      project: ProjectPolicySchema.nullable(),
      effective: EffectivePolicySchema }),
    access: "read",
    cliPath: "workflow-harness policy get",
    summary: "Read global, project, and merged effective policy." },
  "policy.update": {
    input: z
      .strictObject({
        scope: z.enum(["global", "project"]).optional(),
        projectId: z.string().trim().min(1).max(120).optional(),
        project: ProjectPolicySchema.optional(),
        global: GlobalPolicySchema.optional() })
      .refine(
        (value) => {
          const wantsGlobal = value.scope === undefined
            ? value.global !== undefined
            : value.scope === "global";
          return wantsGlobal
            ? value.global !== undefined
            : value.projectId !== undefined && value.project !== undefined;
        },
        {
          message:
            "provide `global` for the global floor, or both `projectId` and `project` for a project overlay",
        },
      ),
    output: z.strictObject({ effective: EffectivePolicySchema }),
    access: "operator",
    cliPath: "workflow-harness policy update",
    summary: "Replace the global floor or a project policy overlay and return the merged result.",
  },
} as const satisfies Readonly<Record<string, WorkflowActionDefinition>>;

/** Every orthogonal action the plugin exposes, in one table. */
export const WORKFLOW_ACTIONS = {
  ...PRESET_AND_RUN_ACTIONS,
  ...NODE_PACK_ACTIONS,
  ...GATE_AND_ARTIFACT_ACTIONS,
  ...CATALOG_ACTIONS } as const satisfies Readonly<Record<string, WorkflowActionDefinition>>;

export type WorkflowActionName = keyof typeof WORKFLOW_ACTIONS;

export const WORKFLOW_ACTION_NAMES = Object.keys(
  WORKFLOW_ACTIONS,
) as readonly WorkflowActionName[];

/** The RPC surface, derived with zero schema duplication. */
export const workflowHarnessRpcContract: WorkflowRpcContract =
  Object.fromEntries(
    Object.entries(WORKFLOW_ACTIONS).map(([actionName, action]) => [
      toRpcMethodName(actionName),
      { input: action.input, output: action.output, experimental_description: action.summary }]),
  );

export const WORKFLOW_RPC_METHOD_NAMES = Object.keys(
  workflowHarnessRpcContract,
) as readonly string[];
