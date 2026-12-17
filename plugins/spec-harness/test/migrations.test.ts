import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { runPluginStorageMigrations } from "@get-bb/plugin-sdk/internal/host-policy";
import { SPEC_HARNESS_MIGRATIONS, createSpecHarnessStore } from "../server/db.ts";
import { SHIPPED_MIGRATION_BASELINE } from "./fixtures/migration-baseline.ts";

type HostMigrationDatabase = Parameters<typeof runPluginStorageMigrations>[0];

function hostMigrationDb(db: DatabaseSync): HostMigrationDatabase {
  const adapter = {
    exec: (sql: string) => db.exec(sql),
    prepare: (sql: string) => db.prepare(sql),
    transaction: (fn: (...args: unknown[]) => unknown) => (...args: unknown[]) => {
      db.exec("BEGIN");
      try {
        const result = fn(...args);
        db.exec("COMMIT");
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
  return adapter as HostMigrationDatabase;
}

function migrate(db: DatabaseSync, statements: readonly string[]): void {
  runPluginStorageMigrations(hostMigrationDb(db), [...statements]);
}

function appliedMigrationIds(db: DatabaseSync): number[] {
  const rows = db.prepare("SELECT id FROM _bb_migrations ORDER BY id").all() as Array<{
    id: number;
  }>;
  return rows.map((row) => row.id);
}

function firstMigrationDivergence(
  baseline: readonly string[],
  current: readonly string[],
): { readonly index: number; readonly expected: string; readonly actual: string } | null {
  const shared = Math.min(baseline.length, current.length);
  for (let index = 0; index < shared; index += 1) {
    if (baseline[index] !== current[index]) {
      return { index, expected: baseline[index] ?? "", actual: current[index] ?? "" };
    }
  }
  if (current.length < baseline.length) {
    return { index: current.length, expected: baseline[current.length] ?? "", actual: "" };
  }
  return null;
}

const BASELINE_LENGTH = SHIPPED_MIGRATION_BASELINE.length;

describe("migration append-only contract (Route B)", () => {
  it("keeps every shipped statement at its original index and only appends new DDL", () => {
    assert.equal(BASELINE_LENGTH, 106);
    const divergence = firstMigrationDivergence(SHIPPED_MIGRATION_BASELINE, SPEC_HARNESS_MIGRATIONS);
    assert.equal(
      divergence,
      null,
      divergence
        ? `Shipped migration index ${divergence.index} changed: expected ${JSON.stringify(divergence.expected.slice(0, 80))} but found ${JSON.stringify(divergence.actual.slice(0, 80))}.`
        : "",
    );
    const appended = SPEC_HARNESS_MIGRATIONS.slice(BASELINE_LENGTH);
    assert.equal(appended.length, 4, "Route B appends 4 lightweight columns at the tail");
    for (const statement of appended) {
      assert.equal(SHIPPED_MIGRATION_BASELINE.includes(statement), false);
    }
  });

  it("upgrades a shipped 106-migration database in place with safe Route B defaults", () => {
    const db = new DatabaseSync(":memory:");
    try {
      migrate(db, SHIPPED_MIGRATION_BASELINE);
      assert.deepEqual(appliedMigrationIds(db), Array.from({ length: BASELINE_LENGTH }, (_, i) => i));
      db.prepare(
        `INSERT INTO sh_runs (
           id, project_key, project_name, bb_project_id, environment_path, host_id, change_id,
           title, track, stage, status, base_branch, started_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        "run_legacy_upgrade",
        "proj_legacy",
        "acme-app",
        "bbp_legacy",
        "/repos/acme-app",
        "host_local",
        "change-legacy",
        "Legacy run",
        "strict",
        "waves",
        "running",
        "main",
        1,
        2,
      );

      migrate(db, SPEC_HARNESS_MIGRATIONS);
      assert.deepEqual(
        appliedMigrationIds(db),
        Array.from({ length: SPEC_HARNESS_MIGRATIONS.length }, (_, i) => i),
      );

      const legacy = db.prepare("SELECT * FROM sh_runs WHERE id = ?").get("run_legacy_upgrade") as
        | Record<string, unknown>
        | undefined;
      assert.ok(legacy);
      assert.equal(legacy.base_branch, "main");
      assert.equal(legacy.verified_fingerprint_json, null);
      assert.equal(legacy.gate_obligations_json, "[]");
      assert.equal(legacy.check_ledger_json, '{"entries":[]}');

      const store = createSpecHarnessStore(db);
      const run = store.getRun("run_legacy_upgrade");
      assert.ok(run);
      assert.equal(run.baseBranch, "main");
      assert.equal(run.verifiedFingerprint, null);
      assert.deepEqual(run.gateObligations, []);
      assert.deepEqual(run.checkLedger, { entries: [] });

      store.updateRun({
        ...run,
        verifiedFingerprint: {
          isGit: true,
          branch: "main",
          headSha: "sha_verified",
          dirtyCount: 0,
          statusHash: "sh_1",
          diffHash: "dh_1",
          combinedHash: "ch_1",
        },
        gateObligations: [
          { kind: "fast", required: true, reason: null, source: "default", updatedAt: 3 },
        ],
        checkLedger: {
          entries: [
            {
              checkId: "fast:unit#deadbeef",
              kind: "fast",
              label: "unit",
              strikes: 1,
              pending: true,
              pendingCommand: {
                id: "unit",
                name: "unit",
                command: "npm test",
                timeoutSec: 180,
                required: true,
                enabled: true,
              },
              reasonKey: null,
              lastReason: "exit=1",
              lastFailedAt: 3,
              lastPassedAt: null,
            },
          ],
        },
        updatedAt: 3,
      });

      const reloaded = store.getRun("run_legacy_upgrade");
      assert.equal(reloaded?.verifiedFingerprint?.combinedHash, "ch_1");
      assert.equal(reloaded?.checkLedger?.entries[0]?.strikes, 1);
      assert.equal(reloaded?.gateObligations?.[0]?.required, true);

      store.recordRunThread({
        threadId: "thr_rev_round2",
        runId: "run_legacy_upgrade",
        stage: "review",
        providerId: "codex",
        model: "gpt-5.4",
        reviewRound: 2,
      });
      assert.equal(store.getLatestRunThread("run_legacy_upgrade")?.reviewRound, 2);
      assert.equal(store.listRunThreads("run_legacy_upgrade")[0]?.reviewRound, 2);
    } finally {
      db.close();
    }
  });

  it("creates a fresh database and restarts idempotently", () => {
    const db = new DatabaseSync(":memory:");
    try {
      migrate(db, SPEC_HARNESS_MIGRATIONS);
      const firstPass = appliedMigrationIds(db);
      assert.equal(firstPass.length, SPEC_HARNESS_MIGRATIONS.length);

      migrate(db, SPEC_HARNESS_MIGRATIONS);
      assert.deepEqual(appliedMigrationIds(db), firstPass);

      const store = createSpecHarnessStore(db);
      assert.deepEqual(store.listRuns(), []);
      const runCols = (db.prepare("PRAGMA table_info(sh_runs)").all() as Array<{ name: string }>).map(
        (c) => c.name,
      );
      for (const col of [
        "base_branch",
        "verified_fingerprint_json",
        "gate_obligations_json",
        "check_ledger_json",
      ]) {
        assert.ok(runCols.includes(col), `sh_runs must include ${col}`);
      }
      for (const heavyCol of [
        "wip_committed_paths_json",
        "delivery_guard_json",
        "workspace_baseline_json",
      ]) {
        assert.equal(runCols.includes(heavyCol), false, `Route B must omit ${heavyCol}`);
      }
      const threadCols = (
        db.prepare("PRAGMA table_info(sh_run_threads)").all() as Array<{ name: string }>
      ).map((c) => c.name);
      assert.ok(threadCols.includes("review_round"));
    } finally {
      db.close();
    }
  });

  it("negative control: real Host rejects an edited or mid-array-inserted statement", () => {
    const target = 61;
    const edited = [...SHIPPED_MIGRATION_BASELINE];
    edited[target] = `${edited[target] ?? ""} `;
    const editedDb = new DatabaseSync(":memory:");
    try {
      migrate(editedDb, SHIPPED_MIGRATION_BASELINE);
      assert.throws(() => migrate(editedDb, edited), /does not match the recorded statement/);
    } finally {
      editedDb.close();
    }

    const insertedDb = new DatabaseSync(":memory:");
    try {
      migrate(insertedDb, SHIPPED_MIGRATION_BASELINE);
      const inserted = [...SHIPPED_MIGRATION_BASELINE];
      inserted.splice(target, 0, "ALTER TABLE sh_runs ADD COLUMN inserted_mid_array TEXT");
      assert.throws(() => migrate(insertedDb, inserted), /does not match the recorded statement/);
    } finally {
      insertedDb.close();
    }
  });

  it("preserves statement hashes across incremental upgrades", () => {
    const db = new DatabaseSync(":memory:");
    try {
      migrate(db, SPEC_HARNESS_MIGRATIONS.slice(0, 3));
      const before = db
        .prepare("SELECT id, statement_hash FROM _bb_migrations ORDER BY id")
        .all() as Array<{ id: number; statement_hash: string }>;
      assert.deepEqual(
        before.map((row) => row.statement_hash),
        SPEC_HARNESS_MIGRATIONS.slice(0, 3).map((s) =>
          createHash("sha256").update(s).digest("hex"),
        ),
      );
      migrate(db, SPEC_HARNESS_MIGRATIONS);
      const after = db
        .prepare("SELECT id, statement_hash FROM _bb_migrations ORDER BY id LIMIT 3")
        .all() as Array<{ id: number; statement_hash: string }>;
      assert.deepEqual(after, before);
    } finally {
      db.close();
    }
  });
});
