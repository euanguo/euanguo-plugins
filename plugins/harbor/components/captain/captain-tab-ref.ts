/**
 * Lightweight tab reference and visibility predicate for the standalone
 * Harbor Captain right-panel tab.
 *
 * Kept separate from `captain-panel.tsx` so `app.tsx` can register the tab
 * and command palette action without statically bundling `CaptainPanel`,
 * `CrewBoardView`, `CaptainHeaderStrip`, or `CaptainHandoffDialog`.
 */
import type { ExperimentalThreadTabProps } from "@get-bb/plugin-sdk/app";
import { useThreadFeature } from "@/components/feature-hub/use-thread-feature";
import { useHarborStore } from "@/hooks/use-harbor-store";
import type { CaptainRecord } from "@/lib/domain/captain";

export const CAPTAIN_TAB_ID = "captain";

export const CAPTAIN_TAB_REF = {
  id: CAPTAIN_TAB_ID,
  context: { kind: "thread" as const },
  availability: "fixed" as const,
};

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

export function useCaptainPanelVisible({
  threadId,
  environment,
}: ExperimentalThreadTabProps): boolean {
  const captainSlice = useHarborStore((s) => s.captain);
  const { feature } = useThreadFeature(environment, threadId);

  return isCaptainPanelVisible({
    enabled: captainSlice.settings.enabled,
    captains: captainSlice.captains,
    threadId,
    hasFeatureHub: feature !== null,
  });
}
