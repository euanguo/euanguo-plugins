import { definePluginApp, experimental_lazy } from "@get-bb/plugin-sdk/app";
import { GANGWAY_ICONS } from "./src/app/components/GangwayMarkIcon.tsx";
import { PeerContextBanner } from "./src/app/composer/PeerContextBanner.tsx";
import {
  GANGWAY_ACTION_ID,
  GANGWAY_APPROVAL_RENDERER_ID,
  GANGWAY_BANNER_ID,
  GANGWAY_COMMAND_ID,
  GANGWAY_COMPOSER_ID,
  GANGWAY_DEFAULT_SHORTCUT,
  GANGWAY_ICON_NAME,
  GANGWAY_MESH_PANEL_ID,
  GANGWAY_MESH_PANEL_PATH,
  GANGWAY_POPUP_ID,
  GANGWAY_SETTINGS_SECTION_ID,
  GANGWAY_THREAD_TAB_ID,
} from "./src/app/constants.ts";

const PeerContextPopup = experimental_lazy(() =>
  import("./src/app/composer/PeerContextPopup.tsx").then((m) => ({
    default: m.PeerContextPopup,
  })),
);

const PeerSyncTab = experimental_lazy(() =>
  import("./src/app/thread-tab/PeerSyncTab.tsx").then((m) => ({
    default: m.PeerSyncTab,
  })),
);

const MeshPage = experimental_lazy(() =>
  import("./src/app/mesh-panel/MeshPage.tsx").then((m) => ({
    default: m.MeshPage,
  })),
);

const ApprovalCard = experimental_lazy(() =>
  import("./src/app/interaction/ApprovalCard.tsx").then((m) => ({
    default: m.ApprovalCard,
  })),
);

const SettingsSection = experimental_lazy(() =>
  import("./src/app/settings/SettingsSection.tsx").then((m) => ({
    default: m.SettingsSection,
  })),
);

export default definePluginApp((app) => {
  for (const [name, component] of Object.entries(GANGWAY_ICONS)) {
    app.experimental_icons.register({ name, component });
  }

  app.composer.experimental_registerCommand({
    id: GANGWAY_COMMAND_ID,
    title: "挂载 Gangway 对端上下文",
    defaultShortcut: GANGWAY_DEFAULT_SHORTCUT,
    scopes: ["thread", "new-thread"],
    run: ({ composer }) => {
      composer.experimental_openPopup(GANGWAY_POPUP_ID);
    },
  });

  app.composer.customize({
    id: GANGWAY_COMPOSER_ID,
    scopes: ["thread", "new-thread"],
    plusMenu: [
      {
        id: GANGWAY_ACTION_ID,
        label: "挂载对端仓库上下文",
        icon: GANGWAY_ICON_NAME,
        description: "选择另一台设备的分支注入当前会话",
        run: ({ composer }) => {
          composer.experimental_openPopup(GANGWAY_POPUP_ID);
        },
      },
    ],
    banners: [
      {
        id: GANGWAY_BANNER_ID,
        chrome: "bare",
        component: PeerContextBanner,
      },
    ],
    experimental_popups: [
      {
        id: GANGWAY_POPUP_ID,
        label: "选择对端仓库上下文",
        component: PeerContextPopup,
      },
    ],
  });

  app.slots.experimental_tab({
    id: GANGWAY_THREAD_TAB_ID,
    context: { kind: "thread" },
    availability: "action",
    title: "Gangway",
    icon: GANGWAY_ICON_NAME,
    layout: "flush",
    component: PeerSyncTab,
  });

  app.slots.navPanel({
    id: GANGWAY_MESH_PANEL_ID,
    title: "Gangway",
    icon: GANGWAY_ICON_NAME,
    path: GANGWAY_MESH_PANEL_PATH,
    component: MeshPage,
  });

  app.slots.pendingInteraction({
    id: GANGWAY_APPROVAL_RENDERER_ID,
    component: ApprovalCard,
  });

  app.slots.settingsSection({
    id: GANGWAY_SETTINGS_SECTION_ID,
    title: "Gangway",
    description: "按设备管理角色、计量网络、允许克隆根目录与 30 天流量账本。",
    component: SettingsSection,
  });
});
