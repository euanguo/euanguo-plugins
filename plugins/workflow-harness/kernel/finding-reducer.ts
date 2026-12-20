import {
  CLOSURE_PROOF_MIN_LEN, type BlockingSeverity, type FindingSeverity,
  type FindingState, type ReviewVerdictOutput,
} from "../lib/domain-types.ts";
import type { GlobalPolicy } from "../lib/policy-schema.ts";
/**
 * Pure finding ledger reducer supporting `P0 | P1 | P2 | P3`.
 * `P3` is informational/non-blocking; default blocking threshold is `P1`.
 */
export const SEVERITY_RANK: Readonly<Record<FindingSeverity, number>> = {
  P0: 0,
  P1: 1,
  P2: 2,
  P3: 3,
};
export interface SeatVerdict {
  readonly seatKey: string;
  readonly verdict: ReviewVerdictOutput;
}
export interface ReduceVerdictInput {
  readonly existing: readonly FindingState[];
  readonly verdicts: readonly SeatVerdict[];
  readonly minBlockingSeverity?: BlockingSeverity;
  readonly now: number;
}
export interface RejectedClosure {
  readonly findingKey: string;
  readonly seatKey: string;
  readonly reason: string;
}
export interface ReduceVerdictResult {
  readonly findings: readonly FindingState[];
  readonly upserts: readonly FindingState[];
  readonly effectivePassed: boolean;
  readonly openBlocking: number;
  readonly openP0: number;
  readonly openP1: number;
  readonly openP2: number;
  readonly openP3: number;
  readonly rejectedClosures: readonly RejectedClosure[];
  readonly revokedWaivers: readonly string[];
}
export function normalizeFindingKey(raw: string): string {
  const cleaned = raw.trim().toLowerCase().replace(/[^a-z0-9._:/-]+/gu, "-").replace(/^-+|-+$/gu, "");
  return (cleaned || "finding").slice(0, 128);
}
function slug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/gu, "-").replace(/^-+|-+$/gu, "").slice(0, 80);
}
/** Dedupe chain key: explicit `chainKey` wins, else `file:line:title`. */
export function deriveChainKey(input: {
  readonly chainKey?: string | undefined;
  readonly file?: string | undefined;
  readonly line?: number | undefined;
  readonly title: string;
}): string {
  const explicit = input.chainKey?.trim();
  if (explicit) return normalizeFindingKey(explicit);
  return `${slug(input.file ?? "global")}:${input.line ?? 0}:${slug(input.title)}`.slice(0, 128);
}
function sameLocation(
  left: { readonly file: string | null; readonly line: number | null },
  right: { readonly file: string | null; readonly line: number | null },
): boolean {
  if (!left.file || !right.file || left.line === null || right.line === null) return false;
  return left.file.toLowerCase() === right.file.toLowerCase() && Math.abs(left.line - right.line) <= 5;
}
function sameFile(left: string | null | undefined, right: string | null | undefined): boolean {
  return Boolean(left && right && left.toLowerCase() === right.toLowerCase());
}
function sameSymbolAnchor(
  left: { readonly file?: string | null | undefined; readonly symbolAnchor?: string | null | undefined },
  right: { readonly file?: string | null | undefined; readonly symbolAnchor?: string | null | undefined },
  leftTitle: string,
  rightTitle: string,
): boolean {
  const leftAnchor = left.symbolAnchor?.trim();
  const rightAnchor = right.symbolAnchor?.trim();
  if (!leftAnchor || !rightAnchor || leftAnchor !== rightAnchor) return false;
  if (!sameFile(left.file ?? null, right.file ?? null)) return false;
  return titleSimilarity(leftTitle, rightTitle) >= 0.45;
}
function tokens(value: string): ReadonlySet<string> {
  const out = new Set<string>();
  const lower = value.toLowerCase();
  for (const match of lower.matchAll(/[a-z0-9]+/gu)) out.add(match[0]);
  for (const match of lower.matchAll(/[\u4e00-\u9fa5]+/gu)) {
    const run = match[0];
    if (run.length === 1) {
      out.add(run);
      continue;
    }
    for (let index = 0; index < run.length - 1; index += 1) {
      out.add(run.slice(index, index + 2));
    }
  }
  return out;
}
function titleSimilarity(left: string, right: string): number {
  const a = tokens(left);
  const b = tokens(right);
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const token of a) if (b.has(token)) shared += 1;
  return shared / (a.size + b.size - shared);
}
export function strongerSeverity(left: FindingSeverity, right: FindingSeverity): FindingSeverity {
  return SEVERITY_RANK[left] <= SEVERITY_RANK[right] ? left : right;
}
/** `P3` is never blocking; blocking checks `status === "open"` and rank <= `minBlockingSeverity`. */
export function isBlockingFinding(
  finding: Pick<FindingState, "status" | "severity">,
  minBlockingSeverity: BlockingSeverity = "P1",
): boolean {
  if (finding.status !== "open" || finding.severity === "P3") return false;
  return SEVERITY_RANK[finding.severity] <= SEVERITY_RANK[minBlockingSeverity];
}
export function countOpenBySeverity(findings: readonly Pick<FindingState, "status" | "severity">[]) {
  let openP0 = 0;
  let openP1 = 0;
  let openP2 = 0;
  let openP3 = 0;
  for (const finding of findings) {
    if (finding.status !== "open") continue;
    if (finding.severity === "P0") openP0 += 1;
    else if (finding.severity === "P1") openP1 += 1;
    else if (finding.severity === "P2") openP2 += 1;
    else openP3 += 1;
  }
  return { openP0, openP1, openP2, openP3 };
}
export function canOpenDispute(finding: FindingState): boolean {
  return finding.disputeCount < 1 && finding.status !== "closed";
}
function findMatch(
  ledger: ReadonlyMap<string, FindingState>,
  incoming: {
    readonly chainKey?: string | undefined;
    readonly file?: string | undefined;
    readonly line?: number | undefined;
    readonly title: string;
    readonly symbolAnchor?: string | null | undefined;
  },
): FindingState | undefined {
  const key = deriveChainKey(incoming);
  for (const existing of ledger.values()) {
    if (existing.chainKey === key) return existing;
  }
  for (const existing of ledger.values()) {
    if (sameSymbolAnchor(
      { file: incoming.file, symbolAnchor: incoming.symbolAnchor },
      { file: existing.file, symbolAnchor: existing.symbolAnchor },
      existing.title,
      incoming.title,
    )) return existing;
  }
  for (const existing of ledger.values()) {
    if (
      sameLocation(existing, { file: incoming.file ?? null, line: incoming.line ?? null }) &&
      titleSimilarity(existing.title, incoming.title) >= 0.5
    ) {
      return existing;
    }
  }
  return undefined;
}
function mergeSeatVerdicts(
  ledger: Map<string, FindingState>,
  seats: readonly SeatVerdict[],
  now: number,
): { touched: Set<string>; revokedWaivers: string[] } {
  const touched = new Set<string>();
  const revokedWaivers: string[] = [];
  for (const seat of seats) {
    for (const incoming of seat.verdict.findings) {
      const normalizedKey = normalizeFindingKey(incoming.findingKey);
      const match = findMatch(ledger, incoming);
      if (!match) {
        const created: FindingState = {
          findingKey: normalizedKey,
          chainKey: deriveChainKey(incoming),
          severity: incoming.severity,
          status: "open",
          title: incoming.title,
          detail: incoming.detail,
          file: incoming.file ?? null,
          line: incoming.line ?? null,
          proof: incoming.proof ?? null,
          symbolAnchor: incoming.symbolAnchor ?? null,
          raisedBy: [seat.seatKey],
          disputeCount: 0,
          closedBy: null,
          updatedAt: now,
        };
        ledger.set(created.findingKey, created);
        touched.add(created.findingKey);
        continue;
      }
      const escalated = SEVERITY_RANK[incoming.severity] < SEVERITY_RANK[match.severity];
      const revoked = match.status === "waived" && escalated;
      const reopened = match.status === "closed" && (incoming.status === "open" || escalated);
      if (revoked) revokedWaivers.push(match.findingKey);
      const cleared = revoked || reopened;
      ledger.set(match.findingKey, {
        ...match,
        severity: strongerSeverity(match.severity, incoming.severity),
        status: cleared || match.status === "open" ? "open" : match.status,
        file: incoming.file ?? match.file,
        line: incoming.line ?? match.line,
        symbolAnchor: incoming.symbolAnchor ?? match.symbolAnchor ?? null,
        raisedBy: match.raisedBy.includes(seat.seatKey) ? match.raisedBy : [...match.raisedBy, seat.seatKey],
        proof: cleared ? null : match.proof,
        closedBy: cleared ? null : match.closedBy,
        ...(revoked ? { waiveReason: null } : {}),
        updatedAt: now,
      });
      touched.add(match.findingKey);
    }
  }
  return { touched, revokedWaivers };
}
function payloadMatchesTarget(
  incoming: {
    readonly findingKey: string;
    readonly chainKey?: string | undefined;
    readonly file?: string | undefined;
    readonly line?: number | undefined;
    readonly title: string;
    readonly symbolAnchor?: string | null | undefined;
  },
  target: FindingState,
): boolean {
  if (normalizeFindingKey(incoming.findingKey) === target.findingKey) return true;
  if (deriveChainKey(incoming) === target.chainKey) return true;
  if (sameSymbolAnchor(
    { file: incoming.file, symbolAnchor: incoming.symbolAnchor },
    { file: target.file, symbolAnchor: target.symbolAnchor },
    target.title,
    incoming.title,
  )) return true;
  return sameLocation(target, { file: incoming.file ?? null, line: incoming.line ?? null }) &&
    titleSimilarity(target.title, incoming.title) >= 0.5;
}
export function reduceReviewVerdict(input: ReduceVerdictInput): ReduceVerdictResult {
  const minBlockingSeverity = input.minBlockingSeverity ?? "P1";
  const ledger = new Map<string, FindingState>(
    input.existing.map((finding) => [finding.findingKey, { ...finding }]),
  );
  const { touched, revokedWaivers } = mergeSeatVerdicts(ledger, input.verdicts, input.now);
  const rejectedClosures: RejectedClosure[] = [];
  const handledClosures = new Set<string>();
  for (const seat of input.verdicts) {
    for (const closure of seat.verdict.closures) {
      const normalized = normalizeFindingKey(closure.findingKey);
      const target = ledger.get(normalized) ??
        [...ledger.values()].find((finding) => finding.chainKey === normalized);
      const reject = (reason: string): void => {
        rejectedClosures.push({ findingKey: closure.findingKey, seatKey: seat.seatKey, reason });
      };
      if (!target) { reject("unknown_finding"); continue; }
      // Duplicate closures across seats (or stale closures of findings already closed in an
      // earlier round) are no-ops, not rejections: they must not inflate the round summary.
      if (target.status === "closed" || handledClosures.has(target.findingKey)) continue;
      if (closure.proof.trim().length < CLOSURE_PROOF_MIN_LEN) { reject("thin_proof"); continue; }
      if (target.disputeCount >= 1) { reject("dispute_open"); continue; }
      if (target.severity === "P0" && target.status === "waived") { reject("p0_waiver_open"); continue; }
      const vetoed = input.verdicts.some((other) =>
        other.seatKey !== seat.seatKey &&
        other.verdict.findings.some((finding) => payloadMatchesTarget(finding, target)));
      if (vetoed) { reject("cross_seat_veto"); continue; }
      handledClosures.add(target.findingKey);
      ledger.set(target.findingKey, {
        ...target,
        status: "closed",
        proof: closure.proof.trim(),
        closedBy: seat.seatKey,
        updatedAt: input.now,
      });
      touched.add(target.findingKey);
    }
  }
  const findings = [...ledger.values()];
  const counts = countOpenBySeverity(findings);
  const openBlocking = findings.filter((finding) => isBlockingFinding(finding, minBlockingSeverity)).length;
  return {
    findings,
    upserts: findings.filter((finding) => touched.has(finding.findingKey)),
    effectivePassed: input.verdicts.length > 0 && openBlocking === 0,
    openBlocking,
    ...counts,
    rejectedClosures,
    revokedWaivers,
  };
}
export type WaiveDecision =
  | { readonly allowed: true; readonly code: "allowed"; readonly message: string }
  | { readonly allowed: false; readonly code: "not_found" | "pending_p0_waiver"; readonly message: string };
/** P0 waivers strictly require a verified UI client when `p0_waiver` is in `policy.uiOnlyLocks`. */
export function guardFindingWaive(input: {
  readonly finding: FindingState | null;
  readonly policy: Pick<GlobalPolicy, "uiOnlyLocks">;
  readonly callerVerifiedUi: boolean;
}): WaiveDecision {
  if (!input.finding) {
    return { allowed: false, code: "not_found", message: "finding does not exist" };
  }
  const needsHuman = input.finding.severity === "P0" && input.policy.uiOnlyLocks.includes("p0_waiver");
  if (needsHuman && !input.callerVerifiedUi) {
    return {
      allowed: false,
      code: "pending_p0_waiver",
      message: "P0 waivers require a verified UI client; finding remains open",
    };
  }
  return { allowed: true, code: "allowed", message: "waiver accepted" };
}
