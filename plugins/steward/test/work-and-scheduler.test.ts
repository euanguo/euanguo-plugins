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
import { journalMonthPath } from "../lib/domain/memory.ts";
import { STEWARD_IDLE_REAP_MS } from "../lib/domain/types.ts";
import { describeScheduleTiming } from "../lib/ui/format.ts";
import {
  createStewardStore,
  type SqlDatabaseLike,
  STEWARD_MIGRATIONS,
  STEWARD_V1_MIGRATION_COUNT,
} from "../server/db.ts";
import { createStewardItemService } from "../server/items/item-service.ts";
import { computeNextCronRunAt } from "../server/schedules/cron.ts";
import {
  createStewardSchedulerService,
  MAX_PR_INSPECT_FAILURES,
  type PrInspectionSnapshot,
} from "../server/schedules/scheduler-service.ts";
import { createStewardSessionService } from "../server/sessions/session-service.ts";
import { createSpillStore } from "../server/spills.ts";
import { createInMemoryFilePort } from "../server/steward-home/file-port.ts";
import { MemoryReaddGuard } from "../server/steward-home/readd-guard.ts";
import { createStewardHomeService } from "../server/steward-home/steward-home.ts";
import { createStewardToolDefinitions } from "../server/tools.ts";
import { createStewardWorkPort } from "../server/work/work-port.ts";
import { createStewardWorkerRunner } from "../server/work/worker-runner.ts";

// Exact SHA-256 of JSON.stringify(STEWARD_MIGRATIONS.slice(0, 13)) from Wave 3 commit 6182f4e.
const V1_MIGRATIONS_SHA256 =
  "23579173aec183d5cf67394bb8989d5e2647379aee4c3bfcbb503974d5f0cca3";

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
  threadId: string;
  pluginMetadata: Record<string, unknown>;
  projectId?: string;
}): PluginAgentConfigurationContext {
  return {
    pluginMetadata: args.pluginMetadata as PluginAgentConfigurationContext["pluginMetadata"],
    origin: { kind: null, pluginId: "steward" },
    thread: {
      id: args.threadId,
      title: "Worker",
      parentThreadId: null,
      sourceThreadId: null,
    },
    project: {
      id: args.projectId ?? "proj_sample0001",
      kind: "standard",
      name: "acme-app",
      gitRemoteUrl: null,
    },
  } as PluginAgentConfigurationContext;
}

describe("Wave 4 schema v2, Git worktree workers, and scheduler", () => {
  it("preserves v1 migrations byte-for-byte and upgrades an existing v1 DB cleanly to v2", () => {
    const v1 = STEWARD_MIGRATIONS.slice(0, STEWARD_V1_MIGRATION_COUNT);
    assert.equal(v1.length, 13);
    assert.equal(v1.join("").length, 4249);
    assert.equal(
      createHash("sha256").update(JSON.stringify(v1)).digest("hex"),
      V1_MIGRATIONS_SHA256,
    );
    assert.ok(STEWARD_MIGRATIONS.length > 15);

    const { raw, db } = createMigratedDb(STEWARD_V1_MIGRATION_COUNT);
    raw
      .prepare(
        `INSERT INTO stewards (
          id, slug, name, provider_id, model, created_at, updated_at
        ) VALUES ('stw_v1', 'v1-steward', 'V1 Steward', 'pi', 'model-alpha', 1000, 1000)`,
      )
      .run();
    raw
      .prepare(
        `INSERT INTO steward_schedules (
          id, steward_id, kind, name, cron_expr, enabled, next_run_at, created_at, updated_at
        ) VALUES ('sch_v1', 'stw_v1', 'cron', 'Daily check', '0 9 * * *', 1, 2000, 1000, 1000)`,
      )
      .run();

    for (const sql of STEWARD_MIGRATIONS.slice(STEWARD_V1_MIGRATION_COUNT)) {
      raw.exec(sql);
    }

    const store = createStewardStore(db, () => 5000);
    const upgraded = store.getSteward("stw_v1");
    assert.ok(upgraded);
    assert.equal(upgraded.boundProjectId, null);

    const rebound = store.updateSteward("stw_v1", { boundProjectId: "proj_repo_01" });
    assert.equal(rebound?.boundProjectId, "proj_repo_01");

    assert.equal(store.acquireScheduleLease("sch_v1", 5000, 120_000), true);
    assert.equal(store.acquireScheduleLease("sch_v1", 6000, 120_000), false);
    assert.equal(store.listDueSchedules(6000).length, 0);
    store.releaseScheduleLease("sch_v1");
    assert.equal(store.acquireScheduleLease("sch_v1", 6000, 120_000), true);
  });

  it("validates standard repo binding, spawns visible managed-worktree workers with synchronous threadId binding, enforces 2-tool worker scoping, and disables watch_pr on close", async () => {
    let clock = 1_760_000_000_000;
    const { db } = createMigratedDb();
    const store = createStewardStore(db, () => clock);
    const filePort = createInMemoryFilePort();
    const readdGuard = new MemoryReaddGuard(() => clock);
    const homeService = createStewardHomeService({
      projects: {
        list: async () => [
          { id: "proj_personal_01", name: "Personal", kind: "personal" },
          { id: "proj_repo_01", name: "acme-app", kind: "standard" },
        ] as never,
      },
      environments: {
        experimental_create: async () => ({
          id: "env_primary",
          projectId: "proj_personal_01",
          hostId: "host_local",
          path: "/Users/example/stewards/dev",
          status: "ready",
        }) as never,
      },
      filePort,
      readdGuard,
    });

    const spawnCalls: Array<Record<string, unknown>> = [];
    const sendCalls: Array<Record<string, unknown>> = [];
    const stopCalls: string[] = [];
    const archiveCalls: string[] = [];
    const removedMeta: Array<{ threadId: string; remove: string[] }> = [];
    let observedBoundDuringMetaCleanup: string | null = null;
    let workerConfigDuringSpawn: PluginAgentConfiguration | null = null;

    const projectsApi = {
      get: async ({ projectId }: { projectId: string }) => {
        if (projectId === "proj_personal_01") {
          return { id: "proj_personal_01", name: "Personal", kind: "personal" } as never;
        }
        if (projectId === "proj_repo_01") {
          return { id: "proj_repo_01", name: "acme-app", kind: "standard" } as never;
        }
        throw new Error(`Project ${projectId} not found`);
      },
      list: async () => [
        { id: "proj_personal_01", name: "Personal", kind: "personal" },
        { id: "proj_repo_01", name: "acme-app", kind: "standard" },
      ] as never,
    };

    const sessionService = createStewardSessionService({
      store,
      homeService,
      readdGuard,
      threads: {
        spawn: async (args) => {
          spawnCalls.push(args as unknown as Record<string, unknown>);
          // Simulate BB invoking configureAgent during Turn-1 before spawn returns.
          workerConfigDuringSpawn = sessionService.configureAgent(
            makeAgentContext({
              threadId: "thr_worker_0001",
              pluginMetadata: (args.pluginMetadata ?? {}) as Record<string, unknown>,
            }),
          );
          return {
            id: "thr_worker_0001",
            environmentId: "env_checkout",
          } as never;
        },
        send: async (args) => {
          sendCalls.push(args as unknown as Record<string, unknown>);
          return { delivery: "sent" } as never;
        },
        update: async () => ({}) as never,
        stop: async ({ threadId }) => {
          stopCalls.push(threadId);
          return {} as never;
        },
        archive: async ({ threadId }) => {
          archiveCalls.push(threadId);
          return {} as never;
        },
        output: async () => ({ output: "" }) as never,
        updatePluginMetadata: async ({ threadId, remove }) => {
          // Verify threadId was already bound synchronously before this awaited cleanup!
          observedBoundDuringMetaCleanup = store.getChatByThreadId(threadId)?.id ?? null;
          removedMeta.push({ threadId, remove: [...(remove ?? [])] });
          return {} as never;
        },
      },
      now: () => clock,
    });

    const workerRunner = createStewardWorkerRunner({
      store,
      projects: projectsApi,
      environments: {
        get: async ({ environmentId }) => ({
          id: environmentId,
          branchName: "bb/fix-flaky-retry",
        }) as never,
      },
      threads: {
        spawn: async (args) => {
          spawnCalls.push(args as unknown as Record<string, unknown>);
          workerConfigDuringSpawn = sessionService.configureAgent(
            makeAgentContext({
              threadId: "thr_worker_0001",
              pluginMetadata: (args.pluginMetadata ?? {}) as Record<string, unknown>,
            }),
          );
          return {
            id: "thr_worker_0001",
            environmentId: "env_checkout",
          } as never;
        },
        send: async (args) => {
          sendCalls.push(args as unknown as Record<string, unknown>);
          return { delivery: "sent" } as never;
        },
        stop: async ({ threadId }) => {
          stopCalls.push(threadId);
          return {} as never;
        },
        archive: async ({ threadId }) => {
          archiveCalls.push(threadId);
          return {} as never;
        },
        updatePluginMetadata: async ({ threadId, remove }) => {
          observedBoundDuringMetaCleanup = store.getChatByThreadId(threadId)?.id ?? null;
          removedMeta.push({ threadId, remove: [...(remove ?? [])] });
          return {} as never;
        },
      },
      spawnGate: sessionService,
    });

    const workPort = createStewardWorkPort({
      store,
      runner: workerRunner,
      now: () => clock,
    });

    const stewardUnbound = store.insertSteward({
      slug: "unbound",
      name: "Unbound Steward",
      hostId: "host_local",
      homeEnvironmentId: "env_primary",
      homePath: "/Users/example/stewards/dev",
      projectId: "proj_personal_01",
      boundProjectId: null,
      providerId: "pi",
      model: "model-alpha",
    });
    const homeChat = sessionService.ensureHomeChat(stewardUnbound);
    store.updateChat(homeChat.id, { threadId: "thr_home_0001" });

    // Rejects unbound steward AND personal project without creating orphan error chats.
    await assert.rejects(
      () =>
        workPort.spawnWorker({
          steward: stewardUnbound,
          title: "Should fail",
          prompt: "Run test",
        }),
      (err: unknown) => err instanceof experimental_PluginRpcRefusal && err.code === "invalid",
    );
    await assert.rejects(
      () =>
        workPort.spawnWorker({
          steward: stewardUnbound,
          title: "Personal reject",
          prompt: "Run test",
          projectId: "proj_personal_01",
        }),
      (err: unknown) => err instanceof experimental_PluginRpcRefusal && err.code === "invalid",
    );
    assert.equal(workPort.listWorkers(stewardUnbound.id).length, 0);

    // Bind standard repo & create linked item.
    const steward = store.updateSteward(stewardUnbound.id, {
      boundProjectId: "proj_repo_01",
    });
    assert.ok(steward);
    const item = store.insertItem({
      stewardId: steward.id,
      title: "Fix retry loop",
      state: "working",
    });

    const worker = await workPort.spawnWorker({
      steward,
      title: "Patch retry",
      prompt: "Fix flaky retry loop",
      baseBranch: "main",
      itemUid: item.uid,
    });

    assert.equal(worker.threadId, "thr_worker_0001");
    assert.equal(worker.worktreeEnvId, "env_checkout");
    assert.equal(worker.branchName, "bb/fix-flaky-retry");
    assert.equal(observedBoundDuringMetaCleanup, worker.id);
    assert.deepEqual(removedMeta, [
      { threadId: "thr_worker_0001", remove: ["spawnNonce"] },
    ]);

    assert.equal(spawnCalls.length, 1);
    assert.equal(spawnCalls[0]?.visibility, "visible");
    assert.equal(spawnCalls[0]?.projectId, "proj_repo_01");
    assert.deepEqual(spawnCalls[0]?.environment, {
      type: "host",
      hostId: "host_local",
      workspace: {
        type: "managed-worktree",
        baseBranch: { kind: "named", name: "main" },
      },
    });

    // Turn-1 worker scoping grants ONLY 2 tools.
    const turn1Cfg = workerConfigDuringSpawn as PluginAgentConfiguration | null;
    assert.ok(turn1Cfg);
    assert.deepEqual(turn1Cfg.tools, [
      "steward_items",
      "steward_memory",
    ]);
    assert.deepEqual(turn1Cfg.skills, []);
    assert.match(turn1Cfg.instructions ?? "", new RegExp(item.uid));

    // Once bound, worker keeps 2-tool scoping while home chat gets all 4 tools.
    const postBindWorkerCfg = sessionService.configureAgent(
      makeAgentContext({
        threadId: "thr_worker_0001",
        pluginMetadata: { stewardId: steward.id, chatId: worker.id, chatKind: "worker" },
      }),
    );
    assert.deepEqual(postBindWorkerCfg.tools, ["steward_items", "steward_memory"]);

    const homeCfg = sessionService.configureAgent(
      makeAgentContext({
        threadId: "thr_home_0001",
        pluginMetadata: { stewardId: steward.id, chatId: homeChat.id, chatKind: "home" },
      }),
    );
    assert.deepEqual(homeCfg.tools, [
      "steward_items",
      "steward_memory",
      "steward_work",
      "steward_schedules",
    ]);

    // Attach watch_pr by workerChatId and another by prUrl; closeWorker disables both.
    const prUrl = "https://github.com/example-org/acme-app/pull/42";
    const watchByChat = workPort.watchPr({
      steward,
      prUrl,
      workerChatId: worker.id,
      itemUid: item.uid,
    });
    const watchByUrl = store.insertSchedule({
      stewardId: steward.id,
      kind: "watch_pr",
      name: "Duplicate PR watch",
      eventSpec: { prUrl },
      state: { prUrl },
      enabled: true,
    });

    clock += 1000;
    const closed = await workPort.closeWorker({
      stewardId: steward.id,
      workerChatId: worker.id,
    });
    assert.equal(closed.status, "archived");
    assert.deepEqual(stopCalls, ["thr_worker_0001"]);
    assert.deepEqual(archiveCalls, ["thr_worker_0001"]);
    assert.equal(store.getSchedule(watchByChat.id)?.enabled, false);
    assert.equal(store.getSchedule(watchByUrl.id)?.enabled, false);
    assert.equal(store.getSchedule(watchByChat.id)?.lastStatus, "worker_closed");
  });

  it("runs cron/once schedules with lease dedupe, respects paused stewards, and completes event_wait", async () => {
    let clock = Date.parse("2026-12-25T08:59:00Z");
    const { db } = createMigratedDb();
    const store = createStewardStore(db, () => clock);
    const filePort = createInMemoryFilePort();
    const readdGuard = new MemoryReaddGuard(() => clock);
    const homeService = createStewardHomeService({
      projects: { list: async () => [] as never },
      environments: { experimental_create: async () => ({}) as never },
      filePort,
      readdGuard,
    });
    const sentMessages: Array<{ chatId: string; text: string }> = [];
    const sessionService = {
      ensureHomeChat: (steward: { id: string; name: string; projectId: string | null }) =>
        store.getHomeChat(steward.id) ??
        store.insertChat({
          stewardId: steward.id,
          kind: "home",
          title: `${steward.name} Home`,
          projectId: steward.projectId,
        }),
      sendChatMessage: async (args: { stewardId: string; chatId: string; text: string }) => {
        sentMessages.push({ chatId: args.chatId, text: args.text });
        return { delivery: "sent" };
      },
    };
    const itemService = createStewardItemService({
      store,
      homeService,
      sessionService,
      now: () => clock,
    });
    const workPort = createStewardWorkPort({ store, now: () => clock });
    const scheduler = createStewardSchedulerService({
      store,
      itemService,
      homeService,
      sessionService,
      workPort,
      now: () => clock,
    });

    const steward = store.insertSteward({
      slug: "ops",
      name: "Ops Steward",
      hostId: "host_local",
      homeEnvironmentId: "env_primary",
      homePath: "/Users/example/stewards/ops",
      projectId: "proj_personal_01",
      providerId: "pi",
      model: "model-alpha",
    });

    assert.throws(
      () =>
        itemService.createSchedule({
          stewardId: steward.id,
          kind: "cron",
          name: "Bad cron",
          cronExpr: "not a cron",
        }),
      (err: unknown) => err instanceof experimental_PluginRpcRefusal && err.code === "invalid",
    );

    const expectedNext = computeNextCronRunAt("0 9 * * *", "UTC", clock);
    const cronSched = itemService.createSchedule({
      stewardId: steward.id,
      kind: "cron",
      name: "Morning digest",
      cronExpr: "0 9 * * *",
      timezone: "UTC",
      prompt: "Send digest",
    });
    assert.equal(cronSched.nextRunAt, expectedNext);

    const onceSched = itemService.createSchedule({
      stewardId: steward.id,
      kind: "once",
      name: "One-shot check",
      runAt: clock + 60_000,
      prompt: "Ping once",
    });

    // Advance past due time, pause steward -> skipped.
    clock += 90_000;
    store.updateSteward(steward.id, { paused: true });
    assert.equal(await scheduler.sweepOnce(), 0);
    assert.equal(sentMessages.length, 0);

    // Resume steward -> both fire; lease prevents double-fire on concurrent triggerScheduleNow.
    store.updateSteward(steward.id, { paused: false });
    assert.equal(store.acquireScheduleLease(cronSched.id, clock, 120_000), true);
    const leasedRes = await scheduler.triggerScheduleNow(cronSched.id);
    assert.equal(leasedRes.triggered, false);
    assert.equal(leasedRes.skippedReason, "already_running");
    store.releaseScheduleLease(cronSched.id);

    const ranCount = await scheduler.sweepOnce();
    assert.equal(ranCount, 2);
    assert.equal(sentMessages.length, 2);
    const afterCron = store.getSchedule(cronSched.id);
    assert.ok(afterCron);
    assert.equal(afterCron.lastStatus, "ok");
    assert.ok(afterCron.nextRunAt && afterCron.nextRunAt > clock);
    assert.ok(afterCron.runningChatId);
    assert.equal(store.getChat(afterCron.runningChatId)?.kind, "schedule");

    const afterOnce = store.getSchedule(onceSched.id);
    assert.ok(afterOnce);
    assert.equal(afterOnce.enabled, false);
    assert.equal(afterOnce.nextRunAt, null);
    assert.equal(afterOnce.lastStatus, "ok");

    // event_wait: item_done waits until item transitions to done.
    const watchedItem = await itemService.createItem({
      stewardId: steward.id,
      title: "Release cut",
      state: "working",
    });
    const waitSched = itemService.createSchedule({
      stewardId: steward.id,
      kind: "event_wait",
      name: "Announce release",
      prompt: "Post notes",
      eventSpec: { event: "item_done", itemUid: watchedItem.uid },
    });
    await scheduler.sweepOnce();
    assert.equal(store.getSchedule(waitSched.id)?.lastStatus, "waiting");
    assert.equal(store.getSchedule(waitSched.id)?.enabled, true);

    await itemService.updateItem({ uid: watchedItem.uid, state: "done" });
    clock += 65_000;
    await scheduler.sweepOnce();
    assert.equal(store.getSchedule(waitSched.id)?.lastStatus, "triggered");
    assert.equal(store.getSchedule(waitSched.id)?.enabled, false);
  });

  it("executes the watch_pr 2-round auto-fix loop, deduplicates unchanged failures, escalates after 2 rounds, and marks merged PRs done with journal append", async () => {
    let clock = Date.parse("2026-12-25T10:00:00Z");
    const { db } = createMigratedDb();
    const store = createStewardStore(db, () => clock);
    const filePort = createInMemoryFilePort();
    const readdGuard = new MemoryReaddGuard(() => clock);
    const homeService = createStewardHomeService({
      projects: { list: async () => [] as never },
      environments: { experimental_create: async () => ({}) as never },
      filePort,
      readdGuard,
    });
    const steeredPrompts: string[] = [];
    const sessionService = {
      ensureHomeChat: (steward: { id: string; name: string; projectId: string | null }) =>
        store.getHomeChat(steward.id) ??
        store.insertChat({
          stewardId: steward.id,
          kind: "home",
          title: `${steward.name} Home`,
          projectId: steward.projectId,
        }),
      sendChatMessage: async (args: { text: string }) => {
        steeredPrompts.push(args.text);
        return { delivery: "sent" };
      },
    };
    const itemService = createStewardItemService({
      store,
      homeService,
      sessionService,
      now: () => clock,
    });
    const workPort = createStewardWorkPort({
      store,
      runner: {
        steerWorker: async ({ prompt }) => {
          steeredPrompts.push(prompt);
        },
      },
      now: () => clock,
    });

    const prUrl = "https://github.com/example-org/acme-app/pull/88";
    let nextSnap: PrInspectionSnapshot = {
      ok: true,
      state: "OPEN",
      mergeStateStatus: "UNSTABLE",
      reviewDecision: null,
      failingChecks: ["ci-lint"],
      hasPendingChecks: false,
      url: prUrl,
      headRefName: "feat/watch-loop",
    };

    const scheduler = createStewardSchedulerService({
      store,
      itemService,
      homeService,
      sessionService,
      workPort,
      prInspector: {
        inspectPr: async () => nextSnap,
      },
      now: () => clock,
    });

    const steward = store.insertSteward({
      slug: "shepherd",
      name: "PR Shepherd",
      hostId: "host_local",
      homeEnvironmentId: "env_primary",
      homePath: "/Users/example/stewards/shepherd",
      projectId: "proj_personal_01",
      boundProjectId: "proj_repo_01",
      providerId: "pi",
      model: "model-alpha",
    });
    const worker = store.insertChat({
      stewardId: steward.id,
      kind: "worker",
      title: "Fix PR 88",
      threadId: "thr_sample0002",
      prUrl,
      status: "idle",
    });
    const item = await itemService.createItem({
      stewardId: steward.id,
      title: "Ship PR 88",
      state: "waiting",
    });
    const watch = workPort.watchPr({
      steward,
      prUrl,
      workerChatId: worker.id,
      itemUid: item.uid,
    });

    // Failure #1 -> auto-fix attempt 1/2
    await scheduler.sweepOnce();
    assert.equal(steeredPrompts.length, 1);
    assert.match(steeredPrompts[0] ?? "", /attempt 1\/2/);
    assert.equal(store.getSchedule(watch.id)?.lastStatus, "auto_fixing (1/2)");
    assert.equal(store.getItem(item.uid)?.state, "working");

    // Same failure signature while worker is idle -> must NOT spam
    clock += 65_000;
    store.updateChat(worker.id, { status: "idle" });
    await scheduler.sweepOnce();
    assert.equal(steeredPrompts.length, 1);

    // New Failure #2 while worker is active -> waits
    nextSnap = {
      ok: true,
      state: "OPEN",
      mergeStateStatus: "DIRTY",
      reviewDecision: "CHANGES_REQUESTED",
      failingChecks: ["unit-tests"],
      hasPendingChecks: false,
      url: prUrl,
      headRefName: "feat/watch-loop",
    };
    clock += 65_000;
    store.updateChat(worker.id, { status: "active" });
    await scheduler.sweepOnce();
    assert.equal(steeredPrompts.length, 1);
    assert.equal(store.getSchedule(watch.id)?.lastStatus, "waiting_worker");

    // Worker goes idle -> sends auto-fix attempt 2/2
    clock += 65_000;
    store.updateChat(worker.id, { status: "idle" });
    await scheduler.sweepOnce();
    assert.equal(steeredPrompts.length, 2);
    assert.match(steeredPrompts[1] ?? "", /attempt 2\/2/);
    assert.equal(store.getSchedule(watch.id)?.lastStatus, "auto_fixing (2/2)");

    // Failure #3 (fixAttempts >= 2) -> disables watch_pr and escalates item to needs_you
    nextSnap = {
      ok: true,
      state: "OPEN",
      mergeStateStatus: "UNSTABLE",
      reviewDecision: null,
      failingChecks: ["e2e-suite"],
      hasPendingChecks: false,
      url: prUrl,
      headRefName: "feat/watch-loop",
    };
    clock += 65_000;
    store.updateChat(worker.id, { status: "idle" });
    await scheduler.sweepOnce();
    assert.equal(steeredPrompts.length, 2);
    assert.equal(store.getSchedule(watch.id)?.enabled, false);
    assert.equal(store.getSchedule(watch.id)?.lastStatus, "escalated_needs_you");
    const escalated = store.getItem(item.uid);
    assert.ok(escalated);
    assert.equal(escalated.state, "needs_you");
    assert.equal(escalated.assigneeKind, "owner");
    assert.ok(escalated.links.some((link) => link.kind === "pr" && link.target === prUrl));

    // MERGED PR flow -> disables watch_pr, marks linked item done, appends deterministic journal entry.
    const mergedItem = await itemService.createItem({
      stewardId: steward.id,
      title: "Land PR 99",
      state: "working",
    });
    const mergedPrUrl = "https://github.com/example-org/acme-app/pull/99";
    const mergedWatch = workPort.watchPr({
      steward,
      prUrl: mergedPrUrl,
      itemUid: mergedItem.uid,
    });
    nextSnap = {
      ok: true,
      state: "MERGED",
      mergeStateStatus: "CLEAN",
      reviewDecision: "APPROVED",
      failingChecks: [],
      hasPendingChecks: false,
      url: mergedPrUrl,
      headRefName: "feat/done",
    };
    clock += 65_000;
    await scheduler.sweepOnce();
    assert.equal(store.getSchedule(mergedWatch.id)?.enabled, false);
    assert.equal(store.getSchedule(mergedWatch.id)?.lastStatus, "merged");
    assert.equal(store.getItem(mergedItem.uid)?.state, "done");
    const journalPath = journalMonthPath(clock);
    assert.ok(steward.homePath);
    const journal = await filePort.read({
      hostId: steward.hostId,
      rootPath: steward.homePath,
      relPath: journalPath,
    });
    assert.ok(journal?.content.includes("[done] Land PR 99"));

    // inspectPr failures tolerate transient blips and only escalate after MAX_PR_INSPECT_FAILURES consecutive failures.
    const errorWatch = workPort.watchPr({
      steward,
      prUrl: "https://github.com/example-org/acme-app/pull/101",
    });
    nextSnap = { ok: false, error: "502 Bad Gateway" };
    clock += 65_000;
    await scheduler.sweepOnce();
    let afterErrWatch = store.getSchedule(errorWatch.id);
    assert.ok(afterErrWatch);
    assert.equal(afterErrWatch.enabled, true);
    assert.equal(afterErrWatch.lastStatus, "inspect_error");
    assert.equal(afterErrWatch.state.inspectFailures, 1);

    // Recovery resets inspectFailures back to 0.
    nextSnap = {
      ok: true,
      state: "OPEN",
      mergeStateStatus: "CLEAN",
      reviewDecision: null,
      failingChecks: [],
      hasPendingChecks: true,
      url: "https://github.com/example-org/acme-app/pull/101",
      headRefName: "feat/flaky",
    };
    clock += 65_000;
    await scheduler.sweepOnce();
    afterErrWatch = store.getSchedule(errorWatch.id);
    assert.equal(afterErrWatch?.enabled, true);
    assert.equal(afterErrWatch?.state.inspectFailures, 0);

    // Consecutive failures reach threshold -> disables watch_pr and escalates to needs_you.
    nextSnap = { ok: false, error: "gh auth required" };
    for (let attempt = 1; attempt < MAX_PR_INSPECT_FAILURES; attempt += 1) {
      clock += 65_000;
      await scheduler.sweepOnce();
      afterErrWatch = store.getSchedule(errorWatch.id);
      assert.equal(afterErrWatch?.enabled, true);
      assert.equal(afterErrWatch?.lastStatus, "inspect_error");
      assert.equal(afterErrWatch?.state.inspectFailures, attempt);
    }
    clock += 65_000;
    await scheduler.sweepOnce();
    afterErrWatch = store.getSchedule(errorWatch.id);
    assert.ok(afterErrWatch);
    assert.equal(afterErrWatch.enabled, false);
    assert.equal(afterErrWatch.lastStatus, "escalated_needs_you");
    assert.equal(afterErrWatch.state.inspectFailures, MAX_PR_INSPECT_FAILURES);
    assert.ok(afterErrWatch.itemUid);
    assert.equal(store.getItem(afterErrWatch.itemUid)?.state, "needs_you");

    // Idle worker with unchanged failureSig escalates after MAX_AUTO_FIX_ATTEMPTS instead of polling auto_fix_pending forever.
    const staleWorker = store.insertChat({
      stewardId: steward.id,
      kind: "worker",
      title: "Stale PR worker",
      threadId: "thr_stale_01",
      prUrl: "https://github.com/example-org/acme-app/pull/102",
      status: "idle",
    });
    const staleItem = await itemService.createItem({
      stewardId: steward.id,
      title: "Unpushed PR 102",
      state: "waiting",
    });
    const staleWatch = workPort.watchPr({
      steward,
      prUrl: "https://github.com/example-org/acme-app/pull/102",
      workerChatId: staleWorker.id,
      itemUid: staleItem.uid,
    });
    nextSnap = {
      ok: true,
      state: "OPEN",
      mergeStateStatus: "UNSTABLE",
      reviewDecision: null,
      failingChecks: ["ci-build"],
      hasPendingChecks: false,
      url: "https://github.com/example-org/acme-app/pull/102",
      headRefName: "feat/stale",
      headRefOid: "oid_stale_1",
    };
    clock += 65_000;
    await scheduler.sweepOnce();
    assert.equal(store.getSchedule(staleWatch.id)?.lastStatus, "auto_fixing (1/2)");

    // First idle poll with same failureSig stays auto_fix_pending (grace poll).
    clock += 65_000;
    store.updateChat(staleWorker.id, { status: "idle" });
    await scheduler.sweepOnce();
    assert.equal(store.getSchedule(staleWatch.id)?.enabled, true);
    assert.equal(store.getSchedule(staleWatch.id)?.lastStatus, "auto_fix_pending");
    assert.equal(store.getSchedule(staleWatch.id)?.state.unchangedFailureCount, 1);

    // Second idle poll with same failureSig hits threshold and escalates to needs_you.
    clock += 65_000;
    store.updateChat(staleWorker.id, { status: "idle" });
    await scheduler.sweepOnce();
    assert.equal(store.getSchedule(staleWatch.id)?.enabled, false);
    assert.equal(store.getSchedule(staleWatch.id)?.lastStatus, "escalated_needs_you");
    assert.equal(store.getSchedule(staleWatch.id)?.state.unchangedFailureCount, 2);
    assert.equal(store.getItem(staleItem.uid)?.state, "needs_you");

    // home_file_exists swallows only explicit not_found; invalid path, network error, and AbortError propagate.
    const missingFileSched = itemService.createSchedule({
      stewardId: steward.id,
      kind: "event_wait",
      name: "Wait missing file",
      eventSpec: { event: "home_file_exists", path: "memory/ready.md" },
    });
    clock += 65_000;
    await scheduler.sweepOnce();
    assert.equal(store.getSchedule(missingFileSched.id)?.lastStatus, "waiting");
    assert.equal(store.getSchedule(missingFileSched.id)?.enabled, true);
    store.updateSchedule(missingFileSched.id, { enabled: false });

    const invalidSweepSched = itemService.createSchedule({
      stewardId: steward.id,
      kind: "event_wait",
      name: "Wait invalid path sweep",
      eventSpec: { event: "home_file_exists", path: "../escape.md" },
    });
    clock += 65_000;
    await scheduler.sweepOnce();
    assert.equal(store.getSchedule(invalidSweepSched.id)?.lastStatus, "error");
    assert.match(store.getSchedule(invalidSweepSched.id)?.lastError ?? "", /traversal|Invalid/i);
    store.updateSchedule(invalidSweepSched.id, { enabled: false });

    const netErrHome = {
      readHomeFile: async () => {
        throw new Error("ECONNRESET: host offline");
      },
    };
    const netErrScheduler = createStewardSchedulerService({
      store,
      itemService,
      homeService: netErrHome,
      sessionService,
      workPort,
      now: () => clock,
    });
    const netWaitSched = itemService.createSchedule({
      stewardId: steward.id,
      kind: "event_wait",
      name: "Wait network error",
      eventSpec: { event: "home_file_exists", path: "memory/net.md" },
    });
    clock += 65_000;
    await netErrScheduler.sweepOnce();
    assert.equal(store.getSchedule(netWaitSched.id)?.lastStatus, "error");
    assert.match(store.getSchedule(netWaitSched.id)?.lastError ?? "", /ECONNRESET/);
    store.updateSchedule(netWaitSched.id, { enabled: false });

    const abortWaitCtrl = new AbortController();
    const abortHome = {
      readHomeFile: async () => {
        const err = new Error("aborted");
        err.name = "AbortError";
        abortWaitCtrl.abort(err);
        throw err;
      },
    };
    const abortHomeScheduler = createStewardSchedulerService({
      store,
      itemService,
      homeService: abortHome,
      sessionService,
      workPort,
      now: () => clock,
    });
    const abortWaitSched = itemService.createSchedule({
      stewardId: steward.id,
      kind: "event_wait",
      name: "Wait abort",
      eventSpec: { event: "home_file_exists", path: "memory/abort.md" },
    });
    clock += 65_000;
    await assert.rejects(() => abortHomeScheduler.sweepOnce(abortWaitCtrl.signal), /aborted/);
    assert.notEqual(store.getSchedule(abortWaitSched.id)?.lastStatus, "error");
    store.updateSchedule(abortWaitSched.id, { enabled: false });
  });

  it("W4-R2 P1/P2: enforces WORKER_TOOL_FORBIDDEN defense-in-depth, watch_pr same-check escalation with headRefOid & reset, schedule idle reap/switch, worker deletion cascade, fenced lease release, strict URL & dispose safety", async () => {
    let clock = Date.parse("2026-12-25T12:00:00Z");
    const { db } = createMigratedDb();
    const store = createStewardStore(db, () => clock);
    const filePort = createInMemoryFilePort();
    const readdGuard = new MemoryReaddGuard(() => clock);
    const homeService = createStewardHomeService({
      projects: {
        list: async () => [
          { id: "proj_personal_01", name: "Personal", kind: "personal" },
          { id: "proj_repo_01", name: "acme-app", kind: "standard" },
        ] as never,
      },
      environments: {
        experimental_create: async () => ({
          id: "env_primary",
          projectId: "proj_personal_01",
          hostId: "host_local",
          path: "/Users/example/stewards/r2",
          status: "ready",
        }) as never,
      },
      filePort,
      readdGuard,
    });

    const stopCalls: string[] = [];
    const archiveCalls: string[] = [];
    const spawnCalls: Array<Record<string, unknown>> = [];
    const sendMessages: Array<{ threadId: string; text: string }> = [];
    let spawnCounter = 0;

    const sessionService = createStewardSessionService({
      store,
      homeService,
      readdGuard,
      threads: {
        spawn: async (args) => {
          spawnCalls.push(args as unknown as Record<string, unknown>);
          spawnCounter += 1;
          return { id: `thr_spawn_${spawnCounter}`, environmentId: "env_primary" } as never;
        },
        send: async (args) => {
          const text =
            args.input?.[0] && "text" in args.input[0] ? args.input[0].text : "";
          sendMessages.push({ threadId: args.threadId, text });
          return { delivery: "sent" } as never;
        },
        update: async () => ({}) as never,
        stop: async ({ threadId }) => {
          stopCalls.push(threadId);
          return {} as never;
        },
        archive: async ({ threadId }) => {
          archiveCalls.push(threadId);
          return {} as never;
        },
        output: async () => ({ output: "summary" }) as never,
      },
      now: () => clock,
    });

    const itemService = createStewardItemService({
      store,
      homeService,
      sessionService,
      now: () => clock,
    });
    sessionService.setAskGuard(itemService);

    const workPort = createStewardWorkPort({
      store,
      runner: {
        steerWorker: async ({ workerChat, prompt }) => {
          if (!workerChat.threadId) throw new Error("missing threadId");
          sendMessages.push({ threadId: workerChat.threadId, text: prompt });
        },
      },
      now: () => clock,
    });

    const spillStore = createSpillStore({ resolveDir: () => "/tmp/steward-r2-spills-unused" });
    const tools = createStewardToolDefinitions({
      store,
      homeService,
      readdGuard,
      itemService,
      workPort,
      spillStore,
      now: () => clock,
    });
    const workTool = tools[2];
    const schedulesTool = tools[3];

    const steward = store.insertSteward({
      slug: "r2",
      name: "R2 Steward",
      hostId: "host_local",
      homeEnvironmentId: "env_primary",
      homePath: "/Users/example/stewards/r2",
      projectId: "proj_personal_01",
      boundProjectId: "proj_repo_01",
      providerId: "pi",
      model: "model-alpha",
      firstRunState: "pending",
    });
    const homeChat = sessionService.ensureHomeChat(steward);
    store.updateChat(homeChat.id, { threadId: "thr_home_r2", status: "idle", lastActiveAt: clock });
    const workerChat = store.insertChat({
      stewardId: steward.id,
      kind: "worker",
      title: "Worker R2",
      threadId: "thr_worker_r2",
      prUrl: "https://github.com/example-org/acme-app/pull/200",
      status: "idle",
      lastActiveAt: clock,
    });
    const scheduleChat = store.insertChat({
      stewardId: steward.id,
      kind: "schedule",
      title: "Schedule R2",
      threadId: "thr_sched_r2",
      status: "idle",
      lastActiveAt: clock,
    });

    // P1 #1: Defense-in-depth WORKER_TOOL_FORBIDDEN in steward_work & steward_schedules.
    const workerToolCtx = {
      threadId: "thr_worker_r2",
      projectId: "proj_repo_01",
      callId: "call_w1",
      signal: new AbortController().signal,
    } as PluginAgentToolContext;
    const workDenied = await workTool.execute({ action: "list" }, workerToolCtx);
    assert.equal(typeof workDenied, "object");
    if (typeof workDenied === "object" && workDenied !== null) {
      assert.equal(workDenied.isError, true);
      const first = workDenied.content[0];
      assert.match(first && "text" in first ? first.text : "", /WORKER_TOOL_FORBIDDEN/);
    }
    const schedDenied = await schedulesTool.execute({ action: "list" }, workerToolCtx);
    assert.equal(typeof schedDenied, "object");
    if (typeof schedDenied === "object" && schedDenied !== null) {
      assert.equal(schedDenied.isError, true);
      const first = schedDenied.content[0];
      assert.match(first && "text" in first ? first.text : "", /WORKER_TOOL_FORBIDDEN/);
    }

    // P1 #3: <first-run> omitted on schedule chat, injected on home chat.
    const schedCfg = sessionService.configureAgent(
      makeAgentContext({
        threadId: "thr_sched_r2",
        pluginMetadata: { stewardId: steward.id, chatId: scheduleChat.id, chatKind: "schedule" },
      }),
    );
    assert.equal((schedCfg.instructions ?? "").includes("<first-run>"), false);
    const homeCfg = sessionService.configureAgent(
      makeAgentContext({
        threadId: "thr_home_r2",
        pluginMetadata: { stewardId: steward.id, chatId: homeChat.id, chatKind: "home" },
      }),
    );
    assert.equal((homeCfg.instructions ?? "").includes("<first-run>"), true);

    // P1 #3: idle reaper stops 30m-old idle 'schedule' chat but excludes 'worker' chat.
    const reaped = await sessionService.reapIdleHiddenThreads(clock + STEWARD_IDLE_REAP_MS + 5 * 60_000);
    assert.ok(reaped.includes("thr_sched_r2"));
    assert.equal(reaped.includes("thr_worker_r2"), false);
    assert.ok(stopCalls.includes("thr_sched_r2"));
    assert.equal(stopCalls.includes("thr_worker_r2"), false);

    // P1 #3: cross-provider switchStewardRuntime detaches 'schedule' chat threadId.
    const switched = await sessionService.switchStewardRuntime({
      stewardId: steward.id,
      providerId: "codex",
      model: "model-beta",
    });
    assert.equal(switched.handoffMode, "recreated");
    const afterSwitchSched = store.getChat(scheduleChat.id);
    assert.equal(afterSwitchSched?.threadId, null);
    assert.equal(afterSwitchSched?.status, "idle");
    assert.ok(archiveCalls.includes("thr_sched_r2"));

    // P1 #2: watch_pr same check name escalates after attempt 2, headRefOid forces fresh sig, clean pass resets sig.
    const prUrl = "https://github.com/example-org/acme-app/pull/200";
    let prSnap: PrInspectionSnapshot = {
      ok: true,
      state: "OPEN",
      mergeStateStatus: "UNSTABLE",
      reviewDecision: null,
      failingChecks: ["ci-test"],
      hasPendingChecks: false,
      url: prUrl,
      headRefName: "feat/r2",
      headRefOid: "oid_aaa",
    };
    const disposeCtrl = new AbortController();
    const scheduler = createStewardSchedulerService({
      store,
      itemService,
      homeService,
      sessionService,
      workPort,
      prInspector: { inspectPr: async () => prSnap },
      disposeSignal: disposeCtrl.signal,
      now: () => clock,
    });

    const watchedItem = await itemService.createItem({
      stewardId: steward.id,
      title: "Fix PR 200",
      state: "waiting",
    });
    const watch = workPort.watchPr({
      steward,
      prUrl,
      workerChatId: workerChat.id,
      itemUid: watchedItem.uid,
    });
    sendMessages.length = 0;

    // Attempt 1/2 on oid_aaa + ci-test.
    await scheduler.sweepOnce();
    assert.equal(sendMessages.length, 1);
    assert.match(sendMessages[0]?.text ?? "", /attempt 1\/2/);

    // Same un-pushed oid_aaa + ci-test poll (worker now idle) -> deduplicated (no spam before push).
    clock += 65_000;
    store.updateChat(workerChat.id, { status: "idle" });
    await scheduler.sweepOnce();
    assert.equal(sendMessages.length, 1);
    assert.equal(store.getSchedule(watch.id)?.lastStatus, "auto_fix_pending");

    // New commit oid_bbb failing the SAME ci-test -> attempt 2/2.
    prSnap = { ...prSnap, headRefOid: "oid_bbb" };
    clock += 65_000;
    await scheduler.sweepOnce();
    assert.equal(sendMessages.length, 2);
    assert.match(sendMessages[1]?.text ?? "", /attempt 2\/2/);

    // Attempt 2 finished (worker idle), SAME oid_bbb + ci-test still fails -> must escalate immediately!
    clock += 65_000;
    store.updateChat(workerChat.id, { status: "idle" });
    await scheduler.sweepOnce();
    assert.equal(sendMessages.length, 2);
    const escalatedSched = store.getSchedule(watch.id);
    assert.equal(escalatedSched?.enabled, false);
    assert.equal(escalatedSched?.lastStatus, "escalated_needs_you");
    const escalatedItem = store.getItem(watchedItem.uid);
    assert.equal(escalatedItem?.state, "needs_you");
    assert.equal(escalatedItem?.assigneeKind, "owner");

    // Clean pass resets lastHandledFailureSig to null.
    const cleanWatch = workPort.watchPr({
      steward,
      prUrl: "https://github.com/example-org/acme-app/pull/201",
    });
    store.updateSchedule(cleanWatch.id, {
      state: { prUrl: "https://github.com/example-org/acme-app/pull/201", lastHandledFailureSig: "stale-sig" },
    });
    prSnap = {
      ok: true,
      state: "OPEN",
      mergeStateStatus: "CLEAN",
      reviewDecision: null,
      failingChecks: [],
      hasPendingChecks: false,
      url: "https://github.com/example-org/acme-app/pull/201",
      headRefName: "feat/clean",
      headRefOid: "oid_ccc",
    };
    clock += 65_000;
    await scheduler.sweepOnce();
    assert.equal(store.getSchedule(cleanWatch.id)?.state.lastHandledFailureSig, null);

    // P1 #4: handleThreadDeleted archives worker, sendChatMessage refuses hidden spawn, watch_pr & answerItem fall back to Home Chat.
    const linkedWorkerItem = await itemService.createItem({
      stewardId: steward.id,
      title: "Worker origin item",
      state: "needs_you",
      originChatId: workerChat.id,
      decisions: [{ prompt: "Proceed?", options: [{ label: "Yes", value: "yes" }] }],
    });
    const fallbackWatch = workPort.watchPr({
      steward,
      prUrl: "https://github.com/example-org/acme-app/pull/202",
      workerChatId: workerChat.id,
      itemUid: linkedWorkerItem.uid,
    });
    sessionService.handleThreadDeleted("thr_worker_r2");
    const deletedWorker = store.getChat(workerChat.id);
    assert.equal(deletedWorker?.threadId, null);
    assert.equal(deletedWorker?.status, "archived");
    await assert.rejects(
      () =>
        sessionService.sendChatMessage({
          stewardId: steward.id,
          chatId: workerChat.id,
          text: "Should refuse",
        }),
      (err: unknown) => err instanceof experimental_PluginRpcRefusal && err.code === "invalid",
    );

    const homeThreadBefore = store.getChat(homeChat.id)?.threadId;
    assert.ok(homeThreadBefore);
    sendMessages.length = 0;
    prSnap = {
      ok: true,
      state: "OPEN",
      mergeStateStatus: "UNSTABLE",
      reviewDecision: null,
      failingChecks: ["build"],
      hasPendingChecks: false,
      url: "https://github.com/example-org/acme-app/pull/202",
      headRefName: "feat/fallback",
      headRefOid: "oid_ddd",
    };
    clock += 65_000;
    await scheduler.sweepOnce();
    assert.equal(store.getSchedule(fallbackWatch.id)?.lastStatus, "auto_fixing (1/2)");
    assert.equal(sendMessages[0]?.threadId, homeThreadBefore);

    sendMessages.length = 0;
    const answerRes = await itemService.answerItem({
      uid: linkedWorkerItem.uid,
      expectedVersion: linkedWorkerItem.version,
      answers: [{ decisionId: linkedWorkerItem.decisions[0]?.id ?? "", value: "yes" }],
    });
    assert.equal(answerRes.wokeSteward, true);
    assert.equal(sendMessages[0]?.threadId, homeThreadBefore);

    // P2: fenced releaseScheduleLease does not release a newer lease.
    const leaseSched = itemService.createSchedule({
      stewardId: steward.id,
      kind: "cron",
      name: "Fence test",
      cronExpr: "0 9 * * *",
    });
    assert.equal(store.acquireScheduleLease(leaseSched.id, 10_000, 5_000), true);
    assert.equal(store.releaseScheduleLease(leaseSched.id, 12_345), false);
    assert.equal(store.releaseScheduleLease(leaseSched.id, 15_000), true);

    // P2: strict prUrl rejects whitespace/non-http URLs and updateSchedule syncs state.prUrl.
    assert.throws(
      () =>
        itemService.createSchedule({
          stewardId: steward.id,
          kind: "watch_pr",
          name: "Bad PR",
          eventSpec: { prUrl: "https://example.com/pull/1 extra" },
        }),
      (err: unknown) => err instanceof experimental_PluginRpcRefusal && err.code === "invalid",
    );
    const updatedWatch = itemService.updateSchedule({
      scheduleId: cleanWatch.id,
      eventSpec: { prUrl: "https://github.com/example-org/acme-app/pull/299" },
    });
    assert.equal(updatedWatch.state.prUrl, "https://github.com/example-org/acme-app/pull/299");

    // P2: closeWorker does not disable watch_pr explicitly owned by another live worker on same PR URL.
    const sharedPrUrl = "https://github.com/example-org/acme-app/pull/300";
    const wA = store.insertChat({
      stewardId: steward.id,
      kind: "worker",
      title: "Worker A",
      threadId: "thr_wa",
      prUrl: sharedPrUrl,
      status: "idle",
    });
    const wB = store.insertChat({
      stewardId: steward.id,
      kind: "worker",
      title: "Worker B",
      threadId: "thr_wb",
      prUrl: sharedPrUrl,
      status: "idle",
    });
    const sharedWatch = workPort.watchPr({
      steward,
      prUrl: sharedPrUrl,
      workerChatId: wB.id,
    });
    await workPort.closeWorker({ stewardId: steward.id, workerChatId: wA.id });
    assert.equal(store.getSchedule(sharedWatch.id)?.enabled, true);

    // P2: disposeSignal abort during triggerScheduleNow releases lease and rethrows without writing error status.
    const abortCtrl = new AbortController();
    const abortScheduler = createStewardSchedulerService({
      store,
      itemService,
      homeService,
      sessionService,
      workPort,
      prInspector: {
        inspectPr: async (_url, opts) => {
          abortCtrl.abort(new Error("caller aborted"));
          throw opts?.signal?.reason ?? new Error("aborted");
        },
      },
      now: () => clock,
    });
    await assert.rejects(() => abortScheduler.triggerScheduleNow(sharedWatch.id, abortCtrl.signal));
    assert.notEqual(store.getSchedule(sharedWatch.id)?.lastStatus, "error");
    assert.equal(store.acquireScheduleLease(sharedWatch.id, clock, 5_000), true);
    store.releaseScheduleLease(sharedWatch.id, clock + 5_000);

    // P2: worker-runner stops & archives immediately if chat was deleted mid-spawn.
    const orphanStops: string[] = [];
    const orphanArchives: string[] = [];
    const ephemeralWorker = store.insertChat({
      stewardId: steward.id,
      kind: "worker",
      title: "Deleted mid-spawn",
      status: "idle",
    });
    const runner = createStewardWorkerRunner({
      store,
      projects: {
        get: async ({ projectId }) => ({ id: projectId, kind: "standard", name: "acme-app" }) as never,
      },
      threads: {
        spawn: async () => {
          store.deleteSteward(steward.id);
          return { id: "thr_orphan_mid_spawn", environmentId: "env_x" } as never;
        },
        send: async () => ({ delivery: "sent" }) as never,
        stop: async ({ threadId }) => {
          orphanStops.push(threadId);
          return {} as never;
        },
        archive: async ({ threadId }) => {
          orphanArchives.push(threadId);
          return {} as never;
        },
      },
      spawnGate: sessionService,
    });
    await assert.rejects(
      () =>
        runner.spawnWorker?.({
          steward,
          workerChat: ephemeralWorker,
          prompt: "Do work",
          projectId: "proj_repo_01",
        }) ?? Promise.resolve(),
      (err: unknown) => err instanceof experimental_PluginRpcRefusal && err.code === "not_found",
    );
    assert.deepEqual(orphanStops, ["thr_orphan_mid_spawn"]);
    assert.deepEqual(orphanArchives, ["thr_orphan_mid_spawn"]);

    // P2: describeScheduleTiming omits "· next ..." when disabled.
    const disabledLabel = describeScheduleTiming({
      kind: "cron",
      cronExpr: "0 9 * * *",
      runAt: null,
      nextRunAt: clock + 600_000,
      enabled: false,
      eventSpec: null,
    });
    assert.equal(disabledLabel, "0 9 * * *");
  });
});
