/**
 * Per-captain debounced wake coalescer with atomic claim/release/deliver,
 * `inFlight` + `dirty` mutex, `finally` re-arm, exponential backoff on
 * transient send failures (excluded from circuit breaker counts), and
 * non-interactive `unsettleForWake` before `threads.send`.
 */

import { randomUUID } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  CAPTAIN_BACKOFF_MAX_ATTEMPTS,
  CAPTAIN_CLAIM_STALE_MS,
  computeWakeBackoffMs,
  computeWakeDelayMs,
  type CaptainInboxKind,
} from "../../lib/domain/captain.ts";
import { formatCaptainInboxBatchPrompt } from "../../lib/domain/captain-tools.ts";
import { errorMessage } from "../../lib/domain/rpc-error.ts";
import type { CaptainSettingsStore } from "../../lib/stores/captain-settings-store.ts";
import type { CaptainStore } from "../../lib/stores/captain-store.ts";
import type { StoredLifecycleRow } from "../lifecycle-service.ts";
import { evaluateCircuitBreaker, isBlockedByUserStop } from "./guards.ts";

interface CaptainWakeState {
  timer: ReturnType<typeof setTimeout> | null;
  backoffTimer: ReturnType<typeof setTimeout> | null;
  nextDueAt: number | null;
  inFlight: boolean;
  dirty: boolean;
  backoffAttempts: number;
  canceled: boolean;
}

export interface CaptainWakeLifecyclePort {
  readOne(threadId: string): StoredLifecycleRow | undefined;
  unsettleForWake(threadId: string): Promise<{
    readonly ok: boolean;
    readonly unarchived: boolean;
    readonly message: string | null;
  }>;
}

export interface CaptainWakeCoalescer {
  schedule(captainThreadId: string, kinds?: readonly CaptainInboxKind[]): void;
  flushNow(captainThreadId: string): Promise<void>;
  cancel(captainThreadId: string): void;
  cancelAll(): void;
  dispose(): void;
}

export function createCaptainWakeCoalescer(input: {
  readonly bb: BbPluginApi;
  readonly store: CaptainStore;
  readonly settingsStore: CaptainSettingsStore;
  readonly lifecycle: CaptainWakeLifecyclePort;
  readonly onStateChange?: () => void;
  readonly now?: () => number;
}): CaptainWakeCoalescer {
  const { bb, store, settingsStore, lifecycle, onStateChange } = input;
  const now = input.now ?? (() => Date.now());
  const states = new Map<string, CaptainWakeState>();
  let disposed = false;

  const ensureState = (captainThreadId: string): CaptainWakeState => {
    let state = states.get(captainThreadId);
    if (state === undefined) {
      state = {
        timer: null,
        backoffTimer: null,
        nextDueAt: null,
        inFlight: false,
        dirty: false,
        backoffAttempts: 0,
        canceled: false,
      };
      states.set(captainThreadId, state);
    }
    return state;
  };

  const clearTimers = (state: CaptainWakeState): void => {
    if (state.timer !== null) {
      clearTimeout(state.timer);
      state.timer = null;
    }
    state.nextDueAt = null;
    if (state.backoffTimer !== null) {
      clearTimeout(state.backoffTimer);
      state.backoffTimer = null;
    }
  };

  const armTimer = (captainThreadId: string, delayMs: number): void => {
    const state = ensureState(captainThreadId);
    if (disposed || state.canceled) return;
    const dueAt = now() + delayMs;
    if (state.timer !== null && state.nextDueAt !== null && state.nextDueAt <= dueAt) {
      return;
    }
    if (state.timer !== null) {
      clearTimeout(state.timer);
      state.timer = null;
    }
    state.nextDueAt = dueAt;
    state.timer = setTimeout(() => {
      state.timer = null;
      state.nextDueAt = null;
      void flushNow(captainThreadId);
    }, delayMs);
  };

  const scheduleBackoff = (captainThreadId: string, state: CaptainWakeState): void => {
    if (disposed || state.canceled) return;
    if (state.backoffAttempts >= CAPTAIN_BACKOFF_MAX_ATTEMPTS) return;
    const delayMs = computeWakeBackoffMs(state.backoffAttempts);
    if (state.backoffTimer !== null) {
      clearTimeout(state.backoffTimer);
    }
    state.backoffTimer = setTimeout(() => {
      state.backoffTimer = null;
      void flushNow(captainThreadId);
    }, delayMs);
  };

  const schedule = (
    captainThreadId: string,
    kinds: readonly CaptainInboxKind[] = ["settled"],
  ): void => {
    if (disposed) return;
    const settings = settingsStore.current();
    if (!settings.enabled || settings.wakeMode === "manual") return;
    const captain = store.getCaptain(captainThreadId);
    if (captain === undefined || captain.state !== "active") return;
    if (isBlockedByUserStop(captain)) return;

    const state = ensureState(captainThreadId);
    state.canceled = false;
    if (state.inFlight) {
      state.dirty = true;
      return;
    }
    const delayMs = computeWakeDelayMs(kinds, settings);
    armTimer(captainThreadId, delayMs);
  };

  const flushNow = async (captainThreadId: string): Promise<void> => {
    if (disposed) return;
    const settings = settingsStore.current();
    if (!settings.enabled) return;

    const state = ensureState(captainThreadId);
    if (state.inFlight) {
      state.dirty = true;
      return;
    }
    if (state.timer !== null) {
      clearTimeout(state.timer);
      state.timer = null;
      state.nextDueAt = null;
    }

    state.inFlight = true;
    state.dirty = false;
    state.canceled = false;

    try {
      const captain = store.getCaptain(captainThreadId);
      if (captain === undefined || captain.state === "demoted") return;
      if (isBlockedByUserStop(captain)) {
        store.appendWakeLog({
          captainThreadId,
          batchSize: 0,
          triggeredAt: now(),
          outcome: "skipped_stopped",
          detail: captain.pausedReason ?? "user_stopped",
        });
        return;
      }
      if (captain.state === "paused") {
        store.appendWakeLog({
          captainThreadId,
          batchSize: 0,
          triggeredAt: now(),
          outcome: "skipped_paused",
          detail: captain.pausedReason ?? "paused",
        });
        return;
      }

      const timestamp = now();
      const breaker = evaluateCircuitBreaker({ store, captain, settings, now: timestamp });
      if (!breaker.allowed) {
        store.appendWakeLog({
          captainThreadId,
          batchSize: 0,
          triggeredAt: timestamp,
          outcome: "tripped_breaker",
          detail: `${breaker.wakeCount}/${settings.breakerMaxWakes} wakes within ${settings.breakerWindowMs}ms`,
        });
        onStateChange?.();
        return;
      }

      const claimToken = randomUUID();
      const claimed = store.claimPending(
        captainThreadId,
        claimToken,
        timestamp,
        timestamp - CAPTAIN_CLAIM_STALE_MS,
      );
      if (claimed.length === 0) return;

      const settledRow = lifecycle.readOne(captainThreadId);
      if (settledRow?.settledAt != null) {
        const wakeResult = await lifecycle.unsettleForWake(captainThreadId);
        if (!wakeResult.ok || !wakeResult.unarchived) {
          store.releaseClaim(claimToken);
          state.backoffAttempts += 1;
          store.appendWakeLog({
            captainThreadId,
            batchSize: claimed.length,
            triggeredAt: now(),
            outcome: "error",
            detail: `unsettle failed: ${wakeResult.message ?? "unknown"}`,
          });
          scheduleBackoff(captainThreadId, state);
          onStateChange?.();
          return;
        }
      }

      const activeCrewCount = store.listMembers(captainThreadId, ["active"]).length;
      const prompt = formatCaptainInboxBatchPrompt({
        captain,
        events: claimed,
        activeCrewCount,
      });

      try {
        const result = await bb.sdk.threads.send({
          threadId: captainThreadId,
          mode: "auto",
          input: [{ type: "text", text: prompt, mentions: [] }],
        });
        state.backoffAttempts = 0;
        const deliveredAt = now();
        store.markDelivered(claimToken, deliveredAt);
        const delivery = result.delivery === "queued" ? "queued" : "sent";
        const detail =
          result.delivery === "queued"
            ? `delivery=queued id=${result.queuedMessage.id}`
            : `delivery=sent seq=${result.messageSequence ?? "null"}`;
        store.appendWakeLog({
          captainThreadId,
          batchSize: claimed.length,
          triggeredAt: deliveredAt,
          outcome: delivery,
          detail,
        });
        onStateChange?.();
      } catch (error) {
        store.releaseClaim(claimToken);
        state.backoffAttempts += 1;
        store.appendWakeLog({
          captainThreadId,
          batchSize: claimed.length,
          triggeredAt: now(),
          outcome: "error",
          detail: errorMessage(error, "threads.send failed"),
        });
        scheduleBackoff(captainThreadId, state);
        onStateChange?.();
      }
    } finally {
      state.inFlight = false;
      const latestSettings = settingsStore.current();
      const latestCaptain = store.getCaptain(captainThreadId);
      if (
        !disposed &&
        !state.canceled &&
        state.backoffTimer === null &&
        latestSettings.enabled &&
        latestSettings.wakeMode !== "manual" &&
        latestCaptain?.state === "active" &&
        !isBlockedByUserStop(latestCaptain)
      ) {
        const remaining = store.countUndelivered(captainThreadId);
        if (state.dirty || remaining > 0) {
          state.dirty = false;
          const pendingKinds = store
            .listInbox(captainThreadId, { onlyUndelivered: true, limit: 20 })
            .map((entry) => entry.kind);
          armTimer(
            captainThreadId,
            computeWakeDelayMs(pendingKinds.length > 0 ? pendingKinds : ["settled"], latestSettings),
          );
        }
      }
    }
  };

  const cancel = (captainThreadId: string): void => {
    const state = states.get(captainThreadId);
    if (state === undefined) return;
    state.canceled = true;
    state.dirty = false;
    state.backoffAttempts = 0;
    clearTimers(state);
  };

  const cancelAll = (): void => {
    for (const captainThreadId of states.keys()) {
      cancel(captainThreadId);
    }
  };

  const dispose = (): void => {
    disposed = true;
    cancelAll();
  };

  return { schedule, flushNow, cancel, cancelAll, dispose };
}
