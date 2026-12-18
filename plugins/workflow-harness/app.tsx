import { definePluginApp, experimental_lazy } from "@get-bb/plugin-sdk/app";

/** URL segment under `/plugins/workflow-harness/`. */
const PANEL_PATH = "workflow-harness";

const WorkflowHarnessPage = experimental_lazy(() =>
  import("./components/workbench/workbench-page.tsx").then((module) => ({
    default: module.WorkflowHarnessPage,
  })),
);

const WorkflowHarnessSettingsSection = experimental_lazy(() =>
  import("./components/settings/workflow-harness-settings.tsx").then(
    (module) => ({
      default: module.WorkflowHarnessSettingsSection,
    }),
  ),
);

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "workflow-harness",
    title: "Workflow Harness",
    icon: "workflow-harness",
    path: PANEL_PATH,
    component: WorkflowHarnessPage,
  });

  app.slots.settingsSection({
    id: "workflow-harness-settings",
    title: "Workflow Harness",
    description: "声明式工作流图引擎的结构与边界门禁。",
    component: WorkflowHarnessSettingsSection,
  });
});
