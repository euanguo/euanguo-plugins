import type {
  FindingSeverity,
  LensTag,
  ReviewFindingRecord,
  ReviewFindingStatus,
} from "../../domain/index.ts";
import {
  DEFAULT_LENS_TAG,
  DisproofEvidenceSchema,
  LensTagSchema,
  ReviewFindingRecordSchema,
} from "../../domain/index.ts";
import type { SqlDatabaseLike } from "../../ports/index.ts";
import {
  nnum,
  nstr,
  num,
  parseJsonArray,
  parseJsonStringArray,
  type Row,
  runTx,
  str,
} from "./row-helpers.ts";

export interface StoredReviewFinding extends ReviewFindingRecord {
  readonly disputedAt: number | null;
  readonly closedInRoundId: string | null;
  readonly createdAt: number;
}

export type DisputeFindingResult =
  | { readonly ok: true; readonly finding: StoredReviewFinding }
  | { readonly ok: false; readonly reason: "not_found" | "already_closed" | "limit_reached" };

function mapFinding(row: Row): StoredReviewFinding {
  const disproofEvidenceRaw = nstr(row, "disproof_evidence_json");
  const disprovedByRaw = nstr(row, "disproved_by_json");
  const base = ReviewFindingRecordSchema.parse({
    findingKey: str(row, "finding_key"),
    sessionId: str(row, "session_id"),
    roundId: str(row, "round_id"),
    defectClass: str(row, "defect_class"),
    severity: str(row, "severity"),
    status: str(row, "status"),
    title: str(row, "title"),
    detail: str(row, "detail"),
    file: nstr(row, "file"),
    line: nnum(row, "line"),
    symbol: nstr(row, "symbol"),
    evidence: parseJsonStringArray(str(row, "evidence_json")),
    raisedBy: parseJsonStringArray(str(row, "reported_by_json")),
    raisedByLenses: parseJsonStringArray(str(row, "raised_by_lenses_json")).map((lens) =>
      LensTagSchema.parse(lens),
    ),
    corroboratedCount: num(row, "corroborated_count"),
    corroboratedLensCount: parseJsonStringArray(str(row, "raised_by_lenses_json")).length,
    disputeCount: num(row, "dispute_count"),
    disputeReason: nstr(row, "dispute_reason"),
    closureProof: nstr(row, "closure_proof"),
    closedBy: nstr(row, "closed_by"),
    resolutionKind: nstr(row, "resolution_kind"),
    ...(disproofEvidenceRaw !== null
      ? {
          disproofEvidence: parseJsonArray(disproofEvidenceRaw).map((item) =>
            DisproofEvidenceSchema.parse(item),
          ),
        }
      : {}),
    ...(disprovedByRaw !== null ? { disprovedBy: parseJsonStringArray(disprovedByRaw) } : {}),
    disproveAttempts: num(row, "disprove_attempts"),
    updatedAt: num(row, "updated_at"),
  });
  return {
    ...base,
    disputedAt: nnum(row, "disputed_at"),
    closedInRoundId: nstr(row, "closed_in_round_id"),
    createdAt: num(row, "created_at"),
  };
}

/** Internal sub-store for `belay_findings`, composed into `createReviewStore`. */
export function createFindingsStore(db: SqlDatabaseLike) {
  function upsertFindings(
    findings: readonly ReviewFindingRecord[],
    nowMs: number,
    closedInRoundId?: string | null,
  ): void {
    const stmt = db.prepare(
      `INSERT INTO belay_findings
         (finding_key, session_id, round_id, defect_class, severity, status, title, detail, file, line, symbol, summary, evidence_json, reported_by_json, raised_by_lenses_json, corroborated_count, dispute_count, dispute_reason, disputed_at, closure_proof, closed_by, closed_in_round_id, resolution_kind, disproof_evidence_json, disproved_by_json, disprove_attempts, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(session_id, finding_key) DO UPDATE SET
         defect_class = excluded.defect_class,
         severity = excluded.severity,
         status = excluded.status,
         title = excluded.title,
         detail = excluded.detail,
         file = excluded.file,
         line = excluded.line,
         symbol = excluded.symbol,
         summary = excluded.summary,
         evidence_json = excluded.evidence_json,
         reported_by_json = excluded.reported_by_json,
         raised_by_lenses_json = excluded.raised_by_lenses_json,
         corroborated_count = excluded.corroborated_count,
         dispute_count = excluded.dispute_count,
         dispute_reason = excluded.dispute_reason,
         closure_proof = excluded.closure_proof,
         closed_by = excluded.closed_by,
         closed_in_round_id = CASE
           WHEN excluded.status = 'closed' THEN COALESCE(belay_findings.closed_in_round_id, excluded.closed_in_round_id)
           ELSE NULL
         END,
         resolution_kind = excluded.resolution_kind,
         disproof_evidence_json = COALESCE(excluded.disproof_evidence_json, belay_findings.disproof_evidence_json),
         disproved_by_json = COALESCE(excluded.disproved_by_json, belay_findings.disproved_by_json),
         disprove_attempts = MAX(belay_findings.disprove_attempts, excluded.disprove_attempts),
         updated_at = excluded.updated_at`,
    );
    runTx(db, () => {
      for (const finding of findings) {
        const valid = ReviewFindingRecordSchema.parse({
          findingKey: finding.findingKey,
          sessionId: finding.sessionId,
          roundId: finding.roundId,
          defectClass: finding.defectClass,
          severity: finding.severity,
          status: finding.status,
          title: finding.title,
          detail: finding.detail,
          file: finding.file,
          line: finding.line,
          symbol: finding.symbol,
          evidence: finding.evidence,
          raisedBy: finding.raisedBy,
          raisedByLenses: finding.raisedByLenses ?? [DEFAULT_LENS_TAG],
          corroboratedCount: finding.corroboratedCount ?? 1,
          corroboratedLensCount:
            finding.corroboratedLensCount ?? (finding.raisedByLenses ?? [DEFAULT_LENS_TAG]).length,
          disputeCount: finding.disputeCount,
          disputeReason: finding.disputeReason,
          closureProof: finding.closureProof,
          closedBy: finding.closedBy,
          ...(finding.resolutionKind !== undefined
            ? { resolutionKind: finding.resolutionKind }
            : {}),
          ...(finding.disproofEvidence !== undefined
            ? { disproofEvidence: finding.disproofEvidence }
            : {}),
          ...(finding.disprovedBy !== undefined ? { disprovedBy: finding.disprovedBy } : {}),
          disproveAttempts: finding.disproveAttempts ?? 0,
          updatedAt: finding.updatedAt,
        });
        stmt.run(
          valid.findingKey,
          valid.sessionId,
          valid.roundId,
          valid.defectClass,
          valid.severity,
          valid.status,
          valid.title,
          valid.detail,
          valid.file,
          valid.line,
          valid.symbol,
          valid.title,
          JSON.stringify(valid.evidence),
          JSON.stringify(valid.raisedBy),
          JSON.stringify(valid.raisedByLenses ?? [DEFAULT_LENS_TAG]),
          valid.corroboratedCount ?? 1,
          valid.disputeCount,
          valid.disputeReason,
          null,
          valid.closureProof,
          valid.closedBy,
          valid.status === "closed" ? (closedInRoundId ?? valid.roundId) : null,
          valid.resolutionKind ?? null,
          valid.disproofEvidence !== undefined ? JSON.stringify(valid.disproofEvidence) : null,
          valid.disprovedBy !== undefined ? JSON.stringify(valid.disprovedBy) : null,
          valid.disproveAttempts ?? 0,
          nowMs,
          valid.updatedAt,
        );
      }
    });
  }

  function listFindings(filter: {
    readonly sessionId: string;
    readonly status?: ReviewFindingStatus;
    readonly severity?: FindingSeverity;
    readonly findingKey?: string;
    readonly lens?: LensTag;
    readonly limit?: number;
  }): StoredReviewFinding[] {
    const clauses: string[] = ["session_id = ?"];
    const params: unknown[] = [filter.sessionId];
    if (filter.status !== undefined) {
      clauses.push("status = ?");
      params.push(filter.status);
    }
    if (filter.severity !== undefined) {
      clauses.push("severity = ?");
      params.push(filter.severity);
    }
    if (filter.findingKey !== undefined) {
      clauses.push("finding_key = ?");
      params.push(filter.findingKey);
    }
    const safeLimit = Math.max(1, Math.min(500, Math.trunc(filter.limit ?? 200)));
    const sql = `SELECT * FROM belay_findings WHERE ${clauses.join(" AND ")}
      ORDER BY
        CASE status
          WHEN 'open' THEN 0
          WHEN 'disputed' THEN 1
          WHEN 'disproved_candidate' THEN 2
          ELSE 3
        END ASC,
        CASE severity
          WHEN 'P0' THEN 0
          WHEN 'P1' THEN 1
          WHEN 'P2' THEN 2
          ELSE 3
        END ASC,
        finding_key ASC`;
    // Lens tags are JSON-decoded in JS, so lens-filtered reads must not pre-truncate in SQL.
    const rows =
      filter.lens !== undefined
        ? db.prepare(sql).all(...params)
        : db.prepare(`${sql} LIMIT ?`).all(...params, safeLimit);
    let mapped = (rows as Row[]).map(mapFinding);
    if (filter.lens !== undefined) {
      const lens = LensTagSchema.parse(filter.lens);
      mapped = mapped.filter((finding) =>
        (finding.raisedByLenses ?? [DEFAULT_LENS_TAG]).includes(lens),
      );
    }
    return mapped.slice(0, safeLimit);
  }

  /** Unresolved findings sorted by status then severity in SQL, with zero closed-finding starvation. */
  function listUnresolvedFindings(sessionId: string): StoredReviewFinding[] {
    const rows = db
      .prepare(
        `SELECT * FROM belay_findings
         WHERE session_id = ? AND status IN ('open', 'disputed', 'disproved_candidate')
         ORDER BY
           CASE status
             WHEN 'open' THEN 0
             WHEN 'disputed' THEN 1
             WHEN 'disproved_candidate' THEN 2
             ELSE 3
           END ASC,
           CASE severity
             WHEN 'P0' THEN 0
             WHEN 'P1' THEN 1
             WHEN 'P2' THEN 2
             ELSE 3
           END ASC,
           finding_key ASC`,
      )
      .all(sessionId);
    return (rows as Row[]).map(mapFinding);
  }

  function getFinding(sessionId: string, findingKey: string): StoredReviewFinding | null {
    const row = db
      .prepare(`SELECT * FROM belay_findings WHERE session_id = ? AND finding_key = ?`)
      .get(sessionId, findingKey);
    return row ? mapFinding(row as Row) : null;
  }

  function countDisputesInSession(sessionId: string): number {
    const row = db
      .prepare(
        `SELECT COALESCE(SUM(dispute_count), 0) AS total FROM belay_findings WHERE session_id = ?`,
      )
      .get(sessionId) as Row | undefined;
    return row ? num(row, "total") : 0;
  }

  function disputeFinding(input: {
    readonly sessionId: string;
    readonly findingKey: string;
    readonly reason: string;
    readonly maxDisputes: number;
    readonly nowMs: number;
  }): DisputeFindingResult {
    return runTx(db, () => {
      const existing = getFinding(input.sessionId, input.findingKey);
      if (existing === null) return { ok: false, reason: "not_found" };
      if (existing.status === "closed") return { ok: false, reason: "already_closed" };
      if (countDisputesInSession(input.sessionId) >= input.maxDisputes) {
        return { ok: false, reason: "limit_reached" };
      }
      db.prepare(
        `UPDATE belay_findings
         SET status = 'disputed',
             dispute_count = dispute_count + 1,
             dispute_reason = ?,
             disputed_at = ?,
             resolution_kind = NULL,
             updated_at = ?
         WHERE session_id = ? AND finding_key = ?`,
      ).run(input.reason, input.nowMs, input.nowMs, input.sessionId, input.findingKey);
      const updated = getFinding(input.sessionId, input.findingKey);
      if (updated === null) return { ok: false, reason: "not_found" };
      return { ok: true, finding: updated };
    });
  }

  return {
    upsertFindings,
    listFindings,
    listUnresolvedFindings,
    getFinding,
    countDisputesInSession,
    disputeFinding,
  };
}
