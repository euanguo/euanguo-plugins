import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { listTeamPacks, synthesizeAgentBlueprint } from "../lib/domain/quick-hire.ts";
import { expandRoutineOccurrencesInRange } from "../lib/domain/schedule-calendar.ts";
import { CONCIERGE_MIGRATIONS, type SqlDatabase } from "../server/db.ts";
import { createLessonService } from "../server/lessons.ts";
import { hireTeamPackInStore } from "../server/quick-hire.ts";
import type { ConciergeService } from "../server/service.ts";
import { ConciergeStoreError, createConciergeStore } from "../server/store.ts";
import { createUsageTracker } from "../server/usage.ts";

function setupStore() {
  const raw = new DatabaseSync(":memory:");
  raw.exec("PRAGMA foreign_keys = ON");
  for (const sql of CONCIERGE_MIGRATIONS) {
    raw.exec(sql);
  }
  const store = createConciergeStore(raw as unknown as SqlDatabase);
  store.ensureDefaultSeed();
  return { raw, store };
}

test("v3 migration cleanly upgrades existing v0..v3 database with PRAGMA foreign_keys = ON", () => {
  const raw = new DatabaseSync(":memory:");
  raw.exec("PRAGMA foreign_keys = ON");
  try {
    for (let i = 0; i < 4; i += 1) {
      const sql = CONCIERGE_MIGRATIONS[i];
      if (sql) raw.exec(sql);
    }
    const now = Date.now();
    raw
      .prepare(
        "INSERT INTO agents (id, slug, name, role_title, last_activity_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?)",
      )
      .run("a1", "a1", "Legacy Agent", "Helper", now, now, now);
    raw
      .prepare(
        "INSERT INTO agent_soul_revisions (id, agent_id, version, title, instructions, source_kind, is_active, created_at) VALUES (?,?,?,?,?,?,?,?)",
      )
      .run("s1", "a1", 1, "Init", "Legacy instructions", "template", 1, now);
    raw
      .prepare(
        "INSERT INTO agent_memory_blocks (id, agent_id, key, title, body, created_at, updated_at) VALUES (?,?,?,?,?,?,?)",
      )
      .run("m1", "a1", "k1", "Pref", "Short", now, now);

    const v4 = CONCIERGE_MIGRATIONS[4];
    assert.ok(v4);
    raw.exec(v4);

    const store = createConciergeStore(raw as unknown as SqlDatabase);
    const agent = store.getAgentSummary("a1");
    assert.ok(agent);
    assert.equal(agent.avatarConfig, null);

    const rev2 = store.saveSoulRevision({
      agentId: "a1",
      title: "Lesson",
      instructions: "Updated via lesson",
      sourceKind: "lesson",
    });
    assert.equal(rev2.sourceKind, "lesson");
  } finally {
    raw.close();
  }
});

test("synthesizeAgentBlueprint and hireTeamPackInStore create configured teams + #channel cleanly", () => {
  const { raw, store } = setupStore();
  try {
    const bp = synthesizeAgentBlueprint(
      "每天早上 8 点汇总 AI 新闻，输出三条核心结论",
      "zh",
    );
    assert.equal(bp.avatarConfig.kind, "bot");
    assert.ok(bp.suggestedRoutine);
    assert.equal(bp.suggestedRoutine?.cron, "0 8 * * *");

    const packs = listTeamPacks("zh");
    assert.equal(packs.length, 3);

    const hired = hireTeamPackInStore({
      store,
      packId: "research-writing-duo",
      createChannel: true,
    });
    assert.equal(hired.agents.length, 2);
    assert.ok(hired.channel);
    assert.equal(hired.channel?.memberCount, 2);
    assert.equal(hired.channel?.leadAgentId, hired.agents[0]?.id);
  } finally {
    raw.close();
  }
});

test("schedule calendar expands cron and once routines cleanly within range", () => {
  const { raw, store } = setupStore();
  try {
    const chief = store.listAgents()[0];
    assert.ok(chief);

    const start = new Date(2026, 11, 7, 0, 0, 0, 0).getTime();
    const end = new Date(2026, 11, 11, 23, 59, 59, 999).getTime();

    const cronRoutine = store.saveRoutine({
      agentId: chief.id,
      title: "Morning Brief",
      cron: "0 9 * * 1-5",
      timezone: "UTC",
      scheduleKind: "cron",
      prompt: "Check news",
      enabled: true,
      nextRunAt: start,
    });
    const onceTime = new Date(2026, 11, 9, 14, 30, 0, 0).getTime();
    const onceRoutine = store.saveRoutine({
      agentId: chief.id,
      title: "Tax Reminder",
      cron: "2026-12-09 14:30",
      timezone: "UTC",
      scheduleKind: "once",
      runOnceAt: onceTime,
      prompt: "Prepare report",
      enabled: true,
      nextRunAt: onceTime,
    });

    const occurrences = expandRoutineOccurrencesInRange(
      [cronRoutine, onceRoutine],
      start,
      end,
    );
    assert.equal(
      occurrences.filter((o) => o.routine.id === cronRoutine.id).length,
      5,
    );
    assert.equal(
      occurrences.filter((o) => o.routine.id === onceRoutine.id).length,
      1,
    );
  } finally {
    raw.close();
  }
});

test("usage watermark tracks incremental deltas and post-compaction resets without dropping usage", async () => {
  const { raw, store } = setupStore();
  try {
    const chief = store.listAgents()[0];
    assert.ok(chief);

    store.recordUsageDelta({
      agentId: chief.id,
      threadId: "thr_1",
      providerId: "claude-code",
      model: "auto/deepseek-v4.1-flash[1m]",
      sourceKind: "chat",
      currentTotalTokens: 1200,
    });
    store.recordUsageDelta({
      agentId: chief.id,
      threadId: "thr_1",
      providerId: "claude-code",
      model: "auto/deepseek-v4.1-flash[1m]",
      sourceKind: "chat",
      currentTotalTokens: 2000,
    });
    // Compaction resets thread token count downward -> treat new count cleanly as fresh delta
    store.recordUsageDelta({
      agentId: chief.id,
      threadId: "thr_1",
      providerId: "claude-code",
      model: "auto/deepseek-v4.1-flash[1m]",
      sourceKind: "chat",
      currentTotalTokens: 450,
    });

    const stats = store.queryUsageStats(7);
    assert.equal(stats.totals.tokens, 2450);
    assert.equal(stats.totals.turns, 3);
    assert.equal(stats.byProviderModel[0]?.providerId, "claude-code");

    const mockBb = {
      sdk: {
        system: {
          usageLimits: async () => ({
            "claude-code": {
              status: "ok",
              accountEmail: "private@example.com",
              planLabel: "Pro",
              windows: [{ label: "5h", usedPercent: 18, resetsAt: null }],
            },
          }),
        },
      },
    } as unknown as BbPluginApi;

    const tracker = createUsageTracker({ bb: mockBb, store });
    const overview = await tracker.getUsageOverview({ days: 7 });
    assert.equal(overview.providerLimits.length, 1);
    assert.equal(
      "accountEmail" in (overview.providerLimits[0] as Record<string, unknown>),
      false,
    );
  } finally {
    raw.close();
  }
});

test("channels maintain hidden projection isolation from agent DMs and update task inbox", () => {
  const { raw, store } = setupStore();
  try {
    const chief = store.listAgents()[0];
    assert.ok(chief);
    const second = store.createAgent({
      name: "Analyst",
      roleTitle: "Research",
      instructions: "Research concisely",
    });

    const beforeDmCount = store.listChatEntries(chief.id).length;
    const channel = store.createChannel({
      name: "strategy-room",
      topic: "Weekly review",
      leadAgentId: chief.id,
      memberAgentIds: [chief.id, second.id],
    });
    store.saveChannelProjection(channel.id, chief.id, "thr_proj_chief");
    assert.equal(store.isConciergeOwnedThread("thr_proj_chief"), true);

    store.appendChannelMessage({
      channelId: channel.id,
      senderKind: "agent",
      senderAgentId: chief.id,
      senderLabel: chief.name,
      body: "Summary posted in channel.",
    });

    const task = store.createChannelTask({
      channelId: channel.id,
      assigneeAgentId: second.id,
      title: "Verify citations",
      prompt: "Double check numbers",
      status: "needs_you",
      projectionThreadId: "thr_proj_second",
    });

    assert.equal(store.listChatEntries(chief.id).length, beforeDmCount);
    const inbox = store.getTasksInbox();
    assert.ok(inbox.channelTasks.some((t) => t.id === task.id));
    assert.ok(inbox.counts.needsYou >= 1);
  } finally {
    raw.close();
  }
});

test("lesson proposals draft from denied approvals, reject secrets, apply to Soul with version rollback", () => {
  const { raw, store } = setupStore();
  try {
    const chief = store.listAgents()[0];
    assert.ok(chief);
    const initialVersion = store.getAgentDetail(chief.id).activeSoul?.version ?? 1;

    const noopPublish = {
      publishAll: () => {},
    } as unknown as ConciergeService;
    const lessons = createLessonService({ store, service: noopPublish });

    const apr = store.createApprovalRequest({
      agentId: chief.id,
      autonomyLevel: "L2",
      title: "Send bulk email",
      actionSummary: "Send newsletter",
      riskSummary: "External broadcast",
    });
    const decided = store.decideApproval({
      approvalId: apr.id,
      expectedRevision: apr.revision,
      choice: "denied",
      note: "Never send external emails without previewing recipient list",
    });
    const drafted = lessons.draftLessonFromApproval({
      approval: decided,
      choice: "denied",
      note: decided.decisionNote,
    });
    assert.ok(drafted);
    assert.equal(drafted?.status, "pending");

    assert.throws(
      () =>
        lessons.createLessonProposal({
          agentId: chief.id,
          targetKind: "soul_append",
          title: "Secret rule",
          rationale: "test",
          proposedContent: "Use token sk-live-secret1234567890abcdef1234567890", // sanitization-ignore-line
        }),
      (err: unknown) =>
        err instanceof ConciergeStoreError && err.code === "SENSITIVE_REJECTED",
    );

    const accepted = lessons.acceptLessonProposal(drafted.id);
    assert.equal(accepted.status, "accepted");

    const updatedDetail = store.getAgentDetail(chief.id);
    assert.equal(updatedDetail.activeSoul?.version, initialVersion + 1);
    assert.equal(updatedDetail.activeSoul?.sourceKind, "lesson");
    assert.ok(
      updatedDetail.activeSoul?.instructions.includes(
        "Never send external emails",
      ),
    );

    const prevSoul = updatedDetail.soulRevisions.find(
      (s) => s.version === initialVersion,
    );
    assert.ok(prevSoul);
    const rolled = store.rollbackSoulRevision(chief.id, prevSoul.id);
    assert.equal(rolled.sourceKind, "rollback");
    assert.equal(rolled.instructions, prevSoul.instructions);
  } finally {
    raw.close();
  }
});
