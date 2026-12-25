import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type {
  PluginAgentConfigurationContext,
  PluginAgentToolContext,
} from "@get-bb/plugin-sdk";
import { createStewardCli } from "../server/cli.ts";
import {
  createStewardStore,
  type SqlDatabaseLike,
  STEWARD_MIGRATIONS,
} from "../server/db.ts";
import { createStewardItemService } from "../server/items/item-service.ts";
import { createStewardSessionService } from "../server/sessions/session-service.ts";
import { createSpillStore } from "../server/spills.ts";
import { createInMemoryFilePort } from "../server/steward-home/file-port.ts";
import { MemoryReaddGuard } from "../server/steward-home/readd-guard.ts";
import { createStewardHomeService } from "../server/steward-home/steward-home.ts";
import {
  createStewardToolDefinitions,
  STEWARD_AGENT_SKILL_NAMES,
  STEWARD_AGENT_TOOL_NAMES,
  stewardItemsToolSchema,
} from "../server/tools.ts";
import { TOON_CONCISE_BUDGET_BYTES, utf8Bytes } from "../server/toon.ts";
import { createStewardWorkPort } from "../server/work/work-port.ts";

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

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

function makeToolCtx(threadId: string, callId = "call_test"): PluginAgentToolContext {
  return {
    threadId,
    projectId: "proj_sample0001",
    callId,
    signal: new AbortController().signal,
  };
}

function getText(result: unknown): string {
  const obj = result as { content?: Array<{ type: string; text?: string }> };
  return obj.content?.[0]?.text ?? "";
}

function isErrorResult(result: unknown): boolean {
  return typeof result === "object" && result !== null && (result as { isError?: boolean }).isError === true;
}

function createHarness() {
  const spillsDir = mkdtempSync(path.join(os.tmpdir(), "steward-spills-test-"));
  const clock = Date.UTC(2026, 11, 25, 14, 0, 0);
  const { raw, db } = createTestDb();
  const store = createStewardStore(db, () => clock);
  const filePort = createInMemoryFilePort();
  const readdGuard = new MemoryReaddGuard(() => clock, {
    load: (id) => store.getForgottenMemories(id),
    save: (id, entries) => store.setForgottenMemories(id, entries),
  });
  const homeService = createStewardHomeService({
    projects: {
      list: async () => [{ id: "proj_sample0001", name: "Personal", kind: "personal" }] as never,
    },
    environments: {
      experimental_create: async () =>
        ({
          id: "env_primary",
          projectId: "proj_sample0001",
          hostId: "host_local",
          path: "/Users/example/stewards/cli-created",
          status: "ready",
        }) as never,
    },
    filePort,
    readdGuard,
  });

  const sessionService = createStewardSessionService({
    store,
    homeService,
    readdGuard,
    agentTools: STEWARD_AGENT_TOOL_NAMES,
    agentSkills: STEWARD_AGENT_SKILL_NAMES,
    threads: {
      spawn: async () => ({ id: "thr_sample9999" }) as never,
      send: async () => ({ ok: true, delivery: "sent", messageSequence: 1 }) as never,
      update: async ({ threadId }) => ({ id: threadId }) as never,
      stop: async () => ({ ok: true, status: "idle" }) as never,
      archive: async () => ({ ok: true }) as never,
      output: async () => ({ output: "ok" }),
    },
    now: () => clock,
  });

  const itemService = createStewardItemService({
    store,
    homeService,
    sessionService,
    now: () => clock,
  });

  const runnerEvents: string[] = [];
  const workPort = createStewardWorkPort({
    store,
    runner: {
      spawnWorker: async ({ workerChat }) => {
        runnerEvents.push(`spawn:${workerChat.title}`);
        return { branchName: "feat/sample", worktreeEnvId: "env_checkout" };
      },
      steerWorker: async ({ workerChat }) => {
        runnerEvents.push(`steer:${workerChat.id}`);
      },
      closeWorker: async ({ workerChat }) => {
        runnerEvents.push(`close:${workerChat.id}`);
      },
    },
    now: () => clock,
  });

  const spillStore = createSpillStore({
    resolveDir: () => spillsDir,
    thresholdBytes: 4_096,
    maxFiles: 40,
    now: () => clock,
  });

  const steward = store.insertSteward({
    slug: "chief",
    name: "Chief",
    homeEnvironmentId: "env_primary",
    homePath: "/Users/example/stewards/chief",
    projectId: "proj_sample0001",
    providerId: "pi",
    model: "model-alpha",
    firstRunState: "done",
  });
  const homeChat = store.insertChat({
    stewardId: steward.id,
    kind: "home",
    title: "Chief Home",
    threadId: "thr_sample0001",
    projectId: "proj_sample0001",
  });

  const invalidations: string[][] = [];
  const publishes: Array<{ channel: string; payload: unknown }> = [];
  const tools = createStewardToolDefinitions({
    store,
    homeService,
    readdGuard,
    itemService,
    workPort,
    spillStore,
    invalidate: (tags) => invalidations.push([...tags]),
    publish: (channel, payload) => publishes.push({ channel, payload }),
    now: () => clock,
  });
  const toolByName = {
    steward_items: tools[0],
    steward_memory: tools[1],
    steward_work: tools[2],
    steward_schedules: tools[3],
  };

  const cli = createStewardCli({
    store,
    itemService,
    homeService,
    ensureHomeChat: (s) => sessionService.ensureHomeChat(s),
    invalidate: (tags) => invalidations.push([...tags]),
    publish: (channel, payload) => publishes.push({ channel, payload }),
    now: () => clock,
  });

  return {
    spillsDir,
    raw,
    store,
    homeService,
    itemService,
    sessionService,
    workPort,
    spillStore,
    steward,
    homeChat,
    toolByName,
    cli,
    runnerEvents,
    invalidations,
    publishes,
    cleanup: () => {
      raw.close();
      rmSync(spillsDir, { recursive: true, force: true });
    },
  };
}

describe("Steward ACI tools, spill-to-file, Poka-Yoke, CLI & SKILL.md", () => {
  it("scopes 4 tools and steward skill exclusively to authenticated Steward threads", () => {
    const h = createHarness();
    try {
      const nonSteward = h.sessionService.configureAgent({
        origin: { kind: null, pluginId: "other-plugin" },
        pluginMetadata: { stewardId: h.steward.id },
        thread: { id: "thr_other0001", title: "Other", parentThreadId: null, sourceThreadId: null },
        project: { id: "proj_sample0001", kind: "personal", name: "Personal", gitRemoteUrl: null },
      } as unknown as PluginAgentConfigurationContext);
      assert.deepEqual(nonSteward, { tools: [], skills: [] });

      const authenticated = h.sessionService.configureAgent({
        origin: { kind: null, pluginId: "steward" },
        pluginMetadata: { stewardId: h.steward.id },
        thread: { id: "thr_sample0001", title: "Chief Home", parentThreadId: null, sourceThreadId: null },
        project: { id: "proj_sample0001", kind: "personal", name: "Personal", gitRemoteUrl: null },
      } as unknown as PluginAgentConfigurationContext);
      assert.deepEqual(authenticated.tools, [
        "steward_items",
        "steward_memory",
        "steward_work",
        "steward_schedules",
      ]);
      assert.deepEqual(authenticated.skills, ["steward"]);
    } finally {
      h.cleanup();
    }
  });

  it("keeps concise TOON outputs under 1.5 KB with zero JSON blobs and auto-binds thread context", async () => {
    const h = createHarness();
    try {
      for (let i = 0; i < 30; i += 1) {
        await h.itemService.createItem({
          stewardId: h.steward.id,
          title: `Work item ${i}: refactor notification dispatch pipeline for multi-region retries`,
          state: i % 2 === 0 ? "working" : "planned",
        });
      }
      await h.homeService.saveHomeFile({
        steward: h.steward,
        relPath: "MEMORY.md",
        content: "# MEMORY\n- Owner prefers compact bullet digests.\n",
        expectedSha256: null,
      });

      const ctx = makeToolCtx("thr_sample0001");
      const createdRes = await h.toolByName.steward_items.execute(
        { action: "create", title: "Track rollout" },
        ctx,
      );
      const listRes = await h.toolByName.steward_items.execute({ action: "list" }, ctx);
      const firstUid = h.itemService.listItems(h.steward.id)[0]?.uid as string;
      const getRes = await h.toolByName.steward_items.execute(
        { action: "get", itemUid: firstUid },
        ctx,
      );
      const memRes = await h.toolByName.steward_memory.execute({ action: "read" }, ctx);
      const workSpawn = await h.toolByName.steward_work.execute(
        { action: "spawn", title: "Fix flaky test", prompt: "Reproduce and patch retry loop" },
        ctx,
      );
      const workList = await h.toolByName.steward_work.execute({ action: "list" }, ctx);
      const schedCreate = await h.toolByName.steward_schedules.execute(
        { action: "create", kind: "cron", name: "Morning digest", cronExpr: "0 9 * * *" },
        ctx,
      );
      const schedList = await h.toolByName.steward_schedules.execute({ action: "list" }, ctx);

      for (const [label, res] of [
        ["items.create", createdRes],
        ["items.list", listRes],
        ["items.get", getRes],
        ["memory.read", memRes],
        ["work.spawn", workSpawn],
        ["work.list", workList],
        ["schedules.create", schedCreate],
        ["schedules.list", schedList],
      ] as const) {
        const text = getText(res);
        assert.equal(isErrorResult(res), false, `${label} should succeed`);
        assert.ok(
          utf8Bytes(text) <= TOON_CONCISE_BUDGET_BYTES,
          `${label} concise output exceeded 1.5 KB (${utf8Bytes(text)} B)`,
        );
        assert.equal(text.trimStart().startsWith("{"), false, `${label} must not emit raw JSON`);
      }

      assert.ok(getText(listRes).includes("items["));
      assert.ok(getText(memRes).includes('<steward-memory-data trust="reference-only">'));
      assert.ok(getText(workList).includes("workers["));
      assert.ok(getText(schedList).includes("schedules["));
      assert.ok(h.runnerEvents.includes("spawn:Fix flaky test"));
    } finally {
      h.cleanup();
    }
  });

  it("spills oversized detailed payloads (> 4 KB) to disk and prunes beyond 40 files", async () => {
    const h = createHarness();
    try {
      const longDesc = "Detailed log line explaining retry backoff behavior. ".repeat(140);
      const item = await h.itemService.createItem({
        stewardId: h.steward.id,
        title: "Investigate retry spike",
        description: longDesc,
        state: "working",
      });
      const res = await h.toolByName.steward_items.execute(
        { action: "get", itemUid: item.uid, format: "detailed" },
        makeToolCtx("thr_sample0001"),
      );
      const text = getText(res);
      assert.ok(text.includes("full_payload: "));
      const match = text.match(/full_payload:\s+(\S+\.txt)/);
      assert.ok(match?.[1], "spill handle path must be printed");
      const spilledContent = readFileSync(match[1], "utf8");
      assert.ok(spilledContent.includes(longDesc.trim()));

      for (let i = 0; i < 45; i += 1) {
        h.spillStore.writeSpill("test_prune", `payload-${i}-${"x".repeat(4_200)}`);
      }
      const files = readdirSync(h.spillsDir).filter((name) => name.endsWith(".txt"));
      assert.equal(files.length, 40, "spill store must prune oldest files beyond 40");
    } finally {
      h.cleanup();
    }
  });

  it("enforces Poka-Yoke safety and returns self-correcting plain-text hints on misuse", async () => {
    const h = createHarness();
    try {
      // Unbound thread error hint.
      const unbound = await h.toolByName.steward_items.execute(
        { action: "list" },
        makeToolCtx("thr_unbound0001"),
      );
      assert.equal(isErrorResult(unbound), true);
      assert.ok(getText(unbound).includes("NOT_STEWARD_THREAD"));
      assert.ok(getText(unbound).includes("Hint:"));

      // Schema structurally omits answer/snooze/answers.
      assert.equal(
        stewardItemsToolSchema.safeParse({ action: "answer", itemUid: "itm_1" }).success,
        false,
      );
      assert.equal(
        stewardItemsToolSchema.safeParse({ action: "snooze", itemUid: "itm_1" }).success,
        false,
      );
      assert.equal(
        stewardItemsToolSchema.safeParse({
          action: "update",
          itemUid: "itm_1",
          answers: [{ decisionId: "dec_1", value: "yes" }],
        }).success,
        false,
      );

      // Server-side guard refuses agent clearing an unresolved owner decision.
      const askItem = await h.itemService.createItem({
        stewardId: h.steward.id,
        title: "Need deploy sign-off",
        state: "needs_you",
        decisions: [
          {
            id: "dec_1",
            prompt: "Approve deploy?",
            options: [{ label: "Approve", value: "approve" }],
          },
        ],
      });
      const refused = await h.toolByName.steward_items.execute(
        { action: "update", itemUid: askItem.uid, state: "working" },
        makeToolCtx("thr_sample0001"),
      );
      assert.equal(isErrorResult(refused), true);
      assert.ok(getText(refused).includes("OWNER_DECISION_REQUIRED"));
      assert.ok(getText(refused).includes("Hint:"));

      // Invalid topic slug returns actionable hint.
      const badTopic = await h.toolByName.steward_memory.execute(
        { action: "read", topic: "../secret" },
        makeToolCtx("thr_sample0001"),
      );
      assert.equal(isErrorResult(badTopic), true);
      assert.ok(getText(badTopic).includes("INVALID_TOPIC"));
    } finally {
      h.cleanup();
    }
  });

  it("supports bb steward CLI workflows with --json and structured error hints", async () => {
    const h = createHarness();
    const ctx = {};
    try {
      const listRes = await h.cli.run(["list", "--json"], ctx);
      assert.equal(listRes.exitCode, 0);
      assert.equal(JSON.parse(listRes.stdout ?? "{}").stewards.length, 1);

      const aliasRes = await h.cli.run(["status"], ctx);
      assert.equal(aliasRes.exitCode, 0);
      assert.ok((aliasRes.stdout ?? "").includes("chief"));

      const createRes = await h.cli.run(
        [
          "item",
          "create",
          "--steward",
          "chief",
          "--title",
          "Approve staging deploy",
          "--state",
          "needs_you",
          "--decision",
          "Ship now?",
          "--json",
        ],
        ctx,
      );
      assert.equal(createRes.exitCode, 0);
      const createdItem = JSON.parse(createRes.stdout ?? "{}").item as {
        uid: string;
        version: number;
      };

      const itemListRes = await h.cli.run(["item", "list", "--steward", "chief", "--json"], ctx);
      assert.equal(itemListRes.exitCode, 0);
      assert.equal(JSON.parse(itemListRes.stdout ?? "{}").total, 1);

      const answerRes = await h.cli.run(
        [
          "item",
          "answer",
          "--uid",
          createdItem.uid,
          "--version",
          String(createdItem.version),
          "--answer",
          "dec_1=Ship it",
          "--json",
        ],
        ctx,
      );
      assert.equal(answerRes.exitCode, 0);
      assert.equal(JSON.parse(answerRes.stdout ?? "{}").item.state, "working");

      const memRemember = await h.cli.run(
        ["memory", "remember", "--steward", "chief", "--fact", "Use pnpm workspaces in sample-cli", "--json"],
        ctx,
      );
      assert.equal(memRemember.exitCode, 0);
      const memRead = await h.cli.run(["memory", "read", "--steward", "chief"], ctx);
      assert.equal(memRead.exitCode, 0);
      assert.ok((memRead.stdout ?? "").includes("Use pnpm workspaces in sample-cli"));

      const memForget = await h.cli.run(
        ["memory", "forget", "--steward", "chief", "--query", "pnpm workspaces", "--json"],
        ctx,
      );
      assert.equal(memForget.exitCode, 0);
      assert.equal(JSON.parse(memForget.stdout ?? "{}").removedCount, 1);

      const missingRes = await h.cli.run(["show", "does-not-exist", "--json"], ctx);
      assert.notEqual(missingRes.exitCode, 0);
      const errEnv = JSON.parse(missingRes.stdout ?? "{}");
      assert.equal(errEnv.ok, false);
      assert.equal(errEnv.error.code, "steward_not_found");
      assert.ok(String(errEnv.error.hint ?? "").includes("chief"));
    } finally {
      h.cleanup();
    }
  });

  it("keeps skills/steward/SKILL.md lean (<= 60 lines, <= 3,072 bytes) with valid frontmatter", () => {
    const skillPath = path.join(PLUGIN_ROOT, "skills", "steward", "SKILL.md");
    const content = readFileSync(skillPath, "utf8");
    const lineCount = content.replace(/\n$/, "").split("\n").length;
    const byteCount = utf8Bytes(content);
    assert.ok(lineCount <= 60, `SKILL.md has ${lineCount} lines (max 60)`);
    assert.ok(byteCount <= 3_072, `SKILL.md has ${byteCount} bytes (max 3072)`);
    assert.match(content, /^---\nname: steward\ndescription: .+\n---/);
    assert.equal(content.includes("bb-ui"), false);
    assert.equal(content.includes("STEWARD_MIGRATIONS"), false);
  });

  it("W2-R2: enforces strict needs_you Poka-Yoke, state+group TOON header, home invalidations, readHomeFile, rename/archive chat, and direct owner input tracking", async () => {
    const h = createHarness();
    try {
      const ctx = makeToolCtx("thr_sample0001");
      // Empty-decisions needs_you item cannot be moved to working OR canceled by agent.
      const emptyAsk = await h.itemService.createItem({
        stewardId: h.steward.id,
        title: "Empty decisions blocker",
        state: "needs_you",
      });
      for (const blockedState of ["working", "done", "canceled"] as const) {
        const res = await h.toolByName.steward_items.execute(
          { action: "update", itemUid: emptyAsk.uid, state: blockedState },
          ctx,
        );
        assert.equal(isErrorResult(res), true);
        assert.ok(getText(res).includes("OWNER_DECISION_REQUIRED"));
      }

      // Concise items table exposes both state and group columns.
      const listRes = await h.toolByName.steward_items.execute({ action: "list" }, ctx);
      assert.ok(getText(listRes).includes("items[1]{uid,state,group,ver,assignee,title}:"));

      // Memory remember/forget invalidate stewardHomeTag and publish home scope.
      h.invalidations.length = 0;
      h.publishes.length = 0;
      await h.toolByName.steward_memory.execute(
        { action: "remember", topic: "repos", fact: "Keep acme-app checks green" },
        ctx,
      );
      assert.ok(h.invalidations.flat().includes(`steward:${h.steward.id}:home`));
      assert.ok(
        h.publishes.some((p) =>
          (p.payload as { scopes?: string[] }).scopes?.includes("home"),
        ),
      );
      const readTopic = await h.homeService.readHomeFile({
        steward: h.steward,
        relativePath: "memory/repos.md",
      });
      assert.ok(readTopic.content.includes("Keep acme-app checks green"));

      h.invalidations.length = 0;
      await h.toolByName.steward_memory.execute(
        { action: "forget", query: "acme-app checks" },
        ctx,
      );
      assert.ok(h.invalidations.flat().includes(`steward:${h.steward.id}:home`));

      // Direct owner input tracking via recordOwnerInputText supports MemoryReaddGuard restatement.
      h.sessionService.recordOwnerInputText("thr_sample0001", "Please remember keep acme-app checks green");
      const guardResult = await h.homeService.saveHomeFile({
        steward: h.steward,
        relPath: "MEMORY.md",
        content: "# MEMORY\n- Keep acme-app checks green\n",
        expectedSha256: null,
      });
      assert.ok(guardResult.content.includes("acme-app checks green"));
      await h.sessionService.handleThreadIdle("thr_sample0001");
      const afterIdle = await h.homeService.readHomeFile({
        steward: h.steward,
        relativePath: "MEMORY.md",
      });
      assert.ok(afterIdle.content.includes("acme-app checks green"));

      // renameChat & archiveChat (home protected) & handleThreadArchived.
      const topic = await h.sessionService.createTopicChat({
        stewardId: h.steward.id,
        title: "Old title",
      });
      const renamed = await h.sessionService.renameChat({ chatId: topic.id, title: "New title" });
      assert.equal(renamed.title, "New title");
      await assert.rejects(
        () => h.sessionService.archiveChat({ chatId: h.homeChat.id }),
        /Cannot archive/,
      );
      const archived = await h.sessionService.archiveChat({ chatId: topic.id });
      assert.equal(archived.status, "archived");

      // thread.archived on home chat resets to idle + threadId=null (never archives canonical home).
      h.sessionService.handleThreadArchived("thr_sample0001");
      assert.equal(h.store.getChat(h.homeChat.id)?.status, "idle");
      assert.equal(h.store.getChat(h.homeChat.id)?.threadId, null);
    } finally {
      h.cleanup();
    }
  });
});
