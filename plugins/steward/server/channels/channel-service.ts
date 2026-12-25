import { randomBytes } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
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
import { stewardInvalid, stewardNotFound } from "../rpc-errors.ts";
import type {
  ChannelMemberInput,
  StewardChannelStore,
} from "./channel-store.ts";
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

function waitLockable(previous: Promise<void>): Promise<void> {
  return previous.catch(() => {});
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

function parseMentionedStewardIds(
  members: readonly ChannelMemberView[],
  text: string,
): string[] {
  const lower = text.toLowerCase();
  const mentioned: string[] = [];
  for (const member of members) {
    const slug = member.stewardSlug.toLowerCase();
    const name = member.stewardName.toLowerCase();
    if (lower.includes(`@${slug}`) || lower.includes(`@${name}`)) {
      mentioned.push(member.stewardId);
    }
  }
  return mentioned;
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
    args.run && args.step ? (isZh ? `\n最新请求:\n${args.userText}` : `\nLatest request:\n${args.userText}`) : "",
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

export function createStewardChannelService(deps: StewardChannelServiceDeps) {
  const now = deps.now ?? (() => Date.now());
  const channelLocks = new Map<string, Promise<void>>();
  const runControllers = new Map<string, AbortController>();
  const reapedProjectionThreads = new Set<string>();

  const onDispose = () => {
    for (const controller of runControllers.values()) {
      if (!controller.signal.aborted) {
        controller.abort(new Error("plugin-disposed"));
      }
    }
    runControllers.clear();
  };
  deps.disposeSignal?.addEventListener("abort", onDispose, { once: true });

  const withChannelLock = async <T>(
    channelId: string,
    fn: () => T | Promise<T>,
  ): Promise<T> => {
    const previous = channelLocks.get(channelId) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = previous.then(() => current, () => current);
    channelLocks.set(channelId, chained);
    await waitLockable(previous);
    try {
      return await fn();
    } finally {
      release();
      if (channelLocks.get(channelId) === chained) {
        channelLocks.delete(channelId);
      }
    }
  };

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
  ): { readonly run: ChannelRun; readonly threadIds: string[] } => {
    const ts = now();
    const threadIds = new Set<string>();
    const steps = run.steps.map((step) => {
      if (step.status === "running") {
        if (step.threadId) threadIds.add(step.threadId);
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
    if (run.activeStewardId) {
      const projection = deps.channelStore.getChannelProjection(
        run.channelId,
        run.activeStewardId,
      );
      if (projection?.threadId) threadIds.add(projection.threadId);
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
    deps.channelStore.appendChannelMessage({
      channelId: run.channelId,
      senderKind: "system",
      body: `Run stopped: ${reason}`,
      runId: run.id,
    });
    return { run: updated, threadIds: [...threadIds] };
  };

  const stopRunById = async (
    runId: string,
    reason: string,
  ): Promise<ChannelRun | null> => {
    const initial = deps.channelStore.getChannelRun(runId);
    if (!initial) return null;
    const stopped = await withChannelLock(initial.channelId, () => {
      const run = deps.channelStore.getChannelRun(runId);
      if (run?.status !== "running") return null;
      return markRunStoppedSync(run, reason);
    });
    if (!stopped) return null;
    if (stopped.threadIds.length > 0) {
      await stopThreadsBestEffort(stopped.threadIds, "stop run");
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
  }): Promise<string> => {
    const { channel, member, steward, packet, onSpawned } = args;
    if (!steward.homeEnvironmentId || !steward.projectId) {
      throw stewardInvalid(
        `Steward "${steward.name}" does not have a persistent Home environment for channel projections.`,
      );
    }
    const spawnNonce = randomBytes(16).toString("hex");
    deps.projectionGate.register(channel.id, steward.id, spawnNonce);
    try {
      const created = await deps.threads.spawn({
        projectId: steward.projectId,
        environment: { type: "reuse", environmentId: steward.homeEnvironmentId },
        visibility: "hidden",
        originPluginId: deps.pluginId,
        providerId: steward.providerId,
        model: steward.model,
        reasoningLevel: steward.reasoningLevel,
        permissionMode: steward.permissionMode,
        ...(steward.serviceTier ? { serviceTier: steward.serviceTier } : {}),
        title: `Channel #${channel.name} · ${member.stewardName}`,
        pluginMetadata: {
          stewardId: steward.id,
          channelId: channel.id,
          chatKind: "channel_projection",
          stewardSlug: steward.slug,
          spawnNonce,
        },
        input: [{ type: "text", text: packet, mentions: [] }],
      });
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
      deps.projectionGate.clear(channel.id, steward.id);
    }
  };

  const dispatchToProjection = async (
    channel: ChannelRecord,
    member: ChannelMemberView,
    steward: StewardRecord,
    packet: string,
  ): Promise<string> => {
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
        try {
          const mode =
            steward.followUpMode === "queue" ? "queue-if-active" : "steer-if-active";
          await deps.threads.send({
            threadId: existing.threadId,
            mode,
            permissionMode: steward.permissionMode,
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
          deps.channelStore.updateChannelProjection(channel.id, member.stewardId, {
            threadId: null,
            status: "idle",
          });
          reapedProjectionThreads.delete(existing.threadId);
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
    const threadId = await spawnProjectionThread({
      channel,
      member,
      steward,
      packet,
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
      },
    });
    return threadId;
  };

  const failRunStepSync = (args: {
    readonly run: ChannelRun;
    readonly stepIndex: number;
    readonly reason: string;
  }): void => {
    const ts = now();
    const steps = args.run.steps.map((step, idx) => {
      if (idx === args.stepIndex) {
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
    deps.channelStore.appendChannelMessage({
      channelId: args.run.channelId,
      senderKind: "system",
      body: `Run failed: ${args.reason}`,
      runId: args.run.id,
    });
    notifyChannel(args.run.channelId);
  };

  const dispatchRunStep = async (runId: string, stepIndex: number): Promise<void> => {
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

    let threadId: string;
    try {
      threadId = await dispatchToProjection(channel, member, steward, packet);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      deps.warn?.(`[steward] channel dispatch failed for ${channel.id}: ${reason}`);
      await withChannelLock(channel.id, () => {
        const fresh = deps.channelStore.getChannelRun(runId);
        if (fresh?.status !== "running") return;
        const idx = fresh.steps.findIndex(
          (entry, i) =>
            i === stepIndex && entry.status === "running" && entry.stewardId === step.stewardId,
        );
        if (idx < 0) return;
        failRunStepSync({ run: fresh, stepIndex: idx, reason });
      });
      return;
    }

    await withChannelLock(channel.id, () => {
      const fresh = deps.channelStore.getChannelRun(runId);
      if (fresh?.status !== "running") return;
      const idx = fresh.steps.findIndex(
        (entry, i) =>
          i === stepIndex && entry.status === "running" && entry.stewardId === step.stewardId,
      );
      if (idx < 0) return;
      const steps = fresh.steps.map((entry, i) =>
        i === idx ? { ...entry, threadId } : entry,
      );
      deps.channelStore.updateChannelRun(fresh.id, { steps, updatedAt: now() });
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
    const removedThreads: string[] = [];
    for (const removedId of removedIds) {
      const projection = deps.channelStore.getChannelProjection(current.id, removedId);
      if (projection?.threadId) removedThreads.push(projection.threadId);
    }

    let nextLeadId = current.leadStewardId;
    if (args.leadStewardId !== undefined) {
      if (args.leadStewardId !== null && !nextIds.has(args.leadStewardId)) {
        throw stewardInvalid("Channel leadStewardId must be one of the channel members.");
      }
      nextLeadId = args.leadStewardId;
    } else if (nextLeadId && !nextIds.has(nextLeadId)) {
      nextLeadId = nextMembers?.[0]?.stewardId ?? null;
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
      for (const removedId of removedIds) {
        deps.channelStore.deleteChannelProjection(current.id, removedId);
      }
    }
    if (removedThreads.length > 0) {
      await stopAndArchiveThreadsBestEffort(removedThreads, "remove member");
    }
    notifyChannel(current.id);
    return getChannelDetail(current.id);
  };

  const deleteChannel = async (channelId: string): Promise<boolean> => {
    const channel = requireChannel(channelId);
    const cleanup = await withChannelLock(channel.id, () => {
      const threadIds = new Set<string>();
      const activeRun = deps.channelStore.getActiveChannelRun(channel.id);
      if (activeRun) {
        const stopped = markRunStoppedSync(activeRun, "Channel deleted");
        for (const threadId of stopped.threadIds) threadIds.add(threadId);
      }
      for (const projection of deps.channelStore.listChannelProjections(channel.id)) {
        if (projection.threadId) threadIds.add(projection.threadId);
      }
      return [...threadIds];
    });
    await stopAndArchiveThreadsBestEffort(cleanup, "delete channel");
    const deleted = deps.channelStore.deleteChannel(channel.id);
    if (deleted) notifyChannel(channel.id);
    return deleted;
  };

  const postChannelMessage = async (args: {
    readonly channelId: string;
    readonly text: string;
    readonly askedBy?: string | null;
  }): Promise<ChannelMessageResult> => {
    const trimmed = args.text.trim();
    if (!trimmed) throw stewardInvalid("Channel message cannot be empty.");
    const channel = requireChannel(args.channelId);
    const initialMembers = deps.channelStore.listChannelMembers(channel.id);
    const mentions = parseMentionedStewardIds(initialMembers, trimmed);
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

    const created = await withChannelLock(channel.id, () => {
      const oldThreadIds: string[] = [];
      const existingRun = deps.channelStore.getActiveChannelRun(channel.id);
      if (existingRun) {
        const stopped = markRunStoppedSync(existingRun, "Superseded by new message");
        oldThreadIds.push(...stopped.threadIds);
      }
      const freshChannel = deps.channelStore.getChannel(channel.id) ?? channel;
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
        return { runId: null as string | null, oldThreadIds };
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
        return { runId: null as string | null, oldThreadIds };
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
      return { runId: run.id as string | null, oldThreadIds };
    });

    if (created.oldThreadIds.length > 0) {
      await stopThreadsBestEffort(created.oldThreadIds, "supersede run");
    }
    if (created.runId) {
      await dispatchRunStep(created.runId, 0);
    }
    return {
      channel: getChannelDetail(channel.id),
      message: userMessage,
      run: created.runId ? deps.channelStore.getChannelRun(created.runId) : null,
    };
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
      await stopThreadsBestEffort(stopped.threadIds, "stop channel run");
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
    const sourceSteward = args.fromStewardId
      ? deps.store.getSteward(args.fromStewardId)
      : null;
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
    const targetMember =
      (args.stewardId
        ? members.find((member) => member.stewardId === args.stewardId)
        : undefined) ??
      members.find((member) => member.stewardId === channel.leadStewardId) ??
      members[0];
    if (!targetMember) throw stewardInvalid("Channel has no steward members for handoff.");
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
    const message = deps.channelStore.appendChannelMessage({
      channelId: channel.id,
      senderKind: "handoff",
      senderStewardId: targetMember.stewardId,
      body: `Handoff item: ${item.title}`,
      mentions: [targetMember.stewardId],
      handoffItemUid: item.uid,
    });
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
    reapedProjectionThreads.delete(threadId);
    deps.channelStore.updateChannelProjection(projection.channelId, projection.stewardId, {
      status: "active",
      lastActivityAt: now(),
    });
  };

  const handleThreadIdle = async (threadId: string): Promise<void> => {
    const projection = deps.channelStore.findChannelProjectionByThreadId(threadId);
    if (!projection) return;
    const channel = deps.channelStore.getChannel(projection.channelId);
    if (!channel) return;
    let outputText = "";
    try {
      const output = await deps.threads.output({ threadId });
      outputText = (output?.output ?? "").trim();
    } catch (error) {
      deps.warn?.(
        `[steward] channel projection output read failed (${threadId}): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    const body = outputText || "(no output)";
    const dispatchInfo = await withChannelLock(projection.channelId, () => {
      const currentProjection = deps.channelStore.getChannelProjection(
        projection.channelId,
        projection.stewardId,
      );
      if (!currentProjection || currentProjection.threadId !== threadId) {
        return null;
      }
      const latestMessages = deps.channelStore.listChannelMessages(projection.channelId, 1);
      const latestSeq =
        latestMessages.length > 0 ? latestMessages[latestMessages.length - 1].seq : 0;
      const ts = now();
      deps.channelStore.updateChannelProjection(projection.channelId, projection.stewardId, {
        status: "idle",
        lastActivityAt: ts,
        lastSyncedSeq: latestSeq,
      });
      reapedProjectionThreads.delete(threadId);
      const run = deps.channelStore.getActiveChannelRun(projection.channelId);
      if (!run) {
        notifyChannel(projection.channelId);
        return null;
      }
      let stepIndex = run.steps.findIndex(
        (step, idx) =>
          idx === run.currentStep &&
          step.status === "running" &&
          (step.threadId === threadId || step.stewardId === projection.stewardId),
      );
      if (stepIndex < 0) {
        stepIndex = run.steps.findIndex(
          (step) =>
            step.status === "running" &&
            (step.threadId === threadId || step.stewardId === projection.stewardId),
        );
      }
      if (stepIndex < 0) {
        notifyChannel(projection.channelId);
        return null;
      }
      const step = run.steps[stepIndex];
      const members = deps.channelStore.listChannelMembers(projection.channelId);
      const mentions = parseMentionedStewardIds(members, body);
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
          const revision = createRevisionStep({
            producer: memberToTopologyMember(producerMember),
            locale: deps.store.getSettings().locale,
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
    if (!projection) return;
    const channel = deps.channelStore.getChannel(projection.channelId);
    if (!channel) return;
    const ts = now();
    deps.channelStore.updateChannelProjection(projection.channelId, projection.stewardId, {
      status: "idle",
      lastActivityAt: ts,
    });
    const run = deps.channelStore.getActiveChannelRun(projection.channelId);
    if (!run) {
      notifyChannel(projection.channelId);
      return;
    }
    const stepIndex = run.steps.findIndex(
      (step) =>
        step.status === "running" &&
        (step.threadId === threadId || step.stewardId === projection.stewardId),
    );
    if (stepIndex < 0) {
      notifyChannel(projection.channelId);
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
    deps.channelStore.appendChannelMessage({
      channelId: projection.channelId,
      senderKind: "system",
      senderStewardId: projection.stewardId,
      body: reason,
      runId: run.id,
    });
    notifyChannel(projection.channelId);
  };

  const handleProjectionGone = (threadId: string, reason: string): void => {
    const projection = deps.channelStore.findChannelProjectionByThreadId(threadId);
    if (!projection) return;
    const channel = deps.channelStore.getChannel(projection.channelId);
    const ts = now();
    deps.channelStore.updateChannelProjection(projection.channelId, projection.stewardId, {
      threadId: null,
      status: "idle",
      lastActivityAt: ts,
    });
    reapedProjectionThreads.delete(threadId);
    if (!channel) return;
    const run = deps.channelStore.getActiveChannelRun(projection.channelId);
    if (run) {
      const stepIndex = run.steps.findIndex(
        (step) =>
          step.status === "running" &&
          (step.threadId === threadId || step.stewardId === projection.stewardId),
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
        deps.channelStore.appendChannelMessage({
          channelId: projection.channelId,
          senderKind: "system",
          body: reason,
          runId: run.id,
        });
      }
    }
    notifyChannel(projection.channelId);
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
    await stopRunsInvolvingSteward(stewardId, reason);
    const projections = deps.channelStore.listProjectionsForSteward(stewardId);
    const threadIds: string[] = [];
    for (const projection of projections) {
      if (projection.threadId) threadIds.push(projection.threadId);
    }
    if (threadIds.length > 0) {
      await stopAndArchiveThreadsBestEffort(threadIds, "runtime switch");
    }
    for (const projection of projections) {
      deps.channelStore.updateChannelProjection(projection.channelId, projection.stewardId, {
        threadId: null,
        status: "idle",
        lastActivityAt: now(),
      });
      notifyChannel(projection.channelId);
    }
  };

  const stopForStewardDeletion = async (stewardId: string): Promise<void> => {
    await detachStewardProjections(stewardId, "Steward removed");
  };

  const updateStewardRuntimeInPlace = async (
    stewardId: string,
    patch: { readonly model?: string; readonly reasoningLevel?: string },
  ): Promise<void> => {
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
    const candidates = deps.channelStore.listIdleChannelProjections(args.cutoffMs);
    if (candidates.length === 0) return [];
    const activeRuns = deps.channelStore.listActiveChannelRuns();
    const stopped: string[] = [];
    for (const projection of candidates) {
      const threadId = projection.threadId;
      if (!threadId) continue;
      if (reapedProjectionThreads.has(threadId)) continue;
      if (args.isStewardBusy(projection.stewardId)) continue;
      if (args.hasPendingAskForThread(threadId)) continue;
      const ownedByActiveRun = activeRuns.some(
        (run) =>
          run.channelId === projection.channelId &&
          (run.activeStewardId === projection.stewardId ||
            run.steps.some(
              (step) =>
                (step.status === "running" || step.status === "pending") &&
                (step.stewardId === projection.stewardId || step.threadId === threadId),
            )),
      );
      if (ownedByActiveRun) continue;
      try {
        await deps.threads.stop({ threadId });
        reapedProjectionThreads.add(threadId);
        deps.channelStore.updateChannelProjection(projection.channelId, projection.stewardId, {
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
    detachStewardProjections,
    updateStewardRuntimeInPlace,
    reapIdleProjections,
  };
}

export type StewardChannelService = ReturnType<typeof createStewardChannelService>;
