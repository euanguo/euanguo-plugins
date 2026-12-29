import { useState, type ReactNode } from "react";
import {
  InspectDetailsModal,
  buildWorkspaceInspectFields,
} from "@/components/inbox/inspect-details-modal";
import { RowMenu, type RowMenuChoice, type RowMenuItem } from "@/components/inbox/row-context-menu";
import { useTreeActions, useTreeLiveState } from "@/components/inbox/tree-row-handlers-context";
import { copyWithAnnouncement } from "@/lib/ui/clipboard";
import {
  WORKSPACE_ROW_BADGE_ITEMS,
  visibleWorkspaceRowBadgeCount,
  workspaceRowBadgePatch,
} from "@/lib/domain/preferences";
import { pullRequestPresentation } from "@/lib/domain/pull-request-presentation";
import type { WorkspaceNode } from "@/lib/domain/tree";
import type { Workspace } from "@/lib/domain/workspace-index";
import { changeCountFor } from "@/lib/ui/workspace-change-counts";

export interface WorkspaceRowMenuProps {
  label: string;
  node: WorkspaceNode;
  projectId: string;
  projectName: string;
  branch: string | null;
  path: string | null;
  expanded: boolean;
  disclosable?: boolean;
  canRename: boolean;
  canRemove: boolean;
  threadCount: number;
  repoKey?: string | null;
  remoteUrl?: string | null;
  hostName?: string | null;
  onToggleExpanded: () => void;
  onRename: () => void;
  onArchiving: () => void;
  onRemoving: () => void;
  onInspectDetails?: () => void;
}

export function useWorkspaceRowMenuModel({
  label,
  node,
  projectId,
  projectName,
  branch,
  path,
  expanded,
  disclosable = true,
  canRename,
  canRemove,
  threadCount,
  repoKey = null,
  remoteUrl = null,
  hostName = null,
  onToggleExpanded,
  onRename,
  onArchiving,
  onRemoving,
  onInspectDetails,
}: WorkspaceRowMenuProps): { items: readonly RowMenuItem[]; dialog: ReactNode } {
  const treeActions = useTreeActions();
  const live = useTreeLiveState();
  const [inspectOpen, setInspectOpen] = useState(false);

  const feature = treeActions.featureOfWorkspace?.(node.ref) ?? null;
  const adoptable = treeActions.adoptableFeatures ?? [];
  const workspaceRef = node.ref as Workspace;
  const resolvedRepoKey =
    repoKey ??
    ("repoKey" in node.ref && typeof node.ref.repoKey === "string" ? node.ref.repoKey : null);

  const copyChoices: RowMenuChoice[] = [
    {
      key: "copy-path",
      icon: "Folder",
      label: "Copy path",
      disabled: path === null,
      onSelect: () => {
        if (path !== null) void copyWithAnnouncement(path, "Path");
      },
    },
    {
      key: "copy-branch",
      icon: "GitBranch",
      label: "Copy branch",
      disabled: branch === null,
      onSelect: () => {
        if (branch !== null) void copyWithAnnouncement(branch, "Branch");
      },
    },
    ...(node.ref.environmentId !== null
      ? [
          {
            key: "copy-environment",
            icon: "Copy" as const,
            label: "Copy environment ID",
            onSelect: () => {
              if (node.ref.environmentId !== null)
                void copyWithAnnouncement(node.ref.environmentId, "Environment ID");
            },
          },
        ]
      : []),
    ...(resolvedRepoKey !== null
      ? [
          {
            key: "copy-repository-id",
            icon: "Copy" as const,
            label: "Copy repository ID",
            onSelect: () => void copyWithAnnouncement(resolvedRepoKey, "Repository ID"),
          },
        ]
      : []),
    ...(remoteUrl !== null
      ? [
          {
            key: "copy-remote-url",
            icon: "Link" as const,
            label: "Copy remote URL",
            onSelect: () => void copyWithAnnouncement(remoteUrl, "Remote URL"),
          },
        ]
      : []),
  ];

  const items: RowMenuItem[] = [
    {
      key: "new-thread",
      icon: "Plus",
      label: "New thread here",
      onSelect: () => treeActions.onNewThreadInWorkspace({ node, projectId, projectName }),
    },
    ...(disclosable
      ? [
          {
            key: "disclose",
            icon: "ChevronDown" as const,
            label: expanded ? "Collapse" : "Expand",
            onSelect: onToggleExpanded,
          },
        ]
      : []),
    {
      key: "rename",
      icon: "Edit",
      label: node.ref.kind === "git-worktree" ? "Rename worktree…" : "Rename workspace…",
      disabled: !canRename,
      onSelect: onRename,
    },
  ];

  if (feature?.byPath) {
    items.push({
      key: "feature",
      icon: "Layers",
      label: `Show in ${feature.name}`,
      separatorBefore: true,
      onSelect: () => treeActions.onRevealFeature?.(feature.id),
    });
  } else if (node.ref.kind !== "personal") {
    const envId = node.ref.environmentId;
    if (envId !== null && treeActions.onAdoptWorkspace && adoptable.length > 0) {
      items.push({
        key: "feature",
        icon: "Layers",
        label: "Feature",
        hint: feature?.name ?? "None",
        separatorBefore: true,
        choices: [
          {
            key: "__none__",
            label: "None",
            checked: (feature?.id ?? null) === null,
            onSelect: () => treeActions.onAdoptWorkspace?.(envId, null),
          },
          ...adoptable.map((c) => ({
            key: c.id,
            label: c.name,
            checked: feature?.id === c.id,
            onSelect: () => treeActions.onAdoptWorkspace?.(envId, c.id),
          })),
        ],
      });
    }
    if (envId !== null && treeActions.onPromoteWorkspace) {
      items.push({
        key: "promote-feature",
        icon: "Layers",
        label: "Promote to Feature…",
        separatorBefore: adoptable.length === 0,
        onSelect: () =>
          treeActions.onPromoteWorkspace?.({
            environmentId: envId,
            workspaceLabel: label,
            branch,
            projectId,
          }),
      });
    }
  }

  if (
    workspaceRef.unseen &&
    node.ref.environmentId === null &&
    node.ref.path !== null &&
    node.ref.hostId !== null &&
    treeActions.onActivateOrphanWorktree
  ) {
    const { hostId, path: orphanPath } = node.ref;
    items.push({
      key: "activate-orphan",
      icon: "Play",
      label: "Activate & start chat",
      separatorBefore: true,
      onSelect: () =>
        treeActions.onActivateOrphanWorktree?.({ hostId, projectId, path: orphanPath, branch }),
    });
  }

  const patchAppearance = treeActions.onPatchAppearance;
  const prefs = treeActions.preferences;
  const customizationItems: RowMenuItem[] = patchAppearance
    ? [
        {
          key: "row-badges",
          icon: "SlidersHorizontal",
          label: "Row layout & badges",
          hint: `${prefs.workspaceRowLayout === "two-line" ? "2-line" : "1-line"} · ${visibleWorkspaceRowBadgeCount(prefs)}/${WORKSPACE_ROW_BADGE_ITEMS.length}`,
          separatorBefore: true,
          selectionMode: "multiple",
          choices: [
            {
              key: "two-line",
              label: "Two-line layout",
              checked: prefs.workspaceRowLayout === "two-line",
              keepOpen: true,
              onSelect: () =>
                patchAppearance({
                  workspaceRowLayout:
                    prefs.workspaceRowLayout === "two-line" ? "single-line" : "two-line",
                }),
            },
            {
              key: "separate-glyph",
              label: "Separate status & folder icon",
              checked: prefs.workspaceGlyphMode === "separate",
              keepOpen: true,
              onSelect: () =>
                patchAppearance({
                  workspaceGlyphMode:
                    prefs.workspaceGlyphMode === "separate" ? "merged" : "separate",
                }),
            },
            ...WORKSPACE_ROW_BADGE_ITEMS.map((item) => ({
              key: item.id,
              label: item.label,
              checked: prefs[item.appearanceKey],
              keepOpen: true,
              onSelect: () =>
                patchAppearance(
                  workspaceRowBadgePatch(item.id, !prefs[item.appearanceKey]),
                ),
            })),
          ],
        },
        {
          key: "second-line-align",
          icon: "SlidersHorizontal",
          label: "Second-line align",
          hint:
            prefs.workspaceRowLayout !== "two-line"
              ? "1-line"
              : prefs.workspaceMetaAlign === "left"
                ? "Left"
                : prefs.workspaceMetaAlign === "right"
                  ? "Right"
                  : "Split",
          choices: [
            {
              key: "left",
              label: "Left",
              checked: prefs.workspaceMetaAlign === "left",
              disabled: prefs.workspaceRowLayout !== "two-line",
              onSelect: () => patchAppearance({ workspaceMetaAlign: "left" }),
            },
            {
              key: "spread",
              label: "Split (branch left, badges right)",
              checked: prefs.workspaceMetaAlign === "spread",
              disabled: prefs.workspaceRowLayout !== "two-line",
              onSelect: () => patchAppearance({ workspaceMetaAlign: "spread" }),
            },
            {
              key: "right",
              label: "Right (all flush right)",
              checked: prefs.workspaceMetaAlign === "right",
              disabled: prefs.workspaceRowLayout !== "two-line",
              onSelect: () => patchAppearance({ workspaceMetaAlign: "right" }),
            },
          ],
        },
        {
          key: "machine-badge",
          icon: "Laptop",
          label: "Machine badge",
          hint:
            prefs.workspaceHostScope === "off"
              ? "Hidden"
              : `${prefs.workspaceHostScope === "remote-only" ? "Remote" : "All"} · ${prefs.workspaceHostStyle === "icon" ? "Icon" : "Name"}`,
          choices: [
            {
              key: "remote-icon",
              label: "Remote · Icon only",
              checked:
                prefs.workspaceHostScope === "remote-only" &&
                prefs.workspaceHostStyle === "icon",
              keepOpen: true,
              onSelect: () =>
                patchAppearance({
                  workspaceHostScope: "remote-only",
                  workspaceHostStyle: "icon",
                }),
            },
            {
              key: "remote-label",
              label: "Remote · Icon & name",
              checked:
                prefs.workspaceHostScope === "remote-only" &&
                prefs.workspaceHostStyle === "label",
              keepOpen: true,
              onSelect: () =>
                patchAppearance({
                  workspaceHostScope: "remote-only",
                  workspaceHostStyle: "label",
                }),
            },
            {
              key: "always-icon",
              label: "All machines · Icon only",
              checked:
                prefs.workspaceHostScope === "always" &&
                prefs.workspaceHostStyle === "icon",
              keepOpen: true,
              onSelect: () =>
                patchAppearance({
                  workspaceHostScope: "always",
                  workspaceHostStyle: "icon",
                }),
            },
            {
              key: "always-label",
              label: "All machines · Icon & name",
              checked:
                prefs.workspaceHostScope === "always" &&
                prefs.workspaceHostStyle === "label",
              keepOpen: true,
              onSelect: () =>
                patchAppearance({
                  workspaceHostScope: "always",
                  workspaceHostStyle: "label",
                }),
            },
            {
              key: "off",
              label: "Hidden",
              checked: prefs.workspaceHostScope === "off",
              keepOpen: true,
              onSelect: () => patchAppearance({ workspaceHostScope: "off" }),
            },
          ],
        },
      ]
    : [];

  items.push(
    { key: "copy", icon: "Copy", label: "Copy", separatorBefore: true, choices: copyChoices },
    {
      key: "inspect-details",
      icon: "Info",
      label: "Inspect details…",
      onSelect: () => (onInspectDetails ? onInspectDetails() : setInspectOpen(true)),
    },
    ...customizationItems,
    ...(threadCount > 0
      ? [
          {
            key: "archive",
            icon: "Archive" as const,
            label: "Archive threads here",
            separatorBefore: true,
            onSelect: onArchiving,
          },
        ]
      : []),
    {
      key: "remove",
      icon: "Trash2",
      label: "Remove worktree…",
      separatorBefore: true,
      disabled: !canRemove,
      onSelect: onRemoving,
    },
  );

  const changes = changeCountFor(live.workspaceChanges, node.ref.environmentIds);
  const pr =
    node.ref.environmentIds.map((id) => live.pullRequests.get(id)).find((e) => e !== undefined) ??
    null;
  const statusParts: string[] = [
    ...(changes
      ? [
          changes.insertions === 0 && changes.deletions === 0
            ? "Clean"
            : `+${changes.insertions} -${changes.deletions}`,
        ]
      : []),
    ...(pr ? [`PR #${pr.number} · ${pullRequestPresentation(pr).label}`] : []),
    `${threadCount} ${threadCount === 1 ? "thread" : "threads"}`,
    ...(workspaceRef.unseen ? ["Not activated"] : []),
  ];

  const dialog =
    onInspectDetails === undefined && inspectOpen ? (
      <InspectDetailsModal
        open
        onClose={() => setInspectOpen(false)}
        title={label}
        subtitle={projectName}
        icon={node.ref.kind === "git-worktree" ? "GitBranch" : "Folder"}
        fields={buildWorkspaceInspectFields({
          ref: node.ref,
          projectName,
          projectId,
          branch,
          path,
          status: statusParts.join(" · "),
          repoKey: resolvedRepoKey,
          remoteUrl,
          hostName,
        })}
      />
    ) : null;

  return { items, dialog };
}

export function WorkspaceRowMenu({
  children,
  ...props
}: WorkspaceRowMenuProps & { children: ReactNode }) {
  const { items, dialog } = useWorkspaceRowMenuModel(props);
  return (
    <RowMenu label={`Actions for ${props.label}`} items={items} dialog={dialog}>
      {children}
    </RowMenu>
  );
}
