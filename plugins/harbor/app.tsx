// bb-plugin-harbor — a project-first replacement for bb's sidebar thread
// list. Root threads keep a stable position and expand their child agents in
// place, so activity changes state without moving the user's navigation.
import {
  definePluginApp,
  experimental_THREAD_ACTION_GROUPS,
  experimental_lazy,
  type ExperimentalThreadHeaderTitleProps,
} from "@get-bb/plugin-sdk/app";
import "@/components/ui/semantic-tones.css";
import { ThreadInbox } from "@/components/inbox/thread-inbox";
import {
  FamilySegment,
  useFamilySegmentVisible,
} from "@/components/thread-context/family-segment";
import { WorkspaceBreadcrumb } from "@/components/header/WorkspaceBreadcrumb";
import { NEW_CHAT_PANEL_PATH } from "@/app/new-chat/route";
import { SIDEBAR_STUDIO_PANEL_PATH } from "@/app/studio/route";
import { WorkspaceTabs } from "@/components/header/WorkspaceTabs";
import { AppBridgeOverlay } from "@/components/AppBridgeOverlay";
import { forkToNewWorkspace } from "@/app/fork";
import { harborActions } from "@/lib/ui/palette-bridge";
import { UNARCHIVE_RETRY_RENDERER_ID } from "@/lib/domain/unarchive-retry";
import { mountHarborRowStatus } from "@/lib/ui/row-status-mount";
import { FEATURE_HUB_TAB_REF } from "@/components/feature-hub/hub-tab-ref";
import { useFeatureHubVisible } from "@/components/feature-hub/use-thread-feature";
import {
  CaptainRequestsComposerBanner,
  CaptainWorkerComposerBanner,
} from "@/components/captain/captain-composer-banners";
import {
  CAPTAIN_TAB_REF,
  resolveCaptainPanelVisibility,
  useCaptainPanelVisible,
} from "@/components/captain/captain-tab-ref";
import {
  buildCaptainCrewBulkThreadAction,
  buildCaptainCrewThreadAction,
  buildCaptainRoleThreadAction,
  useCaptainThreadActionData,
} from "@/components/captain/captain-thread-actions";
import {
  buildHarborCopyIdThreadAction,
  buildHarborFeatureHubThreadAction,
  buildHarborFeatureLinkThreadAction,
  buildHarborSettleThreadAction,
  buildHarborSnoozeThreadAction,
  buildHarborWakeThreadAction,
  useConsumePendingFeatureHubOpen,
  useHarborThreadActionData,
} from "@/components/inbox/harbor-thread-actions";
import { getHarborStore } from "@/lib/ui/harbor-store";

const NewChatPage = experimental_lazy(() =>
  import("@/app/new-chat/NewChatPage").then((m) => ({ default: m.NewChatPage })),
);
const SidebarStudioPage = experimental_lazy(() =>
  import("@/app/studio/SidebarStudioPage").then((m) => ({
    default: m.SidebarStudioPage,
  })),
);
const HarborSettingsSection = experimental_lazy(() =>
  import("@/components/settings/harbor-settings").then((m) => ({
    default: m.HarborSettingsSection,
  })),
);
const FeatureHubPanel = experimental_lazy(() =>
  import("@/components/feature-hub/feature-hub-panel").then((m) => ({
    default: m.FeatureHubPanel,
  })),
);
const TitleAttention = experimental_lazy(() =>
  import("@/components/title-attention").then((m) => ({
    default: m.TitleAttention,
  })),
);
const UnarchiveRetryPrompt = experimental_lazy(() =>
  import("@/components/inbox/unarchive-retry-prompt").then((m) => ({
    default: m.UnarchiveRetryPrompt,
  })),
);
const FeatureContextCardSummaryRow = experimental_lazy(() =>
  import("@/components/thread-context/feature-context-card").then((m) => ({
    default: m.FeatureContextCardSummaryRow,
  })),
);
const FeatureInfoSummaryRow = experimental_lazy(() =>
  import("@/components/thread-context/feature-context-card").then((m) => ({
    default: m.FeatureInfoSummaryRow,
  })),
);
const CaptainPanel = experimental_lazy(() =>
  import("@/components/captain/captain-panel").then((m) => ({
    default: m.CaptainPanel,
  })),
);
const CaptainContextCardRow = experimental_lazy(() =>
  import("@/components/captain/captain-context-row").then((m) => ({
    default: m.CaptainContextCardRow,
  })),
);
const CaptainInfoRow = experimental_lazy(() =>
  import("@/components/captain/captain-context-row").then((m) => ({
    default: m.CaptainInfoRow,
  })),
);

function HarborThreadHeaderTitle(props: ExperimentalThreadHeaderTitleProps) {
  useConsumePendingFeatureHubOpen(props.threadId);
  return <WorkspaceBreadcrumb {...props} />;
}

export default definePluginApp((app) => {
  /**
   * The additive half: one marker on bb's own rows, whether or not Harbor is the
   * chosen list.
   *
   * Everything else in this file needs Harbor to be the provider. This does not:
   * it decorates the sidebar bb draws, saying the one thing bb's own list cannot
   * — that Harbor is holding a thread back until a time the user chose. A content
   * script is the only surface that runs in both cases, and the host owns the
   * glyph, so this cannot leave a broken list behind it.
   */
  app.contentScripts.register({
    id: "harbor-row-status",
    mount: mountHarborRowStatus,
  });

  // The desktop title bar has an empty middle. The threads that are working or
  // need the user fit there without being buried in the sidebar's tree.
  app.slots.experimental_appOverlay({
    id: "title-attention",
    component: TitleAttention,
  });

  /**
   * The settings page, in tabs.
   *
   * This used to be a preview under a wall of host-drawn fields: every
   * appearance setting was a `bb.settings` descriptor, the host drew one form
   * row per descriptor above this section, and the plugin could neither group
   * nor reorder them. The descriptors that remain are the agent switches the server
   * reads; everything a user actually tunes is drawn here.
   */
  app.slots.settingsSection({
    id: "settings",
    title: "Harbor settings",
    component: HarborSettingsSection,
  });

  app.slots.experimental_threadList({
    id: "inbox",
    title: "Harbor",
    description:
      "Multi-repo feature cockpit, decoupled project groups, and worktree-aware thread trees.",
    component: ThreadInbox,
  });

  app.slots.experimental_appOverlay({
    id: "bridge",
    component: AppBridgeOverlay,
  });
  app.slots.messageAction({
    id: "fork-to-new-workspace",
    title: "Fork to new workspace",
    icon: "FolderGit",
    async run(context) {
      await forkToNewWorkspace(context).catch((error: unknown) => {
        console.error(error);
      });
    },
  });

  // Every thread pane in a workspace gets a strip of its conversations, under
  // the header and above the timeline, and a breadcrumb in place of the raw
  // thread title.
  app.slots.experimental_threadHeaderRow({
    id: "workspace-tabs",
    component: WorkspaceTabs,
  });
  app.slots.experimental_threadHeaderTitle({
    id: "workspace-breadcrumb",
    component: HarborThreadHeaderTitle,
  });

  // The plus on the strip opens this page rather than bb's composer, so the
  // new conversation is bound to the workspace the strip belongs to.
  app.slots.navPanel({
    id: "new-chat",
    title: "New chat",
    icon: "MessageSquarePlus",
    path: NEW_CHAT_PANEL_PATH,
    component: NewChatPage,
    experimental_hideFromNavigation: true,
  });
  app.slots.navPanel({
    id: "studio",
    title: "Harbor Studio",
    icon: "SlidersHorizontal",
    path: SIDEBAR_STUDIO_PANEL_PATH,
    component: SidebarStudioPage,
    experimental_hideFromNavigation: true,
  });

  // The family chips sit in the context row above the composer, the same row
  // bb's own parent-thread segment uses. One registration draws both, because
  // a thread can have a parent and children at once.
  app.slots.experimental_threadContextSegment({
    id: "family",
    title: "Thread family",
    group: "harbor",
    summary: FamilySegment,
    useVisible: useFamilySegmentVisible,
  });

  app.slots.experimental_tab({
    id: FEATURE_HUB_TAB_REF.id,
    context: { kind: "thread" },
    availability: "fixed",
    experimental_target: FEATURE_HUB_TAB_REF.experimental_target,
    title: "Feature Hub",
    icon: "Layers",
    layout: "flush",
    useVisible: useFeatureHubVisible,
    component: FeatureHubPanel,
  });

  app.slots.experimental_threadContextCardRow({
    id: "harbor-feature-summary",
    group: "harbor",
    order: 1,
    component: FeatureContextCardSummaryRow,
  });

  app.slots.experimental_threadInfoRow({
    id: "harbor-feature-info",
    group: "harbor",
    order: 1,
    component: FeatureInfoSummaryRow,
  });

  app.composer.customize({
    id: "harbor-captain",
    scopes: ["thread"],
    banners: [
      {
        id: "captain-requests",
        chrome: "bare",
        component: CaptainRequestsComposerBanner,
      },
      {
        id: "captain-worker",
        chrome: "bare",
        component: CaptainWorkerComposerBanner,
      },
    ],
  });

  app.slots.experimental_tab({
    id: CAPTAIN_TAB_REF.id,
    context: CAPTAIN_TAB_REF.context,
    availability: CAPTAIN_TAB_REF.availability,
    title: "Captain",
    icon: "Compass",
    layout: "flush",
    useVisible: useCaptainPanelVisible,
    component: CaptainPanel,
  });

  app.slots.experimental_threadContextCardRow({
    id: "harbor-captain-summary",
    group: "harbor",
    order: 2,
    component: CaptainContextCardRow,
  });

  app.slots.experimental_threadInfoRow({
    id: "harbor-captain-info",
    group: "harbor",
    order: 2,
    component: CaptainInfoRow,
  });

  app.slots.experimental_threadAction({
    id: "harbor-copy-id",
    title: "Copy thread ID",
    icon: "Copy",
    group: experimental_THREAD_ACTION_GROUPS.open,
    order: 30,
    useData: useHarborThreadActionData,
    item: ({ thread, data }) =>
      buildHarborCopyIdThreadAction({ thread, data }),
  });

  app.slots.experimental_threadAction({
    id: "harbor-feature-hub",
    title: "Open Feature Hub",
    icon: "Layers",
    group: experimental_THREAD_ACTION_GROUPS.organize,
    order: 10,
    useData: useHarborThreadActionData,
    item: ({ thread, data, panel, navigate }) =>
      buildHarborFeatureHubThreadAction({
        thread,
        data,
        navigateToThread: navigate?.toThread,
        openFeatureHubTab:
          panel?.openTab === undefined
            ? undefined
            : () =>
                panel.openTab({
                  tab: FEATURE_HUB_TAB_REF,
                  target: { section: "threads", directory: null },
                }),
      }),
  });

  app.slots.experimental_threadAction({
    id: "harbor-feature-link",
    title: "Feature link",
    icon: "Layers",
    group: experimental_THREAD_ACTION_GROUPS.organize,
    order: 11,
    useData: useHarborThreadActionData,
    item: ({ thread, data }) =>
      buildHarborFeatureLinkThreadAction({ thread, data }),
  });

  app.slots.experimental_threadAction({
    id: "harbor-snooze-tomorrow",
    title: "Snooze until tomorrow",
    icon: "Clock",
    group: experimental_THREAD_ACTION_GROUPS.lifecycle,
    order: 10,
    useData: useHarborThreadActionData,
    item: ({ thread, data }) =>
      buildHarborSnoozeThreadAction({ thread, data }),
  });

  app.slots.experimental_threadAction({
    id: "harbor-settle",
    title: "Settle thread",
    icon: "Archive",
    group: experimental_THREAD_ACTION_GROUPS.lifecycle,
    order: 11,
    useData: useHarborThreadActionData,
    item: ({ thread, data }) =>
      buildHarborSettleThreadAction({ thread, data }),
  });

  app.slots.experimental_threadAction({
    id: "harbor-wake",
    title: "Wake thread",
    icon: "ArchiveRestore",
    group: experimental_THREAD_ACTION_GROUPS.lifecycle,
    order: 12,
    useData: useHarborThreadActionData,
    item: ({ thread, data }) =>
      buildHarborWakeThreadAction({ thread, data }),
  });

  app.slots.experimental_threadAction({
    id: "captain-role",
    title: "Captain role",
    icon: "Compass",
    group: experimental_THREAD_ACTION_GROUPS.organize,
    order: 20,
    useData: useCaptainThreadActionData,
    item: ({ thread, data, panel }) =>
      buildCaptainRoleThreadAction({
        thread,
        data,
        openCaptainTab:
          panel?.openTab === undefined
            ? undefined
            : () => panel.openTab({ tab: CAPTAIN_TAB_REF }),
      }),
  });

  app.slots.experimental_threadAction({
    id: "captain-crew",
    title: "Captain crew",
    icon: "Compass",
    group: experimental_THREAD_ACTION_GROUPS.organize,
    order: 21,
    useData: useCaptainThreadActionData,
    item: ({ thread, data }) => buildCaptainCrewThreadAction({ thread, data }),
    experimental_bulkItem: ({ threads, data }) =>
      buildCaptainCrewBulkThreadAction({ threads, data }),
  });

  // The view menu can change filtering and ordering, but the display settings
  // (density, row layout, which metadata shows) are `bb.settings`, which the
  // frontend can read but not write. Rather than keep a second copy of them,
  // this is a one-click route to the page that owns them.
  app.slots.sidebarFooterAction({
    id: "settings",
    title: "Harbor settings",
    icon: "Settings",
    run: (context) => context.openSettings(),
  });

  /**
   * The one question this sidebar asks outside its own dialogs.
   *
   * Un-settling takes bb's archive off a thread, and that runs on the thread's
   * own machine. When it cannot be reached the thread stays archived and leaves
   * the sidebar — which used to be a silent failure the user had to diagnose
   * from a missing row. The backend raises this renderer through
   * `bb.ui.requestInput`, and the retry becomes a button.
   */
  app.slots.pendingInteraction({
    id: UNARCHIVE_RETRY_RENDERER_ID,
    component: UnarchiveRetryPrompt,
  });

  /**
   * bb's quick palette, so Harbor's verbs are reachable without the sidebar.
   *
   * These rows are registered outside React and run outside the inbox's tree, so
   * they reach it through `lib/ui/palette-bridge`. Every one of them asks the
   * mounted inbox first: a user who has pinned bb's own list has no Harbor inbox to
   * act on, and a row that is offered and then does nothing is worse than a row
   * that is not offered at all.
   */
  app.slots.commandPaletteAction({
    id: "settle-thread",
    title: "Harbor: settle thread",
    isAvailable: ({ threadId }) =>
      threadId !== null && harborActions()?.canPark(threadId) === true,
    run: ({ threadId }) => {
      if (threadId !== null) harborActions()?.settle(threadId);
    },
  });

  app.slots.commandPaletteAction({
    id: "snooze-thread",
    title: "Harbor: snooze thread until tomorrow",
    isAvailable: ({ threadId }) =>
      threadId !== null && harborActions()?.canPark(threadId) === true,
    run: ({ threadId }) => {
      if (threadId !== null) harborActions()?.snoozeUntilTomorrow(threadId);
    },
  });

  // The inverse, and gated on the inverse: a wake is only meaningful for a
  // thread that is actually parked.
  app.slots.commandPaletteAction({
    id: "wake-thread",
    title: "Harbor: wake thread",
    isAvailable: ({ threadId }) =>
      threadId !== null && harborActions()?.isParked(threadId) === true,
    run: ({ threadId }) => {
      if (threadId !== null) harborActions()?.wake(threadId);
    },
  });

  app.slots.commandPaletteAction({
    id: "show-needs-you",
    title: "Harbor: show threads that need you",
    isAvailable: () => harborActions() !== null,
    run: () => harborActions()?.showNeedsYou(),
  });

  app.slots.commandPaletteAction({
    id: "open-feature-hub",
    title: "Harbor: open Feature Hub",
    isAvailable: ({ threadId }) => threadId !== null,
    run: ({ panel }) => {
      panel.openTab({
        tab: FEATURE_HUB_TAB_REF,
        target: { directory: null },
      });
    },
  });

  app.slots.commandPaletteAction({
    id: "open-captain",
    title: "Harbor: open Captain",
    isAvailable: ({ threadId }) => {
      if (threadId === null) return false;
      const state = getHarborStore().getState();
      const environmentId = harborActions()?.environmentIdOf?.(threadId) ?? null;
      const environmentPath =
        environmentId === null
          ? null
          : (state.workspacePaths.environments[environmentId]?.path ?? null);
      return resolveCaptainPanelVisibility({
        enabled: state.captain.settings.enabled,
        captains: state.captain.captains,
        threadId,
        environmentId,
        environmentPath,
        features: state.features.features,
        members: state.features.members,
        adoptions: state.features.adoptions,
        threadLinks: state.features.threadLinks,
      });
    },
    run: ({ panel }) => {
      panel.openTab({ tab: CAPTAIN_TAB_REF });
    },
  });
});
