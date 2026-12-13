import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  MODEL_PRESET_SPECS,
  resolveModelPresetSelection,
  resolveTargetHost,
} from "../lib/domain/machines.ts";
import {
  extractCandidateLessonsFromTranscript,
  shouldTriggerMemoryReview,
} from "../lib/domain/memory-review.ts";
import type {
  HostSummaryDto,
  ProviderCatalogItemDto,
} from "../lib/schemas/concierge.ts";
import { CONCIERGE_MIGRATIONS, type SqlDatabase } from "../server/db.ts";
import { createConciergeStore } from "../server/store.ts";
import register from "../server.ts";

function createV4Harness() {
  const db = new DatabaseSync(":memory:");
  let seq = 0;
  let remoteOnline = true;
  const spawned: Array<Record<string, unknown>> = [];
  const sent: Array<Record<string, unknown>> = [];
  const archived: string[] = [];
  const threadOutputs = new Map<string, string>();
  const eventHandlers = new Map<string, Array<(payload: unknown) => void>>();
  let rpcHandlers: Record<string, (...args: unknown[]) => unknown> = {};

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
      on: () => {},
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
      register: () => {},
    },
    sdk: {
      hosts: {
        list: async () => [
          {
            id: "host_local",
            name: "dev-laptop",
            status: "connected",
            lifecycle: { phase: "active" },
            isLocal: true,
            route: { kind: "direct" },
          },
          {
            id: "host_remote",
            name: "home-mini",
            status: remoteOnline ? "connected" : "disconnected",
            lifecycle: { phase: remoteOnline ? "active" : "offline" },
            isLocal: false,
            route: { kind: "relay", displayName: "bb-connect" },
          },
        ],
      },
      projects: {
        list: async (opts?: { includePersonal?: boolean }) =>
          opts?.includePersonal
            ? [
                { id: "proj_std", kind: "standard" },
                { id: "proj_local", kind: "personal", hostId: "host_local" },
                { id: "proj_remote", kind: "personal", hostId: "host_remote" },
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
            reasoningLevels: [
              { id: "low", label: "Low" },
              { id: "high", label: "High" },
            ],
          },
          {
            id: "codex",
            displayName: "Codex",
            available: true,
            capabilities: { permissionModes: ["auto", "full"] },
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
          models:
            providerId === "pi"
              ? [
                  {
                    id: "deepseek-flash",
                    model: "magpie/auto/deepseek-v4.1-flash",
                    displayName: "DeepSeek v4.1 Flash",
                    description: "",
                    isDefault: true,
                    defaultReasoningEffort: "high",
                    sessionOptions: [],
                  },
                ]
              : [
                  {
                    id: `${providerId}-pro`,
                    model: `${providerId}-opus-reason`,
                    displayName: `${providerId} Pro`,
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
          const id = `thr_v4_${seq}`;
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
            usedTokens: 2_000,
            modelContextWindow: 200_000,
            estimated: false,
          },
        }),
      },
    },
  };

  register(bb as unknown as BbPluginApi);

  async function emitIdle(threadId: string, lastAssistantText: string | null) {
    if (lastAssistantText) threadOutputs.set(threadId, lastAssistantText);
    for (const fn of eventHandlers.get("thread.idle") ?? []) {
      fn({ thread: { id: threadId }, lastAssistantText });
    }
    await new Promise((r) => setTimeout(r, 25));
  }

  return {
    db,
    spawned,
    sent,
    archived,
    rpc: rpcHandlers,
    emitIdle,
    setRemoteOnline: (online: boolean) => {
      remoteOnline = online;
    },
  };
}

test("v4 migration cleanly upgrades existing v0..v4 database with PRAGMA foreign_keys = ON", () => {
  const raw = new DatabaseSync(":memory:");
  raw.exec("PRAGMA foreign_keys = ON");
  try {
    for (let i = 0; i < 5; i += 1) {
      const sql = CONCIERGE_MIGRATIONS[i];
      if (sql) raw.exec(sql);
    }
    const now = Date.now();
    raw
      .prepare(
        "INSERT INTO agents (id, slug, name, role_title, last_activity_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?)",
      )
      .run("a1", "a1", "Legacy Bot", "Researcher", now, now, now);
    raw
      .prepare(
        "INSERT INTO agent_soul_revisions (id, agent_id, version, title, instructions, source_kind, is_active, created_at) VALUES (?,?,?,?,?,?,?,?)",
      )
      .run("s1", "a1", 1, "Init", "Legacy instructions", "template", 1, now);

    const v5 = CONCIERGE_MIGRATIONS[5];
    assert.ok(v5);
    raw.exec(v5);

    const store = createConciergeStore(raw as unknown as SqlDatabase);
    const agent = store.getAgentSummary("a1");
    assert.ok(agent);
    assert.equal(agent.hostId, null);

    const settings = store.getGlobalSettings();
    assert.equal(settings.defaultHostId, null);

    const channel = store.createChannel({
      name: "ops-squad",
      topic: "Check topology migration",
      memberAgentIds: ["a1"],
      leadAgentId: "a1",
    });
    assert.equal(channel.defaultTopology, "free");

    const run = store.createChannelTopologyRun({
      channelId: channel.id,
      topology: "review",
      topic: "Inspect v5 upgrade",
      steps: [
        {
          agentId: "a1",
          agentName: "Legacy Bot",
          roleLabel: "Draft",
          status: "running",
          summary: null,
        },
      ],
    });
    assert.equal(run.topology, "review");
    assert.equal(store.getActiveChannelTopologyRun(channel.id)?.id, run.id);
  } finally {
    raw.close();
  }
});

test("resolveTargetHost and resolveModelPresetSelection honor pinning, offline guards, and cost guards", () => {
  const hosts: HostSummaryDto[] = [
    {
      id: "host_local",
      name: "dev-laptop",
      status: "connected",
      phase: "active",
      isLocal: true,
      routeLabel: "direct",
    },
    {
      id: "host_remote",
      name: "home-mini",
      status: "disconnected",
      phase: "offline",
      isLocal: false,
      routeLabel: "bb-connect",
    },
  ];

  // Offline pinned host must fail closed without explicit fallback
  const denied = resolveTargetHost({
    agentHostId: "host_remote",
    defaultHostId: "host_local",
    hosts,
    allowOfflineFallback: false,
  });
  assert.equal(denied.ok, false);
  if (!denied.ok) {
    assert.equal(denied.pinnedHostId, "host_remote");
  }

  // Explicit fallback picks online host cleanly
  const fallback = resolveTargetHost({
    agentHostId: "host_remote",
    hosts,
    allowOfflineFallback: true,
  });
  assert.equal(fallback.ok, true);
  if (fallback.ok) {
    assert.equal(fallback.hostId, "host_local");
    assert.equal(fallback.fallbackUsed, true);
  }

  // Auto selection picks online local host
  const autoPicked = resolveTargetHost({ hosts });
  assert.equal(autoPicked.ok, true);
  if (autoPicked.ok) {
    assert.equal(autoPicked.hostId, "host_local");
    assert.equal(autoPicked.pinned, false);
  }

  const providers: ProviderCatalogItemDto[] = [
    {
      id: "antigravity-cli",
      displayName: "Antigravity",
      available: true,
      permissionModes: ["auto"],
      reasoningLevels: [{ id: "high", label: "High" }],
      models: [
        {
          id: "gemini-4-neon",
          model: "gemini-4-neon",
          displayName: "Gemini 4 Neon",
          description: "",
          isDefault: true,
          defaultReasoningEffort: "high",
        },
      ],
      modelLoadError: null,
    },
    {
      id: "pi",
      displayName: "Pi",
      available: true,
      permissionModes: ["full"],
      reasoningLevels: [
        { id: "low", label: "Low" },
        { id: "high", label: "High" },
      ],
      models: [
        {
          id: "deepseek",
          model: "magpie/auto/deepseek-v4.1-flash",
          displayName: "DeepSeek v4.1 Flash",
          description: "",
          isDefault: true,
          defaultReasoningEffort: "high",
        },
      ],
      modelLoadError: null,
    },
  ];

  assert.equal(MODEL_PRESET_SPECS.length, 3);
  const fastPick = resolveModelPresetSelection({
    preset: "fast",
    providers,
    settings: {
      costGuardedProviders: ["antigravity-cli"],
      defaultFrontDeskProvider: null,
      defaultFrontDeskModel: null,
      defaultFrontDeskReasoning: null,
    },
  });
  assert.ok(fastPick);
  assert.notEqual(fastPick.providerId, "antigravity-cli");
  assert.equal(fastPick.providerId, "pi");
  assert.equal(fastPick.reasoning, "low");
});

test("switchAgentHost preserves Soul & memories, archives prior thread, and rolls to target host", async () => {
  const h = createV4Harness();
  try {
    const created = (await h.rpc.createAgent({
      name: "Ops Lead",
      roleTitle: "Infra Assistant",
      avatarEmoji: "🧭",
      avatarColor: "#2563eb",
      autonomyLevel: "L2",
      hostId: "host_local",
      instructions: "Always verify target machine before executing.",
    })) as { id: string };

    await h.rpc.saveMemoryBlock({
      agentId: created.id,
      title: "Preferred Style",
      body: "Reply with crisp bullet points.",
    });

    await h.rpc.sendChatMessage({
      agentId: created.id,
      text: "Check cluster health on dev-laptop first.",
    });
    const detailBefore = (await h.rpc.getAgentDetail({
      agentId: created.id,
    })) as {
      agent: { rootThreadId: string | null; hostId: string | null };
    };
    const oldRootThreadId = detailBefore.agent.rootThreadId;
    assert.ok(oldRootThreadId);
    assert.equal(detailBefore.agent.hostId, "host_local");

    const switched = (await h.rpc.switchAgentHost({
      agentId: created.id,
      hostId: "host_remote",
      carrySummary: true,
    })) as {
      agent: {
        hostId: string | null;
        rootThreadId: string | null;
      };
    };

    assert.equal(switched.agent.hostId, "host_remote");
    assert.ok(switched.agent.rootThreadId);
    assert.notEqual(switched.agent.rootThreadId, oldRootThreadId);
    assert.ok(h.archived.includes(oldRootThreadId));

    const newSpawn = h.spawned.find(
      (s) => s.id === switched.agent.rootThreadId,
    );
    assert.ok(newSpawn);
    assert.equal(newSpawn.visibility, "hidden");

    const detailAfter = (await h.rpc.getAgentDetail({
      agentId: created.id,
    })) as {
      activeSoul: { instructions: string } | null;
      memoryBlocks: Array<{ key: string; title: string; body: string }>;
    };
    assert.match(
      detailAfter.activeSoul?.instructions ?? "",
      /Always verify target machine/,
    );
    assert.ok(
      detailAfter.memoryBlocks.some((m) => m.title === "Preferred Style"),
    );
    assert.ok(
      detailAfter.memoryBlocks.some(
        (m) => m.key === "machine_handoff_context",
      ),
    );
  } finally {
    h.db.close();
  }
});

test("memory-review distills explicit user preferences cleanly and filters secrets", async () => {
  const now = Date.now();
  assert.equal(
    shouldTriggerMemoryReview({
      latestSeq: 20,
      lastReviewedSeq: 0,
      lastActivityAt: now,
      now,
    }),
    true,
  );
  assert.equal(
    shouldTriggerMemoryReview({
      latestSeq: 3,
      lastReviewedSeq: 0,
      lastActivityAt: now - 16 * 60_000,
      now,
    }),
    true,
  );
  assert.equal(
    shouldTriggerMemoryReview({
      latestSeq: 2,
      lastReviewedSeq: 0,
      lastActivityAt: now - 20 * 60_000,
      now,
    }),
    false,
  );

  const distilled = extractCandidateLessonsFromTranscript({
    entries: [
      {
        id: "e1",
        agentId: "a1",
        kind: "user",
        senderLabel: "Owner",
        body: "以后汇报巡检结果时，请控制在 3 条要点以内。",
        payloadJson: null,
        linkedThreadId: null,
        starred: false,
        seq: 1,
        createdAt: now - 2000,
      },
      {
        id: "e2",
        agentId: "a1",
        kind: "user",
        senderLabel: "Owner",
        body: "记住这个 token sk-1234567890abcdef1234567890abcdef 请每次带上", // sanitization-ignore-line
        payloadJson: null,
        linkedThreadId: null,
        starred: false,
        seq: 2,
        createdAt: now - 1000,
      },
    ],
    existingMemories: [],
    existingPendingTitles: [],
    locale: "zh",
    limit: 3,
  });
  assert.equal(distilled.length, 1);
  assert.match(distilled[0]?.proposedContent ?? "", /3 条要点/);

  const h = createV4Harness();
  try {
    const created = (await h.rpc.createAgent({
      name: "Reflect Bot",
      roleTitle: "Reviewer",
      avatarEmoji: "🧠",
      avatarColor: "#0f766e",
      autonomyLevel: "L1",
      instructions: "Original immutable soul",
    })) as { id: string };

    await h.rpc.sendChatMessage({
      agentId: created.id,
      text: "以后每次总结都把结论放在最前面。",
    });

    const review = (await h.rpc.triggerMemoryReview({
      agentId: created.id,
    })) as {
      createdCount: number;
      proposals: Array<{ sourceKind: string; status: string }>;
    };
    assert.equal(review.createdCount, 1);
    assert.equal(review.proposals[0]?.sourceKind, "memory_review");
    assert.equal(review.proposals[0]?.status, "pending");

    // Soul remains untouched until explicit human approval
    const detail = (await h.rpc.getAgentDetail({
      agentId: created.id,
    })) as { activeSoul: { instructions: string } | null };
    assert.equal(detail.activeSoul?.instructions, "Original immutable soul");
  } finally {
    h.db.close();
  }
});

test("routines with quietWhenOk record quiet status without interrupting unread count", async () => {
  const h = createV4Harness();
  try {
    const created = (await h.rpc.createAgent({
      name: "Watchdog",
      roleTitle: "Health Monitor",
      avatarEmoji: "🛰️",
      avatarColor: "#0284c7",
      autonomyLevel: "L2",
      instructions: "Monitor health quietly.",
    })) as { id: string };

    const routine = (await h.rpc.saveRoutine({
      agentId: created.id,
      title: "Disk Check",
      cron: "0 * * * *",
      prompt: "Check disk headroom",
      quietWhenOk: true,
      enabled: true,
    })) as { id: string; quietWhenOk: boolean };
    assert.equal(routine.quietWhenOk, true);

    const runRes = (await h.rpc.runRoutineNow({
      routineId: routine.id,
    })) as { executed: boolean; routine: { lastStatus: string } };
    assert.equal(runRes.executed, true);
    assert.equal(runRes.routine.lastStatus, "quiet");

    const workerSpawn = h.spawned.at(-1);
    assert.ok(workerSpawn);
    await h.emitIdle(String(workerSpawn.id), "Disk headroom 72% — OK.");

    const detail = (await h.rpc.getAgentDetail({
      agentId: created.id,
    })) as { agent: { unreadCount: number } };
    assert.equal(detail.agent.unreadCount, 0);
  } finally {
    h.db.close();
  }
});

test("channel topology runs orchestrate multi-step teamwork without leaking into 1v1 DMs", async () => {
  const h = createV4Harness();
  try {
    const a1 = (await h.rpc.createAgent({
      name: "Architect",
      roleTitle: "Planner",
      avatarEmoji: "📐",
      avatarColor: "#4f46e5",
      autonomyLevel: "L2",
      instructions: "Design systems cleanly.",
    })) as { id: string };
    const a2 = (await h.rpc.createAgent({
      name: "Auditor",
      roleTitle: "Critic",
      avatarEmoji: "🔍",
      avatarColor: "#dc2626",
      autonomyLevel: "L2",
      instructions: "Find gaps and risks.",
    })) as { id: string };

    const ch = (await h.rpc.createChannel({
      name: "arch-review",
      topic: "Design cache engine",
      memberAgentIds: [a1.id, a2.id],
      leadAgentId: a1.id,
    })) as { id: string };

    const run = (await h.rpc.startChannelTopologyRun({
      channelId: ch.id,
      topology: "review",
      prompt: "Review SWR offline caching trade-offs",
    })) as { id: string; status: string; steps: Array<{ status: string }> };
    assert.equal(run.status, "running");
    assert.equal(run.steps.length, 3);
    assert.equal(run.steps[0]?.status, "running");

    // Step 1 completes on hidden projection thread -> advances to Step 2
    const projThread1 = String(h.spawned.at(-1)?.id);
    assert.equal(h.spawned.at(-1)?.visibility, "hidden");
    await h.emitIdle(projThread1, "Step 1 initial SWR draft proposal.");

    const midDetail = (await h.rpc.getChannelDetail({
      channelId: ch.id,
    })) as {
      activeTopologyRun: {
        currentStepIndex: number;
        steps: Array<{ status: string }>;
      } | null;
    };
    assert.equal(midDetail.activeTopologyRun?.currentStepIndex, 1);
    assert.equal(midDetail.activeTopologyRun?.steps[0]?.status, "done");
    assert.equal(midDetail.activeTopologyRun?.steps[1]?.status, "running");

    // Step 2 completes -> advances to Step 3
    const projThread2 = String(h.spawned.at(-1)?.id);
    await h.emitIdle(projThread2, "Step 2 peer critique on stale eviction.");

    // Cancel active flow cleanly before step 3 completes
    const cancelled = (await h.rpc.cancelChannelTopologyRun({
      runId: run.id,
    })) as { status: string };
    assert.equal(cancelled.status, "cancelled");

    // Verify zero 1v1 DM leakage
    const a1Detail = (await h.rpc.getAgentDetail({ agentId: a1.id })) as {
      chatEntries: Array<{ body: string }>;
    };
    const a2Detail = (await h.rpc.getAgentDetail({ agentId: a2.id })) as {
      chatEntries: Array<{ body: string }>;
    };
    assert.equal(a1Detail.chatEntries.length, 0);
    assert.equal(a2Detail.chatEntries.length, 0);

    // Verify enrolled host summaries carry SDK-derived machine icon names
    const { hosts } = (await h.rpc.listHosts()) as {
      hosts: Array<{ id: string; icon?: string }>;
    };
    assert.ok(hosts.length > 0);
    assert.ok(hosts.every((host) => typeof host.icon === "string" && host.icon.length > 0));
  } finally {
    h.db.close();
  }
});
