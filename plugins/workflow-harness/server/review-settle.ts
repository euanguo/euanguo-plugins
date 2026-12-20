import { reduceReviewVerdict } from "../kernel/finding-reducer.ts";
import type { ReviewRoundRecord } from "../lib/domain-types.ts";
import type { ClockPort, LoggerPort, ReviewThreadPort } from "./ports.ts";
import { liveSeatsOf, maybeSpillReviewReport } from "./review-helpers.ts";
import type { WorkflowSqliteStore } from "./store-sqlite.ts";

/** Settles a review round once all live seats are done and sends ONE wakeup. */

export function createReviewSettler(deps: {
  readonly store: WorkflowSqliteStore;
  readonly threads: ReviewThreadPort;
  readonly sessions: { recordEvent(sessionId: string, eventType: string, actor: string, payload: Readonly<Record<string, unknown>>): void };
  readonly clock: ClockPort;
  readonly logger: LoggerPort;
  readonly getDataDir: () => string;
  readonly notify: (sessionId?: string | null) => void;
  readonly clearTimer: (roundId: string) => void;
}) {
  return async function trySettleRound(roundId: string): Promise<ReviewRoundRecord | null> {
    const round = deps.store.getReviewRound(roundId);
    if (!round || round.status !== "running") return round;
    const live = liveSeatsOf(round);
    if (live.some((seat) => seat.status === "pending" || seat.status === "running")) {
      return round;
    }
    deps.clearTimer(roundId);

    const now = deps.clock.nowMs();
    const allSubmitted = live.length > 0 && live.every((seat) => seat.status === "submitted" && seat.verdict !== null);
    let finalStatus: ReviewRoundRecord["status"] = "incomplete";
    let summary = "";
    let reportPayload: unknown = null;

    if (!allSubmitted) {
      // Fail-closed: missing or failed live seats NEVER silently pass with 0 findings.
      finalStatus = "incomplete";
      const missing = live.filter((s) => s.status !== "submitted").map((s) => `${s.seatKey}(${s.status})`);
      summary = `Incomplete review round: ${missing.join(", ")}`;
      reportPayload = { roundId, status: finalStatus, summary, seats: live };
    } else {
      const reduced = reduceReviewVerdict({
        existing: deps.store.listFindings(round.sessionId),
        verdicts: live.map((seat) => ({ seatKey: seat.seatKey, verdict: seat.verdict! })),
        minBlockingSeverity: round.minBlockingSeverity,
        now,
      });
      for (const finding of reduced.upserts) {
        deps.store.putFinding(round.sessionId, finding);
      }
      finalStatus = reduced.effectivePassed ? "passed" : "failed";
      const reasonCounts = new Map<string, number>();
      for (const rejected of reduced.rejectedClosures) {
        reasonCounts.set(rejected.reason, (reasonCounts.get(rejected.reason) ?? 0) + 1);
      }
      const reasons = [...reasonCounts.entries()].map(([reason, count]) => `${reason}:${count}`).join(",");
      summary = `${finalStatus}: open P0=${reduced.openP0} P1=${reduced.openP1} P2=${reduced.openP2} P3=${reduced.openP3}` +
        (reduced.rejectedClosures.length ? ` | rejected_closures=${reduced.rejectedClosures.length}${reasons ? ` (${reasons})` : ""}` : "");
      reportPayload = { roundId, status: finalStatus, summary, reduced, seats: live };
    }

    const spillPath = maybeSpillReviewReport(reportPayload, deps.getDataDir(), roundId);

    deps.store.putReviewRound({
      id: round.id, sessionId: round.sessionId, status: finalStatus, diffBaseRef: round.diffBaseRef,
      repoPath: round.repoPath, profileId: round.profileId, heterogeneity: round.heterogeneity,
      skillNames: round.skillNames, minBlockingSeverity: round.minBlockingSeverity,
      beforeFingerprint: round.beforeFingerprint, readonlyDigest: round.readonlyDigest,
      summary, spillPath, notified: true, createdAt: round.createdAt, finishedAt: now,
    });
    deps.sessions.recordEvent(round.sessionId, "review_settled", "host", {
      roundId: round.id, status: finalStatus, summary,
    });
    deps.notify(round.sessionId);

    const session = deps.store.getSession(round.sessionId);
    if (session?.originThreadId && !round.notified) {
      const seatRows = live.map((s) => `  ${s.seatKey} | ${s.status} | ${s.vendorFamily ?? "-"} | ${s.model ?? "-"}`);
      const wakeup = [
        `[wh_review] ${round.id} status=${finalStatus}`,
        summary,
        `seats[${live.length}]{seat,status,vendor,model}:`,
        ...seatRows,
        ...(spillPath ? [`report: ${spillPath}`] : []),
        `next: wh_review(action="findings", sessionId="${session.sessionId}")`,
      ].join("\n");
      await deps.threads.send(session.originThreadId, wakeup).catch((error) => {
        deps.logger.warn("failed to send review wakeup", { roundId: round.id, error: String(error) });
      });
    }
    return deps.store.getReviewRound(round.id);
  };
}
