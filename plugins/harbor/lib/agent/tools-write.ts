/**
 * Consolidated reversible sidebar and thread organization tool (`harbor_sidebar_organize`).
 *
 * Supports both single targets and batch inputs with unified name-or-id
 * resolution across projects, groups, and workspaces, coalescing publishes
 * and index refreshes per batch. Manual list ordering is intentionally excluded.
 */

import { z } from "zod";
import type { AgentToolDeps } from "./actions.ts";
import { quoteName } from "./instructions.ts";
import {
  resolveEnvironmentTarget,
  resolveGroupTarget,
  resolveSidebarSelectors,
  resolveSingleProject,
} from "./resolve-targets.ts";
import type { AgentToolRegistry } from "./toolkit.ts";
import { executeThreadOrganizeAction } from "./tools-threads.ts";

const SIDEBAR_ORGANIZE_ACTIONS = [
  "project_rename",
  "project_set_group",
  "group_create",
  "group_rename",
  "workspace_set_alias",
  "thread_settle",
  "thread_snooze",
  "thread_pin",
  "thread_rename",
] as const;

export function registerWriteTools(
  registry: AgentToolRegistry,
  deps: AgentToolDeps,
): void {
  const projectLabel = (projectId: string): string =>
    deps.index()?.projects.find((project) => project.id === projectId)?.name ?? projectId;

  const groupLabel = (groupId: string | null): string => {
    if (groupId === null) return "Ungrouped";
    return deps.index()?.groups.find((group) => group.id === groupId)?.name ?? groupId;
  };

  registry.register({
    name: "harbor_sidebar_organize",
    description:
      "Organize Harbor sidebar items or tidy threads (single or batch, accepting names or ids): rename projects (project_id+name or renames), assign projects to groups or null (project_id+group_id or assignments), create groups (name or group_names), rename groups (group_id+name or renames), set/clear workspace aliases (environment_id+alias or aliases), settle/snooze/pin threads (thread_ids), or rename threads (thread_id+title or renames). Manual ordering cannot be modified here.",
    parameters: z.object({
      action: z
        .enum(SIDEBAR_ORGANIZE_ACTIONS)
        .describe("The organization action to perform."),
      project_id: z
        .string()
        .min(1)
        .optional()
        .describe("Project id or name (for single project_rename, project_set_group)."),
      group_id: z
        .string()
        .min(1)
        .nullable()
        .optional()
        .describe("Group id or name, or null for Ungrouped (for single project_set_group, group_rename)."),
      environment_id: z
        .string()
        .min(1)
        .optional()
        .describe("Worktree/environment id, alias, branch, or path (for single workspace_set_alias)."),
      name: z
        .string()
        .min(1)
        .max(120)
        .optional()
        .describe("Display name (for single project_rename, group_create, group_rename)."),
      alias: z
        .string()
        .nullable()
        .optional()
        .describe("Workspace display alias, or null to clear it (for single workspace_set_alias)."),
      thread_id: z
        .string()
        .min(1)
        .optional()
        .describe("Thread id to rename; omit for this thread (for single thread_rename)."),
      thread_ids: z
        .array(z.string().min(1))
        .min(1)
        .max(20)
        .optional()
        .describe("Thread ids up to 20; omit for this thread (for thread_settle, thread_snooze, thread_pin)."),
      assignments: z
        .array(
          z.object({
            project_id: z.string().min(1),
            group_id: z.string().min(1).nullable(),
          }),
        )
        .min(1)
        .max(20)
        .optional()
        .describe("Batch project-to-group assignments up to 20 (for project_set_group)."),
      aliases: z
        .array(
          z.object({
            environment_id: z.string().min(1),
            alias: z.string().nullable(),
          }),
        )
        .min(1)
        .max(20)
        .optional()
        .describe("Batch workspace alias updates up to 20 (for workspace_set_alias)."),
      group_names: z
        .array(z.string().min(1).max(120))
        .min(1)
        .max(20)
        .optional()
        .describe("Batch group names to create (for group_create)."),
      renames: z
        .array(
          z.object({
            id: z.string().min(1),
            name: z.string().min(1).max(200),
          }),
        )
        .min(1)
        .max(20)
        .optional()
        .describe("Batch {id, name} renames (accepts names or ids for project_rename and group_rename; ids for thread_rename)."),
      settled: z
        .boolean()
        .default(true)
        .describe("True to settle and archive; false to bring back (for thread_settle)."),
      until: z
        .string()
        .min(1)
        .nullable()
        .optional()
        .describe("ISO 8601 wake-up time, or null to unsnooze (for thread_snooze)."),
      pinned: z
        .boolean()
        .default(true)
        .describe("True to pin; false to unpin (for thread_pin)."),
      title: z
        .string()
        .min(1)
        .max(200)
        .optional()
        .describe("New thread title (for single thread_rename)."),
    }),
    async execute(params, context) {
      const { action } = params;
      switch (action) {
        case "project_rename": {
          const requested =
            params.renames ??
            (params.project_id !== undefined && params.name !== undefined
              ? [{ id: params.project_id, name: params.name }]
              : null);
          if (requested === null) {
            return "Provide project_id + name, or renames ([{id, name}]) for project_rename.";
          }
          const trimmedNames: string[] = [];
          for (const entry of requested) {
            const trimmed = entry.name.trim();
            if (trimmed.length === 0) return "Each project rename needs a non-empty name.";
            trimmedNames.push(trimmed);
          }
          const resolved = await resolveSidebarSelectors(
            deps,
            requested.map((entry) => entry.id),
            (index) => index.projects,
            (projects, asked) => {
              const match = resolveSingleProject(projects, asked);
              return "project" in match ? { match: match.project } : match;
            },
            (project) => project.id,
          );
          if (resolved.problems.length > 0) return resolved.problems.join("\n");

          const outcome = await deps.actions.renameProjects(
            resolved.ids.flatMap((projectId, i) => {
              const nextName = trimmedNames[i];
              return nextName === undefined ? [] : [{ projectId, name: nextName }];
            }),
          );
          if (outcome.renamed.length > 0) await deps.refreshIndex({ afterWrite: true });

          if (params.renames === undefined && requested.length === 1) {
            const renamedOne = outcome.renamed[0];
            if (renamedOne !== undefined && outcome.renamed.length === 1) {
              return `Renamed ${renamedOne.id} to ${quoteName(renamedOne.name)}.`;
            }
            const err = outcome.failed[0];
            return `bb would not rename ${resolved.ids[0]}: ${err?.message ?? "The project may be gone, or the name refused."}`;
          }

          return [
            ...outcome.renamed.map((item) => `- ${item.id} -> ${quoteName(item.name)}`),
            ...outcome.failed.map((item) => `- ${item.id}: failed (${item.message})`),
          ].join("\n");
        }

        case "project_set_group": {
          const requested =
            params.assignments ??
            (params.project_id !== undefined && params.group_id !== undefined
              ? [{ project_id: params.project_id, group_id: params.group_id }]
              : null);
          if (requested === null) {
            return "Provide project_id + group_id (or null for Ungrouped), or assignments for project_set_group.";
          }

          const resolvedProjects = await resolveSidebarSelectors(
            deps,
            requested.map((entry) => entry.project_id),
            (index) => index.projects,
            (projects, asked) => {
              const match = resolveSingleProject(projects, asked);
              return "project" in match ? { match: match.project } : match;
            },
            (project) => project.id,
          );
          if (resolvedProjects.problems.length > 0) return resolvedProjects.problems.join("\n");

          const nonNullGroups = requested
            .map((entry) => entry.group_id)
            .filter((groupId): groupId is string => groupId !== null);
          let resolvedGroupIds: string[] = [];
          if (nonNullGroups.length > 0) {
            const resolvedGroups = await resolveSidebarSelectors(
              deps,
              nonNullGroups,
              (index) => index.groups,
              (groups, asked) => {
                const match = resolveGroupTarget(groups, asked);
                return "group" in match ? { match: match.group } : match;
              },
              (group) => group.id,
            );
            if (resolvedGroups.problems.length > 0) return resolvedGroups.problems.join("\n");
            resolvedGroupIds = [...resolvedGroups.ids];
          }

          let groupCursor = 0;
          const mappedAssignments = requested.flatMap((entry, idx) => {
            const projectId = resolvedProjects.ids[idx];
            if (projectId === undefined) return [];
            const resolvedGroup = entry.group_id === null ? null : (resolvedGroupIds[groupCursor++] ?? null);
            return [{ projectId, groupId: resolvedGroup }];
          });

          const outcome = await deps.actions.assignProjectsToGroups(mappedAssignments);
          if (outcome.succeeded.length > 0) await deps.refreshIndex({ afterWrite: true });

          const singleItem = mappedAssignments[0];
          if (params.assignments === undefined && singleItem !== undefined && mappedAssignments.length === 1) {
            const label = projectLabel(singleItem.projectId);
            const where =
              singleItem.groupId === null ? "Ungrouped" : quoteName(groupLabel(singleItem.groupId));
            const firstFailure = outcome.failed[0];
            if (firstFailure !== undefined) {
              return `Could not file ${quoteName(label)}: ${firstFailure.message}`;
            }
            return outcome.succeeded.length === 1
              ? `Filed ${quoteName(label)} under ${where}.`
              : `${quoteName(label)} was already under ${where}; nothing changed.`;
          }

          return [
            ...outcome.succeeded.map((projectId) => {
              const groupId =
                mappedAssignments.find((a) => a.projectId === projectId)?.groupId ?? null;
              const where = groupId === null ? "Ungrouped" : quoteName(groupLabel(groupId));
              return `- ${quoteName(projectLabel(projectId))} (${projectId}) -> ${where}`;
            }),
            ...outcome.failed.map((f) => `- ${f.id}: failed (${f.message})`),
          ].join("\n");
        }

        case "group_create": {
          const requestedNames =
            params.group_names ??
            (params.name !== undefined ? [params.name] : null);
          if (requestedNames === null) {
            return "Provide name or group_names for group_create.";
          }
          const trimmedNames: string[] = [];
          for (const rawName of requestedNames) {
            const trimmed = rawName.trim();
            if (trimmed.length === 0) return "Group name cannot be empty.";
            trimmedNames.push(trimmed);
          }

          const outcome = await deps.actions.createGroups(
            trimmedNames.map((name) => ({ name })),
          );
          if (outcome.created.length > 0) await deps.refreshIndex({ afterWrite: true });

          if (params.group_names === undefined && trimmedNames.length === 1) {
            const created = outcome.created[0];
            const firstRequestedName = trimmedNames[0] ?? "";
            if (created === undefined) {
              return `Could not create a group named ${quoteName(firstRequestedName)}. ${outcome.failed[0]?.message ?? "The name may be invalid, or the group limit may be reached."}`;
            }
            return `Created group ${created.id} ${quoteName(created.name)}.`;
          }

          return [
            ...outcome.created.map((group) => `- Created ${group.id} ${quoteName(group.name)}`),
            ...outcome.failed.map((f) => `- ${quoteName(f.id)}: failed (${f.message})`),
          ].join("\n");
        }

        case "group_rename": {
          const requested =
            params.renames ??
            (typeof params.group_id === "string" && params.group_id.length > 0 && params.name !== undefined
              ? [{ id: params.group_id, name: params.name }]
              : null);
          if (requested === null) {
            return "Provide group_id + name, or renames ([{id, name}]) for group_rename.";
          }
          const trimmedNames: string[] = [];
          for (const entry of requested) {
            const trimmed = entry.name.trim();
            if (trimmed.length === 0) return "Each group rename needs a non-empty name.";
            trimmedNames.push(trimmed);
          }
          const resolved = await resolveSidebarSelectors(
            deps,
            requested.map((entry) => entry.id),
            (index) => index.groups,
            (groups, asked) => {
              const match = resolveGroupTarget(groups, asked);
              return "group" in match ? { match: match.group } : match;
            },
            (group) => group.id,
          );
          if (resolved.problems.length > 0) return resolved.problems.join("\n");

          const previousNames = resolved.ids.map((id) => groupLabel(id));
          const outcome = await deps.actions.renameGroups(
            resolved.ids.flatMap((groupId, idx) => {
              const nextName = trimmedNames[idx];
              return nextName === undefined ? [] : [{ groupId, name: nextName }];
            }),
          );
          if (outcome.succeeded.length > 0) await deps.refreshIndex({ afterWrite: true });

          if (params.renames === undefined && requested.length === 1) {
            if (outcome.succeeded.length === 1) {
              return `Renamed ${quoteName(previousNames[0] ?? "")} to ${quoteName(trimmedNames[0] ?? "")}.`;
            }
            return `Could not rename group ${resolved.ids[0]}: ${outcome.failed[0]?.message ?? "it may have been deleted."}`;
          }

          return [
            ...outcome.succeeded.map((groupId) => {
              const idx = resolved.ids.indexOf(groupId);
              return `- ${groupId}: ${quoteName(previousNames[idx] ?? groupId)} -> ${quoteName(trimmedNames[idx] ?? "")}`;
            }),
            ...outcome.failed.map((f) => `- ${f.id}: failed (${f.message})`),
          ].join("\n");
        }

        case "workspace_set_alias": {
          const requested =
            params.aliases ??
            (params.environment_id !== undefined && params.alias !== undefined
              ? [{ environment_id: params.environment_id, alias: params.alias }]
              : null);
          if (requested === null) {
            return "Provide environment_id + alias (or null to clear), or aliases for workspace_set_alias.";
          }
          const resolved = await resolveSidebarSelectors(
            deps,
            requested.map((entry) => entry.environment_id),
            (index) => Object.values(index.environments),
            (envs, asked) => {
              const match = resolveEnvironmentTarget(envs, asked);
              return "environment" in match ? { match: match.environment } : match;
            },
            (env) => env.id,
          );
          if (resolved.problems.length > 0) return resolved.problems.join("\n");

          const indexBefore = deps.index();
          const outcome = await deps.actions.setWorkspaceAliases(
            resolved.ids.flatMap((environmentId, idx) => {
              const item = requested[idx];
              return item === undefined ? [] : [{ environmentId, alias: item.alias }];
            }),
          );
          if (outcome.updated.length > 0) await deps.refreshIndex({ afterWrite: true });

          if (params.aliases === undefined && requested.length === 1) {
            const envId = resolved.ids[0] ?? "";
            const where = indexBefore?.environments[envId]?.path ?? envId;
            const firstFailure = outcome.failed[0];
            if (firstFailure !== undefined) {
              return `Could not update alias for ${where}: ${firstFailure.message}`;
            }
            const stored = outcome.updated[0]?.alias ?? null;
            return stored === null
              ? `Cleared the alias for ${where}; the row shows its branch again.`
              : `Set the alias for ${where} to ${quoteName(stored)}.`;
          }

          return [
            ...outcome.updated.map((item) =>
              item.alias === null
                ? `- ${item.environmentId}: cleared alias`
                : `- ${item.environmentId} -> ${quoteName(item.alias)}`,
            ),
            ...outcome.failed.map((f) => `- ${f.id}: failed (${f.message})`),
          ].join("\n");
        }

        case "thread_settle":
        case "thread_snooze":
        case "thread_pin":
        case "thread_rename":
          return executeThreadOrganizeAction(
            deps,
            {
              action,
              thread_id: params.thread_id,
              thread_ids: params.thread_ids,
              renames: params.renames,
              settled: params.settled,
              until: params.until,
              pinned: params.pinned,
              title: params.title,
            },
            context.threadId,
          );

        default: {
          const _exhaustive: never = action;
          return _exhaustive;
        }
      }
    },
  });
}
