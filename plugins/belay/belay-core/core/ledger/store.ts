import type {
  AcceptanceScenario,
  AcceptanceVerdict,
  DebtRecord,
  ExternalEvidenceReceipt,
  SessionRecord,
  SessionStatus,
} from "../../domain/index.ts";
import {
  AcceptanceScenarioSchema,
  AcceptanceVerdictSchema,
  DebtRecordSchema,
  SessionRecordSchema,
} from "../../domain/index.ts";
import type { SqlDatabaseLike } from "../../ports/index.ts";
import {
  nnum,
  nstr,
  num,
  parseJsonArray,
  parseJsonRecord,
  parseJsonStringArray,
  type Row,
  runTx,
  str,
} from "./row-helpers.ts";
import { applyBelaySchema } from "./schema.ts";

function mapSession(row: Row): SessionRecord {
  return SessionRecordSchema.parse({
    sessionId: str(row, "session_id"),
    repoPath: str(row, "repo_path"),
    targetBranch: str(row, "target_branch"),
    title: str(row, "title"),
    status: str(row, "status"),
    baseSha: nstr(row, "base_sha"),
    checkpointSha: nstr(row, "checkpoint_sha"),
    createdAt: num(row, "created_at"),
    updatedAt: num(row, "updated_at"),
  });
}

function mapScenario(row: Row): AcceptanceScenario {
  return AcceptanceScenarioSchema.parse({
    scenarioId: str(row, "scenario_id"),
    sessionId: str(row, "session_id"),
    repoPath: str(row, "repo_path"),
    title: str(row, "title"),
    expectedProducer: str(row, "expected_producer"),
    requiredChecks: parseJsonArray(str(row, "required_checks_json")),
    verdict: str(row, "verdict"),
    lastReceiptDigest: nstr(row, "last_receipt_digest"),
    updatedAt: num(row, "updated_at"),
  });
}

function mapDebt(row: Row): DebtRecord {
  return DebtRecordSchema.parse({
    debtId: str(row, "debt_id"),
    repoPath: str(row, "repo_path"),
    targetBranch: str(row, "target_branch"),
    originSessionId: str(row, "origin_session_id"),
    kind: str(row, "kind"),
    scopeRef: str(row, "scope_ref"),
    reason: str(row, "reason"),
    createdAt: num(row, "created_at"),
    resolvedBy: nstr(row, "resolved_by"),
    resolvedAt: nnum(row, "resolved_at"),
  });
}

export interface StoredReceiptRecord {
  readonly receiptDigest: string;
  readonly sessionId: string;
  readonly scenarioId: string;
  readonly producer: string;
  readonly candidateSha: string;
  readonly treeFingerprintDigest: string;
  readonly treeContentDigest: string | null;
  readonly artifactDigest: string;
  readonly controlPassed: boolean;
  readonly verdict: AcceptanceVerdict;
  readonly createdAt: number;
}

export interface StoredEventRecord {
  readonly eventId: string;
  readonly sessionId: string;
  readonly eventType: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly createdAt: number;
}

function mapReceipt(row: Row): StoredReceiptRecord {
  return {
    receiptDigest: str(row, "receipt_digest"),
    sessionId: str(row, "session_id"),
    scenarioId: str(row, "scenario_id"),
    producer: str(row, "producer"),
    candidateSha: str(row, "candidate_sha"),
    treeFingerprintDigest: str(row, "tree_fingerprint_digest"),
    treeContentDigest: nstr(row, "tree_content_digest"),
    artifactDigest: str(row, "artifact_digest"),
    controlPassed: num(row, "control_passed") === 1,
    verdict: AcceptanceVerdictSchema.parse(str(row, "verdict")),
    createdAt: num(row, "created_at"),
  };
}

function mapEvent(row: Row): StoredEventRecord {
  return {
    eventId: str(row, "event_id"),
    sessionId: str(row, "session_id"),
    eventType: str(row, "event_type"),
    payload: parseJsonRecord(str(row, "payload_json")),
    createdAt: num(row, "created_at"),
  };
}

/** Pure driver-agnostic ledger store (`SqlDatabaseLike` only; zero SQLite driver imports). */
export function createBelayLedger(db: SqlDatabaseLike) {
  function init(): void {
    applyBelaySchema((sql) => db.exec(sql));
  }

  function putSession(session: SessionRecord): void {
    const valid = SessionRecordSchema.parse(session);
    db.prepare(
      `INSERT INTO belay_sessions (session_id, repo_path, target_branch, title, status, base_sha, checkpoint_sha, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(session_id) DO UPDATE SET
         target_branch = excluded.target_branch,
         title = excluded.title,
         status = excluded.status,
         base_sha = excluded.base_sha,
         checkpoint_sha = excluded.checkpoint_sha,
         updated_at = excluded.updated_at`,
    ).run(
      valid.sessionId,
      valid.repoPath,
      valid.targetBranch,
      valid.title,
      valid.status,
      valid.baseSha,
      valid.checkpointSha,
      valid.createdAt,
      valid.updatedAt,
    );
  }

  function getSessionById(sessionId: string): SessionRecord | null {
    const row = db.prepare(`SELECT * FROM belay_sessions WHERE session_id = ?`).get(sessionId);
    return row ? mapSession(row as Row) : null;
  }

  function getLatestSession(repoPath?: string): SessionRecord | null {
    const sql = repoPath
      ? `SELECT * FROM belay_sessions WHERE repo_path = ? ORDER BY updated_at DESC LIMIT 1`
      : `SELECT * FROM belay_sessions ORDER BY updated_at DESC LIMIT 1`;
    const row = repoPath ? db.prepare(sql).get(repoPath) : db.prepare(sql).get();
    return row ? mapSession(row as Row) : null;
  }

  function listSessions(repoPath?: string, limit = 50): SessionRecord[] {
    const n = Math.max(1, Math.min(500, Math.trunc(limit)));
    const rows = repoPath
      ? db
          .prepare(
            `SELECT * FROM belay_sessions WHERE repo_path = ? ORDER BY updated_at DESC LIMIT ?`,
          )
          .all(repoPath, n)
      : db.prepare(`SELECT * FROM belay_sessions ORDER BY updated_at DESC LIMIT ?`).all(n);
    return (rows as Row[]).map(mapSession);
  }

  function listActiveSessions(repoPath?: string): SessionRecord[] {
    const rows = repoPath
      ? db
          .prepare(
            `SELECT * FROM belay_sessions WHERE repo_path = ? AND status = 'active' ORDER BY updated_at DESC`,
          )
          .all(repoPath)
      : db
          .prepare(`SELECT * FROM belay_sessions WHERE status = 'active' ORDER BY updated_at DESC`)
          .all();
    return (rows as Row[]).map(mapSession);
  }

  function updateSessionStatus(sessionId: string, status: SessionStatus, nowMs: number): boolean {
    const res = db
      .prepare(`UPDATE belay_sessions SET status = ?, updated_at = ? WHERE session_id = ?`)
      .run(status, nowMs, sessionId);
    return Number(res.changes) > 0;
  }

  function updateSessionCheckpoint(
    sessionId: string,
    checkpointSha: string | null,
    nowMs: number,
  ): boolean {
    const res = db
      .prepare(`UPDATE belay_sessions SET checkpoint_sha = ?, updated_at = ? WHERE session_id = ?`)
      .run(checkpointSha, nowMs, sessionId);
    return Number(res.changes) > 0;
  }

  function putScenario(
    scenario: AcceptanceScenario,
    options: { readonly authorityGranted?: boolean } = {},
  ): void {
    const valid = AcceptanceScenarioSchema.parse(scenario);
    runTx(db, () => {
      const existingRow = db
        .prepare(
          `SELECT expected_producer, required_checks_json FROM belay_acceptance_scenarios
           WHERE session_id = ? AND scenario_id = ?`,
        )
        .get(valid.sessionId, valid.scenarioId) as Row | undefined;
      if (existingRow && options.authorityGranted !== true) {
        const existingProducer = str(existingRow, "expected_producer");
        const existingChecks = parseJsonStringArray(str(existingRow, "required_checks_json"));
        const shrunk = existingChecks.some((check) => !valid.requiredChecks.includes(check));
        if (existingProducer !== valid.expectedProducer || shrunk) {
          throw new Error(
            `SCENARIO_CONTRACT_LOCKED: cannot change expectedProducer or shrink requiredChecks for "${valid.scenarioId}" without AuthorityPort approval`,
          );
        }
      }
      db.prepare(
        `INSERT INTO belay_acceptance_scenarios
           (session_id, scenario_id, repo_path, title, expected_producer, required_checks_json, verdict, last_receipt_digest, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id, scenario_id) DO UPDATE SET
           title = excluded.title,
           expected_producer = excluded.expected_producer,
           required_checks_json = excluded.required_checks_json,
           verdict = excluded.verdict,
           last_receipt_digest = excluded.last_receipt_digest,
           updated_at = excluded.updated_at`,
      ).run(
        valid.sessionId,
        valid.scenarioId,
        valid.repoPath,
        valid.title,
        valid.expectedProducer,
        JSON.stringify(valid.requiredChecks),
        valid.verdict,
        valid.lastReceiptDigest,
        valid.updatedAt,
      );
    });
  }

  function getScenario(sessionId: string, scenarioId: string): AcceptanceScenario | null {
    const row = db
      .prepare(`SELECT * FROM belay_acceptance_scenarios WHERE session_id = ? AND scenario_id = ?`)
      .get(sessionId, scenarioId);
    return row ? mapScenario(row as Row) : null;
  }

  function listScenarios(sessionId?: string): AcceptanceScenario[] {
    const rows = sessionId
      ? db
          .prepare(
            `SELECT * FROM belay_acceptance_scenarios WHERE session_id = ? ORDER BY scenario_id ASC`,
          )
          .all(sessionId)
      : db.prepare(`SELECT * FROM belay_acceptance_scenarios ORDER BY scenario_id ASC`).all();
    return (rows as Row[]).map(mapScenario);
  }

  function recordReceiptAndVerdict(input: {
    readonly sessionId: string;
    readonly scenarioId?: string;
    readonly receiptDigest: string;
    readonly receipt: ExternalEvidenceReceipt;
    readonly verdict: AcceptanceVerdict;
    readonly treeContentDigest?: string | null;
    readonly nowMs: number;
  }): void {
    const targetScenarioId = input.scenarioId ?? input.receipt.scenarioId;
    runTx(db, () => {
      db.prepare(
        `INSERT OR IGNORE INTO belay_evidence_receipts
           (receipt_digest, session_id, scenario_id, producer, candidate_sha, tree_fingerprint_digest, tree_content_digest, artifact_digest, control_passed, verdict, payload_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        input.receiptDigest,
        input.sessionId,
        input.receipt.scenarioId,
        input.receipt.producer,
        input.receipt.candidateSha,
        input.receipt.treeFingerprintDigest,
        input.treeContentDigest ?? null,
        input.receipt.artifactDigest,
        input.receipt.controlPassed ? 1 : 0,
        input.verdict,
        JSON.stringify(input.receipt),
        input.nowMs,
      );
      db.prepare(
        `UPDATE belay_acceptance_scenarios
         SET verdict = ?, last_receipt_digest = ?, updated_at = ?
         WHERE session_id = ? AND scenario_id = ?`,
      ).run(input.verdict, input.receiptDigest, input.nowMs, input.sessionId, targetScenarioId);
    });
  }

  function updateScenarioVerdict(input: {
    readonly sessionId: string;
    readonly scenarioId: string;
    readonly verdict: AcceptanceVerdict;
    readonly nowMs: number;
  }): void {
    db.prepare(
      `UPDATE belay_acceptance_scenarios
       SET verdict = ?, last_receipt_digest = NULL, updated_at = ?
       WHERE session_id = ? AND scenario_id = ?`,
    ).run(input.verdict, input.nowMs, input.sessionId, input.scenarioId);
  }

  function putDebt(debt: DebtRecord): void {
    const valid = DebtRecordSchema.parse(debt);
    db.prepare(
      `INSERT INTO belay_debt_ledger
         (debt_id, repo_path, target_branch, origin_session_id, kind, scope_ref, reason, created_at, resolved_by, resolved_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      valid.debtId,
      valid.repoPath,
      valid.targetBranch,
      valid.originSessionId,
      valid.kind,
      valid.scopeRef,
      valid.reason,
      valid.createdAt,
      valid.resolvedBy,
      valid.resolvedAt,
    );
  }

  function listDebts(
    filter: {
      readonly repoPath?: string;
      readonly targetBranch?: string;
      readonly onlyOpen?: boolean;
    } = {},
  ): DebtRecord[] {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter.repoPath) {
      clauses.push("repo_path = ?");
      params.push(filter.repoPath);
    }
    if (filter.targetBranch) {
      clauses.push("target_branch = ?");
      params.push(filter.targetBranch);
    }
    if (filter.onlyOpen) {
      clauses.push("resolved_at IS NULL");
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = db
      .prepare(`SELECT * FROM belay_debt_ledger ${where} ORDER BY created_at DESC`)
      .all(...params);
    return (rows as Row[]).map(mapDebt);
  }

  function getReceiptByDigest(receiptDigest: string): StoredReceiptRecord | null {
    const row = db
      .prepare(`SELECT * FROM belay_evidence_receipts WHERE receipt_digest = ?`)
      .get(receiptDigest.toLowerCase());
    return row ? mapReceipt(row as Row) : null;
  }

  function getDebtById(debtId: string): DebtRecord | null {
    const row = db.prepare(`SELECT * FROM belay_debt_ledger WHERE debt_id = ?`).get(debtId);
    return row ? mapDebt(row as Row) : null;
  }

  function resolveDebt(debtId: string, resolvedBy: string, nowMs: number): boolean {
    const res = db
      .prepare(
        `UPDATE belay_debt_ledger SET resolved_by = ?, resolved_at = ? WHERE debt_id = ? AND resolved_at IS NULL`,
      )
      .run(resolvedBy, nowMs, debtId);
    return Number(res.changes) > 0;
  }

  function appendEvent(input: {
    readonly eventId: string;
    readonly sessionId: string;
    readonly eventType: string;
    readonly payload: Readonly<Record<string, unknown>>;
    readonly nowMs: number;
  }): void {
    db.prepare(
      `INSERT INTO belay_events (event_id, session_id, event_type, payload_json, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(
      input.eventId,
      input.sessionId,
      input.eventType,
      JSON.stringify(input.payload),
      input.nowMs,
    );
  }

  function listEvents(sessionId: string, limit = 100): StoredEventRecord[] {
    const n = Math.max(1, Math.min(500, Math.trunc(limit)));
    const sql = `SELECT * FROM belay_events WHERE session_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?`;
    return (db.prepare(sql).all(sessionId, n) as Row[]).map(mapEvent);
  }

  function getLatestProtectedViolationEvent(sessionId: string): StoredEventRecord | null {
    const row = db
      .prepare(
        `SELECT * FROM belay_events
         WHERE session_id = ? AND event_type IN ('protected_violation', 'protected_violation_cleared')
         ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      )
      .get(sessionId);
    return row ? mapEvent(row as Row) : null;
  }

  return {
    init,
    putSession,
    getSessionById,
    getLatestSession,
    listSessions,
    listActiveSessions,
    updateSessionStatus,
    updateSessionCheckpoint,
    putScenario,
    getScenario,
    listScenarios,
    recordReceiptAndVerdict,
    updateScenarioVerdict,
    getReceiptByDigest,
    putDebt,
    getDebtById,
    listDebts,
    resolveDebt,
    appendEvent,
    listEvents,
    getLatestProtectedViolationEvent,
  };
}

export type BelayLedger = ReturnType<typeof createBelayLedger>;
