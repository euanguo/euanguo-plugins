import { randomBytes } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { findMentionedMemberIds } from "../../lib/domain/mentions.ts";
import { slugifyStewardName } from "../../lib/domain/memory.ts";
import { resolveEffectiveLocale } from "../../lib/domain/settings.ts";
import {
  STEWARD_CHANNEL_TOPOLOGIES,
  type ChannelDetail,
  type ChannelMemberView,
  type ChannelMessage,
  type ChannelRecord,
  type ChannelRun,
  type ChannelRunStep,
  type ChannelTopology,
  type StewardItemLink,
  type StewardItemRecord,
  type StewardItemState,
  type StewardLocale,
  type StewardRecord,
} from "../../lib/domain/types.ts";
import type { StewardStore } from "../db.ts";
import type { StewardItemService } from "../items/item-service.ts";
import {
  createProviderPermissionResolver,
  type StewardPermissionModeResolver,
} from "../provider-permission.ts";
import { stewardInvalid, stewardNotFound } from "../rpc-errors.ts";
import type { ChannelMemberInput, StewardChannelStore } from "./channel-store.ts";
import type { ChannelProjectionGate } from "./channel-projection-gate.ts";
import {
  buildTopologyStepPrompt,
  clampChannelMaxTurns,
  createRevisionStep,
  planChannelTopology,
  reviewNeedsRevision,
  type TopologyMember,
} from "./channel-topology.ts";

export interface StewardChannelServiceDeps {
  readonly pluginId: string;
  readonly store: StewardStore;
  readonly channelStore: StewardChannelStore;
  readonly itemService: Pick<StewardItemService, "createItem">;
  readonly threads: Pick<
    BbPluginApi["sdk"]["threads"],
    "spawn" | "send" | "stop" | "archive" | "output"
  > &
    Partial<Pick<BbPluginApi["sdk"]["threads"], "update" | "updatePluginMetadata" | "get">>;
  readonly projectionGate: ChannelProjectionGate;
  readonly invalidate?: (tags: readonly string[]) => void;
  readonly publish?: (channel: string, payload: unknown) => void;
  readonly warn?: (message: string) => void;
  readonly disposeSignal?: AbortSignal;
  readonly now?: () => number;
  readonly resolvePermissionMode?: StewardPermissionModeResolver;
}

export interface ChannelMessageResult {
  readonly channel: ChannelDetail;
  readonly message: ChannelMessage;
  readonly run: ChannelRun | null;
}

export interface ChannelHandoffResult {
  readonly item: StewardItemRecord;
  readonly message: ChannelMessage;
  readonly channel: ChannelDetail;
}

interface ActiveDispatch {
  readonly runId: string;
  readonly stepIndex: number;
  readonly threadId: string;
  readonly turnToken: string;
}

function memberToTopologyMember(member: ChannelMemberView): TopologyMember {
  return {
    stewardId: member.stewardId,
    stewardName: member.stewardName,
    stewardSlug: member.stewardSlug,
    roleLabel: member.roleLabel,
    position: member.position,
  };
}

function clipText(text: string, maxChars: number): string {
  const cleaned = text.trim();
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxChars - 1))}…`;
}

function formatSenderLabel(message: ChannelMessage): string {
  if (message.senderKind === "user") return "Owner";
  if (message.senderKind === "system") return "System";
  if (message.senderKind === "handoff") {
    return message.senderName ?? message.senderSlug ?? "Handoff";
  }
  return message.senderName ?? message.senderSlug ?? message.senderStewardId ?? "Steward";
}

function buildChannelPacket(args: {
  readonly channel: ChannelRecord;
  readonly members: readonly ChannelMemberView[];
  readonly target: ChannelMemberView;
  readonly messages: readonly ChannelMessage[];
  readonly userText: string;
  readonly run: ChannelRun | null;
  readonly step: ChannelRunStep | null;
  readonly stepIndex: number;
  readonly totalSteps: number;
  readonly locale: StewardLocale;
}): string {
  const isZh = resolveEffectiveLocale(args.locale, args.userText) === "zh";
  const roster = args.members
    .map((member) => {
      const leadMark =
        member.stewardId === args.channel.leadStewardId
          ? isZh
            ? " · 主导"
            : " · Lead"
          : "";
      const role = member.roleLabel ? ` · ${member.roleLabel}` : "";
      return `- @${member.stewardSlug} (${member.stewardName})${role}${leadMark}`;
    })
    .join("\n");
  const recent = args.messages
    .slice(-10)
    .map((message) => `[${formatSenderLabel(message)}]: ${clipText(message.body, 360)}`)
    .join("\n");
  const priorSummaries = args.run
    ? args.run.steps
        .slice(0, args.stepIndex)
        .filter((step) => step.summary !== null)
        .map((step) => ({
          roleLabel: step.roleLabel,
          stewardName: step.stewardName,
          summary: clipText(step.summary ?? "", 700),
        }))
    : [];
  const topologyPrompt =
    args.run && args.step
      ? buildTopologyStepPrompt({
          topology: args.run.topology,
          step: {
            stewardId: args.step.stewardId,
            stewardName: args.step.stewardName,
            stewardSlug: args.step.stewardSlug,
            roleLabel: args.step.roleLabel,
            phase: args.step.phase,
            instruction: args.step.instruction,
          },
          stepIndex: args.stepIndex,
          totalSteps: args.totalSteps,
          priorSummaries,
          channelName: args.channel.name,
          locale: args.locale,
        })
      : isZh
        ? `最新请求:\n${args.userText}`
        : `Latest request:\n${args.userText}`;

  const lines = [
    `[Steward Channel #${args.channel.name}]`,
    args.channel.description ? `Description: ${args.channel.description}` : null,
    isZh
      ? `你正在以 ${args.target.stewardName} (@${args.target.stewardSlug}) 的身份参与协同频道。`
      : `You are participating as ${args.target.stewardName} (@${args.target.stewardSlug}).`,
    "",
    isZh ? "频道成员:" : "Channel members:",
    roster || "- (none)",
    "",
    topologyPrompt,
    args.run && args.step
      ? isZh
        ? `\n最新请求:\n${args.userText}`
        : `\nLatest request:\n${args.userText}`
      : "",
    recent
      ? isZh
        ? `\n最近频道消息:\n${recent}`
        : `\nRecent channel messages:\n${recent}`
      : "",
    "",
    isZh
      ? "请以频道成员口吻简洁回应（2-5 句），必要时用 @成员名 点名协作。只拥有 steward_items 与 steward_memory 工具，禁止创建 Worker 或定时任务；需要交接时用 steward_items 建立/更新事项（自动关联当前频道）。"
      : "Reply concisely as your channel voice (2-5 sentences); mention teammates with @name when needed. You only have steward_items and steward_memory (no workers or schedules); use steward_items for handoffs (items link to this channel).",
  ];
  return lines.filter((line): line is string => line !== null).join("\n");
}

function stewardRuntimeSignature(steward: StewardRecord): string {
  return [
    steward.hostId ?? "",
    steward.providerId,
    steward.model,
    steward.reasoningLevel,
    steward.permissionMode,
    steward.serviceTier ?? "",
    steward.homeEnvironmentId ?? "",
    steward.projectId ?? "",
    steward.paused ? "1" : "0",
  ].join("|");
}

export function createStewardChannelService(deps: StewardChannelServiceDeps) {
  const now = deps.now ?? (() => Date.now());
  const resolvePermissionMode =
    deps.resolvePermissionMode ?? createProviderPermissionResolver();
  const channelLocks = new Map<string, Promise<void>>();
  const channelPostLocks = new Map<string, Promise<void>>();
  const projectionLocks = new Map<string, Promise<void>>();
  const runControllers = new Map<string, AbortController>();
  const activeDispatches = new Map<string, ActiveDispatch>();
  const reapedProjectionThreads = new Set<string>();
  const suppressedIdleThreads = new Set<string>();
  const channelEpochs = new Map<string, number>();
  const stewardEpochs = new Map<string, number>();
  const projectionEpochs = new Map<string, number>();
  let dispatchCounter = 0;
  let disposed = false;

  const withKeyedLock = async <T>(
    locks: Map<string, Promise<void>>,
    key: string,
    fn: () => T | Promise<T>,
  ): Promise<T> => {
    const previous = locks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = previous.then(() => current, () => current);
    locks.set(key, chained);
    await previous.catch(() => {});
    try {
      return await fn();
    } finally {
      release();
      if (locks.get(key) === chained) {
        locks.delete(key);
      }
    }
  };

  const withChannelLock = <T>(channelId: string, fn: () => T | Promise<T>): Promise<T> =>
    withKeyedLock(channelLocks, channelId, fn);

  const withPostLock = <T>(channelId: string, fn: () => T | Promise<T>): Promise<T> =>
    withKeyedLock(channelPostLocks, channelId, fn);

  const withProjectionLock = <T>(
    channelId: string,
    stewardId: string,
    fn: () => T | Promise<T>,
  ): Promise<T> =>
    withKeyedLock(projectionLocks, `${channelId}::${stewardId}`, fn);

  const bumpChannelEpoch = (channelId: string) => {
    channelEpochs.set(channelId, (channelEpochs.get(channelId) ?? 0) + 1);
  };
  const bumpStewardEpoch = (stewardId: string) => {
    stewardEpochs.set(stewardId, (stewardEpochs.get(stewardId) ?? 0) + 1);
  };
  const bumpProjectionEpoch = (channelId: string, stewardId: string) => {
    const key = `${channelId}::${stewardId}`;
    projectionEpochs.set(key, (projectionEpochs.get(key) ?? 0) + 1);
  };
  const captureEpochs = (channelId: string, stewardId: string) => ({
    channel: channelEpochs.get(channelId) ?? 0,
    steward: stewardEpochs.get(stewardId) ?? 0,
    projection: projectionEpochs.get(`${channelId}::${stewardId}`) ?? 0,
  });
  const epochsUnchanged = (
    channelId: string,
    stewardId: string,
    snapshot: { readonly channel: number; readonly steward: number; readonly projection: number },
  ): boolean =>
    (channelEpochs.get(channelId) ?? 0) === snapshot.channel &&
    (stewardEpochs.get(stewardId) ?? 0) === snapshot.steward &&
    (projectionEpochs.get(`${channelId}::${stewardId}`) ?? 0) === snapshot.projection;

  const isDisposed = (): boolean => disposed || deps.disposeSignal?.aborted === true;

  const clearDispatchesForRun = (runId: string) => {
    for (const [threadId, dispatch] of activeDispatches.entries()) {
      if (dispatch.runId === runId) activeDispatches.delete(threadId);
    }
  };

  const runOwnsProjection = (
    run: ChannelRun,
    projection: { readonly channelId: string; readonly stewardId: string; readonly threadId: string | null },
  ): boolean =>
    run.channelId === projection.channelId &&
    (run.activeStewardId === projection.stewardId ||
      run.steps.some(
        (step) =>
          (step.status === "running" || step.status === "pending") &&
          (step.stewardId === projection.stewardId ||
            (projection.threadId !== null && step.threadId === projection.threadId)),
      ));

  const notifyChannel = (channelId: string) => {
    deps.invalidate?.(["channels:list", `channel:${channelId}`, "console:overview"]);
    deps.publish?.("channels", { channelId });
    deps.publish?.(`channel:${channelId}`, { channelId });
  };

  const requireChannel = (channelId: string): ChannelRecord => {
    const channel = deps.channelStore.getChannel(channelId);
    if (!channel) throw stewardNotFound(`Channel "${channelId}" not found.`);
    return channel;
  };

  const getChannelDetail = (channelId: string): ChannelDetail => {
    const channel = requireChannel(channelId);
    return deps.channelStore.buildChannelDetail(channel);
  };

  const stopThreadBestEffort = async (threadId: string, label: string): Promise<void> => {
    suppressedIdleThreads.add(threadId);
    try {
      await deps.threads.stop({ threadId });
    } catch (error) {
      deps.warn?.(
        `[steward] channel ${label} stop failed (${threadId}): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  };

  const archiveThreadBestEffort = async (threadId: string, label: string): Promise<void> => {
    try {
      await deps.threads.archive({ threadId });
    } catch (error) {
      deps.warn?.(
        `[steward] channel ${label} archive failed (${threadId}): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  };

  const stopThreadsBestEffort = async (
    threadIds: readonly string[],
    label: string,
  ): Promise<void> => {
    for (const threadId of new Set(threadIds)) {
      await stopThreadBestEffort(threadId, label);
    }
  };

  const stopAndArchiveThreadsBestEffort = async (
    threadIds: readonly string[],
    label: string,
  ): Promise<void> => {
    for (const threadId of new Set(threadIds)) {
      await stopThreadBestEffort(threadId, label);
      await archiveThreadBestEffort(threadId, label);
      reapedProjectionThreads.delete(threadId);
    }
  };

  const markRunStoppedSync = (
    run: ChannelRun,
    reason: string,
    options?: { readonly silent?: boolean },
  ): { readonly run: ChannelRun; readonly threadIds: string[] } => {
    const ts = now();
    const threadIds = new Set<string>();
    const runningStewardIds = new Set<string>();
    if (run.activeStewardId) runningStewardIds.add(run.activeStewardId);
    const steps = run.steps.map((step) => {
      if (step.status === "running") {
        if (step.threadId) threadIds.add(step.threadId);
        runningStewardIds.add(step.stewardId);
        return {
          ...step,
          status: "stopped" as const,
          error: reason,
          finishedAt: ts,
        };
      }
      if (step.status === "pending") {
        return {
          ...step,
          status: "stopped" as const,
          finishedAt: ts,
        };
      }
      return step;
    });
    for (const stewardId of runningStewardIds) {
      const projection = deps.channelStore.getChannelProjection(run.channelId, stewardId);
      if (!projection?.threadId) continue;
      if (threadIds.has(projection.threadId) || run.activeStewardId === stewardId) {
        threadIds.add(projection.threadId);
        deps.channelStore.updateChannelProjection(run.channelId, stewardId, {
          threadId: null,
          status: "idle",
          lastActivityAt: ts,
        });
      }
    }
    const updated =
      deps.channelStore.updateChannelRun(run.id, {
        status: "stopped",
        activeStewardId: null,
        steps,
        errorMessage: reason,
        finishedAt: ts,
        updatedAt: ts,
      }) ?? run;
    const controller = runControllers.get(run.id);
    if (controller && !controller.signal.aborted) {
      controller.abort(new Error(reason));
    }
    runControllers.delete(run.id);
    clearDispatchesForRun(run.id);
    for (const threadId of threadIds) {
      suppressedIdleThreads.add(threadId);
    }
    if (!options?.silent) {
      deps.channelStore.appendChannelMessage({
        channelId: run.channelId,
        senderKind: "system",
        body: `Run stopped: ${reason}`,
        runId: run.id,
      });
    }
    return { run: updated, threadIds: [...threadIds] };
  };

  const stopRunById = async (runId: string, reason: string): Promise<ChannelRun | null> => {
    const initial = deps.channelStore.getChannelRun(runId);
    if (!initial) return null;
    const stopped = await withChannelLock(initial.channelId, () => {
      const run = deps.channelStore.getChannelRun(runId);
      if (run?.status !== "running") return null;
      return markRunStoppedSync(run, reason);
    });
    if (!stopped) return null;
    if (stopped.threadIds.length > 0) {
      await stopAndArchiveThreadsBestEffort(stopped.threadIds, "stop run");
    }
    notifyChannel(stopped.run.channelId);
    return deps.channelStore.getChannelRun(stopped.run.id) ?? stopped.run;
  };

  const spawnProjectionThread = async (args: {
    readonly channel: ChannelRecord;
    readonly member: ChannelMemberView;
    readonly steward: StewardRecord;
    readonly packet: string;
    readonly onSpawned: (threadId: string) => void;
    readonly expectedRun?: { readonly runId: string; readonly stepIndex: number };
  }): Promise<string> => {
    const { channel, member, steward, packet, onSpawned, expectedRun } = args;
    if (isDisposed()) throw new Error("plugin-disposed");
    const freshChannel = deps.channelStore.getChannel(channel.id);
    const freshSteward = deps.store.getSteward(steward.id);
    const freshMember = freshChannel
      ? deps.channelStore
          .listChannelMembers(channel.id)
          .find((entry) => entry.stewardId === steward.id)
      : undefined;
    if (!freshChannel || !freshSteward || !freshMember) {
      throw new Error("Projection target no longer exists.");
    }
    if (!freshSteward.homeEnvironmentId || !freshSteward.projectId) {
      throw stewardInvalid(
        `Steward "${freshSteward.name}" does not have a persistent Home environment for channel projections.`,
      );
    }
    const epochSnapshot = captureEpochs(channel.id, steward.id);
    const runtimeSignature = stewardRuntimeSignature(freshSteward);
    const spawnNonce = randomBytes(16).toString("hex");
    deps.projectionGate.register(channel.id, steward.id, spawnNonce);
    try {
      const permissionMode = await resolvePermissionMode(
        freshSteward.providerId,
        freshSteward.permissionMode,
      );
      const created = await deps.threads.spawn({
        projectId: freshSteward.projectId,
        environment: { type: "reuse", environmentId: freshSteward.homeEnvironmentId },
        visibility: "hidden",
        originPluginId: deps.pluginId,
        providerId: freshSteward.providerId,
        model: freshSteward.model,
        reasoningLevel: freshSteward.reasoningLevel,
        permissionMode,
        ...(freshSteward.serviceTier ? { serviceTier: freshSteward.serviceTier } : {}),
        title: `Channel #${freshChannel.name} · ${member.stewardName}`,
        pluginMetadata: {
          stewardId: freshSteward.id,
          channelId: freshChannel.id,
          chatKind: "channel_projection",
          stewardSlug: freshSteward.slug,
          spawnNonce,
        },
        input: [{ type: "text", text: packet, mentions: [] }],
      });

      const afterSteward = deps.store.getSteward(steward.id);
      const afterChannel = deps.channelStore.getChannel(channel.id);
      const afterMember = afterChannel
        ? deps.channelStore
            .listChannelMembers(channel.id)
            .some((entry) => entry.stewardId === steward.id)
        : false;
      const afterRun = expectedRun
        ? deps.channelStore.getChannelRun(expectedRun.runId)
        : null;
      const afterStep = expectedRun ? afterRun?.steps[expectedRun.stepIndex] : undefined;
      const runStillValid =
        !expectedRun ||
        (afterRun?.status === "running" &&
          afterStep?.status === "running" &&
          afterStep.stewardId === steward.id);
      const stale =
        isDisposed() ||
        !afterSteward ||
        !afterChannel ||
        !afterMember ||
        stewardRuntimeSignature(afterSteward) !== runtimeSignature ||
        !epochsUnchanged(channel.id, steward.id, epochSnapshot) ||
        !runStillValid;
      if (stale) {
        await stopAndArchiveThreadsBestEffort([created.id], "orphan projection");
        throw new Error("Projection spawn superseded.");
      }
      // Zero-await binding: persist threadId synchronously BEFORE updatePluginMetadata.
      onSpawned(created.id);
      if (deps.threads.updatePluginMetadata) {
        await deps.threads
          .updatePluginMetadata({
            threadId: created.id,
            pluginId: deps.pluginId,
            remove: ["spawnNonce"],
          })
          .catch(() => {});
      }
      return created.id;
    } finally {
      deps.projectionGate.clear(channel.id, steward.id, spawnNonce);
    }
  };

  const dispatchToProjection = async (args: {
    readonly channel: ChannelRecord;
    readonly member: ChannelMemberView;
    readonly steward: StewardRecord;
    readonly packet: string;
    readonly runId: string;
    readonly stepIndex: number;
    readonly onThreadReady: (threadId: string) => void;
  }): Promise<string> =>
    withProjectionLock(args.channel.id, args.member.stewardId, async () => {
      if (isDisposed()) throw new Error("plugin-disposed");
      const { channel, member, steward, packet, runId, stepIndex, onThreadReady } = args;
      const existing = deps.channelStore.getChannelProjection(channel.id, member.stewardId);
      if (existing?.threadId) {
        let alive = true;
        if (deps.threads.get) {
          try {
            await deps.threads.get({ threadId: existing.threadId });
          } catch {
            alive = false;
          }
        }
        if (alive) {
          suppressedIdleThreads.delete(existing.threadId);
          onThreadReady(existing.threadId);
          try {
            const mode =
              steward.followUpMode === "queue" ? "queue-if-active" : "steer-if-active";
            const sendPermissionMode = await resolvePermissionMode(
              steward.providerId,
              steward.permissionMode,
            );
            await deps.threads.send({
              threadId: existing.threadId,
              mode,
              permissionMode: sendPermissionMode,
              ...(steward.serviceTier ? { serviceTier: steward.serviceTier } : {}),
              input: [{ type: "text", text: packet, mentions: [] }],
            });
            deps.channelStore.updateChannelProjection(channel.id, member.stewardId, {
              status: "active",
              lastActivityAt: now(),
            });
            reapedProjectionThreads.delete(existing.threadId);
            return existing.threadId;
          } catch (error) {
            deps.warn?.(
              `[steward] channel projection send failed (${existing.threadId}): ${
                error instanceof Error ? error.message : String(error)
              }; respawning projection.`,
            );
            const dispatch = activeDispatches.get(existing.threadId);
            if (dispatch?.runId === runId && dispatch.stepIndex === stepIndex) {
              activeDispatches.delete(existing.threadId);
            }
            deps.channelStore.updateChannelProjection(channel.id, member.stewardId, {
              threadId: null,
              status: "idle",
            });
            reapedProjectionThreads.delete(existing.threadId);
            await stopAndArchiveThreadsBestEffort([existing.threadId], "respawn projection");
          }
        } else {
          deps.channelStore.updateChannelProjection(channel.id, member.stewardId, {
            threadId: null,
            status: "idle",
          });
          reapedProjectionThreads.delete(existing.threadId);
        }
      }

      const latestMessages = deps.channelStore.listChannelMessages(channel.id, 1);
      const latestSeq =
        latestMessages.length > 0 ? latestMessages[latestMessages.length - 1].seq : 0;
      return spawnProjectionThread({
        channel,
        member,
        steward,
        packet,
        expectedRun: { runId, stepIndex },
        onSpawned: (spawnedId) => {
          deps.channelStore.upsertChannelProjection({
            channelId: channel.id,
            stewardId: steward.id,
            threadId: spawnedId,
            status: "active",
            lastActivityAt: now(),
            lastSyncedSeq: latestSeq,
          });
          reapedProjectionThreads.delete(spawnedId);
          suppressedIdleThreads.delete(spawnedId);
          onThreadReady(spawnedId);
        },
      });
    });

  const failRunStepSync = (args: {
    readonly run: ChannelRun;
    readonly stepIndex: number;
    readonly reason: string;
  }): void => {
    const ts = now();
    const failedThreadIds = new Set<string>();
    const steps = args.run.steps.map((step, idx) => {
      if (idx === args.stepIndex) {
        if (step.threadId) failedThreadIds.add(step.threadId);
        return {
          ...step,
          status: "failed" as const,
          error: args.reason,
          finishedAt: ts,
        };
      }
      if (step.status === "pending") {
        return {
          ...step,
          status: "stopped" as const,
          finishedAt: ts,
        };
      }
      return step;
    });
    for (const threadId of failedThreadIds) {
      const projection = deps.channelStore.findChannelProjectionByThreadId(threadId);
      if (projection) {
        deps.channelStore.updateChannelProjection(projection.channelId, projection.stewardId, {
          threadId: null,
          status: "idle",
          lastActivityAt: ts,
        });
      }
    }
    deps.channelStore.updateChannelRun(args.run.id, {
      status: "failed",
      activeStewardId: null,
      steps,
      errorMessage: args.reason,
      finishedAt: ts,
      updatedAt: ts,
    });
    const controller = runControllers.get(args.run.id);
    if (controller && !controller.signal.aborted) {
      controller.abort(new Error(args.reason));
    }
    runControllers.delete(args.run.id);
    clearDispatchesForRun(args.run.id);
    deps.channelStore.appendChannelMessage({
      channelId: args.run.channelId,
      senderKind: "system",
      body: `Run failed: ${args.reason}`,
      runId: args.run.id,
    });
    notifyChannel(args.run.channelId);
  };

  const dispatchRunStep = async (runId: string, stepIndex: number): Promise<void> => {
    if (isDisposed()) return;
    const run = deps.channelStore.getChannelRun(runId);
    if (run?.status !== "running") return;
    const channel = deps.channelStore.getChannel(run.channelId);
    if (!channel) return;
    const step = run.steps[stepIndex];
    if (step?.status !== "running") return;
    const members = deps.channelStore.listChannelMembers(channel.id);
    const member = members.find((entry) => entry.stewardId === step.stewardId);
    const steward = deps.store.getSteward(step.stewardId);
    if (!member || !steward || steward.paused) {
      await withChannelLock(channel.id, () => {
        const fresh = deps.channelStore.getChannelRun(runId);
        if (fresh?.status !== "running") return;
        failRunStepSync({
          run: fresh,
          stepIndex,
          reason: `Member "${step.stewardName}" is unavailable or paused.`,
        });
      });
      return;
    }
    const messages = deps.channelStore.listChannelMessages(channel.id, 30);
    const latestUserMessage =
      [...messages].reverse().find((message) => message.senderKind === "user")?.body ?? "";
    const packet = buildChannelPacket({
      channel,
      members,
      target: member,
      messages,
      userText: latestUserMessage,
      run,
      step,
      stepIndex,
      totalSteps: run.totalSteps,
      locale: deps.store.getSettings().locale,
    });

    let boundThreadId: string | null = null;
    let boundToken: string | null = null;
    const registerDispatch = (threadId: string) => {
      dispatchCounter += 1;
      const turnToken = `${runId}:${stepIndex}:${threadId}:${dispatchCounter}`;
      activeDispatches.set(threadId, { runId, stepIndex, threadId, turnToken });
      boundThreadId = threadId;
      boundToken = turnToken;
      const fresh = deps.channelStore.getChannelRun(runId);
      if (fresh?.status === "running") {
        const idx = fresh.steps.findIndex(
          (entry, i) =>
            i === stepIndex &&
            entry.status === "running" &&
            entry.stewardId === step.stewardId,
        );
        if (idx >= 0) {
          const steps = fresh.steps.map((entry, i) =>
            i === idx ? { ...entry, threadId } : entry,
          );
          deps.channelStore.updateChannelRun(fresh.id, { steps, updatedAt: now() });
        }
      }
    };

    try {
      await dispatchToProjection({
        channel,
        member,
        steward,
        packet,
        runId,
        stepIndex,
        onThreadReady: registerDispatch,
      });
    } catch (error) {
      if (boundThreadId) {
        const dispatch = activeDispatches.get(boundThreadId);
        if (dispatch?.turnToken === boundToken) activeDispatches.delete(boundThreadId);
      }
      if (isDisposed()) return;
      const reason = error instanceof Error ? error.message : String(error);
      if (reason === "Projection spawn superseded.") {
        const fresh = deps.channelStore.getChannelRun(runId);
        if (fresh?.status !== "running") return;
      }
      deps.warn?.(`[steward] channel dispatch failed for ${channel.id}: ${reason}`);
      await withChannelLock(channel.id, () => {
        const fresh = deps.channelStore.getChannelRun(runId);
        if (fresh?.status !== "running") return;
        const idx = fresh.steps.findIndex(
          (entry, i) =>
            i === stepIndex &&
            entry.status === "running" &&
            entry.stewardId === step.stewardId,
        );
        if (idx < 0) return;
        failRunStepSync({ run: fresh, stepIndex: idx, reason });
      });
      return;
    }

    if (isDisposed()) return;
    await withChannelLock(channel.id, () => {
      const fresh = deps.channelStore.getChannelRun(runId);
      if (fresh?.status !== "running") return;
      const idx = fresh.steps.findIndex(
        (entry, i) =>
          i === stepIndex &&
          entry.status === "running" &&
          entry.stewardId === step.stewardId,
      );
      if (idx < 0) return;
      if (boundThreadId && fresh.steps[idx]?.threadId !== boundThreadId) {
        const steps = fresh.steps.map((entry, i) =>
          i === idx ? { ...entry, threadId: boundThreadId } : entry,
        );
        deps.channelStore.updateChannelRun(fresh.id, { steps, updatedAt: now() });
      }
      notifyChannel(channel.id);
    });
  };

  const createChannel = (args: {
    readonly name: string;
    readonly description?: string;
    readonly topology?: ChannelTopology;
    readonly leadStewardId?: string | null;
    readonly maxTurns?: number;
    readonly paused?: boolean;
    readonly memberStewardIds?: readonly string[];
    readonly members?: readonly ChannelMemberInput[];
  }): ChannelDetail => {
    const name = args.name.trim();
    if (!name) throw stewardInvalid("Channel name cannot be empty.");
    const topology = args.topology ?? "free";
    if (!(STEWARD_CHANNEL_TOPOLOGIES as readonly string[]).includes(topology)) {
      throw stewardInvalid(`Unsupported channel topology "${String(topology)}".`);
    }
    const rawMembers: ChannelMemberInput[] =
      args.members && args.members.length > 0
        ? [...args.members]
        : (args.memberStewardIds ?? []).map((stewardId, index) => ({
            stewardId,
            position: index,
          }));
    const uniqueMembers: ChannelMemberInput[] = [];
    const seen = new Set<string>();
    for (let i = 0; i < rawMembers.length; i += 1) {
      const entry = rawMembers[i];
      if (!entry || seen.has(entry.stewardId)) continue;
      if (!deps.store.getSteward(entry.stewardId)) {
        throw stewardNotFound(`Steward "${entry.stewardId}" not found.`);
      }
      seen.add(entry.stewardId);
      uniqueMembers.push({
        stewardId: entry.stewardId,
        roleLabel: entry.roleLabel ?? "",
        position: entry.position ?? i,
      });
    }
    if (uniqueMembers.length === 0) {
      throw stewardInvalid("A collaborative channel requires at least one steward member.");
    }
    const leadCandidate = args.leadStewardId
      ? uniqueMembers.find((member) => member.stewardId === args.leadStewardId)
      : undefined;
    if (args.leadStewardId && !leadCandidate) {
      throw stewardInvalid("Channel leadStewardId must be one of the channel members.");
    }
    const leadStewardId = leadCandidate?.stewardId ?? uniqueMembers[0].stewardId;
    const baseSlug = slugifyStewardName(name);
    const slug = deps.channelStore.createUniqueSlug(
      baseSlug === "steward" ? "channel" : baseSlug,
    );
    const channel = deps.channelStore.insertChannel({
      slug,
      name,
      description: args.description ?? "",
      topology,
      leadStewardId,
      maxTurns: clampChannelMaxTurns(args.maxTurns),
      paused: args.paused ?? false,
      members: uniqueMembers,
    });
    const memberViews = deps.channelStore.listChannelMembers(channel.id);
    deps.channelStore.appendChannelMessage({
      channelId: channel.id,
      senderKind: "system",
      body: `Created channel #${channel.name} with ${memberViews
        .map((member) => `@${member.stewardSlug}`)
        .join(", ")}.`,
    });
    notifyChannel(channel.id);
    return getChannelDetail(channel.id);
  };

  const updateChannel = async (args: {
    readonly channelId: string;
    readonly name?: string;
    readonly description?: string;
    readonly topology?: ChannelTopology;
    readonly leadStewardId?: string | null;
    readonly maxTurns?: number;
    readonly paused?: boolean;
    readonly memberStewardIds?: readonly string[];
    readonly members?: readonly ChannelMemberInput[];
  }): Promise<ChannelDetail> => {
    const current = requireChannel(args.channelId);
    if (args.name !== undefined && !args.name.trim()) {
      throw stewardInvalid("Channel name cannot be empty.");
    }
    if (
      args.topology !== undefined &&
      !(STEWARD_CHANNEL_TOPOLOGIES as readonly string[]).includes(args.topology)
    ) {
      throw stewardInvalid(`Unsupported channel topology "${String(args.topology)}".`);
    }
    let nextMembers: ChannelMemberInput[] | null = null;
    if (args.members !== undefined || args.memberStewardIds !== undefined) {
      const raw: ChannelMemberInput[] =
        args.members !== undefined
          ? [...args.members]
          : (args.memberStewardIds ?? []).map((stewardId, index) => ({
              stewardId,
              position: index,
            }));
      const seen = new Set<string>();
      nextMembers = [];
      for (let i = 0; i < raw.length; i += 1) {
        const entry = raw[i];
        if (!entry || seen.has(entry.stewardId)) continue;
        if (!deps.store.getSteward(entry.stewardId)) {
          throw stewardNotFound(`Steward "${entry.stewardId}" not found.`);
        }
        seen.add(entry.stewardId);
        nextMembers.push({
          stewardId: entry.stewardId,
          roleLabel: entry.roleLabel ?? "",
          position: entry.position ?? i,
        });
      }
      if (nextMembers.length === 0) {
        throw stewardInvalid("A collaborative channel requires at least one steward member.");
      }
    }

    const previousMembers = deps.channelStore.listChannelMembers(current.id);
    const previousIds = new Set(previousMembers.map((member) => member.stewardId));
    const nextIds = nextMembers
      ? new Set(nextMembers.map((member) => member.stewardId))
      : previousIds;
    const removedIds = [...previousIds].filter((id) => !nextIds.has(id));
    const removedSet = new Set(removedIds);

    let nextLeadId = current.leadStewardId;
    if (args.leadStewardId !== undefined) {
      if (args.leadStewardId !== null && !nextIds.has(args.leadStewardId)) {
        throw stewardInvalid("Channel leadStewardId must be one of the channel members.");
      }
      nextLeadId = args.leadStewardId;
    } else if (nextLeadId && !nextIds.has(nextLeadId)) {
      nextLeadId = nextMembers?.[0]?.stewardId ?? null;
    }

    const cleanup = await withChannelLock(current.id, () => {
      if (!deps.channelStore.getChannel(current.id)) {
        throw stewardNotFound(`Channel "${current.id}" not found.`);
      }
      const threadIds = new Set<string>();
      const activeRun = deps.channelStore.getActiveChannelRun(current.id);
      const activeRunTouchesRemoved =
        activeRun !== null &&
        activeRun.status === "running" &&
        (activeRun.activeStewardId !== null && removedSet.has(activeRun.activeStewardId)
          ? true
          : activeRun.steps.some(
              (step) =>
                (step.status === "running" || step.status === "pending") &&
                removedSet.has(step.stewardId),
            ));
      if (activeRun && activeRunTouchesRemoved) {
        const stopped = markRunStoppedSync(activeRun, "Member removed from channel");
        for (const threadId of stopped.threadIds) threadIds.add(threadId);
      }
      for (const removedId of removedIds) {
        bumpProjectionEpoch(current.id, removedId);
        const projection = deps.channelStore.getChannelProjection(current.id, removedId);
        if (projection?.threadId) threadIds.add(projection.threadId);
      }
      deps.channelStore.updateChannel(current.id, {
        ...(args.name !== undefined ? { name: args.name.trim() } : {}),
        ...(args.description !== undefined ? { description: args.description } : {}),
        ...(args.topology !== undefined ? { topology: args.topology } : {}),
        ...(args.leadStewardId !== undefined || nextLeadId !== current.leadStewardId
          ? { leadStewardId: nextLeadId }
          : {}),
        ...(args.maxTurns !== undefined ? { maxTurns: clampChannelMaxTurns(args.maxTurns) } : {}),
        ...(args.paused !== undefined ? { paused: args.paused } : {}),
      });
      if (nextMembers) {
        deps.channelStore.replaceChannelMembers(current.id, nextMembers);
      }
      return [...threadIds];
    });
    if (cleanup.length > 0) {
      await stopAndArchiveThreadsBestEffort(cleanup, "remove member");
    }
    for (const removedId of removedIds) {
      deps.channelStore.deleteChannelProjection(current.id, removedId);
    }
    notifyChannel(current.id);
    return getChannelDetail(current.id);
  };

  const deleteChannel = async (channelId: string): Promise<boolean> => {
    const cleanup = await withChannelLock(channelId, () => {
      const channel = deps.channelStore.getChannel(channelId);
      if (!channel) return null;
      bumpChannelEpoch(channelId);
      const threadIds = new Set<string>();
      const activeRun = deps.channelStore.getActiveChannelRun(channelId);
      if (activeRun) {
        const stopped = markRunStoppedSync(activeRun, "Channel deleted");
        for (const threadId of stopped.threadIds) threadIds.add(threadId);
      }
      for (const projection of deps.channelStore.listChannelProjections(channelId)) {
        if (projection.threadId) threadIds.add(projection.threadId);
      }
      const deleted = deps.channelStore.deleteChannel(channelId);
      return deleted ? [...threadIds] : null;
    });
    if (!cleanup) return false;
    await stopAndArchiveThreadsBestEffort(cleanup, "delete channel");
    notifyChannel(channelId);
    return true;
  };

  const postChannelMessage = async (args: {
    readonly channelId: string;
    readonly text: string;
    readonly askedBy?: string | null;
  }): Promise<ChannelMessageResult> => {
    if (isDisposed()) throw stewardInvalid("Steward plugin is disposing.");
    const trimmed = args.text.trim();
    if (!trimmed) throw stewardInvalid("Channel message cannot be empty.");
    const initialChannel = requireChannel(args.channelId);
    return withPostLock(initialChannel.id, async () => {
      const channel = requireChannel(initialChannel.id);
      const initialMembers = deps.channelStore.listChannelMembers(channel.id);
      const mentions = findMentionedMemberIds(initialMembers, trimmed);
      const userMessage = deps.channelStore.appendChannelMessage({
        channelId: channel.id,
        senderKind: "user",
        senderStewardId: null,
        body: trimmed,
        mentions,
      });
      if (channel.paused) {
        notifyChannel(channel.id);
        return {
          channel: getChannelDetail(channel.id),
          message: userMessage,
          run: null,
        };
      }

      // Stop any active run and await its thread cleanup BEFORE creating run2.
      const superseded = await withChannelLock(channel.id, () => {
        const existingRun = deps.channelStore.getActiveChannelRun(channel.id);
        if (!existingRun) return null;
        return markRunStoppedSync(existingRun, "Superseded by new message");
      });
      if (superseded && superseded.threadIds.length > 0) {
        await stopAndArchiveThreadsBestEffort(superseded.threadIds, "supersede run");
      }

      const created = await withChannelLock(channel.id, () => {
        const freshChannel = deps.channelStore.getChannel(channel.id);
        if (!freshChannel) {
          throw stewardNotFound(`Channel "${channel.id}" not found.`);
        }
        const members = deps.channelStore.listChannelMembers(channel.id);
        const activeMembers = members.filter((member) => {
          const steward = deps.store.getSteward(member.stewardId);
          return Boolean(steward && !steward.paused);
        });
        if (activeMembers.length === 0) {
          deps.channelStore.appendChannelMessage({
            channelId: channel.id,
            senderKind: "system",
            body: "No active steward members are available to respond.",
          });
          notifyChannel(channel.id);
          return { runId: null as string | null };
        }
        const planned = planChannelTopology({
          topology: freshChannel.topology,
          members: activeMembers.map(memberToTopologyMember),
          leadStewardId: freshChannel.leadStewardId,
          maxTurns: freshChannel.maxTurns,
          prompt: trimmed,
          mentionsText: trimmed,
          locale: deps.store.getSettings().locale,
        });
        if (planned.length === 0) {
          notifyChannel(channel.id);
          return { runId: null as string | null };
        }
        const ts = now();
        const steps: ChannelRunStep[] = planned.map((step, idx) => ({
          ...step,
          status: idx === 0 ? "running" : "pending",
          summary: null,
          threadId: null,
          startedAt: idx === 0 ? ts : null,
          finishedAt: null,
          error: null,
        }));
        const run = deps.channelStore.insertChannelRun({
          channelId: freshChannel.id,
          topology: freshChannel.topology,
          status: "running",
          currentStep: 0,
          totalSteps: steps.length,
          activeStewardId: steps[0].stewardId,
          steps,
          summary: null,
          errorMessage: null,
          startedAt: ts,
        });
        runControllers.set(run.id, new AbortController());
        deps.channelStore.appendChannelMessage({
          channelId: freshChannel.id,
          senderKind: "system",
          body: `Started ${freshChannel.topology} run (${steps.length} steps)`,
          runId: run.id,
        });
        notifyChannel(freshChannel.id);
        return { runId: run.id as string | null };
      });

      if (created.runId) {
        await dispatchRunStep(created.runId, 0);
      }
      return {
        channel: getChannelDetail(channel.id),
        message: userMessage,
        run: created.runId ? deps.channelStore.getChannelRun(created.runId) : null,
      };
    });
  };

  const stopChannelRun = async (args: {
    readonly channelId: string;
    readonly runId?: string | null;
  }): Promise<{ readonly run: ChannelRun | null; readonly stopped: boolean }> => {
    const channel = requireChannel(args.channelId);
    const stopped = await withChannelLock(channel.id, () => {
      const run = args.runId
        ? deps.channelStore.getChannelRun(args.runId)
        : deps.channelStore.getActiveChannelRun(channel.id);
      if (!run || run.channelId !== channel.id) return null;
      if (run.status !== "running") return { run, threadIds: [] as string[] };
      return markRunStoppedSync(run, "Stopped by owner");
    });
    if (!stopped) return { run: null, stopped: false };
    if (stopped.threadIds.length > 0) {
      await stopAndArchiveThreadsBestEffort(stopped.threadIds, "stop channel run");
    }
    notifyChannel(channel.id);
    return {
      run: deps.channelStore.getChannelRun(stopped.run.id) ?? stopped.run,
      stopped: stopped.run.status === "stopped",
    };
  };

  const forwardMessageToChannel = async (args: {
    readonly channelId: string;
    readonly quoteText: string;
    readonly note?: string | null;
    readonly fromStewardId?: string | null;
  }): Promise<ChannelMessageResult> => {
    let sourceSteward: StewardRecord | null = null;
    if (args.fromStewardId) {
      sourceSteward = deps.store.getSteward(args.fromStewardId);
      if (!sourceSteward) {
        throw stewardNotFound(`Steward "${args.fromStewardId}" not found.`);
      }
    }
    const quoted = args.quoteText
      .trim()
      .split(/\r?\n/)
      .slice(0, 12)
      .map((line) => `> ${line}`)
      .join("\n");
    const header = sourceSteward ? `[${sourceSteward.name}]` : "[Forwarded Message]";
    const composed = [args.note?.trim() || null, header, quoted]
      .filter((entry): entry is string => Boolean(entry))
      .join("\n\n");
    return postChannelMessage({ channelId: args.channelId, text: composed });
  };

  const createChannelHandoffItem = async (args: {
    readonly channelId: string;
    readonly stewardId?: string | null;
    readonly title: string;
    readonly description?: string;
    readonly state?: StewardItemState;
    readonly links?: readonly StewardItemLink[];
    readonly messageId?: string | null;
  }): Promise<ChannelHandoffResult> => {
    const channel = requireChannel(args.channelId);
    const members = deps.channelStore.listChannelMembers(channel.id);
    if (members.length === 0) {
      throw stewardInvalid("Channel has no steward members for handoff.");
    }
    let targetMember: ChannelMemberView | undefined;
    if (args.stewardId !== undefined && args.stewardId !== null) {
      targetMember = members.find((member) => member.stewardId === args.stewardId);
      if (!targetMember) {
        throw stewardInvalid(
          `Steward "${args.stewardId}" is not a member of channel "${channel.name}".`,
        );
      }
    } else {
      targetMember =
        members.find((member) => member.stewardId === channel.leadStewardId) ?? members[0];
    }
    if (!targetMember) throw stewardInvalid("Channel has no steward members for handoff.");
    const sourceMessage = args.messageId
      ? deps.channelStore.getChannelMessage(args.messageId)
      : null;
    if (args.messageId && (!sourceMessage || sourceMessage.channelId !== channel.id)) {
      throw stewardInvalid(
        `Message "${args.messageId}" was not found in channel "${channel.name}".`,
      );
    }
    const title = args.title.trim();
    if (!title) throw stewardInvalid("Handoff item title cannot be empty.");
    const item = await deps.itemService.createItem({
      stewardId: targetMember.stewardId,
      title,
      description: args.description?.trim() || `Handoff from channel #${channel.name}`,
      state: args.state ?? "planned",
      channelId: channel.id,
      links: args.links,
      askedBy: "channel",
      actor: "channel",
    });
    let message: ChannelMessage;
    if (sourceMessage) {
      message =
        deps.channelStore.updateChannelMessageHandoff(sourceMessage.id, item.uid) ??
        sourceMessage;
    } else {
      message = deps.channelStore.appendChannelMessage({
        channelId: channel.id,
        senderKind: "handoff",
        senderStewardId: targetMember.stewardId,
        body: `Handoff item: ${item.title}`,
        mentions: [targetMember.stewardId],
        handoffItemUid: item.uid,
      });
    }
    notifyChannel(channel.id);
    return {
      item,
      message,
      channel: getChannelDetail(channel.id),
    };
  };

  const isProjectionThread = (threadId: string): boolean =>
    deps.channelStore.findChannelProjectionByThreadId(threadId) !== null;

  const handleThreadActive = (threadId: string): void => {
    const projection = deps.channelStore.findChannelProjectionByThreadId(threadId);
    if (!projection) return;
    suppressedIdleThreads.delete(threadId);
    reapedProjectionThreads.delete(threadId);
    deps.channelStore.updateChannelProjection(projection.channelId, projection.stewardId, {
      status: "active",
      lastActivityAt: now(),
    });
  };

  const handleThreadIdle = async (
    threadId: string,
    lastAssistantText?: string | null,
  ): Promise<void> => {
    if (isDisposed()) return;
    if (suppressedIdleThreads.has(threadId)) {
      suppressedIdleThreads.delete(threadId);
      return;
    }
    const projection = deps.channelStore.findChannelProjectionByThreadId(threadId);
    if (!projection) return;
    const channel = deps.channelStore.getChannel(projection.channelId);
    if (!channel) return;
    let outputText = "";
    let outputError: string | null = null;
    if (typeof lastAssistantText === "string") {
      outputText = lastAssistantText.trim();
    } else if (lastAssistantText === null) {
      outputText = "";
    } else {
      try {
        const output = await deps.threads.output({ threadId });
        outputText = (output?.output ?? "").trim();
      } catch (error) {
        outputError = error instanceof Error ? error.message : String(error);
        deps.warn?.(
          `[steward] channel projection output read failed (${threadId}): ${outputError}`,
        );
      }
    }
    const body = outputText || "(no output)";
    const dispatchInfo = await withChannelLock(projection.channelId, () => {
      if (isDisposed()) return null;
      const currentProjection = deps.channelStore.getChannelProjection(
        projection.channelId,
        projection.stewardId,
      );
      if (!currentProjection || currentProjection.threadId !== threadId) {
        activeDispatches.delete(threadId);
        return null;
      }
      const dispatch = activeDispatches.get(threadId);
      if (!dispatch || dispatch.threadId !== threadId) {
        deps.channelStore.updateChannelProjection(projection.channelId, projection.stewardId, {
          status: "idle",
          lastActivityAt: now(),
        });
        notifyChannel(projection.channelId);
        return null;
      }
      const run = deps.channelStore.getChannelRun(dispatch.runId);
      if (run?.status !== "running") {
        activeDispatches.delete(threadId);
        return null;
      }
      const stepIndex = dispatch.stepIndex;
      const step = run.steps[stepIndex];
      if (
        step?.status !== "running" ||
        step.stewardId !== projection.stewardId ||
        (step.threadId !== null && step.threadId !== threadId)
      ) {
        activeDispatches.delete(threadId);
        return null;
      }
      if (outputError) {
        activeDispatches.delete(threadId);
        failRunStepSync({
          run,
          stepIndex,
          reason: `Failed to read channel projection output: ${outputError}`,
        });
        return null;
      }
      const ts = now();
      const latestMessages = deps.channelStore.listChannelMessages(projection.channelId, 1);
      const latestSeq =
        latestMessages.length > 0 ? latestMessages[latestMessages.length - 1].seq : 0;
      deps.channelStore.updateChannelProjection(projection.channelId, projection.stewardId, {
        status: "idle",
        lastActivityAt: ts,
        lastSyncedSeq: latestSeq,
      });
      activeDispatches.delete(threadId);
      reapedProjectionThreads.delete(threadId);
      const members = deps.channelStore.listChannelMembers(projection.channelId);
      const mentions = findMentionedMemberIds(members, body);
      deps.channelStore.appendChannelMessage({
        channelId: projection.channelId,
        senderKind: "steward",
        senderStewardId: projection.stewardId,
        body: body.slice(0, 8000),
        mentions,
        runId: run.id,
        stepIndex,
      });
      const steps: ChannelRunStep[] = run.steps.map((entry, idx) =>
        idx === stepIndex
          ? {
              ...entry,
              status: "done",
              summary: clipText(body, 1200),
              finishedAt: ts,
              error: null,
            }
          : entry,
      );
      if (
        run.topology === "review" &&
        step?.phase === "review" &&
        reviewNeedsRevision(body) &&
        steps.length < channel.maxTurns &&
        steps.length < 12
      ) {
        const draftStep = steps.find((entry) => entry.phase === "draft");
        const producerMember =
          members.find((member) => member.stewardId === draftStep?.stewardId) ??
          members.find((member) => member.stewardId === channel.leadStewardId) ??
          members[0];
        if (producerMember) {
          const recentMessages = deps.channelStore.listChannelMessages(
            projection.channelId,
            20,
          );
          const latestUserText =
            [...recentMessages]
              .reverse()
              .find((message) => message.senderKind === "user")?.body ?? "";
          const revision = createRevisionStep({
            producer: memberToTopologyMember(producerMember),
            locale: deps.store.getSettings().locale,
            textHint: latestUserText || body,
          });
          steps.push({
            ...revision,
            status: "pending",
            summary: null,
            threadId: null,
            startedAt: null,
            finishedAt: null,
            error: null,
          });
        }
      }
      const nextIndex = steps.findIndex(
        (entry, idx) => idx > stepIndex && entry.status === "pending",
      );
      if (nextIndex >= 0) {
        const nextStep = steps[nextIndex];
        steps[nextIndex] = {
          ...nextStep,
          status: "running",
          startedAt: ts,
          finishedAt: null,
          error: null,
        };
        deps.channelStore.updateChannelRun(run.id, {
          currentStep: nextIndex,
          totalSteps: steps.length,
          activeStewardId: nextStep.stewardId,
          steps,
          updatedAt: ts,
        });
        notifyChannel(projection.channelId);
        return { runId: run.id, stepIndex: nextIndex };
      }
      deps.channelStore.updateChannelRun(run.id, {
        status: "done",
        currentStep: Math.max(0, steps.length - 1),
        totalSteps: steps.length,
        activeStewardId: null,
        steps,
        summary: clipText(body, 900),
        errorMessage: null,
        finishedAt: ts,
        updatedAt: ts,
      });
      runControllers.delete(run.id);
      clearDispatchesForRun(run.id);
      deps.channelStore.appendChannelMessage({
        channelId: projection.channelId,
        senderKind: "system",
        body: `Workflow completed (${steps.length} steps)`,
        runId: run.id,
      });
      notifyChannel(projection.channelId);
      return null;
    });
    if (dispatchInfo) {
      await dispatchRunStep(dispatchInfo.runId, dispatchInfo.stepIndex);
    }
  };

  const handleThreadFailed = (threadId: string): void => {
    const projection = deps.channelStore.findChannelProjectionByThreadId(threadId);
    const dispatch = activeDispatches.get(threadId);
    const channelId =
      projection?.channelId ??
      (dispatch ? deps.channelStore.getChannelRun(dispatch.runId)?.channelId : undefined);
    if (!channelId) return;
    const channel = deps.channelStore.getChannel(channelId);
    if (!channel) return;
    const ts = now();
    activeDispatches.delete(threadId);
    if (projection) {
      deps.channelStore.updateChannelProjection(projection.channelId, projection.stewardId, {
        threadId: null,
        status: "idle",
        lastActivityAt: ts,
      });
    }
    const run = deps.channelStore.getActiveChannelRun(channel.id);
    if (!run) {
      notifyChannel(channel.id);
      return;
    }
    const stepIndex = run.steps.findIndex(
      (step) =>
        step.status === "running" &&
        (step.threadId === threadId ||
          (projection !== null &&
            step.threadId === null &&
            step.stewardId === projection.stewardId)),
    );
    if (stepIndex < 0) {
      notifyChannel(channel.id);
      return;
    }
    const reason = "Channel projection thread failed.";
    const steps: ChannelRunStep[] = run.steps.map((step, idx) => {
      if (idx === stepIndex) {
        return {
          ...step,
          status: "failed",
          error: reason,
          finishedAt: ts,
        };
      }
      if (step.status === "pending") {
        return { ...step, status: "stopped", finishedAt: ts };
      }
      return step;
    });
    deps.channelStore.updateChannelRun(run.id, {
      status: "failed",
      activeStewardId: null,
      steps,
      errorMessage: reason,
      finishedAt: ts,
      updatedAt: ts,
    });
    runControllers.delete(run.id);
    clearDispatchesForRun(run.id);
    deps.channelStore.appendChannelMessage({
      channelId: channel.id,
      senderKind: "system",
      senderStewardId: projection?.stewardId ?? null,
      body: reason,
      runId: run.id,
    });
    notifyChannel(channel.id);
  };

  const handleProjectionGone = (threadId: string, reason: string): void => {
    const projection = deps.channelStore.findChannelProjectionByThreadId(threadId);
    const dispatch = activeDispatches.get(threadId);
    const ts = now();
    if (projection) {
      deps.channelStore.updateChannelProjection(projection.channelId, projection.stewardId, {
        threadId: null,
        status: "idle",
        lastActivityAt: ts,
      });
    }
    reapedProjectionThreads.delete(threadId);
    activeDispatches.delete(threadId);
    const dispatchRun = dispatch ? deps.channelStore.getChannelRun(dispatch.runId) : null;
    const channelId = projection?.channelId ?? dispatchRun?.channelId;
    if (!channelId) return;
    const channel = deps.channelStore.getChannel(channelId);
    if (!channel) return;
    const activeRun = deps.channelStore.getActiveChannelRun(channelId);
    const run =
      activeRun ??
      (dispatchRun?.status === "running" ? dispatchRun : null);
    if (run) {
      const stepIndex = run.steps.findIndex(
        (step) =>
          step.status === "running" &&
          (step.threadId === threadId ||
            (projection !== null &&
              step.threadId === null &&
              step.stewardId === projection.stewardId)),
      );
      if (stepIndex >= 0) {
        const steps: ChannelRunStep[] = run.steps.map((step, idx) => {
          if (idx === stepIndex) {
            return { ...step, status: "failed", error: reason, finishedAt: ts };
          }
          if (step.status === "pending") {
            return { ...step, status: "stopped", finishedAt: ts };
          }
          return step;
        });
        deps.channelStore.updateChannelRun(run.id, {
          status: "failed",
          activeStewardId: null,
          steps,
          errorMessage: reason,
          finishedAt: ts,
          updatedAt: ts,
        });
        runControllers.delete(run.id);
        clearDispatchesForRun(run.id);
        deps.channelStore.appendChannelMessage({
          channelId,
          senderKind: "system",
          body: reason,
          runId: run.id,
        });
      }
    }
    notifyChannel(channelId);
  };

  const handleThreadArchived = (threadId: string): void => {
    handleProjectionGone(threadId, "Channel projection thread archived.");
  };

  const handleThreadDeleted = (threadId: string): void => {
    handleProjectionGone(threadId, "Channel projection thread deleted.");
  };

  const runInvolvesSteward = (run: ChannelRun, stewardId: string): boolean =>
    run.activeStewardId === stewardId ||
    run.steps.some((step) => step.stewardId === stewardId);

  const stopRunsInvolvingSteward = async (
    stewardId: string,
    reason: string,
  ): Promise<void> => {
    for (const run of deps.channelStore.listActiveChannelRuns()) {
      if (runInvolvesSteward(run, stewardId)) {
        await stopRunById(run.id, reason);
      }
    }
  };

  const detachStewardProjections = async (
    stewardId: string,
    reason = "Runtime switched",
  ): Promise<void> => {
    bumpStewardEpoch(stewardId);
    await stopRunsInvolvingSteward(stewardId, reason);
    const projections = deps.channelStore.listProjectionsForSteward(stewardId);
    const threadIds: string[] = [];
    for (const projection of projections) {
      if (projection.threadId) threadIds.push(projection.threadId);
    }
    if (threadIds.length > 0) {
      await stopAndArchiveThreadsBestEffort(threadIds, "runtime switch");
    }
    const affectedChannels = new Set<string>();
    for (const projection of projections) {
      deps.channelStore.updateChannelProjection(projection.channelId, projection.stewardId, {
        threadId: null,
        status: "idle",
        lastActivityAt: now(),
      });
      affectedChannels.add(projection.channelId);
    }
    for (const channelId of deps.channelStore.listChannelIdsForSteward(stewardId)) {
      affectedChannels.add(channelId);
    }
    for (const channelId of affectedChannels) {
      notifyChannel(channelId);
    }
  };

  const stopStewardProjectionsForMove = async (stewardId: string): Promise<void> => {
    bumpStewardEpoch(stewardId);
    await stopRunsInvolvingSteward(stewardId, "Runtime switch");
    const threadIds: string[] = [];
    for (const projection of deps.channelStore.listProjectionsForSteward(stewardId)) {
      if (projection.threadId) threadIds.push(projection.threadId);
    }
    if (threadIds.length > 0) {
      await stopThreadsBestEffort(threadIds, "runtime move");
    }
  };

  const stopForStewardDeletion = async (stewardId: string): Promise<void> => {
    await detachStewardProjections(stewardId, "Steward removed");
  };

  const updateStewardRuntimeInPlace = async (
    stewardId: string,
    patch: { readonly model?: string; readonly reasoningLevel?: string },
  ): Promise<void> => {
    bumpStewardEpoch(stewardId);
    if (!deps.threads.update) return;
    for (const projection of deps.channelStore.listProjectionsForSteward(stewardId)) {
      if (!projection.threadId) continue;
      try {
        await deps.threads.update({
          threadId: projection.threadId,
          ...(patch.model ? { model: patch.model } : {}),
          ...(patch.reasoningLevel ? { reasoningLevel: patch.reasoningLevel } : {}),
        });
      } catch (error) {
        deps.warn?.(
          `[steward] channel projection update failed (${projection.threadId}): ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
  };

  const reapIdleProjections = async (args: {
    readonly cutoffMs: number;
    readonly isStewardBusy: (stewardId: string) => boolean;
    readonly hasPendingAskForThread: (threadId: string) => boolean;
  }): Promise<string[]> => {
    if (isDisposed()) return [];
    const candidates = deps.channelStore.listIdleChannelProjections(args.cutoffMs);
    if (candidates.length === 0) return [];
    const stopped: string[] = [];
    for (const candidate of candidates) {
      if (isDisposed()) break;
      const threadId = candidate.threadId;
      if (!threadId) continue;
      if (reapedProjectionThreads.has(threadId)) continue;
      const current = deps.channelStore.getChannelProjection(
        candidate.channelId,
        candidate.stewardId,
      );
      if (
        !current ||
        current.threadId !== threadId ||
        current.status !== "idle" ||
        current.lastActivityAt === null ||
        current.lastActivityAt > args.cutoffMs
      ) {
        continue;
      }
      if (args.isStewardBusy(candidate.stewardId)) continue;
      if (args.hasPendingAskForThread(threadId)) continue;
      const activeRun = deps.channelStore.getActiveChannelRun(candidate.channelId);
      if (activeRun && runOwnsProjection(activeRun, current)) continue;
      try {
        await stopThreadBestEffort(threadId, "idle reap");
        const afterStop = deps.channelStore.getChannelProjection(
          candidate.channelId,
          candidate.stewardId,
        );
        if (
          !afterStop ||
          afterStop.threadId !== threadId ||
          afterStop.status !== "idle" ||
          afterStop.lastActivityAt === null ||
          afterStop.lastActivityAt > args.cutoffMs
        ) {
          continue;
        }
        const activeRunAfter = deps.channelStore.getActiveChannelRun(candidate.channelId);
        if (activeRunAfter && runOwnsProjection(activeRunAfter, afterStop)) continue;
        reapedProjectionThreads.add(threadId);
        deps.channelStore.updateChannelProjection(candidate.channelId, candidate.stewardId, {
          status: "idle",
        });
        stopped.push(threadId);
      } catch (error) {
        deps.warn?.(
          `[steward] channel idle reaper failed to stop ${threadId}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    return stopped;
  };

  const onDispose = () => {
    if (disposed) return;
    disposed = true;
    for (const controller of runControllers.values()) {
      if (!controller.signal.aborted) {
        controller.abort(new Error("plugin-disposed"));
      }
    }
    runControllers.clear();
    activeDispatches.clear();
    const threadIds = new Set<string>();
    for (const run of deps.channelStore.listActiveChannelRuns()) {
      const stopped = markRunStoppedSync(run, "plugin-disposed", { silent: true });
      for (const threadId of stopped.threadIds) threadIds.add(threadId);
    }
    for (const projection of deps.channelStore.listChannelProjections()) {
      if (projection.threadId) threadIds.add(projection.threadId);
    }
    if (threadIds.size > 0) {
      void stopThreadsBestEffort([...threadIds], "plugin dispose");
    }
  };
  deps.disposeSignal?.addEventListener("abort", onDispose, { once: true });

  return {
    listChannels: (): ChannelDetail[] =>
      deps.channelStore
        .listChannels()
        .map((channel) => deps.channelStore.buildChannelDetail(channel, 40)),
    getChannel: getChannelDetail,
    createChannel,
    updateChannel,
    deleteChannel,
    postChannelMessage,
    stopChannelRun,
    forwardMessageToChannel,
    createChannelHandoffItem,
    isProjectionThread,
    handleThreadActive,
    handleThreadIdle,
    handleThreadFailed,
    handleThreadArchived,
    handleThreadDeleted,
    stopForStewardDeletion,
    stopStewardProjectionsForMove,
    detachStewardProjections,
    updateStewardRuntimeInPlace,
    reapIdleProjections,
  };
}

export type StewardChannelService = ReturnType<typeof createStewardChannelService>;
