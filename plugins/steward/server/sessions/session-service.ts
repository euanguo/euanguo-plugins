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
import { stewardChatsTag, stewardTag } from "../contract.ts";
import type { StewardStore } from "../db.ts";
import type { StewardHomeService } from "../steward-home/steward-home.ts";
import { retryIdempotentSdkRead } from "../loopback-retry.ts";
import { stewardInvalid, stewardNotFound } from "../rpc-errors.ts";

export interface StewardSessionServiceDeps {
  readonly store: StewardStore;
  readonly homeService: StewardHomeService;
  readonly threads: Pick<
    BbPluginApi["sdk"]["threads"],
    "spawn" | "send" | "update" | "stop" | "archive" | "output"
  >;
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

function pluginMetadataForChat(steward: StewardRecord, chat: StewardChatRecord) {
  return {
    stewardId: steward.id,
    chatId: chat.id,
    chatKind: chat.kind,
    stewardSlug: steward.slug,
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
  const now = deps.now ?? (() => Date.now());
  const sweepIntervalMs = deps.sweepIntervalMs ?? STEWARD_IDLE_SWEEP_INTERVAL_MS;
  const lastRuntimeSigByChat = new Map<string, string>();
  const lastUserTextByChat = new Map<string, string>();
  const reapedThreadIds = new Set<string>();

  const notifyChange = (stewardId: string, scopes: readonly string[]) => {
    deps.invalidate?.(["stewards:list", stewardTag(stewardId), stewardChatsTag(stewardId)]);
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
      status: "idle",
      isOwnerOnly: true,
      lastActiveAt: now(),
    });
  };

  const spawnHiddenChatThread = async (
    steward: StewardRecord,
    chat: StewardChatRecord,
    payloadText: string,
  ): Promise<string> => {
    const { projectId, environmentId } = requireHomeEnvironment(steward);
    const created = await deps.threads.spawn({
      projectId,
      environment: { type: "reuse", environmentId },
      visibility: "hidden",
      providerId: steward.providerId,
      model: steward.model,
      reasoningLevel: steward.reasoningLevel,
      permissionMode: steward.permissionMode,
      ...(steward.serviceTier ? { serviceTier: steward.serviceTier } : {}),
      title: chat.title,
      pluginMetadata: pluginMetadataForChat(steward, chat),
      input: [{ type: "text", text: payloadText, mentions: [] }],
    });
    return created.id;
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
  }> => {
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

    lastUserTextByChat.set(chat.id, args.text);
    lastRuntimeSigByChat.set(chat.id, currentSig);

    let threadId = chat.threadId;
    let delivery: "sent" | "queued" | "spawned";

    if (!threadId) {
      threadId = await spawnHiddenChatThread(steward, chat, payloadText);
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
    }

    reapedThreadIds.delete(threadId);
    const updatedChat = deps.store.updateChat(chat.id, {
      threadId,
      status: "active",
      lastActiveAt: ts,
      ...(externalAskedBy ? { isOwnerOnly: false } : {}),
    });
    if (!updatedChat) {
      throw new Error(`Failed to update chat ${chat.id}`);
    }
    notifyChange(steward.id, ["chats"]);
    return { chat: updatedChat, delivery, threadId };
  };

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

  const switchStewardRuntime = async (args: {
    readonly stewardId: string;
    readonly hostId?: string | null;
    readonly providerId?: string;
    readonly model?: string;
    readonly reasoningLevel?: string;
    readonly serviceTier?: string | null;
    readonly permissionMode?: StewardPermissionMode;
  }): Promise<{
    readonly steward: StewardRecord;
    readonly homeChat: StewardChatRecord | null;
    readonly handoffMode: "in-place" | "recreated";
    readonly previousThreadId: string | null;
    readonly newThreadId: string | null;
  }> => {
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

    if (!hostChanged && !providerChanged) {
      const updated = deps.store.updateSteward(current.id, {
        model: nextModel,
        reasoningLevel: nextReasoningLevel,
        serviceTier: nextServiceTier,
        permissionMode: nextPermissionMode,
      });
      if (!updated) throw stewardNotFound(`Steward "${current.id}" not found.`);

      // SDK invariant: threads.update only accepts model/reasoningLevel; permissionMode and
      // serviceTier are forwarded exclusively on threads.send / threads.spawn.
      if (previousThreadId && (modelChanged || reasoningChanged)) {
        await deps.threads.update({
          threadId: previousThreadId,
          ...(modelChanged ? { model: nextModel } : {}),
          ...(reasoningChanged ? { reasoningLevel: nextReasoningLevel } : {}),
        });
      }

      notifyChange(updated.id, ["steward", "chats"]);
      return {
        steward: updated,
        homeChat,
        handoffMode: "in-place",
        previousThreadId,
        newThreadId: previousThreadId,
      };
    }

    let targetProjectId = current.projectId;
    let targetHostId = current.hostId;
    let targetHomeEnvironmentId = current.homeEnvironmentId;
    let targetHomePath = current.homePath;

    if (hostChanged) {
      const provisioned = await deps.homeService.provisionStewardHome({
        slug: current.slug,
        name: current.name,
        tagline: current.tagline,
        folderName: current.folderName,
        hostId: nextHostId,
      });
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

    let previousSummary: string | null = null;
    if (previousThreadId) {
      try {
        const output = await retryIdempotentSdkRead(
          () => deps.threads.output({ threadId: previousThreadId }),
          { disposeSignal: deps.disposeSignal },
        );
        previousSummary = output.output;
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        deps.warn?.(`[steward] Failed to read output from ${previousThreadId} during handoff: ${detail}`);
      }
    }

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

    let newThreadId: string | null = null;
    let updatedHomeChat: StewardChatRecord | null = homeChat;
    try {
      const handoffPrompt = buildContinuityHandoffPrompt(updated, previousSummary);
      newThreadId = await spawnHiddenChatThread(updated, homeChat, handoffPrompt);
      lastRuntimeSigByChat.set(homeChat.id, runtimeSignature(updated));
      reapedThreadIds.delete(newThreadId);
      updatedHomeChat = deps.store.updateChat(homeChat.id, {
        threadId: newThreadId,
        status: "idle",
        lastActiveAt: now(),
      });
    } finally {
      if (previousThreadId && previousThreadId !== newThreadId) {
        try {
          await deps.threads.stop({ threadId: previousThreadId });
        } catch (error) {
          deps.warn?.(
            `[steward] Old thread stop failed during runtime switch (${previousThreadId}): ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
        try {
          await deps.threads.archive({ threadId: previousThreadId });
        } catch (error) {
          deps.warn?.(
            `[steward] Old thread archive failed during runtime switch (${previousThreadId}): ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
        reapedThreadIds.delete(previousThreadId);
      }
    }

    notifyChange(updated.id, ["steward", "chats"]);
    return {
      steward: updated,
      homeChat: updatedHomeChat,
      handoffMode: "recreated",
      previousThreadId,
      newThreadId,
    };
  };

  const configureAgent = (
    context: PluginAgentConfigurationContext,
  ): PluginAgentConfiguration => {
    const rawStewardId = context.pluginMetadata?.stewardId;
    if (typeof rawStewardId !== "string" || rawStewardId.length === 0) {
      return { tools: [], skills: [] };
    }
    const steward = deps.store.getSteward(rawStewardId);
    if (!steward) {
      return { tools: [], skills: [] };
    }

    const sections: string[] = [];
    if (steward.firstRunState === "pending") {
      sections.push(buildFirstRunInstructions(steward));
    }
    const cachedMemory = deps.homeService.getCachedMemory(steward.id);
    if (cachedMemory.trim().length > 0) {
      sections.push(renderFencedMemoryBlock(cachedMemory));
    }
    return {
      tools: [],
      skills: [],
      ...(sections.length > 0 ? { instructions: sections.join("\n\n") } : {}),
    };
  };

  const handleThreadActive = (threadId: string): void => {
    const chat = deps.store.getChatByThreadId(threadId);
    if (!chat) return;
    reapedThreadIds.delete(threadId);
    deps.store.updateChat(chat.id, { status: "active", lastActiveAt: now() });
    notifyChange(chat.stewardId, ["chats"]);
  };

  const handleThreadIdle = async (threadId: string): Promise<void> => {
    const chat = deps.store.getChatByThreadId(threadId);
    if (!chat) return;
    const steward = deps.store.getSteward(chat.stewardId);
    deps.store.updateChat(chat.id, { status: "idle", lastActiveAt: now() });

    if (steward) {
      if (steward.firstRunState === "pending" || steward.firstRunState === "active") {
        deps.store.updateSteward(steward.id, { firstRunState: "done" });
      }
      const latestUserText = lastUserTextByChat.get(chat.id) ?? null;
      await deps.homeService.guardTurnEndMemory({ steward, latestUserText });
    }
    notifyChange(chat.stewardId, ["steward", "chats"]);
  };

  const handleThreadFailed = (threadId: string): void => {
    const chat = deps.store.getChatByThreadId(threadId);
    if (!chat) return;
    deps.store.updateChat(chat.id, { status: "error", lastActiveAt: now() });
    notifyChange(chat.stewardId, ["chats"]);
  };

  const handleThreadDeleted = (threadId: string): void => {
    const chat = deps.store.clearThreadId(threadId);
    reapedThreadIds.delete(threadId);
    if (chat) {
      lastUserTextByChat.delete(chat.id);
      lastRuntimeSigByChat.delete(chat.id);
      notifyChange(chat.stewardId, ["chats"]);
    }
  };

  const reapIdleHiddenThreads = async (currentNowMs = now()): Promise<string[]> => {
    const cutoff = currentNowMs - STEWARD_IDLE_REAP_MS;
    const candidates = deps.store.listIdleHiddenChats(cutoff);
    const stoppedIds: string[] = [];

    for (const chat of candidates) {
      const threadId = chat.threadId;
      if (!threadId || reapedThreadIds.has(threadId)) continue;
      try {
        await deps.threads.stop({ threadId });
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

  const stopAndArchiveStewardThreads = async (stewardId: string): Promise<void> => {
    const chats = deps.store.listChats(stewardId);
    for (const chat of chats) {
      if (!chat.threadId) continue;
      try {
        await deps.threads.stop({ threadId: chat.threadId });
      } catch {
        // Ignore missing/already stopped threads during delete cleanup.
      }
      try {
        await deps.threads.archive({ threadId: chat.threadId });
      } catch {
        // Ignore missing/already archived threads during delete cleanup.
      }
      reapedThreadIds.delete(chat.threadId);
      lastRuntimeSigByChat.delete(chat.id);
      lastUserTextByChat.delete(chat.id);
    }
  };

  return {
    ensureHomeChat,
    createTopicChat,
    sendChatMessage,
    switchStewardRuntime,
    configureAgent,
    handleThreadActive,
    handleThreadIdle,
    handleThreadFailed,
    handleThreadDeleted,
    reapIdleHiddenThreads,
    reconcileInstructions,
    startRuntimeService,
    stopAndArchiveStewardThreads,
  };
}

export type StewardSessionService = ReturnType<typeof createStewardSessionService>;
