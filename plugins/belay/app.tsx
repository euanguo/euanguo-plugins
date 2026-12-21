import "./components/workbench/workbench.css";
import { definePluginApp, experimental_lazy } from "@get-bb/plugin-sdk/app";
import { BelayComposerAction } from "./components/composer/BelayComposerAction.tsx";
import {
  BELAY_PICKER_POPUP_ID,
  BELAY_PICKER_POPUP_LABEL,
} from "./components/composer/picker-ids.ts";
import { BELAY_ICONS, BELAY_MARK_ICON } from "./components/ui/belay-glyphs.tsx";
import { useBelayAttentionSummary } from "./hooks/use-belay-data.ts";

/** Thin app shell registering icons, lazy composer picker, thread cockpit, 3-space workbench, and settings. */

const PANEL_PATH = "belay";
const THREAD_TAB_REF = {
  id: "belay-run",
  context: { kind: "thread" },
  availability: "fixed",
} as const;

const BelaySettingsSection = experimental_lazy(() =>
  import("./components/settings/BelaySettingsSection.tsx").then((m) => ({
    default: m.BelaySettingsSection,
  })),
);

const BelayComposerPopup = experimental_lazy(() =>
  import("./components/composer/BelayComposerPopup.tsx").then((m) => ({
    default: m.BelayComposerPopup,
  })),
);

const SessionThreadTab = experimental_lazy(() =>
  import("./components/cockpit/SessionThreadTab.tsx").then((m) => ({
    default: m.SessionThreadTab,
  })),
);

const BelayWorkbenchPage = experimental_lazy(() =>
  import("./components/workbench/BelayWorkbenchPage.tsx").then((m) => ({
    default: m.BelayWorkbenchPage,
  })),
);

function useBelayAttentionBadge() {
  const { count, tone } = useBelayAttentionSummary();
  if (count <= 0) return null;
  return {
    count,
    ...(tone ? { tone } : {}),
    label: `${count} 个会话需人工关注（阻断 / 债务 / 签收 / 熔断）`,
  };
}

export default definePluginApp((app) => {
  for (const [name, component] of Object.entries(BELAY_ICONS)) {
    app.experimental_icons.register({ name, component });
  }

  app.composer.customize({
    id: "belay-picker",
    scopes: ["thread", "new-thread", "queued-message", "threads"],
    actions: [{ id: "picker", component: BelayComposerAction }],
    experimental_popups: [
      {
        id: BELAY_PICKER_POPUP_ID,
        label: BELAY_PICKER_POPUP_LABEL,
        component: BelayComposerPopup,
      },
    ],
    plusMenu: [
      {
        id: "open-belay-picker",
        label: "插入 Belay 配方 / 原子技能",
        icon: BELAY_MARK_ICON,
        description: "选择校验配方或已审计的 agentskills.io 技能",
        run: ({ composer }) => {
          composer.experimental_openPopup(BELAY_PICKER_POPUP_ID);
        },
      },
    ],
  });

  app.composer.experimental_registerCommand({
    id: "belay-insert-recipe",
    title: "插入 Belay 配方 / 原子技能",
    defaultShortcut: { key: "b", mod: true, shift: true },
    scopes: ["thread", "new-thread", "queued-message", "threads"],
    run: ({ composer }) => {
      composer.experimental_openPopup(BELAY_PICKER_POPUP_ID);
    },
  });

  app.slots.navPanel({
    id: "belay",
    title: "Belay",
    icon: BELAY_MARK_ICON,
    path: PANEL_PATH,
    component: BelayWorkbenchPage,
    experimental_useBadge: useBelayAttentionBadge,
  });

  app.slots.experimental_tab({
    id: THREAD_TAB_REF.id,
    context: { kind: "thread" },
    availability: "fixed",
    title: "Belay",
    icon: BELAY_MARK_ICON,
    layout: "flush",
    component: SessionThreadTab,
  });

  app.slots.settingsSection({
    id: "belay-settings",
    title: "Belay",
    description: "单调安全策略、三档宿主机门禁与异构盲审席位配置。",
    component: BelaySettingsSection,
  });

  app.slots.sidebarFooterAction({
    id: "belay-open-settings",
    title: "Belay 设置",
    icon: BELAY_MARK_ICON,
    run: (context) => context.openSettings(),
  });

  app.slots.commandPaletteAction({
    id: "open-belay-thread-tab",
    title: "Belay: 打开当前线程面板",
    isAvailable: ({ threadId }) => threadId !== null,
    run: ({ panel }) => {
      panel.openTab({ tab: THREAD_TAB_REF });
    },
  });
});
