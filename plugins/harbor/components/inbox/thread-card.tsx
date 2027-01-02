import { type DragEvent, memo, useEffect, useRef, useState } from "react";
import { experimental_useSidebarThreadSplit as useSidebarThreadSplit } from "@get-bb/plugin-sdk/app";
import { Checkbox } from "@bb-ui/checkbox";
import { Icon } from "@bb-ui/icon";
import {
  CAPTAIN_CREW_DRAG_TYPE,
  canAcceptCaptainDrop,
  clearActiveCaptainDragSource,
  encodeDraggedCaptainCrew,
  formatCaptainRowBadgeLabel,
  getActiveCaptainDragSource,
  hasDataTransferType,
  parseDraggedCaptainCrew,
  resolveCaptainCardDropZone,
  resolveCaptainDragIds,
  resolveCaptainDropZone,
  setActiveCaptainDragSource,
} from "@/components/inbox/captain-row-helpers";
import { DiscCluster } from "@/components/inbox/disc";
import {
  clearDropIndicator,
  parseDraggedFamily,
  setDropIndicator,
} from "@/components/inbox/drop-indicator";
import {
  FamilyStatusIcon,
  STATE_CHIP_CLASS,
  familyStatusColor,
} from "@/components/inbox/family-status";
import { ProviderGlyph, type ProviderGlyphInfo } from "@/components/inbox/provider-glyph";
import { useRowReveal } from "@/components/inbox/row-actions";
import { ParkButton, PinButton } from "@/components/inbox/row-controls";
import {
  ChangeCounts,
  HostDeviceBadge,
  InlineProjectChip,
  PullRequestMetadata,
  SubagentBadge,
  WorkspaceConflictBadge,
} from "@/components/inbox/row-metadata";
import { StatusOrTime } from "@/components/inbox/status-slot";
import { ChildThreadRow } from "@/components/inbox/thread-child-row";
import { ThreadRowMenu } from "@/components/inbox/thread-menu-items";
import { isBotThread } from "@/lib/domain/bots";
import { ThreadRowLines, type ThreadRowTokenSlots } from "@/components/inbox/thread-row-lines";
import { ThreadRowLink } from "@/components/inbox/thread-row-link";
import { useTreeActions, useTreeLiveState } from "@/components/inbox/tree-row-handlers-context";
import { HarborTooltip } from "@/components/ui/tooltip";
import { useThreadActions } from "@/hooks/use-thread-actions";
import { useThreadCardModel } from "@/hooks/use-thread-card-model";
import { familyStatusPresentation, familyTitleClass } from "@/lib/domain/family-status";
import { type ThreadFamily, threadDisplayTitle } from "@/lib/domain/inbox";
import { resolveSnoozePresets } from "@/lib/domain/lifecycle";
import { PINNED_DRAG_TYPE, encodeDraggedPinned } from "@/lib/domain/pinned";
import {
  BULK_PROTECTION_LABELS,
  type RootSelectionIntent,
  bulkEligibility,
} from "@/lib/domain/thread-management";
import { threadEnvironmentIds } from "@/lib/domain/workspace";
import { cn } from "@/lib/ui/utils";
import { changeCountFor } from "@/lib/ui/workspace-change-counts";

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
  const selectionShiftKeyRef = useRef(false);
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
  const reorderDisabledReason = pinned ? pinnedReorderDisabledReason : familyReorderDisabledReason;
  const canPark = lifecycle.canPark(thread);
  const selected = selectedRootIds.has(thread.id);
  const eligibility = bulkEligibility(family, activeThreadId);
  const selectionDisabledReason = eligibility.eligible
    ? null
    : BULK_PROTECTION_LABELS[eligibility.reason];
  const envIds = threadEnvironmentIds(thread);
  const pullRequest =
    envIds.map((id) => pullRequests.get(id)).find((pr) => pr !== undefined) ?? null;
  const changes = envIds.length === 0 ? null : changeCountFor(workspaceChanges, envIds);
  const hasConflict = envIds.some((id) => activeConflictEnvIds.has(id));
  const [isDragging, setIsDragging] = useState(false);
  const [captainDropTarget, setCaptainDropTarget] = useState(false);
  const captain = treeActions.captain;
  const captainEnabled = captain?.enabled === true;
  const captainTarget = captainEnabled ? captain.captainOfThread(thread.id) : undefined;
  const isCaptainRow = captainTarget !== undefined;
  const memberInfo = captainEnabled ? captain.memberOfThread(thread.id) : undefined;
  const adoptedCaptainInfo = memberInfo?.origin === "adopted" ? memberInfo : null;
  const captainDragEnabled =
    captainEnabled &&
    captain.activeCaptains.length > 0 &&
    !thread.isArchived &&
    !isCaptainRow &&
    memberInfo === undefined;
  const writeCaptainDragPayload = (event: DragEvent<HTMLElement>) => {
    if (!captainDragEnabled || !captain) return;
    const crewIds = resolveCaptainDragIds({
      threadId: thread.id,
      selectionMode,
      selectedRootIds,
      isCaptainThread: (id) => captain.captainOfThread(id) !== undefined,
      isMemberThread: (id) => captain.memberOfThread(id) !== undefined,
    });
    if (crewIds.length === 0) return;
    event.dataTransfer.setData(CAPTAIN_CREW_DRAG_TYPE, encodeDraggedCaptainCrew(crewIds));
    setActiveCaptainDragSource(crewIds);
  };
  const projectIdentity = projectById?.get(projectId);
  const resolvedHostName =
    thread.host?.name ??
    (thread.host?.id !== undefined ? hostNameById?.get(thread.host.id) : undefined) ??
    null;
  const hostMeta = thread.host?.id !== undefined ? (hostsById?.[thread.host.id] ?? null) : null;
  const onSettle = () => lifecycle.settle(thread.id);
  const onSnooze = (until: number) => lifecycle.snooze(thread.id, until);
  const onToggleSelected = (intent: RootSelectionIntent) => onToggleRoot(thread.id, intent);
  const onMoveByKeyboard = (direction: -1 | 1) =>
    pinned
      ? onPinnedKeyboardMove(thread.id, direction)
      : onKeyboardMove(projectId, thread.id, direction);
  const onReorderDragStart = (event: DragEvent<HTMLSpanElement>) => {
    setIsDragging(true);
    event.dataTransfer.effectAllowed = "move";
    window.addEventListener(
      "dragend",
      () => {
        setIsDragging(false);
        setCaptainDropTarget(false);
        clearActiveCaptainDragSource();
        clearDropIndicator("family");
      },
      {
        once: true,
      },
    );
    writeCaptainDragPayload(event);
    if (!reorderEnabled) return;
    if (pinned) {
      event.dataTransfer.setData(PINNED_DRAG_TYPE, encodeDraggedPinned(thread.id));
      return;
    }
    event.dataTransfer.setData(
      "application/x-harbor-family",
      JSON.stringify({ projectId, rootId: thread.id }),
    );
  };
  const onRowDragStart = (event: DragEvent<HTMLLIElement>) => {
    if (!captainDragEnabled) return;
    const rootCardEl = reveal.ref.current;
    if (
      rootCardEl === null ||
      !(event.target instanceof Element) ||
      event.target.closest("[data-harbor-root-card]") !== rootCardEl
    ) {
      return;
    }
    if (hasDataTransferType(event.dataTransfer.types, CAPTAIN_CREW_DRAG_TYPE)) return;
    writeCaptainDragPayload(event);
    window.addEventListener(
      "dragend",
      () => {
        setCaptainDropTarget(false);
        clearActiveCaptainDragSource();
      },
      { once: true },
    );
  };
  useEffect(() => {
    if (!captainDropTarget) return;
    const clear = () => setCaptainDropTarget(false);
    window.addEventListener("dragend", clear, { once: true });
    window.addEventListener("drop", clear, { once: true });
    return () => {
      window.removeEventListener("dragend", clear);
      window.removeEventListener("drop", clear);
    };
  }, [captainDropTarget]);
  const resolveRowZones = (event: DragEvent<HTMLLIElement>) => {
    const rootCardEl = reveal.ref.current;
    const inRootCard =
      rootCardEl !== null &&
      event.target instanceof Node &&
      rootCardEl.contains(event.target);
    const rowRect = event.currentTarget.getBoundingClientRect();
    const captainZone = isCaptainRow
      ? resolveCaptainCardDropZone({
          isCaptainTarget: true,
          inRootCard,
          rootCardRect: rootCardEl?.getBoundingClientRect() ?? null,
          rowRect,
          clientY: event.clientY,
        })
      : null;
    const reorderZone =
      captainZone === "before" || captainZone === "after"
        ? captainZone
        : resolveCaptainDropZone(rowRect, event.clientY, false);
    return { captainZone, reorderZone };
  };
  const onReorderDragOver = (event: DragEvent<HTMLLIElement>) => {
    const types = event.dataTransfer.types;
    const expectedType = pinned ? PINNED_DRAG_TYPE : "application/x-harbor-family";
    const { captainZone, reorderZone } = resolveRowZones(event);
    if (captainEnabled && isCaptainRow && captainZone === "adopt") {
      const sourceIds = getActiveCaptainDragSource();
      const allIneligible =
        sourceIds?.every(
          (id) =>
            id === thread.id ||
            captain?.captainOfThread(id) !== undefined ||
            captain?.memberOfThread(id) !== undefined,
        ) ?? false;
      if (canAcceptCaptainDrop(types, isCaptainRow, allIneligible)) {
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = "move";
        clearDropIndicator("family");
        if (!captainDropTarget) setCaptainDropTarget(true);
        return;
      }
    }
    if (captainDropTarget) setCaptainDropTarget(false);
    if (!reorderEnabled || !hasDataTransferType(types, expectedType)) return;
    if (!pinned) {
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
    }
    setDropIndicator("family", event.currentTarget, reorderZone === "before" ? "before" : "after");
  };
  const onReorderDragLeave = (event: DragEvent<HTMLLIElement>) => {
    if (
      captainDropTarget &&
      !(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))
    ) {
      setCaptainDropTarget(false);
    }
  };
  const onReorderDrop = (event: DragEvent<HTMLLIElement>) => {
    clearDropIndicator("family");
    setCaptainDropTarget(false);
    clearActiveCaptainDragSource();
    const { captainZone, reorderZone } = resolveRowZones(event);
    if (
      captainEnabled &&
      isCaptainRow &&
      captainZone === "adopt" &&
      hasDataTransferType(event.dataTransfer.types, CAPTAIN_CREW_DRAG_TYPE)
    ) {
      const draggedIds = parseDraggedCaptainCrew(
        event.dataTransfer.getData(CAPTAIN_CREW_DRAG_TYPE),
      );
      if (draggedIds !== null && captain) {
        const eligibleIds = draggedIds.filter(
          (id) =>
            id !== thread.id &&
            captain.captainOfThread(id) === undefined &&
            captain.memberOfThread(id) === undefined,
        );
        if (eligibleIds.length > 0) {
          event.preventDefault();
          event.stopPropagation();
          captain.onAdoptToCaptain(thread.id, eligibleIds);
        }
      }
      return;
    }
    if (pinned) return;
    if (!hasDataTransferType(event.dataTransfer.types, "application/x-harbor-family")) return;
    event.preventDefault();
    event.stopPropagation();
    const dragged = parseDraggedFamily(event.dataTransfer.getData("application/x-harbor-family"));
    if (dragged === null) return;
    onReorder({
      sourceProjectId: dragged.projectId,
      sourceRootId: dragged.rootId,
      targetProjectId: projectId,
      targetRootId: thread.id,
      position: reorderZone === "before" ? "before" : "after",
    });
  };

  const title = threadDisplayTitle(thread);
  const reveal = useRowReveal<HTMLDivElement>();
  const { layout } = useSidebarThreadSplit(thread.id);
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
    branchCompact,
    branches,
    childDisclosureLabel,
    childListId,
    childProviderIds,
    childProviderNames,
    childrenMode,
    compactHostBadge,
    compactRow,
    expanded,
    familyState,
    isRemoteHost,
    rootIsActive,
    rowActionsRevealed,
    rowStatusLabel,
    showBranchElement,
    showChildrenChip,
    showConflictBadge,
    showDiffElement,
    showHostBadge,
    showPrElement,
    showProjectChip,
    showProviderElement,
    showRootPin,
    showRootSettleAction,
    showRootSnoozeAction,
    showRootTime,
    showSubagentElement,
    statusDisplay,
    titleWrap,
    toggleChildren,
    waitingForAgents,
  } = model;

  const interactiveTokenClass = cn(
    "relative z-10 pointer-events-none",
    !selectionMode && "[&_a]:pointer-events-auto [&_button]:pointer-events-auto",
  );
  const childChipStatus = familyStatusPresentation(familyState.kind);
  const childChipLabel = selectionMode
    ? `${childThreads.length} child threads; exit selection mode to ${expanded ? "hide" : "show"}${childProviderNames ? `; providers: ${childProviderNames}` : ""}`
    : childDisclosureLabel;
  const togglePin = () => void actions.setPinned(thread.id, !thread.isPinned);

  const actionsOverlay = rowActionsRevealed ? (
    <span
      data-harbor-root-actions=""
      className={cn(interactiveTokenClass, "flex shrink-0 items-center gap-0.5 whitespace-nowrap")}
    >
      {!showRootPin ? null : (
        <PinButton pinned={thread.isPinned} onToggle={togglePin} className="mr-0" />
      )}
      {showRootSnoozeAction || showRootSettleAction ? (
        <span data-harbor-park-actions="" className="flex items-center gap-0.5">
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
            <ParkButton tone="settle" label="Settle thread" icon="Archive" onActivate={onSettle} />
          ) : null}
        </span>
      ) : null}
    </span>
  ) : null;

  const isWorktree =
    thread.environment?.isWorktree === true ||
    thread.environment?.workspaceDisplayKind === "managed-worktree" ||
    thread.environment?.workspaceDisplayKind === "unmanaged-worktree";
  const branchName = thread.environment?.branchName ?? null;
  const linkedFeature = (() => {
    const info = treeActions.threadFeatureLink?.(thread) ?? null;
    return info?.kind === "linked" ? info : null;
  })();
  const isBot = isBotThread(thread);
  const botAvatar = isBot ? (
    <ProviderGlyph
      threadId={thread.id}
      providerId={thread.providerId}
      provider={providerInfoById.get(thread.providerId)}
      interactive={false}
      className="size-4 shrink-0"
      iconClassName="size-4"
    />
  ) : null;
  const botStatusOnAvatar =
    isBot &&
    preferences.botStatusDisplay === "badge" &&
    !selectionMode &&
    statusDisplay !== "off";
  const titleBotAvatar = botStatusOnAvatar ? null : botAvatar;

  const statusDraggable = reorderEnabled || captainDragEnabled;
  const slots: ThreadRowTokenSlots = {
    status: selectionMode ? null : (
      <FamilyStatusIcon
        status={familyState}
        variant={statusDisplay}
        avatar={botStatusOnAvatar ? botAvatar : undefined}
        draggable={statusDraggable}
        reorderHelp={
          reorderEnabled
            ? "Drag this status marker to reorder. Press Alt+Up or Alt+Down to move the family."
            : captainDragEnabled
              ? "Drag to hand off this thread to a Captain."
              : (reorderDisabledReason ?? "Reordering is unavailable.")
        }
        onClick={(event) => {
          actions.open(thread.id, { split: event.metaKey || event.ctrlKey });
          onNavigate();
        }}
        onDragStart={(event) => {
          event.stopPropagation();
          if (!statusDraggable) {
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
    ),
    pin:
      showRootPin && !rowActionsRevealed ? (
        <span className={interactiveTokenClass}>
          <PinButton pinned={thread.isPinned} onToggle={togglePin} />
        </span>
      ) : null,
    title:
      linkedFeature === null &&
      titleBotAvatar === null &&
      captainTarget === undefined &&
      adoptedCaptainInfo === null ? (
        <span
          title={title}
          className={cn(
            "block text-sm",
            titleWrap ? "line-clamp-2 break-words leading-snug" : "truncate",
            familyTitleClass(familyState.kind),
          )}
        >
          {title}
        </span>
      ) : (
        <span className="flex min-w-0 items-center gap-1.5">
          {titleBotAvatar}
          <span
            title={title}
            className={cn(
              "min-w-0 flex-1 text-sm",
              titleWrap ? "line-clamp-2 break-words leading-snug" : "truncate",
              familyTitleClass(familyState.kind),
            )}
          >
            {title}
          </span>
          {captainTarget === undefined ? null : (
            <span
              data-harbor-captain-badge={captainTarget.state}
              title={captainTarget.statusText ?? formatCaptainRowBadgeLabel(captainTarget)}
              className="harbor-captain-badge inline-flex shrink-0 items-center gap-0.5 rounded-full border px-1.5 py-0 text-[10px] font-medium tabular-nums"
            >
              <Icon name="Compass" className="size-2.5 shrink-0" aria-hidden />
              <span>{formatCaptainRowBadgeLabel(captainTarget)}</span>
            </span>
          )}
          {adoptedCaptainInfo === null ? null : (
            <span
              data-harbor-captain-crew="adopted"
              title={`Adopted crew of Captain "${adoptedCaptainInfo.captainTitle}"`}
              className="inline-flex max-w-[7rem] shrink-0 items-center gap-0.5 rounded-full border border-border/70 bg-muted/60 px-1.5 py-0 text-[10px] font-medium text-muted-foreground"
            >
              <Icon name="Compass" className="size-2.5 shrink-0 opacity-75" aria-hidden />
              <span className="truncate">Captain · {adoptedCaptainInfo.captainTitle}</span>
            </span>
          )}
          {linkedFeature === null ? null : (
            <button
              type="button"
              data-harbor-linked-feature={linkedFeature.id}
              title={`Linked to Feature "${linkedFeature.name}" — open Feature Hub`}
              disabled={selectionMode}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                treeActions.onOpenFeatureHub?.(linkedFeature.id, "threads");
              }}
              className={cn(
                interactiveTokenClass,
                "inline-flex max-w-[6.5rem] shrink-0 cursor-pointer items-center gap-0.5 rounded-full border border-border/70 bg-muted/60 px-1.5 py-0 text-[10px] font-medium text-muted-foreground transition-colors hover:border-foreground/30 hover:bg-state-hover hover:text-foreground",
                selectionMode && "pointer-events-none opacity-40",
              )}
            >
              <Icon name="Layers" className="size-2.5 shrink-0" aria-hidden />
              <span className="truncate">{linkedFeature.name}</span>
            </button>
          )}
        </span>
      ),
    time: showRootTime ? (
      <span data-harbor-root-time="" className="flex h-4 shrink-0 items-center whitespace-nowrap">
        <StatusOrTime
          thread={thread}
          now={now}
          statusDisplay={statusDisplay}
          rowStatusLabel={rowStatusLabel}
        />
      </span>
    ) : null,
    project:
      showProjectChip && projectIdentity !== undefined ? (
        <InlineProjectChip
          name={projectIdentity.name}
          color={projectIdentity.color}
          iconSrc={projectIdentity.icon?.src}
        />
      ) : null,
    branch:
      showBranchElement && branchName !== null ? (
        branchCompact ? (
          <span
            title={`Branch: ${branchName}`}
            className="inline-flex shrink-0 items-center text-muted-foreground/75"
          >
            <Icon
              name={isWorktree ? "FolderGit" : "GitBranch"}
              aria-label={`Branch: ${branchName}`}
              className="size-3 shrink-0"
            />
          </span>
        ) : (
          <span
            title={`Branch: ${branchName}`}
            className="inline-flex min-w-0 max-w-[9rem] items-center gap-1 truncate text-2xs text-muted-foreground"
          >
            <Icon
              name={isWorktree ? "FolderGit" : "GitBranch"}
              aria-label={isWorktree ? "Worktree branch" : "Branch"}
              className="size-3 shrink-0 text-muted-foreground/60"
            />
            <span className="truncate font-mono">{branchName}</span>
          </span>
        )
      ) : null,
    conflict: showConflictBadge ? <WorkspaceConflictBadge /> : null,
    host:
      showHostBadge && resolvedHostName !== null ? (
        <HostDeviceBadge
          hostName={resolvedHostName}
          hostMeta={hostMeta}
          hostIcon={thread.host?.experimental_icon}
          remote={isRemoteHost}
          compact={compactHostBadge}
        />
      ) : null,
    diff: showDiffElement ? (
      <ChangeCounts changes={changes} mode={preferences.diffDisplayMode} />
    ) : null,
    pullRequest:
      showPrElement && pullRequest !== null ? (
        <span className={interactiveTokenClass}>
          <PullRequestMetadata pullRequest={pullRequest} interactive={!selectionMode} />
        </span>
      ) : null,
    subagents: showSubagentElement ? (
      <SubagentBadge count={thread.activity.backgroundAgents} />
    ) : null,
    children: showChildrenChip ? (
      childrenMode === "chip-only" ? (
        <span
          data-harbor-child-status={childChipStatus.kind}
          title={`${childThreads.length} child thread${childThreads.length === 1 ? "" : "s"}`}
          className={STATE_CHIP_CLASS}
          style={{ color: familyStatusColor(childChipStatus) }}
        >
          <DiscCluster threads={childThreads} compact />
          <span className="tabular-nums">{childThreads.length}</span>
          <span className="sr-only"> child thread{childThreads.length === 1 ? "" : "s"}</span>
          {showProviderElement ? (
            <ChildProviderCluster
              providerIds={childProviderIds}
              providerInfoById={providerInfoById}
            />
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
              interactiveTokenClass,
              "relative cursor-pointer outline-none",
              "pointer-events-auto transition-colors duration-150 ease-out hover:bg-current/20 focus-visible:ring-1 focus-visible:ring-ring motion-reduce:transition-none",
              selectionMode && "pointer-events-none opacity-40",
            )}
            style={{ color: familyStatusColor(childChipStatus) }}
          >
            <DiscCluster threads={childThreads} compact />
            <span className="tabular-nums">{childThreads.length}</span>
            {showProviderElement ? (
              <ChildProviderCluster
                providerIds={childProviderIds}
                providerInfoById={providerInfoById}
              />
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
    ) : null,
    provider:
      showProviderElement && !showChildrenChip && !isBot ? (
        <ProviderGlyph
          threadId={thread.id}
          providerId={thread.providerId}
          provider={providerInfoById.get(thread.providerId)}
          className="size-3 opacity-75"
        />
      ) : null,
  };

  const selectionCheckbox = selectionMode ? (
    <HarborTooltip content={selectionDisabledReason ?? "Shift+click to select a range"}>
      <span className="pointer-events-auto relative z-10 inline-flex shrink-0">
        <Checkbox
          checked={selected}
          data-harbor-select-root={thread.id}
          aria-label={
            selectionDisabledReason === null
              ? `${selected ? "Deselect" : "Select"} ${title}`
              : `${title} cannot be selected: ${selectionDisabledReason}`
          }
          aria-describedby={selectionDisabledReason === null ? selectionHintId : undefined}
          disabled={selectionDisabledReason !== null}
          onPointerDown={(event) => {
            selectionShiftKeyRef.current = event.shiftKey;
            event.stopPropagation();
          }}
          onClick={(event) => {
            selectionShiftKeyRef.current = event.shiftKey;
            event.stopPropagation();
          }}
          onKeyDown={(event) => {
            selectionShiftKeyRef.current = event.shiftKey;
          }}
          onCheckedChange={(checked) => {
            const shiftKey = selectionShiftKeyRef.current;
            selectionShiftKeyRef.current = false;
            onToggleSelected({
              selected: checked === true,
              shiftKey,
            });
          }}
          className={cn(
            "size-4 cursor-pointer transition-colors duration-150 ease-out motion-reduce:transition-none",
            selectionDisabledReason !== null && "cursor-not-allowed opacity-35",
          )}
        />
      </span>
    </HarborTooltip>
  ) : undefined;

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
      dragging={isDragging}
      bulkThreadIds={
        selectionMode && selected && selectedRootIds.size >= 2
          ? [...selectedRootIds]
          : undefined
      }
    >
      <li
        className="list-none"
        data-harbor-family={thread.id}
        data-captain-drop-target={captainDropTarget ? "true" : undefined}
        onDragStart={onRowDragStart}
        onDragOver={onReorderDragOver}
        onDragLeave={onReorderDragLeave}
        onDrop={onReorderDrop}
      >
        <div
          ref={reveal.ref}
          data-harbor-root-card=""
          {...reveal.handlers}
          className={cn(
            "group/root @container relative flex min-w-0 flex-col justify-center overflow-hidden rounded-md pl-1.5 pr-2 transition-colors duration-150 ease-out motion-reduce:transition-none",
            compactRow ? "min-h-6.5 py-0.5" : "min-h-[2.625rem] py-1",
            rootIsActive ? "bg-sidebar-accent" : "hover:bg-sidebar-accent/60",
            !rootIsActive && layout !== null && "bg-sidebar-accent/30",
            captainDropTarget && "harbor-captain-drop",
          )}
        >
          {selectionMode ? (
            <button
              type="button"
              draggable={captainDragEnabled && selected}
              data-harbor-selection-target={thread.id}
              aria-label={
                selectionDisabledReason === null
                  ? `${selected ? "Deselect" : "Select"} ${title}`
                  : `${title} cannot be selected: ${selectionDisabledReason}`
              }
              aria-pressed={selectionDisabledReason === null ? selected : undefined}
              aria-describedby={selectionDisabledReason === null ? selectionHintId : undefined}
              title={selectionDisabledReason ?? "Shift+click to select a range"}
              disabled={selectionDisabledReason !== null}
              onClick={(event) => {
                onToggleSelected({
                  selected: !selected,
                  shiftKey: event.shiftKey,
                });
              }}
              className={cn(
                "absolute inset-0 z-[1] rounded-lg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                selectionDisabledReason === null ? "cursor-pointer" : "cursor-not-allowed",
              )}
            />
          ) : (
            <ThreadRowLink
              thread={thread}
              active={rootIsActive}
              onNavigate={onNavigate}
              ariaLabel={title}
              className="rounded-lg"
            />
          )}

          <ThreadRowLines
            layout={preferences.sidebarRowLayout}
            slots={slots}
            leadingSlot={selectionCheckbox}
            actionsOverlay={actionsOverlay}
            hoverActionsRevealed={rowActionsRevealed}
            receded={familyState.receded}
          />
        </div>

        <ul
          id={childListId}
          ref={attachChildListAutoAnimateRef}
          aria-label={`Agents for ${title}`}
          className={cn(
            "ml-3 transition-colors duration-150 ease-out motion-reduce:transition-none sm:ml-[14px]",
            expanded && "border-l-[1.5px] pb-0.5 pl-2 sm:pl-3",
            expanded && (waitingForAgents ? "border-current" : "border-sidebar-border"),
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

function ChildProviderCluster({
  providerIds,
  providerInfoById,
}: {
  readonly providerIds: readonly string[];
  readonly providerInfoById: ReadonlyMap<string, ProviderGlyphInfo>;
}) {
  return (
    <span className="flex items-center -space-x-0.5">
      {providerIds.map((providerId) => (
        <ProviderGlyph
          key={providerId}
          providerId={providerId}
          provider={providerInfoById.get(providerId)}
          className="size-3"
          interactive={false}
        />
      ))}
    </span>
  );
}
