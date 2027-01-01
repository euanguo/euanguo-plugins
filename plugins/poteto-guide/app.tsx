import "./app.css";
import {
  definePluginApp,
  experimental_lazy,
} from "@get-bb/plugin-sdk/app";
import {
  POTETO_GUIDE_ICON_NAME,
  PotetoMarkIcon,
} from "./components/PotetoMarkIcon.tsx";
import { openPotetoGuide } from "./lib/drawer-bus.ts";
import { mountTopRightEntry } from "./lib/topbar-entry.ts";

const PotetoGuideOverlay = experimental_lazy(() =>
  import("./components/PotetoGuideOverlay.tsx").then((mod) => ({
    default: mod.PotetoGuideOverlay,
  })),
);

export default definePluginApp((app) => {
  app.experimental_icons.register({
    name: POTETO_GUIDE_ICON_NAME,
    component: PotetoMarkIcon,
  });

  app.experimental_sidebarFooter.register({
    kind: "action",
    id: "poteto-guide",
    label: "Poteto 速查",
    icon: POTETO_GUIDE_ICON_NAME,
    onActivate: ({ composer }) => {
      openPotetoGuide({ composer });
    },
  });

  app.composer.customize({
    id: "poteto-guide-menu",
    scopes: ["thread", "new-thread", "queued-message", "threads"],
    plusMenu: [
      {
        id: "open-poteto-guide",
        label: "Poteto 速查",
        icon: POTETO_GUIDE_ICON_NAME,
        description: "打开抽屉，查看各 Skill 用途、场景与关系",
        run: ({ composer }) => {
          openPotetoGuide({ composer });
        },
      },
    ],
  });

  app.slots.commandPaletteAction({
    id: "open-poteto-guide",
    title: "Poteto 速查: 打开 Skill 导览抽屉",
    run: ({ composer }) => {
      openPotetoGuide({ composer });
    },
  });

  app.slots.experimental_appOverlay({
    id: "poteto-guide-overlay",
    component: PotetoGuideOverlay,
  });

  app.contentScripts.register({
    id: "poteto-guide-topbar-entry",
    mount({ signal }) {
      return mountTopRightEntry({
        signal,
        onActivate: () => openPotetoGuide(),
      });
    },
  });
});
