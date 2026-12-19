import {
  canOpenDispute, guardFindingWaive, reduceReviewVerdict,
} from "../kernel/finding-reducer.ts";
import {
  assignHeterogeneousSeats, FAILURE_COOLDOWN_MS, selectSeatModel, type HeterogeneityMode,
} from "../kernel/model-cascade.ts";
import { compileReviewSeatPrompt } from "../kernel/review-prompt.ts";
import {
  CapabilityProfileSchema, diffTreeFingerprints, ReviewVerdictOutputSchema,
  type BlockingSeverity, type FindingState, type ModelCandidate,
  type ReviewRoundRecord, type ReviewSeatRecord,
} from "../lib/domain-types.ts";
import type { EffectivePolicy } from "../lib/policy-schema.ts";
import { WorkflowActionError } from "./action-errors.ts";
import type { SpawnNonceRegistry } from "./bb-adapters.ts";
import type {
  ClockPort, HashPort, LoggerPort, ReviewThreadPort, WorkflowHostPort, WorkflowSkillPort,
} from "./ports.ts";
import {
  DEFAULT_SEATS, formatZodIssue, liveSeatsOf, loadActiveCooldowns,
  loadReviewProfile, maybeSpillReviewReport, persistFailureCooldown, readRoundDiff,
  resolveProfileCandidates, seatSlug,
} from "./review-helpers.ts";
import type { SessionService, TargetInput } from "./session-service.ts";
import type { SessionRecord, WorkflowSqliteStore } from "./store-sqlite.ts";

/**
 * Heterogeneous blind-review service.
 * Enforces read-only tree checks, immediate schema validation on `wh_submit_review`,
 * failure cascade retry (old seat preserved as `stale`), fail-closed `incomplete`
 * on unsubmitted idle seats, and ONE consolidated TOON wakeup per round.
 */

export interface ReviewServiceDeps {
  readonly store: WorkflowSqliteStore;
  readonly host: WorkflowHostPort;
  readonly threads: ReviewThreadPort;
  readonly skills: WorkflowSkillPort;
  readonly spawnNonces: SpawnNonceRegistry;
  readonly clock: ClockPort;
  readonly hash: HashPort;
  readonly logger: LoggerPort;
  readonly sessions: SessionService;
  readonly getEffectivePolicy: (projectId?: string | null) => EffectivePolicy;
  readonly getDataDir: () => string;
  readonly notify: (sessionId?: string | null) => void;
}

export function createReviewService(deps: ReviewServiceDeps) {
  async function spawnOneSeat(params: {
    readonly session: SessionRecord;
    readonly roundId: string;
    readonly seatKey: string;
    readonly angle: string;
    readonly fence: number;
    readonly candidate: ModelCandidate;
    readonly vendorFamily: string;
    readonly degraded: boolean;
    readonly diffBaseRef: string;
    readonly diffStat: string;
    readonly diffPatch: string;
    readonly openFindings: readonly FindingState[];
    readonly skillNames: readonly string[];
    readonly extraInstructions?: string;
  }): Promise<ReviewSeatRecord> {
    const now = deps.clock.nowMs();
    const seatId = `seat_${deps.hash.randomNonce().slice(0, 12)}`;
    const resolvedSkills = params.skillNames.length > 0
      ? await deps.skills.resolveSkills({
        projectId: params.session.projectId,
        environmentId: params.session.environmentId || null,
        names: params.skillNames,
      }).catch(() => [])
      : [];
    const prompt = compileReviewSeatPrompt({
      roundId: params.roundId,
      seatKey: params.seatKey,
      angle: params.angle,
      fence: params.fence,
      task: params.session.task,
      repoPath: params.session.repoPath,
      diffBaseRef: params.diffBaseRef,
      diffStat: params.diffStat,
      diffPatch: params.diffPatch,
      openFindings: params.openFindings,
      skills: resolvedSkills,
      ...(params.extraInstructions ? { extraInstructions: params.extraInstructions } : {}),
    });
    const nonce = deps.hash.randomNonce();
    const handle = await deps.threads.spawnSeat({
      sessionId: params.session.sessionId,
      roundId: params.roundId,
      seatKey: params.seatKey,
      fence: params.fence,
      title: `Blind Review · ${params.seatKey}`,
      prompt,
      providerId: params.candidate.providerId,
      model: params.candidate.model,
      ...(params.candidate.reasoningLevel ? { reasoningLevel: params.candidate.reasoningLevel } : {}),
      parentThreadId: params.session.originThreadId,
      projectId: params.session.projectId,
      environmentId: params.session.environmentId,
      hostId: params.session.hostId,
      repoPath: params.session.repoPath,
      nonce,
    });
    const seat: ReviewSeatRecord = {
      id: seatId,
      roundId: params.roundId,
      sessionId: params.session.sessionId,
      seatKey: params.seatKey,
      angle: params.angle,
      fence: params.fence,
      status: "running",
      threadId: handle.threadId,
      providerId: handle.providerId,
      model: handle.model,
      vendorFamily: params.vendorFamily,
      degraded: params.degraded,
      verdict: null,
      error: null,
      startedAt: now,
      finishedAt: null,
    };
    deps.store.putReviewSeat(seat);
    return seat;
  }

  async function start(input: TargetInput & {
    readonly sessionId?: string | undefined;
    readonly seats?: readonly string[] | undefined;
    readonly profile?: string | undefined;
    readonly model?: string | undefined;
    readonly providerId?: string | undefined;
    readonly diffBaseRef?: string | undefined;
    readonly minBlockingSeverity?: BlockingSeverity | undefined;
    readonly heterogeneity?: HeterogeneityMode | undefined;
    readonly skills?: readonly string[] | undefined;
    readonly instructions?: string | undefined;
  }) {
    const session = await deps.sessions.ensureForCall(input, "Blind review");
    const policy = deps.getEffectivePolicy(session.projectId);
    const requestedSeats = (input.seats && input.seats.length > 0 ? input.seats : DEFAULT_SEATS);
    if (requestedSeats.length > policy.maxReviewSeats) {
      throw new WorkflowActionError(
        "MAX_REVIEW_SEATS_EXCEEDED",
        `requested ${requestedSeats.length} seats; policy maxReviewSeats=${policy.maxReviewSeats}`,
      );
    }

    const profile = await resolveProfileCandidates(
      loadReviewProfile(deps.store, input.profile ?? "reviewer_strong"),
      deps.threads,
      session.hostId,
    );
    const heterogeneity: HeterogeneityMode = input.heterogeneity ?? "prefer";
    const seatKeys = requestedSeats.map((raw, idx) => seatSlug(raw, idx));
    const assignments = assignHeterogeneousSeats({
      seatKeys,
      profile,
      heterogeneity,
      cooldowns: loadActiveCooldowns(deps.store, deps.clock.nowMs()),
      nowMs: deps.clock.nowMs(),
      ...(input.model
        ? { override: { model: input.model, ...(input.providerId ? { providerId: input.providerId } : {}) } }
        : {}),
    });
    if (!assignments.ok) {
      throw new WorkflowActionError("NO_HEALTHY_REVIEW_MODEL", assignments.reasons.join("; "));
    }

    const beforeFingerprint = await deps.host.captureWorkspaceFingerprint({
      repoPath: session.repoPath,
      workspaceMode: "repo_tree_readonly",
    }).catch(() => null);
    const diffBaseRef = input.diffBaseRef ?? session.baseSha ?? "HEAD";
    const diff = await readRoundDiff(deps.host, session, diffBaseRef);
    const openFindings = deps.store.listFindings(session.sessionId);
    const now = deps.clock.nowMs();
    const roundId = `rev_${deps.hash.randomNonce().slice(0, 12)}`;

    deps.store.putReviewRound({
      id: roundId,
      sessionId: session.sessionId,
      status: "running",
      diffBaseRef,
      minBlockingSeverity: input.minBlockingSeverity ?? "P1",
      beforeFingerprint,
      summary: null,
      spillPath: null,
      notified: false,
      createdAt: now,
      finishedAt: null,
    });

    for (let i = 0; i < assignments.seats.length; i += 1) {
      const assignment = assignments.seats[i]!;
      const angle = requestedSeats[i] ?? assignment.seatKey;
      await spawnOneSeat({
        session,
        roundId,
        seatKey: assignment.seatKey,
        angle,
        fence: 1,
        candidate: assignment.candidate,
        vendorFamily: assignment.vendorFamily,
        degraded: assignment.degraded,
        diffBaseRef,
        diffStat: diff.stat,
        diffPatch: diff.patch,
        openFindings,
        skillNames: input.skills ?? profile.skills,
        ...(input.instructions ? { extraInstructions: input.instructions } : {}),
      });
    }

    deps.sessions.recordEvent(session.sessionId, "review_started", "agent", {
      roundId, seats: seatKeys, diffBaseRef,
    });
    deps.notify(session.sessionId);
    return { sessionId: session.sessionId, round: deps.store.getReviewRound(roundId)! };
  }

  async function trySettleRound(roundId: string): Promise<ReviewRoundRecord | null> {
    const round = deps.store.getReviewRound(roundId);
    if (!round || round.status !== "running") return round;
    const live = liveSeatsOf(round);
    if (live.some((seat) => seat.status === "pending" || seat.status === "running")) {
      return round;
    }

    const now = deps.clock.nowMs();
    const allSubmitted = live.length > 0 && live.every((seat) => seat.status === "submitted" && seat.verdict !== null);
    let finalStatus: ReviewRoundRecord["status"] = "incomplete";
    let summary = "";
    let reportPayload: unknown = null;

    if (!allSubmitted) {
      // Fail-closed: missing or failed live seats NEVER silently pass with 0 findings.
      finalStatus = "incomplete";
      const missing = live.filter((s) => s.status !== "submitted").map((s) => `${s.seatKey}(${s.status})`);
      summary = `Incomplete review round: ${missing.join(", ")}`;
      reportPayload = { roundId, status: finalStatus, summary, seats: live };
    } else {
      const reduced = reduceReviewVerdict({
        existing: deps.store.listFindings(round.sessionId),
        verdicts: live.map((seat) => ({ seatKey: seat.seatKey, verdict: seat.verdict! })),
        minBlockingSeverity: round.minBlockingSeverity,
        now,
      });
      for (const finding of reduced.upserts) {
        deps.store.putFinding(round.sessionId, finding);
      }
      finalStatus = reduced.effectivePassed ? "passed" : "failed";
      summary = `${finalStatus}: open P0=${reduced.openP0} P1=${reduced.openP1} P2=${reduced.openP2} P3=${reduced.openP3}` +
        (reduced.rejectedClosures.length ? ` | rejected_closures=${reduced.rejectedClosures.length}` : "");
      reportPayload = { roundId, status: finalStatus, summary, reduced, seats: live };
    }

    const spillPath = maybeSpillReviewReport(reportPayload, deps.getDataDir(), roundId);

    deps.store.putReviewRound({
      id: round.id,
      sessionId: round.sessionId,
      status: finalStatus,
      diffBaseRef: round.diffBaseRef,
      minBlockingSeverity: round.minBlockingSeverity,
      beforeFingerprint: round.beforeFingerprint,
      summary,
      spillPath,
      notified: true,
      createdAt: round.createdAt,
      finishedAt: now,
    });
    deps.sessions.recordEvent(round.sessionId, "review_settled", "host", {
      roundId: round.id, status: finalStatus, summary,
    });
    deps.notify(round.sessionId);

    const session = deps.store.getSession(round.sessionId);
    if (session?.originThreadId && !round.notified) {
      const seatRows = live.map((s) => `  ${s.seatKey} | ${s.status} | ${s.vendorFamily ?? "-"} | ${s.model ?? "-"}`);
      const wakeup = [
        `[wh_review] ${round.id} status=${finalStatus}`,
        summary,
        `seats[${live.length}]{seat,status,vendor,model}:`,
        ...seatRows,
        ...(spillPath ? [`report: ${spillPath}`] : []),
        `next: wh_review(action="findings", sessionId="${session.sessionId}")`,
      ].join("\n");
      await deps.threads.send(session.originThreadId, wakeup).catch((error) => {
        deps.logger.warn("failed to send review wakeup", { roundId: round.id, error: String(error) });
      });
    }
    return deps.store.getReviewRound(round.id);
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

    // Immediate schema validation: return actionable hint WITHOUT closing seat so reviewer fixes in-turn.
    const parsed = ReviewVerdictOutputSchema.safeParse(input.output);
    if (!parsed.success) {
      return {
        accepted: false,
        error: "INVALID_REVIEW_VERDICT",
        hint: `${formatZodIssue(parsed.error)}. Fix output and resubmit wh_submit_review with the same roundId, seatKey, and fence.`,
      };
    }

    const session = deps.store.getSession(round.sessionId);
    if (session && round.beforeFingerprint) {
      const after = await deps.host.captureWorkspaceFingerprint({
        repoPath: session.repoPath,
        workspaceMode: "repo_tree_readonly",
      }).catch(() => null);
      if (after && diffTreeFingerprints(round.beforeFingerprint, after).length > 0) {
        deps.store.putReviewSeat({
          ...seat,
          status: "failed",
          error: "READONLY_VIOLATION: working tree changed during blind review",
          finishedAt: deps.clock.nowMs(),
        });
        await trySettleRound(round.id);
        return { accepted: false, error: "READONLY_VIOLATION", hint: "blind review seat mutated the repository; seat rejected" };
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

    const failedReason = input.error ?? "review seat thread failed";
    if (seat.providerId && seat.model) {
      persistFailureCooldown(deps.store, { providerId: seat.providerId, model: seat.model }, deps.clock.nowMs(), FAILURE_COOLDOWN_MS, failedReason);
    }

    const profile = CapabilityProfileSchema.safeParse(deps.store.getConfigSync("profile:reviewer_strong"));
    const triedCandidates: ModelCandidate[] = round.seats
      .filter((s) => s.seatKey === seat.seatKey && s.providerId && s.model)
      .map((s) => ({ providerId: s.providerId!, model: s.model! }));

    if (profile.success) {
      const resolvedProfile = await resolveProfileCandidates(profile.data, deps.threads, session.hostId);
      const otherVendors = liveSeatsOf(round)
        .filter((s) => s.seatKey !== seat.seatKey && s.vendorFamily)
        .map((s) => s.vendorFamily!);
      const next = selectSeatModel({
        profile: resolvedProfile,
        heterogeneity: "prefer",
        usedVendors: otherVendors,
        excludedCandidates: triedCandidates,
        cooldowns: loadActiveCooldowns(deps.store, deps.clock.nowMs()),
        nowMs: deps.clock.nowMs(),
      });
      if (next.ok) {
        // Keep failed seat as `stale` audit history and spawn a fenced replacement.
        deps.store.putReviewSeat({ ...seat, status: "stale", error: failedReason, finishedAt: deps.clock.nowMs() });
        const diff = await readRoundDiff(deps.host, session, round.diffBaseRef);
        await spawnOneSeat({
          session,
          roundId: round.id,
          seatKey: seat.seatKey,
          angle: seat.angle,
          fence: seat.fence + 1,
          candidate: next.candidate,
          vendorFamily: next.vendorFamily,
          degraded: next.degraded,
          diffBaseRef: round.diffBaseRef,
          diffStat: diff.stat,
          diffPatch: diff.patch,
          openFindings: deps.store.listFindings(session.sessionId),
          skillNames: profile.data.skills,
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

  function status(input: { readonly sessionId: string; readonly roundId?: string | undefined }) {
    deps.sessions.getOrThrow(input.sessionId);
    const rounds = deps.store.listReviewRounds(input.sessionId);
    const latest = input.roundId ? rounds.find((r) => r.id === input.roundId) ?? null : rounds[0] ?? null;
    return { rounds, latest };
  }

  function findings(input: { readonly sessionId: string; readonly status?: "open" | "waived" | "closed" | "all" | undefined }) {
    deps.sessions.getOrThrow(input.sessionId);
    const all = deps.store.listFindings(input.sessionId);
    const filtered = !input.status || input.status === "all" ? all : all.filter((f) => f.status === input.status);
    let openP0 = 0; let openP1 = 0; let openP2 = 0; let openP3 = 0;
    for (const f of all) {
      if (f.status !== "open") continue;
      if (f.severity === "P0") openP0 += 1;
      else if (f.severity === "P1") openP1 += 1;
      else if (f.severity === "P2") openP2 += 1;
      else openP3 += 1;
    }
    return { findings: filtered, openP0, openP1, openP2, openP3 };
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

  return { start, submitReview, handleThreadFailed, handleThreadIdle, status, findings, dispute, waive, trySettleRound };
}

export type ReviewService = ReturnType<typeof createReviewService>;
