import type { AcceptanceVerdict, ExternalEvidenceReceipt } from "../domain/index.ts";

export interface ReceiptExpectation {
  readonly scenarioId: string;
  readonly expectedProducer: string;
  readonly candidateSha: string;
  readonly treeFingerprintDigest: string;
  readonly artifactDigest: string;
  readonly requiredChecks: readonly string[];
  /** True only when produced by a trusted host runner or verified against a trust keyring. */
  readonly trustVerified: boolean;
}

export interface ReceiptAssessment {
  readonly verdict: AcceptanceVerdict;
  readonly reasons: readonly string[];
}

/**
 * Pure anti-forgery verifier for external evidence receipts.
 * Negative checks yield FAIL; missing trust, controls, or mismatched bindings yield BLOCKED.
 */
export function assessExternalReceipt(
  receipt: ExternalEvidenceReceipt,
  expected: ReceiptExpectation,
): ReceiptAssessment {
  if (!expected.trustVerified) {
    return { verdict: "BLOCKED", reasons: ["UNTRUSTED_RECEIPT_SOURCE"] };
  }
  if (receipt.scenarioId !== expected.scenarioId) {
    return { verdict: "BLOCKED", reasons: ["SCENARIO_ID_MISMATCH"] };
  }
  if (receipt.producer !== expected.expectedProducer) {
    return { verdict: "BLOCKED", reasons: ["PRODUCER_MISMATCH"] };
  }
  if (receipt.candidateSha.toLowerCase() !== expected.candidateSha.toLowerCase()) {
    return { verdict: "BLOCKED", reasons: ["CANDIDATE_SHA_MISMATCH"] };
  }
  if (
    receipt.treeFingerprintDigest.toLowerCase() !== expected.treeFingerprintDigest.toLowerCase()
  ) {
    return { verdict: "BLOCKED", reasons: ["TREE_FINGERPRINT_MISMATCH"] };
  }
  if (receipt.artifactDigest.toLowerCase() !== expected.artifactDigest.toLowerCase()) {
    return { verdict: "BLOCKED", reasons: ["ARTIFACT_DIGEST_MISMATCH"] };
  }
  if (expected.requiredChecks.length === 0) {
    return { verdict: "BLOCKED", reasons: ["EMPTY_REQUIRED_CHECKS"] };
  }
  if (receipt.controlPassed !== true) {
    return { verdict: "BLOCKED", reasons: ["MISSING_POSITIVE_CONTROL"] };
  }

  const failedChecks = Object.entries(receipt.checks)
    .filter(([, passed]) => passed === false)
    .map(([name]) => name);
  if (failedChecks.length > 0) {
    return {
      verdict: "FAIL",
      reasons: failedChecks.map((name) => `CHECK_FAILED:${name}`),
    };
  }

  const missingChecks = expected.requiredChecks.filter((name) => receipt.checks[name] !== true);
  if (missingChecks.length > 0) {
    return {
      verdict: "BLOCKED",
      reasons: missingChecks.map((name) => `CHECK_MISSING:${name}`),
    };
  }

  return { verdict: "PASS", reasons: [] };
}
