import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  createBelayStores,
  createDecisionService,
  createGateService,
  createLifecycleService,
  createReviewService,
  createSessionService,
  createWorkspaceService,
  gateResultErrorSignature,
} from "../belay-core/core/index.ts";
import type { MinBlockingSeverity } from "../belay-core/domain/index.ts";
import type {
  AuthorityPort,
  ClockPort,
  HashPort,
  LoggerPort,
  NotificationPort,
  SpillPort,
  SqlDatabaseLike,
  TimerPort,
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
  createBbNotificationPort,
  createBbSpillPort,
  createBbTimerPort,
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
  applyPolicyConfigOverlay,
  assertAstEngineAvailableForCommit,
  assertNoOpenBlockingFindingsForPolicy,
} from "./policy-guards.ts";
import { cleanupOrphanedBelayReviewEnvironments } from "./review-env-cleanup.ts";
import { isRepoPathInProjectEnvironments } from "./run-target.ts";
import { createRuntimeBreaker } from "./runtime-breaker.ts";
import {
  createRuntimeReviewCoordinator,
  createSeatRegistry,
  failureDetail,
  wrapSeatVerifier,
} from "./runtime-review.ts";
import {
  createPolicyAndProfileOps,
  createSessionDetailHelpers,
  seedBelayDefaults,
} from "./session-detail.ts";
import { createMainThreadAttention } from "./thread-attention.ts";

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
  /** Parent-thread wakeup transport; defaults to BB `threads.send`. */
  readonly notifier?: NotificationPort;
  /** Fake-timer injection for deterministic watchdog tests. */
  readonly timers?: TimerPort;
  readonly defaultHostId?: string;
  readonly registerSurfaces?: boolean;
  /** Set `false` to opt out of the one-shot startup `reconcileRunning()` sweep. */
  readonly reconcileOnStart?: boolean;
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
          return applyPolicyConfigOverlay(loaded, policyOps.getEffectivePolicy(projectId));
        },
      };
      policyWrappedPorts.set(inner, wrapped);
      return wrapped;
    },
  };

  const seatRegistry = createSeatRegistry({ spawnNonces });
  const startupAbort = new AbortController();
  const baseVerifier = options.verifier ?? createBbVerifierPort(bb, { logger });
  const verifier = wrapSeatVerifier({
    baseVerifier,
    stores,
    metaStore,
    spawnNonces,
    seats: seatRegistry,
  });
  const timers = options.timers ?? createBbTimerPort();
  const notifier =
    options.notifier ??
    createBbNotificationPort(bb, {
      metaStore,
      notify,
      // Unified with the coordinator check: in-memory registry ∪ DB-running seat.
      isAuthorizedSeatThread: (threadId) =>
        seatRegistry.has(threadId) || metaStore.findRunningSeatByActorId(threadId) !== null,
      logger,
    });

  const serviceCtx = {
    stores,
    hostRouter: hosts,
    clock,
    hash,
    verifier,
    authority,
    logger,
    spillPort,
    notifier,
    timers,
  };
  const baseSessions = createSessionService(serviceCtx);
  let onSessionCancelledRound:
    | ((roundId: string, hostId?: string) => Promise<void>)
    | undefined;
  const sessionsWithLifecycle = {
    ...baseSessions,
    async finish(input: Parameters<typeof baseSessions.finish>[0]) {
      const res = await baseSessions.finish(input);
      if (onSessionCancelledRound !== undefined) {
        for (const roundId of res.cancelledRoundIds) {
          await onSessionCancelledRound(roundId, input.hostId);
        }
      }
      return res;
    },
  };
  const sessions = sessionsWithLifecycle;
  const decisions = createDecisionService(serviceCtx);
  const gates = createGateService(serviceCtx);
  const reviews = createReviewService(serviceCtx);
  const baseWorkspace = createWorkspaceService(serviceCtx);

  /** Shared BB-side commit/merge guards layered on top of Core's own gate checks. */
  async function assertWorkspaceMutationAllowed(input: {
    readonly sessionId: string;
    readonly repoPath: string;
    readonly baseRef: string | null | undefined;
    readonly hostId?: string | undefined;
    readonly label: string;
  }): Promise<void> {
    const meta = metaStore.getSessionMeta(input.sessionId);
    assertNoOpenBlockingFindingsForPolicy(
      stores.review.listFindings({ sessionId: input.sessionId }),
      policyOps.getEffectivePolicy(meta?.projectId).minBlockingSeverity,
      input.label,
    );
    await assertAstEngineAvailableForCommit(
      { hosts },
      {
        repoPath: input.repoPath,
        hostId: input.hostId ?? meta?.hostId ?? undefined,
        baseRef: input.baseRef ?? undefined,
      },
    );
  }

  const workspace = {
    ...baseWorkspace,
    async commit(input: Parameters<typeof baseWorkspace.commit>[0]) {
      const session = stores.ledger.getSessionById(input.sessionId);
      if (session) {
        await assertWorkspaceMutationAllowed({
          sessionId: session.sessionId,
          repoPath: input.repoPath,
          baseRef: session.baseSha,
          hostId: input.hostId,
          label: "commit",
        });
      }
      return baseWorkspace.commit(input);
    },
    async worktreeMerge(input: Parameters<typeof baseWorkspace.worktreeMerge>[0]) {
      const session = stores.ledger.getSessionById(input.sessionId);
      const wt = stores.workspace.getWorktree(input.worktreeId);
      if (session && wt) {
        await assertWorkspaceMutationAllowed({
          sessionId: session.sessionId,
          repoPath: wt.worktreePath,
          baseRef: wt.baseSha,
          hostId: input.hostId,
          label: "merge worktree",
        });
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

  function resolveMinBlockingSeverity(sessionId: string): MinBlockingSeverity {
    const meta = metaStore.getSessionMeta(sessionId);
    return policyOps.getEffectivePolicy(meta?.projectId).minBlockingSeverity;
  }

  function resolveHostId(sessionId: string): string | undefined {
    return metaStore.getSessionMeta(sessionId)?.hostId ?? undefined;
  }

  // Acyclic wiring: breaker → lifecycle → review coordinator → runtime core. No mutable
  // "watchdog holder" indirection is needed because Core owns every timer and claim.
  const breaker = createRuntimeBreaker({
    ...serviceCtx,
    services: { workspace, gates, reviews },
    resolveMinBlockingSeverity,
    resolveHostId,
  });

  const lifecycle = createLifecycleService({
    ...serviceCtx,
    resolveMinBlockingSeverity,
    resolveHostId,
    resolveLifecyclePolicy: (sessionId) => {
      const meta = metaStore.getSessionMeta(sessionId);
      const policy = policyOps.getEffectivePolicy(meta?.projectId);
      return {
        autoArchiveReviewSeats: policy.autoArchiveReviewSeats,
        notifyParentOnAsyncSettle: policy.notifyParentOnAsyncSettle,
      };
    },
    onGateTerminal: async (ledger) => {
      // Not an error handler: `gateResultErrorSignature` returns `null` only for a real
      // passed/running ledger, which is a legitimate progress observation.
      await breaker.breakerService.evaluate({
        sessionId: ledger.sessionId,
        errorSignature: gateResultErrorSignature(ledger),
        ...(ledger.treeContentDigest !== null
          ? { progressDigest: ledger.treeContentDigest }
          : {}),
      });
      notify(ledger.sessionId);
    },
    onReviewTerminal: (round) => {
      detailOps.revokeEscalatedWaivers(round.sessionId);
      notify(round.sessionId);
    },
    onSeatTerminal: (seat) => seatRegistry.onSeatTerminal(seat),
  });

  async function settleRoundBestEffort(roundId: string, hostId?: string): Promise<void> {
    try {
      await lifecycle.onReviewRoundSettled(roundId, hostId);
    } catch (error) {
      logger.warn("belay review round settle failed", {
        roundId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  onSessionCancelledRound = async (roundId: string, hostId?: string) => {
    lifecycle.clearRoundWatchdog(roundId);
    // Caller-initiated session finish suppresses self-wakeup while still running
    // terminal seat cleanup, archival, and ephemeral BB snapshot environment release.
    try {
      stores.review.markReviewRoundNotified(roundId, clock.nowMs());
    } catch (error) {
      logger.warn("belay session finish notify claim failed", {
        roundId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    await settleRoundBestEffort(roundId, hostId);
  };

  const reviewsWithLifecycle = {
    ...breaker.reviews,
    async start(input: Parameters<typeof breaker.reviews.start>[0]) {
      const res = await breaker.reviews.start(input);
      lifecycle.scheduleRoundWatchdog(res.round);
      return res;
    },
    async cancel(input: Parameters<typeof breaker.reviews.cancel>[0]) {
      const settleCancelled = async () => {
        lifecycle.clearRoundWatchdog(input.roundId);
        // The caller initiated this terminal transition synchronously: claim the notification
        // first so `onReviewRoundSettled` still runs the atomic `terminal_handled_at` cleanup
        // (seat registry, archive, snapshot cleanup, UI notify) but emits ZERO `[belay_review]`
        // wakeups back into the requesting parent thread.
        try {
          stores.review.markReviewRoundNotified(input.roundId, clock.nowMs());
        } catch (error) {
          logger.warn("belay review cancel notify claim failed", {
            roundId: input.roundId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
        await settleRoundBestEffort(input.roundId);
      };
      try {
        const res = await breaker.reviews.cancel(input);
        await settleCancelled();
        return res;
      } catch (error) {
        if (stores.review.getRound(input.roundId)?.status === "cancelled") {
          await settleCancelled();
        }
        throw error;
      }
    },
  };

  /**
   * Missed-signal reaper (Seat 1 P1-2): `gates.status` applies the terminal host snapshot, which
   * leaves `notified_at`/`terminal_handled_at` unclaimed when the `jobProgress` signal never
   * arrived (single-host router, SDK without `experimental_onSignal`, or a dropped event). Reclaim
   * it here so the breaker feed and the single parent wakeup still happen. Core's claims are
   * atomic, so repeated polling stays strictly idempotent (≤ 1 feed, ≤ 1 wakeup).
   */
  const gatesWithReclaim = {
    ...breaker.gates,
    async status(input: Parameters<typeof breaker.gates.status>[0]) {
      // `GATE_NOT_FOUND` is thrown by Core's lookup BEFORE this point: read-only lookup errors
      // never touch the breaker.
      const ledger = await breaker.gates.status(input);
      if (
        ledger.status !== "running" &&
        ledger.status !== "cancelled" &&
        (ledger.notifiedAt === null ||
          ledger.notifiedAt === undefined ||
          ledger.terminalHandledAt === null ||
          ledger.terminalHandledAt === undefined)
      ) {
        try {
          await lifecycle.reconcileGate({
            sessionId: ledger.sessionId,
            ledgerId: ledger.ledgerId,
            ...(input.hostId !== undefined ? { hostId: input.hostId } : {}),
          });
        } catch (error) {
          logger.warn("belay gate.status reclaim failed", {
            ledgerId: ledger.ledgerId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      return ledger;
    },
  };

  const services = {
    workspace: breaker.workspace,
    gates: gatesWithReclaim,
    reviews: reviewsWithLifecycle,
  };

  const reviewSeats = createRuntimeReviewCoordinator({
    stores,
    metaStore,
    reviews: services.reviews,
    clock,
    spawnNonces,
    seats: seatRegistry,
    lifecycle,
    notify,
  });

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
    assertBreakerAllowsMutation: (sessionId: string) =>
      breaker.breakerService.assertAllows(sessionId),
    recordCircuitBreakerObservation: async (input) => {
      await breaker.breakerService.evaluate(input);
    },
  };
  const router = createBelayActionRouter(runtimeCore);
  const registrar = createBelaySurfaceRegistrar({
    runtime: runtimeCore,
    executeAction: router.executeAction,
    submitSeatFromTool: reviewSeats.submitSeatFromTool,
  });

  // Async gate completions settle exactly once through Core's `terminal_handled_at` claim,
  // which also owns the single breaker feed and the single parent wakeup.
  const unsubSignal = hosts.onSignal("jobProgress", (event) => {
    if (event.payload.phase !== "finished") return;
    const found = metaStore.findGateLedgerByJobId(event.payload.jobId);
    if (!found) return;
    void lifecycle
      .reconcileGate({
        sessionId: found.sessionId,
        ledgerId: found.ledgerId,
        hostId: event.hostId,
      })
      .catch((err: unknown) =>
        logger.warn("belay jobProgress reconcile failed", { error: String(err) }),
      );
  });

  const unsubExit = hosts.onWorkerExit(({ hostId }) => {
    for (const running of metaStore.listRunningGateLedgers()) {
      const meta = metaStore.getSessionMeta(running.sessionId);
      if (meta?.hostId && meta.hostId !== hostId) continue;
      void lifecycle
        .reconcileGate({
          sessionId: running.sessionId,
          ledgerId: running.ledgerId,
          hostId,
        })
        .catch(() => undefined);
    }
  });

  const publishMainThreadAttention = createMainThreadAttention({
    bb,
    stores,
    metaStore,
    sessions,
    clock,
    logger,
    getEffectivePolicy: policyOps.getEffectivePolicy,
  });

  async function handleThreadIdle(threadId: string): Promise<void> {
    if (reviewSeats.isReviewSeatThread(threadId)) {
      await reviewSeats.handleThreadIdle(threadId);
      return;
    }
    await publishMainThreadAttention(threadId);
  }

  let startupTimer: ReturnType<typeof setTimeout> | null = null;

  function dispose(): void {
    if (startupTimer !== null) {
      clearTimeout(startupTimer);
      startupTimer = null;
    }
    startupAbort.abort();
    unsubSignal();
    unsubExit();
    reviewSeats.dispose();
    lifecycle.dispose();
  }

  const cleanupOrphanedReviewEnvironments = (
    opts: {
      readonly dryRun?: boolean;
      readonly maxSnapshotAgeMs?: number;
      readonly minEnvironmentAgeMs?: number;
      readonly nowMs?: number;
      readonly signal?: AbortSignal;
    } = {},
  ) =>
    cleanupOrphanedBelayReviewEnvironments(bb, {
      stores,
      hosts,
      logger,
      disposeSignal: startupAbort.signal,
      ...opts,
    });

  if (options.registerSurfaces !== false) {
    bb.agents.configure(reviewSeats.configureAgent);
    registrar.registerRpc(bb);
    registrar.registerTools(bb);
    registerBelayCli(bb, runtimeCore, router.executeAction, {
      cleanupOrphanedReviewEnvironments,
    });
    bb.events.on("thread.idle", (event) => {
      void handleThreadIdle(event.thread.id).catch((error: unknown) => {
        logger.warn("belay thread.idle handling failed", {
          threadId: event.thread.id,
          error: error instanceof Error ? error.message : String(error),
        });
      });
    });
    bb.events.on("thread.failed", (event) => {
      void reviewSeats.settleOrFailSeat(event.thread.id, failureDetail(event)).catch(() => undefined);
    });
    bb.events.on("turn.failed", (event) => {
      void reviewSeats.settleOrFailSeat(event.threadId, failureDetail(event)).catch(() => undefined);
    });
    if (typeof bb.ui?.registerMentionProvider === "function") {
      bb.ui.registerMentionProvider(createBelayMentionProvider({ bb, hosts }));
    }
    bb.onDispose(() => dispose());
  }

  async function runStartupSweep(signal: AbortSignal): Promise<void> {
    if (signal.aborted || startupAbort.signal.aborted) return;
    let result: Awaited<ReturnType<typeof lifecycle.reconcileRunning>>;
    try {
      result = await lifecycle.reconcileRunning();
    } catch (error: unknown) {
      if (!signal.aborted && !startupAbort.signal.aborted) {
        logger.warn("belay startup reconcile failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
      return;
    }
    if (signal.aborted || startupAbort.signal.aborted) return;
    if (result.gates > 0 || result.roundsSettled > 0 || result.roundsRearmed > 0) {
      logger.info("belay startup reconcile", { ...result });
    }
    try {
      const swept = await cleanupOrphanedReviewEnvironments({ signal });
      if (
        !signal.aborted &&
        !startupAbort.signal.aborted &&
        (swept.deletedEnvironmentIds.length > 0 ||
          swept.failed.length > 0 ||
          swept.prunedDiskSnapshots > 0)
      ) {
        logger.info("belay startup snapshot cleanup", {
          scanned: swept.scanned,
          matchedSnapshots: swept.matchedSnapshots,
          deletedCount: swept.deletedEnvironmentIds.length,
          skippedCount: swept.skipped.length,
          failedCount: swept.failed.length,
          prunedDiskSnapshots: swept.prunedDiskSnapshots,
        });
      }
    } catch (error: unknown) {
      if (!signal.aborted && !startupAbort.signal.aborted) {
        logger.warn("belay startup snapshot cleanup failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  if (options.reconcileOnStart !== false) {
    if (options.registerSurfaces !== false && typeof bb.background?.service === "function") {
      bb.background.service("belay-startup-reconcile", {
        async start(serviceSignal) {
          await runStartupSweep(serviceSignal);
        },
      });
    } else if (options.registerSurfaces === false) {
      // Preserve synchronous reconcileRunning() prologue only in surface-less unit tests.
      void runStartupSweep(startupAbort.signal);
    } else {
      // Host without bb.background.service: defer out of factory registration via unref'd timer.
      startupTimer = setTimeout(() => {
        startupTimer = null;
        void runStartupSweep(startupAbort.signal);
      }, 0);
      (startupTimer as { readonly unref?: () => void }).unref?.();
    }
  }

  return {
    ...runtimeCore,
    lifecycle,
    breakerService: breaker.breakerService,
    cleanupOrphanedReviewEnvironments,
    reconcileRunning: (
      input: Parameters<typeof lifecycle.reconcileRunning>[0] = {},
    ): ReturnType<typeof lifecycle.reconcileRunning> => lifecycle.reconcileRunning(input),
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
