import { COOLDOWN_CONFIG_KEY, CooldownRecordSchema } from "../kernel/model-cascade.ts";
import {
  CapabilityProfileSchema,
  type CapabilityProfile, type FindingSeverity, type FindingState, type ModelCandidate,
  type ReviewRoundRecord, type ReviewSeatRecord,
} from "../lib/domain-types.ts";
import { WorkflowActionError } from "./action-errors.ts";
import { MAX_INLINE_CHARS, writeSpillFile } from "./agent-format.ts";
import type { ReviewThreadPort, WorkflowHostPort } from "./ports.ts";
import type { SessionService } from "./session-service.ts";
import type { SessionRecord, WorkflowSqliteStore } from "./store-sqlite.ts";

/** Helper utilities for `server/review-service.ts`. */

export const DEFAULT_SEATS = ["correctness-and-edges", "simplicity-and-blast-radius"] as const;

export function liveSeatsOf(round: ReviewRoundRecord): ReviewSeatRecord[] {
  return round.seats.filter((seat) => seat.status !== "stale");
}

export function formatZodIssue(error: {
  readonly issues: readonly { readonly path: readonly PropertyKey[]; readonly message: string }[];
}): string {
  const first = error.issues[0];
  if (!first) return "invalid payload structure";
  const pathText = first.path.length > 0 ? first.path.map(String).join(".") : "(root)";
  return `${pathText}: ${first.message}`;
}

export function seatSlug(raw: string, index: number): string {
  const slug = raw.toLowerCase().replace(/[^a-z0-9._-]+/gu, "-").replace(/^-+|-+$/gu, "").slice(0, 48);
  return slug || `seat-${index + 1}`;
}

export function loadReviewProfile(store: WorkflowSqliteStore, profileId: string): CapabilityProfile {
  const parsed = CapabilityProfileSchema.safeParse(store.getConfigSync(`profile:${profileId}`));
  if (!parsed.success) {
    throw new WorkflowActionError("PROFILE_NOT_FOUND", `capability profile "${profileId}" does not exist`);
  }
  return parsed.data;
}

/** Resolve cascade entries against the host's live provider catalog so short slugs match exact models. */
export async function resolveProfileCandidates(
  profile: CapabilityProfile,
  threads: Pick<ReviewThreadPort, "resolveCandidate">,
  hostId?: string,
): Promise<CapabilityProfile> {
  if (!threads.resolveCandidate) return profile;
  const resolved: ModelCandidate[] = [];
  for (const candidate of profile.modelCascade) {
    const matched = await threads.resolveCandidate(candidate, hostId).catch(() => candidate);
    if (matched) resolved.push(matched);
  }
  return resolved.length > 0 ? { ...profile, modelCascade: resolved } : profile;
}

export function loadActiveCooldowns(store: WorkflowSqliteStore, nowMs: number) {
  const raw = store.getConfigSync(COOLDOWN_CONFIG_KEY);
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    const parsed = CooldownRecordSchema.safeParse(item);
    if (parsed.success && parsed.data.untilMs > nowMs) out.push(parsed.data);
  }
  return out;
}

export function persistFailureCooldown(
  store: WorkflowSqliteStore,
  candidate: ModelCandidate,
  nowMs: number,
  durationMs: number,
  reason: string,
  poolKey?: string,
): void {
  const existing = loadActiveCooldowns(store, nowMs).filter(
    (c) => !(c.providerId === candidate.providerId && c.model === candidate.model),
  );
  existing.push({
    providerId: candidate.providerId,
    model: candidate.model,
    ...(poolKey ? { quotaPoolKey: poolKey } : {}),
    untilMs: nowMs + durationMs,
    reason: reason.slice(0, 500),
  });
  store.setConfigSync(COOLDOWN_CONFIG_KEY, existing.slice(-200), nowMs);
}

export async function readRoundDiff(
  host: WorkflowHostPort,
  session: SessionRecord,
  diffBaseRef: string,
  repoPath: string = session.repoPath,
) {
  try {
    const trimmed = diffBaseRef.trim();
    const lower = trimmed.toLowerCase();
    let base: "run_base" | "last_checkpoint" | "head" | { readonly kind: "commit"; readonly sha: string };
    if (/^[0-9a-f]{7,64}$/iu.test(trimmed)) {
      base = { kind: "commit", sha: trimmed };
    } else if (lower === "head") {
      base = "head";
    } else if (lower === "run_base") {
      base = "run_base";
    } else if (lower === "last_checkpoint") {
      base = "last_checkpoint";
    } else {
      try {
        const inspected = await host.inspectWorkspace({ repoPath, diffBaseRef: trimmed });
        base = inspected.resolvedDiffBaseSha
          ? { kind: "commit", sha: inspected.resolvedDiffBaseSha }
          : "run_base";
      } catch {
        base = "run_base";
      }
    }
    return await host.readDiff({
      repoPath,
      base,
      ...(base === "run_base" && session.baseSha ? { baseSha: session.baseSha } : {}),
      mode: "inline",
    });
  } catch {
    return { stat: "(diff unavailable)", patch: "", filesChanged: [], truncated: false };
  }
}

export function maybeSpillReviewReport(reportPayload: unknown, dataDir: string, roundId: string): string | null {
  if (JSON.stringify(reportPayload, null, 2).length <= MAX_INLINE_CHARS) return null;
  try {
    return writeSpillFile(reportPayload, dataDir, `review-${roundId}`);
  } catch {
    return null;
  }
}

export interface FindingsQuery {
  readonly findingKey?: string | undefined;
  readonly status?: "open" | "waived" | "closed" | "all" | undefined;
  readonly severity?: FindingSeverity | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

export function queryFindings(all: readonly FindingState[], query: FindingsQuery) {
  const severityOrder: Readonly<Record<FindingSeverity, number>> = { P0: 0, P1: 1, P2: 2, P3: 3 };
  const filtered = all
    .filter((finding) =>
      (!query.findingKey || finding.findingKey === query.findingKey) &&
      (!query.status || query.status === "all" || finding.status === query.status) &&
      (!query.severity || finding.severity === query.severity))
    .sort((left, right) =>
      severityOrder[left.severity] - severityOrder[right.severity] ||
      right.updatedAt - left.updatedAt);
  let openP0 = 0; let openP1 = 0; let openP2 = 0; let openP3 = 0;
  for (const finding of all) {
    if (finding.status !== "open") continue;
    if (finding.severity === "P0") openP0 += 1;
    else if (finding.severity === "P1") openP1 += 1;
    else if (finding.severity === "P2") openP2 += 1;
    else openP3 += 1;
  }
  const offset = query.offset ?? 0;
  const findings = query.limit
    ? filtered.slice(offset, offset + query.limit)
    : filtered.slice(offset);
  return { findings, total: filtered.length, openP0, openP1, openP2, openP3 };
}

export async function captureReadonlyDigest(
  host: WorkflowHostPort,
  repoPath: string,
): Promise<string | null> {
  return host.captureScopedFileHashes({
    repoPath,
    scopes: ["**"],
    includeUntracked: true,
  }).then((snapshot) => snapshot.digest).catch(() => null);
}

const DEFAULT_SOFT_TIMEOUT_MIN = 12;

export function createReviewTimers(deps: {
  readonly store: WorkflowSqliteStore; readonly threads: ReviewThreadPort;
  readonly sessions: Pick<SessionService, "recordEvent">;
  readonly logger: { warn(msg: string, fields?: Readonly<Record<string, unknown>>): void };
  readonly softTimeoutMsFor?: (minutes: number) => number;
}) {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const nudged = new Set<string>();
  const clear = (roundId: string): void => {
    const timer = timers.get(roundId);
    if (timer !== undefined) { clearTimeout(timer); timers.delete(roundId); }
  };
  async function nudge(roundId: string, min: number): Promise<void> {
    clear(roundId);
    const round = deps.store.getReviewRound(roundId);
    if (!round || round.status !== "running") return;
    for (const seat of liveSeatsOf(round)) {
      if (seat.status !== "running" || !seat.threadId || nudged.has(seat.id)) continue;
      nudged.add(seat.id);
      const notice = `[wh_review] Time budget notice (${min}m): stop reading unrelated files, converge on real defects in the diff, and call wh_submit_review now.`;
      await deps.threads.send(seat.threadId, notice).catch((error) => deps.logger.warn("failed to nudge review seat", { roundId, seatKey: seat.seatKey, error: String(error) }));
      deps.sessions.recordEvent(round.sessionId, "review_seat_nudged", "host", { roundId, seatKey: seat.seatKey, softTimeoutMin: min });
    }
  }
  return {
    clear,
    schedule(roundId: string, requestedMin: number | undefined, maxMin: number): void {
      clear(roundId);
      const min = Math.min(maxMin, Math.max(1, requestedMin ?? DEFAULT_SOFT_TIMEOUT_MIN));
      const timer = setTimeout(() => { void nudge(roundId, min); }, deps.softTimeoutMsFor ? deps.softTimeoutMsFor(min) : min * 60_000);
      (timer as { unref?: () => void }).unref?.();
      timers.set(roundId, timer);
    },
    dispose(): void { for (const t of timers.values()) clearTimeout(t); timers.clear(); nudged.clear(); },
  };
}

export async function cancelReviewRound(deps: {
  readonly store: WorkflowSqliteStore; readonly threads: ReviewThreadPort;
  readonly sessions: Pick<SessionService, "recordEvent">; readonly nowMs: () => number;
  readonly notify: (sessionId?: string | null) => void; readonly clearTimer: (roundId: string) => void;
}, input: { readonly sessionId?: string | undefined; readonly roundId: string; readonly reason?: string | undefined }) {
  const round = deps.store.getReviewRound(input.roundId);
  if (!round || (input.sessionId && round.sessionId !== input.sessionId)) throw new WorkflowActionError("ROUND_NOT_FOUND", `review round "${input.roundId}" not found`);
  deps.clearTimer(round.id);
  if (round.status !== "running") return { round };
  const now = deps.nowMs();
  const reason = input.reason?.trim() || "Cancelled by caller";
  const stopThreadIds: string[] = [];
  for (const seat of round.seats) {
    if (seat.status !== "pending" && seat.status !== "running") continue;
    deps.store.putReviewSeat({ ...seat, status: "cancelled", error: reason, finishedAt: now });
    if (seat.threadId) stopThreadIds.push(seat.threadId);
  }
  deps.store.putReviewRound({
    id: round.id, sessionId: round.sessionId, status: "cancelled", diffBaseRef: round.diffBaseRef,
    repoPath: round.repoPath, profileId: round.profileId, heterogeneity: round.heterogeneity,
    skillNames: round.skillNames, minBlockingSeverity: round.minBlockingSeverity,
    beforeFingerprint: round.beforeFingerprint, readonlyDigest: round.readonlyDigest,
    summary: `Cancelled: ${reason}`, spillPath: round.spillPath, notified: true, createdAt: round.createdAt, finishedAt: now,
  });
  await Promise.allSettled(stopThreadIds.map((id) => deps.threads.stop(id)));
  deps.sessions.recordEvent(round.sessionId, "review_cancelled", "agent", { roundId: round.id, reason });
  deps.notify(round.sessionId);
  return { round: deps.store.getReviewRound(round.id)! };
}

export function parseRawVerdictOutput(raw: unknown): { ok: true; value: unknown } | { ok: false; error: string; hint: string } {
  if (typeof raw !== "string") return { ok: true, value: raw };
  let trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/iu.exec(trimmed);
  if (fenced) trimmed = fenced[1]!.trim();
  try { return { ok: true, value: JSON.parse(trimmed) }; } catch {
    return { ok: false, error: "INVALID_REVIEW_VERDICT", hint: "output was a string that could not be parsed as JSON; pass a ReviewVerdictOutput object and resubmit with the same roundId, seatKey, and fence." };
  }
}
