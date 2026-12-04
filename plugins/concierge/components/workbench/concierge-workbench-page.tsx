import { useEffect, useRef, useState } from "react";
import type { PluginNavPanelProps } from "@get-bb/plugin-sdk/app";
import { DelayedLoading } from "@bb-ui/delayed-loading";
import { useIsCompactViewport } from "@bb-ui/hooks/use-compact-viewport";
import { Skeleton } from "@bb-ui/skeleton";
import {
  useConciergeNavigate,
  useConciergePrefetch,
  useConciergeWorkspace,
} from "../../hooks/index.ts";
import {
  readLastDesktopTarget,
  recordLastDesktopTarget,
  setActiveConciergeRoute,
} from "../../lib/ui/nav-history.ts";
import {
  isRootSubPath,
  isTopLevelRoute,
  parseConciergeSubPath,
} from "../../lib/ui/subpath.ts";
import { ChannelView } from "../channels/channel-view.tsx";
import { NewChannelDialog } from "../channels/new-channel-dialog.tsx";
import { AgentChatView } from "../chat/agent-chat-view.tsx";
import { ChatsView } from "../chats/chats-view.tsx";
import { InboxView } from "../inbox/inbox-view.tsx";
import { RoutinesView } from "../routines/routines-view.tsx";
import { NewAgentDialog } from "../sidebar/new-agent-dialog.tsx";
import { ConciergeLocaleProvider } from "../ui/locale-context.tsx";
import { MobileNavBar } from "../ui/mobile-nav-bar.tsx";
import { UsageView } from "../usage/usage-view.tsx";

export function ConciergeWorkbenchPage({ subPath }: PluginNavPanelProps) {
  const { data, loading, isRefreshing, refresh } = useConciergeWorkspace();
  const prefetch = useConciergePrefetch();
  const nav = useConciergeNavigate();
  const isCompact = useIsCompactViewport();
  const route = parseConciergeSubPath(subPath);
  const agents = data?.agents ?? [];
  const channels = data?.channels ?? [];
  const sections = data?.sections ?? [];
  const prefetchedRef = useRef(false);
  const desktopRedirectedRef = useRef(false);

  const [newAgentOpen, setNewAgentOpen] = useState(false);
  const [newChannelOpen, setNewChannelOpen] = useState(false);

  useEffect(() => {
    setActiveConciergeRoute(route);
    if (!isTopLevelRoute(route)) {
      recordLastDesktopTarget(route);
    }
  }, [route]);

  useEffect(() => {
    if (!data || prefetchedRef.current) return;
    prefetchedRef.current = true;
    prefetch.today();
    prefetch.tasksInbox();
    prefetch.hosts();
    prefetch.briefings();
    prefetch.routines();
    prefetch.usage(7);
  }, [data, prefetch]);

  // Desktop smart root landing: pending decisions -> Inbox; otherwise last visited active agent/channel; fallback Inbox
  useEffect(() => {
    if (isCompact || !data || !isRootSubPath(subPath)) return;
    if (desktopRedirectedRef.current) return;
    desktopRedirectedRef.current = true;

    const counts = data.todayCounts;
    const needsYou =
      (counts?.tasksNeedsYouCount ?? 0) > 0
        ? (counts?.tasksNeedsYouCount ?? 0)
        : (counts?.pendingApprovals ?? 0) + (counts?.blockingHumanTasks ?? 0);

    if (needsYou > 0) {
      nav.to({ view: "inbox", tab: "needs_you" }, { recordOrigin: false });
      return;
    }

    const lastTarget = readLastDesktopTarget();
    if (lastTarget?.view === "agent") {
      const exists = data.agents.some(
        (a) => a.id === lastTarget.agentId && !a.archived,
      );
      if (exists) {
        nav.toAgent(lastTarget.agentId, { recordOrigin: false });
        return;
      }
    } else if (lastTarget?.view === "channel") {
      const exists = data.channels.some((c) => c.id === lastTarget.channelId);
      if (exists) {
        nav.toChannel(lastTarget.channelId, { recordOrigin: false });
        return;
      }
    }

    nav.to({ view: "inbox", tab: "needs_you" }, { recordOrigin: false });
  }, [data, isCompact, nav, subPath]);

  const unreadChatsCount = agents.reduce(
    (sum, a) => sum + (a.archived ? 0 : a.unreadCount),
    0,
  );
  const consoleAlert =
    Boolean(data?.settings.globalPaused) ||
    agents.some((a) => !a.archived && Boolean(a.hostId) && a.hostOnline === false);

  return (
    <ConciergeLocaleProvider setting={data?.settings.locale ?? "auto"}>
      <div
        className="relative flex h-full min-h-0 w-full flex-col overflow-hidden bg-background text-foreground"
        data-bb-plugin="concierge"
      >
        {isRefreshing && data ? (
          <div
            aria-hidden="true"
            className="concierge-top-shimmer pointer-events-none absolute inset-x-0 top-0 z-30 h-0.5 bg-primary/15"
          />
        ) : null}
        <div className="min-h-0 flex-1 overflow-hidden">
          {loading && !data ? (
            <DelayedLoading>
              <div className="mx-auto max-w-3xl space-y-4 px-4 py-6 sm:px-6 sm:py-8">
                <Skeleton className="h-8 w-48" />
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <Skeleton className="h-20 w-full" />
                  <Skeleton className="h-20 w-full" />
                  <Skeleton className="h-20 w-full" />
                  <Skeleton className="h-20 w-full" />
                </div>
                <Skeleton className="h-32 w-full" />
              </div>
            </DelayedLoading>
          ) : null}

          {!(loading && !data) && route.view === "chats" ? (
            <ChatsView
              agents={agents}
              channels={channels}
              counts={data?.todayCounts}
              globalPaused={Boolean(data?.settings.globalPaused)}
              onNewAgent={() => setNewAgentOpen(true)}
              onNewChannel={() => setNewChannelOpen(true)}
              onRefresh={refresh}
            />
          ) : null}
          {!(loading && !data) && route.view === "inbox" ? (
            <InboxView agents={agents} tab={route.tab ?? "needs_you"} />
          ) : null}
          {!(loading && !data) && route.view === "routines" ? (
            <RoutinesView agents={agents} tab={route.tab ?? "schedules"} />
          ) : null}
          {!(loading && !data) && route.view === "console" ? <UsageView /> : null}
          {!(loading && !data) && route.view === "channel" ? (
            <ChannelView channelId={route.channelId} agents={agents} />
          ) : null}
          {!(loading && !data) && route.view === "agent" ? (
            <AgentChatView
              agentId={route.agentId}
              agents={agents}
              channels={channels}
              onSelectAgent={nav.toAgent}
              onSelectChannel={nav.toChannel}
              onOpenNewAgent={() => setNewAgentOpen(true)}
              onOpenNewChannel={() => setNewChannelOpen(true)}
              onAgentDeleted={() => {
                refresh();
                nav.toChats();
              }}
            />
          ) : null}
        </div>

        {/* Hide bottom nav bar inside secondary chat/channel screens on mobile */}
        {isCompact && isTopLevelRoute(route) ? (
          <MobileNavBar
            route={route}
            counts={data?.todayCounts}
            unreadChatsCount={unreadChatsCount}
            consoleAlert={consoleAlert}
            onNavigate={nav.to}
          />
        ) : null}

        <NewAgentDialog
          open={newAgentOpen}
          onOpenChange={setNewAgentOpen}
          sections={sections}
          onCreated={(agentId) => {
            refresh();
            nav.toAgent(agentId);
          }}
          onChannelCreated={(channelId) => {
            refresh();
            nav.toChannel(channelId);
          }}
        />

        <NewChannelDialog
          open={newChannelOpen}
          onOpenChange={setNewChannelOpen}
          agents={agents}
          onCreated={(channelId) => {
            refresh();
            nav.toChannel(channelId);
          }}
        />
      </div>
    </ConciergeLocaleProvider>
  );
}
