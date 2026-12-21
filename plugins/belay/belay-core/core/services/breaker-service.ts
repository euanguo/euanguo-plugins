import { type MinBlockingSeverity, MinBlockingSeveritySchema } from "../../domain/index.ts";
import {
  type CircuitBreakerLimits,
  type CircuitBreakerState,
  DEFAULT_CIRCUIT_BREAKER_LIMITS,
  evaluateCircuitBreaker,
  isBlockingFinding,
  resetCircuitBreaker,
} from "../../kernel/index.ts";
import type { StoredReviewRound } from "../ledger/store-review.ts";
import type { StoredGateLedger } from "../ledger/store-workspace.ts";
import { putInteractiveBreakerState, readInteractiveBreakerState } from "./breaker-state.ts";
import {
  type CoreServiceContext,
  digestCanonicalTreeContent,
  requireSession,
  resolveHost,
} from "./context.ts";
import { BelayServiceError } from "./errors.ts";
import type { GateService } from "./gate-service.ts";
import type { ReviewService } from "./review-service.ts";
import type { WorkspaceService } from "./workspace-service.ts";

/**
 * Guard refusals, policy/precondition rejections, and caller typos that must NEVER count as
 * breaker failures (noise filter). Only real verification/runtime failures build streaks.
 * Every `*_NOT_FOUND` code is also ignored (see `isIgnoredBreakerCode`).
 */
export const IGNORED_BREAKER_ERROR_CODES: ReadonlySet<string> = new Set([
  "INVALID_INPUT",
  "VALIDATION_ERROR",
  "BRANCH_MISMATCH",
  "REVIEW_ROUND_RUNNING",
  "STALE_GATE",
  "CIRCUIT_BREAKER_TRIPPED",
  "NO_SESSION",
  "NOT_FOUND",
  // Policy / precondition guard refusals: refusing an action is not a verification failure.
  "OPEN_BLOCKING_FINDINGS",
  "OPEN_BRANCH_DEBT",
  "PROTECTED_VIOLATION",
  "PROTECTED_CONFIG_DIRTY",
  "ANTI_GOODHART_FAILED",
  "SCENARIOS_INCOMPLETE",
  "STALE_SCENARIO_RECEIPT",
  "GATE_RUNNING",
  "EMPTY_COMMIT_MESSAGE",
  "STALE_HEAD",
  "AUTHORITY_REQUIRED",
  "POLICY_VIOLATION",
  "ROLE_FORBIDDEN",
]);

const IGNORED_BREAKER_ERROR_SUFFIX = "_NOT_FOUND";

function isIgnoredBreakerCode(code: string): boolean {
  return IGNORED_BREAKER_ERROR_CODES.has(code) || code.endsWith(IGNORED_BREAKER_ERROR_SUFFIX);
}

const INTERACTIVE_LIMITS: CircuitBreakerLimits = {
  ...DEFAULT_CIRCUIT_BREAKER_LIMITS,
  mode: "interactive",
};

function errorCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("code" in error)) return null;
  const code = (error as { readonly code?: unknown }).code;
  return typeof code === "string" && code.length > 0 ? code : null;
}

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function isIgnoredBreakerError(error: unknown): boolean {
  const code = errorCode(error);
  if (code !== null && isIgnoredBreakerCode(code)) return true;
  const match = /^([A-Z][A-Z0-9_]+):/u.exec(errorMessageOf(error).trim());
  return match?.[1] !== undefined && isIgnoredBreakerCode(match[1]);
}

/** Deterministic failure signature for a thrown error, or `null` when it must be ignored. */
export function circuitErrorSignature(error: unknown): string | null {
  if (isIgnoredBreakerError(error)) return null;
  const code = errorCode(error);
  const message = errorMessageOf(error).trim();
  if (code !== null) {
    return `${code}: ${message.length > 0 ? message : code}`;
  }
  return message.length > 0 ? message : "unknown_error";
}

/** Terminal gate failures map to a stable signature; running/passed/cancelled never do. */
export function gateResultErrorSignature(ledger: StoredGateLedger): string | null {
  if (ledger.status === "passed" || ledger.status === "running" || ledger.status === "cancelled") {
    return null;
  }
  const failure = ledger.commandResults.find((result) => result.exitCode !== 0 || result.timedOut);
  const detail = (failure?.failureExcerpt ?? failure?.command ?? "no command failure recorded")
    .replace(/\s+/gu, " ")
    .trim();
  return `gate_${ledger.status}:${ledger.tier}:${detail.slice(0, 300)}`;
}

/**
 * `changes_requested` / failed rounds map to a stable signature keyed by the sorted open
 * blocking finding keys, so fixing a P1 (`T1 -> T2`) resets the streak, while retrying the
 * unchanged tree with the same P1 three times trips `REPEATED_ERROR_LIMIT`.
 */
export function reviewResultErrorSignature(
  round: StoredReviewRound,
  openBlockingKeys: readonly string[],
): string | null {
  const sorted = [
    ...new Set(openBlockingKeys.map((key) => key.trim()).filter((k) => k.length > 0)),
  ].sort();
  // Open blocking keys are the actionable identity of a `changes_requested` settlement.
  if (sorted.length > 0) return `review_blocking:${sorted.join(",")}`;
  if (round.status === "failed") {
    return `review_failed:${(round.summary ?? "failed").replace(/\s+/gu, " ").trim().slice(0, 300)}`;
  }
  return null;
}

export interface BreakerServiceDeps extends CoreServiceContext {
  /** Effective blocking severity resolver (trusted config), defaulting to `P1`. */
  readonly resolveMinBlockingSeverity?: (sessionId: string) => MinBlockingSeverity;
  /** Preferred host id for live-tree digest capture. */
  readonly resolveHostId?: (sessionId: string) => string | undefined;
}

export interface BreakerEvaluateInput {
  readonly sessionId: string;
  readonly errorSignature?: string | null;
  /** Tree content digest anchor; computed from the live tree when omitted. */
  readonly progressDigest?: string | null;
  readonly passedScenarioIds?: readonly string[];
}

export interface BreakerEvaluation {
  readonly state: CircuitBreakerState;
  readonly tripped: boolean;
}

export interface BreakerResetInput {
  readonly sessionId: string;
  readonly authorityGranted: boolean;
}

export function createBreakerService(deps: BreakerServiceDeps) {
  function readState(sessionId: string): CircuitBreakerState {
    return readInteractiveBreakerState(deps.stores, sessionId, deps.clock.nowMs());
  }

  function minBlockingSeverity(sessionId: string): MinBlockingSeverity {
    return deps.resolveMinBlockingSeverity?.(sessionId) ?? "P1";
  }

  function assertAllows(sessionId: string): void {
    const state = readState(sessionId);
    if (state.status !== "TRIPPED") return;
    throw new BelayServiceError(
      "CIRCUIT_BREAKER_TRIPPED",
      `Interactive circuit breaker is TRIPPED (${state.tripReason ?? "unknown"}): ${
        state.tripDetail ?? "no detail"
      }. Break the spin or reset it with verified AuthorityPort approval.`,
    );
  }

  async function resolveDigest(input: BreakerEvaluateInput): Promise<string> {
    const provided = input.progressDigest?.trim();
    if (provided !== undefined && provided.length > 0) return provided.toLowerCase();
    const session = requireSession(deps.stores, { sessionId: input.sessionId });
    try {
      const preferredHostId = deps.resolveHostId?.(input.sessionId) ?? null;
      const { host } = await resolveHost(deps.hostRouter, preferredHostId);
      const fingerprint = await host.captureFingerprint({ repoPath: session.repoPath });
      return digestCanonicalTreeContent(deps.hash, fingerprint);
    } catch {
      // Fail deterministic (never silently reuse a stale digest) when the tree is unreadable.
      return deps.hash
        .sha256Hex(`interactive:${session.sessionId}:${session.baseSha ?? "unborn"}`)
        .toLowerCase();
    }
  }

  async function evaluate(input: BreakerEvaluateInput): Promise<BreakerEvaluation> {
    const current = readState(input.sessionId);
    if (current.status === "TRIPPED") return { state: current, tripped: true };
    const progressDigest = await resolveDigest(input);
    const nowMs = deps.clock.nowMs();
    const next = evaluateCircuitBreaker(
      current,
      {
        progressDigest,
        passedScenarioIds: [...(input.passedScenarioIds ?? [])],
        errorSignature: input.errorSignature ?? null,
        nowMs,
      },
      INTERACTIVE_LIMITS,
    );
    putInteractiveBreakerState(deps.stores, input.sessionId, next, nowMs);
    return { state: next, tripped: next.status === "TRIPPED" };
  }

  function reset(input: BreakerResetInput): BreakerEvaluation {
    const current = readState(input.sessionId);
    const nowMs = deps.clock.nowMs();
    const next = resetCircuitBreaker(current, {
      authorityGranted: input.authorityGranted,
      nowMs,
    });
    putInteractiveBreakerState(deps.stores, input.sessionId, next, nowMs);
    return { state: next, tripped: false };
  }

  return { assertAllows, readState, evaluate, reset, minBlockingSeverity };
}

export type BreakerService = ReturnType<typeof createBreakerService>;

export interface BreakerWrappableServices {
  readonly gate: GateService;
  readonly review: ReviewService;
  readonly workspace: WorkspaceService;
}

export type InteractiveBreakerServices<T extends BreakerWrappableServices> = Omit<
  T,
  "workspace" | "gate" | "review"
> &
  BreakerWrappableServices;

/**
 * Host-agnostic interactive breaker wiring shared by MCP (and any future Server surface).
 *
 * - `workspace.commit` / `worktreeCreate` / `worktreeMerge`, `gates.run`, `reviews.start` are
 *   guarded by `assertAllows`.
 * - `reviews.submitSeat` is strictly EXEMPT (P0-2): an in-flight independent seat must always
 *   be able to record evidence; settlement then feeds the breaker exactly once.
 * - Thrown errors only evaluate when they are not guard refusals (`IGNORED_BREAKER_ERROR_CODES`).
 */
export function wrapServicesWithInteractiveBreaker<T extends BreakerWrappableServices>(
  services: T,
  breakerService: BreakerService,
): InteractiveBreakerServices<T> {
  async function evaluateThrown(sessionId: string, error: unknown): Promise<void> {
    const signature = circuitErrorSignature(error);
    if (signature === null) return;
    await breakerService.evaluate({ sessionId, errorSignature: signature });
  }

  const workspace: WorkspaceService = {
    ...services.workspace,
    commit: async (input) => {
      breakerService.assertAllows(input.sessionId);
      try {
        return await services.workspace.commit(input);
      } catch (error) {
        await evaluateThrown(input.sessionId, error);
        throw error;
      }
    },
    worktreeCreate: async (input) => {
      breakerService.assertAllows(input.sessionId);
      return services.workspace.worktreeCreate(input);
    },
    worktreeMerge: async (input) => {
      breakerService.assertAllows(input.sessionId);
      try {
        return await services.workspace.worktreeMerge(input);
      } catch (error) {
        await evaluateThrown(input.sessionId, error);
        throw error;
      }
    },
  };

  const gate: GateService = {
    ...services.gate,
    run: async (input) => {
      breakerService.assertAllows(input.sessionId);
      try {
        const result = await services.gate.run(input);
        // A terminal `cancelled` gate is a neutral operation: evaluating it with a null
        // signature would silently wash away an in-progress failure streak.
        if (result.ledger.status !== "running" && result.ledger.status !== "cancelled") {
          await breakerService.evaluate({
            sessionId: input.sessionId,
            errorSignature: gateResultErrorSignature(result.ledger),
            ...(result.ledger.treeContentDigest !== null
              ? { progressDigest: result.ledger.treeContentDigest }
              : {}),
          });
        }
        return result;
      } catch (error) {
        await evaluateThrown(input.sessionId, error);
        throw error;
      }
    },
    status: (input) => {
      // Read-only poll: NEVER feeds the breaker. A repeated `GATE_NOT_FOUND` (or any other
      // lookup error) must not trip an interactive session just because it was queried.
      return services.gate.status(input);
    },
  };

  const review: ReviewService = {
    ...services.review,
    start: async (input) => {
      breakerService.assertAllows(input.sessionId);
      return services.review.start(input);
    },
    submitSeat: async (input) => {
      const result = await services.review.submitSeat(input);
      if (result.round.status !== "running") {
        const parsedSeverity = MinBlockingSeveritySchema.safeParse(
          result.round.minBlockingSeverity,
        );
        const severity: MinBlockingSeverity = parsedSeverity.success
          ? parsedSeverity.data
          : breakerService.minBlockingSeverity(result.round.sessionId);
        const openBlockingKeys = result.reduced.findings
          .filter((finding) => isBlockingFinding(finding, severity))
          .map((finding) => finding.findingKey)
          .sort();
        await breakerService.evaluate({
          sessionId: result.round.sessionId,
          errorSignature: reviewResultErrorSignature(result.round, openBlockingKeys),
          ...(result.round.treeContentDigest !== null
            ? { progressDigest: result.round.treeContentDigest }
            : {}),
        });
      }
      return result;
    },
  };

  return { ...services, workspace, gate, review };
}
