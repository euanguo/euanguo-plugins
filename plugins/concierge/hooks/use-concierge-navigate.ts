import { useMemo } from "react";
import { useBbNavigate } from "@get-bb/plugin-sdk/app";
import {
  getActiveConciergeRoute,
  popNavOrigin,
  pushNavOrigin,
  recordLastDesktopTarget,
  setActiveConciergeRoute,
} from "../lib/ui/nav-history.ts";
import {
  CONCIERGE_PANEL_PATH,
  type ConciergeRoute,
  type InboxTab,
  type RoutinesTab,
  formatConciergeSubPath,
  isTopLevelRoute,
} from "../lib/ui/subpath.ts";

export interface ConciergeNavigateOptions {
  readonly recordOrigin?: boolean;
}

export interface ConciergeNavigator {
  readonly to: (route: ConciergeRoute, options?: ConciergeNavigateOptions) => void;
  readonly toChats: () => void;
  readonly toInbox: (tab?: InboxTab) => void;
  readonly toRoutines: (tab?: RoutinesTab) => void;
  readonly toConsole: () => void;
  readonly toAgent: (agentId: string, options?: ConciergeNavigateOptions) => void;
  readonly toChannel: (channelId: string, options?: ConciergeNavigateOptions) => void;
  readonly goBack: (fallback?: ConciergeRoute) => void;
}

/**
 * Typed navigation helper bound to Concierge's panel root with origin-stack back tracking.
 */
export function useConciergeNavigate(): ConciergeNavigator {
  const navigate = useBbNavigate();

  return useMemo(() => {
    const navigateDirect = (route: ConciergeRoute) => {
      setActiveConciergeRoute(route);
      if (!isTopLevelRoute(route)) {
        recordLastDesktopTarget(route);
      }
      navigate.toPluginPanel(CONCIERGE_PANEL_PATH, {
        subPath: formatConciergeSubPath(route),
      });
    };

    const to = (
      route: ConciergeRoute,
      options?: ConciergeNavigateOptions,
    ) => {
      const current = getActiveConciergeRoute();
      if (
        options?.recordOrigin !== false &&
        isTopLevelRoute(current) &&
        !isTopLevelRoute(route)
      ) {
        pushNavOrigin(current);
      }
      navigateDirect(route);
    };

    return {
      to,
      toChats: () => to({ view: "chats" }),
      toInbox: (tab: InboxTab = "needs_you") => to({ view: "inbox", tab }),
      toRoutines: (tab: RoutinesTab = "schedules") =>
        to({ view: "routines", tab }),
      toConsole: () => to({ view: "console" }),
      toAgent: (agentId: string, options?: ConciergeNavigateOptions) =>
        to({ view: "agent", agentId }, options),
      toChannel: (channelId: string, options?: ConciergeNavigateOptions) =>
        to({ view: "channel", channelId }, options),
      goBack: (fallback: ConciergeRoute = { view: "chats" }) => {
        navigateDirect(popNavOrigin(fallback));
      },
    };
  }, [navigate]);
}
