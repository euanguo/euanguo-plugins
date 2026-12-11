// bb-plugin-css-snippets — frontend entry.
//
// Registers:
//   1. `experimental_appOverlay` — headless injector that owns a single
//      <style id="bb-css-snippets"> element and keeps it in sync with the
//      server config, whichever theme is active.
//   2. `settingsSection` — the snippet manager in Settings -> Plugins ->
//      CSS Snippets: name, order, enable, edit, import/export.
import { definePluginApp, experimental_lazy } from "@get-bb/plugin-sdk/app";
import { SnippetsOverlay } from "./components/SnippetsOverlay.tsx";
import { applyConfigToDom, readCachedConfig } from "./lib/runtime-dom.ts";

const SnippetsSettings = experimental_lazy(() =>
  import("./components/SnippetsSettings.tsx").then((m) => ({
    default: m.SnippetsSettings,
  })),
);

// Inject the cached copy as soon as the bundle loads so a reload never flashes
// an unstyled page before React mounts.
applyConfigToDom(readCachedConfig());

export default definePluginApp((app) => {
  app.slots.experimental_appOverlay({
    id: "css-snippets-injector",
    component: SnippetsOverlay,
  });

  app.slots.settingsSection({
    id: "css-snippets-manager",
    title: "CSS 片段",
    component: SnippetsSettings,
  });
});
