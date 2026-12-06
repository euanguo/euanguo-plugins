import { Z_DIALOG_POPOVER } from "@/components/ui/overlay-layers";
import { HarborTooltip } from "@/components/ui/tooltip";
import { Badge } from "@bb-ui/badge";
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
import { TableCell, TableRow } from "@bb-ui/table";
import {
  canPushFeatureRepo,
  deliveryRepoReadiness,
  type FeatureRepoGitStatus,
} from "@/lib/domain/feature-git";
import { validBranchName } from "@/lib/domain/feature-materialize";
import type { FeatureRepoThreadSummary } from "@/lib/domain/feature-thread-board";
import type { WorkspacePullRequest } from "@/lib/domain/pull-request";
import { pullRequestPresentation } from "@/lib/domain/pull-request-presentation";
import { cn } from "@/lib/ui/utils";

export function DeliveryMatrixRow({
  repo,
  pullRequest,
  activeThreads,
  isSelected,
  busy = false,
  pushing,
  isEditingBranch = false,
  isUpgradingRef = false,
  branchDraft = "",
  isRemoving = false,
  removingMessage = null,
  onBranchDraftChange,
  onSubmitBranchEdit,
  onCancelBranchEdit,
  onToggleInspect,
  onPush,
  onOpenDiffAndCommit,
  onOpenPr,
  onFilterThreads,
  onDispatchInRepo,
  onStartRenameBranch,
  onStartUpgradeRef,
  onRequestRemove,
  onCancelRemove,
  onConfirmRemove,
}: {
  readonly repo: FeatureRepoGitStatus;
  readonly pullRequest: WorkspacePullRequest | null;
  readonly activeThreads?: FeatureRepoThreadSummary;
  readonly isSelected: boolean;
  readonly busy?: boolean;
  readonly pushing: boolean;
  readonly isEditingBranch?: boolean;
  readonly isUpgradingRef?: boolean;
  readonly branchDraft?: string;
  readonly isRemoving?: boolean;
  readonly removingMessage?: string | null;
  readonly onBranchDraftChange?: (value: string) => void;
  readonly onSubmitBranchEdit?: () => void;
  readonly onCancelBranchEdit?: () => void;
  readonly onToggleInspect: () => void;
  readonly onPush: () => void;
  readonly onOpenDiffAndCommit: () => void;
  readonly onOpenPr: (url: string) => void;
  readonly onFilterThreads?: () => void;
  readonly onDispatchInRepo?: () => void;
  readonly onStartRenameBranch?: () => void;
  readonly onStartUpgradeRef?: () => void;
  readonly onRequestRemove?: () => void;
  readonly onCancelRemove?: () => void;
  readonly onConfirmRemove?: (force: boolean) => void;
}) {
  const prView = pullRequest ? pullRequestPresentation(pullRequest) : null;
  const readiness = deliveryRepoReadiness(repo);
  const counts = [
    repo.stagedFiles > 0 ? `${repo.stagedFiles}S` : null,
    repo.unstagedFiles > 0 ? `${repo.unstagedFiles}U` : null,
    repo.untrackedFiles > 0 ? `${repo.untrackedFiles}?` : null,
  ]
    .filter(Boolean)
    .join(" ");
  const trimmedDraft = branchDraft.trim();
  const branchDraftInvalid = trimmedDraft.length > 0 && !validBranchName(trimmedDraft);
  const hasSecondaryActions =
    (repo.role !== "ref" && (onDispatchInRepo !== undefined || onStartRenameBranch !== undefined)) ||
    (repo.role === "ref" && onStartUpgradeRef !== undefined) ||
    onRequestRemove !== undefined;

  return (
    <>
      <TableRow
        className={cn(
          "border-b border-border/60 transition-colors last:border-b-0",
          isSelected ? "bg-accent/35 hover:bg-accent/35" : "hover:bg-muted/25",
        )}
      >
        <TableCell className="px-3 py-2 align-middle">
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              variant="link"
              size="sm"
              onClick={onToggleInspect}
              className="h-auto min-w-0 justify-start gap-1.5 p-0 text-left text-2xs font-medium text-foreground"
            >
              <Icon
                name={repo.role === "ref" ? "Link" : "FolderGit"}
                className="size-3.5 shrink-0 text-muted-foreground"
                aria-hidden
              />
              <span className="truncate">{repo.directory}</span>
              <Badge
                variant="secondary"
                className="px-1 py-0.5 text-[10px] font-normal text-muted-foreground"
              >
                {repo.role === "ref" ? "Ref" : repo.role === "submodule" ? "Sub" : "WT"}
              </Badge>
            </Button>
            {activeThreads && activeThreads.total > 0 && onFilterThreads ? (
              <HarborTooltip
                content={`${activeThreads.total} active thread${activeThreads.total === 1 ? "" : "s"} in ${repo.directory}${activeThreads.needsYou > 0 ? ` (${activeThreads.needsYou} need you)` : activeThreads.working > 0 ? ` (${activeThreads.working} working)` : ""} — open in Threads`}
              >
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={onFilterThreads}
                  className={cn(
                    "h-auto shrink-0 gap-0.5 rounded-full px-1.5 py-0.5 text-[10px] font-medium tabular-nums shadow-none",
                    activeThreads.needsYou > 0
                      ? "harbor-badge-warning hover:opacity-90"
                      : "bg-muted text-muted-foreground hover:bg-state-hover hover:text-foreground",
                  )}
                >
                  <Icon name="MessageSquare" className="size-2.5 shrink-0" aria-hidden />
                  <span>{activeThreads.total}</span>
                </Button>
              </HarborTooltip>
            ) : null}
          </div>
        </TableCell>
        <TableCell className="px-2 py-2 align-middle font-mono text-[11px] text-foreground/90">
          <div className="max-w-[14rem] truncate" title={repo.branch ?? "detached"}>
            {repo.branch ?? "detached"}
          </div>
          {repo.upstream ? (
            <div className="max-w-[14rem] truncate text-[10px] text-muted-foreground">
              → {repo.upstream}
            </div>
          ) : null}
        </TableCell>
        <TableCell className="px-2 py-2 align-middle tabular-nums">
          {readiness === "missing" ? (
            <span className="text-destructive">Missing</span>
          ) : readiness === "error" ? (
            <span className="text-destructive" title={repo.statusError ?? undefined}>
              Error
            </span>
          ) : repo.clean ? (
            <span className="harbor-text-success">Clean</span>
          ) : (
            <div className="flex flex-col">
              <span>
                <span className="harbor-text-success">+{repo.additions}</span>{" "}
                <span className="text-destructive">-{repo.deletions}</span>
              </span>
              {counts ? (
                <span className="font-mono text-[10px] text-muted-foreground">
                  {counts}
                </span>
              ) : null}
            </div>
          )}
        </TableCell>
        <TableCell className="px-2 py-2 align-middle tabular-nums text-muted-foreground">
          {repo.role === "ref" ? (
            "—"
          ) : (repo.aheadCommits ?? 0) > 0 || (repo.behindCommits ?? 0) > 0 ? (
            <span className="font-mono">
              {(repo.aheadCommits ?? 0) > 0 ? `↑${repo.aheadCommits} ` : ""}
              {(repo.behindCommits ?? 0) > 0 ? `↓${repo.behindCommits}` : ""}
            </span>
          ) : repo.upstream ? (
            "Synced"
          ) : (
            "Local"
          )}
        </TableCell>
        <TableCell className="px-2 py-2 align-middle">
          {pullRequest && prView ? (
            <HarborTooltip content={pullRequest.title}>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => onOpenPr(pullRequest.url)}
                className="h-auto gap-1 px-1.5 py-0.5 text-[10px] font-normal text-foreground shadow-none"
              >
                <span className="font-mono">#{pullRequest.number}</span>
                <span>{prView.label}</span>
              </Button>
            </HarborTooltip>
          ) : (
            <span className="text-muted-foreground">—</span>
          )}
        </TableCell>
        <TableCell className="px-3 py-2 text-right align-middle">
          <div className="inline-flex items-center justify-end gap-1">
            {repo.role === "ref" && onStartUpgradeRef ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-6 px-2 text-2xs"
                disabled={busy}
                onClick={onStartUpgradeRef}
              >
                Init worktree
              </Button>
            ) : null}
            {canPushFeatureRepo(repo) ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-6 px-2 text-2xs"
                disabled={pushing}
                onClick={onPush}
              >
                Push
              </Button>
            ) : null}
            {repo.role !== "ref" ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-6 px-2 text-2xs"
                onClick={onOpenDiffAndCommit}
              >
                Open Diff &amp; Commit
              </Button>
            ) : null}
            <Button
              type="button"
              variant={isSelected ? "secondary" : "ghost"}
              size="sm"
              className="h-6 px-2 text-2xs"
              onClick={onToggleInspect}
            >
              {isSelected ? "Hide" : "Inspect"}
            </Button>
            {hasSecondaryActions ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    disabled={busy}
                    aria-label={`More actions for ${repo.directory}`}
                    className="size-6 rounded-md text-muted-foreground hover:bg-state-hover hover:text-foreground disabled:opacity-50"
                  >
                    <Icon name="MoreHorizontal" className="size-3.5" aria-hidden />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="end"
                  data-harbor-overlay="dialog-popover"
                  className={Z_DIALOG_POPOVER}
                >
                  {repo.role !== "ref" && onDispatchInRepo ? (
                    <DropdownMenuItem onSelect={onDispatchInRepo}>
                      <Icon name="Plus" className="mr-2 size-3.5" aria-hidden />
                      Dispatch thread here
                    </DropdownMenuItem>
                  ) : null}
                  {repo.role === "ref" && onStartUpgradeRef ? (
                    <DropdownMenuItem onSelect={onStartUpgradeRef}>
                      <Icon name="GitBranch" className="mr-2 size-3.5" aria-hidden />
                      Init worktree…
                    </DropdownMenuItem>
                  ) : onStartRenameBranch ? (
                    <DropdownMenuItem onSelect={onStartRenameBranch}>
                      <Icon name="GitBranch" className="mr-2 size-3.5" aria-hidden />
                      Rename branch…
                    </DropdownMenuItem>
                  ) : null}
                  {onRequestRemove ? (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        className="text-destructive focus:text-destructive"
                        onSelect={onRequestRemove}
                      >
                        <Icon name="Trash2" className="mr-2 size-3.5" aria-hidden />
                        {repo.role === "ref" ? "Remove ref" : "Remove repo…"}
                      </DropdownMenuItem>
                    </>
                  ) : null}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </div>
        </TableCell>
      </TableRow>

      {isEditingBranch && onBranchDraftChange && onSubmitBranchEdit && onCancelBranchEdit ? (
        <TableRow className="border-b border-border/60 bg-muted/20 last:border-b-0 hover:bg-muted/20">
          <TableCell colSpan={6} className="px-3 py-2">
            <div className="grid gap-1">
              <div className="flex items-center gap-2">
                <span className="shrink-0 text-2xs text-muted-foreground">
                  {isUpgradingRef
                    ? `New worktree branch for ${repo.directory}:`
                    : `Rename branch for ${repo.directory}:`}
                </span>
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
                  className="h-6 max-w-xs flex-1 font-mono text-2xs"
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
          </TableCell>
        </TableRow>
      ) : null}

      {isRemoving && onCancelRemove && onConfirmRemove ? (
        <TableRow className="border-b border-border/60 bg-destructive/10 last:border-b-0 hover:bg-destructive/10">
          <TableCell colSpan={6} className="px-3 py-2">
            <div className="flex items-center justify-between gap-2">
              <p className="min-w-0 flex-1 text-2xs text-destructive">
                {removingMessage ??
                  "Its worktree is removed and its threads are archived. The branch is kept."}
              </p>
              <div className="flex shrink-0 items-center gap-1.5">
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-6 px-2 text-2xs"
                  disabled={busy}
                  onClick={onCancelRemove}
                >
                  Cancel
                </Button>
                <Button
                  variant="destructive"
                  size="sm"
                  className="h-6 px-2 text-2xs"
                  disabled={busy}
                  onClick={() => onConfirmRemove(removingMessage !== null)}
                >
                  {removingMessage !== null ? "Remove anyway" : "Remove"}
                </Button>
              </div>
            </div>
          </TableCell>
        </TableRow>
      ) : null}
    </>
  );
}
