import { useState, type ReactNode } from "react";

import { AllConversationsMenu } from "@/components/header/AllConversationsMenu";
import { WorkspaceFamilyMenu } from "@/components/header/workspace-family-menu";
import { familyStatusColor } from "@/components/inbox/family-status";
import type { ProviderGlyphInfo } from "@/components/inbox/provider-glyph";
import { Button } from "@bb-ui/button";
import { Icon } from "@bb-ui/icon";
import type {
  ActiveFamilyContext,
  WorkspaceTab,
} from "@/lib/domain/workspace-tabs";
import { cn } from "@/lib/ui/utils";

export function WorkspaceTabSwitcher({
  tabs,
  activeThreadId,
  activeRootId = null,
  activeFamily = { kind: "none" },
  untitled,
  compact,
  touchSized,
  closable,
  providerInfoById,
  canParkTab,
  onOpenTab,
  onOpenThread,
  onCloseTab,
  onSnooze,
  onTogglePin,
  onBatchSettleIdle,
}: {
  tabs: readonly WorkspaceTab[];
  activeThreadId: string | null;
  activeRootId?: string | null;
  activeFamily?: ActiveFamilyContext;
  untitled: boolean;
  compact: boolean;
  touchSized?: boolean;
  closable: boolean;
  providerInfoById: ReadonlyMap<string, ProviderGlyphInfo>;
  canParkTab?: (tab: WorkspaceTab) => boolean;
  onOpenTab: (tab: WorkspaceTab) => void;
  onOpenThread?: (threadId: string) => void;
  onCloseTab?: (tab: WorkspaceTab) => void;
  onSnooze?: (tab: WorkspaceTab) => void;
  onTogglePin?: (tab: WorkspaceTab) => void;
  onBatchSettleIdle?: (threadIds: readonly string[]) => void;
}) {
  const [sheetOpen, setSheetOpen] = useState(false);
  const [drillRootId, setDrillRootId] = useState<string | null>(null);
  const sharedSingleSheet = compact && Boolean(touchSized);
  const rootId =
    activeRootId ??
    (activeFamily.kind === "attached"
      ? activeFamily.rootTab.thread.id
      : activeThreadId);
  const familyTab =
    compact &&
    activeFamily.kind === "attached" &&
    activeFamily.rootTab.childCount > 0
      ? activeFamily.rootTab
      : null;
  const menu = (
    <AllConversationsMenu
      tabs={tabs}
      currentThreadId={activeThreadId}
      currentTitle={untitled ? "Untitled" : undefined}
      compact={compact}
      touchSized={touchSized}
      activeFamily={activeFamily}
      activeRootId={rootId}
      providerInfoById={providerInfoById}
      onOpenThread={onOpenThread}
      splitPill={compact}
      hasFamilyTrigger={familyTab !== null}
      open={sharedSingleSheet ? sheetOpen : undefined}
      onOpenChange={
        sharedSingleSheet
          ? (next) => {
              setSheetOpen(next);
              if (!next) setDrillRootId(null);
            }
          : undefined
      }
      drillRootId={sharedSingleSheet ? drillRootId : undefined}
      onDrillRootIdChange={sharedSingleSheet ? setDrillRootId : undefined}
      canSettleTab={(tab) =>
        closable && !tab.thread.isPinned && (!canParkTab || canParkTab(tab))
      }
      canSnoozeTab={(tab) => !canParkTab || canParkTab(tab)}
      onOpen={(threadId) => {
        const tab = tabs.find((entry) => entry.thread.id === threadId);
        if (tab !== undefined) onOpenTab(tab);
      }}
      onSettle={
        onCloseTab === undefined
          ? undefined
          : (threadId) => {
              const tab = tabs.find((entry) => entry.thread.id === threadId);
              if (
                tab !== undefined &&
                closable &&
                !tab.thread.isPinned &&
                (!canParkTab || canParkTab(tab))
              ) {
                onCloseTab(tab);
              }
            }
      }
      onSnooze={
        onSnooze === undefined
          ? undefined
          : (threadId) => {
              const tab = tabs.find((entry) => entry.thread.id === threadId);
              if (tab !== undefined && (!canParkTab || canParkTab(tab))) {
                onSnooze(tab);
              }
            }
      }
      onTogglePin={onTogglePin}
      onBatchSettleIdle={onBatchSettleIdle}
    />
  );

  if (!compact) return menu;

  const childrenStatus = familyTab?.childrenStatus ?? null;
  const alertWash =
    childrenStatus !== null &&
    (childrenStatus.kind === "failed" || childrenStatus.kind === "needs-you");
  const tinted =
    alertWash ||
    (childrenStatus !== null &&
      (childrenStatus.kind === "working" || childrenStatus.kind === "unread"));

  const workflowTriggerClassName = cn(
    "inline-flex shrink-0 cursor-pointer items-center justify-center gap-1 border-l border-border/60 font-medium leading-none tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
    touchSized
      ? "min-h-10 min-w-12 pl-3 pr-3.5 text-[13px] active:bg-state-hover"
      : "h-7 min-w-9 px-2 text-xs hover:bg-state-hover",
    !tinted && "text-muted-foreground",
    alertWash && "bg-current/[0.08] active:bg-current/15",
  );
  const workflowTriggerStyle =
    tinted && childrenStatus !== null
      ? { color: familyStatusColor(childrenStatus) }
      : undefined;

  return (
    <div
      data-harbor-compact-pill=""
      className={cn(
        "flex min-w-0 flex-1 items-stretch overflow-hidden",
        touchSized
          ? "min-h-10 rounded-full border border-border/80 bg-background/60"
          : "h-7 rounded-md border border-border/70 bg-sidebar-accent/40",
      )}
    >
      {menu}
      {familyTab === null ? null : sharedSingleSheet ? (
        <button
          type="button"
          data-harbor-compact-family-trigger=""
          aria-label={`Show workflow with ${familyTab.childCount} ${familyTab.childCount === 1 ? "child thread" : "child threads"}`}
          className={workflowTriggerClassName}
          style={workflowTriggerStyle}
          onClick={() => {
            setDrillRootId(familyTab.thread.id);
            setSheetOpen(true);
          }}
        >
          <Icon name="Workflow" className="size-3.5 shrink-0" aria-hidden />
          {familyTab.childCount}
        </button>
      ) : (
        <WorkspaceFamilyMenu
          tab={familyTab}
          activeThreadId={activeThreadId}
          providerInfoById={providerInfoById}
          onOpenThread={(threadId) => onOpenThread?.(threadId)}
          touchSized={touchSized}
          align="end"
          trigger={
            <button
              type="button"
              data-harbor-compact-family-trigger=""
              aria-label={`Show workflow with ${familyTab.childCount} ${familyTab.childCount === 1 ? "child thread" : "child threads"}`}
              className={workflowTriggerClassName}
              style={workflowTriggerStyle}
            >
              <Icon
                name="Workflow"
                className="size-3.5 shrink-0"
                aria-hidden
              />
              {familyTab.childCount}
            </button>
          }
        />
      )}
    </div>
  );
}

export function WorkspaceCompactTabBar({
  newChatLabel,
  switcher,
  trailing,
  activeFamily = { kind: "none" },
  touchSized = false,
  onNewChat,
  onOpenThread,
}: {
  newChatLabel: string;
  switcher: ReactNode;
  trailing?: ReactNode;
  activeFamily?: ActiveFamilyContext;
  touchSized?: boolean;
  onNewChat: () => void;
  onOpenThread?: (threadId: string) => void;
}) {
  const backTarget =
    activeFamily.kind === "attached"
      ? activeFamily.isChild
        ? activeFamily.parentThread
        : (activeFamily.externalParent ?? null)
      : activeFamily.kind === "orphan-child"
        ? activeFamily.externalParent
        : null;

  return (
    <>
      {backTarget === null ? (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={newChatLabel}
          className={cn(
            "shrink-0 active:bg-state-active",
            touchSized
              ? "text-muted-foreground [&_[data-icon-root]]:size-5"
              : "size-7 text-subtle-foreground [&_[data-icon-root]]:size-3.5",
          )}
          onClick={onNewChat}
        >
          <Icon name="Plus" aria-hidden />
        </Button>
      ) : (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={`Back to parent: ${backTarget.displayTitle}`}
          className={cn(
            "shrink-0 text-foreground active:bg-state-active",
            touchSized
              ? "[&_[data-icon-root]]:size-5"
              : "size-7 [&_[data-icon-root]]:size-3.5",
          )}
          onClick={() => onOpenThread?.(backTarget.id)}
        >
          <Icon name="ArrowLeft" aria-hidden />
        </Button>
      )}
      {switcher}
      {trailing === undefined ? null : (
        <div className="flex shrink-0 items-center gap-0.5">{trailing}</div>
      )}
    </>
  );
}
