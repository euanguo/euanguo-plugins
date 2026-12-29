/**
 * The writes Harbor offers an agent, built once for the server.
 *
 * Each method shares the underlying service used by RPC handlers, batches SDK
 * calls with bounded concurrency, and coalesces publishes and index refreshes.
 */

import type { BbPluginApi } from "@get-bb/plugin-sdk";

import type { HarborAgentActions, SpawnThreadInput } from "../lib/agent/actions.ts";
import type { SidebarIndex } from "../lib/agent/index-cache.ts";
import { createPreviewTokenStore } from "../lib/agent/preview-tokens.ts";
import type { BulkDeletePreview } from "../lib/domain/bulk-delete.ts";
import { mapConcurrent } from "../lib/domain/concurrent.ts";
import type { BatchWorktreeSurveyItem } from "../lib/domain/worktree-removal.ts";
import { SIDEBAR_CHANNEL } from "../lib/realtime-channels.ts";
import type { createBulkDeleteService } from "./bulk-delete-service.ts";
import type { createLifecycleService } from "./lifecycle-service.ts";
import type { ProjectService } from "./project-service.ts";
import {
  resolveSpawnEnvironment,
  type SpawnEnvironmentArg,
} from "./resolve-spawn-environment.ts";
import type { createWorktreeRemovalService } from "./worktree-removal-service.ts";

interface WorktreePreviewPayload {
  readonly environmentIds: readonly string[];
  readonly digestsByEnvId: Readonly<Record<string, string>>;
  readonly items: readonly BatchWorktreeSurveyItem[];
}

export function createHarborAgentActions(input: {
  readonly bb: BbPluginApi;
  readonly projects: ProjectService;
  readonly lifecycle: ReturnType<typeof createLifecycleService>;
  readonly bulkDelete: ReturnType<typeof createBulkDeleteService>;
  readonly removal: ReturnType<typeof createWorktreeRemovalService>;
  readonly getSidebarIndex?: () => SidebarIndex | null;
  /** Recompute the index after a write, so the next read is not stale. */
  readonly refreshIndex: (options?: { readonly afterWrite?: boolean }) => Promise<unknown>;
}): HarborAgentActions {
  const { bb, projects, lifecycle, bulkDelete, removal, getSidebarIndex, refreshIndex } = input;
  const worktreePreviewTokens = createPreviewTokenStore<WorktreePreviewPayload>();

  return {
    async deleteThreads({ threadIds, protectedThreadId, acknowledged, previewToken }) {
      if (!acknowledged) {
        const preview = await bulkDelete.preview(threadIds ?? [], protectedThreadId);
        if (preview.token !== null) {
          // Store under the exact token returned by bulkDelete so the agent echoes one token.
          threadPreviewTokenAliases.set(preview.token, {
            preview,
            expiresAt: preview.expiresAt ?? Date.now() + 5 * 60_000,
          });
        }
        return { preview, result: null };
      }

      if (previewToken !== undefined && previewToken.trim().length > 0) {
        const cached = takeThreadPreviewAlias(previewToken.trim());
        if (cached === null) {
          throw new Error(
            "Thread delete preview_token is invalid or expired. Run action \"thread_delete\" with acknowledged: false first.",
          );
        }
        const result = await bulkDelete.confirm(previewToken.trim());
        if (result.deleted.length > 0) await refreshIndex({ afterWrite: true });
        return { preview: cached.preview, result };
      }

      const preview = await bulkDelete.preview(threadIds ?? [], protectedThreadId);
      if (preview.token === null) return { preview, result: null };
      const result = await bulkDelete.confirm(preview.token);
      if (result.deleted.length > 0) await refreshIndex({ afterWrite: true });
      return { preview, result };
    },

    async removeProject(projectId, expectedName) {
      return projects.removeProject(projectId, expectedName);
    },

    async deleteGroups(groupIds) {
      return projects.deleteGroups(groupIds);
    },

    async surveyWorktrees(environmentIds) {
      const uniqueIds = [...new Set(environmentIds)];
      const { items } = await removal.batchSurvey(uniqueIds);
      const digestsByEnvId: Record<string, string> = {};
      for (const item of items) {
        if (item.digest !== null) digestsByEnvId[item.environmentId] = item.digest;
      }
      const hasSurvivableTarget = items.some((item) => item.ok);
      const previewToken = hasSurvivableTarget
        ? worktreePreviewTokens.issue({
            environmentIds: items.map((item) => item.environmentId),
            digestsByEnvId,
            items,
          }).token
        : null;
      return { items, previewToken };
    },

    async removeWorktrees({ environmentIds, deleteDirectory, force = false, acknowledged, previewToken }) {
      if (!acknowledged) {
        throw new Error("worktree_remove requires acknowledged: true to execute removals.");
      }

      let targetIds = environmentIds ? [...new Set(environmentIds)] : [];
      let expectedDigests: Record<string, string> | undefined;

      if (previewToken !== undefined && previewToken.trim().length > 0) {
        const cached = worktreePreviewTokens.consume(previewToken.trim());
        if (cached === null) {
          throw new Error(
            "Worktree preview_token is invalid or expired. Run action \"worktree_remove\" with acknowledged: false first.",
          );
        }
        if (targetIds.length === 0) {
          targetIds = [...cached.environmentIds];
        } else {
          const unpreviewed = targetIds.filter(
            (id) => !Object.hasOwn(cached.digestsByEnvId, id),
          );
          if (unpreviewed.length > 0) {
            throw new Error(
              `Environment(s) not included in preview_token (${unpreviewed.join(", ")}). Run action "worktree_remove" with acknowledged: false for the full selection first.`,
            );
          }
        }
        expectedDigests = {};
        for (const id of targetIds) {
          const digest = cached.digestsByEnvId[id];
          if (digest !== undefined) expectedDigests[id] = digest;
        }
      }

      const outcome = await removal.batchRemove({
        environmentIds: targetIds,
        deleteDirectory,
        force,
        ...(expectedDigests === undefined ? {} : { expectedDigests }),
      });
      if (outcome.removedCount > 0) await refreshIndex({ afterWrite: true });
      return outcome;
    },

    async spawnThread(spawnInput: SpawnThreadInput) {
      const resolved = await resolveSpawnEnvironment({
        bb,
        projectId: spawnInput.projectId,
        environment: spawnInput.environment as SpawnEnvironmentArg | undefined,
        index: getSidebarIndex?.() ?? null,
        ownershipMode: "claimed",
      });
      const spawned = await bb.sdk.threads.spawn({
        projectId: spawnInput.projectId,
        prompt: spawnInput.prompt,
        origin: "plugin",
        ...(spawnInput.title === undefined ? {} : { title: spawnInput.title }),
        ...(spawnInput.parentThreadId === undefined
          ? {}
          : { parentThreadId: spawnInput.parentThreadId }),
        ...(resolved.environment === undefined
          ? {}
          : { environment: resolved.environment }),
        ...(spawnInput.providerId === undefined ? {} : { providerId: spawnInput.providerId }),
        ...(spawnInput.model === undefined ? {} : { model: spawnInput.model }),
        ...(spawnInput.reasoningLevel === undefined
          ? {}
          : { reasoningLevel: spawnInput.reasoningLevel }),
      } as Parameters<typeof bb.sdk.threads.spawn>[0]);
      if (resolved.mayCreateEnvironment) {
        void refreshIndex({ afterWrite: true });
      }
      return spawned.id ?? null;
    },

    async renameProjects(items) {
      return projects.renameProjects(items);
    },

    async settleThreads(threadIds, settled) {
      return lifecycle.batchSettle(threadIds, settled);
    },

    async snoozeThreads(threadIds, snoozedUntil) {
      return lifecycle.batchSnooze(threadIds, snoozedUntil);
    },

    async setThreadsPinned(threadIds, pinned) {
      const uniqueIds = [...new Set(threadIds)];
      const outcomes = await mapConcurrent(uniqueIds, 4, async (threadId) => {
        try {
          await (pinned ? bb.sdk.threads.pin({ threadId }) : bb.sdk.threads.unpin({ threadId }));
          return { threadId, ok: true as const };
        } catch (error) {
          return {
            threadId,
            ok: false as const,
            message: error instanceof Error ? error.message : String(error),
          };
        }
      });
      const succeeded: string[] = [];
      const failed: { threadId: string; message: string }[] = [];
      for (const item of outcomes) {
        if (item.ok) succeeded.push(item.threadId);
        else failed.push({ threadId: item.threadId, message: item.message });
      }
      return { succeeded, failed };
    },

    async renameThreads(items) {
      const deduped = new Map<string, string>();
      for (const item of items) deduped.set(item.threadId, item.title);
      const outcomes = await mapConcurrent([...deduped.entries()], 4, async ([threadId, title]) => {
        try {
          await bb.sdk.threads.update({ threadId, title });
          return { threadId, ok: true as const };
        } catch (error) {
          return {
            threadId,
            ok: false as const,
            message: error instanceof Error ? error.message : String(error),
          };
        }
      });
      const renamed: string[] = [];
      const failed: { threadId: string; message: string }[] = [];
      for (const item of outcomes) {
        if (item.ok) renamed.push(item.threadId);
        else failed.push({ threadId: item.threadId, message: item.message });
      }
      return { renamed, failed };
    },

    async assignProjectsToGroups(assignments) {
      return projects.assignProjectsToGroups(assignments);
    },

    async createGroups(items) {
      return projects.createGroups(items);
    },

    async renameGroups(items) {
      return projects.renameGroups(items);
    },

    async setWorkspaceAliases(items) {
      const deduped = new Map<string, string | null>();
      for (const item of items) deduped.set(item.environmentId, item.alias);
      const outcomes = await mapConcurrent([...deduped.entries()], 4, async ([environmentId, alias]) => {
        try {
          const environment = await bb.sdk.environments.update({ environmentId, name: alias });
          return { environmentId, alias: environment.name, ok: true as const };
        } catch (error) {
          return {
            environmentId,
            ok: false as const,
            message: error instanceof Error ? error.message : String(error),
          };
        }
      });
      const updated: { environmentId: string; alias: string | null }[] = [];
      const failed: { id: string; message: string }[] = [];
      for (const item of outcomes) {
        if (item.ok) updated.push({ environmentId: item.environmentId, alias: item.alias });
        else failed.push({ id: item.environmentId, message: item.message });
      }
      if (updated.length > 0) {
        bb.realtime.publish(SIDEBAR_CHANNEL, { scopes: ["groups"] });
        bb.rpc?.experimental_invalidate?.(["groups"]);
        await refreshIndex({ afterWrite: true });
      }
      return { updated, failed };
    },
  };
}

const threadPreviewTokenAliases = new Map<
  string,
  { readonly preview: BulkDeletePreview; readonly expiresAt: number }
>();

function takeThreadPreviewAlias(token: string) {
  const now = Date.now();
  for (const [key, entry] of threadPreviewTokenAliases) {
    if (entry.expiresAt <= now) threadPreviewTokenAliases.delete(key);
  }
  const found = threadPreviewTokenAliases.get(token);
  if (found === undefined) return null;
  threadPreviewTokenAliases.delete(token);
  return found;
}
