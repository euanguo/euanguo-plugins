import type { GateLedgerRecord, GateTier } from "../lib/domain-types.ts";
import type { EffectivePolicy } from "../lib/policy-schema.ts";
import { WorkflowActionError } from "./action-errors.ts";
import { extractGateFailureSummary, MAX_INLINE_CHARS, writeSpillFile } from "./agent-format.ts";
import type { ClockPort, HashPort, LoggerPort, ReviewThreadPort, WorkflowHostPort, WorkflowHostRouter } from "./ports.ts";
import type { SessionService, TargetInput } from "./session-service.ts";
import type { WorkflowSqliteStore } from "./store-sqlite.ts";

/**
 * Gate execution service:
 * Runs project policy tier commands with a 45s (max 60s) synchronous wait; if
 * still running, hands off to `HostJobManager`, persists `running`, and wakes
 * `originThreadId` once when the background job finishes.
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

const DEFAULT_WAIT_SEC = 45;
const MAX_WAIT_SEC = 60;
const DEFAULT_JOB_TIMEOUT_SEC = 1_800;
const POLL_INTERVAL_MS = 250;

export function createGateService(deps: GateServiceDeps) {
  const activePollers = new Map<string, ReturnType<typeof setInterval>>();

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

  async function finalizeFromJob(ledger: GateLedgerRecord, job: Awaited<ReturnType<WorkflowHostPort["hostJobPoll"]>>, wakeup: boolean) {
    const now = deps.clock.nowMs();
    const passed = job.status === "succeeded" && job.exitCode === 0;
    const status = job.status === "cancelled" ? "cancelled" : passed ? "passed" : "failed";
    const spillPath = job.logPath ?? maybeSpillOutput(ledger.id, job.outputTail);
    const updated: GateLedgerRecord = {
      ...ledger,
      status,
      exitCode: job.exitCode,
      timedOut: job.exitCode === 124,
      durationMs: Math.max(0, (job.finishedAt ?? now) - ledger.createdAt),
      outputTail: job.outputTail.slice(-20_000),
      spillPath,
      finishedAt: job.finishedAt ?? now,
    };
    deps.store.putGateLedger(updated);
    deps.sessions.recordEvent(ledger.sessionId, "gate_finished", "host", {
      ledgerId: ledger.id, tier: ledger.tier, status: updated.status, exitCode: updated.exitCode,
    });
    deps.notify(ledger.sessionId);

    const timer = activePollers.get(ledger.id);
    if (timer !== undefined) {
      clearInterval(timer);
      activePollers.delete(ledger.id);
    }

    if (wakeup) {
      const session = deps.store.getSession(ledger.sessionId);
      const primary = updated.callerThreadId ?? session?.originThreadId ?? null;
      const fallback = session?.originThreadId && session.originThreadId !== primary ? session.originThreadId : null;
      if (primary) {
        const excerpt = updated.status === "failed"
          ? extractGateFailureSummary(job.outputTail, spillPath)
          : updated.outputTail.trim().slice(-400);
        const msg = [
          `[wh_gate] ${updated.id} tier=${updated.tier} status=${updated.status} exit=${updated.exitCode ?? "-"} dur=${updated.durationMs}ms`,
          ...(updated.spillPath ? [`log: ${updated.spillPath}`] : []),
          ...(excerpt ? [`${updated.status === "failed" ? "summary" : "tail"}: ${excerpt}`] : []),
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
    }
    return updated;
  }

  function schedulePoller(ledgerId: string, jobId: string, hostId: string): void {
    if (activePollers.has(ledgerId)) return;
    const timer = setInterval(() => {
      void (async () => {
        const current = deps.store.getGateLedger(ledgerId);
        if (!current || current.status !== "running") {
          clearInterval(timer);
          activePollers.delete(ledgerId);
          return;
        }
        try {
          const poll = await deps.hosts.forHost(hostId).hostJobPoll({ jobId });
          if (poll.status !== "running") {
            await finalizeFromJob(current, poll, true);
          }
        } catch (error) {
          deps.logger.warn("gate poll failed", { ledgerId, jobId, error: String(error) });
        }
      })();
    }, 1_000);
    (timer as { unref?: () => void }).unref?.();
    activePollers.set(ledgerId, timer);
  }

  async function run(input: TargetInput & {
    readonly sessionId?: string | undefined;
    readonly tier: GateTier;
    readonly waitSec?: number | undefined;
    readonly timeoutSec?: number | undefined;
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
        const finished = await finalizeFromJob(initial, poll, false);
        return { sessionId: session.sessionId, ledger: finished, waited: true };
      }
      if (deps.clock.nowMs() + POLL_INTERVAL_MS > deadline) break;
      await deps.clock.sleep(POLL_INTERVAL_MS);
    }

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
      if (ledger.status === "running" && ledger.jobId) {
        try {
          const poll = await host.hostJobPoll({ jobId: ledger.jobId });
          if (poll.status !== "running") return await finalizeFromJob(ledger, poll, false);
        } catch { /* keep stored running row */ }
      }
      return ledger;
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

  async function reconcileRunning(): Promise<number> {
    let settled = 0;
    for (const ledger of deps.store.listRunningGateLedgers()) {
      if (!ledger.jobId) continue;
      try {
        const session = deps.store.getSession(ledger.sessionId);
        if (!session) continue;
        const hostId = await deps.sessions.resolveSessionHostId(session);
        const poll = await deps.hosts.forHost(hostId).hostJobPoll({ jobId: ledger.jobId });
        if (poll.status !== "running") {
          await finalizeFromJob(ledger, poll, true);
          settled += 1;
        } else {
          schedulePoller(ledger.id, ledger.jobId, hostId);
        }
      } catch {
        deps.store.putGateLedger({
          ...ledger,
          status: "cancelled",
          outputTail: ledger.outputTail || "host job missing after restart",
          finishedAt: deps.clock.nowMs(),
        });
        settled += 1;
      }
    }
    return settled;
  }

  function dispose(): void {
    for (const timer of activePollers.values()) clearInterval(timer);
    activePollers.clear();
  }

  return { detect, run, status, reconcileRunning, dispose };
}

export type GateService = ReturnType<typeof createGateService>;
