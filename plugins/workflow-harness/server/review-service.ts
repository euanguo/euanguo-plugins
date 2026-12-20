import { canOpenDispute, guardFindingWaive } from "../kernel/finding-reducer.ts";
import { assignHeterogeneousSeats, FAILURE_COOLDOWN_MS, selectSeatModel, type HeterogeneityMode } from "../kernel/model-cascade.ts";
import { MAX_DIFF_CHARS } from "../kernel/review-prompt.ts";
import { writeSpillFile } from "./agent-format.ts";
import { CapabilityProfileSchema, ReviewVerdictOutputSchema, type BlockingSeverity, type FindingSeverity, type FindingState, type ModelCandidate, type ReviewRoundRecord, type ReviewSeatRecord } from "../lib/domain-types.ts";
import { workspaceRootConfigOf, type EffectivePolicy } from "../lib/policy-schema.ts";
import { WorkflowActionError } from "./action-errors.ts";
import type { SpawnNonceRegistry } from "./bb-adapters.ts";
import type { ClockPort, HashPort, LoggerPort, ReviewThreadPort, WorkflowHostPort, WorkflowHostRouter, WorkflowSkillPort } from "./ports.ts";
import { captureReadonlyDigest, formatZodIssue, liveSeatsOf, loadActiveCooldowns, loadReviewProfile, parseRawVerdictOutput, persistFailureCooldown, queryFindings, readRoundDiff, resolveProfileCandidates, roundWrite, seatSlug } from "./review-helpers.ts";
import { resolveReviewSkillNames, resolveReviewStartOptions } from "./review-defaults.ts";
import { createKeyedSerialQueue, createReviewTimerManager, DEFAULT_SEAT_SPAWN_STAGGER_MS, delayMs, MIN_CASCADE_WINDOW_MS, planSeatDeadlines, type SeatDeadlinePlan } from "./review-lifecycle.ts";
import { cleanupRoundSnapshot, prepareReviewWorkspace, readIncrementalDiff } from "./review-snapshot.ts";
import { createReviewSeatSpawner, type SpawnSeatParams } from "./review-seat-spawner.ts";
import { createReviewSettler } from "./review-settle.ts";
import type { SessionService, TargetInput } from "./session-service.ts";
import type { SkillPackStore } from "./skill-pack-store.ts";
import type { WorkflowSqliteStore } from "./store-sqlite.ts";
/** Heterogeneous blind-review service: hard read-only snapshots, per-seat two-stage
 * timeouts, non-reentrant per-round locking, instruction-preserving cascades,
 * fail-closed read-only checks, and ONE consolidated wakeup per round. */
export interface ReviewServiceDeps {
  readonly store: WorkflowSqliteStore; readonly hosts: WorkflowHostRouter; readonly threads: ReviewThreadPort;
  readonly skills: WorkflowSkillPort; readonly spawnNonces: SpawnNonceRegistry; readonly clock: ClockPort;
  readonly hash: HashPort; readonly logger: LoggerPort; readonly sessions: SessionService;
  readonly skillPackStore?: SkillPackStore | undefined;
  readonly getEffectivePolicy: (projectId?: string | null) => EffectivePolicy;
  readonly getDataDir: () => string; readonly notify: (sessionId?: string | null) => void;
  readonly softTimeoutMsFor?: (minutes: number) => number;
  readonly seatSpawnStaggerMs?: number | undefined;
  readonly sleep?: ((ms: number) => Promise<void>) | undefined;
}
export function createReviewService(deps: ReviewServiceDeps) {
  const seatStaggerMs = Math.max(0, deps.seatSpawnStaggerMs ?? DEFAULT_SEAT_SPAWN_STAGGER_MS);
  const waitMs = deps.sleep ?? delayMs;
  const roundQueue = createKeyedSerialQueue();
  const getHostForSession = async (sessionId: string): Promise<WorkflowHostPort | null> => {
    const session = deps.store.getSession(sessionId);
    return session ? deps.hosts.forHost(await deps.sessions.resolveSessionHostId(session)) : null;
  };
  const timers = createReviewTimerManager({ store: deps.store, logger: deps.logger, nowMs: () => deps.clock.nowMs(), onSoft: (roundId, seatId) => handleSoftTimeout({ roundId, seatId }), onHard: (roundId, seatId) => handleHardTimeout({ roundId, seatId }) });
  const maybeSpillDiff = (roundId: string, diff: { readonly stat: string; readonly patch: string; readonly truncated: boolean }): string | null => {
    const raw = `${diff.stat}\n\n${diff.patch}`.trim();
    if (!diff.truncated && raw.length <= MAX_DIFF_CHARS) return null;
    try { return writeSpillFile(raw, deps.getDataDir(), `review-diff-${roundId}`); } catch { return null; }
  };
  const resolveReviewEnvId = async (projectId: string, sessionRepoPath: string, sessionEnvId: string, reviewRepoPath: string) =>
    reviewRepoPath === sessionRepoPath ? sessionEnvId : ((await deps.threads.resolveEnvironmentId?.(projectId, reviewRepoPath).catch(() => "")) ?? "");
  const spawnOneSeat = createReviewSeatSpawner({ store: deps.store, threads: deps.threads, skills: deps.skills, clock: deps.clock, hash: deps.hash });
  const recentCommitWarnings = (sessionId: string): string[] => {
    const warnings: string[] = [];
    const events = deps.store.listEvents(sessionId, 100);
    for (let index = events.length - 1; index >= 0 && warnings.length < 8; index -= 1) {
      const event = events[index]!;
      if (event.eventType !== "local_commit_created") continue;
      const raw = event.payload["warnings"];
      if (!Array.isArray(raw)) continue;
      for (const item of raw) {
        if (typeof item === "string" && item.length > 0 && !warnings.includes(item)) warnings.push(item);
      }
    }
    return warnings.slice(0, 8);
  };
  const trySettleRoundLocked = createReviewSettler({
    store: deps.store, threads: deps.threads, sessions: deps.sessions, clock: deps.clock,
    logger: deps.logger, getDataDir: deps.getDataDir, notify: deps.notify,
    clearRoundTimer: timers.clearRound, getHostForSession,
  });
  const planFor = (round: Pick<ReviewRoundRecord, "softTimeoutMin" | "hardTimeoutMin" | "roundHardCapAt">, maxMin: number, now: number): SeatDeadlinePlan =>
    planSeatDeadlines({ now, maxActiveDurationMin: maxMin, requestedSoftMin: round.softTimeoutMin ?? null, requestedHardMin: round.hardTimeoutMin ?? null, roundHardCapAt: round.roundHardCapAt ?? null, ...(deps.softTimeoutMsFor ? { softTimeoutMsFor: deps.softTimeoutMsFor } : {}) });
  async function spawnSeatWithPlan(params: SpawnSeatParams, plan: SeatDeadlinePlan): Promise<ReviewSeatRecord> {
    const seat = await spawnOneSeat(params);
    deps.store.putReviewSeatMeta({ seatId: seat.id, softDeadlineAt: plan.softDeadlineAt, hardDeadlineAt: plan.hardDeadlineAt, nudgedAt: null, cascadeReason: null });
    timers.arm(params.roundId, seat.id, plan.softDeadlineAt, plan.hardDeadlineAt, null);
    return seat;
  }
  async function start(input: TargetInput & {
    readonly sessionId?: string | undefined; readonly seats?: readonly string[] | undefined; readonly profile?: string | undefined;
    readonly model?: string | undefined; readonly providerId?: string | undefined; readonly reasoningLevel?: ModelCandidate["reasoningLevel"];
    readonly diffBaseRef?: string | undefined; readonly minBlockingSeverity?: BlockingSeverity | undefined;
    readonly heterogeneity?: HeterogeneityMode | undefined; readonly skills?: readonly string[] | undefined;
    readonly instructions?: string | undefined; readonly softTimeoutMin?: number | undefined;
    readonly hardTimeoutMin?: number | undefined; readonly isolationMode?: "snapshot" | "inplace" | undefined;
  }) {
    const session = await deps.sessions.ensureForCall(input, "Blind review");
    const sessionHostId = await deps.sessions.resolveSessionHostId(session);
    const host = deps.hosts.forHost(sessionHostId);
    const policy = deps.getEffectivePolicy(session.projectId);
    const playbook = await deps.sessions.loadPlaybookFor(session);
    const activePhase = playbook?.phases.find((phase) => phase.id === session.activePhaseId) ?? null;
    const { requestedSeats, profileId, heterogeneity, minBlockingSeverity } = resolveReviewStartOptions(activePhase, input);
    if (requestedSeats.length > policy.maxReviewSeats) {
      throw new WorkflowActionError("MAX_REVIEW_SEATS_EXCEEDED", `requested ${requestedSeats.length} seats; policy maxReviewSeats=${policy.maxReviewSeats}`);
    }
    const profile = await resolveProfileCandidates(loadReviewProfile(deps.store, profileId), deps.threads, sessionHostId);
    const seatKeys = requestedSeats.map((raw, idx) => seatSlug(raw, idx));
    const now = deps.clock.nowMs();
    const assignments = assignHeterogeneousSeats({
      seatKeys, profile, heterogeneity, cooldowns: loadActiveCooldowns(deps.store, now), nowMs: now,
      ...(input.model ? { override: { model: input.model, ...(input.providerId ? { providerId: input.providerId } : {}), ...(input.reasoningLevel ? { reasoningLevel: input.reasoningLevel } : {}) } } : {}),
    });
    if (!assignments.ok) throw new WorkflowActionError("NO_HEALTHY_REVIEW_MODEL", assignments.reasons.join("; "));
    const reviewRepoPath = input.repoPath?.trim() || session.repoPath;
    const roundId = `rev_${deps.hash.randomNonce().slice(0, 12)}`;
    const prepared = await prepareReviewWorkspace({ store: deps.store, host, logger: deps.logger }, { session, roundId, reviewRepoPath, ...(input.isolationMode ? { isolationMode: input.isolationMode } : {}), workspaceRoot: workspaceRootConfigOf(policy) });
    if (input.repoPath?.trim() && prepared.readonlyDigest === null) throw new WorkflowActionError("REVIEW_REPO_UNAVAILABLE", `cannot snapshot git working tree at "${reviewRepoPath}" for read-only review`);
    const diffBaseRef = input.diffBaseRef ?? session.baseSha ?? "HEAD";
    const diff = await readRoundDiff(host, session, diffBaseRef, prepared.reviewRepoPath);
    const openFindings = deps.store.listFindings(session.sessionId);
    const maxMin = policy.maxActiveDurationMin;
    const roundHardCapAt = now + maxMin * 60_000;
    const plan = planFor({ softTimeoutMin: input.softTimeoutMin ?? null, hardTimeoutMin: input.hardTimeoutMin ?? null, roundHardCapAt }, maxMin, now);
    const skillNames = await resolveReviewSkillNames({ skillPackStore: deps.skillPackStore, projectKey: session.projectKey, repoPath: session.repoPath, hostId: sessionHostId, packId: activePhase?.skillPackId, profileSkills: profile.skills, extraSkills: input.skills });
    const diffSpillPath = maybeSpillDiff(roundId, diff);
    deps.store.putReviewRound({
      id: roundId, sessionId: session.sessionId, status: "running", diffBaseRef, repoPath: reviewRepoPath,
      profileId, heterogeneity, skillNames: [...skillNames], minBlockingSeverity, beforeFingerprint: null,
      readonlyDigest: prepared.readonlyDigest, summary: null, spillPath: null, notified: false, createdAt: now, finishedAt: null,
      instructions: input.instructions ?? null, isolationMode: prepared.isolationMode, snapshotPath: prepared.snapshotPath,
      snapshotTreeSha: prepared.snapshotTreeSha, prevRoundId: prepared.prevRoundId, prevRoundTreeSha: prepared.prevRoundTreeSha,
      diffSpillPath, softTimeoutMin: plan.softTimeoutMin, hardTimeoutMin: plan.hardTimeoutMin, roundHardCapAt,
    });
    const reviewEnvironmentId = await resolveReviewEnvId(session.projectId, session.repoPath, session.environmentId, prepared.reviewRepoPath);
    const commitWarnings = recentCommitWarnings(session.sessionId);
    const plannedSeats = assignments.seats.map((a, i) => {
      const seatId = `seat_${deps.hash.randomNonce().slice(0, 12)}`;
      deps.store.putReviewSeat({
        id: seatId, roundId, sessionId: session.sessionId, seatKey: a.seatKey, angle: requestedSeats[i] ?? a.seatKey,
        fence: 1, status: "pending", threadId: null, providerId: a.candidate.providerId, model: a.candidate.model,
        vendorFamily: a.vendorFamily, degraded: a.degraded, verdict: null, error: null, startedAt: now, finishedAt: null,
      });
      return { seatId, assignment: a, angle: requestedSeats[i] ?? a.seatKey };
    });
    try {
      for (let i = 0; i < plannedSeats.length; i += 1) {
        if (i > 0 && seatStaggerMs > 0) {
          await waitMs(seatStaggerMs);
          if (deps.store.getReviewRound(roundId)?.status !== "running") return { sessionId: session.sessionId, round: deps.store.getReviewRound(roundId)! };
        }
        const { seatId, assignment: a, angle } = plannedSeats[i]!;
        await spawnSeatWithPlan({
          seatId, session, hostId: sessionHostId, roundId, seatKey: a.seatKey, angle, fence: 1,
          candidate: a.candidate, vendorFamily: a.vendorFamily, degraded: a.degraded,
          repoPath: prepared.reviewRepoPath, environmentId: reviewEnvironmentId, diffBaseRef,
          diffStat: diff.stat, diffPatch: diff.patch, diffSpillPath, openFindings, skillNames,
          ...(input.instructions ? { extraInstructions: input.instructions } : {}),
          isolationMode: prepared.isolationMode, skippedUntrackedCount: prepared.skippedUntrackedCount, incrementalDiff: prepared.incrementalDiff,
          ...(commitWarnings.length > 0 ? { commitWarnings } : {}),
        }, plan);
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      await cancel({ sessionId: session.sessionId, roundId, reason: `seat spawn failed: ${detail.slice(0, 240)}` }).catch(() => undefined);
      throw error;
    }
    deps.sessions.recordEvent(session.sessionId, "review_started", "agent", { roundId, seats: seatKeys, diffBaseRef, repoPath: reviewRepoPath, isolationMode: prepared.isolationMode });
    deps.notify(session.sessionId);
    return { sessionId: session.sessionId, round: deps.store.getReviewRound(roundId)! };
  }
  async function submitReviewLocked(input: {
    readonly callerThreadId: string; readonly roundId: string; readonly seatKey: string;
    readonly fence: number; readonly output: unknown;
  }) {
    const round = deps.store.getReviewRound(input.roundId);
    if (!round) return { accepted: false, error: "ROUND_NOT_FOUND", hint: `round "${input.roundId}" does not exist` };
    const seat = round.seats.find((s) => s.seatKey === input.seatKey && s.fence === input.fence && s.status === "running");
    if (!seat) return { accepted: false, error: "STALE_OR_UNKNOWN_SEAT", hint: "check exact roundId, seatKey, and fence from your prompt" };
    if (seat.threadId !== input.callerThreadId) return { accepted: false, error: "THREAD_MISMATCH", hint: "only the assigned review seat thread may submit this seat" };
    const normalized = parseRawVerdictOutput(input.output);
    if (!normalized.ok) return { accepted: false, error: normalized.error, hint: normalized.hint };
    const parsed = ReviewVerdictOutputSchema.safeParse(normalized.value);
    if (!parsed.success) return { accepted: false, error: "INVALID_REVIEW_VERDICT", hint: `${formatZodIssue(parsed.error)}. Fix output and resubmit wh_submit_review with the same roundId, seatKey, and fence.` };
    const session = deps.store.getSession(round.sessionId);
    if (session && round.readonlyDigest) {
      const reviewPath = round.snapshotPath ?? round.repoPath ?? session.repoPath;
      const host = deps.hosts.forHost(await deps.sessions.resolveSessionHostId(session));
      const afterDigest = await captureReadonlyDigest(host, reviewPath);
      if (afterDigest === null || afterDigest !== round.readonlyDigest) {
        deps.store.putReviewSeat({ ...seat, status: "failed", error: `READONLY_VIOLATION: working tree content changed during blind review (${reviewPath})`, finishedAt: deps.clock.nowMs() });
        timers.clearSeat(seat.id);
        await trySettleRoundLocked(round.id);
        return { accepted: false, error: "READONLY_VIOLATION", hint: "working-tree content changed during blind review; start a new round" };
      }
    }
    deps.store.putReviewSeat({ ...seat, status: "submitted", verdict: parsed.data, error: null, finishedAt: deps.clock.nowMs() });
    timers.clearSeat(seat.id);
    await trySettleRoundLocked(round.id);
    return { accepted: true, roundId: round.id, seatKey: seat.seatKey, verdict: parsed.data.verdict };
  }
  const submitReview = (input: { readonly callerThreadId: string; readonly roundId: string; readonly seatKey: string; readonly fence: number; readonly output: unknown }) =>
    roundQueue.runExclusive(input.roundId, () => submitReviewLocked(input));
  async function failOrCascadeSeatLocked(input: {
    readonly seat: ReviewSeatRecord; readonly round: ReviewRoundRecord;
    readonly session: NonNullable<ReturnType<WorkflowSqliteStore["getSession"]>>;
    readonly reason: string; readonly cascadeReason: string;
  }): Promise<void> {
    const { seat, round, session } = input;
    const now = deps.clock.nowMs();
    const sessionHostId = await deps.sessions.resolveSessionHostId(session);
    const host = deps.hosts.forHost(sessionHostId);
    if (seat.providerId && seat.model) {
      persistFailureCooldown(deps.store, { providerId: seat.providerId, model: seat.model }, now, FAILURE_COOLDOWN_MS, input.reason);
    }
    const profile = CapabilityProfileSchema.safeParse(deps.store.getConfigSync(`profile:${round.profileId ?? "reviewer_strong"}`));
    const triedCandidates: ModelCandidate[] = round.seats
      .filter((s) => s.seatKey === seat.seatKey && s.providerId && s.model)
      .map((s) => ({ providerId: s.providerId!, model: s.model! }));
    const policy = deps.getEffectivePolicy(session.projectId);
    const cap = round.roundHardCapAt ?? null;
    const budgetOk = cap === null || cap - now >= MIN_CASCADE_WINDOW_MS;
    if (profile.success && budgetOk) {
      const resolvedProfile = await resolveProfileCandidates(profile.data, deps.threads, sessionHostId);
      const otherVendors = liveSeatsOf(round).filter((s) => s.seatKey !== seat.seatKey && s.vendorFamily).map((s) => s.vendorFamily!);
      const next = selectSeatModel({ profile: resolvedProfile, heterogeneity: round.heterogeneity ?? "prefer", usedVendors: otherVendors, excludedCandidates: triedCandidates, cooldowns: loadActiveCooldowns(deps.store, now), nowMs: now });
      if (next.ok) {
        deps.store.putReviewSeat({ ...seat, status: "stale", error: input.reason, finishedAt: now });
        deps.store.putReviewSeatMeta({ seatId: seat.id, softDeadlineAt: seat.softDeadlineAt ?? null, hardDeadlineAt: seat.hardDeadlineAt ?? null, nudgedAt: seat.nudgedAt ?? null, cascadeReason: input.cascadeReason });
        timers.clearSeat(seat.id);
        const reviewRepoPath = round.snapshotPath ?? round.repoPath ?? session.repoPath;
        const reviewEnvironmentId = await resolveReviewEnvId(session.projectId, session.repoPath, session.environmentId, reviewRepoPath);
        const diff = await readRoundDiff(host, session, round.diffBaseRef, reviewRepoPath);
        const diffSpillPath = round.diffSpillPath ?? maybeSpillDiff(round.id, diff);
        const incrementalDiff = await readIncrementalDiff(host, reviewRepoPath, round);
        const plan = planFor(round, policy.maxActiveDurationMin, deps.clock.nowMs());
        const commitWarnings = recentCommitWarnings(session.sessionId);
        await spawnSeatWithPlan({
          session, hostId: sessionHostId, roundId: round.id, seatKey: seat.seatKey, angle: seat.angle, fence: seat.fence + 1,
          candidate: next.candidate, vendorFamily: next.vendorFamily, degraded: next.degraded,
          repoPath: reviewRepoPath, environmentId: reviewEnvironmentId, diffBaseRef: round.diffBaseRef,
          diffStat: diff.stat, diffPatch: diff.patch, diffSpillPath, openFindings: deps.store.listFindings(session.sessionId),
          skillNames: round.skillNames ?? profile.data.skills, ...(round.instructions ? { extraInstructions: round.instructions } : {}),
          isolationMode: round.isolationMode ?? "inplace", incrementalDiff,
          ...(commitWarnings.length > 0 ? { commitWarnings } : {}),
        }, plan);
        deps.sessions.recordEvent(session.sessionId, "review_seat_cascaded", "host", { roundId: round.id, seatKey: seat.seatKey, failedModel: seat.model, nextModel: next.candidate.model, reason: input.cascadeReason });
        deps.notify(session.sessionId);
        return;
      }
    }
    deps.store.putReviewSeat({ ...seat, status: "failed", error: input.reason, finishedAt: now });
    deps.store.putReviewSeatMeta({ seatId: seat.id, softDeadlineAt: seat.softDeadlineAt ?? null, hardDeadlineAt: seat.hardDeadlineAt ?? null, nudgedAt: seat.nudgedAt ?? null, cascadeReason: input.cascadeReason });
    timers.clearSeat(seat.id);
    await trySettleRoundLocked(round.id);
  }
  async function handleThreadFailedLocked(threadId: string, error?: string): Promise<void> {
    const seat = deps.store.findActiveSeatByThread(threadId);
    if (!seat) return;
    const round = deps.store.getReviewRound(seat.roundId);
    const session = deps.store.getSession(seat.sessionId);
    if (!round || !session) return;
    await failOrCascadeSeatLocked({ seat, round, session, reason: error ?? "review seat thread failed", cascadeReason: "thread_failed" });
  }
  async function handleThreadFailed(input: { readonly threadId: string; readonly error?: string }) {
    const seat = deps.store.findActiveSeatByThread(input.threadId);
    if (!seat) return;
    await roundQueue.runExclusive(seat.roundId, () => handleThreadFailedLocked(input.threadId, input.error));
  }
  async function handleThreadIdle(input: { readonly threadId: string }) {
    const seat = deps.store.findActiveSeatByThread(input.threadId);
    if (!seat) return;
    await roundQueue.runExclusive(seat.roundId, async () => {
      const active = deps.store.findActiveSeatByThread(input.threadId);
      if (!active) return;
      const round = deps.store.getReviewRound(active.roundId);
      if (!round || round.status !== "running") return;
      deps.store.putReviewSeat({
        ...active, status: "failed", error: "thread settled idle without calling wh_submit_review",
        finishedAt: deps.clock.nowMs(),
      });
      timers.clearSeat(active.id);
      await trySettleRoundLocked(active.roundId);
    });
  }
  async function handleSoftTimeout(input: { readonly roundId: string; readonly seatId: string }) {
    await roundQueue.runExclusive(input.roundId, async () => {
      const round = deps.store.getReviewRound(input.roundId);
      if (!round || round.status !== "running") return;
      const seat = round.seats.find((s) => s.id === input.seatId);
      if (!seat || seat.status !== "running" || !seat.threadId) return;
      if (seat.nudgedAt !== null && seat.nudgedAt !== undefined) return;
      const now = deps.clock.nowMs();
      const notice = `[wh_review] Time budget notice (${round.softTimeoutMin ?? 0}m): stop reading unrelated files, converge on real defects in the diff, and call wh_submit_review now.`;
      await deps.threads.send(seat.threadId, notice).catch((error) => {
        deps.logger.warn("failed to nudge review seat", { roundId: round.id, seatKey: seat.seatKey, error: String(error) });
      });
      deps.store.putReviewSeatMeta({
        seatId: seat.id, softDeadlineAt: seat.softDeadlineAt ?? null, hardDeadlineAt: seat.hardDeadlineAt ?? null,
        nudgedAt: now, cascadeReason: seat.cascadeReason ?? null,
      });
      deps.sessions.recordEvent(round.sessionId, "review_seat_nudged", "host", {
        roundId: round.id, seatKey: seat.seatKey, softTimeoutMin: round.softTimeoutMin ?? null,
      });
      timers.arm(round.id, seat.id, null, seat.hardDeadlineAt ?? null, now);
    });
  }
  async function handleHardTimeout(input: { readonly roundId: string; readonly seatId: string }) {
    const stopIds: string[] = [];
    await roundQueue.runExclusive(input.roundId, async () => {
      const round = deps.store.getReviewRound(input.roundId);
      if (!round || round.status !== "running") return;
      const seat = round.seats.find((s) => s.id === input.seatId);
      if (!seat || seat.status !== "running" || !seat.threadId) return;
      const session = deps.store.getSession(round.sessionId);
      if (!session) return;
      if (seat.threadId) stopIds.push(seat.threadId);
      await failOrCascadeSeatLocked({ seat, round, session, reason: "review seat hard timeout", cascadeReason: "hard_timeout" });
    });
    await Promise.allSettled(stopIds.map((id) => deps.threads.stop(id)));
  }
  async function cancelLocked(input: { readonly sessionId?: string | undefined; readonly roundId: string; readonly reason?: string | undefined }) {
    const round = deps.store.getReviewRound(input.roundId);
    if (!round || (input.sessionId && round.sessionId !== input.sessionId)) throw new WorkflowActionError("ROUND_NOT_FOUND", `review round "${input.roundId}" not found`);
    timers.clearRound(round.id);
    if (round.status !== "running") return { round, stopThreadIds: [] as string[] };
    const now = deps.clock.nowMs();
    const reason = input.reason?.trim() || "Cancelled by caller";
    const stopThreadIds: string[] = [];
    for (const seat of round.seats) {
      if (seat.status !== "pending" && seat.status !== "running") continue;
      deps.store.putReviewSeat({ ...seat, status: "cancelled", error: reason, finishedAt: now });
      if (seat.threadId) stopThreadIds.push(seat.threadId);
    }
    deps.store.putReviewRound({ ...roundWrite(round), status: "cancelled", summary: `Cancelled: ${reason}`, notified: true, finishedAt: now });
    const session = deps.store.getSession(round.sessionId);
    if (session) {
      const host = await getHostForSession(session.sessionId).catch(() => null);
      if (host) await cleanupRoundSnapshot({ host, logger: deps.logger, session, round });
    }
    deps.sessions.recordEvent(round.sessionId, "review_cancelled", "agent", { roundId: round.id, reason });
    deps.notify(round.sessionId);
    return { round: deps.store.getReviewRound(round.id)!, stopThreadIds };
  }
  async function cancel(input: { readonly sessionId?: string | undefined; readonly roundId: string; readonly reason?: string | undefined }) {
    const result = await roundQueue.runExclusive(input.roundId, () => cancelLocked(input));
    await Promise.allSettled(result.stopThreadIds.map((id) => deps.threads.stop(id)));
    return { round: result.round };
  }
  async function cleanupSessionSnapshots(sessionId: string): Promise<void> {
    const session = deps.store.getSession(sessionId);
    if (!session) return;
    const host = await getHostForSession(sessionId).catch(() => null);
    if (!host) return;
    for (const round of deps.store.listReviewRounds(sessionId)) {
      await cleanupRoundSnapshot({ host, logger: deps.logger, session, round, deleteRef: true });
    }
  }
  function status(input: { readonly sessionId?: string | undefined; readonly roundId?: string | undefined }) {
    const resolvedSessionId = input.sessionId ?? (input.roundId ? deps.store.getReviewRound(input.roundId)?.sessionId : undefined);
    if (!resolvedSessionId) throw new WorkflowActionError(input.roundId ? "ROUND_NOT_FOUND" : "MISSING_SESSION", input.roundId ? `review round "${input.roundId}" not found` : "pass sessionId or roundId");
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
    readonly sessionId: string; readonly findingKey?: string | undefined;
    readonly status?: "open" | "waived" | "closed" | "all" | undefined;
    readonly severity?: FindingSeverity | undefined; readonly limit?: number | undefined; readonly offset?: number | undefined;
  }) {
    deps.sessions.getOrThrow(input.sessionId);
    return queryFindings(deps.store.listFindings(input.sessionId), input);
  }
  function dispute(input: { readonly sessionId: string; readonly findingKey: string; readonly reason: string }) {
    deps.sessions.getOrThrow(input.sessionId);
    const existing = deps.store.listFindings(input.sessionId).find((f) => f.findingKey === input.findingKey);
    if (!existing) throw new WorkflowActionError("FINDING_NOT_FOUND", `finding "${input.findingKey}" not found`);
    if (!canOpenDispute(existing)) throw new WorkflowActionError("DISPUTE_LIMIT_REACHED", `finding "${input.findingKey}" cannot be disputed (disputeCount=${existing.disputeCount}, status=${existing.status})`);
    const updated: FindingState = { ...existing, disputeCount: existing.disputeCount + 1, disputeReason: input.reason, updatedAt: deps.clock.nowMs() };
    deps.store.putFinding(input.sessionId, updated);
    deps.sessions.recordEvent(input.sessionId, "finding_disputed", "agent", { findingKey: input.findingKey });
    deps.notify(input.sessionId);
    return { finding: updated };
  }
  function waive(input: { readonly sessionId: string; readonly findingKey: string; readonly reason: string }, callerVerifiedUi: boolean) {
    const session = deps.sessions.getOrThrow(input.sessionId);
    const existing = deps.store.listFindings(input.sessionId).find((f) => f.findingKey === input.findingKey) ?? null;
    const guard = guardFindingWaive({ finding: existing, policy: deps.getEffectivePolicy(session.projectId), callerVerifiedUi });
    if (!guard.allowed) throw new WorkflowActionError(guard.code.toUpperCase(), guard.message);
    const updated: FindingState = { ...existing!, status: "waived", waiveReason: input.reason, updatedAt: deps.clock.nowMs() };
    deps.store.putFinding(input.sessionId, updated);
    deps.sessions.recordEvent(input.sessionId, "finding_waived", callerVerifiedUi ? "ui_human" : "agent", { findingKey: input.findingKey, severity: updated.severity, reason: input.reason });
    deps.notify(input.sessionId);
    return { finding: updated };
  }
  function rearmTimer(roundId: string): void {
    const round = deps.store.getReviewRound(roundId);
    if (!round || round.status !== "running") return;
    const session = deps.store.getSession(round.sessionId);
    const maxMin = deps.getEffectivePolicy(session?.projectId).maxActiveDurationMin;
    const now = deps.clock.nowMs();
    for (const seat of round.seats) {
      if (seat.status !== "running") continue;
      let soft = seat.softDeadlineAt ?? null;
      let hard = seat.hardDeadlineAt ?? null;
      if (hard === null) {
        const plan = planFor(round, maxMin, now);
        soft = plan.softDeadlineAt;
        hard = plan.hardDeadlineAt;
        deps.store.putReviewSeatMeta({ seatId: seat.id, softDeadlineAt: soft, hardDeadlineAt: hard, nudgedAt: seat.nudgedAt ?? null, cascadeReason: seat.cascadeReason ?? null });
      }
      timers.arm(roundId, seat.id, soft, hard, seat.nudgedAt ?? null);
    }
  }
  const trySettleRound = (roundId: string) => roundQueue.runExclusive(roundId, () => trySettleRoundLocked(roundId));
  return { start, cancel, submitReview, handleThreadFailed, handleThreadIdle, handleSoftTimeout, handleHardTimeout, status, findings, dispute, waive, trySettleRound, rearmTimer, cleanupSessionSnapshots, dispose: timers.dispose };
}
export type ReviewService = ReturnType<typeof createReviewService>;
