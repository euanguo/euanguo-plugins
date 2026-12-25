import { useEffect, useMemo, useRef } from "react";
import {
  experimental_lazy,
  type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import { Skeleton } from "@bb-ui/skeleton";
import {
  useBbHosts,
  useChannelsList,
  useStewardSettings,
  useStewardsList,
} from "../../hooks/use-steward-data.ts";
import { useStewardNavigate } from "../../hooks/use-steward-navigation.ts";
import { useIsCompactViewport } from "../../hooks/use-steward-viewport.ts";
import { useStewardI18n } from "../../lib/i18n/index.ts";
import {
  readLastVisitedRoute,
  recordLastVisitedRoute,
} from "../../lib/ui/nav-history.ts";
import {
  isStewardTopLevelRoute,
  parseStewardRoute,
} from "../../lib/ui/route.ts";
import { MobileNavBar } from "../mobile/MobileNavBar.tsx";
import { StewardErrorBanner } from "../shared/StewardErrorBanner.tsx";

const LazyChatsView = experimental_lazy(() =>
  import("../mobile/ChatsView.tsx").then((mod) => ({
    default: mod.ChatsView,
  })),
);

const LazyInboxView = experimental_lazy(() =>
  import("../views/InboxView.tsx").then((mod) => ({
    default: mod.InboxView,
  })),
);

const LazyRoutinesView = experimental_lazy(() =>
  import("../views/RoutinesView.tsx").then((mod) => ({
    default: mod.RoutinesView,
  })),
);

const LazyConsoleView = experimental_lazy(() =>
  import("../views/ConsoleView.tsx").then((mod) => ({
    default: mod.ConsoleView,
  })),
);

const LazyChannelView = experimental_lazy(() =>
  import("../channels/ChannelView.tsx").then((mod) => ({
    default: mod.ChannelView,
  })),
);

const LazyStewardChatView = experimental_lazy(() =>
  import("./StewardChatView.tsx").then((mod) => ({
    default: mod.StewardChatView,
  })),
);

function RootLanding({ compact }: { readonly compact: boolean }) {
  const { t } = useStewardI18n();
  const navigate = useStewardNavigate();
  const { stewards, loading, error, refresh } = useStewardsList();
  const { channels, loading: channelsLoading } = useChannelsList({
    pauseWhenHidden: false,
  });
  const redirectedRef = useRef(false);

  useEffect(() => {
    if (loading || error || redirectedRef.current) return;
    const lastTarget = readLastVisitedRoute();
    if (
      lastTarget?.view === "channel" &&
      channelsLoading &&
      channels.length === 0
    ) {
      return;
    }
    redirectedRef.current = true;
    if (compact) {
      navigate.toChats({ replace: true, recordSource: false });
      return;
    }
    const needsYou = stewards.reduce(
      (sum, entry) => sum + entry.now.needsYouCount,
      0,
    );
    if (needsYou > 0) {
      navigate.toInbox("needs_you", { replace: true, recordSource: false });
      return;
    }
    if (
      lastTarget?.view === "steward" &&
      lastTarget.slug &&
      stewards.some((entry) => entry.steward.slug === lastTarget.slug)
    ) {
      navigate.toSteward(lastTarget.slug, lastTarget.chatId ?? undefined, {
        replace: true,
        recordSource: false,
      });
      return;
    }
    if (
      lastTarget?.view === "channel" &&
      lastTarget.channelId &&
      channels.some((channel) => channel.id === lastTarget.channelId)
    ) {
      navigate.toChannel(lastTarget.channelId, {
        replace: true,
        recordSource: false,
      });
      return;
    }
    navigate.toInbox("needs_you", { replace: true, recordSource: false });
  }, [loading, error, stewards, compact, navigate, channels, channelsLoading]);

  if (error) {
    return (
      <div className="p-6">
        <StewardErrorBanner
          title={t("common.error")}
          message={error}
          onRetry={refresh}
        />
      </div>
    );
  }

  return (
    <div className="space-y-3 p-6">
      <Skeleton className="h-9 w-56" />
      <Skeleton className="h-48 w-full" />
    </div>
  );
}

export function StewardWorkspacePage({ subPath }: PluginNavPanelProps) {
  const route = useMemo(() => parseStewardRoute(subPath), [subPath]);
  const navigate = useStewardNavigate();
  const isCompact = useIsCompactViewport();
  const { stewards } = useStewardsList();
  const { settings } = useStewardSettings();
  const { hosts } = useBbHosts();

  useEffect(() => {
    navigate.setActive(route);
  }, [route, navigate]);

  useEffect(() => {
    if (route.view === "steward" && route.slug) {
      recordLastVisitedRoute(route);
    } else if (route.view === "channel" && route.channelId) {
      recordLastVisitedRoute(route);
    }
  }, [route]);

  const needsYouCount = useMemo(
    () => stewards.reduce((sum, entry) => sum + entry.now.needsYouCount, 0),
    [stewards],
  );
  const unseenTotal = useMemo(
    () => stewards.reduce((sum, entry) => sum + entry.now.unseenCount, 0),
    [stewards],
  );
  const consoleAlert =
    Boolean(settings?.globalPaused) || hosts.some((host) => !host.connected);

  const isRootRoute =
    route.view === "root" || (route.view === "steward" && route.slug === null);
  const activeStewardKey = useMemo(() => {
    if (route.view !== "steward" || !route.slug) return "__default__";
    return (
      stewards.find((entry) => entry.steward.slug === route.slug)?.steward.id ??
      route.slug
    );
  }, [route, stewards]);

  let content: React.ReactNode;
  if (isRootRoute) {
    content = <RootLanding compact={isCompact} />;
  } else if (route.view === "chats") {
    content = <LazyChatsView needsYouCount={needsYouCount} />;
  } else if (route.view === "inbox") {
    content = <LazyInboxView tab={route.tab} />;
  } else if (route.view === "routines") {
    content = <LazyRoutinesView mode={route.mode} />;
  } else if (route.view === "console") {
    content = <LazyConsoleView />;
  } else if (route.view === "channel") {
    content = <LazyChannelView key={route.channelId} channelId={route.channelId} />;
  } else if (route.view === "steward") {
    content = <LazyStewardChatView key={activeStewardKey} route={route} />;
  } else {
    content = null;
  }

  return (
    <div
      data-bb-plugin="steward"
      className="relative flex h-full min-h-0 w-full flex-col overflow-hidden bg-background text-foreground"
    >
      <div className="min-h-0 flex-1 overflow-hidden">{content}</div>
      {isCompact && !isRootRoute && isStewardTopLevelRoute(route) ? (
        <MobileNavBar
          route={route}
          needsYouCount={needsYouCount}
          unseenChatsCount={unseenTotal}
          consoleAlert={consoleAlert}
        />
      ) : null}
    </div>
  );
}
