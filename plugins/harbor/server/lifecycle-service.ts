import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type Database from "better-sqlite3";

import { mapConcurrent } from "../lib/domain/concurrent.ts";
import {
  parkedFromRow,
  parseArchivedThreadIds,
  rowFromParked,
} from "../lib/domain/lifecycle.ts";
import { SIDEBAR_CHANNEL } from "../lib/realtime-channels.ts";
import {
  UNARCHIVE_RETRY_RENDERER_ID,
  UNARCHIVE_RETRY_TIMEOUT_MS,
  unarchiveRetryApproved,
  unarchiveRetryPayload,
} from "../lib/domain/unarchive-retry.ts";

export interface StoredLifecycleRow {
  threadId: string;
  settledAt: number | null;
  snoozedUntil: number | null;
  snoozedAt: number | null;
  archivedThreadIds: string[];
}

interface LifecycleDbRow {
  thread_id: string;
  settled_at: number | null;
  snoozed_until: number | null;
  snoozed_at: number | null;
  archived_thread_ids: string | null;
}

export function createLifecycleService(input: {
  readonly bb: BbPluginApi;
  readonly db: Database.Database;
}) {
  const { bb, db } = input;
  const inFlightSettles = new Set<string>();

  const readAll = (): StoredLifecycleRow[] =>
    (
      db
        .prepare(
          `SELECT thread_id, settled_at, snoozed_until, snoozed_at,
                  archived_thread_ids
             FROM thread_lifecycle`,
        )
        .all() as LifecycleDbRow[]
    ).map(toStoredRow);

  const readOne = (threadId: string): StoredLifecycleRow | undefined => {
    const row = db
      .prepare(
        `SELECT thread_id, settled_at, snoozed_until, snoozed_at,
                archived_thread_ids
           FROM thread_lifecycle
          WHERE thread_id = ?`,
      )
      .get(threadId) as LifecycleDbRow | undefined;
    return row === undefined ? undefined : toStoredRow(row);
  };

  const publishLifecycle = (threadId?: string): void => {
    bb.realtime.publish(
      SIDEBAR_CHANNEL,
      threadId === undefined ? { scopes: ["lifecycle"] } : { scopes: ["lifecycle"], threadId },
    );
    bb.rpc?.experimental_invalidate?.(["lifecycle"]);
  };

  const write = (row: StoredLifecycleRow, options?: { readonly publish?: boolean }): void => {
    // A parked row is either settled or snoozed, never both. This is the one
    // writer, so the columns below are normalized before they touch SQLite.
    const parked = parkedFromRow(row);
    const normalized = rowFromParked(row, parked);
    const archivedThreadIds =
      parked?.kind === "settled" ? [...parked.archivedThreadIds] : [];
    db.prepare(
      `INSERT INTO thread_lifecycle
         (thread_id, settled_at, snoozed_until, snoozed_at, archived_thread_ids)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(thread_id) DO UPDATE SET
         settled_at = excluded.settled_at,
         snoozed_until = excluded.snoozed_until,
         snoozed_at = excluded.snoozed_at,
         archived_thread_ids = excluded.archived_thread_ids`,
    ).run(
      normalized.threadId,
      normalized.settledAt,
      normalized.snoozedUntil,
      normalized.snoozedAt,
      archivedThreadIds.length === 0
        ? null
        : JSON.stringify(archivedThreadIds),
    );
    if (options?.publish !== false) {
      publishLifecycle(normalized.threadId);
    }
  };

  const clear = (threadId: string, options?: { readonly publish?: boolean }): void => {
    db.prepare(`DELETE FROM thread_lifecycle WHERE thread_id = ?`).run(
      threadId,
    );
    if (options?.publish !== false) {
      publishLifecycle(threadId);
    }
  };

  const archiveThread = async (threadId: string): Promise<string[]> => {
    try {
      const result = await bb.sdk.threads.archive({ threadId });
      const ids = result.archivedThreadIds ?? [];
      return ids.includes(threadId) ? ids : [...ids, threadId];
    } catch (error) {
      bb.log.warn(`archive failed for thread ${threadId}: ${String(error)}`);
      return [];
    }
  };

  const unarchiveThreads = async (
    threadIds: readonly string[],
  ): Promise<string | null> => {
    let failure: string | null = null;
    for (const threadId of threadIds) {
      try {
        await bb.sdk.threads.unarchive({ threadId });
      } catch (error) {
        bb.log.warn(`unarchive failed for thread ${threadId}: ${String(error)}`);
        failure ??=
          error instanceof Error && error.message.trim().length > 0
            ? error.message
            : String(error);
      }
    }
    return failure;
  };

  const askToRetryUnarchive = async (
    threadId: string,
    message: string,
  ): Promise<boolean> => {
    try {
      const payload = unarchiveRetryPayload({ threadId, message });
      const result = await bb.ui.requestInput({
        threadId,
        rendererId: UNARCHIVE_RETRY_RENDERER_ID,
        title: "Could not bring this thread back",
        payload: { threadId: payload.threadId, message: payload.message },
        timeoutMs: UNARCHIVE_RETRY_TIMEOUT_MS,
      });
      return unarchiveRetryApproved(result);
    } catch (error) {
      bb.log.warn(`could not ask about the unarchive: ${String(error)}`);
      return false;
    }
  };

  /**
   * Settle: mark the thread finished and archive it, row first.
   *
   * The row goes down before the archive because a settled thread stays on
   * screen only because its row says so; archiving first would blink it out of
   * the list until the row landed.
   */
  const settleThread = async (
    threadId: string,
    options?: { readonly publish?: boolean },
  ): Promise<{ ok: boolean; archived: boolean }> => {
    inFlightSettles.add(threadId);
    try {
      write(
        {
          threadId,
          settledAt: Date.now(),
          snoozedUntil: null,
          snoozedAt: null,
          archivedThreadIds: [],
        },
        options,
      );
      const archivedThreadIds = await archiveThread(threadId);
      if (archivedThreadIds.length > 0) {
        // Second write, second publish — and the publish is the point. bb has
        // just evicted the thread from the host's sidebar view, so this is what
        // tells the frontend to fetch it back from `listSettledThreads`.
        // Re-read rather than re-derive: a user who restored the thread while
        // the archive was in flight must not have their un-settle overwritten by
        // the settle that started before it.
        const row = readOne(threadId);
        if (row !== undefined && row.settledAt !== null) {
          write({ ...row, archivedThreadIds }, options);
        }
      }
      return { ok: true, archived: archivedThreadIds.length > 0 };
    } finally {
      inFlightSettles.delete(threadId);
    }
  };

  /** Unsettle: the archive first, then the row — the mirror of settle. */
  const unsettleThread = async (
    threadId: string,
    options?: { readonly publish?: boolean },
  ): Promise<{ ok: boolean; message: string | null }> => {
    const ids = archivedIdsFor(threadId);
    let failure = await unarchiveThreads(ids);
    if (failure !== null && (await askToRetryUnarchive(threadId, failure))) {
      // One retry, on the user's word. A second failure is logged like the
      // first and the row is cleared as before — the thread is still in bb's
      // archived view, which is where the README has always pointed.
      failure = await unarchiveThreads(ids);
    }
    clear(threadId, options);
    return { ok: true, message: failure };
  };

  /**
   * Snooze until a moment, or unsnooze with null.
   *
   * Snoozing a settled thread takes the archive back first: a snoozed row is
   * not on the settled shelf, so the thread has nowhere to be drawn until bb
   * reports it again. A failure there is the one lifecycle path that can lose a
   * thread, so the row is not written and the failure is returned.
   */
  const snoozeThread = async (
    threadId: string,
    snoozedUntil: number | null,
    options?: { readonly publish?: boolean },
  ): Promise<{ ok: boolean; message: string | null }> => {
    if (snoozedUntil === null) {
      // Unsnoozing must never delete a settled record that happens to have
      // snoozedUntil === null.
      const existing = readOne(threadId);
      if (existing === undefined || existing.snoozedUntil === null) {
        return { ok: true, message: null };
      }
      clear(threadId, options);
      return { ok: true, message: null };
    }
    const failure = await unarchiveThreads(archivedIdsFor(threadId));
    if (failure !== null) return { ok: false, message: failure };
    write(
      {
        threadId,
        settledAt: null,
        snoozedUntil,
        snoozedAt: Date.now(),
        archivedThreadIds: [],
      },
      options,
    );
    return { ok: true, message: null };
  };

  const archivedIdsFor = (threadId: string): string[] => {
    const stored = readOne(threadId)?.archivedThreadIds ?? [];
    return stored.length === 0 ? [threadId] : stored;
  };

  const collectLifecycleBatch = async (
    threadIds: readonly string[],
    worker: (threadId: string) => Promise<{ ok: boolean; message?: string | null }>,
    fallbackMessage: string,
  ): Promise<{
    readonly succeeded: string[];
    readonly failed: { threadId: string; message: string }[];
  }> => {
    const uniqueIds = [...new Set(threadIds)];
    if (uniqueIds.length === 0) return { succeeded: [], failed: [] };
    const outcomes = await mapConcurrent(uniqueIds, 4, async (threadId) => {
      try {
        const result = await worker(threadId);
        return {
          threadId,
          ok: result.ok,
          message: result.message ?? fallbackMessage,
        };
      } catch (error) {
        return {
          threadId,
          ok: false,
          message: error instanceof Error ? error.message : String(error),
        };
      }
    });
    const succeeded: string[] = [];
    const failed: { threadId: string; message: string }[] = [];
    for (const item of outcomes) {
      if (item.ok) succeeded.push(item.threadId);
      else failed.push({ threadId: item.threadId, message: item.message });
    }
    if (succeeded.length > 0) publishLifecycle();
    return { succeeded, failed };
  };

  const batchSettle = (threadIds: readonly string[], settled: boolean) =>
    collectLifecycleBatch(
      threadIds,
      (threadId) =>
        settled
          ? settleThread(threadId, { publish: false })
          : unsettleThread(threadId, { publish: false }),
      settled ? "Could not settle thread." : "Could not restore thread.",
    );

  const batchSnooze = (threadIds: readonly string[], snoozedUntil: number | null) =>
    collectLifecycleBatch(
      threadIds,
      (threadId) => snoozeThread(threadId, snoozedUntil, { publish: false }),
      "Could not update snooze state.",
    );

  /**
   * Non-interactive un-settle for automated Captain wakes.
   *
   * Unarchives ONLY the captain thread itself (never reviving previously
   * archived child threads), never opens `bb.ui.requestInput`, and leaves the
   * `thread_lifecycle` row untouched if unarchiving fails so callers never
   * suffer split-brain state.
   */
  const unsettleForWake = async (
    threadId: string,
    options?: { readonly publish?: boolean },
  ): Promise<{ ok: boolean; unarchived: boolean; message: string | null }> => {
    const failure = await unarchiveThreads([threadId]);
    if (failure !== null) {
      return { ok: false, unarchived: false, message: failure };
    }
    clear(threadId, options);
    return { ok: true, unarchived: true, message: null };
  };

  return {
    readAll,
    readOne,
    write,
    clear,
    archiveThread,
    unarchiveThreads,
    askToRetryUnarchive,
    archivedIdsFor,
    settleThread,
    isSettling: (threadId: string): boolean => inFlightSettles.has(threadId),
    unsettleThread,
    unsettleForWake,
    snoozeThread,
    batchSettle,
    batchSnooze,
  };
}

function toStoredRow(row: LifecycleDbRow): StoredLifecycleRow {
  const decoded = {
    threadId: row.thread_id,
    settledAt: row.settled_at,
    snoozedUntil: row.snoozed_until,
    snoozedAt: row.snoozed_at,
    archivedThreadIds: parseArchivedThreadIds(row.archived_thread_ids),
  };
  const parked = parkedFromRow(decoded);
  const normalized = rowFromParked(decoded, parked);
  return {
    ...normalized,
    archivedThreadIds:
      parked?.kind === "settled" ? [...parked.archivedThreadIds] : [],
  };
}
