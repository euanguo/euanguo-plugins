import { Icon } from "@bb-ui/icon";
import { experimental_useArchiveEnvironmentThreads as useArchiveEnvironmentThreads } from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";

import { Menu, MenuItem, MenuSeparator } from "@/components/ui/menu";
import type { Workspace } from "@/lib/domain/workspace-index";
import { copyTextToClipboard } from "@/lib/ui/clipboard";
import { cn } from "@/lib/ui/utils";

/**
 * Workspace-level tools and navigation menu.
 *
 * Uses `FolderGit` (git worktree / project checkout) or `Folder` so it stays
 * visually distinct from the active thread ellipsis trigger.
 *
 * - On wide desktop (`compactBar === false`), renders ONLY physical workspace
 *   actions (`Archive all conversations`, `Remove worktree…`, `Copy path`) so
 *   nothing duplicates the inline `Hub`, `Captain`, `Changes`, or `+` buttons.
 * - On compact/narrow bars (`compactBar === true`), consolidates `New
 *   conversation in workspace`, `Open Feature Hub`, `Open Captain`, and `All
 *   changes` at the top and surfaces pending/changes badges on the trigger.
 */
export function WorkspaceMenu({
  workspace,
  environmentId,
  compactBar = false,
  touchSized = false,
  newChatLabel = "New conversation in workspace",
  onNewChat,
  onOpenFeatureHub,
  onOpenCaptain,
  pendingCount = 0,
  onOpenChanges,
  changesSummary = null,
  hasChanges = false,
  onRemoveWorktree,
}: {
  workspace: Workspace;
  /** The pane's environment, when the workspace has no canonical record. */
  environmentId: string | null;
  compactBar?: boolean;
  touchSized?: boolean;
  newChatLabel?: string;
  onNewChat?: () => void;
  onOpenFeatureHub?: () => void;
  onOpenCaptain?: () => void;
  pendingCount?: number;
  onOpenChanges?: () => void;
  changesSummary?: string | null;
  hasChanges?: boolean;
  onRemoveWorktree(): void;
}) {
  const archiveEnvironmentThreads = useArchiveEnvironmentThreads();
  const targetEnvironmentId =
    workspace.canonicalEnvironmentId ?? environmentId;
  const archiveTargets =
    workspace.environmentIds.length > 0
      ? workspace.environmentIds
      : targetEnvironmentId === null
        ? []
        : [targetEnvironmentId];
  const isWorktree = workspace.kind === "git-worktree";
  const triggerIcon =
    workspace.kind === "git-worktree" || workspace.kind === "project-checkout"
      ? "FolderGit"
      : "Folder";

  const hasCompactTopActions =
    compactBar &&
    (onNewChat !== undefined ||
      onOpenFeatureHub !== undefined ||
      onOpenCaptain !== undefined ||
      onOpenChanges !== undefined);

  return (
    <Menu
      label="Workspace actions"
      trigger={
        <button
          type="button"
          data-harbor-workspace-menu-trigger=""
          aria-label={
            compactBar && pendingCount > 0
              ? `Workspace actions (${pendingCount} pending)`
              : "Workspace actions"
          }
          title={
            compactBar && pendingCount > 0
              ? `Workspace actions (${pendingCount} pending)`
              : "Workspace actions"
          }
          className={cn(
            "relative inline-flex shrink-0 cursor-pointer items-center justify-center self-center rounded-md text-muted-foreground hover:bg-state-hover hover:text-foreground active:bg-state-active focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring [@media(pointer:coarse)]:size-9 [@media(pointer:coarse)]:rounded-md",
            touchSized ? "size-9" : "size-7",
            compactBar && pendingCount > 0 && "harbor-captain-text",
          )}
        >
          <Icon
            name={triggerIcon}
            className={cn(
              touchSized ? "size-5" : "size-4 [@media(pointer:coarse)]:size-5",
            )}
            aria-hidden
          />
          {compactBar && pendingCount > 0 ? (
            <span
              data-harbor-workspace-menu-badge="pending"
              className="absolute top-0.5 right-0.5 min-w-3.5 rounded-full bg-background/90 px-0.5 text-center text-[10px] font-semibold leading-[14px] tabular-nums"
            >
              {pendingCount}
            </span>
          ) : compactBar && hasChanges ? (
            <span
              data-harbor-workspace-menu-badge="changes"
              aria-hidden="true"
              className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-amber-500/85"
            />
          ) : null}
        </button>
      }
    >
      {compactBar && onNewChat !== undefined ? (
        <MenuItem icon="Plus" label={newChatLabel} onSelect={onNewChat} />
      ) : null}
      {compactBar && onOpenFeatureHub !== undefined ? (
        <MenuItem
          icon="Layers"
          label="Open Feature Hub"
          onSelect={onOpenFeatureHub}
        />
      ) : null}
      {compactBar && onOpenCaptain !== undefined ? (
        <MenuItem
          icon="Compass"
          label={
            pendingCount > 0
              ? `Open Captain (${pendingCount} pending)`
              : "Open Captain"
          }
          onSelect={onOpenCaptain}
        />
      ) : null}
      {compactBar && onOpenChanges !== undefined ? (
        <MenuItem
          icon="GitBranch"
          label={
            changesSummary !== null
              ? `All changes (${changesSummary})`
              : "All changes"
          }
          onSelect={onOpenChanges}
        />
      ) : null}
      {hasCompactTopActions ? <MenuSeparator /> : null}
      <MenuItem
        icon="Archive"
        label="Archive all conversations"
        disabled={archiveTargets.length === 0}
        onSelect={() => {
          if (archiveTargets.length === 0) return;
          void Promise.all(
            archiveTargets.map((id) => archiveEnvironmentThreads(id)),
          ).catch(() =>
            toast.error("Could not archive these conversations."),
          );
        }}
      />
      {isWorktree && targetEnvironmentId !== null ? (
        <MenuItem
          icon="Trash2"
          label="Remove worktree…"
          destructive
          onSelect={onRemoveWorktree}
        />
      ) : null}
      <MenuSeparator />
      <MenuItem
        icon="Copy"
        label="Copy path"
        disabled={workspace.path === null}
        onSelect={() => {
          if (workspace.path === null) return;
          void copyTextToClipboard(workspace.path).then((copied) => {
            if (copied) toast.success("Copied the workspace path.");
            else toast.error("Could not copy the workspace path.");
          });
        }}
      />
    </Menu>
  );
}
