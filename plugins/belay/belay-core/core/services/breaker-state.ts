import {
  type CircuitBreakerState,
  clearInteractiveFailureStreak,
  createInitialCircuitBreakerState,
  normalizeCircuitBreakerState,
} from "../../kernel/index.ts";
import type { BelayStores } from "./context.ts";

/** `belay_loop_state.scope` used by the long-horizon interactive circuit breaker. */
const INTERACTIVE_BREAKER_SCOPE = "interactive";

function parsePersistedState(rawJson: string): CircuitBreakerState | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return null;
  }
  return normalizeCircuitBreakerState(parsed as CircuitBreakerState);
}

/**
 * Loads the persisted interactive breaker state, normalizing legacy JSON rows that predate
 * `seenFailedKeys`. Corrupt rows fail closed (never silently resurrect a `TRIPPED` breaker).
 */
export function readInteractiveBreakerState(
  stores: BelayStores,
  sessionId: string,
  nowMs: number,
): CircuitBreakerState {
  const row = stores.loop.getLoopState(sessionId, INTERACTIVE_BREAKER_SCOPE);
  if (row === null) return createInitialCircuitBreakerState(nowMs);
  const parsed = parsePersistedState(row.stateJson);
  if (parsed === null) {
    throw new Error(
      `CORRUPT_LOOP_STATE: interactive circuit breaker state for "${sessionId}" is not valid JSON`,
    );
  }
  return parsed;
}

/** Upserts the interactive breaker state row (`scope = "interactive"`). */
export function putInteractiveBreakerState(
  stores: BelayStores,
  sessionId: string,
  state: CircuitBreakerState,
  nowMs: number,
): void {
  stores.loop.putLoopState({
    sessionId,
    scope: INTERACTIVE_BREAKER_SCOPE,
    stateJson: JSON.stringify(state),
    updatedAt: nowMs,
  });
}

/**
 * Best-effort streak clear after proven forward motion (guarded main-branch commit or a
 * successful slice merge). Never throws and never clears a `TRIPPED` breaker: that path
 * always requires verified `AuthorityPort` approval.
 */
export function clearInteractiveFailureStreakForSession(
  stores: BelayStores,
  sessionId: string,
  nowMs: number,
): void {
  const row = stores.loop.getLoopState(sessionId, INTERACTIVE_BREAKER_SCOPE);
  if (row === null) return;
  const parsed = parsePersistedState(row.stateJson);
  if (parsed === null) return;
  const next = clearInteractiveFailureStreak(parsed, nowMs);
  if (next !== parsed) {
    putInteractiveBreakerState(stores, sessionId, next, nowMs);
  }
}
