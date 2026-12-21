import { BelayServiceError, type BelayServiceErrorCode } from "../belay-core/core/index.ts";

/** Normalizes arbitrary errors into typed `BelayServiceError` instances for RPC and ACI. */
export function toBelayServiceError(error: unknown): BelayServiceError {
  if (error instanceof BelayServiceError) return error;
  const message = error instanceof Error ? error.message : String(error);
  const match = /^([A-Z][A-Z0-9_]+):\s*(.*)$/su.exec(message);
  if (match?.[1] === "SCENARIO_CONTRACT_LOCKED" || match?.[1] === "AUTHORITY_REQUIRED") {
    return new BelayServiceError("AUTHORITY_REQUIRED", message);
  }
  if (match?.[1] === "PROTECTED_CONFIG_DIRTY") {
    return new BelayServiceError("PROTECTED_CONFIG_DIRTY", message);
  }
  if (match?.[1] === "CIRCUIT_BREAKER_TRIPPED") {
    return new BelayServiceError("CIRCUIT_BREAKER_TRIPPED", message);
  }
  if (
    match?.[1] === "PRODUCER_NOT_REGISTERED" ||
    match?.[1] === "INVALID_PRODUCER_CWD" ||
    match?.[1] === "ARTIFACT_OVERRIDE_FORBIDDEN" ||
    match?.[1] === "ARTIFACT_MISSING" ||
    match?.[1] === "RECEIPT_NOT_FOUND" ||
    match?.[1] === "UNBORN_HEAD"
  ) {
    return new BelayServiceError("EVIDENCE_VERIFICATION_FAILED", message);
  }
  return new BelayServiceError("HOST_ERROR" as BelayServiceErrorCode, message);
}
