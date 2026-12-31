import { ThreadTitle } from "@get-bb/plugin-sdk/app";
import { useEffect, useRef } from "react";

import { familyStatusColor } from "@/components/inbox/family-status";
import {
  ProviderGlyph,
  type ProviderGlyphInfo,
} from "@/components/inbox/provider-glyph";
import {
  FamilyStatusMarker,
  WorkspaceFamilyMenu,
} from "@/components/header/workspace-family-menu";
import { ScrollStrip } from "@/components/ui/scroll-strip";
import { Icon } from "@bb-ui/icon";
import type {
  ActiveFamilyContext,
  OrphanRootReason,
} from "@/lib/domain/workspace-tabs";
import {
  computeRevealScrollLeft,
  SCROLL_REVEAL_PADDING_PX,
} from "@/lib/ui/tab-strip-motion-math";
import { cn } from "@/lib/ui/utils";

const BAR_CLASS =
  "flex min-h-8 w-full min-w-0 shrink-0 items-center gap-1.5 border-b border-border-hairline bg-background px-2 [@media(pointer:coarse)]:min-h-10";

const PILL_CLASS =
  "inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md border border-transparent px-2 text-xs leading-none text-muted-foreground transition-colors duration-150 hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring [@media(pointer:coarse)]:min-h-8 [@media(pointer:coarse)]:px-2.5";

const ACTIVE_PILL_CLASS =
  "border-border/80 bg-sidebar-accent font-medium text-foreground";

function orphanReasonLabel(reason: OrphanRootReason | null | undefined): string {
  switch (reason) {
    case "cross-project":
      return "another project";
    case "cross-workspace":
      return "another workspace";
    case "archived":
      return "archived";
    case "settled":
      return "settled";
    case "snoozed":
      return "snoozed";
    case "hidden":
      return "hidden";
    case "missing":
    case null:
    case undefined:
      return "missing";
  }
}

/**
 * The desktop-only second row that makes a thread family visible without ever
 * promoting a child to a duplicate pill in the main tab strip. Compact panes
 * and phones keep their single bar and open the same family as a menu.
 */
export function WorkspaceFamilySubbar({
  compact,
  activeFamily,
  providerInfoById,
  onOpenThread,
}: {
  readonly compact: boolean;
  readonly activeFamily: ActiveFamilyContext;
  readonly providerInfoById: ReadonlyMap<string, ProviderGlyphInfo>;
  readonly onOpenThread: (threadId: string) => void;
}) {
  const barRef = useRef<HTMLDivElement | null>(null);
  const activePillRef = useRef<HTMLButtonElement | null>(null);
  const activeMemberId =
    activeFamily.kind === "attached" ? activeFamily.activeThread.id : null;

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

  if (
    activeFamily.kind !== "attached" ||
    activeFamily.rootTab.childCount === 0
  ) {
    return null;
  }

  const { rootTab, activeThread, externalParent = null, orphanReason = null } =
    activeFamily;
  const rootActive = rootTab.thread.id === activeThread.id;
  const overflowStatus = rootTab.childrenStatus;
  const overflowTinted =
    overflowStatus !== null &&
    (overflowStatus.kind === "failed" ||
      overflowStatus.kind === "needs-you" ||
      overflowStatus.kind === "working" ||
      overflowStatus.kind === "unread");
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
            <Icon name="CornerUpLeft" className="size-3.5 shrink-0" aria-hidden />
            <span>Back to parent</span>
          </button>
          <span aria-hidden className="h-3.5 w-px shrink-0 bg-border-hairline" />
        </>
      )}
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
      <span aria-hidden className="h-3.5 w-px shrink-0 bg-border-hairline" />
      <ScrollStrip className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto px-0.5 py-0.5 [scroll-padding-inline:8px]">
        {rootTab.children.map((child) => {
          const childActive = child.thread.id === activeThread.id;
          return (
            <button
              key={child.thread.id}
              ref={childActive ? activePillRef : undefined}
              type="button"
              aria-current={childActive ? "true" : undefined}
              title={child.thread.displayTitle}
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
              <FamilyStatusMarker status={child.status} className="size-3.5" />
            </button>
          );
        })}
      </ScrollStrip>
      {rootTab.childCount >= 5 ? (
        <WorkspaceFamilyMenu
          tab={rootTab}
          activeThreadId={activeThread.id}
          providerInfoById={providerInfoById}
          onOpenThread={onOpenThread}
          align="end"
          trigger={
            <button
              type="button"
              aria-label={`Show all ${rootTab.childCount} children of ${rootTab.thread.displayTitle}`}
              title={`All ${rootTab.childCount} children`}
              className={cn(
                "inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md border px-1.5 text-2xs font-medium leading-none tabular-nums transition-colors hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring [@media(pointer:coarse)]:min-h-8 [@media(pointer:coarse)]:px-2.5",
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
              All {rootTab.childCount}
              <Icon name="ChevronDown" className="size-3 shrink-0" aria-hidden />
            </button>
          }
        />
      ) : null}
    </div>
  );
}
