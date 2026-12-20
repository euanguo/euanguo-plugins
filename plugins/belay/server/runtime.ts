import type {
  BbPluginApi,
  PluginAgentConfiguration,
  PluginAgentConfigurationContext,
} from "@get-bb/plugin-sdk";
import {
  BelayServiceError,
  createBelayStores,
  createGateService,
  createReviewService,
  createSessionService,
  createWorkspaceService,
} from "../belay-core/core/index.ts";
import type {
  AuthorityPort,
  ClockPort,
  HashPort,
  LoggerPort,
  SpillPort,
  SqlDatabaseLike,
  VerifierPort,
  VerifierSpawnRequest,
} from "../belay-core/ports/index.ts";
import {
  createBelayActionRouter,
  type BelayActionCaller,
  type BelayActionRuntime,
} from "./action-router.ts";
import {
  BELAY_PARENT_TOOLS,
  BELAY_SEAT_TOOLS,
  createBelaySurfaceRegistrar,
} from "./agent-tools.ts";
import {
  createBbAuthorityPort,
  createBbClockPort,
  createBbHashPort,
  createBbHostRouter,
  createBbLoggerPort,
  createBbSpillPort,
  createBbVerifierPort,
  createSingleBbHostRouter,
  createSpawnNonceRegistry,
  type BelayBbHostPort,
  type BelayBbHostRouter,
  type SpawnNonceBinding,
} from "./bb-adapters.ts";
import { readBelayCatalog, type BelayCatalogInput } from "./bb-catalog.ts";
import {
  adaptBbSqliteDatabase,
  BELAY_BB_MIGRATIONS,
  createBbMetaStore,
} from "./bb-sqlite-adapter.ts";
import { registerBelayCli } from "./cli-register.ts";
import { createBelayMentionProvider } from "./mention-provider.ts";
import {
  applyPolicyGatesFallback,
  assertAstEngineAvailableForCommit,
  assertNoOpenBlockingFindingsForPolicy,
} from "./policy-guards.ts";
import { isRepoPathInProjectEnvironments } from "./run-target.ts";
import {
  createPolicyAndProfileOps,
  createSessionDetailHelpers,
  seedBelayDefaults,
} from "./session-detail.ts";

/** Wires Belay's pure core services into BB's server runtime with clean disposal. */
export interface CreateBelayServerRuntimeOptions {
  readonly bb: BbPluginApi;
  readonly db?: SqlDatabaseLike;
  readonly dataDir?: string;
  readonly host?: BelayBbHostPort;
  readonly hosts?: BelayBbHostRouter;
  readonly verifier?: VerifierPort;
  readonly authority?: AuthorityPort;
  readonly spillPort?: SpillPort;
  readonly clock?: ClockPort;
  readonly hash?: HashPort;
  readonly logger?: LoggerPort;
  readonly defaultHostId?: string;
  readonly registerSurfaces?: boolean;
}

const MAX_TRACKED_SEATS = 2_000;

function failureDetail(event: unknown): string {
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

export function createBelayServerRuntime(options: CreateBelayServerRuntimeOptions) {
  const { bb } = options;
  const rawDb = options.db ?? bb.storage.database();
  if (!options.db) {
    bb.storage.migrate(rawDb as never, [...BELAY_BB_MIGRATIONS]);
  }
  const db = options.db ?? adaptBbSqliteDatabase(rawDb);
  const stores = createBelayStores(db);
  if (options.db) {
    for (const stmt of BELAY_BB_MIGRATIONS) db.exec(stmt);
  }
  const metaStore = createBbMetaStore(db);
  const dataDir = options.dataDir ?? bb.storage.experimental_directory();
  const clock = options.clock ?? createBbClockPort();
  const hash = options.hash ?? createBbHashPort();
  const logger = options.logger ?? createBbLoggerPort(bb);
  const spillPort = options.spillPort ?? createBbSpillPort(dataDir);
  const authority = options.authority ?? createBbAuthorityPort();
  const spawnNonces = createSpawnNonceRegistry();
  const baseHosts: BelayBbHostRouter =
    options.hosts ??
    (options.host
      ? createSingleBbHostRouter(options.host, options.defaultHostId ?? "host_local")
      : createBbHostRouter(bb, options.defaultHostId));

  seedBelayDefaults(metaStore, clock.nowMs());

  const policyOps = createPolicyAndProfileOps(metaStore, clock);
  const policyWrappedPorts = new WeakMap<BelayBbHostPort, BelayBbHostPort>();
  const hosts: BelayBbHostRouter = {
    resolveDefaultHostId: (preferred) => baseHosts.resolveDefaultHostId(preferred),
    onSignal: (signal, handler) => baseHosts.onSignal(signal, handler),
    onWorkerExit: (handler) => baseHosts.onWorkerExit(handler),
    forHost(hostId: string): BelayBbHostPort {
      const inner = baseHosts.forHost(hostId);
      const cached = policyWrappedPorts.get(inner);
      if (cached) return cached;
      const wrapped: BelayBbHostPort = {
        ...inner,
        loadTrustedConfig: async (input) => {
          const loaded = await inner.loadTrustedConfig(input);
          const projectId = metaStore.findLatestProjectIdByRepoPath(input.repoPath);
          return applyPolicyGatesFallback(loaded, policyOps.getEffectivePolicy(projectId).gates);
        },
      };
      policyWrappedPorts.set(inner, wrapped);
      return wrapped;
    },
  };

  // P2-7: `spawnNonces` are strictly in-memory; fail any pre-existing running
  // review rounds on startup so seats never stay wedged after server restart.
  for (const staleRound of metaStore.listRunningRounds()) {
    const reason =
      "Server restarted — review seat token invalidated; please restart review round";
    for (const seat of stores.review.listSeats(staleRound.roundId)) {
      spawnNonces.revokeSeat(staleRound.roundId, seat.seatKey);
    }
    stores.review.failRoundAndClearNonces(staleRound.roundId, reason, clock.nowMs());
    logger.warn("belay failed wedged review round after server restart", {
      roundId: staleRound.roundId,
      sessionId: staleRound.sessionId,
    });
  }

  const baseVerifier = options.verifier ?? createBbVerifierPort(bb);
  const verifier: VerifierPort = {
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

  const serviceCtx = { stores, hostRouter: hosts, clock, hash, verifier, authority, logger };
  const sessions = createSessionService(serviceCtx);
  const gates = createGateService(serviceCtx);
  const reviews = createReviewService(serviceCtx);
  const baseWorkspace = createWorkspaceService(serviceCtx);
  const workspace = {
    ...baseWorkspace,
    async commit(input: Parameters<typeof baseWorkspace.commit>[0]) {
      const session = stores.ledger.getSessionById(input.sessionId);
      if (session) {
        const meta = metaStore.getSessionMeta(session.sessionId);
        const policy = policyOps.getEffectivePolicy(meta?.projectId);
        assertNoOpenBlockingFindingsForPolicy(
          stores.review.listFindings({ sessionId: session.sessionId }),
          policy.minBlockingSeverity,
          "commit",
        );
        const hostId = input.hostId ?? meta?.hostId ?? undefined;
        await assertAstEngineAvailableForCommit(
          { hosts },
          { repoPath: input.repoPath, hostId, baseRef: session.baseSha ?? undefined },
        );
      }
      return baseWorkspace.commit(input);
    },
    async worktreeMerge(input: Parameters<typeof baseWorkspace.worktreeMerge>[0]) {
      const session = stores.ledger.getSessionById(input.sessionId);
      const wt = stores.workspace.getWorktree(input.worktreeId);
      if (session && wt) {
        const meta = metaStore.getSessionMeta(session.sessionId);
        const policy = policyOps.getEffectivePolicy(meta?.projectId);
        assertNoOpenBlockingFindingsForPolicy(
          stores.review.listFindings({ sessionId: session.sessionId }),
          policy.minBlockingSeverity,
          "merge worktree",
        );
        const hostId = input.hostId ?? meta?.hostId ?? undefined;
        await assertAstEngineAvailableForCommit(
          { hosts },
          { repoPath: wt.worktreePath, hostId, baseRef: wt.baseSha },
        );
      }
      return baseWorkspace.worktreeMerge(input);
    },
  };
  const detailOps = createSessionDetailHelpers({
    stores,
    metaStore,
    sessions,
    clock,
    hash,
    getEffectivePolicy: policyOps.getEffectivePolicy,
  });
  const authorizedSeats = new Map<string, SpawnNonceBinding>();

  function notify(sessionId?: string | null): void {
    try {
      bb.realtime?.publish("belay", {
        kind: "state_changed",
        sessionId: sessionId ?? null,
        at: clock.nowMs(),
      });
    } catch {
      /* ephemeral realtime signal */
    }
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
    detailOps.revokeEscalatedWaivers(res.round.sessionId);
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

  const runtimeCore: BelayActionRuntime = {
    stores,
    metaStore,
    sessions,
    gates,
    reviews,
    workspace,
    hosts,
    authority,
    clock,
    hash,
    spillPort,
    spawnNonces,
    ...policyOps,
    readCatalog: (input: BelayCatalogInput) => readBelayCatalog(bb, input),
    isRepoInProject: (projectId: string, repoPath: string) =>
      isRepoPathInProjectEnvironments(bb, projectId, repoPath),
    ...detailOps,
    notify,
  };
  const router = createBelayActionRouter(runtimeCore);
  const registrar = createBelaySurfaceRegistrar({
    runtime: runtimeCore,
    executeAction: router.executeAction,
    submitSeatFromTool,
  });

  const unsubSignal = hosts.onSignal("jobProgress", (event) => {
    if (event.payload.phase !== "finished") return;
    const found = metaStore.findGateLedgerByJobId(event.payload.jobId);
    if (!found) return;
    void gates
      .status({ sessionId: found.sessionId, ledgerId: found.ledgerId, hostId: event.hostId })
      .then(() => notify(found.sessionId))
      .catch((err: unknown) =>
        logger.warn("belay jobProgress reconcile failed", { error: String(err) }),
      );
  });

  const unsubExit = hosts.onWorkerExit(({ hostId }) => {
    for (const running of metaStore.listRunningGateLedgers()) {
      const meta = metaStore.getSessionMeta(running.sessionId);
      if (meta?.hostId && meta.hostId !== hostId) continue;
      void gates
        .status({ sessionId: running.sessionId, ledgerId: running.ledgerId, hostId })
        .then(() => notify(running.sessionId))
        .catch(() => undefined);
    }
  });

  function dispose(): void {
    unsubSignal();
    unsubExit();
    authorizedSeats.clear();
  }

  if (options.registerSurfaces !== false) {
    bb.agents.configure(configureAgent);
    registrar.registerRpc(bb);
    registrar.registerTools(bb);
    registerBelayCli(bb, runtimeCore, router.executeAction);
    bb.events.on("thread.idle", (event) => {
      void settleOrFailSeat(event.thread.id, "seat became idle without submitting review");
    });
    bb.events.on("thread.failed", (event) => {
      void settleOrFailSeat(event.thread.id, failureDetail(event));
    });
    bb.events.on("turn.failed", (event) => {
      void settleOrFailSeat(event.threadId, failureDetail(event));
    });
    if (typeof bb.ui?.registerMentionProvider === "function") {
      bb.ui.registerMentionProvider(createBelayMentionProvider({ bb, hosts }));
    }
    bb.onDispose(() => dispose());
  }

  return {
    ...runtimeCore,
    executeAction: (name: string, input: unknown, caller: BelayActionCaller) =>
      router.executeAction(name, input, caller),
    submitSeatFromTool,
    configureAgent,
    handleThreadIdle: (threadId: string) =>
      settleOrFailSeat(threadId, "seat became idle without submitting review"),
    handleThreadFailed: (threadId: string, error?: string) =>
      settleOrFailSeat(threadId, error ?? "review seat failed"),
    dispose,
  };
}

export type BelayServerRuntime = ReturnType<typeof createBelayServerRuntime>;
