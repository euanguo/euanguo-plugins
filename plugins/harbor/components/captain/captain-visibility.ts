/**
 * Pure visibility predicates for the standalone Harbor Captain right-panel tab
 * and `open-captain` command palette action.
 *
 * Kept free of React, SDK runtime hooks, and `@/` path aliases so Node tests
 * import it directly with `--experimental-strip-types`, and both entrypoints
 * share one 4-tier `resolveThreadFeature` check with zero drift.
 */
import { resolveThreadFeature } from "../feature-hub/hub-tab-ref.ts";
import type { CaptainRecord } from "../../lib/domain/captain.ts";
import type {
  Feature,
  FeatureAssignment,
  FeatureMember,
} from "../../lib/domain/features.ts";

export interface CaptainPanelVisibilityInput {
  readonly enabled: boolean;
  readonly captains: readonly Pick<CaptainRecord, "threadId" | "scopeKind" | "state">[];
  readonly threadId: string | null;
  readonly hasFeatureHub: boolean;
}

/**
 * Visible when Captain mode is enabled and the thread is an active/paused
 * Captain that is either `standalone` or a `feature` Captain not currently
 * surfaced by Feature Hub.
 */
export function isCaptainPanelVisible(input: CaptainPanelVisibilityInput): boolean {
  if (!input.enabled || input.threadId === null) return false;
  const captain = input.captains.find(
    (entry) =>
      entry.threadId === input.threadId &&
      (entry.state === "active" || entry.state === "paused"),
  );
  if (captain === undefined) return false;
  return captain.scopeKind === "standalone" || !input.hasFeatureHub;
}

export interface CaptainPanelStateInput {
  readonly enabled: boolean;
  readonly captains: readonly Pick<CaptainRecord, "threadId" | "scopeKind" | "state">[];
  readonly threadId: string | null;
  readonly environmentId: string | null;
  readonly environmentPath: string | null;
  readonly features: readonly Feature[];
  readonly members?: readonly FeatureMember[];
  readonly adoptions: FeatureAssignment;
  readonly threadLinks?: Readonly<Record<string, string>>;
}

/**
 * Evaluates standalone/fallback Captain tab availability against the canonical
 * 4-tier `resolveThreadFeature` membership resolver.
 */
export function resolveCaptainPanelVisibility(input: CaptainPanelStateInput): boolean {
  if (!input.enabled || input.threadId === null) return false;
  const captain = input.captains.find(
    (entry) =>
      entry.threadId === input.threadId &&
      (entry.state === "active" || entry.state === "paused"),
  );
  if (captain === undefined) return false;
  if (captain.scopeKind === "standalone") return true;
  const feature = resolveThreadFeature({
    threadId: input.threadId,
    environmentId: input.environmentId,
    environmentPath: input.environmentPath,
    features: input.features,
    members: input.members,
    adoptions: input.adoptions,
    threadLinks: input.threadLinks,
  });
  return feature === null;
}
