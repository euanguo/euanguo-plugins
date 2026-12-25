import type {
  AuditStatus,
  AutoArchiveSeatsPolicy,
  FindingSeverity,
  MinBlockingSeverity,
} from "../../domain/index.ts";
import { countOpenBySeverity, isBlockingFinding } from "../../kernel/index.ts";
import type { BelayLifecycleNotification, HostJobSnapshot } from "../../ports/index.ts";
import type {
  StoredReviewFinding,
  StoredReviewRound,
  StoredReviewSeat,
} from "../ledger/store-review.ts";
import type { StoredGateLedger } from "../ledger/store-workspace.ts";
import { type CoreServiceContext, makePrefixedId, requireSession, resolveHost } from "./context.ts";
import { BelayServiceError } from "./errors.ts";
import { inspectLiveSessionStatus } from "./session-live-status.ts";

/** Bounded in-memory retry budget for transient `notifyParent` transport errors. */
export const MAX_NOTIFY_ATTEMPTS = 3;

const TOKEN_INVALIDATED_SUMMARY = "Server restarted — review seat token invalidated.";
const NO_LIVE_SEATS_SUMMARY = "Review round reconciled: no live seat remains.";
const GATE_NOTIFY_KIND = "gate_settled" as const;
const REVIEW_NOTIFY_KIND = "review_settled" as const;

const SEVERITIES: readonly FindingSeverity[] = ["P0", "P1", "P2", "P3"];

export interface LifecyclePolicy {
  readonly autoArchiveReviewSeats?: AutoArchiveSeatsPolicy;
  readonly notifyParentOnAsyncSettle?: boolean;
}

export interface LifecycleSeatTerminal {
  readonly roundId: string;
  readonly seatKey: string;
  readonly actorId: string | null;
  readonly status: string;
}

export interface LifecycleServiceDeps extends CoreServiceContext {
  /** Effective blocking severity resolver (trusted config); defaults to `P1`. */
  readonly resolveMinBlockingSeverity?: (sessionId: string) => MinBlockingSeverity;
  /** Preferred host id for live-tree/audit and snapshot cleanup resolution. */
  readonly resolveHostId?: (sessionId: string) => string | undefined;
  /**
   * Repo-config lifecycle policy (seat archiving / async wakeups) for a session.
   * May be async (trusted config is loaded from the host); throws are caught safely.
   */
  readonly resolveLifecyclePolicy?: (
    sessionId: string,
  ) => LifecyclePolicy | Promise<LifecyclePolicy>;
  /** Feeds `breakerService.evaluate` for non-cancelled background gate completions. */
  readonly onGateTerminal?: (ledger: StoredGateLedger) => Promise<void> | void;
  /** Post-settlement hook (e.g. revoke waivers / refresh UI projections). */
  readonly onReviewTerminal?: (round: StoredReviewRound) => Promise<void> | void;
  /** Fired once per terminal seat while settling a round. */
  readonly onSeatTerminal?: (seat: LifecycleSeatTerminal) => void;
}

export interface LifecycleGateResult {
  readonly ledger: StoredGateLedger;
  readonly notified: boolean;
}

export interface LifecycleReviewResult {
  readonly round: StoredReviewRound;
  readonly seats: readonly StoredReviewSeat[];
  readonly warnings: readonly string[];
  readonly notified: boolean;
}

export interface LifecycleNotifyResult {
  readonly notified: boolean;
}

export interface ReconcileRunningOptions {
  readonly hostId?: string;
  /** Optional session scope so a caller can reconcile only one session. */
  readonly sessionId?: string;
}

/** Terminal side-effect telemetry (`settled` = this call performed the transition). */
export interface LifecycleTerminalOutcome {
  readonly settled: boolean;
  readonly notified: boolean;
}

export interface ReconcileRunningResult {
  readonly gates: number;
  readonly roundsSettled: number;
  readonly roundsRearmed: number;
  readonly notified: number;
}

interface WatchdogHandles {
  soft?: unknown;
  hard?: unknown;
}

interface DeliverInput {
  readonly event: BelayLifecycleNotification;
  readonly claim: (nowMs: number) => boolean;
  readonly release: (expectedNotifiedAt: number) => boolean;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function openFindingCounts(
  findings: readonly StoredReviewFinding[],
  minBlockingSeverity: MinBlockingSeverity,
): {
  readonly bySeverity: Readonly<Record<FindingSeverity, number>>;
  readonly blocking: number;
  readonly topKeys: readonly string[];
} {
  const open = countOpenBySeverity(findings, minBlockingSeverity);
  const bySeverity: Record<FindingSeverity, number> = {
    P0: open.openP0,
    P1: open.openP1,
    P2: open.openP2,
    P3: open.openP3,
  };
  const blockingKeys = findings
    .filter((finding) => isBlockingFinding(finding, minBlockingSeverity))
    .map((finding) => `${finding.severity}:${finding.findingKey}`);
  return { bySeverity, blocking: blockingKeys.length, topKeys: blockingKeys.slice(0, 2) };
}

function gateNextHint(ledger: StoredGateLedger): string {
  if (ledger.status === "passed") {
    return "gate passed; proceed to the next tier or a guarded commit";
  }
  if (ledger.status === "failed") {
    return "inspect the log, fix the failing commands, then rerun this tier";
  }
  if (ledger.status === "timed_out") {
    return "gate timed out; raise timeoutMs or split this tier's commands";
  }
  return "gate not settled; poll gate_status";
}

function reviewNextHint(
  round: StoredReviewRound,
  counts: { readonly blocking: number; readonly topKeys: readonly string[] },
): string {
  if (round.status === "failed") {
    return "round failed; inspect seat summaries and relaunch the review";
  }
  if (round.status === "cancelled") {
    return "round cancelled; relaunch the review once the tree is stable";
  }
  if (counts.blocking > 0) {
    const keys = counts.topKeys.length > 0 ? ` starting ${counts.topKeys.join(",")}` : "";
    return `fix ${counts.blocking} open blocking finding(s)${keys}`;
  }
  if (round.status === "passed") {
    return "no open blocking findings; proceed to gate and guarded commit";
  }
  return "review settled changes_requested; rerun the affected checks";
}

/**
 * Host-agnostic lifecycle owner: async gate/review settle wakeups with atomic
 * `notified_at` claims, bounded transient retries, review watchdogs, and crash/restart
 * reconciliation. Strictly acyclic: never imports `gate-service` or `review-service`.
 */
export function createLifecycleService(deps: LifecycleServiceDeps) {
  const attempts = new Map<string, number>();
  const watchdogs = new Map<string, WatchdogHandles>();
  let disposed = false;

  function logWarn(message: string, fields?: Readonly<Record<string, unknown>>): void {
    deps.logger?.warn(message, fields);
  }

  /** Never throws: a broken config resolver must not burn claims or abort settlement. */
  async function policyFor(sessionId: string): Promise<LifecyclePolicy> {
    try {
      return (await deps.resolveLifecyclePolicy?.(sessionId)) ?? {};
    } catch (error) {
      logWarn("belay.lifecycle.policy_resolve_failed", {
        sessionId,
        error: errorMessage(error),
      });
      return {};
    }
  }

  /** Never throws: falls back to the round/context severity on resolver failure. */
  function severityFor(sessionId: string, fallback: MinBlockingSeverity): MinBlockingSeverity {
    try {
      return deps.resolveMinBlockingSeverity?.(sessionId) ?? fallback;
    } catch (error) {
      logWarn("belay.lifecycle.min_severity_resolve_failed", {
        sessionId,
        error: errorMessage(error),
      });
      return fallback;
    }
  }

  async function invokeSafe(
    label: string,
    fn: (() => Promise<void> | void) | undefined,
    warnings: string[],
  ): Promise<void> {
    if (fn === undefined) return;
    try {
      await fn();
    } catch (error) {
      warnings.push(`${label}: ${errorMessage(error)}`);
    }
  }

  function emitSeatTerminal(seat: StoredReviewSeat): void {
    const callback = deps.onSeatTerminal;
    if (callback === undefined) return;
    try {
      callback({
        roundId: seat.roundId,
        seatKey: seat.seatKey,
        actorId: seat.actorId,
        status: seat.status,
      });
    } catch (error) {
      logWarn("belay.lifecycle.on_seat_terminal_failed", {
        roundId: seat.roundId,
        seatKey: seat.seatKey,
        error: errorMessage(error),
      });
    }
  }

  /**
   * Atomic claim (`notified_at IS NULL`) + bounded transient retry.
   * - Permanent failures and repo-config opt-outs keep the claim (never retried).
   * - Thrown transport errors release the claim while attempts < `MAX_NOTIFY_ATTEMPTS`.
   */
  async function deliver(input: DeliverInput): Promise<LifecycleNotifyResult> {
    const notifier = deps.notifier;
    if (notifier === undefined) return { notified: false };
    // Resolve policy BEFORE claiming: a throwing resolver must never burn `notified_at`
    // with zero deliveries.
    const policy = await policyFor(input.event.sessionId);
    const nowMs = deps.clock.nowMs();
    if (!input.claim(nowMs)) return { notified: false };
    if (policy.notifyParentOnAsyncSettle === false) {
      return { notified: false };
    }
    const key = `${input.event.kind}:${input.event.entityId}`;
    const attempt = (attempts.get(key) ?? 0) + 1;
    attempts.set(key, attempt);
    try {
      const result = await notifier.notifyParent(input.event);
      if (result !== undefined && result.permanentFailure === true) {
        logWarn("belay.lifecycle.notify_permanent_failure", {
          entityId: input.event.entityId,
          kind: input.event.kind,
        });
        return { notified: false };
      }
      attempts.delete(key);
      return { notified: true };
    } catch (error) {
      logWarn("belay.lifecycle.notify_transient_failure", {
        entityId: input.event.entityId,
        kind: input.event.kind,
        attempt,
        error: errorMessage(error),
      });
      if (attempt < MAX_NOTIFY_ATTEMPTS) {
        input.release(nowMs);
      }
      return { notified: false };
    }
  }

  /** Offline-host fallback: never report `verified` while blocking findings are open. */
  function hasOpenBlockingFindings(sessionId: string): boolean {
    try {
      const severity = severityFor(sessionId, "P1");
      return deps.stores.review
        .listUnresolvedFindings(sessionId)
        .some((finding) => isBlockingFinding(finding, severity));
    } catch (error) {
      logWarn("belay.lifecycle.open_findings_probe_failed", {
        sessionId,
        error: errorMessage(error),
      });
      return false;
    }
  }

  async function resolveAuditStatus(
    sessionId: string,
    fallbackTerminal: "passed" | "failed" | "timed_out" | "cancelled" | "running",
    hostId: string | undefined,
  ): Promise<AuditStatus> {
    try {
      const live = await inspectLiveSessionStatus(deps, {
        sessionId,
        ...(hostId !== undefined ? { hostId } : {}),
      });
      return live.auditStatus;
    } catch (error) {
      logWarn("belay.lifecycle.audit_status_fallback", {
        sessionId,
        error: errorMessage(error),
      });
      if (hasOpenBlockingFindings(sessionId)) {
        return "open_blocking_findings";
      }
      if (fallbackTerminal === "passed") return "verified";
      if (fallbackTerminal === "failed" || fallbackTerminal === "timed_out") return "gate_failed";
      return "unverified_commit";
    }
  }

  function formatGateText(
    ledger: StoredGateLedger,
    auditStatus: AuditStatus,
    nextHint: string,
  ): string {
    return [
      `[belay_gate] ${ledger.ledgerId} tier=${ledger.tier} status=${ledger.status} audit=${auditStatus}`,
      `next: ${nextHint}`,
      `log: ${ledger.logPath ?? "none"}`,
    ].join("\n");
  }

  function formatReviewText(
    round: StoredReviewRound,
    auditStatus: AuditStatus,
    counts: { readonly blocking: number; readonly topKeys: readonly string[] },
    submittedSeats: number,
    nextHint: string,
  ): string {
    return [
      `[belay_review] ${round.roundId} status=${round.status} audit=${auditStatus} seats=${submittedSeats}/${round.requiredSeats.length} blocking=${counts.blocking}`,
      `next: ${nextHint}`,
      `snapshot: ${round.snapshotPath ?? "none"}`,
    ].join("\n");
  }

  async function reconcileGate(input: {
    readonly sessionId: string;
    readonly ledgerId: string;
    readonly hostId?: string;
  }): Promise<LifecycleGateResult> {
    const session = requireSession(deps.stores, { sessionId: input.sessionId });
    let ledger = deps.stores.workspace.getGateLedger(input.ledgerId);
    if (ledger === null || ledger.sessionId !== session.sessionId) {
      throw new BelayServiceError(
        "GATE_NOT_FOUND",
        `Gate ledger "${input.ledgerId}" not found for session "${input.sessionId}".`,
      );
    }
    const preferredHostId = input.hostId ?? deps.resolveHostId?.(session.sessionId);
    if (ledger.status === "running" && ledger.jobId !== null) {
      let snapshot: HostJobSnapshot | null = null;
      try {
        const { host } = await resolveHost(deps.hostRouter, preferredHostId ?? null);
        snapshot = await host.hostJobStatus({ jobId: ledger.jobId });
      } catch (error) {
        logWarn("belay.lifecycle.gate_status_unavailable", {
          ledgerId: ledger.ledgerId,
          error: errorMessage(error),
        });
      }
      if (snapshot !== null) {
        const nowMs = deps.clock.nowMs();
        const terminal = snapshot.status !== "running";
        deps.stores.workspace.updateGateLedger({
          ledgerId: ledger.ledgerId,
          status: snapshot.status,
          commandResults: snapshot.commandResults,
          logPath: snapshot.logPath ?? null,
          finishedAt: terminal ? (snapshot.finishedAt ?? nowMs) : null,
          updatedAt: nowMs,
        });
        ledger = deps.stores.workspace.getGateLedger(ledger.ledgerId) ?? ledger;
      }
    }

    if (ledger.status === "running" || ledger.status === "cancelled") {
      return { ledger, notified: false };
    }

    const auditStatus = await resolveAuditStatus(session.sessionId, ledger.status, preferredHostId);
    const nextHint = gateNextHint(ledger);
    // Separate durable claim for terminal side-effects: transient notify retries and
    // repeated/concurrent reconcile calls must NEVER re-feed the breaker for one failure.
    const claimedTerminal = deps.stores.workspace.claimGateTerminalHandled(
      ledger.ledgerId,
      deps.clock.nowMs(),
    );
    if (claimedTerminal) {
      const warnings: string[] = [];
      const ledgerForHooks = ledger;
      await invokeSafe(
        "onGateTerminal",
        deps.onGateTerminal !== undefined ? () => deps.onGateTerminal?.(ledgerForHooks) : undefined,
        warnings,
      );
      for (const warning of warnings) {
        logWarn("belay.lifecycle.on_gate_terminal_failed", { ledgerId: ledger.ledgerId, warning });
      }
    }
    const event: BelayLifecycleNotification = {
      kind: GATE_NOTIFY_KIND,
      sessionId: ledger.sessionId,
      entityId: ledger.ledgerId,
      status: ledger.status,
      auditStatus,
      summary: `Gate ${ledger.ledgerId} (${ledger.tier}) settled with status ${ledger.status}.`,
      nextHint,
      logPath: ledger.logPath,
      formattedText: formatGateText(ledger, auditStatus, nextHint),
    };
    const result = await deliver({
      event,
      claim: (nowMs) => deps.stores.workspace.markGateNotified(ledger.ledgerId, nowMs),
      release: (expectedNotifiedAt) =>
        deps.stores.workspace.releaseGateNotified(ledger.ledgerId, expectedNotifiedAt),
    });
    return { ledger, notified: result.notified };
  }

  async function archiveTerminalSeats(
    round: StoredReviewRound,
    seats: readonly StoredReviewSeat[],
    warnings: string[],
  ): Promise<void> {
    const archiveSeat = deps.verifier?.archiveSeat;
    if (archiveSeat === undefined) return;
    const policy = (await policyFor(round.sessionId)).autoArchiveReviewSeats ?? "all";
    if (policy === "never") return;
    for (const seat of seats) {
      if (seat.status === "running" || seat.actorId === null) continue;
      const archive =
        policy === "all" ||
        (policy === "clean_only" && round.status === "passed" && seat.status === "submitted");
      if (!archive) continue;
      try {
        await archiveSeat(seat.actorId);
      } catch (error) {
        warnings.push(`Failed to archive review seat "${seat.seatKey}": ${errorMessage(error)}`);
      }
    }
  }

  async function cleanupRoundSnapshot(
    round: StoredReviewRound,
    hostId: string | undefined,
    warnings: string[],
  ): Promise<void> {
    if (round.snapshotPath === null) return;
    try {
      const preferredHostId = hostId ?? deps.resolveHostId?.(round.sessionId);
      const { host } = await resolveHost(deps.hostRouter, preferredHostId ?? null);
      await host.cleanupReviewSnapshot({
        repoPath: round.repoPath,
        snapshotPath: round.snapshotPath,
        sessionId: round.sessionId,
        roundId: round.roundId,
        deleteRef: true,
      });
    } catch (error) {
      warnings.push(
        `Failed to cleanup review snapshot "${round.snapshotPath}": ${errorMessage(error)}`,
      );
    }
  }

  async function releaseRoundWorkspace(
    round: StoredReviewRound,
    seats: readonly StoredReviewSeat[],
    warnings: string[],
  ): Promise<void> {
    if (round.snapshotPath === null) return;
    const verifier = deps.verifier;
    if (verifier?.releaseReviewWorkspace === undefined) return;
    const actorIds = [
      ...new Set(
        seats
          .map((seat) => seat.actorId)
          .filter((actorId): actorId is string => actorId !== null && actorId.length > 0),
      ),
    ];
    try {
      await verifier.releaseReviewWorkspace({
        sessionId: round.sessionId,
        roundId: round.roundId,
        repoPath: round.repoPath,
        snapshotPath: round.snapshotPath,
        actorIds,
      });
    } catch (error) {
      warnings.push(
        `Failed to release review workspace "${round.snapshotPath}": ${errorMessage(error)}`,
      );
    }
  }

  async function onReviewRoundSettled(
    roundId: string,
    hostId?: string,
  ): Promise<LifecycleReviewResult> {
    const round = deps.stores.review.getRound(roundId);
    if (round === null) {
      throw new BelayServiceError("ROUND_NOT_FOUND", `Review round "${roundId}" not found.`);
    }
    // A speculative settle call on a still-running round must NEVER disarm its watchdog.
    if (round.status === "running") {
      return {
        round,
        seats: deps.stores.review.listSeats(roundId),
        warnings: [],
        notified: false,
      };
    }
    clearRoundWatchdog(roundId);
    const seats = deps.stores.review.listSeats(roundId);

    // Terminal side-effects are claimed separately from the notification, so repeated
    // settlement calls and notify retries can never replay archive/cleanup/hooks.
    const claimedTerminal = deps.stores.review.claimReviewRoundTerminalHandled(
      round.roundId,
      deps.clock.nowMs(),
    );
    const warnings: string[] = [];
    if (claimedTerminal) {
      for (const seat of seats) {
        if (seat.status === "running") continue;
        emitSeatTerminal(seat);
      }
      await archiveTerminalSeats(round, seats, warnings);
      await cleanupRoundSnapshot(round, hostId, warnings);
      await releaseRoundWorkspace(round, seats, warnings);
      const roundForHooks = round;
      await invokeSafe(
        "onReviewTerminal",
        deps.onReviewTerminal !== undefined
          ? () => deps.onReviewTerminal?.(roundForHooks)
          : undefined,
        warnings,
      );
      for (const warning of warnings) {
        logWarn("belay.lifecycle.review_settle_side_effect", { roundId, warning });
      }
    }

    const minBlockingSeverity = severityFor(round.sessionId, round.minBlockingSeverity);
    const unresolved = deps.stores.review.listUnresolvedFindings(round.sessionId);
    const counts = openFindingCounts(unresolved, minBlockingSeverity);
    const auditStatus = await resolveAuditStatus(
      round.sessionId,
      round.status === "passed" ? "passed" : "failed",
      hostId ?? deps.resolveHostId?.(round.sessionId),
    );
    const nextHint = reviewNextHint(round, counts);
    const submittedSeats = seats.filter((seat) => seat.status === "submitted").length;
    const severitySummary = SEVERITIES.map(
      (severity) => `${severity}=${counts.bySeverity[severity]}`,
    ).join(" ");
    const event: BelayLifecycleNotification = {
      kind: REVIEW_NOTIFY_KIND,
      sessionId: round.sessionId,
      entityId: round.roundId,
      status: round.status,
      auditStatus,
      summary: `Review round ${round.roundId} settled ${round.status} (open ${severitySummary}).`,
      nextHint,
      logPath: null,
      formattedText: formatReviewText(round, auditStatus, counts, submittedSeats, nextHint),
    };
    const result = await deliver({
      event,
      claim: (nowMs) => deps.stores.review.markReviewRoundNotified(round.roundId, nowMs),
      release: (expectedNotifiedAt) =>
        deps.stores.review.releaseReviewRoundNotified(round.roundId, expectedNotifiedAt),
    });
    return { round, seats, warnings, notified: result.notified };
  }

  function clearRoundWatchdog(roundId: string): void {
    const handles = watchdogs.get(roundId);
    if (handles === undefined) return;
    if (deps.timers !== undefined) {
      if (handles.soft !== undefined) deps.timers.clearTimeout(handles.soft);
      if (handles.hard !== undefined) deps.timers.clearTimeout(handles.hard);
    }
    watchdogs.delete(roundId);
  }

  function scheduleRoundWatchdog(round: StoredReviewRound): boolean {
    if (disposed) return false;
    if (round.status !== "running") {
      clearRoundWatchdog(round.roundId);
      return false;
    }
    const timers = deps.timers;
    if (timers === undefined) {
      logWarn("belay.lifecycle.timers_unavailable", { roundId: round.roundId });
      return false;
    }
    clearRoundWatchdog(round.roundId);
    const nowMs = deps.clock.nowMs();
    const softAt = round.createdAt + round.softTimeoutMin * 60_000;
    const hardAt = round.createdAt + round.hardTimeoutMin * 60_000;
    const handles: WatchdogHandles = {};
    handles.soft = timers.setTimeout(
      () => {
        void handleSoftTimeout(round.roundId).catch((error: unknown) => {
          logWarn("belay.lifecycle.soft_timeout_failed", {
            roundId: round.roundId,
            error: errorMessage(error),
          });
        });
      },
      Math.max(0, softAt - nowMs),
    );
    handles.hard = timers.setTimeout(
      () => {
        void handleHardTimeout(round.roundId).catch((error: unknown) => {
          logWarn("belay.lifecycle.hard_timeout_failed", {
            roundId: round.roundId,
            error: errorMessage(error),
          });
        });
      },
      Math.max(0, hardAt - nowMs),
    );
    watchdogs.set(round.roundId, handles);
    return true;
  }

  async function handleSoftTimeout(roundId: string): Promise<void> {
    const round = deps.stores.review.getRound(roundId);
    if (round === null || round.status !== "running") return;
    const verifier = deps.verifier;
    if (verifier === undefined) return;
    const running = deps.stores.review
      .listSeats(roundId)
      .filter((seat) => seat.status === "running" && seat.actorId !== null);
    for (const seat of running) {
      const actorId = seat.actorId;
      if (actorId === null) continue;
      try {
        await verifier.send(
          actorId,
          `[belay_soft_timeout] Review round ${roundId} seat "${seat.seatKey}" exceeded ${round.softTimeoutMin}m. Submit findings now; the round fails closed at ${round.hardTimeoutMin}m.`,
        );
      } catch (error) {
        logWarn("belay.lifecycle.soft_timeout_send_failed", {
          roundId,
          seatKey: seat.seatKey,
          error: errorMessage(error),
        });
      }
    }
  }

  async function handleHardTimeout(
    roundId: string,
    hostId?: string,
  ): Promise<LifecycleTerminalOutcome> {
    const round = deps.stores.review.getRound(roundId);
    if (round === null || round.status !== "running") {
      clearRoundWatchdog(roundId);
      return { settled: false, notified: false };
    }
    clearRoundWatchdog(roundId);
    const nowMs = deps.clock.nowMs();
    const seats = deps.stores.review.listSeats(roundId);
    const actorIds = seats
      .filter((seat) => seat.status === "running" && seat.actorId !== null)
      .map((seat) => seat.actorId)
      .filter((actorId): actorId is string => actorId !== null);
    const summary = `Review round ${roundId} hard-timed out after ${round.hardTimeoutMin}m.`;
    const failed = deps.stores.review.failRoundAndClearNonces(roundId, summary, nowMs);
    if (!failed && deps.stores.review.getRound(roundId)?.status === "cancelled") {
      return { settled: false, notified: false };
    }
    const verifier = deps.verifier;
    if (verifier !== undefined) {
      for (const actorId of actorIds) {
        try {
          await verifier.stop(actorId);
        } catch (error) {
          logWarn("belay.lifecycle.hard_timeout_stop_failed", {
            roundId,
            actorId,
            error: errorMessage(error),
          });
        }
      }
    }
    if (failed) {
      deps.stores.ledger.appendEvent({
        eventId: makePrefixedId("evt", deps.hash),
        sessionId: round.sessionId,
        eventType: "review_round_timed_out",
        payload: { roundId, hardTimeoutMin: round.hardTimeoutMin },
        nowMs,
      });
    }
    const outcome = await onReviewRoundSettled(roundId, hostId);
    return { settled: failed, notified: outcome.notified };
  }

  async function reconcileRunning(
    options: ReconcileRunningOptions = {},
  ): Promise<ReconcileRunningResult> {
    const result = { gates: 0, roundsSettled: 0, roundsRearmed: 0, notified: 0 };
    const hostId = options.hostId;
    const scopeSessionId = options.sessionId;
    const inScope = (sessionId: string): boolean =>
      scopeSessionId === undefined || sessionId === scopeSessionId;
    for (const ledger of deps.stores.workspace.listRunningGateLedgers()) {
      if (disposed) break;
      if (!inScope(ledger.sessionId)) continue;
      result.gates += 1;
      try {
        const reconciled = await reconcileGate({
          sessionId: ledger.sessionId,
          ledgerId: ledger.ledgerId,
          ...(hostId !== undefined ? { hostId } : {}),
        });
        if (reconciled.notified) result.notified += 1;
      } catch (error) {
        logWarn("belay.lifecycle.reconcile_gate_failed", {
          ledgerId: ledger.ledgerId,
          error: errorMessage(error),
        });
      }
    }

    const tokensSurviveRestart = deps.verifier?.tokensSurviveRestart === true;
    for (const round of deps.stores.review.listRunningRounds()) {
      if (disposed) break;
      if (!inScope(round.sessionId)) continue;
      try {
        if (!tokensSurviveRestart) {
          const settled = await failRoundClosed(round, hostId);
          if (settled.settled) result.roundsSettled += 1;
          if (settled.notified) result.notified += 1;
          continue;
        }
        if (deps.clock.nowMs() >= round.createdAt + round.hardTimeoutMin * 60_000) {
          const timedOut = await handleHardTimeout(round.roundId, hostId);
          if (timedOut.settled) result.roundsSettled += 1;
          if (timedOut.notified) result.notified += 1;
          continue;
        }
        const survivors = await reconcileSeatLiveness(round);
        if (survivors === 0) {
          const settled = await failRoundNoLiveSeats(round, hostId);
          if (settled.settled) result.roundsSettled += 1;
          if (settled.notified) result.notified += 1;
          continue;
        }
        const refreshed = deps.stores.review.getRound(round.roundId) ?? round;
        if (scheduleRoundWatchdog(refreshed)) {
          result.roundsRearmed += 1;
        }
      } catch (error) {
        logWarn("belay.lifecycle.reconcile_round_failed", {
          roundId: round.roundId,
          error: errorMessage(error),
        });
      }
    }
    return result;
  }

  async function failRoundClosed(
    round: StoredReviewRound,
    hostId: string | undefined,
  ): Promise<LifecycleTerminalOutcome> {
    const nowMs = deps.clock.nowMs();
    const seats = deps.stores.review.listSeats(round.roundId);
    const actorIds = seats
      .filter((seat) => seat.status === "running" && seat.actorId !== null)
      .map((seat) => seat.actorId)
      .filter((actorId): actorId is string => actorId !== null);
    const failed = deps.stores.review.failRoundAndClearNonces(
      round.roundId,
      TOKEN_INVALIDATED_SUMMARY,
      nowMs,
    );
    const verifier = deps.verifier;
    if (verifier !== undefined) {
      for (const actorId of actorIds) {
        try {
          await verifier.stop(actorId);
        } catch (error) {
          logWarn("belay.lifecycle.reconcile_stop_failed", {
            roundId: round.roundId,
            actorId,
            error: errorMessage(error),
          });
        }
      }
    }
    if (failed) {
      deps.stores.ledger.appendEvent({
        eventId: makePrefixedId("evt", deps.hash),
        sessionId: round.sessionId,
        eventType: "review_round_reconciled_failed",
        payload: { roundId: round.roundId, reason: "tokens_do_not_survive_restart" },
        nowMs,
      });
    }
    const outcome = await onReviewRoundSettled(round.roundId, hostId);
    return { settled: failed, notified: outcome.notified };
  }

  async function failRoundNoLiveSeats(
    round: StoredReviewRound,
    hostId: string | undefined,
  ): Promise<LifecycleTerminalOutcome> {
    const nowMs = deps.clock.nowMs();
    const failed = deps.stores.review.failRoundAndClearNonces(
      round.roundId,
      NO_LIVE_SEATS_SUMMARY,
      nowMs,
    );
    if (failed) {
      deps.stores.ledger.appendEvent({
        eventId: makePrefixedId("evt", deps.hash),
        sessionId: round.sessionId,
        eventType: "review_round_reconciled_failed",
        payload: { roundId: round.roundId, reason: "no_live_seats" },
        nowMs,
      });
    }
    const outcome = await onReviewRoundSettled(round.roundId, hostId);
    return { settled: failed, notified: outcome.notified };
  }

  /** Fails dead/missing seats and returns how many seats are still running. */
  async function reconcileSeatLiveness(round: StoredReviewRound): Promise<number> {
    const nowMs = deps.clock.nowMs();
    const verifier = deps.verifier;
    for (const seat of deps.stores.review.listSeats(round.roundId)) {
      if (seat.status !== "running") continue;
      if (seat.actorId === null) {
        deps.stores.review.updateSeatStatus({
          roundId: round.roundId,
          seatKey: seat.seatKey,
          status: "failed",
          summary: "reconciled: seat actor missing",
          clearNonce: true,
          updatedAt: nowMs,
        });
        continue;
      }
      let status: "running" | "idle" | "error" | "missing" = "missing";
      try {
        const live = await verifier?.get(seat.actorId);
        if (live !== undefined) status = live.status;
      } catch (error) {
        logWarn("belay.lifecycle.seat_liveness_failed", {
          roundId: round.roundId,
          seatKey: seat.seatKey,
          error: errorMessage(error),
        });
        status = "missing";
      }
      if (status === "running") continue;
      if (status === "idle" && verifier !== undefined) {
        try {
          await verifier.stop(seat.actorId);
        } catch (error) {
          logWarn("belay.lifecycle.seat_stop_failed", {
            roundId: round.roundId,
            seatKey: seat.seatKey,
            error: errorMessage(error),
          });
        }
      }
      deps.stores.review.updateSeatStatus({
        roundId: round.roundId,
        seatKey: seat.seatKey,
        status: "failed",
        summary: `reconciled: seat actor ${status}`,
        clearNonce: true,
        updatedAt: nowMs,
      });
    }
    return deps.stores.review.listSeats(round.roundId).filter((seat) => seat.status === "running")
      .length;
  }

  function dispose(): void {
    disposed = true;
    if (deps.timers !== undefined) {
      for (const handles of watchdogs.values()) {
        if (handles.soft !== undefined) deps.timers.clearTimeout(handles.soft);
        if (handles.hard !== undefined) deps.timers.clearTimeout(handles.hard);
      }
    }
    watchdogs.clear();
    attempts.clear();
  }

  return {
    reconcileGate,
    onReviewRoundSettled,
    scheduleRoundWatchdog,
    clearRoundWatchdog,
    handleSoftTimeout,
    handleHardTimeout,
    reconcileRunning,
    dispose,
  };
}

export type LifecycleService = ReturnType<typeof createLifecycleService>;
