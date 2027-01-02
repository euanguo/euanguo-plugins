import { useIsCompactViewport } from "@bb-ui/hooks/use-compact-viewport";
import {
  type ExperimentalThreadContextSegmentProps,
  type PluginSidebarThread,
  experimental_useSidebarThreads as useSidebarThreads,
} from "@get-bb/plugin-sdk/app";
import { useMemo } from "react";

import { ChildrenChip } from "@/components/inbox/children-chip";
import { ParentChip } from "@/components/inbox/parent-chip";
import {
  useEffectiveWorkspaceOwnership,
  useSettledThreads,
  useThreadShelves,
} from "@/hooks/use-harbor-state";
import { useMinuteClock } from "@/hooks/use-minute-clock";
import { useSidebarMode } from "@/hooks/use-sidebar-mode";
import { useWorkspaceIndex } from "@/hooks/use-workspace-index";
import type { HeaderWorkspaceTabsMode } from "@/lib/domain/constants";
import { childrenOf, parentOf } from "@/lib/domain/inbox";
import type { ThreadShelf } from "@/lib/domain/lifecycle";
import { mergeSettledThreads } from "@/lib/domain/settled-threads";
import type { PartialWorkspaceIndex } from "@/lib/domain/workspace-index";
import type { WorkspaceOwnershipMap } from "@/lib/domain/workspace-ownership";
import {
  isWorkspaceHeaderVisible,
  virtualWorkspaceKeyOfThread,
  workspaceTabs,
} from "@/lib/domain/workspace-tabs";
import { useSharedHeaderWorkspaceTabsMode } from "@/lib/ui/workspace-index-store";

/**
 * Pure parity resolver matching `WorkspaceTabs.tsx`: yields `false` whenever
 * Harbor's workspace header strip (including virtual `__bots__` and
 * `__no_workspace__:<projectId>` scopes) renders at least one tab for the
 * active thread, preventing duplicate composer-row family chips.
 */
export function resolveFamilySegmentVisibility({
  threadId,
  threads,
  index,
  headerTabsMode,
  sidebarMode,
  now,
  ownership,
  parkedThreadIds,
  shelfFor,
}: {
  readonly threadId: string;
  readonly threads: readonly PluginSidebarThread[];
  readonly index: PartialWorkspaceIndex;
  readonly headerTabsMode: HeaderWorkspaceTabsMode;
  readonly sidebarMode: string;
  readonly now: number;
  readonly ownership?: WorkspaceOwnershipMap;
  readonly parkedThreadIds?: ReadonlySet<string>;
  readonly shelfFor?: (thread: PluginSidebarThread) => ThreadShelf;
}): boolean {
  const hasFamily =
    parentOf(threads, threadId) !== null ||
    childrenOf(threads, threadId).length > 0;
  if (!hasFamily) return false;

  const thread = threads.find((entry) => entry.id === threadId);
  const environmentId = thread?.environment?.id ?? null;
  const key =
    environmentId === null ? undefined : index.byEnvironmentId.get(environmentId);
  const workspace =
    (key === undefined ? undefined : index.byKey?.get(key)) ??
    (thread === undefined
      ? undefined
      : (index.workspaceOfThread(thread) ?? undefined));
  const virtualWorkspaceKey =
    workspace === undefined && thread !== undefined
      ? virtualWorkspaceKeyOfThread(thread)
      : null;
  const workspaceKey = workspace?.key ?? virtualWorkspaceKey;
  const hasWorkspace = workspaceKey !== null;

  if (
    !isWorkspaceHeaderVisible({
      headerTabsMode,
      sidebarMode,
      hasWorkspace,
    }) ||
    workspaceKey === null
  ) {
    return true;
  }

  const tabs = workspaceTabs(threads, workspaceKey, threadId, index, now, {
    ownership,
    parkedThreadIds,
    shelfFor,
  });
  return tabs.length === 0;
}

/**
 * The family chips, in the row above the composer.
 *
 * When Harbor's workspace header strip is visible for the active thread
 * (including virtual `__bots__` and `__no_workspace__:<projectId>` scopes),
 * the header owns family awareness and switching, so this composer segment
 * yields to avoid duplicate subthread controls on the same screen.
 */
export function useFamilySegmentVisible({
  threadId,
}: {
  threadId: string;
}): boolean {
  const { threads: hostThreads } = useSidebarThreads();
  const index = useWorkspaceIndex();
  const mode = useSidebarMode();
  const headerTabsMode = useSharedHeaderWorkspaceTabsMode() ?? "auto";
  const shelves = useThreadShelves();
  const ownership = useEffectiveWorkspaceOwnership();
  const now = useMinuteClock();
  const { threads: settledThreads } = useSettledThreads(now);
  const threads = useMemo(
    () => mergeSettledThreads(hostThreads, settledThreads),
    [hostThreads, settledThreads],
  );

  return useMemo(
    () =>
      resolveFamilySegmentVisibility({
        threadId,
        threads,
        index,
        headerTabsMode,
        sidebarMode: mode,
        now,
        ownership,
        parkedThreadIds: shelves.parkedThreadIds,
        shelfFor: shelves.shelfFor,
      }),
    [
      headerTabsMode,
      index,
      mode,
      now,
      ownership,
      shelves.parkedThreadIds,
      shelves.shelfFor,
      threadId,
      threads,
    ],
  );
}

export function FamilySegment({
  threadId,
}: ExperimentalThreadContextSegmentProps) {
  const isCompactViewport = useIsCompactViewport();
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <ParentChip
        threadId={threadId}
        isCompactViewport={isCompactViewport}
      />
      <ChildrenChip
        threadId={threadId}
        isCompactViewport={isCompactViewport}
      />
    </span>
  );
}
