// bb-plugin-chatgpt-skin — frontend entry.
//
// Registers:
//   1. `experimental_appOverlay` — headless runtime style injector that applies
//      the user's chosen ChatGPT preset or custom theme tokens whenever the
//      ChatGPT palette is active (and unloads cleanly when another theme is used).
//   2. `settingsSection` — the ChatGPT Skin Studio in Settings -> Plugins ->
//      ChatGPT Skin, offering all 29 ChatGPT desktop presets, 8 ChatGPT accents,
//      full custom token editing, saved custom themes, and `codex-theme-v1:`
//      import/export.
import { definePluginApp, experimental_lazy } from "@get-bb/plugin-sdk/app";
import { ThemeRuntimeOverlay } from "./components/ThemeRuntimeOverlay.tsx";
import { applySkinConfigToDom, readCachedSkinConfig } from "./lib/runtime-dom.ts";

const ChatgptSkinSettings = experimental_lazy(() =>
  import("./components/ChatgptSkinSettings.tsx").then((m) => ({
    default: m.ChatgptSkinSettings,
  })),
);

// Apply cached overrides synchronously as soon as the plugin bundle loads so
// page reloads avoid flashing stock colors before React mounts.
applySkinConfigToDom(readCachedSkinConfig());

export default definePluginApp((app) => {
  app.slots.experimental_appOverlay({
    id: "theme-runtime",
    component: ThemeRuntimeOverlay,
  });

  app.slots.settingsSection({
    id: "chatgpt-skin-studio",
    title: "预设皮肤与自定义工坊",
    component: ChatgptSkinSettings,
  });
});
