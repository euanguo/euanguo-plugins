import { mkdtempSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  applyLegacyAvatarPatch,
  buildLegacyAvatarSpec,
  validateStewardAvatarSpec,
} from "./lib/domain/avatar.ts";
import { synthesizeBlueprint } from "./lib/domain/blueprint.ts";
import { slugifyStewardName } from "./lib/domain/memory.ts";
import {
  findStewardTemplate,
  STEWARD_STARTER_TEAMS,
  STEWARD_TEMPLATES,
} from "./lib/domain/templates.ts";
import {
  STEWARD_REALTIME_CHANNEL,
  type StewardAvatarSpec,
} from "./lib/domain/types.ts";
import { createStewardCli } from "./server/cli.ts";
import {
  stewardChatsTag,
  stewardHomeTag,
  stewardRpcContract,
  stewardTag,
} from "./server/contract.ts";
import { createStewardStore, STEWARD_MIGRATIONS } from "./server/db.ts";
import { createStewardChannelStore } from "./server/channels/channel-store.ts";
import { createChannelProjectionGate } from "./server/channels/channel-projection-gate.ts";
import { createStewardChannelService } from "./server/channels/channel-service.ts";
import { createStewardConsoleService } from "./server/console-service.ts";
import { createStewardItemService } from "./server/items/item-service.ts";
import { createStewardSettingsService } from "./server/settings-service.ts";
import { createSdkFilePort } from "./server/steward-home/file-port.ts";
import { MemoryReaddGuard } from "./server/steward-home/readd-guard.ts";
import { createProviderPermissionResolver } from "./server/provider-permission.ts";
import { createStewardHomeService } from "./server/steward-home/steward-home.ts";
import {
  stewardInvalid,
  stewardNotFound,
  withStewardRpcBoundary,
} from "./server/rpc-errors.ts";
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
  const resolvePermissionMode = createProviderPermissionResolver(
    bb.sdk?.providers,
  );
  const channelStore = createStewardChannelStore(db);
  const projectionGate = createChannelProjectionGate();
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
    channelStore,
    channelProjectionGate: projectionGate,
    threads: bb.sdk.threads,
    invalidate: (tags) => bb.rpc.experimental_invalidate(tags),
    publish: (channel, payload) => bb.realtime.publish(channel, payload),
    warn: (message) => bb.log.warn(message),
    disposeSignal: disposeController.signal,
    resolvePermissionMode,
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

  const channelService = createStewardChannelService({
    pluginId: bb.pluginId,
    store,
    channelStore,
    itemService,
    threads: bb.sdk.threads,
    projectionGate,
    invalidate: (tags) => bb.rpc.experimental_invalidate(tags),
    publish: (channel, payload) => bb.realtime.publish(channel, payload),
    warn: (message) => bb.log.warn(message),
    disposeSignal: disposeController.signal,
    resolvePermissionMode,
  });
  sessionService.setChannelLifecycle(channelService);

  const workerRunner = createStewardWorkerRunner({
    pluginId: bb.pluginId,
    store,
    projects: bb.sdk.projects,
    environments: bb.sdk.environments,
    threads: bb.sdk.threads,
    spawnGate: sessionService,
    warn: (message) => bb.log.warn(message),
    disposeSignal: disposeController.signal,
    resolvePermissionMode,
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

  const settingsService = createStewardSettingsService({ store });
  const consoleService = createStewardConsoleService({
    store,
    channelStore,
    hostsFetcher: () => bb.sdk.hosts.list(),
    primaryHostFetcher: async () => {
      try {
        const config = await bb.sdk.system.config();
        return config.primaryHostId ?? null;
      } catch {
        return null;
      }
    },
    usageFetcher: async () => {
      const system = bb.sdk.system as typeof bb.sdk.system & {
        usageLimits?: () => Promise<unknown>;
      };
      if (typeof system.usageLimits !== "function") {
        throw new Error("usage_unavailable");
      }
      return system.usageLimits();
    },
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
            const rawAvatarInput =
              input.avatarSpec ??
              input.avatar ??
              template?.avatar ??
              buildLegacyAvatarSpec(input.avatarSymbol, input.avatarColor) ??
              {};
            const validatedAvatar = validateStewardAvatarSpec(rawAvatarInput);
            if (!validatedAvatar.ok) {
              throw stewardInvalid(validatedAvatar.message);
            }
            const avatar = validatedAvatar.spec;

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
              soulMarkdown: input.soulMarkdown,
              memoryMarkdown: input.memoryMarkdown,
              signal: ctx.experimental_signal,
            });

            try {
              const permissionMode = await resolvePermissionMode(
                input.providerId,
                input.permissionMode ?? "auto",
              );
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
                permissionMode,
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
          const currentSteward = requireSteward(input.stewardId);
          let validatedAvatar: StewardAvatarSpec | undefined;
          const explicitAvatar = input.avatarSpec ?? input.avatar;
          if (explicitAvatar !== undefined) {
            const validated = validateStewardAvatarSpec(explicitAvatar);
            if (!validated.ok) throw stewardInvalid(validated.message);
            validatedAvatar = validated.spec;
          } else if (input.avatarSymbol !== undefined || input.avatarColor !== undefined) {
            const validated = applyLegacyAvatarPatch(currentSteward.avatar, {
              ...(input.avatarSymbol !== undefined
                ? { avatarSymbol: input.avatarSymbol }
                : {}),
              ...(input.avatarColor !== undefined
                ? { avatarColor: input.avatarColor }
                : {}),
            });
            if (!validated.ok) throw stewardInvalid(validated.message);
            validatedAvatar = validated.spec;
          }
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
          const compatiblePermissionMode = await resolvePermissionMode(
            currentSteward.providerId,
            currentSteward.permissionMode,
          );
          const updated = store.updateSteward(input.stewardId, {
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.tagline !== undefined ? { tagline: input.tagline } : {}),
            ...(input.folderName !== undefined ? { folderName: input.folderName } : {}),
            ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
            ...(validatedAvatar !== undefined ? { avatar: validatedAvatar } : {}),
            ...boundProjectPatch,
            ...(input.followUpMode !== undefined ? { followUpMode: input.followUpMode } : {}),
            ...(input.paused !== undefined ? { paused: input.paused } : {}),
            permissionMode: compatiblePermissionMode,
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
          starterTeams: STEWARD_STARTER_TEAMS.map((team) => ({
            ...team,
            members: team.members.map((member) => ({
              ...member,
              skills: [...member.skills],
            })),
          })),
        }),
      ),

    listStarterTeams: async (_input, ctx) =>
      withStewardRpcBoundary(
        ctx.experimental_signal,
        (msg) => bb.log.warn(msg),
        "listStarterTeams",
        async () => ({
          starterTeams: STEWARD_STARTER_TEAMS.map((team) => ({
            ...team,
            members: team.members.map((member) => ({
              ...member,
              skills: [...member.skills],
            })),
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
            channelId: input.channelId,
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

    getSettings: async (_input, ctx) =>
      withStewardRpcBoundary(
        ctx.experimental_signal,
        (msg) => bb.log.warn(msg),
        "getSettings",
        async () => ({ settings: settingsService.getSettings() }),
      ),

    updateSettings: async (input, ctx) =>
      withStewardRpcBoundary(
        ctx.experimental_signal,
        (msg) => bb.log.warn(msg),
        "updateSettings",
        async () => {
          const settings = settingsService.updateSettings(input);
          bb.rpc.experimental_invalidate(["steward:settings", "console:overview"]);
          bb.realtime.publish(STEWARD_REALTIME_CHANNEL, { scopes: ["settings"] });
          return { settings };
        },
      ),

    getGlobalInbox: async (input, ctx) =>
      withStewardRpcBoundary(
        ctx.experimental_signal,
        (msg) => bb.log.warn(msg),
        "getGlobalInbox",
        async () => settingsService.getGlobalInbox(input),
      ),

    listAllSchedules: async (_input, ctx) =>
      withStewardRpcBoundary(
        ctx.experimental_signal,
        (msg) => bb.log.warn(msg),
        "listAllSchedules",
        async () => ({ schedules: settingsService.listAllSchedules() }),
      ),

    getConsoleOverview: async (input, ctx) =>
      withStewardRpcBoundary(
        ctx.experimental_signal,
        (msg) => bb.log.warn(msg),
        "getConsoleOverview",
        async () => consoleService.getConsoleOverview(input),
      ),

    synthesizeBlueprint: async (input, ctx) =>
      withStewardRpcBoundary(
        ctx.experimental_signal,
        (msg) => bb.log.warn(msg),
        "synthesizeBlueprint",
        async () => synthesizeBlueprint(input.prompt, store.getSettings().locale),
      ),

    listChannels: async (_input, ctx) =>
      withStewardRpcBoundary(
        ctx.experimental_signal,
        (msg) => bb.log.warn(msg),
        "listChannels",
        async () => ({ channels: channelService.listChannels() }),
      ),

    getChannel: async (input, ctx) =>
      withStewardRpcBoundary(
        ctx.experimental_signal,
        (msg) => bb.log.warn(msg),
        "getChannel",
        async () => ({ channel: channelService.getChannel(input.channelId) }),
      ),

    createChannel: async (input, ctx) =>
      withStewardRpcBoundary(
        ctx.experimental_signal,
        (msg) => bb.log.warn(msg),
        "createChannel",
        async () => ({ channel: channelService.createChannel(input) }),
      ),

    updateChannel: async (input, ctx) =>
      withStewardRpcBoundary(
        ctx.experimental_signal,
        (msg) => bb.log.warn(msg),
        "updateChannel",
        async () => ({ channel: await channelService.updateChannel(input) }),
      ),

    deleteChannel: async (input, ctx) =>
      withStewardRpcBoundary(
        ctx.experimental_signal,
        (msg) => bb.log.warn(msg),
        "deleteChannel",
        async () => ({ deleted: await channelService.deleteChannel(input.channelId) }),
      ),

    postChannelMessage: async (input, ctx) =>
      withStewardRpcBoundary(
        ctx.experimental_signal,
        (msg) => bb.log.warn(msg),
        "postChannelMessage",
        async () => channelService.postChannelMessage(input),
      ),

    stopChannelRun: async (input, ctx) =>
      withStewardRpcBoundary(
        ctx.experimental_signal,
        (msg) => bb.log.warn(msg),
        "stopChannelRun",
        async () => channelService.stopChannelRun(input),
      ),

    forwardMessageToChannel: async (input, ctx) =>
      withStewardRpcBoundary(
        ctx.experimental_signal,
        (msg) => bb.log.warn(msg),
        "forwardMessageToChannel",
        async () => channelService.forwardMessageToChannel(input),
      ),

    createChannelHandoffItem: async (input, ctx) =>
      withStewardRpcBoundary(
        ctx.experimental_signal,
        (msg) => bb.log.warn(msg),
        "createChannelHandoffItem",
        async () => channelService.createChannelHandoffItem(input),
      ),
  });

  registerStewardTools(bb, {
    store,
    channelStore,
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
  bb.events.on("thread.idle", ({ thread, lastAssistantText }) => {
    void sessionService.handleThreadIdle(thread.id, lastAssistantText).catch((error) => {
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
      resolvePermissionMode,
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

  // Serve @dotcraft/avatar's 175 KB stylesheet on demand instead of bundling
  // its 400+ @keyframes and 1000+ .dca-* selectors into global dist/app.css.
  let cachedAvatarCss: string | null = null;
  const readAvatarCss = (): string | null => {
    if (cachedAvatarCss !== null) return cachedAvatarCss;
    const candidates: string[] = [];
    try {
      const req = createRequire(import.meta.url);
      candidates.push(req.resolve("@dotcraft/avatar/styles.css"));
    } catch {
      // Fallback to package-relative location when bundled.
    }
    const baseDir = path.dirname(fileURLToPath(import.meta.url));
    candidates.push(
      path.resolve(baseDir, "../node_modules/@dotcraft/avatar/dist/styles.css"),
      path.resolve(baseDir, "./node_modules/@dotcraft/avatar/dist/styles.css"),
    );
    for (const candidate of candidates) {
      try {
        cachedAvatarCss = readFileSync(candidate, "utf8");
        return cachedAvatarCss;
      } catch {
        // Try next candidate.
      }
    }
    return null;
  };
  bb.http.route("GET", "/dotcraft-avatar.css", () => {
    const css = readAvatarCss();
    if (css === null) {
      return new Response("/* @dotcraft/avatar stylesheet not found */", {
        status: 404,
        headers: { "content-type": "text/css; charset=utf-8" },
      });
    }
    return new Response(css, {
      status: 200,
      headers: {
        "content-type": "text/css; charset=utf-8",
        "cache-control": "public, max-age=86400",
      },
    });
  });

  bb.onDispose(() => {
    disposeController.abort(new Error("steward plugin disposed"));
  });
}
