import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { slugifyStewardName } from "./lib/domain/memory.ts";
import { findStewardTemplate, STEWARD_TEMPLATES } from "./lib/domain/templates.ts";
import { STEWARD_REALTIME_CHANNEL } from "./lib/domain/types.ts";
import {
  stewardChatsTag,
  stewardHomeTag,
  stewardRpcContract,
  stewardTag,
} from "./server/contract.ts";
import { createStewardStore, STEWARD_MIGRATIONS } from "./server/db.ts";
import { createSdkFilePort } from "./server/steward-home/file-port.ts";
import { MemoryReaddGuard } from "./server/steward-home/readd-guard.ts";
import { createStewardHomeService } from "./server/steward-home/steward-home.ts";
import { stewardNotFound, withStewardRpcBoundary } from "./server/rpc-errors.ts";
import { createStewardSessionService } from "./server/sessions/session-service.ts";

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
    store,
    homeService,
    readdGuard,
    threads: bb.sdk.threads,
    invalidate: (tags) => bb.rpc.experimental_invalidate(tags),
    publish: (channel, payload) => bb.realtime.publish(channel, payload),
    warn: (message) => bb.log.warn(message),
    disposeSignal: disposeController.signal,
  });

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
          const updated = store.updateSteward(input.stewardId, {
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.tagline !== undefined ? { tagline: input.tagline } : {}),
            ...(input.folderName !== undefined ? { folderName: input.folderName } : {}),
            ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
            ...(input.avatar !== undefined ? { avatar: input.avatar } : {}),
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
  });

  bb.agents.configure((context) => sessionService.configureAgent(context));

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
  bb.events.on("thread.deleted", ({ thread }) => {
    sessionService.handleThreadDeleted(thread.id);
  });

  bb.background.service("steward-runtime", {
    start: (signal) => sessionService.startRuntimeService(signal),
  });

  bb.cli.register({
    name: "steward",
    summary: "Inspect autonomous file-backed stewards in BB",
    commands: [
      {
        name: "status",
        summary: "List configured stewards and their active counts",
        usage: "bb steward status [--json]",
      },
    ],
    run(argv) {
      const stewards = store.listStewards();
      const rows = stewards.map((steward) => ({
        id: steward.id,
        slug: steward.slug,
        name: steward.name,
        provider: steward.providerId,
        model: steward.model,
        firstRunState: steward.firstRunState,
        paused: steward.paused,
        now: store.summarizeNow(steward.id),
      }));
      if (argv.includes("--json")) {
        return {
          exitCode: 0,
          stdout: JSON.stringify({ stewards: rows }),
          stderr: "",
        };
      }
      if (rows.length === 0) {
        return {
          exitCode: 0,
          stdout: "stewards: none configured",
          stderr: "",
        };
      }
      return {
        exitCode: 0,
        stdout: [
          `stewards (${rows.length}):`,
          ...rows.map(
            (row) =>
              `  ${row.slug} | ${row.provider}/${row.model} | first_run=${row.firstRunState} | ${row.now.headline}`,
          ),
        ].join("\n"),
        stderr: "",
      };
    },
  });

  bb.onDispose(() => {
    disposeController.abort(new Error("steward plugin disposed"));
  });
}
