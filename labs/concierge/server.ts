import {
  cliCommand,
  defineCli,
  type BbPluginApi,
  type PluginAgentConfiguration,
} from "@get-bb/plugin-sdk";
import { resolveLocale } from "./lib/domain/i18n.ts";
import { listTeamPacks, synthesizeAgentBlueprint } from "./lib/domain/quick-hire.ts";
import { synthesizeSoulFromInterview } from "./lib/domain/soul-interview.ts";
import { createChannelService } from "./server/channel-service.ts";
import { conciergeRpcContract } from "./server/contract.ts";
import { CONCIERGE_MIGRATIONS } from "./server/db.ts";
import { createExchangeService } from "./server/exchange-service.ts";
import { createGovernanceService } from "./server/governance.ts";
import { createHumanTaskService } from "./server/human-tasks.ts";
import { createLessonService } from "./server/lessons.ts";
import { createMemoryReviewService } from "./server/memory-review.ts";
import { createConciergeOrchestrator } from "./server/orchestrator.ts";
import { hireTeamPackInStore } from "./server/quick-hire.ts";
import { createRoutineService } from "./server/routines.ts";
import { createConciergeService } from "./server/service.ts";
import { createSourceManager } from "./server/sources/manager.ts";
import { createConciergeStore } from "./server/store.ts";
import {
  FRONT_DESK_TOOL_NAMES,
  WORKER_TOOL_NAMES,
  registerConciergeTools,
} from "./server/tools.ts";
import { createUsageTracker } from "./server/usage.ts";

export default function register(bb: BbPluginApi): void {
  const db = bb.storage.database();
  db.exec("PRAGMA foreign_keys = ON");
  bb.storage.migrate(db, CONCIERGE_MIGRATIONS);

  const store = createConciergeStore(db);
  store.ensureDefaultSeed();

  const service = createConciergeService({ bb, store });
  const usageTracker = createUsageTracker({
    bb,
    store,
    onLimitsUpdated: () => service.publishWorkspace(),
  });
  const lessonService = createLessonService({ store, service });
  const memoryReviewService = createMemoryReviewService({ store, service });
  const channelService = createChannelService({ bb, store, service, usageTracker });
  const orchestrator = createConciergeOrchestrator({ bb, store, service });
  const exchangeService = createExchangeService({ bb, store, service });
  const governanceService = createGovernanceService({
    bb,
    store,
    service,
    onApprovalDecided: (approval, choice, note) => {
      lessonService.draftLessonFromApproval({ approval, choice, note });
    },
  });
  const humanTaskService = createHumanTaskService({
    bb,
    store,
    service,
    orchestrator,
  });
  orchestrator.onWorkerSettled(humanTaskService.handleHumanTaskWorkerSettled);
  const routineService = createRoutineService({ store, service, orchestrator });
  const sourceManager = createSourceManager({ bb, store, service });

  registerConciergeTools({
    bb,
    store,
    service,
    orchestrator,
    exchangeService,
  });

  bb.agents.configure((ctx): PluginAgentConfiguration => {
    const metaAgentId =
      typeof ctx.pluginMetadata.conciergeAgentId === "string"
        ? ctx.pluginMetadata.conciergeAgentId
        : null;
    const metaRole =
      typeof ctx.pluginMetadata.conciergeRole === "string"
        ? ctx.pluginMetadata.conciergeRole
        : null;

    if (
      metaRole === "worker" ||
      store.getSyncWorkerContextByThreadId(ctx.thread.id)
    ) {
      return {
        tools: [...WORKER_TOOL_NAMES],
        skills: ["concierge"],
        instructions:
          "You are a hidden Concierge background worker. Execute the assigned task thoroughly, verify results, and reply with a concise Done / Open / Need summary. Call concierge_human_task_create or concierge_approval_request if human steps or explicit approval are needed.",
      };
    }

    if (metaRole === "exchange") {
      return {
        tools: [],
        skills: ["concierge"],
        instructions:
          "You are answering a bounded peer-to-peer question from another Concierge assistant. Give a concise, factual answer only; do not perform external writes.",
      };
    }

    if (
      metaRole === "channel_member" ||
      store.findChannelProjectionByThreadId(ctx.thread.id)
    ) {
      const channelProj = store.findChannelProjectionByThreadId(ctx.thread.id);
      const targetAgentId = metaAgentId ?? channelProj?.agentId ?? null;
      const memberCtx = targetAgentId
        ? store.getSyncContextByAgentId(targetAgentId)
        : null;
      return {
        tools: [...WORKER_TOOL_NAMES],
        skills: ["concierge"],
        instructions: memberCtx
          ? `${memberCtx.seed}\n\n[Channel Mode] You are collaborating inside a multi-agent Concierge #Channel. Stay crisp, constructive, and coordinate cleanly with teammates.`
          : "You are participating in a multi-agent Concierge #Channel. Reply concisely and coordinate constructively with teammates.",
      };
    }

    const snapshot =
      (metaAgentId && (!metaRole || metaRole === "front_desk")
        ? store.getSyncContextByAgentId(metaAgentId)
        : null) ?? store.getSyncContextByThreadId(ctx.thread.id);

    if (!snapshot) {
      // Strictly zero intrusion on ordinary BB developer threads
      return { tools: [], skills: [] };
    }

    return {
      tools: [...FRONT_DESK_TOOL_NAMES],
      skills: ["concierge"],
      instructions: snapshot.seed,
    };
  });

  bb.experimental_hooks.on("message.dispatch", (ctx) =>
    governanceService.handleMessageDispatch(ctx),
  );

  bb.events.on("interaction.pending", ({ thread, interaction }) => {
    void governanceService
      .handlePendingInteraction({
        threadId: thread.id,
        interaction,
      })
      .catch((err) => {
        bb.log.error(
          `Concierge interaction.pending error: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
  });

  bb.events.on("thread.idle", ({ thread, lastAssistantText }) => {
    void (async () => {
      if (await orchestrator.handleWorkerThreadIdle(thread.id, lastAssistantText)) {
        const task = store.findWorkerTaskByThreadId(thread.id);
        await usageTracker
          .recordThreadUsage({
            threadId: thread.id,
            agentId: task?.agentId ?? null,
            sourceKind: task?.kind === "routine" ? "routine" : "worker",
            providerId: task?.providerId,
            model: task?.model,
          })
          .catch(() => {});
        return;
      }
      if (
        await exchangeService.handleExchangeThreadIdle(
          thread.id,
          lastAssistantText,
        )
      ) {
        const ex = store.findAgentExchangeByThreadId(thread.id);
        await usageTracker
          .recordThreadUsage({
            threadId: thread.id,
            agentId: ex?.toAgentId ?? null,
            sourceKind: "exchange",
          })
          .catch(() => {});
        return;
      }
      if (
        await channelService.handleChannelProjectionIdle(
          thread.id,
          lastAssistantText,
        )
      ) {
        return;
      }
      const rootAgent = store.findAgentByRootThreadId(thread.id);
      service.handleThreadIdle(thread.id, lastAssistantText);
      if (rootAgent) {
        await usageTracker
          .recordThreadUsage({
            threadId: thread.id,
            agentId: rootAgent.id,
            sourceKind: "chat",
            providerId: rootAgent.frontDeskProvider,
            model: rootAgent.frontDeskModel,
          })
          .catch(() => {});
        memoryReviewService.reviewAgentMemories(rootAgent.id);
      }
    })().catch((err) => {
      bb.log.error(
        `Concierge thread.idle handler error: ${err instanceof Error ? err.message : String(err)}`,
      );
    });
  });

  bb.events.on("thread.failed", ({ thread, error }) => {
    void (async () => {
      if (await orchestrator.handleWorkerThreadFailed(thread.id, error)) {
        const task = store.findWorkerTaskByThreadId(thread.id);
        await usageTracker
          .recordThreadUsage({
            threadId: thread.id,
            agentId: task?.agentId ?? null,
            sourceKind: task?.kind === "routine" ? "routine" : "worker",
            providerId: task?.providerId,
            model: task?.model,
          })
          .catch(() => {});
        return;
      }
      if (await exchangeService.handleExchangeThreadFailed(thread.id, error)) {
        return;
      }
      if (
        await channelService.handleChannelProjectionFailed(thread.id, error)
      ) {
        return;
      }
      const rootAgent = store.findAgentByRootThreadId(thread.id);
      service.handleThreadFailed(thread.id, error);
      if (rootAgent) {
        await usageTracker
          .recordThreadUsage({
            threadId: thread.id,
            agentId: rootAgent.id,
            sourceKind: "chat",
            providerId: rootAgent.frontDeskProvider,
            model: rootAgent.frontDeskModel,
          })
          .catch(() => {});
      }
    })().catch((err) => {
      bb.log.error(
        `Concierge thread.failed handler error: ${err instanceof Error ? err.message : String(err)}`,
      );
    });
  });

  bb.background.schedule(
    "concierge-worker-watchdog",
    "*/5 * * * *",
    async () => {
      await orchestrator.sweepStaleWorkers();
      memoryReviewService.sweepDueAgents();
    },
  );

  bb.background.schedule(
    "concierge-routine-ticker",
    "* * * * *",
    async () => {
      await routineService.tickDueRoutines();
    },
  );

  bb.background.schedule(
    "concierge-source-poller",
    "*/5 * * * *",
    async () => {
      await sourceManager.syncDueDataSources();
    },
  );

  void service.listEnrolledHosts(true).catch(() => {});

  bb.rpc.register(conciergeRpcContract, {
    getWorkspace: () => {
      const base = store.getWorkspaceOverview();
      const hosts = service.getCachedHosts();
      return {
        ...base,
        agents: service.hydrateAgentsWithHosts(base.agents, hosts),
        hosts,
      };
    },
    getToday: () => store.getTodaySnapshot(),
    getAgentDetail: ({ agentId }) => {
      const detail = store.getAgentDetail(agentId);
      const hosts = service.getCachedHosts();
      return {
        ...detail,
        agent:
          service.hydrateAgentsWithHosts([detail.agent], hosts)[0] ??
          detail.agent,
      };
    },
    listHosts: async () => ({
      hosts: await service.listEnrolledHosts(true),
    }),
    switchAgentHost: (input) => service.switchAgentHost(input),
    markAgentRead: ({ agentId }) => {
      store.markAgentRead(agentId);
      service.publishChat();
      return { ok: true as const };
    },
    saveSection: (input) => {
      const saved = store.saveSection(input);
      service.publishAll();
      return saved;
    },
    createAgent: (input) => {
      const created = store.createAgent(input);
      if (input.starterMemories) {
        for (const mem of input.starterMemories) {
          try {
            store.upsertMemoryBlock({
              agentId: created.id,
              key: mem.key,
              title: mem.title,
              body: mem.body,
              pinned: mem.pinned ?? true,
              source: "user",
            });
          } catch {
            // Ignore duplicate/sensitive starter memories
          }
        }
      }
      if (input.suggestedRoutine) {
        try {
          routineService.saveRoutineWithSchedule({
            agentId: created.id,
            title: input.suggestedRoutine.title,
            cron: input.suggestedRoutine.cron,
            prompt: input.suggestedRoutine.prompt,
            enabled: true,
          });
        } catch {
          // Ignore invalid suggested cron if customized invalidly
        }
      }
      service.publishAll();
      return created;
    },
    updateAgent: ({ agentId, ...patch }) => {
      const updated = store.updateAgent(agentId, patch);
      service.publishAll();
      if (patch.paused === false) {
        governanceService.triggerDispatchRecheck();
      }
      return updated;
    },
    deleteAgent: ({ agentId }) => {
      store.deleteAgent(agentId);
      service.publishAll();
      return { ok: true as const };
    },
    sendChatMessage: (input) => service.sendChatMessage(input),
    switchChatMode: ({ agentId, mode }) => {
      const updated = store.updateAgent(agentId, { preferredChatMode: mode });
      service.publishChat();
      return updated;
    },
    saveSoulRevision: (input) => {
      const rev = store.saveSoulRevision(input);
      service.publishChat();
      return rev;
    },
    rollbackSoulRevision: ({ agentId, revisionId }) => {
      const rev = store.rollbackSoulRevision(agentId, revisionId);
      service.publishChat();
      return rev;
    },
    saveMemoryBlock: (input) => {
      const block = store.upsertMemoryBlock(input);
      service.publishChat();
      return block;
    },
    deleteMemoryBlock: ({ agentId, memoryId }) => {
      store.deleteMemoryBlock(agentId, memoryId);
      service.publishChat();
      return { ok: true as const };
    },
    decideApproval: (input) => governanceService.decideApprovalAndResolve(input),
    createHumanTask: (input) => {
      const task = store.createHumanTask(input);
      service.publishAll();
      return task;
    },
    resolveHumanTask: (input) => humanTaskService.resolveHumanTaskWithHooks(input),
    listBriefings: ({ horizon }) => ({
      items: store.listBriefingItems(horizon),
      sources: store.listDataSources(),
    }),
    updateBriefingStatus: ({ itemId, status, snoozedUntil }) => {
      store.updateBriefingStatus(itemId, status, snoozedUntil);
      service.publishAll();
      return { ok: true as const };
    },
    saveDataSource: async (input) => {
      const preflight = await sourceManager.preflightTarget(
        input.kind,
        input.target,
      );
      const saved = store.saveDataSource({
        ...input,
        preflightStatus: preflight.status,
        preflightMessage: preflight.message,
      });
      service.publishAll();
      return saved;
    },
    deleteDataSource: ({ sourceId }) => {
      store.deleteDataSource(sourceId);
      service.publishAll();
      return { ok: true as const };
    },
    runSourcePreflight: ({ sourceId }) =>
      sourceManager.runSourcePreflight(sourceId),
    syncDataSource: ({ sourceId }) => sourceManager.syncDataSource(sourceId),
    syncAllDataSources: () => sourceManager.syncAllEnabledSources(),
    delegateBriefing: ({ itemId, agentId }) =>
      sourceManager.delegateBriefingToAgent(itemId, agentId),
    listRoutines: ({ agentId }) => ({
      routines: store.listRoutines(agentId),
    }),
    saveRoutine: (input) => routineService.saveRoutineWithSchedule(input),
    toggleRoutine: ({ routineId, enabled }) =>
      routineService.toggleRoutineWithSchedule(routineId, enabled),
    runRoutineNow: ({ routineId }) =>
      routineService.runRoutineById(routineId, { manual: true }),
    deleteRoutine: ({ routineId }) => {
      store.deleteRoutine(routineId);
      service.publishAll();
      return { ok: true as const };
    },
    listProvidersCatalog: async (input) => ({
      providers: await service.listProvidersCatalog(input?.hostId),
    }),
    updateSettings: (patch) => {
      const saved = store.updateGlobalSettings(patch);
      service.publishAll();
      return saved;
    },
    setEmergencyPause: ({ paused }) => {
      const saved = store.setEmergencyPause(paused);
      service.publishAll();
      if (!paused) {
        governanceService.triggerDispatchRecheck();
      }
      return saved;
    },
    startWorkerTask: (input) =>
      orchestrator.startWorkerTask({
        agentId: input.agentId,
        title: input.title,
        prompt: input.prompt,
        kind: input.kind,
        providerId: input.providerId,
        model: input.model,
        reasoning: input.reasoning,
        cwd: input.cwd,
      }),
    tellWorkerTask: ({ taskId, message }) =>
      orchestrator.tellWorkerTask(taskId, message),
    stopWorkerTask: ({ taskId }) => orchestrator.stopWorkerTask(taskId),
    readWorkerTask: ({ taskId }) => orchestrator.readWorkerTask(taskId),
    askPeerAgent: async ({ fromAgentId, toAgent, question }) => {
      const res = await exchangeService.askPeerAgent({
        fromAgentId,
        toAgentIdentifier: toAgent,
        question,
      });
      return res.exchange;
    },
    rollAgentContext: ({ agentId }) =>
      service.rollAgentRootContext(agentId, "manual"),
    runSoulInterview: ({ agentId, answers, applyImmediately }) => {
      const agent = store.getAgentSummary(agentId);
      if (!agent) {
        throw new Error(`Agent not found: ${agentId}`);
      }
      const locale = resolveLocale(store.getGlobalSettings().locale);
      const result = synthesizeSoulFromInterview({
        agentName: agent.name,
        roleTitle: agent.roleTitle,
        locale,
        answers,
      });
      if (!applyImmediately) {
        return { ...result, revision: null };
      }
      const revision = store.saveSoulRevision({
        agentId,
        title: result.title,
        instructions: result.instructions,
        sourceKind: "interview",
        diffNote: `Style: ${answers.communicationStyle}`,
      });
      for (const mem of result.suggestedMemories) {
        try {
          store.upsertMemoryBlock({
            agentId,
            key: mem.key,
            title: mem.title,
            body: mem.body,
            pinned: mem.pinned,
            source: "interview",
          });
        } catch {
          // Skip if memory block cap reached
        }
      }
      service.publishChat();
      return { ...result, revision };
    },
    saveAutonomyPolicy: (input) => {
      const saved = store.saveAutonomyPolicy(input);
      service.publishAll();
      return saved;
    },
    previewQuickHire: ({ prompt }) => {
      const locale = resolveLocale(store.getGlobalSettings().locale);
      return synthesizeAgentBlueprint(prompt, locale);
    },
    listTeamPacks: () => {
      const locale = resolveLocale(store.getGlobalSettings().locale);
      return { packs: listTeamPacks(locale) };
    },
    hireTeamPack: ({ packId, createChannel, sectionId }) =>
      hireTeamPackInStore({
        store,
        service,
        routineService,
        channelService,
        packId,
        createChannel,
        sectionId,
      }),
    getTasksInbox: () => store.getTasksInbox(),
    getUsageOverview: ({ days }) => usageTracker.getUsageOverview({ days }),
    listChannels: ({ includeArchived }) => ({
      channels: store.listChannels(Boolean(includeArchived)),
    }),
    createChannel: (input) => channelService.createChannel(input),
    getChannelDetail: ({ channelId }) => store.getChannelDetail(channelId),
    sendChannelMessage: (input) => channelService.sendChannelMessage(input),
    assignChannelTask: (input) => channelService.assignChannelTask(input),
    updateChannelTaskStatus: (input) =>
      channelService.updateChannelTaskStatus(input),
    archiveChannel: ({ channelId }) => {
      store.archiveChannel(channelId, true);
      service.publishAll();
      return { ok: true as const };
    },
    listLessonProposals: ({ agentId, status }) => ({
      proposals: store.listLessonProposals({ agentId, status }),
    }),
    createLessonProposal: (input) =>
      lessonService.createLessonProposal({
        agentId: input.agentId,
        targetKind: input.targetKind,
        title: input.title,
        rationale: input.rationale,
        proposedContent: input.proposedContent,
      }),
    acceptLessonProposal: ({ proposalId }) =>
      lessonService.acceptLessonProposal(proposalId),
    dismissLessonProposal: ({ proposalId }) =>
      lessonService.dismissLessonProposal(proposalId),
    triggerMemoryReview: ({ agentId }) =>
      memoryReviewService.reviewAgentMemories(agentId, { force: true }),
    startChannelTopologyRun: (input) =>
      channelService.startChannelTopologyRun(input),
    cancelChannelTopologyRun: ({ runId }) =>
      channelService.cancelChannelTopologyRun(runId),
    forwardMessageToChannel: (input) =>
      channelService.forwardMessageToChannel(input),
  });

  bb.cli.register(
    defineCli({
      name: "concierge",
      summary: "Inspect Concierge Personal Agent workspace state",
      description:
        "Read-only diagnostics for Concierge agents, workers, and Today queue.",
      commands: {
        status: cliCommand({
          summary: "Show summary counts for Concierge agents and Today queue",
          run: () => {
            const overview = store.getWorkspaceOverview();
            return {
              exitCode: 0,
              stdout: JSON.stringify(
                {
                  agents: overview.agents.length,
                  globalPaused: overview.settings.globalPaused,
                  todayCounts: overview.todayCounts,
                },
                null,
                2,
              ),
              stderr: "",
            };
          },
        }),
        workers: cliCommand({
          summary: "List recent Concierge background worker tasks",
          run: () => {
            const tasks = store.listWorkerTasks();
            return {
              exitCode: 0,
              stdout: JSON.stringify(
                tasks.map((t) => ({
                  id: t.id,
                  agentId: t.agentId,
                  title: t.title,
                  kind: t.kind,
                  status: t.status,
                  providerId: t.providerId,
                  model: t.model,
                  threadId: t.threadId,
                })),
                null,
                2,
              ),
              stderr: "",
            };
          },
        }),
      },
    }),
  );
}
