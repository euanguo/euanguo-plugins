import {
  canOpenDispute, guardFindingWaive,
} from "../kernel/finding-reducer.ts";
import {
  assignHeterogeneousSeats, FAILURE_COOLDOWN_MS, selectSeatModel, type HeterogeneityMode,
} from "../kernel/model-cascade.ts";
import { MAX_DIFF_CHARS } from "../kernel/review-prompt.ts";
import { writeSpillFile } from "./agent-format.ts";
import {
  CapabilityProfileSchema, ReviewVerdictOutputSchema,
  type BlockingSeverity, type FindingSeverity, type FindingState, type ModelCandidate,
} from "../lib/domain-types.ts";
import type { EffectivePolicy } from "../lib/policy-schema.ts";
import { WorkflowActionError } from "./action-errors.ts";
import type { SpawnNonceRegistry } from "./bb-adapters.ts";
import type {
  ClockPort, HashPort, LoggerPort, ReviewThreadPort, WorkflowHostRouter, WorkflowSkillPort,
} from "./ports.ts";
import {
  cancelReviewRound, captureReadonlyDigest, createReviewTimers, formatZodIssue,
  liveSeatsOf, loadActiveCooldowns, loadReviewProfile,
  parseRawVerdictOutput, persistFailureCooldown, queryFindings, readRoundDiff,
  resolveProfileCandidates, seatSlug,
} from "./review-helpers.ts";
import { resolveReviewSkillNames, resolveReviewStartOptions } from "./review-defaults.ts";
import { createReviewSeatSpawner } from "./review-seat-spawner.ts";
import { createReviewSettler } from "./review-settle.ts";
import type { SessionService, TargetInput } from "./session-service.ts";
import type { SkillPackStore } from "./skill-pack-store.ts";
import type { WorkflowSqliteStore } from "./store-sqlite.ts";

/**
 * Heterogeneous blind-review service.
 * Enforces read-only tree checks, immediate schema validation on `wh_submit_review`,
 * failure cascade retry (old seat preserved as `stale`), fail-closed `incomplete`
 * on unsubmitted idle seats, and ONE consolidated TOON wakeup per round.
 */

export interface ReviewServiceDeps {
  readonly store: WorkflowSqliteStore;
  readonly hosts: WorkflowHostRouter;
  readonly threads: ReviewThreadPort;
  readonly skills: WorkflowSkillPort;
  readonly spawnNonces: SpawnNonceRegistry;
  readonly clock: ClockPort;
  readonly hash: HashPort;
  readonly logger: LoggerPort;
  readonly sessions: SessionService;
  readonly skillPackStore?: SkillPackStore | undefined;
  readonly getEffectivePolicy: (projectId?: string | null) => EffectivePolicy;
  readonly getDataDir: () => string;
  readonly notify: (sessionId?: string | null) => void;
  readonly softTimeoutMsFor?: (minutes: number) => number;
}

export function createReviewService(deps: ReviewServiceDeps) {
  const timers = createReviewTimers({
    store: deps.store, threads: deps.threads, sessions: deps.sessions, logger: deps.logger,
    ...(deps.softTimeoutMsFor ? { softTimeoutMsFor: deps.softTimeoutMsFor } : {}),
  });
  const resolveReviewEnvId = async (projectId: string, sessionRepoPath: string, sessionEnvId: string, reviewRepoPath: string) =>
    reviewRepoPath === sessionRepoPath
      ? sessionEnvId
      : ((await deps.threads.resolveEnvironmentId?.(projectId, reviewRepoPath).catch(() => "")) ?? "");
  const maybeSpillDiff = (roundId: string, diff: { readonly stat: string; readonly patch: string; readonly truncated: boolean }): string | null => {
    const raw = `${diff.stat}\n\n${diff.patch}`.trim();
    if (!diff.truncated && raw.length <= MAX_DIFF_CHARS) return null;
    try { return writeSpillFile(raw, deps.getDataDir(), `review-diff-${roundId}`); } catch { return null; }
  };
  const spawnOneSeat = createReviewSeatSpawner({
    store: deps.store,
    threads: deps.threads,
    skills: deps.skills,
    clock: deps.clock,
    hash: deps.hash,
  });
  const trySettleRound = createReviewSettler({
    store: deps.store, threads: deps.threads, sessions: deps.sessions, clock: deps.clock,
    logger: deps.logger, getDataDir: deps.getDataDir, notify: deps.notify, clearTimer: timers.clear,
  });

  async function start(input: TargetInput & {
    readonly sessionId?: string | undefined;
    readonly seats?: readonly string[] | undefined;
    readonly profile?: string | undefined;
    readonly model?: string | undefined;
    readonly providerId?: string | undefined;
    readonly reasoningLevel?: ModelCandidate["reasoningLevel"];
    readonly diffBaseRef?: string | undefined;
    readonly minBlockingSeverity?: BlockingSeverity | undefined;
    readonly heterogeneity?: HeterogeneityMode | undefined;
    readonly skills?: readonly string[] | undefined;
    readonly instructions?: string | undefined;
    readonly softTimeoutMin?: number | undefined;
  }) {
    const session = await deps.sessions.ensureForCall(input, "Blind review");
    const sessionHostId = await deps.sessions.resolveSessionHostId(session);
    const host = deps.hosts.forHost(sessionHostId);
    const policy = deps.getEffectivePolicy(session.projectId);
    const playbook = await deps.sessions.loadPlaybookFor(session);
    const activePhase = playbook?.phases.find((phase) => phase.id === session.activePhaseId) ?? null;
    const { requestedSeats, profileId, heterogeneity, minBlockingSeverity } =
      resolveReviewStartOptions(activePhase, input);
    if (requestedSeats.length > policy.maxReviewSeats) {
      throw new WorkflowActionError(
        "MAX_REVIEW_SEATS_EXCEEDED",
        `requested ${requestedSeats.length} seats; policy maxReviewSeats=${policy.maxReviewSeats}`,
      );
    }
    const profile = await resolveProfileCandidates(
      loadReviewProfile(deps.store, profileId),
      deps.threads,
      sessionHostId,
    );
    const seatKeys = requestedSeats.map((raw, idx) => seatSlug(raw, idx));
    const assignments = assignHeterogeneousSeats({
      seatKeys,
      profile,
      heterogeneity,
      cooldowns: loadActiveCooldowns(deps.store, deps.clock.nowMs()),
      nowMs: deps.clock.nowMs(),
      ...(input.model
        ? {
          override: {
            model: input.model,
            ...(input.providerId ? { providerId: input.providerId } : {}),
            ...(input.reasoningLevel ? { reasoningLevel: input.reasoningLevel } : {}),
          },
        }
        : {}),
    });
    if (!assignments.ok) {
      throw new WorkflowActionError("NO_HEALTHY_REVIEW_MODEL", assignments.reasons.join("; "));
    }

    const reviewRepoPath = input.repoPath?.trim() || session.repoPath;
    const readonlyDigest = await captureReadonlyDigest(host, reviewRepoPath);
    if (input.repoPath?.trim() && readonlyDigest === null) {
      throw new WorkflowActionError(
        "REVIEW_REPO_UNAVAILABLE",
        `cannot snapshot git working tree at "${reviewRepoPath}" for read-only review`,
      );
    }
    const diffBaseRef = input.diffBaseRef ?? session.baseSha ?? "HEAD";
    const diff = await readRoundDiff(host, session, diffBaseRef, reviewRepoPath);
    const openFindings = deps.store.listFindings(session.sessionId);
    const now = deps.clock.nowMs();
    const roundId = `rev_${deps.hash.randomNonce().slice(0, 12)}`;

    const skillNames = await resolveReviewSkillNames({
      skillPackStore: deps.skillPackStore,
      projectKey: session.projectKey,
      repoPath: session.repoPath,
      hostId: sessionHostId,
      packId: activePhase?.skillPackId,
      profileSkills: profile.skills,
      extraSkills: input.skills,
    });

    deps.store.putReviewRound({
      id: roundId, sessionId: session.sessionId, status: "running", diffBaseRef,
      repoPath: reviewRepoPath, profileId, heterogeneity, skillNames: [...skillNames],
      minBlockingSeverity, beforeFingerprint: null, readonlyDigest,
      summary: null, spillPath: null, notified: false, createdAt: now, finishedAt: null,
    });
    const reviewEnvironmentId = await resolveReviewEnvId(
      session.projectId, session.repoPath, session.environmentId, reviewRepoPath,
    );
    const diffSpillPath = maybeSpillDiff(roundId, diff);
    for (let i = 0; i < assignments.seats.length; i += 1) {
      const a = assignments.seats[i]!;
      await spawnOneSeat({
        session, hostId: sessionHostId, roundId, seatKey: a.seatKey, angle: requestedSeats[i] ?? a.seatKey, fence: 1,
        candidate: a.candidate, vendorFamily: a.vendorFamily, degraded: a.degraded,
        repoPath: reviewRepoPath, environmentId: reviewEnvironmentId, diffBaseRef,
        diffStat: diff.stat, diffPatch: diff.patch, diffSpillPath, openFindings, skillNames,
        ...(input.instructions ? { extraInstructions: input.instructions } : {}),
      });
    }

    timers.schedule(roundId, input.softTimeoutMin, policy.maxActiveDurationMin);
    deps.sessions.recordEvent(session.sessionId, "review_started", "agent", {
      roundId, seats: seatKeys, diffBaseRef, repoPath: reviewRepoPath,
    });
    deps.notify(session.sessionId);
    return { sessionId: session.sessionId, round: deps.store.getReviewRound(roundId)! };
  }

  async function submitReview(input: {
    readonly callerThreadId: string;
    readonly roundId: string;
    readonly seatKey: string;
    readonly fence: number;
    readonly output: unknown;
  }) {
    const round = deps.store.getReviewRound(input.roundId);
    if (!round) return { accepted: false, error: "ROUND_NOT_FOUND", hint: `round "${input.roundId}" does not exist` };
    const seat = round.seats.find((s) => s.seatKey === input.seatKey && s.fence === input.fence && s.status === "running");
    if (!seat) return { accepted: false, error: "STALE_OR_UNKNOWN_SEAT", hint: "check exact roundId, seatKey, and fence from your prompt" };
    if (seat.threadId !== input.callerThreadId) {
      return { accepted: false, error: "THREAD_MISMATCH", hint: "only the assigned review seat thread may submit this seat" };
    }

    const normalized = parseRawVerdictOutput(input.output);
    if (!normalized.ok) {
      return { accepted: false, error: normalized.error, hint: normalized.hint };
    }
    const parsed = ReviewVerdictOutputSchema.safeParse(normalized.value);
    if (!parsed.success) {
      return {
        accepted: false,
        error: "INVALID_REVIEW_VERDICT",
        hint: `${formatZodIssue(parsed.error)}. Fix output and resubmit wh_submit_review with the same roundId, seatKey, and fence.`,
      };
    }

    const session = deps.store.getSession(round.sessionId);
    if (session && round.readonlyDigest) {
      const reviewRepoPath = round.repoPath ?? session.repoPath;
      const host = deps.hosts.forHost(await deps.sessions.resolveSessionHostId(session));
      const afterDigest = await captureReadonlyDigest(host, reviewRepoPath);
      if (afterDigest && afterDigest !== round.readonlyDigest) {
        deps.store.putReviewSeat({
          ...seat,
          status: "failed",
          error: `READONLY_VIOLATION: working tree content changed during blind review (${reviewRepoPath})`,
          finishedAt: deps.clock.nowMs(),
        });
        await trySettleRound(round.id);
        return { accepted: false, error: "READONLY_VIOLATION", hint: "working-tree content changed during blind review; start a new round" };
      }
    }

    deps.store.putReviewSeat({
      ...seat,
      status: "submitted",
      verdict: parsed.data,
      error: null,
      finishedAt: deps.clock.nowMs(),
    });
    await trySettleRound(round.id);
    return { accepted: true, roundId: round.id, seatKey: seat.seatKey, verdict: parsed.data.verdict };
  }

  async function handleThreadFailed(input: { readonly threadId: string; readonly error?: string }) {
    const seat = deps.store.findActiveSeatByThread(input.threadId);
    if (!seat) return;
    const round = deps.store.getReviewRound(seat.roundId);
    const session = deps.store.getSession(seat.sessionId);
    if (!round || !session) return;

    const sessionHostId = await deps.sessions.resolveSessionHostId(session);
    const host = deps.hosts.forHost(sessionHostId);
    const failedReason = input.error ?? "review seat thread failed";
    if (seat.providerId && seat.model) {
      persistFailureCooldown(deps.store, { providerId: seat.providerId, model: seat.model }, deps.clock.nowMs(), FAILURE_COOLDOWN_MS, failedReason);
    }

    const profile = CapabilityProfileSchema.safeParse(
      deps.store.getConfigSync(`profile:${round.profileId ?? "reviewer_strong"}`),
    );
    const triedCandidates: ModelCandidate[] = round.seats
      .filter((s) => s.seatKey === seat.seatKey && s.providerId && s.model)
      .map((s) => ({ providerId: s.providerId!, model: s.model! }));

    if (profile.success) {
      const resolvedProfile = await resolveProfileCandidates(profile.data, deps.threads, sessionHostId);
      const otherVendors = liveSeatsOf(round)
        .filter((s) => s.seatKey !== seat.seatKey && s.vendorFamily)
        .map((s) => s.vendorFamily!);
      const next = selectSeatModel({
        profile: resolvedProfile,
        heterogeneity: round.heterogeneity ?? "prefer",
        usedVendors: otherVendors,
        excludedCandidates: triedCandidates,
        cooldowns: loadActiveCooldowns(deps.store, deps.clock.nowMs()),
        nowMs: deps.clock.nowMs(),
      });
      if (next.ok) {
        // Keep failed seat as `stale` audit history and spawn a fenced replacement.
        deps.store.putReviewSeat({ ...seat, status: "stale", error: failedReason, finishedAt: deps.clock.nowMs() });
        const reviewRepoPath = round.repoPath ?? session.repoPath;
        const reviewEnvironmentId = await resolveReviewEnvId(
          session.projectId, session.repoPath, session.environmentId, reviewRepoPath,
        );
        const diff = await readRoundDiff(host, session, round.diffBaseRef, reviewRepoPath);
        const diffSpillPath = maybeSpillDiff(round.id, diff);
        await spawnOneSeat({
          session, hostId: sessionHostId, roundId: round.id, seatKey: seat.seatKey, angle: seat.angle, fence: seat.fence + 1,
          candidate: next.candidate, vendorFamily: next.vendorFamily, degraded: next.degraded,
          repoPath: reviewRepoPath, environmentId: reviewEnvironmentId, diffBaseRef: round.diffBaseRef,
          diffStat: diff.stat, diffPatch: diff.patch, diffSpillPath,
          openFindings: deps.store.listFindings(session.sessionId),
          skillNames: round.skillNames ?? profile.data.skills,
        });
        deps.sessions.recordEvent(session.sessionId, "review_seat_cascaded", "host", {
          roundId: round.id, seatKey: seat.seatKey, failedModel: seat.model, nextModel: next.candidate.model,
        });
        deps.notify(session.sessionId);
        return;
      }
    }

    deps.store.putReviewSeat({ ...seat, status: "failed", error: failedReason, finishedAt: deps.clock.nowMs() });
    await trySettleRound(round.id);
  }

  async function handleThreadIdle(input: { readonly threadId: string }) {
    const seat = deps.store.findActiveSeatByThread(input.threadId);
    if (!seat) return;
    deps.store.putReviewSeat({
      ...seat,
      status: "failed",
      error: "thread settled idle without calling wh_submit_review",
      finishedAt: deps.clock.nowMs(),
    });
    await trySettleRound(seat.roundId);
  }

  const cancel = (input: { readonly sessionId?: string | undefined; readonly roundId: string; readonly reason?: string | undefined }) =>
    cancelReviewRound({
      store: deps.store, threads: deps.threads, sessions: deps.sessions,
      nowMs: () => deps.clock.nowMs(), notify: deps.notify, clearTimer: timers.clear,
    }, input);

  function status(input: { readonly sessionId?: string | undefined; readonly roundId?: string | undefined }) {
    const resolvedSessionId = input.sessionId
      ?? (input.roundId ? deps.store.getReviewRound(input.roundId)?.sessionId : undefined);
    if (!resolvedSessionId) {
      throw new WorkflowActionError(
        input.roundId ? "ROUND_NOT_FOUND" : "MISSING_SESSION",
        input.roundId ? `review round "${input.roundId}" not found` : "pass sessionId or roundId",
      );
    }
    deps.sessions.getOrThrow(resolvedSessionId);
    const rounds = deps.store.listReviewRounds(resolvedSessionId);
    let latest = input.roundId ? rounds.find((r) => r.id === input.roundId) ?? null : rounds[0] ?? null;
    if (!latest && input.roundId) {
      const direct = deps.store.getReviewRound(input.roundId);
      if (direct && direct.sessionId === resolvedSessionId) latest = direct;
    }
    return { rounds, latest };
  }

  function findings(input: {
    readonly sessionId: string;
    readonly findingKey?: string | undefined;
    readonly status?: "open" | "waived" | "closed" | "all" | undefined;
    readonly severity?: FindingSeverity | undefined;
    readonly limit?: number | undefined;
    readonly offset?: number | undefined;
  }) {
    deps.sessions.getOrThrow(input.sessionId);
    return queryFindings(deps.store.listFindings(input.sessionId), input);
  }

  function dispute(input: { readonly sessionId: string; readonly findingKey: string; readonly reason: string }) {
    deps.sessions.getOrThrow(input.sessionId);
    const existing = deps.store.listFindings(input.sessionId).find((f) => f.findingKey === input.findingKey);
    if (!existing) throw new WorkflowActionError("FINDING_NOT_FOUND", `finding "${input.findingKey}" not found`);
    if (!canOpenDispute(existing)) {
      throw new WorkflowActionError("DISPUTE_LIMIT_REACHED", `finding "${input.findingKey}" cannot be disputed (disputeCount=${existing.disputeCount}, status=${existing.status})`);
    }
    const updated: FindingState = {
      ...existing,
      disputeCount: existing.disputeCount + 1,
      disputeReason: input.reason,
      updatedAt: deps.clock.nowMs(),
    };
    deps.store.putFinding(input.sessionId, updated);
    deps.sessions.recordEvent(input.sessionId, "finding_disputed", "agent", { findingKey: input.findingKey });
    deps.notify(input.sessionId);
    return { finding: updated };
  }

  function waive(input: { readonly sessionId: string; readonly findingKey: string; readonly reason: string }, callerVerifiedUi: boolean) {
    const session = deps.sessions.getOrThrow(input.sessionId);
    const existing = deps.store.listFindings(input.sessionId).find((f) => f.findingKey === input.findingKey) ?? null;
    const guard = guardFindingWaive({
      finding: existing,
      policy: deps.getEffectivePolicy(session.projectId),
      callerVerifiedUi,
    });
    if (!guard.allowed) {
      throw new WorkflowActionError(guard.code.toUpperCase(), guard.message);
    }
    const updated: FindingState = {
      ...existing!,
      status: "waived",
      waiveReason: input.reason,
      updatedAt: deps.clock.nowMs(),
    };
    deps.store.putFinding(input.sessionId, updated);
    deps.sessions.recordEvent(input.sessionId, "finding_waived", callerVerifiedUi ? "ui_human" : "agent", {
      findingKey: input.findingKey, severity: updated.severity, reason: input.reason,
    });
    deps.notify(input.sessionId);
    return { finding: updated };
  }

  function rearmTimer(roundId: string): void {
    const round = deps.store.getReviewRound(roundId);
    if (!round || round.status !== "running") return;
    const session = deps.store.getSession(round.sessionId);
    timers.schedule(round.id, undefined, deps.getEffectivePolicy(session?.projectId).maxActiveDurationMin);
  }

  return { start, cancel, submitReview, handleThreadFailed, handleThreadIdle, status, findings, dispute, waive, trySettleRound, rearmTimer, dispose: timers.dispose };
}

export type ReviewService = ReturnType<typeof createReviewService>;
