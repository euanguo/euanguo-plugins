import { randomBytes } from "node:crypto";
import type {
  BbPluginApi,
  PluginAgentConfiguration,
  PluginAgentConfigurationContext,
} from "@get-bb/plugin-sdk";
import { buildTurnContextBlock, renderFencedMemoryBlock } from "../../lib/domain/memory.ts";
import {
  STEWARD_IDLE_REAP_MS,
  STEWARD_IDLE_SWEEP_INTERVAL_MS,
  STEWARD_MAX_HANDOFF_CHARS,
  STEWARD_MAX_TURN_CONTEXT_BYTES,
  STEWARD_REALTIME_CHANNEL,
  type StewardChatRecord,
  type StewardPermissionMode,
  type StewardRecord,
} from "../../lib/domain/types.ts";
import { stewardChatsTag, stewardHomeTag, stewardTag } from "../contract.ts";
import type { StewardStore } from "../db.ts";
import type { MemoryReaddGuard } from "../steward-home/readd-guard.ts";
import type { StewardHomeService } from "../steward-home/steward-home.ts";
import { retryIdempotentSdkRead } from "../loopback-retry.ts";
import { stewardConflict, stewardInvalid, stewardNotFound } from "../rpc-errors.ts";
import {
  STEWARD_AGENT_SKILL_NAMES,
  STEWARD_AGENT_TOOL_NAMES,
  STEWARD_WORKER_TOOL_NAMES,
} from "../tools.ts";

export interface StewardAskLifecycleGuard {
  readonly hasPendingAskForThread: (threadId: string) => boolean;
  readonly hasPendingAskForSteward: (stewardId: string) => boolean;
  readonly cancelPendingAsksForSteward: (
    stewardId: string,
    reason: "deleted" | "runtime-switch",
  ) => number;
  readonly cancelPendingAsksForThread?: (
    threadId: string,
    reason: "deleted" | "archived",
  ) => number;
}

export interface StewardSessionServiceDeps {
  readonly pluginId?: string;
  readonly agentTools?: readonly string[];
  readonly agentSkills?: readonly string[];
  readonly store: StewardStore;
  readonly homeService: StewardHomeService;
  readonly readdGuard?: MemoryReaddGuard;
  readonly askGuard?: StewardAskLifecycleGuard;
  readonly threads: Pick<
    BbPluginApi["sdk"]["threads"],
    "spawn" | "send" | "update" | "stop" | "archive" | "output"
  > &
    Partial<Pick<BbPluginApi["sdk"]["threads"], "updatePluginMetadata">>;
  readonly invalidate?: (tags: readonly string[]) => void;
  readonly publish?: (channel: string, payload: unknown) => void;
  readonly warn?: (message: string) => void;
  readonly disposeSignal?: AbortSignal;
  readonly now?: () => number;
  readonly sweepIntervalMs?: number;
}

export function buildFirstRunInstructions(steward: Pick<StewardRecord, "name" | "tagline">): string {
  return [
    "<first-run>",
    `This is your first conversation with your owner as ${steward.name}.`,
    "- Greet in ONE short sentence (no bullet-list capability dump).",
    "- Take one concrete helpful action or ask one crisp scoping question.",
    "- Refine `SOUL.md` once the owner confirms your focus.",
    "- Optionally emit one compact ```steward-card JSON block offering a concrete next step.",
    "</first-run>",
  ].join("\n");
}

function buildContinuityHandoffPrompt(
  steward: StewardRecord,
  previousSummary: string | null,
): string {
  const header = [
    `[Steward runtime continuity handoff for ${steward.name}]`,
    `Active runtime: ${steward.providerId} / ${steward.model} (${steward.reasoningLevel})`,
    "Continue seamlessly in this Steward Home directory. Read `SOUL.md` and `MEMORY.md` before responding.",
  ];
  if (previousSummary?.trim()) {
    const clipped =
      previousSummary.length > STEWARD_MAX_HANDOFF_CHARS
        ? `${previousSummary.slice(0, STEWARD_MAX_HANDOFF_CHARS)}\n...(truncated)`
        : previousSummary;
    header.push("", "Recent Home Chat summary:", clipped);
  }
  return header.join("\n");
}

function runtimeSignature(steward: StewardRecord): string {
  return `${steward.hostId ?? "local"}|${steward.providerId}|${steward.model}|${steward.reasoningLevel}|${steward.permissionMode}`;
}

function pluginMetadataForChat(
  steward: StewardRecord,
  chat: StewardChatRecord,
  spawnNonce: string,
) {
  return {
    stewardId: steward.id,
    chatId: chat.id,
    chatKind: chat.kind,
    stewardSlug: steward.slug,
    spawnNonce,
  };
}

function waitAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    timer.unref?.();
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export function createStewardSessionService(deps: StewardSessionServiceDeps) {
  const pluginId = deps.pluginId ?? "steward";
  const now = deps.now ?? (() => Date.now());
  const sweepIntervalMs = deps.sweepIntervalMs ?? STEWARD_IDLE_SWEEP_INTERVAL_MS;
  const lastRuntimeSigByChat = new Map<string, string>();
  const lastUserTextByChat = new Map<string, string>();
  const reapedThreadIds = new Set<string>();
  const pendingSpawnNonces = new Map<string, { readonly stewardId: string; readonly nonce: string }>();
  const stewardLocks = new Map<string, Promise<void>>();
  const activeStewardOpCounts = new Map<string, number>();
  const activeChatOps = new Set<string>();
  let askGuard: StewardAskLifecycleGuard | undefined = deps.askGuard;

  const registerSpawnNonce = (chatId: string, stewardId: string, nonce: string): void => {
    pendingSpawnNonces.set(chatId, { stewardId, nonce });
  };

  const clearSpawnNonce = (chatId: string): void => {
    pendingSpawnNonces.delete(chatId);
  };

  const setAskGuard = (guard: StewardAskLifecycleGuard) => {
    askGuard = guard;
  };

  const withStewardLock = async <T>(
    stewardId: string,
    fn: () => Promise<T>,
  ): Promise<T> => {
    const previous = stewardLocks.get(stewardId) ?? Promise.resolve();
    activeStewardOpCounts.set(stewardId, (activeStewardOpCounts.get(stewardId) ?? 0) + 1);
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = previous.then(() => current, () => current);
    stewardLocks.set(stewardId, chained);

    await previous.catch(() => {});
    try {
      return await fn();
    } finally {
      release();
      const nextCount = (activeStewardOpCounts.get(stewardId) ?? 1) - 1;
      if (nextCount <= 0) {
        activeStewardOpCounts.delete(stewardId);
        if (stewardLocks.get(stewardId) === chained) {
          stewardLocks.delete(stewardId);
        }
      } else {
        activeStewardOpCounts.set(stewardId, nextCount);
      }
    }
  };

  const notifyChange = (stewardId: string, scopes: readonly string[]) => {
    const tags = new Set<string>(["stewards:list", stewardTag(stewardId)]);
    if (scopes.includes("chats")) tags.add(stewardChatsTag(stewardId));
    if (scopes.includes("home")) tags.add(stewardHomeTag(stewardId));
    deps.invalidate?.([...tags]);
    deps.publish?.(STEWARD_REALTIME_CHANNEL, { stewardId, scopes });
  };

  const requireSteward = (stewardId: string): StewardRecord => {
    const steward = deps.store.getSteward(stewardId);
    if (!steward) throw stewardNotFound(`Steward "${stewardId}" not found.`);
    return steward;
  };

  const requireChat = (stewardId: string, chatId: string): StewardChatRecord => {
    const chat = deps.store.getChat(chatId);
    if (!chat || chat.stewardId !== stewardId) {
      throw stewardNotFound(`Chat "${chatId}" not found for steward "${stewardId}".`);
    }
    return chat;
  };

  const requireHomeEnvironment = (steward: StewardRecord): { projectId: string; environmentId: string } => {
    if (!steward.homeEnvironmentId || !steward.projectId) {
      throw stewardInvalid(`Steward "${steward.name}" does not have a persistent Home environment yet.`);
    }
    return {
      projectId: steward.projectId,
      environmentId: steward.homeEnvironmentId,
    };
  };

  const ensureHomeChat = (steward: StewardRecord): StewardChatRecord => {
    const existing = deps.store.getHomeChat(steward.id);
    if (existing) return existing;
    return deps.store.insertChat({
      stewardId: steward.id,
      kind: "home",
      title: `${steward.name} Home`,
      projectId: steward.projectId,
      status: "idle",
      isOwnerOnly: true,
      lastActiveAt: now(),
    });
  };

  const spawnHiddenChatThread = async (
    steward: StewardRecord,
    chat: StewardChatRecord,
    payloadText: string,
    onSpawned: (threadId: string) => void,
  ): Promise<string> => {
    const { projectId, environmentId } = requireHomeEnvironment(steward);
    const spawnNonce = randomBytes(16).toString("hex");
    pendingSpawnNonces.set(chat.id, { stewardId: steward.id, nonce: spawnNonce });
    try {
      const created = await deps.threads.spawn({
        projectId,
        environment: { type: "reuse", environmentId },
        visibility: "hidden",
        originPluginId: pluginId,
        providerId: steward.providerId,
        model: steward.model,
        reasoningLevel: steward.reasoningLevel,
        permissionMode: steward.permissionMode,
        ...(steward.serviceTier ? { serviceTier: steward.serviceTier } : {}),
        title: chat.title,
        pluginMetadata: pluginMetadataForChat(steward, chat, spawnNonce),
        input: [{ type: "text", text: payloadText, mentions: [] }],
      });
      // SDK threadEventGate releases thread.idle/failed at the next await after spawn returns,
      // so commit threadId synchronously BEFORE awaiting updatePluginMetadata.
      onSpawned(created.id);
      if (deps.threads.updatePluginMetadata) {
        await deps.threads
          .updatePluginMetadata({
            threadId: created.id,
            pluginId,
            remove: ["spawnNonce"],
          })
          .catch(() => {});
      }
      return created.id;
    } finally {
      pendingSpawnNonces.delete(chat.id);
    }
  };

  const sendChatMessage = async (args: {
    readonly stewardId: string;
    readonly chatId: string;
    readonly text: string;
    readonly askedBy?: string | null;
  }): Promise<{
    readonly chat: StewardChatRecord;
    readonly delivery: "sent" | "queued" | "spawned";
    readonly threadId: string;
  }> =>
    withStewardLock(args.stewardId, async () => {
      activeChatOps.add(args.chatId);
      try {
        const steward = requireSteward(args.stewardId);
        const chat = requireChat(args.stewardId, args.chatId);
        const externalAskedBy =
          args.askedBy?.trim() && args.askedBy.trim().toLowerCase() !== "owner"
            ? args.askedBy.trim()
            : null;

        const currentSig = runtimeSignature(steward);
        const prevSig = lastRuntimeSigByChat.get(chat.id);
        const runtimeChanged = prevSig !== undefined && prevSig !== currentSig;
        const contextBlock =
          externalAskedBy || runtimeChanged
            ? buildTurnContextBlock(
                {
                  askedBy: externalAskedBy,
                  runtimeSummary: runtimeChanged
                    ? `${steward.providerId}/${steward.model}`
                    : null,
                },
                STEWARD_MAX_TURN_CONTEXT_BYTES,
              )
            : null;

        const payloadText = contextBlock ? `${contextBlock}\n\n${args.text}` : args.text;
        const ts = now();

        let threadId = chat.threadId;
        let delivery: "sent" | "queued" | "spawned";
        let boundChat: StewardChatRecord | null = null;

        if (!threadId) {
          if (chat.kind === "worker") {
            throw stewardInvalid(
              "Cannot spawn a hidden personal-home thread for a repository worker chat.",
            );
          }
          threadId = await spawnHiddenChatThread(
            steward,
            chat,
            payloadText,
            (spawnedId) => {
              lastUserTextByChat.set(chat.id, args.text);
              lastRuntimeSigByChat.set(chat.id, currentSig);
              reapedThreadIds.delete(spawnedId);
              boundChat = deps.store.updateChat(chat.id, {
                threadId: spawnedId,
                status: "active",
                lastActiveAt: ts,
                ...(externalAskedBy ? { isOwnerOnly: false } : {}),
              });
            },
          );
          delivery = "spawned";
        } else {
          const mode = steward.followUpMode === "queue" ? "queue-if-active" : "steer-if-active";
          const result = await deps.threads.send({
            threadId,
            mode,
            permissionMode: steward.permissionMode,
            ...(steward.serviceTier ? { serviceTier: steward.serviceTier } : {}),
            input: [{ type: "text", text: payloadText, mentions: [] }],
          });
          delivery = result.delivery;
          lastUserTextByChat.set(chat.id, args.text);
          lastRuntimeSigByChat.set(chat.id, currentSig);
          reapedThreadIds.delete(threadId);
          boundChat = deps.store.updateChat(chat.id, {
            threadId,
            status: "active",
            lastActiveAt: ts,
            ...(externalAskedBy ? { isOwnerOnly: false } : {}),
          });
        }

        const updatedChat = deps.store.getChat(chat.id) ?? boundChat;
        if (!updatedChat) {
          throw new Error(`Failed to update chat ${chat.id}`);
        }
        notifyChange(steward.id, ["chats"]);
        return { chat: updatedChat, delivery, threadId };
      } finally {
        activeChatOps.delete(args.chatId);
      }
    });

  const createTopicChat = async (args: {
    readonly stewardId: string;
    readonly title: string;
    readonly firstMessage?: string;
  }): Promise<StewardChatRecord> => {
    const steward = requireSteward(args.stewardId);
    requireHomeEnvironment(steward);
    const homeChat = ensureHomeChat(steward);
    const chat = deps.store.insertChat({
      stewardId: steward.id,
      kind: "topic",
      title: args.title.trim(),
      parentChatId: homeChat.id,
      projectId: steward.projectId,
      status: "idle",
      isOwnerOnly: true,
      lastActiveAt: now(),
    });
    if (args.firstMessage?.trim()) {
      const sent = await sendChatMessage({
        stewardId: steward.id,
        chatId: chat.id,
        text: args.firstMessage.trim(),
      });
      return sent.chat;
    }
    notifyChange(steward.id, ["chats"]);
    return chat;
  };

  const stopBestEffort = async (threadId: string, contextLabel: string): Promise<void> => {
    try {
      await deps.threads.stop({ threadId });
    } catch (error) {
      deps.warn?.(
        `[steward] ${contextLabel} stop failed (${threadId}): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  };

  const archiveBestEffort = async (threadId: string, contextLabel: string): Promise<void> => {
    try {
      await deps.threads.archive({ threadId });
    } catch (error) {
      deps.warn?.(
        `[steward] ${contextLabel} archive failed (${threadId}): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  };

  const switchStewardRuntime = async (args: {
    readonly stewardId: string;
    readonly hostId?: string | null;
    readonly providerId?: string;
    readonly model?: string;
    readonly reasoningLevel?: string;
    readonly serviceTier?: string | null;
    readonly permissionMode?: StewardPermissionMode;
    readonly signal?: AbortSignal;
  }): Promise<{
    readonly steward: StewardRecord;
    readonly homeChat: StewardChatRecord | null;
    readonly handoffMode: "in-place" | "recreated";
    readonly previousThreadId: string | null;
    readonly newThreadId: string | null;
  }> =>
    withStewardLock(args.stewardId, async () => {
      const current = requireSteward(args.stewardId);
      const nextHostId = args.hostId !== undefined ? args.hostId : current.hostId;
      const nextProviderId = args.providerId ?? current.providerId;
      const nextModel = args.model ?? current.model;
      const nextReasoningLevel = args.reasoningLevel ?? current.reasoningLevel;
      const nextServiceTier =
        args.serviceTier !== undefined ? args.serviceTier : current.serviceTier;
      const nextPermissionMode = args.permissionMode ?? current.permissionMode;

      const hostChanged = nextHostId !== current.hostId;
      const providerChanged = nextProviderId !== current.providerId;
      const modelChanged = nextModel !== current.model;
      const reasoningChanged = nextReasoningLevel !== current.reasoningLevel;

      const homeChat = ensureHomeChat(current);
      const previousThreadId = homeChat.threadId;
      const hiddenChildChats = [
        ...deps.store.listChats(current.id, "topic"),
        ...deps.store.listChats(current.id, "schedule"),
      ].filter((chat) => chat.status !== "archived" && chat.threadId !== null);

      // Same host & same provider: update model/reasoningLevel in place on home + topic + schedule chats.
      // SDK invariant: never pass permissionMode or serviceTier to threads.update.
      if (!hostChanged && !providerChanged) {
        if (modelChanged || reasoningChanged) {
          const updateTargets = [
            ...(previousThreadId ? [previousThreadId] : []),
            ...hiddenChildChats.map((chat) => chat.threadId as string),
          ];
          for (const threadId of updateTargets) {
            await deps.threads.update({
              threadId,
              ...(modelChanged ? { model: nextModel } : {}),
              ...(reasoningChanged ? { reasoningLevel: nextReasoningLevel } : {}),
            });
          }
        }

        const updated = deps.store.updateSteward(current.id, {
          model: nextModel,
          reasoningLevel: nextReasoningLevel,
          serviceTier: nextServiceTier,
          permissionMode: nextPermissionMode,
        });
        if (!updated) throw stewardNotFound(`Steward "${current.id}" not found.`);

        notifyChange(updated.id, ["stewards", "chats", "home"]);
        return {
          steward: updated,
          homeChat,
          handoffMode: "in-place",
          previousThreadId,
          newThreadId: previousThreadId,
        };
      }

      // Cross-provider or cross-host switch: refuse while live Needs You prompts exist so nothing is destroyed mid-ask.
      if (askGuard?.hasPendingAskForSteward(current.id)) {
        throw stewardConflict(
          "Answer or cancel pending Needs You prompts before switching provider or machine.",
        );
      }

      // Cross-provider or cross-host switch: stop live runtimes first so file copy & output snapshot stay consistent.
      if (previousThreadId) {
        await stopBestEffort(previousThreadId, "runtime switch home");
      }
      for (const child of hiddenChildChats) {
        if (child.threadId) {
          await stopBestEffort(child.threadId, `runtime switch ${child.kind}`);
        }
      }

      let targetProjectId = current.projectId;
      let targetHostId = current.hostId;
      let targetHomeEnvironmentId = current.homeEnvironmentId;
      let targetHomePath = current.homePath;
      let createdTargetEnvId: string | null = null;

      try {
        if (hostChanged) {
          const provisioned = await deps.homeService.provisionStewardHome({
            slug: current.slug,
            name: current.name,
            tagline: current.tagline,
            folderName: current.folderName,
            hostId: nextHostId,
            signal: args.signal,
          });
          createdTargetEnvId = provisioned.homeEnvironmentId;
          if (current.homePath) {
            await deps.homeService.copyStewardHomeFiles({
              sourceHostId: current.hostId,
              sourcePath: current.homePath,
              targetHostId: provisioned.hostId,
              targetPath: provisioned.homePath,
            });
          }
          targetProjectId = provisioned.projectId;
          targetHostId = provisioned.hostId;
          targetHomeEnvironmentId = provisioned.homeEnvironmentId;
          targetHomePath = provisioned.homePath;
        }

        // Brand-new steward before first user message: switch config cleanly without consuming firstRunState.
        if (!previousThreadId) {
          const updated = deps.store.updateSteward(current.id, {
            hostId: targetHostId,
            projectId: targetProjectId,
            homeEnvironmentId: targetHomeEnvironmentId,
            homePath: targetHomePath,
            providerId: nextProviderId,
            model: nextModel,
            reasoningLevel: nextReasoningLevel,
            serviceTier: nextServiceTier,
            permissionMode: nextPermissionMode,
          });
          if (!updated) throw stewardNotFound(`Steward "${current.id}" not found.`);

          for (const child of hiddenChildChats) {
            if (child.threadId) {
              await archiveBestEffort(child.threadId, `runtime switch ${child.kind}`);
              deps.store.updateChat(child.id, {
                threadId: null,
                projectId: targetProjectId,
                status: "idle",
              });
              reapedThreadIds.delete(child.threadId);
            }
          }
          const updatedHomeChat = deps.store.updateChat(homeChat.id, {
            projectId: targetProjectId,
            status: "idle",
          });
          if (
            hostChanged &&
            current.homeEnvironmentId &&
            current.homeEnvironmentId !== targetHomeEnvironmentId
          ) {
            await deps.homeService.bestEffortDeleteEnvironment(current.homeEnvironmentId);
          }
          notifyChange(updated.id, ["stewards", "chats", "home"]);
          return {
            steward: updated,
            homeChat: updatedHomeChat ?? homeChat,
            handoffMode: "recreated",
            previousThreadId: null,
            newThreadId: null,
          };
        }

        // Existing Home Chat thread: capture continuity summary, spawn replacement, commit DB, then archive old thread.
        let previousSummary: string | null = null;
        try {
          const output = await retryIdempotentSdkRead(
            () =>
              deps.threads.output({
                threadId: previousThreadId,
                ...(args.signal ? { signal: args.signal } : {}),
              }),
            { callerSignal: args.signal, disposeSignal: deps.disposeSignal },
          );
          previousSummary = output.output;
        } catch (error) {
          deps.warn?.(
            `[steward] Failed to read output from ${previousThreadId} during handoff: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }

        const draftSteward: StewardRecord = {
          ...current,
          hostId: targetHostId,
          projectId: targetProjectId,
          homeEnvironmentId: targetHomeEnvironmentId,
          homePath: targetHomePath,
          providerId: nextProviderId,
          model: nextModel,
          reasoningLevel: nextReasoningLevel,
          serviceTier: nextServiceTier,
          permissionMode: nextPermissionMode,
        };

        const handoffPrompt = buildContinuityHandoffPrompt(draftSteward, previousSummary);
        let updated: StewardRecord | null = null;
        let updatedHomeChat: StewardChatRecord | null = null;
        const newThreadId = await spawnHiddenChatThread(
          draftSteward,
          homeChat,
          handoffPrompt,
          (spawnedId) => {
            updated = deps.store.updateSteward(current.id, {
              hostId: targetHostId,
              projectId: targetProjectId,
              homeEnvironmentId: targetHomeEnvironmentId,
              homePath: targetHomePath,
              providerId: nextProviderId,
              model: nextModel,
              reasoningLevel: nextReasoningLevel,
              serviceTier: nextServiceTier,
              permissionMode: nextPermissionMode,
            });
            if (!updated) throw stewardNotFound(`Steward "${current.id}" not found.`);

            updatedHomeChat = deps.store.updateChat(homeChat.id, {
              threadId: spawnedId,
              projectId: targetProjectId,
              status: "idle",
              lastActiveAt: now(),
            });
            lastRuntimeSigByChat.set(homeChat.id, runtimeSignature(updated));
            reapedThreadIds.delete(spawnedId);
          },
        );
        if (!updated) throw stewardNotFound(`Steward "${current.id}" not found.`);
        const committedSteward: StewardRecord = updated;

        // Success path ONLY: archive old Home thread and detach/archive old Topic threads.
        if (previousThreadId !== newThreadId) {
          await archiveBestEffort(previousThreadId, "runtime switch home");
          reapedThreadIds.delete(previousThreadId);
        }
        for (const child of hiddenChildChats) {
          if (child.threadId) {
            await archiveBestEffort(child.threadId, `runtime switch ${child.kind}`);
            deps.store.updateChat(child.id, {
              threadId: null,
              projectId: targetProjectId,
              status: "idle",
            });
            reapedThreadIds.delete(child.threadId);
            lastUserTextByChat.delete(child.id);
            lastRuntimeSigByChat.delete(child.id);
          }
        }
        if (
          hostChanged &&
          current.homeEnvironmentId &&
          current.homeEnvironmentId !== targetHomeEnvironmentId
        ) {
          await deps.homeService.bestEffortDeleteEnvironment(current.homeEnvironmentId);
        }

        notifyChange(committedSteward.id, ["stewards", "chats", "home"]);
        return {
          steward: committedSteward,
          homeChat: deps.store.getChat(homeChat.id) ?? updatedHomeChat,
          handoffMode: "recreated",
          previousThreadId,
          newThreadId,
        };
      } catch (error) {
        if (createdTargetEnvId) {
          await deps.homeService.bestEffortDeleteEnvironment(createdTargetEnvId);
        }
        throw error;
      }
    });

  const configureAgent = (
    context: PluginAgentConfigurationContext,
  ): PluginAgentConfiguration => {
    if (context.origin?.pluginId !== pluginId || context.origin?.kind === "fork") {
      return { tools: [], skills: [] };
    }
    const rawStewardId = context.pluginMetadata?.stewardId;
    if (typeof rawStewardId !== "string" || rawStewardId.length === 0) {
      return { tools: [], skills: [] };
    }
    const steward = deps.store.getSteward(rawStewardId);
    if (!steward) {
      return { tools: [], skills: [] };
    }

    const boundChat = deps.store.getChatByThreadId(context.thread.id);
    if (boundChat) {
      if (boundChat.stewardId !== steward.id) {
        return { tools: [], skills: [] };
      }
    } else {
      const chatId = context.pluginMetadata?.chatId;
      const spawnNonce = context.pluginMetadata?.spawnNonce;
      const pending =
        typeof chatId === "string" ? pendingSpawnNonces.get(chatId) : undefined;
      if (
        !pending ||
        pending.stewardId !== steward.id ||
        typeof spawnNonce !== "string" ||
        pending.nonce !== spawnNonce
      ) {
        return { tools: [], skills: [] };
      }
    }

    const isWorker =
      boundChat?.kind === "worker" ||
      (!boundChat && context.pluginMetadata?.chatKind === "worker");

    if (isWorker) {
      const linkedItemUid =
        boundChat?.itemUid ??
        (typeof context.pluginMetadata?.itemUid === "string" &&
        context.pluginMetadata.itemUid.trim().length > 0
          ? context.pluginMetadata.itemUid.trim()
          : null);
      const workerInstructions = [
        "<steward-worker-context>",
        `You are a Git worktree worker spawned by Steward "${steward.name}" (\`${steward.slug}\`).`,
        ...(linkedItemUid
          ? [
              `Linked work item: \`${linkedItemUid}\`. Attach any opened PR link via \`steward_items(action="update", itemUid="${linkedItemUid}", links=[{ kind: "pr", label: "PR", target: "<url>" }])\`.`,
            ]
          : [
              'If you open a PR, attach its link to the relevant item via `steward_items(action="update", ...)` when applicable.',
            ]),
        "Focus on completing the repository task in this worktree. You do not have worker-spawning or schedule tools.",
        "</steward-worker-context>",
      ].join("\n");
      return {
        tools: [...STEWARD_WORKER_TOOL_NAMES],
        skills: [],
        instructions: workerInstructions,
      };
    }

    const effectiveKind =
      boundChat?.kind ??
      (typeof context.pluginMetadata?.chatKind === "string"
        ? context.pluginMetadata.chatKind
        : null);
    const sections: string[] = [];
    if (
      steward.firstRunState === "pending" &&
      (effectiveKind === "home" || effectiveKind === "topic")
    ) {
      sections.push(buildFirstRunInstructions(steward));
    }
    const cachedMemory = deps.homeService.getCachedMemory(steward.id);
    if (cachedMemory.trim().length > 0) {
      sections.push(renderFencedMemoryBlock(cachedMemory));
    }
    return {
      tools: [...(deps.agentTools ?? STEWARD_AGENT_TOOL_NAMES)],
      skills: [...(deps.agentSkills ?? STEWARD_AGENT_SKILL_NAMES)],
      ...(sections.length > 0 ? { instructions: sections.join("\n\n") } : {}),
    };
  };

  const handleThreadActive = (threadId: string): void => {
    const chat = deps.store.getChatByThreadId(threadId);
    if (!chat) return;
    reapedThreadIds.delete(threadId);
    deps.store.updateChat(chat.id, { status: "active", lastActiveAt: now() });
    notifyChange(chat.stewardId, ["stewards", "chats"]);
  };

  const handleThreadIdle = async (threadId: string): Promise<void> => {
    const chat = deps.store.getChatByThreadId(threadId);
    if (!chat) return;
    const steward = deps.store.getSteward(chat.stewardId);
    deps.store.updateChat(chat.id, { status: "idle", lastActiveAt: now() });

    if (steward) {
      if (
        (chat.kind === "home" || chat.kind === "topic") &&
        (steward.firstRunState === "pending" || steward.firstRunState === "active")
      ) {
        deps.store.updateSteward(steward.id, { firstRunState: "done" });
      }
      const latestUserText = lastUserTextByChat.get(chat.id) ?? null;
      await deps.homeService.guardTurnEndMemory({ steward, latestUserText });
    }
    notifyChange(chat.stewardId, ["stewards", "chats", "home"]);
  };

  const recordOwnerInputText = (threadId: string, text: string): void => {
    const cleaned = text.trim();
    if (!cleaned) return;
    const chat = deps.store.getChatByThreadId(threadId);
    if (!chat) return;
    lastUserTextByChat.set(chat.id, cleaned);
  };

  const handleThreadArchived = (threadId: string): void => {
    const chat = deps.store.getChatByThreadId(threadId);
    if (!chat) return;
    askGuard?.cancelPendingAsksForThread?.(threadId, "archived");
    reapedThreadIds.delete(threadId);
    lastUserTextByChat.delete(chat.id);
    lastRuntimeSigByChat.delete(chat.id);
    deps.store.updateChat(chat.id, {
      threadId: null,
      status: chat.kind === "home" ? "idle" : "archived",
      lastActiveAt: now(),
    });
    notifyChange(chat.stewardId, ["stewards", "chats"]);
  };

  const renameChat = async (args: {
    readonly chatId: string;
    readonly title: string;
  }): Promise<StewardChatRecord> => {
    const chat = deps.store.getChat(args.chatId);
    if (!chat) throw stewardNotFound(`Chat "${args.chatId}" not found.`);
    const title = args.title.trim();
    if (!title) throw stewardInvalid("Chat title cannot be empty.");
    const updated = deps.store.updateChat(chat.id, { title });
    if (!updated) throw stewardNotFound(`Chat "${args.chatId}" not found.`);
    if (updated.threadId) {
      try {
        await deps.threads.update({ threadId: updated.threadId, title });
      } catch (error) {
        deps.warn?.(
          `[steward] renameChat failed to update thread ${updated.threadId}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    notifyChange(updated.stewardId, ["stewards", "chats"]);
    return updated;
  };

  const archiveChat = async (args: {
    readonly chatId: string;
  }): Promise<StewardChatRecord> => {
    const chat = deps.store.getChat(args.chatId);
    if (!chat) throw stewardNotFound(`Chat "${args.chatId}" not found.`);
    if (chat.kind === "home") {
      throw stewardInvalid("Cannot archive a Steward's canonical Home chat.");
    }
    if (chat.threadId) {
      await stopBestEffort(chat.threadId, "archive chat");
      await archiveBestEffort(chat.threadId, "archive chat");
      reapedThreadIds.delete(chat.threadId);
    }
    lastUserTextByChat.delete(chat.id);
    lastRuntimeSigByChat.delete(chat.id);
    const archived = deps.store.updateChat(chat.id, {
      threadId: null,
      status: "archived",
      lastActiveAt: now(),
    });
    if (!archived) throw stewardNotFound(`Chat "${args.chatId}" not found.`);
    notifyChange(archived.stewardId, ["stewards", "chats"]);
    return archived;
  };

  const handleThreadFailed = (threadId: string): void => {
    const chat = deps.store.getChatByThreadId(threadId);
    if (!chat) return;
    deps.store.updateChat(chat.id, { status: "error", lastActiveAt: now() });
    notifyChange(chat.stewardId, ["chats"]);
  };

  const handleThreadDeleted = (threadId: string): void => {
    const existing = deps.store.getChatByThreadId(threadId);
    if (existing) {
      askGuard?.cancelPendingAsksForThread?.(threadId, "deleted");
    }
    const chat = deps.store.clearThreadId(threadId);
    reapedThreadIds.delete(threadId);
    if (chat) {
      lastUserTextByChat.delete(chat.id);
      lastRuntimeSigByChat.delete(chat.id);
      notifyChange(chat.stewardId, ["stewards", "chats"]);
    }
  };

  const reapIdleHiddenThreads = async (currentNowMs = now()): Promise<string[]> => {
    const cutoff = currentNowMs - STEWARD_IDLE_REAP_MS;
    const candidates = deps.store.listIdleHiddenChats(cutoff);
    const stoppedIds: string[] = [];

    for (const chat of candidates) {
      if (chat.status !== "idle") continue;
      if (activeChatOps.has(chat.id)) continue;
      if ((activeStewardOpCounts.get(chat.stewardId) ?? 0) > 0) continue;
      const threadId = chat.threadId;
      if (!threadId || reapedThreadIds.has(threadId)) continue;
      // Never stop a hidden thread while a 7-day requestInput ask is live on it.
      if (askGuard?.hasPendingAskForThread(threadId)) continue;
      try {
        await deps.threads.stop({ threadId });
        if (deps.store.getChat(chat.id)?.status !== "idle") continue;
        reapedThreadIds.add(threadId);
        deps.store.updateChat(chat.id, { status: "idle" });
        stoppedIds.push(threadId);
      } catch (error) {
        deps.warn?.(
          `[steward] Idle reaper failed to stop ${threadId}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    return stoppedIds;
  };

  const reconcileInstructions = async (): Promise<void> => {
    for (const steward of deps.store.listStewards()) {
      deps.readdGuard?.hydrate(steward.id, deps.store.getForgottenMemories(steward.id));
      if (!steward.homePath) continue;
      try {
        await deps.homeService.ensureWorkspaceInstructions(steward);
      } catch (error) {
        deps.warn?.(
          `[steward] Failed to reconcile instructions for ${steward.slug}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
  };

  const startRuntimeService = async (signal: AbortSignal): Promise<void> => {
    await reconcileInstructions();
    while (!signal.aborted) {
      await waitAbortable(sweepIntervalMs, signal);
      if (signal.aborted) break;
      await reapIdleHiddenThreads();
    }
  };

  const deleteSteward = async (stewardId: string): Promise<boolean> =>
    withStewardLock(stewardId, async () => {
      const steward = requireSteward(stewardId);
      askGuard?.cancelPendingAsksForSteward(stewardId, "deleted");
      const chats = deps.store.listChats(stewardId);
      for (const chat of chats) {
        if (!chat.threadId) continue;
        await stopBestEffort(chat.threadId, "delete steward");
        await archiveBestEffort(chat.threadId, "delete steward");
        reapedThreadIds.delete(chat.threadId);
        lastRuntimeSigByChat.delete(chat.id);
        lastUserTextByChat.delete(chat.id);
      }
      if (steward.homeEnvironmentId) {
        await deps.homeService.bestEffortDeleteEnvironment(steward.homeEnvironmentId);
      }
      deps.readdGuard?.clear(stewardId);
      deps.homeService.evictCachedMemory(stewardId);
      const deleted = deps.store.deleteSteward(stewardId);
      notifyChange(stewardId, ["stewards", "chats", "home"]);
      return deleted;
    });

  return {
    registerSpawnNonce,
    clearSpawnNonce,
    setAskGuard,
    ensureHomeChat,
    createTopicChat,
    sendChatMessage,
    renameChat,
    archiveChat,
    switchStewardRuntime,
    configureAgent,
    recordOwnerInputText,
    handleThreadActive,
    handleThreadIdle,
    handleThreadFailed,
    handleThreadArchived,
    handleThreadDeleted,
    reapIdleHiddenThreads,
    reconcileInstructions,
    startRuntimeService,
    deleteSteward,
  };
}

export type StewardSessionService = ReturnType<typeof createStewardSessionService>;
