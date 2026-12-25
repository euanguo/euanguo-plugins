import { randomBytes } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { StewardStore } from "../db.ts";
import { retryIdempotentSdkRead } from "../loopback-retry.ts";
import {
  createProviderPermissionResolver,
  type StewardPermissionModeResolver,
} from "../provider-permission.ts";
import { stewardInvalid, stewardNotFound } from "../rpc-errors.ts";
import type { StewardWorkerRunner } from "./work-port.ts";

export interface StewardSpawnNonceGate {
  readonly registerSpawnNonce: (chatId: string, stewardId: string, nonce: string) => void;
  readonly clearSpawnNonce: (chatId: string) => void;
}

export interface StewardWorkerRunnerDeps {
  readonly pluginId?: string;
  readonly store: StewardStore;
  readonly projects: Pick<BbPluginApi["sdk"]["projects"], "get"> &
    Partial<Pick<BbPluginApi["sdk"]["projects"], "list">>;
  readonly environments?: Partial<Pick<BbPluginApi["sdk"]["environments"], "get">>;
  readonly threads: Pick<
    BbPluginApi["sdk"]["threads"],
    "spawn" | "send" | "stop" | "archive"
  > &
    Partial<Pick<BbPluginApi["sdk"]["threads"], "updatePluginMetadata">>;
  readonly spawnGate: StewardSpawnNonceGate;
  readonly warn?: (message: string) => void;
  readonly disposeSignal?: AbortSignal;
  readonly resolvePermissionMode?: StewardPermissionModeResolver;
}

const UNBOUND_REPO_MESSAGE =
  "Bind a standard code repository to this Steward (or pass projectId) before spawning a Git worktree worker.";

export async function validateStandardProjectId(
  projects: Pick<BbPluginApi["sdk"]["projects"], "get"> &
    Partial<Pick<BbPluginApi["sdk"]["projects"], "list">>,
  projectId: string | null | undefined,
  options?: { readonly signal?: AbortSignal; readonly disposeSignal?: AbortSignal },
): Promise<string> {
  const targetProjectId = projectId?.trim() ?? "";
  if (!targetProjectId) {
    throw stewardInvalid(UNBOUND_REPO_MESSAGE);
  }

  let project: { readonly id: string; readonly kind: string; readonly name?: string } | null = null;
  try {
    project = await retryIdempotentSdkRead(
      () =>
        projects.get({
          projectId: targetProjectId,
          ...(options?.signal ? { signal: options.signal } : {}),
        }),
      { callerSignal: options?.signal, disposeSignal: options?.disposeSignal },
    );
  } catch (error) {
    // Some SDK stubs or older servers may only match via list(); fall back if available.
    const listProjects = projects.list;
    if (listProjects) {
      const listed = await retryIdempotentSdkRead(
        () =>
          listProjects({
            includePersonal: true,
            ...(options?.signal ? { signal: options.signal } : {}),
          }),
        { callerSignal: options?.signal, disposeSignal: options?.disposeSignal },
      );
      project = listed.find((entry) => entry.id === targetProjectId) ?? null;
    } else {
      throw stewardInvalid(
        `${UNBOUND_REPO_MESSAGE} (${error instanceof Error ? error.message : String(error)})`,
      );
    }
  }

  if (project?.kind !== "standard") {
    throw stewardInvalid(UNBOUND_REPO_MESSAGE);
  }
  return project.id;
}

export function createStewardWorkerRunner(
  deps: StewardWorkerRunnerDeps,
): StewardWorkerRunner {
  const pluginId = deps.pluginId ?? "steward";
  const resolvePermissionMode =
    deps.resolvePermissionMode ?? createProviderPermissionResolver();

  const stopAndArchiveBestEffort = async (threadId: string, label: string): Promise<void> => {
    try {
      await deps.threads.stop({ threadId });
    } catch (error) {
      deps.warn?.(
        `[steward] ${label} stop failed (${threadId}): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    try {
      await deps.threads.archive({ threadId });
    } catch (error) {
      deps.warn?.(
        `[steward] ${label} archive failed (${threadId}): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  };

  return {
    validateSpawn: async ({ steward, projectId, signal }) => {
      const targetProjectId = projectId?.trim() || steward.boundProjectId;
      await validateStandardProjectId(deps.projects, targetProjectId, {
        signal,
        disposeSignal: deps.disposeSignal,
      });
    },

    spawnWorker: async ({ steward, workerChat, prompt, projectId, baseBranch, onSpawned }) => {
      const targetProjectId = await validateStandardProjectId(
        deps.projects,
        projectId?.trim() || steward.boundProjectId,
        { disposeSignal: deps.disposeSignal },
      );

      const trimmedBase = baseBranch?.trim() ?? "";
      const spawnNonce = randomBytes(16).toString("hex");
      deps.spawnGate.registerSpawnNonce(workerChat.id, steward.id, spawnNonce);

      try {
        const permissionMode = await resolvePermissionMode(
          steward.providerId,
          steward.permissionMode,
        );
        const created = await deps.threads.spawn({
          projectId: targetProjectId,
          environment: {
            type: "host",
            ...(steward.hostId ? { hostId: steward.hostId } : {}),
            workspace: {
              type: "managed-worktree",
              baseBranch: trimmedBase
                ? { kind: "named", name: trimmedBase }
                : { kind: "default" },
            },
          },
          visibility: "visible",
          originPluginId: pluginId,
          providerId: steward.providerId,
          model: steward.model,
          reasoningLevel: steward.reasoningLevel,
          permissionMode,
          ...(steward.serviceTier ? { serviceTier: steward.serviceTier } : {}),
          title: `[${steward.name}] ${workerChat.title}`,
          pluginMetadata: {
            stewardId: steward.id,
            chatId: workerChat.id,
            chatKind: "worker",
            ...(workerChat.parentChatId ? { parentChatId: workerChat.parentChatId } : {}),
            ...(workerChat.itemUid ? { itemUid: workerChat.itemUid } : {}),
            spawnNonce,
          },
          input: [{ type: "text", text: prompt, mentions: [] }],
        });

        // If the Steward/worker chat was deleted while spawn was in flight, tear down immediately.
        if (!deps.store.getChat(workerChat.id)) {
          await stopAndArchiveBestEffort(created.id, "worker deleted mid-spawn");
          throw stewardNotFound(`Worker chat "${workerChat.id}" was deleted while spawning.`);
        }

        // ZERO await before binding threadId so threadEventGate sees the worker chat synchronously.
        const worktreeEnvId = created.environmentId ?? null;
        onSpawned?.({ threadId: created.id, worktreeEnvId });

        if (deps.threads.updatePluginMetadata) {
          await deps.threads
            .updatePluginMetadata({
              threadId: created.id,
              pluginId,
              remove: ["spawnNonce"],
            })
            .catch(() => {});
        }

        let branchName: string | null = trimmedBase || null;
        const getEnvironment = deps.environments?.get;
        if (worktreeEnvId && getEnvironment) {
          try {
            const env = await retryIdempotentSdkRead(
              () => getEnvironment({ environmentId: worktreeEnvId }),
              { disposeSignal: deps.disposeSignal },
            );
            if (env.branchName) {
              branchName = env.branchName;
            }
          } catch (error) {
            deps.warn?.(
              `[steward] Failed to inspect worker worktree environment ${worktreeEnvId}: ${
                error instanceof Error ? error.message : String(error)
              }`,
            );
          }
        }

        return {
          threadId: created.id,
          worktreeEnvId,
          branchName,
        };
      } finally {
        deps.spawnGate.clearSpawnNonce(workerChat.id);
      }
    },

    steerWorker: async ({ workerChat, steward, prompt }) => {
      if (!workerChat.threadId) {
        throw stewardInvalid(`Worker "${workerChat.id}" does not have a live thread to steer.`);
      }
      const owner = steward ?? deps.store.getSteward(workerChat.stewardId);
      const sendPermissionMode = owner
        ? await resolvePermissionMode(owner.providerId, owner.permissionMode)
        : undefined;
      await deps.threads.send({
        threadId: workerChat.threadId,
        mode: "steer-if-active",
        ...(sendPermissionMode ? { permissionMode: sendPermissionMode } : {}),
        ...(owner?.serviceTier ? { serviceTier: owner.serviceTier } : {}),
        input: [{ type: "text", text: prompt, mentions: [] }],
      });
    },

    closeWorker: async ({ workerChat }) => {
      if (!workerChat.threadId) return;
      await stopAndArchiveBestEffort(workerChat.threadId, "close worker");
    },
  };
}
