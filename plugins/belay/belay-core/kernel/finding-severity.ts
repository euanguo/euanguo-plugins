import type { FindingSeverity, MinBlockingSeverity, ReviewFindingRecord } from "../domain/index.ts";

export const SEVERITY_RANK: Readonly<Record<FindingSeverity, number>> = {
  P0: 0,
  P1: 1,
  P2: 2,
  P3: 3,
};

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
 * Open and `disproved_candidate` findings with rank `<= minBlockingSeverity` block;
 * disputed findings also remain blocking while their severity is at or above
 * `minBlockingSeverity` (e.g. disputed P2 blocks when `minBlockingSeverity === "P2"`).
 * `disproved_candidate` stays blocking until UI/AuthorityPort confirmation or a new
 * trusted review closure.
 */
export function isBlockingFinding(
  finding: Pick<ReviewFindingRecord, "status" | "severity">,
  minBlockingSeverity: MinBlockingSeverity = "P1",
): boolean {
  if (finding.severity === "P3") return false;
  const active =
    finding.status === "open" ||
    finding.status === "disproved_candidate" ||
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
      finding.status !== "disproved_candidate" &&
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
