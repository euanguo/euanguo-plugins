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

function makeAgentContext(pluginMetadata: Record<string, unknown>): PluginAgentConfigurationContext {
  return {
    pluginMetadata: pluginMetadata as PluginAgentConfigurationContext["pluginMetadata"],
    thread: {
      id: "thr_sample0001",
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
  const readdGuard = new MemoryReaddGuard(() => clock);

  const spawnCalls: Array<Record<string, unknown>> = [];
  const sendCalls: Array<Record<string, unknown>> = [];
  const updateCalls: Array<Record<string, unknown>> = [];
  const stopCalls: string[] = [];
  const archiveCalls: string[] = [];
  const envCreateCalls: Array<Record<string, unknown>> = [];
  const invalidations: string[][] = [];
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
    },
    filePort,
    readdGuard,
  });

  const sessionService = createStewardSessionService({
    store,
    homeService,
    threads: {
      spawn: async (args) => {
        spawnCalls.push(args as unknown as Record<string, unknown>);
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
    homeService,
    sessionService,
    spawnCalls,
    sendCalls,
    updateCalls,
    stopCalls,
    archiveCalls,
    envCreateCalls,
    invalidations,
    seedSteward,
    advanceClock: (ms: number) => {
      clock += ms;
    },
    getClock: () => clock,
  };
}

describe("Steward sessions, <first-run>, runtime switching, and idle reaper", () => {
  it("reuses homeEnvironmentId with visibility: hidden for both Home and Topic chats", async () => {
    const h = createHarness();
    const { steward, homeChat } = await h.seedSteward();

    const homeSend = await h.sessionService.sendChatMessage({
      stewardId: steward.id,
      chatId: homeChat.id,
      text: "Hello steward",
    });
    assert.equal(homeSend.delivery, "spawned");
    assert.equal(h.spawnCalls.length, 1);
    assert.equal(h.spawnCalls[0]?.visibility, "hidden");
    assert.deepEqual(h.spawnCalls[0]?.environment, {
      type: "reuse",
      environmentId: "env_primary",
    });
    assert.equal(h.spawnCalls[0]?.permissionMode, "auto");
    assert.equal(h.spawnCalls[0]?.serviceTier, "standard");

    const topic = await h.sessionService.createTopicChat({
      stewardId: steward.id,
      title: "Release notes",
      firstMessage: "Draft v0.2 notes",
    });
    assert.equal(topic.kind, "topic");
    assert.equal(topic.parentChatId, homeChat.id);
    assert.equal(h.spawnCalls.length, 2);
    assert.equal(h.spawnCalls[1]?.visibility, "hidden");
    assert.deepEqual(h.spawnCalls[1]?.environment, {
      type: "reuse",
      environmentId: "env_primary",
    });

    // External askedBy marks chat non-owner-only and adds compact <turn-context>.
    await h.sessionService.sendChatMessage({
      stewardId: steward.id,
      chatId: topic.id,
      text: "Please check changelog",
      askedBy: "bob",
    });
    const refreshedTopic = h.store.getChat(topic.id);
    assert.equal(refreshedTopic?.isOwnerOnly, false);
    const sendInput = h.sendCalls[0]?.input as Array<{ text: string }>;
    assert.ok(sendInput[0]?.text.includes("<turn-context>"));
    assert.ok(sendInput[0]?.text.includes("asked_by: bob"));
    assert.equal(h.sendCalls[0]?.permissionMode, "auto");
    assert.equal(h.sendCalls[0]?.mode, "steer-if-active");

    h.raw.close();
  });

  it("fails closed for non-Steward threads and transitions <first-run> from pending to done on thread.idle", async () => {
    const h = createHarness();
    const { steward, homeChat } = await h.seedSteward();

    const nonStewardConfig = h.sessionService.configureAgent(makeAgentContext({}));
    assert.deepEqual(nonStewardConfig, { tools: [], skills: [] });

    const unknownConfig = h.sessionService.configureAgent(
      makeAgentContext({ stewardId: "stw_unknown0000" }),
    );
    assert.deepEqual(unknownConfig, { tools: [], skills: [] });

    const pendingConfig = h.sessionService.configureAgent(
      makeAgentContext({ stewardId: steward.id }),
    );
    assert.ok(pendingConfig.instructions?.includes("<first-run>"));
    assert.ok(pendingConfig.instructions?.includes('<steward-memory-data trust="reference-only">'));

    const sent = await h.sessionService.sendChatMessage({
      stewardId: steward.id,
      chatId: homeChat.id,
      text: "Hi!",
    });
    await h.sessionService.handleThreadIdle(sent.threadId);

    const updatedSteward = h.store.getSteward(steward.id);
    assert.equal(updatedSteward?.firstRunState, "done");

    const doneConfig = h.sessionService.configureAgent(
      makeAgentContext({ stewardId: steward.id }),
    );
    assert.ok(!doneConfig.instructions?.includes("<first-run>"));
    assert.ok(doneConfig.instructions?.includes("steward-memory-data"));

    h.raw.close();
  });

  it("switches same-provider runtime without permissionMode/serviceTier on threads.update and hands off cleanly across providers/hosts", async () => {
    const h = createHarness();
    const { steward, homeChat } = await h.seedSteward();

    const initial = await h.sessionService.sendChatMessage({
      stewardId: steward.id,
      chatId: homeChat.id,
      text: "Start tracking PR #12",
    });

    // Same host & same provider: update model/reasoningLevel only.
    const inPlace = await h.sessionService.switchStewardRuntime({
      stewardId: steward.id,
      model: "model-beta",
      reasoningLevel: "xhigh",
      permissionMode: "full",
      serviceTier: "priority",
    });
    assert.equal(inPlace.handoffMode, "in-place");
    assert.equal(h.updateCalls.length, 1);
    assert.equal(h.updateCalls[0]?.model, "model-beta");
    assert.equal(h.updateCalls[0]?.reasoningLevel, "xhigh");
    assert.equal("permissionMode" in (h.updateCalls[0] ?? {}), false);
    assert.equal("serviceTier" in (h.updateCalls[0] ?? {}), false);

    // Next send forwards updated permissionMode and serviceTier.
    await h.sessionService.sendChatMessage({
      stewardId: steward.id,
      chatId: homeChat.id,
      text: "Continue checking CI",
    });
    assert.equal(h.sendCalls[0]?.permissionMode, "full");
    assert.equal(h.sendCalls[0]?.serviceTier, "priority");

    // Cross-provider + cross-host: creates new hold: user env, copies files, spawns new hidden thread, stops & archives old thread.
    const migrated = await h.sessionService.switchStewardRuntime({
      stewardId: steward.id,
      hostId: "host_remote",
      providerId: "codex",
      model: "model-gamma",
    });
    assert.equal(migrated.handoffMode, "recreated");
    assert.equal(migrated.previousThreadId, initial.threadId);
    assert.ok(migrated.newThreadId && migrated.newThreadId !== initial.threadId);
    assert.equal(h.envCreateCalls.length, 1);
    assert.equal(h.envCreateCalls[0]?.hold, "user");
    assert.equal(h.envCreateCalls[0]?.hostId, "host_remote");

    const copiedFiles = h.filePort.dump("host_remote", migrated.steward.homePath ?? "");
    assert.ok(copiedFiles["MEMORY.md"]?.includes("short status digests"));

    const handoffInput = h.spawnCalls[1]?.input as Array<{ text: string }>;
    assert.ok(handoffInput[0]?.text.includes("continuity handoff"));
    assert.ok(handoffInput[0]?.text.includes("triaged PR #12"));
    assert.ok(h.stopCalls.includes(initial.threadId));
    assert.ok(h.archiveCalls.includes(initial.threadId));
    assert.ok(
      h.invalidations.some(
        (tags) =>
          tags.includes(`steward:${steward.id}`) &&
          tags.includes(`steward:${steward.id}:chats`),
      ),
    );

    h.raw.close();
  });

  it("reaps hidden home/topic runtimes idle >= 25 minutes via stop() without archiving", async () => {
    const h = createHarness();
    const { steward, homeChat } = await h.seedSteward();

    const sent = await h.sessionService.sendChatMessage({
      stewardId: steward.id,
      chatId: homeChat.id,
      text: "Check status",
    });
    await h.sessionService.handleThreadIdle(sent.threadId);

    // At +24m: not reaped.
    h.advanceClock(STEWARD_IDLE_REAP_MS - 60_000);
    const early = await h.sessionService.reapIdleHiddenThreads(h.getClock());
    assert.deepEqual(early, []);

    // At +25m: stopped once, NOT archived, threadId preserved.
    h.advanceClock(60_000);
    const reaped = await h.sessionService.reapIdleHiddenThreads(h.getClock());
    assert.deepEqual(reaped, [sent.threadId]);
    assert.deepEqual(h.stopCalls, [sent.threadId]);
    assert.deepEqual(h.archiveCalls, []);
    assert.equal(h.store.getChat(homeChat.id)?.threadId, sent.threadId);

    // Second sweep skips already-reaped runtime.
    const secondSweep = await h.sessionService.reapIdleHiddenThreads(h.getClock());
    assert.deepEqual(secondSweep, []);

    h.raw.close();
  });
});
