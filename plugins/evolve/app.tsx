import { definePluginApp, experimental_lazy } from "@get-bb/plugin-sdk/app";
import "./components/ui/semantic-tones.css";
import { EvolveSidebar } from "./components/sidebar/evolve-sidebar.tsx";
import {
  EvolveContextCardRow,
  EvolveInfoSummaryRow,
} from "./components/thread-context/evolve-context-card-row.tsx";
import { EVOLVE_THREAD_TAB_REF } from "./components/thread-tab/tab-ref.ts";
import { EvolveMarkGlyph } from "./components/ui/evolve-icon.tsx";
import { useEvolveDashboard } from "./hooks/use-evolve-data.ts";
import { EVOLVE_PANEL_PATH } from "./lib/ui/subpath.ts";

const EvolveSettingsSection = experimental_lazy(() =>
  import("./components/settings/evolve-settings.tsx").then((m) => ({
    default: m.EvolveSettingsSection,
  })),
);
const EvolveThreadTab = experimental_lazy(() =>
  import("./components/thread-tab/evolve-thread-tab.tsx").then((m) => ({
    default: m.EvolveThreadTab,
  })),
);
const EvolveWorkbenchPage = experimental_lazy(() =>
  import("./components/workbench/evolve-workbench-page.tsx").then((m) => ({
    default: m.EvolveWorkbenchPage,
  })),
);

const EVOLVE_ICON_NAME = "evolve-mark";

function useEvolvePendingBadge() {
  const { data } = useEvolveDashboard();
  const count = data?.totalPendingCandidates ?? 0;
  if (count <= 0) return null;
  return {
    count,
    label: `${count} 个待审 Evolve 候选记忆`,
  };
}

export default definePluginApp((app) => {
  app.experimental_icons.register({
    name: EVOLVE_ICON_NAME,
    component: EvolveMarkGlyph,
  });

  app.slots.navPanel({
    id: "evolve",
    title: "Evolve",
    icon: EVOLVE_ICON_NAME,
    path: EVOLVE_PANEL_PATH,
    component: EvolveWorkbenchPage,
    experimental_sidebar: EvolveSidebar,
    experimental_useBadge: useEvolvePendingBadge,
  });

  app.slots.experimental_tab({
    id: EVOLVE_THREAD_TAB_REF.id,
    context: { kind: "thread" },
    availability: "fixed",
    title: "Evolve",
    icon: EVOLVE_ICON_NAME,
    layout: "flush",
    component: EvolveThreadTab,
  });

  app.slots.experimental_threadContextCardRow({
    id: "evolve-summary",
    group: "evolve",
    order: 2,
    component: EvolveContextCardRow,
  });

  app.slots.experimental_threadInfoRow({
    id: "evolve-info",
    group: "evolve",
    order: 2,
    component: EvolveInfoSummaryRow,
  });

  app.slots.settingsSection({
    id: "settings",
    title: "Evolve 设置",
    component: EvolveSettingsSection,
  });

  app.slots.sidebarFooterAction({
    id: "evolve-settings",
    title: "Evolve 设置",
    icon: EVOLVE_ICON_NAME,
    run: (context) => context.openSettings(),
  });

  app.slots.commandPaletteAction({
    id: "open-evolve-thread-tab",
    title: "Evolve: 打开当前线程上下文面板",
    isAvailable: ({ threadId }) => threadId !== null,
    run: ({ panel }) => {
      panel.openTab({ tab: EVOLVE_THREAD_TAB_REF });
    },
  });
});
