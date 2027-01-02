import { useMemo, useState } from "react";
import {
  ThreadTitle,
  experimental_useSidebarThreads as useSidebarThreads,
  useBbNavigate,
  type ExperimentalThreadHeaderTitleProps,
} from "@get-bb/plugin-sdk/app";

import { Badge } from "@bb-ui/badge";
import { usePointerCoarse } from "@bb-ui/hooks/use-pointer-coarse";
import { Icon } from "@bb-ui/icon";
import { resolveCaptainCrossProjectCount } from "@/components/header/captain-breadcrumb-helper";
import { Menu, MenuItem, MenuLabel, MenuRow, MenuSeparator } from "@/components/ui/menu";
import { RenameDialog } from "@/components/inbox/rename-dialog";
import { NEW_CHAT_PANEL_PATH } from "@/app/new-chat/route";
import { useCaptainState } from "@/hooks/use-captain";
import {
  useEffectiveWorkspaceOwnership,
  useSettledThreads,
  useThreadShelves,
} from "@/hooks/use-harbor-state";
import { useMinuteClock } from "@/hooks/use-minute-clock";
import { useSidebarMode } from "@/hooks/use-sidebar-mode";
import { useThreadActions } from "@/hooks/use-thread-actions";
import { useWorkspaceIndex } from "@/hooks/use-workspace-index";
import { isBotThread } from "@/lib/domain/bots";
import { mergeSettledThreads } from "@/lib/domain/settled-threads";
import { lastActiveFor } from "@/lib/ui/last-active";
import type { Workspace } from "@/lib/domain/workspace-index";
import {
  featureTitle,
  siblingWorkspaces,
  workspaceKindIcon,
  workspaceSwitchTarget,
} from "@/lib/domain/workspace-tabs";

/**
 * Where the thread is, and the way to its neighbours.
 *
 * A plain workspace reads `project › workspace`; a feature root reads
 * `feature`; a feature member reads `feature › member`. The last segment is a
 * switcher over the other workspaces the user is likely to want next: the
 * other repositories of the same feature, or the project's other workspaces.
 * Choosing one opens the conversation last read there, else its oldest one,
 * else a new conversation bound to it.
 *
 * Rendered across both modes for Features (so single-repo/root cross-repo
 * switching is always one click away), and in Workspaces mode for Projects.
 */
export { resolveCaptainCrossProjectCount };

export function WorkspaceBreadcrumb({
  threadId,
  projectId,
  environment,
}: ExperimentalThreadHeaderTitleProps) {
  const index = useWorkspaceIndex();
  const mode = useSidebarMode();
  const shelves = useThreadShelves();
  const ownership = useEffectiveWorkspaceOwnership();
  const now = useMinuteClock();
  const { threads: hostThreads, projects } = useSidebarThreads();
  const { threads: settledThreads } = useSettledThreads(now);
  const threads = useMemo(
    () => mergeSettledThreads(hostThreads, settledThreads),
    [hostThreads, settledThreads],
  );
  const navigate = useBbNavigate();
  const threadActions = useThreadActions();
  const captainState = useCaptainState();
  const isCoarsePointer = usePointerCoarse();
  const [renaming, setRenaming] = useState(false);
  const thread = threads.find((entry) => entry.id === threadId);
  const threadProjectIds = useMemo(() => {
    const map = new Map<string, string>();
    for (const entry of threads) {
      map.set(entry.id, entry.projectId);
    }
    return map;
  }, [threads]);
  const resolvedProjectId = projectId || thread?.projectId || "";
  const isCaptain = captainState.captainOfThread(threadId) !== undefined;
  const crossProjectCount = useMemo(
    () =>
      resolveCaptainCrossProjectCount({
        enabled: captainState.settings.enabled,
        captainThreadId: threadId,
        captainProjectId: resolvedProjectId || null,
        isCaptain,
        members: captainState.members,
        threadProjectIds,
      }),
    [
      captainState.members,
      captainState.settings.enabled,
      isCaptain,
      resolvedProjectId,
      threadId,
      threadProjectIds,
    ],
  );
  const crossProjectBadge =
    crossProjectCount === null ? null : (
      <Badge
        variant="outline"
        data-harbor-captain-cross-project={crossProjectCount}
        className="harbor-captain-badge shrink-0"
      >
        Cross-project ({crossProjectCount})
      </Badge>
    );
  // The host may omit the environment prop; the thread row still carries it.
  const environmentId = environment?.id ?? thread?.environment?.id ?? null;
  const key =
    environmentId === null ? undefined : index.byEnvironmentId.get(environmentId);
  const workspace =
    (key === undefined ? undefined : index.byKey?.get(key)) ??
    (thread === undefined
      ? undefined
      : (index.workspaceOfThread(thread) ?? undefined));
  const project = projects.find((entry) => entry.id === resolvedProjectId);
  const startRename = () => {
    if (thread !== undefined) setRenaming(true);
  };
  const renameDialog =
    renaming && thread !== undefined ? (
      <RenameDialog
        open
        title="Rename thread"
        fieldLabel="Thread title"
        currentName={thread.displayTitle}
        maxLength={200}
        errorFallback="Could not rename the thread."
        onClose={() => setRenaming(false)}
        onSubmit={(next) => threadActions.rename(thread.id, next)}
      />
    ) : null;

  if (workspace === undefined && thread !== undefined && isBotThread(thread) && mode === "workspaces") {
    return (
      <>
        <div className="flex min-w-0 items-center gap-1.5 text-sm">
          <span className="inline-flex shrink-0 items-center gap-1 text-muted-foreground">
            <Icon name="Bot" aria-hidden="true" className="size-3.5" />
            <span>Bots</span>
          </span>
          <Icon
            name="ChevronRight"
            aria-hidden="true"
            className="size-3.5 shrink-0 text-subtle-foreground"
          />
          <button
            type="button"
            className="flex min-w-0 items-center bg-transparent text-left text-sm [@media(pointer:coarse)]:min-h-9"
            title={isCoarsePointer ? "Tap to rename" : "Double-click to rename"}
            onClick={isCoarsePointer ? startRename : undefined}
            onDoubleClick={startRename}
            onKeyDown={(event) => {
              if (event.key === "F2") startRename();
            }}
          >
            <ThreadTitle threadId={threadId} />
          </button>
          {crossProjectBadge}
        </div>
        {renameDialog}
      </>
    );
  }

  if (workspace === undefined || (mode !== "workspaces" && workspace.featureId === null)) {
    return (
      <>
        <div className="flex min-w-0 items-center gap-1.5">
          <button
            type="button"
            className="flex min-w-0 items-center bg-transparent text-left text-sm [@media(pointer:coarse)]:min-h-9"
            title={isCoarsePointer ? "Tap to rename" : "Double-click to rename"}
            onClick={isCoarsePointer ? startRename : undefined}
            onDoubleClick={startRename}
            onKeyDown={(event) => {
              if (event.key === "F2") startRename();
            }}
          >
            <ThreadTitle threadId={threadId} />
          </button>
          {crossProjectBadge}
        </div>
        {renameDialog}
      </>
    );
  }

  const projectName = project?.isPersonal ? "Personal" : project?.name ?? resolvedProjectId;
  const isFeature = workspace.featureId !== null;
  const featureName = isFeature ? featureTitle(workspace, index) : null;
  const isMember =
    isFeature &&
    (workspace.parentKey !== null ||
      (featureName !== null && workspace.label !== featureName));
  const first = isFeature ? featureName ?? workspace.label : projectName;
  const showSecond = isFeature ? isMember && featureName !== null : true;
  const siblings = siblingWorkspaces(workspace, index);

  const open = (sibling: Workspace) => {
    const target = workspaceSwitchTarget(
      sibling,
      threads,
      index,
      lastActiveFor(sibling.key),
      {
        ownership,
        parkedThreadIds: shelves.parkedThreadIds,
        shelfFor: shelves.shelfFor,
        now,
      },
    );
    if (target.kind === "thread") {
      navigate.toThread(target.threadId);
    } else if (target.kind === "new-chat") {
      navigate.toPluginPanel(NEW_CHAT_PANEL_PATH, {
        subPath: target.environmentId,
      });
    }
  };

  const content = (
    <>
      <span className="min-w-0 max-w-[45%] shrink truncate text-muted-foreground">{first}</span>
      {showSecond ? (
        <>
          <Icon
            name="ChevronRight"
            aria-hidden="true"
            className="size-3.5 shrink-0 text-subtle-foreground"
          />
          <span
            className="min-w-0 truncate text-foreground"
            title={workspace.branch ?? undefined}
          >
            {workspace.label}
          </span>
        </>
      ) : null}
    </>
  );

  if (siblings.length === 0) {
    return (
      <>
        <div className="flex min-w-0 max-w-full items-center gap-1.5">
          <button
            type="button"
            data-harbor-breadcrumb=""
            className="flex min-w-0 max-w-full items-center gap-1.5 overflow-hidden bg-transparent text-left text-sm [@media(pointer:coarse)]:min-h-9"
            title={isCoarsePointer ? "Tap to rename" : "Double-click to rename"}
            onClick={isCoarsePointer ? startRename : undefined}
            onDoubleClick={startRename}
            onKeyDown={(event) => {
              if (event.key === "F2") startRename();
            }}
          >
            {content}
          </button>
          {crossProjectBadge}
        </div>
        {renameDialog}
      </>
    );
  }

  return (
    <>
      <div className="flex min-w-0 max-w-full items-center gap-1.5">
      <Menu
        label={
          isFeature
            ? "Switch to another workspace in this feature"
            : "Switch to another workspace in this project"
        }
        align="start"
        trigger={
          <button
            type="button"
            data-harbor-breadcrumb=""
            title="Switch workspace"
            className="flex min-w-0 max-w-full items-center gap-1.5 overflow-hidden rounded-md px-0.5 text-sm hover:bg-state-hover"
            onKeyDown={(event) => {
              if (event.key === "F2") {
                event.preventDefault();
                startRename();
              }
            }}
          >
            {content}
            <Icon
              name="ChevronDown"
              aria-hidden="true"
              className="size-3.5 shrink-0 text-subtle-foreground"
            />
          </button>
        }
      >
        <MenuLabel>
          {isFeature ? "In this feature" : "In this project"}
        </MenuLabel>
        {siblings.map((sibling) => {
          const isFeatureRootSibling = isFeature && sibling.parentKey === null;
          return (
            <MenuRow key={sibling.key} onSelect={() => open(sibling)}>
              <Icon
                name={workspaceKindIcon(sibling.kind)}
                className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
                aria-hidden
              />
              <span className="min-w-0 flex-1 truncate">
                {isFeatureRootSibling ? "Feature root" : sibling.label}
              </span>
              {isFeatureRootSibling ? (
                <span className="shrink-0 text-2xs text-muted-foreground">
                  All repos
                </span>
              ) : sibling.branch === null ? null : (
                <span className="max-w-28 shrink-0 truncate font-mono text-2xs text-muted-foreground">
                  {sibling.branch}
                </span>
              )}
            </MenuRow>
          );
        })}
        {thread === undefined ? null : (
          <>
            <MenuSeparator />
            <MenuItem
              icon="Edit"
              label="Rename thread…"
              onSelect={startRename}
            />
          </>
        )}
      </Menu>
      {crossProjectBadge}
      </div>
      {renameDialog}
    </>
  );
}
