import {
  DEFAULT_LENS_TAG,
  type DisproofEvidence,
  type LensTag,
  type MinBlockingSeverity,
  type ReviewDisproofSubmission,
  type ReviewFindingRecord,
  type ReviewFindingStatus,
  type ReviewRoundStatus,
  type ReviewSeatStatus,
} from "../domain/index.ts";
import { matchesStrictFindingIdentity, normalizeFindingKey } from "./finding-key.ts";
import {
  mergeSeatFindings,
  resolveSeatIdentity,
  resolveSeatLens,
  type SeatSubmissionInput,
  sortUniqueLenses,
} from "./finding-merge.ts";
import type { ReduceRoundResult } from "./finding-reducer.ts";
import { countOpenBySeverity, isBlockingFinding } from "./finding-severity.ts";
import { resolveLensVerdicts, resolveSettlementStatus } from "./finding-verdict.ts";

export interface DisproveSeatIdentity {
  readonly seatKey: string;
  readonly providerId: string;
  readonly model: string;
  readonly vendorFamily?: string | null;
  readonly actorId?: string | null;
}

export interface DisproveSeatSubmissionInput extends SeatSubmissionInput {
  readonly disproofs: readonly ReviewDisproofSubmission[];
  readonly providerId: string;
  readonly model: string;
}

export interface ReduceDisproveRoundInput {
  readonly sessionId: string;
  readonly roundId: string;
  readonly findingOriginRaisers?: Readonly<Record<string, readonly string[]>>;
  readonly findingOriginSeats?: Readonly<Record<string, readonly DisproveSeatIdentity[]>>;
  readonly findingCorroborationIdentities?: Readonly<Record<string, readonly string[]>>;
  readonly targetFindingKeys: readonly string[];
  readonly existing: readonly ReviewFindingRecord[];
  readonly submissions: readonly DisproveSeatSubmissionInput[];
  readonly requiredSeats: readonly string[];
  readonly seatStatuses: Readonly<Record<string, ReviewSeatStatus>>;
  readonly seatLenses?: Readonly<Record<string, LensTag>>;
  readonly allowAutoCloseDisprovedP1?: boolean;
  readonly minBlockingSeverity?: MinBlockingSeverity;
  readonly now: number;
}

export type DisproveOutcomeReason =
  | "DISPROVE_VETOED_BY_CONFIRM"
  | "DISPROVE_INSUFFICIENT_CONSENSUS"
  | "DISPROVE_CANDIDATE"
  | "DISPROVE_CLOSED";

export interface DisproveOutcome {
  readonly findingKey: string;
  readonly status: ReviewFindingStatus;
  readonly reason: DisproveOutcomeReason;
  readonly confirmedBy: readonly string[];
  readonly disprovedBy: readonly string[];
}

export interface ReduceDisproveRoundResult extends ReduceRoundResult {
  readonly disproveOutcomes: readonly DisproveOutcome[];
}

function nonEmptyVendor(value: string | null | undefined): string | null {
  const trimmed = value?.trim().toLowerCase();
  return trimmed !== undefined && trimmed.length > 0 ? trimmed : null;
}

function uniqueEvidence(entries: readonly ReviewDisproofSubmission[]): DisproofEvidence[] {
  const seen = new Set<string>();
  const out: DisproofEvidence[] = [];
  for (const entry of entries) {
    if (entry.verdict !== "disproved" || entry.evidence === undefined) continue;
    const key = JSON.stringify(entry.evidence);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(entry.evidence);
  }
  return out;
}

function uniqueSorted(values: Iterable<string>): string[] {
  return [...new Set(values)].sort();
}

/**
 * Pure layered asymmetric disproof reducer.
 * Fail-closed priority: confirmed/findings hit veto > inconclusive/incomplete consensus >
 * unanimous verified disproof with severity-tiered transitions (P0 never auto-closes).
 */
export function reduceDisproveRound(input: ReduceDisproveRoundInput): ReduceDisproveRoundResult {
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
          resolutionKind: finding.resolutionKind ?? null,
          disproveAttempts: finding.disproveAttempts ?? 0,
        },
      ];
    }),
  );

  const { touched } = mergeSeatFindings(ledger, {
    sessionId: input.sessionId,
    roundId: input.roundId,
    submissions: input.submissions,
    ...(input.findingCorroborationIdentities !== undefined
      ? { findingCorroborationIdentities: input.findingCorroborationIdentities }
      : {}),
    ...(input.seatLenses !== undefined ? { seatLenses: input.seatLenses } : {}),
    now: input.now,
  });

  const lensBySeat = new Map<string, LensTag>();
  for (const seat of input.submissions) {
    lensBySeat.set(seat.seatKey, resolveSeatLens(input, seat));
  }
  for (const seatKey of input.requiredSeats) {
    const lens = input.seatLenses?.[seatKey];
    if (lens !== undefined && !lensBySeat.has(seatKey)) lensBySeat.set(seatKey, lens);
  }
  const seatByKey = new Map(input.submissions.map((seat) => [seat.seatKey, seat]));
  const allRequiredSubmitted =
    input.requiredSeats.length > 0 &&
    input.requiredSeats.every(
      (seatKey) => input.seatStatuses[seatKey] === "submitted" && seatByKey.has(seatKey),
    );
  const targetKeys = [...new Set(input.targetFindingKeys.map(normalizeFindingKey))];
  const outcomes: DisproveOutcome[] = [];

  for (const targetKey of targetKeys) {
    const target = ledger.get(targetKey);
    if (target === undefined || target.status === "closed" || target.status === "fixed") continue;

    const entriesBySeat = new Map<string, ReviewDisproofSubmission[]>();
    for (const seat of input.submissions) {
      for (const disproof of seat.disproofs) {
        if (normalizeFindingKey(disproof.findingKey) !== targetKey) continue;
        const list = entriesBySeat.get(seat.seatKey) ?? [];
        list.push(disproof);
        entriesBySeat.set(seat.seatKey, list);
      }
    }
    const originRaisers =
      input.findingOriginRaisers?.[targetKey] ??
      input.findingOriginRaisers?.[target.findingKey] ??
      target.raisedBy;
    const originSeats =
      input.findingOriginSeats?.[targetKey] ?? input.findingOriginSeats?.[target.findingKey] ?? [];
    const allEntries = [...entriesBySeat.values()].flat();
    const confirmedBy = new Set<string>();
    for (const [seatKey, entries] of entriesBySeat) {
      if (entries.some((entry) => entry.verdict === "confirmed")) confirmedBy.add(seatKey);
    }
    for (const seat of input.submissions) {
      if (
        seat.findings.some(
          (finding) =>
            matchesStrictFindingIdentity(target, finding) ||
            (finding.findingKey !== undefined &&
              normalizeFindingKey(finding.findingKey) === target.findingKey),
        )
      ) {
        confirmedBy.add(seat.seatKey);
      }
    }
    const disprovedEntries = allEntries.filter((entry) => entry.verdict === "disproved");
    const disprovedBy = uniqueSorted(
      [...entriesBySeat.entries()]
        .filter(([, entries]) =>
          entries.some((entry) => entry.verdict === "disproved" && entry.evidence !== undefined),
        )
        .map(([seatKey]) => seatKey),
    );

    if (confirmedBy.size > 0) {
      const confirmerList = uniqueSorted(confirmedBy);
      const lenses = sortUniqueLenses([
        ...(target.raisedByLenses ?? [DEFAULT_LENS_TAG]),
        ...confirmerList.map((seatKey) => lensBySeat.get(seatKey) ?? DEFAULT_LENS_TAG),
      ]);
      const raisedBy = uniqueSorted([...target.raisedBy, ...confirmerList]);
      const historical =
        input.findingCorroborationIdentities?.[targetKey] ??
        input.findingCorroborationIdentities?.[target.findingKey];
      const unionIdentities = new Set<string>();
      if (historical !== undefined) {
        for (const identity of historical) {
          if (identity.length > 0) unionIdentities.add(identity);
        }
      }
      for (const raiser of target.raisedBy) {
        const seat = seatByKey.get(raiser);
        if (seat !== undefined) {
          unionIdentities.add(resolveSeatIdentity(seat, input.roundId));
          continue;
        }
        const originSeat = originSeats.find((candidate) => candidate.seatKey === raiser);
        if (originSeat !== undefined) {
          unionIdentities.add(resolveSeatIdentity(originSeat, target.roundId));
          continue;
        }
        if (historical === undefined) unionIdentities.add(`raiser:${raiser}`);
      }
      for (const seatKey of confirmerList) {
        const seat = seatByKey.get(seatKey);
        if (seat !== undefined) {
          unionIdentities.add(resolveSeatIdentity(seat, input.roundId));
        } else if (historical === undefined) {
          unionIdentities.add(`raiser:${seatKey}`);
        }
      }
      const next: ReviewFindingRecord = {
        ...target,
        status: "open",
        raisedBy,
        raisedByLenses: lenses,
        corroboratedCount: unionIdentities.size > 0 ? unionIdentities.size : 1,
        corroboratedLensCount: lenses.length,
        disproofEvidence: [],
        disprovedBy: [],
        closureProof: null,
        closedBy: null,
        resolutionKind: null,
        updatedAt: input.now,
      };
      ledger.set(targetKey, next);
      touched.add(targetKey);
      outcomes.push({
        findingKey: targetKey,
        status: next.status,
        reason: "DISPROVE_VETOED_BY_CONFIRM",
        confirmedBy: confirmerList,
        disprovedBy,
      });
      continue;
    }

    const hasInconclusive = allEntries.some((entry) => entry.verdict === "inconclusive");
    const hasUnverified = disprovedEntries.some((entry) => entry.evidence === undefined);
    const missingSeatDisproof =
      !allRequiredSubmitted ||
      input.requiredSeats.some(
        (seatKey) =>
          !(entriesBySeat.get(seatKey) ?? []).some(
            (entry) => entry.verdict === "disproved" && entry.evidence !== undefined,
          ),
      );
    if (hasInconclusive || hasUnverified || missingSeatDisproof) {
      outcomes.push({
        findingKey: targetKey,
        status: target.status,
        reason: "DISPROVE_INSUFFICIENT_CONSENSUS",
        confirmedBy: [],
        disprovedBy,
      });
      continue;
    }

    const evidence = uniqueEvidence(
      input.requiredSeats.flatMap((seatKey) => entriesBySeat.get(seatKey) ?? []),
    );
    const requiredSeatsInfos = input.requiredSeats
      .map((seatKey) => seatByKey.get(seatKey))
      .filter((seat): seat is DisproveSeatSubmissionInput => seat !== undefined);
    const knownOriginVendors = new Set(
      originSeats
        .map((seat) => nonEmptyVendor(seat.vendorFamily))
        .filter((vendor): vendor is string => vendor !== null),
    );
    const originAllVendorsKnown =
      originSeats.length > 0 &&
      originSeats.every((seat) => nonEmptyVendor(seat.vendorFamily) !== null);
    const independentSeats = requiredSeatsInfos.filter((seat) => {
      const modelDistinct = originSeats.every(
        (origin) => !(origin.providerId === seat.providerId && origin.model === seat.model),
      );
      if (!modelDistinct) return false;
      if (knownOriginVendors.size === 0) return true;
      const vendor = nonEmptyVendor(seat.vendorFamily);
      return vendor !== null && !knownOriginVendors.has(vendor);
    });

    const base: ReviewFindingRecord = {
      ...target,
      disproofEvidence: evidence,
      disprovedBy,
      closureProof: null,
      closedBy: null,
      resolutionKind: null,
      updatedAt: input.now,
    };
    let next: ReviewFindingRecord;
    let reason: DisproveOutcomeReason;
    if (target.severity === "P0") {
      next = { ...base, status: "disproved_candidate" };
      reason = "DISPROVE_CANDIDATE";
    } else if (target.severity === "P1") {
      const disproverVendors = new Set(
        requiredSeatsInfos
          .map((seat) => nonEmptyVendor(seat.vendorFamily))
          .filter((vendor): vendor is string => vendor !== null),
      );
      const allDisproverVendorsKnown =
        requiredSeatsInfos.length === input.requiredSeats.length &&
        requiredSeatsInfos.every((seat) => nonEmptyVendor(seat.vendorFamily) !== null);
      const singleSeatOrigin =
        originRaisers.length === 1 &&
        target.raisedBy.length <= 1 &&
        (target.corroboratedCount ?? 1) <= 1;
      const heterogeneousFromOrigin = requiredSeatsInfos.every((seat) => {
        const vendor = nonEmptyVendor(seat.vendorFamily);
        return vendor !== null && [...knownOriginVendors].every((origin) => origin !== vendor);
      });
      const autoClose =
        input.allowAutoCloseDisprovedP1 === true &&
        singleSeatOrigin &&
        originAllVendorsKnown &&
        allDisproverVendorsKnown &&
        disproverVendors.size >= 2 &&
        heterogeneousFromOrigin &&
        confirmedBy.size === 0;
      next = autoClose
        ? {
            ...base,
            status: "closed",
            closedBy: "disprove",
            resolutionKind: "disproved",
          }
        : { ...base, status: "disproved_candidate" };
      reason = autoClose ? "DISPROVE_CLOSED" : "DISPROVE_CANDIDATE";
    } else {
      if (originSeats.length === 0 || independentSeats.length === 0) {
        outcomes.push({
          findingKey: targetKey,
          status: target.status,
          reason: "DISPROVE_INSUFFICIENT_CONSENSUS",
          confirmedBy: [],
          disprovedBy,
        });
        continue;
      }
      if (!originAllVendorsKnown) {
        next = { ...base, status: "disproved_candidate" };
        reason = "DISPROVE_CANDIDATE";
      } else {
        next = {
          ...base,
          status: "closed",
          closedBy: "disprove",
          resolutionKind: "disproved",
        };
        reason = "DISPROVE_CLOSED";
      }
    }
    ledger.set(targetKey, next);
    touched.add(targetKey);
    outcomes.push({
      findingKey: targetKey,
      status: next.status,
      reason,
      confirmedBy: [],
      disprovedBy,
    });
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
  const roundStatus: ReviewRoundStatus = resolveSettlementStatus({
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
    rejectedClosures: [],
    disproveOutcomes: outcomes.sort((a, b) => a.findingKey.localeCompare(b.findingKey)),
  };
}
