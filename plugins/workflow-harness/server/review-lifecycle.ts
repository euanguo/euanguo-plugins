import type { LoggerPort } from "./ports.ts";
import type { WorkflowSqliteStore } from "./store-sqlite.ts";
/** Non-reentrant per-round queue, per-seat deadline math, and persistent timers. */
export const MIN_CASCADE_WINDOW_MS = 2 * 60_000;
export const DEFAULT_SEAT_SPAWN_STAGGER_MS = 1_500;
export function delayMs(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    (timer as { unref?: () => void }).unref?.();
  });
}
export interface KeyedSerialQueue {
  runExclusive<T>(key: string, task: () => Promise<T>): Promise<T>;
}
export function createKeyedSerialQueue(): KeyedSerialQueue {
  const tails = new Map<string, Promise<unknown>>();
  return {
    runExclusive<T>(key: string, task: () => Promise<T>): Promise<T> {
      const next = (tails.get(key) ?? Promise.resolve()).catch(() => undefined).then(task);
      tails.set(key, next);
      void next.finally(() => { if (tails.get(key) === next) tails.delete(key); }).catch(() => undefined);
      return next;
    },
  };
}
export interface SeatDeadlinePlan {
  readonly softTimeoutMin: number | null;
  readonly hardTimeoutMin: number;
  readonly softDeadlineAt: number | null;
  readonly hardDeadlineAt: number;
}
const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));
/** Clamp soft/hard minutes so `soft < hard` always holds (or soft is skipped at 1 min). */
export function planSeatDeadlines(input: {
  readonly now: number; readonly maxActiveDurationMin: number;
  readonly requestedSoftMin?: number | null | undefined; readonly requestedHardMin?: number | null | undefined;
  readonly roundHardCapAt: number | null; readonly softTimeoutMsFor?: ((minutes: number) => number) | undefined;
}): SeatDeadlinePlan {
  const maxMin = Math.max(1, Math.floor(input.maxActiveDurationMin));
  const cap = input.roundHardCapAt;
  if (maxMin === 1) {
    const hardDeadlineAt = cap === null ? input.now + 60_000 : Math.min(input.now + 60_000, cap);
    return { softTimeoutMin: null, hardTimeoutMin: 1, softDeadlineAt: null, hardDeadlineAt };
  }
  const soft = clamp(input.requestedSoftMin ?? 12, 1, maxMin - 1);
  const hard = clamp(input.requestedHardMin ?? Math.min(maxMin, soft + 6), soft + 1, maxMin);
  const softOffset = input.softTimeoutMsFor ? input.softTimeoutMsFor(soft) : soft * 60_000;
  const hardDeadlineAt = cap === null ? input.now + hard * 60_000 : Math.min(input.now + hard * 60_000, cap);
  let softDeadlineAt: number | null = input.now + softOffset;
  if (cap !== null) softDeadlineAt = Math.min(softDeadlineAt, cap - 1);
  if (softDeadlineAt >= hardDeadlineAt) softDeadlineAt = hardDeadlineAt > input.now ? hardDeadlineAt - 1 : null;
  return { softTimeoutMin: soft, hardTimeoutMin: hard, softDeadlineAt, hardDeadlineAt };
}
export interface ReviewTimerManager {
  arm(roundId: string, seatId: string, softAt: number | null, hardAt: number | null, nudgedAt: number | null): void;
  clearSeat(seatId: string): void;
  clearRound(roundId: string): void;
  rearmRound(roundId: string): void;
  dispose(): void;
}
export function createReviewTimerManager(deps: {
  readonly store: WorkflowSqliteStore; readonly logger: LoggerPort;
  readonly nowMs?: () => number;
  readonly onSoft: (roundId: string, seatId: string) => Promise<void> | void;
  readonly onHard: (roundId: string, seatId: string) => Promise<void> | void;
}): ReviewTimerManager {
  const nowOf = deps.nowMs ?? Date.now;
  const entries = new Map<string, { roundId: string; timers: ReturnType<typeof setTimeout>[] }>();
  const clearSeat = (seatId: string): void => {
    const entry = entries.get(seatId);
    if (!entry) return;
    for (const timer of entry.timers) clearTimeout(timer);
    entries.delete(seatId);
  };
  const clearRound = (roundId: string): void => {
    for (const [seatId, entry] of [...entries]) if (entry.roundId === roundId) clearSeat(seatId);
  };
  const arm = (roundId: string, seatId: string, softAt: number | null, hardAt: number | null, nudgedAt: number | null): void => {
    clearSeat(seatId);
    const timers: ReturnType<typeof setTimeout>[] = [];
    const schedule = (at: number | null, task: () => Promise<void> | void): void => {
      if (at === null) return;
      const timer = setTimeout(() => {
        void Promise.resolve(task()).catch((error: unknown) => {
          deps.logger.warn("review timer handler failed", { roundId, seatId, error: String(error) });
        });
      }, Math.max(0, at - nowOf()));
      (timer as { unref?: () => void }).unref?.();
      timers.push(timer);
    };
    if (nudgedAt === null) schedule(softAt, () => deps.onSoft(roundId, seatId));
    schedule(hardAt, () => deps.onHard(roundId, seatId));
    if (timers.length > 0) entries.set(seatId, { roundId, timers });
  };
  return {
    arm, clearSeat, clearRound,
    rearmRound(roundId: string): void {
      clearRound(roundId);
      const round = deps.store.getReviewRound(roundId);
      if (!round || round.status !== "running") return;
      for (const seat of round.seats) {
        if (seat.status !== "running") continue;
        arm(roundId, seat.id, seat.softDeadlineAt ?? null, seat.hardDeadlineAt ?? null, seat.nudgedAt ?? null);
      }
    },
    dispose(): void { for (const seatId of [...entries.keys()]) clearSeat(seatId); },
  };
}
