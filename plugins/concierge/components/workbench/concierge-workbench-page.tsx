import { useEffect, useRef, useState } from "react";
import { type PluginNavPanelProps, useBbNavigate } from "@get-bb/plugin-sdk/app";
import { DelayedLoading } from "@bb-ui/delayed-loading";
import { useIsCompactViewport } from "@bb-ui/hooks/use-compact-viewport";
import { Skeleton } from "@bb-ui/skeleton";
import {
  useConciergePrefetch,
  useConciergeWorkspace,
} from "../../hooks/use-concierge-data.ts";
import {
  CONCIERGE_PANEL_PATH,
  formatConciergeSubPath,
  parseConciergeSubPath,
} from "../../lib/ui/subpath.ts";
import { BriefingsView } from "../briefings/briefings-view.tsx";
import { ChannelView } from "../channels/channel-view.tsx";
import { NewChannelDialog } from "../channels/new-channel-dialog.tsx";
import { AgentChatView } from "../chat/agent-chat-view.tsx";
import { RoutinesView } from "../routines/routines-view.tsx";
import { NewAgentDialog } from "../sidebar/new-agent-dialog.tsx";
import { TasksView } from "../tasks/tasks-view.tsx";
import { TodayView } from "../today/today-view.tsx";
import { ConciergeLocaleProvider } from "../ui/locale-context.tsx";
import { MobileAgentsDrawer, MobileNavBar } from "../ui/mobile-nav-bar.tsx";
import { UsageView } from "../usage/usage-view.tsx";

export function ConciergeWorkbenchPage({ subPath }: PluginNavPanelProps) {
  const { data, loading, isRefreshing, refresh } = useConciergeWorkspace();
  const prefetch = useConciergePrefetch();
  const navigate = useBbNavigate();
  const isCompact = useIsCompactViewport();
  const route = parseConciergeSubPath(subPath);
  const agents = data?.agents ?? [];
  const channels = data?.channels ?? [];
  const sections = data?.sections ?? [];
  const prefetchedRef = useRef(false);

  const [mobileAgentsOpen, setMobileAgentsOpen] = useState(false);
  const [mobileNewAgentOpen, setMobileNewAgentOpen] = useState(false);
  const [mobileNewChannelOpen, setMobileNewChannelOpen] = useState(false);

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

  const navTo = (target: Parameters<typeof formatConciergeSubPath>[0]) => {
    navigate.toPluginPanel(CONCIERGE_PANEL_PATH, {
      subPath: formatConciergeSubPath(target),
    });
  };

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

          {!(loading && !data) && route.view === "today" ? (
            <TodayView agents={agents} />
          ) : null}
          {!(loading && !data) && route.view === "tasks" ? (
            <TasksView agents={agents} />
          ) : null}
          {!(loading && !data) && route.view === "briefings" ? (
            <BriefingsView agents={agents} />
          ) : null}
          {!(loading && !data) && route.view === "routines" ? (
            <RoutinesView agents={agents} />
          ) : null}
          {!(loading && !data) && route.view === "usage" ? <UsageView /> : null}
          {!(loading && !data) && route.view === "channel" ? (
            <ChannelView channelId={route.channelId} agents={agents} />
          ) : null}
          {!(loading && !data) && route.view === "agent" ? (
            <AgentChatView
              agentId={route.agentId}
              agents={agents}
              channels={channels}
              onSelectAgent={(nextId) => navTo({ view: "agent", agentId: nextId })}
              onSelectChannel={(nextCid) =>
                navTo({ view: "channel", channelId: nextCid })
              }
              onOpenNewAgent={() => setMobileNewAgentOpen(true)}
              onOpenNewChannel={() => setMobileNewChannelOpen(true)}
              onAgentDeleted={() => {
                refresh();
                navTo({ view: "today" });
              }}
            />
          ) : null}
        </div>

        {/* Hide bottom nav bar inside active chat/channel composer screens on mobile */}
        {isCompact && route.view !== "agent" && route.view !== "channel" ? (
          <>
            <MobileNavBar
              route={route}
              counts={data?.todayCounts}
              onNavigate={navTo}
              onOpenAgentsDrawer={() => setMobileAgentsOpen(true)}
            />
            <MobileAgentsDrawer
              open={mobileAgentsOpen}
              onOpenChange={(nextOpen) => {
                setMobileAgentsOpen(nextOpen);
                if (nextOpen) {
                  prefetch.routines();
                  prefetch.usage(7);
                  for (const a of agents.filter((x) => !x.archived).slice(0, 2)) {
                    prefetch.agentDetail(a.id);
                  }
                  for (const ch of channels.slice(0, 2)) {
                    prefetch.channelDetail(ch.id);
                  }
                }
              }}
              agents={agents}
              channels={channels}
              activeAgentId={null}
              activeChannelId={null}
              onSelectAgent={(agentId) => navTo({ view: "agent", agentId })}
              onSelectChannel={(channelId) =>
                navTo({ view: "channel", channelId })
              }
              onNavigate={navTo}
              onCreateAgent={() => setMobileNewAgentOpen(true)}
              onCreateChannel={() => setMobileNewChannelOpen(true)}
            />
          </>
        ) : null}

        <NewAgentDialog
          open={mobileNewAgentOpen}
          onOpenChange={setMobileNewAgentOpen}
          sections={sections}
          onCreated={(agentId) => {
            refresh();
            navTo({ view: "agent", agentId });
          }}
          onChannelCreated={(channelId) => {
            refresh();
            navTo({ view: "channel", channelId });
          }}
        />

        <NewChannelDialog
          open={mobileNewChannelOpen}
          onOpenChange={setMobileNewChannelOpen}
          agents={agents}
          onCreated={(channelId) => {
            refresh();
            navTo({ view: "channel", channelId });
          }}
        />
      </div>
    </ConciergeLocaleProvider>
  );
}
