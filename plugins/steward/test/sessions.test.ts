import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import type { PluginAgentConfigurationContext } from "@get-bb/plugin-sdk";
import { STEWARD_IDLE_REAP_MS } from "../lib/domain/types.ts";
import {
  createStewardStore,
  type SqlDatabaseLike,
  STEWARD_MIGRATIONS,
} from "../server/db.ts";
import { createInMemoryFilePort } from "../server/steward-home/file-port.ts";
import { MemoryReaddGuard } from "../server/steward-home/readd-guard.ts";
import { createStewardHomeService } from "../server/steward-home/steward-home.ts";
import { createStewardSessionService } from "../server/sessions/session-service.ts";

function createTestDb() {
  const raw = new DatabaseSync(":memory:");
  raw.exec("PRAGMA foreign_keys = ON;");
  for (const sql of STEWARD_MIGRATIONS) {
    raw.exec(sql);
  }
  const db: SqlDatabaseLike = {
    prepare(sql: string) {
      const stmt = raw.prepare(sql);
      return {
        get: (...params: unknown[]) => stmt.get(...(params as never[])),
        all: (...params: unknown[]) => stmt.all(...(params as never[])),
        run: (...params: unknown[]) => stmt.run(...(params as never[])),
      };
    },
    exec(sql: string) {
      raw.exec(sql);
    },
  };
  return { raw, db };
}

function makeAgentContext(args: {
  threadId?: string;
  pluginMetadata: Record<string, unknown>;
  origin?: { kind: "fork" | null; pluginId: string | null };
}): PluginAgentConfigurationContext {
  return {
    pluginMetadata: args.pluginMetadata as PluginAgentConfigurationContext["pluginMetadata"],
    origin: args.origin ?? { kind: null, pluginId: "steward" },
    thread: {
      id: args.threadId ?? "thr_sample0001",
      title: "Sample",
      parentThreadId: null,
      sourceThreadId: null,
    },
    project: {
      id: "proj_personal_01",
      kind: "personal",
      name: "Personal",
      gitRemoteUrl: null,
    },
  } as PluginAgentConfigurationContext;
}

function createHarness(initialNow = 1_760_000_000_000) {
  let clock = initialNow;
  const { raw, db } = createTestDb();
  const store = createStewardStore(db, () => clock);
  const filePort = createInMemoryFilePort();
  const readdGuard = new MemoryReaddGuard(() => clock, {
    load: (id) => store.getForgottenMemories(id),
    save: (id, entries) => store.setForgottenMemories(id, entries),
  });

  const spawnCalls: Array<Record<string, unknown>> = [];
  const sendCalls: Array<Record<string, unknown>> = [];
  const updateCalls: Array<Record<string, unknown>> = [];
  const stopCalls: string[] = [];
  const archiveCalls: string[] = [];
  const envCreateCalls: Array<Record<string, unknown>> = [];
  const envDeleteCalls: string[] = [];
  const invalidations: string[][] = [];
  const removedMetaCalls: Array<{ threadId: string; remove: string[] }> = [];
  let failNextSpawn = false;
  let spawnHook: ((args: Record<string, unknown>) => Promise<void>) | null = null;
  let metadataHook: ((threadId: string) => Promise<void>) | null = null;
  let threadCounter = 0;
  let envCounter = 1;

  const homeService = createStewardHomeService({
    projects: {
      list: async () => [
        { id: "proj_personal_01", name: "Personal", kind: "personal", gitRemoteUrl: null, createdAt: 1, updatedAt: 1 },
      ] as never,
    },
    environments: {
      experimental_create: async (args) => {
        envCreateCalls.push(args as unknown as Record<string, unknown>);
        envCounter += 1;
        return {
          id: `env_host_${envCounter}`,
          projectId: args.projectId,
          hostId: args.hostId ?? "host_remote",
          path: `/Users/example/stewards/migrated-${envCounter}`,
          status: "ready",
        } as never;
      },
      delete: async ({ environmentId }) => {
        envDeleteCalls.push(environmentId);
        return { ok: true, progress: "complete" };
      },
    },
    filePort,
    readdGuard,
  });

  const sessionService = createStewardSessionService({
    store,
    homeService,
    readdGuard,
    threads: {
      spawn: async (args) => {
        const record = args as unknown as Record<string, unknown>;
        spawnCalls.push(record);
        if (spawnHook) await spawnHook(record);
        if (failNextSpawn) {
          failNextSpawn = false;
          throw new Error("spawn unavailable");
        }
        threadCounter += 1;
        return { id: `thr_sample000${threadCounter}` } as never;
      },
      send: async (args) => {
        sendCalls.push(args as unknown as Record<string, unknown>);
        return { ok: true, delivery: "sent", messageSequence: 2 } as never;
      },
      update: async (args) => {
        updateCalls.push(args as unknown as Record<string, unknown>);
        return { id: args.threadId } as never;
      },
      updatePluginMetadata: async ({ threadId, remove }) => {
        removedMetaCalls.push({ threadId, remove: remove ?? [] });
        if (metadataHook) await metadataHook(threadId);
        return {} as never;
      },
      stop: async ({ threadId }) => {
        stopCalls.push(threadId);
        return { ok: true, status: "idle" } as never;
      },
      archive: async ({ threadId }) => {
        archiveCalls.push(threadId);
        return { ok: true } as never;
      },
      output: async ({ threadId }) => ({
        output: `Summary from ${threadId}: triaged PR #12 and waiting on CI.`,
      }),
    },
    invalidate: (tags) => invalidations.push([...tags]),
    now: () => clock,
  });

  const seedSteward = async () => {
    const steward = store.insertSteward({
      slug: "chief-of-staff",
      name: "Chief of Staff",
      tagline: "Coordinates daily priorities.",
      hostId: "host_local",
      homeEnvironmentId: "env_primary",
      homePath: "/Users/example/stewards/chief-of-staff",
      projectId: "proj_personal_01",
      providerId: "pi",
      model: "model-alpha",
      reasoningLevel: "high",
      serviceTier: "standard",
      permissionMode: "auto",
      followUpMode: "steer",
      firstRunState: "pending",
    });
    await homeService.saveHomeFile({
      steward,
      relPath: "MEMORY.md",
      content: "# MEMORY\n- Owner prefers short status digests.\n",
      expectedSha256: null,
    });
    const homeChat = sessionService.ensureHomeChat(steward);
    return { steward, homeChat };
  };

  return {
    raw,
    store,
    filePort,
    readdGuard,
    homeService,
    sessionService,
    spawnCalls,
    sendCalls,
    updateCalls,
    stopCalls,
    archiveCalls,
    envCreateCalls,
    envDeleteCalls,
    invalidations,
    removedMetaCalls,
    seedSteward,
    setFailNextSpawn: (val: boolean) => {
      failNextSpawn = val;
    },
    setSpawnHook: (fn: ((args: Record<string, unknown>) => Promise<void>) | null) => {
      spawnHook = fn;
    },
    setMetadataHook: (fn: ((threadId: string) => Promise<void>) | null) => {
      metadataHook = fn;
    },
    advanceClock: (ms: number) => {
      clock += ms;
    },
    getClock: () => clock,
  };
}

describe("Steward sessions, auth hardening, locks, runtime switching, schema constraints, and idle reaper", () => {
  it("enforces partial unique indexes for non-null thread_id and single home chat per steward", async () => {
    const h = createHarness();
    const { steward } = await h.seedSteward();

    assert.throws(() => {
      h.store.insertChat({
        stewardId: steward.id,
        kind: "home",
        title: "Duplicate home",
      });
    });

    const t1 = h.store.insertChat({
      stewardId: steward.id,
      kind: "topic",
      title: "Topic 1",
      threadId: "thr_sample9001",
    });
    assert.ok(t1.id);
    assert.throws(() => {
      h.store.insertChat({
        stewardId: steward.id,
        kind: "topic",
        title: "Topic 2",
        threadId: "thr_sample9001",
      });
    });

    h.raw.close();
  });

  it("blocks spoofed pluginMetadata, fork origins, missing spawnNonce, and cross-steward bindings", async () => {
    const h = createHarness();
    const { steward, homeChat } = await h.seedSteward();
    const otherSteward = h.store.insertSteward({
      slug: "other",
      name: "Other",
      providerId: "pi",
      model: "model-alpha",
    });

    // Wrong origin.pluginId
    assert.deepEqual(
      h.sessionService.configureAgent(
        makeAgentContext({
          pluginMetadata: { stewardId: steward.id },
          origin: { kind: null, pluginId: "other-plugin" },
        }),
      ),
      { tools: [], skills: [] },
    );
    // Fork origin
    assert.deepEqual(
      h.sessionService.configureAgent(
        makeAgentContext({
          pluginMetadata: { stewardId: steward.id },
          origin: { kind: "fork", pluginId: "steward" },
        }),
      ),
      { tools: [], skills: [] },
    );
    // Unbound thread without spawnNonce
    assert.deepEqual(
      h.sessionService.configureAgent(
        makeAgentContext({
          threadId: "thr_spoofed0001",
          pluginMetadata: { stewardId: steward.id, chatId: homeChat.id },
        }),
      ),
      { tools: [], skills: [] },
    );

    // Legitimate initial spawn pass verifies spawnNonce and strips it afterwards.
    let spawnConfigInstructions: string | undefined;
    h.setSpawnHook(async (args) => {
      const meta = args.pluginMetadata as Record<string, unknown>;
      const cfg = h.sessionService.configureAgent(
        makeAgentContext({
          threadId: "thr_sample0001",
          pluginMetadata: meta,
          origin: { kind: null, pluginId: "steward" },
        }),
      );
      spawnConfigInstructions = cfg.instructions;
    });
    const sent = await h.sessionService.sendChatMessage({
      stewardId: steward.id,
      chatId: homeChat.id,
      text: "Hello steward",
    });
    h.setSpawnHook(null);
    assert.ok(spawnConfigInstructions?.includes("<first-run>"));
    assert.ok(spawnConfigInstructions?.includes('<steward-memory-data trust="reference-only">'));
    assert.deepEqual(h.removedMetaCalls[0]?.remove, ["spawnNonce"]);

    // Cross-steward metadata on bound thread fails closed.
    assert.deepEqual(
      h.sessionService.configureAgent(
        makeAgentContext({
          threadId: sent.threadId,
          pluginMetadata: { stewardId: otherSteward.id },
        }),
      ),
      { tools: [], skills: [] },
    );

    // Bound thread transitions <first-run> pending -> done and invalidates home tag on idle.
    await h.sessionService.handleThreadIdle(sent.threadId);
    assert.equal(h.store.getSteward(steward.id)?.firstRunState, "done");
    assert.ok(
      h.invalidations.some((tags) => tags.includes(`steward:${steward.id}:home`)),
    );
    const doneConfig = h.sessionService.configureAgent(
      makeAgentContext({
        threadId: sent.threadId,
        pluginMetadata: { stewardId: steward.id },
      }),
    );
    assert.ok(!doneConfig.instructions?.includes("<first-run>"));
    assert.ok(doneConfig.instructions?.includes("steward-memory-data"));

    h.raw.close();
  });

  it("serializes concurrent first sends on a chat so only one hidden thread spawns", async () => {
    const h = createHarness();
    const { steward, homeChat } = await h.seedSteward();

    const [first, second] = await Promise.all([
      h.sessionService.sendChatMessage({
        stewardId: steward.id,
        chatId: homeChat.id,
        text: "First message",
      }),
      h.sessionService.sendChatMessage({
        stewardId: steward.id,
        chatId: homeChat.id,
        text: "Second message",
      }),
    ]);

    assert.equal(h.spawnCalls.length, 1);
    assert.equal(h.sendCalls.length, 1);
    assert.equal(first.delivery, "spawned");
    assert.equal(second.delivery, "sent");
    assert.equal(first.threadId, second.threadId);

    h.raw.close();
  });

  it("updates same-provider home + topic chats without permissionMode/serviceTier and safely rolls back failed cross-host switch", async () => {
    const h = createHarness();
    const { steward, homeChat } = await h.seedSteward();

    const homeSent = await h.sessionService.sendChatMessage({
      stewardId: steward.id,
      chatId: homeChat.id,
      text: "Start tracking PR #12",
    });
    const topic = await h.sessionService.createTopicChat({
      stewardId: steward.id,
      title: "Docs follow-up",
      firstMessage: "Check README links",
    });

    const inPlace = await h.sessionService.switchStewardRuntime({
      stewardId: steward.id,
      model: "model-beta",
      reasoningLevel: "xhigh",
      permissionMode: "full",
      serviceTier: "priority",
    });
    assert.equal(inPlace.handoffMode, "in-place");
    assert.equal(h.updateCalls.length, 2);
    for (const call of h.updateCalls) {
      assert.equal(call.model, "model-beta");
      assert.equal(call.reasoningLevel, "xhigh");
      assert.equal("permissionMode" in call, false);
      assert.equal("serviceTier" in call, false);
    }

    // Simulate failed replacement spawn during cross-host switch: preserve previousThreadId & old DB row, delete temp target env.
    h.setFailNextSpawn(true);
    await assert.rejects(
      () =>
        h.sessionService.switchStewardRuntime({
          stewardId: steward.id,
          hostId: "host_remote",
          providerId: "codex",
          model: "model-gamma",
        }),
      /spawn unavailable/,
    );
    assert.equal(h.store.getSteward(steward.id)?.hostId, "host_local");
    assert.equal(h.store.getSteward(steward.id)?.providerId, "pi");
    assert.equal(h.store.getChat(homeChat.id)?.threadId, homeSent.threadId);
    assert.equal(h.archiveCalls.length, 0);
    assert.deepEqual(h.envDeleteCalls, ["env_host_2"]);

    // Successful cross-host switch updates home, detaches topic, deletes old env, archives old threads.
    const migrated = await h.sessionService.switchStewardRuntime({
      stewardId: steward.id,
      hostId: "host_remote",
      providerId: "codex",
      model: "model-gamma",
    });
    assert.equal(migrated.handoffMode, "recreated");
    assert.equal(migrated.previousThreadId, homeSent.threadId);
    assert.ok(migrated.newThreadId && migrated.newThreadId !== homeSent.threadId);
    assert.equal(h.store.getChat(topic.id)?.threadId, null);
    assert.ok(h.archiveCalls.includes(homeSent.threadId));
    assert.ok(topic.threadId && h.archiveCalls.includes(topic.threadId));
    assert.ok(h.envDeleteCalls.includes("env_primary"));

    h.raw.close();
  });

  it("switches provider/host before first message without spawning a continuity thread or consuming firstRunState", async () => {
    const h = createHarness();
    const { steward, homeChat } = await h.seedSteward();

    const switched = await h.sessionService.switchStewardRuntime({
      stewardId: steward.id,
      providerId: "codex",
      model: "model-gamma",
    });
    assert.equal(switched.previousThreadId, null);
    assert.equal(switched.newThreadId, null);
    assert.equal(h.spawnCalls.length, 0);
    assert.equal(h.store.getChat(homeChat.id)?.threadId, null);
    assert.equal(h.store.getSteward(steward.id)?.firstRunState, "pending");
    assert.equal(h.store.getSteward(steward.id)?.providerId, "codex");

    h.raw.close();
  });

  it("never reaps active hidden chats >= 25m old, only idle ones, and hydrates memory/forgotten guard on reconcile", async () => {
    const h = createHarness();
    const { steward, homeChat } = await h.seedSteward();

    const sent = await h.sessionService.sendChatMessage({
      stewardId: steward.id,
      chatId: homeChat.id,
      text: "Long running build",
    });

    // Active thread older than 25 minutes MUST NOT be stopped.
    h.advanceClock(STEWARD_IDLE_REAP_MS + 60_000);
    assert.deepEqual(await h.sessionService.reapIdleHiddenThreads(h.getClock()), []);
    assert.equal(h.stopCalls.length, 0);

    // Once idle and >= 25 minutes pass, it is stopped once without archiving.
    await h.sessionService.handleThreadIdle(sent.threadId);
    h.advanceClock(STEWARD_IDLE_REAP_MS);
    assert.deepEqual(await h.sessionService.reapIdleHiddenThreads(h.getClock()), [sent.threadId]);
    assert.deepEqual(h.stopCalls, [sent.threadId]);
    assert.deepEqual(h.archiveCalls, []);

    // Persist forgotten fact and verify reconcileInstructions hydrates guard & warms memoryCache.
    h.store.setForgottenMemories(steward.id, [
      { normalized: "old secret note", coreTerms: ["old", "secret", "note"], forgottenAt: 1 },
    ]);
    h.readdGuard.clear(steward.id);
    h.homeService.evictCachedMemory(steward.id);
    await h.sessionService.reconcileInstructions();
    assert.equal(h.readdGuard.list(steward.id).length, 1);
    assert.ok(h.homeService.getCachedMemory(steward.id).includes("short status digests"));

    // deleteSteward cleans up thread, env, cache, guard, and DB row.
    const deleted = await h.sessionService.deleteSteward(steward.id);
    assert.equal(deleted, true);
    assert.equal(h.store.getSteward(steward.id), null);
    assert.ok(h.envDeleteCalls.includes("env_primary"));
    assert.equal(h.homeService.getCachedMemory(steward.id), "");

    h.raw.close();
  });

  it("commits threadId synchronously before awaiting updatePluginMetadata so early thread.idle is never dropped", async () => {
    const h = createHarness();
    const { steward, homeChat } = await h.seedSteward();

    // Simulate SDK threadEventGate releasing thread.idle immediately before updatePluginMetadata resolves.
    h.setMetadataHook(async (threadId) => {
      await h.sessionService.handleThreadIdle(threadId);
    });

    const sent = await h.sessionService.sendChatMessage({
      stewardId: steward.id,
      chatId: homeChat.id,
      text: "Quick first turn",
    });

    assert.equal(sent.delivery, "spawned");
    assert.equal(sent.chat.threadId, sent.threadId);
    assert.equal(sent.chat.status, "idle");
    assert.equal(h.store.getChat(homeChat.id)?.status, "idle");
    assert.equal(h.store.getSteward(steward.id)?.firstRunState, "done");

    h.raw.close();
  });
});
