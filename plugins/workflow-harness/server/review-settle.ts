import { reduceReviewVerdict, type SeatVerdict } from "../kernel/finding-reducer.ts";
import type { FindingState, ReviewRoundRecord } from "../lib/domain-types.ts";
import type { ClockPort, LoggerPort, ReviewThreadPort, WorkflowHostPort } from "./ports.ts";
import { liveSeatsOf, maybeSpillReviewReport, roundWrite } from "./review-helpers.ts";
import { cleanupRoundSnapshot } from "./review-snapshot.ts";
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
  readonly clearRoundTimer: (roundId: string) => void;
  readonly getHostForSession: (sessionId: string) => Promise<WorkflowHostPort | null>;
}) {
  return async function trySettleRoundLocked(roundId: string): Promise<ReviewRoundRecord | null> {
    const round = deps.store.getReviewRound(roundId);
    if (!round || round.status !== "running") return round;
    const live = liveSeatsOf(round);
    if (live.some((seat) => seat.status === "pending" || seat.status === "running")) return round;
    deps.clearRoundTimer(roundId);
    const now = deps.clock.nowMs();
    const session = deps.store.getSession(round.sessionId);
    const host = await deps.getHostForSession(round.sessionId).catch(() => null);
    const allSubmitted = live.length > 0 && live.every((seat) => seat.status === "submitted" && seat.verdict !== null);
    let finalStatus: ReviewRoundRecord["status"] = "incomplete";
    let summary = "";
    let reportPayload: unknown = null;
    if (!allSubmitted) {
      finalStatus = "incomplete";
      const missing = live.filter((seat) => seat.status !== "submitted").map((seat) => `${seat.seatKey}(${seat.status})`);
      summary = `Incomplete review round: ${missing.join(", ")}`;
      reportPayload = { roundId, status: finalStatus, summary, seats: live };
    } else {
      const existing = deps.store.listFindings(round.sessionId);
      const anchorRepoPath = round.snapshotPath ?? round.repoPath ?? session?.repoPath ?? "";
      const locations = new Map<string, { readonly file: string; readonly line: number }>();
      for (const finding of existing) {
        if (!finding.symbolAnchor && finding.file && finding.line) {
          locations.set(`${finding.file}:${finding.line}`, { file: finding.file, line: finding.line });
        }
      }
      for (const seat of live) {
        for (const finding of seat.verdict?.findings ?? []) {
          if (!finding.symbolAnchor && finding.file && finding.line) {
            locations.set(`${finding.file}:${finding.line}`, { file: finding.file, line: finding.line });
          }
        }
      }
      let anchors: Record<string, string | null> = {};
      if (host && anchorRepoPath && locations.size > 0) {
        anchors = await host.extractSymbolAnchors({
          repoPath: anchorRepoPath,
          locations: [...locations.values()],
        }).then((result) => result.anchors).catch(() => ({}));
      }
      const existingWithAnchors: FindingState[] = existing.map((finding) => {
        if (finding.symbolAnchor || !finding.file || !finding.line) return finding;
        const anchor = anchors[`${finding.file}:${finding.line}`] ?? null;
        if (!anchor) return finding;
        const updated: FindingState = { ...finding, symbolAnchor: anchor };
        deps.store.putFinding(round.sessionId, updated);
        return updated;
      });
      const verdicts: SeatVerdict[] = [];
      for (const seat of live) {
        const verdict = seat.verdict;
        if (!verdict) continue;
        verdicts.push({
          seatKey: seat.seatKey,
          verdict: {
            ...verdict,
            findings: verdict.findings.map((finding) => {
              if (finding.symbolAnchor || !finding.file || !finding.line) return finding;
              const anchor = anchors[`${finding.file}:${finding.line}`] ?? null;
              return anchor ? { ...finding, symbolAnchor: anchor } : finding;
            }),
          },
        });
      }
      const reduced = reduceReviewVerdict({
        existing: existingWithAnchors,
        verdicts,
        minBlockingSeverity: round.minBlockingSeverity,
        now,
      });
      for (const finding of reduced.upserts) deps.store.putFinding(round.sessionId, finding);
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
      ...roundWrite(round), status: finalStatus, summary, spillPath, notified: true, finishedAt: now,
    });
    if (host && session) await cleanupRoundSnapshot({ host, logger: deps.logger, session, round });
    deps.sessions.recordEvent(round.sessionId, "review_settled", "host", {
      roundId: round.id, status: finalStatus, summary,
    });
    deps.notify(round.sessionId);
    if (session?.originThreadId && !round.notified) {
      const seatRows = live.map((seat) => `  ${seat.seatKey} | ${seat.status} | ${seat.vendorFamily ?? "-"} | ${seat.model ?? "-"}`);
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
