import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  createBelayStores,
  createDecisionService,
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
} from "../belay-core/ports/index.ts";
import {
  createBelayActionRouter,
  type BelayActionCaller,
  type BelayActionRuntime,
} from "./action-router.ts";
import { createBelaySurfaceRegistrar } from "./agent-tools.ts";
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
} from "./bb-adapters.ts";
import { readBelayCatalog, type BelayCatalogInput } from "./bb-catalog.ts";
import {
  adaptBbSqliteDatabase,
  BELAY_BB_MIGRATIONS,
  createBbMetaStore,
} from "./bb-sqlite-adapter.ts";
import { applyBelayMigrationsToLocalDb } from "./bb-sqlite-migrations.ts";
import { registerBelayCli } from "./cli-register.ts";
import { createBelayMentionProvider } from "./mention-provider.ts";
import {
  applyPolicyGatesFallback,
  assertAstEngineAvailableForCommit,
  assertNoOpenBlockingFindingsForPolicy,
} from "./policy-guards.ts";
import { isRepoPathInProjectEnvironments } from "./run-target.ts";
import {
  createCircuitBreakerObserver,
  wrapMutatingRuntimeServices,
} from "./runtime-breaker.ts";
import {
  createRuntimeReviewCoordinator,
  failureDetail,
  type ReviewWatchdogTimers,
  wrapSeatVerifier,
} from "./runtime-review.ts";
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
  readonly timers?: ReviewWatchdogTimers | undefined;
}

export function createBelayServerRuntime(options: CreateBelayServerRuntimeOptions) {
  const { bb } = options;
  const rawDb = options.db ?? bb.storage.database();
  if (!options.db) {
    bb.storage.migrate(rawDb as never, [...BELAY_BB_MIGRATIONS]);
  }
  const db = options.db ?? adaptBbSqliteDatabase(rawDb);
  if (options.db) {
    applyBelayMigrationsToLocalDb(db, BELAY_BB_MIGRATIONS);
  }
  try {
    db.exec("PRAGMA recursive_triggers = ON;");
  } catch {
    /* best-effort for in-memory / minimal SQLite stubs */
  }
  try {
    db.exec("PRAGMA foreign_keys = ON;");
  } catch {
    /* best-effort for in-memory / minimal SQLite stubs */
  }
  const stores = createBelayStores(db);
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
  const verifier = wrapSeatVerifier({ baseVerifier, stores, metaStore, spawnNonces });

  const serviceCtx = {
    stores,
    hostRouter: hosts,
    clock,
    hash,
    verifier,
    authority,
    logger,
    spillPort,
  };
  const sessions = createSessionService(serviceCtx);
  const decisions = createDecisionService(serviceCtx);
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
  const breakerObserver = createCircuitBreakerObserver({
    stores,
    metaStore,
    hosts,
    clock,
    hash,
    getEffectivePolicy: policyOps.getEffectivePolicy,
    logger,
  });
  const rawServices = wrapMutatingRuntimeServices(
    { workspace, reviews, gates },
    { observer: breakerObserver, stores },
  );
  const watchdogHolder: {
    coordinator: ReturnType<typeof createRuntimeReviewCoordinator> | null;
  } = { coordinator: null };
  const reviewsWithWatchdog = {
    ...rawServices.reviews,
    async start(input: Parameters<typeof rawServices.reviews.start>[0]) {
      const res = await rawServices.reviews.start(input);
      watchdogHolder.coordinator?.scheduleRoundTimers(res.round);
      return res;
    },
    async cancel(input: Parameters<typeof rawServices.reviews.cancel>[0]) {
      try {
        return await rawServices.reviews.cancel(input);
      } finally {
        watchdogHolder.coordinator?.clearRoundTimers(input.roundId);
      }
    },
  };
  const services = { ...rawServices, reviews: reviewsWithWatchdog };
  const detailOps = createSessionDetailHelpers({
    stores,
    metaStore,
    sessions,
    clock,
    hash,
    getEffectivePolicy: policyOps.getEffectivePolicy,
  });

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

  const reviewSeats = createRuntimeReviewCoordinator({
    stores,
    metaStore,
    reviews: services.reviews,
    clock,
    hash,
    spawnNonces,
    revokeEscalatedWaivers: detailOps.revokeEscalatedWaivers,
    notify,
    verifier,
    hosts,
    timers: options.timers,
  });
  watchdogHolder.coordinator = reviewSeats;

  const runtimeCore: BelayActionRuntime = {
    stores,
    metaStore,
    sessions,
    decisions,
    gates: services.gates,
    reviews: services.reviews,
    workspace: services.workspace,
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
    assertBreakerAllowsMutation: (sessionId: string) => breakerObserver.assertAllows(sessionId),
    recordCircuitBreakerObservation: (input) => breakerObserver.evaluate(input),
  };
  const router = createBelayActionRouter(runtimeCore);
  const registrar = createBelaySurfaceRegistrar({
    runtime: runtimeCore,
    executeAction: router.executeAction,
    submitSeatFromTool: reviewSeats.submitSeatFromTool,
  });

  const unsubSignal = hosts.onSignal("jobProgress", (event) => {
    if (event.payload.phase !== "finished") return;
    const found = metaStore.findGateLedgerByJobId(event.payload.jobId);
    if (!found) return;
    void services.gates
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
      void services.gates
        .status({ sessionId: running.sessionId, ledgerId: running.ledgerId, hostId })
        .then(() => notify(running.sessionId))
        .catch(() => undefined);
    }
  });

  async function publishMainThreadAttention(threadId: string): Promise<void> {
    const activeSession = stores.ledger
      .listActiveSessions()
      .find(
        (session) =>
          metaStore.getSessionMeta(session.sessionId)?.originThreadId === threadId,
      );
    if (!activeSession) return;
    const meta = metaStore.getSessionMeta(activeSession.sessionId);
    const policy = policyOps.getEffectivePolicy(meta?.projectId);
    try {
      const live = await sessions.inspectLiveStatus({
        sessionId: activeSession.sessionId,
        ...(meta?.hostId ? { hostId: meta.hostId } : {}),
        minBlockingSeverity: policy.minBlockingSeverity,
      });
      const reasons: string[] = [];
      if (live.auditStatus === "stale_gate" || live.staleGateTiers.length > 0) {
        reasons.push("stale_gate");
      }
      if (
        live.auditStatus === "protected_violation" ||
        live.protectedViolations.length > 0
      ) {
        reasons.push("protected_violation");
      }
      const hasOpenP0 = stores.review
        .listFindings({ sessionId: activeSession.sessionId })
        .some(
          (finding) =>
            finding.severity === "P0" &&
            (finding.status === "open" ||
              finding.status === "disputed" ||
              finding.status === "disproved_candidate"),
        );
      if (hasOpenP0) reasons.push("open_p0");
      if (reasons.length === 0) return;
      bb.realtime?.publish("belay", {
        kind: "attention",
        sessionId: activeSession.sessionId,
        auditStatus: live.auditStatus,
        reasons,
        at: clock.nowMs(),
      });
    } catch (error) {
      logger.warn("belay main-thread idle attention check failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async function handleThreadIdle(threadId: string): Promise<void> {
    if (reviewSeats.isReviewSeatThread(threadId)) {
      await reviewSeats.handleThreadIdle(threadId);
      return;
    }
    await publishMainThreadAttention(threadId);
  }

  function dispose(): void {
    unsubSignal();
    unsubExit();
    reviewSeats.dispose();
  }

  if (options.registerSurfaces !== false) {
    bb.agents.configure(reviewSeats.configureAgent);
    registrar.registerRpc(bb);
    registrar.registerTools(bb);
    registerBelayCli(bb, runtimeCore, router.executeAction);
    bb.events.on("thread.idle", (event) => {
      void handleThreadIdle(event.thread.id);
    });
    bb.events.on("thread.failed", (event) => {
      void reviewSeats.settleOrFailSeat(event.thread.id, failureDetail(event));
    });
    bb.events.on("turn.failed", (event) => {
      void reviewSeats.settleOrFailSeat(event.threadId, failureDetail(event));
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
    submitSeatFromTool: reviewSeats.submitSeatFromTool,
    configureAgent: reviewSeats.configureAgent,
    handleThreadIdle,
    handleThreadFailed: reviewSeats.handleThreadFailed,
    dispose,
  };
}

export type BelayServerRuntime = ReturnType<typeof createBelayServerRuntime>;
