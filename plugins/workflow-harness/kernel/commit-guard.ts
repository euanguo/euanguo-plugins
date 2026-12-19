import {
  diffTreeFingerprints,
  type AuditStatus, type BlockingSeverity, type FindingState,
  type GateLedgerRecord, type GateTier, type SessionAudit, type TreeFingerprint,
} from "../lib/domain-types.ts";
import type { GlobalPolicy } from "../lib/policy-schema.ts";
import { countOpenBySeverity, isBlockingFinding } from "./finding-reducer.ts";

/**
 * Pure honest audit and commit eligibility guards.
 * We never pretend to block raw bash `git commit`; instead we compare live HEAD
 * and working-tree fingerprints against the latest green `GateLedger`.
 */

export interface AuditInput {
  readonly baseSha: string | null;
  readonly headSha: string | null;
  readonly currentFingerprint: TreeFingerprint | null;
  readonly gateLedgers: readonly GateLedgerRecord[];
  readonly findings: readonly FindingState[];
  readonly protectedViolations: readonly string[];
  readonly policy: Pick<GlobalPolicy, "gates" | "uiOnlyLocks">;
  readonly requiredGateTiers?: readonly GateTier[];
  readonly minBlockingSeverity?: BlockingSeverity;
  readonly requireHumanSignoff?: boolean;
  readonly signoffApproved?: boolean;
  /** SHAs committed via `wh_workspace.commit` against a green gate ledger. */
  readonly verifiedCommitShas?: readonly string[];
  readonly workingTreeClean?: boolean;
}

export function latestGreenGate(
  ledgers: readonly GateLedgerRecord[],
  tier?: GateTier,
): GateLedgerRecord | null {
  const candidates = ledgers
    .filter((entry) => entry.status === "passed" && (tier === undefined || entry.tier === tier))
    .sort((left, right) => (right.finishedAt ?? right.createdAt) - (left.finishedAt ?? left.createdAt));
  return candidates[0] ?? null;
}

export function requiredTiersForPolicy(
  policy: Pick<GlobalPolicy, "gates">,
  explicitTier?: GateTier,
): GateTier[] {
  if (explicitTier) return [explicitTier];
  const tiers: GateTier[] = [];
  if (policy.gates.fast?.length) tiers.push("fast");
  if (policy.gates.milestone?.length) tiers.push("milestone");
  if (policy.gates.holdout?.length) tiers.push("holdout");
  return tiers;
}

export function evaluateSessionAudit(input: AuditInput): SessionAudit {
  const minBlockingSeverity = input.minBlockingSeverity ?? "P1";
  const counts = countOpenBySeverity(input.findings);
  const openBlocking = input.findings.filter((f) => isBlockingFinding(f, minBlockingSeverity)).length;
  const requiredTiers = input.requiredGateTiers ?? requiredTiersForPolicy(input.policy);
  const missingGateTiers: GateTier[] = [];
  for (const tier of requiredTiers) {
    if (!latestGreenGate(input.gateLedgers, tier)) missingGateTiers.push(tier);
  }

  const green = latestGreenGate(input.gateLedgers);
  const verifiedTreeMatches = Boolean(
    green?.treeFingerprint &&
    input.currentFingerprint &&
    diffTreeFingerprints(green.treeFingerprint, input.currentFingerprint).length === 0,
  );
  const headAdvancedBeyondBase = Boolean(input.baseSha && input.headSha && input.headSha !== input.baseSha);
  const headMatchesGreen = Boolean(
    input.headSha && (
      (green?.headSha && green.headSha === input.headSha) ||
      (input.verifiedCommitShas?.includes(input.headSha) ?? false)
    ),
  );
  const cleanVerifiedHead = headMatchesGreen && input.workingTreeClean === true;

  const signoffRequired = input.requireHumanSignoff === true || input.policy.uiOnlyLocks.includes("delivery_signoff");
  const signoffApproved = input.signoffApproved === true;

  let auditStatus: AuditStatus = "verified";
  let reason = "Working tree matches latest green gate with no blocking findings.";

  if (input.protectedViolations.length > 0) {
    auditStatus = "protected_violation";
    reason = `Protected path violation(s): ${input.protectedViolations.slice(0, 5).join(", ")}`;
  } else if (openBlocking > 0) {
    auditStatus = "open_blocking_findings";
    reason = `${openBlocking} open blocking finding(s) (${counts.openP0} P0, ${counts.openP1} P1, ${counts.openP2} P2).`;
  } else if (headAdvancedBeyondBase && (!green || (!verifiedTreeMatches && !headMatchesGreen))) {
    auditStatus = "unverified_commit";
    reason = green
      ? "HEAD advanced beyond the last verified gate; run wh_gate to re-verify."
      : "HEAD advanced beyond baseSha with no green gate recorded.";
  } else if (!green || (!verifiedTreeMatches && !cleanVerifiedHead) || missingGateTiers.length > 0) {
    auditStatus = "stale_gate";
    reason = !green
      ? "No green gate recorded yet; run wh_gate before committing."
      : missingGateTiers.length > 0
        ? `Missing green gate tier(s): ${missingGateTiers.join(", ")}.`
        : "Working tree changed since the latest green gate; run wh_gate.";
  }

  return {
    auditStatus,
    headSha: input.headSha,
    baseSha: input.baseSha,
    latestGreenGateSha: green?.headSha ?? null,
    verifiedTreeMatches,
    ...counts,
    openBlocking,
    missingGateTiers,
    protectedViolations: [...input.protectedViolations],
    signoffRequired,
    signoffApproved,
    reason,
  };
}

export interface CommitEligibilityInput extends AuditInput {
  readonly requireGateTier?: GateTier;
  readonly requireZeroBlockingFindings?: boolean;
  readonly antiGoodhartViolations?: readonly string[];
}

export type CommitEligibility =
  | { readonly ok: true; readonly gateLedgerId: string; readonly audit: SessionAudit }
  | { readonly ok: false; readonly code: string; readonly message: string; readonly audit: SessionAudit };

export function evaluateCommitEligibility(input: CommitEligibilityInput): CommitEligibility {
  const requiredGateTiers = input.requireGateTier
    ? [input.requireGateTier]
    : requiredTiersForPolicy(input.policy);
  const audit = evaluateSessionAudit({ ...input, requiredGateTiers });

  if (input.protectedViolations.length > 0) {
    return {
      ok: false,
      code: "PROTECTED_VIOLATION",
      message: `Protected path(s) modified: ${input.protectedViolations.slice(0, 8).join(", ")}`,
      audit,
    };
  }
  if ((input.antiGoodhartViolations?.length ?? 0) > 0) {
    return {
      ok: false,
      code: "ANTI_GOODHART_FAILED",
      message: `Anti-Goodhart violations: ${input.antiGoodhartViolations!.slice(0, 5).join("; ")}`,
      audit,
    };
  }
  if (audit.openP0 > 0) {
    return {
      ok: false,
      code: "OPEN_P0_FINDINGS",
      message: `${audit.openP0} open unwaived P0 finding(s) block commit; resolve or waive via UI first.`,
      audit,
    };
  }
  if (input.requireZeroBlockingFindings && audit.openBlocking > 0) {
    return {
      ok: false,
      code: "OPEN_BLOCKING_FINDINGS",
      message: `${audit.openBlocking} open blocking finding(s) block commit; resolve or dispute first.`,
      audit,
    };
  }

  const matchingGreen = latestGreenGate(input.gateLedgers, input.requireGateTier);
  if (!matchingGreen || !matchingGreen.treeFingerprint || !input.currentFingerprint) {
    return {
      ok: false,
      code: "STALE_GATE",
      message: "STALE_GATE: run wh_gate before committing",
      audit,
    };
  }
  if (diffTreeFingerprints(matchingGreen.treeFingerprint, input.currentFingerprint).length > 0) {
    return {
      ok: false,
      code: "STALE_GATE",
      message: "STALE_GATE: run wh_gate before committing (working tree changed after latest green gate)",
      audit,
    };
  }
  if (audit.missingGateTiers.length > 0) {
    return {
      ok: false,
      code: "MISSING_GATE_TIER",
      message: `STALE_GATE: run wh_gate for tier(s): ${audit.missingGateTiers.join(", ")}`,
      audit,
    };
  }
  if (audit.signoffRequired && !audit.signoffApproved) {
    return {
      ok: false,
      code: "SIGNOFF_REQUIRED",
      message: "Delivery sign-off is enabled by policy or playbook; approve in BB UI before committing.",
      audit,
    };
  }

  return { ok: true, gateLedgerId: matchingGreen.id, audit };
}
