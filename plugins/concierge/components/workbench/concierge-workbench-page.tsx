import { type PluginNavPanelProps, useBbNavigate } from "@get-bb/plugin-sdk/app";
import { useConciergeWorkspace } from "../../hooks/use-concierge-data.ts";
import {
  CONCIERGE_PANEL_PATH,
  formatConciergeSubPath,
  parseConciergeSubPath,
} from "../../lib/ui/subpath.ts";
import { BriefingsView } from "../briefings/briefings-view.tsx";
import { AgentChatView } from "../chat/agent-chat-view.tsx";
import { RoutinesView } from "../routines/routines-view.tsx";
import { TodayView } from "../today/today-view.tsx";
import { ConciergeLocaleProvider } from "../ui/locale-context.tsx";

export function ConciergeWorkbenchPage({ subPath }: PluginNavPanelProps) {
  const { data, refresh } = useConciergeWorkspace();
  const navigate = useBbNavigate();
  const route = parseConciergeSubPath(subPath);
  const agents = data?.agents ?? [];

  return (
    <ConciergeLocaleProvider setting={data?.settings.locale ?? "auto"}>
      <div
        className="h-full w-full overflow-hidden bg-background text-foreground"
        data-bb-plugin="concierge"
      >
        {route.view === "today" ? <TodayView agents={agents} /> : null}
        {route.view === "briefings" ? <BriefingsView agents={agents} /> : null}
        {route.view === "routines" ? <RoutinesView agents={agents} /> : null}
        {route.view === "agent" ? (
          <AgentChatView
            agentId={route.agentId}
            onAgentDeleted={() => {
              refresh();
              navigate.toPluginPanel(CONCIERGE_PANEL_PATH, {
                subPath: formatConciergeSubPath({ view: "today" }),
              });
            }}
          />
        ) : null}
      </div>
    </ConciergeLocaleProvider>
  );
}
