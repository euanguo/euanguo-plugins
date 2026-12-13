export const MAX_EXCHANGE_DEPTH = 3;
export const EXCHANGE_RATE_WINDOW_MS = 10 * 60 * 1000;
export const MAX_PAIR_EXCHANGES_PER_WINDOW = 6;

export interface ExchangeGuardInput {
  readonly fromAgentId: string;
  readonly toAgentId: string;
  readonly currentDepth: number;
  readonly parentTainted: boolean;
  readonly callerTainted?: boolean;
  readonly recentPairCount: number;
  readonly targetPaused: boolean;
  readonly globalPaused: boolean;
}

export type ExchangeGuardDecision =
  | {
      readonly allowed: true;
      readonly nextDepth: number;
      readonly tainted: boolean;
    }
  | {
      readonly allowed: false;
      readonly reason:
        | "self_ask_forbidden"
        | "global_emergency_pause"
        | "target_agent_paused"
        | "max_depth_exceeded"
        | "pair_rate_limited";
      readonly escalateToHuman: boolean;
    };

/**
 * Pure inter-agent loop, rate-limit, pause, and taint propagation guard.
 * Absorbs bounded exchange invariants so agents never spin in mutual ask loops.
 */
export function evaluateExchangeGuard(
  input: ExchangeGuardInput,
): ExchangeGuardDecision {
  if (input.fromAgentId === input.toAgentId) {
    return {
      allowed: false,
      reason: "self_ask_forbidden",
      escalateToHuman: false,
    };
  }
  if (input.globalPaused) {
    return {
      allowed: false,
      reason: "global_emergency_pause",
      escalateToHuman: false,
    };
  }
  if (input.targetPaused) {
    return {
      allowed: false,
      reason: "target_agent_paused",
      escalateToHuman: false,
    };
  }

  const nextDepth = Math.max(0, input.currentDepth) + 1;
  if (nextDepth > MAX_EXCHANGE_DEPTH) {
    return {
      allowed: false,
      reason: "max_depth_exceeded",
      escalateToHuman: true,
    };
  }

  if (input.recentPairCount >= MAX_PAIR_EXCHANGES_PER_WINDOW) {
    return {
      allowed: false,
      reason: "pair_rate_limited",
      escalateToHuman: true,
    };
  }

  return {
    allowed: true,
    nextDepth,
    tainted: Boolean(input.parentTainted || input.callerTainted),
  };
}
