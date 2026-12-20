import type { AuditStatus, DebtRecord, SessionRecord, SessionStatus } from "../../domain/index.ts";
import { isBlockingFinding, openDebtsForBranch } from "../../kernel/index.ts";
import type { StoredReviewRound } from "../ledger/store-review.ts";
import type { StoredWorktreeRecord } from "../ledger/store-workspace.ts";
import { type CoreServiceContext, makePrefixedId, requireSession, resolveHost } from "./context.ts";
import { BelayServiceError } from "./errors.ts";

export interface SessionInitInput {
  readonly repoPath: string;
  readonly targetBranch: string;
  readonly title: string;
  readonly baseSha?: string | null;
}

export interface SessionStatusInput {
  readonly repoPath?: string;
  readonly sessionId?: string;
}

export interface SessionStatusResult {
  readonly session: SessionRecord;
  readonly scenarioCounts: {
    readonly total: number;
    readonly pass: number;
    readonly fail: number;
    readonly blocked: number;
  };
  readonly openBlockingFindings: number;
  readonly openDebts: readonly DebtRecord[];
  readonly activeRounds: readonly StoredReviewRound[];
  readonly activeWorktrees: readonly StoredWorktreeRecord[];
  readonly auditStatus: AuditStatus;
}

export interface SessionListInput {
  readonly repoPath?: string;
  readonly limit?: number;
}

export interface SessionFinishInput {
  readonly repoPath?: string;
  readonly sessionId?: string;
  readonly hostId?: string;
  readonly status: Extract<SessionStatus, "completed" | "paused" | "abandoned">;
  readonly summary?: string;
}

export interface SessionFinishResult {
  readonly session: SessionRecord;
  readonly cancelledRoundIds: readonly string[];
  readonly warnings: readonly string[];
}

function hasFailedLatestTierGate(
  ledgers: readonly { readonly tier: string; readonly status: string }[],
): boolean {
  const seen = new Set<string>();
  for (const ledger of ledgers) {
    if (seen.has(ledger.tier)) continue;
    seen.add(ledger.tier);
    if (ledger.status === "failed" || ledger.status === "timed_out") {
      return true;
    }
  }
  return false;
}

function computeAuditStatus(input: {
  readonly openBlockingFindings: number;
  readonly hasFailedTierGate: boolean;
  readonly openDebtCount: number;
  readonly totalScenarios: number;
  readonly nonPassScenarios: number;
}): AuditStatus {
  if (input.openBlockingFindings > 0) return "open_blocking_findings";
  if (input.hasFailedTierGate) {
    return "gate_failed";
  }
  if (input.openDebtCount > 0) return "verified_with_debt";
  if (input.totalScenarios === 0 || input.nonPassScenarios > 0) return "unverified_commit";
  return "verified";
}

export function createSessionService(ctx: CoreServiceContext) {
  function init(input: SessionInitInput): SessionRecord {
    const title = input.title.trim();
    const targetBranch = input.targetBranch.trim();
    if (title.length === 0 || targetBranch.length === 0 || input.repoPath.trim().length === 0) {
      throw new BelayServiceError(
        "INVALID_INPUT",
        "repoPath, targetBranch, and title must be non-empty.",
      );
    }
    const now = ctx.clock.nowMs();
    const session: SessionRecord = {
      sessionId: makePrefixedId("ses", ctx.hash),
      repoPath: input.repoPath,
      targetBranch,
      title,
      status: "active",
      baseSha: input.baseSha ?? null,
      checkpointSha: null,
      createdAt: now,
      updatedAt: now,
    };
    ctx.stores.ledger.putSession(session);
    ctx.stores.ledger.appendEvent({
      eventId: makePrefixedId("evt", ctx.hash),
      sessionId: session.sessionId,
      eventType: "session_init",
      payload: { targetBranch, baseSha: session.baseSha },
      nowMs: now,
    });
    return session;
  }

  function status(input: SessionStatusInput): SessionStatusResult {
    const session = requireSession(ctx.stores, input);
    const scenarios = ctx.stores.ledger.listScenarios(session.sessionId);
    const pass = scenarios.filter((s) => s.verdict === "PASS").length;
    const fail = scenarios.filter((s) => s.verdict === "FAIL").length;
    const blocked = scenarios.filter((s) => s.verdict === "BLOCKED").length;
    const findings = ctx.stores.review.listFindings({ sessionId: session.sessionId });
    const openBlockingFindings = findings.filter((f) => isBlockingFinding(f, "P1")).length;
    const allDebts = ctx.stores.ledger.listDebts({
      repoPath: session.repoPath,
      targetBranch: session.targetBranch,
      onlyOpen: true,
    });
    const openDebts = openDebtsForBranch(allDebts, session.repoPath, session.targetBranch);
    const activeRounds = ctx.stores.review.listRounds(session.sessionId, "running");
    const activeWorktrees = ctx.stores.workspace.listWorktrees(session.sessionId, "active");
    const gateLedgers = ctx.stores.workspace.listGateLedgers(session.sessionId);
    const auditStatus = computeAuditStatus({
      openBlockingFindings,
      hasFailedTierGate: hasFailedLatestTierGate(gateLedgers),
      openDebtCount: openDebts.length,
      totalScenarios: scenarios.length,
      nonPassScenarios: fail + blocked,
    });
    return {
      session,
      scenarioCounts: { total: scenarios.length, pass, fail, blocked },
      openBlockingFindings,
      openDebts,
      activeRounds,
      activeWorktrees,
      auditStatus,
    };
  }

  function list(input: SessionListInput = {}): SessionRecord[] {
    return ctx.stores.ledger.listSessions(input.repoPath, input.limit);
  }

  async function finish(input: SessionFinishInput): Promise<SessionFinishResult> {
    const session = requireSession(ctx.stores, input);
    if (input.status === "completed") {
      const scenarios = ctx.stores.ledger.listScenarios(session.sessionId);
      if (scenarios.length === 0) {
        throw new BelayServiceError(
          "SCENARIOS_INCOMPLETE",
          "Cannot complete session: at least one acceptance scenario is required.",
        );
      }
      const incomplete = scenarios.filter((s) => s.verdict !== "PASS");
      if (incomplete.length > 0) {
        const detail = incomplete.map((s) => `${s.scenarioId}=${s.verdict}`).join(", ");
        throw new BelayServiceError(
          "SCENARIOS_INCOMPLETE",
          `Cannot complete session: non-PASS scenario(s): ${detail}.`,
        );
      }
      const runningForComplete = ctx.stores.review.listRounds(session.sessionId, "running");
      if (runningForComplete.length > 0) {
        const detail = runningForComplete.map((r) => r.roundId).join(", ");
        throw new BelayServiceError(
          "REVIEW_ROUND_RUNNING",
          `Cannot complete session while review round(s) are running: ${detail}.`,
        );
      }
      const gateLedgers = ctx.stores.workspace.listGateLedgers(session.sessionId);
      const runningGates = gateLedgers.filter((g) => g.status === "running");
      if (runningGates.length > 0) {
        const detail = runningGates.map((g) => g.ledgerId).join(", ");
        throw new BelayServiceError(
          "GATE_RUNNING",
          `Cannot complete session while gate ledger(s) are running: ${detail}.`,
        );
      }
      if (hasFailedLatestTierGate(gateLedgers)) {
        throw new BelayServiceError(
          "GATE_FAILED",
          "Cannot complete session: latest gate ledger for a tier failed or timed out.",
        );
      }
      const findings = ctx.stores.review.listFindings({ sessionId: session.sessionId });
      const blocking = findings.filter((f) => isBlockingFinding(f, "P1"));
      if (blocking.length > 0) {
        const detail = blocking.map((f) => `${f.severity}:${f.findingKey}(${f.status})`).join(", ");
        throw new BelayServiceError(
          "OPEN_BLOCKING_FINDINGS",
          `Cannot complete session: ${blocking.length} open blocking finding(s): ${detail}.`,
        );
      }
      const debts = ctx.stores.ledger.listDebts({
        repoPath: session.repoPath,
        targetBranch: session.targetBranch,
        onlyOpen: true,
      });
      const openDebts = openDebtsForBranch(debts, session.repoPath, session.targetBranch);
      if (openDebts.length > 0) {
        const detail = openDebts.map((d) => d.debtId).join(", ");
        throw new BelayServiceError(
          "OPEN_BRANCH_DEBT",
          `Cannot complete session: ${openDebts.length} open debt(s) on (${session.repoPath}, ${session.targetBranch}): ${detail}.`,
        );
      }
    }

    const now = ctx.clock.nowMs();
    const warnings: string[] = [];
    const cancelledRoundIds: string[] = [];
    const runningRounds = ctx.stores.review.listRounds(session.sessionId, "running");

    if (runningRounds.length > 0) {
      const needsSnapshotCleanup = runningRounds.some((round) => round.snapshotPath !== null);
      let resolvedHost: Awaited<ReturnType<typeof resolveHost>> | null = null;
      if (needsSnapshotCleanup) {
        try {
          resolvedHost = await resolveHost(ctx.hostRouter, input.hostId);
        } catch (error) {
          warnings.push(
            `Unable to resolve host for snapshot cleanup: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }

      const reason = `session_${input.status}`;
      for (const round of runningRounds) {
        const cancelled = ctx.stores.review.cancelRoundAndSeats(round.roundId, reason, now);
        if (cancelled.roundCancelled) {
          cancelledRoundIds.push(round.roundId);
        }
        if (ctx.verifier !== undefined) {
          for (const actorId of cancelled.actorIds) {
            try {
              await ctx.verifier.stop(actorId);
            } catch (error) {
              warnings.push(
                `Failed to stop review seat actor "${actorId}": ${error instanceof Error ? error.message : String(error)}`,
              );
            }
          }
        }
        if (round.snapshotPath !== null && resolvedHost !== null) {
          try {
            await resolvedHost.host.cleanupReviewSnapshot({
              repoPath: round.repoPath,
              snapshotPath: round.snapshotPath,
              sessionId: round.sessionId,
              roundId: round.roundId,
              deleteRef: true,
            });
          } catch (error) {
            warnings.push(
              `Failed to cleanup snapshot "${round.snapshotPath}": ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
      }
    }

    const activeWorktrees = ctx.stores.workspace.listWorktrees(session.sessionId, "active");
    for (const wt of activeWorktrees) {
      warnings.push(
        `Active uncleaned worktree "${wt.worktreeId}" (${wt.branch}) remains at ${wt.worktreePath}.`,
      );
    }

    ctx.stores.ledger.updateSessionStatus(session.sessionId, input.status, now);
    ctx.stores.ledger.appendEvent({
      eventId: makePrefixedId("evt", ctx.hash),
      sessionId: session.sessionId,
      eventType: "session_finished",
      payload: {
        status: input.status,
        summary: input.summary ?? null,
        cancelledRoundIds,
        warningCount: warnings.length,
      },
      nowMs: now,
    });
    const updated = requireSession(ctx.stores, { sessionId: session.sessionId });
    return { session: updated, cancelledRoundIds, warnings };
  }

  return { init, status, list, finish };
}

export type SessionService = ReturnType<typeof createSessionService>;
