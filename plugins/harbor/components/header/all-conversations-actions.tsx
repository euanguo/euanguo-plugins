import { useIsCompactViewport } from "@bb-ui/hooks/use-compact-viewport";
import { Icon } from "@bb-ui/icon";
import {
  experimental_THREAD_ACTION_GROUPS,
  experimental_useThreadActions as useHostThreadActions,
  type PluginThreadActionEntry,
  type PluginThreadActionsInlineItem,
} from "@get-bb/plugin-sdk/app";
import {
  Fragment,
  type PointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";

import { RenameDialog } from "@/components/inbox/rename-dialog";
import {
  HarborThreadActionsButton,
  type HarborThreadMenuSubject,
} from "@/components/inbox/thread-menu-items";
import { Menu, MenuSeparator } from "@/components/ui/menu";
import { useThreadActions } from "@/hooks/use-thread-actions";
import { tabsToClose, type WorkspaceTab } from "@/lib/domain/workspace-tabs";
import { cn } from "@/lib/ui/utils";

const STOP_POINTER = {
  onPointerDown: (event: PointerEvent) => event.stopPropagation(),
  onPointerUp: (event: PointerEvent) => event.stopPropagation(),
};

export interface ThreadActionTarget {
  readonly threadId: string;
  readonly title: string;
  readonly returnTo: "level-1" | "level-2";
  readonly rootTab?: WorkspaceTab | null;
}

/**
 * Tab-strip-local bulk-close actions attached via `inline` on root tabs
 * (desktop context menu, compact bar `[Thread ⋯]`, and Level-3 single-sheet
 * action drilldown). Disabled items keep an explicit 2nd-line `detail`.
 */
export function buildWorkspaceTabLocalInlineActions({
  tab,
  tabs,
  canParkTab,
  onCloseTabs,
}: {
  readonly tab: WorkspaceTab;
  readonly tabs: readonly WorkspaceTab[];
  readonly canParkTab?: (tab: WorkspaceTab) => boolean;
  readonly onCloseTabs?: (tabs: readonly WorkspaceTab[]) => void;
}): readonly PluginThreadActionsInlineItem[] {
  if (onCloseTabs === undefined) return [];
  const byId = new Map(tabs.map((entry) => [entry.thread.id, entry]));
  const parkableSet = new Set(
    tabs
      .filter((entry) => canParkTab === undefined || canParkTab(entry))
      .map((entry) => entry.thread.id),
  );
  const threads = tabs.map((entry) => entry.thread);
  const specs = [
    ["close-others", "Close others", "XCircle", "others"],
    ["close-left", "Close tabs to the left", "ArrowLeft", "left"],
    ["close-right", "Close tabs to the right", "ArrowRight", "right"],
  ] as const;

  return specs.map(([key, label, icon, direction]) => {
    const list = tabsToClose(threads, tab.thread.id, direction, parkableSet).flatMap(
      (thread) => {
        const match = byId.get(thread.id);
        return match === undefined ? [] : [match];
      },
    );
    return {
      key,
      group: experimental_THREAD_ACTION_GROUPS.lifecycle,
      action: {
        label,
        icon,
        disabled: list.length === 0,
        detail: list.length === 0 ? "Nothing to close on this side" : undefined,
        run: () => {
          if (list.length > 0) onCloseTabs(list);
        },
      },
    };
  });
}

function groupThreadActionEntries(
  entries: readonly PluginThreadActionEntry[],
  inlineEntries: readonly PluginThreadActionEntry[],
): readonly {
  readonly group: string;
  readonly entries: readonly PluginThreadActionEntry[];
}[] {
  const byGroup = new Map<string, PluginThreadActionEntry[]>();
  const seenKeys = new Set<string>();
  const pushEntry = (entry: PluginThreadActionEntry) => {
    if (seenKeys.has(entry.key)) return;
    seenKeys.add(entry.key);
    const list = byGroup.get(entry.group);
    if (list === undefined) byGroup.set(entry.group, [entry]);
    else list.push(entry);
  };
  for (const entry of entries) pushEntry(entry);
  for (const entry of inlineEntries) pushEntry(entry);

  return [...byGroup.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([group, groupEntries]) => ({ group, entries: groupEntries }));
}

export interface ThreadActionDrilldownBodyProps {
  readonly target: ThreadActionTarget;
  readonly inline?: readonly PluginThreadActionsInlineItem[];
  readonly backLabel?: string;
  readonly touchSized?: boolean;
  readonly onBack?: () => void;
  readonly onClose: () => void;
  readonly onRequestRename: (threadId: string, currentTitle: string) => void;
}

/**
 * Level-3 single-sheet action drilldown rendered inside `AllConversationsMenu`
 * or `WorkspaceFamilyMenu`.
 *
 * Uses `experimental_useThreadActions` directly instead of nesting a second
 * `<Menu>` / `experimental_ThreadActionsMenu`, keeping every host + Harbor +
 * tab-local action, disabled 2nd-line `detail`, and `choices` sub-step on one
 * overlay surface while `<RenameDialog>` stays hoisted outside `<Menu>`.
 */
export function ThreadActionDrilldownBody({
  target,
  inline,
  backLabel,
  touchSized = false,
  onBack,
  onClose,
  onRequestRename,
}: ThreadActionDrilldownBodyProps) {
  const [choiceEntry, setChoiceEntry] = useState<PluginThreadActionEntry | null>(
    null,
  );

  useEffect(() => {
    setChoiceEntry(null);
  }, [target.threadId]);

  const handleRequestRename = useCallback(
    (threadId: string) => {
      onClose();
      onRequestRename(threadId, target.title);
    },
    [onClose, onRequestRename, target.title],
  );

  const hostEntries = useHostThreadActions(
    { id: target.threadId },
    { requestRename: handleRequestRename },
  );

  const groups = useMemo(() => {
    const inlineEntries: PluginThreadActionEntry[] = (inline ?? []).map(
      (item) => ({
        key: item.key,
        pluginId: "harbor",
        group: item.group,
        action: {
          ...item.action,
          run: async (value?: string) => {
            await item.action.run({
              value,
              requestRename: handleRequestRename,
            });
          },
        },
      }),
    );
    return groupThreadActionEntries(hostEntries, inlineEntries);
  }, [handleRequestRename, hostEntries, inline]);

  const backButtonClass =
    "inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 text-xs font-medium text-foreground transition-colors hover:bg-state-hover active:bg-state-active focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

  const rowButtonClass = cn(
    "flex w-full cursor-pointer items-start gap-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
    touchSized
      ? "min-h-8 rounded-md px-2 py-1 text-xs active:bg-foreground/[0.06]"
      : "min-h-7 rounded-md px-2 py-1 text-xs hover:bg-state-hover",
  );

  if (choiceEntry !== null && choiceEntry.action.choices !== undefined) {
    const { choices } = choiceEntry.action;
    const heading = choices.heading ?? choiceEntry.action.label;
    return (
      <div
        data-harbor-actions-view=""
        data-harbor-actions-choices={choiceEntry.key}
        className="flex flex-col"
      >
        <div className="flex items-center justify-between gap-2 pb-1.5">
          <button
            type="button"
            data-harbor-actions-choices-back=""
            aria-label="Back to Actions"
            className={backButtonClass}
            {...STOP_POINTER}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              setChoiceEntry(null);
            }}
          >
            <Icon name="ChevronLeft" className="size-3.5 shrink-0" aria-hidden />
            <span>Actions</span>
          </button>
          <span
            className="min-w-0 truncate pr-1 text-2xs font-medium text-muted-foreground"
            title={heading}
          >
            {heading}
          </span>
        </div>
        <div className="flex max-h-[40dvh] flex-col gap-0.5 overflow-x-hidden overflow-y-auto md:max-h-72">
          {choices.items.map((choice) => (
            <button
              key={choice.id}
              type="button"
              role="menuitem"
              data-harbor-action-choice={choice.id}
              disabled={choice.disabled}
              aria-disabled={choice.disabled || undefined}
              className={cn(
                rowButtonClass,
                "items-center",
                choice.disabled && "cursor-not-allowed opacity-50",
              )}
              {...STOP_POINTER}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                if (choice.disabled) return;
                void choiceEntry.action.run(choice.id);
                onClose();
              }}
            >
              {choice.icon === undefined ? null : (
                <Icon
                  name={choice.icon}
                  className="size-3.5 shrink-0 text-muted-foreground"
                  aria-hidden
                />
              )}
              <span className="min-w-0 flex-1 truncate text-foreground">
                {choice.label}
              </span>
              {choice.selected ? (
                <Icon
                  name="Check"
                  className="size-3.5 shrink-0 text-primary"
                  aria-hidden
                />
              ) : null}
            </button>
          ))}
        </div>
        {choices.hint === undefined ? null : (
          <p className="px-2.5 pt-1.5 text-2xs text-muted-foreground">
            {choices.hint}
          </p>
        )}
      </div>
    );
  }

  return (
    <div data-harbor-actions-view="" className="flex flex-col">
      {onBack !== undefined && backLabel !== undefined ? (
        <div className="flex items-center justify-between gap-2 pb-1.5">
          <button
            type="button"
            data-harbor-actions-back=""
            aria-label={`Back to ${backLabel}`}
            className={backButtonClass}
            {...STOP_POINTER}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onBack();
            }}
          >
            <Icon name="ChevronLeft" className="size-3.5 shrink-0" aria-hidden />
            <span>{backLabel}</span>
          </button>
          <span
            className="min-w-0 truncate pr-1 text-2xs text-muted-foreground"
            title={target.title}
          >
            {target.title}
          </span>
        </div>
      ) : (
        <div className="flex items-center px-2 pb-1">
          <span
            className="min-w-0 truncate text-xs font-medium text-muted-foreground"
            title={target.title}
          >
            {target.title}
          </span>
        </div>
      )}
      <div className="flex max-h-[40dvh] flex-col gap-0.5 overflow-x-hidden overflow-y-auto md:max-h-72">
        {groups.length === 0 ? (
          <p className="px-2.5 py-3 text-xs text-muted-foreground">
            No actions available.
          </p>
        ) : (
          groups.map((groupBlock, groupIndex) => (
            <Fragment key={groupBlock.group}>
              {groupIndex === 0 ? null : <MenuSeparator />}
              {groupBlock.entries.map((entry) => {
                const { action } = entry;
                const destructive = action.variant === "destructive";
                const disabled = action.disabled === true;
                const hasChoices = action.choices !== undefined;
                const showDetail =
                  !hasChoices &&
                  action.detail !== undefined &&
                  action.detail.length > 0;
                return (
                  <button
                    key={entry.key}
                    type="button"
                    role="menuitem"
                    data-harbor-action-key={entry.key}
                    disabled={disabled}
                    aria-disabled={disabled || undefined}
                    className={cn(
                      rowButtonClass,
                      !showDetail && "items-center",
                      destructive && "text-destructive",
                      disabled && "cursor-not-allowed opacity-55",
                    )}
                    {...STOP_POINTER}
                    onClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      if (disabled) return;
                      if (hasChoices) {
                        setChoiceEntry(entry);
                        return;
                      }
                      void action.run();
                      onClose();
                    }}
                  >
                    <Icon
                      name={action.icon}
                      className={cn(
                        "size-3.5 shrink-0",
                        showDetail && "mt-0.5",
                        destructive
                          ? "text-destructive"
                          : "text-muted-foreground",
                      )}
                      aria-hidden
                    />
                    <span className="flex min-w-0 flex-1 flex-col justify-center">
                      <span className="min-w-0 truncate leading-snug">
                        {action.label}
                      </span>
                      {showDetail ? (
                        <span
                          data-harbor-action-detail=""
                          className="truncate text-2xs leading-tight text-muted-foreground"
                        >
                          {action.detail}
                        </span>
                      ) : null}
                    </span>
                    {hasChoices ? (
                      <Icon
                        name="ChevronRight"
                        className="size-3.5 shrink-0 text-muted-foreground"
                        aria-hidden
                      />
                    ) : null}
                  </button>
                );
              })}
            </Fragment>
          ))
        )}
      </div>
    </div>
  );
}

/**
 * Compact header `[Thread ⋯]` trigger:
 * - On compact mobile viewports (`<= 767px`), renders Harbor's height-capped
 *   `<Menu>` (`48dvh`) wrapping standalone `<ThreadActionDrilldownBody>` with
 *   compact `32px` rows and hoisted `<RenameDialog>` so the action sheet never
 *   expands to full-screen height when 16+ thread actions are present.
 * - On non-compact viewports (narrow desktop split panes / iPad floating menus),
 *   delegates to `<HarborThreadActionsButton>`.
 */
export function CompactThreadActionsButton({
  thread,
  inline,
  label,
  className,
}: {
  readonly thread: HarborThreadMenuSubject;
  readonly inline?: readonly PluginThreadActionsInlineItem[];
  readonly label?: string;
  readonly className?: string;
}) {
  const isCompactViewport = useIsCompactViewport();
  const [open, setOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState<{
    readonly threadId: string;
    readonly currentName: string;
  } | null>(null);
  const threadActions = useThreadActions();

  if (!isCompactViewport) {
    return (
      <HarborThreadActionsButton
        thread={thread}
        inline={inline}
        label={label}
        className={className}
      />
    );
  }

  const resolvedTitle =
    thread.title?.trim() ||
    thread.titleFallback?.trim() ||
    thread.displayTitle?.trim() ||
    "Untitled thread";
  const buttonLabel = label ?? `Actions for ${resolvedTitle}`;
  const inlineKeys = (inline ?? []).map((item) => item.key).join(",");

  return (
    <>
      <Menu
        label={buttonLabel}
        open={open}
        onOpenChange={setOpen}
        trigger={
          <button
            type="button"
            data-bb-icon-button=""
            data-harbor-compact-thread-actions=""
            data-host-thread-menu={thread.id}
            data-inline-keys={inlineKeys}
            aria-label={buttonLabel}
            title={buttonLabel}
            className={cn(
              "inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground active:bg-state-active focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
              className,
            )}
          >
            <Icon name="MoreHorizontal" className="size-[18px]" aria-hidden />
          </button>
        }
      >
        <ThreadActionDrilldownBody
          target={{
            threadId: thread.id,
            title: resolvedTitle,
            returnTo: "level-1",
          }}
          inline={inline}
          touchSized
          onClose={() => setOpen(false)}
          onRequestRename={(threadId, currentName) =>
            setRenameTarget({ threadId, currentName })
          }
        />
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
