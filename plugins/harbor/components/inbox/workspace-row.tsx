import { memo, useCallback, useId } from "react";

import { FamilyRow } from "@/components/inbox/family-row";
import { FamilyStatusIcon, familyStatusColor } from "@/components/inbox/family-status";
import { PageControls } from "@/components/inbox/page-controls";
import { RemoveWorktreeDialog } from "@/components/inbox/remove-worktree-dialog";
import {
  RowActionButton,
  RowActions,
  RowDisclosure,
  useRowReveal,
} from "@/components/inbox/row-actions";
import { RowMenu, RowMenuButton } from "@/components/inbox/row-context-menu";
import {
  ChangeCounts,
  HostDeviceBadge,
  PullRequestMetadata,
  WorkspaceConflictBadge,
} from "@/components/inbox/row-metadata";
import { RollupJump } from "@/components/inbox/rollup-badge";
import { WorkspaceNameField } from "@/components/inbox/workspace-name-field";
import { Button } from "@bb-ui/button";
import { DialogActions } from "@/components/ui/control";
import { InfoCard } from "@/components/ui/hover-card";
import { Icon } from "@bb-ui/icon";
import { Modal } from "@/components/ui/modal";
import { useListAutoAnimate } from "@/hooks/use-list-auto-animate";
import { usePagedRows } from "@/hooks/use-paged-rows";
import { useWorkspaceRow } from "@/hooks/use-workspace-row";
import { familyStatusPresentation } from "@/lib/domain/family-status";
import { renameIntent } from "@/lib/domain/groups";
import { visibleRows } from "@/lib/domain/paging";
import type { WorkspacePullRequest } from "@/lib/domain/pull-request";
import { pullRequestPresentation } from "@/lib/domain/pull-request-presentation";
import type { WorkspaceNode } from "@/lib/domain/tree";
import type { Workspace } from "@/lib/domain/workspace-index";
import {
  hasWorkspaceCardSecondLine,
  type workspaceGlyphKind,
  workspaceTypeIcon,
} from "@/lib/domain/workspace-view";
import { cn } from "@/lib/ui/utils";

const EMPTY_WORKSPACE_CLASS = "ml-2.5 py-1 pl-2 text-2xs text-muted-foreground sm:ml-3.5 sm:pl-2.5";

/**
 * Unified workspace row rendered in both sidebar modes:
 * - `variant="card"` (`Workspaces`): compact row opening the best conversation.
 * - `variant="group"` (`Threads`): expandable worktree section above its families.
 */
export const WorkspaceRow = memo(function WorkspaceRow({
  node,
  projectId,
  projectName,
  variant,
  displayPrefix,
  displayLabelOverride,
}: {
  node: WorkspaceNode;
  projectId: string;
  projectName: string;
  variant: "card" | "group";
  displayPrefix?: string;
  displayLabelOverride?: string;
}) {
  const row = useWorkspaceRow({ node, projectId, projectName, variant });
  const reveal = useRowReveal<HTMLDivElement>();
  const mergedRowRef = useCallback(
    (el: HTMLDivElement | null) => {
      reveal.ref.current = el;
      row.rowRef.current = el;
    },
    [reveal.ref, row.rowRef],
  );
  const listId = useId();
  const attachListAutoAnimateRef = useListAutoAnimate<HTMLUListElement>();
  const isCard = variant === "card";
  const paged = usePagedRows({
    total: node.families.length,
    pageSize: row.treeActions.preferences.pageSize,
    searching: row.live.searching,
  });
  const visibleFamilies = isCard
    ? []
    : visibleRows(
        node.families,
        paged.visibleCount,
        row.live.activeThreadId,
        (family) => family.root.id,
      );

  const label = isCard ? row.rowLabel.label : row.ref.label;
  const showRollup = !isCard && (!row.expanded || paged.hasMore);
  const branchDetailVisible = row.showBranchDetail && !displayLabelOverride;
  const hasSecondLine = hasWorkspaceCardSecondLine({
    showBranchDetail: branchDetailVisible,
    showConflict: row.showConflictBadge,
    showHost: row.showHostBadge,
    showThreadCount: row.showThreadCount && row.threadCount > 1,
    showPullRequest: row.showPullRequest,
    showDiff: row.showDiffCounts,
    showLastActive: row.lastActiveLabel !== null,
  });
  const isTwoLineCard =
    isCard && row.workspaceRowLayout === "two-line" && hasSecondLine;
  const effectiveActionsMode =
    row.actionsVisibility === "hover" && row.coarse
      ? "always"
      : row.actionsVisibility;
  const quickActionsShown =
    effectiveActionsMode === "always" ||
    (effectiveActionsMode === "hover" && (reveal.revealed || row.active));
  const actionButtonClass =
    effectiveActionsMode === "hover" && !quickActionsShown
      ? "pointer-events-none w-0 overflow-hidden opacity-0"
      : undefined;
  const actionButtonTabIndex =
    effectiveActionsMode === "hover" && !quickActionsShown ? -1 : 0;

  const statusActive =
    node.rollup.kind === "failed" ||
    node.rollup.kind === "needs-you" ||
    node.rollup.kind === "working" ||
    node.rollup.kind === "unread";
  const statusPres = familyStatusPresentation(node.rollup.kind);
  const leadingGlyph = (
    <span
      className={cn(
        "pointer-events-none relative flex size-4 shrink-0 items-center justify-center",
        isTwoLineCard && "mt-0.5",
      )}
    >
      {row.workspaceGlyphMode === "separate" ? (
        <>
          <Icon
            name={workspaceTypeIcon(row.ref)}
            aria-hidden
            className="size-3.5 text-muted-foreground/65"
          />
          {row.statusDisplay !== "off" && statusActive ? (
            <span
              role="img"
              data-harbor-status-dot={node.rollup.kind}
              aria-label={statusPres.label}
              title={`${statusPres.label}: ${statusPres.description}`}
              className="absolute -bottom-0.5 -right-0.5 size-2 rounded-full ring-[1.5px] ring-sidebar"
              style={{ backgroundColor: familyStatusColor(statusPres) }}
            />
          ) : null}
        </>
      ) : (
        <WorkspaceGlyph
          kind={row.glyphKind}
          statusDisplay={row.statusDisplay}
          node={node}
          pullRequest={row.pullRequest}
          workspace={row.ref}
        />
      )}
    </span>
  );

  const badges = (
    <WorkspaceBadges
      showConflict={row.showConflictBadge}
      showHost={row.showHostBadge}
      hostName={row.hostName}
      hostMeta={row.hostMeta}
      hostIcon={row.hostIcon}
      hostCompact={row.hostCompact}
      remote={row.isRemoteHost}
      showThreadCount={isCard && row.showThreadCount}
      threadCount={row.threadCount}
      showPullRequest={row.showPullRequest}
      pullRequest={row.pullRequest}
      showDiffCounts={row.showDiffCounts}
      diffDisplayMode={row.diffDisplayMode}
      changes={row.changes}
    />
  );

  const rowActions = isCard ? (
    effectiveActionsMode === "off" ? null : (
      <RowActions className="pointer-events-auto relative">
        <RowActionButton
          label={row.newThreadLabel}
          icon="Plus"
          disabled={!row.canOpenNewThread}
          tabIndex={actionButtonTabIndex}
          className={actionButtonClass}
          onClick={row.openNewThread}
        />
        <RowMenuButton label={`Actions for ${label}`} items={row.workspaceMenu.items} />
      </RowActions>
    )
  ) : (
    <RowActions className="pointer-events-auto">
      {showRollup ? (
        <RollupJump
          rollup={node.rollup}
          onJump={(threadId) => {
            row.actions.open(threadId);
            row.treeActions.onNavigate();
          }}
          onFallback={() => row.setExpanded(!row.expanded)}
        />
      ) : null}
      {effectiveActionsMode === "off" ? null : (
        <>
          <RowActionButton
            label={row.newThreadLabel}
            icon="Plus"
            disabled={!row.canOpenNewThread}
            tabIndex={actionButtonTabIndex}
            className={actionButtonClass}
            onClick={row.openNewThread}
          />
          <RowMenuButton label={`Actions for ${label}`} items={row.workspaceMenu.items} />
        </>
      )}
      <RowDisclosure
        label={`${row.expanded ? "Collapse" : "Expand"} ${label}`}
        expanded={row.expanded}
        controls={listId}
        onToggle={() => row.setExpanded(!row.expanded)}
      />
    </RowActions>
  );

  return (
    <section
      aria-label={label}
      data-harbor-workspace-card={isCard ? row.ref.key : undefined}
      onDragOver={row.onSectionDragOver}
      onDrop={row.onSectionDrop}
    >
      <InfoCard
        trigger={
          <RowMenu
            label={`Actions for ${label}`}
            items={row.workspaceMenu.items}
            dialog={row.workspaceMenu.dialog}
          >
            <div
              ref={mergedRowRef}
              {...reveal.handlers}
              data-active={row.active ? "true" : undefined}
              className={cn(
                "group/ws relative flex w-full gap-1.5 rounded-md pr-1.5",
                isCard
                  ? isTwoLineCard
                    ? "min-h-11 py-1.5 pl-2"
                    : "min-h-7 pl-2 [@media(pointer:coarse)]:min-h-10 [@media(pointer:coarse)]:py-1"
                  : "pl-2.5 sm:pl-3.5",
                row.renaming || !isTwoLineCard ? "items-center" : "items-start",
                !isCard &&
                  (row.stacked
                    ? "min-h-11 py-1"
                    : "h-7 [@media(pointer:coarse)]:h-auto [@media(pointer:coarse)]:min-h-10 [@media(pointer:coarse)]:py-1"),
                row.active ? "bg-sidebar-accent" : "hover:bg-sidebar-accent/50",
              )}
            >
              {row.renaming && row.ref.environmentId !== null ? (
                <WorkspaceNameField
                  inputRef={row.renameInput}
                  initial={row.ref.alias ?? row.ref.branch ?? ""}
                  fallback={row.ref.label}
                  ariaLabel={`Rename worktree ${label}`}
                  onCommit={(draft) => {
                    const next = renameIntent(draft, row.ref.alias ?? "");
                    row.setRenaming(false);
                    if (next !== null && row.ref.environmentId !== null) {
                      row.treeActions.onRenameWorktree(row.ref.environmentId, next);
                    }
                  }}
                  onCancel={() => row.setRenaming(false)}
                />
              ) : (
                <>
                  <button
                    type="button"
                    draggable={row.canReorder}
                    aria-expanded={isCard ? undefined : row.expanded}
                    aria-controls={isCard ? undefined : listId}
                    aria-current={row.active ? "page" : undefined}
                    aria-keyshortcuts={
                      !isCard && row.canReorder ? "Alt+ArrowUp Alt+ArrowDown" : undefined
                    }
                    aria-label={
                      isCard
                        ? row.rowLabel.label
                        : `${row.expanded ? "Collapse" : "Expand"} ${label}. ${row.canReorder ? "Drag this row to reorder worktrees, or press Alt+Up or Alt+Down." : "Worktree reordering is unavailable."}`
                    }
                    onPointerDown={() => {
                      row.dragStarted.current = false;
                    }}
                    onClick={(event) => {
                      if (row.dragStarted.current) {
                        event.preventDefault();
                        return;
                      }
                      if (isCard) row.openCard();
                      else row.setExpanded(!row.expanded);
                    }}
                    onDragStart={row.onButtonDragStart}
                    onKeyDown={row.onButtonKeyDown}
                    className={cn(
                      "absolute inset-0 z-[1] rounded-md focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                      row.canReorder && "cursor-grab active:cursor-grabbing",
                    )}
                  />
                  {isCard ? (
                    isTwoLineCard ? (
                      <>
                        {leadingGlyph}
                        <div className="pointer-events-none relative flex min-w-0 flex-1 flex-col gap-0.5">
                          <div className="flex min-w-0 items-center gap-1.5">
                            {displayPrefix && !displayLabelOverride ? (
                              <span className="shrink-0 truncate text-xs font-medium text-foreground/90">
                                {displayPrefix}
                                <span className="mx-1 text-muted-foreground/60">·</span>
                              </span>
                            ) : null}
                            <span
                              className={cn(
                                "min-w-0 flex-1 truncate text-xs",
                                row.rowLabel.labelIsBranch && !displayLabelOverride
                                  ? "font-mono text-2xs text-muted-foreground/80"
                                  : "text-foreground/85",
                              )}
                            >
                              {displayLabelOverride ?? row.rowLabel.label}
                            </span>
                            {rowActions}
                          </div>
                          <div
                            data-harbor-workspace-line="2"
                            data-harbor-workspace-align={row.workspaceMetaAlign}
                            className={cn(
                              "flex min-w-0 items-center gap-1.5 overflow-hidden text-2xs tabular-nums text-muted-foreground",
                              row.workspaceMetaAlign === "right" && "justify-end",
                            )}
                          >
                            {branchDetailVisible && row.rowLabel.detail !== null ? (
                              <span
                                title={`Branch: ${row.rowLabel.detail}`}
                                className="min-w-0 max-w-[9.5rem] shrink truncate rounded bg-muted/60 px-1 font-mono text-muted-foreground/85"
                              >
                                {row.rowLabel.detail}
                              </span>
                            ) : null}
                            {row.workspaceMetaAlign === "spread" ? (
                              row.showConflictBadge ||
                              row.showHostBadge ||
                              (row.showThreadCount && row.threadCount > 1) ||
                              row.showPullRequest ||
                              row.showDiffCounts ||
                              row.lastActiveLabel !== null ? (
                                <span className="ml-auto flex shrink-0 items-center justify-end gap-1.5">
                                  {badges}
                                  {row.lastActiveLabel !== null ? (
                                    <span
                                      className="shrink-0 text-muted-foreground/70"
                                      title="Last active"
                                    >
                                      {row.lastActiveLabel}
                                    </span>
                                  ) : null}
                                </span>
                              ) : null
                            ) : (
                              <span className="flex shrink-0 items-center gap-1.5">
                                {badges}
                                {row.lastActiveLabel !== null ? (
                                  <span
                                    className="shrink-0 text-muted-foreground/70"
                                    title="Last active"
                                  >
                                    {row.lastActiveLabel}
                                  </span>
                                ) : null}
                              </span>
                            )}
                          </div>
                        </div>
                      </>
                    ) : (
                      <>
                        {leadingGlyph}
                        {displayPrefix && !displayLabelOverride ? (
                          <span className="pointer-events-none relative shrink-0 truncate text-xs font-medium text-foreground/90">
                            {displayPrefix}
                            <span className="mx-1 text-muted-foreground/60">·</span>
                          </span>
                        ) : null}
                        <span
                          className={cn(
                            "pointer-events-none relative min-w-0 flex-1 truncate text-xs",
                            row.rowLabel.labelIsBranch && !displayLabelOverride
                              ? "font-mono text-2xs text-muted-foreground/80"
                              : "text-foreground/85",
                          )}
                        >
                          {displayLabelOverride ?? row.rowLabel.label}
                        </span>
                        {branchDetailVisible && row.rowLabel.detail !== null ? (
                          <span
                            title={`Branch: ${row.rowLabel.detail}`}
                            className="pointer-events-none relative max-w-[6.5rem] shrink-0 truncate font-mono text-2xs text-muted-foreground/80"
                          >
                            {row.rowLabel.detail}
                          </span>
                        ) : null}
                        {hasSecondLine ? (
                          <span className="pointer-events-none relative flex shrink-0 items-center gap-1.5 text-2xs tabular-nums text-muted-foreground">
                            {badges}
                            {row.lastActiveLabel !== null ? (
                              <span
                                className="shrink-0 text-muted-foreground/70"
                                title="Last active"
                              >
                                {row.lastActiveLabel}
                              </span>
                            ) : null}
                          </span>
                        ) : null}
                        {rowActions}
                      </>
                    )
                  ) : (
                    <div
                      className={cn(
                        "pointer-events-none relative flex min-w-0 flex-1",
                        row.stacked ? "flex-col gap-0.5" : "items-center gap-1.5",
                      )}
                    >
                      {row.stacked ? (
                        <>
                          <span className="flex min-w-0 max-w-full items-center gap-1.5">
                            <span className="min-w-0 flex-1 truncate text-xs text-foreground/80">
                              {displayLabelOverride ??
                                (displayPrefix
                                  ? `${displayPrefix} · ${row.rowLabel.label}`
                                  : row.rowLabel.label)}
                            </span>
                            {badges}
                          </span>
                          <span className="flex min-w-0 max-w-full items-center gap-1.5">
                            <span className="flex min-w-0 flex-1 items-center gap-1 truncate">
                              <Icon
                                name={row.ref.kind === "git-worktree" ? "FolderGit" : "GitBranch"}
                                aria-label="Branch"
                                className="size-3 shrink-0 text-muted-foreground/60"
                              />
                              <span className="truncate font-mono text-2xs text-muted-foreground/80">
                                {row.rowLabel.detail}
                              </span>
                            </span>
                            {rowActions}
                          </span>
                        </>
                      ) : (
                        <>
                          <Icon
                            name={workspaceTypeIcon(row.ref)}
                            className="size-3 shrink-0 text-muted-foreground/60"
                            aria-hidden
                          />
                          {displayPrefix && !displayLabelOverride ? (
                            <span className="shrink-0 truncate text-xs font-medium text-foreground/85">
                              {displayPrefix}
                              <span className="mx-1 text-muted-foreground/60">·</span>
                            </span>
                          ) : null}
                          <span
                            className={cn(
                              "min-w-0 flex-1 truncate text-xs",
                              row.rowLabel.labelIsBranch && !displayLabelOverride
                                ? "font-mono text-2xs text-muted-foreground/80"
                                : "text-foreground/80",
                            )}
                          >
                            {displayLabelOverride ?? row.rowLabel.label}
                          </span>
                          {row.rowLabel.detail === null || displayLabelOverride ? null : (
                            <span className="min-w-0 max-w-full truncate font-mono text-2xs text-muted-foreground/80">
                              {row.rowLabel.detail}
                            </span>
                          )}
                          {badges}
                          {rowActions}
                        </>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
          </RowMenu>
        }
        disabled={!row.enableHoverPreview}
        label={row.preview.label}
        subtitle={row.preview.subtitle}
        summary={row.preview.summary}
        rows={row.preview.rows}
      />
      {row.archiving ? (
        <ArchiveWorkspaceDialog
          label={label}
          threadIds={node.families.map((family) => family.root.id)}
          onCancel={() => row.setArchiving(false)}
          onArchive={() => {
            row.setArchiving(false);
            for (const family of node.families) row.actions.archive(family.root.id);
          }}
        />
      ) : null}
      {row.removing ? (
        <RemoveWorktreeDialog
          open
          environmentId={row.ref.environmentId}
          label={label}
          onClose={() => row.setRemoving(false)}
        />
      ) : null}
      {isCard ? null : node.families.length === 0 ? (
        row.expanded ? (
          <p id={listId} className={EMPTY_WORKSPACE_CLASS}>
            No threads yet
          </p>
        ) : null
      ) : (
        <>
          <ul
            id={listId}
            ref={attachListAutoAnimateRef}
            className={cn(
              "ml-2.5 flex flex-col gap-px sm:ml-3.5",
              row.expanded && "border-l border-sidebar-border pl-2 sm:pl-2.5",
            )}
          >
            {row.expanded
              ? visibleFamilies.map((family) => (
                  <FamilyRow
                    key={family.root.id}
                    family={family}
                    projectId={projectId}
                    inWorktreeGroup
                  />
                ))
              : null}
          </ul>
          {row.expanded && !row.live.searching && (paged.hasMore || paged.page > 1) ? (
            <PageControls {...paged.controlsProps} className="ml-2.5 sm:ml-3.5" />
          ) : null}
        </>
      )}
    </section>
  );
});

function WorkspaceGlyph({
  kind,
  statusDisplay,
  node,
  pullRequest,
  workspace,
}: {
  kind: ReturnType<typeof workspaceGlyphKind>;
  statusDisplay: "dot" | "icon" | "off";
  node: WorkspaceNode;
  pullRequest: WorkspacePullRequest | null;
  workspace: Workspace;
}) {
  if (kind === "status" && statusDisplay !== "off") {
    return (
      <FamilyStatusIcon
        status={familyStatusPresentation(node.rollup.kind)}
        variant="dot"
        className="size-4"
      />
    );
  }
  if (kind === "pull-request" && pullRequest !== null) {
    const presentation = pullRequestPresentation(pullRequest);
    const color = `var(--harbor-pr-${presentation.colorRole}, currentColor)`;
    return (
      <span
        role="img"
        aria-label={`${presentation.label} pull request ${pullRequest.number}`}
        title={`${presentation.label} · #${pullRequest.number}`}
        className="flex size-4 items-center justify-center rounded"
        style={{ color }}
      >
        <Icon name={presentation.icon} className="size-3" aria-hidden />
      </span>
    );
  }
  return (
    <Icon
      name={workspaceTypeIcon(workspace)}
      aria-hidden
      className="size-3.5 text-muted-foreground/60"
    />
  );
}

function ArchiveWorkspaceDialog({
  label,
  threadIds,
  onCancel,
  onArchive,
}: {
  label: string;
  threadIds: readonly string[];
  onCancel: () => void;
  onArchive: () => void;
}) {
  return (
    <Modal
      open
      onClose={onCancel}
      icon="Archive"
      title={`Archive threads in ${label}`}
      width="28rem"
      footer={
        <DialogActions>
          <Button variant="ghost" size="sm" onClick={onCancel}>
            Cancel
          </Button>
          <Button variant="default" size="sm" onClick={onArchive}>
            Archive
          </Button>
        </DialogActions>
      }
    >
      <p className="text-xs leading-relaxed text-muted-foreground">
        This archives {threadIds.length}{" "}
        {threadIds.length === 1 ? "thread family" : "thread families"} and their child agents. You
        can unarchive them from bb at any time.
      </p>
    </Modal>
  );
}

function WorkspaceBadges({
  showConflict,
  showHost,
  hostName,
  hostMeta,
  hostIcon,
  hostCompact,
  remote,
  showThreadCount,
  threadCount,
  showPullRequest,
  pullRequest,
  showDiffCounts,
  diffDisplayMode,
  changes,
}: {
  readonly showConflict: boolean;
  readonly showHost: boolean;
  readonly hostName: string | null;
  readonly hostMeta: ReturnType<typeof useWorkspaceRow>["hostMeta"];
  readonly hostIcon: string | null;
  readonly hostCompact: boolean;
  readonly remote: boolean;
  readonly showThreadCount: boolean;
  readonly threadCount: number;
  readonly showPullRequest: boolean;
  readonly pullRequest: WorkspacePullRequest | null;
  readonly showDiffCounts: boolean;
  readonly diffDisplayMode: ReturnType<typeof useWorkspaceRow>["diffDisplayMode"];
  readonly changes: ReturnType<typeof useWorkspaceRow>["changes"];
}) {
  return (
    <>
      {showConflict ? <WorkspaceConflictBadge /> : null}
      {showHost && hostName !== null ? (
        <HostDeviceBadge
          hostName={hostName}
          hostMeta={hostMeta}
          hostIcon={hostIcon}
          remote={remote}
          compact={hostCompact}
        />
      ) : null}
      {showThreadCount && threadCount > 1 ? (
        <span
          className="inline-flex items-center gap-0.5 text-muted-foreground/80"
          title={`${threadCount} conversations`}
        >
          <Icon name="MessageSquare" className="size-2.5 opacity-70" aria-hidden />
          {threadCount}
        </span>
      ) : null}
      {showPullRequest && pullRequest !== null ? (
        <PullRequestMetadata pullRequest={pullRequest} interactive={false} />
      ) : null}
      {showDiffCounts ? <ChangeCounts changes={changes} mode={diffDisplayMode} /> : null}
    </>
  );
}
