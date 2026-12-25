import { definePluginApp, experimental_lazy } from "@get-bb/plugin-sdk/app";
import "./styles/semantic-tones.css";
import { registerStewardIcons } from "./lib/ui/icons.ts";
import {
  StewardHeaderContent,
  StewardHeaderTitle,
  useStewardBadge,
} from "./components/chat/StewardHeader.tsx";
import { StewardSidebar } from "./components/sidebar/StewardSidebar.tsx";
import { useStewardSettings } from "./hooks/use-steward-data.ts";
import { HOME_TAB_REF } from "./lib/ui/panel-tabs.ts";

const LazyStewardWorkspacePage = experimental_lazy(() =>
  import("./components/chat/StewardWorkspacePage.tsx").then((mod) => ({
    default: mod.StewardWorkspacePage,
  })),
);

const LazyStewardActivityPanel = experimental_lazy(() =>
  import("./components/panel/StewardActivityPanel.tsx").then((mod) => ({
    default: mod.StewardActivityPanel,
  })),
);

const LazyStewardChatsPanel = experimental_lazy(() =>
  import("./components/panel/StewardChatsPanel.tsx").then((mod) => ({
    default: mod.StewardChatsPanel,
  })),
);

const LazyStewardPluginSettings = experimental_lazy(() =>
  import("./components/settings/StewardPluginSettings.tsx").then((mod) => ({
    default: mod.StewardPluginSettings,
  })),
);

const LazyStewardCardFence = experimental_lazy(() =>
  import("./components/chat/StewardCard.tsx").then((mod) => ({
    default: mod.StewardCardFenceShell,
  })),
);

const LazyStewardCardDirective = experimental_lazy(() =>
  import("./components/chat/StewardCard.tsx").then((mod) => ({
    default: mod.StewardCardDirectiveShell,
  })),
);

const LazyStewardAskInteraction = experimental_lazy(() =>
  import("./components/chat/StewardAskInteraction.tsx").then((mod) => ({
    default: mod.StewardAskInteraction,
  })),
);

// BB invokes navPanel header/title/badge hooks in host-level React roots above
// any panel component. Sync settings.locale into the module-level i18n store
// here so those roots (and every other slot) share one locale preference.
function StewardHeaderTitleWithSettings(
  props: Parameters<typeof StewardHeaderTitle>[0],
) {
  useStewardSettings();
  return <StewardHeaderTitle {...props} />;
}

function useStewardBadgeWithSettings() {
  useStewardSettings();
  return useStewardBadge();
}

export default definePluginApp((app) => {
  registerStewardIcons(app);

  app.slots.navPanel({
    id: "steward",
    title: "Steward",
    icon: "UserRound",
    path: "steward",
    component: LazyStewardWorkspacePage,
    experimental_sidebar: StewardSidebar,
    experimental_headerTitle: StewardHeaderTitleWithSettings,
    headerContent: StewardHeaderContent,
    experimental_useBadge: useStewardBadgeWithSettings,
  });

  app.slots.experimental_tab({
    context: { kind: "nav-panel", panelId: "steward" },
    availability: "fixed",
    id: HOME_TAB_REF.id,
    title: "Home",
    icon: "ListTodo",
    layout: "flush",
    experimental_target: HOME_TAB_REF.experimental_target,
    component: LazyStewardActivityPanel,
  });

  app.slots.experimental_tab({
    context: { kind: "nav-panel", panelId: "steward" },
    availability: "fixed",
    id: "chats",
    title: "Chats",
    icon: "MessageSquare",
    layout: "flush",
    component: LazyStewardChatsPanel,
  });

  app.slots.experimental_codeFenceRenderer({
    id: "steward-card",
    languages: ["steward-card"],
    component: LazyStewardCardFence,
  });

  app.slots.messageDirective({
    id: "steward-card",
    component: LazyStewardCardDirective,
  });

  app.slots.pendingInteraction({
    id: "steward-ask",
    component: LazyStewardAskInteraction,
  });

  app.slots.settingsSection({
    id: "settings",
    title: "Steward",
    component: LazyStewardPluginSettings,
  });
});
