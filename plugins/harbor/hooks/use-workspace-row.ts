import { type DragEvent, type KeyboardEvent, useRef, useState } from "react";
import { useBbNavigate } from "@get-bb/plugin-sdk/app";

import { NEW_CHAT_PANEL_PATH } from "@/app/new-chat/route";
import {
  clearDropIndicator,
  dropEdgePosition,
  parseDraggedWorkspace,
  setDropIndicator,
} from "@/components/inbox/drop-indicator";
import { buildWorkspaceHoverPreview } from "@/components/inbox/hover-preview-builders";
import { useTreeActions, useTreeLiveState } from "@/components/inbox/tree-row-handlers-context";
import { useHarborViewState } from "@/components/inbox/view-state-context";
import { useWorkspaceRowMenuModel } from "@/components/inbox/workspace-row-menu";
import { usePointerCoarse } from "@bb-ui/hooks/use-pointer-coarse";
import { useThreadActions } from "@/hooks/use-thread-actions";
import { shouldShowHostBadge } from "@/lib/domain/host-identity";
import { relativeTimeLabel } from "@/lib/domain/relative-time";
import { layoutStatusDisplay } from "@/lib/domain/status-slot";
import { lastActiveFor } from "@/lib/ui/last-active";
import { workspaceExpansionKeys } from "@/lib/ui/view-state";
import { changeCountFor } from "@/lib/ui/workspace-change-counts";
import type { WorkspaceNode } from "@/lib/domain/tree";
import {
  describeDiffDisplay,
  workspaceLastActiveAt,
  workspaceRowLabel,
} from "@/lib/domain/workspace";
import type { Workspace } from "@/lib/domain/workspace-index";
import {
  workspaceGlyphKind,
  workspaceNewThreadAction,
  workspaceOpenTarget,
} from "@/lib/domain/workspace-view";

const WORKSPACE_DRAG_TYPE = "application/x-harbor-workspace";

export function useWorkspaceRow({
  node,
  projectId,
  projectName,
  variant,
}: {
  node: WorkspaceNode;
  projectId: string;
  projectName: string;
  variant: "card" | "group";
}) {
  const treeActions = useTreeActions();
  const live = useTreeLiveState();
  const navigate = useBbNavigate();
  const actions = useThreadActions();
  const viewState = useHarborViewState();
  const coarse = usePointerCoarse();
  const [renaming, setRenaming] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const dragStarted = useRef(false);
  const rowRef = useRef<HTMLDivElement>(null);
  const renameInput = useRef<HTMLInputElement>(null);

  const ref = node.ref as Workspace;
  const newThreadAction = workspaceNewThreadAction(ref);
  const canOpenNewThread = newThreadAction.kind !== "unavailable";
  const expanded =
    variant === "group" &&
    (viewState.isWorkspaceExpanded(ref.key) ||
      ref.environmentIds.some((id) => viewState.isWorkspaceExpanded(id)));
  const setExpanded = (open: boolean) =>
    viewState.setWorkspaceFolded({
      keys: workspaceExpansionKeys(ref),
      openKey: ref.key,
      expanded: open,
    });

  const canReorder = treeActions.workspaceReorderEnabled && ref.kind === "git-worktree" && !coarse;
  const canRename =
    ref.environmentId !== null && ref.kind !== "unresolved" && ref.kind !== "personal";
  const canRemove = ref.environmentId !== null && ref.kind === "git-worktree";
  const threadCount = node.families.reduce(
    (total, family) => total + 1 + family.children.length,
    0,
  );
  const rowLabel = workspaceRowLabel(ref, treeActions.preferences.worktreeLabel);
  const path =
    ref.kind === "personal" || ref.environmentId === null
      ? ref.path
      : (live.paths.environments[ref.environmentId]?.path ?? ref.path);
  const active =
    variant === "card" && live.activeWorkspaceKey !== null && live.activeWorkspaceKey === ref.key;
  const pullRequest =
    ref.environmentIds
      .map((id) => live.pullRequests.get(id))
      .find((entry) => entry !== undefined) ?? null;
  const prefs = treeActions.preferences;
  const rowLayout = prefs.sidebarRowLayout;
  const workspaceRowLayout = prefs.workspaceRowLayout;
  const workspaceMetaAlign = prefs.workspaceMetaAlign;
  const workspaceGlyphMode = prefs.workspaceGlyphMode;
  const actionsVisibility = prefs.workspaceActionsVisibility;
  const diffDisplayMode = prefs.diffDisplayMode;
  const changes = changeCountFor(live.workspaceChanges, ref.environmentIds);
  const showDiffCounts =
    prefs.workspaceShowDiff &&
    describeDiffDisplay(changes, diffDisplayMode) !== null;
  const showPullRequest =
    prefs.workspaceShowPullRequest && pullRequest !== null;
  const showThreadCount = prefs.workspaceShowThreadCount;
  const showBranchDetail = prefs.workspaceShowBranch && rowLabel.detail !== null;
  const enableHoverPreview = prefs.enableHoverPreview;
  const statusDisplay = layoutStatusDisplay(rowLayout);
  const glyphKind = workspaceGlyphKind({
    rollupKind: node.rollup.kind,
    hasPullRequest: showPullRequest,
    showStatus: statusDisplay !== "off",
  });

  const latestThreadUpdatedAt = node.families.reduce<number | null>((latest, family) => {
    let next = latest === null ? family.root.updatedAt : Math.max(latest, family.root.updatedAt);
    for (const child of family.children) {
      next = Math.max(next, child.updatedAt);
    }
    return next;
  }, null);
  const lastActiveAt = workspaceLastActiveAt(
    latestThreadUpdatedAt,
    ref.lastActiveAt ?? null,
  );
  const lastActiveLabel =
    prefs.workspaceShowLastActive && lastActiveAt !== null
      ? relativeTimeLabel(lastActiveAt, live.now)
      : null;

  const repoInfo = treeActions.repoByProject?.get(projectId);
  const hostMeta = ref.hostId === null ? null : (treeActions.hostsById?.[ref.hostId] ?? null);
  const hostName =
    ref.hostId === null
      ? null
      : (treeActions.hostNameById?.get(ref.hostId) ?? hostMeta?.name ?? null);
  const hostIcon =
    hostMeta?.icon ?? node.families[0]?.root.host?.experimental_icon ?? null;
  const showHostBadge =
    hostName !== null &&
    shouldShowHostBadge({
      mode: prefs.workspaceHostScope,
      hostId: ref.hostId,
      primaryHostId: treeActions.primaryHostId ?? null,
      distinctHostCount: treeActions.distinctHostCount ?? 0,
    });
  const hostCompact = prefs.workspaceHostStyle === "icon";
  const isRemoteHost =
    ref.hostId !== null &&
    (treeActions.primaryHostId ?? null) !== null &&
    ref.hostId !== treeActions.primaryHostId;
  const showConflictBadge =
    prefs.workspaceShowConflict &&
    ref.environmentIds.some((id) => live.activeConflictEnvIds.has(id));
  const preview = buildWorkspaceHoverPreview({
    title: rowLabel.label,
    ref,
    projectName,
    path,
    hostName,
    isRemoteHost,
    changes,
    pullRequest,
    threadCount,
    latestThreadUpdatedAt,
    now: live.now,
  });

  const workspaceMenu = useWorkspaceRowMenuModel({
    label: variant === "card" ? rowLabel.label : ref.label,
    node,
    projectId,
    projectName,
    branch: ref.branch,
    path,
    expanded,
    disclosable: variant === "group",
    canRename,
    canRemove,
    threadCount,
    repoKey: ref.repoKey ?? repoInfo?.repoKey ?? null,
    remoteUrl: repoInfo?.remoteUrl ?? null,
    hostName,
    onToggleExpanded: variant === "group" ? () => setExpanded(!expanded) : () => undefined,
    onRename: () => setRenaming(true),
    onArchiving: () => setArchiving(true),
    onRemoving: () => setRemoving(true),
  });

  const activateOrphan = () => {
    if (ref.path !== null && ref.hostId !== null) {
      treeActions.onActivateOrphanWorktree?.({
        hostId: ref.hostId,
        projectId,
        path: ref.path,
        branch: ref.branch,
      });
    }
  };

  const openNewThread = () => {
    switch (newThreadAction.kind) {
      case "open-environment":
        navigate.toPluginPanel(NEW_CHAT_PANEL_PATH, {
          subPath: newThreadAction.environmentId,
        });
        if (variant === "group") treeActions.onNavigate();
        return;
      case "activate-orphan":
        activateOrphan();
        return;
      case "seed-workspace":
        treeActions.onNewThreadInWorkspace({ node, projectId, projectName });
        if (variant === "group") treeActions.onNavigate();
        return;
      case "unavailable":
        return;
      default: {
        const exhaustive: never = newThreadAction;
        return exhaustive;
      }
    }
  };

  const openCard = () => {
    const target = workspaceOpenTarget({
      rollup: node.rollup,
      families: node.families,
      lastActiveThreadId: lastActiveFor(ref.key),
    });
    if (target.kind === "thread") {
      actions.open(target.threadId);
      treeActions.onNavigate();
      return;
    }
    openNewThread();
  };

  const onSectionDragOver = (event: DragEvent<HTMLElement>) => {
    if (!canReorder) return;
    if (!event.dataTransfer.types.includes(WORKSPACE_DRAG_TYPE)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    setDropIndicator(
      "workspace",
      event.currentTarget,
      dropEdgePosition(rowRef.current ?? event.currentTarget, event.clientY),
    );
  };

  const onSectionDrop = (event: DragEvent<HTMLElement>) => {
    clearDropIndicator("workspace");
    if (!canReorder) return;
    const raw = event.dataTransfer.getData(WORKSPACE_DRAG_TYPE);
    if (raw.length === 0) return;
    const dragged = parseDraggedWorkspace(raw);
    if (dragged === null) return;
    event.preventDefault();
    event.stopPropagation();
    treeActions.onWorkspaceReorder({
      sourceProjectId: dragged.projectId,
      sourceKey: dragged.workspaceKey,
      targetProjectId: projectId,
      targetKey: ref.key,
      position: dropEdgePosition(rowRef.current ?? event.currentTarget, event.clientY),
    });
  };

  const onButtonDragStart = (event: DragEvent<HTMLButtonElement>) => {
    if (!canReorder) {
      event.preventDefault();
      return;
    }
    dragStarted.current = true;
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData(
      WORKSPACE_DRAG_TYPE,
      JSON.stringify({ projectId, workspaceKey: ref.key }),
    );
  };

  const onButtonKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!event.altKey || !canReorder) return;
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    treeActions.onWorkspaceKeyboardMove(projectId, ref.key, event.key === "ArrowUp" ? -1 : 1);
  };

  return {
    actions,
    actionsVisibility,
    active,
    archiving,
    canOpenNewThread,
    canReorder,
    changes,
    coarse,
    diffDisplayMode,
    dragStarted,
    enableHoverPreview,
    expanded,
    glyphKind,
    showConflictBadge,
    hostCompact,
    hostIcon,
    hostMeta,
    hostName,
    isRemoteHost,
    lastActiveLabel,
    live,
    newThreadLabel:
      newThreadAction.kind === "activate-orphan"
        ? `Activate & chat in ${rowLabel.label}`
        : newThreadAction.kind === "unavailable"
          ? `New conversation unavailable in ${rowLabel.label}`
          : `New conversation in ${rowLabel.label}`,
    onButtonDragStart,
    onButtonKeyDown,
    onSectionDragOver,
    onSectionDrop,
    openCard,
    openNewThread,
    preview,
    pullRequest,
    ref,
    removing,
    renameInput,
    renaming,
    rowLabel,
    rowRef,
    setArchiving,
    setExpanded,
    setRemoving,
    setRenaming,
    showBranchDetail,
    showDiffCounts,
    showHostBadge,
    showPullRequest,
    showThreadCount,
    stacked: variant === "group" && rowLabel.detail !== null && rowLabel.stacked,
    statusDisplay,
    threadCount,
    treeActions,
    workspaceGlyphMode,
    workspaceMenu,
    workspaceMetaAlign,
    workspaceRowLayout,
  };
}
