import type {
  DecisionEvidenceRef,
  DecisionKind,
  DecisionOutcome,
  DecisionRecord,
  Reversibility,
} from "../../domain/index.ts";
import { DecisionEvidenceRefSchema, DecisionRecordSchema } from "../../domain/index.ts";
import { validateDecisionInsert } from "../../kernel/index.ts";
import type { SqlDatabaseLike } from "../../ports/index.ts";
import { nstr, num, type Row, runTx, str } from "./row-helpers.ts";

function parseEvidenceRef(raw: string | null): DecisionEvidenceRef | null {
  if (raw === null) return null;
  return DecisionEvidenceRefSchema.parse(JSON.parse(raw));
}

function mapDecision(row: Row): DecisionRecord {
  return DecisionRecordSchema.parse({
    decisionId: str(row, "decision_id"),
    sessionId: str(row, "session_id"),
    seq: num(row, "seq"),
    kind: str(row, "kind"),
    outcome: str(row, "outcome"),
    reversibility: str(row, "reversibility"),
    actorKind: str(row, "actor_kind"),
    title: str(row, "title"),
    rationale: str(row, "rationale"),
    evidenceRef: parseEvidenceRef(nstr(row, "evidence_ref_json")),
    supersedesId: nstr(row, "supersedes_id"),
    headSha: nstr(row, "head_sha"),
    createdAt: num(row, "created_at"),
  });
}

/** Append-only decision store: physically exposes zero update/delete/replace methods. */
export function createDecisionStore(db: SqlDatabaseLike) {
  function getDecision(sessionId: string, decisionId: string): DecisionRecord | null {
    const row = db
      .prepare(`SELECT * FROM belay_decisions WHERE session_id = ? AND decision_id = ?`)
      .get(sessionId, decisionId);
    return row ? mapDecision(row as Row) : null;
  }

  function listDecisions(filter: {
    readonly sessionId: string;
    readonly kind?: DecisionKind;
    readonly outcome?: DecisionOutcome;
    readonly reversibility?: Reversibility;
    readonly onlyActive?: boolean;
    readonly limit?: number;
  }): DecisionRecord[] {
    const clauses = ["session_id = ?"];
    const params: unknown[] = [filter.sessionId];
    if (filter.kind !== undefined) {
      clauses.push("kind = ?");
      params.push(filter.kind);
    }
    if (filter.outcome !== undefined) {
      clauses.push("outcome = ?");
      params.push(filter.outcome);
    }
    if (filter.reversibility !== undefined) {
      clauses.push("reversibility = ?");
      params.push(filter.reversibility);
    }
    if (filter.onlyActive === true) {
      clauses.push(
        `decision_id NOT IN (SELECT supersedes_id FROM belay_decisions WHERE session_id = ? AND supersedes_id IS NOT NULL)`,
      );
      params.push(filter.sessionId);
    }
    const limit = Math.max(1, Math.min(500, Math.trunc(filter.limit ?? 500)));
    const rows = db
      .prepare(
        `SELECT * FROM belay_decisions WHERE ${clauses.join(" AND ")} ORDER BY seq DESC LIMIT ?`,
      )
      .all(...params, limit);
    return (rows as Row[]).map(mapDecision);
  }

  function countDecisions(sessionId: string): number {
    const row = db
      .prepare(`SELECT COUNT(*) AS total FROM belay_decisions WHERE session_id = ?`)
      .get(sessionId) as Row | undefined;
    return row ? num(row, "total") : 0;
  }

  function appendDecision(input: {
    readonly decision: Omit<DecisionRecord, "seq">;
  }): DecisionRecord {
    return runTx(db, () => {
      const existing = listDecisions({
        sessionId: input.decision.sessionId,
        limit: 500,
      });
      const maxRow = db
        .prepare(
          `SELECT COALESCE(MAX(seq), 0) AS max_seq FROM belay_decisions WHERE session_id = ?`,
        )
        .get(input.decision.sessionId) as Row | undefined;
      const nextSeq = num(maxRow ?? {}, "max_seq") + 1;
      const candidate = DecisionRecordSchema.parse({ ...input.decision, seq: nextSeq });
      validateDecisionInsert({ candidate, existing });
      db.prepare(
        `INSERT INTO belay_decisions
           (decision_id, session_id, seq, kind, outcome, reversibility, actor_kind, title, rationale, evidence_ref_json, supersedes_id, head_sha, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        candidate.decisionId,
        candidate.sessionId,
        candidate.seq,
        candidate.kind,
        candidate.outcome,
        candidate.reversibility,
        candidate.actorKind,
        candidate.title,
        candidate.rationale,
        candidate.evidenceRef === null ? null : JSON.stringify(candidate.evidenceRef),
        candidate.supersedesId,
        candidate.headSha,
        candidate.createdAt,
      );
      return candidate;
    });
  }

  return { appendDecision, getDecision, listDecisions, countDecisions };
}

export type DecisionStore = ReturnType<typeof createDecisionStore>;
