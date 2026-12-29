import { useState } from "react";
import { Icon } from "@bb-ui/icon";
import { usePointerCoarse } from "@bb-ui/hooks/use-pointer-coarse";
import { RowActionButton, RowActions, useRowReveal } from "@/components/inbox/row-actions";
import {
  ChangeCounts,
  HostDeviceBadge,
  PullRequestMetadata,
} from "@/components/inbox/row-metadata";
import {
  buildSampleWorkspaces,
  type SampleWorkspaceSpec,
} from "@/components/settings/sidebar-preview-samples";
import { shouldShowHostBadge } from "@/lib/domain/host-identity";
import type { HarborPreferences } from "@/lib/domain/preferences";
import { pullRequestPresentation } from "@/lib/domain/pull-request-presentation";
import { layoutStatusDisplay } from "@/lib/domain/status-slot";
import { describeDiffDisplay } from "@/lib/domain/workspace";
import { hasWorkspaceCardSecondLine, workspaceGlyphKind } from "@/lib/domain/workspace-view";
import { cn } from "@/lib/ui/utils";

const WORKSPACE_STATUS_VARS: Readonly<Record<SampleWorkspaceSpec["status"], string>> = {
  working: "var(--harbor-status-working)",
  unread: "var(--harbor-status-unread)",
  idle: "var(--harbor-status-inactive)",
};

const PREVIEW_PRIMARY_HOST_ID = "host_primary";

function WorkspacePreviewLeadingGlyph({
  sample,
  separate,
  statusDisplay,
  showPullRequest,
  selected,
}: {
  readonly sample: SampleWorkspaceSpec;
  readonly separate: boolean;
  readonly statusDisplay: "dot" | "icon" | "off";
  readonly showPullRequest: boolean;
  readonly selected: boolean;
}) {
  const dirIcon = sample.isWorktree ? "GitBranch" : "Folder";
  if (separate) {
    return (
      <>
        <Icon name={dirIcon} className="size-3.5 text-muted-foreground/60" aria-hidden />
        {statusDisplay !== "off" && sample.status !== "idle" ? (
          <span
            aria-hidden
            className={cn(
              "absolute -bottom-0.5 -right-0.5 size-2 rounded-full ring-[1.5px]",
              selected ? "ring-sidebar-accent" : "ring-background",
            )}
            style={{ backgroundColor: WORKSPACE_STATUS_VARS[sample.status] }}
          />
        ) : null}
      </>
    );
  }
  const kind = workspaceGlyphKind({
    rollupKind: sample.status,
    hasPullRequest: showPullRequest,
    showStatus: statusDisplay !== "off",
  });
  if (kind === "status") {
    return (
      <span
        aria-hidden
        className="size-1.5 rounded-full"
        style={{ backgroundColor: WORKSPACE_STATUS_VARS[sample.status] }}
      />
    );
  }
  if (kind === "pull-request" && sample.pr !== null) {
    const pr = pullRequestPresentation(sample.pr);
    return (
      <span
        aria-hidden
        className="flex size-4 items-center justify-center rounded"
        style={{ color: `var(--harbor-pr-${pr.colorRole}, currentColor)` }}
      >
        <Icon name={pr.icon} className="size-3" aria-hidden />
      </span>
    );
  }
  return <Icon name={dirIcon} className="size-3.5 text-muted-foreground/60" aria-hidden />;
}

function WorkspaceSampleCard({
  sample,
  selected,
  multipleMachines,
  preferences,
  onSelect,
}: {
  readonly sample: SampleWorkspaceSpec;
  readonly selected: boolean;
  readonly multipleMachines: boolean;
  readonly preferences: HarborPreferences;
  readonly onSelect: () => void;
}) {
  const reveal = useRowReveal<HTMLDivElement>();
  const coarse = usePointerCoarse();
  const statusDisplay = layoutStatusDisplay(preferences.sidebarRowLayout);
  const separateGlyph = preferences.workspaceGlyphMode === "separate";

  const branchOnlyMode = preferences.worktreeLabel === "branch-only";
  const supportsSubtitle =
    preferences.worktreeLabel === "alias-over-branch" ||
    preferences.worktreeLabel === "alias-and-branch";
  const primaryLabel =
    branchOnlyMode && sample.branchDetail !== null ? sample.branchDetail : sample.label;
  const labelIsBranch = branchOnlyMode && sample.branchDetail !== null;
  const branchDetail = supportsSubtitle ? sample.branchDetail : null;

  const isRemote = sample.remoteHost !== null;
  const hostId = isRemote ? "host_remote" : PREVIEW_PRIMARY_HOST_ID;
  const hostName = sample.remoteHost ?? sample.localHost;
  const showHost = shouldShowHostBadge({
    mode: preferences.workspaceHostScope,
    hostId,
    primaryHostId: PREVIEW_PRIMARY_HOST_ID,
    distinctHostCount: multipleMachines ? 2 : 1,
  });
  const showBranchDetail = preferences.workspaceShowBranch && branchDetail !== null;
  const showThreadCount = preferences.workspaceShowThreadCount && sample.threadCount > 1;
  const showPullRequest = preferences.workspaceShowPullRequest && sample.pr !== null;
  const showDiff =
    preferences.workspaceShowDiff &&
    describeDiffDisplay(sample.diff, preferences.diffDisplayMode) !== null;
  const showLastActive = preferences.workspaceShowLastActive && sample.age !== null;

  const hasSecondLineMeta = hasWorkspaceCardSecondLine({
    showBranchDetail,
    showConflict: false,
    showHost,
    showThreadCount,
    showPullRequest,
    showDiff,
    showLastActive,
  });
  const isTwoLine =
    preferences.workspaceRowLayout === "two-line" && hasSecondLineMeta;

  const actionsMode = preferences.workspaceActionsVisibility;
  const actionsVisible =
    actionsMode === "always" ||
    (actionsMode === "hover" && (coarse || reveal.revealed || selected));

  const actions =
    actionsMode === "off" ? null : (
      <RowActions
        className={cn(
          "relative z-20",
          actionsVisible ? "pointer-events-auto" : "pointer-events-none",
        )}
      >
        <RowActionButton
          label={`New conversation in ${primaryLabel}`}
          icon="Plus"
          tabIndex={actionsVisible ? 0 : -1}
          onClick={() => undefined}
          className={cn(
            "transition-opacity duration-150 ease-out motion-reduce:transition-none",
            !actionsVisible && "pointer-events-none w-0 overflow-hidden opacity-0",
          )}
        />
      </RowActions>
    );

  const metaItems = (
    <>
      {showHost ? (
        <HostDeviceBadge
          hostName={hostName}
          remote={isRemote}
          compact={preferences.workspaceHostStyle === "icon"}
        />
      ) : null}
      {showThreadCount ? (
        <span
          className="inline-flex shrink-0 items-center gap-0.5 tabular-nums text-muted-foreground/80"
          title={`${sample.threadCount} conversations`}
        >
          <Icon name="MessageSquare" className="size-2.5 opacity-70" aria-hidden />
          {sample.threadCount}
        </span>
      ) : null}
      {showPullRequest && sample.pr !== null ? (
        <PullRequestMetadata pullRequest={sample.pr} interactive={false} />
      ) : null}
      {showDiff ? <ChangeCounts changes={sample.diff} mode={preferences.diffDisplayMode} /> : null}
    </>
  );

  const metaAlign = preferences.workspaceMetaAlign;
  const hasTrailingMeta =
    showHost || showThreadCount || showPullRequest || showDiff || showLastActive;

  return (
    <div
      ref={reveal.ref}
      {...reveal.handlers}
      data-harbor-preview-workspace={sample.id}
      data-harbor-preview-layout={isTwoLine ? "two-line" : "single-line"}
      className={cn(
        "group/ws relative flex w-full gap-1.5 rounded-md pl-2 pr-1.5 transition-colors",
        isTwoLine ? "min-h-11 items-start py-1.5" : "min-h-7 items-center py-0.5",
        selected ? "bg-sidebar-accent" : "hover:bg-sidebar-accent/50",
      )}
    >
      <button
        type="button"
        aria-pressed={selected}
        aria-label={`Preview workspace: ${primaryLabel}`}
        onClick={onSelect}
        className="absolute inset-0 z-10 cursor-pointer rounded-md focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      />
      <span
        className={cn(
          "pointer-events-none relative flex size-4 shrink-0 items-center justify-center",
          isTwoLine && "mt-0.5",
        )}
      >
        <WorkspacePreviewLeadingGlyph
          sample={sample}
          separate={separateGlyph}
          statusDisplay={statusDisplay}
          showPullRequest={showPullRequest}
          selected={selected}
        />
      </span>
      {isTwoLine ? (
        <div className="pointer-events-none relative flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex min-w-0 items-center gap-1.5">
            <span
              className={cn(
                "min-w-0 flex-1 truncate text-xs",
                labelIsBranch
                  ? "font-mono text-2xs text-muted-foreground/80"
                  : "font-medium text-foreground/90",
              )}
            >
              {primaryLabel}
            </span>
            {actions}
          </div>
          <div
            data-harbor-preview-align={metaAlign}
            className={cn(
              "flex min-w-0 items-center gap-1.5 overflow-hidden text-2xs text-muted-foreground",
              metaAlign === "right" && "justify-end",
            )}
          >
            {showBranchDetail ? (
              <span className="min-w-0 max-w-[9.5rem] shrink truncate rounded bg-muted/60 px-1 font-mono text-muted-foreground/85">
                {branchDetail}
              </span>
            ) : null}
            {metaAlign === "spread" ? (
              hasTrailingMeta ? (
                <span className="ml-auto flex shrink-0 items-center justify-end gap-1.5">
                  {metaItems}
                  {showLastActive ? (
                    <span className="shrink-0 tabular-nums text-muted-foreground/75">
                      {sample.age}
                    </span>
                  ) : null}
                </span>
              ) : null
            ) : (
              <span className="flex shrink-0 items-center gap-1.5">
                {metaItems}
                {showLastActive ? (
                  <span className="shrink-0 tabular-nums text-muted-foreground/75">
                    {sample.age}
                  </span>
                ) : null}
              </span>
            )}
          </div>
        </div>
      ) : (
        <>
          <span
            className={cn(
              "pointer-events-none relative min-w-0 flex-1 truncate text-xs",
              labelIsBranch
                ? "font-mono text-2xs text-muted-foreground/80"
                : "text-foreground/85",
            )}
          >
            {primaryLabel}
          </span>
          {showBranchDetail ? (
            <span
              title={`Branch: ${branchDetail}`}
              className="pointer-events-none relative max-w-[6.5rem] shrink truncate font-mono text-2xs text-muted-foreground/80"
            >
              {branchDetail}
            </span>
          ) : null}
          {showHost || showThreadCount || showPullRequest || showDiff || showLastActive ? (
            <span className="pointer-events-none relative flex shrink-0 items-center gap-1.5 text-2xs tabular-nums text-muted-foreground">
              {metaItems}
              {showLastActive ? (
                <span className="shrink-0 tabular-nums text-muted-foreground/75">
                  {sample.age}
                </span>
              ) : null}
            </span>
          ) : null}
          {actions}
        </>
      )}
    </div>
  );
}

/** Live Workspace-mode card preview sharing `hasWorkspaceCardSecondLine` and `describeDiffDisplay`. */
export function WorkspaceRowsPreview({
  preferences,
  multipleMachines,
}: {
  readonly preferences: HarborPreferences;
  readonly multipleMachines: boolean;
}) {
  const [selectedId, setSelectedId] = useState<string>("ws-active");
  const workspaces = buildSampleWorkspaces(multipleMachines);

  return (
    <div className="space-y-0.5 pt-0.5">
      {workspaces.map((sample) => (
        <WorkspaceSampleCard
          key={sample.id}
          sample={sample}
          selected={selectedId === sample.id}
          multipleMachines={multipleMachines}
          preferences={preferences}
          onSelect={() => setSelectedId(sample.id)}
        />
      ))}
    </div>
  );
}
