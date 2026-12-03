import { definePluginApp } from "@get-bb/plugin-sdk/app";
import "./components/ui/semantic-tones.css";
import { ConciergeSettingsSection } from "./components/settings/concierge-settings.tsx";
import { ConciergeSidebar } from "./components/sidebar/concierge-sidebar.tsx";
import { ConciergeMarkGlyph } from "./components/ui/concierge-icon.tsx";
import { ConciergeWorkbenchPage } from "./components/workbench/concierge-workbench-page.tsx";
import { useConciergeWorkspace } from "./hooks/use-concierge-data.ts";
import { CONCIERGE_PANEL_PATH } from "./lib/ui/subpath.ts";

const CONCIERGE_ICON_NAME = "concierge-mark";

function useConciergeBadge() {
  const { data } = useConciergeWorkspace();
  const counts = data?.todayCounts;
  const urgent =
    (counts?.pendingApprovals ?? 0) + (counts?.blockingHumanTasks ?? 0);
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

export default definePluginApp((app) => {
  app.experimental_icons.register({
    name: CONCIERGE_ICON_NAME,
    component: ConciergeMarkGlyph,
  });

  app.slots.navPanel({
    id: "concierge",
    title: "Concierge",
    icon: CONCIERGE_ICON_NAME,
    path: CONCIERGE_PANEL_PATH,
    component: ConciergeWorkbenchPage,
    experimental_sidebar: ConciergeSidebar,
    experimental_useBadge: useConciergeBadge,
  });

  app.slots.settingsSection({
    id: "settings",
    title: "Concierge",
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
