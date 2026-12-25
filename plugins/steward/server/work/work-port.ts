import {
  parseStrictHttpUrl,
  STEWARD_REALTIME_CHANNEL,
  type StewardChatRecord,
  type StewardRecord,
  type StewardScheduleRecord,
} from "../../lib/domain/types.ts";
import { stewardChatsTag, stewardSchedulesTag, stewardTag } from "../contract.ts";
import type { StewardStore } from "../db.ts";
import { stewardInvalid, stewardNotFound } from "../rpc-errors.ts";

export interface SpawnWorkerArgs {
  readonly steward: StewardRecord;
  readonly workerChat: StewardChatRecord;
  readonly prompt: string;
  readonly projectId: string | null;
  readonly baseBranch?: string;
  readonly onSpawned?: (info: {
    readonly threadId: string;
    readonly worktreeEnvId?: string | null;
  }) => void;
}

export interface StewardWorkerRunner {
  validateSpawn?(args: {
    readonly steward: StewardRecord;
    readonly projectId: string | null;
    readonly signal?: AbortSignal;
  }): Promise<void>;
  spawnWorker?(args: SpawnWorkerArgs): Promise<{
    readonly threadId?: string | null;
    readonly worktreeEnvId?: string | null;
    readonly branchName?: string | null;
  }>;
  steerWorker?(args: {
    readonly workerChat: StewardChatRecord;
    readonly steward?: StewardRecord;
    readonly prompt: string;
  }): Promise<void>;
  closeWorker?(args: { readonly workerChat: StewardChatRecord }): Promise<void>;
}

export interface StewardWorkPort {
  listWorkers(stewardId: string): StewardChatRecord[];
  getWorker(stewardId: string, workerChatId: string): StewardChatRecord;
  spawnWorker(args: {
    readonly steward: StewardRecord;
    readonly title: string;
    readonly prompt: string;
    readonly projectId?: string | null;
    readonly baseBranch?: string;
    readonly itemUid?: string | null;
    readonly parentChatId?: string | null;
  }): Promise<StewardChatRecord>;
  steerWorker(args: {
    readonly stewardId: string;
    readonly workerChatId: string;
    readonly prompt: string;
  }): Promise<StewardChatRecord>;
  watchPr(args: {
    readonly steward: StewardRecord;
    readonly prUrl: string;
    readonly workerChatId?: string | null;
    readonly itemUid?: string | null;
    readonly prompt?: string;
  }): StewardScheduleRecord;
  closeWorker(args: {
    readonly stewardId: string;
    readonly workerChatId: string;
  }): Promise<StewardChatRecord>;
}

export function createStewardWorkPort(deps: {
  readonly store: StewardStore;
  readonly runner?: StewardWorkerRunner;
  readonly invalidate?: (tags: readonly string[]) => void;
  readonly publish?: (channel: string, payload: unknown) => void;
  readonly now?: () => number;
}): StewardWorkPort {
  const now = deps.now ?? (() => Date.now());

  const notifyChats = (stewardId: string) => {
    deps.invalidate?.([stewardTag(stewardId), stewardChatsTag(stewardId)]);
    deps.publish?.(STEWARD_REALTIME_CHANNEL, { stewardId, scopes: ["chats"] });
  };

  const notifySchedules = (stewardId: string) => {
    deps.invalidate?.([stewardTag(stewardId), stewardSchedulesTag(stewardId)]);
    deps.publish?.(STEWARD_REALTIME_CHANNEL, { stewardId, scopes: ["schedules"] });
  };

  const getWorker = (stewardId: string, workerChatId: string): StewardChatRecord => {
    const chat = deps.store.getChat(workerChatId);
    if (!chat || chat.stewardId !== stewardId || chat.kind !== "worker") {
      throw stewardNotFound(`Worker chat "${workerChatId}" not found for steward.`);
    }
    return chat;
  };

  return {
    listWorkers: (stewardId) => deps.store.listChats(stewardId, "worker"),

    getWorker,

    spawnWorker: async (args) => {
      const title = args.title.trim();
      if (!title) throw stewardInvalid("Worker title cannot be empty.");
      if (!args.prompt.trim()) throw stewardInvalid("Worker prompt cannot be empty.");
      if (args.itemUid) {
        const item = deps.store.getItem(args.itemUid);
        if (!item || item.stewardId !== args.steward.id) {
          throw stewardNotFound(`Item "${args.itemUid}" not found for steward.`);
        }
      }

      const projectId = args.projectId?.trim() || args.steward.boundProjectId || null;
      if (deps.runner?.validateSpawn) {
        await deps.runner.validateSpawn({
          steward: args.steward,
          projectId,
        });
      }

      let chat = deps.store.insertChat({
        stewardId: args.steward.id,
        kind: "worker",
        title,
        parentChatId: args.parentChatId ?? deps.store.getHomeChat(args.steward.id)?.id ?? null,
        projectId,
        itemUid: args.itemUid ?? null,
        branchName: args.baseBranch?.trim() || null,
        status: deps.runner?.spawnWorker ? "active" : "idle",
        isOwnerOnly: false,
        lastActiveAt: now(),
      });

      if (deps.runner?.spawnWorker) {
        try {
          const spawned = await deps.runner.spawnWorker({
            steward: args.steward,
            workerChat: chat,
            prompt: args.prompt.trim(),
            projectId,
            baseBranch: args.baseBranch,
            onSpawned: ({ threadId, worktreeEnvId }) => {
              // Synchronously commit threadId before any post-spawn await.
              chat =
                deps.store.updateChat(chat.id, {
                  threadId,
                  ...(worktreeEnvId !== undefined ? { worktreeEnvId } : {}),
                  status: "active",
                  lastActiveAt: now(),
                }) ?? chat;
            },
          });
          chat =
            deps.store.updateChat(chat.id, {
              ...(spawned.threadId !== undefined ? { threadId: spawned.threadId } : {}),
              ...(spawned.worktreeEnvId !== undefined ? { worktreeEnvId: spawned.worktreeEnvId } : {}),
              ...(spawned.branchName !== undefined ? { branchName: spawned.branchName } : {}),
              status: "active",
              lastActiveAt: now(),
            }) ?? chat;
        } catch (error) {
          deps.store.updateChat(chat.id, { status: "error", lastActiveAt: now() });
          notifyChats(args.steward.id);
          throw error;
        }
      }

      notifyChats(args.steward.id);
      return chat;
    },

    steerWorker: async (args) => {
      const worker = getWorker(args.stewardId, args.workerChatId);
      if (!args.prompt.trim()) throw stewardInvalid("Steer prompt cannot be empty.");
      if (worker.status === "archived") {
        throw stewardInvalid(`Worker "${worker.id}" is already closed.`);
      }
      if (deps.runner?.steerWorker) {
        const steward = deps.store.getSteward(args.stewardId) ?? undefined;
        await deps.runner.steerWorker({ workerChat: worker, steward, prompt: args.prompt.trim() });
      }
      const updated =
        deps.store.updateChat(worker.id, {
          status: deps.runner?.steerWorker ? "active" : worker.status,
          lastActiveAt: now(),
        }) ?? worker;
      notifyChats(args.stewardId);
      return updated;
    },

    watchPr: (args) => {
      const prUrl = parseStrictHttpUrl(args.prUrl);
      if (!prUrl) {
        throw stewardInvalid("prUrl must be a valid http(s) URL without whitespace.");
      }
      // Validate ownership of both itemUid and workerChatId BEFORE mutating anything.
      const worker = args.workerChatId
        ? getWorker(args.steward.id, args.workerChatId)
        : null;
      if (args.itemUid) {
        const item = deps.store.getItem(args.itemUid);
        if (!item || item.stewardId !== args.steward.id) {
          throw stewardNotFound(`Item "${args.itemUid}" not found for steward.`);
        }
      }
      if (worker) {
        deps.store.updateChat(worker.id, { prUrl, lastActiveAt: now() });
        notifyChats(args.steward.id);
      }

      const schedule = deps.store.insertSchedule({
        stewardId: args.steward.id,
        kind: "watch_pr",
        name: `PR watch: ${prUrl.replace(/^https?:\/\//i, "").slice(0, 64)}`,
        prompt: args.prompt?.trim() || `Watch PR ${prUrl} for CI, review comments, and merge readiness.`,
        itemUid: args.itemUid ?? null,
        runningChatId: args.workerChatId ?? null,
        eventSpec: { prUrl },
        enabled: true,
        state: { prUrl, phase: "watching" },
      });
      notifySchedules(args.steward.id);
      return schedule;
    },

    closeWorker: async (args) => {
      const worker = getWorker(args.stewardId, args.workerChatId);
      const watchSchedules = deps.store.listSchedules(args.stewardId, "watch_pr");
      let disabledAnySchedule = false;
      for (const schedule of watchSchedules) {
        if (!schedule.enabled) continue;
        const schedulePrUrl =
          typeof schedule.state.prUrl === "string"
            ? schedule.state.prUrl
            : typeof schedule.eventSpec?.prUrl === "string"
              ? schedule.eventSpec.prUrl
              : null;
        const matchesWorkerChat =
          schedule.runningChatId === worker.id ||
          schedule.state.workerChatId === worker.id;
        const explicitOwnerWorkerId =
          typeof schedule.state.workerChatId === "string" && schedule.state.workerChatId.trim()
            ? schedule.state.workerChatId.trim()
            : schedule.runningChatId;
        const explicitOwnerWorker =
          explicitOwnerWorkerId && explicitOwnerWorkerId !== worker.id
            ? deps.store.getChat(explicitOwnerWorkerId)
            : null;
        const ownedByAnotherLiveWorker = Boolean(
          explicitOwnerWorker &&
            explicitOwnerWorker.stewardId === args.stewardId &&
            explicitOwnerWorker.kind === "worker" &&
            explicitOwnerWorker.status !== "archived",
        );
        const matchesPr =
          !ownedByAnotherLiveWorker &&
          Boolean(worker.prUrl && schedulePrUrl === worker.prUrl);
        if (!matchesWorkerChat && !matchesPr) continue;
        deps.store.updateSchedule(schedule.id, {
          enabled: false,
          nextRunAt: null,
          lastStatus: "worker_closed",
        });
        disabledAnySchedule = true;
      }
      if (disabledAnySchedule) {
        notifySchedules(args.stewardId);
      }

      if (deps.runner?.closeWorker) {
        await deps.runner.closeWorker({ workerChat: worker });
      }
      const closed =
        deps.store.updateChat(worker.id, {
          status: "archived",
          lastActiveAt: now(),
        }) ?? worker;
      notifyChats(args.stewardId);
      return closed;
    },
  };
}
