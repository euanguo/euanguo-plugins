import {
  type BelayStores,
  type CoreServiceContext,
  createBreakerService,
  type GateService,
  type InteractiveBreakerServices,
  type ReviewService,
  type WorkspaceService,
  wrapServicesWithInteractiveBreaker,
} from "../belay-core/core/index.ts";
import { type CircuitBreakerState, createInitialCircuitBreakerState } from "../belay-core/index.ts";
import type { MinBlockingSeverity } from "../belay-core/domain/index.ts";

/**
 * Thin BB seam over Core's interactive circuit breaker.
 *
 * Every piece of breaker logic — policy resolution, digest capture, interactive-mode
 * evaluation, error-signature filtering, TRIPPED interception, and the P0-2
 * `submitSeat` exemption — lives in mirrored
 * `belay-core/core/services/breaker-service.ts`. Nothing here may re-implement it.
 */

export interface RuntimeBreakerServices {
  readonly workspace: WorkspaceService;
  readonly gates: GateService;
  readonly reviews: ReviewService;
}

export type WrappedBreakerServices = InteractiveBreakerServices<{
  workspace: WorkspaceService;
  gate: GateService;
  review: ReviewService;
}>;

export interface RuntimeBreakerDeps extends CoreServiceContext {
  readonly services: RuntimeBreakerServices;
  /** Effective blocking severity for a session (trusted config); Core defaults to `P1`. */
  readonly resolveMinBlockingSeverity: (sessionId: string) => MinBlockingSeverity;
  /** Preferred host for live-tree digest capture. */
  readonly resolveHostId: (sessionId: string) => string | undefined;
}

const BREAKER_STATUSES = new Set(["CLOSED", "HALF_OPEN", "TRIPPED"]);
const BREAKER_TRIP_REASONS = new Set([
  "OSCILLATION_DETECTED",
  "NO_PROGRESS_LIMIT",
  "REPEATED_ERROR_LIMIT",
]);

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function countOf(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : 0;
}

function nullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/**
 * Defensive projection of the persisted `belay_loop_state` JSON.
 *
 * A corrupted / future-version row must never crash the strict Cockpit projection
 * (`BelayCircuitBreakerViewSchema`), so only known fields are picked and an unknown `status`
 * falls back to a fresh initial state. Round-tripping through this function also guarantees that
 * `status` is always one of `CLOSED | HALF_OPEN | TRIPPED`.
 */
function parsePersistedBreaker(raw: string | null, fallbackAt: number): CircuitBreakerState {
  if (!raw) return createInitialCircuitBreakerState(fallbackAt);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return createInitialCircuitBreakerState(fallbackAt);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return createInitialCircuitBreakerState(fallbackAt);
  }
  const row = parsed as Record<string, unknown>;
  const status = typeof row["status"] === "string" ? row["status"] : null;
  if (status === null || !BREAKER_STATUSES.has(status)) {
    return createInitialCircuitBreakerState(fallbackAt);
  }
  const tripReason =
    typeof row["tripReason"] === "string" && BREAKER_TRIP_REASONS.has(row["tripReason"])
      ? (row["tripReason"] as CircuitBreakerState["tripReason"])
      : null;
  return {
    status: status as CircuitBreakerState["status"],
    lastProgressDigest: nullableString(row["lastProgressDigest"]),
    seenProgressDigests: stringArray(row["seenProgressDigests"]),
    seenFailedKeys: stringArray(row["seenFailedKeys"]),
    passedScenarioIds: stringArray(row["passedScenarioIds"]),
    everPassedScenarioIds: stringArray(row["everPassedScenarioIds"]),
    lastErrorSignature: nullableString(row["lastErrorSignature"]),
    consecutiveNoProgressCount: countOf(row["consecutiveNoProgressCount"]),
    consecutiveSameErrorCount: countOf(row["consecutiveSameErrorCount"]),
    tripReason,
    tripDetail: nullableString(row["tripDetail"]),
    totalIterations: countOf(row["totalIterations"]),
    updatedAt:
      typeof row["updatedAt"] === "number" && Number.isFinite(row["updatedAt"])
        ? row["updatedAt"]
        : fallbackAt,
  };
}

/**
 * Read-only cockpit projection across BOTH persisted scopes: a TRIPPED state wins (the
 * legacy `loop` scope still gates batch loops), otherwise the most recently updated wins.
 */
export function readSessionBreakerState(
  stores: BelayStores,
  sessionId: string,
  fallbackAt = 0,
): CircuitBreakerState {
  const candidates: Array<{ readonly state: CircuitBreakerState; readonly updatedAt: number }> =
    [];
  for (const scope of ["loop", "interactive"] as const) {
    const row = stores.loop.getLoopState(sessionId, scope);
    if (!row) continue;
    candidates.push({
      state: parsePersistedBreaker(row.stateJson, row.updatedAt),
      updatedAt: row.updatedAt,
    });
  }
  const tripped = candidates.find((item) => item.state.status === "TRIPPED");
  if (tripped) return tripped.state;
  candidates.sort((a, b) => b.updatedAt - a.updatedAt);
  return candidates[0]?.state ?? createInitialCircuitBreakerState(fallbackAt);
}

/** Builds Core's `BreakerService` plus its TRIPPED-intercepted service wrappers. */
export function createRuntimeBreaker(deps: RuntimeBreakerDeps) {
  const breakerService = createBreakerService({
    ...deps,
    resolveMinBlockingSeverity: deps.resolveMinBlockingSeverity,
    resolveHostId: deps.resolveHostId,
  });
  const wrapped = wrapServicesWithInteractiveBreaker(
    {
      workspace: deps.services.workspace,
      gate: deps.services.gates,
      review: deps.services.reviews,
    },
    breakerService,
  );
  return {
    breakerService,
    workspace: wrapped.workspace,
    gates: wrapped.gate,
    reviews: wrapped.review,
  };
}

export type RuntimeBreaker = ReturnType<typeof createRuntimeBreaker>;
