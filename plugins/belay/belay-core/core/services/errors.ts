export const BELAY_SERVICE_ERROR_CODES = [
  "NO_SESSION",
  "SCENARIOS_INCOMPLETE",
  "OPEN_BLOCKING_FINDINGS",
  "OPEN_BRANCH_DEBT",
  "REVIEW_ROUND_RUNNING",
  "BRANCH_MISMATCH",
  "WORKTREE_DIRTY",
  "PROTECTED_CONFIG_DIRTY",
  "INVALID_CONFIG",
  "TEMPLATE_NOT_FOUND",
  "POLICY_VIOLATION",
  "GATE_RUNNING",
  "GATE_FAILED",
  "STALE_GATE",
  "STALE_SCENARIO_RECEIPT",
  "NO_SEAT_PROVIDER",
  "UNSUPPORTED_RUBRIC",
  "READONLY_VIOLATION",
  "DISPUTE_LIMIT_REACHED",
  "DISPUTE_INVALID_STATE",
  "INVALID_SEAT_TOKEN",
  "SEAT_NOT_RUNNING",
  "STALE_HEAD",
  "P0_NOT_DEFERRABLE",
  "RULE_NOT_DEFERRABLE",
  "DEBT_CAP_REACHED",
  "EVIDENCE_VERIFICATION_FAILED",
  "AUTHORITY_REQUIRED",
  "SESSION_LEASE_HELD",
  "CIRCUIT_BREAKER_TRIPPED",
  "GATE_COMMANDS_EMPTY",
  "GATE_NOT_FOUND",
  "ROUND_NOT_FOUND",
  "FINDING_NOT_FOUND",
  "WORKTREE_NOT_FOUND",
  "WORKTREE_NOT_ACTIVE",
  "DEBT_NOT_FOUND",
  "INVALID_INPUT",
  "EMPTY_COMMIT_MESSAGE",
  "PROTECTED_VIOLATION",
  "ANTI_GOODHART_FAILED",
  "MERGE_CONFLICT",
  "MERGE_FAILED",
  "SEAT_SPAWN_FAILED",
  "HOST_ERROR",
] as const;

export type BelayServiceErrorCode = (typeof BELAY_SERVICE_ERROR_CODES)[number];

/** Typed pure core service error matching contract error codes. */
export class BelayServiceError extends Error {
  readonly code: BelayServiceErrorCode;

  constructor(code: BelayServiceErrorCode, message: string) {
    super(message);
    this.name = "BelayServiceError";
    this.code = code;
  }
}

export function mapHostError(
  error: unknown,
  fallbackCode: BelayServiceErrorCode = "HOST_ERROR",
): BelayServiceError {
  if (error instanceof BelayServiceError) {
    return error;
  }
  const message = error instanceof Error ? error.message : String(error);
  const match = /^([A-Z][A-Z0-9_]+):\s*(.*)$/su.exec(message);
  if (match?.[1] !== undefined) {
    const code = match[1];
    if ((BELAY_SERVICE_ERROR_CODES as readonly string[]).includes(code)) {
      return new BelayServiceError(code as BelayServiceErrorCode, message);
    }
  }
  return new BelayServiceError(fallbackCode, message);
}
