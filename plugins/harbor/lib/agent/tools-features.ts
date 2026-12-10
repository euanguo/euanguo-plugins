/**
 * Core Harbor Feature tools (`harbor_feature_list`, `harbor_feature_brief`,
 * `harbor_feature_meta`, `harbor_feature_repos`), plus shared target resolution
 * helpers reused by `tools-features-cockpit.ts`.
 */

import { z } from "zod";
import { mapConcurrent } from "../domain/concurrent.ts";
import type { FeatureGitSummary } from "../domain/feature-git.ts";
import type {
  FeatureBrief,
  FeatureDecision,
  FeatureDispatchPolicy,
  FeatureMeta,
  FeatureRef,
} from "../domain/feature-meta.ts";
import type { Feature, FeatureMember, FeatureRefLink } from "../domain/features.ts";
import { describeActionError } from "../domain/rpc-error.ts";
import {
  BRIEF_SECTIONS,
  describeFeatureOutcomes,
  describeMeta,
  featureInstructions,
  type FeatureRepositoryOutcome,
  type FeatureThreadSummaryRow,
  type LocatedFeatureContext,
} from "./feature-formatters.ts";
import { quoteName } from "./instructions.ts";
import { resolveFeatureByTarget, resolveProjects } from "./resolve-targets.ts";
import { confirmStepGate, type AgentToolRegistry } from "./toolkit.ts";

export {
  describeFeatureOutcomes,
  featureInstructions,
  type FeatureRepositoryOutcome,
  type FeatureThreadSummaryRow,
  type LocatedFeatureContext,
};

export interface FeatureRemovalPreview {
  readonly threadCount: number;
  readonly warnings: readonly string[];
  readonly requiresConfirmation: boolean;
}

export interface FeatureAgentPort {
  readonly locate: (path: string | null) => LocatedFeatureContext | null;
  readonly locateForThread?: (context: {
    readonly threadId?: string | null;
    readonly environmentId?: string | null;
    readonly path?: string | null;
  }) => LocatedFeatureContext | null;
  readonly features: () => readonly Feature[];
  readonly membersOf: (featureId: string) => readonly FeatureMember[];
  readonly refLinks: () => readonly FeatureRefLink[];
  readonly threadLocation: (threadId: string) => Promise<{
    readonly path: string | null;
    readonly environmentId: string | null;
  }>;
  readonly projects: () => Promise<readonly { readonly id: string; readonly name: string }[]>;
  readonly refresh: (options?: { readonly afterWrite?: boolean }) => Promise<unknown>;
  readonly publishChanges?: (featureIds?: readonly string[]) => void;
  readonly create: (input: {
    name?: string;
    slug?: string | null;
    draft?: boolean;
    repositories: readonly string[];
    role?: "worktree" | "ref";
  }) => Promise<{ feature: Feature; repositories: readonly FeatureRepositoryOutcome[] }>;
  readonly materialize?: (input: {
    featureId: string;
    name?: string | null;
    slug?: string | null;
  }) => Promise<{
    feature: Feature;
    migratedFrom: string | null;
    linkedThreadCount: number;
  }>;
  readonly updateSlug?: (featureId: string, slug: string) => Promise<Feature>;
  readonly addRepositories: (input: {
    featureId: string;
    baseBranch?: string | null;
    repositories: readonly { projectId: string; branch: string | null }[];
  }) => Promise<readonly FeatureRepositoryOutcome[]>;
  readonly rename: (featureId: string, name: string) => Promise<boolean>;
  readonly renameMemberBranch: (input: {
    featureId: string;
    directory: string;
    branch: string;
  }) => Promise<{ ok: boolean; reason: string | null }>;
  readonly upgradeReferenceRepo: (input: {
    featureId: string;
    directory: string;
    branch?: string | null;
    baseBranch?: string | null;
  }) => Promise<FeatureRepositoryOutcome>;
  readonly survey?: (
    featureId: string,
    options: { readonly deletesBranches: boolean; readonly skipRefresh?: boolean },
  ) => Promise<FeatureRemovalPreview>;
  readonly finish?: (
    featureId: string,
    acknowledged: boolean,
    options?: { readonly skipRefresh?: boolean; readonly skipPublish?: boolean },
  ) => Promise<{
    readonly archivedThreads: number;
    readonly removedWorktrees: number;
    readonly leftovers: readonly string[];
  }>;
  readonly reopen: (
    featureId: string,
    options?: { readonly skipRefresh?: boolean; readonly skipPublish?: boolean },
  ) => Promise<unknown>;
  readonly adopt: (input: {
    readonly environmentId: string;
    readonly featureId: string | null;
  }) => Promise<boolean>;
  readonly deleteFeature: (input: {
    featureId: string;
    acknowledged: boolean;
    deleteBranches: boolean;
    skipRefresh?: boolean;
    skipPublish?: boolean;
  }) => Promise<{ removedWorktrees: number; leftovers: readonly string[]; removedFolder: boolean }>;
  readonly removeRepository: (input: {
    featureId: string;
    directory: string;
    force: boolean;
  }) => Promise<{ removed: boolean }>;
  readonly meta: (featureId: string) => FeatureMeta;
  readonly dispatchPolicy?: (featureId: string) => FeatureDispatchPolicy;
  readonly setBrief: (
    featureId: string,
    input: {
      readonly goal: string;
      readonly nonGoals: string;
      readonly acceptance: string;
      readonly notes: string;
      readonly openQuestions: readonly string[];
      readonly blockers: readonly string[];
    },
  ) => Promise<FeatureBrief>;
  readonly addDecision: (input: {
    featureId: string;
    title: string;
    choice: string;
    rationale: string;
    alternatives: readonly string[];
    impact: string;
    supersedes: number | null;
    threadId: string;
  }) => Promise<FeatureDecision>;
  readonly addRef: (input: {
    featureId: string;
    kind?: "ticket" | "document" | "link";
    refId?: string;
    url?: string;
    title?: string;
  }) => Promise<FeatureRef>;
  readonly park: (input: {
    featureId: string;
    reason?: string | null;
    note?: string | null;
    wakeAt?: number | null;
    wakeOnActivity?: boolean;
    skipRefresh?: boolean;
    skipPublish?: boolean;
  }) => Promise<Feature>;
  readonly unpark: (
    featureId: string,
    options?: { readonly skipRefresh?: boolean; readonly skipPublish?: boolean },
  ) => Promise<Feature>;
  readonly promote: (input: {
    environmentId: string;
    name: string;
    baseBranch?: string | null;
    additionalRepositories?: readonly {
      projectId: string;
      branch: string | null;
    }[];
  }) => Promise<{
    feature: Feature;
    adoptedEnvironmentId: string;
    repositories: readonly FeatureRepositoryOutcome[];
  }>;
  readonly addReferenceRepo: (input: {
    featureId: string;
    projectId: string;
  }) => Promise<FeatureRepositoryOutcome>;
  readonly getFeatureGitStatus: (
    featureId: string,
    baseBranch?: string | null,
  ) => Promise<FeatureGitSummary>;
  readonly listFeatureThreads?: (
    featureId: string,
  ) => Promise<readonly FeatureThreadSummaryRow[]>;
  readonly linkedFeatureOfThread?: (
    threadId: string,
  ) => { readonly featureId: string; readonly name: string } | null;
  readonly linkThread?: (
    input: {
      readonly featureId: string;
      readonly threadId: string;
    },
    options?: { readonly skipPublish?: boolean },
  ) => Promise<boolean>;
  readonly unlinkThread?: (
    threadId: string,
    options?: { readonly skipPublish?: boolean },
  ) => Promise<boolean>;
}

const DEFAULT_FEATURE_LIST_CONCISE_THRESHOLD = 10;

export async function resolveFeatureTarget(
  port: FeatureAgentPort,
  explicitTarget: string | undefined,
  threadId: string,
): Promise<{ featureId: string; name: string } | { error: string }> {
  if (explicitTarget !== undefined) {
    let matched = resolveFeatureByTarget(port.features(), explicitTarget);
    if ("problem" in matched) {
      await port.refresh().catch(() => undefined);
      matched = resolveFeatureByTarget(port.features(), explicitTarget);
    }
    return "problem" in matched
      ? { error: matched.problem }
      : { featureId: matched.feature.id, name: matched.feature.name };
  }

  const locateFromCache = async () => {
    const loc = await port.threadLocation(threadId).catch(() => ({
      path: null,
      environmentId: null,
    }));
    const located = port.locateForThread
      ? port.locateForThread({ threadId, environmentId: loc.environmentId, path: loc.path })
      : port.locate(loc.path);
    if (located !== null) return located;
    return null;
  };

  let located = await locateFromCache();
  if (located !== null) {
    return { featureId: located.feature.id, name: located.feature.name };
  }
  const linked = port.linkedFeatureOfThread?.(threadId) ?? null;
  if (linked !== null) return linked;

  await port.refresh().catch(() => undefined);
  located = await locateFromCache();
  if (located !== null) {
    return { featureId: located.feature.id, name: located.feature.name };
  }
  const refreshedLinked = port.linkedFeatureOfThread?.(threadId) ?? null;
  if (refreshedLinked !== null) return refreshedLinked;

  return {
    error:
      "This thread is not running inside or linked to a feature. Pass feature_id from harbor_feature_list.",
  };
}

export async function resolveFeatureTargets(
  port: FeatureAgentPort,
  selectors: readonly string[],
): Promise<{
  readonly resolved: readonly { readonly featureId: string; readonly name: string }[];
  readonly problems: readonly string[];
}> {
  const uniqueSelectors = [...new Set(selectors.map((s) => s.trim()).filter((s) => s.length > 0))];
  let features = port.features();
  let outcomes = uniqueSelectors.map((asked) => ({
    asked,
    match: resolveFeatureByTarget(features, asked),
  }));
  if (outcomes.some((entry) => "problem" in entry.match)) {
    await port.refresh().catch(() => undefined);
    features = port.features();
    outcomes = uniqueSelectors.map((asked) => ({
      asked,
      match: resolveFeatureByTarget(features, asked),
    }));
  }

  const resolved: { featureId: string; name: string }[] = [];
  const problems: string[] = [];
  const seenIds = new Set<string>();
  for (const entry of outcomes) {
    if ("problem" in entry.match) {
      problems.push(entry.match.problem);
    } else if (!seenIds.has(entry.match.feature.id)) {
      seenIds.add(entry.match.feature.id);
      resolved.push({ featureId: entry.match.feature.id, name: entry.match.feature.name });
    }
  }
  return { resolved, problems };
}

async function resolveFeatureProjects(port: FeatureAgentPort, requested: readonly string[]) {
  return resolveProjects(() => port.projects(), requested);
}

async function applyFeatureBriefPatch(
  port: Pick<FeatureAgentPort, "meta" | "setBrief">,
  featureId: string,
  params: {
    readonly goal?: string;
    readonly non_goals?: string;
    readonly acceptance?: string;
    readonly notes?: string;
    readonly open_questions?: readonly string[];
    readonly blockers?: readonly string[];
  },
): Promise<string[]> {
  const updatedFields = [
    params.goal !== undefined ? "goal" : null,
    params.non_goals !== undefined ? "non_goals" : null,
    params.acceptance !== undefined ? "acceptance" : null,
    params.notes !== undefined ? "notes" : null,
    params.open_questions !== undefined ? "open_questions" : null,
    params.blockers !== undefined ? "blockers" : null,
  ].filter((field): field is string => field !== null);
  if (updatedFields.length === 0) return [];
  const current = port.meta(featureId).brief;
  await port.setBrief(featureId, {
    goal: params.goal ?? current.goal,
    nonGoals: params.non_goals ?? current.nonGoals,
    acceptance: params.acceptance ?? current.acceptance,
    notes: params.notes ?? current.notes,
    openQuestions: params.open_questions ?? current.openQuestions,
    blockers: params.blockers ?? current.blockers,
  });
  return updatedFields;
}

export function registerFeatureTools(registry: AgentToolRegistry, port: FeatureAgentPort): void {
  registry.register({
    name: "harbor_feature_list",
    description:
      "List Harbor features (filterable by state/query, with auto/concise/detailed verbosity and optional refresh). Auto switches to concise above 10 matching features unless filtered.",
    parameters: z.object({
      state: z
        .enum(["active", "parked", "archived", "all"])
        .default("all")
        .describe("Filter features by lifecycle state."),
      query: z
        .string()
        .min(1)
        .optional()
        .describe("Case-insensitive filter matching feature id, name, slug, or repo folder."),
      verbosity: z
        .enum(["auto", "concise", "detailed"])
        .default("auto")
        .describe("Concise omits folder paths and per-repo listings when many features exist."),
      refresh: z
        .boolean()
        .default(false)
        .describe("Force live filesystem/git scan before listing (default reads cached snapshot)."),
    }),
    async execute(params) {
      if (params.refresh || port.features().length === 0) {
        await port.refresh(params.refresh ? { afterWrite: true } : undefined).catch(() => undefined);
      }
      const allFeatures = port.features();
      if (allFeatures.length === 0) return "No features yet.";

      const needle = params.query?.trim().toLowerCase() ?? "";
      const filtered = allFeatures.filter((feature) => {
        if (params.state !== "all" && feature.state !== params.state) return false;
        if (needle.length === 0) return true;
        const memberDirs = port.membersOf(feature.id).map((m) => m.directory.toLowerCase());
        return (
          feature.id.toLowerCase().includes(needle) ||
          feature.name.toLowerCase().includes(needle) ||
          feature.slug.toLowerCase().includes(needle) ||
          memberDirs.some((dir) => dir.includes(needle))
        );
      });
      if (filtered.length === 0) {
        return `No features match${params.state === "all" ? "" : ` state=${params.state}`}${needle ? ` query=${quoteName(params.query ?? "")}` : ""}.`;
      }

      const isFiltered = params.state !== "all" || needle.length > 0;
      const effectiveVerbosity =
        params.verbosity === "auto"
          ? isFiltered || filtered.length <= DEFAULT_FEATURE_LIST_CONCISE_THRESHOLD
            ? "detailed"
            : "concise"
          : params.verbosity;

      return filtered
        .map((feature) => {
          const members = port.membersOf(feature.id).map((member) => member.directory);
          if (effectiveVerbosity === "concise") {
            return `- ${quoteName(feature.name)} (${feature.id}) [${feature.state}, ${members.length} repo${members.length === 1 ? "" : "s"}]`;
          }
          return `- ${quoteName(feature.name)} (${feature.id}) [${feature.state}] ${feature.rootPath ?? "(no folder)"} — ${members.length === 0 ? "no repositories" : members.join(", ")}`;
        })
        .join("\n");
    },
  });

  registry.register({
    name: "harbor_feature_brief",
    description:
      "Read a feature's requirement brief, links, decision log, dispatch defaults, and active threads. Accepts feature_id as id, slug, or name (omit for this thread's feature). Select sections or verbosity/decision filters to keep output focused and skip slow thread scans when not needed.",
    parameters: z.object({
      feature_id: z
        .string()
        .min(1)
        .optional()
        .describe("Feature id, slug, or name from harbor_feature_list. Omit for this thread's feature."),
      sections: z
        .array(z.enum(BRIEF_SECTIONS))
        .min(1)
        .max(5)
        .optional()
        .describe("Include only requested sections; omit 'threads' to avoid scanning live threads."),
      decision_status: z
        .enum(["all", "confirmed", "draft"])
        .default("all")
        .describe("Filter decision log entries by status."),
      decision_limit: z
        .number()
        .int()
        .min(1)
        .max(100)
        .optional()
        .describe("Return at most the N most recent matching decisions."),
      verbosity: z
        .enum(["detailed", "concise"])
        .default("detailed")
        .describe("Concise omits threads (unless requested in sections) and full decision rationales."),
    }),
    async execute(params, context) {
      const target = await resolveFeatureTarget(port, params.feature_id, context.threadId);
      if ("error" in target) return target.error;

      const wantedSections = new Set<(typeof BRIEF_SECTIONS)[number]>(
        params.sections && params.sections.length > 0 ? params.sections : BRIEF_SECTIONS,
      );
      const shouldFetchThreads =
        wantedSections.has("threads") &&
        (params.sections?.includes("threads") === true || params.verbosity !== "concise");

      const fleet =
        shouldFetchThreads && port.listFeatureThreads
          ? await port.listFeatureThreads(target.featureId).catch(() => [])
          : [];
      const policy = wantedSections.has("dispatch")
        ? (port.dispatchPolicy?.(target.featureId) ?? null)
        : null;

      return describeMeta(port.meta(target.featureId), fleet, policy, {
        sections: wantedSections,
        decisionStatus: params.decision_status,
        decisionLimit: params.decision_limit,
        concise: params.verbosity === "concise",
      });
    },
  });

  registry.register({
    name: "harbor_feature_meta",
    description:
      "Update a feature's requirement brief (action 'brief': goal, non_goals, acceptance, notes, open_questions, blockers), record a draft decision (action 'decide': title, choice, rationale, alternatives, impact, supersedes), or attach ticket/doc references (action 'link': url, ref_id, title, kind, or links array). Accepts feature_id as id, slug, or name.",
    parameters: z.object({
      action: z
        .enum(["brief", "decide", "link"])
        .describe(
          "Update requirement brief ('brief'), record a draft decision ('decide'), or attach reference links ('link').",
        ),
      feature_id: z
        .string()
        .min(1)
        .optional()
        .describe("Feature id, slug, or name from harbor_feature_list. Omit for this thread's feature."),
      goal: z.string().max(4000).optional().describe("Goal of this feature (for 'brief')."),
      non_goals: z
        .string()
        .max(4000)
        .optional()
        .describe("Explicit non-goals / out-of-scope notes (for 'brief')."),
      acceptance: z.string().max(4000).optional().describe("Acceptance criteria (for 'brief')."),
      notes: z
        .string()
        .max(4000)
        .optional()
        .describe("Additional notes for this feature (for 'brief')."),
      open_questions: z
        .array(z.string().max(500))
        .max(20)
        .optional()
        .describe("Unresolved questions list (for 'brief')."),
      blockers: z
        .array(z.string().max(500))
        .max(20)
        .optional()
        .describe("Current blockers list (for 'brief')."),
      title: z
        .string()
        .trim()
        .max(300)
        .optional()
        .describe(
          "One-line decision summary (for 'decide') or short reference title (for 'link').",
        ),
      choice: z
        .string()
        .trim()
        .max(4000)
        .optional()
        .describe("What was chosen (required for 'decide')."),
      rationale: z
        .string()
        .max(8000)
        .default("")
        .describe("Why this choice was made (for 'decide')."),
      alternatives: z
        .array(z.string().max(500))
        .max(10)
        .optional()
        .describe("Rejected options and why (for 'decide')."),
      impact: z
        .string()
        .max(2000)
        .default("")
        .describe("Downstream impact across code, data, or repositories (for 'decide')."),
      supersedes: z
        .number()
        .int()
        .positive()
        .nullable()
        .optional()
        .describe("Decision seq this overturns (for 'decide')."),
      url: z
        .string()
        .max(2000)
        .optional()
        .describe("http(s) URL of the ticket or document (for 'link')."),
      ref_id: z.string().max(200).optional().describe("Ticket or document number (for 'link')."),
      kind: z
        .enum(["ticket", "document", "link"])
        .optional()
        .describe("Reference kind ('ticket', 'document', or 'link'; defaults to 'link')."),
      links: z
        .array(
          z.object({
            url: z.string().max(2000).optional(),
            ref_id: z.string().max(200).optional(),
            title: z.string().trim().max(300).optional(),
            kind: z.enum(["ticket", "document", "link"]).optional(),
          }),
        )
        .min(1)
        .max(20)
        .optional()
        .describe("Optional batch array of reference links to attach together (for 'link')."),
    }),
    async execute(params, context) {
      const target = await resolveFeatureTarget(port, params.feature_id, context.threadId);
      if ("error" in target) return target.error;

      if (params.action === "brief") {
        const provided = await applyFeatureBriefPatch(port, target.featureId, params);
        if (provided.length === 0) {
          return "Provide at least one brief field (goal, acceptance, non_goals, notes, open_questions, blockers) when action is 'brief'.";
        }
        return `Updated feature brief (${provided.join(", ")}) on ${quoteName(target.name)}.`;
      }

      if (params.action === "decide") {
        const title = params.title?.trim() ?? "";
        const choice = params.choice?.trim() ?? "";
        if (title.length === 0 || choice.length === 0) {
          return "title and choice are required when action is 'decide'.";
        }
        const decision = await port.addDecision({
          featureId: target.featureId,
          title,
          choice,
          rationale: params.rationale,
          alternatives: params.alternatives ?? [],
          impact: params.impact,
          supersedes: params.supersedes ?? null,
          threadId: context.threadId,
        });
        const supersedeNote =
          decision.supersedes === null
            ? ""
            : ` It overturns #${decision.supersedes} once confirmed.`;
        return `Recorded draft #${decision.seq} ${quoteName(decision.title)}. It is not a decision until the user confirms it in Feature Hub.${supersedeNote}`;
      }

      const items =
        params.links ??
        (params.url?.trim() || params.ref_id?.trim()
          ? [
              {
                url: params.url,
                ref_id: params.ref_id,
                title: params.title,
                kind: params.kind,
              },
            ]
          : null);
      if (items === null) {
        return "Provide url or ref_id (or links) when action is 'link'.";
      }
      for (const item of items) {
        if (
          (item.url === undefined || item.url.trim().length === 0) &&
          (item.ref_id === undefined || item.ref_id.trim().length === 0)
        ) {
          return "Provide url or ref_id for each entry when action is 'link'.";
        }
      }
      const added = await mapConcurrent(items, 4, (item) =>
        port.addRef({
          featureId: target.featureId,
          ...(item.kind === undefined ? {} : { kind: item.kind }),
          ...(item.ref_id === undefined ? {} : { refId: item.ref_id }),
          ...(item.url === undefined ? {} : { url: item.url }),
          ...(item.title === undefined ? {} : { title: item.title }),
        }),
      );
      if (added.length === 1) {
        const ref = added[0];
        if (ref !== undefined) {
          return `Linked ${ref.kind} ${quoteName(ref.title)}${ref.url === null ? "" : ` — ${ref.url}`}.`;
        }
      }
      return added
        .map((ref) => `- Linked ${ref.kind} ${quoteName(ref.title)}${ref.url === null ? "" : ` — ${ref.url}`}`)
        .join("\n");
    },
  });

  registry.register({
    name: "harbor_feature_repos",
    description:
      "Manage repositories inside a feature (feature_id optional, accepts id/slug/name): add worktrees or read-only refs ('add'), rename a member worktree's branch ('rename_branch'), upgrade ref symlinks to writable worktrees concurrently ('upgrade_ref'), or remove repositories in single or batch ('remove' via folder or folders, requires acknowledged: true).",
    parameters: z.object({
      action: z
        .enum(["add", "remove", "rename_branch", "upgrade_ref"])
        .describe("Action: 'add', 'remove', 'rename_branch', or 'upgrade_ref'."),
      role: z
        .enum(["worktree", "ref"])
        .default("worktree")
        .describe(
          "For 'add': 'worktree' creates writable worktrees; 'ref' links read-only references.",
        ),
      repositories: z
        .array(z.string().min(1))
        .min(1)
        .max(10)
        .optional()
        .describe(
          "For 'add': bb project names or ids; for 'upgrade_ref': optional ref folder names to upgrade.",
        ),
      branch: z
        .string()
        .min(1)
        .max(200)
        .nullable()
        .optional()
        .describe(
          "Branch name for 'add', 'rename_branch', or 'upgrade_ref'; omit for suggested branch on add/upgrade.",
        ),
      base_branch: z
        .string()
        .min(1)
        .max(200)
        .optional()
        .describe("Optional base branch to fork from when upgrading a ref via 'upgrade_ref'."),
      folder: z
        .string()
        .min(1)
        .optional()
        .describe(
          "Repository folder name inside the feature folder (for single 'remove', 'rename_branch', or 'upgrade_ref').",
        ),
      folders: z
        .array(z.string().min(1))
        .min(1)
        .max(10)
        .optional()
        .describe("Multiple repository folder names to remove together (for batch 'remove')."),
      feature_id: z
        .string()
        .min(1)
        .optional()
        .describe("Feature id, slug, or name from harbor_feature_list. Omit for this thread's feature."),
      force: z
        .boolean()
        .default(false)
        .describe(
          "For 'remove': discard uncommitted and untracked files. Only with explicit user agreement.",
        ),
      acknowledged: z
        .boolean()
        .default(false)
        .describe(
          "Required true on a second call for 'remove' after showing what will be removed.",
        ),
    }),
    async execute(params, context) {
      const target = await resolveFeatureTarget(port, params.feature_id, context.threadId);
      if ("error" in target) return target.error;

      if (params.action === "add") {
        if (params.repositories === undefined || params.repositories.length === 0) {
          return "repositories is required when action is 'add'.";
        }
        const { resolved, problems } = await resolveFeatureProjects(port, params.repositories);
        if (params.role === "ref") {
          const lines = await mapConcurrent(resolved, 4, async (item) => {
            try {
              const result = await port.addReferenceRepo({
                featureId: target.featureId,
                projectId: item.projectId,
              });
              return result.outcome === "blocked"
                ? `- ${result.repository}: blocked (${result.reason ?? "blocked"})`
                : `- ${result.repository}: linked as read-only reference at ${result.path}. Do not edit files inside it.`;
            } catch (error) {
              return `- ${item.asked}: ${describeActionError(error)}`;
            }
          });
          return [...lines, ...problems.map((problem) => `- ${problem}`)].join("\n");
        }

        const outcomes =
          resolved.length === 0
            ? []
            : await port.addRepositories({
                featureId: target.featureId,
                ...(params.base_branch === undefined ? {} : { baseBranch: params.base_branch }),
                repositories: resolved.map((item) => ({
                  projectId: item.projectId,
                  branch: params.branch ?? null,
                })),
              });
        const install = outcomes.some((outcome) => outcome.outcome === "created")
          ? "\nDependencies are not installed in new worktrees; AGENTS.md lists each repository's install command."
          : "";
        return (
          [describeFeatureOutcomes(outcomes), ...problems.map((problem) => `- ${problem}`)]
            .filter((part) => part.length > 0)
            .join("\n") + install
        );
      }

      if (params.action === "rename_branch") {
        const folder = params.folder?.trim() ?? "";
        const branch = params.branch?.trim() ?? "";
        if (folder.length === 0 || branch.length === 0) {
          return "folder and branch are required when action is 'rename_branch'.";
        }
        const outcome = await port.renameMemberBranch({
          featureId: target.featureId,
          directory: folder,
          branch,
        });
        return outcome.ok
          ? `Renamed branch in ${folder}/ to ${quoteName(branch)}.`
          : `Could not rename branch in ${folder}/: ${outcome.reason ?? "refused."}`;
      }

      if (params.action === "upgrade_ref") {
        const refMembers = port
          .membersOf(target.featureId)
          .filter((member) => member.role === "ref");
        const requestedFolders: string[] = [];
        const errors: string[] = [];
        if (params.folder !== undefined && params.folder.trim().length > 0) {
          requestedFolders.push(params.folder.trim());
        } else if (params.repositories !== undefined && params.repositories.length > 0) {
          for (const asked of params.repositories) {
            const match = refMembers.find(
              (member) =>
                member.directory === asked ||
                member.repository.toLowerCase() === asked.toLowerCase(),
            );
            if (match !== undefined) requestedFolders.push(match.directory);
            else
              errors.push(
                `- ${asked}: no matching read-only ref repository in ${quoteName(target.name)}.`,
              );
          }
        } else {
          return refMembers.length === 0
            ? "This feature has no read-only ref repositories to upgrade."
            : `Specify folder (or repositories) to upgrade from ref to worktree: ${refMembers.map((member) => member.directory).join(", ")}.`;
        }
        const uniqueFolders = [...new Set(requestedFolders)];
        const outcomes = await mapConcurrent(uniqueFolders, 4, (directory) =>
          port.upgradeReferenceRepo({
            featureId: target.featureId,
            directory,
            branch: params.branch ?? null,
            baseBranch: params.base_branch ?? null,
          }),
        );
        const install = outcomes.some((outcome) => outcome.outcome === "created")
          ? "\nDependencies are not installed in new worktrees; AGENTS.md lists each repository's install command."
          : "";
        return (
          [describeFeatureOutcomes(outcomes), ...errors]
            .filter((part) => part.length > 0)
            .join("\n") + install
        );
      }

      const rawFolders =
        params.folders ?? (params.folder !== undefined ? [params.folder] : null);
      if (rawFolders === null || rawFolders.length === 0) {
        return "folder or folders is required when action is 'remove'.";
      }
      const uniqueFolders = [...new Set(rawFolders.map((f) => f.trim()).filter((f) => f.length > 0))];
      if (uniqueFolders.length === 0) {
        return "folder or folders is required when action is 'remove'.";
      }
      const gate = confirmStepGate(
        params.acknowledged,
        uniqueFolders.length === 1
          ? `This will remove ${uniqueFolders[0]}/ from feature ${target.featureId}, remove its worktree, and archive its threads. Call again with acknowledged true to proceed.`
          : `This will remove ${uniqueFolders.length} repositories (${uniqueFolders.map((f) => `${f}/`).join(", ")}) from feature ${target.featureId}, remove their worktrees, and archive their threads. Call again with acknowledged true to proceed.`,
      );
      if (gate !== null) return gate;

      const results = await mapConcurrent(uniqueFolders, 4, async (directory) => {
        try {
          const res = await port.removeRepository({
            featureId: target.featureId,
            directory,
            force: params.force,
          });
          return { directory, removed: res.removed, error: null as string | null };
        } catch (error) {
          return { directory, removed: false, error: describeActionError(error) };
        }
      });

      if (params.folders === undefined && uniqueFolders.length === 1) {
        const one = results[0];
        if (one === undefined) return "Nothing processed.";
        if (one.error !== null) return one.error;
        return one.removed
          ? `Removed ${one.directory}/ from the feature. Its branch is kept.`
          : `git did not take ${one.directory}/ back; it may need to be removed by hand.`;
      }

      return results
        .map((r) =>
          r.removed
            ? `- Removed ${r.directory}/ (branch kept).`
            : `- ${r.directory}/: not removed (${r.error ?? "git refused; try force: true or remove by hand"}).`,
        )
        .join("\n");
    },
  });
}
