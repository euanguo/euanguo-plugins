import { ThreadTitle } from "@get-bb/plugin-sdk/app";
import { useEffect, useMemo, useState, type ReactNode } from "react";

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
import { Menu, MenuLabel, MenuRow } from "@/components/ui/menu";
import { Button } from "@bb-ui/button";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import {
  familyStatusPresentation,
  type FamilyStatusKind,
  type FamilyStatusPresentation,
} from "@/lib/domain/family-status";
import {
  WORKSPACE_TAB_SEARCH_THRESHOLD,
  filterFamilyChildren,
  summarizeFamilyChildren,
  type WorkspaceTab,
  type WorkspaceTabChild,
} from "@/lib/domain/workspace-tabs";
import { cn } from "@/lib/ui/utils";
import { useMenuSearchFocus } from "./use-menu-search-focus";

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
}: {
  readonly children: readonly WorkspaceTabChild[];
}) {
  const counts = summarizeFamilyChildren(children);
  const active = SUMMARY_ORDER.flatMap(({ kind, label }) => {
    const count = counts[
      kind === "needs-you" ? "needsYou" : (kind as keyof typeof counts)
    ];
    return count > 0 ? [{ kind, label, count }] : [];
  });
  if (active.length === 0) {
    return (
      <span className="shrink-0 pr-1 text-2xs tabular-nums text-muted-foreground">
        {children.length} {children.length === 1 ? "child" : "children"}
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

/**
 * Shared family drill-down body used both by the standalone `WorkspaceFamilyMenu`
 * and as Level 2 inside `AllConversationsMenu` (single-sheet navigation stack).
 *
 * Visually isolates the parent thread in a subtle container card above the
 * dedicated `Children` section so parent/child ownership is unmistakable on
 * 375-390px mobile screens without stacking a second overlay sheet.
 */
export function FamilyDrilldownBody({
  tab,
  activeThreadId,
  providerInfoById,
  onOpenThread,
  open,
  onClose,
  onBack,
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
  readonly backLabel?: string;
  readonly touchSized?: boolean;
}) {
  const [query, setQuery] = useState("");
  const hasSearch = tab.childCount > WORKSPACE_TAB_SEARCH_THRESHOLD;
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
  const showRootRow =
    normalized.length === 0 || rootMatches || visibleChildren.length > 0;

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
            onPointerDown={(event) => event.stopPropagation()}
            onPointerUp={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onBack();
            }}
          >
            <Icon name="ChevronLeft" className="size-3.5 shrink-0" aria-hidden />
            <span>{backLabel}</span>
          </button>
        )}
        <FamilySummary children={tab.children} />
      </div>
      {hasSearch ? (
        <div className={touchSized ? "px-1 pb-2" : "px-2 pb-1"}>
          <Input
            ref={focus.searchInputRef}
            value={query}
            aria-label="Search this thread family"
            placeholder={`Search ${tab.childCount} children`}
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
            {tab.externalParent == null ? null : (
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
                <Icon name="CornerUpLeft" className="size-3.5 shrink-0" aria-hidden />
                <span className="truncate">
                  Back to parent: {tab.externalParent.displayTitle}
                </span>
              </Button>
            )}
            <MenuRow
              onSelect={() => onOpenThread(tab.thread.id)}
              className={cn(
                "group/row cursor-pointer items-center gap-2 border",
                touchSized ? "rounded-xl" : "rounded-lg",
                "[@media(pointer:coarse)]:min-h-11",
                tab.thread.id === activeThreadId
                  ? "border-border/70 bg-accent/65 font-medium text-foreground"
                  : "border-border/60 bg-muted/30",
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
          </div>
        ) : null}
        {visibleChildren.length > 0 ? (
          <>
            <MenuLabel>
              Children ({visibleChildren.length})
            </MenuLabel>
            <div className="flex flex-col gap-0.5">
              {visibleChildren.map((child) => (
                <MenuRow
                  key={child.thread.id}
                  onSelect={() => onOpenThread(child.thread.id)}
                  className={cn(
                    "group/row cursor-pointer items-center gap-2",
                    touchSized && "rounded-xl",
                    "[@media(pointer:coarse)]:min-h-11",
                    familyDepthIndentClass(child.depth),
                    child.thread.id === activeThreadId &&
                      "bg-accent/65 font-medium text-foreground",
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
                  <span
                    className="min-w-0 flex-1 truncate"
                    title={child.thread.displayTitle}
                  >
                    <ThreadTitle threadId={child.thread.id} />
                  </span>
                  {child.thread.id === activeThreadId ? <ActiveCheck /> : null}
                </MenuRow>
              ))}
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
 * The same menu backs the desktop workflow badge, the sub-bar overflow and the
 * narrow-desktop compact workflow trigger. Large families get a search field.
 */
export function WorkspaceFamilyMenu({
  tab,
  activeThreadId,
  providerInfoById,
  onOpenThread,
  trigger,
  touchSized = false,
  align = "end",
}: {
  readonly tab: WorkspaceTab;
  readonly activeThreadId: string | null;
  readonly providerInfoById: ReadonlyMap<string, ProviderGlyphInfo>;
  readonly onOpenThread: (threadId: string) => void;
  readonly trigger: ReactNode;
  readonly touchSized?: boolean;
  readonly align?: "start" | "end";
}) {
  const [open, setOpen] = useState(false);

  return (
    <Menu
      label={`Workflow for ${tab.thread.displayTitle}`}
      className={
        touchSized
          ? "w-[calc(100vw-2rem)] max-w-[24rem]"
          : "w-80 max-w-[24rem]"
      }
      align={align}
      sideOffset={touchSized ? 6 : 4}
      open={open}
      onOpenChange={setOpen}
      trigger={trigger}
    >
      <FamilyDrilldownBody
        tab={tab}
        activeThreadId={activeThreadId}
        providerInfoById={providerInfoById}
        onOpenThread={onOpenThread}
        open={open}
        onClose={() => setOpen(false)}
        touchSized={touchSized}
      />
    </Menu>
  );
}
