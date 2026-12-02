import { useCallback, useId, useMemo, useState } from "react";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";

import type { ProviderGlyphInfo } from "@/components/inbox/provider-glyph";
import { useHarborViewState } from "@/components/inbox/view-state-context";
import { useListAutoAnimate } from "@/hooks/use-list-auto-animate";
import { familyWaitingForAgents } from "@/lib/domain/attention-state";
import { familyStatus } from "@/lib/domain/family-status";
import { shouldShowHostBadge } from "@/lib/domain/host-identity";
import { familyBranches } from "@/lib/domain/inbox";
import type { HarborPreferences } from "@/lib/domain/preferences";
import { resolveFamilyExpanded } from "@/lib/domain/thread-management";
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
  const childListId = useId();
  const attachChildListAutoAnimateRef =
    useListAutoAnimate<HTMLUListElement>();
  const detailed = preferences.rowDensity === "detailed";
  const [expandedOverride, setExpandedOverride] = useState<boolean | null>(
    null,
  );
  const viewState = useHarborViewState();
  const storedOverride = viewState.familyOverride(thread.id);
  const branches = useMemo(
    () => familyBranches({ root: thread, children: [...childThreads] }),
    [childThreads, thread],
  );
  const expanded =
    preferences.rowShowChildThreads === "tree" &&
    resolveFamilyExpanded({
      childCount: childThreads.length,
      forceExpanded: input.forceExpanded,
      override: storedOverride ?? expandedOverride,
      defaultExpanded: preferences.defaultChildrenExpanded,
    });
  const toggleChildren = useCallback(() => {
    if (preferences.rowShowChildThreads !== "tree") return;
    setExpandedOverride(!expanded);
    viewState.setFamilyOverride(thread.id, !expanded);
  }, [expanded, preferences.rowShowChildThreads, thread, viewState]);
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
  const showHostBadge =
    thread.host !== null &&
    shouldShowHostBadge({
      mode: preferences.rowHostDisplay,
      hostId,
      primaryHostId,
      distinctHostCount,
    });
  const isRemoteHost =
    hostId !== null && primaryHostId !== null && hostId !== primaryHostId;

  const suppressRedundantWorktreeMeta =
    Boolean(input.inWorktreeGroup) && preferences.dedupeWorktreeRows;

  const showBranchElement =
    !suppressRedundantWorktreeMeta &&
    preferences.rowShowBranch &&
    Boolean(thread.environment?.branchName);
  const showDiffElement =
    !suppressRedundantWorktreeMeta &&
    preferences.rowShowDiffCounts &&
    input.changes !== null &&
    (input.changes.insertions > 0 || input.changes.deletions > 0);
  const showPrElement = preferences.rowShowPullRequest && input.hasPullRequest;
  const showProviderElement = preferences.rowShowProvider;
  const showSubagentElement =
    preferences.rowShowSubagents && thread.activity.backgroundAgents > 0;
  const showChildrenChip =
    preferences.rowShowChildThreads !== "off" && childThreads.length > 0;
  const showConflictBadge =
    preferences.rowShowConflictBadge && input.hasConflict;
  const showProjectChip =
    Boolean(input.showProjectBadge) && preferences.rowShowProjectBadge;

  const hasDetailElements =
    showBranchElement ||
    showHostBadge ||
    showConflictBadge ||
    showDiffElement ||
    showPrElement ||
    showSubagentElement ||
    showChildrenChip ||
    showProviderElement ||
    showProjectChip;

  const branchLineRenders = detailed && hasDetailElements;
  const hasRootMetadata =
    showDiffElement ||
    showPrElement ||
    showSubagentElement ||
    showChildrenChip ||
    showProviderElement;
  const rootQuickActionsAvailable =
    input.canPark && !input.selectionMode && preferences.showQuickActions;
  const rowActionsRevealed =
    rootQuickActionsAvailable && input.revealRevealed;
  const showRootPin =
    !input.selectionMode &&
    preferences.rowShowPinBadge &&
    (thread.isPinned || rowActionsRevealed);
  const showRootSnoozeAction = rowActionsRevealed;
  const showRootSettleAction = rowActionsRevealed;
  const showRootTime = preferences.rowShowTime;
  const showCompactInlineLocation =
    !branchLineRenders &&
    (showProjectChip || showBranchElement || showHostBadge || showConflictBadge);
  const showRootRail =
    showRootPin ||
    rootQuickActionsAvailable ||
    showRootTime ||
    hasRootMetadata ||
    showCompactInlineLocation;
  const showsLocation = showBranchElement || showHostBadge || showConflictBadge;

  const waitingForAgents = useMemo(
    () => familyWaitingForAgents(childThreads),
    [childThreads],
  );

  return useMemo(
    () => ({
      attachChildListAutoAnimateRef,
      branchLineRenders,
      branches,
      childDisclosureLabel,
      childListId,
      childProviderIds,
      childProviderNames,
      clusterRidesTheTitle: !branchLineRenders,
      expanded,
      familyState,
      hasRootMetadata,
      isRemoteHost,
      rootIsActive: thread.id === input.activeThreadId,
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
      showRootRail,
      showRootSettleAction,
      showRootSnoozeAction,
      showRootTime,
      showRowDetails: detailed,
      showSubagentElement,
      showsLocation,
      toggleChildren,
      waitingForAgents,
    }),
    [
      attachChildListAutoAnimateRef,
      branchLineRenders,
      branches,
      childDisclosureLabel,
      childListId,
      childProviderIds,
      childProviderNames,
      expanded,
      familyState,
      hasRootMetadata,
      isRemoteHost,
      input.activeThreadId,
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
      showRootRail,
      showRootSettleAction,
      showRootSnoozeAction,
      showRootTime,
      detailed,
      showSubagentElement,
      showsLocation,
      toggleChildren,
      waitingForAgents,
    ],
  );
}
