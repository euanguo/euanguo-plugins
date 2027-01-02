import { Icon } from "@bb-ui/icon";
import {
  type ExperimentalThreadHeaderRowProps,
  experimental_useAppPanel as useAppPanel,
  useBbNavigate,
  experimental_usePanelTabs as usePanelTabs,
  useRpc,
  experimental_useSidebarThreads as useSidebarThreads,
} from "@get-bb/plugin-sdk/app";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import { WorkspaceMenu } from "@/components/header/WorkspaceMenu";
import { WorkspaceTabStrip } from "@/components/header/WorkspaceTabStrip";
import { useParkConversation } from "@/components/header/use-park-conversation";
import type { WorkspaceHeaderLayout } from "@/components/header/use-workspace-header-layout";
import { useConsumePendingFeatureHubOpen } from "@/components/inbox/harbor-thread-actions";
import {
  NewThreadDialog,
  type NewThreadSeed,
} from "@/components/inbox/new-thread-dialog";
import { RemoveWorktreeDialog } from "@/components/inbox/remove-worktree-dialog";
import { HarborTooltipProvider } from "@/components/ui/tooltip";
import {
  useEffectiveWorkspaceOwnership,
  useSettledThreads,
  useThreadShelves,
} from "@/hooks/use-harbor-state";
import { useHarborStore } from "@/hooks/use-harbor-store";
import { useMinuteClock } from "@/hooks/use-minute-clock";
import { useSidebarMode } from "@/hooks/use-sidebar-mode";
import { useThreadActions } from "@/hooks/use-thread-actions";
import { useWorkspaceIndex } from "@/hooks/use-workspace-index";
import { BOT_PROVIDER_ID } from "@/lib/domain/bots";
import { mergeSettledThreads } from "@/lib/domain/settled-threads";
import { formatLineCount } from "@/lib/domain/workspace";
import {
  BOTS_VIRTUAL_WORKSPACE_KEY,
  type HeaderBackCaptainMember,
  type WorkspaceTab,
  canSettleWorkspaceTab,
  deferSettleUntilOpen,
  findDiffTabKey,
  isWorkspaceHeaderVisible,
  nextFamilyMember,
  resolveActiveFamily,
  resolveHeaderBackTarget,
  tabAfterBulkClose,
  tabAfterClose,
  takePendingSettle,
  virtualWorkspaceKeyOfThread,
  workspaceTabs,
} from "@/lib/domain/workspace-tabs";
import { recordLastActive } from "@/lib/ui/last-active";
import { cn } from "@/lib/ui/utils";
import { useWorkspaceChanges } from "@/lib/ui/workspace-change-counts";
import { useSharedHeaderWorkspaceTabsMode } from "@/lib/ui/workspace-index-store";
import { registerWorkspaceSettleInterceptor } from "@/lib/ui/workspace-settle-handoff";
import type { harborRpcContract } from "@/server/contract";

/**
 * The conversations in this workspace, above the timeline.
 *
 * One tab per visible top-level conversation — pinned ones first, then the
 * rest newest first — backed by the unified family resolver. Registers the
 * active-pane settle handoff interceptor so settling a root tab from any menu
 * enforces pinned / sole-tab guards and navigates to the neighbour tab before
 * settling.
 */
export function WorkspaceTabs({
  threadId,
  environment,
}: ExperimentalThreadHeaderRowProps) {
  useConsumePendingFeatureHubOpen(threadId);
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
  const { settle } = useParkConversation();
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

  const projectNames = useMemo(
    () =>
      new Map(
        projects.map((project) => [
          project.id,
          project.isPersonal ? "Personal" : project.name,
        ]),
      ),
    [projects],
  );

  const threadTitleById = useMemo(
    () => new Map(threads.map((entry) => [entry.id, entry.displayTitle])),
    [threads],
  );

  const allThreadsById = useMemo(
    () => new Map(threads.map((entry) => [entry.id, entry])),
    [threads],
  );

  const familyOptions = useMemo(
    () => ({
      ownership,
      parkedThreadIds: shelves.parkedThreadIds,
      shelfFor: shelves.shelfFor,
      projectNames,
    }),
    [ownership, projectNames, shelves.parkedThreadIds, shelves.shelfFor],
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
    if (workspaceKey !== null) {
      recordLastActive(workspaceKey, activeRootId ?? threadId);
    }
  }, [activeRootId, threadId, workspaceKey]);

  const activeFamily = useMemo(
    () => resolveActiveFamily(tabs, threads, threadId),
    [tabs, threadId, threads],
  );

  const captainMember = useMemo<HeaderBackCaptainMember | null>(() => {
    if (!captainSlice.settings.enabled) return null;
    const activeMember = captainSlice.members.find(
      (entry) => entry.state === "active" && entry.crewThreadId === threadId,
    );
    if (activeMember === undefined) return null;
    const captainTitle = threadTitleById.get(activeMember.captainThreadId);
    if (captainTitle === undefined) return null;
    return {
      captainThreadId: activeMember.captainThreadId,
      captainTitle,
      origin: activeMember.origin,
    };
  }, [
    captainSlice.members,
    captainSlice.settings.enabled,
    threadId,
    threadTitleById,
  ]);

  const backTarget = useMemo(
    () =>
      resolveHeaderBackTarget({
        activeFamily,
        activeThreadId: threadId,
        captainMember,
        threadTitleById,
      }),
    [activeFamily, captainMember, threadId, threadTitleById],
  );

  const stripVisible =
    isWorkspaceHeaderVisible({
      headerTabsMode,
      sidebarMode: mode,
      hasWorkspace: workspaceKey !== null,
    }) && tabs.length > 0;

  const activeTabThreadId = activeRootId ?? threadId;
  const chats = useMemo(() => tabs.map((tab) => tab.thread), [tabs]);
  const closable = tabs.length > 1;
  const canParkTab = useCallback(
    (tab: WorkspaceTab) => canSettleWorkspaceTab(tab, shelves.canPark),
    [shelves.canPark],
  );
  const closeTab = useCallback(
    (tab: WorkspaceTab) => {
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
    },
    [activeTabThreadId, canParkTab, chats, navigate, settle, tabs.length],
  );

  const settleStateRef = useRef({ tabs, closable, closeTab });
  settleStateRef.current = { tabs, closable, closeTab };
  const settleGuardSignature = useMemo(
    () =>
      `${closable ? "1" : "0"}:${tabs.map((tab) => `${tab.thread.id}:${tab.thread.isPinned ? "1" : "0"}`).join("|")}`,
    [closable, tabs],
  );

  useEffect(() => {
    if (!stripVisible) return;
    void settleGuardSignature;
    return registerWorkspaceSettleInterceptor({
      getTabGuard(candidateId) {
        const { tabs: currentTabs, closable: currentClosable } =
          settleStateRef.current;
        const tab = currentTabs.find((entry) => entry.thread.id === candidateId);
        if (tab === undefined) return null;
        return {
          isPinned: tab.thread.isPinned,
          isSoleTab: !currentClosable,
        };
      },
      settleThread(candidateId) {
        const { tabs: currentTabs, closeTab: currentCloseTab } =
          settleStateRef.current;
        const tab = currentTabs.find((entry) => entry.thread.id === candidateId);
        if (tab === undefined) return false;
        currentCloseTab(tab);
        return true;
      },
    });
  }, [settleGuardSignature, stripVisible]);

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
      let nextThreadId: string | null = null;
      if (event.key === "ArrowUp") {
        nextThreadId = backTarget?.threadId ?? null;
      } else if (activeFamily.kind === "attached") {
        nextThreadId =
          nextFamilyMember(
            activeFamily.members,
            threadId,
            event.key === "ArrowLeft" ? "prev" : "next",
          )?.id ?? null;
      }
      if (nextThreadId === null || nextThreadId === threadId) return;
      event.preventDefault();
      navigate.toThread(nextThreadId);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeFamily, backTarget, navigate, stripVisible, threadId]);

  // The neighbour is open now, so the conversation the close named can go.
  useEffect(() => {
    for (const tab of tabs) {
      if (takePendingSettle(tab.thread.id, threadId)) settle(tab.thread.id);
    }
  }, [settle, tabs, threadId]);

  if (!stripVisible || workspaceKey === null) return null;

  const diffTabKey =
    workspace === undefined ? null : findDiffTabKey(panelTabs.tabs);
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

  const handleNewChat = () => {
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
  };

  /**
   * Settle a run of conversations at once.
   *
   * Only the open one needs the neighbour-first handoff the single close uses;
   * the rest can settle straight away, because no pane is pointing at them.
   */
  const closeTabs = (list: readonly WorkspaceTab[]) => {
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
  const togglePin = (tab: WorkspaceTab) => {
    void actions.setPinned(tab.thread.id, !tab.thread.isPinned).catch(() =>
      toast.error("Could not change the pin."),
    );
  };

  const openFeatureHub = () =>
    panel.openTab({
      tab: FEATURE_HUB_TAB_REF,
      target: { directory: hubDirectory },
    });
  const openCaptain = () => panel.openTab({ tab: CAPTAIN_TAB_REF });
  const openChanges = () => {
    if (diffTabKey !== null) panel.selectTab(diffTabKey);
  };
  const hasChanges =
    changes !== null && (changes.insertions > 0 || changes.deletions > 0);
  const changesSummary = hasChanges
    ? `+${formatLineCount(changes.insertions)} -${formatLineCount(changes.deletions)}`
    : null;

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
      onClick={openCaptain}
    >
      <Icon
        name="Compass"
        className="size-3.5 [@media(pointer:coarse)]:size-5"
      />
      <span className="hidden lg:inline [@media(pointer:coarse)]:hidden">
        Captain
      </span>
      {activeCaptainPending > 0 ? (
        <span className="rounded-full bg-background/90 px-1 text-[10px] font-semibold leading-[14px] tabular-nums [@media(pointer:coarse)]:absolute [@media(pointer:coarse)]:top-0.5 [@media(pointer:coarse)]:right-0.5 [@media(pointer:coarse)]:min-w-3.5 [@media(pointer:coarse)]:px-0.5">
          {activeCaptainPending}
        </span>
      ) : null}
    </button>
  );

  const renderTrailing = (layout: WorkspaceHeaderLayout) => {
    if (workspace === undefined) {
      return captainButton;
    }
    if (layout.isCompactBar) {
      return (
        <WorkspaceMenu
          workspace={workspace}
          environmentId={environmentId}
          compactBar
          touchSized={layout.useTouchChrome}
          onNewChat={handleNewChat}
          onOpenFeatureHub={
            workspace.featureId !== null ? openFeatureHub : undefined
          }
          onOpenCaptain={showCaptainButton ? openCaptain : undefined}
          pendingCount={activeCaptainPending}
          onOpenChanges={diffTabKey !== null ? openChanges : undefined}
          changesSummary={changesSummary}
          hasChanges={hasChanges}
          onRemoveWorktree={() => setRemoving(true)}
        />
      );
    }
    return (
      <>
        {workspace.featureId !== null ? (
          <button
            type="button"
            title="Open Feature Hub"
            aria-label="Open Feature Hub"
            className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 self-center rounded-md px-2 text-xs text-muted-foreground hover:bg-state-hover hover:text-foreground active:bg-state-active [@media(pointer:coarse)]:size-9 [@media(pointer:coarse)]:justify-center [@media(pointer:coarse)]:rounded-md [@media(pointer:coarse)]:px-0"
            onClick={openFeatureHub}
          >
            <Icon
              name="Layers"
              className="size-3.5 [@media(pointer:coarse)]:size-5"
            />
            <span className="hidden lg:inline [@media(pointer:coarse)]:hidden">
              Hub
            </span>
          </button>
        ) : null}
        {captainButton}
        {diffTabKey === null ? null : (
          <button
            type="button"
            title="All changes"
            aria-label="All changes"
            className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 self-center rounded-md px-2 text-xs text-muted-foreground hover:bg-state-hover hover:text-foreground active:bg-state-active [@media(pointer:coarse)]:size-9 [@media(pointer:coarse)]:justify-center [@media(pointer:coarse)]:rounded-md [@media(pointer:coarse)]:px-0"
            onClick={openChanges}
          >
            <Icon
              name="GitBranch"
              className="size-3.5 [@media(pointer:coarse)]:size-5"
            />
            <span className="[@media(pointer:coarse)]:hidden">
              {!hasChanges ? (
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
  };

  return (
    <HarborTooltipProvider>
      <WorkspaceTabStrip
        tabs={tabs}
        activeThreadId={threadId}
        activeTabId={activeRootId ?? threadId}
        activeFamily={activeFamily}
        backTarget={backTarget}
        allThreadsById={allThreadsById}
        scopeKey={workspaceKey}
        now={now}
        untitled={false}
        captainThreadIds={captainThreadIds}
        canParkTab={canParkTab}
        canParkThread={shelves.canPark}
        onNewChat={handleNewChat}
        onCloseTab={closeTab}
        onOpenTab={(tab) => navigate.toThread(tab.thread.id)}
        onOpenThread={(id) => navigate.toThread(id)}
        onTogglePin={togglePin}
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
            .catch(() =>
              toast.error("Could not batch settle idle conversations."),
            );
        }}
        trailing={renderTrailing}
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
