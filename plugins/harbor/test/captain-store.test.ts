/**
 * SQLite store & migration invariants for Harbor Captain.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import Database from "better-sqlite3";

import { captainDedupeKey } from "../lib/domain/captain.ts";
import {
  CAPTAIN_MIGRATIONS,
  createCaptainStore,
} from "../lib/stores/captain-store.ts";

function openMigratedDb() {
  const db = new Database(":memory:");
  for (const sql of CAPTAIN_MIGRATIONS) db.exec(sql);
  return db;
}

describe("captain SQLite store and migrations", () => {
  it("applies all 8 migration statements idempotently across re-runs", () => {
    const db = openMigratedDb();
    try {
      assert.equal(CAPTAIN_MIGRATIONS.length, 8);
      for (const sql of CAPTAIN_MIGRATIONS) db.exec(sql);
      const indexes = (
        db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all() as {
          name: string;
        }[]
      ).map((row) => row.name);
      assert.ok(indexes.includes("captains_active_feature_idx"));
      assert.ok(indexes.includes("captain_members_captain_idx"));
      assert.ok(indexes.includes("captain_inbox_pending_idx"));
      assert.ok(indexes.includes("captain_wake_log_captain_idx"));
    } finally {
      db.close();
    }
  });

  it("enforces captains_active_feature_idx uniqueness while allowing demoted history", () => {
    const db = openMigratedDb();
    const store = createCaptainStore(db);
    try {
      store.promote({
        threadId: "thr_cap_1",
        scopeKind: "feature",
        featureId: "f_sample0001",
        maxConcurrency: 6,
        now: 1000,
      });

      // Raw SQLite insert violating the partial unique index must throw.
      assert.throws(
        () => {
          db.prepare(
            `INSERT INTO captains (thread_id, scope_kind, feature_id, state, max_concurrency, promoted_at, updated_at)
             VALUES ('thr_cap_2', 'feature', 'f_sample0001', 'active', 6, 1001, 1001)`,
          ).run();
        },
        /UNIQUE/u,
      );

      // Service store rejects duplicate active feature captain cleanly too.
      assert.throws(
        () =>
          store.promote({
            threadId: "thr_cap_2",
            scopeKind: "feature",
            featureId: "f_sample0001",
            maxConcurrency: 6,
            now: 1002,
          }),
        /already has an active captain/u,
      );

      // Demoting the first frees the partial index slot for the second.
      store.demote("thr_cap_1", 1003);
      const promoted = store.promote({
        threadId: "thr_cap_2",
        scopeKind: "feature",
        featureId: "f_sample0001",
        maxConcurrency: 6,
        now: 1004,
      });
      assert.equal(promoted.threadId, "thr_cap_2");
      assert.equal(promoted.state, "active");
    } finally {
      db.close();
    }
  });

  it("bumps epoch on re-adopt and scopes dedupe_key across epochs", () => {
    const db = openMigratedDb();
    const store = createCaptainStore(db);
    try {
      store.promote({
        threadId: "thr_cap_1",
        scopeKind: "standalone",
        featureId: null,
        maxConcurrency: 4,
        now: 1000,
      });

      const first = store.addOrAdoptMember({
        captainThreadId: "thr_cap_1",
        crewThreadId: "thr_crew_1",
        origin: "adopted",
        now: 1001,
      });
      assert.equal(first.epoch, 1);

      const e1Key = captainDedupeKey("thr_cap_1", "thr_crew_1", 1, "interaction:int_1");
      assert.equal(
        store.enqueueInbox({
          captainThreadId: "thr_cap_1",
          crewThreadId: "thr_crew_1",
          crewEpoch: 1,
          kind: "needs_you",
          dedupeKey: e1Key,
          payloadJson: JSON.stringify({ n: 1 }),
          occurredAt: 1002,
        }).inserted,
        true,
      );
      // Duplicate inside epoch 1 is ignored.
      assert.equal(
        store.enqueueInbox({
          captainThreadId: "thr_cap_1",
          crewThreadId: "thr_crew_1",
          crewEpoch: 1,
          kind: "needs_you",
          dedupeKey: e1Key,
          payloadJson: JSON.stringify({ n: 1 }),
          occurredAt: 1003,
        }).inserted,
        false,
      );
      // Unscoped dedupe key is rejected loudly.
      assert.throws(
        () =>
          store.enqueueInbox({
            captainThreadId: "thr_cap_1",
            crewThreadId: "thr_crew_1",
            crewEpoch: 1,
            kind: "needs_you",
            dedupeKey: "interaction:int_1",
            payloadJson: "{}",
            occurredAt: 1004,
          }),
        /must start with/u,
      );

      store.setMemberState("thr_crew_1", "released", 1005);
      const second = store.addOrAdoptMember({
        captainThreadId: "thr_cap_1",
        crewThreadId: "thr_crew_1",
        origin: "adopted",
        now: 1006,
      });
      assert.equal(second.epoch, 2);
      assert.equal(second.state, "active");

      const e2Key = captainDedupeKey("thr_cap_1", "thr_crew_1", 2, "interaction:int_1");
      assert.equal(
        store.enqueueInbox({
          captainThreadId: "thr_cap_1",
          crewThreadId: "thr_crew_1",
          crewEpoch: 2,
          kind: "needs_you",
          dedupeKey: e2Key,
          payloadJson: JSON.stringify({ n: 2 }),
          occurredAt: 1007,
        }).inserted,
        true,
      );
    } finally {
      db.close();
    }
  });

  it("claims pending inbox rows atomically and supports release/deliver", () => {
    const db = openMigratedDb();
    const store = createCaptainStore(db);
    try {
      store.promote({
        threadId: "thr_cap_1",
        scopeKind: "standalone",
        featureId: null,
        maxConcurrency: 4,
        now: 1000,
      });
      store.enqueueInbox({
        captainThreadId: "thr_cap_1",
        crewThreadId: "thr_crew_1",
        crewEpoch: 1,
        kind: "settled",
        dedupeKey: captainDedupeKey("thr_cap_1", "thr_crew_1", 1, "settled:1"),
        payloadJson: "{}",
        occurredAt: 1010,
      });

      const claimA = store.claimPending("thr_cap_1", "tok_a", 2000, 1500);
      assert.equal(claimA.length, 1);
      // Concurrent fresh claim sees 0 rows while tok_a holds the lease.
      const claimB = store.claimPending("thr_cap_1", "tok_b", 2001, 1500);
      assert.equal(claimB.length, 0);

      // Releasing restores row visibility.
      assert.equal(store.releaseClaim("tok_a"), 1);
      const claimC = store.claimPending("thr_cap_1", "tok_c", 2002, 1500);
      assert.equal(claimC.length, 1);

      assert.equal(store.markDelivered("tok_c", 2005), 1);
      assert.equal(store.countUndelivered("thr_cap_1"), 0);
      assert.equal(store.claimPending("thr_cap_1", "tok_d", 9999, 9000).length, 0);
    } finally {
      db.close();
    }
  });

  it("caps claimPending at 200 rows so markDelivered never drops row 201+", () => {
    const db = openMigratedDb();
    const store = createCaptainStore(db);
    try {
      store.promote({
        threadId: "thr_cap_bulk",
        scopeKind: "standalone",
        featureId: null,
        maxConcurrency: 4,
        now: 1000,
      });
      for (let i = 0; i < 205; i += 1) {
        store.enqueueInbox({
          captainThreadId: "thr_cap_bulk",
          crewThreadId: "thr_crew_bulk",
          crewEpoch: 1,
          kind: "settled",
          dedupeKey: captainDedupeKey("thr_cap_bulk", "thr_crew_bulk", 1, `settled:${i}`),
          payloadJson: JSON.stringify({ i }),
          occurredAt: 2000 + i,
        });
      }
      const claimed = store.claimPending("thr_cap_bulk", "tok_200", 5000, 4000);
      assert.equal(claimed.length, 200);
      assert.equal(store.markDelivered("tok_200", 5001), 200);
      assert.equal(store.countUndelivered("thr_cap_bulk"), 5);
    } finally {
      db.close();
    }
  });

  it("executes feature handoff transaction demoting old BEFORE inserting new and transfers inbox", () => {
    const db = openMigratedDb();
    const store = createCaptainStore(db);
    try {
      store.promote({
        threadId: "thr_old",
        scopeKind: "feature",
        featureId: "f_sample0002",
        maxConcurrency: 6,
        now: 1000,
      });
      store.updateStatus("thr_old", "Coordinating API & web", 1001);
      store.addOrAdoptMember({
        captainThreadId: "thr_old",
        crewThreadId: "thr_spawned_1",
        origin: "spawned",
        now: 1002,
      });
      store.addOrAdoptMember({
        captainThreadId: "thr_old",
        crewThreadId: "thr_adopted_1",
        origin: "adopted",
        now: 1003,
      });
      store.enqueueInbox({
        captainThreadId: "thr_old",
        crewThreadId: "thr_spawned_1",
        crewEpoch: 1,
        kind: "settled",
        dedupeKey: captainDedupeKey("thr_old", "thr_spawned_1", 1, "settled:1"),
        payloadJson: JSON.stringify({ output: "done" }),
        occurredAt: 1004,
      });

      const outcome = store.handoffTransaction({
        oldCaptainId: "thr_old",
        newCaptainId: "thr_new",
        now: 2000,
      });

      assert.equal(store.getCaptain("thr_old")?.state, "demoted");
      assert.equal(outcome.newCaptain.threadId, "thr_new");
      assert.equal(outcome.newCaptain.state, "active");
      assert.equal(outcome.newCaptain.featureId, "f_sample0002");
      assert.equal(outcome.newCaptain.statusText, "Coordinating API & web");
      assert.deepEqual(outcome.spawnedCrewIds, ["thr_spawned_1"]);

      assert.equal(store.listMembers("thr_old", ["active"]).length, 0);
      assert.equal(store.listMembers("thr_new", ["active"]).length, 2);
      assert.equal(store.countUndelivered("thr_old"), 0);
      assert.equal(store.countUndelivered("thr_new"), 1);
      const transferred = store.listInbox("thr_new", { onlyUndelivered: true });
      assert.ok(transferred[0]?.dedupeKey.startsWith("thr_new:thr_spawned_1:e1:"));
    } finally {
      db.close();
    }
  });
});
