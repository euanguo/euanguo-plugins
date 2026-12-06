import { Button } from "@bb-ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@bb-ui/dropdown-menu";
import { Icon } from "@bb-ui/icon";
import { Input } from "@bb-ui/input";
import { Z_DIALOG_POPOVER } from "@/components/ui/overlay-layers";
import {
  canPushFeatureRepo,
  deliveryRepoReadiness,
  type FeatureRepoGitStatus,
} from "@/lib/domain/feature-git";
import { validBranchName } from "@/lib/domain/feature-materialize";
import type {
  FeatureLinkedWorkspaceSummary,
  FeatureRepoThreadSummary,
} from "@/lib/domain/feature-thread-board";
import type { FeatureMember } from "@/lib/domain/features";
import type { WorkspacePullRequest } from "@/lib/domain/pull-request";
import { pullRequestPresentation } from "@/lib/domain/pull-request-presentation";
import { cn, formatHomePathForDisplay } from "@/lib/ui/utils";

/**
 * Compact 2-line narrow-pane repository card for the Feature Hub `Delivery` tab.
 *
 * Replaces the horizontal-scrolling 6-column table and 3-button repo card when
 * docked in BB's ~340px right panel so repo names never crush and every action
 * remains reachable without scrolling sideways.
 */
export function DeliveryRepoCard({
  member,
  gitRepo,
  pullRequest,
  activeThreads,
  isSelected,
  isHighlighted,
  busy,
  pushing,
  isEditingBranch,
  isUpgradingRef,
  branchDraft,
  removingMessage,
  isRemoving,
  onBranchDraftChange,
  onSubmitBranchEdit,
  onCancelBranchEdit,
  onToggleInspect,
  onOpenDiffAndCommit,
  onPush,
  onOpenPr,
  onFilterThreads,
  onDispatchInRepo,
  onStartRenameBranch,
  onStartUpgradeRef,
  onRequestRemove,
  onCancelRemove,
  onConfirmRemove,
}: {
  readonly member: FeatureMember;
  readonly gitRepo: FeatureRepoGitStatus | null;
  readonly pullRequest: WorkspacePullRequest | null;
  readonly activeThreads?: FeatureRepoThreadSummary;
  readonly isSelected: boolean;
  readonly isHighlighted: boolean;
  readonly busy: boolean;
  readonly pushing: boolean;
  readonly isEditingBranch: boolean;
  readonly isUpgradingRef: boolean;
  readonly branchDraft: string;
  readonly removingMessage: string | null;
  readonly isRemoving: boolean;
  readonly onBranchDraftChange: (value: string) => void;
  readonly onSubmitBranchEdit: () => void;
  readonly onCancelBranchEdit: () => void;
  readonly onToggleInspect: () => void;
  readonly onOpenDiffAndCommit: () => void;
  readonly onPush: () => void;
  readonly onOpenPr: (url: string) => void;
  readonly onFilterThreads?: () => void;
  readonly onDispatchInRepo?: () => void;
  readonly onStartRenameBranch: () => void;
  readonly onStartUpgradeRef: () => void;
  readonly onRequestRemove: () => void;
  readonly onCancelRemove: () => void;
  readonly onConfirmRemove: (force: boolean) => void;
}) {
  const isRef = member.role === "ref";
  const isSub = member.role === "submodule";
  const prView = pullRequest ? pullRequestPresentation(pullRequest) : null;
  const readiness = gitRepo ? deliveryRepoReadiness(gitRepo) : null;
  const canPush = gitRepo !== null && canPushFeatureRepo(gitRepo);
  const trimmedDraft = branchDraft.trim();
  const branchDraftInvalid =
    isEditingBranch && trimmedDraft.length > 0 && !validBranchName(trimmedDraft);

  const branchLabel = gitRepo?.branch ?? member.branch ?? "detached";

  return (
    <li
      className={cn(
        "grid gap-1.5 rounded-md border px-2.5 py-2 transition-colors",
        isSelected
          ? "border-primary/40 bg-accent/30"
          : isHighlighted
            ? "border-foreground/40 bg-accent/20"
            : "border-border/80 bg-background hover:border-border",
      )}
    >
      {/* Line 1: Repo identity + live git state + overflow menu */}
      <div className="flex items-center justify-between gap-1.5">
        <button
          type="button"
          onClick={onToggleInspect}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left focus-visible:outline-none focus-visible:underline"
        >
          <Icon
            name={isRef ? "Link" : "FolderGit"}
            className="size-3.5 shrink-0 text-muted-foreground"
            aria-hidden
          />
          <span className="min-w-0 truncate text-xs font-medium text-foreground">
            {member.directory}
          </span>
          {isRef ? (
            <span className="shrink-0 rounded bg-muted px-1 py-0.5 text-[9.5px] text-muted-foreground">
              Ref
            </span>
          ) : isSub ? (
            <span className="shrink-0 rounded bg-muted px-1 py-0.5 text-[9.5px] text-muted-foreground">
              Sub
            </span>
          ) : null}
        </button>

        <div className="flex shrink-0 items-center gap-1.5 text-[10.5px] tabular-nums">
          {gitRepo ? (
            readiness === "missing" ? (
              <span className="text-destructive">Missing</span>
            ) : readiness === "error" ? (
              <span className="text-destructive" title={gitRepo.statusError ?? undefined}>
                Error
              </span>
            ) : gitRepo.clean ? (
              <span className="harbor-text-success">Clean</span>
            ) : (
              <span className="font-mono">
                <span className="harbor-text-success">+{gitRepo.additions}</span>{" "}
                <span className="text-destructive">-{gitRepo.deletions}</span>
              </span>
            )
          ) : null}

          {!isRef &&
          gitRepo &&
          ((gitRepo.aheadCommits ?? 0) > 0 || (gitRepo.behindCommits ?? 0) > 0) ? (
            <span className="harbor-text-info font-mono text-[10px]">
              {(gitRepo.aheadCommits ?? 0) > 0 ? `↑${gitRepo.aheadCommits}` : ""}
              {(gitRepo.behindCommits ?? 0) > 0 ? `↓${gitRepo.behindCommits}` : ""}
            </span>
          ) : null}

          {!isSub ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label={`More actions for ${member.directory}`}
                  disabled={busy}
                  className="inline-flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <Icon name="MoreHorizontal" className="size-3.5" aria-hidden />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                data-harbor-overlay="dialog-popover"
                className={Z_DIALOG_POPOVER}
              >
                {!isRef && onDispatchInRepo ? (
                  <DropdownMenuItem onSelect={onDispatchInRepo}>
                    <Icon name="Plus" className="mr-2 size-3.5" aria-hidden />
                    Dispatch thread here
                  </DropdownMenuItem>
                ) : null}
                {isRef ? (
                  <DropdownMenuItem onSelect={onStartUpgradeRef}>
                    <Icon name="GitBranch" className="mr-2 size-3.5" aria-hidden />
                    Init worktree…
                  </DropdownMenuItem>
                ) : (
                  <DropdownMenuItem onSelect={onStartRenameBranch}>
                    <Icon name="GitBranch" className="mr-2 size-3.5" aria-hidden />
                    Rename branch…
                  </DropdownMenuItem>
                )}
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  className="text-destructive focus:text-destructive"
                  onSelect={onRequestRemove}
                >
                  <Icon name="Trash2" className="mr-2 size-3.5" aria-hidden />
                  {isRef ? "Remove ref" : "Remove repo…"}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </div>
      </div>

      {/* Line 2: branch/path + threads + PR + compact actions */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 pl-5">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 text-[10.5px] text-muted-foreground">
          {isRef ? (
            <span className="truncate font-mono" title={member.repositoryPath}>
              {formatHomePathForDisplay(member.repositoryPath)}
            </span>
          ) : (
            <span className="inline-flex max-w-[10.5rem] items-center gap-0.5 truncate font-mono">
              <Icon name="GitBranch" className="size-2.5 shrink-0 opacity-70" aria-hidden />
              <span className="truncate" title={branchLabel}>
                {branchLabel}
              </span>
            </span>
          )}

          {activeThreads && activeThreads.total > 0 && onFilterThreads ? (
            <button
              type="button"
              onClick={onFilterThreads}
              className={cn(
                "inline-flex shrink-0 items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[10px] font-medium tabular-nums",
                activeThreads.needsYou > 0
                  ? "harbor-badge-warning"
                  : "bg-muted text-muted-foreground hover:bg-state-hover hover:text-foreground",
              )}
            >
              <Icon name="MessageSquare" className="size-2.5" aria-hidden />
              <span>{activeThreads.total}</span>
            </button>
          ) : null}

          {pullRequest && prView ? (
            <button
              type="button"
              onClick={() => onOpenPr(pullRequest.url)}
              title={pullRequest.title}
              className="inline-flex items-center gap-0.5 rounded bg-muted px-1.5 py-0.5 text-[10px] text-foreground hover:bg-accent"
            >
              <span className="font-mono">#{pullRequest.number}</span>
              <span>{prView.label}</span>
            </button>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {isRef ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-6 px-2 text-[10.5px]"
              disabled={busy}
              onClick={onStartUpgradeRef}
            >
              Init worktree
            </Button>
          ) : (
            <>
              {canPush ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-6 px-2 text-[10.5px]"
                  disabled={pushing}
                  onClick={onPush}
                >
                  Push
                </Button>
              ) : null}
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-6 px-2 text-[10.5px]"
                onClick={onOpenDiffAndCommit}
              >
                Diff
              </Button>
              {gitRepo ? (
                <Button
                  type="button"
                  variant={isSelected ? "secondary" : "ghost"}
                  size="sm"
                  className="h-6 px-1.5 text-[10.5px]"
                  onClick={onToggleInspect}
                >
                  {isSelected ? "Hide" : "Inspect"}
                </Button>
              ) : null}
            </>
          )}
        </div>
      </div>

      {/* Inline branch rename / ref-to-worktree upgrade editor */}
      {isEditingBranch ? (
        <div className="grid gap-1 pt-1">
          <div className="flex items-center gap-1.5">
            <Input
              autoFocus
              value={branchDraft}
              maxLength={200}
              disabled={busy}
              onChange={(e) => onBranchDraftChange(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  onSubmitBranchEdit();
                } else if (e.key === "Escape") {
                  onCancelBranchEdit();
                }
              }}
              className="h-6 flex-1 font-mono text-2xs"
            />
            <Button
              size="sm"
              className="h-6 px-2 text-2xs"
              disabled={busy || trimmedDraft.length === 0 || branchDraftInvalid}
              onClick={onSubmitBranchEdit}
            >
              {isUpgradingRef ? "Create" : "Save"}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-2xs"
              onClick={onCancelBranchEdit}
            >
              Cancel
            </Button>
          </div>
          {branchDraftInvalid ? (
            <p className="text-[10px] text-destructive">
              Invalid git branch name (no spaces, &quot;..&quot;, or trailing &quot;/&quot;).
            </p>
          ) : null}
        </div>
      ) : null}

      {/* Inline removal confirmation */}
      {isRemoving ? (
        <div className="flex min-w-0 items-start gap-2 rounded-md bg-destructive/10 px-2 py-1.5">
          <p className="min-w-0 flex-1 text-2xs text-destructive">
            {removingMessage ??
              "Its worktree is removed and its threads are archived. The branch is kept."}
          </p>
          <Button
            variant="ghost"
            size="sm"
            className="h-6 shrink-0 px-2 text-2xs"
            disabled={busy}
            onClick={onCancelRemove}
          >
            Keep
          </Button>
          <Button
            variant="destructive"
            size="sm"
            className="h-6 shrink-0 px-2 text-2xs"
            disabled={busy}
            onClick={() => onConfirmRemove(removingMessage !== null)}
          >
            {removingMessage === null ? "Remove" : "Force remove"}
          </Button>
        </div>
      ) : null}
    </li>
  );
}

/**
 * External workspace row surfaced in Delivery for linked/adopted threads so
 * uncommitted diffs from linked external checkouts appear truthfully without
 * polluting individual thread cards.
 */
export function LinkedWorkspaceCard({
  workspace,
  adopting,
  onOpenThread,
  onOpenPr,
  onAdopt,
}: {
  readonly workspace: FeatureLinkedWorkspaceSummary;
  readonly adopting: boolean;
  readonly onOpenThread: () => void;
  readonly onOpenPr: (url: string) => void;
  readonly onAdopt?: () => void;
}) {
  const prView = workspace.pullRequest
    ? pullRequestPresentation(workspace.pullRequest)
    : null;
  const hasDiff =
    workspace.changes !== null &&
    (workspace.changes.insertions > 0 || workspace.changes.deletions > 0);

  return (
    <li className="grid gap-1.5 rounded-md border border-border/75 bg-muted/15 px-2.5 py-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <Icon name="Link" className="size-3 shrink-0 text-primary" aria-hidden />
          <span className="min-w-0 truncate text-xs font-medium text-foreground">
            {workspace.projectName}
          </span>
          <span className="shrink-0 rounded bg-muted px-1 py-0.5 text-[9.5px] text-muted-foreground">
            {workspace.origin === "adopted" ? "Adopted" : "Linked"}
          </span>
        </div>
        {hasDiff && workspace.changes ? (
          <span className="shrink-0 font-mono text-[10.5px] tabular-nums">
            <span className="harbor-text-success">+{workspace.changes.insertions}</span>{" "}
            <span className="text-destructive">-{workspace.changes.deletions}</span>
          </span>
        ) : (
          <span className="shrink-0 text-[10.5px] text-muted-foreground">Clean</span>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-1.5 pl-[18px]">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 text-[10.5px] text-muted-foreground">
          {workspace.branchName ? (
            <span className="inline-flex max-w-[9rem] items-center gap-0.5 truncate font-mono">
              <Icon name="GitBranch" className="size-2.5 shrink-0 opacity-70" aria-hidden />
              <span className="truncate">{workspace.branchName}</span>
            </span>
          ) : null}
          <span className="tabular-nums">
            {workspace.threadCount}{" "}
            {workspace.threadCount === 1 ? "thread" : "threads"}
          </span>
          {workspace.pullRequest && prView ? (
            <button
              type="button"
              onClick={() => {
                if (workspace.pullRequest) onOpenPr(workspace.pullRequest.url);
              }}
              title={workspace.pullRequest.title}
              className="inline-flex items-center gap-0.5 rounded bg-muted px-1 py-0.5 text-[10px] text-foreground hover:bg-accent"
            >
              <span className="font-mono">#{workspace.pullRequest.number}</span>
              <span>{prView.label}</span>
            </button>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-6 px-2 text-[10.5px]"
            onClick={onOpenThread}
          >
            Open
          </Button>
          {workspace.origin === "linked" && onAdopt ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-6 px-2 text-[10.5px]"
              disabled={adopting}
              onClick={onAdopt}
            >
              {adopting ? "Adopting…" : "Adopt"}
            </Button>
          ) : null}
        </div>
      </div>
    </li>
  );
}
