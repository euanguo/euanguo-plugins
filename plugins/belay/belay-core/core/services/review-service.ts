import {
  type FindingSeverity,
  type ReviewFindingStatus,
  type ReviewIsolationMode,
  ReviewSubmissionSchema,
} from "../../domain/index.ts";
import type { ReduceRoundResult } from "../../kernel/index.ts";
import type {
  StoredReviewFinding,
  StoredReviewRound,
  StoredReviewSeat,
} from "../ledger/store-review.ts";
import {
  type CoreServiceContext,
  digestFingerprint,
  makePrefixedId,
  requireSession,
  resolveHost,
} from "./context.ts";
import { BelayServiceError, mapHostError } from "./errors.ts";
import {
  buildBlindReviewPrompt,
  finalizeSettledRound,
  type ReviewSeatView,
  rollbackReviewStart,
  settleRoundInTransaction,
  toSeatView,
  verifyInplaceReadonly,
} from "./review-settle-service.ts";

export type { ReviewSeatView } from "./review-settle-service.ts";

export const DEFAULT_RUBRIC_VERSION = "v1-5class";
const DEFAULT_MAX_DISPUTES_PER_SESSION = 3;

export interface ReviewSeatSpec {
  readonly seatKey: string;
  readonly providerId: string;
  readonly model: string;
  readonly reasoningLevel?: string;
}

export interface ReviewServiceDeps extends CoreServiceContext {
  readonly maxDisputesPerSession?: number;
}

export interface ReviewStartInput {
  readonly sessionId: string;
  readonly repoPath: string;
  readonly hostId?: string;
  readonly seats: readonly ReviewSeatSpec[];
  readonly rubric?: string;
  readonly isolationMode?: ReviewIsolationMode;
  readonly softTimeoutMin?: number;
  readonly hardTimeoutMin?: number;
  readonly parentActorId?: string | null;
}

export interface ReviewStartResult {
  readonly round: StoredReviewRound;
  readonly seats: readonly ReviewSeatView[];
}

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
    if (input.rubric !== undefined && input.rubric !== DEFAULT_RUBRIC_VERSION) {
      throw new BelayServiceError(
        "UNSUPPORTED_RUBRIC",
        `Unsupported review rubric "${input.rubric}". Supported: ${DEFAULT_RUBRIC_VERSION}.`,
      );
    }
    if (deps.verifier === undefined) {
      throw new BelayServiceError(
        "NO_SEAT_PROVIDER",
        "VerifierPort is required to start a blind review round.",
      );
    }
    if (input.seats.length === 0) {
      throw new BelayServiceError("INVALID_INPUT", "At least one review seat is required.");
    }
    const seenKeys = new Set<string>();
    for (const seat of input.seats) {
      const key = seat.seatKey.trim();
      if (key.length === 0 || seenKeys.has(key)) {
        throw new BelayServiceError(
          "INVALID_INPUT",
          `Invalid or duplicate seatKey "${seat.seatKey}".`,
        );
      }
      seenKeys.add(key);
    }

    const session = requireSession(deps.stores, {
      sessionId: input.sessionId,
      repoPath: input.repoPath,
    });
    const { hostId, host } = await resolveHost(deps.hostRouter, input.hostId);
    let fingerprint: Awaited<ReturnType<typeof host.captureFingerprint>>;
    try {
      fingerprint = await host.captureFingerprint({ repoPath: input.repoPath });
    } catch (error) {
      throw mapHostError(error);
    }
    const treeFingerprintDigest = digestFingerprint(deps.hash, fingerprint);
    const isolationMode: ReviewIsolationMode = input.isolationMode ?? "snapshot";
    const roundId = makePrefixedId("rvr", deps.hash);

    let snapshotPath: string | null = null;
    let snapshotTreeSha: string | null = null;
    if (isolationMode === "snapshot") {
      let snap: Awaited<ReturnType<typeof host.createReviewSnapshot>>;
      try {
        snap = await host.createReviewSnapshot({
          repoPath: input.repoPath,
          roundId,
          sessionId: session.sessionId,
        });
      } catch (error) {
        throw mapHostError(error);
      }
      snapshotPath = snap.snapshotPath;
      snapshotTreeSha = snap.snapshotTreeSha;
    }

    const now = deps.clock.nowMs();
    const softTimeoutMin = input.softTimeoutMin ?? 10;
    const hardTimeoutMin = input.hardTimeoutMin ?? 30;
    const tokensBySeat = new Map<string, string>();
    const storedSeats: StoredReviewSeat[] = input.seats.map((seat) => {
      const token =
        deps.hash.randomTokenHex !== undefined
          ? deps.hash.randomTokenHex(32)
          : `${deps.hash.sha256Hex(deps.hash.randomId("seat"))}${deps.hash.sha256Hex(deps.hash.randomId("tok"))}`;
      const nonceHash = deps.hash.sha256Hex(token).toLowerCase();
      tokensBySeat.set(seat.seatKey, token);
      return {
        roundId,
        seatKey: seat.seatKey,
        providerId: seat.providerId,
        model: seat.model,
        status: "running",
        actorId: null,
        nonceHash,
        verdict: null,
        summary: null,
        findings: [],
        closures: [],
        submittedAt: null,
        updatedAt: now,
      };
    });

    const round: StoredReviewRound = {
      roundId,
      sessionId: session.sessionId,
      repoPath: session.repoPath,
      status: "running",
      isolationMode,
      snapshotPath,
      snapshotTreeSha,
      headSha: fingerprint.headSha,
      treeFingerprintDigest,
      requiredSeats: input.seats.map((seat) => seat.seatKey),
      rubricVersion: DEFAULT_RUBRIC_VERSION,
      softTimeoutMin,
      hardTimeoutMin,
      summary: null,
      createdAt: now,
      finishedAt: null,
      updatedAt: now,
    };

    try {
      deps.stores.review.createRoundWithSeats(round, storedSeats);
    } catch (error) {
      if (snapshotPath !== null) {
        try {
          await host.cleanupReviewSnapshot({
            repoPath: session.repoPath,
            snapshotPath,
            sessionId: session.sessionId,
            roundId,
            deleteRef: true,
          });
        } catch {
          /* preserve original persistence error */
        }
      }
      throw error;
    }

    const spawnedActorIds: string[] = [];
    const targetPath = snapshotPath ?? input.repoPath;
    try {
      for (const spec of input.seats) {
        const token = tokensBySeat.get(spec.seatKey);
        if (token === undefined) {
          throw new BelayServiceError(
            "SEAT_SPAWN_FAILED",
            `Missing token for seat "${spec.seatKey}".`,
          );
        }
        const prompt = buildBlindReviewPrompt({
          roundId,
          seatKey: spec.seatKey,
          targetPath,
          isolationMode,
        });
        const spawned = await deps.verifier.spawnSeat({
          sessionId: session.sessionId,
          roundId,
          seatKey: spec.seatKey,
          fence: 1,
          hostId,
          repoPath: targetPath,
          title: `Review ${roundId} [${spec.seatKey}]`,
          parentActorId: input.parentActorId ?? null,
          providerId: spec.providerId,
          model: spec.model,
          ...(spec.reasoningLevel !== undefined ? { reasoningLevel: spec.reasoningLevel } : {}),
          prompt,
          nonce: token,
        });
        spawnedActorIds.push(spawned.actorId);
        deps.stores.review.updateSeatActor(
          roundId,
          spec.seatKey,
          spawned.actorId,
          deps.clock.nowMs(),
        );
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await rollbackReviewStart(deps, {
        roundId,
        repoPath: session.repoPath,
        sessionId: session.sessionId,
        snapshotPath,
        spawnedActorIds,
        hostId,
        reason: `spawn_failed: ${message}`,
      });
      throw new BelayServiceError("SEAT_SPAWN_FAILED", `Failed to spawn review seat: ${message}`);
    }

    const finalSeats = deps.stores.review.listSeats(roundId).map(toSeatView);
    return { round, seats: finalSeats };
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
    await verifyInplaceReadonly(deps, round, input.hostId);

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
