import {
  experimental_useSidebarThreads as useSidebarThreads,
  type ExperimentalThreadContextSegmentProps,
} from "@get-bb/plugin-sdk/app";

import { ChildrenChip } from "@/components/inbox/children-chip";
import { ParentChip } from "@/components/inbox/parent-chip";
import { useSidebarMode } from "@/hooks/use-sidebar-mode";
import { useWorkspaceIndex } from "@/hooks/use-workspace-index";
import { useIsCompactViewport } from "@bb-ui/hooks/use-compact-viewport";
import { childrenOf, parentOf } from "@/lib/domain/inbox";
import { isWorkspaceHeaderVisible } from "@/lib/domain/workspace-tabs";
import { useSharedHeaderWorkspaceTabsMode } from "@/lib/ui/workspace-index-store";

/**
 * The family chips, in the row above the composer.
 *
 * When Harbor's workspace header strip is visible for the active thread, the
 * header owns family awareness and switching (desktop Workflow pill + sub-bar,
 * mobile Back + split pill + family drawer), so this composer segment yields
 * to avoid duplicate subthread controls on the same screen. When the header
 * strip is turned off or the thread has no workspace strip, these chips stay
 * visible as the fallback route between parent and children.
 */
export function useFamilySegmentVisible({
  threadId,
}: {
  threadId: string;
}): boolean {
  const { threads } = useSidebarThreads();
  const index = useWorkspaceIndex();
  const mode = useSidebarMode();
  const headerTabsMode = useSharedHeaderWorkspaceTabsMode() ?? "auto";
  const hasFamily =
    parentOf(threads, threadId) !== null ||
    childrenOf(threads, threadId).length > 0;
  if (!hasFamily) return false;
  const thread = threads.find((entry) => entry.id === threadId);
  const environmentId = thread?.environment?.id ?? null;
  const key =
    environmentId === null ? undefined : index.byEnvironmentId.get(environmentId);
  const hasWorkspace =
    (key !== undefined && index.byKey?.get(key) !== undefined) ||
    (thread !== undefined && index.workspaceOfThread(thread) !== null);
  return !isWorkspaceHeaderVisible({
    headerTabsMode,
    sidebarMode: mode,
    hasWorkspace,
  });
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
