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
  buildCaptainCrewBulkThreadAction,
  buildCaptainCrewThreadAction,
  buildCaptainRoleThreadAction,
  type CaptainThreadActionData,
} from "@/components/captain/captain-thread-action-builders";
import { useCaptainTreeActions } from "@/hooks/use-captain-tree-actions";
import { useHarborStore } from "@/hooks/use-harbor-store";

export {
  buildCaptainCrewBulkThreadAction,
  buildCaptainCrewThreadAction,
  buildCaptainRoleThreadAction,
  type CaptainThreadActionData,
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
  const { threads } = useSidebarThreads();
  const captain = useCaptainTreeActions({ threads });
  const features = useHarborStore((s) => s.features);

  return useMemo(() => {
    if (!captain.enabled) return DISABLED_CAPTAIN_THREAD_ACTION_DATA;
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
  }, [captain, features.adoptions, features.features, features.members, features.threadLinks]);
}
