import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { AtmosphereAgentBridge } from "./components/AtmosphereAgentBridge.tsx";
import {
  AtmosphereNavPanel,
  AtmosphereSettingsPanel,
} from "./components/AtmosphereStudio.tsx";
import { mountAtmosphereContentScript } from "./lib/runtime/mount.ts";

export default definePluginApp((app) => {
  app.contentScripts.register({
    id: "atmosphere-compositor",
    mount: mountAtmosphereContentScript,
  });

  app.slots.experimental_appOverlay({
    id: "atmosphere-agent-bridge",
    component: AtmosphereAgentBridge,
  });

  app.slots.settingsSection({
    id: "atmosphere-studio",
    title: "主题中心",
    component: AtmosphereSettingsPanel,
  });

  app.slots.navPanel({
    id: "atmosphere-panel",
    title: "Themes",
    icon: "Palette",
    path: "atmosphere",
    component: AtmosphereNavPanel,
  });
});
