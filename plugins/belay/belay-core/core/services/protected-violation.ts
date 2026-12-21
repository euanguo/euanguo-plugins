import type { ClockPort, HashPort } from "../../ports/index.ts";
import type { BelayStores } from "./context.ts";
import { makePrefixedId } from "./context.ts";

export type ProtectedViolationSource =
  "pre_edit" | "pre_commit" | "commit" | "worktree_merge" | "audit" | "gate" | "accept" | "finish";

interface ProtectedViolationContext {
  readonly stores: BelayStores;
  readonly clock: ClockPort;
  readonly hash: HashPort;
}

export interface RecordProtectedViolationInput {
  readonly sessionId: string;
  readonly repoPath: string;
  readonly headSha: string | null;
  readonly treeContentDigest: string;
  readonly paths: readonly string[];
  readonly source: ProtectedViolationSource;
}

export interface RecordProtectedViolationClearedInput {
  readonly sessionId: string;
  readonly repoPath: string;
  readonly headSha: string | null;
  readonly treeContentDigest: string;
  readonly source: ProtectedViolationSource;
}

interface LatestProtectedState {
  readonly kind: "violation" | "cleared";
  readonly paths: readonly string[];
}

function parsePaths(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function findLatestProtectedState(
  stores: BelayStores,
  sessionId: string,
): LatestProtectedState | null {
  const event = stores.ledger.getLatestProtectedViolationEvent(sessionId);
  if (event === null) return null;
  if (event.eventType === "protected_violation") {
    return { kind: "violation", paths: parsePaths(event.payload.paths) };
  }
  if (event.eventType === "protected_violation_cleared") {
    return { kind: "cleared", paths: [] };
  }
  return null;
}

/** Appends a structured `protected_violation` event with sorted unique paths. */
export function recordProtectedViolation(
  ctx: ProtectedViolationContext,
  input: RecordProtectedViolationInput,
): void {
  const paths = [...new Set(input.paths.map((p) => p.trim()).filter((p) => p.length > 0))].sort();
  const now = ctx.clock.nowMs();
  ctx.stores.ledger.appendEvent({
    eventId: makePrefixedId("evt", ctx.hash),
    sessionId: input.sessionId,
    eventType: "protected_violation",
    payload: {
      repoPath: input.repoPath,
      headSha: input.headSha,
      treeContentDigest: input.treeContentDigest,
      paths,
      source: input.source,
      blockedAt: now,
    },
    nowMs: now,
  });
}

/** Writes `protected_violation_cleared` only when an un-cleared violation is active. */
export function recordProtectedViolationCleared(
  ctx: ProtectedViolationContext,
  input: RecordProtectedViolationClearedInput,
): void {
  const latest = findLatestProtectedState(ctx.stores, input.sessionId);
  if (latest === null || latest.kind !== "violation") {
    return;
  }
  const now = ctx.clock.nowMs();
  ctx.stores.ledger.appendEvent({
    eventId: makePrefixedId("evt", ctx.hash),
    sessionId: input.sessionId,
    eventType: "protected_violation_cleared",
    payload: {
      repoPath: input.repoPath,
      headSha: input.headSha,
      treeContentDigest: input.treeContentDigest,
      source: input.source,
      clearedAt: now,
    },
    nowMs: now,
  });
}

/** Returns active protected violation paths, or `[]` when the latest state is cleared/absent. */
export function getActiveProtectedViolations(stores: BelayStores, sessionId: string): string[] {
  const latest = findLatestProtectedState(stores, sessionId);
  if (latest === null || latest.kind !== "violation") return [];
  return [...latest.paths];
}
