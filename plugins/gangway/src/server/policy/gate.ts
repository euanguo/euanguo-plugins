import {
  classifyPolicyTier,
  estimateWireBytes,
  getWireGuardBytes,
  isPathWithinAllowedRoots,
  isSecretPath,
} from "../../shared/policy-rules.ts";
import type {
  ErrorCategory,
  GangwaySettingsSnapshot,
  PolicyTier,
  ThrottleProfile,
  TransferDestination,
} from "../../shared/types.ts";
import { buildClassifiedError, type ClassifiedError } from "./error-classifier.ts";

export type PolicyCaller = "agent" | "ui" | "cli";

export interface PolicyEvaluationInput {
  readonly action: "inspect" | "diff" | "pull" | "push" | "migrate" | "offload_verify" | "direct_apply";
  readonly caller: PolicyCaller;
  readonly isReadOnly?: boolean;
  readonly sourceHostId: string;
  readonly targetHostId: string;
  readonly targetRepoPath?: string;
  readonly destination?: TransferDestination | "direct_worktree";
  readonly directOverwrite?: boolean;
  readonly includeSecrets?: boolean;
  readonly paths?: readonly string[];
  readonly estimatedCompressedBytes?: number;
  readonly rawBytes?: number;
  readonly doubleHop?: boolean;
  readonly wireOverheadMultiplier?: number;
  readonly profile?: ThrottleProfile;
  readonly settings: GangwaySettingsSnapshot;
  readonly machineAllowedCloneRoots?: readonly string[];
  readonly targetMetered?: boolean;
  readonly approvalAlreadyGranted?: boolean;
}

export interface PolicyDecision {
  readonly allowed: boolean;
  readonly tier: PolicyTier;
  readonly requiresApproval: boolean;
  readonly requiresHumanUiOnly: boolean;
  readonly estimatedWireBytes: number;
  readonly wireGuardBytes: number;
  readonly doubleHop: boolean;
  readonly effectiveProfile: ThrottleProfile;
  readonly blockedSecretPaths: readonly string[];
  readonly reasons: readonly string[];
  readonly errorCategory: ErrorCategory | null;
  readonly classifiedError: ClassifiedError | null;
}

/**
 * Authoritative server-side policy gate.
 * Enforces `allowedCloneRoots`, blocks agent direct overwrites & secret access,
 * and computes Base64 + double-hop wire guards uniformly across UI, CLI, and Agent callers.
 */
export class PolicyGate {
  evaluate(input: PolicyEvaluationInput): PolicyDecision {
    const doubleHop = input.doubleHop ?? input.sourceHostId !== input.targetHostId;
    const effectiveProfile: ThrottleProfile =
      input.profile ?? (input.targetMetered ? "metered-cellular" : input.settings.throttleProfile);

    const wireGuardBytes = getWireGuardBytes(
      effectiveProfile,
      input.settings.wireGuardMb,
      input.settings.meteredWireGuardMb,
    );

    const baseBytes =
      input.estimatedCompressedBytes !== undefined
        ? input.estimatedCompressedBytes
        : (input.rawBytes ?? 0);

    const estimatedWireBytes = estimateWireBytes(baseBytes, {
      doubleHop,
      ...(input.wireOverheadMultiplier !== undefined
        ? { overheadMultiplier: input.wireOverheadMultiplier }
        : {}),
    });

    if (input.isReadOnly || input.action === "inspect" || input.action === "diff") {
      return {
        allowed: true,
        tier: "tier0_readonly",
        requiresApproval: false,
        requiresHumanUiOnly: false,
        estimatedWireBytes,
        wireGuardBytes,
        doubleHop,
        effectiveProfile,
        blockedSecretPaths: [],
        reasons: [],
        errorCategory: null,
        classifiedError: null,
      };
    }

    const directOverwrite =
      Boolean(input.directOverwrite) ||
      input.action === "direct_apply" ||
      input.destination === "direct_worktree";

    const blockedSecretPaths =
      input.paths?.filter((p) => isSecretPath(p)) ?? [];
    const requestsSecrets = Boolean(input.includeSecrets) || blockedSecretPaths.length > 0;

    // Hard Poka-Yoke denials for agent callers (never escalatable into approval bypass).
    if (input.caller === "agent" && directOverwrite) {
      const reason =
        "Agent callers cannot perform direct working-tree overwrites; use isolated_ref, isolated_worktree, or staging_patch.";
      return {
        allowed: false,
        tier: "tier2_approval",
        requiresApproval: false,
        requiresHumanUiOnly: true,
        estimatedWireBytes,
        wireGuardBytes,
        doubleHop,
        effectiveProfile,
        blockedSecretPaths,
        reasons: [reason],
        errorCategory: "policy_denied",
        classifiedError: buildClassifiedError("policy_denied", reason),
      };
    }

    if (input.caller === "agent" && requestsSecrets) {
      const reason =
        blockedSecretPaths.length > 0
          ? `Agent transfer blocked secret path(s): ${blockedSecretPaths.slice(0, 5).join(", ")}.`
          : "Agent callers cannot set includeSecrets=true; secret transfers are UI/CLI-only.";
      return {
        allowed: false,
        tier: "tier2_approval",
        requiresApproval: false,
        requiresHumanUiOnly: true,
        estimatedWireBytes,
        wireGuardBytes,
        doubleHop,
        effectiveProfile,
        blockedSecretPaths,
        reasons: [reason],
        errorCategory: "secret_blocked",
        classifiedError: buildClassifiedError("secret_blocked", reason),
      };
    }

    // Strict allowedCloneRoots enforcement for migration/clone targets.
    let outsideAllowedRoots = false;
    if (input.action === "migrate") {
      const roots =
        input.machineAllowedCloneRoots && input.machineAllowedCloneRoots.length > 0
          ? input.machineAllowedCloneRoots
          : input.settings.allowedCloneRoots;

      if (!input.targetRepoPath || roots.length === 0) {
        outsideAllowedRoots = true;
      } else if (!isPathWithinAllowedRoots(input.targetRepoPath, roots)) {
        outsideAllowedRoots = true;
      }

      if (outsideAllowedRoots) {
        const reason =
          roots.length === 0
            ? "No allowedCloneRoots are configured for the target machine."
            : `Target path "${input.targetRepoPath ?? ""}" is outside allowedCloneRoots.`;
        return {
          allowed: false,
          tier: "tier2_approval",
          requiresApproval: false,
          requiresHumanUiOnly: true,
          estimatedWireBytes,
          wireGuardBytes,
          doubleHop,
          effectiveProfile,
          blockedSecretPaths,
          reasons: [reason],
          errorCategory: "path_outside_root",
          classifiedError: buildClassifiedError("path_outside_root", reason),
        };
      }
    }

    const tierInfo = classifyPolicyTier({
      isReadOnly: false,
      directOverwrite,
      includesSecrets: requestsSecrets,
      estimatedWireBytes,
      wireGuardBytes,
      outsideAllowedRoots,
    });

    const reasons = [...tierInfo.reasons];
    if (doubleHop && estimatedWireBytes > wireGuardBytes) {
      reasons.push(
        "Estimated wire bytes include Base64 RPC framing (~1.34x) and double-hop relay forwarding (2x).",
      );
    }

    const needsApproval =
      tierInfo.tier === "tier2_approval" && !input.approvalAlreadyGranted;

    let errorCategory: ErrorCategory | null = null;
    let classifiedError: ClassifiedError | null = null;
    if (needsApproval) {
      if (requestsSecrets) errorCategory = "secret_blocked";
      else if (directOverwrite) errorCategory = "policy_denied";
      else if (estimatedWireBytes > wireGuardBytes) errorCategory = "size_guard";
      else errorCategory = "policy_denied";
      classifiedError = buildClassifiedError(errorCategory, reasons.join(" "));
    }

    return {
      allowed: !needsApproval,
      tier: tierInfo.tier,
      requiresApproval: needsApproval,
      requiresHumanUiOnly: tierInfo.requiresHumanUiOnly,
      estimatedWireBytes,
      wireGuardBytes,
      doubleHop,
      effectiveProfile,
      blockedSecretPaths,
      reasons,
      errorCategory,
      classifiedError,
    };
  }
}
