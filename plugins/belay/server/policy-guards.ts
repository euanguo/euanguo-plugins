import {
  BelayServiceError,
  type BelayServiceErrorCode,
} from "../belay-core/core/index.ts";
import { isBlockingFinding } from "../belay-core/kernel/index.ts";
import type { BelayConfig, ReviewFindingRecord } from "../belay-core/domain/index.ts";
import type { BelayGatesPolicy, BlockingSeverity, SeatProfile } from "../lib/bb-policy.ts";
import type { BelayActionCaller, BelayActionRuntime } from "./action-runtime-types.ts";

/**
 * Runtime policy enforcement guards that wrap pure `belay-core/` without
 * modifying mirrored files: AST engine fail-closed check, monotonic
 * `minBlockingSeverity`, UI `policy.gates` fallback, seat floor validation,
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

/** Merges UI-persisted `policy.gates` into empty tiers of a clean `.belay/config.json`. */
export function applyPolicyGatesFallback(
  loaded: { readonly config: BelayConfig; readonly dirty: boolean },
  policyGates: BelayGatesPolicy | null | undefined,
): { readonly config: BelayConfig; readonly dirty: boolean } {
  if (loaded.dirty || !policyGates) return loaded;
  const tiers = ["fast", "milestone", "holdout"] as const;
  let changed = false;
  const mergedGates: { fast?: string[]; milestone?: string[]; holdout?: string[] } = {
    ...(loaded.config.gates.fast ? { fast: [...loaded.config.gates.fast] } : {}),
    ...(loaded.config.gates.milestone ? { milestone: [...loaded.config.gates.milestone] } : {}),
    ...(loaded.config.gates.holdout ? { holdout: [...loaded.config.gates.holdout] } : {}),
  };
  for (const tier of tiers) {
    const existing = mergedGates[tier];
    const fallback = policyGates[tier];
    if ((!existing || existing.length === 0) && fallback.length > 0) {
      mergedGates[tier] = [...fallback];
      changed = true;
    }
  }
  return changed ? { dirty: false, config: { ...loaded.config, gates: mergedGates } } : loaded;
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

export function validateAgentReviewSeats(input: {
  readonly requestedSeats: readonly {
    readonly seatKey: string;
    readonly providerId: string;
    readonly model: string;
    readonly reasoningLevel?: string | undefined;
  }[];
  readonly enabledProfiles: readonly SeatProfile[];
}): void {
  const { requestedSeats, enabledProfiles } = input;
  if (enabledProfiles.length === 0) return;
  if (requestedSeats.length < enabledProfiles.length) {
    throw belayPolicyError(
      "POLICY_VIOLATION",
      `Agent cannot reduce blind-review seat count below configured profile floor (${enabledProfiles.length}).`,
    );
  }
  const allowedPairSet = new Set(enabledProfiles.map((p) => `${p.providerId}\u0000${p.model}`));
  const coveredPairs = new Set<string>();
  for (const seat of requestedSeats) {
    const key = `${seat.providerId}\u0000${seat.model}`;
    if (!allowedPairSet.has(key)) {
      throw belayPolicyError(
        "POLICY_VIOLATION",
        `Agent cannot override blind-review seat with unconfigured model "${seat.providerId}:${seat.model}".`,
      );
    }
    coveredPairs.add(key);
  }
  if (coveredPairs.size < allowedPairSet.size) {
    throw belayPolicyError(
      "POLICY_VIOLATION",
      `Agent blind-review seats must cover all ${allowedPairSet.size} configured provider/model profile(s).`,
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
