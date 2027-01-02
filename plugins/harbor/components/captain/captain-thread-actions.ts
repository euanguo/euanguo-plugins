/**
 * Universal Harbor Captain `experimental_threadAction` data hook and
 * lightweight re-exports.
 *
 * Keeps `app.tsx` free of heavy Captain UI imports (`captain-panel`,
 * `captain-requests-banner`, `captain-header-strip`, `captain-handoff-dialog`).
 */
import { useMemo } from "react";
import {
  experimental_useSidebarThreads as useSidebarThreads,
  type PluginThreadActionDataInput,
} from "@get-bb/plugin-sdk/app";
import {
  CAPTAIN_TAB_OPEN_MAX_RETRIES,
  CAPTAIN_TAB_OPEN_RETRY_MS,
  buildCaptainCrewBulkThreadAction,
  buildCaptainCrewThreadAction,
  buildCaptainRoleThreadAction,
  openTabWithRetry,
  type CaptainThreadActionData,
} from "@/components/captain/captain-thread-action-builders";
import { useCaptainTreeActions } from "@/hooks/use-captain-tree-actions";
import { useHarborStore } from "@/hooks/use-harbor-store";
import type { FeatureStateSlice } from "@/lib/ui/harbor-store";

export {
  CAPTAIN_TAB_OPEN_MAX_RETRIES,
  CAPTAIN_TAB_OPEN_RETRY_MS,
  buildCaptainCrewBulkThreadAction,
  buildCaptainCrewThreadAction,
  buildCaptainRoleThreadAction,
  openTabWithRetry,
  type CaptainThreadActionData,
};

const EMPTY_FEATURES_SLICE: FeatureStateSlice = {
  features: [],
  members: [],
  refLinks: [],
  adoptions: {},
  threadLinks: {},
  dispatchPolicies: {},
  homeProjects: {},
  featureProjectIds: [],
  meta: {},
  ready: false,
};

const DISABLED_CAPTAIN_THREAD_ACTION_DATA: CaptainThreadActionData = {
  enabled: false,
  activeCaptains: [],
  captainOfThread: () => undefined,
  memberOfThread: () => undefined,
  onPromoteCaptain: () => Promise.resolve(false),
  onDemoteCaptain: () => {},
  onAdoptToCaptain: () => {},
  onReleaseFromCaptain: () => {},
  features: [],
  members: [],
  adoptions: {},
  threadLinks: {},
};

export function useCaptainThreadActionData(
  _input?: PluginThreadActionDataInput,
): CaptainThreadActionData {
  const enabled = useHarborStore((s) => s.captain.settings.enabled);
  const { threads } = useSidebarThreads({ experimental_enabled: enabled });
  const captain = useCaptainTreeActions({ threads });
  const features = useHarborStore((s) => (enabled ? s.features : EMPTY_FEATURES_SLICE));

  return useMemo(() => {
    if (!enabled || !captain.enabled) return DISABLED_CAPTAIN_THREAD_ACTION_DATA;
    return {
      enabled: true,
      activeCaptains: captain.activeCaptains,
      captainOfThread: captain.captainOfThread,
      memberOfThread: captain.memberOfThread,
      onPromoteCaptain: captain.onPromoteCaptain,
      onDemoteCaptain: captain.onDemoteCaptain,
      onAdoptToCaptain: captain.onAdoptToCaptain,
      onReleaseFromCaptain: captain.onReleaseFromCaptain,
      features: features.features,
      members: features.members,
      adoptions: features.adoptions,
      threadLinks: features.threadLinks,
    };
  }, [
    captain,
    enabled,
    features.adoptions,
    features.features,
    features.members,
    features.threadLinks,
  ]);
}
