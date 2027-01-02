import {
  type ExperimentalThreadHeaderRowProps,
  experimental_useAppPanel as useAppPanel,
  type PluginSidebarThread,
  useBbNavigate,
  experimental_usePanelTabs as usePanelTabs,
  useRpc,
  experimental_useSidebarThreads as useSidebarThreads,
} from "@get-bb/plugin-sdk/app";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { NEW_CHAT_PANEL_PATH } from "@/app/new-chat/route";
import {
  CAPTAIN_TAB_REF,
  resolveCaptainPanelVisibility,
} from "@/components/captain/captain-tab-ref";
import {
  FEATURE_HUB_TAB_REF,
  hubDirectoryForWorkspace,
} from "@/components/feature-hub/hub-tab-ref";
import { useParkConversation } from "@/components/header/use-park-conversation";
import {
  useEffectiveWorkspaceOwnership,
  useSettledThreads,
  useThreadShelves,
} from "@/hooks/use-harbor-state";
import type { harborRpcContract } from "@/server/contract";
import { WorkspaceMenu } from "@/components/header/WorkspaceMenu";
import { WorkspaceTabStrip } from "@/components/header/WorkspaceTabStrip";
import { NewThreadDialog, type NewThreadSeed } from "@/components/inbox/new-thread-dialog";
import { RemoveWorktreeDialog } from "@/components/inbox/remove-worktree-dialog";
import { HarborTooltipProvider } from "@/components/ui/tooltip";
import { Icon } from "@bb-ui/icon";
import { useMinuteClock } from "@/hooks/use-minute-clock";
import { useHarborStore } from "@/hooks/use-harbor-store";
import { useSidebarMode } from "@/hooks/use-sidebar-mode";
import { useSharedHeaderWorkspaceTabsMode } from "@/lib/ui/workspace-index-store";
import { useThreadActions } from "@/hooks/use-thread-actions";
import { useWorkspaceIndex } from "@/hooks/use-workspace-index";
import { BOT_PROVIDER_ID } from "@/lib/domain/bots";
import { mergeSettledThreads } from "@/lib/domain/settled-threads";
import { formatLineCount } from "@/lib/domain/workspace";
import {
  BOTS_VIRTUAL_WORKSPACE_KEY,
  canParkWorkspaceTab,
  deferSettleUntilOpen,
  findDiffTabKey,
  isWorkspaceHeaderVisible,
  nextFamilyMember,
  resolveActiveFamily,
  tabAfterBulkClose,
  tabAfterClose,
  takePendingSettle,
  virtualWorkspaceKeyOfThread,
  workspaceTabs,
} from "@/lib/domain/workspace-tabs";
import { recordLastActive } from "@/lib/ui/last-active";
import { cn } from "@/lib/ui/utils";
import { useWorkspaceChanges } from "@/lib/ui/workspace-change-counts";

/**
 * The conversations in this workspace, above the timeline.
 *
 * One tab per visible top-level conversation — pinned ones first, then the
 * rest oldest first — plus the thread the pane is showing when it is a
 * subagent or a side chat. A tab carries the agent that runs it, the family's
 * state and its child count, and pins and unpins without leaving the strip. Closing a tab settles its conversation:
 * it lands on Harbor's Settled shelf, not in bb's archive, and closing the active
 * tab moves to its neighbour first so the pane never points at a thread that
 * is gone.
 *
 * Only the Workspaces mode draws the strip; Threads mode leaves the header to
 * bb. The last-active record is written in both, because the workspace row's
 * click target is the same conversation in either.
 */
export function WorkspaceTabs({
  threadId,
  environment,
}: ExperimentalThreadHeaderRowProps) {
  const index = useWorkspaceIndex();
  const mode = useSidebarMode();
  const headerTabsMode = useSharedHeaderWorkspaceTabsMode() ?? "auto";
  const rpc = useRpc<typeof harborRpcContract>();
  const [removing, setRemoving] = useState(false);
  const [newChatSeed, setNewChatSeed] = useState<NewThreadSeed | null>(null);
  const { threads: hostThreads, projects } = useSidebarThreads();
  const shelves = useThreadShelves();
  const ownership = useEffectiveWorkspaceOwnership();
  const actions = useThreadActions();
  const { settle, snoozeUntilTomorrow } = useParkConversation();
  const navigate = useBbNavigate();
  const panel = useAppPanel();
  const panelTabs = usePanelTabs();
  const now = useMinuteClock();
  const { threads: settledThreads } = useSettledThreads(now);
  const threads = useMemo(
    () => mergeSettledThreads(hostThreads, settledThreads),
    [hostThreads, settledThreads],
  );
  const thread = threads.find((entry) => entry.id === threadId);
  // The host may omit the environment prop; the thread row still carries it.
  const environmentId = environment?.id ?? thread?.environment?.id ?? null;
  const key =
    environmentId === null ? undefined : index.byEnvironmentId.get(environmentId);
  const workspace =
    (key === undefined ? undefined : index.byKey?.get(key)) ??
    (thread === undefined
      ? undefined
      : (index.workspaceOfThread(thread) ?? undefined));
  const virtualWorkspaceKey =
    workspace === undefined && thread !== undefined
      ? virtualWorkspaceKeyOfThread(thread)
      : null;
  const workspaceKey = workspace?.key ?? virtualWorkspaceKey;
  const changes = useWorkspaceChanges(
    workspace?.canonicalEnvironmentId ?? environmentId,
  );
  const captainSlice = useHarborStore((s) => s.captain);
  const featureSlice = useHarborStore((s) => s.features);
  const fallbackEnvironmentPath = useHarborStore((s) =>
    environmentId === null
      ? null
      : (s.workspacePaths.environments[environmentId]?.path ?? null),
  );
  const captainEnvironmentPath = workspace?.path ?? fallbackEnvironmentPath;
  const showCaptainButton = useMemo(
    () =>
      resolveCaptainPanelVisibility({
        enabled: captainSlice.settings.enabled,
        captains: captainSlice.captains,
        threadId,
        environmentId,
        environmentPath: captainEnvironmentPath,
        features: featureSlice.features,
        members: featureSlice.members,
        adoptions: featureSlice.adoptions,
        threadLinks: featureSlice.threadLinks,
      }),
    [
      captainEnvironmentPath,
      captainSlice.captains,
      captainSlice.settings.enabled,
      environmentId,
      featureSlice.adoptions,
      featureSlice.features,
      featureSlice.members,
      featureSlice.threadLinks,
      threadId,
    ],
  );
  const activeCaptainPending = showCaptainButton
    ? (captainSlice.pendingCounts[threadId] ?? 0)
    : 0;
  const captainThreadIds = useMemo(() => {
    if (!captainSlice.settings.enabled) return undefined;
    const ids = new Set<string>();
    for (const entry of captainSlice.captains) {
      if (entry.state === "active" || entry.state === "paused") {
        ids.add(entry.threadId);
      }
    }
    return ids.size > 0 ? ids : undefined;
  }, [captainSlice.captains, captainSlice.settings.enabled]);

  const familyOptions = useMemo(
    () => ({
      ownership,
      parkedThreadIds: shelves.parkedThreadIds,
      shelfFor: shelves.shelfFor,
    }),
    [ownership, shelves.parkedThreadIds, shelves.shelfFor],
  );

  const tabs = useMemo(
    () =>
      workspaceKey === null
        ? []
        : workspaceTabs(threads, workspaceKey, threadId, index, now, familyOptions),
    [familyOptions, index, now, threadId, threads, workspaceKey],
  );

  // Derived strictly from the resolved `tabs` array so active selection and
  // tab rendering can never diverge under hidden or settled parents.
  const activeRootId = useMemo(
    () =>
      workspaceKey === null
        ? null
        : (tabs.find(
            (tab) =>
              tab.thread.id === threadId ||
              tab.children.some((child) => child.thread.id === threadId),
          )?.thread.id ?? null),
    [tabs, threadId, workspaceKey],
  );

  useEffect(() => {
    if (workspaceKey !== null) recordLastActive(workspaceKey, activeRootId ?? threadId);
  }, [activeRootId, threadId, workspaceKey]);
  const activeFamily = resolveActiveFamily(tabs, threads, threadId);
  const stripVisible =
    isWorkspaceHeaderVisible({
      headerTabsMode,
      sidebarMode: mode,
      hasWorkspace: workspaceKey !== null,
    }) && tabs.length > 0;

  useEffect(() => {
    if (!stripVisible) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        !event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey
      ) {
        return;
      }
      if (
        event.key !== "ArrowUp" &&
        event.key !== "ArrowLeft" &&
        event.key !== "ArrowRight"
      ) {
        return;
      }
      const target = event.target;
      if (target instanceof HTMLElement && target.isContentEditable) return;
      if (
        target instanceof Element &&
        target.closest(
          "INPUT, TEXTAREA, SELECT, [contenteditable='true'], [role='menu'], [role='dialog'], [data-harbor-overlay], [data-harbor-sidebar], [data-harbor-inbox], aside, nav",
        ) !== null
      ) {
        return;
      }
      let nextThread: PluginSidebarThread | null = null;
      if (event.key === "ArrowUp") {
        nextThread =
          activeFamily.kind === "attached"
            ? activeFamily.isChild
              ? activeFamily.parentThread
              : (activeFamily.externalParent ?? null)
            : activeFamily.kind === "orphan-child"
              ? activeFamily.externalParent
              : null;
      } else if (activeFamily.kind === "attached") {
        nextThread = nextFamilyMember(
          activeFamily.members,
          threadId,
          event.key === "ArrowLeft" ? "prev" : "next",
        );
      }
      if (nextThread === null || nextThread.id === threadId) return;
      event.preventDefault();
      navigate.toThread(nextThread.id);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeFamily, navigate, stripVisible, threadId]);

  // The neighbour is open now, so the conversation the close named can go.
  useEffect(() => {
    for (const tab of tabs) {
      if (takePendingSettle(tab.thread.id, threadId)) settle(tab.thread.id);
    }
  }, [settle, tabs, threadId]);

  if (!stripVisible || workspaceKey === null) return null;

  const activeTabThreadId = activeRootId ?? threadId;
  const chats = tabs.map((tab) => tab.thread);
  const diffTabKey = workspace === undefined ? null : findDiffTabKey(panelTabs.tabs);
  const targetEnvironmentId =
    workspace?.canonicalEnvironmentId ?? environmentId;
  const hubDirectory =
    workspace === undefined
      ? ""
      : hubDirectoryForWorkspace({
          featureId: workspace.featureId,
          featureName:
            workspace.featureId === null
              ? null
              : (index.featureNames?.get(workspace.featureId) ?? null),
          parentKey: workspace.parentKey,
          kind: workspace.kind,
          label: workspace.label,
          path: workspace.path,
        });
  /**
   * Settle a run of conversations at once.
   *
   * Only the open one needs the neighbour-first handoff the single close uses;
   * the rest can settle straight away, because no pane is pointing at them.
   */
  const canParkTab = (tab: (typeof tabs)[number]) =>
    canParkWorkspaceTab(tab, shelves.canPark);
  const closeTabs = (list: readonly (typeof tabs)[number][]) => {
    const allowed = list.filter((tab) => !tab.thread.isPinned && canParkTab(tab));
    if (allowed.length === 0 || allowed.length >= tabs.length) return;
    const closingIds = new Set(allowed.map((tab) => tab.thread.id));
    const next = tabAfterBulkClose(chats, closingIds, activeTabThreadId);
    if (next !== null) {
      deferSettleUntilOpen(activeTabThreadId, next.id);
      navigate.toThread(next.id);
    }
    for (const tab of allowed) {
      if (next !== null && tab.thread.id === activeTabThreadId) continue;
      settle(tab.thread.id);
    }
  };
  const togglePin = (tab: (typeof tabs)[number]) => {
    void actions.setPinned(tab.thread.id, !tab.thread.isPinned).catch(() =>
      toast.error("Could not change the pin."),
    );
  };
  const closeTab = (tab: (typeof tabs)[number]) => {
    if (tab.thread.isPinned || !canParkTab(tab) || tabs.length <= 1) {
      return;
    }
    const next = tabAfterClose(chats, tab.thread.id);
    if (tab.thread.id === activeTabThreadId && next !== null) {
      deferSettleUntilOpen(tab.thread.id, next.id);
      navigate.toThread(next.id);
      return;
    }
    settle(tab.thread.id);
  };

  const captainButton = !showCaptainButton ? null : (
    <button
      type="button"
      data-harbor-header-captain={activeCaptainPending > 0 ? "pending" : "active"}
      title={
        activeCaptainPending > 0
          ? `Open Captain (${activeCaptainPending} pending)`
          : "Open Captain"
      }
      aria-label={
        activeCaptainPending > 0
          ? `Open Captain, ${activeCaptainPending} pending`
          : "Open Captain"
      }
      className={cn(
        "relative inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 self-center rounded-md px-2 text-xs text-muted-foreground hover:bg-state-hover hover:text-foreground active:bg-state-active [@media(pointer:coarse)]:size-9 [@media(pointer:coarse)]:justify-center [@media(pointer:coarse)]:rounded-md [@media(pointer:coarse)]:px-0",
        activeCaptainPending > 0 && "harbor-captain-text",
      )}
      onClick={() => panel.openTab({ tab: CAPTAIN_TAB_REF })}
    >
      <Icon name="Compass" className="size-3.5 [@media(pointer:coarse)]:size-5" />
      <span className="hidden lg:inline [@media(pointer:coarse)]:hidden">Captain</span>
      {activeCaptainPending > 0 ? (
        <span className="rounded-full bg-background/90 px-1 text-[10px] font-semibold leading-[14px] tabular-nums [@media(pointer:coarse)]:absolute [@media(pointer:coarse)]:right-0.5 [@media(pointer:coarse)]:top-0.5 [@media(pointer:coarse)]:min-w-3.5 [@media(pointer:coarse)]:px-0.5">
          {activeCaptainPending}
        </span>
      ) : null}
    </button>
  );
  const trailingContent =
    workspace === undefined ? (
      captainButton
    ) : (
      <>
        {workspace.featureId !== null ? (
          <button
            type="button"
            title="Open Feature Hub"
            aria-label="Open Feature Hub"
            className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 self-center rounded-md px-2 text-xs text-muted-foreground hover:bg-state-hover hover:text-foreground active:bg-state-active [@media(pointer:coarse)]:size-9 [@media(pointer:coarse)]:justify-center [@media(pointer:coarse)]:rounded-md [@media(pointer:coarse)]:px-0"
            onClick={() =>
              panel.openTab({
                tab: FEATURE_HUB_TAB_REF,
                target: { directory: hubDirectory },
              })
            }
          >
            <Icon name="Layers" className="size-3.5 [@media(pointer:coarse)]:size-5" />
            <span className="hidden lg:inline [@media(pointer:coarse)]:hidden">Hub</span>
          </button>
        ) : null}
        {captainButton}
        {diffTabKey === null ? null : (
          <button
            type="button"
            title="All changes"
            aria-label="All changes"
            className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 self-center rounded-md px-2 text-xs text-muted-foreground hover:bg-state-hover hover:text-foreground active:bg-state-active [@media(pointer:coarse)]:size-9 [@media(pointer:coarse)]:justify-center [@media(pointer:coarse)]:rounded-md [@media(pointer:coarse)]:px-0"
            onClick={() => panel.selectTab(diffTabKey)}
          >
            <Icon name="GitBranch" className="size-3.5 [@media(pointer:coarse)]:size-5" />
            {/* A phone row spends its width on the conversation chip, so
                the counts go and the icon keeps the meaning. */}
            <span className="[@media(pointer:coarse)]:hidden">
              {changes === null ||
              (changes.insertions === 0 && changes.deletions === 0) ? (
                "Changes"
              ) : (
                <span className="tabular-nums">
                  <span className="text-success-foreground">
                    +{formatLineCount(changes.insertions)}
                  </span>{" "}
                  <span className="text-destructive">
                    -{formatLineCount(changes.deletions)}
                  </span>
                </span>
              )}
            </span>
          </button>
        )}
        <WorkspaceMenu
          workspace={workspace}
          environmentId={environmentId}
          onRemoveWorktree={() => setRemoving(true)}
        />
      </>
    );

  return (
    <HarborTooltipProvider>
      <WorkspaceTabStrip
        tabs={tabs}
        activeThreadId={threadId}
        activeTabId={activeRootId ?? threadId}
        activeFamily={activeFamily}
        scopeKey={workspaceKey}
        now={now}
        untitled={false}
        captainThreadIds={captainThreadIds}
        canParkTab={canParkTab}
        onNewChat={() => {
          if (workspace !== undefined) {
            navigate.toPluginPanel(NEW_CHAT_PANEL_PATH, {
              subPath: targetEnvironmentId ?? "",
            });
            return;
          }
          const isBotsScope = workspaceKey === BOTS_VIRTUAL_WORKSPACE_KEY;
          const targetProject =
            (isBotsScope
              ? projects.find((entry) => entry.isPersonal)
              : projects.find((entry) => entry.id === thread?.projectId)) ??
            projects.find((entry) => entry.id === thread?.projectId) ??
            projects[0];
          if (targetProject === undefined) {
            actions.openNewThread({ focusPrompt: true });
            return;
          }
          setNewChatSeed({
            projectId: targetProject.id,
            projectName: targetProject.name,
            originLabel: isBotsScope ? "Personal bot" : targetProject.name,
            ...(isBotsScope
              ? {
                  defaultProviderId: BOT_PROVIDER_ID,
                  title: "New Bot",
                  placeholder: "Give this Bot a role, goal, or first message…",
                }
              : {}),
          });
        }}
        onCloseTab={closeTab}
        onOpenTab={(tab) => navigate.toThread(tab.thread.id)}
        onOpenThread={(id) => navigate.toThread(id)}
        onTogglePin={togglePin}
        onSnooze={(tab) => {
          if (canParkTab(tab)) snoozeUntilTomorrow(tab.thread.id);
        }}
        onCloseTabs={closeTabs}
        onBatchSettleIdle={(threadIds) => {
          void rpc
            .call("mutateThreadLifecycle", {
              action: "batchSettleIdle",
              threadIds: [...threadIds],
            })
            .then((result) => {
              const settled = result.settled ?? [];
              const failed = result.failed ?? [];
              if (settled.length > 0) {
                toast.success(`Settled ${settled.length} idle conversations.`);
              }
              if (failed.length > 0) {
                toast.error(`Could not settle ${failed.length} conversations.`);
              }
            })
            .catch(() => toast.error("Could not batch settle idle conversations."));
        }}
        trailing={trailingContent ?? undefined}
      />
      {workspace === undefined ? null : (
        <RemoveWorktreeDialog
          open={removing}
          environmentId={targetEnvironmentId}
          label={workspace.label}
          onClose={() => setRemoving(false)}
        />
      )}
      <NewThreadDialog
        seed={newChatSeed}
        onClose={() => setNewChatSeed(null)}
        onCreated={(createdId) => {
          setNewChatSeed(null);
          if (createdId !== null) navigate.toThread(createdId);
        }}
      />
    </HarborTooltipProvider>
  );
}
