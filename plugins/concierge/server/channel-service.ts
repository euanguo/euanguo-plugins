import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  buildTopologyStepPrompt,
  buildTopologySteps,
} from "../lib/domain/channel-topology.ts";
import { resolveLocale } from "../lib/domain/i18n.ts";
import type {
  AgentSummaryDto,
  ChannelDetailDto,
  ChannelMessageDto,
  ChannelSummaryDto,
  ChannelTaskDto,
  ChannelTopologyRunDto,
} from "../lib/schemas/concierge.ts";
import type { ConciergeService } from "./service.ts";
import type { ConciergeStore } from "./store.ts";
import type { ConciergeUsageTracker } from "./usage.ts";

function buildChannelPacket(args: {
  channel: ChannelSummaryDto;
  targetAgent: AgentSummaryDto;
  messages: readonly ChannelMessageDto[];
  tasks: readonly ChannelTaskDto[];
  userText: string;
  taskTitle?: string;
}): string {
  const roster = args.channel.members
    .map(
      (m) =>
        `- @${m.name} (${m.role === "lead" ? "Lead" : "Member"} · ${m.roleTitle})`,
    )
    .join("\n");
  const recentTranscript = args.messages
    .slice(-10)
    .map((m) => `[${m.senderLabel}]: ${m.body.slice(0, 400)}`)
    .join("\n");
  const activeTasks = args.tasks
    .filter(
      (t) =>
        t.status === "todo" || t.status === "running" || t.status === "needs_you",
    )
    .slice(0, 6)
    .map(
      (t) =>
        `- [${t.status}] ${t.title} → ${t.assigneeAgentName ?? "Unassigned"}`,
    )
    .join("\n");

  const lines = [
    `[Concierge Channel #${args.channel.name}]`,
    args.channel.topic ? `Topic: ${args.channel.topic}` : null,
    `You are participating as ${args.targetAgent.name} (${args.targetAgent.roleTitle}).`,
    `Reply cleanly as your channel voice (2-5 concise sentences; if you need human sign-off or clarification, end with "Needs you: ...").`,
    "",
    "Channel members:",
    roster || "- (you)",
    activeTasks ? `\nOpen channel tasks:\n${activeTasks}` : null,
    recentTranscript ? `\nRecent channel messages:\n${recentTranscript}` : null,
    args.taskTitle ? `\nAssigned Channel Task: ${args.taskTitle}` : null,
    `\nLatest request:\n${args.userText}`,
  ];
  return lines.filter((line): line is string => line !== null).join("\n");
}

function summarizeReply(text: string | null | undefined, max = 900): string {
  const cleaned = (text ?? "").trim();
  if (!cleaned) return "Completed channel update with no text output.";
  return cleaned.length > max ? `${cleaned.slice(0, max)}…` : cleaned;
}

export function createChannelService(args: {
  readonly bb: BbPluginApi;
  readonly store: ConciergeStore;
  readonly service: ConciergeService;
  readonly usageTracker: ConciergeUsageTracker;
}) {
  const { bb, store, service, usageTracker } = args;

  function resolveChannelTargets(
    channel: ChannelSummaryDto,
    text: string,
  ): AgentSummaryDto[] {
    const memberAgents = channel.members
      .map((m) => store.getAgentSummary(m.id))
      .filter((a): a is AgentSummaryDto => Boolean(a && !a.paused && !a.archived));

    if (memberAgents.length === 0) return [];

    const mentioned: AgentSummaryDto[] = [];
    const lower = text.toLowerCase();
    for (const ag of memberAgents) {
      if (
        lower.includes(`@${ag.name.toLowerCase()}`) ||
        lower.includes(`@${ag.slug.toLowerCase()}`)
      ) {
        mentioned.push(ag);
      }
    }
    if (mentioned.length > 0) {
      return mentioned.slice(0, 3);
    }

    const lead =
      (channel.leadAgentId
        ? memberAgents.find((a) => a.id === channel.leadAgentId)
        : null) ?? memberAgents[0];
    return lead ? [lead] : [];
  }

  async function ensureProjectionThread(input: {
    channel: ChannelSummaryDto;
    agent: AgentSummaryDto;
    initialPrompt: string;
  }): Promise<{
    threadId: string;
    spawnedNow: boolean;
    providerId: string;
    model: string | null;
    reasoning: string | null;
    permissionMode: "accept-edits" | "auto" | "full";
  }> {
    const settings = store.getGlobalSettings();
    const target = await service.resolveDispatchTarget({
      taskKind: "general",
      agentDefault: input.agent.frontDeskProvider
        ? {
            providerId: input.agent.frontDeskProvider,
            model: input.agent.frontDeskModel,
            reasoning: input.agent.frontDeskReasoning,
          }
        : null,
      globalDefault: settings.defaultFrontDeskProvider
        ? {
            providerId: settings.defaultFrontDeskProvider,
            model: settings.defaultFrontDeskModel,
            reasoning: settings.defaultFrontDeskReasoning,
          }
        : null,
      agentHostId: input.agent.hostId,
      wantedPermission: "auto",
    });

    if (!target.ok) {
      throw new Error(target.reason);
    }

    const existing = store.getChannelProjection(input.channel.id, input.agent.id);
    if (existing?.threadId) {
      try {
        await bb.sdk.threads.get({ threadId: existing.threadId });
        return {
          threadId: existing.threadId,
          spawnedNow: false,
          providerId: target.selection.providerId,
          model: target.selection.model,
          reasoning: target.selection.reasoning ?? null,
          permissionMode: target.permissionMode,
        };
      } catch {
        // Respawn missing projection thread
      }
    }

    const spawned = await service.spawnHiddenThread({
      projectId: target.projectId,
      projectKind: target.projectKind,
      hostId: target.hostId,
      providerId: target.selection.providerId,
      model: target.selection.model,
      reasoning: target.selection.reasoning ?? null,
      permissionMode: target.permissionMode,
      sessionOptions: target.sessionOptions,
      title: `Channel #${input.channel.name} · ${input.agent.name}`,
      prompt: input.initialPrompt,
      pluginMetadata: {
        conciergeAgentId: input.agent.id,
        conciergeRole: "channel_member",
        conciergeChannelId: input.channel.id,
      },
    });
    store.saveChannelProjection(input.channel.id, input.agent.id, spawned.id);
    return {
      threadId: spawned.id,
      spawnedNow: true,
      providerId: target.selection.providerId,
      model: target.selection.model,
      reasoning: target.selection.reasoning ?? null,
      permissionMode: target.permissionMode,
    };
  }

  async function dispatchToMember(input: {
    channel: ChannelSummaryDto;
    agent: AgentSummaryDto;
    packet: string;
  }): Promise<string> {
    const proj = await ensureProjectionThread({
      channel: input.channel,
      agent: input.agent,
      initialPrompt: input.packet,
    });
    if (!proj.spawnedNow) {
      await bb.sdk.threads.send({
        threadId: proj.threadId,
        mode: "queue-if-active",
        permissionMode: proj.permissionMode,
        input: [{ type: "text", text: input.packet, mentions: [] }],
      });
    }
    return proj.threadId;
  }

  function createChannel(input: {
    name: string;
    topic?: string;
    leadAgentId?: string | null;
    memberAgentIds: readonly string[];
  }): ChannelSummaryDto {
    const channel = store.createChannel(input);
    const locale = resolveLocale(store.getGlobalSettings().locale);
    store.appendChannelMessage({
      channelId: channel.id,
      senderKind: "system",
      senderLabel: "Concierge",
      body:
        locale === "zh"
          ? `已创建协同频道 #${channel.name}（${channel.members.map((m) => `@${m.name}`).join("、")}）。可用 @助理名 指派对话，或在协同任务面板派发结构化协作任务。`
          : `Created collaborative channel #${channel.name} with ${channel.members.map((m) => `@${m.name}`).join(", ")}. Mention @agent or assign a structured task.`,
    });
    service.publishChannel();
    return store.getChannelSummary(channel.id) ?? channel;
  }

  async function sendChannelMessage(input: {
    channelId: string;
    text: string;
  }): Promise<ChannelDetailDto> {
    const channel = store.getChannelSummary(input.channelId);
    if (!channel) {
      throw new Error(`Channel not found: ${input.channelId}`);
    }
    const settings = store.getGlobalSettings();
    const userLabel = settings.ownerName.trim() || "You";
    const trimmed = input.text.trim();

    store.appendChannelMessage({
      channelId: channel.id,
      senderKind: "user",
      senderLabel: userLabel,
      body: trimmed,
    });

    const targets = resolveChannelTargets(channel, trimmed);
    const messages = store.listChannelMessages(channel.id, 30);
    const tasks = store.listChannelTasks(channel.id, 20);

    for (const agent of targets) {
      const packet = buildChannelPacket({
        channel,
        targetAgent: agent,
        messages,
        tasks,
        userText: trimmed,
      });
      try {
        await dispatchToMember({ channel, agent, packet });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        store.appendChannelMessage({
          channelId: channel.id,
          senderKind: "system",
          senderLabel: agent.name,
          body: `Failed to dispatch to @${agent.name}: ${msg}`,
        });
      }
    }

    service.publishChannel();
    return store.getChannelDetail(channel.id);
  }

  async function assignChannelTask(input: {
    channelId: string;
    assigneeAgentId: string;
    title: string;
    prompt: string;
  }): Promise<ChannelTaskDto> {
    const channel = store.getChannelSummary(input.channelId);
    if (!channel) throw new Error(`Channel not found: ${input.channelId}`);
    const assignee = store.getAgentSummary(input.assigneeAgentId);
    if (!assignee) throw new Error(`Assistant not found: ${input.assigneeAgentId}`);

    let task = store.createChannelTask({
      channelId: channel.id,
      assigneeAgentId: assignee.id,
      title: input.title,
      prompt: input.prompt,
      status: "running",
    });

    store.appendChannelMessage({
      channelId: channel.id,
      senderKind: "task_card",
      senderAgentId: assignee.id,
      senderLabel: assignee.name,
      body: `${task.title}\n${task.prompt}`,
      taskId: task.id,
    });

    const packet = buildChannelPacket({
      channel,
      targetAgent: assignee,
      messages: store.listChannelMessages(channel.id, 25),
      tasks: store.listChannelTasks(channel.id, 15),
      userText: input.prompt,
      taskTitle: task.title,
    });

    try {
      const projectionThreadId = await dispatchToMember({
        channel,
        agent: assignee,
        packet,
      });
      task = store.updateChannelTask(task.id, { projectionThreadId });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      task = store.updateChannelTask(task.id, {
        status: "needs_you",
        summary: `Dispatch failed: ${msg}`,
      });
    }

    service.publishAll();
    return task;
  }

  async function updateChannelTaskStatus(input: {
    taskId: string;
    action: "continue" | "reassign" | "cancel" | "done";
    newAssigneeAgentId?: string | null;
    note?: string | null;
  }): Promise<ChannelTaskDto> {
    const task = store.getChannelTask(input.taskId);
    if (!task) throw new Error(`Channel task not found: ${input.taskId}`);
    const channel = store.getChannelSummary(task.channelId);
    if (!channel) throw new Error(`Channel not found: ${task.channelId}`);
    const locale = resolveLocale(store.getGlobalSettings().locale);

    if (input.action === "cancel") {
      if (task.projectionThreadId && task.status === "running") {
        await bb.sdk.threads
          .stop({ threadId: task.projectionThreadId })
          .catch(() => {});
      }
      const updated = store.updateChannelTask(task.id, {
        status: "cancelled",
        summary: input.note?.trim() || task.summary || "Cancelled by user.",
      });
      store.appendChannelMessage({
        channelId: channel.id,
        senderKind: "system",
        senderLabel: "Concierge",
        body:
          locale === "zh"
            ? `已取消频道任务「${updated.title}」。`
            : `Cancelled channel task "${updated.title}".`,
        taskId: updated.id,
      });
      service.publishAll();
      return updated;
    }

    if (input.action === "done") {
      const updated = store.updateChannelTask(task.id, {
        status: "done",
        summary: input.note?.trim() || task.summary || "Marked done.",
      });
      service.publishAll();
      return updated;
    }

    const targetAgentId =
      input.action === "reassign"
        ? input.newAssigneeAgentId || task.assigneeAgentId
        : task.assigneeAgentId;
    if (!targetAgentId) {
      throw new Error("Target assignee is required.");
    }
    const assignee = store.getAgentSummary(targetAgentId);
    if (!assignee) {
      throw new Error(`Assignee assistant not found: ${targetAgentId}`);
    }

    if (input.action === "reassign" && task.projectionThreadId) {
      await bb.sdk.threads
        .stop({ threadId: task.projectionThreadId })
        .catch(() => {});
    }

    const updated = store.updateChannelTask(task.id, {
      assigneeAgentId: assignee.id,
      status: "running",
    });

    const handoffNote =
      input.note?.trim() ||
      (input.action === "reassign"
        ? `Handed off to @${assignee.name}. Previous context: ${task.summary ?? task.prompt}`
        : "Please continue and report next step.");

    if (input.action === "reassign") {
      store.appendChannelMessage({
        channelId: channel.id,
        senderKind: "task_card",
        senderAgentId: assignee.id,
        senderLabel: assignee.name,
        body:
          locale === "zh"
            ? `任务「${updated.title}」已转派给 @${assignee.name}`
            : `Reassigned "${updated.title}" to @${assignee.name}`,
        taskId: updated.id,
      });
    }

    const packet = buildChannelPacket({
      channel,
      targetAgent: assignee,
      messages: store.listChannelMessages(channel.id, 25),
      tasks: store.listChannelTasks(channel.id, 15),
      userText: handoffNote,
      taskTitle: updated.title,
    });

    const projectionThreadId = await dispatchToMember({
      channel,
      agent: assignee,
      packet,
    });
    const finalTask = store.updateChannelTask(updated.id, {
      projectionThreadId,
    });
    service.publishAll();
    return finalTask;
  }

  async function handleChannelProjectionIdle(
    threadId: string,
    lastAssistantText: string | null,
  ): Promise<boolean> {
    const proj = store.findChannelProjectionByThreadId(threadId);
    if (!proj) return false;

    const agent = store.getAgentSummary(proj.agentId);
    const channel = store.getChannelSummary(proj.channelId);
    if (!agent || !channel) return true;

    const body = summarizeReply(lastAssistantText, 4000);
    const activeTask = store.findActiveChannelTaskByProjectionThread(threadId);
    const needsHuman = /\bneeds?\s+you\b|待你确认|请确认|需要你/i.test(body);

    store.appendChannelMessage({
      channelId: channel.id,
      senderKind: "agent",
      senderAgentId: agent.id,
      senderLabel: agent.name,
      body,
      taskId: activeTask?.id ?? null,
    });

    if (activeTask) {
      store.updateChannelTask(activeTask.id, {
        status: needsHuman ? "needs_you" : "done",
        summary: summarizeReply(body, 300),
      });
    }

    const activeRun = store.getActiveChannelTopologyRun(channel.id);
    const activeStep = activeRun?.steps[activeRun.currentStepIndex];
    if (activeRun && activeStep && activeStep.agentId === agent.id) {
      const updatedSteps = activeRun.steps.map((s, idx) =>
        idx === activeRun.currentStepIndex
          ? { ...s, status: "done" as const, summary: summarizeReply(body, 500) }
          : s,
      );
      const nextIndex = activeRun.currentStepIndex + 1;
      if (nextIndex < updatedSteps.length) {
        const stepped = updatedSteps.map((s, idx) =>
          idx === nextIndex ? { ...s, status: "running" as const } : s,
        );
        store.updateChannelTopologyRun(activeRun.id, {
          steps: stepped,
          currentStepIndex: nextIndex,
        });
        const nextStep = stepped[nextIndex];
        const nextAgent = nextStep ? store.getAgentSummary(nextStep.agentId) : null;
        if (nextAgent) {
          const nextPrompt = buildTopologyStepPrompt({
            topology: activeRun.topology,
            topic: activeRun.topic,
            stepIndex: nextIndex,
            steps: stepped,
            channelName: channel.name,
          });
          await dispatchToMember({
            channel,
            agent: nextAgent,
            packet: nextPrompt,
          }).catch(() => {
            store.updateChannelTopologyRun(activeRun.id, { status: "failed" });
          });
        }
      } else {
        store.updateChannelTopologyRun(activeRun.id, {
          steps: updatedSteps,
          status: "done",
        });
        const locale = resolveLocale(store.getGlobalSettings().locale);
        store.appendChannelMessage({
          channelId: channel.id,
          senderKind: "system",
          senderLabel: "Concierge",
          body:
            locale === "zh"
              ? `协作流程「${activeRun.topic}」已完成（共 ${updatedSteps.length} 步）。`
              : `Workflow "${activeRun.topic}" completed (${updatedSteps.length} steps).`,
        });
      }
    }

    await usageTracker
      .recordThreadUsage({
        threadId,
        agentId: agent.id,
        sourceKind: "channel",
        providerId: agent.frontDeskProvider,
        model: agent.frontDeskModel,
      })
      .catch(() => {});

    service.publishChannel();
    return true;
  }

  async function handleChannelProjectionFailed(
    threadId: string,
    errorText: string | null,
  ): Promise<boolean> {
    const proj = store.findChannelProjectionByThreadId(threadId);
    if (!proj) return false;

    const agent = store.getAgentSummary(proj.agentId);
    const activeTask = store.findActiveChannelTaskByProjectionThread(threadId);
    const reason = errorText?.trim() || "Channel assistant run failed.";

    store.appendChannelMessage({
      channelId: proj.channelId,
      senderKind: "system",
      senderAgentId: proj.agentId,
      senderLabel: agent?.name ?? proj.agentId,
      body: reason,
      taskId: activeTask?.id ?? null,
    });

    if (activeTask) {
      store.updateChannelTask(activeTask.id, {
        status: "needs_you",
        summary: reason,
      });
    }

    await usageTracker
      .recordThreadUsage({
        threadId,
        agentId: proj.agentId,
        sourceKind: "channel",
        providerId: agent?.frontDeskProvider,
        model: agent?.frontDeskModel,
      })
      .catch(() => {});

    service.publishAll();
    return true;
  }

  async function startChannelTopologyRun(input: {
    channelId: string;
    topology: ChannelTopologyRunDto["topology"];
    prompt: string;
  }): Promise<ChannelTopologyRunDto> {
    const channel = store.getChannelSummary(input.channelId);
    if (!channel) throw new Error(`Channel not found: ${input.channelId}`);
    const existing = store.getActiveChannelTopologyRun(channel.id);
    if (existing) {
      store.updateChannelTopologyRun(existing.id, { status: "cancelled" });
    }
    const locale = resolveLocale(store.getGlobalSettings().locale);
    const steps = buildTopologySteps({
      topology: input.topology,
      members: channel.members,
      leadAgentId: channel.leadAgentId,
      locale,
    });
    if (steps.length === 0) {
      throw new Error("Channel has no assistant members to run workflow.");
    }
    const run = store.createChannelTopologyRun({
      channelId: channel.id,
      topology: input.topology,
      topic: input.prompt,
      steps,
    });

    store.appendChannelMessage({
      channelId: channel.id,
      senderKind: "system",
      senderLabel: "Concierge",
      body:
        locale === "zh"
          ? `已启动多助理协作流程（${input.topology} · ${steps.length} 步）：${input.prompt.trim()}`
          : `Started channel workflow (${input.topology} · ${steps.length} steps): ${input.prompt.trim()}`,
    });

    const firstStep = steps[0];
    const firstAgent = firstStep ? store.getAgentSummary(firstStep.agentId) : null;
    if (firstAgent) {
      const promptText = buildTopologyStepPrompt({
        topology: run.topology,
        topic: run.topic,
        stepIndex: 0,
        steps: run.steps,
        channelName: channel.name,
      });
      await dispatchToMember({
        channel,
        agent: firstAgent,
        packet: promptText,
      });
    }
    service.publishChannel();
    return store.getChannelTopologyRun(run.id) ?? run;
  }

  function cancelChannelTopologyRun(runId: string): ChannelTopologyRunDto {
    const existing = store.getChannelTopologyRun(runId);
    if (!existing) throw new Error(`Topology run not found: ${runId}`);
    const cancelled = store.updateChannelTopologyRun(runId, {
      status: "cancelled",
      steps: existing.steps.map((s) =>
        s.status === "running" || s.status === "pending"
          ? { ...s, status: "cancelled" }
          : s,
      ),
    });
    service.publishChannel();
    return cancelled;
  }

  async function forwardMessageToChannel(input: {
    channelId: string;
    fromAgentId?: string | null;
    quoteText: string;
    note?: string | null;
  }): Promise<ChannelDetailDto> {
    const sourceAgent = input.fromAgentId
      ? store.getAgentSummary(input.fromAgentId)
      : null;
    const quoted = input.quoteText
      .trim()
      .split(/\r?\n/)
      .slice(0, 12)
      .map((line) => `> ${line}`)
      .join("\n");
    const header = sourceAgent
      ? `[${sourceAgent.name}]`
      : "[Forwarded Message]";
    const composed = [
      input.note?.trim() || null,
      header,
      quoted,
    ]
      .filter(Boolean)
      .join("\n\n");
    return sendChannelMessage({
      channelId: input.channelId,
      text: composed,
    });
  }

  return {
    createChannel,
    sendChannelMessage,
    assignChannelTask,
    updateChannelTaskStatus,
    startChannelTopologyRun,
    cancelChannelTopologyRun,
    forwardMessageToChannel,
    handleChannelProjectionIdle,
    handleChannelProjectionFailed,
  };
}

export type ConciergeChannelService = ReturnType<typeof createChannelService>;
