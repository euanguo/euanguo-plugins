import { useMemo } from "react";
import {
  experimental_useSidebarThreads as useSidebarThreads,
  type PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";

import type { FeaturesApi } from "@/hooks/use-harbor-mutations";
import { useWorkspacePaths } from "@/hooks/use-harbor-state";
import { useHarborStore } from "@/hooks/use-harbor-store";
import {
  buildFeatureThreadBoard,
  type FeatureThreadBoardModel,
  type FeatureThreadFilter,
  type FeatureThreadGrouping,
} from "@/lib/domain/feature-thread-board";
import type { Feature, FeatureMember } from "@/lib/domain/features";
import type { WorkspacePullRequest } from "@/lib/domain/pull-request";
import { toSidebarThread } from "@/lib/domain/settled-threads";

/**
 * React adapter over {@link buildFeatureThreadBoard}, combining live BB threads,
 * Harbor's settled thread cache, project names, workspace paths, PRs, and diffs.
 */
export function useFeatureThreadBoard(input: {
  readonly feature: Feature | null;
  readonly members: readonly FeatureMember[];
  readonly api: FeaturesApi;
  readonly filter: FeatureThreadFilter;
  readonly grouping: FeatureThreadGrouping;
  readonly directoryFilter: string | null;
  readonly activeThreadId: string | null;
  readonly workspacePullRequests?: ReadonlyMap<string, WorkspacePullRequest>;
  readonly workspaceChanges?: ReadonlyMap<
    string,
    { readonly insertions: number; readonly deletions: number }
  >;
}): FeatureThreadBoardModel | null {
  const { threads, projects } = useSidebarThreads();
  const workspacePaths = useWorkspacePaths();
  const settledRows = useHarborStore((s) => s.settledRows);
  const lifecycleRows = useHarborStore((s) => s.lifecycleRows);

  const projectNames = useMemo(
    () => new Map(projects.map((p) => [p.id, p.name])),
    [projects],
  );

  const settledThreadIds = useMemo(() => {
    const ids = new Set<string>();
    for (const [threadId, row] of lifecycleRows) {
      if (row.settledAt !== null) ids.add(threadId);
    }
    for (const row of settledRows) {
      ids.add(row.id);
    }
    return ids;
  }, [lifecycleRows, settledRows]);

  const combinedThreads = useMemo(() => {
    const seen = new Set(threads.map((t) => t.id));
    const merged: PluginSidebarThread[] = [...threads];
    for (const row of settledRows) {
      if (!seen.has(row.id)) {
        merged.push(toSidebarThread(row));
      }
    }
    return merged;
  }, [settledRows, threads]);

  return useMemo(() => {
    if (input.feature === null) return null;
    return buildFeatureThreadBoard({
      feature: input.feature,
      members: input.members,
      adoptions: input.api.adoptions,
      threadLinks: input.api.threadLinks,
      threads: combinedThreads,
      settledThreadIds,
      projectNames,
      workspacePaths: workspacePaths.environments,
      workspacePullRequests: input.workspacePullRequests,
      workspaceChanges: input.workspaceChanges,
      filter: input.filter,
      grouping: input.grouping,
      directoryFilter: input.directoryFilter,
      activeThreadId: input.activeThreadId,
    });
  }, [
    combinedThreads,
    input.activeThreadId,
    input.api.adoptions,
    input.api.threadLinks,
    input.directoryFilter,
    input.feature,
    input.filter,
    input.grouping,
    input.members,
    input.workspaceChanges,
    input.workspacePullRequests,
    projectNames,
    settledThreadIds,
    workspacePaths.environments,
  ]);
}
