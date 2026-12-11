import { experimental_useProviders as useProviders } from "@get-bb/plugin-sdk/app";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import type { TabShapeController } from "@/hooks/tab-strip-motion";
import { useNarrowPane } from "@/hooks/use-narrow-pane";
import { useMediaQuery } from "@bb-ui/hooks/use-media-query";
import { Icon } from "@bb-ui/icon";
import { ScrollStrip } from "@/components/ui/scroll-strip";
import type {
  ActiveFamilyContext,
  WorkspaceTab,
} from "@/lib/domain/workspace-tabs";
import { cn } from "@/lib/ui/utils";

/**
 * The conversations of one workspace, above the timeline.
 */
export function WorkspaceTabStrip({
  tabs,
  activeThreadId,
  activeTabId = null,
  activeFamily = { kind: "none" },
  scopeKey = null,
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
  canParkTab,
  trailing,
}: {
  tabs: readonly WorkspaceTab[];
  activeThreadId: string | null;
  activeTabId?: string | null;
  activeFamily?: ActiveFamilyContext;
  scopeKey?: string | null;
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
  canParkTab?(tab: WorkspaceTab): boolean;
  trailing?: ReactNode;
}) {
  const closable = tabs.length + (untitled ? 1 : 0) > 1;
  const compactViewport = useMediaQuery("(width <= 767px)");
  const { ref: stripRef, narrow: narrowPane } = useNarrowPane();
  const compact = compactViewport || narrowPane;
  const activeRef = useRef<HTMLDivElement | null>(null);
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

  const effectiveActiveId = untitled
    ? "__untitled__"
    : (optimisticThreadId ?? activeTabId ?? activeThreadId);

  const activeRootId = activeTabId ?? activeThreadId;
  const hasDesktopSubbar =
    !compact &&
    (activeFamily.kind === "attached"
      ? activeFamily.rootTab.childCount > 0
      : activeFamily.kind === "orphan-child" &&
        activeFamily.externalParent !== null);

  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeThreadId, compact, tabs.length]);

  const pinnedTabs = tabs.filter((tab) => tab.thread.isPinned);
  const scrollingTabs = tabs.filter((tab) => !tab.thread.isPinned);
  const singleScrollingTab =
    !untitled && pinnedTabs.length === 0 && scrollingTabs.length === 1;

  const handleOpenTab =
    onOpenTab === undefined
      ? undefined
      : (tab: WorkspaceTab) => {
          cancelPendingNav();
          if (!compact && tab.thread.id !== effectiveActiveId) {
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
      activeRef={activeRef}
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
        ref={stripRef}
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
          {trailing === undefined && switcher === null ? null : (
            <div className="relative flex shrink-0 items-center gap-1">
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
