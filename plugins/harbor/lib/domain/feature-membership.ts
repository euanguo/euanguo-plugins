/**
 * Canonical Feature membership and Feature Hub section rules.
 *
 * Single source of truth shared across the server (`locateForThread`,
 * `listFeatureThreads`, auto-wake on activity), agent tools
 * (`resolveFeatureTarget`, `wireAgentTools`), and frontend surfaces
 * (`useThreadFeature`, `FeatureHubPanel`, `buildFeatureThreadBoard`).
 *
 * Strictly pure TypeScript (no React, Node, or SDK runtime).
 */
import { isWithinPath } from "./feature-root.ts";
import {
  featureForPath,
  normalizeFeaturePath,
  type Feature,
  type FeatureAssignment,
  type FeatureMember,
} from "./features.ts";

export type FeatureThreadOrigin = "root" | "member" | "adopted" | "linked";

export const FEATURE_HUB_SECTIONS = ["threads", "delivery", "brief"] as const;
export type FeatureHubSection = (typeof FEATURE_HUB_SECTIONS)[number];

const LEGACY_SECTION_MAP: Readonly<Record<string, FeatureHubSection>> = {
  threads: "threads",
  delivery: "delivery",
  changes: "delivery",
  repos: "delivery",
  brief: "brief",
  overview: "brief",
  decisions: "brief",
};

/**
 * Normalizes an incoming Feature Hub section (including legacy 5-tab deep links
 * `overview`, `changes`, `repos`, `decisions`) into one of the 3 canonical tabs.
 */
export function resolveHubSection(
  value: unknown,
  fallback: FeatureHubSection = "threads",
): FeatureHubSection {
  if (typeof value !== "string") return fallback;
  return LEGACY_SECTION_MAP[value] ?? fallback;
}

/**
 * Default landing tab when opening Feature Hub without an explicit section:
 * - Urgent threads needing user attention always open on `Threads`.
 * - Otherwise unconfirmed agent draft decisions open on `Brief` for review.
 * - Otherwise land on `Threads` (including 0-thread starter state).
 */
export function resolveDefaultHubSection(input: {
  readonly needsYouCount?: number;
  readonly draftCount: number;
  readonly threadCount: number;
}): FeatureHubSection {
  if ((input.needsYouCount ?? 0) > 0) return "threads";
  if (input.draftCount > 0) return "brief";
  return "threads";
}

export interface FeatureMembershipMatch {
  readonly feature: Feature;
  readonly origin: FeatureThreadOrigin;
  readonly directory: string | null;
  readonly member: FeatureMember | null;
  readonly isLinked: boolean;
}

/**
 * Resolves which feature owns or includes a single thread/workspace context
 * using Harbor's canonical 4-tier precedence:
 * 1. Physical member repository directory (longest path prefix wins)
 * 2. Physical feature root directory (longest root prefix wins)
 * 3. Adopted external worktree environment (`adoptions[environmentId]`)
 * 4. Explicitly linked external thread (`threadLinks[threadId]`)
 */
export function resolveThreadFeatureMembership(input: {
  readonly threadId?: string | null;
  readonly environmentId?: string | null;
  readonly environmentPath?: string | null;
  readonly features: readonly Feature[];
  readonly members?: readonly FeatureMember[];
  readonly adoptions: FeatureAssignment;
  readonly threadLinks?: Readonly<Record<string, string>>;
  readonly includeArchived?: boolean;
}): FeatureMembershipMatch | null {
  const candidates = input.includeArchived
    ? input.features
    : input.features.filter((feature) => feature.state !== "archived");
  if (candidates.length === 0) return null;

  const candidateById = new Map(candidates.map((feature) => [feature.id, feature]));
  const rawPath = input.environmentPath ?? null;
  const normalizedPath =
    typeof rawPath === "string" && rawPath.trim().length > 0
      ? normalizeFeaturePath(rawPath)
      : null;

  // 1. Physical member repository match (most specific path first).
  if (normalizedPath !== null && input.members && input.members.length > 0) {
    let bestMember: FeatureMember | null = null;
    let bestLen = -1;
    for (const member of input.members) {
      if (!candidateById.has(member.featureId)) continue;
      const memberPath = normalizeFeaturePath(member.path);
      if (memberPath.length === 0) continue;
      if (isWithinPath(memberPath, normalizedPath) && memberPath.length > bestLen) {
        bestMember = member;
        bestLen = memberPath.length;
      }
    }
    if (bestMember !== null) {
      const feature = candidateById.get(bestMember.featureId);
      if (feature !== undefined) {
        return {
          feature,
          origin: "member",
          directory: bestMember.directory,
          member: bestMember,
          isLinked: false,
        };
      }
    }
  }

  // 2. Physical feature root folder match.
  if (normalizedPath !== null) {
    const byRoot = featureForPath(candidates, normalizedPath);
    if (byRoot !== null) {
      return {
        feature: byRoot,
        origin: "root",
        directory: null,
        member: null,
        isLinked: false,
      };
    }
  }

  // 3. Adopted external worktree environment.
  const envId = input.environmentId ?? null;
  if (envId !== null) {
    const adoptedId = input.adoptions[envId];
    if (adoptedId !== undefined) {
      const adopted = candidateById.get(adoptedId);
      if (adopted !== undefined) {
        return {
          feature: adopted,
          origin: "adopted",
          directory: null,
          member: null,
          isLinked: false,
        };
      }
    }
  }

  // 4. Explicitly linked external thread.
  const threadId = input.threadId ?? null;
  if (threadId !== null && input.threadLinks !== undefined) {
    const linkedId = input.threadLinks[threadId];
    if (linkedId !== undefined) {
      const linked = candidateById.get(linkedId);
      if (linked !== undefined) {
        return {
          feature: linked,
          origin: "linked",
          directory: null,
          member: null,
          isLinked: true,
        };
      }
    }
  }

  return null;
}

export interface ThreadMembershipCandidate {
  readonly id: string;
  readonly parentThreadId: string | null;
  readonly environmentId: string | null;
  readonly environmentPath: string | null;
  readonly extraEnvironments?: readonly {
    readonly environmentId: string;
    readonly environmentPath: string | null;
  }[];
  readonly isHidden?: boolean;
}

export interface ResolvedFeatureThreadMembership {
  readonly origin: FeatureThreadOrigin;
  readonly directory: string | null;
  readonly member: FeatureMember | null;
  /** True only when directly linked via `threadLinks` (not inherited from a parent). */
  readonly isLinked: boolean;
}

/**
 * Resolves membership for a full thread list against one target feature,
 * including child-thread inheritance when a child has no direct match of its own.
 */
export function resolveFeatureThreadMemberships(input: {
  readonly feature: Feature;
  readonly members: readonly FeatureMember[];
  readonly adoptions: FeatureAssignment;
  readonly threadLinks: Readonly<Record<string, string>>;
  readonly threads: readonly ThreadMembershipCandidate[];
}): ReadonlyMap<string, ResolvedFeatureThreadMembership> {
  const { feature, members, adoptions, threadLinks, threads } = input;
  const featureSlice = [feature];
  const featureMembers = members.filter((m) => m.featureId === feature.id);
  const memberships = new Map<string, ResolvedFeatureThreadMembership>();

  // Pass 1: direct matches (path -> adoption -> explicit link), checking every
  // attached work environment before falling back to explicit thread links.
  for (const thread of threads) {
    if (thread.isHidden) continue;
    const candidates =
      thread.extraEnvironments && thread.extraEnvironments.length > 0
        ? [
            {
              environmentId: thread.environmentId,
              environmentPath: thread.environmentPath,
            },
            ...thread.extraEnvironments,
          ]
        : [
            {
              environmentId: thread.environmentId,
              environmentPath: thread.environmentPath,
            },
          ];
    let match: ReturnType<typeof resolveThreadFeatureMembership> = null;
    for (const candidate of candidates) {
      const resolved = resolveThreadFeatureMembership({
        threadId: thread.id,
        environmentId: candidate.environmentId,
        environmentPath: candidate.environmentPath,
        features: featureSlice,
        members: featureMembers,
        adoptions,
        threadLinks: undefined,
        includeArchived: true,
      });
      if (resolved !== null) {
        match = resolved;
        break;
      }
    }
    if (match === null) {
      match = resolveThreadFeatureMembership({
        threadId: thread.id,
        environmentId: null,
        environmentPath: null,
        features: featureSlice,
        members: featureMembers,
        adoptions,
        threadLinks,
        includeArchived: true,
      });
    }
    if (match !== null) {
      memberships.set(thread.id, {
        origin: match.origin,
        directory: match.directory,
        member: match.member,
        isLinked: match.isLinked,
      });
    }
  }

  // Pass 2: child threads inherit their parent's feature membership when they
  // have no direct match of their own.
  let propagated = true;
  while (propagated) {
    propagated = false;
    for (const thread of threads) {
      if (thread.isHidden || memberships.has(thread.id)) continue;
      if (thread.parentThreadId === null) continue;
      const parentMembership = memberships.get(thread.parentThreadId);
      if (parentMembership !== undefined) {
        memberships.set(thread.id, {
          ...parentMembership,
          isLinked: false,
        });
        propagated = true;
      }
    }
  }

  return memberships;
}
