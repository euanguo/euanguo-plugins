import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  computeLineDiff,
  synthesizeSoulFromInterview,
} from "../lib/domain/soul-interview.ts";
import register from "../server.ts";

function createGovHarness() {
  const db = new DatabaseSync(":memory:");
  let seq = 0;
  const spawned: Array<Record<string, unknown>> = [];
  const sent: Array<Record<string, unknown>> = [];
  const interactionResolutions: Array<{
    threadId: string;
    interactionId: string;
    resolution: unknown;
  }> = [];

  let dispatchHook: ((ctx: Record<string, unknown>) => unknown) | null = null;
  const eventHandlers = new Map<string, Array<(payload: unknown) => void>>();
  let rpcHandlers: Record<string, (...args: unknown[]) => unknown> = {};

  const bb = {
    pluginId: "concierge",
    log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
    storage: {
      database: () => db,
      migrate: (database: DatabaseSync, migrations: string[]) => {
        for (const sql of migrations) database.exec(sql);
      },
    },
    realtime: { publish: () => {} },
    agents: {
      configure: () => {},
      registerTool: () => {},
    },
    events: {
      on: (name: string, fn: (payload: unknown) => void) => {
        const list = eventHandlers.get(name) ?? [];
        list.push(fn);
        eventHandlers.set(name, list);
      },
    },
    experimental_hooks: {
      on: (_hook: string, fn: (ctx: Record<string, unknown>) => unknown) => {
        dispatchHook = fn;
      },
      recheck: async () => {},
    },
    background: { schedule: () => {} },
    rpc: {
      register: (
        _contract: unknown,
        handlers: Record<string, (...args: unknown[]) => unknown>,
      ) => {
        rpcHandlers = handlers;
      },
    },
    cli: { register: () => {} },
    sdk: {
      hosts: {
        list: async () => [{ id: "host_1", lifecycle: { phase: "active" } }],
      },
      projects: {
        list: async () => [{ id: "proj_1", kind: "personal" }],
      },
      providers: {
        list: async () => [
          {
            id: "codex",
            displayName: "Codex",
            available: true,
            capabilities: { permissionModes: ["auto", "accept-edits", "full"] },
            reasoningLevels: [{ id: "high", label: "High" }],
          },
        ],
        models: async () => ({
          models: [
            {
              id: "codex-1",
              model: "codex-default",
              displayName: "Codex Default",
              description: "",
              isDefault: true,
              defaultReasoningEffort: "high",
              sessionOptions: [],
            },
          ],
          modelLoadError: null,
        }),
      },
      threads: {
        spawn: async (args: Record<string, unknown>) => {
          seq += 1;
          const id = `thr_gov_${seq}`;
          spawned.push({ id, ...args });
          return { id, status: "active" };
        },
        send: async (args: Record<string, unknown>) => {
          sent.push(args);
          return { queued: false };
        },
        get: async ({ threadId }: { threadId: string }) => ({
          id: threadId,
          status: "idle",
        }),
        stop: async () => ({ ok: true }),
        archive: async () => ({}),
        output: async () => ({ output: "Done" }),
        interactions: {
          resolve: async (args: {
            threadId: string;
            interactionId: string;
            resolution: unknown;
          }) => {
            interactionResolutions.push(args);
            return {};
          },
        },
        experimental_headState: async () => ({ contextWindowUsage: null }),
      },
    },
  };

  register(bb as unknown as BbPluginApi);

  async function emitPendingInteraction(
    threadId: string,
    interaction: Record<string, unknown>,
  ) {
    for (const fn of eventHandlers.get("interaction.pending") ?? []) {
      fn({ thread: { id: threadId }, interaction });
    }
    await new Promise((r) => setTimeout(r, 25));
  }

  async function emitFailed(threadId: string, error: string) {
    for (const fn of eventHandlers.get("thread.failed") ?? []) {
      fn({ thread: { id: threadId }, error });
    }
    await new Promise((r) => setTimeout(r, 25));
  }

  return {
    db,
    spawned,
    sent,
    interactionResolutions,
    rpc: rpcHandlers,
    runDispatchHook: (ctx: Record<string, unknown>) =>
      dispatchHook?.(ctx) as { action: string; reason?: string },
    emitPendingInteraction,
    emitFailed,
  };
}

test("soul interview synthesizes bilingual instructions with secret redaction and clean diff", () => {
  const synth = synthesizeSoulFromInterview({
    agentName: "Steward",
    roleTitle: "Daily Chief of Staff",
    locale: "zh",
    answers: {
      roleFocus: "整理日程冲突与邮件草稿",
      communicationStyle: "concise",
      boundaries: `禁止泄露 ${["sk", "live", "abcdef1234567890abcdef"].join("-")}`,
      cadence: "工作日 09:00 晨报",
    },
  });
  assert.ok(synth.instructions.includes("Steward"));
  assert.equal(synth.instructions.includes("abcdef1234567890"), false);
  assert.ok(synth.suggestedMemories.length >= 2);

  const diff = computeLineDiff("Line 1\nOld rule", "Line 1\nNew rule");
  assert.ok(diff.some((d) => d.kind === "same" && d.line === "Line 1"));
  assert.ok(diff.some((d) => d.kind === "removed" && d.line === "Old rule"));
  assert.ok(diff.some((d) => d.kind === "added" && d.line === "New rule"));
});

test("governance isolates non-concierge threads, resolves L2 alwaysAllow & L1 manual approval, and enforces quiet/pause gates", async () => {
  const h = createGovHarness();
  try {
    const overview = h.rpc.getWorkspace({}) as { agents: Array<{ id: string }> };
    const chief = overview.agents[0];
    assert.ok(chief);

    await h.rpc.sendChatMessage({ agentId: chief.id, text: "Start session" });
    const rootTid = String(h.spawned[0]?.id);
    assert.ok(rootTid);

    // Pause globally -> ordinary developer thread MUST still proceed immediately
    h.rpc.setEmergencyPause({ paused: true });
    const devDecision = h.runDispatchHook({
      thread: { id: "thr_regular_dev" },
      originPluginId: null,
      attempt: "start-turn",
      initiator: "agent",
    });
    assert.equal(devDecision.action, "proceed");

    // Manual user turn on Concierge still proceeds; autonomous turn waits
    assert.equal(
      h.runDispatchHook({
        thread: { id: rootTid },
        originPluginId: "concierge",
        attempt: "start-turn",
        initiator: "user",
      }).action,
      "proceed",
    );
    const pausedAutonomous = h.runDispatchHook({
      thread: { id: rootTid },
      originPluginId: "concierge",
      attempt: "start-turn",
      initiator: "agent",
    });
    assert.equal(pausedAutonomous.action, "wait");

    h.rpc.setEmergencyPause({ paused: false });

    // Non-Concierge interaction.pending is ignored
    await h.emitPendingInteraction("thr_regular_dev", {
      id: "int_dev_1",
      payload: {
        kind: "approval",
        reason: null,
        subject: { kind: "command", command: "ls -la", cwd: null },
      },
    });
    assert.equal(h.interactionResolutions.length, 0);

    // L2 agent + alwaysAllow command -> auto-resolved allow_once
    h.rpc.updateAgent({ agentId: chief.id, autonomyLevel: "L2" });
    h.rpc.saveAutonomyPolicy({
      agentId: chief.id,
      alwaysAllow: ["git status"],
    });
    await h.emitPendingInteraction(rootTid, {
      id: "int_allow_1",
      payload: {
        kind: "approval",
        reason: null,
        subject: { kind: "command", command: "git status --short", cwd: "/tmp" },
      },
    });
    assert.equal(h.interactionResolutions.length, 1);
    assert.deepEqual(h.interactionResolutions[0]?.resolution, {
      decision: "allow_once",
      grantedPermissions: null,
    });

    // Built-in alwaysDeny command -> auto-resolved deny
    await h.emitPendingInteraction(rootTid, {
      id: "int_deny_1",
      payload: {
        kind: "approval",
        reason: null,
        subject: { kind: "command", command: "rm -rf /", cwd: null },
      },
    });
    assert.deepEqual(h.interactionResolutions[1]?.resolution, {
      decision: "deny",
    });

    // Unlisted command on L1 -> creates pending approval card, then user approval resolves interaction
    h.rpc.updateAgent({ agentId: chief.id, autonomyLevel: "L1" });
    await h.emitPendingInteraction(rootTid, {
      id: "int_ask_1",
      payload: {
        kind: "approval",
        reason: "Write outside cache",
        subject: { kind: "command", command: "mv a.txt b.txt", cwd: "/tmp" },
      },
    });
    const today = h.rpc.getToday({}) as {
      approvals: Array<{ id: string; revision: number; interactionId: string | null }>;
    };
    const pending = today.approvals.find((a) => a.interactionId === "int_ask_1");
    assert.ok(pending);

    await h.rpc.decideApproval({
      approvalId: pending.id,
      expectedRevision: pending.revision,
      choice: "approved",
      note: "Approved in test",
    });
    assert.equal(h.interactionResolutions.length, 3);
    assert.equal(h.interactionResolutions[2]?.interactionId, "int_ask_1");
  } finally {
    h.db.close();
  }
});

test("human tasks auto-wake thread on done, delegate Let Agent Try worker, and cron routines respect valid/quiet gates", async () => {
  const h = createGovHarness();
  try {
    const overview = h.rpc.getWorkspace({}) as { agents: Array<{ id: string }> };
    const chief = overview.agents[0];
    assert.ok(chief);
    h.rpc.updateAgent({ agentId: chief.id, autonomyLevel: "L2" });

    await h.rpc.sendChatMessage({ agentId: chief.id, text: "Open session" });
    const rootTid = String(h.spawned[0]?.id);

    process.env.CONCIERGE_TEST_ENV_READY = "present";
    const ht = h.rpc.createHumanTask({
      agentId: chief.id,
      kind: "setup",
      blocking: true,
      title: "Configure read token",
      expectedEnvVars: ["CONCIERGE_TEST_ENV_READY", "CONCIERGE_MISSING_ENV"],
    }) as { id: string; revision: number };

    // "Let Agent Try" spawns a hidden worker; when that worker fails, task returns cleanly
    const delegated = (await h.rpc.resolveHumanTask({
      taskId: ht.id,
      expectedRevision: ht.revision,
      status: "delegated_to_agent",
    })) as { id: string; revision: number; status: string; workerTaskId: string | null };
    assert.equal(delegated.status, "delegated_to_agent");
    assert.ok(delegated.workerTaskId);

    const detailWithWorker = h.rpc.getAgentDetail({ agentId: chief.id }) as {
      workerTasks: Array<{ id: string; threadId: string }>;
    };
    const htWorker = detailWithWorker.workerTasks.find(
      (w) => w.id === delegated.workerTaskId,
    );
    assert.ok(htWorker);
    await h.emitFailed(htWorker.threadId, "Login wall requires user");

    const returnedToday = h.rpc.getToday({}) as {
      humanTasks: Array<{ id: string; status: string; revision: number }>;
    };
    const returnedTask = returnedToday.humanTasks.find((t) => t.id === ht.id);
    assert.equal(returnedTask?.status, "returned");

    // Human completes task -> wakes root thread with env readiness (without secret value!)
    await h.rpc.resolveHumanTask({
      taskId: ht.id,
      expectedRevision: returnedTask?.revision ?? 0,
      status: "done",
      resolutionNote: "Set locally",
    });
    const wakeMsg = h.sent.find(
      (s) =>
        s.threadId === rootTid &&
        JSON.stringify(s.input).includes("Human Task resolved"),
    );
    assert.ok(wakeMsg);
    assert.equal(JSON.stringify(wakeMsg).includes("present"), true);
    delete process.env.CONCIERGE_TEST_ENV_READY;

    // Invalid cron throws cleanly
    assert.throws(() =>
      h.rpc.saveRoutine({
        agentId: chief.id,
        title: "Bad cron",
        cron: "not-a-cron",
        prompt: "Check feed",
      }),
    );

    const rtn = h.rpc.saveRoutine({
      agentId: chief.id,
      title: "Morning check",
      cron: "0 9 * * *",
      prompt: "Summarize now briefings",
    }) as { id: string; nextRunAt: number | null };
    assert.ok(rtn.nextRunAt && rtn.nextRunAt > Date.now());

    const manualRes = (await h.rpc.runRoutineNow({
      routineId: rtn.id,
    })) as { executed: boolean };
    assert.equal(manualRes.executed, true);
  } finally {
    h.db.close();
  }
});
