import { COOLDOWN_CONFIG_KEY, CooldownRecordSchema } from "../kernel/model-cascade.ts";
import {
  CapabilityProfileSchema,
  type CapabilityProfile, type ModelCandidate, type ReviewRoundRecord, type ReviewSeatRecord,
} from "../lib/domain-types.ts";
import { WorkflowActionError } from "./action-errors.ts";
import { MAX_INLINE_CHARS, writeSpillFile } from "./agent-format.ts";
import type { ReviewThreadPort, WorkflowHostPort } from "./ports.ts";
import type { SessionRecord, WorkflowSqliteStore } from "./store-sqlite.ts";

/** Shared helper utilities for `server/review-service.ts`. */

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

export async function readRoundDiff(host: WorkflowHostPort, session: SessionRecord, diffBaseRef: string) {
  try {
    const base = /^[0-9a-f]{7,64}$/iu.test(diffBaseRef)
      ? { kind: "commit" as const, sha: diffBaseRef }
      : "run_base" as const;
    return await host.readDiff({
      repoPath: session.repoPath,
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
