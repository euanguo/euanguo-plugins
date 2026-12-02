import {
  type DragEvent,
  memo,
} from "react";
import {
  experimental_useSidebarThreadSplit as useSidebarThreadSplit,
} from "@get-bb/plugin-sdk/app";
import { useThreadActions } from "@/hooks/use-thread-actions";
import { cn } from "@/lib/ui/utils";
import {
  clearDropIndicator,
  parseDraggedFamily,
  setDropIndicator,
} from "@/components/inbox/drop-indicator";
import { DiscCluster } from "@/components/inbox/disc";
import { ThreadRowMenu } from "@/components/inbox/thread-menu-items";
import { useRowReveal } from "@/components/inbox/row-actions";
import { ProviderGlyph } from "@/components/inbox/provider-glyph";
import {
  ParkButton,
  PinButton,
  ThreadLocation,
} from "@/components/inbox/row-controls";
import {
  StatusOrTime,
} from "@/components/inbox/status-slot";
import {
  ChangeCounts,
  HostDeviceBadge,
  InlineProjectChip,
  PullRequestMetadata,
  SubagentBadge,
  WorkspaceConflictBadge,
} from "@/components/inbox/row-metadata";
import { changeCountFor } from "@/lib/ui/workspace-change-counts";
import {
  familyStatusColor,
  FamilyStatusIcon,
  STATE_CHIP_CLASS,
} from "@/components/inbox/family-status";
import { ChildThreadRow } from "@/components/inbox/thread-child-row";
import { ThreadRowLink } from "@/components/inbox/thread-row-link";
import {
  useTreeActions,
  useTreeLiveState,
} from "@/components/inbox/tree-row-handlers-context";
import { Icon } from "@bb-ui/icon";
import { HarborTooltip } from "@/components/ui/tooltip";
import {
  familyStatusPresentation,
  familyTitleClass,
} from "@/lib/domain/family-status";
import {
  threadDisplayTitle,
  type ThreadFamily,
} from "@/lib/domain/inbox";
import {
  BULK_PROTECTION_LABELS,
  bulkEligibility,
  type RootSelectionIntent,
} from "@/lib/domain/thread-management";
import {
  encodeDraggedPinned,
  PINNED_DRAG_TYPE,
} from "@/lib/domain/pinned";
import { resolveSnoozePresets } from "@/lib/domain/lifecycle";
import { useThreadCardModel } from "@/hooks/use-thread-card-model";

export const ThreadCard = memo(function ThreadCard({
  family,
  projectId,
  pinned = false,
  showProject = false,
  inWorktreeGroup = false,
}: {
  family: ThreadFamily;
  projectId: string;
  pinned?: boolean;
  showProject?: boolean;
  inWorktreeGroup?: boolean;
}) {
  const treeActions = useTreeActions();
  const live = useTreeLiveState();
  const actions = useThreadActions();
  const thread = family.root;
  const childThreads = family.children;
  const {
    providerInfoById,
    hostNameById,
    hostsById,
    primaryHostId,
    distinctHostCount,
    projectById,
    onNavigate,
    selectionHintId,
    onToggleRoot,
    preferences,
    reorderEnabled: familyReorderEnabled,
    reorderDisabledReason: familyReorderDisabledReason,
    pinnedReorderEnabled,
    pinnedReorderDisabledReason,
    onReorder,
    onKeyboardMove,
    onPinnedKeyboardMove,
  } = treeActions;
  const {
    activeThreadId,
    activeConflictEnvIds,
    forceExpanded,
    now,
    selectionMode,
    selectedRootIds,
    lifecycle,
    pullRequests,
    workspaceChanges,
  } = live;
  const reorderEnabled = pinned ? pinnedReorderEnabled : familyReorderEnabled;
  const reorderDisabledReason = pinned
    ? pinnedReorderDisabledReason
    : familyReorderDisabledReason;
  const canPark = lifecycle.canPark(thread);
  const selected = selectedRootIds.has(thread.id);
  const eligibility = bulkEligibility(family, activeThreadId);
  const selectionDisabledReason = eligibility.eligible
    ? null
    : BULK_PROTECTION_LABELS[eligibility.reason];
  const envId = thread.environment?.id ?? null;
  const pullRequest =
    envId === null ? null : (pullRequests.get(envId) ?? null);
  const changes =
    envId === null ? null : changeCountFor(workspaceChanges, [envId]);
  const hasConflict = envId !== null && activeConflictEnvIds.has(envId);
  const projectIdentity = projectById?.get(projectId);
  const resolvedHostName =
    thread.host?.name ??
    (thread.host?.id !== undefined ? hostNameById?.get(thread.host.id) : undefined) ??
    null;
  const hostMeta =
    thread.host?.id !== undefined ? (hostsById?.[thread.host.id] ?? null) : null;
  const onSettle = () => lifecycle.settle(thread.id);
  const onSnooze = (until: number) => lifecycle.snooze(thread.id, until);
  const onToggleSelected = (intent: RootSelectionIntent) =>
    onToggleRoot(thread.id, intent);
  const onMoveByKeyboard = (direction: -1 | 1) =>
    pinned
      ? onPinnedKeyboardMove(thread.id, direction)
      : onKeyboardMove(projectId, thread.id, direction);
  const onReorderDragStart = (event: DragEvent<HTMLSpanElement>) => {
    event.dataTransfer.effectAllowed = "move";
    window.addEventListener("dragend", () => clearDropIndicator("family"), {
      once: true,
    });
    if (pinned) {
      event.dataTransfer.setData(PINNED_DRAG_TYPE, encodeDraggedPinned(thread.id));
      return;
    }
    event.dataTransfer.setData(
      "application/x-harbor-family",
      JSON.stringify({ projectId, rootId: thread.id }),
    );
  };
  const onReorderDragOver = (event: DragEvent<HTMLLIElement>) => {
    const expectedType = pinned ? PINNED_DRAG_TYPE : "application/x-harbor-family";
    if (!reorderEnabled || !event.dataTransfer.types.includes(expectedType)) return;
    if (!pinned) {
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
    }
    const bounds = event.currentTarget.getBoundingClientRect();
    setDropIndicator(
      "family",
      event.currentTarget,
      event.clientY < bounds.top + bounds.height / 2 ? "before" : "after",
    );
  };
  const onReorderDrop = (event: DragEvent<HTMLLIElement>) => {
    clearDropIndicator("family");
    if (pinned) return;
    event.preventDefault();
    event.stopPropagation();
    const dragged = parseDraggedFamily(
      event.dataTransfer.getData("application/x-harbor-family"),
    );
    if (dragged === null) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    onReorder({
      sourceProjectId: dragged.projectId,
      sourceRootId: dragged.rootId,
      targetProjectId: projectId,
      targetRootId: thread.id,
      position: event.clientY < bounds.top + bounds.height / 2 ? "before" : "after",
    });
  };
  const title = threadDisplayTitle(thread);
  const reveal = useRowReveal<HTMLDivElement>();
  /**
   * Two different questions, and neither answers the other.
   *
   * `isAvailable` is whether an open-in-split affordance may be drawn at all:
   * false on a compact viewport, when the user has turned splits off, and for a
   * thread the host does not know. `layout` is where this thread sits right now,
   * which is what a tint reads. Gating the affordance on `layout` offered "Open in
   * split" on viewports that cannot split, and withheld it from a thread that
   * could split but is simply not in a pane yet.
   */
  const { isAvailable, layout } = useSidebarThreadSplit(thread.id);
  const model = useThreadCardModel({
    thread,
    childThreads,
    providerInfoById,
    activeThreadId,
    canPark,
    forceExpanded,
    now,
    selectionMode,
    preferences,
    revealRevealed: reveal.revealed,
    hasPullRequest: pullRequest != null,
    changes,
    hasConflict,
    showProjectBadge: showProject && projectIdentity !== undefined,
    inWorktreeGroup,
    primaryHostId,
    distinctHostCount,
  });
  const {
    attachChildListAutoAnimateRef,
    branchLineRenders,
    branches,
    childDisclosureLabel,
    childListId,
    childProviderIds,
    childProviderNames,
    clusterRidesTheTitle,
    expanded,
    familyState,
    hasRootMetadata,
    isRemoteHost,
    rootIsActive,
    rowActionsRevealed,
    showBranchElement,
    showChildrenChip,
    showConflictBadge,
    showCompactInlineLocation,
    showDiffElement,
    showHostBadge,
    showPrElement,
    showProjectChip,
    showProviderElement,
    showRootPin,
    showRootSettleAction,
    showRootSnoozeAction,
    showRootRail,
    showRootTime,
    showSubagentElement,
    toggleChildren,
    waitingForAgents,
  } = model;

  /**
   * Everything a card puts at the end of a line: the pin, the age or the action
   * group, the PR, the children chip, and the provider mark.
   *
   * One cluster, not a rail of its own. bb's card ends its branch line with
   * exactly these, right aligned on the same line as the branch, which leaves
   * the title the full width of the card above it. A second column beside the
   * two lines spent width on a vertical run of glyphs and squeezed the title
   * into whatever was left.
   *
   * At rest, the age keeps only its intrinsic width. Under the pointer, the
   * enabled actions become one in-flow group: the title yields exactly the
   * width they consume, and each target remains a separate hit area.
   */
  const rootTrailingInteractiveClassName = cn(
    "relative z-10 pointer-events-none",
    !selectionMode && "[&_a]:pointer-events-auto [&_button]:pointer-events-auto",
  );
  const childChipStatus = familyStatusPresentation(familyState.kind);
  const childChipLabel = selectionMode
    ? `${childThreads.length} child threads; exit selection mode to ${expanded ? "hide" : "show"}${childProviderNames ? `; providers: ${childProviderNames}` : ""}`
    : childDisclosureLabel;
  const togglePin = () =>
    void actions.setPinned(thread.id, !thread.isPinned);

  const rootActionOrTimeCluster =
    rowActionsRevealed || showRootPin || showRootTime ? (
      <span
        className={cn(
          rootTrailingInteractiveClassName,
          "flex shrink-0 items-center gap-1 whitespace-nowrap",
        )}
      >
        {rowActionsRevealed ? (
          <span
            data-harbor-root-actions=""
            className="flex shrink-0 items-center gap-0.5"
          >
            {showRootPin ? (
              <PinButton
                pinned={thread.isPinned}
                onToggle={togglePin}
                className="mr-0"
              />
            ) : null}
            {showRootSnoozeAction || showRootSettleAction ? (
              <span
                data-harbor-park-actions=""
                className="flex items-center gap-0.5"
              >
                {showRootSnoozeAction ? (
                  <ParkButton
                    tone="snooze"
                    label="Snooze until tomorrow"
                    icon="Clock"
                    onActivate={() => {
                      const tomorrow = resolveSnoozePresets(new Date()).find(
                        (preset) => preset.id === "tomorrow",
                      );
                      if (tomorrow) onSnooze(tomorrow.snoozedUntil);
                    }}
                  />
                ) : null}
                {showRootSettleAction ? (
                  <ParkButton
                    tone="settle"
                    label="Settle thread"
                    icon="Archive"
                    onActivate={onSettle}
                  />
                ) : null}
              </span>
            ) : null}
          </span>
        ) : (
          <>
            {showRootPin ? (
              <PinButton pinned={thread.isPinned} onToggle={togglePin} />
            ) : null}
            {showRootTime ? (
              <span data-harbor-root-time="" className="flex h-4 items-center">
                <StatusOrTime
                  thread={thread}
                  now={now}
                  statusDisplay={preferences.statusDisplay}
                  rowStatusLabel={preferences.rowStatusLabel}
                />
              </span>
            ) : null}
          </>
        )}
      </span>
    ) : null;

  const rootMetadataCluster = hasRootMetadata ? (
    <div
      data-harbor-root-metadata=""
      className={cn(
        rootTrailingInteractiveClassName,
        "flex h-4 min-w-0 shrink-0 items-center gap-1 whitespace-nowrap leading-none",
      )}
    >
      {showDiffElement ? (
        <ChangeCounts
          changes={changes}
          className={clusterRidesTheTitle ? "hidden @[330px]:inline-flex" : undefined}
        />
      ) : null}
      {showPrElement && pullRequest ? (
        <PullRequestMetadata
          pullRequest={pullRequest}
          interactive={!selectionMode}
        />
      ) : null}
      {/*
        Subagents are activity on this thread, not threads under it: the
        child count is a different number, so it is a different badge —
        drawn separately, and ahead of the disclosure that controls those
        children so the two cannot be read as one figure.
      */}
      {showSubagentElement ? (
        <SubagentBadge count={thread.activity.backgroundAgents} />
      ) : null}
      {showChildrenChip ? (
        preferences.rowShowChildThreads === "chip-only" ? (
          <span
            data-harbor-child-status={childChipStatus.kind}
            title={`${childThreads.length} child thread${childThreads.length === 1 ? "" : "s"}`}
            className={STATE_CHIP_CLASS}
            style={{ color: familyStatusColor(childChipStatus) }}
          >
            <DiscCluster threads={childThreads} compact />
            <span className="tabular-nums">{childThreads.length}</span>
            <span className="sr-only">
              {" "}
              child thread{childThreads.length === 1 ? "" : "s"}
            </span>
            {showProviderElement ? (
              <span className="flex items-center -space-x-0.5">
                {childProviderIds.map((providerId) => (
                  <ProviderGlyph
                    key={providerId}
                    providerId={providerId}
                    provider={providerInfoById.get(providerId)}
                    className="size-3"
                    interactive={false}
                  />
                ))}
              </span>
            ) : null}
          </span>
        ) : (
          <HarborTooltip content={childDisclosureLabel}>
            <button
              type="button"
              data-harbor-child-status={childChipStatus.kind}
              aria-label={childChipLabel}
              aria-expanded={expanded}
              aria-controls={childListId}
              disabled={selectionMode}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                toggleChildren();
              }}
              className={cn(
                STATE_CHIP_CLASS,
                "relative cursor-pointer outline-none",
                "pointer-events-auto transition-colors duration-150 ease-out hover:bg-current/20 focus-visible:ring-1 focus-visible:ring-ring motion-reduce:transition-none",
                selectionMode && "pointer-events-none opacity-40",
              )}
              style={{ color: familyStatusColor(childChipStatus) }}
            >
              <DiscCluster threads={childThreads} compact />
              <span className="tabular-nums">{childThreads.length}</span>
              {showProviderElement ? (
                <span className="flex items-center -space-x-0.5">
                  {childProviderIds.map((providerId) => (
                    <ProviderGlyph
                      key={providerId}
                      providerId={providerId}
                      provider={providerInfoById.get(providerId)}
                      className="size-3"
                      interactive={false}
                    />
                  ))}
                </span>
              ) : null}
              <Icon
                name="ChevronDown"
                className={cn(
                  "size-3 transition-transform duration-150 ease-out motion-reduce:transition-none",
                  expanded && "rotate-180",
                )}
                aria-hidden
              />
            </button>
          </HarborTooltip>
        )
      ) : showProviderElement ? (
        <ProviderGlyph
          providerId={thread.providerId}
          provider={providerInfoById.get(thread.providerId)}
          className="size-3 opacity-75"
        />
      ) : null}
    </div>
  ) : null;

  const compactTrailingCluster = showRootRail ? (
    <span className="ml-auto flex min-w-0 shrink items-center justify-end gap-1">
      {showCompactInlineLocation ? (
        <span
          className={cn(
            "min-w-0 shrink items-center gap-1 overflow-hidden",
            showChildrenChip ? "hidden @[340px]:flex" : "flex",
          )}
        >
          {showProjectChip && projectIdentity !== undefined ? (
            <InlineProjectChip
              name={projectIdentity.name}
              color={projectIdentity.color}
              iconSrc={projectIdentity.icon?.src}
            />
          ) : null}
          {showBranchElement && thread.environment?.branchName ? (
            <span
              title={`Branch: ${thread.environment.branchName}`}
              className="hidden max-w-[5rem] truncate rounded bg-muted/50 px-1 font-mono text-2xs text-muted-foreground @[330px]:inline-block"
            >
              {thread.environment.branchName}
            </span>
          ) : null}
          {showConflictBadge ? <WorkspaceConflictBadge /> : null}
          {showHostBadge && resolvedHostName !== null ? (
            <HostDeviceBadge
              hostName={resolvedHostName}
              hostMeta={hostMeta}
              remote={isRemoteHost}
              compact={showBranchElement}
            />
          ) : null}
        </span>
      ) : null}
      {rootMetadataCluster}
      {rootActionOrTimeCluster}
    </span>
  ) : null;

  const detailLeftInsetClass = selectionMode
    ? "pl-5"
    : preferences.statusDisplay !== "off"
      ? "pl-6"
      : "pl-0";

  return (
    <ThreadRowMenu
      thread={thread}
      expanded={expanded}
      childCount={childThreads.length}
      canToggleChildren={childThreads.length > 0}
      onToggleChildren={toggleChildren}
      onSettle={onSettle}
      onSnooze={onSnooze}
      canPark={canPark}
      splitAvailable={isAvailable}
    >
      <li
        className="list-none"
        data-harbor-family={thread.id}
        onDragOver={onReorderDragOver}
        onDrop={onReorderDrop}
      >
        {/* One card, no box around it: the row is a tint that moves with
            hover and with being open, the way bb's own list does it. An
            outlined family box on top of a row that also tints read as two
            nested panels. */}
        <div
          ref={reveal.ref}
          data-harbor-root-card=""
          {...reveal.handlers}
          className={cn(
            "group/root @container relative flex min-w-0 flex-col justify-center overflow-hidden rounded-md pl-1.5 pr-2 transition-colors duration-150 ease-out motion-reduce:transition-none",
            clusterRidesTheTitle ? "min-h-6.5 py-0.5" : "min-h-[2.625rem] py-1",
            rootIsActive
              ? "bg-sidebar-accent"
              : "hover:bg-sidebar-accent/60",
            // A thread open in another pane gets a weaker tint than the active
            // row, so the two states stay distinguishable.
            !rootIsActive && layout !== null && "bg-sidebar-accent/30",
          )}
        >
          {selectionMode ? (
            <button
              type="button"
              data-harbor-selection-target={thread.id}
              aria-label={
                selectionDisabledReason === null
                  ? `${selected ? "Deselect" : "Select"} ${title}`
                  : `${title} cannot be selected: ${selectionDisabledReason}`
              }
              aria-pressed={
                selectionDisabledReason === null ? selected : undefined
              }
              aria-describedby={
                selectionDisabledReason === null ? selectionHintId : undefined
              }
              title={
                selectionDisabledReason ?? "Shift+click to select a range"
              }
              disabled={selectionDisabledReason !== null}
              onClick={(event) => {
                onToggleSelected({
                  selected: !selected,
                  shiftKey: event.shiftKey,
                });
              }}
              className={cn(
                "absolute inset-0 rounded-lg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                selectionDisabledReason === null
                  ? "cursor-pointer"
                  : "cursor-not-allowed",
              )}
            />
          ) : (
            // The shortcut/split contract requires an anchor, while the
            // controls remain sibling buttons above it.
            <ThreadRowLink
              thread={thread}
              active={rootIsActive}
              onNavigate={onNavigate}
              ariaLabel={title}
              className="rounded-lg"
            />
          )}

          <div
            data-harbor-root-title-row=""
            className="pointer-events-none relative flex min-h-5 min-w-0 items-center gap-1"
          >
            {selectionMode ? (
              <input
                type="checkbox"
                checked={selected}
                data-harbor-select-root={thread.id}
                aria-label={
                  selectionDisabledReason === null
                    ? `${selected ? "Deselect" : "Select"} ${title}`
                    : `${title} cannot be selected: ${selectionDisabledReason}`
                }
                aria-describedby={
                  selectionDisabledReason === null ? selectionHintId : undefined
                }
                title={
                  selectionDisabledReason ?? "Shift+click to select a range"
                }
                disabled={selectionDisabledReason !== null}
                onClick={(event) => {
                  event.stopPropagation();
                }}
                onChange={(event) => {
                  onToggleSelected({
                    selected: event.currentTarget.checked,
                    shiftKey:
                      "shiftKey" in event.nativeEvent &&
                      event.nativeEvent.shiftKey === true,
                  });
                }}
                className={cn(
                  "pointer-events-auto relative z-10 size-4 shrink-0 cursor-pointer rounded border accent-primary transition-colors duration-150 ease-out motion-reduce:transition-none",
                  "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                  selectionDisabledReason !== null &&
                    "cursor-not-allowed opacity-35",
                )}
              />
            ) : (
              <FamilyStatusIcon
                status={familyState}
                variant={preferences.statusDisplay}
                draggable={reorderEnabled}
                reorderHelp={
                  reorderEnabled
                    ? "Drag this status marker to reorder. Press Alt+Up or Alt+Down to move the family."
                    : (reorderDisabledReason ?? "Reordering is unavailable.")
                }
                onDragStart={(event) => {
                  event.stopPropagation();
                  if (!reorderEnabled) {
                    event.preventDefault();
                    return;
                  }
                  onReorderDragStart(event);
                }}
                onKeyDown={(event) => {
                  if (!event.altKey) return;
                  if (event.key === "ArrowUp" || event.key === "ArrowDown") {
                    event.preventDefault();
                    event.stopPropagation();
                    onMoveByKeyboard(event.key === "ArrowUp" ? -1 : 1);
                  }
                }}
              />
            )}
            <span
              title={title}
              className={cn(
                "min-w-0 flex-1 truncate text-sm",
                familyTitleClass(familyState.kind),
                clusterRidesTheTitle && "min-w-[38%]",
              )}
            >
              {title}
            </span>
            {clusterRidesTheTitle
              ? compactTrailingCluster
              : rootActionOrTimeCluster}
          </div>

          {branchLineRenders ? (
            <div
              data-harbor-root-detail-row=""
              className={cn(
                "pointer-events-none relative mt-0.5 flex h-4 min-w-0 items-center justify-between gap-2 overflow-hidden text-2xs",
                detailLeftInsetClass,
                familyState.receded
                  ? "text-muted-foreground/55"
                  : "text-muted-foreground",
              )}
            >
              <span className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
                {showProjectChip && projectIdentity !== undefined ? (
                  <InlineProjectChip
                    name={projectIdentity.name}
                    color={projectIdentity.color}
                    iconSrc={projectIdentity.icon?.src}
                  />
                ) : null}
                <ThreadLocation
                  thread={thread}
                  showBranch={showBranchElement}
                  showHost={showHostBadge}
                  hostMeta={hostMeta}
                  remoteHost={isRemoteHost}
                  conflict={showConflictBadge}
                />
              </span>
              {rootMetadataCluster}
            </div>
          ) : null}

        </div>

        {/*
          The list stays mounted and its rows come and go inside it, so the
          disclosure plays the same per-row entry and exit a loaded page does.
          The connector line and its padding belong to the expanded state: on
          a zero-height list they would paint a stub of border under the row.
        */}
          <ul
            id={childListId}
            ref={attachChildListAutoAnimateRef}
            aria-label={`Agents for ${title}`}
            className={cn(
              "ml-3 transition-colors duration-150 ease-out motion-reduce:transition-none sm:ml-[14px]",
              expanded && "border-l-[1.5px] pb-0.5 pl-2 sm:pl-3",
              expanded &&
                (waitingForAgents
                  ? "border-current"
                  : "border-sidebar-border"),
            )}
            style={
              expanded && waitingForAgents
                ? { borderColor: "var(--harbor-status-working)" }
                : undefined
            }
          >
            {expanded
              ? branches.map((branch) => (
                  <ChildThreadRow
                    key={branch.thread.id}
                    thread={branch.thread}
                    branches={branch.children}
                    provider={providerInfoById.get(branch.thread.providerId)}
                    providerInfoById={providerInfoById}
                    activeThreadId={activeThreadId}
                    isActive={branch.thread.id === activeThreadId}
                    onNavigate={onNavigate}
                    now={now}
                    preferences={preferences}
                  />
                ))
              : null}
          </ul>
      </li>
    </ThreadRowMenu>
  );
});
