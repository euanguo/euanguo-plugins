import { definePluginApp, experimental_lazy } from "@get-bb/plugin-sdk/app";
import { InlineMentionsOverlay } from "./components/InlineMentionsOverlay.tsx";
import { mountMentionClassifier } from "./lib/classifier-runtime.ts";
import { applyConfigToDom, readCachedConfig } from "./lib/runtime-dom.ts";

const InlineMentionsSettings = experimental_lazy(() =>
  import("./components/InlineMentionsSettings.tsx").then((m) => ({
    default: m.InlineMentionsSettings,
  })),
);

// Inject cached CSS synchronously at module load to avoid an unstyled first frame.
applyConfigToDom(readCachedConfig());

export default definePluginApp((app) => {
  app.contentScripts.register({
    id: "mention-classifier",
    mount({ signal }) {
      return mountMentionClassifier({ signal });
    },
  });

  app.slots.experimental_appOverlay({
    id: "inline-mentions-injector",
    component: InlineMentionsOverlay,
  });

  app.slots.settingsSection({
    id: "inline-mentions-settings",
    title: "行内引用样式",
    component: InlineMentionsSettings,
  });
});
