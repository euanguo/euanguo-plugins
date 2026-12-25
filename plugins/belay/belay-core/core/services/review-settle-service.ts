import {
  DEFAULT_LENS_TAG,
  type GuidanceTrust,
  type LensTag,
  type ReviewIsolationMode,
  type ReviewSeatStatus,
} from "../../domain/index.ts";
import {
  matchesStrictFindingIdentity,
  type ReduceRoundResult,
  reduceDisproveRound,
  reduceReviewRound,
  resolveSeatIdentity,
} from "../../kernel/index.ts";
import type {
  StoredReviewFinding,
  StoredReviewRound,
  StoredReviewSeat,
} from "../ledger/store-review.ts";
import { type CoreServiceContext, digestFingerprint, resolveHost } from "./context.ts";
import { BelayServiceError } from "./errors.ts";
import {
  type DisproveSeatIdentity,
  type DisproveStartSeatInput,
  type DisproveTargetOrigin,
  validateDisproveRoundStart,
} from "./review-disprove-guards.ts";
import type { DisprovePromptTarget } from "./review-prompt-builder.ts";

export interface ReviewSeatView {
  readonly roundId: string;
  readonly seatKey: string;
  readonly status: StoredReviewSeat["status"];
  readonly actorId: string | null;
  readonly providerId: string;
  readonly model: string;
  readonly vendorFamily: string | null;
  readonly lens: LensTag;
  readonly guidanceTrust: GuidanceTrust;
  readonly instructionsDigest: string | null;
  readonly skillNames: readonly string[];
  readonly hasActiveToken: boolean;
  readonly verdict: "pass" | "fail" | null;
  readonly summary: string | null;
  readonly submittedAt: number | null;
}

export function toSeatView(seat: StoredReviewSeat): ReviewSeatView {
  return {
    roundId: seat.roundId,
    seatKey: seat.seatKey,
    status: seat.status,
    actorId: seat.actorId,
    providerId: seat.providerId,
    model: seat.model,
    vendorFamily: seat.vendorFamily,
    lens: seat.lens ?? DEFAULT_LENS_TAG,
    guidanceTrust: seat.guidanceTrust ?? "trusted",
    instructionsDigest: seat.instructionsDigest ?? null,
    skillNames: [...(seat.skillNames ?? [])],
    hasActiveToken: seat.nonceHash !== null,
    verdict: seat.verdict,
    summary: seat.summary,
    submittedAt: seat.submittedAt,
  };
}

export async function rollbackReviewStart(
  ctx: CoreServiceContext,
  input: {
    readonly roundId: string;
    readonly repoPath: string;
    readonly sessionId: string;
    readonly snapshotPath: string | null;
    readonly spawnedActorIds: readonly string[];
    readonly hostId: string;
    readonly reason: string;
    readonly disproveFindingKeys?: readonly string[];
  },
): Promise<void> {
  ctx.stores.review.cancelRoundAndSeats(input.roundId, input.reason, ctx.clock.nowMs());
  if (input.disproveFindingKeys !== undefined && input.disproveFindingKeys.length > 0) {
    ctx.stores.review.releaseDisproveAttempts(input.sessionId, input.disproveFindingKeys);
  }
  if (ctx.verifier !== undefined) {
    for (const actorId of input.spawnedActorIds) {
      try {
        await ctx.verifier.stop(actorId);
      } catch {
        /* best-effort rollback */
      }
    }
  }
  if (input.snapshotPath !== null) {
    try {
      await ctx.hostRouter.forHost(input.hostId).cleanupReviewSnapshot({
        repoPath: input.repoPath,
        snapshotPath: input.snapshotPath,
        sessionId: input.sessionId,
        roundId: input.roundId,
        deleteRef: true,
      });
    } catch {
      /* best-effort rollback */
    }
  }
  if (ctx.verifier !== undefined) {
    const uniqueActorIds = [...new Set(input.spawnedActorIds)];
    for (const actorId of uniqueActorIds) {
      try {
        await ctx.verifier.archiveSeat?.(actorId);
      } catch {
        /* best-effort rollback */
      }
    }
    if (input.snapshotPath !== null && uniqueActorIds.length > 0) {
      try {
        await ctx.verifier.releaseReviewWorkspace?.({
          sessionId: input.sessionId,
          roundId: input.roundId,
          repoPath: input.repoPath,
          snapshotPath: input.snapshotPath,
          actorIds: uniqueActorIds,
        });
      } catch {
        /* best-effort rollback */
      }
    }
  }
}

function buildDisproveTargetOrigins(
  stores: CoreServiceContext["stores"],
  findings: readonly StoredReviewFinding[],
): Record<string, DisproveTargetOrigin> {
  const rounds = new Map<string, StoredReviewRound | null>();
  const seatsByRound = new Map<string, readonly StoredReviewSeat[]>();
  const listSeats = (roundId: string): readonly StoredReviewSeat[] => {
    const cached = seatsByRound.get(roundId);
    if (cached !== undefined) return cached;
    const loaded = stores.review.listSeats(roundId);
    seatsByRound.set(roundId, loaded);
    return loaded;
  };
  const out: Record<string, DisproveTargetOrigin> = {};
  for (const finding of findings) {
    let sourceRound = rounds.get(finding.roundId);
    if (sourceRound === undefined) {
      sourceRound = stores.review.getRound(finding.roundId);
      rounds.set(finding.roundId, sourceRound);
    }
    const roundSeats = listSeats(finding.roundId);
    const originRaisersSet = new Set<string>();
    for (const seat of roundSeats) {
      if (seat.status !== "submitted") continue;
      if (seat.findings.some((submitted) => matchesStrictFindingIdentity(finding, submitted))) {
        originRaisersSet.add(seat.seatKey);
      }
    }
    const originRaisers =
      originRaisersSet.size > 0 ? [...originRaisersSet] : finding.raisedBy.slice(0, 1);
    const originSeats: DisproveSeatIdentity[] = [];
    for (const seatKey of originRaisers) {
      const seat = roundSeats.find((candidate) => candidate.seatKey === seatKey);
      if (seat === undefined) continue;
      originSeats.push({
        seatKey: seat.seatKey,
        providerId: seat.providerId,
        model: seat.model,
        vendorFamily: seat.vendorFamily,
        actorId: seat.actorId,
      });
    }
    out[finding.findingKey] = {
      findingKey: finding.findingKey,
      createdHeadSha: sourceRound?.headSha ?? null,
      createdTreeContentDigest: sourceRound?.treeContentDigest ?? null,
      originRaisers,
      originSeats,
    };
  }
  return out;
}

export function prepareDisproveRoundStart(input: {
  readonly stores: CoreServiceContext["stores"];
  readonly sessionId: string;
  readonly seats: readonly DisproveStartSeatInput[];
  readonly isolationMode: ReviewIsolationMode;
  readonly targetFindingKeys?: readonly string[];
  readonly liveHeadSha: string | null;
  readonly liveTreeContentDigest: string;
  readonly parentActorId?: string | null;
}): {
  readonly targetFindingKeys: readonly string[];
  readonly promptTargets: readonly DisprovePromptTarget[];
} {
  const existingFindings = input.stores.review.listFindings({
    sessionId: input.sessionId,
    limit: 500,
  });
  const origins = buildDisproveTargetOrigins(input.stores, existingFindings);
  const validated = validateDisproveRoundStart({
    ...(input.targetFindingKeys !== undefined
      ? { targetFindingKeys: input.targetFindingKeys }
      : {}),
    isolationMode: input.isolationMode,
    seats: input.seats,
    existingFindings,
    targetOrigins: origins,
    liveHeadSha: input.liveHeadSha,
    liveTreeContentDigest: input.liveTreeContentDigest,
    roundHeadSha: input.liveHeadSha,
    roundTreeContentDigest: input.liveTreeContentDigest,
    ...(input.parentActorId !== undefined ? { parentActorId: input.parentActorId } : {}),
  });
  return {
    targetFindingKeys: validated.targetFindingKeys,
    promptTargets: validated.targets.map((finding) => ({
      findingKey: finding.findingKey,
      severity: finding.severity,
      defectClass: finding.defectClass,
      file: finding.file,
      line: finding.line,
      symbol: finding.symbol,
      title: finding.title,
      detail: finding.detail,
      evidence: [...finding.evidence],
    })),
  };
}

export interface SettleRoundResult {
  readonly reduced: ReduceRoundResult;
  readonly settled: boolean;
}

/**
 * Pure synchronous reduction & persistence executed inside the same SQLite transaction
 * as `consumeSeatNonceAndSubmit`, preventing concurrent double-settlement races.
 */
export function settleRoundInTransaction(
  ctx: CoreServiceContext,
  round: StoredReviewRound,
  nowMs: number,
): SettleRoundResult {
  const seats = ctx.stores.review.listSeats(round.roundId);
  const existingFindings = ctx.stores.review.listFindings({
    sessionId: round.sessionId,
    limit: 500,
  });
  const seatStatuses: Record<string, ReviewSeatStatus> = {};
  for (const seat of seats) {
    seatStatuses[seat.seatKey] = seat.status;
  }
  const seatLenses: Record<string, LensTag> = {};
  for (const seat of seats) {
    seatLenses[seat.seatKey] = seat.lens ?? DEFAULT_LENS_TAG;
  }
  const submittedSeatRecords = seats.filter((seat) => seat.status === "submitted");
  const submissions = submittedSeatRecords.map((seat) => ({
    seatKey: seat.seatKey,
    findings: seat.findings,
    closures: seat.closures,
    lens: seat.lens ?? DEFAULT_LENS_TAG,
    vendorFamily: seat.vendorFamily,
    actorId: seat.actorId,
    guidanceTrust: seat.guidanceTrust ?? "trusted",
  }));

  const existingByKey = new Map(existingFindings.map((f) => [f.findingKey, f]));
  const roundSourceCache = new Map<string, StoredReviewRound | null>();
  const findingCreatedHeadShas: Record<string, string | null> = {};
  const findingCreatedTreeContentDigests: Record<string, string | null> = {};

  const seatsByRound = new Map<string, StoredReviewSeat[]>();
  seatsByRound.set(round.roundId, seats);
  const submittedSeats: StoredReviewSeat[] = seats.filter((seat) => seat.status === "submitted");
  for (const sessionRound of ctx.stores.review.listRounds(round.sessionId)) {
    if (sessionRound.roundId === round.roundId) continue;
    const roundSeats = ctx.stores.review.listSeats(sessionRound.roundId);
    seatsByRound.set(sessionRound.roundId, roundSeats);
    for (const seat of roundSeats) {
      if (seat.status === "submitted") submittedSeats.push(seat);
    }
  }
  const seatsForRound = (roundId: string): StoredReviewSeat[] => {
    const cached = seatsByRound.get(roundId);
    if (cached !== undefined) return cached;
    const loaded = ctx.stores.review.listSeats(roundId);
    seatsByRound.set(roundId, loaded);
    return loaded;
  };
  const identityForSeat = (seat: StoredReviewSeat): string =>
    resolveSeatIdentity(
      { seatKey: seat.seatKey, vendorFamily: seat.vendorFamily, actorId: seat.actorId },
      seat.roundId,
    );

  const findingCorroborationIdentities: Record<string, readonly string[]> = {};
  const findingOriginRaisers: Record<string, readonly string[]> = {};
  for (const finding of existingFindings) {
    let sourceRound = roundSourceCache.get(finding.roundId);
    if (sourceRound === undefined) {
      sourceRound = ctx.stores.review.getRound(finding.roundId);
      roundSourceCache.set(finding.roundId, sourceRound);
    }
    findingCreatedHeadShas[finding.findingKey] = sourceRound?.headSha ?? null;
    findingCreatedTreeContentDigests[finding.findingKey] = sourceRound?.treeContentDigest ?? null;

    const historicalIdentities = new Set<string>();
    for (const seat of submittedSeats) {
      if (!seat.findings.some((submitted) => matchesStrictFindingIdentity(finding, submitted))) {
        continue;
      }
      historicalIdentities.add(identityForSeat(seat));
    }
    if (historicalIdentities.size === 0) {
      for (const seat of submittedSeats) {
        if (finding.raisedBy.includes(seat.seatKey))
          historicalIdentities.add(identityForSeat(seat));
      }
    }
    findingCorroborationIdentities[finding.findingKey] = [...historicalIdentities];

    const originRaisers = new Set<string>();
    for (const seat of seatsForRound(finding.roundId)) {
      if (seat.status !== "submitted") continue;
      if (seat.findings.some((submitted) => matchesStrictFindingIdentity(finding, submitted))) {
        originRaisers.add(seat.seatKey);
      }
    }
    findingOriginRaisers[finding.findingKey] =
      originRaisers.size > 0 ? [...originRaisers] : finding.raisedBy.slice(0, 1);
  }

  let reduced: ReduceRoundResult;
  if (round.mode === "disprove") {
    const origins = buildDisproveTargetOrigins(ctx.stores, existingFindings);
    const findingOriginSeats: Record<string, readonly DisproveSeatIdentity[]> = {};
    for (const [key, origin] of Object.entries(origins)) {
      findingOriginSeats[key] = origin.originSeats;
      findingOriginRaisers[key] = origin.originRaisers;
    }
    const disproveSubmissions = submittedSeatRecords.map((seat) => ({
      seatKey: seat.seatKey,
      findings: seat.findings,
      closures: seat.closures,
      disproofs: seat.disproofs ?? [],
      providerId: seat.providerId,
      model: seat.model,
      lens: seat.lens ?? DEFAULT_LENS_TAG,
      vendorFamily: seat.vendorFamily,
      actorId: seat.actorId,
      guidanceTrust: seat.guidanceTrust ?? "trusted",
    }));
    reduced = reduceDisproveRound({
      sessionId: round.sessionId,
      roundId: round.roundId,
      findingOriginRaisers,
      findingOriginSeats,
      findingCorroborationIdentities,
      targetFindingKeys: round.targetFindingKeys ?? [],
      existing: existingFindings,
      submissions: disproveSubmissions,
      requiredSeats: round.requiredSeats,
      seatStatuses,
      seatLenses,
      allowAutoCloseDisprovedP1: round.allowAutoCloseDisprovedP1 === true,
      minBlockingSeverity: round.minBlockingSeverity,
      now: nowMs,
    });
  } else {
    reduced = reduceReviewRound({
      sessionId: round.sessionId,
      roundId: round.roundId,
      roundHeadSha: round.headSha,
      findingCreatedHeadShas,
      roundTreeContentDigest: round.treeContentDigest,
      findingCreatedTreeContentDigests,
      findingCorroborationIdentities,
      findingOriginRaisers,
      existing: existingFindings,
      submissions,
      requiredSeats: round.requiredSeats,
      seatStatuses,
      seatLenses,
      minBlockingSeverity: round.minBlockingSeverity,
      now: nowMs,
    });
  }

  const settled = reduced.roundStatus !== "running";
  const allowClosures = settled && reduced.roundStatus !== "cancelled";
  // Never persist finding closures while the round is still running or cancelled.
  const upsertsToPersist = allowClosures
    ? reduced.upserts
    : reduced.upserts.filter((finding) => {
        const prior = existingByKey.get(finding.findingKey)?.status;
        if (finding.status === "closed" && prior !== "closed") return false;
        if (finding.status === "disproved_candidate" && prior !== "disproved_candidate") {
          return false;
        }
        return true;
      });

  if (upsertsToPersist.length > 0) {
    ctx.stores.review.upsertFindings(upsertsToPersist, nowMs, allowClosures ? round.roundId : null);
  }

  if (settled) {
    const summary = `status=${reduced.roundStatus}; openP0=${reduced.openP0}; openP1=${reduced.openP1}; openP2=${reduced.openP2}; openP3=${reduced.openP3}; rejectedClosures=${reduced.rejectedClosures.length}`;
    ctx.stores.review.updateRoundStatus({
      roundId: round.roundId,
      status: reduced.roundStatus,
      summary,
      settledAt: nowMs,
      updatedAt: nowMs,
    });
  }

  return { reduced, settled };
}

/**
 * Verifies workspace fingerprint invariance for `inplace` review rounds BEFORE
 * consuming the seat nonce or persisting any findings/closures.
 */
export async function verifyInplaceReadonly(
  ctx: CoreServiceContext,
  round: StoredReviewRound,
  preferredHostId?: string,
): Promise<void> {
  if (round.isolationMode !== "inplace" || round.treeFingerprintDigest === null) {
    return;
  }
  const { host } = await resolveHost(ctx.hostRouter, preferredHostId);
  const liveFp = await host.captureFingerprint({ repoPath: round.repoPath });
  const liveDigest = digestFingerprint(ctx.hash, liveFp);
  if (liveDigest !== round.treeFingerprintDigest.toLowerCase()) {
    const now = ctx.clock.nowMs();
    ctx.stores.review.failRoundAndClearNonces(
      round.roundId,
      `READONLY_VIOLATION: workspace mutated during inplace review (expected ${round.treeFingerprintDigest}, got ${liveDigest})`,
      now,
    );
    throw new BelayServiceError(
      "READONLY_VIOLATION",
      `Workspace "${round.repoPath}" mutated during inplace review round "${round.roundId}".`,
    );
  }
}

/**
 * Post-transaction host side effects for a newly settled round:
 * removes temporary review snapshots and deletes their git refs.
 */
export async function finalizeSettledRound(
  ctx: CoreServiceContext,
  round: StoredReviewRound,
  preferredHostId?: string,
): Promise<string[]> {
  const warnings: string[] = [];
  if (round.isolationMode === "snapshot" && round.snapshotPath !== null) {
    try {
      const { host } = await resolveHost(ctx.hostRouter, preferredHostId);
      await host.cleanupReviewSnapshot({
        repoPath: round.repoPath,
        snapshotPath: round.snapshotPath,
        sessionId: round.sessionId,
        roundId: round.roundId,
        deleteRef: true,
      });
    } catch (error) {
      warnings.push(
        `Failed to cleanup review snapshot "${round.snapshotPath}": ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  return warnings;
}
