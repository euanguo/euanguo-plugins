import type {
  ReviewClosure,
  ReviewRoundRecord,
  ReviewRoundStatus,
  ReviewSeatRecord,
  ReviewSeatStatus,
  ReviewSubmittedFinding,
} from "../../domain/index.ts";
import {
  ReviewClosureSchema,
  ReviewRoundRecordSchema,
  ReviewSeatRecordSchema,
  ReviewSubmittedFindingSchema,
  Sha256HexSchema,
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
import { createFindingsStore } from "./store-findings.ts";

export type { DisputeFindingResult, StoredReviewFinding } from "./store-findings.ts";

export interface StoredReviewRound extends ReviewRoundRecord {
  readonly repoPath: string;
  readonly treeFingerprintDigest: string | null;
  readonly rubricVersion: string;
  readonly softTimeoutMin: number;
  readonly hardTimeoutMin: number;
  readonly updatedAt: number;
}

export interface StoredReviewSeat extends ReviewSeatRecord {
  readonly actorId: string | null;
  readonly findings: readonly ReviewSubmittedFinding[];
  readonly closures: readonly ReviewClosure[];
  readonly updatedAt: number;
}

export interface ConsumeSeatNonceInput {
  readonly roundId: string;
  readonly seatKey: string;
  readonly nonceHash: string;
  readonly verdict: "pass" | "fail";
  readonly summary: string;
  readonly findings: readonly ReviewSubmittedFinding[];
  readonly closures: readonly ReviewClosure[];
  readonly submittedAt: number;
  readonly afterConsume?: () => void;
}

function normalizeNonceHash(raw: string): string {
  return Sha256HexSchema.parse(raw).toLowerCase();
}

function mapRound(row: Row): StoredReviewRound {
  const base = ReviewRoundRecordSchema.parse({
    roundId: str(row, "round_id"),
    sessionId: str(row, "session_id"),
    status: str(row, "status"),
    isolationMode: str(row, "isolation_mode"),
    snapshotPath: nstr(row, "snapshot_path"),
    snapshotTreeSha: nstr(row, "snapshot_tree_sha"),
    headSha: nstr(row, "head_sha"),
    requiredSeats: parseJsonStringArray(str(row, "required_seats_json")),
    summary: nstr(row, "summary"),
    createdAt: num(row, "created_at"),
    finishedAt: nnum(row, "settled_at"),
  });
  return {
    ...base,
    repoPath: str(row, "repo_path"),
    treeFingerprintDigest: nstr(row, "tree_fingerprint_digest"),
    rubricVersion: str(row, "rubric_version"),
    softTimeoutMin: num(row, "soft_timeout_min"),
    hardTimeoutMin: num(row, "hard_timeout_min"),
    updatedAt: num(row, "updated_at"),
  };
}

function mapSeat(row: Row): StoredReviewSeat {
  const base = ReviewSeatRecordSchema.parse({
    roundId: str(row, "round_id"),
    seatKey: str(row, "seat_key"),
    providerId: str(row, "provider_id"),
    model: str(row, "model"),
    status: str(row, "status"),
    nonceHash: nstr(row, "nonce_hash"),
    verdict: nstr(row, "verdict"),
    summary: nstr(row, "summary"),
    submittedAt: nnum(row, "submitted_at"),
  });
  const findingsRaw = nstr(row, "findings_json");
  const closuresRaw = nstr(row, "closures_json");
  return {
    ...base,
    actorId: nstr(row, "actor_id"),
    findings:
      findingsRaw === null
        ? []
        : parseJsonArray(findingsRaw).map((item) => ReviewSubmittedFindingSchema.parse(item)),
    closures:
      closuresRaw === null
        ? []
        : parseJsonArray(closuresRaw).map((item) => ReviewClosureSchema.parse(item)),
    updatedAt: num(row, "updated_at"),
  };
}

/** Pure driver-agnostic store for blind review rounds, hashed seat tokens, and findings. */
export function createReviewStore(db: SqlDatabaseLike) {
  const findingsStore = createFindingsStore(db);

  function createRoundWithSeats(
    round: StoredReviewRound,
    seats: readonly StoredReviewSeat[],
  ): void {
    const validRound = ReviewRoundRecordSchema.parse({
      roundId: round.roundId,
      sessionId: round.sessionId,
      status: round.status,
      isolationMode: round.isolationMode,
      snapshotPath: round.snapshotPath,
      snapshotTreeSha: round.snapshotTreeSha,
      headSha: round.headSha,
      requiredSeats: round.requiredSeats,
      summary: round.summary,
      createdAt: round.createdAt,
      finishedAt: round.finishedAt,
    });
    const validatedSeats = seats.map((seat) => {
      const normalizedHash = seat.nonceHash === null ? null : normalizeNonceHash(seat.nonceHash);
      const validSeat = ReviewSeatRecordSchema.parse({
        roundId: seat.roundId,
        seatKey: seat.seatKey,
        providerId: seat.providerId,
        model: seat.model,
        status: seat.status,
        nonceHash: normalizedHash,
        verdict: seat.verdict,
        summary: seat.summary,
        submittedAt: seat.submittedAt,
      });
      return { ...seat, ...validSeat };
    });

    runTx(db, () => {
      db.prepare(
        `INSERT INTO belay_review_rounds
           (round_id, session_id, repo_path, status, isolation_mode, snapshot_path, snapshot_tree_sha, head_sha, tree_fingerprint_digest, required_seats_json, rubric_version, soft_timeout_min, hard_timeout_min, summary, created_at, settled_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        validRound.roundId,
        validRound.sessionId,
        round.repoPath,
        validRound.status,
        validRound.isolationMode,
        validRound.snapshotPath,
        validRound.snapshotTreeSha,
        validRound.headSha,
        round.treeFingerprintDigest === null
          ? null
          : normalizeNonceHash(round.treeFingerprintDigest),
        JSON.stringify(validRound.requiredSeats),
        round.rubricVersion,
        round.softTimeoutMin,
        round.hardTimeoutMin,
        validRound.summary,
        validRound.createdAt,
        validRound.finishedAt,
        round.updatedAt,
      );
      const insertSeat = db.prepare(
        `INSERT INTO belay_review_seats
           (round_id, seat_key, status, actor_id, provider_id, model, nonce_hash, verdict, summary, findings_json, closures_json, submitted_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const seat of validatedSeats) {
        insertSeat.run(
          seat.roundId,
          seat.seatKey,
          seat.status,
          seat.actorId,
          seat.providerId,
          seat.model,
          seat.nonceHash,
          seat.verdict,
          seat.summary,
          seat.findings.length > 0 ? JSON.stringify(seat.findings) : null,
          seat.closures.length > 0 ? JSON.stringify(seat.closures) : null,
          seat.submittedAt,
          seat.updatedAt,
        );
      }
    });
  }

  function getRound(roundId: string): StoredReviewRound | null {
    const row = db.prepare(`SELECT * FROM belay_review_rounds WHERE round_id = ?`).get(roundId);
    return row ? mapRound(row as Row) : null;
  }

  function getLatestRound(sessionId: string): StoredReviewRound | null {
    const row = db
      .prepare(
        `SELECT * FROM belay_review_rounds WHERE session_id = ? ORDER BY created_at DESC LIMIT 1`,
      )
      .get(sessionId);
    return row ? mapRound(row as Row) : null;
  }

  function listRounds(sessionId: string, status?: ReviewRoundStatus): StoredReviewRound[] {
    const sql =
      status !== undefined
        ? `SELECT * FROM belay_review_rounds WHERE session_id = ? AND status = ? ORDER BY created_at DESC`
        : `SELECT * FROM belay_review_rounds WHERE session_id = ? ORDER BY created_at DESC`;
    const rows =
      status !== undefined
        ? db.prepare(sql).all(sessionId, status)
        : db.prepare(sql).all(sessionId);
    return (rows as Row[]).map(mapRound);
  }

  function updateRoundStatus(input: {
    readonly roundId: string;
    readonly status: ReviewRoundStatus;
    readonly summary?: string | null;
    readonly settledAt?: number | null;
    readonly updatedAt: number;
  }): boolean {
    const res = db
      .prepare(
        `UPDATE belay_review_rounds
         SET status = ?, summary = COALESCE(?, summary), settled_at = COALESCE(?, settled_at), updated_at = ?
         WHERE round_id = ?`,
      )
      .run(
        input.status,
        input.summary ?? null,
        input.settledAt ?? null,
        input.updatedAt,
        input.roundId,
      );
    return Number(res.changes) > 0;
  }

  function listSeats(roundId: string): StoredReviewSeat[] {
    const rows = db
      .prepare(`SELECT * FROM belay_review_seats WHERE round_id = ? ORDER BY seat_key ASC`)
      .all(roundId);
    return (rows as Row[]).map(mapSeat);
  }

  function getSeat(roundId: string, seatKey: string): StoredReviewSeat | null {
    const row = db
      .prepare(`SELECT * FROM belay_review_seats WHERE round_id = ? AND seat_key = ?`)
      .get(roundId, seatKey);
    return row ? mapSeat(row as Row) : null;
  }

  function updateSeatActor(
    roundId: string,
    seatKey: string,
    actorId: string,
    updatedAt: number,
  ): boolean {
    const res = db
      .prepare(
        `UPDATE belay_review_seats SET actor_id = ?, updated_at = ? WHERE round_id = ? AND seat_key = ?`,
      )
      .run(actorId, updatedAt, roundId, seatKey);
    return Number(res.changes) > 0;
  }

  function updateSeatStatus(input: {
    readonly roundId: string;
    readonly seatKey: string;
    readonly status: ReviewSeatStatus;
    readonly summary?: string | null;
    readonly clearNonce?: boolean;
    readonly updatedAt: number;
  }): boolean {
    const sql =
      input.clearNonce === true
        ? `UPDATE belay_review_seats SET status = ?, summary = COALESCE(?, summary), nonce_hash = NULL, updated_at = ? WHERE round_id = ? AND seat_key = ?`
        : `UPDATE belay_review_seats SET status = ?, summary = COALESCE(?, summary), updated_at = ? WHERE round_id = ? AND seat_key = ?`;
    const res = db
      .prepare(sql)
      .run(input.status, input.summary ?? null, input.updatedAt, input.roundId, input.seatKey);
    return Number(res.changes) > 0;
  }

  function cancelRoundAndSeats(
    roundId: string,
    summary: string | null,
    nowMs: number,
  ): { readonly roundCancelled: boolean; readonly actorIds: readonly string[] } {
    return runTx(db, () => {
      const seatRows = db
        .prepare(
          `SELECT actor_id FROM belay_review_seats WHERE round_id = ? AND status = 'running' AND actor_id IS NOT NULL`,
        )
        .all(roundId) as Row[];
      const actorIds = seatRows
        .map((row) => nstr(row, "actor_id"))
        .filter((id): id is string => id !== null && id.length > 0);
      db.prepare(
        `UPDATE belay_review_seats SET status = 'cancelled', nonce_hash = NULL, updated_at = ? WHERE round_id = ? AND status = 'running'`,
      ).run(nowMs, roundId);
      const res = db
        .prepare(
          `UPDATE belay_review_rounds
           SET status = 'cancelled', summary = COALESCE(?, summary), settled_at = COALESCE(settled_at, ?), updated_at = ?
           WHERE round_id = ? AND status = 'running'`,
        )
        .run(summary, nowMs, nowMs, roundId);
      return { roundCancelled: Number(res.changes) > 0, actorIds };
    });
  }

  function failRoundAndClearNonces(roundId: string, summary: string, nowMs: number): boolean {
    return runTx(db, () => {
      db.prepare(
        `UPDATE belay_review_seats SET status = 'failed', nonce_hash = NULL, updated_at = ?
         WHERE round_id = ? AND status = 'running'`,
      ).run(nowMs, roundId);
      const res = db
        .prepare(
          `UPDATE belay_review_rounds
           SET status = 'failed', summary = ?, settled_at = COALESCE(settled_at, ?), updated_at = ?
           WHERE round_id = ? AND status = 'running'`,
        )
        .run(summary, nowMs, nowMs, roundId);
      return Number(res.changes) > 0;
    });
  }

  function findRunningSeatByNonceHash(nonceHash: string): StoredReviewSeat | null {
    const parsed = Sha256HexSchema.safeParse(nonceHash);
    if (!parsed.success) return null;
    const row = db
      .prepare(`SELECT * FROM belay_review_seats WHERE nonce_hash = ? AND status = 'running'`)
      .get(parsed.data.toLowerCase());
    return row ? mapSeat(row as Row) : null;
  }

  /**
   * Atomically verifies `status = 'running' AND nonce_hash = ?`, clears `nonce_hash = NULL`,
   * marks the seat `submitted`, stores the raw submission payload, and runs optional
   * reduction/settlement writes inside the same SQLite transaction.
   */
  function consumeSeatNonceAndSubmit(input: ConsumeSeatNonceInput): boolean {
    const parsedHash = Sha256HexSchema.safeParse(input.nonceHash);
    if (!parsedHash.success) return false;
    const hashLower = parsedHash.data.toLowerCase();
    return runTx(db, () => {
      const res = db
        .prepare(
          `UPDATE belay_review_seats
           SET status = 'submitted', nonce_hash = NULL, verdict = ?, summary = ?,
               findings_json = ?, closures_json = ?, submitted_at = ?, updated_at = ?
           WHERE round_id = ? AND seat_key = ? AND status = 'running' AND nonce_hash = ?`,
        )
        .run(
          input.verdict,
          input.summary,
          JSON.stringify(input.findings),
          JSON.stringify(input.closures),
          input.submittedAt,
          input.submittedAt,
          input.roundId,
          input.seatKey,
          hashLower,
        );
      if (Number(res.changes) !== 1) return false;
      input.afterConsume?.();
      return true;
    });
  }

  return {
    createRoundWithSeats,
    getRound,
    getLatestRound,
    listRounds,
    updateRoundStatus,
    listSeats,
    getSeat,
    updateSeatActor,
    updateSeatStatus,
    cancelRoundAndSeats,
    failRoundAndClearNonces,
    findRunningSeatByNonceHash,
    consumeSeatNonceAndSubmit,
    ...findingsStore,
  };
}

export type ReviewStore = ReturnType<typeof createReviewStore>;
