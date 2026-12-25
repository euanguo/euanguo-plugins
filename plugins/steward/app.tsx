import { useMemo } from "react";
import {
  definePluginApp,
  experimental_lazy,
  type ExperimentalBadge,
  type ExperimentalPageTitle,
  type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import "./styles/semantic-tones.css";
import { useStewardsList, useChannelsList } from "./hooks/use-steward-data.ts";
import { useIsCompactViewport } from "./hooks/use-steward-viewport.ts";
import { useStewardI18n } from "./lib/i18n/index.ts";
import { registerStewardIcons } from "./lib/ui/icons.ts";
import { parseStewardRoute } from "./lib/ui/route.ts";

const LazyStewardSidebar = experimental_lazy(() =>
  import("./components/sidebar/StewardSidebar.tsx").then((mod) => ({
    default: mod.StewardSidebar,
  })),
);

const LazyStewardWorkspacePage = experimental_lazy(() =>
  import("./components/chat/StewardWorkspacePage.tsx").then((mod) => ({
    default: mod.StewardWorkspacePage,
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

// Evaluated in each pane's plugin scope. Reading steward/channel hooks keeps
// the localized locale preference synced through Wave B's module-level store.
function useStewardPageTitle({
  subPath,
}: PluginNavPanelProps): ExperimentalPageTitle | null {
  const { t } = useStewardI18n();
  const route = useMemo(() => parseStewardRoute(subPath), [subPath]);
  const { stewards } = useStewardsList();
  const { channels } = useChannelsList({ pauseWhenHidden: false });
  const isCompact = useIsCompactViewport();

  let label = t("nav.inbox");
  if (route.view === "chats") {
    label = t("nav.chats");
  } else if (route.view === "inbox") {
    label = t("nav.inbox");
  } else if (route.view === "routines") {
    label = t("nav.routines");
  } else if (route.view === "console") {
    label = t("nav.console");
  } else if (route.view === "channel") {
    const channel = channels.find((entry) => entry.id === route.channelId);
    label = channel ? `#${channel.name}` : t("nav.channels");
  } else if (route.view === "steward" && route.slug) {
    const matched = stewards.find(
      (entry) => entry.steward.slug === route.slug,
    );
    label = matched ? matched.steward.name : t("nav.stewards");
  } else {
    label = isCompact ? t("nav.chats") : t("nav.inbox");
  }

  return {
    title: label,
    windowTitle: `Steward · ${label}`,
  };
}

function useStewardBadge(): ExperimentalBadge | null {
  const { t } = useStewardI18n();
  const { stewards } = useStewardsList();
  const needsYou = stewards.reduce(
    (sum, entry) => sum + entry.now.needsYouCount,
    0,
  );
  if (needsYou <= 0) return null;
  return {
    count: needsYou,
    tone: "warning",
    label: t("sidebar.hover.needsYou", { count: needsYou }),
  };
}

export default definePluginApp((app) => {
  registerStewardIcons(app);

  app.slots.navPanel({
    id: "steward",
    title: "Steward",
    icon: "UserRound",
    path: "steward",
    component: LazyStewardWorkspacePage,
    experimental_sidebar: LazyStewardSidebar,
    experimental_usePageTitle: useStewardPageTitle,
    experimental_useBadge: useStewardBadge,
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
