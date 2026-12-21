import type {
  ReviewClosure,
  ReviewDisproofSubmission,
  ReviewRoundStatus,
  ReviewSeatStatus,
  ReviewSubmittedFinding,
} from "../../domain/index.ts";
import {
  DEFAULT_LENS_TAG,
  GuidanceTrustSchema,
  LensTagSchema,
  MinBlockingSeveritySchema,
  ReviewRoundModeSchema,
  ReviewRoundRecordSchema,
  ReviewSeatRecordSchema,
  Sha256HexSchema,
  StoredReviewDiffScopeSchema,
} from "../../domain/index.ts";
import type { SqlDatabaseLike } from "../../ports/index.ts";
import { BelayServiceError } from "../services/errors.ts";
import { nstr, type Row, runTx } from "./row-helpers.ts";
import { createFindingsStore } from "./store-findings.ts";
import {
  mapRound,
  mapSeat,
  normalizeNonceHash,
  type StoredReviewRound,
  type StoredReviewSeat,
} from "./store-review-mappers.ts";

export type { DisputeFindingResult, StoredReviewFinding } from "./store-findings.ts";
export type { StoredReviewRound, StoredReviewSeat } from "./store-review-mappers.ts";

export interface ConsumeSeatNonceInput {
  readonly roundId: string;
  readonly seatKey: string;
  readonly nonceHash: string;
  readonly verdict: "pass" | "fail";
  readonly summary: string;
  readonly findings: readonly ReviewSubmittedFinding[];
  readonly closures: readonly ReviewClosure[];
  readonly disproofs?: readonly ReviewDisproofSubmission[];
  readonly submittedAt: number;
  readonly afterConsume?: () => void;
}

/** Pure driver-agnostic store for blind review rounds, hashed seat tokens, and findings. */
export function createReviewStore(db: SqlDatabaseLike) {
  const findingsStore = createFindingsStore(db);

  function releaseDisproveAttempts(sessionId: string, findingKeys: readonly string[]): void {
    if (findingKeys.length === 0) return;
    runTx(db, () => {
      const release = db.prepare(
        `UPDATE belay_findings
         SET disprove_attempts = MAX(0, disprove_attempts - 1)
         WHERE session_id = ? AND finding_key = ?`,
      );
      for (const findingKey of findingKeys) {
        release.run(sessionId, findingKey);
      }
    });
  }

  function createRoundWithSeats(
    round: StoredReviewRound,
    seats: readonly StoredReviewSeat[],
    options?: { readonly maxDisproveRoundsPerFinding?: number },
  ): void {
    const mode = ReviewRoundModeSchema.parse(round.mode ?? "review");
    const targetFindingKeys = [...(round.targetFindingKeys ?? [])];
    const validRound = ReviewRoundRecordSchema.parse({
      roundId: round.roundId,
      sessionId: round.sessionId,
      status: round.status,
      isolationMode: round.isolationMode,
      snapshotPath: round.snapshotPath,
      snapshotTreeSha: round.snapshotTreeSha,
      headSha: round.headSha,
      requiredSeats: round.requiredSeats,
      intent: round.intent ?? null,
      mode,
      targetFindingKeys,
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
        vendorFamily: seat.vendorFamily,
        lens: LensTagSchema.parse(seat.lens ?? DEFAULT_LENS_TAG),
        guidanceTrust: GuidanceTrustSchema.parse(seat.guidanceTrust ?? "trusted"),
        instructionsDigest: seat.instructionsDigest ?? null,
        skillNames: [...(seat.skillNames ?? [])],
        status: seat.status,
        nonceHash: normalizedHash,
        verdict: seat.verdict,
        summary: seat.summary,
        disproofs: [...(seat.disproofs ?? [])],
        submittedAt: seat.submittedAt,
      });
      return { ...seat, ...validSeat };
    });

    runTx(db, () => {
      db.prepare(
        `INSERT INTO belay_review_rounds
           (round_id, session_id, repo_path, status, isolation_mode, snapshot_path, snapshot_tree_sha, head_sha, tree_fingerprint_digest, tree_content_digest, min_blocking_severity, mode, diff_scope, target_finding_keys_json, allow_auto_close_disproved_p1, required_seats_json, intent, rubric_version, soft_timeout_min, hard_timeout_min, summary, notified_at, terminal_handled_at, created_at, settled_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
        round.treeContentDigest === null ? null : normalizeNonceHash(round.treeContentDigest),
        MinBlockingSeveritySchema.parse(round.minBlockingSeverity),
        mode,
        StoredReviewDiffScopeSchema.parse(round.diffScope ?? "wave"),
        targetFindingKeys.length > 0 ? JSON.stringify(targetFindingKeys) : null,
        round.allowAutoCloseDisprovedP1 === true ? 1 : 0,
        JSON.stringify(validRound.requiredSeats),
        validRound.intent ?? null,
        round.rubricVersion,
        round.softTimeoutMin,
        round.hardTimeoutMin,
        validRound.summary,
        round.notifiedAt ?? null,
        round.terminalHandledAt ?? null,
        validRound.createdAt,
        validRound.finishedAt,
        round.updatedAt,
      );
      const insertSeat = db.prepare(
        `INSERT INTO belay_review_seats
           (round_id, seat_key, status, actor_id, provider_id, model, vendor_family, lens, guidance_trust, instructions_digest, skill_names_json, nonce_hash, verdict, summary, findings_json, closures_json, disproofs_json, submitted_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const seat of validatedSeats) {
        insertSeat.run(
          seat.roundId,
          seat.seatKey,
          seat.status,
          seat.actorId,
          seat.providerId,
          seat.model,
          seat.vendorFamily ?? null,
          seat.lens ?? DEFAULT_LENS_TAG,
          seat.guidanceTrust ?? "trusted",
          seat.instructionsDigest ?? null,
          seat.skillNames !== undefined && seat.skillNames.length > 0
            ? JSON.stringify(seat.skillNames)
            : null,
          seat.nonceHash,
          seat.verdict,
          seat.summary,
          seat.findings.length > 0 ? JSON.stringify(seat.findings) : null,
          seat.closures.length > 0 ? JSON.stringify(seat.closures) : null,
          seat.disproofs !== undefined && seat.disproofs.length > 0
            ? JSON.stringify(seat.disproofs)
            : null,
          seat.submittedAt,
          seat.updatedAt,
        );
      }
      if (mode === "disprove") {
        const limit = options?.maxDisproveRoundsPerFinding ?? 1;
        const increment = db.prepare(
          `UPDATE belay_findings
           SET disprove_attempts = disprove_attempts + 1
           WHERE session_id = ? AND finding_key = ? AND disprove_attempts < ?`,
        );
        for (const findingKey of targetFindingKeys) {
          const res = increment.run(validRound.sessionId, findingKey, limit);
          if (Number(res.changes) !== 1) {
            throw new BelayServiceError(
              "DISPROVE_LIMIT_REACHED",
              `Finding "${findingKey}" reached maxDisproveRoundsPerFinding (${limit}).`,
            );
          }
        }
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

  /** All still-running review rounds (oldest first) for startup reconciliation. */
  function listRunningRounds(): StoredReviewRound[] {
    const rows = db
      .prepare(
        `SELECT * FROM belay_review_rounds WHERE status = 'running' ORDER BY created_at ASC, rowid ASC`,
      )
      .all();
    return (rows as Row[]).map(mapRound);
  }

  /** Atomically claims terminal review side-effects exactly once per round. */
  function claimReviewRoundTerminalHandled(roundId: string, nowMs: number): boolean {
    const res = db
      .prepare(
        `UPDATE belay_review_rounds SET terminal_handled_at = ?
         WHERE round_id = ? AND terminal_handled_at IS NULL`,
      )
      .run(nowMs, roundId);
    return Number(res.changes) > 0;
  }

  /** Atomically claims the review settle-notification lock (`notified_at IS NULL`). */
  function markReviewRoundNotified(roundId: string, nowMs: number): boolean {
    const res = db
      .prepare(
        `UPDATE belay_review_rounds SET notified_at = ?
         WHERE round_id = ? AND notified_at IS NULL`,
      )
      .run(nowMs, roundId);
    return Number(res.changes) > 0;
  }

  /** Releases a claimed review notification lock so a later reconcile pass can retry. */
  function releaseReviewRoundNotified(roundId: string, expectedNotifiedAt: number): boolean {
    const res = db
      .prepare(
        `UPDATE belay_review_rounds SET notified_at = NULL
         WHERE round_id = ? AND notified_at = ?`,
      )
      .run(roundId, expectedNotifiedAt);
    return Number(res.changes) > 0;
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
               findings_json = ?, closures_json = ?, disproofs_json = ?, submitted_at = ?, updated_at = ?
           WHERE round_id = ? AND seat_key = ? AND status = 'running' AND nonce_hash = ?`,
        )
        .run(
          input.verdict,
          input.summary,
          JSON.stringify(input.findings),
          JSON.stringify(input.closures),
          input.disproofs !== undefined && input.disproofs.length > 0
            ? JSON.stringify(input.disproofs)
            : null,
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
    releaseDisproveAttempts,
    getRound,
    getLatestRound,
    listRounds,
    listRunningRounds,
    claimReviewRoundTerminalHandled,
    markReviewRoundNotified,
    releaseReviewRoundNotified,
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
