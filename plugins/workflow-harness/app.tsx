import { definePluginApp, experimental_lazy } from "@get-bb/plugin-sdk/app";
import { WORKFLOW_ICONS, WORKFLOW_MARK_ICON } from "./components/ui/workflow-glyphs.tsx";
import { useWorkflowRuns } from "./hooks/use-workflow-data.ts";

/** URL segment under `/plugins/workflow-harness/`. */
const PANEL_PATH = "workflow-harness";
const THREAD_TAB_REF = {
  id: "workflow-harness-run",
  context: { kind: "thread" },
  availability: "fixed",
} as const;

const WorkflowWorkbenchPage = experimental_lazy(() =>
  import("./components/workbench/WorkflowWorkbenchPage.tsx").then((module) => ({
    default: module.WorkflowWorkbenchPage,
  })),
);

const WorkflowThreadTab = experimental_lazy(() =>
  import("./components/workbench/WorkflowThreadTab.tsx").then((module) => ({
    default: module.WorkflowThreadTab,
  })),
);

const WorkflowSettingsSection = experimental_lazy(() =>
  import("./components/settings/WorkflowSettingsSection.tsx").then((module) => ({
    default: module.WorkflowSettingsSection,
  })),
);

const PendingGateCard = experimental_lazy(() =>
  import("./components/gate/PendingGateCard.tsx").then((module) => ({
    default: module.PendingGateCard,
  })),
);

const ATTENTION = new Set(["awaiting_graph_approval", "awaiting_human", "failed"]);

/** Pending approvals, open human gates, and failures, for the nav badge. */
function useWorkflowAttentionBadge() {
  const { data } = useWorkflowRuns({ limit: 100 });
  const count = (data?.runs ?? []).filter((run) => ATTENTION.has(run.status)).length;
  if (count <= 0) return null;
  return { count, label: `${count} 个运行等待图审批、人工门禁或已失败` };
}

export default definePluginApp((app) => {
  for (const [name, component] of Object.entries(WORKFLOW_ICONS)) {
    app.experimental_icons.register({ name, component });
  }

  app.composer.experimental_registerCommand({
    id: "workflow-harness-insert-run",
    title: "插入 Workflow Harness 工作流提及",
    defaultShortcut: { key: "w", mod: true, shift: true },
    scopes: ["thread", "new-thread", "queued-message", "threads"],
    run: ({ composer }) => {
      composer.insert([
        { provider: "workflow-harness", id: "run:graph", label: "Workflow Harness" },
        " ",
      ]);
      composer.focus();
    },
  });

  app.slots.navPanel({
    id: "workflow-harness",
    title: "Workflow Harness",
    icon: WORKFLOW_MARK_ICON,
    path: PANEL_PATH,
    component: WorkflowWorkbenchPage,
    experimental_useBadge: useWorkflowAttentionBadge,
  });

  app.slots.experimental_tab({
    id: THREAD_TAB_REF.id,
    context: { kind: "thread" },
    availability: "fixed",
    title: "Workflow Harness",
    icon: WORKFLOW_MARK_ICON,
    layout: "flush",
    component: WorkflowThreadTab,
  });

  app.slots.pendingInteraction({
    id: "workflow-harness-gate",
    component: PendingGateCard,
  });

  app.slots.settingsSection({
    id: "workflow-harness-settings",
    title: "Workflow Harness",
    description: "预设、能力画像与级联、硬安全策略。",
    component: WorkflowSettingsSection,
  });

  app.slots.sidebarFooterAction({
    id: "workflow-harness-open-settings",
    title: "Workflow Harness 设置",
    icon: WORKFLOW_MARK_ICON,
    run: (context) => context.openSettings(),
  });

  app.slots.commandPaletteAction({
    id: "open-workflow-harness-thread-tab",
    title: "Workflow Harness: 打开当前线程运行面板",
    isAvailable: ({ threadId }) => threadId !== null,
    run: ({ panel }) => {
      panel.openTab({ tab: THREAD_TAB_REF });
    },
  });
});
