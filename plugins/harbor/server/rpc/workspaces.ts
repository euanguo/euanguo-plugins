/**
 * Consolidated workspace, project, worktree, and thread spawn RPC handlers.
 */
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { HarborAgentActions } from "../../lib/agent/actions.ts";
import type { SidebarIndex } from "../../lib/agent/index-cache.ts";
import { normalizeFeaturePath } from "../../lib/domain/features.ts";
import { NO_REPO_FACTS } from "../../lib/domain/repo-identity.ts";
import { environmentFiledUnder } from "../../lib/domain/workspace-ownership.ts";
import type {
  WorkspaceEnvironmentDescriptor,
  WorkspaceHostDescriptor,
  WorkspaceProjectDescriptor,
} from "../../lib/domain/workspace.ts";
import type {
  BatchRemoveWorktreesResult,
  BatchWorktreeSurveyItem,
  WorkspaceRemovalOutcome,
  WorktreeRemovalPlan,
  WorktreeSurvey,
} from "../../lib/domain/worktree-removal.ts";
import type { HarborRpcHandlers } from "../contract.ts";
import { retryIdempotentSdkRead, type RetryOptions } from "../loopback-retry.ts";
import type { ProjectService } from "../project-service.ts";
import type { SidebarRefreshOutcome } from "../sidebar-index-service.ts";

export interface WorkspaceHandlerDeps {
  readonly bb: BbPluginApi;
  readonly projects: ProjectService;
  readonly harborAgentActions: HarborAgentActions;
  readonly refreshSidebarIndex: () => Promise<SidebarIndex | null>;
  readonly refreshAndReadDescriptors?: (
    signal?: AbortSignal,
  ) => Promise<SidebarRefreshOutcome>;
  readonly readWorkspaceDescriptors: () => Promise<{
    environments: Readonly<Record<string, WorkspaceEnvironmentDescriptor>>;
    projects: Readonly<Record<string, WorkspaceProjectDescriptor>>;
    hosts?: Readonly<Record<string, WorkspaceHostDescriptor>>;
    localHostId?: string | null;
    truncated: boolean;
  }>;
  readonly signal?: AbortSignal;
  readonly retry?: Omit<RetryOptions, "callerSignal" | "disposeSignal">;
  readonly removal: {
    inspect: (environmentId: string) => Promise<{
      survey: WorktreeSurvey;
      plan: WorktreeRemovalPlan;
      digest: string;
    }>;
    remove: (request: {
      environmentId: string;
      deleteDirectory: boolean;
      acknowledged: boolean;
      expectedDigest: string | null;
    }) => Promise<WorkspaceRemovalOutcome>;
    batchSurvey: (
      environmentIds: readonly string[],
    ) => Promise<{ items: BatchWorktreeSurveyItem[] }>;
    batchRemove: (request: {
      environmentIds: readonly string[],
      deleteDirectory: boolean;
      force?: boolean;
    }) => Promise<BatchRemoveWorktreesResult>;
  };
}

export function workspaceHandlers(
  deps: WorkspaceHandlerDeps,
): HarborRpcHandlers<
  | "getWorkspaceState"
  | "worktreeAction"
  | "mutateProject"
  | "renameEnvironment"
  | "spawnThread"
> {
  const {
    bb,
    projects,
    harborAgentActions,
    readWorkspaceDescriptors,
    refreshSidebarIndex,
    refreshAndReadDescriptors,
    signal,
    retry,
    removal,
  } = deps;
  const readRetryOpts: RetryOptions = { ...retry, disposeSignal: signal };

  return {
    async getWorkspaceState(_input, context) {
      const { paths, index } = refreshAndReadDescriptors
        ? await refreshAndReadDescriptors(context?.experimental_signal)
        : await Promise.all([
            readWorkspaceDescriptors(),
            refreshSidebarIndex(),
          ]).then(([pathsValue, indexValue]) => ({
            paths: pathsValue,
            index: indexValue,
          }));
      const repoFacts =
        index === null
          ? NO_REPO_FACTS
          : {
              ...index.repoFacts,
              ...(index.truncated ? { truncated: true } : {}),
            };
      return { paths, repoFacts };
    },

    async worktreeAction(input) {
      switch (input.action) {
        case "inspect":
          return removal.inspect(input.environmentId);
        case "remove":
          return removal.remove({
            environmentId: input.environmentId,
            deleteDirectory: input.deleteDirectory,
            acknowledged: input.acknowledged,
            expectedDigest: input.expectedDigest,
          });
        case "batchSurvey":
          return removal.batchSurvey(input.environmentIds);
        case "batchRemove": {
          const result = await removal.batchRemove({
            environmentIds: input.environmentIds,
            deleteDirectory: input.deleteDirectory,
            force: input.force,
          });
          if (result.removedCount > 0) void refreshSidebarIndex();
          return result;
        }
        case "activateOrphan": {
          const normalizedTarget = normalizeFeaturePath(input.path);
          const environments = await retryIdempotentSdkRead(
            () => bb.sdk.environments.list({ hostId: input.hostId, limit: 1_000 }),
            readRetryOpts,
          ).catch(() => []);
          const existingEnv = environments.find(
            (candidate) =>
              typeof candidate.path === "string" &&
              normalizeFeaturePath(candidate.path) === normalizedTarget,
          );
          if (existingEnv !== undefined && (!input.prompt || input.prompt.trim().length === 0)) {
            const threads = await retryIdempotentSdkRead(
              () =>
                bb.sdk.threads.list({
                  environmentId: existingEnv.id,
                  archived: false,
                  limit: 200,
                }),
              readRetryOpts,
            ).catch(() => []);
            if (threads[0] !== undefined) {
              return { environmentId: existingEnv.id, threadId: threads[0].id };
            }
          }
          const launchedPrompt =
            input.prompt?.trim() || `Review workspace at ${normalizedTarget}`;
          const spawned = await bb.sdk.threads.spawn({
            projectId: input.projectId,
            prompt: launchedPrompt,
            origin: "plugin",
            ...(input.title?.trim() ? { title: input.title.trim() } : {}),
            environment:
              existingEnv !== undefined
                ? { type: "reuse", environmentId: existingEnv.id }
                : {
                    type: "host",
                    hostId: input.hostId,
                    workspace: { type: "unmanaged", path: normalizedTarget },
                  },
          } as Parameters<typeof bb.sdk.threads.spawn>[0]);
          const spawnedEnvId =
            existingEnv?.id ??
            ("environmentId" in spawned && typeof spawned.environmentId === "string"
              ? spawned.environmentId
              : null);
          return { environmentId: spawnedEnvId, threadId: spawned.id ?? null };
        }
      }
    },

    async mutateProject(input) {
      if (input.action === "rename") {
        return { name: await projects.renameProject(input.projectId, input.name) };
      }
      return { ok: await projects.removeProject(input.projectId, input.expectedName) };
    },

    async renameEnvironment({ environmentId, name }) {
      const outcome = await harborAgentActions.setWorkspaceAliases([
        { environmentId, alias: name },
      ]);
      const failure = outcome.failed[0];
      if (failure !== undefined) throw new Error(failure.message);
      return { name: outcome.updated[0]?.alias ?? null };
    },

    async spawnThread({ request }) {
      const projectId = request.projectId;
      if (typeof projectId !== "string" || projectId.trim().length === 0) {
        throw new Error("A project is required to create a thread.");
      }
      const environment = request.environment;
      let environment2 = environment as SpawnRequest["environment"];
      if (isReuseEnvironment(environment)) {
        const index = await refreshSidebarIndex();
        const ownership = index?.repoFacts.workspaceOwnership ?? {};
        const row = ownership[environment.environmentId];
        const ownerProjectId = row?.ownerProjectId ?? null;
        if (ownerProjectId !== null && ownerProjectId !== projectId) {
          throw new Error(
            `This workspace belongs to ${ownerProjectId}, not ${projectId}. ` +
              "Choose the owning project or another workspace.",
          );
        }
        const claimedProjectId = row?.claimedProjectId ?? null;
        if (claimedProjectId !== null && claimedProjectId !== projectId) {
          const replacement = environmentFiledUnder(
            ownership,
            row?.workspaceKey ?? null,
            projectId,
          );
          if (replacement === null) {
            throw new Error(
              `bb files this workspace under another project (${claimedProjectId}), ` +
                "so a thread cannot be created here as " +
                `${projectId}. Remove the duplicate workspace, or start from ` +
                "the project's own checkout.",
            );
          }
          environment2 = { ...environment, environmentId: replacement };
        }
      }
      const request2 = request as unknown as Parameters<typeof bb.sdk.threads.spawn>[0];
      const spawned = await bb.sdk.threads.spawn({
        ...request2,
        ...(environment2 === environment ? {} : { environment: environment2 }),
        origin: "app",
        executionInputSources: {
          providerId: "explicit",
          model: "explicit",
          reasoningLevel: "explicit",
          permissionMode: "explicit",
          ...(request2.serviceTier === undefined
            ? {}
            : { serviceTier: "explicit" as const }),
        },
      });
      return { threadId: spawned.id ?? null };
    },
  };
}

type ReuseEnvironment = { readonly type: "reuse"; readonly environmentId: string };
type SpawnRequest = Parameters<BbPluginApi["sdk"]["threads"]["spawn"]>[0];

function isReuseEnvironment(value: unknown): value is ReuseEnvironment {
  if (typeof value !== "object" || value === null) return false;
  return (
    (value as { type?: unknown }).type === "reuse" &&
    typeof (value as { environmentId?: unknown }).environmentId === "string"
  );
}
