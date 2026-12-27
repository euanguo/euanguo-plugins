// bb-plugin-css-snippets — frontend entry.
//
// Registers:
//   1. `experimental_appOverlay` — headless injector that owns a single
//      <style id="bb-css-snippets"> element and keeps it in sync with the
//      server snapshot (external sources + local snippets), whichever theme is active.
//   2. `settingsSection` — the snippet manager in Settings -> Plugins ->
//      CSS Snippets: external sources, local snippets, order, enable, import/export.
import { definePluginApp, experimental_lazy } from "@get-bb/plugin-sdk/app";
import { SnippetsOverlay } from "./components/SnippetsOverlay.tsx";
import { applySnapshotToDom, readCachedSnapshot } from "./lib/runtime-dom.ts";

const SnippetsSettings = experimental_lazy(() =>
  import("./components/SnippetsSettings.tsx").then((m) => ({
    default: m.SnippetsSettings,
  })),
);

// Inject the cached snapshot as soon as the bundle loads so a reload never flashes
// unstyled content before React mounts.
applySnapshotToDom(readCachedSnapshot());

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
