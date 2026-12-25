import { ThreadTitle } from "@get-bb/plugin-sdk/app";
import {
  Fragment,
  type MouseEvent,
  type PointerEvent,
  useEffect,
  useRef,
  useState,
} from "react";

import {
  ProviderGlyph,
  type ProviderGlyphInfo,
} from "@/components/inbox/provider-glyph";
import {
  FamilyStatusIcon,
  StatusDot,
  familyStatusColor,
} from "@/components/inbox/family-status";
import { familyStatusPresentation } from "@/lib/domain/family-status";
import { worstKind } from "@/lib/domain/rollup";
import {
  FamilyDrilldownBody,
  FamilyStatusMarker,
  familyDepthIndentClass,
} from "@/components/header/workspace-family-menu";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Menu, MenuLabel, MenuRow } from "@/components/ui/menu";
import {
  countWorkspaceThreads,
  filterWorkspaceTabFamilies,
  idleSettleableTabIds,
  shouldShowWorkspaceSearch,
  type ActiveFamilyContext,
  type WorkspaceTab,
  type WorkspaceTabFamilyMatch,
} from "@/lib/domain/workspace-tabs";
import { useMenuSearchFocus } from "@/components/header/use-menu-search-focus";
import { cn } from "@/lib/ui/utils";

export { idleSettleableTabIds };

const STOP = {
  onPointerDown: (event: PointerEvent) => event.stopPropagation(),
  onPointerUp: (event: PointerEvent) => event.stopPropagation(),
};

const EMPTY_PROVIDERS: ReadonlyMap<string, ProviderGlyphInfo> = new Map();

const ROW_ACTION_CLASS =
  "inline-flex size-5 cursor-pointer items-center justify-center rounded-sm text-subtle-foreground transition-colors hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

const TOUCH_ACTION_BTN_CLASS =
  "inline-flex min-h-9 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-foreground/[0.06] px-2.5 text-[13px] font-medium text-foreground/90 transition-colors hover:bg-foreground/[0.10] active:bg-foreground/[0.14] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

const ROW_CLASS =
  "cursor-pointer items-center gap-2 [@media(pointer:coarse)]:min-h-11 max-md:pointer-coarse:py-1.5";

export function MobileRowActionBar({
  title,
  isPinned,
  canPin,
  canSnooze,
  canSettle,
  onTogglePin,
  onSnooze,
  onSettle,
}: {
  readonly title: string;
  readonly isPinned: boolean;
  readonly canPin: boolean;
  readonly canSnooze: boolean;
  readonly canSettle: boolean;
  readonly onTogglePin?: () => void;
  readonly onSnooze?: () => void;
  readonly onSettle?: () => void;
}) {
  return (
    <div className="flex flex-col">
      <div aria-hidden className="mx-2.5 h-px bg-border/45" />
      <div
        data-harbor-row-actions=""
        className="flex items-center gap-1.5 px-2 py-2"
      >
        {canPin && onTogglePin !== undefined ? (
          <button
            type="button"
            aria-label={`${isPinned ? "Unpin" : "Pin"} ${title}`}
            className={TOUCH_ACTION_BTN_CLASS}
            {...STOP}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onTogglePin();
            }}
          >
            <Icon
              name={isPinned ? "PinOff" : "Pin"}
              className={cn(
                "size-3.5 shrink-0",
                isPinned ? "text-primary" : "text-muted-foreground",
              )}
              aria-hidden
            />
            <span>{isPinned ? "Unpin" : "Pin"}</span>
          </button>
        ) : null}
        {canSnooze && onSnooze !== undefined ? (
          <button
            type="button"
            aria-label={`Snooze ${title} until tomorrow`}
            className={TOUCH_ACTION_BTN_CLASS}
            {...STOP}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onSnooze();
            }}
          >
            <Icon
              name="Clock"
              className="size-3.5 shrink-0 text-muted-foreground"
              aria-hidden
            />
            <span>Snooze</span>
          </button>
        ) : null}
        {canSettle && onSettle !== undefined ? (
          <button
            type="button"
            aria-label={`Settle ${title}`}
            className={TOUCH_ACTION_BTN_CLASS}
            {...STOP}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onSettle();
            }}
          >
            <Icon
              name="Archive"
              className="size-3.5 shrink-0 text-muted-foreground"
              aria-hidden
            />
            <span>Settle</span>
          </button>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Every conversation in the workspace, backed by a single-sheet drill-down.
 *
 * Level 1 stays a clean list of root conversations with a lightweight `⑂ N ›`
 * affordance on families; clicking it switches the same sheet in place to
 * Level 2 (`FamilyDrilldownBody`) with a `‹ All conversations` back control,
 * avoiding both accordion crowding and stacked modal sheets.
 */
export function AllConversationsMenu({
  tabs,
  currentThreadId,
  onOpen,
  onSettle,
  onSnooze,
  onTogglePin,
  onBatchSettleIdle,
  canSettleTab,
  canSnoozeTab,
  compact = false,
  touchSized,
  currentTitle,
  activeFamily = { kind: "none" },
  activeRootId = null,
  providerInfoById = EMPTY_PROVIDERS,
  onOpenThread,
  splitPill = false,
  hasFamilyTrigger = false,
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
  drillRootId: controlledDrillRootId,
  onDrillRootIdChange: controlledOnDrillRootIdChange,
}: {
  tabs: readonly WorkspaceTab[];
  currentThreadId: string | null;
  onOpen(threadId: string): void;
  onSettle?(threadId: string): void;
  onSnooze?(threadId: string): void;
  onTogglePin?(tab: WorkspaceTab): void;
  onBatchSettleIdle?(threadIds: readonly string[]): void;
  canSettleTab?(tab: WorkspaceTab): boolean;
  canSnoozeTab?(tab: WorkspaceTab): boolean;
  compact?: boolean;
  touchSized?: boolean;
  currentTitle?: string;
  activeFamily?: ActiveFamilyContext;
  activeRootId?: string | null;
  providerInfoById?: ReadonlyMap<string, ProviderGlyphInfo>;
  onOpenThread?: (threadId: string) => void;
  splitPill?: boolean;
  hasFamilyTrigger?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  drillRootId?: string | null;
  onDrillRootIdChange?: (rootId: string | null) => void;
}) {
  const useTouchSizing = touchSized ?? compact;
  const current = tabs.find((tab) => tab.thread.id === currentThreadId);
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const open = controlledOpen ?? uncontrolledOpen;
  const [query, setQuery] = useState("");
  const [actionRowId, setActionRowId] = useState<string | null>(null);
  const expandedRowRef = useRef<HTMLDivElement | null>(null);
  const [uncontrolledDrillRootId, setUncontrolledDrillRootId] = useState<
    string | null
  >(null);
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
      setActionRowId(null);
      setDrillRootId(null);
    }
  };
  const totalThreads = countWorkspaceThreads(tabs);
  const hasSearch = shouldShowWorkspaceSearch(totalThreads);
  const drilledTab =
    drillRootId === null
      ? null
      : (tabs.find((tab) => tab.thread.id === drillRootId) ?? null);
  const isLevelOne = drilledTab === null;
  const focus = useMenuSearchFocus({
    open: open && isLevelOne,
    hasSearch,
    useTouchSizing,
    onClose: () => setOpen(false),
  });

  useEffect(() => {
    if (open) return;
    setQuery("");
    setActionRowId(null);
    if (controlledDrillRootId === undefined) setUncontrolledDrillRootId(null);
  }, [controlledDrillRootId, open]);

  useEffect(() => {
    if (actionRowId === null) return;
    expandedRowRef.current?.scrollIntoView({
      block: "nearest",
      behavior: "smooth",
    });
  }, [actionRowId]);

  const queryEmpty = query.trim().length === 0;
  const visible: readonly WorkspaceTabFamilyMatch[] = queryEmpty
    ? tabs.map((tab) => ({
        tab,
        matchedSelf: true,
        visibleChildren: tab.children,
        forceExpand: false,
      }))
    : filterWorkspaceTabFamilies(tabs, query);
  const idleIds = idleSettleableTabIds(tabs, activeRootId ?? currentThreadId);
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
  const compactIsChild =
    activeFamily.kind === "orphan-child" ||
    (activeFamily.kind === "attached" &&
      (activeFamily.isChild || activeFamily.externalParent != null));
  const compactParent =
    activeFamily.kind === "attached"
      ? activeFamily.isChild
        ? (activeFamily.parentThread ?? activeFamily.rootTab.thread)
        : (activeFamily.externalParent ?? null)
      : activeFamily.kind === "orphan-child"
        ? activeFamily.externalParent
        : null;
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

  const stopClick = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
  };

  const renderFamily = (match: WorkspaceTabFamilyMatch, index: number) => {
    const { tab, visibleChildren } = match;
    const isActiveFamily =
      activeFamily.kind === "attached" &&
      activeFamily.rootTab.thread.id === tab.thread.id;
    const isRootActive =
      tab.thread.id === (activeThread?.id ?? currentThreadId);
    const childrenStatus = tab.childrenStatus;
    const alertWash =
      childrenStatus !== null &&
      (childrenStatus.kind === "failed" || childrenStatus.kind === "needs-you");
    const alertTinted =
      alertWash ||
      (childrenStatus !== null &&
        (childrenStatus.kind === "working" || childrenStatus.kind === "unread"));
    const showSearchChildren = !queryEmpty && match.forceExpand && visibleChildren.length > 0;
    const canPin =
      onTogglePin !== undefined &&
      (tab.isOrphanFallback !== true || tab.thread.isPinned);
    const canSettle =
      onSettle !== undefined &&
      (canSettleTab === undefined || canSettleTab(tab));
    const canSnooze =
      onSnooze !== undefined &&
      (canSnoozeTab === undefined || canSnoozeTab(tab));
    const hasRowActions = canPin || canSettle || canSnooze;
    const hasDesktopActions = !useTouchSizing && hasRowActions;
    const hasMobileActions = useTouchSizing && hasRowActions;
    const actionsOpen = hasMobileActions && actionRowId === tab.thread.id;
    const prevTab = index > 0 ? visible[index - 1]?.tab : undefined;
    const showPinnedBoundary =
      queryEmpty && prevTab?.thread.isPinned === true && !tab.thread.isPinned;

    return (
      <Fragment key={tab.thread.id}>
        {showPinnedBoundary ? (
          <div aria-hidden className="mx-2 my-1 h-px bg-border/45" />
        ) : null}
        <div
          ref={actionsOpen ? expandedRowRef : undefined}
          data-harbor-row-expanded={actionsOpen ? "true" : undefined}
          className={cn(
            "group/row relative flex min-w-0 flex-col transition-colors",
            useTouchSizing ? "rounded-xl" : "rounded-md",
            actionsOpen
              ? cn(
                  "ring-1 ring-inset ring-border/50",
                  isRootActive ? "bg-accent/70" : "bg-muted/55",
                )
              : isRootActive
                ? "bg-accent/65"
                : isActiveFamily && "bg-accent/35",
          )}
        >
          <div className="relative flex min-w-0 items-center">
            <MenuRow
              onSelect={() => openThread(tab.thread.id)}
              className={cn(
                ROW_CLASS,
                "w-auto min-w-0 flex-1",
                useTouchSizing
                  ? cn(
                      "rounded-xl px-2.5 focus:bg-transparent",
                      actionsOpen
                        ? "active:bg-transparent"
                        : "active:bg-foreground/[0.04]",
                    )
                  : hasSearch && !focus.keyboardRowNav && "hover:bg-accent/50",
                (isRootActive || isActiveFamily) && "font-medium text-foreground",
              )}
            >
              <FamilyStatusMarker
                status={showSearchChildren ? tab.selfStatus : tab.status}
              />
              <ProviderGlyph
                providerId={tab.thread.providerId}
                provider={providerInfoById.get(tab.thread.providerId)}
                className="size-3.5 shrink-0"
                interactive={false}
              />
              <span className="flex min-w-0 flex-1 flex-col justify-center">
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="min-w-0 truncate" title={tab.thread.displayTitle}>
                    <ThreadTitle threadId={tab.thread.id} />
                  </span>
                  {tab.thread.isPinned ? (
                    <span
                      aria-hidden
                      className={cn(
                        "inline-flex shrink-0 items-center text-muted-foreground/55",
                        !useTouchSizing &&
                          "group-hover/row:hidden group-focus-within/row:hidden",
                      )}
                    >
                      <Icon name="Pin" className="size-3" />
                    </span>
                  ) : null}
                  {useTouchSizing && isRootActive ? (
                    <span
                      aria-hidden
                      className="inline-flex shrink-0 items-center text-primary"
                    >
                      <Icon name="Check" className="size-3.5" />
                    </span>
                  ) : null}
                </span>
                {activeChild !== null && isActiveFamily && !showSearchChildren ? (
                  <span
                    className={cn(
                      "truncate leading-[1.2] text-muted-foreground",
                      useTouchSizing ? "text-xs" : "text-2xs",
                    )}
                  >
                    ↳ {activeChild.thread.displayTitle}
                  </span>
                ) : null}
              </span>
              {!useTouchSizing && isRootActive ? (
                <Icon
                  name="Check"
                  className="size-3.5 shrink-0 text-primary"
                  aria-hidden
                />
              ) : null}
            </MenuRow>
            {tab.childCount > 0 ? (
              <button
                type="button"
                data-harbor-family-drill=""
                aria-label={`View ${tab.childCount} child threads of ${tab.thread.displayTitle}`}
                title={`View ${tab.childCount} child threads`}
                className={cn(
                  "inline-flex shrink-0 cursor-pointer items-center font-medium leading-none tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                  useTouchSizing
                    ? cn(
                        "h-7 gap-1 rounded-full px-2 text-xs active:bg-foreground/[0.12]",
                        hasMobileActions ? "mr-1" : "mr-1.5",
                        alertWash ? "bg-current/[0.12]" : "bg-foreground/[0.06]",
                      )
                    : "mr-1 h-6 gap-0.5 rounded-md px-1.5 text-2xs hover:bg-state-hover hover:text-foreground",
                  !alertTinted && "text-muted-foreground",
                )}
                style={
                  alertTinted && childrenStatus !== null
                    ? { color: familyStatusColor(childrenStatus) }
                    : undefined
                }
                {...STOP}
                onClick={(event) => {
                  stopClick(event);
                  setActionRowId(null);
                  setDrillRootId(tab.thread.id);
                  setQuery("");
                }}
              >
                <Icon name="Workflow" className="size-3 shrink-0" aria-hidden />
                <span>{tab.childCount}</span>
                <Icon
                  name="ChevronRight"
                  className="size-3 shrink-0 opacity-60"
                  aria-hidden
                />
              </button>
            ) : null}
            {hasMobileActions ? (
              <button
                type="button"
                data-harbor-row-actions-toggle=""
                aria-label={
                  actionsOpen
                    ? `Close actions for ${tab.thread.displayTitle}`
                    : `Actions for ${tab.thread.displayTitle}`
                }
                aria-expanded={actionsOpen}
                className={cn(
                  "mr-2 inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg transition-colors active:bg-foreground/[0.12] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                  actionsOpen
                    ? "bg-foreground/[0.10] text-foreground"
                    : "text-muted-foreground/45 hover:text-muted-foreground",
                )}
                {...STOP}
                onClick={(event) => {
                  stopClick(event);
                  setActionRowId((currentId) =>
                    currentId === tab.thread.id ? null : tab.thread.id,
                  );
                }}
              >
                <Icon
                  name={actionsOpen ? "X" : "MoreHorizontal"}
                  className={actionsOpen ? "size-3.5" : "size-4"}
                  aria-hidden
                />
              </button>
            ) : null}
            {hasDesktopActions ? (
              <span className="pointer-events-auto absolute top-1/2 right-1.5 z-10 hidden -translate-y-1/2 items-center gap-0.5 rounded-md bg-popover/95 px-1 py-0.5 shadow-xs ring-1 ring-border/60 group-hover/row:flex group-focus-within/row:flex">
                {!canPin || onTogglePin === undefined ? null : (
                  <button
                    type="button"
                    aria-label={`${tab.thread.isPinned ? "Unpin" : "Pin"} ${tab.thread.displayTitle}`}
                    title={tab.thread.isPinned ? "Unpin" : "Pin"}
                    className={ROW_ACTION_CLASS}
                    {...STOP}
                    onClick={(event) => {
                      stopClick(event);
                      onTogglePin(tab);
                    }}
                  >
                    <Icon
                      name={tab.thread.isPinned ? "PinOff" : "Pin"}
                      className="size-3.5"
                      aria-hidden
                    />
                  </button>
                )}
                {!canSettle || onSettle === undefined ? null : (
                  <button
                    type="button"
                    aria-label={`Settle ${tab.thread.displayTitle}`}
                    title="Settle"
                    className={ROW_ACTION_CLASS}
                    {...STOP}
                    onClick={(event) => {
                      stopClick(event);
                      onSettle(tab.thread.id);
                    }}
                  >
                    <Icon name="Archive" className="size-3.5" aria-hidden />
                  </button>
                )}
                {!canSnooze || onSnooze === undefined ? null : (
                  <button
                    type="button"
                    aria-label={`Snooze ${tab.thread.displayTitle} until tomorrow`}
                    title="Snooze until tomorrow"
                    className={ROW_ACTION_CLASS}
                    {...STOP}
                    onClick={(event) => {
                      stopClick(event);
                      onSnooze(tab.thread.id);
                    }}
                  >
                    <Icon name="Clock" className="size-3.5" aria-hidden />
                  </button>
                )}
              </span>
            ) : null}
          </div>
          {actionsOpen ? (
            <MobileRowActionBar
              title={tab.thread.displayTitle}
              isPinned={tab.thread.isPinned}
              canPin={canPin}
              canSnooze={canSnooze}
              canSettle={canSettle}
              onTogglePin={
                onTogglePin === undefined
                  ? undefined
                  : () => {
                      onTogglePin(tab);
                      setActionRowId(null);
                    }
              }
              onSnooze={
                onSnooze === undefined
                  ? undefined
                  : () => {
                      onSnooze(tab.thread.id);
                      setActionRowId(null);
                    }
              }
              onSettle={
                onSettle === undefined
                  ? undefined
                  : () => {
                      onSettle(tab.thread.id);
                      setActionRowId(null);
                    }
              }
            />
          ) : null}
        </div>
        {showSearchChildren ? (
          <div
            data-harbor-search-children=""
            className="my-0.5 ml-3 flex flex-col gap-0.5 rounded-md border-l-2 border-border/70 bg-muted/25 py-0.5 pl-1"
          >
            {visibleChildren.map((child) => {
              const childActive =
                child.thread.id === (activeThread?.id ?? currentThreadId);
              return (
                <MenuRow
                  key={child.thread.id}
                  onSelect={() => openThread(child.thread.id)}
                  className={cn(
                    ROW_CLASS,
                    familyDepthIndentClass(child.depth),
                    hasSearch && !focus.keyboardRowNav && "hover:bg-accent/50",
                    childActive && "bg-accent/60 font-medium text-foreground",
                  )}
                >
                  <FamilyStatusMarker status={child.status} />
                  <ProviderGlyph
                    providerId={child.thread.providerId}
                    provider={providerInfoById.get(child.thread.providerId)}
                    className="size-3.5 shrink-0"
                    interactive={false}
                  />
                  <span
                    className="min-w-0 flex-1 truncate"
                    title={child.thread.displayTitle}
                  >
                    <ThreadTitle threadId={child.thread.id} />
                  </span>
                  {childActive ? (
                    <Icon
                      name="Check"
                      className="size-3.5 shrink-0 text-primary"
                      aria-hidden
                    />
                  ) : null}
                </MenuRow>
              );
            })}
          </div>
        ) : null}
      </Fragment>
    );
  };

  return (
    <Menu
      label={
        drilledTab === null
          ? `All conversations (${tabs.length})`
          : `Thread family: ${drilledTab.thread.displayTitle}`
      }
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
                    !splitPill && "rounded-md border border-border/70 bg-sidebar-accent/40",
                  ),
            )}
          >
            {activeStatus === null ? null : (
              <StatusDot status={activeStatus} className="size-2 shrink-0" />
            )}
            {compactIsChild ? (
              useTouchSizing ? (
                <span className="flex min-w-0 flex-1 flex-col justify-center leading-tight">
                  <span className="truncate text-[13px] font-medium leading-[1.2] text-foreground">
                    {compactTitle}
                  </span>
                  <span className="truncate text-[11px] leading-[1.15] text-muted-foreground">
                    {compactParent === null
                      ? "Parent unavailable"
                      : `↑ ${compactParent.displayTitle}`}
                  </span>
                </span>
              ) : (
                <span className="min-w-0 flex-1 truncate">↳ {compactTitle}</span>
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
            className="inline-flex h-7 cursor-pointer shrink-0 items-center gap-1.5 self-center rounded-md px-2 text-xs text-muted-foreground hover:bg-state-hover hover:text-foreground"
          >
            {workspaceStatus === null ? null : (
              <span aria-hidden="true" className="inline-flex shrink-0 items-center">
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
      {drilledTab !== null ? (
        <FamilyDrilldownBody
          tab={drilledTab}
          activeThreadId={activeThread?.id ?? currentThreadId}
          providerInfoById={providerInfoById}
          onOpenThread={openThread}
          open={open}
          onClose={() => setOpen(false)}
          onBack={() => {
            setDrillRootId(null);
            setQuery("");
          }}
          touchSized={useTouchSizing}
        />
      ) : (
        <>
          {useTouchSizing ? (
            <div className="flex items-center justify-between gap-2 px-2.5 pb-1.5 pt-0.5">
              <span className="text-sm font-semibold text-foreground">
                {queryEmpty ? "Conversations" : "Matches"}
              </span>
              <span className="text-xs tabular-nums text-muted-foreground">
                {queryEmpty
                  ? `${tabs.length}`
                  : `${visible.length} of ${tabs.length}`}
              </span>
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
                    className="h-10 w-full rounded-xl border border-border/70 bg-transparent pl-9 pr-9 text-[15px] text-foreground shadow-none placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring"
                    onFocus={focus.onSearchFocus}
                    onChange={(event) => {
                      setQuery(event.currentTarget.value);
                      setActionRowId(null);
                      focus.onSearchChange();
                    }}
                    onKeyDown={focus.onSearchKeyDown}
                  />
                  {query.length > 0 ? (
                    <button
                      type="button"
                      aria-label="Clear search"
                      className="absolute top-1/2 right-1.5 z-10 inline-flex size-7 -translate-y-1/2 cursor-pointer items-center justify-center rounded-md text-muted-foreground active:bg-foreground/[0.08]"
                      {...STOP}
                      onClick={(event) => {
                        stopClick(event);
                        setQuery("");
                        setActionRowId(null);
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
                    setActionRowId(null);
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
                    ? "min-h-10 rounded-xl px-2.5 text-[13px] font-medium"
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
  );
}
