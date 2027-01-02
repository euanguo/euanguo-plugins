import { experimental_useProviders as useProviders } from "@get-bb/plugin-sdk/app";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  WorkspaceCompactTabBar,
  WorkspaceTabSwitcher,
} from "@/components/header/workspace-compact-tab-chip";
import { WorkspaceFamilySubbar } from "@/components/header/workspace-family-subbar";
import {
  ACTIVE_TAB_CLASS,
  CLOSE_CLASS,
  TAB_CLASS,
  WorkspaceTabItem,
} from "@/components/header/workspace-tab-item";
import type { ProviderGlyphInfo } from "@/components/inbox/provider-glyph";
import { WorkspaceTabShape } from "@/components/header/WorkspaceTabShape";
import {
  FamilyStatusIcon,
  familyStatusColor,
  familyStatusNeedsIcon,
} from "@/components/inbox/family-status";
import { HarborTooltip } from "@/components/ui/tooltip";
import type { TabShapeController } from "@/hooks/tab-strip-motion";
import { useTabStripScroll } from "@/hooks/use-tab-strip-scroll";
import { useNarrowPane } from "@/hooks/use-narrow-pane";
import { Button } from "@bb-ui/button";
import { useMediaQuery } from "@bb-ui/hooks/use-media-query";
import { Icon } from "@bb-ui/icon";
import { ScrollStrip } from "@/components/ui/scroll-strip";
import { familyStatusPresentation } from "@/lib/domain/family-status";
import { rollupSummary } from "@/lib/domain/rollup";
import type {
  ActiveFamilyContext,
  WorkspaceTab,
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
  scopeKey = null,
  now = 0,
  untitled,
  newChatLabel = "New conversation in this workspace",
  onNewChat,
  onOpenTab,
  onCloseTab,
  onCloseUntitled,
  onTogglePin,
  onSnooze,
  onCloseTabs,
  onBatchSettleIdle,
  onOpenThread,
  captainThreadIds,
  canParkTab,
  trailing,
}: {
  tabs: readonly WorkspaceTab[];
  activeThreadId: string | null;
  activeTabId?: string | null;
  activeFamily?: ActiveFamilyContext;
  scopeKey?: string | null;
  now?: number;
  untitled: boolean;
  newChatLabel?: string;
  onNewChat(): void;
  onOpenTab?(tab: WorkspaceTab): void;
  onCloseTab?(tab: WorkspaceTab): void;
  onCloseUntitled?(): void;
  onTogglePin?(tab: WorkspaceTab): void;
  onSnooze?(tab: WorkspaceTab): void;
  onCloseTabs?(tabs: readonly WorkspaceTab[]): void;
  onBatchSettleIdle?(threadIds: readonly string[]): void;
  onOpenThread?(threadId: string): void;
  captainThreadIds?: ReadonlySet<string>;
  canParkTab?(tab: WorkspaceTab): boolean;
  trailing?: ReactNode;
}) {
  const closable = tabs.length + (untitled ? 1 : 0) > 1;
  const compactViewport = useMediaQuery("(width <= 767px)");
  const { ref: stripRef, narrow: narrowPane } = useNarrowPane();
  const compact = compactViewport || narrowPane;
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
  const [optimisticThreadId, setOptimisticThreadId] = useState<string | null>(null);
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
      ? activeFamily.rootTab.childCount > 0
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
            const ready = shapeControllerRef.current?.slideToTab(tab.thread.id) ?? null;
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
                if (pendingNavRef.current === token) pendingNavRef.current = null;
                onOpenTab(tab);
              };
              token.timerId = setTimeout(fire, 50);
              void ready.then(fire, () => {});
              return;
            }
          }
          onOpenTab(tab);
        };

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
                shapeControllerRef.current?.slideToTab(hiddenAttention.leadTabId);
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
            variant={familyStatusNeedsIcon(overflowAttentionStatus) ? "icon" : "dot"}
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
        untitled={untitled}
        compact={compact}
        touchSized={compactViewport}
        providerInfoById={providerInfoById}
        closable={closable}
        canParkTab={canParkTab}
        onOpenTab={handleOpenTab}
        onOpenThread={onOpenThread}
        onCloseTab={onCloseTab}
        onSnooze={onSnooze}
        onTogglePin={onTogglePin}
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
      closable={closable}
      singleScrollingTab={singleScrollingTab}
      providerInfoById={providerInfoById}
      canParkTab={canParkTab}
      onOpenTab={handleOpenTab}
      onOpenThread={onOpenThread}
      onCloseTab={onCloseTab}
      onTogglePin={onTogglePin}
      onSnooze={onSnooze}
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
          compactViewport
            ? "min-h-12 gap-1 px-1.5 py-1"
            : "h-9 gap-1 px-2 [@media(pointer:coarse)]:h-10",
        )}
      >
        {compact ? (
        <WorkspaceCompactTabBar
          newChatLabel={newChatLabel}
          switcher={switcher}
          trailing={trailing}
          activeFamily={activeFamily}
          touchSized={compactViewport}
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
            className="relative inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-subtle-foreground hover:bg-state-hover hover:text-foreground"
            onClick={onNewChat}
          >
            <Icon name="Plus" className="size-3.5" />
          </button>
          <div
            role="tablist"
            aria-label="Conversations in this workspace"
            className="flex min-w-0 flex-1 items-center gap-1"
          >
            {pinnedTabs.length === 0 ? null : (
              <>
                <div className="flex shrink-0 items-center gap-1 pl-1.5">
                  {pinnedTabs.map(renderTab)}
                </div>
                {scrollingTabs.length === 0 ? null : (
                  <span aria-hidden="true" className="mx-0.5 h-4 w-px shrink-0 bg-sidebar-border" />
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
                    className={CLOSE_CLASS}
                    onClick={onCloseUntitled}
                  >
                    <Icon name="X" className="size-3" />
                  </button>
                ) : null}
              </div>
            ) : null}
            <ScrollStrip className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto px-2 [scroll-padding-inline:10px]">
              {scrollingTabs.map(renderTab)}
            </ScrollStrip>
          </div>
          {trailing === undefined && switcher === null && overflowAttentionPill === null ? null : (
            <div className="relative flex shrink-0 items-center gap-1">
              {overflowAttentionPill}
              {switcher}
              {trailing}
            </div>
          )}
        </>
      )}
      </div>
      {compact ? null : (
        <WorkspaceFamilySubbar
          compact={false}
          activeFamily={activeFamily}
          providerInfoById={providerInfoById}
          onOpenThread={(threadId) => onOpenThread?.(threadId)}
        />
      )}
    </div>
  );
}
