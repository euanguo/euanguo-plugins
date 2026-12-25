import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import {
  experimental_PluginRpcRefusal,
  type PluginAgentConfiguration,
  type PluginAgentConfigurationContext,
  type PluginAgentToolContext,
} from "@get-bb/plugin-sdk";
import {
  applyLegacyAvatarPatch,
  deriveAvatarColor,
  deriveAvatarSymbol,
  validateStewardAvatarSpec,
} from "../lib/domain/avatar.ts";
import {
  findMentionedMemberIds,
  textMentionsCandidate,
} from "../lib/domain/mentions.ts";
import { synthesizeBlueprint } from "../lib/domain/blueprint.ts";
import { isQuietHoursNow } from "../lib/domain/settings.ts";
import { STEWARD_STARTER_TEAMS } from "../lib/domain/templates.ts";
import {
  STEWARD_IDLE_REAP_MS,
  type StewardAvatarSpec,
} from "../lib/domain/types.ts";
import { createStewardChannelStore } from "../server/channels/channel-store.ts";
import { createChannelProjectionGate } from "../server/channels/channel-projection-gate.ts";
import {
  createStewardChannelService,
  type StewardChannelService,
} from "../server/channels/channel-service.ts";
import { planChannelTopology, reviewNeedsRevision } from "../server/channels/channel-topology.ts";
import { createStewardConsoleService } from "../server/console-service.ts";
import {
  createStewardStore,
  type SqlDatabaseLike,
  STEWARD_MIGRATIONS,
  STEWARD_V1_MIGRATION_COUNT,
} from "../server/db.ts";
import { createStewardItemService } from "../server/items/item-service.ts";
import { createStewardSchedulerService } from "../server/schedules/scheduler-service.ts";
import {
  createStewardSessionService,
  isQuietOkOutput,
} from "../server/sessions/session-service.ts";
import { createStewardSettingsService } from "../server/settings-service.ts";
import { createSpillStore } from "../server/spills.ts";
import { createInMemoryFilePort } from "../server/steward-home/file-port.ts";
import { MemoryReaddGuard } from "../server/steward-home/readd-guard.ts";
import { createStewardHomeService } from "../server/steward-home/steward-home.ts";
import { createStewardToolDefinitions } from "../server/tools.ts";
import { createStewardWorkPort } from "../server/work/work-port.ts";

const V1_MIGRATIONS_SHA256 =
  "23579173aec183d5cf67394bb8989d5e2647379aee4c3bfcbb503974d5f0cca3";
const V2_MIGRATIONS_SHA256 =
  "a76968a51d880d10c3fdee7ce62bde29cab9a74aa4c0e9c319a1db36e4d61897";
const V3_START_INDEX = 15;

function wrapSqlite(raw: DatabaseSync): SqlDatabaseLike {
  return {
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
}

function createMigratedDb(upTo = STEWARD_MIGRATIONS.length) {
  const raw = new DatabaseSync(":memory:");
  raw.exec("PRAGMA foreign_keys = ON;");
  for (const sql of STEWARD_MIGRATIONS.slice(0, upTo)) {
    raw.exec(sql);
  }
  return { raw, db: wrapSqlite(raw) };
}

function makeAgentContext(args: {
  readonly threadId: string;
  readonly pluginMetadata: Record<string, unknown>;
  readonly projectId?: string;
}): PluginAgentConfigurationContext {
  return {
    pluginMetadata: args.pluginMetadata as PluginAgentConfigurationContext["pluginMetadata"],
    origin: { kind: null, pluginId: "steward" },
    thread: {
      id: args.threadId,
      title: "Projection",
      parentThreadId: null,
      sourceThreadId: null,
    },
    project: {
      id: args.projectId ?? "proj_sample0001",
      kind: "personal",
      name: "Personal",
      gitRemoteUrl: null,
    },
  } as PluginAgentConfigurationContext;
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
          path: "/Users/example/stewards/home",
          status: "ready",
        }) as never,
    },
    filePort,
    readdGuard,
  });
  return { filePort, readdGuard, homeService };
}

function seedSteward(
  store: ReturnType<typeof createStewardStore>,
  args: {
    readonly slug: string;
    readonly name: string;
    readonly envId?: string;
    readonly avatar?: StewardAvatarSpec;
    readonly paused?: boolean;
  },
) {
  return store.insertSteward({
    slug: args.slug,
    name: args.name,
    tagline: `${args.name} tagline`,
    hostId: "host_local",
    homeEnvironmentId: args.envId ?? `env_${args.slug}`,
    homePath: `/Users/example/stewards/${args.slug}`,
    projectId: "proj_sample0001",
    providerId: "pi",
    model: "model-alpha",
    reasoningLevel: "high",
    permissionMode: "auto",
    followUpMode: "steer",
    avatar: args.avatar ?? { kind: "symbol", glyph: args.slug.slice(0, 2).toUpperCase(), tone: "blue" },
    paused: args.paused ?? false,
  });
}

describe("Wave A migration v3, avatars, settings, global RPC services, and #channels", () => {
  it("preserves STEWARD_MIGRATIONS[0..14] byte-for-byte and upgrades a populated v2 DB to v3", () => {
    const v1 = STEWARD_MIGRATIONS.slice(0, STEWARD_V1_MIGRATION_COUNT);
    const v2 = STEWARD_MIGRATIONS.slice(0, V3_START_INDEX);
    assert.equal(v1.length, 13);
    assert.equal(v2.length, 15);
    assert.equal(v1.join("").length, 4249);
    assert.equal(
      createHash("sha256").update(JSON.stringify(v1)).digest("hex"),
      V1_MIGRATIONS_SHA256,
    );
    assert.equal(
      createHash("sha256").update(JSON.stringify(v2)).digest("hex"),
      V2_MIGRATIONS_SHA256,
    );
    assert.ok(STEWARD_MIGRATIONS.length > V3_START_INDEX);

    const { raw, db } = createMigratedDb(V3_START_INDEX);
    raw
      .prepare(
        `INSERT INTO stewards (
          id, slug, name, avatar_json, bound_project_id, provider_id, model, created_at, updated_at
        ) VALUES ('stw_v2', 'legacy', 'Legacy Steward', ?, 'proj_repo_01', 'pi', 'model-alpha', 1000, 1000)`,
      )
      .run(JSON.stringify({ kind: "symbol", glyph: "LG", tone: "blue" }));
    raw
      .prepare(
        `INSERT INTO steward_items (
          uid, steward_id, title, state, created_at, updated_at
        ) VALUES ('itm_v2', 'stw_v2', 'Legacy item', 'working', 1000, 1000)`,
      )
      .run();
    raw
      .prepare(
        `INSERT INTO steward_schedules (
          id, steward_id, kind, name, cron_expr, enabled, next_run_at, created_at, updated_at
        ) VALUES ('sch_v2', 'stw_v2', 'cron', 'Legacy schedule', '0 9 * * *', 1, 2000, 1000, 1000)`,
      )
      .run();

    for (const sql of STEWARD_MIGRATIONS.slice(V3_START_INDEX)) {
      raw.exec(sql);
    }

    const store = createStewardStore(db, () => 5000);
    const steward = store.getSteward("stw_v2");
    assert.ok(steward);
    assert.equal(steward.boundProjectId, "proj_repo_01");
    assert.equal(steward.avatar.glyph, "LG");
    assert.equal(store.getItem("itm_v2")?.channelId, null);
    assert.equal(store.getSchedule("sch_v2")?.quietWhenOk, false);
    assert.equal(store.getSchedule("sch_v2")?.name, "Legacy schedule");

    const settings = store.getSettings();
    assert.equal(settings.locale, "auto");
    assert.equal(settings.globalPaused, false);
    assert.equal(settings.quietHoursStart, null);
    assert.equal(settings.defaultHostId, null);

    const tables = raw
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'steward_%' ORDER BY name",
      )
      .all() as Array<{ name: string }>;
    const tableNames = new Set(tables.map((row) => row.name));
    for (const expected of [
      "steward_settings",
      "steward_channels",
      "steward_channel_members",
      "steward_channel_projections",
      "steward_channel_messages",
      "steward_channel_runs",
    ]) {
      assert.ok(tableNames.has(expected), `missing table ${expected}`);
    }
    const channelColumns = raw.prepare("PRAGMA table_info(steward_channels)").all() as Array<{
      name: string;
      type: string;
    }>;
    assert.equal(channelColumns.find((col) => col.name === "created_at")?.type, "TEXT");
    assert.equal(channelColumns.find((col) => col.name === "updated_at")?.type, "TEXT");

    const channelStore = createStewardChannelStore(db, () => 6000);
    const channel = channelStore.insertChannel({
      slug: "legacy-squad",
      name: "Legacy Squad",
      topology: "free",
      leadStewardId: "stw_v2",
      maxTurns: 6,
      members: [{ stewardId: "stw_v2", position: 0 }],
    });
    channelStore.appendChannelMessage({
      channelId: channel.id,
      senderKind: "system",
      body: "hello",
    });
    channelStore.upsertChannelProjection({
      channelId: channel.id,
      stewardId: "stw_v2",
      threadId: "thr_legacy_proj",
    });
    channelStore.deleteChannel(channel.id);
    assert.equal(channelStore.listChannelMessages(channel.id).length, 0);
    assert.equal(channelStore.listChannelProjections(channel.id).length, 0);
    assert.equal(channelStore.listChannelMembers(channel.id).length, 0);
  });

  it("validates StewardAvatarSpec strictly (dotcraft, PNG/JPEG/WebP <=256KB, rejects SVG & oversize) and persists avatar_json", () => {
    const dotcraft = validateStewardAvatarSpec({
      kind: "dotcraft",
      seed: "eng-lead",
      appearance: { visor: "cyan" },
    });
    assert.equal(dotcraft.ok, true);
    if (dotcraft.ok) {
      assert.equal(dotcraft.spec.kind, "dotcraft");
      assert.equal(dotcraft.spec.seed, "eng-lead");
      assert.deepEqual(dotcraft.spec.appearance, { visor: "cyan" });
    }
    assert.equal(validateStewardAvatarSpec({ kind: "dotcraft", seed: "" }).ok, false);

    const symbol = validateStewardAvatarSpec({
      kind: "symbol",
      glyph: "AI",
      color: "#10b981",
    });
    assert.equal(symbol.ok, true);
    if (symbol.ok) assert.equal(symbol.spec.color, "#10b981");
    const legacySymbol = validateStewardAvatarSpec({
      kind: "symbol",
      glyph: "PR",
      tone: "blue",
    });
    assert.equal(legacySymbol.ok, true);
    assert.equal(validateStewardAvatarSpec({ kind: "symbol" }).ok, false);

    const smallPng = `data:image/png;base64,${Buffer.from("png-bytes").toString("base64")}`;
    const smallJpeg = `data:image/jpeg;base64,${Buffer.from("jpg-bytes").toString("base64")}`;
    const smallWebp = `data:image/webp;base64,${Buffer.from("webp-bytes").toString("base64")}`;
    assert.equal(validateStewardAvatarSpec({ kind: "upload", dataUrl: smallPng }).ok, true);
    assert.equal(validateStewardAvatarSpec({ kind: "upload", dataUrl: smallJpeg }).ok, true);
    assert.equal(validateStewardAvatarSpec({ kind: "upload", dataUrl: smallWebp }).ok, true);

    const exact256K = `data:image/png;base64,${Buffer.alloc(256 * 1024, 1).toString("base64")}`;
    const over256K = `data:image/png;base64,${Buffer.alloc(256 * 1024 + 1, 1).toString("base64")}`;
    assert.equal(validateStewardAvatarSpec({ kind: "upload", dataUrl: exact256K }).ok, true);
    const oversize = validateStewardAvatarSpec({ kind: "upload", dataUrl: over256K });
    assert.equal(oversize.ok, false);
    if (!oversize.ok) assert.match(oversize.message, /exceeds/);

    const svg = `data:image/svg+xml;base64,${Buffer.from("<svg onload=alert(1) />").toString("base64")}`;
    const svgRes = validateStewardAvatarSpec({ kind: "upload", dataUrl: svg });
    assert.equal(svgRes.ok, false);
    if (!svgRes.ok) assert.match(svgRes.message, /SVG is not allowed|PNG, JPEG, or WebP/);

    assert.equal(
      validateStewardAvatarSpec({ kind: "upload", dataUrl: "data:image/png;base64,***" }).ok,
      false,
    );
    assert.equal(validateStewardAvatarSpec({ kind: "unknown", seed: "x" }).ok, false);

    const { db } = createMigratedDb();
    const store = createStewardStore(db, () => 5000);
    const created = store.insertSteward({
      slug: "avatar-steward",
      name: "Avatar Steward",
      providerId: "pi",
      model: "model-alpha",
      avatar: dotcraft.ok ? dotcraft.spec : {},
    });
    assert.equal(created.avatar.kind, "dotcraft");
    assert.equal(created.avatarSymbol, null);
    const updated = store.updateSteward(created.id, {
      avatar: { kind: "symbol", glyph: "AV", color: "#2563eb" },
    });
    assert.ok(updated);
    assert.equal(updated.avatar.kind, "symbol");
    assert.equal(deriveAvatarSymbol(updated.avatar), "AV");
    assert.equal(deriveAvatarColor(updated.avatar), "#2563eb");
    assert.equal(updated.avatarSymbol, "AV");
    assert.equal(updated.avatarColor, "#2563eb");
  });

  it("R2: validates multi-nonce gate, review negation, strict QUIET_OK, mention boundaries, half-set quiet hours, blueprint locale/cues, legacy avatar patch, custom SOUL/MEMORY, and malformed avatar_json", async () => {
    const gate = createChannelProjectionGate();
    gate.register("chn_a", "stw_a", "nonce_one");
    gate.register("chn_a", "stw_a", "nonce_two");
    assert.equal(gate.verifyPending("chn_a", "stw_a", "nonce_one"), true);
    assert.equal(gate.verifyPending("chn_a", "stw_a", "nonce_two"), true);
    gate.clear("chn_a", "stw_a", "nonce_one");
    assert.equal(gate.verifyPending("chn_a", "stw_a", "nonce_one"), false);
    assert.equal(gate.verifyPending("chn_a", "stw_a", "nonce_two"), true);
    gate.clear("chn_a", "stw_a", "nonce_two");
    assert.equal(gate.verifyPending("chn_a", "stw_a", "nonce_two"), false);

    assert.equal(reviewNeedsRevision("不通过"), true);
    assert.equal(reviewNeedsRevision("未通过"), true);
    assert.equal(reviewNeedsRevision("not approved"), true);
    assert.equal(reviewNeedsRevision("Needs revision: not approved"), true);
    assert.equal(reviewNeedsRevision("LGTM with one blocker: fix migration"), true);
    assert.equal(reviewNeedsRevision("通过，但有一个问题需要处理"), true);
    assert.equal(reviewNeedsRevision("There is no blocker"), false);
    assert.equal(reviewNeedsRevision("Looks good, no issues"), false);
    assert.equal(reviewNeedsRevision("LGTM approved"), false);
    assert.equal(reviewNeedsRevision("通过"), false);
    assert.equal(reviewNeedsRevision("无问题"), false);

    assert.equal(isQuietOkOutput("QUIET_OK"), true);
    assert.equal(isQuietOkOutput("  quiet_ok  "), true);
    assert.equal(isQuietOkOutput("**QUIET_OK**"), true);
    assert.equal(isQuietOkOutput("`QUIET_OK`"), true);
    assert.equal(isQuietOkOutput("```\nQUIET_OK\n```"), true);
    assert.equal(isQuietOkOutput("QUIET_OK."), true);
    assert.equal(isQuietOkOutput("QUIET_OK but I made an item"), false);
    assert.equal(isQuietOkOutput("QUIET_OKAY"), false);
    assert.equal(isQuietOkOutput(""), false);

    assert.equal(textMentionsCandidate("@devops please check", { slug: "dev" }), false);
    assert.equal(textMentionsCandidate("@devops please check", { slug: "devops" }), true);
    assert.equal(textMentionsCandidate("user@devops.com", { slug: "devops" }), false);
    assert.equal(textMentionsCandidate("请@alpha 看一下", { slug: "alpha" }), true);
    assert.deepEqual(
      findMentionedMemberIds(
        [
          { stewardId: "a", stewardSlug: "dev", stewardName: "Dev" },
          { stewardId: "b", stewardSlug: "devops", stewardName: "DevOps" },
        ],
        "@devops please",
      ),
      ["b"],
    );

    const { db } = createMigratedDb();
    const store = createStewardStore(db, () => 5000);
    const settingsService = createStewardSettingsService({ store });
    assert.throws(
      () => settingsService.updateSettings({ quietHoursStart: "23:00" }),
      (error: unknown) => error instanceof experimental_PluginRpcRefusal && error.code === "invalid",
    );
    assert.throws(
      () => settingsService.updateSettings({ quietHoursEnd: "07:00" }),
      (error: unknown) => error instanceof experimental_PluginRpcRefusal && error.code === "invalid",
    );
    const bothQuiet = settingsService.updateSettings({
      quietHoursStart: "23:00",
      quietHoursEnd: "07:00",
    });
    assert.equal(bothQuiet.quietHoursEnd, "07:00");
    assert.throws(
      () => settingsService.updateSettings({ quietHoursStart: null }),
      (error: unknown) => error instanceof experimental_PluginRpcRefusal && error.code === "invalid",
    );
    const clearedQuiet = settingsService.updateSettings({
      quietHoursStart: null,
      quietHoursEnd: null,
    });
    assert.equal(clearedQuiet.quietHoursStart, null);

    const zhExplicit = synthesizeBlueprint("Help review this pull request", "zh");
    assert.match(zhExplicit.name, /工程/);
    const enExplicit = synthesizeBlueprint("帮我审查代码并发布", "en");
    assert.match(enExplicit.name, /Engineering/);
    const timeWithoutCue = synthesizeBlueprint("帮我准备 14:30 的评审材料");
    assert.equal(timeWithoutCue.starterSchedules.length, 0);

    const kindlessColor = validateStewardAvatarSpec({ glyph: "A", color: "#fff" });
    assert.equal(kindlessColor.ok, true);
    if (kindlessColor.ok) assert.equal(kindlessColor.spec.color, "#fff");
    const oversizedCjk = validateStewardAvatarSpec({
      kind: "dotcraft",
      seed: "seed-x",
      appearance: { text: "汉".repeat(6000) },
    });
    assert.equal(oversizedCjk.ok, false);

    const clearedSymbol = applyLegacyAvatarPatch(
      { kind: "symbol", glyph: "AB", color: "#fff", tone: "blue" },
      { avatarSymbol: null, avatarColor: null },
    );
    assert.equal(clearedSymbol.ok, true);
    if (clearedSymbol.ok) {
      assert.equal(clearedSymbol.spec.glyph, undefined);
      assert.equal(clearedSymbol.spec.color, undefined);
      assert.equal(clearedSymbol.spec.tone, undefined);
      assert.equal(clearedSymbol.spec.kind, undefined);
    }
    const dotcraftColorOnly = applyLegacyAvatarPatch(
      { kind: "dotcraft", seed: "seed-x" },
      { avatarColor: "#123456" },
    );
    assert.equal(dotcraftColorOnly.ok, true);
    if (dotcraftColorOnly.ok) {
      assert.equal(dotcraftColorOnly.spec.kind, "dotcraft");
      assert.equal(dotcraftColorOnly.spec.color, "#123456");
    }
    const dotcraftToSymbol = applyLegacyAvatarPatch(
      { kind: "dotcraft", seed: "seed-x" },
      { avatarSymbol: "ZZ" },
    );
    assert.equal(dotcraftToSymbol.ok, true);
    if (dotcraftToSymbol.ok) {
      assert.equal(dotcraftToSymbol.spec.kind, "symbol");
      assert.equal(dotcraftToSymbol.spec.glyph, "ZZ");
    }

    // Non-object avatar_json rows fall back safely instead of violating schema.
    const rawSteward = store.insertSteward({
      slug: "weird-avatar",
      name: "Weird Avatar",
      providerId: "pi",
      model: "model-alpha",
    });
    const rawDb = db as SqlDatabaseLike;
    rawDb
      .prepare("UPDATE stewards SET avatar_json = ? WHERE id = ?")
      .run(JSON.stringify("not-an-object"), rawSteward.id);
    const guarded = store.getSteward(rawSteward.id);
    assert.ok(guarded);
    assert.equal(typeof guarded.avatar, "object");
    assert.equal(Array.isArray(guarded.avatar), false);

    // Custom SOUL/MEMORY are written cleanly at Home provisioning time.
    const filePort = createInMemoryFilePort();
    const readdGuard = new MemoryReaddGuard(() => 5000);
    const homeService = createStewardHomeService({
      projects: {
        list: async () => [
          { id: "proj_sample0001", name: "Personal", kind: "personal" },
        ] as never,
      },
      environments: {
        experimental_create: async () =>
          ({
            id: "env_custom",
            projectId: "proj_sample0001",
            hostId: "host_local",
            path: "/Users/example/stewards/custom",
            status: "ready",
          }) as never,
      },
      filePort,
      readdGuard,
    });
    const provisioned = await homeService.provisionStewardHome({
      slug: "custom-blueprint",
      name: "Custom Blueprint",
      tagline: "Custom tagline",
      soulMarkdown: "# Custom Soul\n- Be precise.",
      memoryMarkdown: "# MEMORY\n- Custom fact.",
    });
    const soulFile = await filePort.read({
      hostId: provisioned.hostId,
      rootPath: provisioned.homePath,
      relPath: "SOUL.md",
    });
    const memoryFile = await filePort.read({
      hostId: provisioned.hostId,
      rootPath: provisioned.homePath,
      relPath: "MEMORY.md",
    });
    assert.equal(soulFile?.content, "# Custom Soul\n- Be precise.");
    assert.equal(memoryFile?.content, "# MEMORY\n- Custom fact.");
    assert.equal(provisioned.initialMemory, "# MEMORY\n- Custom fact.");
  });

  it("persists settings, gates automatic sweep ticks on globalPaused & overnight quiet hours, allows manual trigger, and records quiet_ok", async () => {
    const clockRef = { current: new Date(2026, 11, 25, 23, 30, 0, 0).getTime() };
    const { db } = createMigratedDb();
    const store = createStewardStore(db, () => clockRef.current);
    const { homeService, readdGuard } = makeHomeService(clockRef);
    const settingsService = createStewardSettingsService({ store });

    assert.equal(settingsService.getSettings().locale, "auto");
    assert.throws(
      () => settingsService.updateSettings({ quietHoursStart: "25:99" }),
      (error: unknown) => error instanceof experimental_PluginRpcRefusal && error.code === "invalid",
    );
    const updatedSettings = settingsService.updateSettings({
      locale: "zh",
      globalPaused: false,
      quietHoursStart: "23:00",
      quietHoursEnd: "07:00",
      defaultHostId: "host_local",
    });
    assert.equal(updatedSettings.locale, "zh");
    assert.equal(updatedSettings.quietHoursStart, "23:00");
    assert.equal(updatedSettings.quietHoursEnd, "07:00");
    assert.equal(updatedSettings.defaultHostId, "host_local");

    assert.equal(
      isQuietHoursNow({ quietHoursStart: "23:00", quietHoursEnd: "07:00" }, new Date(2026, 11, 25, 23, 30).getTime()),
      true,
    );
    assert.equal(
      isQuietHoursNow({ quietHoursStart: "23:00", quietHoursEnd: "07:00" }, new Date(2026, 11, 26, 6, 59).getTime()),
      true,
    );
    assert.equal(
      isQuietHoursNow({ quietHoursStart: "23:00", quietHoursEnd: "07:00" }, new Date(2026, 11, 26, 7, 0).getTime()),
      false,
    );
    assert.equal(
      isQuietHoursNow({ quietHoursStart: "09:00", quietHoursEnd: "17:00" }, new Date(2026, 11, 26, 10, 0).getTime()),
      true,
    );

    const sentMessages: Array<{ chatId: string; text: string }> = [];
    let schedThreadCounter = 0;
    const threads = {
      spawn: async (args: unknown) => {
        schedThreadCounter += 1;
        const threadId = `thr_sched_000${schedThreadCounter}`;
        const record = args as { input?: Array<{ text?: string }> };
        sentMessages.push({
          chatId: threadId,
          text: record.input?.[0]?.text ?? "",
        });
        return { id: threadId } as never;
      },
      send: async (args: unknown) => {
        const record = args as { input?: Array<{ text?: string }> };
        sentMessages.push({
          chatId: String((args as { threadId?: string }).threadId ?? ""),
          text: record.input?.[0]?.text ?? "",
        });
        return { delivery: "sent" } as never;
      },
      update: async () => ({}) as never,
      stop: async () => ({}) as never,
      archive: async () => ({}) as never,
      output: async () => ({ output: "QUIET_OK" }) as never,
    };
    const sessionService = createStewardSessionService({
      store,
      homeService,
      readdGuard,
      threads,
      now: () => clockRef.current,
    });
    const itemService = createStewardItemService({
      store,
      homeService,
      sessionService,
      now: () => clockRef.current,
    });
    const workPort = createStewardWorkPort({ store, now: () => clockRef.current });
    const scheduler = createStewardSchedulerService({
      store,
      itemService,
      homeService,
      sessionService,
      workPort,
      now: () => clockRef.current,
    });

    const steward = seedSteward(store, { slug: "ops", name: "Ops Steward" });
    const quietSchedule = itemService.createSchedule({
      stewardId: steward.id,
      kind: "once",
      name: "Quiet check",
      runAt: clockRef.current,
      prompt: "Check release status",
      quietWhenOk: true,
    });
    assert.equal(quietSchedule.quietWhenOk, true);

    // Automatic sweep is suppressed by overnight quiet hours.
    assert.equal(await scheduler.sweepOnce(), 0);
    assert.equal(sentMessages.length, 0);

    // Manual trigger bypasses quiet hours and injects the QUIET_OK protocol hint.
    const manual = await scheduler.triggerScheduleNow(quietSchedule.id);
    assert.equal(manual.triggered, true);
    assert.equal(sentMessages.length, 1);
    assert.ok(sentMessages[0]?.text.includes("Check release status"));
    assert.ok(
      sentMessages[0]?.text.includes(
        "If nothing requires the owner's attention, reply solely with QUIET_OK",
      ),
    );

    const runningChatId = store.getSchedule(quietSchedule.id)?.runningChatId;
    assert.ok(runningChatId);
    const scheduleThreadId = store.getChat(runningChatId)?.threadId;
    assert.equal(scheduleThreadId, "thr_sched_0001");
    await sessionService.handleThreadIdle("thr_sched_0001");
    const quietAfterIdle = store.getSchedule(quietSchedule.id);
    assert.equal(quietAfterIdle?.lastStatus, "quiet_ok");
    assert.equal(quietAfterIdle?.state.lastOutcome, "quiet_ok");
    assert.equal(store.listItems(steward.id, { state: "needs_you" }).length, 0);

    // Global pause blocks automatic sweeps but manual trigger still runs.
    settingsService.updateSettings({
      quietHoursStart: null,
      quietHoursEnd: null,
      globalPaused: true,
    });
    clockRef.current += 60_000;
    const pausedSchedule = itemService.createSchedule({
      stewardId: steward.id,
      kind: "once",
      name: "Paused bypass",
      runAt: clockRef.current,
      prompt: "Run manually",
    });
    assert.equal(await scheduler.sweepOnce(), 0);
    assert.equal(sentMessages.length, 1);
    const manualWhilePaused = await scheduler.triggerScheduleNow(pausedSchedule.id);
    assert.equal(manualWhilePaused.triggered, true);
    assert.equal(sentMessages.length, 2);
    assert.equal(manualWhilePaused.schedule.lastStatus, "ok");

    // updateSchedule persists quietWhenOk toggles.
    const toggled = itemService.updateSchedule({
      scheduleId: pausedSchedule.id,
      quietWhenOk: true,
    });
    assert.equal(toggled.quietWhenOk, true);
  });

  it("serves global inbox, cross-steward schedules, console overview with 60s cached usage/hosts fallbacks, blueprint synthesis, and starter teams", async () => {
    let clock = Date.UTC(2026, 11, 25, 12, 0, 0);
    const { db } = createMigratedDb();
    const store = createStewardStore(db, () => clock);
    const channelStore = createStewardChannelStore(db, () => clock);
    const settingsService = createStewardSettingsService({ store, now: () => clock });

    const alpha = seedSteward(store, {
      slug: "alpha",
      name: "Alpha",
      avatar: { kind: "symbol", glyph: "AL", color: "#2563eb" },
    });
    const beta = seedSteward(store, {
      slug: "beta",
      name: "Beta",
      avatar: { kind: "dotcraft", seed: "beta-seed" },
    });

    const insertItem = (
      stewardId: string,
      title: string,
      state: "planned" | "working" | "waiting" | "needs_you" | "done" | "canceled",
      createdAt = clock,
    ) => {
      const item = store.insertItem({
        stewardId,
        title,
        description: `description for ${title}`,
        state,
        createdAt,
      } as never);
      store.appendItemEvent({
        itemUid: item.uid,
        stewardId,
        kind: "created",
        actor: "owner",
        body: title,
      });
      return item;
    };
    const itemPlanned = insertItem(alpha.id, "Plan release", "planned");
    const itemWorking = insertItem(alpha.id, "Fix CI", "working");
    const itemNeeds = insertItem(alpha.id, "Approve deploy", "needs_you");
    const itemDone = insertItem(alpha.id, "Ship notes", "done");
    const itemWaiting = insertItem(beta.id, "Wait on review", "waiting");
    const itemCanceled = insertItem(beta.id, "Cancel old idea", "canceled");

    const allInbox = settingsService.getGlobalInbox({});
    assert.equal(allInbox.items.length, 6);
    assert.equal(allInbox.needsYouCount, 1);
    assert.equal(allInbox.activeCount, 3);
    assert.equal(allInbox.closedCount, 2);
    assert.equal(allInbox.unseenTotal, 6);
    const enrichedAlpha = allInbox.items.find((item) => item.uid === itemNeeds.uid);
    assert.ok(enrichedAlpha);
    assert.equal(enrichedAlpha.stewardName, "Alpha");
    assert.equal(enrichedAlpha.stewardSlug, "alpha");
    assert.equal(enrichedAlpha.stewardAvatarSymbol, "AL");
    assert.equal(enrichedAlpha.stewardAvatarColor, "#2563eb");
    const enrichedBeta = allInbox.items.find((item) => item.uid === itemWaiting.uid);
    assert.equal(enrichedBeta?.stewardAvatar.kind, "dotcraft");
    assert.equal(enrichedBeta?.stewardAvatarSymbol, null);

    const needsOnly = settingsService.getGlobalInbox({ filter: "needs_you" });
    assert.deepEqual(needsOnly.items.map((item) => item.uid), [itemNeeds.uid]);
    const activeOnly = settingsService.getGlobalInbox({ filter: "active" });
    assert.equal(activeOnly.items.length, 3);
    assert.deepEqual(
      new Set(activeOnly.items.map((item) => item.uid)),
      new Set([itemPlanned.uid, itemWorking.uid, itemWaiting.uid]),
    );
    const closedOnly = settingsService.getGlobalInbox({ filter: "closed" });
    assert.deepEqual(
      new Set(closedOnly.items.map((item) => item.uid)),
      new Set([itemDone.uid, itemCanceled.uid]),
    );
    const queryOnly = settingsService.getGlobalInbox({ query: "deploy" });
    assert.deepEqual(queryOnly.items.map((item) => item.uid), [itemNeeds.uid]);
    const stewardOnly = settingsService.getGlobalInbox({ stewardId: beta.id });
    assert.equal(stewardOnly.items.length, 2);
    const limited = settingsService.getGlobalInbox({ limit: 2 });
    assert.equal(limited.items.length, 2);

    const alphaSchedule = store.insertSchedule({
      stewardId: alpha.id,
      kind: "cron",
      name: "Alpha daily",
      cronExpr: "0 9 * * *",
      quietWhenOk: true,
      enabled: true,
      nextRunAt: clock + 10_000,
    });
    const betaSchedule = store.insertSchedule({
      stewardId: beta.id,
      kind: "once",
      name: "Beta once",
      runAt: clock + 5_000,
      enabled: true,
      nextRunAt: clock + 5_000,
    });
    const allSchedules = settingsService.listAllSchedules();
    assert.equal(allSchedules.length, 2);
    assert.equal(allSchedules[0]?.id, betaSchedule.id);
    assert.equal(allSchedules[0]?.stewardName, "Beta");
    assert.equal(allSchedules[0]?.stewardAvatarSymbol, null);
    const alphaScheduleRow = allSchedules.find((entry) => entry.id === alphaSchedule.id);
    assert.equal(alphaScheduleRow?.stewardSlug, "alpha");
    assert.equal(alphaScheduleRow?.quietWhenOk, true);
    assert.equal(alphaScheduleRow?.stewardAvatarSymbol, "AL");

    // Seed a channel with messages & a run for per-steward console stats.
    const channel = channelStore.insertChannel({
      slug: "ops",
      name: "Ops",
      topology: "free",
      leadStewardId: alpha.id,
      maxTurns: 6,
      members: [
        { stewardId: alpha.id, position: 0 },
        { stewardId: beta.id, position: 1 },
      ],
    });
    channelStore.appendChannelMessage({
      channelId: channel.id,
      senderKind: "steward",
      senderStewardId: alpha.id,
      body: "Alpha update",
    });
    channelStore.appendChannelMessage({
      channelId: channel.id,
      senderKind: "steward",
      senderStewardId: beta.id,
      body: "Beta update",
    });
    channelStore.insertChannelRun({
      channelId: channel.id,
      topology: "sequential",
      status: "done",
      totalSteps: 2,
      steps: [
        {
          stewardId: alpha.id,
          stewardName: alpha.name,
          stewardSlug: alpha.slug,
          roleLabel: "1",
          phase: "sequential",
          instruction: "x",
          status: "done",
          summary: "a",
          threadId: "thr_a",
          startedAt: clock,
          finishedAt: clock,
          error: null,
        },
        {
          stewardId: beta.id,
          stewardName: beta.name,
          stewardSlug: beta.slug,
          roleLabel: "2",
          phase: "sequential",
          instruction: "y",
          status: "done",
          summary: "b",
          threadId: "thr_b",
          startedAt: clock,
          finishedAt: clock,
          error: null,
        },
      ],
      startedAt: clock,
      finishedAt: clock,
    });
    store.insertChat({
      stewardId: alpha.id,
      kind: "worker",
      title: "Worker",
      status: "active",
    });

    let usageCalls = 0;
    const consoleService = createStewardConsoleService({
      store,
      channelStore,
      hostsFetcher: async () => [
        { id: "host_local", name: "Local", status: "connected", kind: "desktop", lastSeenAt: 100 },
        { id: "host_remote", name: "Remote", status: "disconnected" },
      ],
      primaryHostFetcher: async () => "host_local",
      usageFetcher: async () => {
        usageCalls += 1;
        return {
          pi: {
            status: "ok",
            accountEmail: "owner@example.test",
            planLabel: "Pro",
            windows: [{ label: "5h", usedPercent: 42, resetsAt: "2026-12-25T17:00:00Z" }],
          },
          codex: { status: "unauthenticated" },
        };
      },
      now: () => clock,
    });
    const overview = await consoleService.getConsoleOverview({ rangeDays: 7 });
    assert.equal(overview.rangeDays, 7);
    assert.equal(overview.settings.locale, "auto");
    assert.equal(overview.hosts.length, 2);
    assert.equal(overview.hosts[0]?.isPrimary, true);
    assert.equal(overview.hosts[0]?.connected, true);
    assert.equal(overview.hosts[1]?.status, "disconnected");
    assert.equal(overview.hostsUnavailableReason, null);
    assert.equal(overview.quotaUnavailableReason, null);
    assert.equal(overview.providerUsage.length, 2);
    const piUsage = overview.providerUsage.find((entry) => entry.providerId === "pi");
    assert.equal(piUsage?.planLabel, "Pro");
    assert.equal(piUsage?.windows[0]?.usedPercent, 42);
    assert.equal("accountEmail" in (piUsage as unknown as Record<string, unknown>), false);
    assert.equal(
      overview.providerUsage.find((entry) => entry.providerId === "codex")?.status,
      "unauthenticated",
    );
    assert.deepEqual(overview.totals, {
      stewards: 2,
      activeStewards: 2,
      channels: 1,
      activeWorkers: 1,
      enabledSchedules: 2,
      needsYouCount: 1,
    });
    const alphaStats = overview.perSteward.find((entry) => entry.stewardId === alpha.id);
    assert.ok(alphaStats);
    assert.equal(alphaStats.itemsCreated, 4);
    assert.equal(alphaStats.itemsDone, 1);
    assert.equal(alphaStats.itemsNeedsYou, 1);
    assert.equal(alphaStats.messages, 1);
    assert.equal(alphaStats.runs, 1);
    const betaStats = overview.perSteward.find((entry) => entry.stewardId === beta.id);
    assert.equal(betaStats?.itemsCreated, 2);
    assert.equal(betaStats?.messages, 1);
    assert.equal(betaStats?.runs, 1);

    // 60s usage cache hit, then refresh after 61s.
    await consoleService.getConsoleOverview({ rangeDays: 30 });
    assert.equal(usageCalls, 1);
    clock += 61_000;
    await consoleService.getConsoleOverview({ rangeDays: 7 });
    assert.equal(usageCalls, 2);

    const degradedConsole = createStewardConsoleService({
      store,
      channelStore,
      hostsFetcher: async () => {
        throw new Error("hosts offline");
      },
      usageFetcher: async () => {
        throw new Error("quota endpoint missing");
      },
      now: () => clock,
    });
    const degraded = await degradedConsole.getConsoleOverview({ rangeDays: 7 });
    assert.deepEqual(degraded.hosts, []);
    assert.match(degraded.hostsUnavailableReason ?? "", /hosts offline/);
    assert.deepEqual(degraded.providerUsage, []);
    assert.match(degraded.quotaUnavailableReason ?? "", /quota endpoint missing/);
    const unsupportedConsole = createStewardConsoleService({
      store,
      channelStore,
      now: () => clock,
    });
    const unsupported = await unsupportedConsole.getConsoleOverview();
    assert.deepEqual(unsupported.hosts, []);
    assert.equal(unsupported.hostsUnavailableReason, "unsupported");
    assert.deepEqual(unsupported.providerUsage, []);
    assert.equal(unsupported.quotaUnavailableReason, "unsupported");

    // P1-4: listItems + getGlobalInbox support channelId filtering.
    const channelLinkedItem = store.insertItem({
      stewardId: alpha.id,
      title: "Channel linked inbox item",
      state: "planned",
      channelId: channel.id,
    });
    store.appendItemEvent({
      itemUid: channelLinkedItem.uid,
      stewardId: alpha.id,
      kind: "created",
      actor: "owner",
      body: channelLinkedItem.title,
    });
    assert.ok(
      store
        .listItems(alpha.id, { channelId: channel.id })
        .some((item) => item.uid === channelLinkedItem.uid),
    );
    const channelInbox = settingsService.getGlobalInbox({ channelId: channel.id });
    assert.deepEqual(
      channelInbox.items.map((item) => item.uid),
      [channelLinkedItem.uid],
    );

    // Blueprint synthesis is deterministic, zero-LLM, and bilingual.
    const zhBlueprint = synthesizeBlueprint("每天早上9点帮我做工程代码评审巡检");
    const zhAgain = synthesizeBlueprint("每天早上9点帮我做工程代码评审巡检");
    assert.deepEqual(zhBlueprint, zhAgain);
    assert.match(zhBlueprint.name, /工程/);
    assert.equal(zhBlueprint.avatarSpec.kind, "dotcraft");
    assert.ok(zhBlueprint.soulMarkdown.includes(zhBlueprint.name));
    assert.equal(zhBlueprint.starterSchedules.length, 1);
    assert.equal(zhBlueprint.starterSchedules[0]?.cronExpr, "0 9 * * *");
    assert.equal(zhBlueprint.starterSchedules[0]?.quietWhenOk, true);
    assert.equal(zhBlueprint.recommendedKind, "steward");

    const enBlueprint = synthesizeBlueprint(
      "Research brief and editorial writing every morning at 8:30",
    );
    assert.match(enBlueprint.name, /Research|Writing/);
    assert.ok(enBlueprint.soulMarkdown.startsWith(`# ${enBlueprint.name}`));
    assert.equal(enBlueprint.starterSchedules.length, 1);
    assert.equal(enBlueprint.starterSchedules[0]?.cronExpr, "30 8 * * *");
    const teamBlueprint = synthesizeBlueprint("Set up a team channel for release reviews");
    assert.equal(teamBlueprint.recommendedKind, "channel");

    // Curated starter teams.
    assert.ok(STEWARD_STARTER_TEAMS.length >= 2);
    const devSquad = STEWARD_STARTER_TEAMS.find((team) => team.id === "dev-squad");
    assert.ok(devSquad);
    assert.equal(devSquad.members.length, 3);
    assert.ok(devSquad.members.some((member) => /Engineering/i.test(member.name)));
    assert.ok(devSquad.members.some((member) => /QA/i.test(member.name)));
    assert.ok(devSquad.members.some((member) => /Release/i.test(member.name)));
    const researchDesk = STEWARD_STARTER_TEAMS.find((team) => team.id === "research-desk");
    assert.ok(researchDesk);
    assert.equal(researchDesk.members.length, 2);
    assert.ok(researchDesk.members.some((member) => /Analyst/i.test(member.name)));
    assert.ok(researchDesk.members.some((member) => /Writer/i.test(member.name)));
    void itemPlanned;
  });

  it("runs isolated #channel projections across free/sequential/review/debate topologies, handoffs, stop, forwarding, and lifecycle cleanup", async () => {
    const clock = Date.UTC(2026, 11, 25, 14, 0, 0);
    const clockRef = { current: clock };
    const { raw, db } = createMigratedDb();
    const store = createStewardStore(db, () => clockRef.current);
    const channelStore = createStewardChannelStore(db, () => clockRef.current);
    const projectionGate = createChannelProjectionGate();
    const { homeService, readdGuard } = makeHomeService(clockRef);

    let sessionService: ReturnType<typeof createStewardSessionService>;
    let threadCounter = 0;
    const spawnCalls: Array<Record<string, unknown>> = [];
    const spawnConfigs: Array<{ threadId: string; cfg: PluginAgentConfiguration; meta: Record<string, unknown> }> = [];
    const sendCalls: Array<{ threadId: string; text: string; mode: string }> = [];
    const stopCalls: string[] = [];
    const archiveCalls: string[] = [];
    const updateCalls: Array<Record<string, unknown>> = [];
    const outputs = new Map<string, string>();
    const knownThreads = new Set<string>();
    const outputFailThreads = new Set<string>();
    let metadataHook: ((threadId: string) => Promise<void> | void) | null = null;
    let spawnHook: ((threadId: string) => Promise<void> | void) | null = null;
    let stopHook: ((threadId: string) => Promise<void> | void) | null = null;
    const boundAtMetadata: Array<{ threadId: string; projectionThreadId: string | null }> = [];
    const disposeController = new AbortController();

    const threads = {
      spawn: async (args: unknown) => {
        const record = args as Record<string, unknown>;
        spawnCalls.push(record);
        threadCounter += 1;
        const threadId = `thr_chan_${String(threadCounter).padStart(4, "0")}`;
        knownThreads.add(threadId);
        const meta = (record.pluginMetadata ?? {}) as Record<string, unknown>;
        const cfg = sessionService.configureAgent(
          makeAgentContext({
            threadId,
            pluginMetadata: meta,
            projectId: typeof record.projectId === "string" ? record.projectId : undefined,
          }),
        );
        spawnConfigs.push({ threadId, cfg, meta });
        if (spawnHook) await spawnHook(threadId);
        return { id: threadId, environmentId: "env_placeholder" } as never;
      },
      send: async (args: unknown) => {
        const record = args as Record<string, unknown>;
        const input = Array.isArray(record.input)
          ? (record.input[0] as { text?: string } | undefined)
          : undefined;
        sendCalls.push({
          threadId: String(record.threadId),
          text: input?.text ?? "",
          mode: String(record.mode ?? ""),
        });
        return { delivery: "sent" } as never;
      },
      get: async (args: { threadId: string }) => {
        if (!knownThreads.has(args.threadId)) throw new Error("thread not found");
        return { id: args.threadId } as never;
      },
      update: async (args: unknown) => {
        updateCalls.push(args as Record<string, unknown>);
        return { id: String((args as { threadId?: string }).threadId ?? "") } as never;
      },
      updatePluginMetadata: async (args: { threadId: string; remove?: string[] }) => {
        const projection = channelStore.findChannelProjectionByThreadId(args.threadId);
        boundAtMetadata.push({
          threadId: args.threadId,
          projectionThreadId: projection?.threadId ?? null,
        });
        if (metadataHook) await metadataHook(args.threadId);
        return {} as never;
      },
      stop: async (args: { threadId: string }) => {
        stopCalls.push(args.threadId);
        if (stopHook) await stopHook(args.threadId);
        return {} as never;
      },
      archive: async (args: { threadId: string }) => {
        archiveCalls.push(args.threadId);
        return {} as never;
      },
      output: async (args: { threadId: string }) => {
        if (outputFailThreads.has(args.threadId)) {
          throw new Error("output unavailable");
        }
        return { output: outputs.get(args.threadId) ?? "" };
      },
    };

    sessionService = createStewardSessionService({
      store,
      homeService,
      readdGuard,
      channelStore,
      channelProjectionGate: projectionGate,
      threads,
      now: () => clockRef.current,
    });
    const invalidations: string[][] = [];
    const publishes: Array<{ channel: string; payload: unknown }> = [];
    const itemService = createStewardItemService({
      store,
      homeService,
      sessionService,
      invalidate: (tags) => invalidations.push([...tags]),
      publish: (channel, payload) => publishes.push({ channel, payload }),
      now: () => clockRef.current,
    });
    const channelService: StewardChannelService = createStewardChannelService({
      pluginId: "steward",
      store,
      channelStore,
      itemService,
      threads,
      projectionGate,
      invalidate: (tags) => invalidations.push([...tags]),
      publish: (channel, payload) => publishes.push({ channel, payload }),
      disposeSignal: disposeController.signal,
      now: () => clockRef.current,
    });
    sessionService.setChannelLifecycle(channelService);

    const alpha = seedSteward(store, { slug: "alpha", name: "Alpha Lead" });
    const beta = seedSteward(store, { slug: "beta", name: "Beta Reviewer" });
    const gamma = seedSteward(store, { slug: "gamma", name: "Gamma Writer" });
    homeService.setCachedMemory(alpha.id, "# MEMORY\n- Alpha remembers release freeze Friday.");
    homeService.setCachedMemory(beta.id, "# MEMORY\n- Beta prefers terse checklists.");
    homeService.setCachedMemory(gamma.id, "# MEMORY\n- Gamma writes crisp summaries.");

    // Seed a single-steward Home chat thread to verify strict projection isolation.
    const homeChat = sessionService.ensureHomeChat(alpha);
    store.updateChat(homeChat.id, { threadId: "thr_home_alpha" });

    const completeCurrentStep = async (
      channelId: string,
      output: string,
    ): Promise<void> => {
      const run = channelStore.getActiveChannelRun(channelId);
      assert.ok(run, "expected an active channel run");
      const step = run.steps[run.currentStep];
      assert.ok(step, "expected active step");
      const threadId =
        step.threadId ??
        channelStore.getChannelProjection(channelId, step.stewardId)?.threadId ??
        null;
      assert.ok(threadId, "expected projection threadId for active step");
      outputs.set(threadId, output);
      await sessionService.handleThreadIdle(threadId);
    };

    // --- free topology + mention routing + zero-await binding + early idle safety ---
    const freeChannel = channelService.createChannel({
      name: "Free Desk",
      description: "Open discussion",
      topology: "free",
      leadStewardId: alpha.id,
      maxTurns: 6,
      members: [
        { stewardId: alpha.id, position: 0, roleLabel: "Lead" },
        { stewardId: beta.id, position: 1, roleLabel: "Reviewer" },
        { stewardId: gamma.id, position: 2, roleLabel: "Writer" },
      ],
    });
    assert.equal(freeChannel.slug, "free-desk");
    assert.equal(freeChannel.members.length, 3);
    assert.equal(freeChannel.messages.length, 1);

    metadataHook = async () => {};
    const freePost = await channelService.postChannelMessage({
      channelId: freeChannel.id,
      text: "@beta please verify the release checklist",
    });
    metadataHook = null;
    assert.deepEqual(freePost.message.mentions, [beta.id]);
    assert.ok(freePost.run);
    assert.equal(freePost.run.topology, "free");
    assert.equal(freePost.run.steps.length, 1);
    assert.equal(freePost.run.steps[0]?.stewardId, beta.id);
    assert.equal(boundAtMetadata.length, 1);
    assert.equal(
      boundAtMetadata[0]?.projectionThreadId,
      boundAtMetadata[0]?.threadId,
      "projection threadId must be bound synchronously before updatePluginMetadata",
    );
    const betaSpawn = spawnCalls[spawnCalls.length - 1];
    assert.equal(betaSpawn?.visibility, "hidden");
    assert.equal(betaSpawn?.originPluginId, "steward");
    assert.deepEqual(betaSpawn?.environment, {
      type: "reuse",
      environmentId: beta.homeEnvironmentId,
    });
    assert.equal(betaSpawn?.projectId, beta.projectId);
    const betaMeta = betaSpawn?.pluginMetadata as Record<string, unknown>;
    assert.equal(betaMeta.chatKind, "channel_projection");
    assert.equal(betaMeta.channelId, freeChannel.id);
    assert.equal(betaMeta.stewardId, beta.id);
    assert.equal(typeof betaMeta.spawnNonce, "string");

    const betaProjection = channelStore.getChannelProjection(freeChannel.id, beta.id);
    assert.ok(betaProjection?.threadId);
    assert.notEqual(betaProjection.threadId, "thr_home_alpha");
    assert.equal(store.getChatByThreadId(betaProjection.threadId), null);

    const betaConfigDuringSpawn = spawnConfigs[spawnConfigs.length - 1]?.cfg;
    assert.ok(betaConfigDuringSpawn);
    assert.deepEqual(betaConfigDuringSpawn.tools, ["steward_items", "steward_memory"]);
    assert.deepEqual(betaConfigDuringSpawn.skills, []);
    assert.match(betaConfigDuringSpawn.instructions ?? "", /<steward-channel-context>/);
    assert.match(betaConfigDuringSpawn.instructions ?? "", /<steward-memory-data/);
    assert.match(betaConfigDuringSpawn.instructions ?? "", /Free Desk/);

    // Bound projection thread stays authenticated; spoofed channelId fails closed.
    const boundConfig = sessionService.configureAgent(
      makeAgentContext({
        threadId: betaProjection.threadId,
        pluginMetadata: betaMeta,
      }),
    );
    assert.deepEqual(boundConfig.tools, ["steward_items", "steward_memory"]);
    const spoofedConfig = sessionService.configureAgent(
      makeAgentContext({
        threadId: betaProjection.threadId,
        pluginMetadata: { ...betaMeta, channelId: "chn_spoofed" },
      }),
    );
    assert.deepEqual(spoofedConfig, { tools: [], skills: [] });

    outputs.set(betaProjection.threadId, "Beta confirms checklist is ready.");
    await sessionService.handleThreadIdle(betaProjection.threadId);
    const freeDone = channelStore.getChannelRun(freePost.run.id);
    assert.equal(freeDone?.status, "done");
    assert.equal(freeDone?.summary, "Beta confirms checklist is ready.");
    const freeDetail = channelService.getChannel(freeChannel.id);
    assert.ok(
      freeDetail.messages.some(
        (message) =>
          message.senderKind === "steward" &&
          message.senderStewardId === beta.id &&
          message.body.includes("checklist is ready"),
      ),
    );
    assert.ok(invalidations.flat().includes("channels:list"));
    assert.ok(publishes.some((entry) => entry.channel === "channels"));
    assert.ok(publishes.some((entry) => entry.channel === `channel:${freeChannel.id}`));

    // Free fallback goes to lead; simulate early idle during updatePluginMetadata (no deadlock).
    let earlyIdleRan = false;
    metadataHook = async (threadId) => {
      outputs.set(threadId, "Lead early reply");
      earlyIdleRan = true;
      await channelService.handleThreadIdle(threadId);
    };
    const freeFallback = await channelService.postChannelMessage({
      channelId: freeChannel.id,
      text: "Unmentioned message should route to lead",
    });
    metadataHook = null;
    assert.ok(earlyIdleRan);
    assert.ok(freeFallback.run);
    assert.equal(freeFallback.run.steps[0]?.stewardId, alpha.id);
    assert.equal(channelStore.getChannelRun(freeFallback.run.id)?.status, "done");

    // Projection thread can use steward_items and links created items to channel.
    const projectionThreadId =
      channelStore.getChannelProjection(freeChannel.id, alpha.id)?.threadId ?? null;
    assert.ok(projectionThreadId);
    const spillDir = `/tmp/steward-channel-spills-${Date.now()}`;
    const workPort = createStewardWorkPort({ store, now: () => clockRef.current });
    const tools = createStewardToolDefinitions({
      store,
      channelStore,
      homeService,
      readdGuard,
      itemService,
      workPort,
      spillStore: createSpillStore({ resolveDir: () => spillDir }),
      now: () => clockRef.current,
    });
    const toolCtx = {
      threadId: projectionThreadId,
      projectId: "proj_sample0001",
      callId: "call_channel_1",
      signal: new AbortController().signal,
    } as PluginAgentToolContext;
    const createdViaTool = await tools[0].execute(
      { action: "create", title: "Projection handoff item" },
      toolCtx,
    );
    assert.equal(
      typeof createdViaTool === "object" &&
        createdViaTool !== null &&
        "isError" in createdViaTool &&
        createdViaTool.isError === true,
      false,
    );
    const toolItem = store
      .listItems(alpha.id)
      .find((item) => item.title === "Projection handoff item");
    assert.equal(toolItem?.channelId, freeChannel.id);

    const askViaTool = await tools[0].execute(
      {
        action: "ask",
        title: "Projection ask item",
        decisions: [{ prompt: "Proceed?", options: [{ label: "Yes", value: "yes" }] }],
      },
      toolCtx,
    );
    assert.equal(
      typeof askViaTool === "object" &&
        askViaTool !== null &&
        "isError" in askViaTool &&
        askViaTool.isError === true,
      false,
    );
    const askToolItem = store
      .listItems(alpha.id)
      .find((item) => item.title === "Projection ask item");
    assert.equal(askToolItem?.channelId, freeChannel.id);
    for (const forbiddenTool of [tools[2], tools[3]]) {
      const denied = await forbiddenTool.execute({ action: "list" }, toolCtx);
      assert.equal(
        typeof denied === "object" &&
          denied !== null &&
          "isError" in denied &&
          denied.isError === true,
        true,
      );
      const content = (denied as { content?: Array<{ text?: string }> }).content;
      assert.match(content?.[0]?.text ?? "", /WORKER_TOOL_FORBIDDEN/);
    }

    // P1-2: superseding a run stops old thread first and stale idle cannot complete run2.
    const supersedeOne = await channelService.postChannelMessage({
      channelId: freeChannel.id,
      text: "Supersede run one",
    });
    assert.ok(supersedeOne.run);
    const oldSupersededThread =
      channelStore.getChannelProjection(freeChannel.id, alpha.id)?.threadId ?? null;
    assert.ok(oldSupersededThread);
    stopHook = async (threadId) => {
      if (threadId === oldSupersededThread) {
        await sessionService.handleThreadIdle(threadId, "Stale superseded output");
      }
    };
    const supersedeTwo = await channelService.postChannelMessage({
      channelId: freeChannel.id,
      text: "Supersede run two",
    });
    stopHook = null;
    assert.ok(supersedeTwo.run);
    assert.equal(channelStore.getChannelRun(supersedeTwo.run.id)?.status, "running");
    assert.equal(
      channelStore.getChannelRun(supersedeTwo.run.id)?.steps[0]?.status,
      "running",
    );
    assert.equal(
      channelStore
        .listChannelMessages(freeChannel.id)
        .some(
          (message) =>
            message.runId === supersedeTwo.run?.id &&
            message.body.includes("Stale superseded output"),
        ),
      false,
    );
    await completeCurrentStep(freeChannel.id, "Fresh supersede output");
    const supersedeDone = channelStore.getChannelRun(supersedeTwo.run.id);
    assert.equal(supersedeDone?.status, "done");
    assert.equal(supersedeDone?.summary, "Fresh supersede output");

    // --- sequential topology: ordered by position, prior outputs forwarded ---
    const seqChannel = channelService.createChannel({
      name: "Sequential Desk",
      topology: "sequential",
      maxTurns: 6,
      members: [
        { stewardId: gamma.id, position: 2, roleLabel: "Synthesis" },
        { stewardId: alpha.id, position: 0, roleLabel: "Draft" },
        { stewardId: beta.id, position: 1, roleLabel: "Refine" },
      ],
    });
    sendCalls.length = 0;
    const seqPost = await channelService.postChannelMessage({
      channelId: seqChannel.id,
      text: "Plan the release",
    });
    assert.ok(seqPost.run);
    assert.deepEqual(
      seqPost.run.steps.map((step) => step.stewardId),
      [alpha.id, beta.id, gamma.id],
    );
    await completeCurrentStep(seqChannel.id, "Alpha draft");
    await completeCurrentStep(seqChannel.id, "Beta refinement");
    const dispatchedTexts = [
      ...spawnCalls.map((call) => {
        const input = Array.isArray(call.input)
          ? (call.input[0] as { text?: string } | undefined)
          : undefined;
        return input?.text ?? "";
      }),
      ...sendCalls.map((call) => call.text),
    ];
    assert.ok(
      dispatchedTexts.some((text) => text.includes("Alpha draft")),
      "next sequential step must receive prior summaries",
    );
    await completeCurrentStep(seqChannel.id, "Gamma final synthesis");
    const seqDone = channelStore.getChannelRun(seqPost.run.id);
    assert.equal(seqDone?.status, "done");
    assert.equal(seqDone?.totalSteps, 3);
    assert.deepEqual(
      seqDone?.steps.map((step) => step.status),
      ["done", "done", "done"],
    );

    // Topology planner caps steps at maxTurns (max 12).
    const capped = planChannelTopology({
      topology: "sequential",
      maxTurns: 2,
      members: [alpha, beta, gamma].map((steward, index) => ({
        stewardId: steward.id,
        stewardName: steward.name,
        stewardSlug: steward.slug,
        position: index,
      })),
    });
    assert.equal(capped.length, 2);
    assert.equal(
      planChannelTopology({
        topology: "sequential",
        maxTurns: 99,
        members: [
          {
            stewardId: alpha.id,
            stewardName: alpha.name,
            stewardSlug: alpha.slug,
            position: 0,
          },
        ],
      }).length,
      1,
    );

    // --- review topology: draft -> review -> bounded revision on Needs revision ---
    const reviewChannel = channelService.createChannel({
      name: "Review Desk",
      topology: "review",
      leadStewardId: alpha.id,
      maxTurns: 6,
      members: [
        { stewardId: alpha.id, position: 0, roleLabel: "Producer" },
        { stewardId: beta.id, position: 1, roleLabel: "Reviewer" },
      ],
    });
    const reviewPost = await channelService.postChannelMessage({
      channelId: reviewChannel.id,
      text: "Propose a migration plan",
    });
    assert.ok(reviewPost.run);
    assert.equal(reviewPost.run.steps.length, 2);
    assert.equal(reviewPost.run.steps[0]?.phase, "draft");
    assert.equal(reviewPost.run.steps[0]?.stewardId, alpha.id);
    assert.equal(reviewPost.run.steps[1]?.phase, "review");
    assert.equal(reviewPost.run.steps[1]?.stewardId, beta.id);
    await completeCurrentStep(reviewChannel.id, "Draft v1 proposal");
    await completeCurrentStep(
      reviewChannel.id,
      "Needs revision: fix rollback path and add a migration test.",
    );
    const midReview = channelStore.getActiveChannelRun(reviewChannel.id);
    assert.ok(midReview);
    assert.equal(midReview.totalSteps, 3);
    assert.equal(midReview.currentStep, 2);
    assert.equal(midReview.steps[2]?.phase, "revision");
    assert.equal(midReview.steps[2]?.stewardId, alpha.id);
    await completeCurrentStep(reviewChannel.id, "Revised proposal with rollback steps");
    const reviewDone = channelStore.getChannelRun(reviewPost.run.id);
    assert.equal(reviewDone?.status, "done");
    assert.equal(reviewDone?.totalSteps, 3);
    assert.equal(reviewNeedsRevision("LGTM approved"), false);
    assert.equal(reviewNeedsRevision("请修改后再提交"), true);

    // Review LGTM finishes in 2 steps without revision.
    const reviewLgtm = await channelService.postChannelMessage({
      channelId: reviewChannel.id,
      text: "Propose a small docs fix",
    });
    assert.ok(reviewLgtm.run);
    await completeCurrentStep(reviewChannel.id, "Draft docs fix");
    await completeCurrentStep(reviewChannel.id, "LGTM approved");
    const lgtmDone = channelStore.getChannelRun(reviewLgtm.run.id);
    assert.equal(lgtmDone?.status, "done");
    assert.equal(lgtmDone?.totalSteps, 2);

    // --- debate topology: distinct stances + lead synthesis ---
    const debateChannel = channelService.createChannel({
      name: "Debate Desk",
      topology: "debate",
      leadStewardId: alpha.id,
      maxTurns: 6,
      members: [
        { stewardId: alpha.id, position: 0 },
        { stewardId: beta.id, position: 1 },
        { stewardId: gamma.id, position: 2 },
      ],
    });
    sendCalls.length = 0;
    const debatePost = await channelService.postChannelMessage({
      channelId: debateChannel.id,
      text: "Should we adopt feature flags?",
    });
    assert.ok(debatePost.run);
    assert.ok(debatePost.run.steps.length >= 3);
    assert.equal(debatePost.run.steps[0]?.phase, "stance");
    assert.equal(debatePost.run.steps[1]?.phase, "stance");
    assert.notEqual(
      debatePost.run.steps[0]?.instruction,
      debatePost.run.steps[1]?.instruction,
    );
    const synthesisStep = debatePost.run.steps[debatePost.run.steps.length - 1];
    assert.equal(synthesisStep?.phase, "synthesis");
    assert.equal(synthesisStep?.stewardId, alpha.id);
    const debateOutputs = ["Pro: faster rollouts", "Con: config sprawl risk", "Independent: add guardrails", "Lead verdict: adopt with guardrails"];
    for (const output of debateOutputs) {
      if (channelStore.getActiveChannelRun(debateChannel.id)) {
        await completeCurrentStep(debateChannel.id, output);
      }
    }
    const debateDone = channelStore.getChannelRun(debatePost.run.id);
    assert.equal(debateDone?.status, "done");
    assert.ok(
      sendCalls.some((call) => call.text.includes("Pro: faster rollouts")),
      "synthesis step must see prior stances",
    );

    // --- stopChannelRun aborts active thread and ignores stale idle output ---
    const stopPost = await channelService.postChannelMessage({
      channelId: seqChannel.id,
      text: "Long sequential job to stop",
    });
    assert.ok(stopPost.run);
    const stopThreadId =
      channelStore.getChannelProjection(seqChannel.id, alpha.id)?.threadId ?? null;
    assert.ok(stopThreadId);
    const stopped = await channelService.stopChannelRun({ channelId: seqChannel.id });
    assert.equal(stopped.stopped, true);
    assert.equal(stopped.run?.status, "stopped");
    assert.ok(stopCalls.includes(stopThreadId));
    assert.equal(
      stopped.run?.steps.every((step) => step.status === "stopped"),
      true,
    );
    const messageCountBeforeStale = channelStore.listChannelMessages(seqChannel.id).length;
    outputs.set(stopThreadId, "Stale output after stop");
    await sessionService.handleThreadIdle(stopThreadId);
    assert.equal(channelStore.getChannelRun(stopPost.run.id)?.status, "stopped");
    assert.equal(
      channelStore.listChannelMessages(seqChannel.id).length,
      messageCountBeforeStale,
    );

    // --- forwardMessageToChannel & createChannelHandoffItem ---
    const forwarded = await channelService.forwardMessageToChannel({
      channelId: freeChannel.id,
      quoteText: "Line one\nLine two",
      note: "FYI from Home",
      fromStewardId: alpha.id,
    });
    assert.ok(forwarded.message.body.includes("[Alpha Lead]"));
    assert.ok(forwarded.message.body.includes("> Line one"));
    assert.ok(forwarded.message.body.includes("> Line two"));
    assert.ok(forwarded.message.body.includes("FYI from Home"));
    await channelService.stopChannelRun({ channelId: freeChannel.id });

    const handoff = await channelService.createChannelHandoffItem({
      channelId: freeChannel.id,
      stewardId: beta.id,
      title: "Ship release checklist",
      description: "Verify rollback steps before shipping.",
      state: "working",
    });
    assert.equal(handoff.item.channelId, freeChannel.id);
    assert.equal(handoff.item.stewardId, beta.id);
    assert.equal(handoff.item.state, "working");
    assert.equal(handoff.message.senderKind, "handoff");
    assert.equal(handoff.message.handoffItemUid, handoff.item.uid);
    assert.equal(handoff.message.mentions.includes(beta.id), true);
    assert.equal(
      handoff.channel.handoffItems.some((item) => item.uid === handoff.item.uid),
      true,
    );
    assert.equal(
      itemService
        .listItems(beta.id, { channelId: freeChannel.id })
        .some((item) => item.uid === handoff.item.uid),
      true,
    );
    invalidations.length = 0;
    await itemService.updateItem({
      uid: handoff.item.uid,
      expectedVersion: handoff.item.version,
      statusNote: "Channel item updated",
    });
    assert.ok(invalidations.flat().includes(`channel:${freeChannel.id}`));

    await assert.rejects(
      () =>
        channelService.createChannelHandoffItem({
          channelId: reviewChannel.id,
          stewardId: gamma.id,
          title: "Non-member handoff",
        }),
      (error: unknown) =>
        error instanceof experimental_PluginRpcRefusal && error.code === "invalid",
    );
    const reviewUserMessage = [...channelService.getChannel(reviewChannel.id).messages]
      .reverse()
      .find((message) => message.senderKind === "user");
    assert.ok(reviewUserMessage);
    const linkedHandoff = await channelService.createChannelHandoffItem({
      channelId: reviewChannel.id,
      messageId: reviewUserMessage.id,
      title: "Linked handoff",
    });
    assert.equal(linkedHandoff.message.id, reviewUserMessage.id);
    assert.equal(linkedHandoff.message.handoffItemUid, linkedHandoff.item.uid);
    const linkedDetail = channelService.getChannel(reviewChannel.id);
    assert.equal(
      linkedDetail.messages.find((message) => message.id === reviewUserMessage.id)
        ?.handoffItemUid,
      linkedHandoff.item.uid,
    );
    assert.equal(
      linkedDetail.handoffItems.some((item) => item.uid === linkedHandoff.item.uid),
      true,
    );

    // P1-3: archiving/deleting a channel projection cancels pending asks first.
    const askChannel = channelService.createChannel({
      name: "Ask Desk",
      topology: "free",
      members: [{ stewardId: alpha.id, position: 0 }],
    });
    const askPost = await channelService.postChannelMessage({
      channelId: askChannel.id,
      text: "Prepare pending ask",
    });
    assert.ok(askPost.run);
    await completeCurrentStep(askChannel.id, "Ask projection ready");
    const askProjectionThread =
      channelStore.getChannelProjection(askChannel.id, alpha.id)?.threadId ?? null;
    assert.ok(askProjectionThread);
    const pendingItemService = createStewardItemService({
      store,
      homeService,
      sessionService,
      ui: {
        requestInput: ((
          _request: unknown,
          options?: { readonly signal?: AbortSignal },
        ) =>
          new Promise((_resolve, reject) => {
            options?.signal?.addEventListener(
              "abort",
              () => reject(new Error("aborted")),
              { once: true },
            );
          })) as never,
      },
      now: () => clockRef.current,
    });
    sessionService.setAskGuard(pendingItemService);
    const pendingAskPromise = pendingItemService.askOwner({
      steward: alpha,
      threadId: askProjectionThread,
      callId: "call_ask_projection",
      channelId: askChannel.id,
      title: "Projection pending ask",
      decisions: [
        {
          prompt: "Approve from projection?",
          options: [{ label: "Yes", value: "yes" }],
        },
      ],
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(pendingItemService.hasPendingAskForThread(askProjectionThread), true);
    sessionService.handleThreadArchived(askProjectionThread);
    const pendingAskOutcome = await pendingAskPromise;
    assert.equal(pendingAskOutcome.outcome, "interrupted");
    assert.equal(pendingItemService.hasPendingAskForThread(askProjectionThread), false);
    const pendingAskItem = store
      .listItems(alpha.id)
      .find((item) => item.title === "Projection pending ask");
    assert.equal(pendingAskItem?.channelId, askChannel.id);
    assert.equal(pendingAskItem?.pendingInteractionId, null);

    // P2-7: removing the active channel speaker stops the run and cleans projections first.
    const removeChannel = channelService.createChannel({
      name: "Removal Desk",
      topology: "sequential",
      members: [
        { stewardId: alpha.id, position: 0 },
        { stewardId: beta.id, position: 1 },
      ],
    });
    const removePost = await channelService.postChannelMessage({
      channelId: removeChannel.id,
      text: "Run before removing active speaker",
    });
    assert.ok(removePost.run);
    const removedAlphaThread =
      channelStore.getChannelProjection(removeChannel.id, alpha.id)?.threadId ?? null;
    assert.ok(removedAlphaThread);
    const removedMemberChannel = await channelService.updateChannel({
      channelId: removeChannel.id,
      memberStewardIds: [beta.id],
    });
    assert.deepEqual(
      removedMemberChannel.members.map((member) => member.stewardId),
      [beta.id],
    );
    assert.equal(channelStore.getChannelRun(removePost.run.id)?.status, "stopped");
    assert.equal(channelStore.getChannelProjection(removeChannel.id, alpha.id), null);
    assert.ok(stopCalls.includes(removedAlphaThread));
    assert.ok(archiveCalls.includes(removedAlphaThread));
    const afterRemovePost = await channelService.postChannelMessage({
      channelId: removeChannel.id,
      text: "Run with remaining member",
    });
    assert.ok(afterRemovePost.run);
    assert.equal(afterRemovePost.run.steps[0]?.stewardId, beta.id);
    await channelService.stopChannelRun({ channelId: removeChannel.id });

    // --- handleThreadFailed / handleThreadDeleted resolve runs promptly ---
    const deleteRunPost = await channelService.postChannelMessage({
      channelId: freeChannel.id,
      text: "@beta handle the deleted-thread case",
    });
    assert.ok(deleteRunPost.run);
    const deletedThreadId =
      channelStore.getChannelProjection(freeChannel.id, beta.id)?.threadId ?? null;
    assert.ok(deletedThreadId);
    sessionService.handleThreadDeleted(deletedThreadId);
    assert.equal(channelStore.getChannelRun(deleteRunPost.run.id)?.status, "failed");
    assert.equal(channelStore.getChannelProjection(freeChannel.id, beta.id)?.threadId, null);
    const respawnPost = await channelService.postChannelMessage({
      channelId: freeChannel.id,
      text: "@beta retry after deletion",
    });
    assert.ok(respawnPost.run);
    const respawnedThreadId =
      channelStore.getChannelProjection(freeChannel.id, beta.id)?.threadId ?? null;
    assert.ok(respawnedThreadId);
    assert.notEqual(respawnedThreadId, deletedThreadId);
    channelService.handleThreadFailed(respawnedThreadId);
    assert.equal(channelStore.getChannelRun(respawnPost.run.id)?.status, "failed");

    // --- idle projection reaper stops >=25m idle projections, protects active runs ---
    const reapPost = await channelService.postChannelMessage({
      channelId: seqChannel.id,
      text: "Complete then go idle",
    });
    assert.ok(reapPost.run);
    const reapThreadId =
      channelStore.getChannelProjection(seqChannel.id, alpha.id)?.threadId ?? null;
    assert.ok(reapThreadId);
    const reapOutputs = ["Done 1", "Done 2", "Done 3"];
    for (const output of reapOutputs) {
      if (channelStore.getActiveChannelRun(seqChannel.id)) {
        await completeCurrentStep(seqChannel.id, output);
      }
    }
    assert.equal(channelStore.getChannelRun(reapPost.run.id)?.status, "done");
    clockRef.current += STEWARD_IDLE_REAP_MS + 60_000;
    const reaped = await sessionService.reapIdleHiddenThreads(clockRef.current);
    assert.ok(reaped.includes(reapThreadId));
    const reapProjectionBefore = channelStore.getChannelProjection(seqChannel.id, alpha.id);
    await sessionService.handleThreadIdle(reapThreadId, "Stale idle after reap");
    const reapProjectionAfter = channelStore.getChannelProjection(seqChannel.id, alpha.id);
    assert.equal(
      reapProjectionAfter?.lastActivityAt,
      reapProjectionBefore?.lastActivityAt,
    );
    const reapedAgain = await sessionService.reapIdleHiddenThreads(clockRef.current);
    assert.equal(reapedAgain.includes(reapThreadId), false);

    // --- switchStewardRuntime detaches projections and next turn spawns on new runtime ---
    const switchPost = await channelService.postChannelMessage({
      channelId: freeChannel.id,
      text: "@gamma draft a note",
    });
    assert.ok(switchPost.run);
    const gammaOldThread =
      channelStore.getChannelProjection(freeChannel.id, gamma.id)?.threadId ?? null;
    assert.ok(gammaOldThread);
    await channelService.stopChannelRun({ channelId: freeChannel.id });
    const switched = await sessionService.switchStewardRuntime({
      stewardId: gamma.id,
      providerId: "codex",
      model: "model-beta",
    });
    assert.equal(switched.handoffMode, "recreated");
    assert.ok(stopCalls.includes(gammaOldThread));
    assert.ok(archiveCalls.includes(gammaOldThread));
    assert.equal(channelStore.getChannelProjection(freeChannel.id, gamma.id)?.threadId, null);
    const spawnCountBefore = spawnCalls.length;
    const afterSwitchPost = await channelService.postChannelMessage({
      channelId: freeChannel.id,
      text: "@gamma draft after switch",
    });
    assert.ok(afterSwitchPost.run);
    assert.equal(spawnCalls.length, spawnCountBefore + 1);
    const newGammaSpawn = spawnCalls[spawnCalls.length - 1];
    assert.equal(newGammaSpawn?.providerId, "codex");
    assert.equal(newGammaSpawn?.model, "model-beta");
    await channelService.stopChannelRun({ channelId: freeChannel.id });

    // In-place model switch updates existing projection threads.
    updateCalls.length = 0;
    await sessionService.switchStewardRuntime({
      stewardId: alpha.id,
      model: "model-gamma",
    });
    assert.ok(
      updateCalls.some(
        (call) =>
          typeof call.threadId === "string" &&
          call.threadId === channelStore.getChannelProjection(seqChannel.id, alpha.id)?.threadId &&
          call.model === "model-gamma",
      ),
    );

    // P2-2: host move stops projection threads before copying Home files.
    const hostChannel = channelService.createChannel({
      name: "Host Move Desk",
      topology: "free",
      members: [{ stewardId: alpha.id, position: 0 }],
    });
    const hostPost = await channelService.postChannelMessage({
      channelId: hostChannel.id,
      text: "Prepare host move",
    });
    assert.ok(hostPost.run);
    const hostThread =
      channelStore.getChannelProjection(hostChannel.id, alpha.id)?.threadId ?? null;
    assert.ok(hostThread);
    await completeCurrentStep(hostChannel.id, "Ready for host move");
    const originalCopy = homeService.copyStewardHomeFiles;
    let stopSnapshotAtCopy: string[] = [];
    homeService.copyStewardHomeFiles = async (copyArgs) => {
      stopSnapshotAtCopy = [...stopCalls];
      return originalCopy(copyArgs);
    };
    const hostSwitched = await sessionService.switchStewardRuntime({
      stewardId: alpha.id,
      hostId: "host_remote",
    });
    assert.equal(hostSwitched.handoffMode, "recreated");
    assert.ok(stopSnapshotAtCopy.includes(hostThread));
    homeService.copyStewardHomeFiles = originalCopy;

    // P1-1: deleting a steward while a projection spawn is in flight orphans and cleans the thread.
    const delta = seedSteward(store, { slug: "delta", name: "Delta Steward" });
    const deltaChannel = channelService.createChannel({
      name: "Delta Desk",
      topology: "free",
      members: [{ stewardId: delta.id, position: 0 }],
    });
    let releaseSpawn!: () => void;
    const spawnGate = new Promise<void>((resolve) => {
      releaseSpawn = resolve;
    });
    let markSpawnStarted!: () => void;
    const spawnStarted = new Promise<void>((resolve) => {
      markSpawnStarted = resolve;
    });
    let deltaOrphanThread = "";
    spawnHook = async (threadId) => {
      deltaOrphanThread = threadId;
      markSpawnStarted();
      await spawnGate;
    };
    const deltaPostPromise = channelService.postChannelMessage({
      channelId: deltaChannel.id,
      text: "Start before steward deletion",
    });
    await spawnStarted;
    const deltaDeleted = await sessionService.deleteSteward(delta.id);
    assert.equal(deltaDeleted, true);
    releaseSpawn();
    const deltaPost = await deltaPostPromise;
    spawnHook = null;
    assert.ok(deltaOrphanThread);
    assert.ok(stopCalls.includes(deltaOrphanThread));
    assert.ok(archiveCalls.includes(deltaOrphanThread));
    assert.equal(channelStore.getChannelProjection(deltaChannel.id, delta.id), null);
    assert.equal(deltaPost.run?.status, "stopped");

    // --- deleteSteward aborts runs involving steward and cleans projections ---
    const delChannel = channelService.createChannel({
      name: "Deletion Desk",
      topology: "sequential",
      members: [
        { stewardId: alpha.id, position: 0 },
        { stewardId: beta.id, position: 1 },
      ],
    });
    const delPost = await channelService.postChannelMessage({
      channelId: delChannel.id,
      text: "Run across alpha then beta",
    });
    assert.ok(delPost.run);
    const betaProjectionThreads = channelStore
      .listProjectionsForSteward(beta.id)
      .map((projection) => projection.threadId)
      .filter((threadId): threadId is string => Boolean(threadId));
    assert.ok(betaProjectionThreads.length > 0);
    const deleted = await sessionService.deleteSteward(beta.id);
    assert.equal(deleted, true);
    assert.equal(store.getSteward(beta.id), null);
    assert.equal(channelStore.getChannelRun(delPost.run.id)?.status, "stopped");
    for (const threadId of betaProjectionThreads) {
      assert.ok(stopCalls.includes(threadId));
      assert.ok(archiveCalls.includes(threadId));
    }
    assert.equal(channelStore.listProjectionsForSteward(beta.id).length, 0);

    // --- deleteChannel stops run and archives projection threads ---
    const delChannelPost = await channelService.postChannelMessage({
      channelId: delChannel.id,
      text: "Alpha final turn before channel deletion",
    });
    assert.ok(delChannelPost.run);
    const alphaDelThread =
      channelStore.getChannelProjection(delChannel.id, alpha.id)?.threadId ?? null;
    assert.ok(alphaDelThread);
    const channelDeleted = await channelService.deleteChannel(delChannel.id);
    assert.equal(channelDeleted, true);
    assert.equal(channelStore.getChannel(delChannel.id), null);
    assert.equal(channelStore.listChannelMembers(delChannel.id).length, 0);
    assert.equal(channelStore.listChannelProjections(delChannel.id).length, 0);
    assert.equal(channelStore.listChannelMessages(delChannel.id).length, 0);
    assert.equal(channelStore.listChannelRuns(delChannel.id).length, 0);
    assert.ok(stopCalls.includes(alphaDelThread));
    assert.ok(archiveCalls.includes(alphaDelThread));

    // P3: output read failure fails the step/run instead of advancing with a placeholder.
    const failOutputChannel = channelService.createChannel({
      name: "Output Fail Desk",
      topology: "free",
      members: [{ stewardId: alpha.id, position: 0 }],
    });
    const failOutputPost = await channelService.postChannelMessage({
      channelId: failOutputChannel.id,
      text: "Trigger output read failure",
    });
    assert.ok(failOutputPost.run);
    const failOutputThread =
      channelStore.getChannelProjection(failOutputChannel.id, alpha.id)?.threadId ?? null;
    assert.ok(failOutputThread);
    outputFailThreads.add(failOutputThread);
    await sessionService.handleThreadIdle(failOutputThread);
    assert.equal(channelStore.getChannelRun(failOutputPost.run.id)?.status, "failed");
    outputFailThreads.delete(failOutputThread);

    // P2-8: dispose abort marks active runs stopped and stops projection threads.
    const disposeChannel = channelService.createChannel({
      name: "Dispose Desk",
      topology: "free",
      members: [{ stewardId: alpha.id, position: 0 }],
    });
    const disposePost = await channelService.postChannelMessage({
      channelId: disposeChannel.id,
      text: "Run before plugin dispose",
    });
    assert.ok(disposePost.run);
    const disposeThread =
      channelStore.getChannelProjection(disposeChannel.id, alpha.id)?.threadId ?? null;
    assert.ok(disposeThread);
    disposeController.abort(new Error("plugin disposed"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(channelStore.getChannelRun(disposePost.run.id)?.status, "stopped");
    assert.ok(stopCalls.includes(disposeThread));

    raw.close();
  });
});
