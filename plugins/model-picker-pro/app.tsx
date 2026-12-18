import {
  definePluginApp,
  experimental_lazy,
  useComposer,
} from "@get-bb/plugin-sdk/app";
import { useEffect, useRef } from "react";
import { ModelPickerOverlay } from "./components/ModelPickerOverlay.tsx";
import {
  BRIDGE_ATTR,
  type BridgeHostNode,
  type ComposerBridge,
} from "./lib/picker-bridge.ts";
import "./lib/picker.css";
import { mountPickerProRuntime } from "./lib/runtime.ts";

const ModelPickerProSettings = experimental_lazy(() =>
  import("./components/ModelPickerProSettings.tsx").then((mod) => ({
    default: mod.ModelPickerProSettings,
  })),
);

function ComposerBridgeAction() {
  const composer = useComposer();
  const nodeRef = useRef<HTMLSpanElement>(null);
  const latestRef = useRef(composer);
  latestRef.current = composer;

  useEffect(() => {
    const span = nodeRef.current as BridgeHostNode | null;
    if (!span) return;
    const bridge: ComposerBridge = {
      getSelection: () => latestRef.current.selection,
      setSelection: (selection) => latestRef.current.setSelection(selection),
    };
    span.__bbModelPickerPro = bridge;
    return () => {
      delete span.__bbModelPickerPro;
    };
  }, []);

  return <span ref={nodeRef} {...{ [BRIDGE_ATTR]: "" }} hidden aria-hidden="true" />;
}

export default definePluginApp((app) => {
  app.slots.settingsSection({
    id: "model-picker-pro",
    title: "Model Picker Pro",
    description:
      "在原生模型选择器中管理星标收藏、最近使用模型置顶与全局开关。",
    component: ModelPickerProSettings,
  });

  app.composer.customize({
    id: "model-picker-pro-bridge",
    banners: [{ id: "bridge", chrome: "bare", component: ComposerBridgeAction }],
  });

  app.slots.experimental_appOverlay({
    id: "model-picker-pro-overlay",
    component: ModelPickerOverlay,
  });

  app.contentScripts.register({
    id: "model-picker-pro-adapter",
    mount({ pluginId, signal }) {
      return mountPickerProRuntime({ pluginId, signal });
    },
  });
});
