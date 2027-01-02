import { Button } from "@bb-ui/button";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { ThreadTitle } from "@get-bb/plugin-sdk/app";
import {
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  useEffect,
  useMemo,
  useState,
} from "react";

import {
  ThreadActionDrilldownBody,
  type ThreadActionTarget,
  buildWorkspaceTabLocalInlineActions,
} from "@/components/header/all-conversations-actions";
import {
  FamilyStatusIcon,
  StatusDot,
  familyStatusColor,
  familyStatusNeedsIcon,
} from "@/components/inbox/family-status";
import {
  ProviderGlyph,
  type ProviderGlyphInfo,
} from "@/components/inbox/provider-glyph";
import { RenameDialog } from "@/components/inbox/rename-dialog";
import { Menu, MenuLabel, MenuRow } from "@/components/ui/menu";
import { useThreadActions } from "@/hooks/use-thread-actions";
import {
  type FamilyStatusKind,
  type FamilyStatusPresentation,
  familyStatusPresentation,
} from "@/lib/domain/family-status";
import {
  WORKSPACE_TAB_SEARCH_THRESHOLD,
  type WorkspaceTab,
  type WorkspaceTabChild,
  type WorkspaceTabExternalChild,
  filterExternalFamilyChildren,
  filterFamilyChildren,
  orphanReasonLabel,
  summarizeFamilyChildren,
  totalTabChildCount,
} from "@/lib/domain/workspace-tabs";
import { cn } from "@/lib/ui/utils";
import { useMenuSearchFocus } from "./use-menu-search-focus";

const STOP_POINTER = {
  onPointerDown: (event: PointerEvent) => event.stopPropagation(),
  onPointerUp: (event: PointerEvent) => event.stopPropagation(),
};

function stopClick(event: MouseEvent) {
  event.preventDefault();
  event.stopPropagation();
}

/**
 * Pure Tailwind depth classes so nested indentation works identically on
 * desktop Radix items and mobile `ResponsiveDrawerShell` buttons (which strip
 * inline `style` props).
 */
const DEPTH_INDENT_CLASS: Readonly<Record<number, string>> = {
  1: "pl-2",
  2: "pl-5",
  3: "pl-8",
  4: "pl-11",
};

export function familyDepthIndentClass(depth: number): string {
  const clamped = Math.max(1, Math.min(4, depth));
  return DEPTH_INDENT_CLASS[clamped] ?? "pl-2";
}

/**
 * The smallest status form a family row needs, shared by every family surface.
 *
 * The wrapper is a fixed 16px slot: a dot, a spinner and a failure glyph all
 * occupy exactly the same column so rows never jitter as a status changes.
 */
export function FamilyStatusMarker({
  status,
  className,
}: {
  readonly status: FamilyStatusPresentation;
  readonly className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex size-4 shrink-0 items-center justify-center",
        className,
      )}
    >
      {familyStatusNeedsIcon(status) ? (
        <FamilyStatusIcon status={status} variant="icon" className="size-3.5" />
      ) : (
        <StatusDot status={status} className="size-1.5" />
      )}
    </span>
  );
}

const SUMMARY_ORDER: readonly {
  readonly kind: Extract<
    FamilyStatusKind,
    "failed" | "needs-you" | "working" | "unread"
  >;
  readonly label: string;
}[] = [
  { kind: "failed", label: "failed" },
  { kind: "needs-you", label: "waiting" },
  { kind: "working", label: "running" },
  { kind: "unread", label: "unread" },
];

/** Only states that need attention are spelled out; a quiet family is just a count. */
export function FamilySummary({
  children,
  externalChildren,
}: {
  readonly children: readonly WorkspaceTabChild[];
  readonly externalChildren?: readonly WorkspaceTabExternalChild[];
}) {
  const counts = summarizeFamilyChildren(children, externalChildren);
  const totalCount = children.length + (externalChildren?.length ?? 0);
  const active = SUMMARY_ORDER.flatMap(({ kind, label }) => {
    const count =
      counts[kind === "needs-you" ? "needsYou" : (kind as keyof typeof counts)];
    return count > 0 ? [{ kind, label, count }] : [];
  });
  if (active.length === 0) {
    return (
      <span className="shrink-0 pr-1 text-2xs tabular-nums text-muted-foreground">
        {totalCount} {totalCount === 1 ? "child" : "children"}
      </span>
    );
  }
  const shown = active.slice(0, 2);
  return (
    <span className="flex shrink-0 items-center gap-1 pr-1 text-2xs tabular-nums">
      {shown.map((entry, index) => (
        <span key={entry.kind} className="flex items-center gap-1">
          {index === 0 ? null : (
            <span aria-hidden className="text-muted-foreground/60">
              ·
            </span>
          )}
          <span
            style={{
              color: familyStatusColor(familyStatusPresentation(entry.kind)),
            }}
          >
            {entry.count} {entry.label}
          </span>
        </span>
      ))}
    </span>
  );
}

function ActiveCheck() {
  return (
    <Icon
      name="Check"
      className="size-3.5 shrink-0 text-primary"
      aria-hidden
    />
  );
}

export function ExternalScopeBadge({
  scopeLabel,
}: {
  readonly scopeLabel: string;
}) {
  return (
    <span
      data-harbor-external-scope=""
      className="inline-flex max-w-28 shrink-0 items-center gap-0.5 truncate rounded border border-dashed border-border/80 bg-primary/[0.06] px-1.5 py-0.5 font-mono text-2xs leading-none text-muted-foreground"
    >
      <Icon
        name="ArrowUpRight"
        className="size-2.5 shrink-0 text-primary/80"
        aria-hidden
      />
      <span className="truncate">{scopeLabel}</span>
    </span>
  );
}

export function FamilyRowMoreButton({
  title,
  touchSized,
  touchMarginClass = "mr-1",
  onClick,
}: {
  readonly title: string;
  readonly touchSized: boolean;
  readonly touchMarginClass?: string;
  readonly onClick: () => void;
}) {
  return (
    <button
      type="button"
      data-harbor-row-actions-trigger=""
      aria-label={`Actions for ${title}`}
      title={`Actions for ${title}`}
      className={cn(
        "inline-flex shrink-0 cursor-pointer items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
        touchSized
          ? `${touchMarginClass} size-9 rounded-lg text-muted-foreground active:bg-foreground/[0.12]`
          : "mr-1 size-6 rounded-md text-muted-foreground opacity-0 hover:bg-state-hover hover:text-foreground group-hover/row:opacity-100 group-focus-within/row:opacity-100 focus-visible:opacity-100 [@media(pointer:coarse)]:size-9 [@media(pointer:coarse)]:rounded-lg [@media(pointer:coarse)]:opacity-100",
      )}
      {...STOP_POINTER}
      onClick={(event) => {
        stopClick(event);
        onClick();
      }}
    >
      <Icon
        name="MoreHorizontal"
        className={touchSized ? "size-4" : "size-3.5"}
        aria-hidden
      />
    </button>
  );
}

/**
 * Shared family drill-down body used both by the standalone `WorkspaceFamilyMenu`
 * and as Level 2 inside `AllConversationsMenu` (single-sheet navigation stack).
 *
 * Visually isolates the parent thread in a subtle container card above the
 * dedicated `Children` and `In other workspaces` sections, and lets every row
 * transition in-place to Level-3 `ThreadActionDrilldownBody` via `⋯`.
 */
export function FamilyDrilldownBody({
  tab,
  activeThreadId,
  providerInfoById,
  onOpenThread,
  open,
  onClose,
  onBack,
  onOpenActions,
  backLabel = "All conversations",
  touchSized = false,
}: {
  readonly tab: WorkspaceTab;
  readonly activeThreadId: string | null;
  readonly providerInfoById: ReadonlyMap<string, ProviderGlyphInfo>;
  readonly onOpenThread: (threadId: string) => void;
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onBack?: () => void;
  readonly onOpenActions?: (target: {
    readonly threadId: string;
    readonly title: string;
    readonly rootTab: WorkspaceTab | null;
  }) => void;
  readonly backLabel?: string;
  readonly touchSized?: boolean;
}) {
  const [query, setQuery] = useState("");
  const externalChildren = tab.externalChildren ?? [];
  const totalChildren = totalTabChildCount(tab);
  const hasSearch = totalChildren > WORKSPACE_TAB_SEARCH_THRESHOLD;
  const focus = useMenuSearchFocus({
    open,
    hasSearch,
    useTouchSizing: touchSized,
    onClose,
  });

  useEffect(() => {
    if (!open) setQuery("");
  }, [open]);

  useEffect(() => {
    setQuery("");
  }, [tab.thread.id]);

  const normalized = query.trim().toLowerCase();
  const rootMatches =
    normalized.length === 0 ||
    tab.thread.displayTitle.toLowerCase().includes(normalized);
  const visibleChildren = useMemo(
    () =>
      normalized.length === 0
        ? tab.children
        : filterFamilyChildren(tab.children, query),
    [normalized, query, tab.children],
  );
  const visibleExternalChildren = useMemo(
    () =>
      normalized.length === 0
        ? externalChildren
        : filterExternalFamilyChildren(externalChildren, query),
    [externalChildren, normalized, query],
  );
  const showRootRow =
    normalized.length === 0 ||
    rootMatches ||
    visibleChildren.length > 0 ||
    visibleExternalChildren.length > 0;
  const missingParent =
    tab.externalParent == null && tab.orphanReason === "missing";

  return (
    <div data-harbor-family-view="" className="flex flex-col">
      <div className="flex items-center justify-between gap-2 pb-1">
        {onBack === undefined ? (
          <MenuLabel>Thread family</MenuLabel>
        ) : (
          <button
            type="button"
            data-harbor-family-back=""
            aria-label={`Back to ${backLabel}`}
            className={cn(
              "inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 text-xs font-medium text-foreground transition-colors hover:bg-state-hover active:bg-state-active focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
              touchSized ? "min-h-9 px-2 text-sm" : "h-6",
            )}
            {...STOP_POINTER}
            onClick={(event) => {
              stopClick(event);
              onBack();
            }}
          >
            <Icon name="ChevronLeft" className="size-3.5 shrink-0" aria-hidden />
            <span>{backLabel}</span>
          </button>
        )}
        <FamilySummary
          children={tab.children}
          externalChildren={externalChildren}
        />
      </div>
      {hasSearch ? (
        <div className={touchSized ? "px-1 pb-2" : "px-2 pb-1"}>
          <Input
            ref={focus.searchInputRef}
            value={query}
            aria-label="Search this thread family"
            placeholder={`Search ${totalChildren} children`}
            className={cn(
              "w-full border border-border bg-transparent text-foreground shadow-none placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring",
              touchSized
                ? "h-10 rounded-lg px-3 text-base"
                : "h-6 rounded-sm px-1.5 text-xs",
            )}
            onFocus={focus.onSearchFocus}
            onChange={(event) => {
              setQuery(event.currentTarget.value);
              focus.onSearchChange();
            }}
            onKeyDown={focus.onSearchKeyDown}
          />
        </div>
      ) : null}
      <div
        ref={focus.listRef}
        className="max-h-[60dvh] overflow-x-hidden overflow-y-auto md:max-h-72"
        onFocusCapture={focus.onListFocusCapture}
        onPointerMoveCapture={focus.onListPointerMoveCapture}
      >
        {showRootRow ? (
          <div data-harbor-family-parent-card="" className="mb-2">
            {tab.externalParent != null ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-harbor-family-external-parent=""
                aria-label={`Back to parent: ${tab.externalParent.displayTitle}`}
                className="mb-1 w-full justify-start text-primary"
                onClick={() => {
                  const externalParentId = tab.externalParent?.id;
                  if (externalParentId !== undefined) {
                    onOpenThread(externalParentId);
                    onClose();
                  }
                }}
              >
                <Icon
                  name="CornerUpLeft"
                  className="size-3.5 shrink-0"
                  aria-hidden
                />
                <span className="truncate">
                  Back to parent: {tab.externalParent.displayTitle}
                </span>
                {tab.orphanReason == null ? null : (
                  <span className="ml-auto shrink-0 rounded-full bg-current/10 px-1.5 py-0.5 text-2xs leading-none text-muted-foreground">
                    {orphanReasonLabel(tab.orphanReason)}
                  </span>
                )}
              </Button>
            ) : missingParent ? (
              <p
                data-harbor-family-missing-parent=""
                className="px-2 pb-1 text-2xs text-muted-foreground"
              >
                Parent unavailable
              </p>
            ) : null}
            <div
              className={cn(
                "group/row relative flex min-w-0 items-center border transition-colors",
                touchSized ? "gap-2 rounded-xl" : "gap-1 rounded-lg",
                tab.thread.id === activeThreadId
                  ? "border-border/70 bg-accent/65"
                  : "border-border/60 bg-muted/30",
              )}
            >
              <MenuRow
                onSelect={() => onOpenThread(tab.thread.id)}
                className={cn(
                  "w-auto min-w-0 flex-1 cursor-pointer items-center gap-2 [@media(pointer:coarse)]:min-h-11",
                  touchSized ? "min-h-11 rounded-xl" : "rounded-lg",
                  tab.thread.id === activeThreadId &&
                    "font-medium text-foreground",
                )}
              >
                <FamilyStatusMarker status={tab.selfStatus} />
                <ProviderGlyph
                  threadId={tab.thread.id}
                  providerId={tab.thread.providerId}
                  provider={providerInfoById.get(tab.thread.providerId)}
                  className="size-3.5 shrink-0"
                  interactive={false}
                />
                <span
                  className="min-w-0 flex-1 truncate"
                  title={tab.thread.displayTitle}
                >
                  <ThreadTitle threadId={tab.thread.id} />
                </span>
                <span className="shrink-0 rounded-full bg-current/10 px-1.5 py-0.5 text-2xs leading-none text-muted-foreground">
                  Main
                </span>
                {tab.thread.id === activeThreadId ? <ActiveCheck /> : null}
              </MenuRow>
              {onOpenActions === undefined ? null : (
                <FamilyRowMoreButton
                  title={tab.thread.displayTitle}
                  touchSized={touchSized}
                  onClick={() =>
                    onOpenActions({
                      threadId: tab.thread.id,
                      title: tab.thread.displayTitle,
                      rootTab: tab,
                    })
                  }
                />
              )}
            </div>
          </div>
        ) : null}
        {visibleChildren.length > 0 ? (
          <>
            <MenuLabel>Children ({visibleChildren.length})</MenuLabel>
            <div className="flex flex-col gap-0.5">
              {visibleChildren.map((child) => {
                const childActive = child.thread.id === activeThreadId;
                return (
                  <div
                    key={child.thread.id}
                    className={cn(
                      "group/row relative flex min-w-0 items-center transition-colors",
                      touchSized ? "gap-2 rounded-xl" : "gap-1 rounded-md",
                      childActive && "bg-accent/65",
                    )}
                  >
                    <MenuRow
                      onSelect={() => onOpenThread(child.thread.id)}
                      className={cn(
                        "w-auto min-w-0 flex-1 cursor-pointer items-center gap-2 [@media(pointer:coarse)]:min-h-11",
                        touchSized && "min-h-11 rounded-xl",
                        familyDepthIndentClass(child.depth),
                        childActive && "font-medium text-foreground",
                      )}
                    >
                      {child.depth >= 2 ? (
                        <span
                          aria-hidden
                          className="inline-block h-3.5 w-px shrink-0 bg-border/70"
                        />
                      ) : null}
                      <FamilyStatusMarker status={child.status} />
                      <ProviderGlyph
                        threadId={child.thread.id}
                        providerId={child.thread.providerId}
                        provider={providerInfoById.get(child.thread.providerId)}
                        className="size-3.5 shrink-0"
                        interactive={false}
                      />
                      <span className="flex min-w-0 flex-1 flex-col justify-center">
                        <span
                          className="min-w-0 truncate"
                          title={child.thread.displayTitle}
                        >
                          <ThreadTitle threadId={child.thread.id} />
                        </span>
                        {child.depth >= 2 && child.immediateParentTitle ? (
                          <span className="truncate text-2xs leading-tight text-muted-foreground">
                            ↳ {child.immediateParentTitle}
                          </span>
                        ) : null}
                      </span>
                      {childActive ? <ActiveCheck /> : null}
                    </MenuRow>
                    {onOpenActions === undefined ? null : (
                      <FamilyRowMoreButton
                        title={child.thread.displayTitle}
                        touchSized={touchSized}
                        onClick={() =>
                          onOpenActions({
                            threadId: child.thread.id,
                            title: child.thread.displayTitle,
                            rootTab: null,
                          })
                        }
                      />
                    )}
                  </div>
                );
              })}
            </div>
          </>
        ) : null}
        {visibleExternalChildren.length > 0 ? (
          <>
            <MenuLabel>
              In other workspaces ({visibleExternalChildren.length})
            </MenuLabel>
            <div
              data-harbor-external-children=""
              className="flex flex-col gap-0.5"
            >
              {visibleExternalChildren.map((child) => {
                const childActive = child.thread.id === activeThreadId;
                return (
                  <div
                    key={child.thread.id}
                    data-harbor-external-child-row={child.scopeKind}
                    className={cn(
                      "group/row relative flex min-w-0 items-center transition-colors",
                      touchSized ? "gap-2 rounded-xl" : "gap-1 rounded-md",
                      childActive && "bg-accent/65",
                    )}
                  >
                    <MenuRow
                      onSelect={() => onOpenThread(child.thread.id)}
                      className={cn(
                        "w-auto min-w-0 flex-1 cursor-pointer items-center gap-2 pl-2 [@media(pointer:coarse)]:min-h-11",
                        touchSized && "min-h-11 rounded-xl",
                        childActive && "font-medium text-foreground",
                      )}
                    >
                      <FamilyStatusMarker status={child.status} />
                      <ProviderGlyph
                        threadId={child.thread.id}
                        providerId={child.thread.providerId}
                        provider={providerInfoById.get(child.thread.providerId)}
                        className="size-3.5 shrink-0"
                        interactive={false}
                      />
                      <span className="flex min-w-0 flex-1 flex-col justify-center">
                        <span
                          className="min-w-0 truncate"
                          title={`${child.thread.displayTitle} (${child.scopeLabel})`}
                        >
                          <ThreadTitle threadId={child.thread.id} />
                        </span>
                        {child.depth >= 2 && child.immediateParentTitle ? (
                          <span className="truncate text-2xs leading-tight text-muted-foreground">
                            ↳ {child.immediateParentTitle}
                          </span>
                        ) : null}
                      </span>
                      <ExternalScopeBadge scopeLabel={child.scopeLabel} />
                      {childActive ? <ActiveCheck /> : null}
                    </MenuRow>
                    {onOpenActions === undefined ? null : (
                      <FamilyRowMoreButton
                        title={child.thread.displayTitle}
                        touchSized={touchSized}
                        onClick={() =>
                          onOpenActions({
                            threadId: child.thread.id,
                            title: child.thread.displayTitle,
                            rootTab: null,
                          })
                        }
                      />
                    )}
                  </div>
                );
              })}
            </div>
          </>
        ) : null}
        {!showRootRow ? (
          <p className="px-2 py-2 text-2xs text-muted-foreground">
            No matches in this family.
          </p>
        ) : null}
      </div>
    </div>
  );
}

/**
 * One root and its whole descendant tree, on the native BB menu surface.
 *
 * Supports in-place transition to Level-3 `ThreadActionDrilldownBody` with
 * `<RenameDialog>` hoisted above `<Menu>` so overlay mutual exclusion never
 * unmounts rename flows.
 */
export function WorkspaceFamilyMenu({
  tab,
  tabs,
  activeThreadId,
  providerInfoById,
  canParkTab,
  onCloseTabs,
  onOpenThread,
  trigger,
  touchSized = false,
  align = "end",
}: {
  readonly tab: WorkspaceTab;
  readonly tabs?: readonly WorkspaceTab[];
  readonly activeThreadId: string | null;
  readonly providerInfoById: ReadonlyMap<string, ProviderGlyphInfo>;
  readonly canParkTab?: (tab: WorkspaceTab) => boolean;
  readonly onCloseTabs?: (tabs: readonly WorkspaceTab[]) => void;
  readonly onOpenThread: (threadId: string) => void;
  readonly trigger: ReactNode;
  readonly touchSized?: boolean;
  readonly align?: "start" | "end";
}) {
  const [open, setOpen] = useState(false);
  const [actionTarget, setActionTarget] = useState<ThreadActionTarget | null>(
    null,
  );
  const [renameTarget, setRenameTarget] = useState<{
    readonly threadId: string;
    readonly currentName: string;
  } | null>(null);
  const threadActions = useThreadActions();

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) setActionTarget(null);
  };

  const level3Inline =
    actionTarget?.rootTab != null && tabs !== undefined
      ? buildWorkspaceTabLocalInlineActions({
          tab: actionTarget.rootTab,
          tabs,
          canParkTab,
          onCloseTabs,
        })
      : undefined;

  return (
    <>
      <Menu
        label={
          actionTarget === null
            ? `Workflow for ${tab.thread.displayTitle}`
            : `Actions for ${actionTarget.title}`
        }
        className={
          touchSized
            ? "w-[calc(100vw-2rem)] max-w-[24rem]"
            : "w-80 max-w-[24rem]"
        }
        align={align}
        sideOffset={touchSized ? 6 : 4}
        open={open}
        onOpenChange={handleOpenChange}
        trigger={trigger}
      >
        {actionTarget !== null ? (
          <ThreadActionDrilldownBody
            target={actionTarget}
            inline={level3Inline}
            backLabel="Thread family"
            touchSized={touchSized}
            onBack={() => setActionTarget(null)}
            onClose={() => handleOpenChange(false)}
            onRequestRename={(threadId, currentName) =>
              setRenameTarget({ threadId, currentName })
            }
          />
        ) : (
          <FamilyDrilldownBody
            tab={tab}
            activeThreadId={activeThreadId}
            providerInfoById={providerInfoById}
            onOpenThread={onOpenThread}
            open={open}
            onClose={() => handleOpenChange(false)}
            onOpenActions={(target) =>
              setActionTarget({ ...target, returnTo: "level-2" })
            }
            touchSized={touchSized}
          />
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
