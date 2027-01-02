/**
 * Lightweight tab reference and visibility hook for the standalone Harbor
 * Captain right-panel tab.
 *
 * Kept separate from `captain-panel.tsx` so `app.tsx` can register the tab
 * and command palette action without statically bundling `CaptainPanel`,
 * `CrewBoardView`, `CaptainHeaderStrip`, or `CaptainHandoffDialog`.
 */
import type { ExperimentalThreadTabProps } from "@get-bb/plugin-sdk/app";
import {
  isCaptainPanelVisible,
  resolveCaptainPanelVisibility,
  type CaptainPanelStateInput,
  type CaptainPanelVisibilityInput,
} from "@/components/captain/captain-visibility";
import { useThreadFeature } from "@/components/feature-hub/use-thread-feature";
import { useHarborStore } from "@/hooks/use-harbor-store";

export {
  isCaptainPanelVisible,
  resolveCaptainPanelVisibility,
  type CaptainPanelStateInput,
  type CaptainPanelVisibilityInput,
};

export const CAPTAIN_TAB_ID = "captain";

export const CAPTAIN_TAB_REF = {
  id: CAPTAIN_TAB_ID,
  context: { kind: "thread" as const },
  availability: "fixed" as const,
};

export function useCaptainPanelVisible({
  threadId,
  environment,
}: ExperimentalThreadTabProps): boolean {
  const captainSlice = useHarborStore((s) => s.captain);
  const { api, environmentId, environmentPath } = useThreadFeature(
    environment,
    threadId,
  );

  return resolveCaptainPanelVisibility({
    enabled: captainSlice.settings.enabled,
    captains: captainSlice.captains,
    threadId,
    environmentId,
    environmentPath,
    features: api.features,
    members: api.members,
    adoptions: api.adoptions,
    threadLinks: api.threadLinks,
  });
}
