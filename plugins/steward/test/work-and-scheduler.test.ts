import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import {
  experimental_PluginRpcRefusal,
  type PluginAgentConfiguration,
  type PluginAgentConfigurationContext,
} from "@get-bb/plugin-sdk";
import { journalMonthPath } from "../lib/domain/memory.ts";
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
  type PrInspectionSnapshot,
} from "../server/schedules/scheduler-service.ts";
import { createStewardSessionService } from "../server/sessions/session-service.ts";
import { createInMemoryFilePort } from "../server/steward-home/file-port.ts";
import { MemoryReaddGuard } from "../server/steward-home/readd-guard.ts";
import { createStewardHomeService } from "../server/steward-home/steward-home.ts";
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
    assert.equal(STEWARD_MIGRATIONS.length, 15);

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

    // inspectPr CLI/auth failure escalates cleanly without crashing.
    const errorWatch = workPort.watchPr({
      steward,
      prUrl: "https://github.com/example-org/acme-app/pull/101",
    });
    nextSnap = { ok: false, error: "gh auth required" };
    clock += 65_000;
    await scheduler.sweepOnce();
    const afterErrWatch = store.getSchedule(errorWatch.id);
    assert.ok(afterErrWatch);
    assert.equal(afterErrWatch.enabled, false);
    assert.equal(afterErrWatch.lastStatus, "escalated_needs_you");
    assert.ok(afterErrWatch.itemUid);
    assert.equal(store.getItem(afterErrWatch.itemUid)?.state, "needs_you");
  });
});
