import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { BelayStores, SessionService } from "../belay-core/core/index.ts";
import type { ClockPort, LoggerPort } from "../belay-core/ports/index.ts";
import type { EffectiveBelayPolicy } from "../lib/bb-policy.ts";
import type { BbMetaStore } from "./bb-sqlite-adapter.ts";
import { logLifecycleOrTransientWarning } from "./review-env-cleanup.ts";

const DEFAULT_MIN_ATTENTION_INTERVAL_MS = 5_000;
const MAX_LAST_CHECKED_ENTRIES = 500;

/**
 * BB-specific `thread.idle` reaction for the *main* (non-review-seat) thread: a soft, purely
 * advisory Cockpit attention badge. Never blocks, never mutates session state, and never runs for
 * an active review seat (that path belongs to `RuntimeReviewCoordinator`).
 */
export function createMainThreadAttention(
  deps: {
    readonly bb: BbPluginApi;
    readonly stores: BelayStores;
    readonly metaStore: BbMetaStore;
    readonly sessions: SessionService;
    readonly clock: ClockPort;
    readonly logger: LoggerPort;
    readonly getEffectivePolicy: (projectId?: string | null) => EffectiveBelayPolicy;
    readonly minIntervalMs?: number;
  },
) {
  const { bb, stores, metaStore, sessions, clock, logger, getEffectivePolicy } = deps;
  const minIntervalMs = deps.minIntervalMs ?? DEFAULT_MIN_ATTENTION_INTERVAL_MS;
  const inFlight = new Set<string>();
  const lastCheckedAt = new Map<string, number>();

  return async function publishMainThreadAttention(threadId: string): Promise<void> {
    if (inFlight.has(threadId)) return;
    const now = clock.nowMs();
    const prev = lastCheckedAt.get(threadId);
    if (prev !== undefined && now - prev < minIntervalMs) return;

    const activeSession = stores.ledger
      .listActiveSessions()
      .find((session) => metaStore.getSessionMeta(session.sessionId)?.originThreadId === threadId);
    if (!activeSession) return;
    inFlight.add(threadId);
    lastCheckedAt.delete(threadId);
    lastCheckedAt.set(threadId, now);
    if (lastCheckedAt.size > MAX_LAST_CHECKED_ENTRIES) {
      for (const [id, checkedAt] of lastCheckedAt.entries()) {
        if (now - checkedAt >= minIntervalMs) {
          lastCheckedAt.delete(id);
        }
      }
      while (lastCheckedAt.size > MAX_LAST_CHECKED_ENTRIES) {
        const oldest = lastCheckedAt.keys().next().value;
        if (oldest === undefined) break;
        lastCheckedAt.delete(oldest);
      }
    }
    const meta = metaStore.getSessionMeta(activeSession.sessionId);
    const policy = getEffectivePolicy(meta?.projectId);
    try {
      const live = await sessions.inspectLiveStatus({
        sessionId: activeSession.sessionId,
        ...(meta?.hostId ? { hostId: meta.hostId } : {}),
        minBlockingSeverity: policy.minBlockingSeverity,
      });
      const reasons: string[] = [];
      if (
        live.auditStatus === "stale_gate" ||
        live.staleGateTiers.length > 0 ||
        live.missingRequiredGateTiers.length > 0
      ) {
        reasons.push("stale_gate");
      }
      if (live.auditStatus === "protected_violation" || live.protectedViolations.length > 0) {
        reasons.push("protected_violation");
      }
      const hasOpenP0 = stores.review
        .listFindings({ sessionId: activeSession.sessionId })
        .some(
          (finding) =>
            finding.severity === "P0" &&
            (finding.status === "open" ||
              finding.status === "disputed" ||
              finding.status === "disproved_candidate"),
        );
      if (hasOpenP0) reasons.push("open_p0");
      if (reasons.length === 0) return;
      bb.realtime?.publish("belay", {
        kind: "attention",
        sessionId: activeSession.sessionId,
        auditStatus: live.auditStatus,
        reasons,
        at: clock.nowMs(),
      });
    } catch (error) {
      logLifecycleOrTransientWarning(
        logger,
        "attention:idle-check",
        "belay main-thread idle attention check skipped",
        "belay main-thread idle attention check failed",
        { error: error instanceof Error ? error.message : String(error) },
        error,
      );
    } finally {
      inFlight.delete(threadId);
    }
  };
}
