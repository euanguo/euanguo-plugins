import { useCallback, useId, useMemo, useState } from "react";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";

import type { ProviderGlyphInfo } from "@/components/inbox/provider-glyph";
import { useHarborViewState } from "@/components/inbox/view-state-context";
import { useListAutoAnimate } from "@/hooks/use-list-auto-animate";
import { familyWaitingForAgents } from "@/lib/domain/attention-state";
import { familyStatus } from "@/lib/domain/family-status";
import {
  layoutHostVisibility,
  shouldShowHostBadge,
} from "@/lib/domain/host-identity";
import { familyBranches } from "@/lib/domain/inbox";
import type { HarborPreferences } from "@/lib/domain/preferences";
import {
  layoutRowStatusLabel,
  layoutStatusDisplay,
} from "@/lib/domain/status-slot";
import { resolveFamilyExpanded } from "@/lib/domain/thread-management";
import {
  findSidebarRowItemPlacement,
  isSidebarRowCompact,
} from "@/lib/domain/thread-row-layout";
import { describeDiffDisplay } from "@/lib/domain/workspace";
import type { WorkspaceChangeCount } from "@/lib/ui/workspace-change-counts";

export function useThreadCardModel(input: {
  readonly thread: PluginSidebarThread;
  readonly childThreads: readonly PluginSidebarThread[];
  readonly providerInfoById: ReadonlyMap<string, ProviderGlyphInfo>;
  readonly activeThreadId: string | null;
  readonly canPark: boolean;
  readonly forceExpanded: boolean;
  readonly now: number;
  readonly selectionMode: boolean;
  readonly preferences: HarborPreferences;
  readonly revealRevealed: boolean;
  readonly hasPullRequest: boolean;
  readonly changes: WorkspaceChangeCount | null;
  readonly hasConflict: boolean;
  readonly showProjectBadge?: boolean;
  readonly inWorktreeGroup?: boolean;
  readonly primaryHostId?: string | null;
  readonly distinctHostCount?: number;
}) {
  const { thread, childThreads, preferences } = input;
  const rowLayout = preferences.sidebarRowLayout;
  const childListId = useId();
  const attachChildListAutoAnimateRef =
    useListAutoAnimate<HTMLUListElement>();
  const [expandedOverride, setExpandedOverride] = useState<boolean | null>(
    null,
  );
  const viewState = useHarborViewState();
  const storedOverride = viewState.familyOverride(thread.id);
  const branches = useMemo(
    () => familyBranches({ root: thread, children: [...childThreads] }),
    [childThreads, thread],
  );

  const childrenPlacement = findSidebarRowItemPlacement(rowLayout, "children");
  const childrenMode: "tree" | "chip-only" | "off" = !childrenPlacement.visible
    ? "off"
    : childrenPlacement.form === "chip"
      ? "chip-only"
      : "tree";

  const expanded =
    childrenMode === "tree" &&
    resolveFamilyExpanded({
      childCount: childThreads.length,
      forceExpanded: input.forceExpanded,
      override: storedOverride ?? expandedOverride,
      defaultExpanded: preferences.defaultChildrenExpanded,
    });
  const toggleChildren = useCallback(() => {
    if (childrenMode !== "tree") return;
    setExpandedOverride(!expanded);
    viewState.setFamilyOverride(thread.id, !expanded);
  }, [childrenMode, expanded, thread, viewState]);

  const childProviderIds = useMemo(
    () => [...new Set(childThreads.map((child) => child.providerId))].slice(0, 2),
    [childThreads],
  );
  const childProviderNames = childProviderIds
    .map(
      (providerId) =>
        input.providerInfoById.get(providerId)?.displayName ?? providerId,
    )
    .join(", ");
  const childDisclosureLabel = `${expanded ? "Hide" : "Show"} ${childThreads.length} child${childThreads.length === 1 ? " thread" : " threads"}${childProviderNames ? `; providers: ${childProviderNames}` : ""}`;
  const familyThreads = useMemo(
    () => [thread, ...childThreads],
    [thread, childThreads],
  );
  const familyState = useMemo(
    () => familyStatus(familyThreads, input.now),
    [familyThreads, input.now],
  );

  const primaryHostId = input.primaryHostId ?? null;
  const distinctHostCount = input.distinctHostCount ?? 0;
  const hostId = thread.host?.id ?? null;
  const hostVisibility = layoutHostVisibility(rowLayout);
  const showHostBadge =
    thread.host !== null &&
    shouldShowHostBadge({
      mode: hostVisibility.mode,
      hostId,
      primaryHostId,
      distinctHostCount,
    });
  const isRemoteHost =
    hostId !== null && primaryHostId !== null && hostId !== primaryHostId;

  const suppressRedundantWorktreeMeta =
    Boolean(input.inWorktreeGroup) && preferences.dedupeWorktreeRows;
  const suppressRedundantWorktreeDiff =
    suppressRedundantWorktreeMeta && preferences.workspaceShowDiff;

  const branchPlacement = findSidebarRowItemPlacement(rowLayout, "branch");
  const showBranchElement =
    !suppressRedundantWorktreeMeta &&
    branchPlacement.visible &&
    Boolean(thread.environment?.branchName);
  const branchCompact = branchPlacement.form === "compact";

  const showDiffElement =
    !suppressRedundantWorktreeDiff &&
    findSidebarRowItemPlacement(rowLayout, "diff").visible &&
    describeDiffDisplay(input.changes, preferences.diffDisplayMode) !== null;
  const showPrElement =
    findSidebarRowItemPlacement(rowLayout, "pullRequest").visible &&
    input.hasPullRequest;
  const showProviderElement = findSidebarRowItemPlacement(
    rowLayout,
    "provider",
  ).visible;
  const showSubagentElement =
    findSidebarRowItemPlacement(rowLayout, "subagents").visible &&
    thread.activity.backgroundAgents > 0;
  const showChildrenChip = childrenMode !== "off" && childThreads.length > 0;
  const showConflictBadge =
    findSidebarRowItemPlacement(rowLayout, "conflict").visible &&
    input.hasConflict;

  const projectPlacement = findSidebarRowItemPlacement(rowLayout, "project");
  const showProjectChip =
    projectPlacement.visible &&
    (projectPlacement.form === "always" || Boolean(input.showProjectBadge));

  const titleWrap =
    findSidebarRowItemPlacement(rowLayout, "title").form === "wrap";
  const statusDisplay = layoutStatusDisplay(rowLayout);
  const rowStatusLabel = layoutRowStatusLabel(rowLayout);

  const rootQuickActionsAvailable =
    input.canPark && !input.selectionMode && preferences.showQuickActions;
  const rowActionsRevealed =
    rootQuickActionsAvailable && input.revealRevealed;
  const pinPlacement = findSidebarRowItemPlacement(rowLayout, "pin");
  const showRootPin =
    !input.selectionMode &&
    pinPlacement.visible &&
    (thread.isPinned || rowActionsRevealed);
  const showRootSnoozeAction = rowActionsRevealed;
  const showRootSettleAction = rowActionsRevealed;
  const showRootTime = findSidebarRowItemPlacement(rowLayout, "time").visible;
  const compactRow = isSidebarRowCompact(rowLayout);

  const waitingForAgents = useMemo(
    () => familyWaitingForAgents(childThreads),
    [childThreads],
  );

  return useMemo(
    () => ({
      attachChildListAutoAnimateRef,
      branchCompact,
      branches,
      childDisclosureLabel,
      childListId,
      childProviderIds,
      childProviderNames,
      childrenMode,
      compactHostBadge: hostVisibility.compact,
      compactRow,
      expanded,
      familyState,
      isRemoteHost,
      rootIsActive: thread.id === input.activeThreadId,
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
    }),
    [
      attachChildListAutoAnimateRef,
      branchCompact,
      branches,
      childDisclosureLabel,
      childListId,
      childProviderIds,
      childProviderNames,
      childrenMode,
      hostVisibility.compact,
      compactRow,
      expanded,
      familyState,
      isRemoteHost,
      input.activeThreadId,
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
    ],
  );
}
