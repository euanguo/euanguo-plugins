import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { slugifyStewardName } from "./lib/domain/memory.ts";
import { findStewardTemplate, STEWARD_TEMPLATES } from "./lib/domain/templates.ts";
import { STEWARD_REALTIME_CHANNEL } from "./lib/domain/types.ts";
import { createStewardCli } from "./server/cli.ts";
import {
  stewardChatsTag,
  stewardHomeTag,
  stewardRpcContract,
  stewardTag,
} from "./server/contract.ts";
import { createStewardStore, STEWARD_MIGRATIONS } from "./server/db.ts";
import { createStewardItemService } from "./server/items/item-service.ts";
import { createSdkFilePort } from "./server/steward-home/file-port.ts";
import { MemoryReaddGuard } from "./server/steward-home/readd-guard.ts";
import { createStewardHomeService } from "./server/steward-home/steward-home.ts";
import { stewardNotFound, withStewardRpcBoundary } from "./server/rpc-errors.ts";
import { createStewardSessionService } from "./server/sessions/session-service.ts";
import { createSpillStore } from "./server/spills.ts";
import {
  registerStewardTools,
  STEWARD_AGENT_SKILL_NAMES,
  STEWARD_AGENT_TOOL_NAMES,
} from "./server/tools.ts";
import { createStewardSchedulerService } from "./server/schedules/scheduler-service.ts";
import { createStewardWorkPort } from "./server/work/work-port.ts";
import {
  createStewardWorkerRunner,
  validateStandardProjectId,
} from "./server/work/worker-runner.ts";

export { STEWARD_MIGRATIONS };

export default function plugin(bb: BbPluginApi) {
  const disposeController = new AbortController();
  const db = bb.storage.database();
  db.exec("PRAGMA foreign_keys = ON;");
  bb.storage.migrate(db, [...STEWARD_MIGRATIONS]);

  const store = createStewardStore(db);
  const readdGuard = new MemoryReaddGuard(() => Date.now(), {
    load: (stewardId) => store.getForgottenMemories(stewardId),
    save: (stewardId, entries) => store.setForgottenMemories(stewardId, entries),
  });
  const filePort = createSdkFilePort(bb.sdk.files, {
    disposeSignal: disposeController.signal,
  });

  const homeService = createStewardHomeService({
    projects: bb.sdk.projects,
    environments: bb.sdk.environments,
    filePort,
    readdGuard,
    disposeSignal: disposeController.signal,
    warn: (message) => bb.log.warn(message),
  });

  const sessionService = createStewardSessionService({
    pluginId: bb.pluginId,
    agentTools: STEWARD_AGENT_TOOL_NAMES,
    agentSkills: STEWARD_AGENT_SKILL_NAMES,
    store,
    homeService,
    readdGuard,
    threads: bb.sdk.threads,
    invalidate: (tags) => bb.rpc.experimental_invalidate(tags),
    publish: (channel, payload) => bb.realtime.publish(channel, payload),
    warn: (message) => bb.log.warn(message),
    disposeSignal: disposeController.signal,
  });

  const itemService = createStewardItemService({
    store,
    homeService,
    ui: bb.ui,
    sessionService,
    invalidate: (tags) => bb.rpc.experimental_invalidate(tags),
    publish: (channel, payload) => bb.realtime.publish(channel, payload),
    warn: (message) => bb.log.warn(message),
    disposeSignal: disposeController.signal,
  });

  const workerRunner = createStewardWorkerRunner({
    pluginId: bb.pluginId,
    store,
    projects: bb.sdk.projects,
    environments: bb.sdk.environments,
    threads: bb.sdk.threads,
    spawnGate: sessionService,
    warn: (message) => bb.log.warn(message),
    disposeSignal: disposeController.signal,
  });

  const workPort = createStewardWorkPort({
    store,
    runner: workerRunner,
    invalidate: (tags) => bb.rpc.experimental_invalidate(tags),
    publish: (channel, payload) => bb.realtime.publish(channel, payload),
  });

  const schedulerService = createStewardSchedulerService({
    store,
    itemService,
    homeService,
    sessionService,
    workPort,
    invalidate: (tags) => bb.rpc.experimental_invalidate(tags),
    publish: (channel, payload) => bb.realtime.publish(channel, payload),
    warn: (message) => bb.log.warn(message),
    disposeSignal: disposeController.signal,
  });

  let fallbackSpillsDir: string | null = null;
  const spillStore = createSpillStore({
    resolveDir: () => {
      try {
        return path.join(bb.storage.experimental_directory(), "spills");
      } catch {
        if (!fallbackSpillsDir) {
          fallbackSpillsDir = mkdtempSync(path.join(os.tmpdir(), "bb-steward-spills-"));
        }
        return fallbackSpillsDir;
      }
    },
  });

  sessionService.setAskGuard(itemService);

  let createQueue: Promise<void> = Promise.resolve();
  const withCreateLock = async <T>(fn: () => Promise<T>): Promise<T> => {
    const prev = createQueue;
    let release!: () => void;
    createQueue = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prev.catch(() => {});
    try {
      return await fn();
    } finally {
      release();
    }
  };

  const requireSteward = (stewardId: string) => {
    const steward = store.getSteward(stewardId);
    if (!steward) throw stewardNotFound(`Steward "${stewardId}" not found.`);
    return steward;
  };

  bb.rpc.register(stewardRpcContract, {
    listStewards: async (_input, ctx) =>
      withStewardRpcBoundary(
        ctx.experimental_signal,
        (msg) => bb.log.warn(msg),
        "listStewards",
        async () => ({
          stewards: store.listStewards().map((steward) => ({
            steward,
            now: store.summarizeNow(steward.id),
            homeChatId: store.getHomeChat(steward.id)?.id ?? null,
          })),
        }),
      ),

    getSteward: async (input, ctx) =>
      withStewardRpcBoundary(
        ctx.experimental_signal,
        (msg) => bb.log.warn(msg),
        "getSteward",
        async () => {
          const steward = requireSteward(input.stewardId);
          return {
            steward,
            now: store.summarizeNow(steward.id),
            homeChat: store.getHomeChat(steward.id),
          };
        },
      ),

    createSteward: async (input, ctx) =>
      withStewardRpcBoundary(
        ctx.experimental_signal,
        (msg) => bb.log.warn(msg),
        "createSteward",
        async () =>
          withCreateLock(async () => {
            const template = findStewardTemplate(input.templateId);
            const slug = store.createUniqueSlug(slugifyStewardName(input.name));
            const tagline = input.tagline ?? template?.tagline ?? "";
            const folderName =
              input.folderName !== undefined
                ? input.folderName
                : (template?.folderName ?? null);
            const avatar = input.avatar ?? template?.avatar ?? {};

            const validatedBoundProjectId = input.boundProjectId
              ? await validateStandardProjectId(bb.sdk.projects, input.boundProjectId, {
                  signal: ctx.experimental_signal,
                  disposeSignal: disposeController.signal,
                })
              : null;

            const provisioned = await homeService.provisionStewardHome({
              slug,
              name: input.name,
              tagline,
              folderName,
              hostId: input.hostId ?? null,
              template,
              signal: ctx.experimental_signal,
            });

            try {
              const steward = store.insertSteward({
                slug,
                name: input.name,
                tagline,
                folderName,
                avatar,
                hostId: provisioned.hostId,
                homeEnvironmentId: provisioned.homeEnvironmentId,
                homePath: provisioned.homePath,
                projectId: provisioned.projectId,
                boundProjectId: validatedBoundProjectId,
                providerId: input.providerId,
                model: input.model,
                reasoningLevel: input.reasoningLevel ?? "high",
                serviceTier: input.serviceTier ?? null,
                permissionMode: input.permissionMode ?? "auto",
                followUpMode: input.followUpMode ?? "steer",
                firstRunState: "pending",
              });

              homeService.setCachedMemory(steward.id, provisioned.initialMemory);
              const homeChat = sessionService.ensureHomeChat(steward);
              bb.rpc.experimental_invalidate([
                "stewards:list",
                stewardTag(steward.id),
                stewardChatsTag(steward.id),
                stewardHomeTag(steward.id),
              ]);
              bb.realtime.publish(STEWARD_REALTIME_CHANNEL, {
                stewardId: steward.id,
                scopes: ["stewards", "chats", "home"],
              });
              return { steward, homeChat };
            } catch (error) {
              await homeService.bestEffortDeleteEnvironment(
                provisioned.homeEnvironmentId,
              );
              throw error;
            }
          }),
      ),

    updateSteward: async (input, ctx) =>
      withStewardRpcBoundary(
        ctx.experimental_signal,
        (msg) => bb.log.warn(msg),
        "updateSteward",
        async () => {
          requireSteward(input.stewardId);
          const boundProjectPatch =
            input.boundProjectId !== undefined
              ? {
                  boundProjectId: input.boundProjectId
                    ? await validateStandardProjectId(bb.sdk.projects, input.boundProjectId, {
                        signal: ctx.experimental_signal,
                        disposeSignal: disposeController.signal,
                      })
                    : null,
                }
              : {};
          const updated = store.updateSteward(input.stewardId, {
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.tagline !== undefined ? { tagline: input.tagline } : {}),
            ...(input.folderName !== undefined ? { folderName: input.folderName } : {}),
            ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
            ...(input.avatar !== undefined ? { avatar: input.avatar } : {}),
            ...boundProjectPatch,
            ...(input.followUpMode !== undefined ? { followUpMode: input.followUpMode } : {}),
            ...(input.paused !== undefined ? { paused: input.paused } : {}),
          });
          if (!updated) throw stewardNotFound(`Steward "${input.stewardId}" not found.`);
          bb.rpc.experimental_invalidate(["stewards:list", stewardTag(updated.id)]);
          bb.realtime.publish(STEWARD_REALTIME_CHANNEL, {
            stewardId: updated.id,
            scopes: ["stewards"],
          });
          return { steward: updated };
        },
      ),

    switchStewardRuntime: async (input, ctx) =>
      withStewardRpcBoundary(
        ctx.experimental_signal,
        (msg) => bb.log.warn(msg),
        "switchStewardRuntime",
        async () =>
          sessionService.switchStewardRuntime({
            ...input,
            signal: ctx.experimental_signal,
          }),
      ),

    deleteSteward: async (input, ctx) =>
      withStewardRpcBoundary(
        ctx.experimental_signal,
        (msg) => bb.log.warn(msg),
        "deleteSteward",
        async () => ({
          deleted: await sessionService.deleteSteward(input.stewardId),
        }),
      ),

    listChats: async (input, ctx) =>
      withStewardRpcBoundary(
        ctx.experimental_signal,
        (msg) => bb.log.warn(msg),
        "listChats",
        async () => {
          requireSteward(input.stewardId);
          return { chats: store.listChats(input.stewardId, input.kind) };
        },
      ),

    createTopicChat: async (input, ctx) =>
      withStewardRpcBoundary(
        ctx.experimental_signal,
        (msg) => bb.log.warn(msg),
        "createTopicChat",
        async () => ({
          chat: await sessionService.createTopicChat({
            stewardId: input.stewardId,
            title: input.title,
            firstMessage: input.firstMessage,
          }),
        }),
      ),

    sendChatMessage: async (input, ctx) =>
      withStewardRpcBoundary(
        ctx.experimental_signal,
        (msg) => bb.log.warn(msg),
        "sendChatMessage",
        async () =>
          sessionService.sendChatMessage({
            stewardId: input.stewardId,
            chatId: input.chatId,
            text: input.text,
            askedBy: input.askedBy,
          }),
      ),

    getHomeFiles: async (input, ctx) =>
      withStewardRpcBoundary(
        ctx.experimental_signal,
        (msg) => bb.log.warn(msg),
        "getHomeFiles",
        async () => {
          const steward = requireSteward(input.stewardId);
          const snapshot = await homeService.getHomeFiles(steward, {
            signal: ctx.experimental_signal,
          });
          return {
            ...snapshot,
            topics: [...snapshot.topics],
            journalMonths: [...snapshot.journalMonths],
            skills: [...snapshot.skills],
          };
        },
      ),

    readHomeFile: async (input, ctx) =>
      withStewardRpcBoundary(
        ctx.experimental_signal,
        (msg) => bb.log.warn(msg),
        "readHomeFile",
        async () => {
          const steward = requireSteward(input.stewardId);
          return homeService.readHomeFile({
            steward,
            relativePath: input.relativePath,
            signal: ctx.experimental_signal,
          });
        },
      ),

    renameChat: async (input, ctx) =>
      withStewardRpcBoundary(
        ctx.experimental_signal,
        (msg) => bb.log.warn(msg),
        "renameChat",
        async () => ({
          chat: await sessionService.renameChat(input),
        }),
      ),

    archiveChat: async (input, ctx) =>
      withStewardRpcBoundary(
        ctx.experimental_signal,
        (msg) => bb.log.warn(msg),
        "archiveChat",
        async () => ({
          chat: await sessionService.archiveChat(input),
        }),
      ),

    saveHomeFile: async (input, ctx) =>
      withStewardRpcBoundary(
        ctx.experimental_signal,
        (msg) => bb.log.warn(msg),
        "saveHomeFile",
        async () => {
          const steward = requireSteward(input.stewardId);
          const saved = await homeService.saveHomeFile({
            steward,
            relPath: input.path,
            content: input.content,
            expectedSha256: input.expectedSha256,
          });
          bb.rpc.experimental_invalidate([stewardHomeTag(steward.id)]);
          bb.realtime.publish(STEWARD_REALTIME_CHANNEL, {
            stewardId: steward.id,
            scopes: ["home"],
          });
          return saved;
        },
      ),

    forgetMemoryFact: async (input, ctx) =>
      withStewardRpcBoundary(
        ctx.experimental_signal,
        (msg) => bb.log.warn(msg),
        "forgetMemoryFact",
        async () => {
          const steward = requireSteward(input.stewardId);
          const outcome = await homeService.forgetMemoryFact({
            steward,
            queryOrLine: input.queryOrLine,
          });
          bb.rpc.experimental_invalidate([stewardHomeTag(steward.id)]);
          bb.realtime.publish(STEWARD_REALTIME_CHANNEL, {
            stewardId: steward.id,
            scopes: ["home"],
          });
          return outcome;
        },
      ),

    listTemplates: async (_input, ctx) =>
      withStewardRpcBoundary(
        ctx.experimental_signal,
        (msg) => bb.log.warn(msg),
        "listTemplates",
        async () => ({
          templates: STEWARD_TEMPLATES.map((tpl) => ({
            ...tpl,
            skills: [...tpl.skills],
          })),
        }),
      ),

    listItems: async (input, ctx) =>
      withStewardRpcBoundary(
        ctx.experimental_signal,
        (msg) => bb.log.warn(msg),
        "listItems",
        async () => ({
          items: itemService.listItems(input.stewardId, {
            state: input.state,
            query: input.query,
            limit: input.limit,
          }),
        }),
      ),

    getItem: async (input, ctx) =>
      withStewardRpcBoundary(
        ctx.experimental_signal,
        (msg) => bb.log.warn(msg),
        "getItem",
        async () => itemService.getItem(input.uid),
      ),

    createItem: async (input, ctx) =>
      withStewardRpcBoundary(
        ctx.experimental_signal,
        (msg) => bb.log.warn(msg),
        "createItem",
        async () => ({
          item: await itemService.createItem({
            ...input,
            actor: "owner",
          }),
        }),
      ),

    updateItem: async (input, ctx) =>
      withStewardRpcBoundary(
        ctx.experimental_signal,
        (msg) => bb.log.warn(msg),
        "updateItem",
        async () => ({
          item: await itemService.updateItem({
            ...input,
            actor: "owner",
          }),
        }),
      ),

    answerItem: async (input, ctx) =>
      withStewardRpcBoundary(
        ctx.experimental_signal,
        (msg) => bb.log.warn(msg),
        "answerItem",
        async () =>
          itemService.answerItem({
            ...input,
            actor: "owner",
          }),
      ),

    commentOnItem: async (input, ctx) =>
      withStewardRpcBoundary(
        ctx.experimental_signal,
        (msg) => bb.log.warn(msg),
        "commentOnItem",
        async () =>
          itemService.commentOnItem({
            ...input,
            actor: "owner",
          }),
      ),

    snoozeItem: async (input, ctx) =>
      withStewardRpcBoundary(
        ctx.experimental_signal,
        (msg) => bb.log.warn(msg),
        "snoozeItem",
        async () => ({
          item: itemService.snoozeItem({
            ...input,
            actor: "owner",
          }),
        }),
      ),

    reassignItem: async (input, ctx) =>
      withStewardRpcBoundary(
        ctx.experimental_signal,
        (msg) => bb.log.warn(msg),
        "reassignItem",
        async () =>
          itemService.reassignItem({
            ...input,
            actor: "owner",
          }),
      ),

    markItemsSeen: async (input, ctx) =>
      withStewardRpcBoundary(
        ctx.experimental_signal,
        (msg) => bb.log.warn(msg),
        "markItemsSeen",
        async () => ({
          updatedCount: itemService.markItemsSeen(input.stewardId, input.itemUids),
        }),
      ),

    listSchedules: async (input, ctx) =>
      withStewardRpcBoundary(
        ctx.experimental_signal,
        (msg) => bb.log.warn(msg),
        "listSchedules",
        async () => ({
          schedules: itemService.listSchedules(input.stewardId, input.kind),
        }),
      ),

    createSchedule: async (input, ctx) =>
      withStewardRpcBoundary(
        ctx.experimental_signal,
        (msg) => bb.log.warn(msg),
        "createSchedule",
        async () => ({
          schedule: itemService.createSchedule(input),
        }),
      ),

    updateSchedule: async (input, ctx) =>
      withStewardRpcBoundary(
        ctx.experimental_signal,
        (msg) => bb.log.warn(msg),
        "updateSchedule",
        async () => ({
          schedule: itemService.updateSchedule(input),
        }),
      ),

    deleteSchedule: async (input, ctx) =>
      withStewardRpcBoundary(
        ctx.experimental_signal,
        (msg) => bb.log.warn(msg),
        "deleteSchedule",
        async () => ({
          deleted: itemService.deleteSchedule(input.scheduleId),
        }),
      ),

    spawnWorker: async (input, ctx) =>
      withStewardRpcBoundary(
        ctx.experimental_signal,
        (msg) => bb.log.warn(msg),
        "spawnWorker",
        async () => {
          const steward = requireSteward(input.stewardId);
          const worker = await workPort.spawnWorker({
            steward,
            title: input.title,
            prompt: input.prompt,
            projectId: input.projectId,
            baseBranch: input.baseBranch,
            itemUid: input.itemUid,
            parentChatId: input.parentChatId,
          });
          return { worker };
        },
      ),

    closeWorker: async (input, ctx) =>
      withStewardRpcBoundary(
        ctx.experimental_signal,
        (msg) => bb.log.warn(msg),
        "closeWorker",
        async () => {
          requireSteward(input.stewardId);
          const worker = await workPort.closeWorker({
            stewardId: input.stewardId,
            workerChatId: input.workerChatId,
          });
          return { worker };
        },
      ),

    triggerScheduleNow: async (input, ctx) =>
      withStewardRpcBoundary(
        ctx.experimental_signal,
        (msg) => bb.log.warn(msg),
        "triggerScheduleNow",
        async () =>
          schedulerService.triggerScheduleNow(input.scheduleId, ctx.experimental_signal),
      ),
  });

  registerStewardTools(bb, {
    store,
    homeService,
    readdGuard,
    itemService,
    workPort,
    spillStore,
    invalidate: (tags) => bb.rpc.experimental_invalidate(tags),
    publish: (channel, payload) => bb.realtime.publish(channel, payload),
  });

  bb.agents.configure((context) => sessionService.configureAgent(context));

  bb.experimental_hooks.on("message.dispatch", (context) => {
    if (context.initiator === "user" && context.senderThreadId === null) {
      sessionService.recordOwnerInputText(context.thread.id, context.input.text);
    }
    return { action: "proceed" };
  });

  bb.events.on("thread.active", ({ thread }) => {
    sessionService.handleThreadActive(thread.id);
  });
  bb.events.on("thread.idle", ({ thread }) => {
    void sessionService.handleThreadIdle(thread.id).catch((error) => {
      bb.log.warn(
        `[steward] thread.idle handler failed for ${thread.id}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    });
  });
  bb.events.on("thread.failed", ({ thread }) => {
    sessionService.handleThreadFailed(thread.id);
  });
  bb.events.on("thread.archived", ({ thread }) => {
    sessionService.handleThreadArchived(thread.id);
  });
  bb.events.on("thread.deleted", ({ thread }) => {
    sessionService.handleThreadDeleted(thread.id);
  });

  bb.background.service("steward-runtime", {
    start: (signal) => sessionService.startRuntimeService(signal),
  });

  bb.background.service("steward-scheduler", {
    start: (signal) => schedulerService.start(signal),
  });

  bb.cli.register(
    createStewardCli({
      store,
      itemService,
      homeService,
      ensureHomeChat: (steward) => sessionService.ensureHomeChat(steward),
      invalidate: (tags) => bb.rpc.experimental_invalidate(tags),
      publish: (channel, payload) => bb.realtime.publish(channel, payload),
      onStewardCreated: (steward) => {
        bb.rpc.experimental_invalidate([
          "stewards:list",
          stewardTag(steward.id),
          stewardChatsTag(steward.id),
          stewardHomeTag(steward.id),
        ]);
        bb.realtime.publish(STEWARD_REALTIME_CHANNEL, {
          stewardId: steward.id,
          scopes: ["stewards", "chats", "home"],
        });
      },
    }),
  );

  bb.onDispose(() => {
    disposeController.abort(new Error("steward plugin disposed"));
  });
}
