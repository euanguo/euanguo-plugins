import {
  CLOSURE_PROOF_MIN_LEN,
  type FindingSeverity,
  type MinBlockingSeverity,
  type ReviewClosure,
  type ReviewFindingRecord,
  type ReviewRoundStatus,
  type ReviewSeatStatus,
  type ReviewSubmittedFinding,
} from "../domain/index.ts";

/**
 * Pure deterministic review finding reducer.
 *
 * Deduplicates cross-seat findings by normalized `(defectClass, file, symbol/line-bucket)`,
 * merges evidence and severities (highest wins — `P0` can never be downgraded),
 * enforces explicit `closures[]` across rounds (silence never closes a finding),
 * and computes round settlement verdict.
 */

export const SEVERITY_RANK: Readonly<Record<FindingSeverity, number>> = {
  P0: 0,
  P1: 1,
  P2: 2,
  P3: 3,
};

export interface SeatSubmissionInput {
  readonly seatKey: string;
  readonly findings: readonly ReviewSubmittedFinding[];
  readonly closures: readonly ReviewClosure[];
}

export interface RejectedClosure {
  readonly findingKey: string;
  readonly seatKey: string;
  readonly reason:
    | "unknown_finding"
    | "thin_proof"
    | "dispute_open"
    | "same_round_self_closure"
    | "cross_seat_veto"
    | "insufficient_closure_consensus"
    | "stale_head_closure";
}

export interface ReduceRoundInput {
  readonly sessionId: string;
  readonly roundId: string;
  readonly roundHeadSha?: string | null;
  readonly findingCreatedHeadShas?: Readonly<Record<string, string | null>>;
  readonly roundTreeContentDigest?: string | null;
  readonly findingCreatedTreeContentDigests?: Readonly<Record<string, string | null>>;
  readonly existing: readonly ReviewFindingRecord[];
  readonly submissions: readonly SeatSubmissionInput[];
  readonly requiredSeats: readonly string[];
  readonly seatStatuses: Readonly<Record<string, ReviewSeatStatus>>;
  readonly minBlockingSeverity?: MinBlockingSeverity;
  readonly now: number;
}

export interface ReduceRoundResult {
  readonly findings: readonly ReviewFindingRecord[];
  readonly upserts: readonly ReviewFindingRecord[];
  readonly roundStatus: ReviewRoundStatus;
  readonly openBlocking: number;
  readonly openP0: number;
  readonly openP1: number;
  readonly openP2: number;
  readonly openP3: number;
  readonly rejectedClosures: readonly RejectedClosure[];
}

import {
  deriveCanonicalFindingKey,
  matchesNormalizedIdentity,
  normalizeFindingKey,
  normalizeSlug,
} from "./finding-key.ts";

export { deriveCanonicalFindingKey, normalizeFindingKey };

export function strongerSeverity(left: FindingSeverity, right: FindingSeverity): FindingSeverity {
  return SEVERITY_RANK[left] <= SEVERITY_RANK[right] ? left : right;
}

/** Monotonic tightening: higher rank blocks a wider severity range (P2 > P1 > P0). */
export function tightenMinBlockingSeverity(
  left: MinBlockingSeverity,
  right: MinBlockingSeverity,
): MinBlockingSeverity {
  return SEVERITY_RANK[left] >= SEVERITY_RANK[right] ? left : right;
}

function isDisputedBlocking(
  severity: FindingSeverity,
  minBlockingSeverity: MinBlockingSeverity,
): boolean {
  return severity !== "P3" && SEVERITY_RANK[severity] <= SEVERITY_RANK[minBlockingSeverity];
}

/**
 * Blocking check: `P3` never blocks.
 * Open findings with rank `<= minBlockingSeverity` block; disputed findings also remain
 * blocking while their severity is at or above `minBlockingSeverity` (e.g. disputed P2
 * blocks when `minBlockingSeverity === "P2"`).
 */
export function isBlockingFinding(
  finding: Pick<ReviewFindingRecord, "status" | "severity">,
  minBlockingSeverity: MinBlockingSeverity = "P1",
): boolean {
  if (finding.severity === "P3") return false;
  const active =
    finding.status === "open" ||
    (finding.status === "disputed" && isDisputedBlocking(finding.severity, minBlockingSeverity));
  if (!active) return false;
  return SEVERITY_RANK[finding.severity] <= SEVERITY_RANK[minBlockingSeverity];
}

export function countOpenBySeverity(
  findings: readonly Pick<ReviewFindingRecord, "status" | "severity">[],
  minBlockingSeverity: MinBlockingSeverity = "P1",
): {
  readonly openP0: number;
  readonly openP1: number;
  readonly openP2: number;
  readonly openP3: number;
} {
  let openP0 = 0;
  let openP1 = 0;
  let openP2 = 0;
  let openP3 = 0;
  for (const finding of findings) {
    if (
      finding.status !== "open" &&
      !(finding.status === "disputed" && isDisputedBlocking(finding.severity, minBlockingSeverity))
    ) {
      continue;
    }
    if (finding.severity === "P0") openP0 += 1;
    else if (finding.severity === "P1") openP1 += 1;
    else if (finding.severity === "P2") openP2 += 1;
    else openP3 += 1;
  }
  return { openP0, openP1, openP2, openP3 };
}

function mergeUniqueStrings(
  existing: readonly string[],
  incoming: readonly string[],
  limit?: number,
): string[] {
  const seen = new Set<string>(existing);
  const out = [...existing];
  for (const raw of incoming) {
    const item = raw.trim();
    if (item.length === 0 || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
    if (limit !== undefined && out.length >= limit) break;
  }
  return out;
}

const MAX_EVIDENCE_ITEMS = 16;

function findMatchingFinding(
  ledger: ReadonlyMap<string, ReviewFindingRecord>,
  incoming: ReviewSubmittedFinding,
): ReviewFindingRecord | undefined {
  if (incoming.findingKey !== undefined) {
    const direct = ledger.get(normalizeFindingKey(incoming.findingKey));
    if (direct !== undefined) return direct;
  }
  const canonicalKey = deriveCanonicalFindingKey(incoming);
  const byCanonical = ledger.get(canonicalKey);
  if (byCanonical !== undefined && matchesNormalizedIdentity(byCanonical, incoming)) {
    return byCanonical;
  }
  for (const existing of ledger.values()) {
    if (matchesNormalizedIdentity(existing, incoming)) {
      return existing;
    }
  }
  return undefined;
}

function mergeSeatFindings(
  ledger: Map<string, ReviewFindingRecord>,
  input: ReduceRoundInput,
): { readonly touched: Set<string>; readonly raisedInRound: Map<string, Set<string>> } {
  const touched = new Set<string>();
  const raisedInRound = new Map<string, Set<string>>();
  const recordRaiser = (key: string, seatKey: string): void => {
    const set = raisedInRound.get(key) ?? new Set<string>();
    set.add(seatKey);
    raisedInRound.set(key, set);
  };
  for (const seat of input.submissions) {
    for (const incoming of seat.findings) {
      const incomingEvidence = incoming.evidence !== undefined ? [incoming.evidence] : [];
      const match = findMatchingFinding(ledger, incoming);
      if (match === undefined) {
        const key =
          incoming.findingKey !== undefined
            ? normalizeFindingKey(incoming.findingKey)
            : deriveCanonicalFindingKey(incoming);
        const created: ReviewFindingRecord = {
          findingKey: key,
          sessionId: input.sessionId,
          roundId: input.roundId,
          defectClass: normalizeSlug(incoming.defectClass, 80) || "general",
          severity: incoming.severity,
          status: "open",
          title: incoming.title.trim(),
          detail: incoming.detail.trim(),
          file: incoming.file !== undefined ? incoming.file.replaceAll("\\", "/").trim() : null,
          line: incoming.line ?? null,
          symbol: incoming.symbol?.trim() ?? null,
          evidence: mergeUniqueStrings([], incomingEvidence, MAX_EVIDENCE_ITEMS),
          raisedBy: [seat.seatKey],
          disputeCount: 0,
          disputeReason: null,
          closureProof: null,
          closedBy: null,
          updatedAt: input.now,
        };
        ledger.set(created.findingKey, created);
        touched.add(created.findingKey);
        recordRaiser(created.findingKey, seat.seatKey);
        continue;
      }

      const escalated = SEVERITY_RANK[incoming.severity] < SEVERITY_RANK[match.severity];
      const reopened = match.status === "closed" || match.status === "fixed";
      const nextStatus = reopened ? "open" : match.status;
      const nextDetail =
        incoming.detail.trim().length > match.detail.length ? incoming.detail.trim() : match.detail;
      const merged: ReviewFindingRecord = {
        ...match,
        severity: strongerSeverity(match.severity, incoming.severity),
        status: escalated && match.status !== "disputed" ? "open" : nextStatus,
        detail: nextDetail,
        file: match.file ?? (incoming.file?.replaceAll("\\", "/").trim() || null),
        line: match.line ?? incoming.line ?? null,
        symbol: match.symbol ?? incoming.symbol?.trim() ?? null,
        evidence: mergeUniqueStrings(match.evidence, incomingEvidence, MAX_EVIDENCE_ITEMS),
        raisedBy: mergeUniqueStrings(match.raisedBy, [seat.seatKey]),
        closureProof: reopened ? null : match.closureProof,
        closedBy: reopened ? null : match.closedBy,
        updatedAt: input.now,
      };
      ledger.set(match.findingKey, merged);
      touched.add(match.findingKey);
      recordRaiser(match.findingKey, seat.seatKey);
    }
  }
  return { touched, raisedInRound };
}

function resolveSettlementStatus(input: {
  readonly requiredSeats: readonly string[];
  readonly seatStatuses: Readonly<Record<string, ReviewSeatStatus>>;
  readonly openBlocking: number;
}): ReviewRoundStatus {
  if (input.requiredSeats.length === 0) {
    return "failed";
  }
  const statuses = input.requiredSeats.map((seatKey) => input.seatStatuses[seatKey]);
  if (statuses.some((status) => status === "running" || status === undefined)) {
    return "running";
  }
  if (statuses.some((status) => status === "cancelled")) {
    return "cancelled";
  }
  if (statuses.some((status) => status !== "submitted")) {
    return "failed";
  }
  return input.openBlocking === 0 ? "passed" : "failed";
}

/** Reduces cross-seat findings and explicit closures into the updated ledger and round verdict. */
export function reduceReviewRound(input: ReduceRoundInput): ReduceRoundResult {
  const minBlockingSeverity = input.minBlockingSeverity ?? "P1";
  const ledger = new Map<string, ReviewFindingRecord>(
    input.existing.map((finding) => [finding.findingKey, { ...finding }]),
  );

  const { touched, raisedInRound } = mergeSeatFindings(ledger, input);
  const rejectedClosures: RejectedClosure[] = [];
  const handledClosures = new Set<string>();
  const validClosersByKey = new Map<string, Set<string>>();
  for (const seat of input.submissions) {
    for (const closure of seat.closures) {
      if (closure.proof.trim().length < CLOSURE_PROOF_MIN_LEN) continue;
      const key = normalizeFindingKey(closure.findingKey);
      const set = validClosersByKey.get(key) ?? new Set<string>();
      set.add(seat.seatKey);
      validClosersByKey.set(key, set);
    }
  }

  for (const seat of input.submissions) {
    for (const closure of seat.closures) {
      const normalized = normalizeFindingKey(closure.findingKey);
      const target = ledger.get(normalized);
      if (target === undefined) {
        rejectedClosures.push({
          findingKey: closure.findingKey,
          seatKey: seat.seatKey,
          reason: "unknown_finding",
        });
        continue;
      }
      if (target.status === "closed" || handledClosures.has(target.findingKey)) {
        continue;
      }
      if (closure.proof.trim().length < CLOSURE_PROOF_MIN_LEN) {
        rejectedClosures.push({
          findingKey: closure.findingKey,
          seatKey: seat.seatKey,
          reason: "thin_proof",
        });
        continue;
      }
      if (target.status === "disputed") {
        rejectedClosures.push({
          findingKey: closure.findingKey,
          seatKey: seat.seatKey,
          reason: "dispute_open",
        });
        continue;
      }
      if (raisedInRound.get(target.findingKey)?.has(seat.seatKey) === true) {
        rejectedClosures.push({
          findingKey: closure.findingKey,
          seatKey: seat.seatKey,
          reason: "same_round_self_closure",
        });
        continue;
      }
      const vetoed = input.submissions.some(
        (other) =>
          other.seatKey !== seat.seatKey &&
          other.findings.some((finding) => matchesNormalizedIdentity(target, finding)),
      );
      if (vetoed) {
        rejectedClosures.push({
          findingKey: closure.findingKey,
          seatKey: seat.seatKey,
          reason: "cross_seat_veto",
        });
        continue;
      }
      // Prior-round P0/P1 findings require either an original raiser closing it
      // OR unanimous explicit closure from all seats in a multi-seat round.
      const isPriorBlocking =
        target.roundId !== input.roundId && (target.severity === "P0" || target.severity === "P1");
      if (isPriorBlocking) {
        const closers = validClosersByKey.get(target.findingKey) ?? new Set<string>();
        const hasOriginalRaiser = [...closers].some((closer) => target.raisedBy.includes(closer));
        const hasMultiSeatConsensus =
          input.requiredSeats.length > 1 &&
          input.requiredSeats.every((reqSeat) => closers.has(reqSeat));
        if (!hasOriginalRaiser && !hasMultiSeatConsensus) {
          rejectedClosures.push({
            findingKey: closure.findingKey,
            seatKey: seat.seatKey,
            reason: "insufficient_closure_consensus",
          });
          continue;
        }
        const createdHead = input.findingCreatedHeadShas?.[target.findingKey] ?? null;
        const sameHead =
          input.roundHeadSha !== undefined &&
          input.roundHeadSha !== null &&
          createdHead !== null &&
          input.roundHeadSha.trim().toLowerCase() === createdHead.trim().toLowerCase();
        const createdTreeContent =
          input.findingCreatedTreeContentDigests?.[target.findingKey] ?? null;
        const sameTreeContent =
          input.roundTreeContentDigest !== undefined &&
          input.roundTreeContentDigest !== null &&
          createdTreeContent !== null &&
          input.roundTreeContentDigest.trim().toLowerCase() ===
            createdTreeContent.trim().toLowerCase();
        if (sameHead || sameTreeContent) {
          rejectedClosures.push({
            findingKey: closure.findingKey,
            seatKey: seat.seatKey,
            reason: "stale_head_closure",
          });
          continue;
        }
      }
      handledClosures.add(target.findingKey);
      ledger.set(target.findingKey, {
        ...target,
        status: "closed",
        closureProof: closure.proof.trim(),
        closedBy: seat.seatKey,
        updatedAt: input.now,
      });
      touched.add(target.findingKey);
    }
  }

  const findings = [...ledger.values()].sort((a, b) => a.findingKey.localeCompare(b.findingKey));
  const counts = countOpenBySeverity(findings, minBlockingSeverity);
  const openBlocking = findings.filter((finding) =>
    isBlockingFinding(finding, minBlockingSeverity),
  ).length;
  const roundStatus = resolveSettlementStatus({
    requiredSeats: input.requiredSeats,
    seatStatuses: input.seatStatuses,
    openBlocking,
  });

  return {
    findings,
    upserts: findings.filter((finding) => touched.has(finding.findingKey)),
    roundStatus,
    openBlocking,
    ...counts,
    rejectedClosures,
  };
}
