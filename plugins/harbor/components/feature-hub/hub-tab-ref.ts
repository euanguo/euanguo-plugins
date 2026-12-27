import {
  resolveHubSection,
  resolveThreadFeatureMembership,
  type FeatureHubSection,
} from "../../lib/domain/feature-membership.ts";
import type {
  Feature,
  FeatureAssignment,
  FeatureMember,
} from "../../lib/domain/features.ts";

export { resolveHubSection, type FeatureHubSection };

export const FEATURE_HUB_TAB_ID = "feature-hub";

export type FeatureHubTabTarget = {
  readonly section?: FeatureHubSection;
  readonly directory: string | null;
};

/**
 * Resolves the Hub repo directory for a workspace inside a feature, or null when
 * sitting at the feature root folder itself.
 */
export function hubDirectoryForWorkspace(input: {
  readonly featureId: string | null;
  readonly featureName?: string | null;
  readonly parentKey: string | null;
  readonly kind: string;
  readonly label: string;
  readonly path: string | null;
}): string | null {
  if (input.featureId === null || input.path === null) return null;
  const isMember =
    input.parentKey !== null ||
    input.kind === "git-worktree" ||
    (input.featureName !== null &&
      input.featureName !== undefined &&
      input.label !== input.featureName);
  if (!isMember) return null;
  const trimmed = input.path.replace(/\/+$/u, "");
  const slash = trimmed.lastIndexOf("/");
  const base = slash === -1 ? trimmed : trimmed.slice(slash + 1);
  return base.length > 0 ? base : input.label;
}

const ACCEPTED_SECTIONS = new Set<string>([
  "now",
  "threads",
  "delivery",
  "brief",
  // Legacy 5-tab deep-link strings mapped cleanly via `resolveHubSection`.
  "overview",
  "changes",
  "repos",
  "decisions",
]);

/** Builds a stable deduplication key for incoming Feature Hub deep-link targets. */
export function buildHubTargetKey(input: {
  readonly featureId: string;
  readonly section?: FeatureHubSection;
  readonly directory?: string | null;
  readonly targetSeq?: number;
}): string {
  return `${input.featureId}\u0000${input.targetSeq ?? "init"}\u0000${input.section ?? ""}\u0000${input.directory ?? ""}`;
}

export const FEATURE_HUB_TAB_REF = {
  id: FEATURE_HUB_TAB_ID,
  context: { kind: "thread" as const },
  availability: "fixed" as const,
  experimental_target: {
    validate(value: unknown): value is FeatureHubTabTarget {
      if (typeof value !== "object" || value === null || Array.isArray(value)) {
        return false;
      }
      const record = value as Record<string, unknown>;
      if (
        record.section !== undefined &&
        (typeof record.section !== "string" || !ACCEPTED_SECTIONS.has(record.section))
      ) {
        return false;
      }
      if (
        record.directory !== undefined &&
        record.directory !== null &&
        typeof record.directory !== "string"
      ) {
        return false;
      }
      return true;
    },
  },
};

/**
 * Resolves which active or parked Harbor feature owns or includes a thread pane
 * using Harbor's canonical 4-tier membership rules.
 */
export function resolveThreadFeature(input: {
  readonly threadId?: string | null;
  readonly environmentId: string | null;
  readonly environmentPath: string | null;
  readonly features: readonly Feature[];
  readonly members?: readonly FeatureMember[];
  readonly adoptions: FeatureAssignment;
  readonly threadLinks?: Readonly<Record<string, string>>;
}): Feature | null {
  return (
    resolveThreadFeatureMembership({
      threadId: input.threadId ?? null,
      environmentId: input.environmentId,
      environmentPath: input.environmentPath,
      features: input.features,
      members: input.members,
      adoptions: input.adoptions,
      threadLinks: input.threadLinks,
    })?.feature ?? null
  );
}
