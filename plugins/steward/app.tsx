import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { StewardAskInteraction } from "./components/StewardAskInteraction.tsx";
import {
  StewardCardDirectiveShell,
  StewardCardFenceShell,
} from "./components/StewardCard.tsx";
import {
  StewardChatsTabShell,
  StewardHomeTabShell,
  StewardMainShell,
  StewardSettingsShell,
  StewardSidebarShell,
  useStewardBadge,
} from "./components/StewardShell.tsx";

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "steward",
    title: "Steward",
    icon: "Bot",
    path: "steward",
    component: StewardMainShell,
    experimental_sidebar: StewardSidebarShell,
    experimental_useBadge: useStewardBadge,
  });

  app.slots.experimental_tab({
    context: { kind: "nav-panel", panelId: "steward" },
    availability: "fixed",
    id: "home",
    title: "Home",
    icon: "ListChecks",
    layout: "flush",
    component: StewardHomeTabShell,
  });

  app.slots.experimental_tab({
    context: { kind: "nav-panel", panelId: "steward" },
    availability: "fixed",
    id: "chats",
    title: "Chats",
    icon: "MessagesSquare",
    layout: "flush",
    component: StewardChatsTabShell,
  });

  app.slots.experimental_codeFenceRenderer({
    id: "steward-card",
    languages: ["steward-card"],
    component: StewardCardFenceShell,
  });

  app.slots.messageDirective({
    id: "steward-card",
    component: StewardCardDirectiveShell,
  });

  app.slots.pendingInteraction({
    id: "steward-ask",
    component: StewardAskInteraction,
  });

  app.slots.settingsSection({
    id: "settings",
    title: "Steward",
    component: StewardSettingsShell,
  });
});
