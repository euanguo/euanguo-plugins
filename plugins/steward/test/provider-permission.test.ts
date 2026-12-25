import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import type { StewardAvatarSpec } from "../lib/domain/types.ts";
import { createStewardChannelStore } from "../server/channels/channel-store.ts";
import { createChannelProjectionGate } from "../server/channels/channel-projection-gate.ts";
import { createStewardChannelService } from "../server/channels/channel-service.ts";
import { createStewardStore, type SqlDatabaseLike, STEWARD_MIGRATIONS } from "../server/db.ts";
import { createStewardItemService } from "../server/items/item-service.ts";
import {
  createProviderPermissionResolver,
  resolveCompatiblePermissionMode,
} from "../server/provider-permission.ts";
import { createStewardSessionService } from "../server/sessions/session-service.ts";
import { createInMemoryFilePort } from "../server/steward-home/file-port.ts";
import { MemoryReaddGuard } from "../server/steward-home/readd-guard.ts";
import { createStewardHomeService } from "../server/steward-home/steward-home.ts";

function createMigratedDb() {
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

function makeHomeService(clockRef: { current: number }) {
  const filePort = createInMemoryFilePort();
  const readdGuard = new MemoryReaddGuard(() => clockRef.current);
  const homeService = createStewardHomeService({
    projects: {
      list: async () => [
        { id: "proj_sample0001", name: "Personal", kind: "personal" },
      ] as never,
    },
    environments: {
      experimental_create: async () =>
        ({
          id: "env_primary",
          projectId: "proj_sample0001",
          hostId: "host_local",
          path: "/Users/example/stewards/legacy-pi",
          status: "ready",
        }) as never,
    },
    filePort,
    readdGuard,
  });
  return { homeService, readdGuard };
}

function seedLegacyPiSteward(store: ReturnType<typeof createStewardStore>) {
  const avatar: StewardAvatarSpec = {
    kind: "symbol",
    glyph: "PI",
    tone: "blue",
  };
  return store.insertSteward({
    slug: "legacy-pi",
    name: "Legacy Pi",
    tagline: "Legacy pi steward",
    hostId: "host_local",
    homeEnvironmentId: "env_primary",
    homePath: "/Users/example/stewards/legacy-pi",
    projectId: "proj_sample0001",
    providerId: "pi",
    model: "magpie/group/deepseek-v4.1-flash-free",
    reasoningLevel: "high",
    permissionMode: "auto",
    followUpMode: "steer",
    avatar,
  });
}

describe("Provider-aware permissionMode compatibility", () => {
  it("resolves requested modes against provider capabilities", () => {
    assert.equal(resolveCompatiblePermissionMode("pi", "auto", ["full"]), "full");
    assert.equal(
      resolveCompatiblePermissionMode("acp-hermes-agent", "auto", ["accept-edits", "full"]),
      "full",
    );
    assert.equal(
      resolveCompatiblePermissionMode("codex", "auto", ["accept-edits", "auto", "full"]),
      "auto",
    );
    assert.equal(
      resolveCompatiblePermissionMode("codex", "accept-edits", ["accept-edits", "auto", "full"]),
      "accept-edits",
    );
    assert.equal(
      resolveCompatiblePermissionMode("custom", "auto", ["accept-edits"]),
      "accept-edits",
    );
    assert.equal(
      resolveCompatiblePermissionMode("custom", "auto", ["unknown", "full"]),
      "full",
    );
  });

  it("applies safe known-provider defaults when capabilities are unavailable", () => {
    assert.equal(resolveCompatiblePermissionMode("pi", "auto", null), "full");
    assert.equal(resolveCompatiblePermissionMode("pi", "accept-edits", []), "full");
    assert.equal(resolveCompatiblePermissionMode("bb-harness", "auto"), "full");
    assert.equal(resolveCompatiblePermissionMode("acp-hermes-agent", "auto"), "full");
    assert.equal(resolveCompatiblePermissionMode("acp-hermes-agent", "accept-edits"), "accept-edits");
    assert.equal(resolveCompatiblePermissionMode("codex", "auto"), "auto");
  });

  it("uses providers.list capabilities, caches the catalog, and falls back on errors", async () => {
    let listCalls = 0;
    const resolver = createProviderPermissionResolver({
      list: async () => {
        listCalls += 1;
        return [
          { id: "pi", capabilities: { permissionModes: ["full"] } },
          { id: "codex", capabilities: { permissionModes: ["accept-edits", "auto", "full"] } },
        ] as never;
      },
    });
    assert.equal(await resolver("pi", "auto"), "full");
    assert.equal(await resolver("codex", "accept-edits"), "accept-edits");
    assert.equal(listCalls, 1);

    const failing = createProviderPermissionResolver({
      list: async () => {
        throw new Error("catalog offline");
      },
    });
    assert.equal(await failing("pi", "auto"), "full");
    assert.equal(await failing("codex", "auto"), "auto");

    const noProviders = createProviderPermissionResolver(undefined);
    assert.equal(await noProviders("pi", "auto"), "full");
  });

  it("spawns legacy pi hidden chats and channel projections with permissionMode full", async () => {
    const clockRef = { current: 1_760_000_000_000 };
    const { raw, db } = createMigratedDb();
    const store = createStewardStore(db, () => clockRef.current);
    const channelStore = createStewardChannelStore(db, () => clockRef.current);
    const projectionGate = createChannelProjectionGate();
    const { homeService, readdGuard } = makeHomeService(clockRef);
    const spawnCalls: Array<Record<string, unknown>> = [];
    let threadCounter = 0;

    const threads = {
      spawn: async (args: unknown) => {
        spawnCalls.push(args as Record<string, unknown>);
        threadCounter += 1;
        return { id: `thr_permission_${threadCounter}` } as never;
      },
      send: async () => ({ delivery: "sent" }) as never,
      update: async ({ threadId }: { threadId: string }) => ({ id: threadId }) as never,
      stop: async () => ({ ok: true, status: "idle" }) as never,
      archive: async () => ({ ok: true }) as never,
      output: async () => ({ output: "ok" }),
    };

    const sessionService = createStewardSessionService({
      store,
      homeService,
      readdGuard,
      channelStore,
      channelProjectionGate: projectionGate,
      threads,
      now: () => clockRef.current,
    });
    const itemService = createStewardItemService({
      store,
      homeService,
      sessionService,
      now: () => clockRef.current,
    });
    const channelService = createStewardChannelService({
      pluginId: "steward",
      store,
      channelStore,
      itemService,
      threads,
      projectionGate,
      now: () => clockRef.current,
    });
    sessionService.setChannelLifecycle(channelService);

    const steward = seedLegacyPiSteward(store);
    assert.equal(steward.providerId, "pi");
    assert.equal(steward.permissionMode, "auto");

    const homeChat = sessionService.ensureHomeChat(steward);
    await sessionService.sendChatMessage({
      stewardId: steward.id,
      chatId: homeChat.id,
      text: "hello",
    });
    assert.equal(spawnCalls[0]?.permissionMode, "full");

    const channel = channelService.createChannel({
      name: "Legacy Pi Channel",
      topology: "free",
      leadStewardId: steward.id,
      maxTurns: 4,
      members: [{ stewardId: steward.id, position: 0 }],
    });
    const posted = await channelService.postChannelMessage({
      channelId: channel.id,
      text: "status check",
    });
    assert.ok(posted.run);
    const projectionSpawn = spawnCalls.find((call) => {
      const meta = call.pluginMetadata as Record<string, unknown> | undefined;
      return meta?.chatKind === "channel_projection";
    });
    assert.ok(projectionSpawn, "expected a channel projection spawn");
    assert.equal(projectionSpawn.permissionMode, "full");

    raw.close();
  });
});
