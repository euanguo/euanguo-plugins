import {
  type PluginNavPanelProps,
  definePluginApp,
  experimental_lazy,
} from "@get-bb/plugin-sdk/app";
import "./components/ui/semantic-tones.css";
import { ConciergeMarkGlyph } from "./components/ui/concierge-icon.tsx";
import { registerConciergeIcons } from "./components/ui/concierge-icons.tsx";
import { useConciergeWorkspace } from "./hooks/use-concierge-data.ts";
import { createTranslator, resolveLocale } from "./lib/domain/i18n.ts";
import {
  CONCIERGE_PANEL_PATH,
  parseConciergeSubPath,
} from "./lib/ui/subpath.ts";

const ConciergeSidebar = experimental_lazy(() =>
  import("./components/sidebar/concierge-sidebar.tsx").then((m) => ({
    default: m.ConciergeSidebar,
  })),
);
const ConciergeWorkbenchPage = experimental_lazy(() =>
  import("./components/workbench/concierge-workbench-page.tsx").then((m) => ({
    default: m.ConciergeWorkbenchPage,
  })),
);
const ConciergeSettingsSection = experimental_lazy(() =>
  import("./components/settings/concierge-settings.tsx").then((m) => ({
    default: m.ConciergeSettingsSection,
  })),
);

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
  const navLang = typeof navigator !== "undefined" ? navigator.language : "zh";
  const locale = resolveLocale(data?.settings.locale ?? "auto", navLang);
  const t = createTranslator(locale);

  if (route.view === "inbox") {
    const title = t("navInbox");
    return { title, windowTitle: `${title} — Concierge` };
  }
  if (route.view === "routines") {
    const title = t("navRoutines");
    return { title, windowTitle: `${title} — Concierge` };
  }
  if (route.view === "console") {
    const title = t("navConsole");
    return { title, windowTitle: `${title} — Concierge` };
  }
  if (route.view === "channel") {
    const ch = (data?.channels ?? []).find((c) => c.id === route.channelId);
    if (ch) {
      return {
        title: `#${ch.name}`,
        windowTitle: `#${ch.name} — Concierge`,
      };
    }
    const fallbackTitle = t("channelsHeading");
    return { title: fallbackTitle, windowTitle: `${fallbackTitle} — Concierge` };
  }
  if (route.view === "agent") {
    const agent = (data?.agents ?? []).find((a) => a.id === route.agentId);
    if (agent) {
      return {
        title: agent.name,
        windowTitle: `${agent.name} — Concierge`,
      };
    }
    const fallbackTitle = t("agentsHeading");
    return { title: fallbackTitle, windowTitle: `${fallbackTitle} — Concierge` };
  }
  const chatsTitle = t("navChats");
  return { title: chatsTitle, windowTitle: `${chatsTitle} — Concierge` };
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
    title: "Concierge: Open Workspace",
    run: ({ navigate }) => {
      navigate.toPluginPanel(CONCIERGE_PANEL_PATH);
    },
  });
});
