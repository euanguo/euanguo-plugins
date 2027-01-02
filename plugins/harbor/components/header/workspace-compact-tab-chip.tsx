import { Button } from "@bb-ui/button";
import { Icon } from "@bb-ui/icon";
import type {
  PluginSidebarThread,
  PluginThreadActionsInlineItem,
} from "@get-bb/plugin-sdk/app";
import { type ReactNode, useState } from "react";

import { AllConversationsMenu } from "@/components/header/AllConversationsMenu";
import { CompactThreadActionsButton } from "@/components/header/all-conversations-actions";
import { WorkspaceFamilyMenu } from "@/components/header/workspace-family-menu";
import { familyStatusColor } from "@/components/inbox/family-status";
import type { ProviderGlyphInfo } from "@/components/inbox/provider-glyph";
import type { HarborThreadMenuSubject } from "@/components/inbox/thread-menu-items";
import {
  type ActiveFamilyContext,
  type HeaderBackTarget,
  type WorkspaceTab,
  resolveHeaderBackTarget,
  totalTabChildCount,
} from "@/lib/domain/workspace-tabs";
import { cn } from "@/lib/ui/utils";

export function WorkspaceTabSwitcher({
  tabs,
  activeThreadId,
  activeRootId = null,
  activeFamily = { kind: "none" },
  backTarget,
  allThreadsById,
  untitled,
  compact,
  touchSized,
  providerInfoById,
  canParkTab,
  canParkThread,
  onNewChat,
  onOpenTab,
  onOpenThread,
  onCloseTabs,
  onBatchSettleIdle,
}: {
  tabs: readonly WorkspaceTab[];
  activeThreadId: string | null;
  activeRootId?: string | null;
  activeFamily?: ActiveFamilyContext;
  backTarget?: HeaderBackTarget | null;
  allThreadsById?: ReadonlyMap<
    string,
    Pick<PluginSidebarThread, "parentThreadId">
  >;
  untitled: boolean;
  compact: boolean;
  touchSized?: boolean;
  providerInfoById: ReadonlyMap<string, ProviderGlyphInfo>;
  canParkTab?: (tab: WorkspaceTab) => boolean;
  canParkThread?: (thread: PluginSidebarThread) => boolean;
  onNewChat?: () => void;
  onOpenTab: (tab: WorkspaceTab) => void;
  onOpenThread?: (threadId: string) => void;
  onCloseTabs?: (tabs: readonly WorkspaceTab[]) => void;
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
    totalTabChildCount(activeFamily.rootTab) > 0
      ? activeFamily.rootTab
      : null;
  const familyTotalChildren =
    familyTab === null ? 0 : totalTabChildCount(familyTab);
  const menu = (
    <AllConversationsMenu
      tabs={tabs}
      currentThreadId={activeThreadId}
      currentTitle={untitled ? "Untitled" : undefined}
      compact={compact}
      touchSized={touchSized}
      activeFamily={activeFamily}
      activeRootId={rootId}
      backTarget={backTarget}
      allThreadsById={allThreadsById}
      providerInfoById={providerInfoById}
      onNewChat={onNewChat}
      onOpenThread={onOpenThread}
      onCloseTabs={onCloseTabs}
      canParkTab={canParkTab}
      canParkThread={canParkThread}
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
      onOpen={(threadId) => {
        const tab = tabs.find((entry) => entry.thread.id === threadId);
        if (tab !== undefined) onOpenTab(tab);
      }}
      onBatchSettleIdle={onBatchSettleIdle}
    />
  );

  if (!compact) return menu;

  const childrenStatus =
    familyTab?.allChildrenStatus ?? familyTab?.childrenStatus ?? null;
  const alertWash =
    childrenStatus !== null &&
    (childrenStatus.kind === "failed" || childrenStatus.kind === "needs-you");
  const tinted =
    alertWash ||
    (childrenStatus !== null &&
      (childrenStatus.kind === "working" || childrenStatus.kind === "unread"));

  const workflowTriggerClassName = cn(
    "inline-flex shrink-0 cursor-pointer items-center justify-center min-h-7 gap-1 px-2 text-xs border-l border-border/60 font-medium leading-none tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
    touchSized ? "active:bg-state-hover" : "hover:bg-state-hover",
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
      className="flex min-h-7 min-w-0 flex-1 items-stretch overflow-hidden rounded-md border border-border/75 bg-sidebar-accent/35"
    >
      {menu}
      {familyTab === null ? null : sharedSingleSheet ? (
        <button
          type="button"
          data-harbor-compact-family-trigger=""
          aria-label={`Show workflow with ${familyTotalChildren} ${familyTotalChildren === 1 ? "child thread" : "child threads"}`}
          className={workflowTriggerClassName}
          style={workflowTriggerStyle}
          onClick={() => {
            setDrillRootId(familyTab.thread.id);
            setSheetOpen(true);
          }}
        >
          <Icon name="Workflow" className="size-3 shrink-0" aria-hidden />
          {familyTotalChildren}
        </button>
      ) : (
        <WorkspaceFamilyMenu
          tab={familyTab}
          tabs={tabs}
          activeThreadId={activeThreadId}
          providerInfoById={providerInfoById}
          canParkTab={canParkTab}
          onCloseTabs={onCloseTabs}
          onOpenThread={(threadId) => onOpenThread?.(threadId)}
          touchSized={touchSized}
          align="end"
          trigger={
            <button
              type="button"
              data-harbor-compact-family-trigger=""
              aria-label={`Show workflow with ${familyTotalChildren} ${familyTotalChildren === 1 ? "child thread" : "child threads"}`}
              className={workflowTriggerClassName}
              style={workflowTriggerStyle}
            >
              <Icon
                name="Workflow"
                className="size-3 shrink-0"
                aria-hidden
              />
              {familyTotalChildren}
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
  backTarget,
  activeThread = null,
  activeThreadInline,
  untitled = false,
  touchSized = false,
  isCoarsePointer = false,
  onNewChat,
  onOpenThread,
}: {
  newChatLabel: string;
  switcher: ReactNode;
  trailing?: ReactNode;
  activeFamily?: ActiveFamilyContext;
  backTarget?: HeaderBackTarget | null;
  activeThread?: HarborThreadMenuSubject | null;
  activeThreadInline?: readonly PluginThreadActionsInlineItem[];
  untitled?: boolean;
  touchSized?: boolean;
  isCoarsePointer?: boolean;
  onNewChat: () => void;
  onOpenThread?: (threadId: string) => void;
}) {
  const resolvedBackTarget =
    backTarget !== undefined
      ? backTarget
      : resolveHeaderBackTarget({
          activeFamily,
          activeThreadId: activeThread?.id ?? null,
        });
  const showThreadActions = !untitled && activeThread !== null;
  const activeThreadTitle =
    activeThread?.displayTitle?.trim() ||
    activeThread?.title?.trim() ||
    "conversation";
  const hasTrailingCluster = showThreadActions || trailing !== undefined;

  return (
    <>
      {resolvedBackTarget === null ? (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={newChatLabel}
          className={cn(
            "shrink-0 active:bg-state-active",
            touchSized || isCoarsePointer
              ? "size-8 text-muted-foreground [&_[data-icon-root]]:size-[18px]"
              : "size-7 text-subtle-foreground [&_[data-icon-root]]:size-3.5 [@media(pointer:coarse)]:size-8 [@media(pointer:coarse)]:[&_[data-icon-root]]:size-[18px]",
          )}
          onClick={onNewChat}
        >
          <Icon
            name="Plus"
            className={
              touchSized || isCoarsePointer
                ? "size-[18px]"
                : "size-3.5 [@media(pointer:coarse)]:size-[18px]"
            }
            aria-hidden
          />
        </Button>
      ) : (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={`Back to ${resolvedBackTarget.kind === "captain" ? "Captain" : "parent"}: ${resolvedBackTarget.title}`}
          className={cn(
            "shrink-0 text-foreground active:bg-state-active",
            touchSized || isCoarsePointer
              ? "size-8 [&_[data-icon-root]]:size-[18px]"
              : "size-7 [&_[data-icon-root]]:size-3.5 [@media(pointer:coarse)]:size-8 [@media(pointer:coarse)]:[&_[data-icon-root]]:size-[18px]",
          )}
          onClick={() => onOpenThread?.(resolvedBackTarget.threadId)}
        >
          <Icon
            name="ArrowLeft"
            className={
              touchSized || isCoarsePointer
                ? "size-[18px]"
                : "size-3.5 [@media(pointer:coarse)]:size-[18px]"
            }
            aria-hidden
          />
        </Button>
      )}
      {switcher}
      {hasTrailingCluster ? (
        <div
          data-harbor-compact-trailing=""
          className={cn(
            "flex shrink-0 items-center",
            touchSized || isCoarsePointer
              ? "gap-1.5"
              : "gap-1 [@media(pointer:coarse)]:gap-1.5",
          )}
        >
          {showThreadActions ? (
            <CompactThreadActionsButton
              thread={activeThread}
              inline={activeThreadInline}
              label={`Thread actions for ${activeThreadTitle}`}
              className={
                touchSized || isCoarsePointer
                  ? "size-8"
                  : "size-7 [@media(pointer:coarse)]:size-8"
              }
            />
          ) : null}
          {trailing}
        </div>
      ) : null}
    </>
  );
}
