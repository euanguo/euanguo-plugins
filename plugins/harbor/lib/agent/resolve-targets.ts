/**
 * Unified target resolution (id, exact name/alias/slug/path, or unique
 * substring match) across bb projects, Harbor groups, environments, and
 * features.
 */

import type { Feature } from "../domain/features.ts";
import type { WorkspaceEnvironmentDescriptor } from "../domain/workspace.ts";
import type { SidebarIndex } from "./index-cache.ts";
import { quoteName } from "./instructions.ts";

export interface SidebarLookupDeps {
  index(): SidebarIndex | null;
  refreshIndex(options?: { readonly afterWrite?: boolean }): Promise<unknown>;
}

export interface ResolvableProject {
  readonly id: string;
  readonly name: string;
}

export interface ResolvableGroup {
  readonly id: string;
  readonly name: string;
}

export interface TargetMatchRules<T> {
  readonly kind: string;
  readonly id: (item: T) => string;
  readonly exactTiers: readonly ((item: T) => readonly (string | null | undefined)[])[];
  readonly partial: (item: T) => readonly (string | null | undefined)[];
  readonly label: (item: T) => string;
  readonly blankMessage?: (asked: string) => string;
  readonly notFoundMessage?: (asked: string) => string;
}

function normalizedValues(
  candidates: readonly (string | null | undefined)[],
): string[] {
  const out: string[] = [];
  for (const candidate of candidates) {
    if (typeof candidate !== "string") continue;
    const trimmed = candidate.trim().toLowerCase();
    if (trimmed.length > 0) out.push(trimmed);
  }
  return out;
}

export function resolveSingleTarget<T>(
  items: readonly T[],
  asked: string,
  rules: TargetMatchRules<T>,
): { readonly match: T } | { readonly problem: string } {
  const trimmed = asked.trim();
  const needle = trimmed.toLowerCase();
  if (needle.length === 0) {
    return {
      problem:
        rules.blankMessage?.(asked) ??
        `${quoteName(asked)}: ${rules.kind} name or id cannot be blank.`,
    };
  }

  const byId = items.filter((item) => rules.id(item) === trimmed);
  let matches: readonly T[] = byId;

  if (matches.length === 0) {
    for (const tier of rules.exactTiers) {
      const exact = items.filter((item) =>
        normalizedValues(tier(item)).includes(needle),
      );
      if (exact.length > 0) {
        matches = exact;
        break;
      }
    }
  }

  if (matches.length === 0) {
    matches = items.filter((item) =>
      normalizedValues(rules.partial(item)).some((value) => value.includes(needle)),
    );
  }

  const single = matches[0];
  if (matches.length === 1 && single !== undefined) {
    return { match: single };
  }
  if (matches.length === 0) {
    return {
      problem:
        rules.notFoundMessage?.(asked) ??
        `${quoteName(asked)}: no ${rules.kind} by that name or id.`,
    };
  }
  return {
    problem: `${quoteName(asked)}: matches ${matches.map(rules.label).join(", ")}; pass the exact name or id.`,
  };
}

export function resolveSingleProject(
  projects: readonly ResolvableProject[],
  asked: string,
): { project: ResolvableProject } | { problem: string } {
  const result = resolveSingleTarget(projects, asked, {
    kind: "bb project",
    id: (project) => project.id,
    exactTiers: [(project) => [project.name]],
    partial: (project) => [project.name],
    label: (project) => quoteName(project.name),
  });
  return "match" in result ? { project: result.match } : result;
}

export async function resolveProjects(
  loadProjects: () => Promise<readonly ResolvableProject[]>,
  requested: readonly string[],
): Promise<{
  resolved: { projectId: string; asked: string }[];
  problems: string[];
}> {
  const projects = await loadProjects();
  const resolved: { projectId: string; asked: string }[] = [];
  const problems: string[] = [];
  for (const asked of requested) {
    const match = resolveSingleProject(projects, asked);
    if ("project" in match) {
      resolved.push({ projectId: match.project.id, asked });
    } else {
      problems.push(match.problem);
    }
  }
  return { resolved, problems };
}

export function resolveGroupTarget<T extends ResolvableGroup>(
  groups: readonly T[],
  asked: string,
): { group: T } | { problem: string } {
  const result = resolveSingleTarget(groups, asked, {
    kind: "Harbor group",
    id: (group) => group.id,
    exactTiers: [(group) => [group.name]],
    partial: (group) => [group.name],
    label: (group) => `${quoteName(group.name)} (${group.id})`,
  });
  return "match" in result ? { group: result.match } : result;
}

export function resolveEnvironmentTarget(
  environments: readonly WorkspaceEnvironmentDescriptor[],
  asked: string,
): { environment: WorkspaceEnvironmentDescriptor } | { problem: string } {
  const result = resolveSingleTarget(environments, asked, {
    kind: "worktree/environment",
    id: (env) => env.id,
    exactTiers: [
      (env) => [env.name],
      (env) => [env.path],
      (env) => [env.branchName],
    ],
    partial: (env) => [env.name, env.branchName, env.path],
    label: (env) => {
      const display = env.name ?? env.branchName ?? env.path ?? env.id;
      return `${quoteName(display)} (${env.id})`;
    },
  });
  return "match" in result ? { environment: result.match } : result;
}

export function resolveFeatureByTarget(
  features: readonly Feature[],
  asked: string,
): { feature: Feature } | { problem: string } {
  const result = resolveSingleTarget(features, asked, {
    kind: "feature",
    id: (feature) => feature.id,
    exactTiers: [(feature) => [feature.slug, feature.name]],
    partial: (feature) => [feature.name, feature.slug],
    label: (feature) => `${quoteName(feature.name)} (${feature.id})`,
  });
  return "match" in result ? { feature: result.match } : result;
}

/**
 * Resolve one or more selectors against `SidebarIndex`.
 *
 * When the cached index is populated and a selector misses (e.g., right after
 * another tool created a group or project), refreshes the index once before
 * failing. When no index exists at all, returns raw trimmed selectors unchanged
 * so callers with a cold startup cache can still target explicit ids.
 */
export async function resolveSidebarSelectors<T>(
  deps: SidebarLookupDeps,
  selectors: readonly string[],
  extract: (index: SidebarIndex) => readonly T[],
  resolveOne: (items: readonly T[], asked: string) => { readonly match: T } | { readonly problem: string },
  idOf: (item: T) => string,
): Promise<{ readonly ids: readonly string[]; readonly problems: readonly string[] }> {
  let index = deps.index();
  if (index === null) {
    await deps.refreshIndex({ afterWrite: true });
    index = deps.index();
  }
  if (index === null) {
    return {
      ids: selectors.map((s) => s.trim()),
      problems: [],
    };
  }

  let items = extract(index);
  let outcomes = selectors.map((asked) => ({
    asked,
    result: resolveOne(items, asked),
  }));
  if (outcomes.some((entry) => "problem" in entry.result)) {
    await deps.refreshIndex({ afterWrite: true });
    const fresh = deps.index();
    if (fresh !== null) {
      items = extract(fresh);
      outcomes = selectors.map((asked) => ({
        asked,
        result: resolveOne(items, asked),
      }));
    }
  }

  const ids: string[] = [];
  const problems: string[] = [];
  for (const entry of outcomes) {
    if ("match" in entry.result) ids.push(idOf(entry.result.match));
    else problems.push(entry.result.problem);
  }
  return { ids, problems };
}
