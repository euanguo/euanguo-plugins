import "./components/workbench/workbench.css";
import { Card } from "@bb-ui/card";
import { EmptyState } from "@bb-ui/empty-state";
import { definePluginApp, experimental_lazy } from "@get-bb/plugin-sdk/app";
import { WorkflowComposerAction } from "./components/composer/WorkflowComposerAction.tsx";
import {
  WORKFLOW_PICKER_POPUP_ID, WORKFLOW_PICKER_POPUP_LABEL,
} from "./components/composer/picker-ids.ts";
import { WORKFLOW_ICONS, WORKFLOW_MARK_ICON } from "./components/ui/workflow-glyphs.tsx";
import { useWorkflowSessions } from "./hooks/use-workflow-data.ts";

/** Wave-1 app shell: keeps Settings, Composer Action, glyphs, and lazy slots compiling for Wave 2 UI. */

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

function Wave1WorkbenchPlaceholder() {
  const { data } = useWorkflowSessions({ limit: 10 });
  return (
    <div className="wh-root space-y-3 p-4">
      <Card className="p-4">
        <p className="text-sm font-medium">Workflow Harness v2（Wave 1 核心已就绪）</p>
        <p className="mt-1 text-xs text-muted-foreground">
          当前会话数：{data?.total ?? 0}。Cockpit / Studio / Composer UI 将在 Wave 2 基于 v2 契约接入。
        </p>
      </Card>
    </div>
  );
}

function Wave1ThreadTabPlaceholder() {
  return <EmptyState message="Workflow Harness v2 Wave 1 核心运行中（线程驾驶舱将在 Wave 2 接入）。" />;
}

function Wave1ComposerPopupPlaceholder() {
  return <EmptyState message="Playbook / Skill Pack 选择器将在 Wave 2 接入。" />;
}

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
      component: Wave1ComposerPopupPlaceholder,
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
    component: Wave1WorkbenchPlaceholder,
    experimental_useBadge: useWorkflowAttentionBadge,
  });

  app.slots.experimental_tab({
    id: THREAD_TAB_REF.id,
    context: { kind: "thread" },
    availability: "fixed",
    title: "Workflow Harness",
    icon: WORKFLOW_MARK_ICON,
    layout: "flush",
    component: Wave1ThreadTabPlaceholder,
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
