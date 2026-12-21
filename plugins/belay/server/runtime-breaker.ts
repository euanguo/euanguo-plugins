import {
  BelayServiceError,
  type BelayStores,
  type GateService,
  type ReviewService,
  type WorkspaceService,
} from "../belay-core/core/index.ts";
import {
  canonicalJson,
  type CircuitBreakerState,
  computeProgressDigest,
  createInitialCircuitBreakerState,
  evaluateCircuitBreaker,
  extractCanonicalTreeAnchor,
  isBlockingFinding,
} from "../belay-core/index.ts";
import type { ClockPort, HashPort, LoggerPort } from "../belay-core/ports/index.ts";
import type { EffectiveBelayPolicy } from "../lib/bb-policy.ts";
import type { BelayBbHostRouter } from "./bb-adapters.ts";
import type { BbMetaStore } from "./bb-sqlite-adapter.ts";

/** Services whose mutating entrypoints the interactive CircuitBreaker guards. */
export interface MutatingRuntimeServices {
  readonly workspace: WorkspaceService;
  readonly reviews: ReviewService;
  readonly gates: GateService;
}

export interface CircuitBreakerObserverDeps {
  readonly stores: BelayStores;
  readonly metaStore: BbMetaStore;
  readonly hosts: BelayBbHostRouter;
  readonly clock: ClockPort;
  readonly hash: HashPort;
  readonly getEffectivePolicy: (projectId?: string | null) => EffectiveBelayPolicy;
  readonly logger?: LoggerPort | undefined;
}

export interface CircuitBreakerObservationInput {
  readonly sessionId: string;
  readonly errorSignature?: string | null | undefined;
}

export interface CircuitBreakerObserver {
  assertAllows(sessionId: string): void;
  evaluate(input: CircuitBreakerObservationInput): Promise<void>;
}

export function circuitErrorSignature(error: unknown): string {
  if (error instanceof BelayServiceError) return `${error.code}: ${error.message}`;
  if (error instanceof Error) return error.message;
  return String(error);
}

function parseBreakerJson(raw: string | null, fallbackAt: number): CircuitBreakerState {
  if (!raw) return createInitialCircuitBreakerState(fallbackAt);
  try {
    const parsed = JSON.parse(raw) as Partial<CircuitBreakerState>;
    if (
      parsed === null ||
      typeof parsed !== "object" ||
      (parsed.status !== "CLOSED" && parsed.status !== "HALF_OPEN" && parsed.status !== "TRIPPED")
    ) {
      return createInitialCircuitBreakerState(fallbackAt);
    }
    return parsed as CircuitBreakerState;
  } catch {
    return createInitialCircuitBreakerState(fallbackAt);
  }
}

/** Reads both `interactive` and `loop` scopes: prefers any TRIPPED state, else most recent. */
export function readSessionBreakerState(
  stores: BelayStores,
  sessionId: string,
  fallbackAt = 0,
): CircuitBreakerState {
  const candidates: Array<{ readonly state: CircuitBreakerState; readonly updatedAt: number }> = [];
  for (const scope of ["loop", "interactive"] as const) {
    const row = stores.loop.getLoopState(sessionId, scope);
    if (!row) continue;
    candidates.push({
      state: parseBreakerJson(row.stateJson, row.updatedAt),
      updatedAt: row.updatedAt,
    });
  }
  const tripped = candidates.find((item) => item.state.status === "TRIPPED");
  if (tripped) return tripped.state;
  candidates.sort((a, b) => b.updatedAt - a.updatedAt);
  return candidates[0]?.state ?? createInitialCircuitBreakerState(fallbackAt);
}

/** Throws `CIRCUIT_BREAKER_TRIPPED` when either interactive or loop scope is TRIPPED. */
export function assertBreakerAllowsMutation(stores: BelayStores, sessionId: string): void {
  for (const scope of ["interactive", "loop"] as const) {
    const row = stores.loop.getLoopState(sessionId, scope);
    if (!row) continue;
    const state = parseBreakerJson(row.stateJson, row.updatedAt);
    if (state.status === "TRIPPED") {
      throw new BelayServiceError(
        "CIRCUIT_BREAKER_TRIPPED",
        `Circuit breaker is TRIPPED (${scope}: ${state.tripReason ?? "UNKNOWN"}): ${state.tripDetail ?? "reset via verified UI loop.reset_breaker"}.`,
      );
    }
  }
}

export function createCircuitBreakerObserver(
  deps: CircuitBreakerObserverDeps,
): CircuitBreakerObserver {
  const { stores, metaStore, hosts, clock, hash, getEffectivePolicy, logger } = deps;

  async function evaluate(input: CircuitBreakerObservationInput): Promise<void> {
    try {
      const session = stores.ledger.getSessionById(input.sessionId);
      if (!session) return;
      const meta = metaStore.getSessionMeta(session.sessionId);
      const policy = getEffectivePolicy(meta?.projectId);
      let treeDigest = "fingerprint-unavailable";
      try {
        const hostId = await hosts.resolveDefaultHostId(meta?.hostId ?? null);
        const host = hosts.forHost(hostId);
        const fp = await host.captureFingerprint({ repoPath: session.repoPath });
        treeDigest = hash
          .sha256Hex(canonicalJson(extractCanonicalTreeAnchor(fp)))
          .toLowerCase();
      } catch (error) {
        logger?.warn("belay breaker fingerprint capture failed", {
          sessionId: session.sessionId,
          error: circuitErrorSignature(error),
        });
      }
      const passedScenarioIds = stores.ledger
        .listScenarios(session.sessionId)
        .filter((scenario) => scenario.verdict === "PASS")
        .map((scenario) => scenario.scenarioId);
      const openBlockingKeys = stores.review
        .listFindings({ sessionId: session.sessionId })
        .filter((finding) => isBlockingFinding(finding, policy.minBlockingSeverity))
        .map((finding) => `${finding.severity}:${finding.findingKey}:${finding.status}`);
      const progressDigest = computeProgressDigest(
        {
          passedScenarioIds,
          openBlockingKeys,
          normalizedDiffAndUntrackedHash: treeDigest,
        },
        (value) => hash.sha256Hex(value),
      );
      const now = clock.nowMs();
      const currentRow = stores.loop.getLoopState(session.sessionId, "interactive");
      const current = currentRow
        ? parseBreakerJson(currentRow.stateJson, now)
        : createInitialCircuitBreakerState(now);
      const next = evaluateCircuitBreaker(current, {
        progressDigest,
        passedScenarioIds,
        errorSignature: input.errorSignature ?? null,
        nowMs: now,
      });
      stores.loop.putLoopState({
        sessionId: session.sessionId,
        scope: "interactive",
        stateJson: JSON.stringify(next),
        updatedAt: now,
      });
    } catch (error) {
      logger?.warn("belay circuit breaker evaluation failed", {
        sessionId: input.sessionId,
        error: circuitErrorSignature(error),
      });
    }
  }

  return {
    assertAllows: (sessionId) => assertBreakerAllowsMutation(stores, sessionId),
    evaluate,
  };
}

interface GuardOptions<T> {
  readonly evaluateOnSuccess?: boolean | ((result: T) => boolean);
  readonly evaluateOnError?: boolean;
  readonly errorSignatureOnResult?: (result: T) => string | null;
}

function gateFailureSignature(ledger: {
  readonly tier: string;
  readonly status: string;
  readonly commandResults: readonly {
    readonly command: string;
    readonly exitCode: number | null;
    readonly timedOut: boolean;
    readonly failureExcerpt?: string | null | undefined;
  }[];
}): string {
  const failed = ledger.commandResults
    .filter((item) => item.exitCode !== 0 || item.timedOut)
    .map(
      (item) =>
        `${item.command}:${item.exitCode ?? "null"}:${item.timedOut ? "timeout" : "fail"}:${item.failureExcerpt ?? ""}`,
    )
    .join("|");
  return `${ledger.tier}:${ledger.status}:${failed || "no-command-results"}`;
}

function gateResultErrorSignature(ledger: {
  readonly tier: string;
  readonly status: string;
  readonly commandResults: readonly {
    readonly command: string;
    readonly exitCode: number | null;
    readonly timedOut: boolean;
    readonly failureExcerpt?: string | null | undefined;
  }[];
}): string | null {
  if (ledger.status === "failed" || ledger.status === "timed_out") {
    return `gate_${ledger.status}:${gateFailureSignature(ledger)}`;
  }
  return null;
}

/**
 * Service-layer circuit-breaker seam. Installs TRIPPED interception on every
 * mutating runtime entrypoint so agent tools and direct runtime callers cannot
 * bypass the breaker, and records interactive observations on terminal results.
 */
export function wrapMutatingRuntimeServices<T extends MutatingRuntimeServices>(
  services: T,
  deps: { readonly observer: CircuitBreakerObserver; readonly stores: BelayStores },
): T {
  const { observer, stores } = deps;

  async function guarded<R>(
    sessionId: string | null | undefined,
    action: () => Promise<R>,
    options: GuardOptions<R> = {},
  ): Promise<R> {
    if (sessionId) observer.assertAllows(sessionId);
    try {
      const result = await action();
      if (sessionId && options.evaluateOnSuccess !== undefined) {
        const shouldEvaluate =
          typeof options.evaluateOnSuccess === "function"
            ? options.evaluateOnSuccess(result)
            : options.evaluateOnSuccess;
        if (shouldEvaluate) {
          await observer.evaluate({
            sessionId,
            errorSignature: options.errorSignatureOnResult?.(result) ?? null,
          });
        }
      }
      return result;
    } catch (error) {
      if (sessionId && options.evaluateOnError === true) {
        await observer.evaluate({
          sessionId,
          errorSignature: circuitErrorSignature(error),
        });
      }
      throw error;
    }
  }

  const workspace: WorkspaceService = {
    ...services.workspace,
    commit: (input) =>
      guarded(input.sessionId, () => services.workspace.commit(input), {
        evaluateOnSuccess: true,
        evaluateOnError: true,
        errorSignatureOnResult: () => null,
      }),
    worktreeCreate: (input) =>
      guarded(input.sessionId, () => services.workspace.worktreeCreate(input), {
        evaluateOnSuccess: false,
      }),
    worktreeMerge: (input) =>
      guarded(input.sessionId, () => services.workspace.worktreeMerge(input), {
        evaluateOnSuccess: false,
      }),
  };

  const gates: GateService = {
    ...services.gates,
    run: (input) =>
      guarded(input.sessionId, () => services.gates.run(input), {
        evaluateOnSuccess: (result) => result.ledger.status !== "running",
        evaluateOnError: true,
        errorSignatureOnResult: (result) => gateResultErrorSignature(result.ledger),
      }),
    async status(input) {
      const before = input.ledgerId
        ? stores.workspace.getGateLedger(input.ledgerId)
        : stores.workspace.getLatestGateLedger(input.sessionId);
      const wasRunning = before?.status === "running";
      try {
        const result = await services.gates.status(input);
        if (wasRunning && result.status !== "running") {
          await observer.evaluate({
            sessionId: input.sessionId,
            errorSignature: gateResultErrorSignature(result),
          });
        }
        return result;
      } catch (error) {
        await observer.evaluate({
          sessionId: input.sessionId,
          errorSignature: circuitErrorSignature(error),
        });
        throw error;
      }
    },
    cancel: (input) => services.gates.cancel(input),
  };

  const reviews: ReviewService = {
    ...services.reviews,
    start: (input) =>
      guarded(input.sessionId, () => services.reviews.start(input), {
        evaluateOnSuccess: false,
      }),
    submitSeat: (input) => {
      const submission =
        typeof input.submission === "object" && input.submission !== null
          ? (input.submission as { readonly roundId?: unknown })
          : {};
      const roundId = typeof submission.roundId === "string" ? submission.roundId : null;
      const sessionId = roundId ? stores.review.getRound(roundId)?.sessionId : undefined;
      return guarded(sessionId, () => services.reviews.submitSeat(input), {
        evaluateOnSuccess: (result) => result.round.status !== "running",
        evaluateOnError: true,
        errorSignatureOnResult: (result) =>
          result.round.status === "failed"
            ? `review_round_failed:${result.round.summary ?? "failed"}`
            : null,
      });
    },
    cancel: (input) => services.reviews.cancel(input),
  };

  return { ...services, workspace, gates, reviews };
}
