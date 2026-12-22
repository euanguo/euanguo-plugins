import { canonicalJson, type GateTier } from "../../domain/index.ts";
import type { HostJobSnapshot } from "../../ports/index.ts";
import type { StoredGateLedger } from "../ledger/store-workspace.ts";
import {
  type CoreServiceContext,
  digestCanonicalTreeContent,
  digestFingerprint,
  makePrefixedId,
  requireSession,
  resolveHost,
} from "./context.ts";
import { BelayServiceError, mapHostError } from "./errors.ts";
import { recordProtectedViolation } from "./protected-violation.ts";

export interface GateServiceDeps extends CoreServiceContext {
  readonly pollIntervalMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
}

export interface GateRunInput {
  readonly sessionId: string;
  readonly repoPath: string;
  readonly hostId?: string;
  readonly tier: GateTier;
  readonly waitSec?: number;
  readonly force?: boolean;
  readonly timeoutMs?: number;
}

export interface GateRunResult {
  readonly ledger: StoredGateLedger;
  readonly reused: boolean;
  /** `true` when the gate is still running and a settle wakeup will be delivered async. */
  readonly asyncWakeup: boolean;
}

export interface GateStatusInput {
  readonly sessionId: string;
  readonly ledgerId?: string;
  readonly hostId?: string;
}

export interface GateCancelInput {
  readonly sessionId: string;
  readonly ledgerId: string;
  readonly hostId?: string;
}

const DEFAULT_POLL_INTERVAL_MS = 100;

/**
 * Smart default `waitSec` by tier: a `fast` gate is usually cheap enough to wait inline,
 * `milestone` gets a shorter sync window, and heavy/holdout tiers never block the caller.
 * An explicit `waitSec: 0` always returns as soon as the detached job is started.
 */
export const DEFAULT_GATE_WAIT_SEC = {
  fast: 25,
  milestone: 10,
  holdout: 0,
} as const satisfies Readonly<Record<GateTier, number>>;

export function resolveGateWaitSec(tier: GateTier, waitSec: number | undefined): number {
  if (waitSec === undefined) return DEFAULT_GATE_WAIT_SEC[tier];
  if (!Number.isFinite(waitSec)) {
    throw new BelayServiceError("INVALID_INPUT", "waitSec must be a finite non-negative number.");
  }
  return Math.max(0, waitSec);
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function isTerminal(status: string): boolean {
  return status !== "running";
}

export function createGateService(deps: GateServiceDeps) {
  const sleep = deps.sleep ?? defaultSleep;
  const pollIntervalMs = deps.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;

  function applySnapshot(ledgerId: string, snapshot: HostJobSnapshot): StoredGateLedger {
    const now = deps.clock.nowMs();
    deps.stores.workspace.updateGateLedger({
      ledgerId,
      status: snapshot.status,
      jobId: snapshot.jobId,
      commandResults: snapshot.commandResults,
      logPath: snapshot.logPath ?? null,
      finishedAt: isTerminal(snapshot.status) ? (snapshot.finishedAt ?? now) : null,
      updatedAt: now,
    });
    const updated = deps.stores.workspace.getGateLedger(ledgerId);
    if (updated === null) {
      throw new BelayServiceError("GATE_NOT_FOUND", `Gate ledger "${ledgerId}" disappeared.`);
    }
    return updated;
  }

  async function run(input: GateRunInput): Promise<GateRunResult> {
    const session = requireSession(deps.stores, {
      sessionId: input.sessionId,
      repoPath: input.repoPath,
    });
    const { host } = await resolveHost(deps.hostRouter, input.hostId);
    let fingerprint: Awaited<ReturnType<typeof host.captureFingerprint>>;
    try {
      fingerprint = await host.captureFingerprint({ repoPath: input.repoPath });
    } catch (error) {
      throw mapHostError(error);
    }
    const trusted = await host.loadTrustedConfig({
      repoPath: input.repoPath,
      baseRef: session.baseSha ?? fingerprint.headSha,
    });
    if (trusted.dirty) {
      recordProtectedViolation(
        { stores: deps.stores, clock: deps.clock, hash: deps.hash },
        {
          sessionId: session.sessionId,
          repoPath: session.repoPath,
          headSha: fingerprint.headSha,
          treeContentDigest: digestCanonicalTreeContent(deps.hash, fingerprint),
          paths: [".belay/config.json"],
          source: "gate",
        },
      );
      throw new BelayServiceError(
        "PROTECTED_CONFIG_DIRTY",
        ".belay/config.json is dirty or modified; restore it before running gates.",
      );
    }
    const commands = trusted.config.gates[input.tier] ?? [];
    if (commands.length === 0) {
      throw new BelayServiceError(
        "GATE_COMMANDS_EMPTY",
        `No commands configured for gate tier "${input.tier}" in .belay/config.json#gates.${input.tier} or project policy gates.`,
      );
    }
    const commandsDigest = deps.hash.sha256Hex(canonicalJson(commands)).toLowerCase();
    const treeFingerprintDigest = digestFingerprint(deps.hash, fingerprint);
    const treeContentDigest = digestCanonicalTreeContent(deps.hash, fingerprint);

    if (input.force !== true) {
      const fresh = deps.stores.workspace.findFreshPassedGate({
        repoPath: session.repoPath,
        tier: input.tier,
        headSha: fingerprint.headSha,
        treeFingerprintDigest,
        treeContentDigest,
        commandsDigest,
      });
      if (fresh !== null) {
        // A reused ledger is already terminal: stamp BOTH the notify lock and the terminal
        // side-effect lock so a later reconcile pass never emits a duplicate wakeup or feeds
        // the circuit breaker twice for the same real failure.
        return { ledger: finalizeTerminal(fresh), reused: true, asyncWakeup: false };
      }
    }

    const ledgerId = makePrefixedId("gtl", deps.hash);
    const timeoutSec =
      input.timeoutMs !== undefined ? Math.max(1, Math.ceil(input.timeoutMs / 1000)) : undefined;
    let started: { readonly jobId: string };
    try {
      started = await host.hostJobStart({
        repoPath: input.repoPath,
        ledgerId,
        commands,
        ...(timeoutSec !== undefined ? { timeoutSec } : {}),
      });
    } catch (error) {
      throw mapHostError(error);
    }

    const now = deps.clock.nowMs();
    const initial: StoredGateLedger = {
      ledgerId,
      sessionId: session.sessionId,
      repoPath: session.repoPath,
      tier: input.tier,
      status: "running",
      jobId: started.jobId,
      headSha: fingerprint.headSha,
      treeFingerprintDigest,
      treeContentDigest,
      commands: [...commands],
      commandsDigest,
      commandResults: [],
      logPath: null,
      createdAt: now,
      startedAt: now,
      finishedAt: null,
      updatedAt: now,
      notifiedAt: null,
      terminalHandledAt: null,
    };
    deps.stores.workspace.putGateLedger(initial);

    let current = initial;
    const effectiveWaitSec = resolveGateWaitSec(input.tier, input.waitSec);
    if (effectiveWaitSec > 0) {
      const deadline = deps.clock.nowMs() + effectiveWaitSec * 1000;
      while (true) {
        let snapshot: HostJobSnapshot;
        try {
          snapshot = await host.hostJobStatus({ jobId: started.jobId });
        } catch (error) {
          throw mapHostError(error);
        }
        current = applySnapshot(ledgerId, snapshot);
        if (isTerminal(snapshot.status)) {
          break;
        }
        const remaining = deadline - deps.clock.nowMs();
        if (remaining <= 0) {
          break;
        }
        await sleep(Math.min(pollIntervalMs, remaining));
      }
    }

    if (isTerminal(current.status)) {
      return { ledger: finalizeTerminal(current), reused: false, asyncWakeup: false };
    }
    return {
      ledger: current,
      reused: false,
      asyncWakeup: current.status === "running" && deps.notifier !== undefined,
    };
  }

  /**
   * Stamps `notified_at` (dedupe wakeups) AND `terminal_handled_at` (dedupe breaker feeds)
   * on synchronously-completed gates, then re-reads so callers never see stale claim fields.
   */
  function finalizeTerminal(ledger: StoredGateLedger): StoredGateLedger {
    if (!isTerminal(ledger.status)) return ledger;
    const nowMs = deps.clock.nowMs();
    deps.stores.workspace.markGateNotified(ledger.ledgerId, nowMs);
    deps.stores.workspace.claimGateTerminalHandled(ledger.ledgerId, nowMs);
    return deps.stores.workspace.getGateLedger(ledger.ledgerId) ?? ledger;
  }

  async function status(input: GateStatusInput): Promise<StoredGateLedger> {
    requireSession(deps.stores, { sessionId: input.sessionId });
    const ledger =
      input.ledgerId !== undefined
        ? deps.stores.workspace.getGateLedger(input.ledgerId)
        : deps.stores.workspace.getLatestGateLedger(input.sessionId);
    if (ledger === null || ledger.sessionId !== input.sessionId) {
      throw new BelayServiceError(
        "GATE_NOT_FOUND",
        `Gate ledger "${input.ledgerId ?? "latest"}" not found for session "${input.sessionId}".`,
      );
    }
    if (ledger.status !== "running" || ledger.jobId === null) {
      return ledger;
    }
    const { host } = await resolveHost(deps.hostRouter, input.hostId);
    let snapshot: HostJobSnapshot;
    try {
      snapshot = await host.hostJobStatus({ jobId: ledger.jobId });
    } catch (error) {
      throw mapHostError(error);
    }
    return applySnapshot(ledger.ledgerId, snapshot);
  }

  async function cancel(input: GateCancelInput): Promise<StoredGateLedger> {
    requireSession(deps.stores, { sessionId: input.sessionId });
    const ledger = deps.stores.workspace.getGateLedger(input.ledgerId);
    if (ledger === null || ledger.sessionId !== input.sessionId) {
      throw new BelayServiceError(
        "GATE_NOT_FOUND",
        `Gate ledger "${input.ledgerId}" not found for session "${input.sessionId}".`,
      );
    }
    if (ledger.status !== "running") {
      return ledger;
    }
    if (ledger.jobId !== null) {
      const { host } = await resolveHost(deps.hostRouter, input.hostId);
      let cancelRes: { readonly cancelled: boolean };
      try {
        cancelRes = await host.hostJobCancel({ jobId: ledger.jobId });
      } catch (error) {
        throw mapHostError(error);
      }
      if (!cancelRes.cancelled) {
        let snapshot: HostJobSnapshot;
        try {
          snapshot = await host.hostJobStatus({ jobId: ledger.jobId });
        } catch (error) {
          throw mapHostError(error);
        }
        return applySnapshot(ledger.ledgerId, snapshot);
      }
    }
    const now = deps.clock.nowMs();
    deps.stores.workspace.cancelGateLedger(ledger.ledgerId, now, now);
    const updated = deps.stores.workspace.getGateLedger(ledger.ledgerId);
    if (updated === null) {
      throw new BelayServiceError(
        "GATE_NOT_FOUND",
        `Gate ledger "${ledger.ledgerId}" disappeared.`,
      );
    }
    return updated;
  }

  return { run, status, cancel };
}

export type GateService = ReturnType<typeof createGateService>;
