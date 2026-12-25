import { useMemo } from "react";
import { useBbNavigate } from "@get-bb/plugin-sdk/app";
import {
  clearNavSources,
  getActiveStewardRoute,
  popNavSource,
  pushNavSource,
  setActiveStewardRoute,
} from "../lib/ui/nav-history.ts";
import {
  buildStewardRoute,
  isStewardTopLevelRoute,
  type StewardAppRoute,
  type StewardInboxTab,
  type StewardRoutinesMode,
} from "../lib/ui/route.ts";

export interface StewardNavigateOptions {
  readonly replace?: boolean;
  readonly recordSource?: boolean;
}

export interface StewardNavigator {
  readonly go: (route: StewardAppRoute, options?: StewardNavigateOptions) => void;
  readonly setActive: (route: StewardAppRoute) => void;
  readonly toChats: (options?: StewardNavigateOptions) => void;
  readonly toInbox: (
    tab?: StewardInboxTab,
    options?: StewardNavigateOptions,
  ) => void;
  readonly toRoutines: (
    mode?: StewardRoutinesMode,
    options?: StewardNavigateOptions,
  ) => void;
  readonly toConsole: (options?: StewardNavigateOptions) => void;
  readonly toSteward: (
    slug: string,
    chatId?: string | null,
    options?: StewardNavigateOptions,
  ) => void;
  readonly toChannel: (
    channelId: string,
    options?: StewardNavigateOptions,
  ) => void;
  readonly back: (fallback?: StewardAppRoute) => void;
}

export function useStewardNavigate(): StewardNavigator {
  const navigate = useBbNavigate();
  return useMemo<StewardNavigator>(() => {
    const go = (route: StewardAppRoute, options?: StewardNavigateOptions) => {
      if (isStewardTopLevelRoute(route)) {
        clearNavSources();
      } else if (options?.recordSource !== false) {
        const active = getActiveStewardRoute();
        if (isStewardTopLevelRoute(active)) {
          pushNavSource(active);
        }
      }
      navigate.toPluginPanel("steward", {
        subPath: buildStewardRoute(route),
        replace: options?.replace,
      });
    };

    return {
      go,
      setActive: (route) => {
        setActiveStewardRoute(route);
      },
      toChats: (options) => go({ view: "chats" }, options),
      toInbox: (tab = "needs_you", options) =>
        go({ view: "inbox", tab }, options),
      toRoutines: (mode = "list", options) =>
        go({ view: "routines", mode }, options),
      toConsole: (options) => go({ view: "console" }, options),
      toSteward: (slug, chatId, options) =>
        go(
          {
            view: "steward",
            slug,
            chatId: chatId ?? null,
            legacy: false,
          },
          options,
        ),
      toChannel: (channelId, options) =>
        go({ view: "channel", channelId }, options),
      back: (fallback = { view: "chats" }) => {
        const target = popNavSource(fallback);
        navigate.toPluginPanel("steward", {
          subPath: buildStewardRoute(target),
          replace: true,
        });
      },
    };
  }, [navigate]);
}
