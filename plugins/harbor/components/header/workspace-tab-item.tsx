import { usePointerCoarse } from "@bb-ui/hooks/use-pointer-coarse";
import { Icon } from "@bb-ui/icon";
import { ThreadTitle } from "@get-bb/plugin-sdk/app";
import { type MouseEvent, type PointerEvent, type Ref, useMemo } from "react";

import { buildWorkspaceTabLocalInlineActions } from "@/components/header/all-conversations-actions";
import { WorkspaceFamilyMenu } from "@/components/header/workspace-family-menu";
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
import { HarborThreadContextMenu } from "@/components/inbox/thread-menu-items";
import { isBotThread } from "@/lib/domain/bots";
import {
  type OrphanRootReason,
  type WorkspaceTab,
  canPinWorkspaceTab,
  totalTabChildCount,
} from "@/lib/domain/workspace-tabs";
import { cn } from "@/lib/ui/utils";
import {
  ACTIVE_TAB_CLASS,
  CLOSE_CLASS,
  COARSE_CLOSE_CLASS,
  TAB_CLASS,
  TAB_FLOOR_SIZER_CLASS,
  workspaceTabSizingClass,
} from "./workspace-tab-sizing";

export {
  ACTIVE_TAB_CLASS,
  CLOSE_CLASS,
  COARSE_CLOSE_CLASS,
  TAB_CLASS,
  TAB_FLOOR_SIZER_CLASS,
  workspaceTabSizingClass,
};

const IDLE_TAB_CLASS =
  "text-muted-foreground hover:text-foreground hover:bg-sidebar-accent/50";
const TAB_TITLE_CLASS =
  "min-w-0 max-h-5 truncate [&_*]:whitespace-nowrap";

const CHILD_BADGE_CLASS =
  "pointer-events-auto relative z-10 inline-flex h-[18px] shrink-0 cursor-pointer items-center gap-0.5 rounded-full border border-current/15 bg-current/10 px-1.5 text-2xs font-medium leading-none tabular-nums text-muted-foreground transition-colors hover:border-current/30 hover:bg-current/15 hover:text-foreground active:bg-current/20 data-[state=open]:border-current/35 data-[state=open]:bg-current/20 data-[state=open]:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring [@media(pointer:coarse)]:min-h-7 [@media(pointer:coarse)]:px-2";
const TRAILING_SLOT_CLASS =
  "pointer-events-none relative flex size-4 shrink-0 items-center justify-center";
const TRAILING_STATUS_CLASS =
  "pointer-events-none absolute inset-0 flex items-center justify-center transition-opacity duration-150 motion-reduce:transition-none [@media(pointer:coarse)]:opacity-100";
const SLOT_CLASS =
  "pointer-events-none relative flex size-4 shrink-0 items-center justify-center";
const SLOT_GLYPH_CLASS =
  "pointer-events-none absolute inset-0 flex items-center justify-center opacity-75 group-hover/tab:opacity-0 group-focus-within/tab:opacity-0";
const SLOT_ACTION_CLASS =
  "pointer-events-auto absolute inset-0 z-10 flex items-center justify-center rounded-sm text-subtle-foreground opacity-0 hover:bg-state-hover hover:text-foreground group-hover/tab:opacity-100 group-focus-within/tab:opacity-100 focus-visible:opacity-100";

const ORPHAN_BADGE_CLASS =
  "pointer-events-none inline-flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground/80";

function orphanOriginTooltip(
  reason: OrphanRootReason | null | undefined,
  externalParentTitle: string | null,
): string {
  const source = (() => {
    switch (reason) {
      case "cross-project":
        return "Parent in another project";
      case "cross-workspace":
        return "Parent in another workspace";
      case "archived":
        return "Parent archived";
      case "settled":
        return "Parent settled";
      case "snoozed":
        return "Parent snoozed";
      case "hidden":
        return "Parent conversation hidden";
      case "missing":
      case null:
      case undefined:
        return "Parent conversation unavailable";
    }
  })();
  return externalParentTitle ? `${source}: ${externalParentTitle}` : source;
}

export function WorkspaceTabItem({
  tab,
  tabs,
  active,
  activeThreadId = null,
  isCaptain = false,
  isCoarsePointer,
  activeRef,
  closable,
  singleScrollingTab,
  providerInfoById,
  canParkTab,
  onOpenTab,
  onOpenThread,
  onCloseTab,
  onTogglePin,
  onCloseTabs,
}: {
  tab: WorkspaceTab;
  tabs: readonly WorkspaceTab[];
  active: boolean;
  activeThreadId?: string | null;
  isCaptain?: boolean;
  isCoarsePointer?: boolean;
  activeRef?: Ref<HTMLDivElement>;
  closable: boolean;
  singleScrollingTab: boolean;
  providerInfoById: ReadonlyMap<string, ProviderGlyphInfo>;
  canParkTab?: (tab: WorkspaceTab) => boolean;
  onOpenTab?: (tab: WorkspaceTab) => void;
  onOpenThread?: (threadId: string) => void;
  onCloseTab?: (tab: WorkspaceTab) => void;
  onTogglePin?: (tab: WorkspaceTab) => void;
  onCloseTabs?: (tabs: readonly WorkspaceTab[]) => void;
}) {
  const detectedCoarse = usePointerCoarse();
  const coarse = isCoarsePointer ?? detectedCoarse;
  const parkable = canParkTab ? canParkTab(tab) : true;
  const closeable =
    closable && onCloseTab !== undefined && !tab.thread.isPinned && parkable;
  const flexibleFloor = !tab.thread.isPinned && !singleScrollingTab;
  const totalChildren = totalTabChildCount(tab);
  const childrenStatus = tab.allChildrenStatus ?? tab.childrenStatus ?? null;
  const familyTab: WorkspaceTab = {
    ...tab,
    children: tab.children ?? [],
    selfStatus: tab.selfStatus ?? tab.status,
    childrenStatus: tab.childrenStatus ?? null,
    allChildrenStatus: childrenStatus,
  };
  const badgeTinted =
    childrenStatus !== null &&
    (childrenStatus.kind === "failed" ||
      childrenStatus.kind === "needs-you" ||
      childrenStatus.kind === "working" ||
      childrenStatus.kind === "unread");
  const stopFamilyTrigger = {
    onPointerDown: (event: PointerEvent<HTMLButtonElement>) =>
      event.stopPropagation(),
    onPointerUp: (event: PointerEvent<HTMLButtonElement>) =>
      event.stopPropagation(),
    onClick: (event: MouseEvent<HTMLButtonElement>) => event.stopPropagation(),
  };
  const isOrphanRoot =
    tab.isOrphanFallback === true ||
    (tab.orphanReason !== undefined && tab.orphanReason !== null);
  const orphanLabel = isOrphanRoot
    ? orphanOriginTooltip(
        tab.orphanReason ?? "missing",
        tab.externalParent?.displayTitle ?? null,
      )
    : null;
  const workflowBadge =
    totalChildren === 0 ? null : (
      <WorkspaceFamilyMenu
        tab={familyTab}
        tabs={tabs}
        activeThreadId={activeThreadId}
        providerInfoById={providerInfoById}
        canParkTab={canParkTab}
        onCloseTabs={onCloseTabs}
        onOpenThread={(threadId) => onOpenThread?.(threadId)}
        touchSized={coarse}
        align="end"
        trigger={
          <button
            type="button"
            aria-label={`Show workflow with ${totalChildren} ${totalChildren === 1 ? "child thread" : "child threads"} for ${tab.thread.displayTitle}`}
            title={`${totalChildren} ${totalChildren === 1 ? "child thread" : "child threads"}`}
            className={CHILD_BADGE_CLASS}
            style={
              badgeTinted && childrenStatus !== null
                ? { color: familyStatusColor(childrenStatus) }
                : undefined
            }
            {...stopFamilyTrigger}
          >
            <Icon name="Workflow" className="size-2.5 shrink-0" aria-hidden />
            {totalChildren}
          </button>
        }
      />
    );

  const tabInlineActions = useMemo(
    () =>
      buildWorkspaceTabLocalInlineActions({
        tab,
        tabs,
        canParkTab,
        onCloseTabs,
      }),
    [canParkTab, onCloseTabs, tab, tabs],
  );

  const statusVisual = familyStatusNeedsIcon(tab.status) ? (
    <FamilyStatusIcon status={tab.status} variant="icon" className="size-4" />
  ) : (
    <StatusDot status={tab.status} className="size-1.5" />
  );

  return (
    <HarborThreadContextMenu
      thread={tab.thread}
      inline={tabInlineActions.length > 0 ? tabInlineActions : undefined}
    >
      <div
        ref={active ? activeRef : undefined}
        data-tab-pill=""
        data-tab-id={tab.thread.id}
        data-active={active ? "true" : undefined}
        className={cn(
          TAB_CLASS,
          workspaceTabSizingClass({
            isPinned: tab.thread.isPinned,
            singleScrollingTab,
          }),
          active ? ACTIVE_TAB_CLASS : IDLE_TAB_CLASS,
        )}
      >
        <a
          role="tab"
          aria-selected={active}
          href={tab.thread.href}
          draggable={false}
          title={tab.thread.displayTitle}
          onClick={(event) => {
            if (
              onOpenTab === undefined ||
              event.defaultPrevented ||
              event.button !== 0 ||
              event.metaKey ||
              event.ctrlKey ||
              event.shiftKey ||
              event.altKey
            ) {
              return;
            }
            event.preventDefault();
            onOpenTab(tab);
          }}
          className="absolute inset-0 z-[1] rounded-md outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <span className="sr-only">{tab.thread.displayTitle}</span>
        </a>
        <span className={SLOT_CLASS}>
          <span className={coarse ? "pointer-events-none flex items-center justify-center opacity-75" : SLOT_GLYPH_CLASS}>
            <ProviderGlyph
              threadId={tab.thread.id}
              providerId={tab.thread.providerId}
              provider={providerInfoById.get(tab.thread.providerId)}
              className={isBotThread(tab.thread) ? "size-3.5" : "size-3"}
              iconClassName={isBotThread(tab.thread) ? "size-3.5" : undefined}
              interactive={false}
            />
          </span>
          {coarse ||
          onTogglePin === undefined ||
          !canPinWorkspaceTab(tab) ? null : (
            <button
              type="button"
              aria-label={`${tab.thread.isPinned ? "Unpin" : "Pin"} ${tab.thread.displayTitle}`}
              title={tab.thread.isPinned ? "Unpin" : "Pin"}
              className={SLOT_ACTION_CLASS}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                onTogglePin(tab);
              }}
            >
              <Icon
                name={tab.thread.isPinned ? "PinOff" : "Pin"}
                className="size-3"
              />
            </button>
          )}
        </span>
        {flexibleFloor ? (
          <span className="pointer-events-none grid min-w-auto">
            <span className={cn("col-start-1 row-start-1", TAB_TITLE_CLASS)}>
              <ThreadTitle threadId={tab.thread.id} />
            </span>
            <span aria-hidden="true" className={TAB_FLOOR_SIZER_CLASS}>
              {tab.thread.displayTitle}
            </span>
          </span>
        ) : (
          <span className={cn("pointer-events-none", TAB_TITLE_CLASS)}>
            <ThreadTitle threadId={tab.thread.id} />
          </span>
        )}
        {!isCaptain ? null : (
          <span
            data-harbor-tab-captain=""
            className="harbor-captain-text pointer-events-none inline-flex size-3.5 shrink-0 items-center justify-center"
            title="Captain"
            aria-label="Captain"
            role="img"
          >
            <Icon name="Compass" className="size-3 shrink-0" aria-hidden />
          </span>
        )}
        {orphanLabel === null ? null : (
          <span
            data-harbor-orphan-origin={tab.orphanReason ?? "missing"}
            className={ORPHAN_BADGE_CLASS}
            title={orphanLabel}
            aria-label={orphanLabel}
            role="img"
          >
            <Icon name="CornerUpLeft" className="size-3 shrink-0" aria-hidden />
          </span>
        )}
        {workflowBadge}
        {coarse ? (
          <>
            <span data-tab-status-slot="" className={TRAILING_SLOT_CLASS}>
              {statusVisual}
            </span>
            {active && closeable ? (
              <button
                type="button"
                data-tab-pill-close=""
                aria-label={`Close ${tab.thread.displayTitle}`}
                className={COARSE_CLOSE_CLASS}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  onCloseTab(tab);
                }}
              >
                <Icon name="X" className="size-3.5" />
              </button>
            ) : null}
          </>
        ) : (
          <span data-tab-status-slot="" className={TRAILING_SLOT_CLASS}>
            <span
              className={
                closeable
                  ? `${TRAILING_STATUS_CLASS} group-hover/tab:opacity-0 group-focus-within/tab:opacity-0`
                  : TRAILING_STATUS_CLASS
              }
            >
              {statusVisual}
            </span>
            {closeable ? (
              <button
                type="button"
                data-tab-pill-close=""
                aria-label={`Close ${tab.thread.displayTitle}`}
                className={cn(CLOSE_CLASS, "[@media(pointer:coarse)]:hidden")}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  onCloseTab(tab);
                }}
              >
                <Icon name="X" className="size-3" />
              </button>
            ) : null}
          </span>
        )}
      </div>
    </HarborThreadContextMenu>
  );
}
