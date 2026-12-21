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
  VerifierPort,
  VerifierSpawnRequest,
} from "../belay-core/ports/index.ts";
import { BELAY_PARENT_TOOLS, BELAY_SEAT_TOOLS } from "./agent-tools.ts";
import type {
  SpawnNonceBinding,
  SpawnNonceRegistry,
} from "./bb-adapters.ts";
import type { BbMetaStore } from "./bb-sqlite-adapter.ts";

const MAX_TRACKED_SEATS = 2_000;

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
  readonly spawnNonces: SpawnNonceRegistry;
  readonly revokeEscalatedWaivers: (sessionId: string) => string[];
  readonly notify: (sessionId?: string | null) => void;
}

export function createRuntimeReviewCoordinator(deps: RuntimeReviewCoordinatorDeps) {
  const { stores, metaStore, reviews, clock, spawnNonces, revokeEscalatedWaivers, notify } =
    deps;
  const authorizedSeats = new Map<string, SpawnNonceBinding>();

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
    },
  ) {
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
    const round = stores.review.getRound(input.roundId);
    const meta = round ? metaStore.getSessionMeta(round.sessionId) : null;
    const res = await reviews.submitSeat({
      token,
      submission: input,
      ...(meta?.hostId ? { hostId: meta.hostId } : {}),
    });
    spawnNonces.revokeSeat(input.roundId, input.seatKey);
    revokeEscalatedWaivers(res.round.sessionId);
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
    }
    notify(active.sessionId);
  }

  return {
    configureAgent,
    submitSeatFromTool,
    settleOrFailSeat,
    handleThreadIdle: (threadId: string) =>
      settleOrFailSeat(threadId, "seat became idle without submitting review"),
    handleThreadFailed: (threadId: string, error?: string) =>
      settleOrFailSeat(threadId, error ?? "review seat failed"),
    dispose: () => authorizedSeats.clear(),
  };
}

export type RuntimeReviewCoordinator = ReturnType<typeof createRuntimeReviewCoordinator>;
