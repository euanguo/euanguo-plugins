import type {
  FindingRecord,
  ReviewLens,
  ReviewVoteRecord,
} from "../lib/schemas.ts";
import {
  type ApplyVerdictResult,
  type FindingClosure,
  type IncomingFinding,
  type StructuredReviewVerdict,
  applyReviewVerdict,
  normalizeChainKey,
} from "./findings.ts";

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
  readonly now: number;
}): AggregatedReviewPanelResult {
  const { runId, reviewRound, existingFindings, votes, treeTampered, now } = params;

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
      const ck = existingByExplicitId
        ? existingByExplicitId.chainKey
        : normalizeChainKey({
            chainKey: f.chainKey,
            dimension: f.dimension,
            file: f.file ?? null,
            title: f.title,
          });
      raisedChainKeys.add(ck);
      mergedFindings.push({
        ...f,
        chainKey: ck,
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
