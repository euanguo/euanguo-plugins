import type { MinBlockingSeverity, SessionRecord, SessionStatus } from "../../domain/index.ts";
import { isBlockingFinding, openDebtsForBranch } from "../../kernel/index.ts";
import {
  type CoreServiceContext,
  digestCanonicalTreeContent,
  loadTrustedConfigSafe,
  makePrefixedId,
  requireSession,
  resolveHost,
} from "./context.ts";
import { BelayServiceError, mapHostError } from "./errors.ts";
import { getActiveProtectedViolations, recordProtectedViolation } from "./protected-violation.ts";
import {
  computeAuditStatus,
  hasFailedLatestTierGate,
  inspectLiveSessionStatus,
  type LiveSessionStatusInput,
  type LiveSessionStatusResult,
  parseBreakerState,
  type SessionStatusInput,
  type SessionStatusResult,
} from "./session-live-status.ts";

export interface SessionInitInput {
  readonly repoPath: string;
  readonly targetBranch: string;
  readonly title: string;
  readonly baseSha?: string | null;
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
  readonly minBlockingSeverity?: MinBlockingSeverity;
}

export interface SessionFinishResult {
  readonly session: SessionRecord;
  readonly cancelledRoundIds: readonly string[];
  readonly warnings: readonly string[];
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
      waveBaseSha: input.baseSha ?? null,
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
    const minBlockingSeverity = input.minBlockingSeverity ?? "P1";
    const scenarios = ctx.stores.ledger.listScenarios(session.sessionId);
    const pass = scenarios.filter((s) => s.verdict === "PASS").length;
    const fail = scenarios.filter((s) => s.verdict === "FAIL").length;
    const blocked = scenarios.filter((s) => s.verdict === "BLOCKED").length;
    const findings = ctx.stores.review.listUnresolvedFindings(session.sessionId);
    const openBlockingFindings = findings.filter((f) =>
      isBlockingFinding(f, minBlockingSeverity),
    ).length;
    const allDebts = ctx.stores.ledger.listDebts({
      repoPath: session.repoPath,
      targetBranch: session.targetBranch,
      onlyOpen: true,
    });
    const openDebts = openDebtsForBranch(allDebts, session.repoPath, session.targetBranch);
    const activeRounds = ctx.stores.review.listRounds(session.sessionId, "running");
    const activeWorktrees = ctx.stores.workspace.listWorktrees(session.sessionId, "active");
    const gateLedgers = ctx.stores.workspace.listGateLedgers(session.sessionId);
    const protectedViolations = getActiveProtectedViolations(ctx.stores, session.sessionId);
    // Non-live status is synchronous (no HostPort config read): live callers use
    // `inspectLiveStatus` for policy-accurate required gate tiers and scenario policy.
    const requireAcceptanceScenarios = false;
    const auditStatus = computeAuditStatus({
      protectedViolationCount: protectedViolations.length,
      openBlockingFindings,
      hasFailedTierGate: hasFailedLatestTierGate(gateLedgers),
      staleGateTierCount: 0,
      missingRequiredGateCount: 0,
      staleScenarioCount: 0,
      openDebtCount: openDebts.length,
      totalScenarios: scenarios.length,
      nonPassScenarios: fail + blocked,
      requireAcceptanceScenarios,
    });
    return {
      session,
      scenarioCounts: { total: scenarios.length, pass, stale: 0, fail, blocked },
      staleScenarioIds: [],
      staleGateTiers: [],
      missingRequiredGateTiers: [],
      requireAcceptanceScenarios,
      protectedViolations,
      openBlockingFindings,
      openDebts,
      activeRounds,
      activeWorktrees,
      breaker: parseBreakerState(ctx, session.sessionId),
      auditStatus,
    };
  }

  function inspectLiveStatus(input: LiveSessionStatusInput): Promise<LiveSessionStatusResult> {
    return inspectLiveSessionStatus(ctx, input);
  }

  function list(input: SessionListInput = {}): SessionRecord[] {
    return ctx.stores.ledger.listSessions(input.repoPath, input.limit);
  }

  async function finish(input: SessionFinishInput): Promise<SessionFinishResult> {
    const session = requireSession(ctx.stores, input);
    if (input.status === "completed") {
      const live = await inspectLiveSessionStatus(ctx, {
        sessionId: session.sessionId,
        ...(input.hostId !== undefined ? { hostId: input.hostId } : {}),
        ...(input.minBlockingSeverity !== undefined
          ? { minBlockingSeverity: input.minBlockingSeverity }
          : {}),
      });
      const { host } = await resolveHost(ctx.hostRouter, input.hostId);
      let finishFp: Awaited<ReturnType<typeof host.captureFingerprint>>;
      try {
        finishFp = await host.captureFingerprint({ repoPath: session.repoPath });
      } catch (error) {
        throw mapHostError(error);
      }
      const finishTreeDigest = digestCanonicalTreeContent(ctx.hash, finishFp);
      const recordFinishViolation = (paths: readonly string[]): void => {
        recordProtectedViolation(ctx, {
          sessionId: session.sessionId,
          repoPath: session.repoPath,
          headSha: finishFp.headSha,
          treeContentDigest: finishTreeDigest,
          paths,
          source: "finish",
        });
      };
      const trustedLoad = await loadTrustedConfigSafe(host, {
        repoPath: session.repoPath,
        baseRef: session.baseSha ?? finishFp.headSha,
      });
      if (trustedLoad.kind === "error") {
        recordFinishViolation([".belay/config.json"]);
        const detail =
          trustedLoad.error instanceof Error
            ? trustedLoad.error.message
            : String(trustedLoad.error);
        throw new BelayServiceError(
          "PROTECTED_VIOLATION",
          `Cannot complete session: trusted .belay/config.json is unreadable (${detail}).`,
        );
      }
      if (trustedLoad.kind === "ok") {
        if (trustedLoad.trusted.dirty) {
          recordFinishViolation([".belay/config.json"]);
          throw new BelayServiceError(
            "PROTECTED_VIOLATION",
            "Cannot complete session: .belay/config.json is dirty or modified.",
          );
        }
        let mainAudit: Awaited<ReturnType<typeof host.evaluateAntiGoodhart>>;
        try {
          mainAudit = await host.evaluateAntiGoodhart({
            repoPath: session.repoPath,
            baseRef: session.baseSha,
            config: trustedLoad.trusted.config,
          });
        } catch (error) {
          throw mapHostError(error);
        }
        const protectedPaths = mainAudit.findings
          .filter((finding) => finding.ruleId === "protected_path")
          .map((finding) => finding.path);
        if (protectedPaths.length > 0) {
          recordFinishViolation(protectedPaths);
          throw new BelayServiceError(
            "PROTECTED_VIOLATION",
            `Cannot complete session: active protected path violation(s): ${protectedPaths.slice(0, 8).join(", ")}.`,
          );
        }
      }
      const scenarios = ctx.stores.ledger.listScenarios(session.sessionId);
      if (scenarios.length === 0 && live.requireAcceptanceScenarios) {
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
      if (live.activeRounds.length > 0) {
        const detail = live.activeRounds.map((r) => r.roundId).join(", ");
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
      if (live.protectedViolations.length > 0) {
        throw new BelayServiceError(
          "PROTECTED_VIOLATION",
          `Cannot complete session: active protected path violation(s): ${live.protectedViolations.slice(0, 8).join(", ")}.`,
        );
      }
      if (live.openBlockingFindings > 0) {
        const findings = ctx.stores.review.listUnresolvedFindings(session.sessionId);
        const blocking = findings.filter((f) =>
          isBlockingFinding(f, live.effectiveMinBlockingSeverity),
        );
        const detail = blocking.map((f) => `${f.severity}:${f.findingKey}(${f.status})`).join(", ");
        throw new BelayServiceError(
          "OPEN_BLOCKING_FINDINGS",
          `Cannot complete session: ${blocking.length} open blocking finding(s): ${detail}.`,
        );
      }
      if (hasFailedLatestTierGate(gateLedgers)) {
        throw new BelayServiceError(
          "GATE_FAILED",
          "Cannot complete session: latest gate ledger for a tier failed or timed out.",
        );
      }
      if (live.staleGateTiers.length > 0) {
        throw new BelayServiceError(
          "STALE_GATE",
          `Cannot complete session: latest passed gate ledger(s) are stale for tier(s): ${live.staleGateTiers.join(", ")}.`,
        );
      }
      if (live.missingRequiredGateTiers.length > 0) {
        throw new BelayServiceError(
          "STALE_GATE",
          `Cannot complete session: required finish gate tier(s) not passed on current tree: ${live.missingRequiredGateTiers.join(", ")}.`,
        );
      }
      if (live.staleScenarioIds.length > 0) {
        throw new BelayServiceError(
          "STALE_SCENARIO_RECEIPT",
          `Cannot complete session: PASS scenario receipt(s) are stale for: ${live.staleScenarioIds.join(", ")}.`,
        );
      }
      if (live.openDebts.length > 0) {
        const detail = live.openDebts.map((d) => d.debtId).join(", ");
        throw new BelayServiceError(
          "OPEN_BRANCH_DEBT",
          `Cannot complete session: ${live.openDebts.length} open debt(s) on (${session.repoPath}, ${session.targetBranch}): ${detail}.`,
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

  return { init, status, inspectLiveStatus, list, finish };
}

export type SessionService = ReturnType<typeof createSessionService>;
