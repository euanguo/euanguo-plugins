import { BELAY_SCHEMA_V1_STATEMENTS } from "../belay-core/core/index.ts";
import type { FindingSeverity, ReviewFindingRecord } from "../belay-core/domain/index.ts";
import type { SqlDatabaseLike, SqlRunResult, SqlStatementLike } from "../belay-core/ports/index.ts";
import type { BelayFindingWaiver, BelaySessionMeta, BelaySignoff } from "../lib/bb-domain.ts";

/**
 * Thin BB SQLite adapter mapping BB's database handle to Belay's pure `SqlDatabaseLike`
 * contract, plus BB-specific metadata tables (`belay_bb_session_meta`, `belay_bb_kv`,
 * `belay_bb_finding_waivers`). Zero direct SQLite driver imports.
 */
export const BELAY_BB_META_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS belay_bb_session_meta (
    session_id TEXT PRIMARY KEY,
    project_id TEXT,
    host_id TEXT,
    environment_id TEXT,
    origin_thread_id TEXT,
    playbook_id TEXT,
    signoff_json TEXT,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS belay_bb_kv (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS belay_bb_finding_waivers (
    session_id TEXT NOT NULL,
    finding_key TEXT NOT NULL,
    waived_severity TEXT NOT NULL DEFAULT 'P1',
    reason TEXT NOT NULL,
    waived_by TEXT NOT NULL DEFAULT 'verified_ui',
    waived_at INTEGER NOT NULL,
    PRIMARY KEY(session_id, finding_key)
  )`,
];

export const BELAY_BB_MIGRATIONS: readonly string[] = [
  ...BELAY_SCHEMA_V1_STATEMENTS,
  ...BELAY_BB_META_STATEMENTS,
];

/** Descriptive metadata for the clean single baseline schema (version 1). */
export const BELAY_BB_BASELINE_MIGRATION = {
  version: 1,
  name: "belay_v1_baseline",
  statements: BELAY_BB_MIGRATIONS,
} as const;

interface RawStatementLike {
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
  run(...params: unknown[]): { changes: number | bigint; lastInsertRowid?: number | bigint };
}

interface RawDatabaseLike {
  prepare(sql: string): RawStatementLike;
  exec(sql: string): void;
  transaction?<T>(fn: () => T): () => T;
}

export function adaptBbSqliteDatabase(raw: unknown): SqlDatabaseLike {
  const db = raw as RawDatabaseLike;
  const withTx =
    typeof db.transaction === "function"
      ? <T>(fn: () => T): T => {
          const run = db.transaction?.(fn);
          return run ? run() : fn();
        }
      : undefined;

  return {
    prepare(sql: string): SqlStatementLike {
      const stmt = db.prepare(sql);
      return {
        get: (...params: unknown[]) => stmt.get(...params),
        all: (...params: unknown[]) => stmt.all(...params),
        run: (...params: unknown[]): SqlRunResult => stmt.run(...params),
      };
    },
    exec(sql: string): void {
      db.exec(sql);
    },
    ...(withTx ? { withTx } : {}),
  };
}

type Row = Record<string, unknown>;

function strOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function numVal(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  return 0;
}

const SEVERITY_RANK: Readonly<Record<FindingSeverity, number>> = {
  P0: 0,
  P1: 1,
  P2: 2,
  P3: 3,
};

function parseSignoff(raw: string | null): BelaySignoff | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<BelaySignoff>;
    if (typeof parsed.approvedAt !== "number" || typeof parsed.actorId !== "string") return null;
    return {
      approvedAt: parsed.approvedAt,
      actorId: parsed.actorId,
      note: typeof parsed.note === "string" ? parsed.note : null,
    };
  } catch {
    return null;
  }
}

export function defaultSessionMeta(sessionId: string, updatedAt = 0): BelaySessionMeta {
  return {
    sessionId,
    projectId: null,
    hostId: null,
    environmentId: null,
    originThreadId: null,
    playbookId: null,
    signoff: null,
    updatedAt,
  };
}

export function createBbMetaStore(db: SqlDatabaseLike) {
  function upsertSessionMeta(meta: BelaySessionMeta): void {
    db.prepare(
      `INSERT INTO belay_bb_session_meta
         (session_id, project_id, host_id, environment_id, origin_thread_id, playbook_id, signoff_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(session_id) DO UPDATE SET
         project_id = excluded.project_id,
         host_id = excluded.host_id,
         environment_id = excluded.environment_id,
         origin_thread_id = excluded.origin_thread_id,
         playbook_id = excluded.playbook_id,
         signoff_json = excluded.signoff_json,
         updated_at = excluded.updated_at`,
    ).run(
      meta.sessionId,
      meta.projectId,
      meta.hostId,
      meta.environmentId,
      meta.originThreadId,
      meta.playbookId,
      meta.signoff ? JSON.stringify(meta.signoff) : null,
      meta.updatedAt,
    );
  }

  function getSessionMeta(sessionId: string): BelaySessionMeta | null {
    const row = db
      .prepare(`SELECT * FROM belay_bb_session_meta WHERE session_id = ?`)
      .get(sessionId) as Row | undefined;
    if (!row) return null;
    return {
      sessionId: typeof row["session_id"] === "string" ? row["session_id"] : sessionId,
      projectId: strOrNull(row["project_id"]),
      hostId: strOrNull(row["host_id"]),
      environmentId: strOrNull(row["environment_id"]),
      originThreadId: strOrNull(row["origin_thread_id"]),
      playbookId: strOrNull(row["playbook_id"]),
      signoff: parseSignoff(strOrNull(row["signoff_json"])),
      updatedAt: numVal(row["updated_at"]),
    };
  }

  function getKv(key: string): unknown | null {
    const row = db
      .prepare(`SELECT value_json FROM belay_bb_kv WHERE key = ?`)
      .get(key) as Row | undefined;
    if (!row || typeof row["value_json"] !== "string") return null;
    try {
      return JSON.parse(row["value_json"]) as unknown;
    } catch {
      return null;
    }
  }

  function setKv(key: string, value: unknown, updatedAt: number): void {
    db.prepare(
      `INSERT INTO belay_bb_kv (key, value_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    ).run(key, JSON.stringify(value), updatedAt);
  }

  function putWaiver(waiver: BelayFindingWaiver): void {
    db.prepare(
      `INSERT INTO belay_bb_finding_waivers
         (session_id, finding_key, waived_severity, reason, waived_by, waived_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(session_id, finding_key) DO UPDATE SET
         waived_severity = excluded.waived_severity,
         reason = excluded.reason,
         waived_by = excluded.waived_by,
         waived_at = excluded.waived_at`,
    ).run(
      waiver.sessionId,
      waiver.findingKey,
      waiver.waivedSeverity,
      waiver.reason,
      waiver.waivedBy,
      waiver.waivedAt,
    );
  }

  function listWaivers(sessionId: string): BelayFindingWaiver[] {
    const rows = db
      .prepare(
        `SELECT * FROM belay_bb_finding_waivers WHERE session_id = ? ORDER BY waived_at DESC`,
      )
      .all(sessionId) as Row[];
    return rows.map((row) => ({
      sessionId: typeof row["session_id"] === "string" ? row["session_id"] : sessionId,
      findingKey: typeof row["finding_key"] === "string" ? row["finding_key"] : "",
      waivedSeverity: (strOrNull(row["waived_severity"]) ?? "P1") as FindingSeverity,
      reason: typeof row["reason"] === "string" ? row["reason"] : "",
      waivedBy: typeof row["waived_by"] === "string" ? row["waived_by"] : "verified_ui",
      waivedAt: numVal(row["waived_at"]),
    }));
  }

  function deleteWaiver(sessionId: string, findingKey: string): boolean {
    const res = db
      .prepare(`DELETE FROM belay_bb_finding_waivers WHERE session_id = ? AND finding_key = ?`)
      .run(sessionId, findingKey);
    return Number(res.changes) > 0;
  }

  /**
   * Automatically revokes persisted UI waivers when a finding's severity later
   * escalates beyond the severity at waiver time (e.g. waived at P1 -> escalated to P0)
   * OR when the finding is reopened (`status === "open"` with `updatedAt > waivedAt`)
   * even at the same severity.
   */
  function revokeEscalatedWaivers(
    sessionId: string,
    findings: readonly Pick<ReviewFindingRecord, "findingKey" | "severity" | "status" | "updatedAt">[],
  ): Array<{ readonly findingKey: string; readonly reason: "severity_escalated" | "reopened_after_waiver" }> {
    const waivers = listWaivers(sessionId);
    if (waivers.length === 0) return [];
    const byKey = new Map(findings.map((f) => [f.findingKey, f]));
    const revoked: Array<{ readonly findingKey: string; readonly reason: "severity_escalated" | "reopened_after_waiver" }> = [];
    for (const waiver of waivers) {
      const finding = byKey.get(waiver.findingKey);
      if (!finding) continue;
      const escalated = SEVERITY_RANK[finding.severity] < SEVERITY_RANK[waiver.waivedSeverity];
      const reopenedAfterWaiver = finding.status === "open" && finding.updatedAt > waiver.waivedAt;
      if (escalated || reopenedAfterWaiver) {
        if (deleteWaiver(sessionId, waiver.findingKey)) {
          revoked.push({
            findingKey: waiver.findingKey,
            reason: escalated ? "severity_escalated" : "reopened_after_waiver",
          });
        }
      }
    }
    return revoked;
  }

  function findLatestProjectIdByRepoPath(repoPath: string): string | null {
    const row = db
      .prepare(
        `SELECT m.project_id
         FROM belay_bb_session_meta m
         JOIN belay_sessions s ON s.session_id = m.session_id
         WHERE s.repo_path = ? AND m.project_id IS NOT NULL
         ORDER BY s.updated_at DESC
         LIMIT 1`,
      )
      .get(repoPath) as Row | undefined;
    return row ? strOrNull(row["project_id"]) : null;
  }

  /** Marks a waived finding as closed inside `belay_findings` so core guards honor the UI waiver. */
  function markFindingWaived(input: {
    readonly sessionId: string;
    readonly findingKey: string;
    readonly reason: string;
    readonly waivedBy: string;
    readonly nowMs: number;
  }): boolean {
    const proof = `UI waiver (${input.waivedBy}): ${input.reason}`.slice(0, 2000);
    const res = db
      .prepare(
        `UPDATE belay_findings
         SET status = 'closed', closure_proof = ?, closed_by = ?, updated_at = ?
         WHERE session_id = ? AND finding_key = ?`,
      )
      .run(proof, input.waivedBy, input.nowMs, input.sessionId, input.findingKey);
    return Number(res.changes) > 0;
  }

  function findRunningSeatByActorId(actorId: string): {
    readonly sessionId: string;
    readonly roundId: string;
    readonly seatKey: string;
  } | null {
    const row = db
      .prepare(
        `SELECT r.session_id, s.round_id, s.seat_key
         FROM belay_review_seats s
         JOIN belay_review_rounds r ON r.round_id = s.round_id
         WHERE s.actor_id = ? AND s.status = 'running' AND r.status = 'running'
         LIMIT 1`,
      )
      .get(actorId) as Row | undefined;
    if (!row) return null;
    return {
      sessionId: typeof row["session_id"] === "string" ? row["session_id"] : "",
      roundId: typeof row["round_id"] === "string" ? row["round_id"] : "",
      seatKey: typeof row["seat_key"] === "string" ? row["seat_key"] : "",
    };
  }

  function findAnySeatByActorId(actorId: string): {
    readonly roundId: string;
    readonly seatKey: string;
    readonly status: string;
  } | null {
    const row = db
      .prepare(
        `SELECT round_id, seat_key, status FROM belay_review_seats WHERE actor_id = ? ORDER BY updated_at DESC LIMIT 1`,
      )
      .get(actorId) as Row | undefined;
    if (!row) return null;
    return {
      roundId: typeof row["round_id"] === "string" ? row["round_id"] : "",
      seatKey: typeof row["seat_key"] === "string" ? row["seat_key"] : "",
      status: typeof row["status"] === "string" ? row["status"] : "",
    };
  }

  function findGateLedgerByJobId(jobId: string): {
    readonly ledgerId: string;
    readonly sessionId: string;
  } | null {
    const row = db
      .prepare(`SELECT ledger_id, session_id FROM belay_gate_ledgers WHERE job_id = ? LIMIT 1`)
      .get(jobId) as Row | undefined;
    if (!row) return null;
    return {
      ledgerId: typeof row["ledger_id"] === "string" ? row["ledger_id"] : "",
      sessionId: typeof row["session_id"] === "string" ? row["session_id"] : "",
    };
  }

  function listRunningGateLedgers(): Array<{
    readonly ledgerId: string;
    readonly sessionId: string;
    readonly jobId: string | null;
  }> {
    const rows = db
      .prepare(`SELECT ledger_id, session_id, job_id FROM belay_gate_ledgers WHERE status = 'running'`)
      .all() as Row[];
    return rows.map((row) => ({
      ledgerId: typeof row["ledger_id"] === "string" ? row["ledger_id"] : "",
      sessionId: typeof row["session_id"] === "string" ? row["session_id"] : "",
      jobId: strOrNull(row["job_id"]),
    }));
  }

  function listRunningRounds(): Array<{ readonly roundId: string; readonly sessionId: string }> {
    const rows = db
      .prepare(`SELECT round_id, session_id FROM belay_review_rounds WHERE status = 'running'`)
      .all() as Row[];
    return rows.map((row) => ({
      roundId: typeof row["round_id"] === "string" ? row["round_id"] : "",
      sessionId: typeof row["session_id"] === "string" ? row["session_id"] : "",
    }));
  }

  return {
    upsertSessionMeta,
    getSessionMeta,
    getKv,
    setKv,
    putWaiver,
    listWaivers,
    deleteWaiver,
    revokeEscalatedWaivers,
    findLatestProjectIdByRepoPath,
    markFindingWaived,
    findRunningSeatByActorId,
    findAnySeatByActorId,
    findGateLedgerByJobId,
    listRunningGateLedgers,
    listRunningRounds,
  };
}

export type BbMetaStore = ReturnType<typeof createBbMetaStore>;
