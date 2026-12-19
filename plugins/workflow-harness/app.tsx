import "./components/workbench/workbench.css";
import { definePluginApp, experimental_lazy } from "@get-bb/plugin-sdk/app";
import { WorkflowComposerAction } from "./components/composer/WorkflowComposerAction.tsx";
import {
  WORKFLOW_PICKER_POPUP_ID, WORKFLOW_PICKER_POPUP_LABEL,
} from "./components/composer/picker-ids.ts";
import { WORKFLOW_ICONS, WORKFLOW_MARK_ICON } from "./components/ui/workflow-glyphs.tsx";
import { useWorkflowSessions } from "./hooks/use-workflow-data.ts";

/** Thin app shell registering icons, lazy composer picker, thread cockpit, workbench, and settings. */

const PANEL_PATH = "workflow-harness";
const THREAD_TAB_REF = {
  id: "workflow-harness-run",
  context: { kind: "thread" },
  availability: "fixed",
} as const;

const WorkflowSettingsSection = experimental_lazy(() =>
  import("./components/settings/WorkflowSettingsSection.tsx").then((m) => ({
    default: m.WorkflowSettingsSection,
  })),
);

const WorkflowComposerPopup = experimental_lazy(() =>
  import("./components/composer/WorkflowComposerPopup.tsx").then((m) => ({
    default: m.WorkflowComposerPopup,
  })),
);

const SessionThreadTab = experimental_lazy(() =>
  import("./components/cockpit/SessionThreadTab.tsx").then((m) => ({
    default: m.SessionThreadTab,
  })),
);

const WorkflowWorkbenchPage = experimental_lazy(() =>
  import("./components/workbench/WorkflowWorkbenchPage.tsx").then((m) => ({
    default: m.WorkflowWorkbenchPage,
  })),
);

function useWorkflowAttentionBadge() {
  const { data } = useWorkflowSessions({ limit: 50 });
  const count = (data?.sessions ?? []).filter((s) => s.status === "awaiting_signoff").length;
  if (count <= 0) return null;
  return { count, label: `${count} 个会话等待人工签收` };
}

export default definePluginApp((app) => {
  for (const [name, component] of Object.entries(WORKFLOW_ICONS)) {
    app.experimental_icons.register({ name, component });
  }

  app.composer.customize({
    id: "workflow-harness-picker",
    scopes: ["thread", "new-thread", "queued-message", "threads"],
    actions: [{ id: "picker", component: WorkflowComposerAction }],
    experimental_popups: [{
      id: WORKFLOW_PICKER_POPUP_ID,
      label: WORKFLOW_PICKER_POPUP_LABEL,
      component: WorkflowComposerPopup,
    }],
    plusMenu: [{
      id: "open-picker",
      label: "插入 Playbook / Skill Pack",
      icon: WORKFLOW_MARK_ICON,
      description: "选择路由 Playbook、阶段或原子技能包",
      run: ({ composer }) => {
        composer.experimental_openPopup(WORKFLOW_PICKER_POPUP_ID);
      },
    }],
  });

  app.composer.experimental_registerCommand({
    id: "workflow-harness-insert-run",
    title: "插入 Playbook / Skill Pack",
    defaultShortcut: { key: "w", mod: true, shift: true },
    scopes: ["thread", "new-thread", "queued-message", "threads"],
    run: ({ composer }) => {
      composer.experimental_openPopup(WORKFLOW_PICKER_POPUP_ID);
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
    component: SessionThreadTab,
  });

  app.slots.settingsSection({
    id: "workflow-harness-settings",
    title: "Workflow Harness",
    description: "能力画像与级联、硬安全策略与项目门禁。",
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
    title: "Workflow Harness: 打开当前线程面板",
    isAvailable: ({ threadId }) => threadId !== null,
    run: ({ panel }) => {
      panel.openTab({ tab: THREAD_TAB_REF });
    },
  });
});
