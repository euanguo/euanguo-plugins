import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { Fragment, type MouseEvent, type PointerEvent, useEffect, useState } from "react";

import {
  ThreadActionDrilldownBody,
  type ThreadActionTarget,
  buildWorkspaceTabLocalInlineActions,
} from "@/components/header/all-conversations-actions";
import {
  AllConversationsRootRow,
  AllConversationsSearchChildren,
} from "@/components/header/all-conversations-row";
import { useMenuSearchFocus } from "@/components/header/use-menu-search-focus";
import { FamilyDrilldownBody } from "@/components/header/workspace-family-menu";
import { FamilyStatusIcon, StatusDot } from "@/components/inbox/family-status";
import type { ProviderGlyphInfo } from "@/components/inbox/provider-glyph";
import { RenameDialog } from "@/components/inbox/rename-dialog";
import { Menu, MenuLabel } from "@/components/ui/menu";
import { useThreadActions } from "@/hooks/use-thread-actions";
import { familyStatusPresentation } from "@/lib/domain/family-status";
import { worstKind } from "@/lib/domain/rollup";
import {
  type ActiveFamilyContext,
  type HeaderBackTarget,
  type WorkspaceTab,
  type WorkspaceTabFamilyMatch,
  countWorkspaceThreads,
  filterWorkspaceTabFamilies,
  idleSettleableTabIds,
  resolveHeaderBackTarget,
  shouldShowWorkspaceSearch,
} from "@/lib/domain/workspace-tabs";
import { cn } from "@/lib/ui/utils";

export { idleSettleableTabIds };

const STOP = {
  onPointerDown: (event: PointerEvent) => event.stopPropagation(),
  onPointerUp: (event: PointerEvent) => event.stopPropagation(),
};

const EMPTY_PROVIDERS: ReadonlyMap<string, ProviderGlyphInfo> = new Map();

function stopClick(event: MouseEvent) {
  event.preventDefault();
  event.stopPropagation();
}

function formatCompactSubtitle(
  backTarget: HeaderBackTarget | null,
  orphanMissingParent: boolean,
): string | null {
  if (backTarget !== null) {
    if (backTarget.kind === "captain") return `◎ ${backTarget.title}`;
    return backTarget.reasonLabel
      ? `↑ ${backTarget.title} · ${backTarget.reasonLabel}`
      : `↑ ${backTarget.title}`;
  }
  return orphanMissingParent ? "Parent unavailable" : null;
}

/**
 * Every conversation in the workspace, backed by a 3-level single-sheet stack:
 * - Level 1: Root conversations (plus search-expanded local & external children)
 *   and optional touch `+ New chat` header button.
 * - Level 2: `FamilyDrilldownBody` (`Main`, `Children (M)`, `In other workspaces (K)`).
 * - Level 3: `ThreadActionDrilldownBody` (`experimental_useThreadActions` +
 *   tab-local `Close others / left / right` + `choices` sub-step), with
 *   `<RenameDialog>` hoisted above `<Menu>` so overlay dismissal never unmounts it.
 */
export function AllConversationsMenu({
  tabs,
  currentThreadId,
  onOpen,
  onNewChat,
  onCloseTabs,
  onBatchSettleIdle,
  canParkTab,
  canParkThread,
  compact = false,
  touchSized,
  currentTitle,
  activeFamily = { kind: "none" },
  activeRootId = null,
  backTarget,
  allThreadsById,
  providerInfoById = EMPTY_PROVIDERS,
  onOpenThread,
  splitPill = false,
  hasFamilyTrigger = false,
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
  drillRootId: controlledDrillRootId,
  onDrillRootIdChange: controlledOnDrillRootIdChange,
  initialActionTarget,
}: {
  tabs: readonly WorkspaceTab[];
  currentThreadId: string | null;
  onOpen(threadId: string): void;
  onNewChat?: () => void;
  onCloseTabs?: (tabs: readonly WorkspaceTab[]) => void;
  onBatchSettleIdle?(threadIds: readonly string[]): void;
  canParkTab?: (tab: WorkspaceTab) => boolean;
  canParkThread?: (thread: PluginSidebarThread) => boolean;
  compact?: boolean;
  touchSized?: boolean;
  currentTitle?: string;
  activeFamily?: ActiveFamilyContext;
  activeRootId?: string | null;
  backTarget?: HeaderBackTarget | null;
  allThreadsById?: ReadonlyMap<
    string,
    Pick<PluginSidebarThread, "parentThreadId">
  >;
  providerInfoById?: ReadonlyMap<string, ProviderGlyphInfo>;
  onOpenThread?: (threadId: string) => void;
  splitPill?: boolean;
  hasFamilyTrigger?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  drillRootId?: string | null;
  onDrillRootIdChange?: (rootId: string | null) => void;
  /** Optional initial Level-3 action target for controlled/test rendering. */
  initialActionTarget?: ThreadActionTarget | null;
}) {
  const useTouchSizing = touchSized ?? compact;
  const current = tabs.find((tab) => tab.thread.id === currentThreadId);
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const open = controlledOpen ?? uncontrolledOpen;
  const [query, setQuery] = useState("");
  const [uncontrolledDrillRootId, setUncontrolledDrillRootId] = useState<
    string | null
  >(null);
  const [actionTarget, setActionTarget] = useState<ThreadActionTarget | null>(
    initialActionTarget ?? null,
  );
  const [renameTarget, setRenameTarget] = useState<{
    readonly threadId: string;
    readonly currentName: string;
  } | null>(null);
  const threadActions = useThreadActions();

  const drillRootId =
    controlledDrillRootId !== undefined
      ? controlledDrillRootId
      : uncontrolledDrillRootId;
  const setDrillRootId = (next: string | null) => {
    if (controlledDrillRootId === undefined) setUncontrolledDrillRootId(next);
    controlledOnDrillRootIdChange?.(next);
  };
  const setOpen = (next: boolean) => {
    if (controlledOpen === undefined) setUncontrolledOpen(next);
    controlledOnOpenChange?.(next);
    if (!next) {
      setQuery("");
      setActionTarget(null);
      setDrillRootId(null);
    }
  };
  const totalThreads = countWorkspaceThreads(tabs);
  const hasSearch = shouldShowWorkspaceSearch(totalThreads);
  const drilledTab =
    drillRootId === null
      ? null
      : (tabs.find((tab) => tab.thread.id === drillRootId) ?? null);
  const isLevelOne = actionTarget === null && drilledTab === null;
  const focus = useMenuSearchFocus({
    open: open && isLevelOne,
    hasSearch,
    useTouchSizing,
    onClose: () => setOpen(false),
  });

  useEffect(() => {
    if (open) return;
    setQuery("");
    setActionTarget(null);
    if (controlledDrillRootId === undefined) setUncontrolledDrillRootId(null);
  }, [controlledDrillRootId, open]);

  const queryEmpty = query.trim().length === 0;
  const visible: readonly WorkspaceTabFamilyMatch[] = queryEmpty
    ? tabs.map((tab) => ({
        tab,
        matchedSelf: true,
        visibleChildren: tab.children,
        visibleExternalChildren: tab.externalChildren ?? [],
        forceExpand: false,
      }))
    : filterWorkspaceTabFamilies(tabs, query, allThreadsById);
  const idleIds =
    onBatchSettleIdle === undefined
      ? []
      : idleSettleableTabIds(tabs, activeRootId ?? currentThreadId, canParkThread);
  const openThread = (threadId: string) => {
    if (onOpenThread === undefined) onOpen(threadId);
    else onOpenThread(threadId);
  };
  const activeThread =
    activeFamily.kind === "attached"
      ? activeFamily.activeThread
      : activeFamily.kind === "orphan-child"
        ? activeFamily.fallbackTab.thread
        : (current?.thread ?? null);
  const activeStatus =
    activeFamily.kind === "attached"
      ? activeFamily.isChild
        ? (activeFamily.rootTab.children.find(
            (child) => child.thread.id === activeThread?.id,
          )?.status ?? activeFamily.rootTab.selfStatus)
        : activeFamily.rootTab.selfStatus
      : activeFamily.kind === "orphan-child"
        ? activeFamily.fallbackTab.selfStatus
        : (current?.status ?? null);

  const resolvedBackTarget =
    backTarget !== undefined
      ? backTarget
      : resolveHeaderBackTarget({
          activeFamily,
          activeThreadId: currentThreadId,
        });
  const orphanMissingParent =
    resolvedBackTarget === null &&
    ((activeFamily.kind === "orphan-child" &&
      activeFamily.externalParent === null) ||
      (activeFamily.kind === "attached" &&
        !activeFamily.isChild &&
        activeFamily.orphanReason === "missing" &&
        activeFamily.externalParent == null));
  const compactSubtitle = formatCompactSubtitle(
    resolvedBackTarget,
    orphanMissingParent,
  );

  const compactTitle =
    currentTitle ??
    activeThread?.displayTitle ??
    `Conversations (${tabs.length})`;
  const activeChild =
    activeFamily.kind === "attached" && activeFamily.isChild
      ? (activeFamily.rootTab.children.find(
          (child) => child.thread.id === activeFamily.activeThread.id,
        ) ?? null)
      : null;
  const worstTabKind =
    tabs.length === 0 ? null : worstKind(tabs.map((tab) => tab.status.kind));
  const workspaceStatus =
    worstTabKind === null ||
    worstTabKind === "inactive" ||
    worstTabKind === "stale"
      ? null
      : familyStatusPresentation(worstTabKind);

  const level3Inline =
    actionTarget?.rootTab != null
      ? buildWorkspaceTabLocalInlineActions({
          tab: actionTarget.rootTab,
          tabs,
          canParkTab,
          onCloseTabs,
        })
      : undefined;

  const menuLabel =
    actionTarget !== null
      ? `Actions for ${actionTarget.title}`
      : drilledTab !== null
        ? `Thread family: ${drilledTab.thread.displayTitle}`
        : `All conversations (${tabs.length})`;

  const renderFamily = (match: WorkspaceTabFamilyMatch, index: number) => {
    const { tab, visibleChildren } = match;
    const visibleExternalChildren = match.visibleExternalChildren ?? [];
    const isActiveFamily =
      activeFamily.kind === "attached" &&
      activeFamily.rootTab.thread.id === tab.thread.id;
    const isRootActive =
      tab.thread.id === (activeThread?.id ?? currentThreadId);
    const showSearchChildren =
      !queryEmpty &&
      match.forceExpand &&
      (visibleChildren.length > 0 || visibleExternalChildren.length > 0);
    const prevTab = index > 0 ? visible[index - 1]?.tab : undefined;
    const showPinnedBoundary =
      queryEmpty && prevTab?.thread.isPinned === true && !tab.thread.isPinned;

    return (
      <Fragment key={tab.thread.id}>
        {showPinnedBoundary ? (
          <div aria-hidden className="mx-2 my-1 h-px bg-border/45" />
        ) : null}
        <AllConversationsRootRow
          tab={tab}
          isRootActive={isRootActive}
          isActiveFamily={isActiveFamily}
          activeChildTitle={activeChild?.thread.displayTitle ?? null}
          showSearchChildren={showSearchChildren}
          useTouchSizing={useTouchSizing}
          hasSearch={hasSearch}
          keyboardRowNav={focus.keyboardRowNav}
          providerInfoById={providerInfoById}
          onOpenThread={openThread}
          onDrillFamily={(rootId) => {
            setActionTarget(null);
            setDrillRootId(rootId);
          }}
          onOpenActions={(target) =>
            setActionTarget({ ...target, returnTo: "level-1" })
          }
        />
        {showSearchChildren ? (
          <AllConversationsSearchChildren
            visibleChildren={visibleChildren}
            visibleExternalChildren={visibleExternalChildren}
            activeThreadId={activeThread?.id ?? currentThreadId}
            useTouchSizing={useTouchSizing}
            hasSearch={hasSearch}
            keyboardRowNav={focus.keyboardRowNav}
            providerInfoById={providerInfoById}
            onOpenThread={openThread}
            onOpenActions={(target) =>
              setActionTarget({ ...target, returnTo: "level-1" })
            }
          />
        ) : null}
      </Fragment>
    );
  };

  return (
    <>
      <Menu
        label={menuLabel}
        className={
          useTouchSizing
            ? "w-[calc(100vw-2rem)] max-w-[24rem]"
            : "w-80 max-w-[24rem]"
        }
        align={compact ? "start" : "end"}
        sideOffset={useTouchSizing ? 6 : 4}
        open={open}
        onOpenChange={setOpen}
        trigger={
          compact ? (
            <button
              type="button"
              aria-label={`Switch conversation (${tabs.length} in this workspace)`}
              className={cn(
                "inline-flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                useTouchSizing
                  ? cn(
                      "min-h-10 pl-3.5 text-sm active:bg-state-hover",
                      hasFamilyTrigger ? "pr-2" : "pr-3",
                      !splitPill && "rounded-full border border-border/80",
                    )
                  : cn(
                      "h-7 px-2 text-xs hover:bg-state-hover",
                      !splitPill &&
                        "rounded-md border border-border/70 bg-sidebar-accent/40",
                    ),
              )}
            >
              {activeStatus === null ? null : (
                <StatusDot status={activeStatus} className="size-2 shrink-0" />
              )}
              {compactSubtitle !== null ? (
                useTouchSizing ? (
                  <span className="flex min-w-0 flex-1 flex-col justify-center leading-tight">
                    <span className="truncate text-[13px] font-medium leading-[1.2] text-foreground">
                      {compactTitle}
                    </span>
                    <span className="truncate text-[11px] leading-[1.15] text-muted-foreground">
                      {compactSubtitle}
                    </span>
                  </span>
                ) : (
                  <span className="min-w-0 flex-1 truncate">
                    {resolvedBackTarget !== null
                      ? resolvedBackTarget.kind === "captain"
                        ? "◎ "
                        : "↳ "
                      : ""}
                    {compactTitle}
                  </span>
                )
              ) : (
                <span className="min-w-0 flex-1 truncate">{compactTitle}</span>
              )}
              {!useTouchSizing && tabs.length > 1 ? (
                <span className="shrink-0 text-2xs tabular-nums text-muted-foreground">
                  {tabs.length}
                </span>
              ) : null}
              <Icon
                name="ChevronDown"
                className={cn(
                  "shrink-0 text-muted-foreground",
                  useTouchSizing ? "size-4" : "size-3.5",
                )}
                aria-hidden
              />
            </button>
          ) : (
            <button
              type="button"
              className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 self-center rounded-md px-2 text-xs text-muted-foreground hover:bg-state-hover hover:text-foreground [@media(pointer:coarse)]:h-9"
            >
              {workspaceStatus === null ? null : (
                <span
                  aria-hidden="true"
                  className="inline-flex shrink-0 items-center"
                >
                  <FamilyStatusIcon
                    status={workspaceStatus}
                    variant="dot"
                    className="size-3"
                  />
                </span>
              )}
              <span>All ({tabs.length})</span>
              <Icon name="ChevronDown" className="size-3" aria-hidden />
            </button>
          )
        }
      >
        {actionTarget !== null ? (
          <ThreadActionDrilldownBody
            target={actionTarget}
            inline={level3Inline}
            backLabel={
              actionTarget.returnTo === "level-2"
                ? "Thread family"
                : "All conversations"
            }
            touchSized={useTouchSizing}
            onBack={() => setActionTarget(null)}
            onClose={() => setOpen(false)}
            onRequestRename={(threadId, currentName) =>
              setRenameTarget({ threadId, currentName })
            }
          />
        ) : drilledTab !== null ? (
          <FamilyDrilldownBody
            tab={drilledTab}
            activeThreadId={activeThread?.id ?? currentThreadId}
            providerInfoById={providerInfoById}
            onOpenThread={openThread}
            open={open}
            onClose={() => setOpen(false)}
            onBack={() => setDrillRootId(null)}
            onOpenActions={(target) =>
              setActionTarget({ ...target, returnTo: "level-2" })
            }
            touchSized={useTouchSizing}
          />
        ) : (
          <>
            {useTouchSizing ? (
              <div className="flex items-center justify-between gap-2 px-2.5 pt-0.5 pb-1.5">
                <div className="flex min-w-0 items-baseline gap-2">
                  <span className="text-sm font-semibold text-foreground">
                    {queryEmpty ? "Conversations" : "Matches"}
                  </span>
                  <span className="text-xs tabular-nums text-muted-foreground">
                    {queryEmpty
                      ? `${tabs.length}`
                      : `${visible.length} of ${tabs.length}`}
                  </span>
                </div>
                {onNewChat === undefined ? null : (
                  <button
                    type="button"
                    data-harbor-sheet-new-chat=""
                    className="inline-flex min-h-9 shrink-0 cursor-pointer items-center gap-1 rounded-full border border-border/70 bg-foreground/[0.04] px-3 text-xs font-medium text-foreground transition-colors active:bg-foreground/[0.12] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                    {...STOP}
                    onClick={(event) => {
                      stopClick(event);
                      setOpen(false);
                      onNewChat();
                    }}
                  >
                    <Icon name="Plus" className="size-3.5 shrink-0" aria-hidden />
                    <span>New chat</span>
                  </button>
                )}
              </div>
            ) : null}
            {hasSearch ? (
              <div className={useTouchSizing ? "px-1 pb-2" : "px-2 pb-1"}>
                {useTouchSizing ? (
                  <div className="relative">
                    <Icon
                      name="Search"
                      className="pointer-events-none absolute top-1/2 left-3 z-10 size-4 -translate-y-1/2 text-muted-foreground"
                      aria-hidden
                    />
                    <Input
                      ref={focus.searchInputRef}
                      value={query}
                      aria-label="Search conversations"
                      placeholder={
                        totalThreads > tabs.length
                          ? "Search conversations & children"
                          : `Search ${totalThreads} conversations`
                      }
                      className="h-10 w-full rounded-xl border border-border/70 bg-transparent pr-11 pl-9 text-[15px] text-foreground shadow-none placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring"
                      onFocus={focus.onSearchFocus}
                      onChange={(event) => {
                        setQuery(event.currentTarget.value);
                        focus.onSearchChange();
                      }}
                      onKeyDown={focus.onSearchKeyDown}
                    />
                    {query.length > 0 ? (
                      <button
                        type="button"
                        aria-label="Clear search"
                        className="absolute top-1/2 right-1 z-10 inline-flex size-9 -translate-y-1/2 cursor-pointer items-center justify-center rounded-lg text-muted-foreground active:bg-foreground/[0.08]"
                        {...STOP}
                        onClick={(event) => {
                          stopClick(event);
                          setQuery("");
                        }}
                      >
                        <Icon name="X" className="size-3.5" aria-hidden />
                      </button>
                    ) : null}
                  </div>
                ) : (
                  <Input
                    ref={focus.searchInputRef}
                    value={query}
                    aria-label="Search conversations"
                    placeholder={
                      totalThreads > tabs.length
                        ? "Search conversations & children"
                        : `Search ${totalThreads} conversations`
                    }
                    className="h-6 w-full rounded-sm border border-border bg-transparent px-1.5 text-xs text-foreground shadow-none placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring"
                    onFocus={focus.onSearchFocus}
                    onChange={(event) => {
                      setQuery(event.currentTarget.value);
                      focus.onSearchChange();
                    }}
                    onKeyDown={focus.onSearchKeyDown}
                  />
                )}
              </div>
            ) : null}
            <div
              ref={focus.listRef}
              className={cn(
                "flex flex-col gap-0.5 overflow-x-hidden overflow-y-auto",
                useTouchSizing ? "max-h-[60dvh]" : "max-h-72",
              )}
              onFocusCapture={focus.onListFocusCapture}
              onPointerMoveCapture={focus.onListPointerMoveCapture}
            >
              {useTouchSizing ? null : (
                <MenuLabel>
                  {queryEmpty
                    ? "Conversations"
                    : `Matches (${visible.length} of ${tabs.length})`}
                </MenuLabel>
              )}
              {visible.length === 0 ? (
                <p className="px-2 py-2 text-2xs text-muted-foreground">
                  No conversation matches.
                </p>
              ) : null}
              {visible.map(renderFamily)}
            </div>
            {onBatchSettleIdle !== undefined && idleIds.length >= 2 ? (
              <div className="mt-1.5 border-t border-border/50 pt-1.5">
                <button
                  type="button"
                  onClick={() => {
                    onBatchSettleIdle(idleIds);
                    setOpen(false);
                  }}
                  className={cn(
                    "flex w-full cursor-pointer items-center gap-2 text-left text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground active:bg-foreground/[0.08]",
                    useTouchSizing
                      ? "min-h-11 rounded-xl px-2.5 text-[13px] font-medium"
                      : "rounded-sm px-2 py-1 text-2xs",
                  )}
                >
                  <Icon
                    name="Archive"
                    className={cn(
                      "shrink-0",
                      useTouchSizing ? "size-4" : "size-3",
                    )}
                    aria-hidden
                  />
                  Clean up {idleIds.length} idle
                </button>
              </div>
            ) : null}
          </>
        )}
      </Menu>
      {renameTarget === null ? null : (
        <RenameDialog
          open
          title="Rename thread"
          fieldLabel="Thread title"
          currentName={renameTarget.currentName}
          maxLength={200}
          errorFallback="Could not rename the thread."
          onClose={() => setRenameTarget(null)}
          onSubmit={(next) => threadActions.rename(renameTarget.threadId, next)}
        />
      )}
    </>
  );
}
