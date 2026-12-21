import {
  BelayServiceError,
  type BelayServiceErrorCode,
} from "../belay-core/core/index.ts";
import { isBlockingFinding } from "../belay-core/kernel/index.ts";
import type { BelayConfig, ReviewFindingRecord } from "../belay-core/domain/index.ts";
import {
  mergeUniqueStrings,
  tightenBlockingSeverity,
  tightenGateTier,
  type BlockingSeverity,
  type EffectiveBelayPolicy,
} from "../lib/bb-policy.ts";
import type { BelayActionCaller, BelayActionRuntime } from "./action-runtime-types.ts";

/**
 * Runtime policy enforcement guards that wrap pure `belay-core/` without modifying mirrored
 * files: AST engine fail-closed check, the full monotonic policy overlay, seat floor validation,
 * and cross-project agent isolation.
 */
export type BelayPolicyErrorCode =
  | "AST_ENGINE_UNAVAILABLE"
  | "POLICY_VIOLATION"
  | "CROSS_PROJECT_FORBIDDEN";

export function belayPolicyError(
  code: BelayPolicyErrorCode,
  message: string,
): BelayServiceError {
  return new BelayServiceError(code as BelayServiceErrorCode, message);
}

/**
 * Full monotonic policy overlay (replaces the gates-only fallback).
 *
 * The host-loaded `.belay/config.json` is the repo-local floor; the effective BB policy may only
 * tighten it: gate tiers ratchet up (`none < fast < milestone`), `minBlockingSeverity` rises,
 * `requireAcceptanceScenarios` latches on, disproof budgets only shrink, and gate command lists
 * are unioned. `autoArchiveReviewSeats` / `notifyParentOnAsyncSettle` are operational
 * preferences that follow the effective policy verbatim.
 */
export function applyPolicyConfigOverlay(
  loaded: { readonly config: BelayConfig; readonly dirty: boolean },
  policy: EffectiveBelayPolicy | null | undefined,
): { readonly config: BelayConfig; readonly dirty: boolean } {
  if (loaded.dirty || !policy) return loaded;
  const config = loaded.config;
  const tiers = ["fast", "milestone", "holdout"] as const;
  const mergedGates: { fast?: string[]; milestone?: string[]; holdout?: string[] } = {};
  for (const tier of tiers) {
    const merged = mergeUniqueStrings([[...(config.gates[tier] ?? []), ...policy.gates[tier]]]);
    if (merged.length > 0) mergedGates[tier] = merged;
  }
  const producers: BelayConfig["producers"] = { ...policy.producers };
  for (const [id, producer] of Object.entries(config.producers)) {
    producers[id] = producer;
  }
  const next: BelayConfig = {
    ...config,
    protectedGlobs: mergeUniqueStrings([[...config.protectedGlobs, ...policy.protectedGlobs]]),
    protectedBranches: mergeUniqueStrings([[...config.protectedBranches, ...policy.protectedBranches]]),
    maxDeferredDebtPerBranch: Math.min(
      config.maxDeferredDebtPerBranch,
      policy.maxDeferredDebtPerBranch,
    ),
    minBlockingSeverity: tightenBlockingSeverity(
      config.minBlockingSeverity,
      policy.minBlockingSeverity,
    ),
    gates: mergedGates,
    producers,
    maxDisproveRoundsPerFinding: Math.min(
      config.maxDisproveRoundsPerFinding,
      policy.maxDisproveRoundsPerFinding,
    ),
    allowAutoCloseDisprovedP1: config.allowAutoCloseDisprovedP1 && policy.allowAutoCloseDisprovedP1,
    commitGateTier: tightenGateTier(config.commitGateTier, policy.commitGateTier),
    finishGateTier: tightenGateTier(config.finishGateTier, policy.finishGateTier),
    requireAcceptanceScenarios: config.requireAcceptanceScenarios || policy.requireAcceptanceScenarios,
    autoArchiveReviewSeats: policy.autoArchiveReviewSeats,
    notifyParentOnAsyncSettle: policy.notifyParentOnAsyncSettle,
  };
  return { dirty: false, config: next };
}

export function assertNoOpenBlockingFindingsForPolicy(
  findings: readonly Pick<ReviewFindingRecord, "findingKey" | "severity" | "status">[],
  minBlockingSeverity: BlockingSeverity,
  contextLabel: string,
): void {
  const blocking = findings.filter((f) => isBlockingFinding(f, minBlockingSeverity));
  if (blocking.length === 0) return;
  const detail = blocking.map((f) => `${f.severity}:${f.findingKey}(${f.status})`).join(", ");
  throw new BelayServiceError(
    "OPEN_BLOCKING_FINDINGS",
    `Cannot ${contextLabel}: ${blocking.length} open blocking finding(s) at <= ${minBlockingSeverity}: ${detail}.`,
  );
}

export function allowDegradedAstFallback(): boolean {
  return process.env.BELAY_ALLOW_DEGRADED_AST === "1";
}

export async function assertAstEngineAvailableForCommit(
  runtime: Pick<BelayActionRuntime, "hosts">,
  input: {
    readonly repoPath: string;
    readonly hostId?: string | null | undefined;
    readonly baseRef?: string | null | undefined;
    readonly config?: BelayConfig | undefined;
  },
): Promise<void> {
  if (allowDegradedAstFallback()) return;
  const hostId = await runtime.hosts.resolveDefaultHostId(input.hostId ?? null);
  const host = runtime.hosts.forHost(hostId);
  const audit = await host.evaluateAntiGoodhart({
    repoPath: input.repoPath,
    ...(input.baseRef !== undefined ? { baseRef: input.baseRef } : {}),
    ...(input.config !== undefined ? { config: input.config } : {}),
  });
  const missingCli = audit.findings.some(
    (f) => f.ruleId === "language_parser_unavailable" && f.path === ".",
  );
  if (missingCli) {
    throw belayPolicyError(
      "AST_ENGINE_UNAVAILABLE",
      "Host `belay` CLI AST engine is unavailable; refusing commit/merge in degraded mode. Install `belay` CLI or set BELAY_ALLOW_DEGRADED_AST=1 on the host.",
    );
  }
}

export async function assertCallerProjectAccess(
  runtime: Pick<BelayActionRuntime, "stores" | "metaStore"> & {
    readonly isRepoInProject: (projectId: string, repoPath: string) => Promise<boolean>;
  },
  caller: BelayActionCaller,
  target: {
    readonly projectId?: string | undefined;
    readonly sessionId?: string | undefined;
    readonly repoPath?: string | undefined;
  },
): Promise<void> {
  if (caller.kind !== "agent_tool" || !caller.projectId) return;
  const callerProjectId = caller.projectId;
  if (target.projectId && target.projectId !== callerProjectId) {
    throw belayPolicyError(
      "CROSS_PROJECT_FORBIDDEN",
      `Cross-project access denied: caller belongs to "${callerProjectId}", requested "${target.projectId}".`,
    );
  }
  if (target.sessionId) {
    const meta = runtime.metaStore.getSessionMeta(target.sessionId);
    if (meta?.projectId && meta.projectId !== callerProjectId) {
      throw belayPolicyError(
        "CROSS_PROJECT_FORBIDDEN",
        `Cross-project access denied: session "${target.sessionId}" belongs to "${meta.projectId}".`,
      );
    }
    const session = runtime.stores.ledger.getSessionById(target.sessionId);
    if (session && !meta?.projectId) {
      const allowed = await runtime.isRepoInProject(callerProjectId, session.repoPath);
      if (!allowed) {
        throw belayPolicyError(
          "CROSS_PROJECT_FORBIDDEN",
          `Cross-project access denied: session "${target.sessionId}" repoPath is outside project "${callerProjectId}".`,
        );
      }
    }
  }
  if (target.repoPath) {
    const allowed = await runtime.isRepoInProject(callerProjectId, target.repoPath);
    if (!allowed) {
      throw belayPolicyError(
        "CROSS_PROJECT_FORBIDDEN",
        `Cross-project access denied: repoPath "${target.repoPath}" is not registered under project "${callerProjectId}".`,
      );
    }
  }
}
