import type {
  AuditEventRecord,
  FindingRecord,
  ReviewLens,
  ReviewVoteRecord,
  Track,
} from "../lib/schemas.ts";
import {
  type ApplyVerdictResult,
  type FindingClosure,
  type IncomingFinding,
  type StructuredReviewVerdict,
  applyReviewVerdict,
  findDuplicateFindingCandidate,
  normalizeChainKey,
} from "./findings.ts";

/**
 * Blind-review projection: a reviewer that has not yet voted in the current round cannot read
 * another slot's conclusion in either vote summaries or event payloads.
 */
export function blindReviewRedactionFor(params: {
  readonly votes: readonly ReviewVoteRecord[];
  readonly currentRound: number;
  readonly callerThreadId?: string | null;
  readonly reviewerThreadIds?: readonly string[];
}): { readonly active: boolean; readonly ownVoteId: string | null } {
  const caller = params.callerThreadId?.trim();
  if (!caller) return { active: false, ownVoteId: null };
  const ownVotes = params.votes.filter(
    (vote) => vote.reviewRound === params.currentRound && vote.threadId === caller,
  );
  const ownSubmitted = ownVotes.find((vote) => vote.status === "submitted");
  if (ownSubmitted) {
    return { active: false, ownVoteId: ownSubmitted.id };
  }
  const roster = new Set(
    (params.reviewerThreadIds ?? []).map((threadId) => threadId.trim()).filter(Boolean),
  );
  const isSeat = ownVotes.length > 0 || roster.has(caller);
  if (!isSeat) return { active: false, ownVoteId: null };
  return { active: true, ownVoteId: ownVotes[0]?.id ?? null };
}

export const BLIND_REVIEW_WITHHELD_MESSAGE =
  "另一审查席位已提交（本轮投票前不展示其结论；有效票数仍可见）。";

const BLIND_REDACTED_REVIEW_EVENT_KINDS = new Set([
  "review.vote_received",
  "review.verdict",
  "review.vote_failed",
  "review.split_arbitration",
  "failover.review_slot",
]);

export function redactBlindReview(params: {
  readonly votes: readonly ReviewVoteRecord[];
  readonly events: readonly AuditEventRecord[];
  readonly currentRound: number;
  readonly callerThreadId?: string | null;
  readonly reviewerThreadIds?: readonly string[];
}): {
  readonly votes: ReviewVoteRecord[];
  readonly events: AuditEventRecord[];
  readonly redacted: boolean;
} {
  const decision = blindReviewRedactionFor(params);
  if (!decision.active) {
    return { votes: [...params.votes], events: [...params.events], redacted: false };
  }
  const votes = params.votes.map((vote) => {
    if (vote.reviewRound !== params.currentRound || vote.id === decision.ownVoteId) {
      return vote;
    }
    return {
      ...vote,
      verdict: null,
      summary: null,
      findingsCount: 0,
      error: null,
      completedAt: null,
    };
  });
  const events = params.events.map((event) => {
    if (!BLIND_REDACTED_REVIEW_EVENT_KINDS.has(event.kind)) {
      return event;
    }
    const payload =
      event.payload && typeof event.payload === "object"
        ? (event.payload as Record<string, unknown>)
        : null;
    const eventRound =
      payload && typeof payload.reviewRound === "number" ? payload.reviewRound : null;
    if (eventRound !== null && eventRound !== params.currentRound) {
      return event;
    }
    return {
      ...event,
      message: BLIND_REVIEW_WITHHELD_MESSAGE,
      payload: { withheld: true },
    };
  });
  return { votes, events, redacted: true };
}

/**
 * Ensures multi-seat / strict blind review never silently degrades when fewer qualified
 * candidates are healthy than the configured panel size.
 */
export function checkReviewSeatSufficiency(params: {
  readonly availableSeats: number;
  readonly requiredSlots: number;
  readonly track: Track;
}): { readonly sufficient: boolean; readonly reason: string | null } {
  const required = Math.max(1, params.requiredSlots);
  if (params.availableSeats >= required) {
    return { sufficient: true, reason: null };
  }
  const strictSuffix =
    params.track === "strict" ? " Strict track never downgrades to a single reviewer." : "";
  return {
    sufficient: false,
    reason: `Fail-Closed: blind review requires ${required} independent reviewer seat(s) but only ${params.availableSeats} healthy candidate(s) are available (missing ${required - params.availableSeats}). Enable another model in Spec Harness Model Cascades, clear reviewer cooldowns, or wait for quota reset.${strictSuffix}`,
  };
}

export function assignReviewLenses(panelSize: number): ReviewLens[] {
  if (panelSize <= 1) return ["general"];
  if (panelSize === 2) return ["spec-and-edge", "security-and-regressions"];
  return ["spec-and-edge", "security-and-regressions", "convergence"];
}

export interface ReviewVoteWithPayload {
  readonly vote: ReviewVoteRecord;
  readonly payload: StructuredReviewVerdict | null;
}

export interface AggregatedReviewPanelResult extends ApplyVerdictResult {
  readonly allSubmitted: boolean;
  readonly gapErrors: string[];
  readonly summary: string;
}

/**
 * Aggregates one or more parallel blind-review votes into a single Fail-Closed verdict.
 *
 * Hard invariants:
 * - GAP != PASS: any failed, timed-out, or unparseable reviewer slot blocks passing.
 * - Cross-reviewer deduplication: findings matching the same chainKey merge with max severity.
 * - Closure consensus: a closure proposed by one reviewer is rejected if another reviewer in the
 *   same round re-raises an open finding on the same chainKey.
 * - Consensus pass: requires ALL slots submitted, ALL slots verdict === "pass", zero open P0/P1
 *   findings after merge, and treeTampered === false.
 */
export function aggregateReviewPanel(params: {
  readonly runId: string;
  readonly reviewRound: number;
  readonly existingFindings: readonly FindingRecord[];
  readonly votes: readonly ReviewVoteWithPayload[];
  readonly treeTampered: boolean;
  readonly requiredSlots?: number;
  readonly now: number;
}): AggregatedReviewPanelResult {
  const { runId, reviewRound, existingFindings, votes, treeTampered, now } = params;
  const requiredSlots = Math.max(1, params.requiredSlots ?? 1);

  if (votes.length === 0) {
    return {
      upserts: [],
      rejectedClosures: [],
      revokedWaiverIds: [],
      openBlockingCount: existingFindings.filter(
        (f) => f.status === "open" && (f.severity === "P0" || f.severity === "P1"),
      ).length,
      effectivePassed: false,
      allSubmitted: false,
      gapErrors: ["No review votes were recorded for this review round."],
      summary: "Fail-Closed: empty review panel.",
    };
  }

  const gapErrors: string[] = [];
  if (votes.length < requiredSlots) {
    gapErrors.push(
      `Insufficient qualified review seats: ${votes.length}/${requiredSlots} independent reviewer(s) recorded for round #${reviewRound}.`,
    );
  }
  const mergedFindings: IncomingFinding[] = [];
  const raisedChainKeys = new Set<string>();
  const raisedFindingIds = new Set<string>();
  const rawClosures: FindingClosure[] = [];
  const summaries: string[] = [];
  let allSubmitted = true;
  let allVotesPass = true;
  const multiReviewer = votes.length > 1;
  const existingById = new Map(existingFindings.map((f) => [f.id, f]));

  for (const entry of votes) {
    const { vote, payload } = entry;
    const tag = `Reviewer #${vote.slotIndex + 1} (${vote.providerId}/${vote.model}, ${vote.lens})`;
    if (vote.status !== "submitted" || !payload) {
      allSubmitted = false;
      allVotesPass = false;
      gapErrors.push(
        `${tag} did not complete cleanly: ${vote.error ?? `status=${vote.status}`}`,
      );
      continue;
    }

    if (payload.verdict !== "pass") {
      allVotesPass = false;
    }
    if (payload.summary.trim()) {
      summaries.push(multiReviewer ? `[${tag}] ${payload.summary.trim()}` : payload.summary.trim());
    }

    for (const f of payload.findings) {
      const explicitId = f.findingId?.trim() || null;
      const existingByExplicitId = explicitId ? existingById.get(explicitId) : undefined;
      if (explicitId) {
        raisedFindingIds.add(explicitId);
      }
      const duplicateExisting = existingByExplicitId
        ? undefined
        : findDuplicateFindingCandidate({ incoming: f, existing: existingFindings });
      if (duplicateExisting) {
        raisedFindingIds.add(duplicateExisting.id);
        raisedChainKeys.add(duplicateExisting.chainKey);
      }
      const ck = existingByExplicitId
        ? existingByExplicitId.chainKey
        : normalizeChainKey({
            chainKey: f.chainKey,
            dimension: f.dimension,
            file: f.file ?? null,
            title: f.title,
          });
      raisedChainKeys.add(ck);
      const hasExplicitRef = Boolean(existingByExplicitId || f.chainKey?.trim());
      mergedFindings.push({
        ...f,
        ...(hasExplicitRef ? { chainKey: ck } : {}),
        detail: multiReviewer ? `[${tag}] ${f.detail}` : f.detail,
      });
    }

    for (const c of payload.closures) {
      rawClosures.push(c);
    }
  }

  const rejectedConsensusClosures: Array<{ readonly findingId: string; readonly reason: string }> =
    [];
  const acceptedClosures: FindingClosure[] = [];
  const seenClosureIds = new Set<string>();

  for (const closure of rawClosures) {
    if (seenClosureIds.has(closure.findingId)) continue;
    const existing = existingById.get(closure.findingId);
    if (
      raisedFindingIds.has(closure.findingId) ||
      (existing && raisedChainKeys.has(existing.chainKey))
    ) {
      rejectedConsensusClosures.push({
        findingId: closure.findingId,
        reason: "Closure rejected by panel consensus: another reviewer re-raised this finding in the same round.",
      });
      continue;
    }
    seenClosureIds.add(closure.findingId);
    acceptedClosures.push(closure);
  }

  const mergedVerdict: StructuredReviewVerdict = {
    verdict: allSubmitted && allVotesPass ? "pass" : "fail",
    summary: summaries.join("\n") || (allSubmitted && allVotesPass ? "Panel passed." : "Panel failed."),
    findings: mergedFindings,
    closures: acceptedClosures,
  };

  const applied = applyReviewVerdict({
    runId,
    reviewRound,
    existing: existingFindings,
    verdict: mergedVerdict,
    now,
  });

  const effectivePassed =
    gapErrors.length === 0 &&
    !treeTampered &&
    allSubmitted &&
    allVotesPass &&
    applied.effectivePassed;

  return {
    upserts: applied.upserts,
    rejectedClosures: [...rejectedConsensusClosures, ...applied.rejectedClosures],
    revokedWaiverIds: applied.revokedWaiverIds,
    openBlockingCount: applied.openBlockingCount,
    effectivePassed,
    allSubmitted,
    gapErrors,
    summary: mergedVerdict.summary,
  };
}
