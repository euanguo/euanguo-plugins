import { Button } from "@bb-ui/button";
import { Icon } from "@bb-ui/icon";
import {
  type PluginSidebarThread,
  experimental_useProviders as useProviders,
} from "@get-bb/plugin-sdk/app";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { WorkspaceTabShape } from "@/components/header/WorkspaceTabShape";
import { buildWorkspaceTabLocalInlineActions } from "@/components/header/all-conversations-actions";
import {
  type WorkspaceHeaderLayout,
  useWorkspaceHeaderLayout,
} from "@/components/header/use-workspace-header-layout";
import {
  WorkspaceCompactTabBar,
  WorkspaceTabSwitcher,
} from "@/components/header/workspace-compact-tab-chip";
import { WorkspaceFamilySubbar } from "@/components/header/workspace-family-subbar";
import {
  ACTIVE_TAB_CLASS,
  CLOSE_CLASS,
  COARSE_CLOSE_CLASS,
  TAB_CLASS,
  WorkspaceTabItem,
} from "@/components/header/workspace-tab-item";
import {
  FamilyStatusIcon,
  familyStatusColor,
  familyStatusNeedsIcon,
} from "@/components/inbox/family-status";
import type { ProviderGlyphInfo } from "@/components/inbox/provider-glyph";
import { ScrollStrip } from "@/components/ui/scroll-strip";
import { HarborTooltip } from "@/components/ui/tooltip";
import type { TabShapeController } from "@/hooks/tab-strip-motion";
import { useTabStripScroll } from "@/hooks/use-tab-strip-scroll";
import { familyStatusPresentation } from "@/lib/domain/family-status";
import { rollupSummary } from "@/lib/domain/rollup";
import {
  type ActiveFamilyContext,
  type HeaderBackTarget,
  type WorkspaceTab,
  totalTabChildCount,
} from "@/lib/domain/workspace-tabs";
import { cn } from "@/lib/ui/utils";

/**
 * Renderless sibling mounted strictly BEFORE `<WorkspaceTabShape>` so React's
 * child-first `useLayoutEffect` ordering restores `scrollLeft` before the
 * tab cutout measures its initial frame.
 */
function TabStripScrollAnchorSync({
  onSync,
}: {
  readonly onSync: () => void;
}) {
  useLayoutEffect(() => {
    onSync();
  }, [onSync]);
  return null;
}

/**
 * The conversations of one workspace, above the timeline.
 */
export function WorkspaceTabStrip({
  tabs,
  activeThreadId,
  activeTabId = null,
  activeFamily = { kind: "none" },
  backTarget,
  allThreadsById,
  scopeKey = null,
  now = 0,
  untitled,
  newChatLabel = "New conversation in this workspace",
  onNewChat,
  onOpenTab,
  onCloseTab,
  onCloseUntitled,
  onTogglePin,
  onCloseTabs,
  onBatchSettleIdle,
  onOpenThread,
  captainThreadIds,
  canParkTab,
  canParkThread,
  trailing,
}: {
  tabs: readonly WorkspaceTab[];
  activeThreadId: string | null;
  activeTabId?: string | null;
  activeFamily?: ActiveFamilyContext;
  backTarget?: HeaderBackTarget | null;
  allThreadsById?: ReadonlyMap<
    string,
    Pick<PluginSidebarThread, "parentThreadId">
  >;
  scopeKey?: string | null;
  now?: number;
  untitled: boolean;
  newChatLabel?: string;
  onNewChat(): void;
  onOpenTab?(tab: WorkspaceTab): void;
  onCloseTab?(tab: WorkspaceTab): void;
  onCloseUntitled?(): void;
  onTogglePin?(tab: WorkspaceTab): void;
  onCloseTabs?(tabs: readonly WorkspaceTab[]): void;
  onBatchSettleIdle?(threadIds: readonly string[]): void;
  onOpenThread?(threadId: string): void;
  captainThreadIds?: ReadonlySet<string>;
  canParkTab?(tab: WorkspaceTab): boolean;
  canParkThread?(thread: PluginSidebarThread): boolean;
  trailing?: ReactNode | ((layout: WorkspaceHeaderLayout) => ReactNode);
}) {
  const closable = tabs.length + (untitled ? 1 : 0) > 1;
  const layout = useWorkspaceHeaderLayout();
  const {
    ref: stripRef,
    isCompactViewport,
    isCompactBar: compact,
    isCoarsePointer,
    useTouchChrome,
  } = layout;
  const rowElRef = useRef<HTMLDivElement | null>(null);
  const setRowRef = useCallback(
    (node: HTMLDivElement | null) => {
      rowElRef.current = node;
      stripRef(node);
    },
    [stripRef],
  );
  const shapeControllerRef = useRef<TabShapeController | null>(null);
  const pendingNavRef = useRef<{
    cancelled: boolean;
    timerId: ReturnType<typeof setTimeout> | null;
  } | null>(null);
  const [optimisticThreadId, setOptimisticThreadId] = useState<string | null>(
    null,
  );
  const { providers } = useProviders();
  const providerInfoById = useMemo<ReadonlyMap<string, ProviderGlyphInfo>>(
    () =>
      new Map(
        providers.map((provider) => [
          provider.id,
          { displayName: provider.displayName, logoUrl: provider.logoUrl },
        ]),
      ),
    [providers],
  );

  const cancelPendingNav = useCallback(() => {
    const pending = pendingNavRef.current;
    if (pending === null) return;
    pending.cancelled = true;
    if (pending.timerId !== null) clearTimeout(pending.timerId);
    pendingNavRef.current = null;
  }, []);

  useEffect(() => cancelPendingNav, [cancelPendingNav]);

  useEffect(() => {
    setOptimisticThreadId(null);
  }, [activeThreadId, untitled]);

  useEffect(() => {
    if (optimisticThreadId === null) return;
    const timer = setTimeout(() => setOptimisticThreadId(null), 1000);
    return () => clearTimeout(timer);
  }, [optimisticThreadId]);

  const committedActiveId = untitled
    ? "__untitled__"
    : (activeTabId ?? activeThreadId);
  const effectiveActiveId = untitled
    ? "__untitled__"
    : (optimisticThreadId ?? committedActiveId);

  const activeRootId = activeTabId ?? activeThreadId;
  const hasDesktopSubbar =
    !compact &&
    (activeFamily.kind === "attached"
      ? totalTabChildCount(activeFamily.rootTab) > 0
      : activeFamily.kind === "orphan-child" &&
        activeFamily.externalParent !== null);

  const pinnedTabs = useMemo(
    () => tabs.filter((tab) => tab.thread.isPinned),
    [tabs],
  );
  const scrollingTabs = useMemo(
    () => tabs.filter((tab) => !tab.thread.isPinned),
    [tabs],
  );
  const singleScrollingTab =
    !untitled && pinnedTabs.length === 0 && scrollingTabs.length === 1;

  const notifyProgrammaticScroll = useCallback((targetScrollLeft: number) => {
    shapeControllerRef.current?.notifyProgrammaticScroll(targetScrollLeft);
  }, []);
  const syncShapeAfterScroll = useCallback(() => {
    shapeControllerRef.current?.syncNow();
  }, []);

  const {
    prepareClickScroll,
    revealTab,
    syncScrollOnLayout,
    hiddenAttention,
  } = useTabStripScroll({
    rowRef: rowElRef,
    scopeKey,
    activeTabId: committedActiveId,
    enabled: !compact,
    tabs: scrollingTabs,
    now,
    onProgrammaticScroll: notifyProgrammaticScroll,
    onScrollRestored: syncShapeAfterScroll,
  });

  const handleOpenTab =
    onOpenTab === undefined
      ? undefined
      : (tab: WorkspaceTab) => {
          cancelPendingNav();
          if (!compact && tab.thread.id !== effectiveActiveId) {
            prepareClickScroll(tab.thread.id);
            const ready =
              shapeControllerRef.current?.slideToTab(tab.thread.id) ?? null;
            setOptimisticThreadId(tab.thread.id);
            if (ready !== null) {
              const token: {
                cancelled: boolean;
                timerId: ReturnType<typeof setTimeout> | null;
              } = { cancelled: false, timerId: null };
              pendingNavRef.current = token;
              const fire = () => {
                if (token.cancelled) return;
                token.cancelled = true;
                if (token.timerId !== null) clearTimeout(token.timerId);
                if (pendingNavRef.current === token) {
                  pendingNavRef.current = null;
                }
                onOpenTab(tab);
              };
              token.timerId = setTimeout(fire, 50);
              void ready.then(fire, () => {});
              return;
            }
          }
          onOpenTab(tab);
        };

  const activeThread = useMemo(() => {
    if (untitled || activeThreadId === null) return null;
    if (activeFamily.kind === "attached") return activeFamily.activeThread;
    if (activeFamily.kind === "orphan-child") {
      return activeFamily.fallbackTab.thread;
    }
    return tabs.find((entry) => entry.thread.id === activeThreadId)?.thread ?? null;
  }, [activeFamily, activeThreadId, tabs, untitled]);

  const activeThreadInline = useMemo(() => {
    if (activeThread === null) return undefined;
    const rootTab = tabs.find((entry) => entry.thread.id === activeThread.id);
    if (rootTab === undefined) return undefined;
    const items = buildWorkspaceTabLocalInlineActions({
      tab: rootTab,
      tabs,
      canParkTab,
      onCloseTabs,
    });
    return items.length > 0 ? items : undefined;
  }, [activeThread, canParkTab, onCloseTabs, tabs]);

  const resolvedTrailing =
    typeof trailing === "function" ? trailing(layout) : trailing;

  const overflowAttentionStatus =
    hiddenAttention === null
      ? null
      : familyStatusPresentation(hiddenAttention.rollup.kind);
  const overflowAttentionTooltip =
    hiddenAttention === null
      ? ""
      : `${rollupSummary(hiddenAttention.rollup)} off-screen — click to jump`;
  const overflowAttentionPill =
    hiddenAttention === null || overflowAttentionStatus === null ? null : (
      <HarborTooltip content={overflowAttentionTooltip} side="bottom">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-harbor-overflow-attention={hiddenAttention.rollup.kind}
          aria-label={overflowAttentionTooltip}
          className="shrink-0 rounded-full bg-current/[0.08] tabular-nums hover:bg-current/[0.14]"
          style={{ color: familyStatusColor(overflowAttentionStatus) }}
          onClick={() => {
            if (!compact) {
              prepareClickScroll(hiddenAttention.leadTabId);
              if (hiddenAttention.leadTabId !== effectiveActiveId) {
                shapeControllerRef.current?.slideToTab(
                  hiddenAttention.leadTabId,
                );
                setOptimisticThreadId(hiddenAttention.leadTabId);
              }
            } else {
              revealTab(hiddenAttention.leadTabId);
            }
            if (hiddenAttention.leadThreadId !== activeThreadId) {
              if (onOpenThread !== undefined) {
                onOpenThread(hiddenAttention.leadThreadId);
              } else {
                const targetTab = tabs.find(
                  (entry) => entry.thread.id === hiddenAttention.leadTabId,
                );
                if (targetTab !== undefined) onOpenTab?.(targetTab);
              }
            }
          }}
        >
          <FamilyStatusIcon
            status={overflowAttentionStatus}
            variant={
              familyStatusNeedsIcon(overflowAttentionStatus) ? "icon" : "dot"
            }
            className="size-3.5"
          />
          <span>{hiddenAttention.label}</span>
        </Button>
      </HarborTooltip>
    );

  const switcher =
    handleOpenTab === undefined ? null : (
      <WorkspaceTabSwitcher
        tabs={tabs}
        activeThreadId={untitled ? "__untitled__" : activeThreadId}
        activeRootId={activeRootId}
        activeFamily={activeFamily}
        backTarget={backTarget}
        allThreadsById={allThreadsById}
        untitled={untitled}
        compact={compact}
        touchSized={useTouchChrome}
        providerInfoById={providerInfoById}
        canParkTab={canParkTab}
        canParkThread={canParkThread}
        onNewChat={onNewChat}
        onOpenTab={handleOpenTab}
        onOpenThread={onOpenThread}
        onCloseTabs={onCloseTabs}
        onBatchSettleIdle={onBatchSettleIdle}
      />
    );

  const renderTab = (tab: WorkspaceTab) => (
    <WorkspaceTabItem
      key={tab.thread.id}
      tab={tab}
      tabs={tabs}
      active={tab.thread.id === effectiveActiveId}
      activeThreadId={activeThreadId}
      isCaptain={captainThreadIds?.has(tab.thread.id) === true}
      isCoarsePointer={isCoarsePointer}
      closable={closable}
      singleScrollingTab={singleScrollingTab}
      providerInfoById={providerInfoById}
      canParkTab={canParkTab}
      onOpenTab={handleOpenTab}
      onOpenThread={onOpenThread}
      onCloseTab={onCloseTab}
      onTogglePin={onTogglePin}
      onCloseTabs={onCloseTabs}
    />
  );

  return (
    <div data-harbor-workspace-header="" className="flex w-full min-w-0 max-w-full shrink-0 flex-col">
      <div
        ref={setRowRef}
        data-harbor-workspace-tabs=""
        data-compact={compact ? "true" : undefined}
        data-has-subbar={hasDesktopSubbar ? "true" : undefined}
        className={cn(
          "relative flex w-full min-w-0 shrink-0 items-center border-b border-border-hairline",
          isCompactViewport || (compact && useTouchChrome)
            ? "min-h-12 gap-2 px-2 py-1"
            : "h-9 gap-1 px-2 [@media(pointer:coarse)]:h-10 [@media(pointer:coarse)]:gap-2",
        )}
      >
        {compact ? (
          <WorkspaceCompactTabBar
            newChatLabel={newChatLabel}
            switcher={switcher}
            trailing={resolvedTrailing}
            activeFamily={activeFamily}
            backTarget={backTarget}
            activeThread={activeThread}
            activeThreadInline={activeThreadInline}
            untitled={untitled}
            touchSized={useTouchChrome}
            isCoarsePointer={isCoarsePointer}
            onNewChat={onNewChat}
            onOpenThread={onOpenThread}
          />
        ) : (
          <>
            <TabStripScrollAnchorSync onSync={syncScrollOnLayout} />
            <WorkspaceTabShape
              scopeKey={scopeKey}
              activeTabId={effectiveActiveId}
              controllerRef={shapeControllerRef}
            />
            <button
              type="button"
              aria-label={newChatLabel}
              title={newChatLabel}
              className="relative inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-subtle-foreground hover:bg-state-hover hover:text-foreground [@media(pointer:coarse)]:size-9"
              onClick={onNewChat}
            >
              <Icon
                name="Plus"
                className="size-3.5 [@media(pointer:coarse)]:size-5"
              />
            </button>
            <div
              role="tablist"
              aria-label="Conversations in this workspace"
              className="flex min-w-0 flex-1 items-center gap-1 [@media(pointer:coarse)]:gap-2"
            >
              {pinnedTabs.length === 0 ? null : (
                <>
                  <div className="flex shrink-0 items-center gap-1 pl-1.5 [@media(pointer:coarse)]:gap-2">
                    {pinnedTabs.map(renderTab)}
                  </div>
                  {scrollingTabs.length === 0 ? null : (
                    <span
                      aria-hidden="true"
                      className="mx-0.5 h-4 w-px shrink-0 bg-sidebar-border"
                    />
                  )}
                </>
              )}
              {untitled ? (
                <div
                  className={cn(TAB_CLASS, ACTIVE_TAB_CLASS, "shrink-0")}
                  data-tab-pill=""
                  data-tab-id="__untitled__"
                  data-active="true"
                >
                  <span
                    role="tab"
                    tabIndex={0}
                    aria-selected={true}
                    className="min-w-0 truncate outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  >
                    Untitled
                  </span>
                  {closable && onCloseUntitled !== undefined ? (
                    <button
                      type="button"
                      aria-label="Close Untitled"
                      className={isCoarsePointer ? COARSE_CLOSE_CLASS : CLOSE_CLASS}
                      onClick={onCloseUntitled}
                    >
                      <Icon name="X" className="size-3" />
                    </button>
                  ) : null}
                </div>
              ) : null}
              <ScrollStrip className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto px-2 [scroll-padding-inline:10px] [@media(pointer:coarse)]:gap-2">
                {scrollingTabs.map(renderTab)}
              </ScrollStrip>
            </div>
            {resolvedTrailing === undefined &&
            switcher === null &&
            overflowAttentionPill === null ? null : (
              <div
                className={cn(
                  "relative flex shrink-0 items-center",
                  isCoarsePointer
                    ? "gap-2"
                    : "gap-1 [@media(pointer:coarse)]:gap-2",
                )}
              >
                {overflowAttentionPill}
                {switcher}
                {resolvedTrailing}
              </div>
            )}
          </>
        )}
      </div>
      {compact ? null : (
        <WorkspaceFamilySubbar
          compact={false}
          touchSized={useTouchChrome}
          activeFamily={activeFamily}
          tabs={tabs}
          providerInfoById={providerInfoById}
          canParkTab={canParkTab}
          onCloseTabs={onCloseTabs}
          onOpenThread={(threadId) => onOpenThread?.(threadId)}
        />
      )}
    </div>
  );
}
