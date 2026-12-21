import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { experimental_PluginRpcRefusal } from "@get-bb/plugin-sdk";
import { createInitialCircuitBreakerState, type ReviewFindingRecord } from "../belay-core/index.ts";
import { BelaySessionDetailSchema } from "../lib/bb-domain.ts";
import { BELAY_ACTIONS, UI_ONLY_HIGH_AUTHORITY_ACTIONS } from "../lib/rpc-contracts.ts";
import { agentToolCaller, cliCaller, uiRpcCaller } from "../server/action-router.ts";
import {
  applyBelayMigrationsToLocalDb,
  BELAY_BB_META_STATEMENTS,
  BELAY_BB_MIGRATIONS,
  BELAY_BB_V1_FROZEN_STATEMENTS,
  BELAY_BB_V2_STATEMENTS,
  BELAY_BB_V3_E2A_STATEMENTS,
  BELAY_BB_V4_E2B_STATEMENTS,
  BELAY_BB_V5_E3_STATEMENTS,
  BELAY_BB_V6_E4_STATEMENTS,
  BELAY_BB_V7_LONG_HORIZON_STATEMENTS,
} from "../server/bb-sqlite-migrations.ts";
import { createBelayServerRuntime } from "../server/runtime.ts";
import { belaySessionToolSchema, belaySubmitReviewToolSchema } from "../server/tool-schemas.ts";
import {
  HEAD_SHA,
  REPO_PATH,
  createFakeBb,
  createFakeHost,
  createFakeTimers,
  createFakeVerifier,
  createMemorySqliteAdapter,
  makeFingerprint,
} from "./wave-e1b-helpers.ts";

const FROZEN_STATEMENT_HASHES = {
  v1: "a4debcd8179e68f761b016cc85e270a2acad9f02ae41120bb9ca1960df55243b",
  meta: "880a304f30d87235ec5787c1a335403cfe405d5c521edd4552cacda049641afc",
  v2: "d27987aec8d859139d7febacb5cf19a82f1b40330d85de2772dd3664723a9158",
  v3: "e960283acfd563804898f24c99e77196c7554a296f3a9c16b823451ac4b61637",
  v4: "8aa0cbb5cb7eda80e481f527ca52cdd74fa9b30d7cdde908c9b72b7a98d71b79",
} as const;

function statementHash(statements: readonly string[]): string {
  return createHash("sha256").update(JSON.stringify(statements)).digest("hex");
}

function ajvColumnNames(
  raw: ReturnType<typeof createMemorySqliteAdapter>["raw"],
  table: string,
): Set<string> {
  const cols = raw.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return new Set(cols.map((col) => col.name));
}

function decisionInput(overrides: Record<string, unknown>) {
  return {
    kind: "decision",
    outcome: "accepted",
    reversibility: "two_way",
    title: "Synthetic decision",
    rationale: "Synthetic rationale for decision tests",
    ...overrides,
  };
}

function makeFinding(
  sessionId: string,
  index: number,
  overrides: Partial<ReviewFindingRecord> = {},
): ReviewFindingRecord {
  return {
    findingKey: `sec:wave-e3-${index}`,
    sessionId,
    roundId: "rvr_sample0001",
    defectClass: "correctness",
    severity: "P1",
    status: "open",
    title: `批量阻断发现 ${index} ${"鉴权边界与订单通知一致性核查".repeat(4)}`,
    detail: "Synthetic detail for resume capsule load",
    file: `src/module-${index}.ts`,
    line: index + 1,
    symbol: "handler",
    evidence: ["proof"],
    raisedBy: ["seat-a"],
    disputeCount: 0,
    disputeReason: null,
    closureProof: null,
    closedBy: null,
    updatedAt: 100 + index,
    ...overrides,
  };
}

describe("Wave E3 SQLite v5 migrations", () => {
  it("supports v1 -> v5 upgrade, fresh v5 install, and options.db restarts while v1-v4 hashes stay frozen", async () => {
    assert.equal(statementHash(BELAY_BB_V1_FROZEN_STATEMENTS), FROZEN_STATEMENT_HASHES.v1);
    assert.equal(statementHash(BELAY_BB_META_STATEMENTS), FROZEN_STATEMENT_HASHES.meta);
    assert.equal(statementHash(BELAY_BB_V2_STATEMENTS), FROZEN_STATEMENT_HASHES.v2);
    assert.equal(statementHash(BELAY_BB_V3_E2A_STATEMENTS), FROZEN_STATEMENT_HASHES.v3);
    assert.equal(statementHash(BELAY_BB_V4_E2B_STATEMENTS), FROZEN_STATEMENT_HASHES.v4);
    assert.equal(BELAY_BB_V5_E3_STATEMENTS.length, 7);
    assert.equal(BELAY_BB_V6_E4_STATEMENTS.length, 5);
    assert.equal(BELAY_BB_V7_LONG_HORIZON_STATEMENTS.length, 8);
    const v7 = BELAY_BB_V7_LONG_HORIZON_STATEMENTS.length;
    const v6 = BELAY_BB_V6_E4_STATEMENTS.length;
    const v5 = BELAY_BB_V5_E3_STATEMENTS.length;
    const total = BELAY_BB_MIGRATIONS.length;
    assert.deepEqual(BELAY_BB_MIGRATIONS.slice(total - v7), [
      ...BELAY_BB_V7_LONG_HORIZON_STATEMENTS,
    ]);
    assert.deepEqual(BELAY_BB_MIGRATIONS.slice(total - v7 - v6, total - v7), [
      ...BELAY_BB_V6_E4_STATEMENTS,
    ]);
    assert.deepEqual(BELAY_BB_MIGRATIONS.slice(total - v7 - v6 - v5, total - v7 - v6), [
      ...BELAY_BB_V5_E3_STATEMENTS,
    ]);

    const legacy = createMemorySqliteAdapter();
    try {
      for (const statement of [...BELAY_BB_V1_FROZEN_STATEMENTS, ...BELAY_BB_META_STATEMENTS]) {
        legacy.raw.exec(statement);
      }
      legacy.raw
        .prepare(
          `INSERT INTO belay_sessions
             (session_id, repo_path, target_branch, title, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run("ses_sample0001", REPO_PATH, "main", "Legacy session", "active", 100, 100);
      applyBelayMigrationsToLocalDb(legacy.db, BELAY_BB_MIGRATIONS);
      const cols = ajvColumnNames(legacy.raw, "belay_decisions");
      for (const col of [
        "decision_id",
        "session_id",
        "seq",
        "kind",
        "outcome",
        "reversibility",
        "actor_kind",
        "evidence_ref_json",
        "supersedes_id",
        "head_sha",
      ]) {
        assert.ok(cols.has(col), `belay_decisions missing ${col}`);
      }
      const objects = legacy.raw
        .prepare(
          `SELECT type, name FROM sqlite_master
           WHERE name = 'belay_decisions'
              OR name LIKE 'idx_belay_decisions_%'
              OR name LIKE 'trg_belay_decisions_%'`,
        )
        .all() as Array<{ type: string; name: string }>;
      const names = new Set(objects.map((row) => row.name));
      for (const expected of [
        "belay_decisions",
        "idx_belay_decisions_session_seq",
        "idx_belay_decisions_session_outcome",
        "idx_belay_decisions_session_rev",
        "idx_belay_decisions_supersedes_unique",
        "trg_belay_decisions_no_update",
        "trg_belay_decisions_no_delete",
      ]) {
        assert.ok(names.has(expected), `missing SQLite object ${expected}`);
      }
    } finally {
      legacy.raw.close();
    }

    const fresh = createMemorySqliteAdapter();
    try {
      applyBelayMigrationsToLocalDb(fresh.db, BELAY_BB_MIGRATIONS);
      const count = fresh.raw
        .prepare(`SELECT COUNT(*) AS count FROM _belay_local_migrations`)
        .get() as { count: number };
      assert.equal(Number(count.count), BELAY_BB_MIGRATIONS.length);
      assert.ok(ajvColumnNames(fresh.raw, "belay_decisions").has("decision_id"));
    } finally {
      fresh.raw.close();
    }

    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-e3-mig-"));
    const { raw, db } = createMemorySqliteAdapter();
    try {
      raw.exec("PRAGMA foreign_keys = OFF;");
      const fake = createFakeBb(dataDir);
      const runtime1 = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host: createFakeHost(),
        defaultHostId: "host_local",
        registerSurfaces: false,
      });
      assert.equal(
        Number((raw.prepare(`PRAGMA foreign_keys`).get() as { foreign_keys: number }).foreign_keys),
        1,
      );
      assert.equal(
        Number(
          (raw.prepare(`PRAGMA recursive_triggers`).get() as { recursive_triggers: number })
            .recursive_triggers,
        ),
        1,
      );
      const initRes = (await runtime1.executeAction(
        "session.init",
        { title: "E3 restart", repoPath: REPO_PATH },
        agentToolCaller({}),
      )) as { session: { sessionId: string } };
      const added = (await runtime1.executeAction(
        "decision.add",
        {
          sessionId: initRes.session.sessionId,
          decision: decisionInput({ title: "Restart persistence decision" }),
        },
        agentToolCaller({}),
      )) as { decision: { decisionId: string } };
      runtime1.dispose();

      const runtime2 = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host: createFakeHost(),
        defaultHostId: "host_local",
        registerSurfaces: false,
      });
      applyBelayMigrationsToLocalDb(db, BELAY_BB_MIGRATIONS);
      const persisted = runtime2.stores.decision.listDecisions({
        sessionId: initRes.session.sessionId,
      });
      assert.equal(persisted.length, 1);
      assert.equal(persisted[0]?.decisionId, added.decision.decisionId);
      const count = raw
        .prepare(`SELECT COUNT(*) AS count FROM _belay_local_migrations`)
        .get() as { count: number };
      assert.equal(Number(count.count), BELAY_BB_MIGRATIONS.length);
      runtime2.dispose();
    } finally {
      raw.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe("Wave E3 SQLite physical immutability", () => {
  it("rejects UPDATE, DELETE, INSERT OR REPLACE, and parent session deletion", () => {
    const { raw, db } = createMemorySqliteAdapter();
    try {
      raw.exec("PRAGMA recursive_triggers = ON;");
      applyBelayMigrationsToLocalDb(db, BELAY_BB_MIGRATIONS);
      raw
        .prepare(
          `INSERT INTO belay_sessions
             (session_id, repo_path, target_branch, title, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run("ses_sample0001", REPO_PATH, "main", "Immutable host session", "active", 100, 100);
      raw
        .prepare(
          `INSERT INTO belay_decisions
             (decision_id, session_id, seq, kind, outcome, reversibility, actor_kind,
              title, rationale, evidence_ref_json, supersedes_id, head_sha, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          "dec_sample0001",
          "ses_sample0001",
          1,
          "decision",
          "accepted",
          "one_way",
          "agent",
          "Immutable decision",
          "Physical append-only ledger check",
          null,
          null,
          HEAD_SHA,
          100,
        );

      assert.throws(
        () =>
          raw
            .prepare(`UPDATE belay_decisions SET title = ? WHERE decision_id = ?`)
            .run("Tampered", "dec_sample0001"),
        /DECISION_IMMUTABLE/u,
      );
      assert.throws(
        () => raw.prepare(`DELETE FROM belay_decisions WHERE decision_id = ?`).run("dec_sample0001"),
        /DECISION_IMMUTABLE/u,
      );
      assert.throws(
        () =>
          raw
            .prepare(
              `INSERT OR REPLACE INTO belay_decisions
                 (decision_id, session_id, seq, kind, outcome, reversibility, actor_kind,
                  title, rationale, evidence_ref_json, supersedes_id, head_sha, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              "dec_sample0001",
              "ses_sample0001",
              1,
              "decision",
              "accepted",
              "one_way",
              "agent",
              "Replaced decision",
              "Physical append-only ledger check",
              null,
              null,
              HEAD_SHA,
              100,
            ),
        /DECISION_IMMUTABLE/u,
      );
      assert.throws(
        () => raw.prepare(`DELETE FROM belay_sessions WHERE session_id = ?`).run("ses_sample0001"),
        /FOREIGN KEY|constraint/iu,
      );
      const row = raw
        .prepare(`SELECT title FROM belay_decisions WHERE decision_id = ?`)
        .get("dec_sample0001") as { title: string };
      assert.equal(row.title, "Immutable decision");
    } finally {
      raw.close();
    }
  });
});

describe("Wave E3 decision authority, tools, and event hygiene", () => {
  it("rejects forged actorKind, enforces agent supersede guards, allows UI-only supersede, and never dual-writes events", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-e3-auth-"));
    const { raw, db } = createMemorySqliteAdapter();
    let hostOnline = true;
    try {
      const fake = createFakeBb(dataDir);
      const host = createFakeHost({
        captureFingerprint: async () => {
          if (!hostOnline) throw new Error("host offline");
          return makeFingerprint();
        },
      });
      const runtime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host,
        defaultHostId: "host_local",
        timers: createFakeTimers().timers,
      });
      const initRes = (await runtime.executeAction(
        "session.init",
        { title: "E3 authority", repoPath: REPO_PATH },
        agentToolCaller({}),
      )) as { session: { sessionId: string } };
      const sessionId = initRes.session.sessionId;
      const sessionTool = fake.tools.get("belay_session");
      assert.ok(sessionTool);
      const ctx = {
        threadId: "thr_parent001",
        projectId: "",
        signal: new AbortController().signal,
      };

      assert.equal(
        belaySessionToolSchema.safeParse({
          action: "decision_add",
          sessionId,
          decision: decisionInput({ actorKind: "ui_human" }),
        }).success,
        false,
      );
      assert.equal(
        belaySessionToolSchema.safeParse({
          action: "decision_add",
          sessionId,
          actorKind: "ui_human",
          decision: decisionInput({}),
        }).success,
        false,
      );
      assert.equal(belaySessionToolSchema.safeParse({ action: "resume" }).success, true);
      assert.equal(belaySessionToolSchema.safeParse({ action: "decision_list" }).success, true);
      assert.equal(
        BELAY_ACTIONS["decision.add"].input.safeParse({
          sessionId,
          decision: decisionInput({ actorKind: "ui_human" }),
        }).success,
        false,
      );
      assert.equal(UI_ONLY_HIGH_AUTHORITY_ACTIONS.includes("decision.supersede"), true);

      const forgedToolOut = await sessionTool.execute(
        {
          action: "decision_add",
          sessionId,
          decision: decisionInput({ actorKind: "ui_human" }) as never,
        },
        ctx,
      );
      assert.match(forgedToolOut, /error: INVALID_INPUT/u);

      const addOut = await sessionTool.execute(
        {
          action: "decision_add",
          sessionId,
          format: "concise",
          decision: decisionInput({
            title: "Agent accepted decision",
            reversibility: "two_way",
          }),
        },
        ctx,
      );
      assert.match(addOut, /decision: dec_/u);
      assert.match(addOut, /outcome: accepted/u);
      assert.match(addOut, /reversibility: two_way/u);
      const agentAdded = runtime.stores.decision
        .listDecisions({ sessionId })
        .find((decision) => decision.title === "Agent accepted decision");
      assert.ok(agentAdded);
      assert.equal(agentAdded.actorKind, "agent");
      assert.equal(agentAdded.headSha, HEAD_SHA);

      hostOnline = false;
      const offlineOut = await sessionTool.execute(
        {
          action: "decision_add",
          sessionId,
          decision: decisionInput({
            outcome: "open",
            title: "Host offline fallback decision",
          }),
        },
        ctx,
      );
      assert.match(offlineOut, /decision: dec_/u);
      const offlineDecision = runtime.stores.decision
        .listDecisions({ sessionId })
        .find((decision) => decision.title === "Host offline fallback decision");
      assert.equal(offlineDecision?.headSha, null);
      hostOnline = true;

      const mk = (
        actorKind: "agent" | "system" | "ui_human",
        overrides: Record<string, unknown>,
      ) =>
        runtime.decisions.add({
          sessionId,
          repoPath: REPO_PATH,
          actorKind,
          decision: decisionInput(overrides),
          headSha: HEAD_SHA,
        }).decision;
      const systemDecision = mk("system", { title: "System protected decision" });
      const uiHumanRpc = (await runtime.executeAction(
        "decision.add",
        {
          sessionId,
          decision: decisionInput({ title: "Human decision via verified UI" }),
        },
        uiRpcCaller(true),
      )) as { decision: { actorKind: string; decisionId: string } };
      assert.equal(uiHumanRpc.decision.actorKind, "ui_human");
      const uiHumanDecision = mk("ui_human", { title: "Human protected decision" });
      const revertedDecision = mk("agent", {
        title: "Reverted dead end",
        outcome: "reverted",
        evidenceRef: { kind: "test", ref: "tests/cache.test.ts" },
      });
      const blockedDecision = mk("agent", {
        title: "Blocked dead end",
        outcome: "blocked",
      });
      const oneWayDecision = mk("agent", {
        title: "One-way protected decision",
        reversibility: "one_way",
      });
      for (const target of [
        systemDecision,
        uiHumanDecision,
        revertedDecision,
        blockedDecision,
        oneWayDecision,
      ]) {
        await assert.rejects(
          () =>
            runtime.executeAction(
              "decision.add",
              {
                sessionId,
                decision: decisionInput({
                  title: "Forbidden agent supersede",
                  supersedesId: target.decisionId,
                }),
              },
              agentToolCaller({}),
            ),
          (err: { code?: string }) => err.code === "DECISION_SUPERSEDE_FORBIDDEN",
          `agent must not supersede ${target.actorKind}/${target.outcome}/${target.reversibility}`,
        );
      }

      await assert.rejects(
        () =>
          runtime.executeAction(
            "decision.add",
            {
              sessionId,
              decision: decisionInput({
                title: "UI bypass attempt",
                supersedesId: oneWayDecision.decisionId,
              }),
            },
            uiRpcCaller(true),
          ),
        (err: { code?: string }) => err.code === "AUTHORITY_REQUIRED",
      );

      const decisionAddRpc = fake.rpcMethods.get("belay.decision.add");
      assert.ok(decisionAddRpc);
      await assert.rejects(
        () =>
          decisionAddRpc(
            {
              sessionId,
              decision: decisionInput({
                title: "Bad RPC supersede",
                supersedesId: "dec_missing0001",
              }),
            },
            {},
          ),
        (err: unknown) =>
          err instanceof experimental_PluginRpcRefusal && err.code === "invalid",
      );
      await assert.rejects(
        () =>
          decisionAddRpc(
            {
              sessionId,
              decision: decisionInput({
                outcome: "reverted",
                title: "RPC reverted without evidence",
              }),
            },
            {},
          ),
        (err: unknown) =>
          err instanceof experimental_PluginRpcRefusal && err.code === "invalid",
      );
      await assert.rejects(
        () =>
          decisionAddRpc(
            {
              sessionId,
              decision: decisionInput({
                title: "RPC forbidden supersede",
                supersedesId: systemDecision.decisionId,
              }),
            },
            {},
          ),
        (err: unknown) =>
          err instanceof experimental_PluginRpcRefusal && err.code === "forbidden",
      );

      const agentTarget = mk("agent", { title: "Agent supersede target" });
      const allowedSupersede = (await runtime.executeAction(
        "decision.add",
        {
          sessionId,
          decision: decisionInput({
            title: "Agent allowed supersede",
            supersedesId: agentTarget.decisionId,
          }),
        },
        agentToolCaller({}),
      )) as {
        decision: { actorKind: string; supersedesId: string | null; decisionId: string };
      };
      assert.equal(allowedSupersede.decision.actorKind, "agent");
      assert.equal(allowedSupersede.decision.supersedesId, agentTarget.decisionId);

      const supersedePayload = {
        sessionId,
        supersedesId: systemDecision.decisionId,
        kind: "decision",
        outcome: "accepted",
        reversibility: "two_way",
        title: "UI supersede system decision",
        rationale: "Verified human overrides system decision through AuthorityPort",
      };
      for (const caller of [agentToolCaller({}), cliCaller({}), uiRpcCaller(false)]) {
        await assert.rejects(
          () => runtime.executeAction("decision.supersede", supersedePayload, caller),
          (err: { code?: string }) => err.code === "AUTHORITY_REQUIRED",
          `decision.supersede must reject ${caller.kind}`,
        );
      }
      const uiSupersede = (await runtime.executeAction(
        "decision.supersede",
        supersedePayload,
        uiRpcCaller(true),
      )) as { decision: { actorKind: string; supersedesId: string | null } };
      assert.equal(uiSupersede.decision.actorKind, "ui_human");
      assert.equal(uiSupersede.decision.supersedesId, systemDecision.decisionId);

      const decisionEvents = raw
        .prepare(
          `SELECT COUNT(*) AS count FROM belay_events
           WHERE session_id = ? AND event_type = 'decision_recorded'`,
        )
        .get(sessionId) as { count: number };
      assert.equal(Number(decisionEvents.count), 0);
      const detail = await runtime.buildSessionDetail(sessionId);
      assert.equal(
        detail.events.some((event) => event.eventType === "decision_recorded"),
        false,
      );

      runtime.stores.loop.putLoopState({
        sessionId,
        stateJson: JSON.stringify({
          ...createInitialCircuitBreakerState(10),
          status: "TRIPPED",
          tripReason: "NO_PROGRESS_LIMIT",
        }),
        updatedAt: 10,
      });
      const trippedResume = await sessionTool.execute({ action: "resume", sessionId }, ctx);
      assert.match(trippedResume, /^session:/mu);
      const trippedAdd = await sessionTool.execute(
        {
          action: "decision_add",
          sessionId,
          decision: decisionInput({
            outcome: "blocked",
            title: "Dead end recorded while breaker tripped",
          }),
        },
        ctx,
      );
      assert.match(trippedAdd, /decision: dec_/u);
      const trippedList = await sessionTool.execute({ action: "decision_list", sessionId }, ctx);
      assert.match(trippedList, /^decisions\[\d+\]\{/mu);
      runtime.dispose();
    } finally {
      raw.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("requires an AuthorityPort grant for decision.supersede even from a verified UI caller", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-e3-authority-"));
    const { raw, db } = createMemorySqliteAdapter();
    try {
      const fake = createFakeBb(dataDir);
      const digests: string[] = [];
      const runtime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host: createFakeHost(),
        authority: {
          authorize: async (_action, context) => {
            digests.push(context.scopeDigest);
            return {
              granted: false,
              actorKind: "untrusted_agent",
              reason: "Synthetic authority denial",
            };
          },
        },
        defaultHostId: "host_local",
        registerSurfaces: false,
      });
      const initRes = (await runtime.executeAction(
        "session.init",
        { title: "E3 authority denial", repoPath: REPO_PATH },
        agentToolCaller({}),
      )) as { session: { sessionId: string } };
      const sessionId = initRes.session.sessionId;
      const target = runtime.decisions.add({
        sessionId,
        repoPath: REPO_PATH,
        actorKind: "system",
        decision: decisionInput({ title: "Protected system decision" }),
        headSha: HEAD_SHA,
      }).decision;
      await assert.rejects(
        () =>
          runtime.executeAction(
            "decision.add",
            {
              sessionId,
              decision: decisionInput({
                title: "Denied UI bypass",
                supersedesId: target.decisionId,
              }),
            },
            uiRpcCaller(true),
          ),
        (err: { code?: string }) => err.code === "AUTHORITY_REQUIRED",
      );
      const baseSupersede = {
        sessionId,
        supersedesId: target.decisionId,
        kind: "decision",
        outcome: "accepted",
        reversibility: "two_way",
        title: "Denied UI supersede",
        rationale: "AuthorityPort denial must fail closed even for verified UI",
        evidenceRef: { kind: "test", ref: "tests/a.test.ts" },
      };
      for (const payload of [
        baseSupersede,
        { ...baseSupersede, rationale: "Changed rationale must change the scope digest" },
        { ...baseSupersede, evidenceRef: { kind: "test", ref: "tests/b.test.ts" } },
      ]) {
        await assert.rejects(
          () => runtime.executeAction("decision.supersede", payload, uiRpcCaller(true)),
          (err: { code?: string }) => err.code === "AUTHORITY_REQUIRED",
        );
      }
      assert.equal(digests.length, 3);
      assert.equal(new Set(digests).size, 3);
      runtime.dispose();
    } finally {
      raw.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe("Wave E3 resume capsule, decision list, and cockpit detail", () => {
  it("bounds concise capsule <= 1500 UTF-8 bytes, spills complete payload, protects dead_ends/one_way, and renders TOON", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-e3-resume-"));
    const { raw, db } = createMemorySqliteAdapter();
    try {
      const fake = createFakeBb(dataDir);
      const runtime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host: createFakeHost(),
        defaultHostId: "host_local",
        timers: createFakeTimers().timers,
      });
      const initRes = (await runtime.executeAction(
        "session.init",
        { title: "订单通知改造续跑胶囊", repoPath: REPO_PATH },
        agentToolCaller({}),
      )) as { session: { sessionId: string } };
      const sessionId = initRes.session.sessionId;
      const findings: ReviewFindingRecord[] = [];
      for (let i = 0; i < 18; i += 1) {
        findings.push(makeFinding(sessionId, i));
      }
      runtime.stores.review.upsertFindings(findings, 500);

      const add = (overrides: Record<string, unknown>) =>
        runtime.decisions.add({
          sessionId,
          repoPath: REPO_PATH,
          actorKind: "agent",
          decision: decisionInput(overrides),
          headSha: HEAD_SHA,
        }).decision;
      const baseline = add({ title: "可取代基线决策" });
      add({ title: "取代后现行决策", supersedesId: baseline.decisionId });
      for (let i = 0; i < 20; i += 1) {
        add({
          title: `订单通知改造决策 ${i} ${"长标题校验".repeat(8)}`,
          rationale: `这是第 ${i} 条用于撑大续跑胶囊的详细中文理由 ${"业务边界与回归验证".repeat(12)}`,
        });
      }
      const deadEnd = add({
        kind: "decision",
        outcome: "reverted",
        reversibility: "two_way",
        title: "回滚死路决策 缓存方案",
        rationale: "缓存方案已验证失败并回滚，禁止再次尝试",
        evidenceRef: { kind: "test", ref: "tests/cache.test.ts", sha: HEAD_SHA },
      });
      const oneWay = add({
        kind: "decision",
        outcome: "accepted",
        reversibility: "one_way",
        title: "单向不可逆迁移决策",
        rationale: "数据库迁移不可逆，后续必须沿用该方向",
      });

      const sessionTool = fake.tools.get("belay_session");
      assert.ok(sessionTool);
      const ctx = {
        threadId: "thr_parent001",
        projectId: "",
        signal: new AbortController().signal,
      };
      const concise = await sessionTool.execute(
        { action: "resume", sessionId, format: "concise" },
        ctx,
      );
      const conciseBytes = Buffer.byteLength(concise, "utf8");
      assert.ok(conciseBytes <= 1500, `concise capsule is ${conciseBytes} bytes`);
      assert.ok(concise.includes(deadEnd.decisionId));
      assert.ok(concise.includes(oneWay.decisionId));
      assert.match(concise, /dead_ends\[/u);
      assert.match(concise, /one_way\[/u);
      assert.match(concise, /folded:/u);
      const spillMatch = /^spill:\s+(.+)$/mu.exec(concise);
      assert.ok(spillMatch?.[1], "expected spill footer in folded capsule");
      const spillPath = spillMatch[1].trim();
      assert.ok(existsSync(spillPath));
      assert.ok(spillPath.startsWith(path.join(dataDir, "spills")));
      const spillContent = readFileSync(spillPath, "utf8");
      for (const decision of runtime.stores.decision.listDecisions({ sessionId, limit: 500 })) {
        assert.ok(spillContent.includes(decision.decisionId), `spill missing ${decision.decisionId}`);
      }
      assert.ok(spillContent.includes(deadEnd.title));
      assert.ok(spillContent.includes(oneWay.title));

      const detailed = await sessionTool.execute(
        { action: "resume", sessionId, format: "detailed" },
        ctx,
      );
      const detailedBytes = Buffer.byteLength(detailed, "utf8");
      assert.ok(detailedBytes <= 4000, `detailed capsule is ${detailedBytes} bytes`);

      const rpcResume = BELAY_ACTIONS["session.resume"].output.parse(
        await runtime.executeAction(
          "session.resume",
          { sessionId, format: "concise" },
          agentToolCaller({}),
        ),
      );
      assert.equal(rpcResume.sessionId, sessionId);
      assert.equal(rpcResume.format, "concise");
      assert.equal(rpcResume.byteLength, Buffer.byteLength(rpcResume.text, "utf8"));
      assert.equal(rpcResume.folded, true);
      assert.ok(rpcResume.spillPath !== null);

      const listOut = await sessionTool.execute(
        { action: "decision_list", sessionId, format: "concise" },
        ctx,
      );
      assert.match(listOut, /^decisions\[\d+\]\{[^}]+\}:/mu);
      assert.ok(listOut.includes(oneWay.decisionId));

      const filteredOut = await sessionTool.execute(
        {
          action: "decision_list",
          sessionId,
          decisionKind: "decision",
          decisionOutcome: "reverted",
          decisionReversibility: "two_way",
        },
        ctx,
      );
      assert.match(filteredOut, /^decisions\[1\]\{/mu);
      assert.ok(filteredOut.includes(deadEnd.decisionId));

      const activeOnly = BELAY_ACTIONS["decision.list"].output.parse(
        await runtime.executeAction(
          "decision.list",
          { sessionId, activeOnly: true, limit: 500 },
          agentToolCaller({}),
        ),
      );
      assert.ok(activeOnly.decisions.every((decision) => decision.decisionId !== baseline.decisionId));
      assert.ok(activeOnly.decisions.some((decision) => decision.decisionId === oneWay.decisionId));

      const detail = await runtime.buildSessionDetail(sessionId);
      const parsed = BelaySessionDetailSchema.safeParse(detail);
      assert.equal(parsed.success, true, parsed.success ? "" : JSON.stringify(parsed.error.issues));
      assert.ok(detail.decisions.length >= 2);
      assert.ok(detail.decisions.some((decision) => decision.decisionId === deadEnd.decisionId));
      assert.equal(
        BelaySessionDetailSchema.safeParse({
          ...detail,
          decisions: [{ ...detail.decisions[0], forgedField: true }],
        }).success,
        false,
      );

      const { verifier, spawns } = createFakeVerifier();
      runtime.dispose();
      const seatRuntime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host: createFakeHost(),
        verifier,
        defaultHostId: "host_local",
        timers: createFakeTimers().timers,
      });
      const roundRes = (await seatRuntime.executeAction(
        "review.start",
        {
          sessionId,
          seats: [{ seatKey: "seat-a", providerId: "pi", model: "auto" }],
          isolationMode: "snapshot",
        },
        agentToolCaller({}),
      )) as { round: { roundId: string } };
      const seat = seatRuntime.stores.review.getSeat(roundRes.round.roundId, "seat-a");
      assert.ok(seat?.actorId);
      const rawToken = spawns.at(-1)?.nonce ?? "";
      assert.ok(rawToken.length > 0);
      const seatCfg = seatRuntime.configureAgent({
        pluginMetadata: {
          managed: true,
          kind: "belay_review",
          sessionId,
          roundId: roundRes.round.roundId,
          seatKey: "seat-a",
          fence: 1,
          spawnNonce: rawToken,
        },
        thread: { id: seat.actorId },
      } as never) as { tools: string[]; skills: string[] };
      assert.deepEqual(seatCfg.tools, ["belay_submit_review"]);
      assert.equal(seatCfg.tools.includes("belay_session"), false);
      const seatSessionTool = fake.tools.get("belay_session");
      assert.ok(seatSessionTool);
      const seatToolOut = await seatSessionTool.execute(
        { action: "resume", sessionId },
        { threadId: seat.actorId, projectId: "", signal: new AbortController().signal },
      );
      assert.match(seatToolOut, /error: ROLE_FORBIDDEN/u);
      const parentCfg = seatRuntime.configureAgent({
        pluginMetadata: {},
        thread: { id: "thr_parent001" },
      } as never) as { tools: string[]; skills: string[] };
      assert.ok(parentCfg.tools.includes("belay_session"));
      const submitSchema = belaySubmitReviewToolSchema.safeParse({
        roundId: roundRes.round.roundId,
        seatKey: "seat-a",
        verdict: "pass",
        summary: "Seat isolation check",
        findings: [],
        closures: [],
      });
      assert.equal(submitSchema.success, true);
      seatRuntime.dispose();
    } finally {
      raw.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("exposes bb belay resume and decision list|add CLI commands with strict validation", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-e3-cli-"));
    const { raw, db } = createMemorySqliteAdapter();
    try {
      const fake = createFakeBb(dataDir);
      const { verifier } = createFakeVerifier();
      const runtime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host: createFakeHost(),
        verifier,
        defaultHostId: "host_local",
        timers: createFakeTimers().timers,
      });
      const initRes = (await runtime.executeAction(
        "session.init",
        { title: "E3 CLI session", repoPath: REPO_PATH },
        agentToolCaller({}),
      )) as { session: { sessionId: string } };
      const sessionId = initRes.session.sessionId;
      const cli = fake.cliCommands.find((command) => command.name === "belay");
      assert.ok(cli);
      const cliCtx = { cwd: REPO_PATH };

      const addRes = await cli.run(
        [
          "decision",
          "add",
          "--session",
          sessionId,
          "--kind",
          "decision",
          "--outcome",
          "accepted",
          "--reversibility",
          "one_way",
          "--title",
          "CLI evidence decision",
          "--rationale",
          "CLI records structured evidence reference",
          "--evidence",
          `gate:gtl_sample0001@${HEAD_SHA}`,
          "--json",
        ],
        cliCtx,
      );
      assert.equal(addRes.exitCode, 0, addRes.stderr);
      const added = JSON.parse(addRes.stdout ?? "{}") as {
        decision: {
          decisionId: string;
          actorKind: string;
          evidenceRef: { kind: string; ref: string; sha?: string } | null;
        };
      };
      assert.equal(added.decision.actorKind, "agent");
      assert.deepEqual(added.decision.evidenceRef, {
        kind: "gate",
        ref: "gtl_sample0001",
        sha: HEAD_SHA,
      });

      const listRes = await cli.run(
        ["decision", "list", "--session", sessionId, "--limit", "2"],
        cliCtx,
      );
      assert.equal(listRes.exitCode, 0, listRes.stderr);
      assert.match(listRes.stdout ?? "", /^decisions\[\d+\]\{/mu);

      for (const badLimit of ["abc", "1.5", "0", "501", "-1"]) {
        const badRes = await cli.run(
          ["decision", "list", "--session", sessionId, "--limit", badLimit],
          cliCtx,
        );
        assert.equal(badRes.exitCode, 1, `limit ${badLimit} should fail`);
        assert.match(badRes.stderr ?? "", /INVALID_INPUT/u);
      }
      const missingLimit = await cli.run(
        ["decision", "list", "--session", sessionId, "--limit"],
        cliCtx,
      );
      assert.equal(missingLimit.exitCode, 1);
      assert.match(missingLimit.stderr ?? "", /INVALID_INPUT/u);

      const missingEvidence = await cli.run(
        [
          "decision",
          "add",
          "--session",
          sessionId,
          "--kind",
          "decision",
          "--outcome",
          "reverted",
          "--reversibility",
          "two_way",
          "--title",
          "Missing evidence",
          "--rationale",
          "Reverted decisions require structured evidence",
        ],
        cliCtx,
      );
      assert.equal(missingEvidence.exitCode, 1);
      assert.match(missingEvidence.stderr ?? "", /DECISION_EVIDENCE_REQUIRED/u);

      const missingTitleValue = await cli.run(
        [
          "decision",
          "add",
          "--session",
          sessionId,
          "--kind",
          "decision",
          "--outcome",
          "accepted",
          "--reversibility",
          "two_way",
          "--title",
          "--rationale",
          "x",
        ],
        cliCtx,
      );
      assert.equal(missingTitleValue.exitCode, 1);
      assert.match(missingTitleValue.stderr ?? "", /INVALID_INPUT/u);

      const missingKindValue = await cli.run(
        ["decision", "list", "--session", sessionId, "--kind"],
        cliCtx,
      );
      assert.equal(missingKindValue.exitCode, 1);
      assert.match(missingKindValue.stderr ?? "", /INVALID_INPUT/u);

      for (const argv of [
        ["decision", "list", "--session", sessionId, "--limited", "2"],
        ["resume", "--session", sessionId, "--detail"],
        ["resume", "--session", sessionId, "extra"],
        ["decision", "add", "--session", sessionId, "--title", "x", "extra"],
      ]) {
        const res = await cli.run(argv, cliCtx);
        assert.equal(res.exitCode, 1, `expected failure for ${argv.join(" ")}`);
        assert.match(res.stderr ?? "", /INVALID_INPUT/u);
      }

      const baseDecision = (await runtime.executeAction(
        "decision.add",
        {
          sessionId,
          decision: decisionInput({ title: "CLI active baseline" }),
        },
        agentToolCaller({}),
      )) as { decision: { decisionId: string } };
      const successorDecision = (await runtime.executeAction(
        "decision.add",
        {
          sessionId,
          decision: decisionInput({
            title: "CLI active successor",
            supersedesId: baseDecision.decision.decisionId,
          }),
        },
        agentToolCaller({}),
      )) as { decision: { decisionId: string } };
      const activeRes = await cli.run(
        ["decision", "list", "--session", sessionId, "--active", "--json"],
        cliCtx,
      );
      assert.equal(activeRes.exitCode, 0, activeRes.stderr);
      const activeRows = JSON.parse(activeRes.stdout ?? "[]") as Array<{
        decisionId: string;
      }>;
      assert.ok(
        activeRows.some((row) => row.decisionId === successorDecision.decision.decisionId),
      );
      assert.equal(
        activeRows.some((row) => row.decisionId === baseDecision.decision.decisionId),
        false,
      );
      const activeAliasRes = await cli.run(
        ["decision", "list", "--session", sessionId, "--active-only", "--json"],
        cliCtx,
      );
      assert.equal(activeAliasRes.exitCode, 0, activeAliasRes.stderr);

      const roundRes = (await runtime.executeAction(
        "review.start",
        {
          sessionId,
          seats: [{ seatKey: "seat-a", providerId: "pi", model: "auto" }],
          isolationMode: "snapshot",
        },
        agentToolCaller({}),
      )) as { round: { roundId: string } };
      const seat = runtime.stores.review.getSeat(roundRes.round.roundId, "seat-a");
      assert.ok(seat?.actorId);
      const seatCtx = { cwd: REPO_PATH, threadId: seat.actorId };
      const seatResume = await cli.run(["resume", "--session", sessionId], seatCtx);
      assert.equal(seatResume.exitCode, 1);
      assert.match(seatResume.stderr ?? "", /ROLE_FORBIDDEN/u);
      const seatAdd = await cli.run(
        [
          "decision",
          "add",
          "--session",
          sessionId,
          "--kind",
          "decision",
          "--outcome",
          "accepted",
          "--reversibility",
          "two_way",
          "--title",
          "Seat add attempt",
          "--rationale",
          "Seat threads must be denied decision writes",
        ],
        seatCtx,
      );
      assert.equal(seatAdd.exitCode, 1);
      assert.match(seatAdd.stderr ?? "", /ROLE_FORBIDDEN/u);

      for (const key of ["BELAY_SEAT_TOKEN", "BELAY_SEAT_TOKEN_FILE"] as const) {
        const previous = process.env[key];
        process.env[key] = "sample-seat-token";
        try {
          const res = await cli.run(["resume", "--session", sessionId], cliCtx);
          assert.equal(res.exitCode, 1, `${key} must deny CLI resume`);
          assert.match(res.stderr ?? "", /ROLE_FORBIDDEN/u);
        } finally {
          if (previous === undefined) delete process.env[key];
          else process.env[key] = previous;
        }
      }

      const resumeRes = await cli.run(
        ["resume", "--session", sessionId],
        cliCtx,
      );
      assert.equal(resumeRes.exitCode, 0, resumeRes.stderr);
      assert.match(resumeRes.stdout ?? "", /^session:/mu);
      assert.ok(Buffer.byteLength(resumeRes.stdout ?? "", "utf8") <= 1501);

      const resumeJson = await cli.run(
        ["resume", "--session", sessionId, "--detailed", "--json"],
        cliCtx,
      );
      assert.equal(resumeJson.exitCode, 0, resumeJson.stderr);
      const parsedResume = JSON.parse(resumeJson.stdout ?? "{}") as {
        sessionId: string;
        format: string;
        capsule: string;
        byteLength: number;
      };
      assert.equal(parsedResume.sessionId, sessionId);
      assert.equal(parsedResume.format, "detailed");
      assert.ok(Buffer.byteLength(parsedResume.capsule, "utf8") <= 4000);
      assert.equal(parsedResume.byteLength, Buffer.byteLength(parsedResume.capsule, "utf8"));
      runtime.dispose();
    } finally {
      raw.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("distinguishes legal spill paths containing 'unavailable' from unavailable spill footers", async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "belay-e3-unavailable-spill-"));
    const { raw, db } = createMemorySqliteAdapter();
    try {
      const fake = createFakeBb(dataDir);
      const runtime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host: createFakeHost(),
        defaultHostId: "host_local",
        registerSurfaces: false,
      });
      const initRes = (await runtime.executeAction(
        "session.init",
        { title: "Spill prefix probe", repoPath: REPO_PATH },
        agentToolCaller({}),
      )) as { session: { sessionId: string } };
      const sessionId = initRes.session.sessionId;
      for (let i = 0; i < 25; i += 1) {
        runtime.decisions.add({
          sessionId,
          repoPath: REPO_PATH,
          actorKind: "agent",
          decision: decisionInput({
            title: `订单通知改造展开决策 ${i} ${"长标题".repeat(10)}`,
            rationale: `第 ${i} 条折叠决策理由 ${"边界条件与回归验证".repeat(12)}`,
          }),
          headSha: HEAD_SHA,
        });
      }
      const spilled = BELAY_ACTIONS["session.resume"].output.parse(
        await runtime.executeAction(
          "session.resume",
          { sessionId, format: "concise" },
          agentToolCaller({}),
        ),
      );
      assert.ok(spilled.folded);
      assert.ok(spilled.spillPath !== null);
      assert.ok(spilled.spillPath.includes("unavailable"));
      assert.ok(spilled.text.includes(`spill: ${spilled.spillPath}`));
      runtime.dispose();

      const degradedRuntime = createBelayServerRuntime({
        bb: fake.bb,
        db,
        dataDir,
        host: createFakeHost(),
        spillPort: {
          writeSpill: async () => {
            throw new Error("synthetic spill failure");
          },
        },
        defaultHostId: "host_local",
        registerSurfaces: false,
      });
      const degraded = BELAY_ACTIONS["session.resume"].output.parse(
        await degradedRuntime.executeAction(
          "session.resume",
          { sessionId, format: "concise" },
          agentToolCaller({}),
        ),
      );
      assert.equal(degraded.spillPath, null);
      assert.ok(degraded.text.includes("spill: unavailable"));
      degradedRuntime.dispose();
    } finally {
      raw.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
