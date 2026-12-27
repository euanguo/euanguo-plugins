/**
 * Consolidated domain-oriented RPC contract (23 procedures).
 *
 * Replaces 87 granular endpoints with domain dispatch actions while keeping
 * full Zod input/output validation on the server and zero runtime `zod` weight
 * in browser bundles (frontend uses `import type { harborRpcContract }`).
 */
import type {
  ExperimentalPluginRpcHandlerContext,
  PluginRpcHandlers,
} from "@get-bb/plugin-sdk";
import { z } from "zod";

import { DEFAULT_GROUP_ICON } from "../lib/domain/group-icons.ts";
import { defineRpcContract } from "../lib/schemas/rpc-contract.ts";
import {
  MAX_ARCHIVED_SHELF_ROWS,
  MAX_BATCH_WORKTREES,
  MAX_FEATURE_NAME_LENGTH,
  MAX_GROUPS,
  MAX_GROUP_NAME_LENGTH,
  MAX_PARK_NOTE_LENGTH,
  MAX_PARK_REASON_LENGTH,
  MAX_PRESETS,
  MAX_PRESET_NAME_LENGTH,
  MAX_PRESET_REPOS,
  MAX_PROJECT_COLOR_ROWS,
  MAX_PROJECT_ICON_ROWS,
} from "../lib/domain/constants.ts";
import {
  diffFileEntrySchema,
  featureBriefInputSchema,
  featureBriefSchema,
  featureDecisionInputSchema,
  featureDecisionSchema,
  featureDispatchPolicyInputSchema,
  featureDispatchPolicySchema,
  featureGitSummarySchema,
  featureHealthReportSchema,
  featureIdSchema,
  featureMemberSchema,
  featureMetaSchema,
  featureMetaSummarySchema,
  featureNameSchema,
  featurePresetRepoSchema,
  featurePresetSchema,
  featureRefInputSchema,
  featureRefLinkSchema,
  featureRefSchema,
  featureRepoRoleSchema,
  featureSchema,
  repoSpecInputSchema,
  repositoryResultSchema,
} from "../lib/schemas/feature.ts";
import {
  agentAccessTierSchema,
  appearancePatchSchema,
  appearanceSchema,
  nestMigrationApplyInputSchema,
  nestMigrationApplyResultSchema,
  nestMigrationPreviewSchema,
  organizationModeSchema,
  projectSortSchema,
  scopeStripModeSchema,
  sidebarModeSchema,
  threadSortSchema,
  worktreeSortSchema,
} from "../lib/schemas/settings.ts";
import {
  deleteSidebarPresetInputSchema,
  renameSidebarPresetInputSchema,
  saveSidebarPresetInputSchema,
  userSidebarPresetSchema,
} from "../lib/schemas/sidebar-preset.ts";
import {
  bulkDeleteFailedRootSchema,
  bulkDeleteIncludedRootSchema,
  bulkDeleteSkippedRootSchema,
  groupIconSchema,
  lifecycleRowSchema,
  orderItemsSchema,
  orderMapSchema,
  orderScopeIdSchema,
  orderWriteSchema,
  projectColorSchema,
  projectGroupSchema,
  projectIconEntrySchema,
  projectIdSchema,
  recoveryThreadRowSchema,
  selectedThreadIdsSchema,
  settledThreadRowSchema,
  storedProjectColorSchema,
  truncatedSchema,
} from "../lib/schemas/sidebar.ts";
import {
  batchRemoveWorktreesResultSchema,
  batchWorktreeSurveyItemSchema,
  repoFactsSchema,
  workspaceEnvironmentDescriptorSchema,
  workspaceHostDescriptorSchema,
  workspaceProjectDescriptorSchema,
  workspaceRemovalOutcomeSchema,
  worktreeRemovalPlanSchema,
  worktreeSurveySchema,
} from "../lib/schemas/workspace.ts";

export const BOOTSTRAP_SCOPES = [
  "appearance",
  "viewPreferences",
  "groups",
  "order",
  "pinned",
  "lifecycle",
  "settledThreads",
  "colors",
  "icons",
  "presets",
  "features",
  "nestMigration",
  "agentAccess",
] as const;

export const bootstrapScopeSchema = z.enum(BOOTSTRAP_SCOPES);
export type BootstrapScope = (typeof BOOTSTRAP_SCOPES)[number];

const viewPreferencesOutputSchema = z.object({
  projectSort: projectSortSchema,
  threadSort: threadSortSchema,
  worktreeSort: worktreeSortSchema,
  organizationMode: organizationModeSchema,
  sidebarMode: sidebarModeSchema,
  scopeStrip: scopeStripModeSchema,
});

const workspacePathsOutputSchema = z.object({
  truncated: truncatedSchema,
  environments: z.record(z.string(), workspaceEnvironmentDescriptorSchema),
  projects: z.record(z.string(), workspaceProjectDescriptorSchema),
  hosts: z.record(z.string(), workspaceHostDescriptorSchema).optional(),
  localHostId: z.string().nullable().optional(),
});

const featureSnapshotOutputSchema = z.object({
  features: z.array(featureSchema).readonly(),
  members: z.array(featureMemberSchema).readonly(),
  refLinks: z.array(featureRefLinkSchema).readonly(),
  adoptions: z.record(z.string(), z.string()),
  threadLinks: z.record(z.string(), z.string()).optional(),
  dispatchPolicies: z.record(z.string(), featureDispatchPolicySchema).optional(),
  homeProjects: z.record(z.string(), z.string()),
  featureProjectIds: z.array(z.string()).readonly(),
  meta: z.record(z.string(), featureMetaSummarySchema),
});

export const harborRpcContract = defineRpcContract({
  /** Unified cold-start & scoped delta read for all sidebar/config/feature slices. */
  getSidebarBootstrap: {
    input: z.object({
      scopes: z.array(bootstrapScopeSchema).max(BOOTSTRAP_SCOPES.length).optional(),
    }),
    output: z.object({
      appearance: appearanceSchema.optional(),
      viewPreferences: viewPreferencesOutputSchema.optional(),
      groups: z
        .object({
          groups: z.array(projectGroupSchema).readonly(),
          assignment: z.record(z.string(), z.string()),
        })
        .optional(),
      order: z
        .object({
          projects: orderMapSchema,
          families: orderMapSchema,
          workspaces: orderMapSchema,
          revision: z.number().int().nonnegative(),
        })
        .optional(),
      pinned: z
        .object({
          threadIds: z.array(z.string()).readonly(),
          truncated: z.boolean().optional(),
        })
        .optional(),
      lifecycle: z
        .object({ rows: z.array(lifecycleRowSchema).readonly() })
        .optional(),
      settledThreads: z
        .object({
          truncated: truncatedSchema,
          threads: z.array(settledThreadRowSchema).readonly(),
        })
        .optional(),
      colors: z
        .object({
          colors: z.array(storedProjectColorSchema).max(MAX_PROJECT_COLOR_ROWS).readonly(),
        })
        .optional(),
      icons: z
        .object({
          icons: z.array(projectIconEntrySchema).max(MAX_PROJECT_ICON_ROWS).readonly(),
        })
        .optional(),
      presets: z
        .object({ presets: z.array(userSidebarPresetSchema).readonly() })
        .optional(),
      features: featureSnapshotOutputSchema.optional(),
      nestMigration: nestMigrationPreviewSchema.optional(),
      agentAccess: z.object({ tier: agentAccessTierSchema }).optional(),
    }),
  },

  /** Single-call workspace paths + physical repository ownership facts. */
  getWorkspaceState: {
    input: z.object({
      refreshFacts: z.boolean().optional(),
    }),
    output: z.object({
      paths: workspacePathsOutputSchema,
      repoFacts: repoFactsSchema.extend({ truncated: truncatedSchema }),
    }),
  },

  setAppearance: {
    input: appearancePatchSchema,
    output: appearanceSchema,
  },

  setViewPreferences: {
    input: z.object({
      projectSort: projectSortSchema.optional(),
      threadSort: threadSortSchema.optional(),
      worktreeSort: worktreeSortSchema.optional(),
      organizationMode: organizationModeSchema.optional(),
      sidebarMode: sidebarModeSchema.optional(),
      scopeStrip: scopeStripModeSchema.optional(),
    }),
    output: viewPreferencesOutputSchema,
  },

  mutateProjectBadge: {
    input: z.discriminatedUnion("action", [
      z.object({
        action: z.literal("setColor"),
        projectId: projectIdSchema,
        color: projectColorSchema,
      }),
      z.object({ action: z.literal("resetColor"), projectId: projectIdSchema }),
      z.object({ action: z.literal("detectIcon"), projectId: projectIdSchema }),
      z.object({
        action: z.literal("detectIcons"),
        projectIds: z.array(projectIdSchema).min(1).max(200),
      }),
      z.object({ action: z.literal("refreshIcons") }),
    ]),
    output: z.object({
      color: storedProjectColorSchema.optional(),
      reset: z.boolean().optional(),
      iconEntry: projectIconEntrySchema.extend({ diagnostic: z.string().optional() }).optional(),
      iconEntries: z
        .array(projectIconEntrySchema.extend({ diagnostic: z.string().optional() }))
        .readonly()
        .optional(),
      refreshed: z.number().int().nonnegative().optional(),
      unchanged: z.number().int().nonnegative().optional(),
      diagnostics: z.array(z.string()).readonly().optional(),
    }),
  },

  mutateSidebarPreset: {
    input: z.discriminatedUnion("action", [
      z.object({ action: z.literal("save"), ...saveSidebarPresetInputSchema.shape }),
      z.object({ action: z.literal("rename"), ...renameSidebarPresetInputSchema.shape }),
      z.object({ action: z.literal("delete"), ...deleteSidebarPresetInputSchema.shape }),
    ]),
    output: z.object({
      preset: userSidebarPresetSchema.optional(),
      deleted: z.boolean().optional(),
      presets: z.array(userSidebarPresetSchema).readonly(),
    }),
  },

  nestMigration: {
    input: z.discriminatedUnion("action", [
      z.object({ action: z.literal("preview") }),
      z.object({ action: z.literal("apply"), ...nestMigrationApplyInputSchema.shape }),
      z.object({ action: z.literal("dismissTip") }),
    ]),
    output: z.object({
      preview: nestMigrationPreviewSchema.optional(),
      applyResult: nestMigrationApplyResultSchema.optional(),
      ok: z.boolean().optional(),
    }),
  },

  agentAccess: {
    input: z.discriminatedUnion("action", [
      z.object({ action: z.literal("get") }),
      z.object({ action: z.literal("set"), tier: agentAccessTierSchema }),
    ]),
    output: z.object({ tier: agentAccessTierSchema }),
  },

  mutateGroup: {
    input: z.discriminatedUnion("action", [
      z.object({
        action: z.literal("create"),
        name: z.string().trim().min(1).max(MAX_GROUP_NAME_LENGTH),
        icon: groupIconSchema.default(DEFAULT_GROUP_ICON),
      }),
      z.object({
        action: z.literal("rename"),
        groupId: z.string().trim().min(1),
        name: z.string().trim().min(1).max(MAX_GROUP_NAME_LENGTH),
        icon: groupIconSchema.optional(),
      }),
      z.object({ action: z.literal("delete"), groupId: z.string().trim().min(1) }),
      z.object({
        action: z.literal("assignProject"),
        projectId: projectIdSchema,
        groupId: z.string().trim().min(1).nullable(),
      }),
      z.object({
        action: z.literal("reorder"),
        groupIds: z.array(z.string().trim().min(1)).max(MAX_GROUPS),
      }),
    ]),
    output: z.object({
      ok: z.boolean().optional(),
      group: projectGroupSchema.optional(),
    }),
  },

  reorderSidebar: {
    input: z.discriminatedUnion("target", [
      z.object({
        target: z.literal("projects"),
        groupId: orderScopeIdSchema,
        projectIds: orderItemsSchema,
        baseRevision: z.number().int().nonnegative(),
      }),
      z.object({
        target: z.literal("families"),
        projectId: orderScopeIdSchema,
        rootIds: orderItemsSchema,
        baseRevision: z.number().int().nonnegative(),
      }),
      z.object({
        target: z.literal("workspaces"),
        projectId: orderScopeIdSchema,
        workspaceKeys: orderItemsSchema,
        baseRevision: z.number().int().nonnegative(),
      }),
      z.object({
        target: z.literal("pinned"),
        threadId: z.string().trim().min(1),
        previousThreadId: z.string().trim().min(1).nullable(),
        nextThreadId: z.string().trim().min(1).nullable(),
      }),
    ]),
    output: orderWriteSchema.or(z.object({ ok: z.boolean() })),
  },

  mutateProject: {
    input: z.discriminatedUnion("action", [
      z.object({
        action: z.literal("rename"),
        projectId: projectIdSchema,
        name: z.string().trim().min(1),
      }),
      z.object({
        action: z.literal("remove"),
        projectId: projectIdSchema,
        expectedName: z.string().trim().min(1),
      }),
    ]),
    output: z.object({
      name: z.string().optional(),
      ok: z.boolean().optional(),
    }),
  },

  renameEnvironment: {
    input: z.object({
      environmentId: z.string().trim().min(1),
      name: z.string().trim().min(1).max(120),
    }),
    output: z.object({ name: z.string().nullable() }),
  },

  mutateThreadLifecycle: {
    input: z.discriminatedUnion("action", [
      z.object({ action: z.literal("settle"), threadId: z.string().trim().min(1) }),
      z.object({ action: z.literal("unsettle"), threadId: z.string().trim().min(1) }),
      z.object({
        action: z.literal("snooze"),
        threadId: z.string().trim().min(1),
        snoozedUntil: z.number().int().positive(),
      }),
      z.object({ action: z.literal("unsnooze"), threadId: z.string().trim().min(1) }),
      z.object({
        action: z.literal("batchSettleIdle"),
        threadIds: z.array(z.string().trim().min(1)).min(1).max(100),
      }),
    ]),
    output: z.object({
      ok: z.boolean().optional(),
      archived: z.boolean().optional(),
      message: z.string().nullable().optional(),
      settled: z.array(z.string()).optional(),
      failed: z.array(z.object({ threadId: z.string(), message: z.string() })).optional(),
    }),
  },

  bulkDeleteThreads: {
    input: z.discriminatedUnion("action", [
      z.object({
        action: z.literal("preview"),
        threadIds: selectedThreadIdsSchema,
        protectedThreadId: z.string().trim().min(1).nullable(),
      }),
      z.object({
        action: z.literal("confirm"),
        token: z.string().trim().min(1).max(200),
      }),
    ]),
    output: z.object({
      token: z.string().nullable().optional(),
      expiresAt: z.number().int().positive().nullable().optional(),
      included: z.array(bulkDeleteIncludedRootSchema).optional(),
      skipped: z.array(bulkDeleteSkippedRootSchema),
      rootCount: z.number().int().nonnegative().optional(),
      childCount: z.number().int().nonnegative().optional(),
      totalThreadCount: z.number().int().nonnegative().optional(),
      deleted: z.array(z.string()).optional(),
      failed: z.array(bulkDeleteFailedRootSchema).optional(),
    }),
  },

  spawnThread: {
    input: z.object({ request: z.record(z.string(), z.unknown()) }),
    output: z.object({ threadId: z.string().nullable() }),
  },

  listThreadsForRecovery: {
    input: z.object({}),
    output: z.object({
      truncated: truncatedSchema,
      threads: z.array(recoveryThreadRowSchema).readonly(),
      projects: z
        .array(
          z.object({
            id: z.string(),
            name: z.string(),
            isPersonal: z.boolean(),
          }),
        )
        .readonly(),
    }),
  },

  listProjectArchivedThreads: {
    input: z.object({
      projectId: z.string().trim().min(1),
      ownershipMode: z.enum(["claimed", "filesystem"]).default("claimed"),
      projectIds: z.array(z.string().trim().min(1)).max(32).optional(),
      environmentIds: z.array(z.string().trim().min(1)).max(500).optional(),
      limit: z.number().int().positive().max(MAX_ARCHIVED_SHELF_ROWS),
    }),
    output: z.object({
      truncated: truncatedSchema,
      threads: z.array(recoveryThreadRowSchema).readonly(),
    }),
  },

  worktreeAction: {
    input: z.discriminatedUnion("action", [
      z.object({ action: z.literal("inspect"), environmentId: z.string().trim().min(1) }),
      z.object({
        action: z.literal("remove"),
        environmentId: z.string().trim().min(1),
        deleteDirectory: z.boolean(),
        acknowledged: z.boolean(),
        expectedDigest: z.string().min(1).nullable(),
      }),
      z.object({
        action: z.literal("batchSurvey"),
        environmentIds: z.array(z.string().trim().min(1)).max(MAX_BATCH_WORKTREES),
      }),
      z.object({
        action: z.literal("batchRemove"),
        environmentIds: z.array(z.string().trim().min(1)).max(MAX_BATCH_WORKTREES),
        deleteDirectory: z.boolean(),
        force: z.boolean().default(false),
      }),
      z.object({
        action: z.literal("activateOrphan"),
        hostId: z.string().trim().min(1),
        projectId: projectIdSchema,
        path: z.string().trim().min(1),
        branch: z.string().trim().min(1).nullable().optional(),
        prompt: z.string().trim().max(4000).optional(),
        title: z.string().trim().max(120).optional(),
      }),
    ]),
    output: z.union([
      z.object({
        survey: worktreeSurveySchema,
        plan: worktreeRemovalPlanSchema,
        digest: z.string(),
      }),
      workspaceRemovalOutcomeSchema,
      z.object({ items: z.array(batchWorktreeSurveyItemSchema) }),
      batchRemoveWorktreesResultSchema,
      z.object({
        environmentId: z.string().nullable(),
        threadId: z.string().nullable(),
      }),
    ]),
  },

  featureLifecycle: {
    input: z.discriminatedUnion("action", [
      z.object({
        action: z.literal("create"),
        name: z.string().trim().max(MAX_FEATURE_NAME_LENGTH).optional().default(""),
        slug: z.string().trim().nullable(),
        draft: z.boolean().optional(),
        baseBranch: z.string().trim().min(1).max(200).nullable().optional(),
        repositories: z
          .array(
            z.object({
              projectId: projectIdSchema,
              branch: z.string().trim().min(1).max(200).nullable(),
              role: featureRepoRoleSchema.optional(),
              baseBranch: z.string().trim().min(1).max(200).nullable().optional(),
            }),
          )
          .max(20),
      }),
      z.object({
        action: z.literal("materialize"),
        featureId: featureIdSchema,
        name: featureNameSchema.optional(),
        slug: z.string().trim().nullable().optional(),
      }),
      z.object({ action: z.literal("rename"), featureId: featureIdSchema, name: featureNameSchema }),
      z.object({
        action: z.literal("park"),
        featureId: featureIdSchema,
        reason: z.string().trim().max(MAX_PARK_REASON_LENGTH).nullable().optional(),
        note: z.string().trim().max(MAX_PARK_NOTE_LENGTH).nullable().optional(),
        wakeAt: z.number().int().positive().nullable().optional(),
        wakeOnActivity: z.boolean().optional(),
      }),
      z.object({ action: z.literal("unpark"), featureId: featureIdSchema }),
      z.object({
        action: z.literal("promote"),
        environmentId: z.string().trim().min(1),
        name: featureNameSchema,
        slug: z.string().trim().nullable().optional(),
        baseBranch: z.string().trim().min(1).max(200).nullable().optional(),
        additionalRepositories: z.array(repoSpecInputSchema).max(20).optional(),
      }),
      z.object({
        action: z.literal("inspectRemoval"),
        featureId: featureIdSchema,
        deletesBranches: z.boolean(),
      }),
      z.object({
        action: z.literal("adoptWorkspace"),
        environmentId: z.string().trim().min(1),
        featureId: featureIdSchema.nullable(),
      }),
      z.object({
        action: z.literal("finish"),
        featureId: featureIdSchema,
        acknowledged: z.boolean(),
      }),
      z.object({ action: z.literal("reopen"), featureId: featureIdSchema }),
      z.object({
        action: z.literal("delete"),
        featureId: featureIdSchema,
        acknowledged: z.boolean(),
        deleteBranches: z.boolean(),
      }),
    ]),
    output: z.union([
      z.object({
        feature: featureSchema,
        repositories: z.array(repositoryResultSchema).readonly(),
      }),
      z.object({
        feature: featureSchema,
        migratedFrom: z.string().nullable(),
        linkedThreadCount: z.number().int().nonnegative(),
      }),
      z.object({ ok: z.boolean() }),
      z.object({ feature: featureSchema }),
      z.object({
        feature: featureSchema,
        adoptedEnvironmentId: z.string(),
        repositories: z.array(repositoryResultSchema).readonly(),
      }),
      z.object({
        featureName: z.string(),
        rootPath: z.string().nullable(),
        repositories: z.array(z.string()),
        threadCount: z.number(),
        createdBranches: z.number(),
        warnings: z.array(z.string()),
        requiresConfirmation: z.boolean(),
      }),
      z.object({
        archivedThreads: z.number(),
        removedWorktrees: z.number(),
        leftovers: z.array(z.string()).readonly(),
      }),
      z.object({
        archivedThreads: z.number(),
        removedWorktrees: z.number(),
        leftovers: z.array(z.string()).readonly(),
        deletedBranches: z.number(),
        removedFolder: z.boolean(),
      }),
    ]),
  },

  featureRepos: {
    input: z.discriminatedUnion("action", [
      z.object({
        action: z.literal("plan"),
        featureId: featureIdSchema,
        repositories: z
          .array(
            z.object({
              projectId: projectIdSchema,
              branch: z.string().nullable(),
              role: featureRepoRoleSchema.optional(),
              baseBranch: z.string().trim().min(1).max(200).nullable().optional(),
            }),
          )
          .max(20),
      }),
      z.object({
        action: z.literal("add"),
        featureId: featureIdSchema,
        baseBranch: z.string().trim().min(1).max(200).nullable().optional(),
        repositories: z
          .array(
            z.object({
              projectId: projectIdSchema,
              branch: z.string().nullable(),
              role: featureRepoRoleSchema.optional(),
              baseBranch: z.string().trim().min(1).max(200).nullable().optional(),
            }),
          )
          .min(1)
          .max(20),
      }),
      z.object({
        action: z.literal("renameBranch"),
        featureId: featureIdSchema,
        directory: z.string().min(1),
        branch: z.string().trim().min(1).max(200),
      }),
      z.object({ action: z.literal("addRefRepo"), featureId: featureIdSchema, projectId: projectIdSchema }),
      z.object({ action: z.literal("removeRefRepo"), featureId: featureIdSchema, directory: z.string().trim().min(1) }),
      z.object({
        action: z.literal("upgradeRefRepo"),
        featureId: featureIdSchema,
        directory: z.string().trim().min(1),
        branch: z.string().trim().min(1).max(200).nullable().optional(),
        baseBranch: z.string().trim().min(1).max(200).nullable().optional(),
      }),
      z.object({
        action: z.literal("remove"),
        featureId: featureIdSchema,
        directory: z.string().min(1),
        force: z.boolean(),
      }),
    ]),
    output: z.union([
      z.object({
        plans: z
          .array(
            z.object({
              projectId: z.string(),
              repository: z.string(),
              branch: z.string(),
              path: z.string(),
              outcome: z.enum(["create", "reuse", "blocked"]),
              newBranch: z.boolean(),
              base: z.string().nullable(),
              reason: z.string().nullable(),
              role: featureRepoRoleSchema.optional(),
            }),
          )
          .readonly(),
      }),
      z.object({ results: z.array(repositoryResultSchema).readonly() }),
      z.object({ ok: z.boolean(), reason: z.string().nullable() }),
      z.object({ result: repositoryResultSchema }),
      z.object({ removed: z.boolean() }),
    ]),
  },

  featureThreads: {
    input: z.discriminatedUnion("action", [
      z.object({
        action: z.literal("link"),
        featureId: featureIdSchema,
        threadId: z.string().trim().min(1),
      }),
      z.object({
        action: z.literal("unlink"),
        threadId: z.string().trim().min(1),
      }),
      z.object({
        action: z.literal("dispatch"),
        featureId: featureIdSchema,
        directory: z.string().trim().min(1).nullable().optional(),
        prompt: z.string().trim().min(1).max(20_000),
        title: z.string().trim().min(1).max(200).nullable().optional(),
        parentThreadId: z.string().trim().min(1).nullable().optional(),
        providerId: z.string().trim().min(1).max(120).nullable().optional(),
        model: z.string().trim().min(1).max(200).nullable().optional(),
        reasoningLevel: z.string().trim().min(1).max(60).nullable().optional(),
        attachBrief: z.boolean().optional(),
      }),
      z.object({
        action: z.literal("setDispatchPolicy"),
        featureId: featureIdSchema,
        policy: featureDispatchPolicyInputSchema,
      }),
    ]),
    output: z.union([
      z.object({ ok: z.boolean() }),
      z.object({ threadId: z.string() }),
      z.object({ policy: featureDispatchPolicySchema }),
    ]),
  },

  featureMeta: {
    input: z.discriminatedUnion("action", [
      z.object({ action: z.literal("get"), featureId: featureIdSchema }),
      z.object({
        action: z.literal("updateBrief"),
        featureId: featureIdSchema,
        brief: featureBriefInputSchema,
      }),
      z.object({
        action: z.literal("addExternalLink"),
        featureId: featureIdSchema,
        ref: featureRefInputSchema,
      }),
      z.object({
        action: z.literal("removeExternalLink"),
        featureId: featureIdSchema,
        refId: z.string().min(1),
      }),
      z.object({ action: z.literal("addDecision"), ...featureDecisionInputSchema.shape }),
      z.object({
        action: z.literal("confirmDecision"),
        featureId: featureIdSchema,
        decisionId: z.string().min(1),
      }),
      z.object({
        action: z.literal("deleteDecisionDraft"),
        featureId: featureIdSchema,
        decisionId: z.string().min(1),
      }),
    ]),
    output: z.union([
      featureMetaSchema,
      z.object({ brief: featureBriefSchema }),
      z.object({ ref: featureRefSchema }),
      z.object({ decision: featureDecisionSchema }),
      z.object({ ok: z.boolean() }),
    ]),
  },

  featurePresets: {
    input: z.discriminatedUnion("action", [
      z.object({ action: z.literal("list") }),
      z.object({
        action: z.literal("save"),
        id: z.string().trim().min(1).nullable().optional(),
        name: z.string().trim().min(1).max(MAX_PRESET_NAME_LENGTH),
        baseBranch: z.string().trim().min(1).max(200).nullable().optional(),
        repos: z.array(featurePresetRepoSchema).max(MAX_PRESET_REPOS),
      }),
      z.object({ action: z.literal("delete"), id: z.string().trim().min(1) }),
      z.object({
        action: z.literal("importCodeWorkspace"),
        hostId: z.string().trim().min(1),
        filePath: z.string().trim().min(1),
      }),
    ]),
    output: z.union([
      z.object({ presets: z.array(featurePresetSchema).max(MAX_PRESETS).readonly() }),
      z.object({ preset: featurePresetSchema }),
      z.object({ removed: z.boolean() }),
      z.object({
        name: z.string(),
        matched: z
          .array(
            z.object({
              projectId: z.string(),
              projectName: z.string(),
              path: z.string(),
              name: z.string().nullable(),
            }),
          )
          .readonly(),
        unmatchedPaths: z.array(z.string()).readonly(),
      }),
    ]),
  },

  featureGit: {
    input: z.discriminatedUnion("action", [
      z.object({
        action: z.literal("status"),
        featureId: featureIdSchema,
        baseBranch: z.string().trim().min(1).max(200).nullable().optional(),
      }),
      z.object({
        action: z.literal("diff"),
        featureId: featureIdSchema,
        directory: z.string().trim().min(1),
        filePath: z.string().trim().min(1).nullable().optional(),
        includeUntracked: z.boolean().optional(),
      }),
      z.object({
        action: z.literal("push"),
        featureId: featureIdSchema,
        directory: z.string().trim().min(1),
      }),
      z.object({
        action: z.literal("health"),
        featureId: featureIdSchema,
        deletesBranches: z.boolean(),
      }),
    ]),
    output: z.union([
      featureGitSummarySchema,
      z.object({
        directory: z.string(),
        repository: z.string(),
        branch: z.string().nullable(),
        files: z.array(diffFileEntrySchema).readonly(),
      }),
      z.object({ status: z.literal("pushed"), branch: z.string().nullable() }),
      featureHealthReportSchema,
    ]),
  },
});

export type HarborRpcHandlers<Method extends keyof typeof harborRpcContract> = {
  [Key in Method]: (
    input: Parameters<PluginRpcHandlers<typeof harborRpcContract>[Key]>[0],
    context?: ExperimentalPluginRpcHandlerContext,
  ) => ReturnType<PluginRpcHandlers<typeof harborRpcContract>[Key]>;
};
