import {
  cliCommand,
  defineCli,
  type BbPluginApi,
  type PluginAgentConfiguration,
} from "@get-bb/plugin-sdk";
import { resolveLocale } from "./lib/domain/i18n.ts";
import { synthesizeSoulFromInterview } from "./lib/domain/soul-interview.ts";
import { conciergeRpcContract } from "./server/contract.ts";
import { CONCIERGE_MIGRATIONS } from "./server/db.ts";
import { createExchangeService } from "./server/exchange-service.ts";
import { createGovernanceService } from "./server/governance.ts";
import { createHumanTaskService } from "./server/human-tasks.ts";
import { createConciergeOrchestrator } from "./server/orchestrator.ts";
import { createRoutineService } from "./server/routines.ts";
import { createConciergeService } from "./server/service.ts";
import { createSourceManager } from "./server/sources/manager.ts";
import { createConciergeStore } from "./server/store.ts";
import {
  FRONT_DESK_TOOL_NAMES,
  WORKER_TOOL_NAMES,
  registerConciergeTools,
} from "./server/tools.ts";

export default function register(bb: BbPluginApi): void {
  const db = bb.storage.database();
  db.exec("PRAGMA foreign_keys = ON");
  bb.storage.migrate(db, CONCIERGE_MIGRATIONS);

  const store = createConciergeStore(db);
  store.ensureDefaultSeed();

  const service = createConciergeService({ bb, store });
  const orchestrator = createConciergeOrchestrator({ bb, store, service });
  const exchangeService = createExchangeService({ bb, store, service });
  const governanceService = createGovernanceService({ bb, store, service });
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
        return;
      }
      if (
        await exchangeService.handleExchangeThreadIdle(
          thread.id,
          lastAssistantText,
        )
      ) {
        return;
      }
      service.handleThreadIdle(thread.id, lastAssistantText);
    })().catch((err) => {
      bb.log.error(
        `Concierge thread.idle handler error: ${err instanceof Error ? err.message : String(err)}`,
      );
    });
  });

  bb.events.on("thread.failed", ({ thread, error }) => {
    void (async () => {
      if (await orchestrator.handleWorkerThreadFailed(thread.id, error)) {
        return;
      }
      if (await exchangeService.handleExchangeThreadFailed(thread.id, error)) {
        return;
      }
      service.handleThreadFailed(thread.id, error);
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

  bb.rpc.register(conciergeRpcContract, {
    getWorkspace: () => store.getWorkspaceOverview(),
    getToday: () => store.getTodaySnapshot(),
    getAgentDetail: ({ agentId }) => store.getAgentDetail(agentId),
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
    listProvidersCatalog: async () => ({
      providers: await service.listProvidersCatalog(),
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
