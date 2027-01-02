import { Icon } from "@bb-ui/icon";
import { ThreadTitle } from "@get-bb/plugin-sdk/app";
import { useEffect, useRef, useState } from "react";

import { buildWorkspaceTabLocalInlineActions } from "@/components/header/all-conversations-actions";
import {
  FamilyStatusMarker,
  WorkspaceFamilyMenu,
} from "@/components/header/workspace-family-menu";
import { familyStatusColor } from "@/components/inbox/family-status";
import {
  ProviderGlyph,
  type ProviderGlyphInfo,
} from "@/components/inbox/provider-glyph";
import { HarborThreadContextMenu } from "@/components/inbox/thread-menu-items";
import { ScrollStrip } from "@/components/ui/scroll-strip";
import {
  type ActiveFamilyContext,
  type WorkspaceTab,
  orphanReasonLabel,
  totalTabChildCount,
} from "@/lib/domain/workspace-tabs";
import {
  SCROLL_REVEAL_PADDING_PX,
  computeRevealScrollLeft,
} from "@/lib/ui/tab-strip-motion-math";
import { cn } from "@/lib/ui/utils";

const BAR_CLASS =
  "flex min-h-8 w-full min-w-0 shrink-0 items-center gap-1.5 border-b border-border-hairline bg-background px-2 [@media(pointer:coarse)]:min-h-10 [@media(pointer:coarse)]:gap-2";

const PILL_CLASS =
  "inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md border border-transparent px-2 text-xs leading-none text-muted-foreground transition-colors duration-150 hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring [@media(pointer:coarse)]:min-h-9 [@media(pointer:coarse)]:px-2.5";

const ACTIVE_PILL_CLASS =
  "border-border/80 bg-sidebar-accent font-medium text-foreground";

/**
 * The desktop-only second row that makes a thread family visible (including
 * cross-workspace / cross-project external descendants) without ever promoting
 * a child to a duplicate pill in the main tab strip. Every pill wraps in
 * `<HarborThreadContextMenu>` for full thread-action parity.
 */
export function WorkspaceFamilySubbar({
  compact,
  touchSized = false,
  activeFamily,
  tabs,
  providerInfoById,
  canParkTab,
  onCloseTabs,
  onOpenThread,
}: {
  readonly compact: boolean;
  readonly touchSized?: boolean;
  readonly activeFamily: ActiveFamilyContext;
  readonly tabs?: readonly WorkspaceTab[];
  readonly providerInfoById: ReadonlyMap<string, ProviderGlyphInfo>;
  readonly canParkTab?: (tab: WorkspaceTab) => boolean;
  readonly onCloseTabs?: (tabs: readonly WorkspaceTab[]) => void;
  readonly onOpenThread: (threadId: string) => void;
}) {
  const barRef = useRef<HTMLDivElement | null>(null);
  const activePillRef = useRef<HTMLButtonElement | null>(null);
  const [hasScrollOverflow, setHasScrollOverflow] = useState(false);
  const activeMemberId =
    activeFamily.kind === "attached" ? activeFamily.activeThread.id : null;
  const attachedRootId =
    activeFamily.kind === "attached" ? activeFamily.rootTab.thread.id : null;
  const attachedTotalChildren =
    activeFamily.kind === "attached"
      ? totalTabChildCount(activeFamily.rootTab)
      : 0;

  useEffect(() => {
    const pill = activePillRef.current;
    const scroller = barRef.current?.querySelector<HTMLElement>(
      "[data-harbor-scroll-strip]",
    );
    if (pill === null || scroller === null || scroller === undefined) return;
    if (!scroller.contains(pill)) return;
    const scrollerBox = scroller.getBoundingClientRect();
    const pillBox = pill.getBoundingClientRect();
    if (scrollerBox.width <= 0 || pillBox.width <= 0) return;
    const nextScroll = computeRevealScrollLeft(
      {
        scrollLeft: scroller.scrollLeft,
        scrollWidth: scroller.scrollWidth,
        clientWidth: scroller.clientWidth,
      },
      {
        offsetLeft: scroller.scrollLeft + (pillBox.left - scrollerBox.left),
        offsetWidth: pillBox.width,
      },
      SCROLL_REVEAL_PADDING_PX,
    );
    if (nextScroll !== null) scroller.scrollLeft = nextScroll;
  }, [activeMemberId]);

  useEffect(() => {
    if (compact || attachedRootId === null || attachedTotalChildren === 0) {
      setHasScrollOverflow(false);
      return;
    }
    const scroller = barRef.current?.querySelector<HTMLElement>(
      "[data-harbor-scroll-strip]",
    );
    if (scroller === null || scroller === undefined) {
      setHasScrollOverflow(false);
      return;
    }
    const checkOverflow = () => {
      setHasScrollOverflow(scroller.scrollWidth > scroller.clientWidth + 1);
    };
    checkOverflow();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(checkOverflow);
    observer.observe(scroller);
    return () => observer.disconnect();
  }, [attachedRootId, attachedTotalChildren, compact]);

  if (compact) return null;

  if (activeFamily.kind === "orphan-child") {
    const parent = activeFamily.externalParent;
    if (parent === null) return null;
    const reason = orphanReasonLabel(activeFamily.reason);
    return (
      <div ref={barRef} data-harbor-family-subbar="" className={BAR_CLASS}>
        <button
          type="button"
          aria-label={`Back to parent: ${parent.displayTitle}`}
          title={parent.displayTitle}
          className={cn(PILL_CLASS, "text-primary")}
          onClick={() => onOpenThread(parent.id)}
        >
          <Icon name="ArrowLeft" className="size-3.5 shrink-0" aria-hidden />
          <span>Back to parent:</span>
          <span className="max-w-64 truncate font-medium text-foreground">
            <ThreadTitle threadId={parent.id} />
          </span>
        </button>
        <span className="shrink-0 rounded-full bg-current/10 px-1.5 py-0.5 text-2xs leading-none text-muted-foreground">
          {reason}
        </span>
      </div>
    );
  }

  if (activeFamily.kind !== "attached") {
    return null;
  }

  const {
    rootTab,
    activeThread,
    externalParent = null,
    orphanReason = null,
  } = activeFamily;
  const totalCount = totalTabChildCount(rootTab);
  if (totalCount === 0) {
    return null;
  }

  const externalChildren = rootTab.externalChildren ?? [];
  const rootActive = rootTab.thread.id === activeThread.id;
  const overflowStatus =
    rootTab.allChildrenStatus ?? rootTab.childrenStatus ?? null;
  const overflowTinted =
    overflowStatus !== null &&
    (overflowStatus.kind === "failed" ||
      overflowStatus.kind === "needs-you" ||
      overflowStatus.kind === "working" ||
      overflowStatus.kind === "unread");
  const mainInline =
    tabs !== undefined
      ? buildWorkspaceTabLocalInlineActions({
          tab: rootTab,
          tabs,
          canParkTab,
          onCloseTabs,
        })
      : [];
  const showOverflowTrigger = totalCount >= 4 || hasScrollOverflow;

  return (
    <div ref={barRef} data-harbor-family-subbar="" className={BAR_CLASS}>
      {externalParent === null ? null : (
        <>
          <button
            type="button"
            aria-label={`Back to parent: ${externalParent.displayTitle} (${orphanReasonLabel(orphanReason)})`}
            title={`Back to parent (${orphanReasonLabel(orphanReason)}): ${externalParent.displayTitle}`}
            className={cn(PILL_CLASS, "text-primary")}
            onClick={() => onOpenThread(externalParent.id)}
          >
            <Icon
              name="CornerUpLeft"
              className="size-3.5 shrink-0"
              aria-hidden
            />
            <span>Back to parent</span>
          </button>
          <span
            aria-hidden
            className="h-3.5 w-px shrink-0 bg-border-hairline"
          />
        </>
      )}
      <HarborThreadContextMenu
        thread={rootTab.thread}
        inline={mainInline.length > 0 ? mainInline : undefined}
      >
        <button
          ref={rootActive ? activePillRef : undefined}
          type="button"
          aria-label={`Main thread: ${rootTab.thread.displayTitle}`}
          aria-current={rootActive ? "true" : undefined}
          title={rootTab.thread.displayTitle}
          className={cn(PILL_CLASS, rootActive && ACTIVE_PILL_CLASS)}
          onClick={() => onOpenThread(rootTab.thread.id)}
        >
          <ProviderGlyph
            threadId={rootTab.thread.id}
            providerId={rootTab.thread.providerId}
            provider={providerInfoById.get(rootTab.thread.providerId)}
            className="size-3 shrink-0"
            interactive={false}
          />
          <span>Main</span>
          <FamilyStatusMarker status={rootTab.selfStatus} className="size-3.5" />
        </button>
      </HarborThreadContextMenu>
      <span aria-hidden className="h-3.5 w-px shrink-0 bg-border-hairline" />
      <ScrollStrip className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto px-0.5 py-0.5 [scroll-padding-inline:8px] [@media(pointer:coarse)]:gap-2">
        {rootTab.children.map((child) => {
          const childActive = child.thread.id === activeThread.id;
          const childTooltip =
            child.depth >= 2 && child.immediateParentTitle
              ? `${child.thread.displayTitle} (via ${child.immediateParentTitle})`
              : child.thread.displayTitle;
          return (
            <HarborThreadContextMenu key={child.thread.id} thread={child.thread}>
              <button
                ref={childActive ? activePillRef : undefined}
                type="button"
                aria-current={childActive ? "true" : undefined}
                title={childTooltip}
                className={cn(PILL_CLASS, childActive && ACTIVE_PILL_CLASS)}
                onClick={() => onOpenThread(child.thread.id)}
              >
                {child.depth >= 2 ? (
                  <Icon
                    name="ChevronRight"
                    className="size-2.5 shrink-0 opacity-50"
                    aria-hidden
                  />
                ) : null}
                <ProviderGlyph
                  threadId={child.thread.id}
                  providerId={child.thread.providerId}
                  provider={providerInfoById.get(child.thread.providerId)}
                  className="size-3 shrink-0"
                  interactive={false}
                />
                <span className="min-w-0 max-w-44 truncate">
                  <ThreadTitle threadId={child.thread.id} />
                </span>
                <FamilyStatusMarker
                  status={child.status}
                  className="size-3.5"
                />
              </button>
            </HarborThreadContextMenu>
          );
        })}
        {externalChildren.length > 0 && rootTab.children.length > 0 ? (
          <span
            aria-hidden
            className="mx-0.5 h-3.5 w-px shrink-0 bg-border-hairline"
          />
        ) : null}
        {externalChildren.map((child) => {
          const externalTooltip =
            child.depth >= 2 && child.immediateParentTitle
              ? `${child.thread.displayTitle} (${child.scopeLabel}, via ${child.immediateParentTitle})`
              : `${child.thread.displayTitle} (${child.scopeLabel})`;
          return (
            <HarborThreadContextMenu key={child.thread.id} thread={child.thread}>
              <button
                type="button"
                data-harbor-external-pill={child.scopeKind}
                title={externalTooltip}
                className={cn(
                  PILL_CLASS,
                  "border-dashed border-border/80 bg-primary/[0.06] text-foreground/90 hover:bg-primary/[0.12]",
                )}
                onClick={() => onOpenThread(child.thread.id)}
              >
                <Icon
                  name="ArrowUpRight"
                  className="size-3 shrink-0 text-primary/80"
                  aria-hidden
                />
                <span className="min-w-0 max-w-36 truncate">
                  <ThreadTitle threadId={child.thread.id} />
                </span>
                <span
                  data-harbor-external-scope=""
                  className="max-w-28 shrink-0 truncate rounded bg-background/70 px-1 py-0.5 font-mono text-2xs leading-none text-muted-foreground"
                >
                  {child.scopeLabel}
                </span>
                <FamilyStatusMarker
                  status={child.status}
                  className="size-3.5"
                />
              </button>
            </HarborThreadContextMenu>
          );
        })}
      </ScrollStrip>
      {showOverflowTrigger ? (
        <WorkspaceFamilyMenu
          tab={rootTab}
          tabs={tabs}
          activeThreadId={activeThread.id}
          providerInfoById={providerInfoById}
          canParkTab={canParkTab}
          onCloseTabs={onCloseTabs}
          onOpenThread={onOpenThread}
          touchSized={touchSized}
          align="end"
          trigger={
            <button
              type="button"
              aria-label={`Show all ${totalCount} children of ${rootTab.thread.displayTitle}`}
              title={`All ${totalCount} children`}
              className={cn(
                "inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md border px-1.5 text-2xs font-medium leading-none tabular-nums transition-colors hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring [@media(pointer:coarse)]:min-h-9 [@media(pointer:coarse)]:px-2.5",
                overflowTinted
                  ? "border-current/25 bg-current/[0.08]"
                  : "border-border/70 text-muted-foreground",
              )}
              style={
                overflowTinted && overflowStatus !== null
                  ? { color: familyStatusColor(overflowStatus) }
                  : undefined
              }
            >
              All {totalCount}
              <Icon
                name="ChevronDown"
                className="size-3 shrink-0"
                aria-hidden
              />
            </button>
          }
        />
      ) : null}
    </div>
  );
}
