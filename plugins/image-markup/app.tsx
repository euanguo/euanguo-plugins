import {
  definePluginApp,
  experimental_lazy,
} from "@get-bb/plugin-sdk/app";
import { LightboxInjector } from "./components/LightboxInjector.tsx";
import "./lib/app.css";

const AnnotationSettings = experimental_lazy(() =>
  import("./components/AnnotationSettings.tsx").then((module) => ({
    default: module.AnnotationSettings,
  })),
);

export default definePluginApp((app) => {
  app.slots.experimental_appOverlay({
    id: "image-markup-lightbox",
    component: LightboxInjector,
  });

  app.slots.settingsSection({
    id: "image-markup-settings",
    title: "图片标注",
    description:
      "配置图片标注的默认输出、跨线程复用策略、相似图阈值和历史批注。",
    component: AnnotationSettings,
  });
});
