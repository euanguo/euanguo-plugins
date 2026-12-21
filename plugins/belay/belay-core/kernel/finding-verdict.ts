import {
  DEFAULT_LENS_TAG,
  type LensTag,
  type LensVerdict,
  type ReviewFindingRecord,
  type ReviewRoundStatus,
  type ReviewSeatStatus,
} from "../domain/index.ts";

function compareStrings(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

export function resolveLensVerdicts(input: {
  readonly requiredSeats: readonly string[];
  readonly seatStatuses: Readonly<Record<string, ReviewSeatStatus>>;
  readonly seatLensBySeat: ReadonlyMap<string, LensTag>;
  readonly blockingFindings: readonly Pick<ReviewFindingRecord, "raisedByLenses">[];
}): LensVerdict[] {
  const grouped = new Map<LensTag, string[]>();
  for (const seatKey of input.requiredSeats) {
    const lens = input.seatLensBySeat.get(seatKey) ?? DEFAULT_LENS_TAG;
    const seats = grouped.get(lens) ?? [];
    seats.push(seatKey);
    grouped.set(lens, seats);
  }
  const lenses = [...grouped.keys()].sort(compareStrings);
  const verdicts: LensVerdict[] = [];
  for (const lens of lenses) {
    const seatKeys = [...(grouped.get(lens) ?? [])].sort(compareStrings);
    const statuses = seatKeys.map((seatKey) => input.seatStatuses[seatKey]);
    let status: LensVerdict["status"];
    if (statuses.some((s) => s === "failed")) {
      status = "failed";
    } else if (statuses.some((s) => s === "cancelled")) {
      status = "cancelled";
    } else if (statuses.some((s) => s === "running" || s === undefined)) {
      status = "running";
    } else {
      const hasOpenBlockingForLens = input.blockingFindings.some((finding) => {
        const lenses = finding.raisedByLenses ?? [DEFAULT_LENS_TAG];
        return lenses.includes(lens);
      });
      const allSubmitted = statuses.every((s) => s === "submitted");
      status = allSubmitted && !hasOpenBlockingForLens ? "passed" : "failed";
    }
    verdicts.push({ lens, status, seatKeys });
  }
  return verdicts;
}

export function resolveSettlementStatus(input: {
  readonly requiredSeats: readonly string[];
  readonly seatStatuses: Readonly<Record<string, ReviewSeatStatus>>;
  readonly openBlocking: number;
  readonly lensVerdicts: readonly LensVerdict[];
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
  const allLensesPassed = input.lensVerdicts.every((verdict) => verdict.status === "passed");
  return input.openBlocking === 0 && allLensesPassed ? "passed" : "failed";
}
