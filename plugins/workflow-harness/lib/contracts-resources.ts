import { z } from "zod";
import { defineAction } from "./action-types.ts";
import {
  AuditStatusSchema, CapabilityProfileSchema, GateTierSchema, GitObjectIdSchema, TierScopeSchema, WritableScopeSchema,
} from "./domain-types.ts";
import { CapabilityProfileIdSchema, PlaybookIdSchema, SkillPackIdSchema } from "./ids.ts";
import { PlaybookSpecSchema, PlaybookSummarySchema } from "./playbook.ts";
import { EffectivePolicySchema, GlobalPolicySchema, ProjectPolicySchema } from "./policy-schema.ts";
import { SkillPackSpecSchema, SkillPackSummarySchema } from "./skill-pack.ts";

/** Resource and catalog actions shared by RPC, CLI, and UI hooks. */

const LocationFields = {
  projectKey: z.string().trim().min(1).max(160).optional(),
  repoPath: z.string().trim().min(1).max(4096).optional(),
  hostId: z.string().trim().min(1).max(160).optional(),
};

export const PlaybookDetailSchema = PlaybookSummarySchema.extend({
  spec: PlaybookSpecSchema,
  sourcePath: z.string().max(4096).optional(),
});

export const SkillPackDetailSchema = SkillPackSummarySchema.extend({
  spec: SkillPackSpecSchema,
  sourcePath: z.string().max(4096).optional(),
});

export const CatalogEnvironmentSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  path: z.string().min(1),
  hostId: z.string().min(1),
  baseBranch: z.string().nullable(),
  status: z.string().nullable(),
});

export const CatalogProjectSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  defaultPath: z.string().nullable(),
  defaultHostId: z.string().nullable(),
  environments: z.array(CatalogEnvironmentSchema).max(200),
});

export const CatalogModelSchema = z.strictObject({
  model: z.string().min(1),
  displayName: z.string().min(1),
  isDefault: z.boolean(),
  reasoningLevels: z.array(z.string().min(1)).max(16),
  defaultReasoningLevel: z.string().nullable(),
});

export const CatalogProviderSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  available: z.boolean(),
  models: z.array(CatalogModelSchema).max(500),
});

export const CatalogSkillSchema = z.strictObject({
  name: z.string().min(1),
  description: z.string().nullable(),
  isClassB: z.boolean(),
});

export const RESOURCE_ACTIONS = {
  "playbook.list": defineAction({
    input: z.strictObject(LocationFields),
    output: z.strictObject({ playbooks: z.array(PlaybookSummarySchema).max(256) }),
    access: "agent",
    retryable: true,
    summary: "List resolved 4-tier playbooks",
    cliPath: "workflow-harness playbook list",
    agentTool: "wh_session",
  }),
  "playbook.get": defineAction({
    input: z.strictObject({ id: PlaybookIdSchema, scope: TierScopeSchema.optional(), ...LocationFields }),
    output: z.strictObject({ playbook: PlaybookDetailSchema }),
    access: "agent",
    retryable: true,
    summary: "Read one playbook definition",
    cliPath: "workflow-harness playbook get",
    agentTool: "wh_session",
    cliPositional: (token) => ({ id: token }),
  }),
  "playbook.save": defineAction({
    input: z.strictObject({
      id: PlaybookIdSchema,
      scope: WritableScopeSchema,
      spec: PlaybookSpecSchema,
      overwrite: z.boolean().optional(),
      ...LocationFields,
    }),
    output: z.strictObject({ id: PlaybookIdSchema, scope: WritableScopeSchema, savedAt: z.number().int() }),
    access: "agent",
    retryable: false,
    summary: "Save a playbook in a writable tier",
    cliPath: "workflow-harness playbook save",
  }),
  "playbook.delete": defineAction({
    input: z.strictObject({ id: PlaybookIdSchema, scope: WritableScopeSchema, ...LocationFields }),
    output: z.strictObject({ deleted: z.boolean() }),
    access: "agent",
    retryable: false,
    summary: "Delete a playbook from a writable tier",
    cliPath: "workflow-harness playbook delete",
    cliPositional: (token) => ({ id: token }),
  }),
  "skill_pack.list": defineAction({
    input: z.strictObject(LocationFields),
    output: z.strictObject({ packs: z.array(SkillPackSummarySchema).max(256) }),
    access: "agent",
    retryable: true,
    summary: "List resolved 4-tier skill packs",
    cliPath: "workflow-harness skill-pack list",
    agentTool: "wh_session",
  }),
  "skill_pack.get": defineAction({
    input: z.strictObject({ id: SkillPackIdSchema, scope: TierScopeSchema.optional(), ...LocationFields }),
    output: z.strictObject({ pack: SkillPackDetailSchema }),
    access: "agent",
    retryable: true,
    summary: "Read one skill pack definition",
    cliPath: "workflow-harness skill-pack get",
    agentTool: "wh_session",
    cliPositional: (token) => ({ id: token }),
  }),
  "skill_pack.save": defineAction({
    input: z.strictObject({
      id: SkillPackIdSchema,
      scope: WritableScopeSchema,
      spec: SkillPackSpecSchema,
      overwrite: z.boolean().optional(),
      ...LocationFields,
    }),
    output: z.strictObject({ id: SkillPackIdSchema, scope: WritableScopeSchema, savedAt: z.number().int() }),
    access: "agent",
    retryable: false,
    summary: "Save a skill pack in a writable tier",
    cliPath: "workflow-harness skill-pack save",
  }),
  "skill_pack.delete": defineAction({
    input: z.strictObject({ id: SkillPackIdSchema, scope: WritableScopeSchema, ...LocationFields }),
    output: z.strictObject({ deleted: z.boolean() }),
    access: "agent",
    retryable: false,
    summary: "Delete a skill pack from a writable tier",
    cliPath: "workflow-harness skill-pack delete",
    cliPositional: (token) => ({ id: token }),
  }),
  "profile.list": defineAction({
    input: z.strictObject({}),
    output: z.strictObject({ profiles: z.array(CapabilityProfileSchema).max(128) }),
    access: "agent",
    retryable: true,
    summary: "List capability profiles and model cascades",
    cliPath: "workflow-harness profile list",
    agentTool: "wh_session",
  }),
  "profile.upsert": defineAction({
    input: z.strictObject({ profile: CapabilityProfileSchema }),
    output: CapabilityProfileSchema,
    access: "agent",
    retryable: false,
    summary: "Create or update a capability profile",
    cliPath: "workflow-harness profile upsert",
  }),
  "profile.reset_cooldown": defineAction({
    input: z.strictObject({
      profileId: CapabilityProfileIdSchema,
      poolKey: z.string().trim().min(1).max(120).optional(),
    }),
    output: z.strictObject({ cleared: z.boolean(), removed: z.number().int().nonnegative() }),
    access: "agent",
    retryable: false,
    summary: "Clear cooldown entries for a profile or quota pool",
    cliPath: "workflow-harness profile reset-cooldown",
  }),
  "policy.get": defineAction({
    input: z.strictObject({ projectId: z.string().trim().min(1).max(160).optional() }),
    output: z.strictObject({
      global: GlobalPolicySchema,
      project: ProjectPolicySchema.nullable(),
      effective: EffectivePolicySchema,
    }),
    access: "agent",
    retryable: true,
    summary: "Read global floor, project overlay, and effective monotonic policy",
    cliPath: "workflow-harness policy get",
  }),
  "policy.update": defineAction({
    input: z.discriminatedUnion("scope", [
      z.strictObject({ scope: z.literal("global"), global: GlobalPolicySchema }),
      z.strictObject({
        scope: z.literal("project"),
        projectId: z.string().trim().min(1).max(160),
        project: ProjectPolicySchema,
      }),
    ]),
    output: z.strictObject({
      global: GlobalPolicySchema,
      project: ProjectPolicySchema.nullable(),
      effective: EffectivePolicySchema,
    }),
    access: "agent",
    retryable: false,
    summary: "Update project policy (global edits and allowRelaxation require verified UI)",
    cliPath: "workflow-harness policy update",
    agentTool: "wh_gate",
  }),
  "catalog.list": defineAction({
    input: z.strictObject({
      projectId: z.string().trim().min(1).max(160).optional(),
      hostId: z.string().trim().min(1).max(160).optional(),
      repoPath: z.string().trim().min(1).max(4096).optional(),
      includeModels: z.boolean().optional(),
      includeSkills: z.boolean().optional(),
      includeOpenSpec: z.boolean().optional(),
      sections: z.array(z.enum(["projects", "providers", "skills", "openspec"])).max(4).optional(),
      skillQuery: z.string().trim().max(120).optional(),
      compact: z.boolean().optional(),
    }),
    output: z.strictObject({
      projects: z.array(CatalogProjectSchema).max(500),
      providers: z.array(CatalogProviderSchema).max(200),
      skills: z.array(CatalogSkillSchema).max(2000),
      openspecChanges: z.array(z.string()).max(512),
      openspecRoot: z.string().nullable().optional(),
    }),
    access: "agent",
    retryable: true,
    summary: "Inspect live BB projects, providers, models, skills, and OpenSpec changes",
    cliPath: "workflow-harness session catalog",
    agentTool: "wh_session",
  }),
} as const;

export const DetectedGatesSummarySchema = z.strictObject({
  fast: z.array(z.string().max(1000)).max(32),
  milestone: z.array(z.string().max(1000)).max(32),
  holdout: z.array(z.string().max(1000)).max(32),
  detectedFrom: z.array(z.string().max(120)).max(32),
  configured: z.strictObject({
    fast: z.array(z.string().max(1000)).max(32),
    milestone: z.array(z.string().max(1000)).max(32),
    holdout: z.array(z.string().max(1000)).max(32),
  }).optional(),
});

export const CommitOutputSchema = z.strictObject({
  sha: GitObjectIdSchema,
  gateLedgerId: z.string().min(1).max(96),
  paths: z.array(z.string().max(512)).max(256),
  auditStatus: AuditStatusSchema,
  message: z.string().max(4000),
  warnings: z.array(z.string().max(512)).max(32).optional(),
});

export const GateTierRefSchema = GateTierSchema;
