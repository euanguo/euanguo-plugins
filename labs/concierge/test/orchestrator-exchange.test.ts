import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { BbPluginApi, PluginAgentConfiguration } from "@get-bb/plugin-sdk";
import { evaluateExchangeGuard } from "../lib/domain/exchange-guard.ts";
import {
  isRateLimitOrQuotaError,
  summarizeWorkerOutput,
} from "../lib/domain/rate-limit.ts";
import register from "../server.ts";

interface RegisteredToolRecord {
  name: string;
  experimental_alwaysListed?: boolean;
  parameters: { parse: (input: unknown) => unknown };
  execute: (
    params: unknown,
    ctx: { threadId: string; projectId: string; signal: AbortSignal },
  ) => unknown;
}

function createHarness() {
  const db = new DatabaseSync(":memory:");
  let seq = 0;
  let headTokens = 4_000;
  const spawned: Array<Record<string, unknown>> = [];
  const sent: Array<Record<string, unknown>> = [];
  const stopped: string[] = [];
  const archived: string[] = [];
  const threadOutputs = new Map<string, string>();
  const threadStatuses = new Map<string, "active" | "idle" | "error">();

  let configureFn: ((ctx: Record<string, unknown>) => unknown) | null = null;
  let dispatchHookFn: ((ctx: Record<string, unknown>) => unknown) | null = null;
  const tools = new Map<string, RegisteredToolRecord>();
  const eventHandlers = new Map<string, Array<(payload: unknown) => void>>();
  let rpcHandlers: Record<string, (...args: unknown[]) => unknown> = {};
  interface CliRegistrationMock {
    run: (argv: string[], ctx: Record<string, unknown>) => unknown;
  }
  let cliDef: CliRegistrationMock | null = null;

  const bb = {
    pluginId: "concierge",
    log: {
      debug: () => {},
      info: () => {},
      warn: () => {},
      error: () => {},
    },
    storage: {
      database: () => db,
      migrate: (database: DatabaseSync, migrations: string[]) => {
        for (const sql of migrations) {
          database.exec(sql);
        }
      },
    },
    realtime: {
      publish: () => {},
    },
    agents: {
      configure: (fn: (ctx: Record<string, unknown>) => unknown) => {
        configureFn = fn;
      },
      registerTool: (tool: RegisteredToolRecord) => {
        tools.set(tool.name, tool);
      },
    },
    events: {
      on: (name: string, fn: (payload: unknown) => void) => {
        const list = eventHandlers.get(name) ?? [];
        list.push(fn);
        eventHandlers.set(name, list);
      },
    },
    experimental_hooks: {
      on: (_name: string, fn: (ctx: Record<string, unknown>) => unknown) => {
        dispatchHookFn = fn;
      },
      recheck: async () => {},
    },
    background: {
      schedule: () => {},
    },
    rpc: {
      register: (
        _contract: unknown,
        handlers: Record<string, (...args: unknown[]) => unknown>,
      ) => {
        rpcHandlers = handlers;
      },
    },
    cli: {
      register: (def: typeof cliDef) => {
        cliDef = def;
      },
    },
    sdk: {
      hosts: {
        list: async () => [{ id: "host_1", lifecycle: { phase: "active" } }],
      },
      projects: {
        list: async (opts?: { includePersonal?: boolean }) =>
          opts?.includePersonal
            ? [
                { id: "proj_std", kind: "standard" },
                { id: "proj_1", kind: "personal" },
              ]
            : [{ id: "proj_std", kind: "standard" }],
      },
      providers: {
        list: async () => [
          {
            id: "pi",
            displayName: "Pi",
            available: true,
            capabilities: { permissionModes: ["full"] },
            reasoningLevels: [{ id: "high", label: "High" }],
          },
          {
            id: "codex",
            displayName: "Codex",
            available: true,
            capabilities: { permissionModes: ["accept-edits", "auto", "full"] },
            reasoningLevels: [{ id: "high", label: "High" }],
          },
          {
            id: "antigravity-cli",
            displayName: "Antigravity",
            available: true,
            capabilities: { permissionModes: ["auto"] },
            reasoningLevels: [{ id: "medium", label: "Medium" }],
          },
        ],
        models: async ({ providerId }: { providerId: string }) => ({
          models: [
            {
              id: `${providerId}-default`,
              model: `${providerId}-model-1`,
              displayName: `${providerId} Default`,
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
          const id = `thr_mock_${seq}`;
          spawned.push({ id, ...args });
          threadStatuses.set(id, "active");
          return { id, status: "active" };
        },
        send: async (args: Record<string, unknown>) => {
          sent.push(args);
          return { queued: false };
        },
        get: async ({ threadId }: { threadId: string }) => ({
          id: threadId,
          status: threadStatuses.get(threadId) ?? "idle",
        }),
        stop: async ({ threadId }: { threadId: string }) => {
          stopped.push(threadId);
          threadStatuses.set(threadId, "idle");
          return { ok: true };
        },
        archive: async ({ threadId }: { threadId: string }) => {
          archived.push(threadId);
          return { id: threadId };
        },
        output: async ({ threadId }: { threadId: string }) => ({
          output: threadOutputs.get(threadId) ?? "Mock output summary",
        }),
        interactions: {
          resolve: async () => ({}),
        },
        experimental_headState: async () => ({
          contextWindowUsage: {
            usedTokens: headTokens,
            modelContextWindow: 200_000,
            estimated: false,
          },
        }),
      },
    },
  };

  register(bb as unknown as BbPluginApi);

  async function emitIdle(threadId: string, lastAssistantText: string | null) {
    threadStatuses.set(threadId, "idle");
    if (lastAssistantText) threadOutputs.set(threadId, lastAssistantText);
    for (const fn of eventHandlers.get("thread.idle") ?? []) {
      fn({ thread: { id: threadId }, lastAssistantText });
    }
    await new Promise((r) => setTimeout(r, 25));
  }

  async function emitFailed(threadId: string, error: string | null) {
    threadStatuses.set(threadId, "error");
    for (const fn of eventHandlers.get("thread.failed") ?? []) {
      fn({ thread: { id: threadId }, error });
    }
    await new Promise((r) => setTimeout(r, 25));
  }

  return {
    db,
    tools,
    spawned,
    sent,
    stopped,
    archived,
    setHeadTokens: (n: number) => {
      headTokens = n;
    },
    configure: (ctx: Record<string, unknown>) =>
      configureFn?.(ctx) as PluginAgentConfiguration,
    runDispatchHook: (ctx: Record<string, unknown>) =>
      dispatchHookFn?.(ctx) as { action: string } | undefined,
    rpc: rpcHandlers,
    get cli() {
      return cliDef;
    },
    emitIdle,
    emitFailed,
  };
}

test("exchange guard enforces self-ask, depth <= 3, pair rate limits, and taint", () => {
  assert.deepEqual(
    evaluateExchangeGuard({
      fromAgentId: "a1",
      toAgentId: "a1",
      currentDepth: 0,
      parentTainted: false,
      recentPairCount: 0,
      targetPaused: false,
      globalPaused: false,
    }),
    { allowed: false, reason: "self_ask_forbidden", escalateToHuman: false },
  );

  const ok = evaluateExchangeGuard({
    fromAgentId: "a1",
    toAgentId: "a2",
    currentDepth: 2,
    parentTainted: false,
    callerTainted: true,
    recentPairCount: 1,
    targetPaused: false,
    globalPaused: false,
  });
  assert.deepEqual(ok, { allowed: true, nextDepth: 3, tainted: true });

  const deep = evaluateExchangeGuard({
    fromAgentId: "a1",
    toAgentId: "a2",
    currentDepth: 3,
    parentTainted: false,
    recentPairCount: 0,
    targetPaused: false,
    globalPaused: false,
  });
  assert.deepEqual(deep, {
    allowed: false,
    reason: "max_depth_exceeded",
    escalateToHuman: true,
  });

  const rate = evaluateExchangeGuard({
    fromAgentId: "a1",
    toAgentId: "a2",
    currentDepth: 0,
    parentTainted: false,
    recentPairCount: 6,
    targetPaused: false,
    globalPaused: false,
  });
  assert.deepEqual(rate, {
    allowed: false,
    reason: "pair_rate_limited",
    escalateToHuman: true,
  });

  assert.equal(isRateLimitOrQuotaError("HTTP 429: Rate limit exceeded"), true);
  assert.equal(isRateLimitOrQuotaError("Syntax error in script"), false);
  assert.equal(summarizeWorkerOutput("   "), "Completed without assistant text output.");
});

test("configure isolates dev threads, equips Concierge front-desk on first turn, and limits worker tools", () => {
  const h = createHarness();
  try {
    const overview = h.rpc.getWorkspace({}) as { agents: Array<{ id: string }> };
    const chief = overview.agents[0];
    assert.ok(chief);

    const devCfg = h.configure({
      pluginMetadata: {},
      thread: { id: "thr_dev_regular" },
    });
    assert.deepEqual(devCfg, { tools: [], skills: [] });

    const firstTurnCfg = h.configure({
      pluginMetadata: {
        conciergeAgentId: chief.id,
        conciergeRole: "front_desk",
      },
      thread: { id: "thr_brand_new_before_persist" },
    });
    const allowedCfgKeys = new Set(["tools", "skills", "instructions"]);
    for (const k of Object.keys(firstTurnCfg)) {
      assert.ok(allowedCfgKeys.has(k), `Unexpected configure key: ${k}`);
    }
    assert.equal(firstTurnCfg.tools.length, 10);
    assert.ok(firstTurnCfg.tools.includes("concierge_task_start"));
    assert.ok(firstTurnCfg.tools.includes("concierge_lesson_propose"));
    assert.ok(firstTurnCfg.tools.includes("concierge_create_agent"));
    assert.ok(firstTurnCfg.instructions?.includes("Concierge Front Desk"));

    const workerCfg = h.configure({
      pluginMetadata: {
        conciergeAgentId: chief.id,
        conciergeRole: "worker",
        conciergeTaskId: "wtk_test",
      },
      thread: { id: "thr_worker_1" },
    });
    assert.deepEqual(workerCfg.tools, [
      "concierge_human_task_create",
      "concierge_approval_request",
    ]);

    const exchangeCfg = h.configure({
      pluginMetadata: {
        conciergeAgentId: chief.id,
        conciergeRole: "exchange",
      },
      thread: { id: "thr_ex_1" },
    });
    assert.deepEqual(exchangeCfg.tools, []);
  } finally {
    h.db.close();
  }
});

test("orchestrator caps 3 concurrent workers, drains 4th from queue, supports pi full, and fails over past cost-guarded provider", async () => {
  const h = createHarness();
  try {
    h.db
      .prepare("UPDATE concierge_settings SET fallback_chain_json = ? WHERE id = 1")
      .run(
        JSON.stringify([
          { providerId: "antigravity-cli", model: "antigravity-cli-model-1", reasoning: null },
          { providerId: "codex", model: "codex-model-1", reasoning: "high" },
        ]),
      );

    const overview = h.rpc.getWorkspace({}) as { agents: Array<{ id: string }> };
    const chief = overview.agents[0];
    assert.ok(chief);

    await h.rpc.sendChatMessage({ agentId: chief.id, text: "Coordinate morning tasks" });
    const rootSpawn = h.spawned[0];
    assert.ok(rootSpawn);
    assert.equal(rootSpawn.visibility, "hidden");
    assert.equal(rootSpawn.projectId, "proj_1");
    assert.deepEqual(rootSpawn.environment, {
      type: "host",
      hostId: "host_1",
      workspace: { type: "personal" },
    });
    const rootTid = String(rootSpawn.id);

    const t1 = (await h.rpc.startWorkerTask({
      agentId: chief.id,
      title: "Repo check on pi",
      prompt: "Check repo with full permission",
      kind: "code",
      providerId: "pi",
    })) as { id: string; status: string; permissionMode: string; threadId: string };
    assert.equal(t1.status, "running");
    assert.equal(t1.permissionMode, "full");

    const t2 = (await h.rpc.startWorkerTask({
      agentId: chief.id,
      title: "Research A",
      prompt: "Do A",
      kind: "research",
      providerId: "pi",
    })) as { id: string; status: string; threadId: string };
    const t3 = (await h.rpc.startWorkerTask({
      agentId: chief.id,
      title: "Research B",
      prompt: "Do B",
      kind: "research",
      providerId: "pi",
    })) as { id: string; status: string; threadId: string };
    const t4 = (await h.rpc.startWorkerTask({
      agentId: chief.id,
      title: "Queued task 4",
      prompt: "Should queue behind 3 active workers",
      kind: "writing",
      providerId: "pi",
    })) as { id: string; status: string; threadId: string | null };

    assert.equal(t2.status, "running");
    assert.equal(t3.status, "running");
    assert.equal(t4.status, "queued");
    assert.equal(t4.threadId, null);

    // Rate-limit failure on t2 -> skips antigravity-cli (cost-guarded) and switches to codex
    await h.emitFailed(t2.threadId, "Error 429 quota exceeded");
    const detailAfterFailover = h.rpc.getAgentDetail({ agentId: chief.id }) as {
      workerTasks: Array<{ id: string; status: string; providerId: string; threadId: string }>;
    };
    const t2After = detailAfterFailover.workerTasks.find((w) => w.id === t2.id);
    assert.ok(t2After);
    assert.equal(t2After.status, "running");
    assert.equal(t2After.providerId, "codex");

    // Second rate-limit error on the same task does NOT failover again
    await h.emitFailed(t2After.threadId, "HTTP 429 rate limit exceeded again");
    const detailAfterSecond = h.rpc.getAgentDetail({ agentId: chief.id }) as {
      workerTasks: Array<{ id: string; status: string }>;
      chatEntries: Array<{ kind: string }>;
    };
    assert.equal(
      detailAfterSecond.workerTasks.find((w) => w.id === t2.id)?.status,
      "failed",
    );
    // Draining happened after t2 became terminal -> t4 must now be running!
    assert.equal(
      detailAfterSecond.workerTasks.find((w) => w.id === t4.id)?.status,
      "running",
    );

    // Complete t1 via idle -> creates worker_result card and pings root thread
    await h.emitIdle(t1.threadId, "Verified files and passed checks.");
    assert.ok(h.sent.some((s) => s.threadId === rootTid));

    // Native tools on front-desk thread
    const rememberTool = h.tools.get("concierge_remember");
    assert.ok(rememberTool);
    const badMem = rememberTool.execute(
      {
        title: "Forbidden secret",
        body: ["ghp", "1234567890abcdef1234567890abcdef1234"].join("_"),
      },
      { threadId: rootTid, projectId: "proj_1", signal: new AbortController().signal },
    ) as { isError?: boolean };
    assert.equal(badMem.isError, true);

    const htTool = h.tools.get("concierge_human_task_create");
    assert.ok(htTool);
    await htTool.execute(
      { kind: "setup", title: "Sign in to Notion", blocking: true },
      { threadId: rootTid, projectId: "proj_1", signal: new AbortController().signal },
    );

    const aprTool = h.tools.get("concierge_approval_request");
    assert.ok(aprTool);
    await aprTool.execute(
      {
        title: "Send email draft",
        actionSummary: "Send summary email",
        riskSummary: "External recipient",
      },
      { threadId: rootTid, projectId: "proj_1", signal: new AbortController().signal },
    );

    // Second agent + peer exchange + completion
    const specialist = (await h.rpc.createAgent({
      name: "Researcher",
      roleTitle: "Analyst",
      instructions: "Analyze deeply",
    })) as { id: string; name: string };
    const ex = (await h.rpc.askPeerAgent({
      fromAgentId: chief.id,
      toAgent: specialist.name,
      question: "What changed in release notes?",
    })) as { id: string; threadId: string; status: string };
    assert.equal(ex.status, "open");
    await h.emitIdle(ex.threadId, "Key highlights: zero-drift UI.");

    // 128K context rollover triggers on root thread when usedTokens >= resetAtTokens
    h.setHeadTokens(140_000);
    await h.emitIdle(rootTid, "All clear.");
    assert.ok(h.archived.includes(rootTid));
    const rolledAgent = h.rpc.getAgentDetail({ agentId: chief.id }) as {
      agent: { rootThreadId: string | null };
    };
    assert.equal(rolledAgent.agent.rootThreadId, null);

    // CLI workers subcommand via real defineCli router
    const cliOut = (await h.cli?.run(["workers"], {})) as {
      exitCode: number;
      stdout: string;
    };
    assert.equal(cliOut.exitCode, 0);
    const parsedWorkers = JSON.parse(cliOut.stdout) as unknown[];
    assert.ok(parsedWorkers.length >= 4);
  } finally {
    h.db.close();
  }
});

test("native ThreadChat user dispatch syncs sidebar activity/history and deduplicates sendChatMessage", async () => {
  const h = createHarness();
  try {
    const overview = h.rpc.getWorkspace({}) as { agents: Array<{ id: string }> };
    const chief = overview.agents[0];
    assert.ok(chief);

    // 1. Initial sendChatMessage appends user entry + spawns root thread
    const first = (await h.rpc.sendChatMessage({
      agentId: chief.id,
      text: "Hello from cold start",
    })) as { rootThreadId: string | null };
    assert.ok(first.rootThreadId);

    // Simulated matching message.dispatch from spawn must deduplicate
    const dupDecision = h.runDispatchHook({
      thread: { id: first.rootThreadId },
      originPluginId: "concierge",
      attempt: "start-turn",
      initiator: "user",
      queuedMessages: [],
      input: { blocks: [{ type: "text", text: "Hello from cold start" }], text: "Hello from cold start" },
    });
    assert.equal(dupDecision?.action, "proceed");

    await h.emitIdle(first.rootThreadId, "Ready to help.");
    const beforeCount = (
      h.rpc.getAgentDetail({ agentId: chief.id }) as {
        chatEntries: Array<{ kind: string; body: string }>;
      }
    ).chatEntries.filter((e) => e.kind === "user").length;
    assert.equal(beforeCount, 1);

    // 2. Direct prompt sent via Native ThreadChat composer appends synced user entry + marks working
    const nativeDecision = h.runDispatchHook({
      thread: { id: first.rootThreadId },
      originPluginId: "concierge",
      attempt: "start-turn",
      initiator: "user",
      queuedMessages: [],
      input: {
        blocks: [{ type: "text", text: "Follow-up directly in ThreadChat" }],
        text: "Follow-up directly in ThreadChat",
      },
    });
    assert.equal(nativeDecision?.action, "proceed");

    const afterNative = h.rpc.getAgentDetail({ agentId: chief.id }) as {
      agent: { activity: string; lastMessagePreview: string | null };
      chatEntries: Array<{ kind: string; body: string }>;
    };
    assert.equal(afterNative.agent.activity, "working");
    assert.equal(
      afterNative.chatEntries.filter((e) => e.kind === "user").length,
      2,
    );
    assert.ok(
      afterNative.agent.lastMessagePreview?.includes(
        "Follow-up directly in ThreadChat",
      ),
    );

    // 3. Core delegation and human-escalation tools stay alwaysListed under deferBridgeTools
    for (const toolName of [
      "concierge_task_start",
      "concierge_task_read",
      "concierge_human_task_create",
      "concierge_approval_request",
    ]) {
      assert.equal(h.tools.get(toolName)?.experimental_alwaysListed, true);
    }
  } finally {
    h.db.close();
  }
});
