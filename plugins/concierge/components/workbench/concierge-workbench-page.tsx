import { useState } from "react";
import { type PluginNavPanelProps, useBbNavigate } from "@get-bb/plugin-sdk/app";
import { DelayedLoading } from "@bb-ui/delayed-loading";
import { useIsCompactViewport } from "@bb-ui/hooks/use-compact-viewport";
import { Skeleton } from "@bb-ui/skeleton";
import { useConciergeWorkspace } from "../../hooks/use-concierge-data.ts";
import {
  CONCIERGE_PANEL_PATH,
  formatConciergeSubPath,
  parseConciergeSubPath,
} from "../../lib/ui/subpath.ts";
import { BriefingsView } from "../briefings/briefings-view.tsx";
import { AgentChatView } from "../chat/agent-chat-view.tsx";
import { RoutinesView } from "../routines/routines-view.tsx";
import { NewAgentDialog } from "../sidebar/new-agent-dialog.tsx";
import { TodayView } from "../today/today-view.tsx";
import { ConciergeLocaleProvider } from "../ui/locale-context.tsx";
import { MobileAgentsDrawer, MobileNavBar } from "../ui/mobile-nav-bar.tsx";

export function ConciergeWorkbenchPage({ subPath }: PluginNavPanelProps) {
  const { data, loading, refresh } = useConciergeWorkspace();
  const navigate = useBbNavigate();
  const isCompact = useIsCompactViewport();
  const route = parseConciergeSubPath(subPath);
  const agents = data?.agents ?? [];
  const sections = data?.sections ?? [];

  const [mobileAgentsOpen, setMobileAgentsOpen] = useState(false);
  const [mobileNewAgentOpen, setMobileNewAgentOpen] = useState(false);

  const navTo = (target: Parameters<typeof formatConciergeSubPath>[0]) => {
    navigate.toPluginPanel(CONCIERGE_PANEL_PATH, {
      subPath: formatConciergeSubPath(target),
    });
  };

  return (
    <ConciergeLocaleProvider setting={data?.settings.locale ?? "auto"}>
      <div
        className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-background text-foreground"
        data-bb-plugin="concierge"
      >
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
          {!(loading && !data) && route.view === "briefings" ? (
            <BriefingsView agents={agents} />
          ) : null}
          {!(loading && !data) && route.view === "routines" ? (
            <RoutinesView agents={agents} />
          ) : null}
          {!(loading && !data) && route.view === "agent" ? (
            <AgentChatView
              agentId={route.agentId}
              agents={agents}
              onSelectAgent={(nextId) => navTo({ view: "agent", agentId: nextId })}
              onOpenNewAgent={() => setMobileNewAgentOpen(true)}
              onAgentDeleted={() => {
                refresh();
                navTo({ view: "today" });
              }}
            />
          ) : null}
        </div>

        {/* Hide bottom nav bar inside chat view so ThreadChat composer sits directly above soft keyboard */}
        {isCompact && route.view !== "agent" ? (
          <>
            <MobileNavBar
              route={route}
              counts={data?.todayCounts}
              onNavigate={navTo}
              onOpenAgentsDrawer={() => setMobileAgentsOpen(true)}
            />
            <MobileAgentsDrawer
              open={mobileAgentsOpen}
              onOpenChange={setMobileAgentsOpen}
              agents={agents}
              activeAgentId={null}
              onSelectAgent={(agentId) => navTo({ view: "agent", agentId })}
              onCreateAgent={() => setMobileNewAgentOpen(true)}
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
        />
      </div>
    </ConciergeLocaleProvider>
  );
}
