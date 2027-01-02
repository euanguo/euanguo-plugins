import { Icon } from "@bb-ui/icon";
import { ThreadTitle } from "@get-bb/plugin-sdk/app";
import type { MouseEvent, PointerEvent } from "react";

import {
  ExternalScopeBadge,
  FamilyRowMoreButton,
  FamilyStatusMarker,
  familyDepthIndentClass,
} from "@/components/header/workspace-family-menu";
import { familyStatusColor } from "@/components/inbox/family-status";
import {
  ProviderGlyph,
  type ProviderGlyphInfo,
} from "@/components/inbox/provider-glyph";
import { MenuRow } from "@/components/ui/menu";
import {
  totalTabChildCount,
  type WorkspaceTab,
  type WorkspaceTabChild,
  type WorkspaceTabExternalChild,
} from "@/lib/domain/workspace-tabs";
import { cn } from "@/lib/ui/utils";

const STOP_POINTER = {
  onPointerDown: (event: PointerEvent) => event.stopPropagation(),
  onPointerUp: (event: PointerEvent) => event.stopPropagation(),
};

const ROW_CLASS =
  "cursor-pointer items-center gap-2 [@media(pointer:coarse)]:min-h-11 max-md:pointer-coarse:py-1.5";

function stopClick(event: MouseEvent) {
  event.preventDefault();
  event.stopPropagation();
}

export interface RowActionTargetInput {
  readonly threadId: string;
  readonly title: string;
  readonly rootTab: WorkspaceTab | null;
}

/**
 * Level-1 root conversation row for `AllConversationsMenu`.
 *
 * Keeps primary tap area at >=44px on touch, separates the family drill chip
 * (`min-h-9`) by `8px` (`mr-2`) from the `36x36` (`size-9`) trailing `⋯`
 * trigger that transitions in-place to Level-3 `ThreadActionDrilldownBody`.
 */
export function AllConversationsRootRow({
  tab,
  isRootActive,
  isActiveFamily,
  activeChildTitle,
  showSearchChildren,
  useTouchSizing,
  hasSearch,
  keyboardRowNav,
  providerInfoById,
  onOpenThread,
  onDrillFamily,
  onOpenActions,
}: {
  readonly tab: WorkspaceTab;
  readonly isRootActive: boolean;
  readonly isActiveFamily: boolean;
  readonly activeChildTitle: string | null;
  readonly showSearchChildren: boolean;
  readonly useTouchSizing: boolean;
  readonly hasSearch: boolean;
  readonly keyboardRowNav: boolean;
  readonly providerInfoById: ReadonlyMap<string, ProviderGlyphInfo>;
  readonly onOpenThread: (threadId: string) => void;
  readonly onDrillFamily: (rootId: string) => void;
  readonly onOpenActions: (target: RowActionTargetInput) => void;
}) {
  const totalChildren = totalTabChildCount(tab);
  const badgeStatus = tab.allChildrenStatus ?? tab.childrenStatus ?? null;
  const alertWash =
    badgeStatus !== null &&
    (badgeStatus.kind === "failed" || badgeStatus.kind === "needs-you");
  const alertTinted =
    alertWash ||
    (badgeStatus !== null &&
      (badgeStatus.kind === "working" || badgeStatus.kind === "unread"));

  return (
    <div
      className={cn(
        "group/row relative flex min-w-0 items-center transition-colors",
        useTouchSizing ? "rounded-xl" : "rounded-md",
        isRootActive
          ? "bg-accent/65"
          : isActiveFamily && "bg-accent/35",
      )}
    >
      <MenuRow
        onSelect={() => onOpenThread(tab.thread.id)}
        className={cn(
          ROW_CLASS,
          "w-auto min-w-0 flex-1",
          useTouchSizing
            ? "min-h-11 rounded-xl px-2.5 focus:bg-transparent active:bg-foreground/[0.04]"
            : hasSearch && !keyboardRowNav && "hover:bg-accent/50",
          (isRootActive || isActiveFamily) && "font-medium text-foreground",
        )}
      >
        <FamilyStatusMarker
          status={showSearchChildren ? tab.selfStatus : tab.status}
        />
        <ProviderGlyph
          threadId={tab.thread.id}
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
                className="inline-flex shrink-0 items-center text-muted-foreground/55"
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
          {activeChildTitle !== null && isActiveFamily && !showSearchChildren ? (
            <span
              className={cn(
                "truncate leading-[1.2] text-muted-foreground",
                useTouchSizing ? "text-xs" : "text-2xs",
              )}
            >
              ↳ {activeChildTitle}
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
      {totalChildren > 0 ? (
        <button
          type="button"
          data-harbor-family-drill=""
          aria-label={`View ${totalChildren} ${totalChildren === 1 ? "child thread" : "child threads"} of ${tab.thread.displayTitle}`}
          title={`View ${totalChildren} ${totalChildren === 1 ? "child thread" : "child threads"}`}
          className={cn(
            "inline-flex shrink-0 cursor-pointer items-center font-medium leading-none tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
            useTouchSizing
              ? cn(
                  "mr-2 min-h-9 gap-1 rounded-full px-2.5 text-xs active:bg-foreground/[0.12]",
                  alertWash ? "bg-current/[0.12]" : "bg-foreground/[0.06]",
                )
              : "mr-1 h-6 gap-0.5 rounded-md px-1.5 text-2xs hover:bg-state-hover hover:text-foreground",
            !alertTinted && "text-muted-foreground",
          )}
          style={
            alertTinted && badgeStatus !== null
              ? { color: familyStatusColor(badgeStatus) }
              : undefined
          }
          {...STOP_POINTER}
          onClick={(event) => {
            stopClick(event);
            onDrillFamily(tab.thread.id);
          }}
        >
          <Icon name="Workflow" className="size-3 shrink-0" aria-hidden />
          <span>{totalChildren}</span>
          <Icon
            name="ChevronRight"
            className="size-3 shrink-0 opacity-60"
            aria-hidden
          />
        </button>
      ) : null}
      <FamilyRowMoreButton
        title={tab.thread.displayTitle}
        touchSized={useTouchSizing}
        touchMarginClass="mr-1.5"
        onClick={() =>
          onOpenActions({
            threadId: tab.thread.id,
            title: tab.thread.displayTitle,
            rootTab: tab,
          })
        }
      />
    </div>
  );
}

/**
 * Search-expanded local and external descendant rows under a matched root in
 * Level 1, each exposing its own trailing `⋯` trigger to Level-3 actions.
 */
export function AllConversationsSearchChildren({
  visibleChildren,
  visibleExternalChildren,
  activeThreadId,
  useTouchSizing,
  hasSearch,
  keyboardRowNav,
  providerInfoById,
  onOpenThread,
  onOpenActions,
}: {
  readonly visibleChildren: readonly WorkspaceTabChild[];
  readonly visibleExternalChildren: readonly WorkspaceTabExternalChild[];
  readonly activeThreadId: string | null;
  readonly useTouchSizing: boolean;
  readonly hasSearch: boolean;
  readonly keyboardRowNav: boolean;
  readonly providerInfoById: ReadonlyMap<string, ProviderGlyphInfo>;
  readonly onOpenThread: (threadId: string) => void;
  readonly onOpenActions: (target: RowActionTargetInput) => void;
}) {
  if (visibleChildren.length === 0 && visibleExternalChildren.length === 0) {
    return null;
  }

  return (
    <div
      data-harbor-search-children=""
      className="my-0.5 ml-3 flex flex-col gap-0.5 rounded-md border border-border/60 bg-muted/25 py-0.5 pl-1"
    >
      {visibleChildren.map((child) => {
        const childActive = child.thread.id === activeThreadId;
        return (
          <div
            key={child.thread.id}
            className={cn(
              "group/row relative flex min-w-0 items-center transition-colors",
              useTouchSizing ? "rounded-xl" : "rounded-md",
              childActive && "bg-accent/60",
            )}
          >
            <MenuRow
              onSelect={() => onOpenThread(child.thread.id)}
              className={cn(
                ROW_CLASS,
                "w-auto min-w-0 flex-1",
                familyDepthIndentClass(child.depth),
                useTouchSizing && "min-h-11 rounded-xl",
                hasSearch && !keyboardRowNav && "hover:bg-accent/50",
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
              {childActive ? (
                <Icon
                  name="Check"
                  className="size-3.5 shrink-0 text-primary"
                  aria-hidden
                />
              ) : null}
            </MenuRow>
            <FamilyRowMoreButton
              title={child.thread.displayTitle}
              touchSized={useTouchSizing}
              touchMarginClass="mr-1.5"
              onClick={() =>
                onOpenActions({
                  threadId: child.thread.id,
                  title: child.thread.displayTitle,
                  rootTab: null,
                })
              }
            />
          </div>
        );
      })}
      {visibleExternalChildren.map((child) => {
        const childActive = child.thread.id === activeThreadId;
        return (
          <div
            key={child.thread.id}
            data-harbor-search-external-child={child.scopeKind}
            className={cn(
              "group/row relative flex min-w-0 items-center transition-colors",
              useTouchSizing ? "rounded-xl" : "rounded-md",
              childActive && "bg-accent/60",
            )}
          >
            <MenuRow
              onSelect={() => onOpenThread(child.thread.id)}
              className={cn(
                ROW_CLASS,
                "w-auto min-w-0 flex-1 pl-2",
                useTouchSizing && "min-h-11 rounded-xl",
                hasSearch && !keyboardRowNav && "hover:bg-accent/50",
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
              {childActive ? (
                <Icon
                  name="Check"
                  className="size-3.5 shrink-0 text-primary"
                  aria-hidden
                />
              ) : null}
            </MenuRow>
            <FamilyRowMoreButton
              title={child.thread.displayTitle}
              touchSized={useTouchSizing}
              touchMarginClass="mr-1.5"
              onClick={() =>
                onOpenActions({
                  threadId: child.thread.id,
                  title: child.thread.displayTitle,
                  rootTab: null,
                })
              }
            />
          </div>
        );
      })}
    </div>
  );
}
