/**
 * Harbor Feature Cockpit agent tools: read-only multi-repo git status
 * (`harbor_feature_git_status`) and consolidated feature lifecycle management
 * (`harbor_feature_lifecycle`).
 */

import { z } from "zod";
import { mapConcurrent } from "../domain/concurrent.ts";
import type { FeatureGitSummary } from "../domain/feature-git.ts";
import { describeActionError } from "../domain/rpc-error.ts";
import { quoteName } from "./instructions.ts";
import { createPreviewTokenStore } from "./preview-tokens.ts";
import { resolveProjects } from "./resolve-targets.ts";
import type { AgentToolRegistry } from "./toolkit.ts";
import {
  describeFeatureOutcomes,
  resolveFeatureTarget,
  resolveFeatureTargets,
  type FeatureAgentPort,
} from "./tools-features.ts";

const FEATURE_LIFECYCLE_ACTIONS = [
  "create",
  "materialize",
  "rename",
  "finish",
  "park",
  "unpark",
  "reopen",
  "promote",
  "adopt",
  "link_thread",
  "unlink_thread",
  "delete",
] as const;

const repoBranchSpecSchema = z.object({
  folder: z.string().trim().min(1).describe("Member folder or repository name inside the feature."),
  branch: z.string().trim().min(1).max(200).describe("Target branch name for this repository."),
  upgrade_ref: z
    .boolean()
    .optional()
    .describe(
      "When the member is a read-only ref, upgrade it to a writable worktree on this branch (default true).",
    ),
  base_branch: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .describe("Optional base branch when upgrading a ref into a new worktree."),
});

interface FeatureRefTarget {
  readonly featureId: string;
  readonly name: string;
}

interface LifecyclePreviewPayload {
  readonly action: "finish" | "delete";
  readonly featureIds: readonly string[];
  readonly deleteBranches: boolean;
}

function formatMaterializedContinuityLines(input: {
  readonly oldRoot: string | null;
  readonly newRoot: string | null;
  readonly linkedThreadCount: number;
}): string[] {
  if (
    input.oldRoot === null ||
    input.newRoot === null ||
    input.oldRoot === input.newRoot
  ) {
    return [];
  }
  const linkedNote =
    input.linkedThreadCount > 0
      ? ` (${input.linkedThreadCount} existing draft thread${input.linkedThreadCount === 1 ? "" : "s"} auto-linked)`
      : "";
  return [
    `- Feature folder materialized: ${input.oldRoot} -> ${input.newRoot}${linkedNote}`,
    `- Continuity: if this thread is running in ${input.oldRoot}, call \`update_environment_directory\` with \`path: "${input.newRoot}"\` and finish this turn so the next turn starts in the materialized folder (or spawn implementation threads via \`harbor_thread_spawn\`).`,
  ];
}

function formatGitSummaryBlock(
  featureName: string,
  summary: FeatureGitSummary,
): string {
  if (summary.repos.length === 0) {
    return `Feature ${quoteName(featureName)} (${summary.featureId}) has no repositories attached.`;
  }
  const lines = summary.repos.map((repo) => {
    const roleTag = repo.role === "ref" ? "[ref read-only]" : `[${repo.role}]`;
    const branch = repo.branch ?? "detached";
    const delta = `+${repo.additions}/-${repo.deletions}`;
    const aheadBehind =
      repo.aheadCommits !== null || repo.behindCommits !== null
        ? ` (ahead ${repo.aheadCommits ?? 0}, behind ${repo.behindCommits ?? 0})`
        : "";
    const state = repo.clean
      ? "clean"
      : `${repo.changedFiles} changed, ${repo.untrackedFiles} untracked`;
    const sub =
      repo.submodules.length === 0
        ? ""
        : ` | submodules: ${repo.submodules.map((s) => `${s.name}${s.dirty ? "*" : ""}`).join(", ")}`;
    return `- ${repo.directory}/ ${roleTag} on ${branch}${aheadBehind}: ${state} (${delta})${sub}`;
  });
  return [
    `Feature ${quoteName(featureName)} git summary: ${summary.dirtyRepoCount} dirty, ${summary.unpushedRepoCount} unpushed, +${summary.additions}/-${summary.deletions} across ${summary.repos.length} repositories.`,
    ...lines,
  ].join("\n");
}

async function applyMaterializeBranches(
  port: FeatureAgentPort,
  featureId: string,
  params: {
    readonly branch?: string;
    readonly base_branch?: string;
    readonly repo_branches?: readonly z.infer<typeof repoBranchSpecSchema>[];
    readonly initialize_refs?: boolean;
  },
): Promise<{ readonly lines: readonly string[]; readonly createdWorktree: boolean }> {
  const hasBranchOps =
    params.branch !== undefined ||
    (params.repo_branches !== undefined && params.repo_branches.length > 0) ||
    params.initialize_refs === true;
  if (!hasBranchOps) return { lines: [], createdWorktree: false };

  await port.refresh().catch(() => undefined);
  const members = port.membersOf(featureId);
  const handledDirectories = new Set<string>();
  const ops: Array<{
    readonly member: (typeof members)[number];
    readonly branch: string | null;
    readonly upgradeRef: boolean;
    readonly baseBranch: string | null;
  }> = [];
  const prefixErrors: string[] = [];

  for (const spec of params.repo_branches ?? []) {
    const member = members.find(
      (candidate) =>
        candidate.directory === spec.folder ||
        candidate.repository.toLowerCase() === spec.folder.toLowerCase(),
    );
    if (member === undefined) {
      prefixErrors.push(`- ${spec.folder}: not found in this feature.`);
      continue;
    }
    handledDirectories.add(member.directory);
    ops.push({
      member,
      branch: spec.branch,
      upgradeRef: spec.upgrade_ref !== false,
      baseBranch: spec.base_branch ?? params.base_branch ?? null,
    });
  }

  if (params.branch !== undefined || params.initialize_refs === true) {
    for (const member of members) {
      if (handledDirectories.has(member.directory)) continue;
      if (member.role === "ref" && params.initialize_refs !== true) continue;
      ops.push({
        member,
        branch: params.branch ?? null,
        upgradeRef: params.initialize_refs === true,
        baseBranch: params.base_branch ?? null,
      });
    }
  }

  let createdWorktree = false;
  const opLines = await mapConcurrent(ops, 4, async ({ member, branch, upgradeRef, baseBranch }) => {
    if (member.role === "ref") {
      if (!upgradeRef) return `- ${member.directory}/: kept as read-only ref.`;
      const upgraded = await port.upgradeReferenceRepo({
        featureId,
        directory: member.directory,
        branch,
        baseBranch,
      });
      if (upgraded.outcome === "created") createdWorktree = true;
      return describeFeatureOutcomes([upgraded]);
    }
    if (member.role === "submodule") return `- ${member.directory}/: skipped submodule.`;
    if (branch === null || branch.trim().length === 0) return "";
    const renamed = await port.renameMemberBranch({
      featureId,
      directory: member.directory,
      branch: branch.trim(),
    });
    return renamed.ok
      ? `- ${member.directory}/: branch renamed to ${branch.trim()}`
      : `- ${member.directory}/: branch rename failed (${renamed.reason ?? "refused"})`;
  });

  return {
    lines: [...prefixErrors, ...opLines.filter((l) => l.length > 0)],
    createdWorktree,
  };
}

async function runSimpleFeatureBatch<R>(
  port: FeatureAgentPort,
  targets: readonly FeatureRefTarget[],
  problems: readonly string[],
  runOne: (
    target: FeatureRefTarget,
    options?: { readonly skipRefresh?: boolean; readonly skipPublish?: boolean },
  ) => Promise<R>,
  formatSingle: (target: FeatureRefTarget, res: R) => string,
  formatBatchOk: (target: FeatureRefTarget, res: R) => string,
): Promise<string> {
  const batch = targets.length > 1;
  const opts = batch ? { skipRefresh: true, skipPublish: true } : undefined;
  const outcomes = await mapConcurrent(targets, 4, async (target) => {
    try {
      return { target, res: await runOne(target, opts), error: null as string | null };
    } catch (error) {
      return { target, res: null as R | null, error: describeActionError(error) };
    }
  });
  const okIds = outcomes.filter((o) => o.error === null).map((o) => o.target.featureId);
  if (batch && okIds.length > 0) {
    await port.refresh({ afterWrite: true }).catch(() => undefined);
    port.publishChanges?.(okIds);
  }
  if (!batch && problems.length === 0) {
    const one = outcomes[0];
    if (one === undefined) return "Nothing processed.";
    return one.error === null ? formatSingle(one.target, one.res as R) : one.error;
  }
  return [
    ...outcomes.map((o) =>
      o.error === null
        ? formatBatchOk(o.target, o.res as R)
        : `- ${quoteName(o.target.name)} (${o.target.featureId}): failed (${o.error})`,
    ),
    ...problems,
  ].join("\n");
}

export function registerFeatureCockpitTools(
  registry: AgentToolRegistry,
  port: FeatureAgentPort,
): void {
  const previewTokens = createPreviewTokenStore<LifecyclePreviewPayload>();

  registry.register({
    name: "harbor_feature_git_status",
    description:
      "Inspect aggregated git status across repositories in one feature (feature_id) or multiple features concurrently (feature_ids up to 20). Accepts id, slug, or name; omit for this thread's feature.",
    parameters: z.object({
      feature_id: z
        .string()
        .min(1)
        .optional()
        .describe("Feature id, slug, or name from harbor_feature_list. Omit for this thread's feature."),
      feature_ids: z
        .array(z.string().min(1))
        .min(1)
        .max(20)
        .optional()
        .describe("Batch git status check across up to 20 features concurrently."),
      base_branch: z
        .string()
        .min(1)
        .max(200)
        .optional()
        .describe("Fallback branch name to compare ahead/behind when no upstream tracking branch is set."),
      refresh: z
        .boolean()
        .default(false)
        .describe("Force feature snapshot refresh before reading git status."),
    }),
    async execute({ feature_id, feature_ids, base_branch, refresh }, context) {
      if (refresh) {
        await port.refresh({ afterWrite: true }).catch(() => undefined);
      }

      if (feature_ids !== undefined && feature_ids.length > 0) {
        const { resolved, problems } = await resolveFeatureTargets(port, feature_ids);
        if (resolved.length === 0) return problems.join("\n") || "No matching features.";
        const results = await mapConcurrent(resolved, 4, async (target) => {
          try {
            const summary = await port.getFeatureGitStatus(target.featureId, base_branch ?? null);
            return formatGitSummaryBlock(target.name, summary);
          } catch (error) {
            return `Feature ${quoteName(target.name)} (${target.featureId}): ${describeActionError(error)}`;
          }
        });
        return [...results, ...problems].join("\n\n");
      }

      const target = await resolveFeatureTarget(port, feature_id, context.threadId);
      if ("error" in target) return target.error;
      const summary = await port.getFeatureGitStatus(target.featureId, base_branch ?? null);
      return formatGitSummaryBlock(target.name, summary);
    },
  });

  registry.register({
    name: "harbor_feature_lifecycle",
    description:
      "Manage Harbor feature lifecycle (accepts feature id, slug, or name; supports feature_ids/thread_ids batches up to 20): create, materialize (promote draft folder and/or set branches), rename, finish (archive finished feature worktrees while keeping history, two-step with acknowledged), park/unpark, reopen, promote, adopt, link_thread/unlink_thread, or delete (permanent removal, two-step with acknowledged). Use harbor_feature_meta for brief, decisions, and reference links.",
    parameters: z.object({
      action: z.enum(FEATURE_LIFECYCLE_ACTIONS).describe("The lifecycle action to perform."),
      feature_id: z
        .string()
        .min(1)
        .nullable()
        .optional()
        .describe("Feature id, slug, or name (pass null for 'adopt' to release; omit inside a feature)."),
      feature_ids: z
        .array(z.string().min(1))
        .min(1)
        .max(20)
        .optional()
        .describe("Batch feature ids, slugs, or names up to 20 (for finish, park, unpark, reopen, delete)."),
      name: z.string().trim().max(60).optional().describe("Feature name (create, rename, materialize, promote)."),
      slug: z.string().trim().max(40).optional().describe("URL/folder/branch slug (create, rename, materialize)."),
      draft: z.boolean().optional().describe("For create: isolate in harbor-drafts/ even when named."),
      repositories: z.array(z.string().min(1)).max(10).optional().describe("BB project names or ids (create, promote)."),
      role: z.enum(["worktree", "ref"]).optional().describe("For create: 'worktree' or read-only 'ref'."),
      branch: z.string().trim().min(1).max(200).optional().describe("For materialize: target branch for writable members."),
      base_branch: z.string().min(1).max(200).optional().describe("Base branch to fork from (promote, materialize)."),
      repo_branches: z.array(repoBranchSpecSchema).max(20).optional().describe("For materialize: per-repo branches or ref upgrades."),
      initialize_refs: z.boolean().optional().describe("For materialize: upgrade ref repos to writable worktrees."),
      environment_id: z.string().min(1).optional().describe("Environment id (adopt, optional promote)."),
      thread_id: z.string().min(1).optional().describe("Thread id (link_thread / unlink_thread; omit for caller)."),
      thread_ids: z.array(z.string().min(1)).min(1).max(20).optional().describe("Batch thread ids up to 20 (link_thread / unlink_thread)."),
      reason: z.string().trim().max(60).optional().describe("Short status tag (for park)."),
      note: z.string().trim().max(240).optional().describe("Parked shelf note (for park)."),
      wake_at: z.string().trim().optional().describe("Optional ISO 8601 future wake timestamp (for park)."),
      wake_on_activity: z.boolean().optional().describe("Wake automatically on activity (for park)."),
      delete_branches: z.boolean().default(false).describe("For delete: also delete created branches."),
      preview_token: z.string().min(1).optional().describe("Preview token from acknowledged: false (finish, delete)."),
      acknowledged: z.boolean().default(false).describe("Required true to confirm finish or delete."),
    }),
    async execute(params, context) {
      const { action } = params;

      const resolveTargets = async (allowUnlistedId: boolean): Promise<
        | { readonly targets: readonly FeatureRefTarget[]; readonly problems: readonly string[] }
        | { readonly error: string }
      > => {
        if (params.feature_ids !== undefined && params.feature_ids.length > 0) {
          const res = await resolveFeatureTargets(port, params.feature_ids);
          if (res.resolved.length === 0) return { error: res.problems.join("\n") || "No matching features." };
          return { targets: res.resolved, problems: res.problems };
        }
        if (params.feature_id === null) return { error: `feature_id cannot be null for ${action}.` };
        if (allowUnlistedId) {
          if (typeof params.feature_id !== "string" || params.feature_id.length === 0) {
            return { error: `feature_id or feature_ids is required for ${action}.` };
          }
          const found = port.features().find(
            (f) => f.id === params.feature_id || f.slug === params.feature_id || f.name === params.feature_id,
          );
          return {
            targets: [{ featureId: found?.id ?? params.feature_id, name: found?.name ?? params.feature_id }],
            problems: [],
          };
        }
        const one = await resolveFeatureTarget(port, params.feature_id, context.threadId);
        return "error" in one ? one : { targets: [one], problems: [] };
      };

      const runFinishOrDelete = async (mode: "finish" | "delete"): Promise<string> => {
        if (mode === "finish" && !port.finish) {
          return "Finishing features is unavailable in this Harbor runtime.";
        }
        let targets: readonly FeatureRefTarget[] = [];
        let problems: readonly string[] = [];
        let deleteBranches = params.delete_branches;

        if (params.acknowledged && params.preview_token !== undefined) {
          const consumed = previewTokens.consume(params.preview_token);
          if (consumed === null || consumed.action !== mode) {
            return `Preview token is invalid or expired. Call ${mode} with acknowledged: false first.`;
          }
          const byId = new Map(port.features().map((f) => [f.id, f.name]));
          targets = consumed.featureIds.map((id) => ({ featureId: id, name: byId.get(id) ?? id }));
          if (mode === "delete") deleteBranches = params.delete_branches || consumed.deleteBranches;
        } else {
          const picked = await resolveTargets(mode === "delete" && params.feature_ids === undefined);
          if ("error" in picked) return picked.error;
          targets = picked.targets;
          problems = picked.problems;
        }

        if (!params.acknowledged) {
          const surveyFn = port.survey;
          const previews = surveyFn
            ? await mapConcurrent(targets, 4, async (t) => {
                try {
                  const s = await surveyFn(t.featureId, {
                    deletesBranches: mode === "delete" ? deleteBranches : false,
                    skipRefresh: true,
                  });
                  return { target: t, survey: s, error: null as string | null };
                } catch (error) {
                  return { target: t, survey: null, error: describeActionError(error) };
                }
              })
            : targets.map((t) => ({ target: t, survey: null, error: null as string | null }));

          const issuable = previews.filter((p) => p.error === null);
          const issued =
            issuable.length > 0
              ? previewTokens.issue({
                  action: mode,
                  featureIds: issuable.map((p) => p.target.featureId),
                  deleteBranches: mode === "delete" ? deleteBranches : false,
                })
              : null;
          const singleTarget = targets[0];
          const header =
            mode === "finish"
              ? `Finish preview for ${targets.length} feature${targets.length === 1 ? "" : "s"} (archives live threads and removes worktrees while keeping branches and feature folder):`
              : targets.length === 1 && singleTarget !== undefined
                ? `This would delete the feature ${quoteName(singleTarget.name)} (${singleTarget.featureId}), its worktrees and its folder, permanently.`
                : `This would permanently delete ${targets.length} features, their worktrees, and their folders:`;
          const lines = [
            header,
            ...previews.map((p) => {
              if (p.error !== null) {
                return `- ${quoteName(p.target.name)} (${p.target.featureId}): inspect failed — ${p.error}`;
              }
              if (p.survey === null) return `- ${quoteName(p.target.name)} (${p.target.featureId})`;
              const detail =
                p.survey.warnings.length > 0
                  ? `warnings: ${p.survey.warnings.join("; ")}`
                  : `${p.survey.threadCount} active thread(s), clean worktrees`;
              return `- ${quoteName(p.target.name)} (${p.target.featureId}): ${detail}`;
            }),
            ...problems,
          ];
          if (issued !== null) lines.push(`Preview token: ${issued.token}`);
          lines.push(
            issued === null
              ? "Nothing in this selection can be modified."
              : mode === "finish"
                ? "Nothing has been changed yet. Call again with acknowledged true to finish."
                : "Nothing has been deleted yet. Call again with acknowledged true to proceed.",
          );
          return lines.join("\n");
        }

        if (mode === "finish") {
          const finishFn = port.finish;
          if (!finishFn) return "Finishing features is unavailable in this Harbor runtime.";
          return runSimpleFeatureBatch(
            port,
            targets,
            problems,
            (t, opts) => finishFn(t.featureId, true, opts),
            (t, res) =>
              `- Finished ${quoteName(t.name)} (${t.featureId}): archived ${res.archivedThreads} thread(s), removed ${res.removedWorktrees} worktree(s).`,
            (t, res) =>
              `- Finished ${quoteName(t.name)} (${t.featureId}): archived ${res.archivedThreads} thread(s), removed ${res.removedWorktrees} worktree(s)${res.leftovers.length ? `; kept on disk: ${res.leftovers.join(", ")}` : ""}.`,
          );
        }

        return runSimpleFeatureBatch(
          port,
          targets,
          problems,
          (t, opts) =>
            port.deleteFeature({
              featureId: t.featureId,
              acknowledged: true,
              deleteBranches,
              ...opts,
            }),
          (_t, result) =>
            [
              `Deleted the feature: ${result.removedWorktrees} worktree${result.removedWorktrees === 1 ? "" : "s"} removed.`,
              result.leftovers.length === 0 ? "" : `Left on disk: ${result.leftovers.join(", ")}.`,
              result.removedFolder
                ? "The folder was removed."
                : "The folder was kept because it still holds something Harbor did not write.",
            ]
              .filter((part) => part.length > 0)
              .join(" "),
          (t, result) =>
            `- Deleted ${quoteName(t.name)} (${t.featureId}): ${result.removedWorktrees} worktree(s) removed${result.leftovers.length ? `, left on disk: ${result.leftovers.join(", ")}` : ""}.`,
        );
      };

      switch (action) {
        case "create": {
          const name = params.name?.trim() ?? "";
          const slug = params.slug?.trim() ?? "";
          const { resolved, problems } = await resolveProjects(
            () => port.projects(),
            params.repositories ?? [],
          );
          const created = await port.create({
            ...(name.length > 0 ? { name } : {}),
            ...(slug.length > 0 ? { slug } : {}),
            ...(params.draft === undefined ? {} : { draft: params.draft }),
            repositories: resolved.map((item) => item.projectId),
            ...(params.role === undefined ? {} : { role: params.role }),
          });
          return [
            `Created ${quoteName(created.feature.name)} (id ${created.feature.id}) at ${created.feature.rootPath}. A thread started in that folder works across its repositories.`,
            describeFeatureOutcomes(created.repositories),
            ...problems.map((problem) => `- ${problem}`),
          ]
            .filter((part) => part.length > 0)
            .join("\n");
        }

        case "materialize": {
          if (params.feature_id === null) return "feature_id cannot be null for materialize.";
          if (!port.materialize) {
            return "Materializing draft features is unavailable in this Harbor runtime.";
          }
          const target = await resolveFeatureTarget(port, params.feature_id, context.threadId);
          if ("error" in target) return target.error;
          const result = await port.materialize({
            featureId: target.featureId,
            ...(params.name ? { name: params.name } : {}),
            ...(params.slug ? { slug: params.slug } : {}),
          });
          const branchWork = await applyMaterializeBranches(port, target.featureId, {
            branch: params.branch,
            base_branch: params.base_branch,
            repo_branches: params.repo_branches,
            initialize_refs: params.initialize_refs,
          });
          if (result.migratedFrom === null && branchWork.lines.length === 0) {
            return `Feature ${quoteName(result.feature.name)} (${result.feature.slug}) is already materialized at ${result.feature.rootPath}.`;
          }
          return [
            `Materialized ${quoteName(result.feature.name)} (slug ${result.feature.slug}).`,
            ...formatMaterializedContinuityLines({
              oldRoot: result.migratedFrom,
              newRoot: result.feature.rootPath,
              linkedThreadCount: result.linkedThreadCount,
            }),
            ...branchWork.lines,
            ...(branchWork.createdWorktree
              ? ["Dependencies are not installed in newly initialized worktrees; AGENTS.md lists each repository's install command."]
              : []),
          ].join("\n");
        }

        case "rename": {
          const name = params.name?.trim() ?? "";
          const slug = params.slug?.trim() ?? "";
          if (name.length === 0 && slug.length === 0) return "name or slug is required for rename.";
          if (params.feature_id === null) return "feature_id cannot be null for rename.";
          const target = await resolveFeatureTarget(port, params.feature_id, context.threadId);
          if ("error" in target) return target.error;
          const outputs: string[] = [];
          if (name.length > 0) {
            const renamed = await port.rename(target.featureId, name);
            outputs.push(
              renamed
                ? `Renamed ${quoteName(target.name)} to ${quoteName(name)}.`
                : `Could not rename ${target.featureId}; it may be gone, or the name refused.`,
            );
          }
          if (slug.length > 0 && port.updateSlug) {
            const updated = await port.updateSlug(target.featureId, slug);
            outputs.push(`Updated slug to ${updated.slug}.`);
          }
          return outputs.join(" ");
        }

        case "finish":
        case "delete":
          return runFinishOrDelete(action);

        case "park": {
          const picked = await resolveTargets(false);
          if ("error" in picked) return picked.error;
          let parsedWakeAt: number | null = null;
          if (params.wake_at !== undefined && params.wake_at.length > 0) {
            const ts = Date.parse(params.wake_at);
            if (!Number.isFinite(ts)) {
              return `Could not read wake_at ${quoteName(params.wake_at)}; pass an ISO 8601 timestamp.`;
            }
            if (ts <= Date.now()) {
              return `wake_at ${quoteName(params.wake_at)} is in the past; pass a future timestamp.`;
            }
            parsedWakeAt = ts;
          }
          return runSimpleFeatureBatch(
            port,
            picked.targets,
            picked.problems,
            (t, opts) =>
              port.park({
                featureId: t.featureId,
                reason: params.reason ?? null,
                note: params.note ?? null,
                wakeAt: parsedWakeAt,
                wakeOnActivity: params.wake_on_activity ?? true,
                ...opts,
              }),
            (_t, parked) =>
              `Parked ${quoteName(parked.name)}.${parked.wakeAt != null ? ` Wake scheduled for ${new Date(parked.wakeAt).toISOString()}.` : ""}`,
            (t, parked) => `- Parked ${quoteName(parked.name)} (${t.featureId}).`,
          );
        }

        case "unpark": {
          const picked = await resolveTargets(false);
          if ("error" in picked) return picked.error;
          return runSimpleFeatureBatch(
            port,
            picked.targets,
            picked.problems,
            (t, opts) => port.unpark(t.featureId, opts),
            (_t, updated) => `Woke ${quoteName(updated.name)}; it is active again.`,
            (t, updated) => `- Woke ${quoteName(updated.name)} (${t.featureId}); active again.`,
          );
        }

        case "reopen": {
          const picked = await resolveTargets(params.feature_ids === undefined);
          if ("error" in picked) return picked.error;
          return runSimpleFeatureBatch(
            port,
            picked.targets,
            picked.problems,
            (t, opts) => port.reopen(t.featureId, opts),
            (t) =>
              `Reopened ${t.featureId}. Add repositories again with harbor_feature_repos if work resumes.`,
            (t) => `- Reopened ${quoteName(t.name)} (${t.featureId}).`,
          );
        }

        case "promote": {
          const name = params.name?.trim() ?? "";
          if (name.length === 0) return "name is required for promote.";
          const envId =
            params.environment_id ??
            (await port.threadLocation(context.threadId)).environmentId;
          if (envId === null) {
            return "This thread does not have an environment id to promote. Pass environment_id explicitly.";
          }
          const { resolved, problems } = await resolveProjects(
            () => port.projects(),
            params.repositories ?? [],
          );
          const promoted = await port.promote({
            environmentId: envId,
            name,
            baseBranch: params.base_branch ?? null,
            additionalRepositories: resolved.map((item) => ({
              projectId: item.projectId,
              branch: null,
            })),
          });
          const repoLines = promoted.repositories.map((item) =>
            item.outcome === "blocked"
              ? `- ${item.repository}: blocked (${item.reason ?? "unknown"})`
              : `- ${item.repository}: ${item.outcome} at ${item.path} on ${item.branch}`,
          );
          return [
            `Promoted workspace to feature ${quoteName(promoted.feature.name)} (id ${promoted.feature.id}) at ${promoted.feature.rootPath} (kept environment ${promoted.adoptedEnvironmentId} and its conversation history).`,
            ...repoLines,
            ...problems.map((problem) => `- ${problem}`),
          ].join("\n");
        }

        case "adopt": {
          if (params.environment_id === undefined) return "environment_id is required for adopt.";
          let targetFeatureId: string | null = null;
          let targetName: string | null = null;
          if (params.feature_id !== null) {
            const located = await resolveFeatureTarget(port, params.feature_id, context.threadId);
            if ("error" in located) return located.error;
            targetFeatureId = located.featureId;
            targetName = located.name;
          }
          const adopted = await port.adopt({
            environmentId: params.environment_id,
            featureId: targetFeatureId,
          });
          if (!adopted) return `Could not file ${params.environment_id}; the feature may be gone.`;
          return targetFeatureId === null
            ? `Released ${params.environment_id} from its feature.`
            : `Filed ${params.environment_id} under ${quoteName(targetName ?? targetFeatureId)}.`;
        }

        case "link_thread": {
          if (params.feature_id === null) return "feature_id cannot be null for link_thread.";
          const linkFn = port.linkThread;
          if (!linkFn) return "Linking external threads is unavailable in this Harbor runtime.";
          const target = await resolveFeatureTarget(port, params.feature_id, context.threadId);
          if ("error" in target) return target.error;
          const threadIds = [...new Set(params.thread_ids ?? [params.thread_id ?? context.threadId])];
          const batch = threadIds.length > 1;
          const outcomes = await mapConcurrent(threadIds, 4, async (threadId) => ({
            threadId,
            linked: await linkFn({ featureId: target.featureId, threadId }, { skipPublish: batch }),
          }));
          if (batch && outcomes.some((o) => o.linked)) port.publishChanges?.([target.featureId]);
          if (!batch) {
            const one = outcomes[0];
            return one?.linked
              ? `Linked thread ${one.threadId} to ${quoteName(target.name)}.`
              : `Could not link thread ${one?.threadId ?? ""} to ${quoteName(target.name)}.`;
          }
          return outcomes
            .map((o) =>
              o.linked ? `- Linked thread ${o.threadId} to ${quoteName(target.name)}.` : `- Could not link thread ${o.threadId}.`,
            )
            .join("\n");
        }

        case "unlink_thread": {
          const unlinkFn = port.unlinkThread;
          if (!unlinkFn) return "Unlinking external threads is unavailable in this Harbor runtime.";
          const threadIds = [...new Set(params.thread_ids ?? [params.thread_id ?? context.threadId])];
          const batch = threadIds.length > 1;
          const outcomes = await mapConcurrent(threadIds, 4, async (threadId) => ({
            threadId,
            removed: await unlinkFn(threadId, { skipPublish: batch }),
          }));
          if (batch && outcomes.some((o) => o.removed)) port.publishChanges?.();
          if (!batch) {
            const one = outcomes[0];
            return one?.removed
              ? `Unlinked thread ${one.threadId} from its feature.`
              : `Thread ${one?.threadId ?? ""} was not linked to any feature.`;
          }
          return outcomes
            .map((o) => (o.removed ? `- Unlinked thread ${o.threadId}.` : `- Thread ${o.threadId} was not linked.`))
            .join("\n");
        }

        default: {
          const _exhaustive: never = action;
          return _exhaustive;
        }
      }
    },
  });
}
