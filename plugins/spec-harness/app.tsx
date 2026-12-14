import { definePluginApp, experimental_lazy } from "@get-bb/plugin-sdk/app";
import "./components/ui/semantic-tones.css";
import {
  HarnessContextCardRow,
  HarnessInfoSummaryRow,
} from "./components/thread-tab/harness-context-row.tsx";
import { SPEC_HARNESS_THREAD_TAB_REF } from "./components/thread-tab/tab-ref.ts";
import { SpecHarnessMarkGlyph } from "./components/ui/harness-icon.tsx";
import { HarnessSidebar } from "./components/workbench/harness-sidebar.tsx";
import { useHarnessDashboard } from "./hooks/use-harness-data.ts";
import { SPEC_HARNESS_PANEL_PATH } from "./lib/realtime-channels.ts";

const HarnessSettingsSection = experimental_lazy(() =>
  import("./components/settings/harness-settings.tsx").then((m) => ({
    default: m.HarnessSettingsSection,
  })),
);
const HarnessThreadTab = experimental_lazy(() =>
  import("./components/thread-tab/harness-thread-tab.tsx").then((m) => ({
    default: m.HarnessThreadTab,
  })),
);
const HarnessWorkbenchPage = experimental_lazy(() =>
  import("./components/workbench/harness-workbench.tsx").then((m) => ({
    default: m.HarnessWorkbenchPage,
  })),
);

const SPEC_HARNESS_ICON_NAME = "spec-harness-mark";

function useHarnessAttentionBadge() {
  const { data } = useHarnessDashboard();
  const count = data?.totalNeedsAttention ?? 0;
  if (count <= 0) return null;
  return {
    count,
    label: `${count} 个 Spec Harness 阻塞或待审事项`,
  };
}

export default definePluginApp((app) => {
  app.experimental_icons.register({
    name: SPEC_HARNESS_ICON_NAME,
    component: SpecHarnessMarkGlyph,
  });

  const insertFlowMention = (composer: {
    insert: (
      parts: readonly (
        | string
        | { readonly provider: string; readonly id: string; readonly label: string }
      )[],
    ) => void;
    focus: () => void;
  }) => {
    composer.insert([
      {
        provider: "spec-harness",
        id: "flow:standard",
        label: "Spec Harness · 启动标准交付",
      },
      " 我要开始走这个流程了。",
    ]);
    composer.focus();
  };

  app.composer.experimental_registerCommand({
    id: "spec-harness-insert-flow",
    title: "插入 Spec Harness 交付流程提及",
    defaultShortcut: { key: "h", mod: true, shift: true },
    scopes: ["thread", "new-thread", "queued-message", "threads"],
    run: ({ composer }) => {
      insertFlowMention(composer);
    },
  });

  app.composer.customize({
    id: "spec-harness-composer",
    scopes: ["thread", "new-thread", "queued-message", "threads"],
    plusMenu: [
      {
        id: "start-spec-harness-flow",
        label: "启动 Spec Harness 交付流程",
        description: "插入 @Spec Harness 流程引用，对话直接驱动拆波、门禁与盲审",
        icon: SPEC_HARNESS_ICON_NAME,
        run: ({ composer }) => {
          insertFlowMention(composer);
        },
      },
      {
        id: "inspect-spec-harness-status",
        label: "查看 Spec Harness 状态与待审",
        description: "插入状态引用，在对话里检查进度、待审批 Plan 与澄清项",
        icon: SPEC_HARNESS_ICON_NAME,
        run: ({ composer }) => {
          composer.insert([
            {
              provider: "spec-harness",
              id: "overview",
              label: "Spec Harness · 查看状态",
            },
            " 请帮我查看当前项目的 Spec Harness 进度和待审项。",
          ]);
          composer.focus();
        },
      },
    ],
  });

  app.slots.navPanel({
    id: "spec-harness",
    title: "Spec Harness",
    icon: SPEC_HARNESS_ICON_NAME,
    path: SPEC_HARNESS_PANEL_PATH,
    component: HarnessWorkbenchPage,
    experimental_sidebar: HarnessSidebar,
    experimental_useBadge: useHarnessAttentionBadge,
  });

  app.slots.experimental_tab({
    id: SPEC_HARNESS_THREAD_TAB_REF.id,
    context: { kind: "thread" },
    availability: "fixed",
    title: "Spec Harness",
    icon: SPEC_HARNESS_ICON_NAME,
    layout: "flush",
    component: HarnessThreadTab,
  });

  app.slots.experimental_threadContextCardRow({
    id: "spec-harness-summary",
    group: "spec-harness",
    order: 2,
    component: HarnessContextCardRow,
  });

  app.slots.experimental_threadInfoRow({
    id: "spec-harness-info",
    group: "spec-harness",
    order: 2,
    component: HarnessInfoSummaryRow,
  });

  app.slots.settingsSection({
    id: "settings",
    title: "Spec Harness 设置",
    component: HarnessSettingsSection,
  });

  app.slots.sidebarFooterAction({
    id: "spec-harness-settings",
    title: "Spec Harness 设置",
    icon: SPEC_HARNESS_ICON_NAME,
    run: (context) => context.openSettings(),
  });

  app.slots.commandPaletteAction({
    id: "open-spec-harness-thread-tab",
    title: "Spec Harness: 打开当前线程交付面板",
    isAvailable: ({ threadId }) => threadId !== null,
    run: ({ panel }) => {
      panel.openTab({ tab: SPEC_HARNESS_THREAD_TAB_REF });
    },
  });
});
