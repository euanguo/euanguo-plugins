import type {
  PluginAgentConfiguration,
  PluginAgentConfigurationContext,
} from "@get-bb/plugin-sdk";
import {
  BelayServiceError,
  type BelayStores,
  type ReviewService,
} from "../belay-core/core/index.ts";
import type {
  ClockPort,
  HashPort,
  VerifierPort,
  VerifierSpawnRequest,
} from "../belay-core/ports/index.ts";
import { BELAY_PARENT_TOOLS, BELAY_SEAT_TOOLS } from "./agent-tools.ts";
import type {
  BelayBbHostRouter,
  SpawnNonceBinding,
  SpawnNonceRegistry,
} from "./bb-adapters.ts";
import type { BbMetaStore } from "./bb-sqlite-adapter.ts";
import { assertBreakerAllowsMutation } from "./runtime-breaker.ts";

const MAX_TRACKED_SEATS = 2_000;

export interface ReviewWatchdogTimers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const defaultReviewTimers: ReviewWatchdogTimers = {
  setTimeout(callback, ms) {
    const handle = setTimeout(callback, ms);
    (handle as { readonly unref?: () => void }).unref?.();
    return handle;
  },
  clearTimeout(handle) {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  },
};

export function failureDetail(event: unknown): string {
  const rec = (event ?? {}) as {
    readonly error?: unknown;
    readonly detail?: unknown;
    readonly errorInfo?: { readonly message?: unknown };
  };
  const parts = [rec.error, rec.detail, rec.errorInfo?.message].filter(
    (v): v is string => typeof v === "string" && v.trim().length > 0,
  );
  return parts.length > 0 ? parts.join(" · ").slice(0, 1000) : "review seat failed";
}

export function wrapSeatVerifier(deps: {
  readonly baseVerifier: VerifierPort;
  readonly stores: BelayStores;
  readonly metaStore: BbMetaStore;
  readonly spawnNonces: SpawnNonceRegistry;
}): VerifierPort {
  const { baseVerifier, stores, metaStore, spawnNonces } = deps;
  return {
    async spawnSeat(req: VerifierSpawnRequest) {
      const session = stores.ledger.getSessionById(req.sessionId);
      const meta = metaStore.getSessionMeta(req.sessionId);
      // Only reuse `meta.environmentId` when explicitly running inplace against
      // the live checkout (`req.repoPath === session.repoPath`). Snapshot-isolated
      // review seats MUST NOT receive the live workspace's environmentId.
      const isLiveCheckout = session !== null && req.repoPath === session.repoPath;
      const token = spawnNonces.issue(
        { sessionId: req.sessionId, roundId: req.roundId, seatKey: req.seatKey, fence: req.fence },
        req.nonce,
      );
      const { environmentId: reqEnvId, ...restReq } = req;
      const resolvedEnvironmentId = isLiveCheckout ? (reqEnvId ?? meta?.environmentId ?? undefined) : undefined;
      try {
        const spawned = await baseVerifier.spawnSeat({
          ...restReq,
          ...(meta?.projectId && !req.projectId ? { projectId: meta.projectId } : {}),
          ...(resolvedEnvironmentId ? { environmentId: resolvedEnvironmentId } : {}),
          nonce: token,
        });
        spawnNonces.bindActor(token, spawned.actorId);
        return spawned;
      } catch (err) {
        spawnNonces.revokeToken(token);
        throw err;
      }
    },
    send: (actorId, prompt) => baseVerifier.send(actorId, prompt),
    get: (actorId) => baseVerifier.get(actorId),
    stop: (actorId) => baseVerifier.stop(actorId),
  };
}

export interface RuntimeReviewCoordinatorDeps {
  readonly stores: BelayStores;
  readonly metaStore: BbMetaStore;
  readonly reviews: ReviewService;
  readonly clock: ClockPort;
  readonly hash: HashPort;
  readonly spawnNonces: SpawnNonceRegistry;
  readonly revokeEscalatedWaivers: (sessionId: string) => string[];
  readonly notify: (sessionId?: string | null) => void;
  readonly verifier?: VerifierPort | undefined;
  readonly hosts?: BelayBbHostRouter | undefined;
  readonly timers?: ReviewWatchdogTimers | undefined;
}

export function createRuntimeReviewCoordinator(deps: RuntimeReviewCoordinatorDeps) {
  const {
    stores,
    metaStore,
    reviews,
    clock,
    hash,
    spawnNonces,
    revokeEscalatedWaivers,
    notify,
    verifier,
    hosts,
  } = deps;
  const timers = deps.timers ?? defaultReviewTimers;
  const authorizedSeats = new Map<string, SpawnNonceBinding>();
  const roundTimers = new Map<
    string,
    { softTimer?: unknown; hardTimer?: unknown }
  >();

  function clearRoundTimers(roundId: string): void {
    const entry = roundTimers.get(roundId);
    if (!entry) return;
    if (entry.softTimer !== undefined) timers.clearTimeout(entry.softTimer);
    if (entry.hardTimer !== undefined) timers.clearTimeout(entry.hardTimer);
    roundTimers.delete(roundId);
  }

  async function handleSoftTimeout(roundId: string): Promise<void> {
    const round = stores.review.getRound(roundId);
    if (round?.status !== "running") {
      clearRoundTimers(roundId);
      return;
    }
    const seats = stores.review
      .listSeats(roundId)
      .filter((seat) => seat.status === "running" && seat.actorId !== null);
    for (const seat of seats) {
      if (!seat.actorId || !verifier) continue;
      try {
        await verifier.send(
          seat.actorId,
          `Soft timeout (${round.softTimeoutMin}m) reached for review round ${roundId} seat ${seat.seatKey}; submit findings via belay_submit_review or the round will fail at hard timeout (${round.hardTimeoutMin}m).`,
        );
      } catch {
        /* soft reminder is best-effort */
      }
    }
  }

  async function handleHardTimeout(roundId: string): Promise<void> {
    const round = stores.review.getRound(roundId);
    if (round?.status !== "running") {
      clearRoundTimers(roundId);
      return;
    }
    const seats = stores.review.listSeats(roundId);
    const runningSeats = seats.filter((seat) => seat.status === "running");
    const actorIds = runningSeats
      .map((seat) => seat.actorId)
      .filter((actorId): actorId is string => actorId !== null);
    const now = clock.nowMs();
    const summary = `Review round exceeded hard timeout (${round.hardTimeoutMin}m).`;
    const failed = stores.review.failRoundAndClearNonces(roundId, summary, now);
    clearRoundTimers(roundId);
    if (!failed) return;
    for (const seat of seats) {
      spawnNonces.revokeSeat(roundId, seat.seatKey);
    }
    if (verifier) {
      for (const actorId of actorIds) {
        try {
          await verifier.stop(actorId);
        } catch {
          /* best-effort actor stop */
        }
      }
    }
    if (round.snapshotPath !== null && hosts) {
      try {
        const meta = metaStore.getSessionMeta(round.sessionId);
        const hostId = await hosts.resolveDefaultHostId(meta?.hostId ?? null);
        await hosts.forHost(hostId).cleanupReviewSnapshot({
          repoPath: round.repoPath,
          snapshotPath: round.snapshotPath,
          sessionId: round.sessionId,
          roundId,
          deleteRef: true,
        });
      } catch {
        /* best-effort snapshot cleanup */
      }
    }
    stores.ledger.appendEvent({
      eventId: hash.randomId("evt"),
      sessionId: round.sessionId,
      eventType: "review_round_timed_out",
      payload: {
        roundId,
        hardTimeoutMin: round.hardTimeoutMin,
        actorCount: actorIds.length,
      },
      nowMs: now,
    });
    notify(round.sessionId);
  }

  function scheduleRoundTimers(round: {
    readonly roundId: string;
    readonly softTimeoutMin: number;
    readonly hardTimeoutMin: number;
  }): void {
    clearRoundTimers(round.roundId);
    const current = stores.review.getRound(round.roundId);
    if (current?.status !== "running") return;
    const softTimer = timers.setTimeout(
      () => {
        void handleSoftTimeout(round.roundId).catch(() => undefined);
      },
      Math.max(1, round.softTimeoutMin) * 60_000,
    );
    const hardTimer = timers.setTimeout(
      () => {
        void handleHardTimeout(round.roundId).catch(() => undefined);
      },
      Math.max(1, round.hardTimeoutMin) * 60_000,
    );
    roundTimers.set(round.roundId, { softTimer, hardTimer });
  }

  function configureAgent(ctx: PluginAgentConfigurationContext): PluginAgentConfiguration {
    const meta = ctx.pluginMetadata ?? {};
    const metaManaged = meta.managed === true;
    const sessionId = typeof meta.sessionId === "string" ? meta.sessionId : null;
    const roundId = typeof meta.roundId === "string" ? meta.roundId : null;
    const seatKey = typeof meta.seatKey === "string" ? meta.seatKey : null;
    const fence = typeof meta.fence === "number" && Number.isInteger(meta.fence) ? meta.fence : null;
    const nonce = typeof meta.spawnNonce === "string" ? meta.spawnNonce : null;
    const activeByActor = metaStore.findRunningSeatByActorId(ctx.thread.id);
    if (activeByActor) {
      if (sessionId && roundId && seatKey && fence !== null && nonce) {
        spawnNonces.consumeConfigureNonce(nonce, { sessionId, roundId, seatKey, fence });
      }
      return { tools: [...BELAY_SEAT_TOOLS], skills: [] };
    }
    const prior = authorizedSeats.get(ctx.thread.id);
    if (
      prior &&
      sessionId === prior.sessionId &&
      roundId === prior.roundId &&
      seatKey === prior.seatKey &&
      fence === prior.fence
    ) {
      const activeSeat = stores.review.getSeat(prior.roundId, prior.seatKey);
      return activeSeat?.status === "running"
        ? { tools: [...BELAY_SEAT_TOOLS], skills: [] }
        : { tools: [], skills: [] };
    }
    if (metaManaged && sessionId && roundId && seatKey && fence !== null && nonce) {
      const binding: SpawnNonceBinding = { sessionId, roundId, seatKey, fence };
      const storedSeat = stores.review.getSeat(roundId, seatKey);
      const actorAllowed = storedSeat?.actorId == null || storedSeat.actorId === ctx.thread.id;
      if (
        actorAllowed &&
        storedSeat?.status === "running" &&
        spawnNonces.consumeConfigureNonce(nonce, binding) &&
        stores.review.getRound(roundId)
      ) {
        authorizedSeats.set(ctx.thread.id, binding);
        while (authorizedSeats.size > MAX_TRACKED_SEATS) {
          const oldest = authorizedSeats.keys().next().value;
          if (oldest === undefined) break;
          authorizedSeats.delete(oldest);
        }
        return { tools: [...BELAY_SEAT_TOOLS], skills: [] };
      }
    }
    if (metaManaged || metaStore.findAnySeatByActorId(ctx.thread.id)) {
      return { tools: [], skills: [] };
    }
    return { tools: [...BELAY_PARENT_TOOLS], skills: ["belay"] };
  }

  async function submitSeatFromTool(
    callerThreadId: string,
    input: {
      readonly roundId: string;
      readonly seatKey: string;
      readonly verdict: "pass" | "fail";
      readonly summary: string;
      readonly findings: readonly unknown[];
      readonly closures: readonly unknown[];
      readonly disproofs?: readonly unknown[];
    },
  ) {
    const round = stores.review.getRound(input.roundId);
    if (round) assertBreakerAllowsMutation(stores, round.sessionId);
    const seat = stores.review.getSeat(input.roundId, input.seatKey);
    if (seat?.status !== "running") {
      throw new BelayServiceError(
        "SEAT_NOT_RUNNING",
        `Seat "${input.seatKey}" in round "${input.roundId}" is not running.`,
      );
    }
    const authorized = authorizedSeats.get(callerThreadId);
    const actorMatches =
      seat.actorId === callerThreadId ||
      (authorized !== undefined &&
        authorized.roundId === input.roundId &&
        authorized.seatKey === input.seatKey);
    if (!callerThreadId || !actorMatches) {
      throw new BelayServiceError(
        "INVALID_SEAT_TOKEN",
        "Caller thread does not match the active review seat.",
      );
    }
    const token = spawnNonces.getTokenForActor(callerThreadId, input.roundId, input.seatKey);
    if (!token) {
      throw new BelayServiceError(
        "INVALID_SEAT_TOKEN",
        "Active seat submission token is missing or already consumed.",
      );
    }
    const meta = round ? metaStore.getSessionMeta(round.sessionId) : null;
    let res: Awaited<ReturnType<ReviewService["submitSeat"]>>;
    try {
      res = await reviews.submitSeat({
        token,
        submission: {
          roundId: input.roundId,
          seatKey: input.seatKey,
          verdict: input.verdict,
          summary: input.summary,
          findings: input.findings,
          closures: input.closures,
          disproofs: input.disproofs ?? [],
        },
        ...(meta?.hostId ? { hostId: meta.hostId } : {}),
      });
    } catch (error) {
      const latest = stores.review.getRound(input.roundId);
      if (latest && latest.status !== "running") clearRoundTimers(input.roundId);
      throw error;
    }
    spawnNonces.revokeSeat(input.roundId, input.seatKey);
    revokeEscalatedWaivers(res.round.sessionId);
    if (res.round.status !== "running") clearRoundTimers(input.roundId);
    notify(res.round.sessionId);
    return {
      roundId: res.round.roundId,
      seatKey: res.seat.seatKey,
      roundStatus: res.round.status,
      openBlocking: res.reduced.openBlocking,
      warnings: res.warnings,
    };
  }

  async function settleOrFailSeat(threadId: string, reason: string): Promise<void> {
    const active = metaStore.findRunningSeatByActorId(threadId);
    if (!active) return;
    stores.review.updateSeatStatus({
      roundId: active.roundId,
      seatKey: active.seatKey,
      status: "failed",
      summary: reason,
      clearNonce: true,
      updatedAt: clock.nowMs(),
    });
    spawnNonces.revokeSeat(active.roundId, active.seatKey);
    const remaining = stores.review.listSeats(active.roundId);
    if (remaining.every((s) => s.status !== "running")) {
      stores.review.failRoundAndClearNonces(active.roundId, reason, clock.nowMs());
      clearRoundTimers(active.roundId);
    }
    notify(active.sessionId);
  }

  function isReviewSeatThread(threadId: string): boolean {
    return authorizedSeats.has(threadId) || metaStore.findRunningSeatByActorId(threadId) !== null;
  }

  function dispose(): void {
    for (const roundId of [...roundTimers.keys()]) {
      clearRoundTimers(roundId);
    }
    authorizedSeats.clear();
  }

  return {
    configureAgent,
    submitSeatFromTool,
    settleOrFailSeat,
    scheduleRoundTimers,
    clearRoundTimers,
    isReviewSeatThread,
    handleThreadIdle: (threadId: string) =>
      settleOrFailSeat(threadId, "seat became idle without submitting review"),
    handleThreadFailed: (threadId: string, error?: string) =>
      settleOrFailSeat(threadId, error ?? "review seat failed"),
    dispose,
  };
}

export type RuntimeReviewCoordinator = ReturnType<typeof createRuntimeReviewCoordinator>;
