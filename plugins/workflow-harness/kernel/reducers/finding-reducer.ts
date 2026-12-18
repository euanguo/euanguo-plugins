import { z } from "zod";
import { FindingSeveritySchema, type FindingSeverity } from "../../lib/condition.ts";
import type { ReviewVerdictOutput } from "../../lib/domain-types.ts";
import type { GlobalPolicy } from "../../lib/policy.ts";

/**
 * Findings are reduced by a pure function, not by prompt discipline.
 *
 * A review verdict is evidence, not a command: silence never closes a finding,
 * a closure needs a real proof, another seat can veto it, and a severity
 * upgrade revokes an earlier waiver. The reduced ledger is what routers read,
 * so a model that prints `verdict: "pass"` cannot end a loop on its own.
 */

const RANK: Readonly<Record<FindingSeverity, number>> = { P0: 0, P1: 1, P2: 2 };

export const FindingStateSchema = z.strictObject({
  findingKey: z.string().min(1).max(120), chainKey: z.string().min(1).max(120),
  severity: FindingSeveritySchema, status: z.enum(["open", "waived", "closed"]),
  title: z.string().min(1).max(240), detail: z.string().min(1).max(8000),
  file: z.string().max(1024).nullable(), line: z.number().int().min(1).nullable(),
  proof: z.string().max(8000).nullable(),
  /** Seat keys that raised or re-raised this finding. */
  raisedBy: z.array(z.string().max(160)).max(64),
  /** Hard cap of one open dispute per finding, enforced here and in the engine. */
  disputeCount: z.number().int().min(0).max(3),
  closedBy: z.string().max(160).nullable(), updatedAt: z.number().int().nonnegative(),
});

export type FindingState = z.infer<typeof FindingStateSchema>;

export interface SeatVerdict {
  readonly seatKey: string; readonly verdict: ReviewVerdictOutput;
}

export interface ReduceVerdictInput {
  readonly existing: readonly FindingState[];
  /** All seats of one review round; cross-seat veto needs them together. */
  readonly verdicts: readonly SeatVerdict[];
  readonly now: number;
}

export interface RejectedClosure {
  readonly findingKey: string; readonly seatKey: string; readonly reason: string;
}

export interface ReduceVerdictResult {
  readonly findings: readonly FindingState[]; readonly upserts: readonly FindingState[];
  readonly effectivePassed: boolean; readonly openBlocking: number;
  readonly rejectedClosures: readonly RejectedClosure[];
  readonly revokedWaivers: readonly string[];
}

function slug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/gu, "-")
    .replace(/^-+|-+$/gu, "").slice(0, 80);
}

/** Stable dedupe key: explicit chain key wins, otherwise file/line/title. */
export function deriveChainKey(input: {
  readonly chainKey?: string | undefined; readonly file?: string | undefined;
  readonly line?: number | undefined; readonly title: string;
}): string {
  const explicit = input.chainKey?.trim();
  if (explicit) return slug(explicit);
  return `${slug(input.file ?? "global")}:${input.line ?? 0}:${slug(input.title)}`;
}

function sameLocation(
  left: { readonly file: string | null; readonly line: number | null },
  right: { readonly file: string | null; readonly line: number | null },
): boolean {
  if (!left.file || !right.file || left.line === null || right.line === null) return false;
  return left.file.toLowerCase() === right.file.toLowerCase() && Math.abs(left.line - right.line) <= 5;
}

function tokens(value: string): ReadonlySet<string> {
  return new Set(value.toLowerCase().split(/[^a-z0-9\u4e00-\u9fa5]+/gu).filter(Boolean));
}

function titleSimilarity(left: string, right: string): number {
  const a = tokens(left); const b = tokens(right);
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const token of a) if (b.has(token)) shared += 1;
  return shared / (a.size + b.size - shared);
}

export function strongerSeverity(left: FindingSeverity, right: FindingSeverity): FindingSeverity {
  return RANK[left] <= RANK[right] ? left : right;
}

export function isBlockingFinding(finding: FindingState): boolean {
  return finding.status === "open" && finding.severity !== "P2";
}

/** One open dispute per finding; the engine refuses a second one. */
export function canOpenDispute(finding: FindingState): boolean {
  return finding.disputeCount < 1 && finding.status !== "closed";
}

interface IncomingFinding {
  readonly findingKey: string; readonly chainKey?: string | undefined;
  readonly severity: FindingSeverity; readonly title: string; readonly detail: string;
  readonly file?: string | undefined; readonly line?: number | undefined;
  readonly proof?: string | undefined;
}

function findMatch(
  ledger: ReadonlyMap<string, FindingState>, incoming: IncomingFinding,
): FindingState | undefined {
  const key = deriveChainKey(incoming);
  const direct = [...ledger.values()].find((finding) => finding.chainKey === key);
  if (direct) return direct;
  return [...ledger.values()].find((finding) =>
    sameLocation(finding, { file: incoming.file ?? null, line: incoming.line ?? null }) &&
    titleSimilarity(finding.title, incoming.title) >= 0.5);
}

function mergeSeatVerdicts(
  ledger: Map<string, FindingState>, seats: readonly SeatVerdict[], now: number,
): { touched: Set<string>; revokedWaivers: string[] } {
  const touched = new Set<string>();
  const revokedWaivers: string[] = [];
  for (const seat of seats) {
    for (const incoming of seat.verdict.findings) {
      const match = findMatch(ledger, incoming);
      if (!match) {
        const created: FindingState = {
          findingKey: incoming.findingKey, chainKey: deriveChainKey(incoming),
          severity: incoming.severity, status: "open", title: incoming.title, detail: incoming.detail,
          file: incoming.file ?? null, line: incoming.line ?? null, proof: incoming.proof ?? null,
          raisedBy: [seat.seatKey], disputeCount: 0, closedBy: null, updatedAt: now,
        };
        ledger.set(created.findingKey, created);
        touched.add(created.findingKey);
        continue;
      }
      const escalated = RANK[incoming.severity] < RANK[match.severity];
      const revoked = match.status === "waived" && escalated;
      const reopened = match.status === "closed" && (incoming.status === "open" || escalated);
      if (revoked) revokedWaivers.push(match.findingKey);
      const cleared = revoked || reopened;
      ledger.set(match.findingKey, {
        ...match, severity: strongerSeverity(match.severity, incoming.severity),
        status: cleared || match.status === "open" ? "open" : match.status,
        file: incoming.file ?? match.file, line: incoming.line ?? match.line,
        raisedBy: match.raisedBy.includes(seat.seatKey)
          ? match.raisedBy : [...match.raisedBy, seat.seatKey],
        proof: cleared ? null : match.proof, closedBy: cleared ? null : match.closedBy, updatedAt: now,
      });
      touched.add(match.findingKey);
    }
  }
  return { touched, revokedWaivers };
}

/**
 * Reduce one review round.
 *
 * Fail-closed rules, in order: findings merge by chain key or `file:line ±5`;
 * a severity upgrade reopens and un-waives; silences leave findings untouched;
 * a closure needs 8+ characters of proof and dies if any sibling seat re-raises
 * the same chain in the same round; an open dispute blocks direct closure.
 */
export function reduceReviewVerdict(input: ReduceVerdictInput): ReduceVerdictResult {
  const ledger = new Map<string, FindingState>(
    input.existing.map((finding) => [finding.findingKey, { ...finding }]),
  );
  const { touched, revokedWaivers } = mergeSeatVerdicts(ledger, input.verdicts, input.now);
  const rejectedClosures: RejectedClosure[] = [];

  for (const seat of input.verdicts) {
    for (const closure of seat.verdict.closures) {
      const target = ledger.get(closure.findingKey) ??
        [...ledger.values()].find((finding) => finding.chainKey === slug(closure.findingKey));
      const reject = (reason: string): void => {
        rejectedClosures.push({ findingKey: closure.findingKey, seatKey: seat.seatKey, reason });
      };
      if (!target) { reject("unknown_finding"); continue; }
      if (closure.proof.trim().length < 8) { reject("thin_proof"); continue; }
      if (target.disputeCount >= 1) { reject("dispute_open"); continue; }
      if (target.severity === "P0" && target.status === "waived") { reject("p0_waiver_open"); continue; }
      if (target.status === "closed") { reject("already_closed"); continue; }
      const retold = input.verdicts.some((other) => other.verdict.findings.some((finding) =>
        deriveChainKey(finding) === target.chainKey ||
        sameLocation(target, { file: finding.file ?? null, line: finding.line ?? null })));
      if (retold) { reject("cross_seat_veto"); continue; }
      ledger.set(target.findingKey, {
        ...target, status: "closed", proof: closure.proof.trim(),
        closedBy: seat.seatKey, updatedAt: input.now,
      });
      touched.add(target.findingKey);
    }
  }

  const findings = [...ledger.values()];
  const openBlocking = findings.filter(isBlockingFinding).length;
  const allPassed = input.verdicts.every((seat) => seat.verdict.verdict === "pass");
  return {
    findings, upserts: findings.filter((finding) => touched.has(finding.findingKey)),
    effectivePassed: allPassed && openBlocking === 0, openBlocking,
    rejectedClosures, revokedWaivers,
  };
}

/** Single-seat convenience wrapper; the reducer itself takes the whole round. */
export function reduceOneVerdict(input: {
  readonly existing: readonly FindingState[]; readonly verdict: ReviewVerdictOutput;
  readonly seatKey: string; readonly now: number;
}): ReduceVerdictResult {
  return reduceReviewVerdict({
    existing: input.existing,
    verdicts: [{ seatKey: input.seatKey, verdict: input.verdict }],
    now: input.now,
  });
}

export type WaiveDecision =
  | { readonly allowed: true; readonly code: "allowed"; readonly message: string }
  | { readonly allowed: false; readonly code: "not_a_finding" | "pending_p0_waiver"; readonly message: string };

/**
 * A P0 finding can never be waived from a thread or a CLI call.
 *
 * When `p0_waiver` is a `ui_only` gate kind, the only pass is a verified client
 * caller; everything else parks the artifact on `pending_p0_waiver` instead of
 * silently becoming a waiver. This is the runtime half of policy wall 6.
 */
export function guardArtifactWaive(input: {
  readonly finding: FindingState | null; readonly policy: GlobalPolicy;
  readonly callerVerifiedUi: boolean;
}): WaiveDecision {
  if (!input.finding) {
    return { allowed: false, code: "not_a_finding", message: "only finding artifacts can be waived" };
  }
  const needsHuman = input.finding.severity === "P0" &&
    input.policy.uiOnlyGateKinds.includes("p0_waiver");
  if (needsHuman && !input.callerVerifiedUi) {
    return {
      allowed: false, code: "pending_p0_waiver",
      message: "P0 waivers require a verified client caller; the artifact stays open on pending_p0_waiver",
    };
  }
  return { allowed: true, code: "allowed", message: "waiver accepted" };
}

export function parseFindingState(payload: unknown): FindingState | null {
  const parsed = FindingStateSchema.safeParse(payload);
  return parsed.success ? parsed.data : null;
}
