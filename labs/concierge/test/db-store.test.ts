import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { CONCIERGE_MIGRATIONS, type SqlDatabase } from "../server/db.ts";
import { ConciergeStoreError, createConciergeStore } from "../server/store.ts";

function setupTestStore() {
  const raw = new DatabaseSync(":memory:");
  raw.exec("PRAGMA foreign_keys = ON");
  for (const sql of CONCIERGE_MIGRATIONS) {
    raw.exec(sql);
  }
  const store = createConciergeStore(raw as unknown as SqlDatabase);
  store.ensureDefaultSeed();
  return { raw, store };
}

test("seed creates default sections and Concierge agent with v1 soul", () => {
  const { raw, store } = setupTestStore();
  try {
    const overview = store.getWorkspaceOverview();
    assert.equal(overview.sections.length, 2);
    assert.equal(overview.agents.length, 1);
    const chief = overview.agents[0];
    assert.ok(chief);
    assert.equal(chief.preferredChatMode, "native");
    const custom = store.createAgent({
      name: "Second Assistant",
      roleTitle: "Researcher",
      instructions: "Help with research",
    });
    assert.equal(custom.preferredChatMode, "native");
    const detail = store.getAgentDetail(chief.id);
    assert.equal(detail.activeSoul?.version, 1);
    assert.equal(detail.memoryBlocks.length, 1);
  } finally {
    raw.close();
  }
});

test("soul revisions rollback cleanly and memory blocks reject secrets + cap at 32", () => {
  const { raw, store } = setupTestStore();
  try {
    const chief = store.listAgents()[0];
    assert.ok(chief);

    const v2 = store.saveSoulRevision({
      agentId: chief.id,
      title: "v2",
      instructions: "Updated v2 instructions",
      sourceKind: "manual",
    });
    assert.equal(v2.version, 2);

    const v1 = store.listSoulRevisions(chief.id).find((s) => s.version === 1);
    assert.ok(v1);
    const restored = store.rollbackSoulRevision(chief.id, v1.id);
    assert.equal(restored.version, 3);
    assert.equal(restored.sourceKind, "rollback");

    assert.throws(
      () =>
        store.upsertMemoryBlock({
          agentId: chief.id,
          title: "Bad Secret",
          body: "sk-live-secret1234567890abcdef1234567890", // sanitization-ignore-line
        }),
      (err: unknown) =>
        err instanceof ConciergeStoreError && err.code === "SENSITIVE_REJECTED",
    );

    // 1 seeded + 31 added = 32 max
    for (let i = 0; i < 31; i += 1) {
      store.upsertMemoryBlock({
        agentId: chief.id,
        key: `k_${i}`,
        title: `Rule ${i}`,
        body: `Body ${i}`,
      });
    }
    assert.throws(
      () =>
        store.upsertMemoryBlock({
          agentId: chief.id,
          key: "k_overflow",
          title: "Overflow",
          body: "Exceeds 32",
        }),
      (err: unknown) =>
        err instanceof ConciergeStoreError && err.code === "LIMIT_EXCEEDED",
    );
  } finally {
    raw.close();
  }
});

test("approvals enforce optimistic revision and log decisions; briefings deduplicate", () => {
  const { raw, store } = setupTestStore();
  try {
    const chief = store.listAgents()[0];
    assert.ok(chief);

    const apr = store.createApprovalRequest({
      agentId: chief.id,
      autonomyLevel: "L3",
      title: "Send meeting recap",
      actionSummary: "Create draft in Gmail",
      riskSummary: "Draft only, no outward send",
    });

    const decided = store.decideApproval({
      approvalId: apr.id,
      expectedRevision: apr.revision,
      choice: "approved",
      note: "Looks good",
    });
    assert.equal(decided.status, "approved");

    assert.throws(
      () =>
        store.decideApproval({
          approvalId: apr.id,
          expectedRevision: apr.revision,
          choice: "denied",
        }),
      (err: unknown) =>
        err instanceof ConciergeStoreError && err.code === "CONFLICT",
    );

    const logs = store.listDecisionLog();
    assert.equal(logs.length, 1);
    assert.equal(logs[0]?.outcome, "approved");

    const ht = store.createHumanTask({
      agentId: chief.id,
      kind: "setup",
      blocking: true,
      title: "Authorize Notion read token",
      expectedEnvVars: ["NOTION_TOKEN"],
    });
    const resolved = store.updateHumanTaskStatus({
      taskId: ht.id,
      expectedRevision: ht.revision,
      status: "done",
      resolutionNote: "Added to env",
    });
    assert.equal(resolved.status, "done");

    store.upsertBriefingItem({
      dedupeKey: "rss:item-1",
      horizon: "now",
      title: "Initial title",
      summary: "Summary 1",
    });
    store.upsertBriefingItem({
      dedupeKey: "rss:item-1",
      horizon: "next",
      title: "Updated title",
      summary: "Summary 2",
    });
    const allBriefings = store.listBriefingItems();
    assert.equal(allBriefings.length, 1);
    assert.equal(allBriefings[0]?.title, "Updated title");
  } finally {
    raw.close();
  }
});

test("migration index 3 upgrades legacy 'im' preferred_chat_mode rows to 'native'", () => {
  const raw = new DatabaseSync(":memory:");
  raw.exec("PRAGMA foreign_keys = ON");
  try {
    for (const sql of CONCIERGE_MIGRATIONS.slice(0, 3)) {
      raw.exec(sql);
    }
    const now = Date.now();
    raw
      .prepare(
        `INSERT INTO agents (
          id, slug, name, role_title, preferred_chat_mode, last_activity_at, created_at, updated_at
        ) VALUES ('agt_legacy', 'legacy', 'Legacy', 'Assistant', 'im', ?, ?, ?)`,
      )
      .run(now, now, now);
    const upgradeSql = CONCIERGE_MIGRATIONS[3];
    assert.ok(upgradeSql);
    raw.exec(upgradeSql);

    const store = createConciergeStore(raw as unknown as SqlDatabase);
    const migrated = store.getAgentSummary("agt_legacy");
    assert.equal(migrated?.preferredChatMode, "native");
  } finally {
    raw.close();
  }
});
