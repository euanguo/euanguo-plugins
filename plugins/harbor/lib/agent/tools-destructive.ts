/**
 * Consolidated destructive administration tool (`harbor_admin_delete`).
 *
 * Every destructive action (`thread_delete`, `project_delete`, `group_delete`,
 * `worktree_remove`) enforces a strict two-step confirmation gate: Step 1
 * (`acknowledged: false`, default) performs a real read-only preview/survey and
 * issues an expiring preview token for threads and worktrees; Step 2
 * (`acknowledged: true`) executes single or batch deletions concurrently and
 * refreshes the materialized sidebar index.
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
import { confirmStepGate, type AgentToolRegistry } from "./toolkit.ts";

const ADMIN_DELETE_ACTIONS = [
  "thread_delete",
  "project_delete",
  "group_delete",
  "worktree_remove",
] as const;

function threadPreviewText(preview: {
  included: readonly { id: string; title: string; childCount: number }[];
  skipped: readonly { id: string; message: string }[];
  rootCount: number;
  childCount: number;
  totalThreadCount: number;
  token: string | null;
}): string {
  const lines = [
    `Deleting ${preview.rootCount} root thread${preview.rootCount === 1 ? "" : "s"} and ${preview.childCount} child thread${preview.childCount === 1 ? "" : "s"} (${preview.totalThreadCount} total, permanently):`,
    ...preview.included.map(
      (root) =>
        `- ${quoteName(root.title)} (${root.id})${root.childCount === 0 ? "" : ` — ${root.childCount} child threads`}`,
    ),
  ];
  if (preview.skipped.length > 0) {
    lines.push("Kept:", ...preview.skipped.map((root) => `- ${root.id}: ${root.message}`));
  }
  if (preview.token !== null) {
    lines.push(`Preview token: ${preview.token}`);
  }
  lines.push(
    preview.token === null
      ? "Nothing in this selection can be deleted, for the reasons above."
      : "Nothing has been deleted yet. Call again with acknowledged true and the preview_token to delete.",
  );
  return lines.join("\n");
}

const NON_OVERRIDABLE_SKIP_REASONS =
  /not a worktree|external directory|already gone|snapshot path could not be verified/i;

function worktreePreviewText(
  survey: {
    readonly items: readonly {
      readonly environmentId: string;
      readonly ok: boolean;
      readonly survey: {
        readonly path: string;
        readonly branch: string | null;
        readonly directoryExists: boolean;
      } | null;
      readonly dirty: boolean;
      readonly blockedReason: string | null;
      readonly error: string | null;
    }[];
    readonly previewToken: string | null;
  },
  deleteDirectory: boolean,
): string {
  const lines = [
    `Inspected ${survey.items.length} worktree${survey.items.length === 1 ? "" : "s"} (${deleteDirectory ? "will delete directory on disk when clean/forced" : "will release environment and keep directory"}):`,
  ];
  const hasDirty = survey.items.some((item) => item.ok && item.dirty);
  if (survey.previewToken !== null) {
    lines.push(`Preview token: ${survey.previewToken}`);
    lines.push(
      hasDirty
        ? "Nothing has been removed yet. Show this summary to the user, then call again with acknowledged true (and preview_token; pass force: true if dirty worktrees should also be removed)."
        : "Nothing has been removed yet. Call again with acknowledged true and preview_token to remove.",
    );
  }
  const compact = survey.items.length > 20;
  for (const item of survey.items) {
    const label = item.survey?.branch
      ? `${item.environmentId} (${quoteName(item.survey.branch)})`
      : item.environmentId;
    const dirNote =
      item.survey !== null && !item.survey.directoryExists ? " [dangling: directory gone]" : "";
    const status = !item.ok
      ? `inspect failed — ${item.error ?? "unavailable"}`
      : item.dirty
        ? `DIRTY (${item.blockedReason ?? "holds local work"})`
        : "clean";
    if (compact) {
      lines.push(
        `- ${label}${dirNote}: ${status}${item.survey?.path ? ` | ${item.survey.path}` : ""}`,
      );
    } else {
      lines.push(`- ${label}${dirNote}: ${status}`);
      if (item.survey?.path) {
        lines.push(`    path: ${item.survey.path}`);
      }
    }
  }
  if (survey.previewToken === null) {
    lines.push("None of these worktrees could be inspected safely. Nothing was removed.");
  }
  return lines.join("\n");
}

export function registerDestructiveTools(registry: AgentToolRegistry, deps: AgentToolDeps): void {
  registry.register({
    name: "harbor_admin_delete",
    description:
      "Permanently delete threads (thread_ids), a project (project_id, expected_name), groups (group_id or group_ids, accepts names or ids), or remove/release worktrees in single or batch (environment_id or environment_ids, accepts ids/aliases/branches/paths, plus delete_directory/force). Always runs in two steps: call with acknowledged false first to inspect/preview and get a preview_token, then call with acknowledged true.",
    parameters: z.object({
      action: z.enum(ADMIN_DELETE_ACTIONS).describe("The destructive action to run."),
      thread_ids: z
        .array(z.string().min(1))
        .min(1)
        .max(20)
        .optional()
        .describe("Root thread ids up to 20 (for thread_delete preview)."),
      project_id: z
        .string()
        .min(1)
        .optional()
        .describe("Project id or name from harbor_sidebar_map (for project_delete)."),
      expected_name: z
        .string()
        .min(1)
        .optional()
        .describe("The project's exact current name (for project_delete)."),
      group_id: z
        .string()
        .min(1)
        .optional()
        .describe("Group id or name (for single group_delete)."),
      group_ids: z
        .array(z.string().min(1))
        .min(1)
        .max(20)
        .optional()
        .describe("Group ids or names up to 20 (for batch group_delete)."),
      environment_id: z
        .string()
        .min(1)
        .optional()
        .describe("Worktree id, alias, branch, or path (for single worktree_remove)."),
      environment_ids: z
        .array(z.string().min(1))
        .min(1)
        .max(50)
        .optional()
        .describe("Worktree ids, aliases, branches, or paths up to 50 (for batch worktree_remove)."),
      delete_directory: z
        .boolean()
        .default(false)
        .describe("For worktree_remove: the directory is kept unless delete_directory is true."),
      force: z
        .boolean()
        .default(false)
        .describe("For worktree_remove: also remove dirty worktrees (uncommitted changes, unpushed commits, or live threads) when acknowledged is true."),
      preview_token: z
        .string()
        .min(1)
        .optional()
        .describe("Preview token returned by acknowledged: false (for thread_delete or worktree_remove) so confirmation uses the inspected plan without re-surveying."),
      acknowledged: z
        .boolean()
        .default(false)
        .describe("Set true only on a second call after showing the user the preview."),
    }),
    async execute(params, context) {
      const { action, acknowledged } = params;
      switch (action) {
        case "thread_delete": {
          if (!acknowledged && params.thread_ids === undefined) {
            return "thread_ids is required for thread_delete preview.";
          }
          if (acknowledged && params.thread_ids === undefined && params.preview_token === undefined) {
            return "Provide preview_token (or thread_ids) for thread_delete confirmation.";
          }
          const outcome = await deps.actions.deleteThreads({
            ...(params.thread_ids === undefined ? {} : { threadIds: params.thread_ids }),
            protectedThreadId: context.threadId,
            acknowledged,
            ...(params.preview_token === undefined ? {} : { previewToken: params.preview_token }),
          });
          if (outcome.result === null) return threadPreviewText(outcome.preview);
          const { deleted, skipped, failed } = outcome.result;
          return [
            `Deleted ${deleted.length} root thread${deleted.length === 1 ? "" : "s"}: ${deleted.join(", ") || "(none)"}.`,
            ...(skipped.length === 0
              ? []
              : [
                  `Kept ${skipped.length}: ${skipped.map((root) => `${root.id} (${root.message})`).join("; ")}.`,
                ]),
            ...(failed.length === 0
              ? []
              : [
                  `Failed ${failed.length}: ${failed.map((root) => `${root.id} (${root.message})`).join("; ")}.`,
                ]),
          ].join("\n");
        }

        case "project_delete": {
          if (params.project_id === undefined || params.expected_name === undefined) {
            return "project_id and expected_name are required for project_delete.";
          }
          const resolved = await resolveSidebarSelectors(
            deps,
            [params.project_id],
            (index) => index.projects,
            (projects, asked) => {
              const match = resolveSingleProject(projects, asked);
              return "project" in match ? { match: match.project } : match;
            },
            (project) => project.id,
          );
          if (resolved.problems.length > 0) return resolved.problems.join("\n");
          const projectId = resolved.ids[0] ?? params.project_id;
          const gate = confirmStepGate(
            acknowledged,
            `This would delete ${quoteName(params.expected_name)} (${projectId}) and every thread in it, permanently. Call again with acknowledged true and the same expected_name to proceed.`,
          );
          if (gate !== null) return gate;
          const removed = await deps.actions.removeProject(projectId, params.expected_name);
          if (!removed) {
            return `Did not delete ${projectId}: its name is not ${quoteName(params.expected_name)} any more, or it is gone. Re-read harbor_sidebar_map.`;
          }
          return `Deleted ${quoteName(params.expected_name)} (${projectId}) and its threads.`;
        }

        case "group_delete": {
          const rawSelectors =
            params.group_ids ?? (params.group_id !== undefined ? [params.group_id] : null);
          if (rawSelectors === null) {
            return "group_id or group_ids is required for group_delete.";
          }
          const resolved = await resolveSidebarSelectors(
            deps,
            rawSelectors,
            (index) => index.groups,
            (groups, asked) => {
              const match = resolveGroupTarget(groups, asked);
              return "group" in match ? { match: match.group } : match;
            },
            (group) => group.id,
          );
          if (resolved.problems.length > 0) return resolved.problems.join("\n");
          const groupIds = resolved.ids;
          const gate = confirmStepGate(
            acknowledged,
            groupIds.length === 1
              ? `This would delete the group ${groupIds[0]}; its projects fall back to Ungrouped. Call again with acknowledged true to proceed.`
              : `This would delete ${groupIds.length} groups (${groupIds.join(", ")}); their projects fall back to Ungrouped. Call again with acknowledged true to proceed.`,
          );
          if (gate !== null) return gate;
          const outcome = await deps.actions.deleteGroups(groupIds);
          if (outcome.deleted.length > 0) await deps.refreshIndex({ afterWrite: true });
          if (params.group_ids === undefined && groupIds.length === 1) {
            return outcome.deleted.length === 1
              ? `Deleted the group ${groupIds[0]}. Its projects are under Ungrouped now.`
              : `No group ${groupIds[0]}; the map may be stale.`;
          }
          return [
            `Deleted ${outcome.deleted.length} group${outcome.deleted.length === 1 ? "" : "s"}: ${outcome.deleted.join(", ") || "(none)"}.`,
            ...(outcome.notFound.length === 0
              ? []
              : [`Not found: ${outcome.notFound.join(", ")}.`]),
          ].join("\n");
        }

        case "worktree_remove": {
          const rawSelectors =
            params.environment_ids ??
            (params.environment_id !== undefined ? [params.environment_id] : []);
          if (!acknowledged && rawSelectors.length === 0) {
            return "environment_id or environment_ids is required for worktree_remove inspection.";
          }
          if (acknowledged && rawSelectors.length === 0 && params.preview_token === undefined) {
            return "Provide preview_token or environment_id/environment_ids for worktree_remove.";
          }

          let resolvedEnvIds: readonly string[] = [];
          if (rawSelectors.length > 0) {
            const resolved = await resolveSidebarSelectors(
              deps,
              rawSelectors,
              (index) => Object.values(index.environments),
              (envs, asked) => {
                const match = resolveEnvironmentTarget(envs, asked);
                return "environment" in match ? { match: match.environment } : match;
              },
              (env) => env.id,
            );
            if (resolved.problems.length > 0) return resolved.problems.join("\n");
            resolvedEnvIds = resolved.ids;
          }

          if (!acknowledged) {
            const surveyed = await deps.actions.surveyWorktrees(resolvedEnvIds);
            return worktreePreviewText(surveyed, params.delete_directory);
          }

          const outcome = await deps.actions.removeWorktrees({
            ...(resolvedEnvIds.length === 0 ? {} : { environmentIds: resolvedEnvIds }),
            deleteDirectory: params.delete_directory,
            force: params.force,
            acknowledged: true,
            ...(params.preview_token === undefined ? {} : { previewToken: params.preview_token }),
          });
          if (outcome.removedCount > 0) await deps.refreshIndex({ afterWrite: true });

          const lines = [
            `Worktree removal complete: ${outcome.removedCount} removed, ${outcome.skippedCount} skipped, ${outcome.failedCount} failed.`,
          ];
          for (const item of outcome.items) {
            if (item.status === "removed") {
              const dirNote =
                item.outcome?.directory === "removed"
                  ? "directory removed"
                  : "directory kept";
              lines.push(`- ${item.environmentId}: removed (${dirNote})`);
            } else if (item.status === "skipped") {
              const reason = item.reason ?? "holds local work";
              const hint = NON_OVERRIDABLE_SKIP_REASONS.test(reason)
                ? ""
                : "; pass force: true if you want to override";
              lines.push(`- ${item.environmentId}: skipped (${reason}${hint})`);
            } else {
              lines.push(`- ${item.environmentId}: failed (${item.reason ?? "removal error"})`);
            }
          }
          return lines.join("\n");
        }

        default: {
          const _exhaustive: never = action;
          return _exhaustive;
        }
      }
    },
  });
}
