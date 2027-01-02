/**
 * The writes Harbor offers an agent, as one seam.
 *
 * These go through the same services the sidebar's own RPC calls use so an
 * agent write and a UI click publish once, invalidate once, and leave the
 * materialized index consistent. Batch operations coalesce side effects at
 * batch completion instead of emitting N redundant publishes and refreshes.
 */

import type { BulkDeletePreview, BulkDeleteResult } from "../domain/bulk-delete.ts";
import type { ProjectGroup } from "../domain/groups.ts";
import type {
  BatchRemoveWorktreesResult,
  BatchWorktreeSurveyItem,
} from "../domain/worktree-removal.ts";
import type { SidebarIndex } from "./index-cache.ts";

/** How a spawned thread gets its workspace. */
export type SpawnEnvironment =
  | { readonly type: "reuse"; readonly environmentId: string }
  | {
      readonly type: "host";
      readonly hostId: string;
      readonly workspace: { readonly type: "unmanaged"; readonly path: string };
    };

export interface SpawnThreadInput {
  readonly projectId: string;
  readonly prompt: string;
  readonly title?: string;
  /** The calling thread's id, when the new thread should be its worker. */
  readonly parentThreadId?: string;
  /** Notification policy for the spawned child thread reporting back to its parent. */
  readonly parentNotifications?: "auto" | "stuck" | "off";
  readonly environment?: SpawnEnvironment;
  readonly providerId?: string;
  readonly model?: string;
  readonly reasoningLevel?: string;
}

export interface DeleteThreadsOutcome {
  readonly preview: BulkDeletePreview;
  /** Null until the caller acknowledges; then the deletion result. */
  readonly result: BulkDeleteResult | null;
}

export interface BatchThreadOutcome {
  readonly succeeded: readonly string[];
  readonly failed: readonly { readonly threadId: string; readonly message: string }[];
}

export interface BatchWorktreesSurveyOutcome {
  readonly items: readonly BatchWorktreeSurveyItem[];
  readonly previewToken: string | null;
}

export interface HarborAgentActions {
  /** Renames one or more bb projects and returns per-item outcomes. */
  renameProjects(
    items: readonly { readonly projectId: string; readonly name: string }[],
  ): Promise<{
    readonly renamed: readonly { readonly id: string; readonly name: string }[];
    readonly failed: readonly { readonly id: string; readonly message: string }[];
  }>;
  /** Settles or unsettles a batch of threads concurrently with one publish. */
  settleThreads(threadIds: readonly string[], settled: boolean): Promise<BatchThreadOutcome>;
  /** Snoozes until an epoch-ms moment, or unsnoozes with null, for a batch. */
  snoozeThreads(threadIds: readonly string[], snoozedUntil: number | null): Promise<BatchThreadOutcome>;
  /** Pins or unpins a batch of threads concurrently in bb's sidebar order. */
  setThreadsPinned(threadIds: readonly string[], pinned: boolean): Promise<BatchThreadOutcome>;
  /** Replaces titles for one or more threads concurrently. */
  renameThreads(
    items: readonly { readonly threadId: string; readonly title: string }[],
  ): Promise<{
    readonly renamed: readonly string[];
    readonly failed: readonly { readonly threadId: string; readonly message: string }[];
  }>;
  /**
   * Deletes thread families, preview first.
   *
   * With `acknowledged: false` it issues an expiring preview token; with
   * `acknowledged: true` and `previewToken`, it confirms directly without
   * re-running preview.
   */
  deleteThreads(input: {
    readonly threadIds?: readonly string[];
    /** The calling thread, which can never delete itself out from under the turn. */
    readonly protectedThreadId: string | null;
    readonly acknowledged: boolean;
    readonly previewToken?: string;
  }): Promise<DeleteThreadsOutcome>;
  /** Deletes a project after the caller names it; false on a name mismatch. */
  removeProject(projectId: string, expectedName: string): Promise<boolean>;
  /** Deletes one or more groups; their projects fall back to Ungrouped. */
  deleteGroups(groupIds: readonly string[]): Promise<{
    readonly deleted: readonly string[];
    readonly notFound: readonly string[];
  }>;
  /** Surveys worktrees before removal and issues a digest-bound preview token. */
  surveyWorktrees(environmentIds: readonly string[]): Promise<BatchWorktreesSurveyOutcome>;
  /** Removes or releases one or more worktrees concurrently, checking preview digests. */
  removeWorktrees(input: {
    readonly environmentIds?: readonly string[];
    readonly deleteDirectory: boolean;
    readonly force?: boolean;
    readonly acknowledged: boolean;
    readonly previewToken?: string;
  }): Promise<BatchRemoveWorktreesResult>;
  /**
   * Starts a thread. `plugin` origin, so it does not overwrite the user's
   * remembered model and reasoning defaults.
   */
  spawnThread(input: SpawnThreadInput): Promise<string | null>;
  /** Moves one or more projects into groups, or out of groups with null. */
  assignProjectsToGroups(
    assignments: readonly { readonly projectId: string; readonly groupId: string | null }[],
  ): Promise<{
    readonly succeeded: readonly string[];
    readonly failed: readonly { readonly id: string; readonly message: string }[];
  }>;
  /** Creates one or more groups with optional icons in a single refresh pass. */
  createGroups(
    items: readonly { readonly name: string; readonly icon?: string }[],
  ): Promise<{
    readonly created: readonly ProjectGroup[];
    readonly failed: readonly { readonly id: string; readonly message: string }[];
  }>;
  /** Renames one or more groups in a single refresh pass. */
  renameGroups(
    items: readonly { readonly groupId: string; readonly name?: string; readonly icon?: string }[],
  ): Promise<{
    readonly succeeded: readonly string[];
    readonly failed: readonly { readonly id: string; readonly message: string }[];
  }>;
  /** Sets or clears display aliases on one or more worktrees concurrently. */
  setWorkspaceAliases(
    items: readonly { readonly environmentId: string; readonly alias: string | null }[],
  ): Promise<{
    readonly updated: readonly { readonly environmentId: string; readonly alias: string | null }[];
    readonly failed: readonly { readonly id: string; readonly message: string }[];
  }>;
}

/**
 * What a tool needs from the plugin to do its job.
 *
 * Passed in rather than imported so the tools have no dependency on the server
 * entry: they are testable with a stub index and stub actions, and the server
 * stays the only place that knows about bb's SDK.
 */
export interface AgentToolDeps {
  /** The freshest materialized index, or null before the first read. */
  readonly index: () => SidebarIndex | null;
  /** Recompute the index after a write or on explicit read refresh. */
  readonly refreshIndex: (options?: { readonly afterWrite?: boolean }) => Promise<unknown>;
  readonly actions: HarborAgentActions;
}
