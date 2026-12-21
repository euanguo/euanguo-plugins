import {
  CLOSURE_PROOF_MIN_LEN,
  DEFAULT_LENS_TAG,
  type LensTag,
  type LensVerdict,
  type MinBlockingSeverity,
  type ReviewFindingRecord,
  type ReviewRoundStatus,
  type ReviewSeatStatus,
} from "../domain/index.ts";
import {
  mergeSeatFindings,
  resolveSeatLens,
  type SeatSubmissionInput,
  sortUniqueLenses,
} from "./finding-merge.ts";
import { countOpenBySeverity, isBlockingFinding } from "./finding-severity.ts";

export type { SeatSubmissionInput } from "./finding-merge.ts";
export {
  countOpenBySeverity,
  isBlockingFinding,
  SEVERITY_RANK,
  strongerSeverity,
  tightenMinBlockingSeverity,
} from "./finding-severity.ts";

/**
 * Pure deterministic review finding reducer.
 *
 * Deduplicates cross-seat findings by normalized `(defectClass, file, symbol/line-bucket)`,
 * merges evidence and severities (highest wins — `P0` can never be downgraded),
 * enforces explicit `closures[]` across rounds (silence never closes a finding),
 * and computes round settlement verdict.
 */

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
    | "stale_head_closure"
    | "untrusted_seat_closure";
}

export interface ReduceRoundInput {
  readonly sessionId: string;
  readonly roundId: string;
  readonly roundHeadSha?: string | null;
  readonly findingCreatedHeadShas?: Readonly<Record<string, string | null>>;
  readonly roundTreeContentDigest?: string | null;
  readonly findingCreatedTreeContentDigests?: Readonly<Record<string, string | null>>;
  readonly findingCorroborationIdentities?: Readonly<Record<string, readonly string[]>>;
  readonly findingOriginRaisers?: Readonly<Record<string, readonly string[]>>;
  readonly existing: readonly ReviewFindingRecord[];
  readonly submissions: readonly SeatSubmissionInput[];
  readonly requiredSeats: readonly string[];
  readonly seatStatuses: Readonly<Record<string, ReviewSeatStatus>>;
  readonly seatLenses?: Readonly<Record<string, LensTag>>;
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
  readonly lensVerdicts: readonly LensVerdict[];
  readonly rejectedClosures: readonly RejectedClosure[];
}

import {
  deriveCanonicalFindingKey,
  matchesNormalizedIdentity,
  matchesStrictFindingIdentity,
  normalizeFindingKey,
} from "./finding-key.ts";
import { resolveLensVerdicts, resolveSettlementStatus } from "./finding-verdict.ts";

export { resolveSeatIdentity } from "./finding-merge.ts";
export {
  deriveCanonicalFindingKey,
  matchesNormalizedIdentity,
  matchesStrictFindingIdentity,
  normalizeFindingKey,
};

/** Reduces cross-seat findings and explicit closures into the updated ledger and round verdict. */
export function reduceReviewRound(input: ReduceRoundInput): ReduceRoundResult {
  const minBlockingSeverity = input.minBlockingSeverity ?? "P1";
  const ledger = new Map<string, ReviewFindingRecord>(
    input.existing.map((finding) => {
      const raisedByLenses = sortUniqueLenses(finding.raisedByLenses ?? [DEFAULT_LENS_TAG]);
      return [
        finding.findingKey,
        {
          ...finding,
          raisedByLenses,
          corroboratedCount: finding.corroboratedCount ?? 1,
          corroboratedLensCount: finding.corroboratedLensCount ?? raisedByLenses.length,
        },
      ];
    }),
  );

  const { touched, raisedInRound } = mergeSeatFindings(ledger, input);
  const lensBySeat = new Map<string, LensTag>();
  for (const seat of input.submissions) {
    lensBySeat.set(seat.seatKey, resolveSeatLens(input, seat));
  }
  for (const seatKey of input.requiredSeats) {
    const lens = input.seatLenses?.[seatKey];
    if (lens !== undefined && !lensBySeat.has(seatKey)) {
      lensBySeat.set(seatKey, lens);
    }
  }

  const rejectedClosures: RejectedClosure[] = [];
  const handledClosures = new Set<string>();
  const validClosersByKey = new Map<string, Set<string>>();
  for (const seat of input.submissions) {
    for (const closure of seat.closures) {
      if (closure.proof.trim().length < CLOSURE_PROOF_MIN_LEN) continue;
      const key = normalizeFindingKey(closure.findingKey);
      const target = ledger.get(key);
      const priorBlocking =
        target !== undefined &&
        target.roundId !== input.roundId &&
        (target.severity === "P0" || target.severity === "P1");
      if (priorBlocking && seat.guidanceTrust === "untrusted_agent") {
        continue;
      }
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
      const isPrior = target.roundId !== input.roundId;
      const isPriorBlocking = isPrior && (target.severity === "P0" || target.severity === "P1");
      if (isPriorBlocking && seat.guidanceTrust === "untrusted_agent") {
        rejectedClosures.push({
          findingKey: closure.findingKey,
          seatKey: seat.seatKey,
          reason: "untrusted_seat_closure",
        });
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
      const closers = validClosersByKey.get(target.findingKey) ?? new Set<string>();
      const originMap = input.findingOriginRaisers;
      const originRaisers =
        originMap !== undefined && Object.hasOwn(originMap, target.findingKey)
          ? (originMap[target.findingKey] ?? [])
          : target.raisedBy.slice(0, 1);
      const hasOriginalRaiser = [...closers].some((closer) => originRaisers.includes(closer));
      const hasMultiSeatConsensus =
        input.requiredSeats.length > 1 &&
        input.requiredSeats.every((reqSeat) => closers.has(reqSeat));
      if (isPriorBlocking) {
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
        const roundTreeContent = input.roundTreeContentDigest ?? null;
        const sameTreeContent =
          roundTreeContent !== null &&
          createdTreeContent !== null &&
          roundTreeContent.trim().toLowerCase() === createdTreeContent.trim().toLowerCase();
        if (createdTreeContent !== null && roundTreeContent !== null) {
          // Content-addressed closure: only byte-identical tree content is stale, so an
          // uncommitted fix (same HEAD, new tree) closes while empty commits never do.
          if (sameTreeContent) {
            rejectedClosures.push({
              findingKey: closure.findingKey,
              seatKey: seat.seatKey,
              reason: "stale_head_closure",
            });
            continue;
          }
        } else if (sameHead) {
          // Legacy rows without tree content digests fall back to HEAD equality.
          rejectedClosures.push({
            findingKey: closure.findingKey,
            seatKey: seat.seatKey,
            reason: "stale_head_closure",
          });
          continue;
        }
      } else if (isPrior) {
        const targetLenses = target.raisedByLenses ?? [DEFAULT_LENS_TAG];
        const hasLensCoverage = targetLenses.every((lens) =>
          [...closers].some((closer) => (lensBySeat.get(closer) ?? DEFAULT_LENS_TAG) === lens),
        );
        if (!hasOriginalRaiser && !hasMultiSeatConsensus && !hasLensCoverage) {
          rejectedClosures.push({
            findingKey: closure.findingKey,
            seatKey: seat.seatKey,
            reason: "insufficient_closure_consensus",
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
        resolutionKind: "fixed_closure",
        updatedAt: input.now,
      });
      touched.add(target.findingKey);
    }
  }

  const findings = [...ledger.values()].sort((a, b) => a.findingKey.localeCompare(b.findingKey));
  const counts = countOpenBySeverity(findings, minBlockingSeverity);
  const blockingFindings = findings.filter((finding) =>
    isBlockingFinding(finding, minBlockingSeverity),
  );
  const openBlocking = blockingFindings.length;
  const lensVerdicts = resolveLensVerdicts({
    requiredSeats: input.requiredSeats,
    seatStatuses: input.seatStatuses,
    seatLensBySeat: lensBySeat,
    blockingFindings,
  });
  const roundStatus = resolveSettlementStatus({
    requiredSeats: input.requiredSeats,
    seatStatuses: input.seatStatuses,
    openBlocking,
    lensVerdicts,
  });

  return {
    findings,
    upserts: findings.filter((finding) => touched.has(finding.findingKey)),
    roundStatus,
    openBlocking,
    ...counts,
    lensVerdicts,
    rejectedClosures,
  };
}
