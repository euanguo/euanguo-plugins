import type { z } from "zod";
import { diffTreeFingerprints, type GateCommandResult, type GateLedgerRecord, type GateTier } from "../lib/domain-types.ts";
import type { workflowHarnessHostSignals } from "../lib/host-contract.ts";
import type { EffectivePolicy } from "../lib/policy-schema.ts";
import { WorkflowActionError } from "./action-errors.ts";
import { extractGateFailureSummary, MAX_INLINE_CHARS, writeSpillFile } from "./agent-format.ts";
import type { ClockPort, HashPort, LoggerPort, ReviewThreadPort, WorkflowHostPort, WorkflowHostRouter } from "./ports.ts";
import type { SessionService, TargetInput } from "./session-service.ts";
import type { WorkflowSqliteStore } from "./store-sqlite.ts";

/**
 * Gate execution service:
 * Runs project policy tier commands with a bounded synchronous wait; if still
 * running, hands off to a detached host job, persists `running`, and wakes the
 * caller thread once on completion (signal-driven, with a 15s fallback poller).
 */

export interface GateServiceDeps {
  readonly store: WorkflowSqliteStore;
  readonly hosts: WorkflowHostRouter;
  readonly threads: ReviewThreadPort;
  readonly sessions: SessionService;
  readonly clock: ClockPort;
  readonly hash: HashPort;
  readonly logger: LoggerPort;
  readonly getEffectivePolicy: (projectId?: string | null) => EffectivePolicy;
  readonly getDataDir: () => string;
  readonly notify: (sessionId?: string | null) => void;
}

type JobPollResult = Awaited<ReturnType<WorkflowHostPort["hostJobPoll"]>>;
type JobProgressPayload = z.infer<(typeof workflowHarnessHostSignals)["jobProgress"]["payload"]>;

const DEFAULT_WAIT_SEC = 45;
const MAX_WAIT_SEC = 60;
const DEFAULT_JOB_TIMEOUT_SEC = 1_800;
const POLL_INTERVAL_MS = 250;
const FALLBACK_POLL_START_MS = 250;
const FALLBACK_POLL_MAX_MS = 15_000;

interface PollerState {
  timer: ReturnType<typeof setTimeout>;
  stopped: boolean;
}

export function createGateService(deps: GateServiceDeps) {
  const activePollers = new Map<string, PollerState>();
  const ledgerQueues = new Map<string, Promise<unknown>>();
  const pendingWakeup = new Set<string>();
  const syncWaits = new Set<string>();
  function runLedgerExclusive<T>(ledgerId: string, task: () => Promise<T>): Promise<T> {
    const previous = ledgerQueues.get(ledgerId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(task);
    ledgerQueues.set(ledgerId, next);
    void next.finally(() => {
      if (ledgerQueues.get(ledgerId) === next) ledgerQueues.delete(ledgerId);
    }).catch(() => undefined);
    return next;
  }
  function clearPoller(ledgerId: string): void {
    const poller = activePollers.get(ledgerId);
    if (!poller) return;
    poller.stopped = true;
    clearTimeout(poller.timer);
    activePollers.delete(ledgerId);
  }
  async function detect(input: { readonly repoPath: string; readonly projectId?: string | undefined; readonly hostId?: string | undefined }) {
    const hostId = await deps.hosts.resolveDefaultHostId(input.hostId);
    const result = await deps.hosts.forHost(hostId).detectProjectGates({ repoPath: input.repoPath });
    const byTier: Record<GateTier, string[]> = { fast: [], milestone: [], holdout: [] };
    const sources = new Set<string>();
    for (const gate of result.gates) {
      byTier[gate.tier].push(...gate.commands);
      sources.add(gate.source);
    }
    const policy = deps.getEffectivePolicy(input.projectId);
    return {
      fast: [...new Set(byTier.fast)].slice(0, 32),
      milestone: [...new Set(byTier.milestone)].slice(0, 32),
      holdout: [...new Set(byTier.holdout)].slice(0, 32),
      detectedFrom: [...sources],
      configured: {
        fast: [...(policy.gates.fast ?? [])],
        milestone: [...(policy.gates.milestone ?? [])],
        holdout: [...(policy.gates.holdout ?? [])],
      },
    };
  }
  function maybeSpillOutput(ledgerId: string, outputTail: string): string | null {
    if (outputTail.length <= MAX_INLINE_CHARS) return null;
    try {
      return writeSpillFile(outputTail, deps.getDataDir(), `gate-${ledgerId}`);
    } catch {
      return null;
    }
  }
  async function deliverWakeup(
    ledger: GateLedgerRecord,
    outputTail: string,
    spillPath: string | null,
    commandResults?: readonly GateCommandResult[],
  ): Promise<void> {
    const session = deps.store.getSession(ledger.sessionId);
    const primary = ledger.callerThreadId ?? session?.originThreadId ?? null;
    const fallback = session?.originThreadId && session.originThreadId !== primary ? session.originThreadId : null;
    if (!primary) return;
    const excerpt = ledger.status === "failed"
      ? extractGateFailureSummary(outputTail, spillPath, 460, commandResults)
      : ledger.outputTail.trim().slice(-400);
    const msg = [
      `[wh_gate] ${ledger.id} tier=${ledger.tier} status=${ledger.status} exit=${ledger.exitCode ?? "-"} dur=${ledger.durationMs}ms`,
      ...(ledger.spillPath ? [`log: ${ledger.spillPath}`] : []),
      ...(excerpt ? [`${ledger.status === "failed" ? "summary" : "tail"}: ${excerpt}`] : []),
      `next: wh_session(action="status", sessionId="${ledger.sessionId}")`,
    ].join("\n");
    let delivered = false;
    const snap = fallback ? await deps.threads.get(primary).catch(() => null) : null;
    if (snap?.status !== "missing") {
      delivered = await deps.threads.send(primary, msg).then(() => true, (error) => {
        deps.logger.warn("failed to send gate wakeup", { ledgerId: ledger.id, target: primary, error: String(error) });
        return false;
      });
    }
    if (!delivered && fallback) {
      await deps.threads.send(fallback, msg).catch((error) => {
        deps.logger.warn("failed to send fallback gate wakeup", { ledgerId: ledger.id, target: fallback, error: String(error) });
      });
    }
  }
  async function finalizeFromJobLocked(
    ledgerId: string,
    job: JobPollResult,
    wakeup: boolean,
    fallbackLedger?: GateLedgerRecord,
  ): Promise<GateLedgerRecord | null> {
    const ledger = deps.store.getGateLedger(ledgerId) ?? fallbackLedger ?? null;
    if (!ledger) return null;
    if (ledger.status !== "running") {
      if (pendingWakeup.has(ledgerId)) {
        pendingWakeup.delete(ledgerId);
        await deliverWakeup(ledger, ledger.outputTail, ledger.spillPath, ledger.commandResults);
      }
      return ledger;
    }
    const now = deps.clock.nowMs();
    const passed = job.status === "succeeded" && job.exitCode === 0;
    const status = job.status === "cancelled" ? "cancelled" : passed ? "passed" : "failed";
    const spillPath = job.logPath ?? maybeSpillOutput(ledger.id, job.outputTail);
    const timedOut = job.timedOut ?? job.exitCode === 124;
    const updated: GateLedgerRecord = {
      ...ledger,
      status,
      exitCode: job.exitCode,
      timedOut,
      durationMs: Math.max(0, (job.finishedAt ?? now) - ledger.createdAt),
      outputTail: job.outputTail.slice(-20_000),
      spillPath,
      ...(job.commandResults === undefined ? {} : { commandResults: [...job.commandResults] }),
      finishedAt: job.finishedAt ?? now,
    };
    deps.store.putGateLedger(updated);
    deps.sessions.recordEvent(ledger.sessionId, "gate_finished", "host", {
      ledgerId: ledger.id, tier: ledger.tier, status: updated.status,
      exitCode: updated.exitCode, timedOut: updated.timedOut,
    });
    deps.notify(ledger.sessionId);
    clearPoller(ledgerId);
    const shouldWake = wakeup || pendingWakeup.has(ledgerId);
    pendingWakeup.delete(ledgerId);
    if (shouldWake) await deliverWakeup(updated, job.outputTail, spillPath, job.commandResults);
    return updated;
  }
  function finalizeFromJobQueued(ledgerId: string, job: JobPollResult, wakeup: boolean): Promise<GateLedgerRecord | null> {
    return runLedgerExclusive(ledgerId, () => finalizeFromJobLocked(ledgerId, job, wakeup));
  }
  function schedulePoller(ledgerId: string, jobId: string, hostId: string): void {
    if (activePollers.has(ledgerId)) return;
    const state: PollerState = { timer: setTimeout(() => undefined, 0), stopped: false };
    clearTimeout(state.timer);
    let delay = FALLBACK_POLL_START_MS;
    const schedule = (): void => {
      state.timer = setTimeout(() => { void tick(); }, delay);
      (state.timer as { unref?: () => void }).unref?.();
    };
    const tick = async (): Promise<void> => {
      if (state.stopped) return;
      const current = deps.store.getGateLedger(ledgerId);
      if (!current || current.status !== "running") {
        clearPoller(ledgerId);
        return;
      }
      try {
        const poll = await deps.hosts.forHost(hostId).hostJobPoll({ jobId });
        if (poll.status !== "running") {
          await finalizeFromJobQueued(ledgerId, poll, true);
          return;
        }
      } catch (error) {
        deps.logger.warn("gate poll failed", { ledgerId, jobId, error: String(error) });
      }
      if (state.stopped) return;
      delay = Math.min(FALLBACK_POLL_MAX_MS, delay * 2);
      schedule();
    };
    activePollers.set(ledgerId, state);
    schedule();
  }
  async function run(input: TargetInput & {
    readonly sessionId?: string | undefined;
    readonly tier: GateTier;
    readonly waitSec?: number | undefined;
    readonly timeoutSec?: number | undefined;
    readonly force?: boolean | undefined;
    readonly reuseIfFresh?: boolean | undefined;
  }) {
    const session = await deps.sessions.ensureForCall(input, `Gate ${input.tier}`);
    const hostId = await deps.sessions.resolveSessionHostId(session);
    const host = deps.hosts.forHost(hostId);
    const policy = deps.getEffectivePolicy(session.projectId);
    const commands = policy.gates[input.tier] ?? [];
    if (commands.length === 0) {
      throw new WorkflowActionError(
        "UNCONFIGURED_GATE",
        `no "${input.tier}" gate commands configured; run wh_gate(action="detect") and wh_gate(action="set_project_gates", gates={...}) first`,
      );
    }
    const now = deps.clock.nowMs();
    const ledgerId = `gate_${deps.hash.randomNonce().slice(0, 12)}`;
    const inspected = await host.inspectWorkspace({ repoPath: session.repoPath }).catch(() => null);
    const treeFingerprint = await host.captureWorkspaceFingerprint({
      repoPath: session.repoPath,
      workspaceMode: "scoped_inplace",
    });
    const commandSetHash = deps.hash.sha256Hex(JSON.stringify(commands.map((c) => c.trim())));
    if (input.force !== true && input.reuseIfFresh !== false && policy.gateReuseMaxAgeMin > 0) {
      const reuseAgeMs = policy.gateReuseMaxAgeMin * 60_000;
      const sameTier = deps.store.listGateLedgers(session.sessionId, input.tier);
      const candidates = sameTier
        .filter((entry) =>
          entry.status === "passed" && entry.sessionId === session.sessionId &&
          entry.tier === input.tier && entry.commandSetHash === commandSetHash &&
          entry.treeFingerprint !== null)
        .sort((left, right) =>
          (right.finishedAt ?? right.createdAt) - (left.finishedAt ?? left.createdAt));
      for (const candidate of candidates) {
        const candidateFingerprint = candidate.treeFingerprint;
        if (!candidateFingerprint) continue;
        const finishedAt = candidate.finishedAt ?? candidate.createdAt;
        if (now - finishedAt > reuseAgeMs) continue;
        if (diffTreeFingerprints(candidateFingerprint, treeFingerprint, { includeIgnored: false }).length !== 0) continue;
        const newerFailure = sameTier.some((other) =>
          other.status === "failed" && other.treeFingerprint !== null &&
          diffTreeFingerprints(other.treeFingerprint, treeFingerprint, { includeIgnored: false }).length === 0 &&
          (other.finishedAt ?? other.createdAt) > finishedAt);
        if (newerFailure) continue;
        const reusedLedger: GateLedgerRecord = { ...candidate, reusedFromLedgerId: candidate.id };
        deps.store.putGateLedger(reusedLedger);
        deps.sessions.recordEvent(session.sessionId, "gate_reused", "host", {
          ledgerId: reusedLedger.id, tier: input.tier, commandSetHash, reusedFromLedgerId: candidate.id,
        });
        deps.notify(session.sessionId);
        return { sessionId: session.sessionId, ledger: reusedLedger, waited: true, reused: true };
      }
    }
    const started = await host.hostJobStart({
      repoPath: session.repoPath,
      runId: session.sessionId,
      nodeExecId: ledgerId,
      kind: "project_gates",
      payload: {
        commands,
        timeoutSec: input.timeoutSec ?? DEFAULT_JOB_TIMEOUT_SEC,
      },
    });
    const initial: GateLedgerRecord = {
      id: ledgerId,
      sessionId: session.sessionId,
      tier: input.tier,
      status: "running",
      commands: [...commands],
      commandSetHash,
      treeFingerprint,
      headSha: inspected?.headSha ?? null,
      exitCode: null,
      timedOut: false,
      durationMs: 0,
      outputTail: "",
      spillPath: null,
      jobId: started.jobId,
      callerThreadId: input.threadId ?? null,
      createdAt: now,
      finishedAt: null,
    };
    deps.store.putGateLedger(initial);
    syncWaits.add(ledgerId);
    deps.sessions.recordEvent(session.sessionId, "gate_started", "agent", {
      ledgerId, tier: input.tier, jobId: started.jobId,
    });
    deps.notify(session.sessionId);
    const defaultWait = input.tier === "fast" ? DEFAULT_WAIT_SEC : 5;
    const waitMs = Math.min(MAX_WAIT_SEC, Math.max(1, input.waitSec ?? defaultWait)) * 1000;
    const deadline = deps.clock.nowMs() + waitMs;
    while (deps.clock.nowMs() <= deadline) {
      const poll = await host.hostJobPoll({ jobId: started.jobId });
      if (poll.status !== "running") {
        syncWaits.delete(ledgerId);
        const finished = await runLedgerExclusive(ledgerId, () =>
          finalizeFromJobLocked(ledgerId, poll, false, initial));
        return { sessionId: session.sessionId, ledger: finished ?? initial, waited: true };
      }
      if (deps.clock.nowMs() + POLL_INTERVAL_MS > deadline) break;
      await deps.clock.sleep(POLL_INTERVAL_MS);
    }
    syncWaits.delete(ledgerId);
    pendingWakeup.add(ledgerId);
    schedulePoller(ledgerId, started.jobId, hostId);
    return { sessionId: session.sessionId, ledger: initial, waited: false };
  }
  async function status(input: { readonly sessionId?: string | undefined; readonly ledgerId?: string | undefined; readonly tier?: GateTier | undefined }) {
    const resolvedSessionId = input.sessionId
      ?? (input.ledgerId ? deps.store.getGateLedger(input.ledgerId)?.sessionId : undefined);
    if (!resolvedSessionId) {
      throw new WorkflowActionError(
        input.ledgerId ? "GATE_LEDGER_NOT_FOUND" : "MISSING_SESSION",
        input.ledgerId ? `gate ledger "${input.ledgerId}" not found` : "pass sessionId or ledgerId",
      );
    }
    const session = deps.sessions.getOrThrow(resolvedSessionId);
    const host = deps.hosts.forHost(await deps.sessions.resolveSessionHostId(session));
    async function refreshOne(ledger: GateLedgerRecord): Promise<GateLedgerRecord> {
      if (ledger.status !== "running" || !ledger.jobId) return ledger;
      return runLedgerExclusive(ledger.id, async () => {
        const current = deps.store.getGateLedger(ledger.id) ?? ledger;
        if (current.status !== "running" || !current.jobId) return current;
        try {
          const poll = await host.hostJobPoll({ jobId: current.jobId });
          if (poll.status !== "running") {
            return await finalizeFromJobLocked(current.id, poll, false, current) ?? current;
          }
        } catch { /* keep stored running row */ }
        return current;
      });
    }
    const ledgers = deps.store.listGateLedgers(resolvedSessionId, input.tier);
    const refreshed: GateLedgerRecord[] = [];
    for (const ledger of ledgers) refreshed.push(await refreshOne(ledger));
    let picked = input.ledgerId
      ? refreshed.find((entry) => entry.id === input.ledgerId) ?? null
      : refreshed[0] ?? null;
    if (!picked && input.ledgerId) {
      const direct = deps.store.getGateLedger(input.ledgerId);
      if (direct && direct.sessionId === resolvedSessionId && (!input.tier || direct.tier === input.tier)) {
        picked = await refreshOne(direct);
      }
    }
    return { ledgers: refreshed, latest: picked };
  }
  async function handleJobFinished(_hostId: string, payload: JobProgressPayload): Promise<void> {
    const running = deps.store.listRunningGateLedgers().find((entry) => entry.jobId === payload.jobId);
    if (!running) return;
    const statusValue = payload.status !== undefined && payload.status !== "running"
      ? payload.status
      : payload.exitCode === 0 ? "succeeded" : "failed";
    const job: JobPollResult = {
      jobId: payload.jobId,
      status: statusValue,
      exitCode: payload.exitCode ?? null,
      outputTail: payload.outputTail ?? running.outputTail,
      startedAt: running.createdAt,
      ...(payload.at === undefined ? {} : { finishedAt: payload.at }),
      ...(payload.logPath === undefined ? {} : { logPath: payload.logPath }),
      ...(payload.timedOut === undefined ? {} : { timedOut: payload.timedOut }),
      ...(payload.commandResults === undefined ? {} : { commandResults: [...payload.commandResults] }),
    };
    const wake = !syncWaits.has(running.id);
    await runLedgerExclusive(running.id, () => finalizeFromJobLocked(running.id, job, wake, running));
  }
  async function reconcileLedger(ledger: GateLedgerRecord, hostId: string): Promise<boolean> {
    return runLedgerExclusive(ledger.id, async () => {
      const current = deps.store.getGateLedger(ledger.id);
      if (!current || current.status !== "running" || !current.jobId) return false;
      try {
        const poll = await deps.hosts.forHost(hostId).hostJobPoll({ jobId: current.jobId });
        if (poll.status !== "running") {
          await finalizeFromJobLocked(current.id, poll, true, current);
          return true;
        }
        schedulePoller(current.id, current.jobId, hostId);
        return false;
      } catch {
        const failedJob: JobPollResult = {
          jobId: current.jobId,
          status: "failed",
          exitCode: null,
          outputTail: current.outputTail || "host job missing after restart",
          startedAt: current.createdAt,
          finishedAt: deps.clock.nowMs(),
          timedOut: false,
        };
        await finalizeFromJobLocked(current.id, failedJob, true, current);
        return true;
      }
    });
  }
  async function reconcileHost(hostId: string): Promise<void> {
    for (const ledger of deps.store.listRunningGateLedgers()) {
      if (!ledger.jobId) continue;
      const session = deps.store.getSession(ledger.sessionId);
      if (!session) continue;
      let resolved: string;
      try { resolved = await deps.sessions.resolveSessionHostId(session); } catch { continue; }
      if (resolved !== hostId) continue;
      await reconcileLedger(ledger, resolved);
    }
  }
  async function reconcileRunning(): Promise<number> {
    let settled = 0;
    for (const ledger of deps.store.listRunningGateLedgers()) {
      if (!ledger.jobId) continue;
      const session = deps.store.getSession(ledger.sessionId);
      if (!session) continue;
      let hostId: string | null = null;
      try { hostId = await deps.sessions.resolveSessionHostId(session); } catch { hostId = null; }
      if (hostId === null) {
        const failedJob: JobPollResult = {
          jobId: ledger.jobId, status: "failed", exitCode: null,
          outputTail: ledger.outputTail || "host job missing after restart",
          startedAt: ledger.createdAt, finishedAt: deps.clock.nowMs(), timedOut: false,
        };
        const changed = await runLedgerExclusive(ledger.id, async () =>
          Boolean(await finalizeFromJobLocked(ledger.id, failedJob, true, ledger)));
        if (changed) settled += 1;
        continue;
      }
      if (await reconcileLedger(ledger, hostId)) settled += 1;
    }
    return settled;
  }
  async function cancel(input: { readonly sessionId?: string | undefined; readonly ledgerId: string; readonly reason?: string | undefined }) {
    const found = deps.store.getGateLedger(input.ledgerId);
    if (!found || (input.sessionId !== undefined && found.sessionId !== input.sessionId)) {
      throw new WorkflowActionError("GATE_LEDGER_NOT_FOUND", `gate ledger "${input.ledgerId}" not found`);
    }
    return runLedgerExclusive(found.id, async () => {
      const ledger = deps.store.getGateLedger(found.id) ?? found;
      if (ledger.status !== "running" || !ledger.jobId) {
        deps.sessions.recordEvent(ledger.sessionId, "gate_cancelled", "agent", {
          ledgerId: ledger.id, reason: input.reason ?? null, cancelled: false,
        });
        deps.notify(ledger.sessionId);
        return { sessionId: ledger.sessionId, ledger, cancelled: false };
      }
      pendingWakeup.delete(ledger.id);
      clearPoller(ledger.id);
      const session = deps.sessions.getOrThrow(ledger.sessionId);
      const hostId = await deps.sessions.resolveSessionHostId(session);
      const host = deps.hosts.forHost(hostId);
      let hostCancelled = false;
      try {
        hostCancelled = (await host.hostJobCancel({ jobId: ledger.jobId })).cancelled;
      } catch { hostCancelled = false; }
      let finalLedger: GateLedgerRecord = ledger;
      const settleCancelled = async (): Promise<GateLedgerRecord> => {
        const cancelledJob: JobPollResult = {
          jobId: ledger.jobId ?? "", status: "cancelled", exitCode: null,
          outputTail: ledger.outputTail, startedAt: ledger.createdAt,
          finishedAt: deps.clock.nowMs(), timedOut: false,
        };
        return await finalizeFromJobLocked(ledger.id, cancelledJob, false, ledger) ?? ledger;
      };
      try {
        const poll = await host.hostJobPoll({ jobId: ledger.jobId });
        if (poll.status !== "running") {
          finalLedger = await finalizeFromJobLocked(ledger.id, poll, false, ledger) ?? ledger;
        } else if (hostCancelled) {
          finalLedger = await settleCancelled();
        }
      } catch {
        if (hostCancelled) finalLedger = await settleCancelled();
      }
      deps.sessions.recordEvent(ledger.sessionId, "gate_cancelled", "agent", {
        ledgerId: ledger.id, reason: input.reason ?? null, cancelled: finalLedger.status === "cancelled",
      });
      deps.notify(ledger.sessionId);
      return { sessionId: ledger.sessionId, ledger: finalLedger, cancelled: finalLedger.status === "cancelled" };
    });
  }
  function dispose(): void {
    for (const poller of activePollers.values()) {
      poller.stopped = true;
      clearTimeout(poller.timer);
    }
    activePollers.clear();
    pendingWakeup.clear();
    syncWaits.clear();
  }
  return { detect, run, status, reconcileRunning, reconcileHost, handleJobFinished, cancel, dispose };
}
export type GateService = ReturnType<typeof createGateService>;
