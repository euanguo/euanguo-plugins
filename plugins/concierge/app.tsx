import {
  type PluginNavPanelProps,
  definePluginApp,
} from "@get-bb/plugin-sdk/app";
import "./components/ui/semantic-tones.css";
import { ConciergeSettingsSection } from "./components/settings/concierge-settings.tsx";
import { ConciergeSidebar } from "./components/sidebar/concierge-sidebar.tsx";
import { ConciergeMarkGlyph } from "./components/ui/concierge-icon.tsx";
import { registerConciergeIcons } from "./components/ui/concierge-icons.tsx";
import { ConciergeWorkbenchPage } from "./components/workbench/concierge-workbench-page.tsx";
import { useConciergeWorkspace } from "./hooks/use-concierge-data.ts";
import {
  CONCIERGE_PANEL_PATH,
  parseConciergeSubPath,
} from "./lib/ui/subpath.ts";

const CONCIERGE_ICON_NAME = "concierge-mark";

function useConciergeBadge() {
  const { data } = useConciergeWorkspace();
  const counts = data?.todayCounts;
  const urgent =
    (counts?.tasksNeedsYouCount ?? 0) > 0
      ? (counts?.tasksNeedsYouCount ?? 0)
      : (counts?.pendingApprovals ?? 0) + (counts?.blockingHumanTasks ?? 0);
  if (urgent > 0) {
    return {
      count: urgent,
      tone: "warning" as const,
      label: `${urgent} pending item(s)`,
    };
  }
  const unread = (data?.agents ?? []).reduce(
    (sum, a) => sum + (a.archived ? 0 : a.unreadCount),
    0,
  );
  if (unread > 0) {
    return { count: unread, label: `${unread} unread` };
  }
  return null;
}

function useConciergePageTitle({ subPath }: PluginNavPanelProps) {
  const { data } = useConciergeWorkspace();
  const route = parseConciergeSubPath(subPath);
  if (route.view === "tasks") {
    return { title: "Tasks", windowTitle: "Tasks Inbox — Concierge" };
  }
  if (route.view === "briefings") {
    return { title: "Briefings", windowTitle: "Briefings — Concierge" };
  }
  if (route.view === "routines") {
    return { title: "Routines", windowTitle: "Routines — Concierge" };
  }
  if (route.view === "usage") {
    return { title: "Usage", windowTitle: "Usage & Budget — Concierge" };
  }
  if (route.view === "channel") {
    const ch = (data?.channels ?? []).find((c) => c.id === route.channelId);
    if (ch) {
      return {
        title: `#${ch.name}`,
        windowTitle: `#${ch.name} — Concierge`,
      };
    }
    return { title: "Channel", windowTitle: "Channel — Concierge" };
  }
  if (route.view === "agent") {
    const agent = (data?.agents ?? []).find((a) => a.id === route.agentId);
    if (agent) {
      return {
        title: agent.name,
        windowTitle: `${agent.name} — Concierge`,
      };
    }
    return { title: "Assistant", windowTitle: "Assistant — Concierge" };
  }
  return { title: "Today", windowTitle: "Concierge" };
}

export default definePluginApp((app) => {
  app.experimental_icons.register({
    name: CONCIERGE_ICON_NAME,
    component: ConciergeMarkGlyph,
  });
  registerConciergeIcons(app);

  app.slots.navPanel({
    id: "concierge",
    title: "Concierge",
    icon: CONCIERGE_ICON_NAME,
    path: CONCIERGE_PANEL_PATH,
    component: ConciergeWorkbenchPage,
    experimental_sidebar: ConciergeSidebar,
    experimental_usePageTitle: useConciergePageTitle,
    experimental_useBadge: useConciergeBadge,
  });

  app.slots.settingsSection({
    id: "settings",
    component: ConciergeSettingsSection,
  });

  app.commands.register({
    id: "open-concierge",
    title: "Concierge: Open Today Command Desk",
    run: ({ navigate }) => {
      navigate.toPluginPanel(CONCIERGE_PANEL_PATH);
    },
  });
});
