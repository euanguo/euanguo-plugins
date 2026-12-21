import {
  type FindingSeverity,
  type LensTag,
  type ReviewFindingStatus,
  ReviewSubmissionSchema,
} from "../../domain/index.ts";
import type { ReduceRoundResult } from "../../kernel/index.ts";
import type { StoredReviewFinding, StoredReviewRound } from "../ledger/store-review.ts";
import { requireSession, resolveHost } from "./context.ts";
import { BelayServiceError } from "./errors.ts";
import { verifyDisproveSubmissionBeforeSettle } from "./review-disprove-guards.ts";
import {
  launchReviewRound,
  type ReviewServiceDeps,
  type ReviewStartInput,
  type ReviewStartResult,
} from "./review-launch.ts";
import {
  finalizeSettledRound,
  type ReviewSeatView,
  settleRoundInTransaction,
  toSeatView,
  verifyInplaceReadonly,
} from "./review-settle-service.ts";

export type {
  ReviewSeatSpec,
  ReviewServiceDeps,
  ReviewStartInput,
  ReviewStartResult,
} from "./review-launch.ts";
export {
  DEFAULT_RUBRIC_VERSION,
  UNTRUSTED_INSTRUCTIONS_WARNING_PREFIX,
} from "./review-launch.ts";
export type { ReviewSeatView } from "./review-settle-service.ts";

const DEFAULT_MAX_DISPUTES_PER_SESSION = 3;

export interface ReviewSubmitSeatInput {
  readonly token: string;
  readonly submission: unknown;
  readonly hostId?: string;
}

export interface ReviewSubmitSeatResult {
  readonly round: StoredReviewRound;
  readonly seat: ReviewSeatView;
  readonly reduced: ReduceRoundResult;
  readonly warnings: readonly string[];
}

export interface ReviewStatusInput {
  readonly sessionId: string;
  readonly roundId?: string;
}

export interface ReviewCancelInput {
  readonly sessionId: string;
  readonly roundId: string;
  readonly hostId?: string;
  readonly reason?: string;
}

export interface ReviewFindingsInput {
  readonly sessionId: string;
  readonly status?: ReviewFindingStatus;
  readonly severity?: FindingSeverity;
  readonly findingKey?: string;
  readonly lens?: LensTag;
  readonly limit?: number;
}

export interface ReviewDisputeInput {
  readonly sessionId: string;
  readonly findingKey: string;
  readonly reason: string;
}

export function createReviewService(deps: ReviewServiceDeps) {
  const maxDisputes = deps.maxDisputesPerSession ?? DEFAULT_MAX_DISPUTES_PER_SESSION;

  async function start(input: ReviewStartInput): Promise<ReviewStartResult> {
    return launchReviewRound(deps, input);
  }

  async function submitSeat(input: ReviewSubmitSeatInput): Promise<ReviewSubmitSeatResult> {
    const parsed = ReviewSubmissionSchema.safeParse(input.submission);
    if (!parsed.success) {
      throw new BelayServiceError(
        "INVALID_INPUT",
        parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; "),
      );
    }
    if (typeof input.token !== "string" || input.token.trim().length === 0) {
      throw new BelayServiceError("INVALID_SEAT_TOKEN", "Seat token is missing or invalid.");
    }
    const submission = parsed.data;
    const nonceHash = deps.hash.sha256Hex(input.token).toLowerCase();
    const matched = deps.stores.review.findRunningSeatByNonceHash(nonceHash);
    if (
      matched === null ||
      matched.roundId !== submission.roundId ||
      matched.seatKey !== submission.seatKey
    ) {
      throw new BelayServiceError(
        "INVALID_SEAT_TOKEN",
        "Seat token does not match an active review seat.",
      );
    }
    const round = deps.stores.review.getRound(matched.roundId);
    if (round === null || round.status !== "running") {
      throw new BelayServiceError(
        "SEAT_NOT_RUNNING",
        `Review round "${matched.roundId}" is no longer running.`,
      );
    }
    if (round.mode === "disprove") {
      await verifyDisproveSubmissionBeforeSettle(deps, {
        round,
        submission,
        ...(input.hostId !== undefined ? { preferredHostId: input.hostId } : {}),
      });
    } else {
      await verifyInplaceReadonly(deps, round, input.hostId);
    }

    const now = deps.clock.nowMs();
    let settledOutcome: { readonly reduced: ReduceRoundResult; readonly settled: boolean } | null =
      null;
    const consumed = deps.stores.review.consumeSeatNonceAndSubmit({
      roundId: submission.roundId,
      seatKey: submission.seatKey,
      nonceHash,
      verdict: submission.verdict,
      summary: submission.summary,
      findings: submission.findings,
      closures: submission.closures,
      disproofs: submission.disproofs,
      submittedAt: now,
      afterConsume: () => {
        settledOutcome = settleRoundInTransaction(deps, round, now);
      },
    });
    if (!consumed || settledOutcome === null) {
      throw new BelayServiceError(
        "SEAT_NOT_RUNNING",
        `Seat "${submission.seatKey}" in round "${submission.roundId}" is no longer running.`,
      );
    }

    const outcome = settledOutcome as {
      readonly reduced: ReduceRoundResult;
      readonly settled: boolean;
    };
    const warnings = outcome.settled ? await finalizeSettledRound(deps, round, input.hostId) : [];
    const updatedRound = deps.stores.review.getRound(round.roundId) ?? round;
    const updatedSeat = deps.stores.review.getSeat(submission.roundId, submission.seatKey);
    if (updatedSeat === null) {
      throw new BelayServiceError("ROUND_NOT_FOUND", "Seat disappeared after submission.");
    }
    return {
      round: updatedRound,
      seat: toSeatView(updatedSeat),
      reduced: outcome.reduced,
      warnings,
    };
  }

  function status(input: ReviewStatusInput): {
    readonly round: StoredReviewRound;
    readonly seats: readonly ReviewSeatView[];
  } {
    requireSession(deps.stores, { sessionId: input.sessionId });
    const round =
      input.roundId !== undefined
        ? deps.stores.review.getRound(input.roundId)
        : deps.stores.review.getLatestRound(input.sessionId);
    if (round === null || round.sessionId !== input.sessionId) {
      throw new BelayServiceError(
        "ROUND_NOT_FOUND",
        `Review round "${input.roundId ?? "latest"}" not found for session "${input.sessionId}".`,
      );
    }
    return {
      round,
      seats: deps.stores.review.listSeats(round.roundId).map(toSeatView),
    };
  }

  async function cancel(input: ReviewCancelInput): Promise<{
    readonly round: StoredReviewRound;
    readonly cancelledActors: readonly string[];
    readonly warnings: readonly string[];
  }> {
    requireSession(deps.stores, { sessionId: input.sessionId });
    const round = deps.stores.review.getRound(input.roundId);
    if (round === null || round.sessionId !== input.sessionId) {
      throw new BelayServiceError(
        "ROUND_NOT_FOUND",
        `Review round "${input.roundId}" not found for session "${input.sessionId}".`,
      );
    }
    const cancelled = deps.stores.review.cancelRoundAndSeats(
      round.roundId,
      input.reason ?? "cancelled",
      deps.clock.nowMs(),
    );
    const warnings: string[] = [];
    if (deps.verifier !== undefined) {
      for (const actorId of cancelled.actorIds) {
        try {
          await deps.verifier.stop(actorId);
        } catch (error) {
          warnings.push(
            `Failed to stop actor "${actorId}": ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    }
    if (round.snapshotPath !== null) {
      try {
        const { host } = await resolveHost(deps.hostRouter, input.hostId);
        await host.cleanupReviewSnapshot({
          repoPath: round.repoPath,
          snapshotPath: round.snapshotPath,
          sessionId: round.sessionId,
          roundId: round.roundId,
          deleteRef: true,
        });
      } catch (error) {
        warnings.push(
          `Failed to cleanup snapshot "${round.snapshotPath}": ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    const updated = deps.stores.review.getRound(round.roundId) ?? round;
    return { round: updated, cancelledActors: cancelled.actorIds, warnings };
  }

  function findings(input: ReviewFindingsInput): StoredReviewFinding[] {
    requireSession(deps.stores, { sessionId: input.sessionId });
    return deps.stores.review.listFindings(input);
  }

  function dispute(input: ReviewDisputeInput): StoredReviewFinding {
    requireSession(deps.stores, { sessionId: input.sessionId });
    const reason = input.reason.trim();
    if (reason.length < 8) {
      throw new BelayServiceError(
        "INVALID_INPUT",
        "Dispute reason must be at least 8 non-whitespace characters.",
      );
    }
    const res = deps.stores.review.disputeFinding({
      sessionId: input.sessionId,
      findingKey: input.findingKey,
      reason,
      maxDisputes,
      nowMs: deps.clock.nowMs(),
    });
    if (!res.ok) {
      if (res.reason === "not_found") {
        throw new BelayServiceError(
          "FINDING_NOT_FOUND",
          `Finding "${input.findingKey}" not found in session "${input.sessionId}".`,
        );
      }
      if (res.reason === "already_closed") {
        throw new BelayServiceError(
          "DISPUTE_INVALID_STATE",
          `Finding "${input.findingKey}" is already closed and cannot be disputed.`,
        );
      }
      throw new BelayServiceError(
        "DISPUTE_LIMIT_REACHED",
        `Session "${input.sessionId}" reached dispute limit (${maxDisputes}).`,
      );
    }
    return res.finding;
  }

  return { start, submitSeat, status, cancel, findings, dispute };
}

export type ReviewService = ReturnType<typeof createReviewService>;
