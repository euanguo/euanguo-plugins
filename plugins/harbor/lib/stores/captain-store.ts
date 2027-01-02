/**
 * SQLite store and append-only migrations for Harbor Captain.
 *
 * Schema: 4 tables + 4 indexes (`captains` + partial unique active-feature index,
 * `captain_members` + lookup index, `captain_inbox` + pending index, and
 * `captain_wake_log` + triggered index).
 */

import type Database from "better-sqlite3";
import {
  DEFAULT_CAPTAIN_SETTINGS,
  MAX_CAPTAIN_CONCURRENCY,
  MAX_CAPTAIN_PAUSED_REASON_LENGTH,
  MAX_CAPTAIN_STATUS_LENGTH,
  MAX_CAPTAIN_WAKE_DETAIL,
  MAX_CAPTAIN_WAKE_LOGS,
  MIN_CAPTAIN_CONCURRENCY,
  isCaptainInboxKind,
  isCaptainMemberOrigin,
  isCaptainMemberState,
  isCaptainScopeKind,
  isCaptainState,
  isCaptainWakeOutcome,
  rewriteCaptainDedupeKeyPrefix,
  type CaptainInboxKind,
  type CaptainInboxRecord,
  type CaptainMemberOrigin,
  type CaptainMemberRecord,
  type CaptainMemberState,
  type CaptainRecord,
  type CaptainScopeKind,
  type CaptainState,
  type CaptainWakeLogRecord,
  type CaptainWakeOutcome,
} from "../domain/captain.ts";
import { RpcError } from "../domain/rpc-error.ts";
import { collectValidRows } from "./sqlite-helpers.ts";

export const CAPTAINS_TABLE_MIGRATION = `CREATE TABLE IF NOT EXISTS captains (
  thread_id         TEXT PRIMARY KEY,
  scope_kind        TEXT NOT NULL CHECK (scope_kind IN ('standalone', 'feature')),
  feature_id        TEXT,
  state             TEXT NOT NULL CHECK (state IN ('active', 'paused', 'demoted')),
  status_text       TEXT,
  status_updated_at INTEGER,
  max_concurrency   INTEGER NOT NULL DEFAULT 6,
  paused_reason     TEXT,
  last_stopped_at   INTEGER,
  breaker_reset_at  INTEGER,
  promoted_at       INTEGER NOT NULL,
  demoted_at        INTEGER,
  updated_at        INTEGER NOT NULL
)`;

export const CAPTAINS_ACTIVE_FEATURE_INDEX_MIGRATION = `CREATE UNIQUE INDEX IF NOT EXISTS captains_active_feature_idx
  ON captains (feature_id)
  WHERE scope_kind = 'feature' AND state = 'active' AND feature_id IS NOT NULL`;

export const CAPTAIN_MEMBERS_TABLE_MIGRATION = `CREATE TABLE IF NOT EXISTS captain_members (
  crew_thread_id    TEXT PRIMARY KEY,
  captain_thread_id TEXT NOT NULL,
  origin            TEXT NOT NULL CHECK (origin IN ('spawned', 'adopted')),
  epoch             INTEGER NOT NULL DEFAULT 1,
  state             TEXT NOT NULL CHECK (state IN ('active', 'released', 'archived')),
  retry_count       INTEGER NOT NULL DEFAULT 0,
  assigned_at       INTEGER NOT NULL,
  released_at       INTEGER,
  updated_at        INTEGER NOT NULL
)`;

export const CAPTAIN_MEMBERS_CAPTAIN_INDEX_MIGRATION = `CREATE INDEX IF NOT EXISTS captain_members_captain_idx
  ON captain_members (captain_thread_id, state, updated_at)`;

export const CAPTAIN_INBOX_TABLE_MIGRATION = `CREATE TABLE IF NOT EXISTS captain_inbox (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  captain_thread_id TEXT NOT NULL,
  crew_thread_id    TEXT NOT NULL,
  crew_epoch        INTEGER NOT NULL,
  kind              TEXT NOT NULL CHECK (kind IN ('taken', 'given_back', 'user_said', 'settled', 'failed', 'needs_you')),
  dedupe_key        TEXT NOT NULL UNIQUE,
  payload_json      TEXT NOT NULL,
  occurred_at       INTEGER NOT NULL,
  claimed_at        INTEGER,
  claim_token       TEXT,
  delivered_at      INTEGER
)`;

export const CAPTAIN_INBOX_PENDING_INDEX_MIGRATION = `CREATE INDEX IF NOT EXISTS captain_inbox_pending_idx
  ON captain_inbox (captain_thread_id, delivered_at, occurred_at)`;

export const CAPTAIN_WAKE_LOG_TABLE_MIGRATION = `CREATE TABLE IF NOT EXISTS captain_wake_log (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  captain_thread_id TEXT NOT NULL,
  batch_size        INTEGER NOT NULL,
  triggered_at      INTEGER NOT NULL,
  outcome           TEXT NOT NULL CHECK (outcome IN ('sent', 'queued', 'skipped_paused', 'skipped_stopped', 'tripped_breaker', 'error')),
  detail            TEXT
)`;

export const CAPTAIN_WAKE_LOG_CAPTAIN_INDEX_MIGRATION = `CREATE INDEX IF NOT EXISTS captain_wake_log_captain_idx
  ON captain_wake_log (captain_thread_id, triggered_at)`;

/** Append-only migration slice added at the end of `HARBOR_MIGRATIONS`. */
export const CAPTAIN_MIGRATIONS = [
  CAPTAINS_TABLE_MIGRATION,
  CAPTAINS_ACTIVE_FEATURE_INDEX_MIGRATION,
  CAPTAIN_MEMBERS_TABLE_MIGRATION,
  CAPTAIN_MEMBERS_CAPTAIN_INDEX_MIGRATION,
  CAPTAIN_INBOX_TABLE_MIGRATION,
  CAPTAIN_INBOX_PENDING_INDEX_MIGRATION,
  CAPTAIN_WAKE_LOG_TABLE_MIGRATION,
  CAPTAIN_WAKE_LOG_CAPTAIN_INDEX_MIGRATION,
] as const;

type RawRow = Record<string, unknown>;

const asNum = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const asStr = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);

function decodeCaptainRow(row: RawRow): CaptainRecord | null {
  const threadId = asStr(row.thread_id);
  const promotedAt = asNum(row.promoted_at);
  const updatedAt = asNum(row.updated_at);
  if (threadId === null || promotedAt === null || updatedAt === null) return null;
  if (!isCaptainScopeKind(row.scope_kind) || !isCaptainState(row.state)) return null;
  const rawConc = asNum(row.max_concurrency) ?? DEFAULT_CAPTAIN_SETTINGS.maxConcurrency;
  return {
    threadId,
    scopeKind: row.scope_kind,
    featureId: asStr(row.feature_id),
    state: row.state,
    statusText: asStr(row.status_text),
    statusUpdatedAt: asNum(row.status_updated_at),
    maxConcurrency: Math.min(MAX_CAPTAIN_CONCURRENCY, Math.max(MIN_CAPTAIN_CONCURRENCY, Math.round(rawConc))),
    pausedReason: asStr(row.paused_reason),
    lastStoppedAt: asNum(row.last_stopped_at),
    breakerResetAt: asNum(row.breaker_reset_at),
    promotedAt,
    demotedAt: asNum(row.demoted_at),
    updatedAt,
  };
}

function decodeMemberRow(row: RawRow): CaptainMemberRecord | null {
  const crewThreadId = asStr(row.crew_thread_id);
  const captainThreadId = asStr(row.captain_thread_id);
  const epoch = asNum(row.epoch);
  const retryCount = asNum(row.retry_count);
  const assignedAt = asNum(row.assigned_at);
  const updatedAt = asNum(row.updated_at);
  if (!crewThreadId || !captainThreadId || epoch === null || retryCount === null || assignedAt === null || updatedAt === null) {
    return null;
  }
  if (!isCaptainMemberOrigin(row.origin) || !isCaptainMemberState(row.state)) return null;
  return {
    crewThreadId,
    captainThreadId,
    origin: row.origin,
    epoch: Math.max(1, Math.round(epoch)),
    state: row.state,
    retryCount: Math.max(0, Math.round(retryCount)),
    assignedAt,
    releasedAt: asNum(row.released_at),
    updatedAt,
  };
}

function decodeInboxRow(row: RawRow): CaptainInboxRecord | null {
  const id = asNum(row.id);
  const captainThreadId = asStr(row.captain_thread_id);
  const crewThreadId = asStr(row.crew_thread_id);
  const dedupeKey = typeof row.dedupe_key === "string" ? row.dedupe_key : null;
  const payloadJson = typeof row.payload_json === "string" ? row.payload_json : null;
  const crewEpoch = asNum(row.crew_epoch);
  const occurredAt = asNum(row.occurred_at);
  if (id === null || !captainThreadId || !crewThreadId || dedupeKey === null || payloadJson === null || crewEpoch === null || occurredAt === null) {
    return null;
  }
  if (!isCaptainInboxKind(row.kind)) return null;
  return {
    id,
    captainThreadId,
    crewThreadId,
    crewEpoch: Math.max(1, Math.round(crewEpoch)),
    kind: row.kind,
    dedupeKey,
    payloadJson,
    occurredAt,
    claimedAt: asNum(row.claimed_at),
    claimToken: asStr(row.claim_token),
    deliveredAt: asNum(row.delivered_at),
  };
}

function decodeWakeLogRow(row: RawRow): CaptainWakeLogRecord | null {
  const id = asNum(row.id);
  const captainThreadId = asStr(row.captain_thread_id);
  const batchSize = asNum(row.batch_size);
  const triggeredAt = asNum(row.triggered_at);
  if (id === null || !captainThreadId || batchSize === null || triggeredAt === null) return null;
  if (!isCaptainWakeOutcome(row.outcome)) return null;
  return {
    id,
    captainThreadId,
    batchSize: Math.max(0, Math.round(batchSize)),
    triggeredAt,
    outcome: row.outcome,
    detail: asStr(row.detail),
  };
}

export interface CaptainStore {
  getCaptain(threadId: string): CaptainRecord | undefined;
  listCaptains(states?: readonly CaptainState[]): CaptainRecord[];
  getActiveCaptainForFeature(featureId: string): CaptainRecord | undefined;
  promote(input: {
    readonly threadId: string;
    readonly scopeKind: CaptainScopeKind;
    readonly featureId: string | null;
    readonly maxConcurrency: number;
    readonly now: number;
  }): CaptainRecord;
  demote(threadId: string, now: number): CaptainRecord | undefined;
  pause(
    threadId: string,
    reason: string | null,
    options?: { readonly lastStoppedAt?: number | null; readonly now?: number },
  ): CaptainRecord | undefined;
  resume(threadId: string, now: number): CaptainRecord | undefined;
  updateStatus(threadId: string, statusText: string | null, now: number): CaptainRecord | undefined;
  getMember(crewThreadId: string): CaptainMemberRecord | undefined;
  getActiveMemberOf(captainThreadId: string, crewThreadId: string): CaptainMemberRecord | undefined;
  listMembers(captainThreadId?: string, states?: readonly CaptainMemberState[]): CaptainMemberRecord[];
  listActiveCrewIds(): string[];
  addOrAdoptMember(input: {
    readonly captainThreadId: string;
    readonly crewThreadId: string;
    readonly origin: CaptainMemberOrigin;
    readonly now: number;
  }): CaptainMemberRecord;
  setMemberOrigin(crewThreadId: string, origin: CaptainMemberOrigin, now: number): boolean;
  setMemberState(crewThreadId: string, state: CaptainMemberState, now: number): boolean;
  incrementRetryCount(crewThreadId: string, now: number): number;
  enqueueInbox(input: {
    readonly captainThreadId: string;
    readonly crewThreadId: string;
    readonly crewEpoch: number;
    readonly kind: CaptainInboxKind;
    readonly dedupeKey: string;
    readonly payloadJson: string;
    readonly occurredAt: number;
  }): { readonly inserted: boolean; readonly id: number | null };
  listInbox(
    captainThreadId: string,
    options?: { readonly onlyUndelivered?: boolean; readonly crewThreadId?: string; readonly limit?: number },
  ): CaptainInboxRecord[];
  countUndelivered(captainThreadId: string): number;
  claimPending(
    captainThreadId: string,
    claimToken: string,
    now: number,
    staleBefore: number,
  ): CaptainInboxRecord[];
  markDelivered(claimToken: string, deliveredAt: number): number;
  releaseClaim(claimToken: string): number;
  dropUndeliveredForCrew(crewThreadId: string): number;
  appendWakeLog(input: {
    readonly captainThreadId: string;
    readonly batchSize: number;
    readonly triggeredAt: number;
    readonly outcome: CaptainWakeOutcome;
    readonly detail?: string | null;
  }): CaptainWakeLogRecord;
  countWakesSince(
    captainThreadId: string,
    sinceMs: number,
    outcomes?: readonly CaptainWakeOutcome[],
  ): number;
  listWakeLogs(captainThreadId?: string, limit?: number): CaptainWakeLogRecord[];
  handoffTransaction(input: {
    readonly oldCaptainId: string;
    readonly newCaptainId: string;
    readonly now: number;
  }): { readonly newCaptain: CaptainRecord; readonly spawnedCrewIds: string[] };
}

export function createCaptainStore(db: Database.Database): CaptainStore {
  const upsertCaptainStmt = db.prepare(
    `INSERT INTO captains (
       thread_id, scope_kind, feature_id, state, status_text, status_updated_at,
       max_concurrency, paused_reason, last_stopped_at, breaker_reset_at,
       promoted_at, demoted_at, updated_at
     ) VALUES (?, ?, ?, 'active', ?, ?, ?, NULL, NULL, ?, ?, NULL, ?)
     ON CONFLICT(thread_id) DO UPDATE SET
       scope_kind = excluded.scope_kind,
       feature_id = excluded.feature_id,
       state = 'active',
       status_text = excluded.status_text,
       status_updated_at = excluded.status_updated_at,
       max_concurrency = excluded.max_concurrency,
       paused_reason = NULL,
       last_stopped_at = NULL,
       breaker_reset_at = excluded.breaker_reset_at,
       promoted_at = excluded.promoted_at,
       demoted_at = NULL,
       updated_at = excluded.updated_at`,
  );

  const getCaptain = (threadId: string): CaptainRecord | undefined => {
    const row = db.prepare(`SELECT * FROM captains WHERE thread_id = ?`).get(threadId) as RawRow | undefined;
    return row === undefined ? undefined : (decodeCaptainRow(row) ?? undefined);
  };

  const listCaptains = (states?: readonly CaptainState[]): CaptainRecord[] => {
    const rows =
      states === undefined || states.length === 0
        ? (db.prepare(`SELECT * FROM captains ORDER BY promoted_at DESC`).all() as RawRow[])
        : (db
            .prepare(`SELECT * FROM captains WHERE state IN (${states.map(() => "?").join(", ")}) ORDER BY promoted_at DESC`)
            .all(...states) as RawRow[]);
    return collectValidRows(rows, 500, decodeCaptainRow);
  };

  const getActiveCaptainForFeature = (featureId: string): CaptainRecord | undefined => {
    const row = db
      .prepare(`SELECT * FROM captains WHERE scope_kind = 'feature' AND state = 'active' AND feature_id = ? LIMIT 1`)
      .get(featureId) as RawRow | undefined;
    return row === undefined ? undefined : (decodeCaptainRow(row) ?? undefined);
  };

  const getMember = (crewThreadId: string): CaptainMemberRecord | undefined => {
    const row = db.prepare(`SELECT * FROM captain_members WHERE crew_thread_id = ?`).get(crewThreadId) as RawRow | undefined;
    return row === undefined ? undefined : (decodeMemberRow(row) ?? undefined);
  };

  const getActiveMemberOf = (captainThreadId: string, crewThreadId: string): CaptainMemberRecord | undefined => {
    const member = getMember(crewThreadId);
    return member !== undefined && member.captainThreadId === captainThreadId && member.state === "active"
      ? member
      : undefined;
  };

  const listMembers = (captainThreadId?: string, states?: readonly CaptainMemberState[]): CaptainMemberRecord[] => {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (captainThreadId !== undefined) {
      clauses.push("captain_thread_id = ?");
      params.push(captainThreadId);
    }
    if (states !== undefined && states.length > 0) {
      clauses.push(`state IN (${states.map(() => "?").join(", ")})`);
      params.push(...states);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = db.prepare(`SELECT * FROM captain_members ${where} ORDER BY assigned_at ASC`).all(...params) as RawRow[];
    return collectValidRows(rows, 1_000, decodeMemberRow);
  };

  const listActiveCrewIds = (): string[] =>
    (db.prepare(`SELECT crew_thread_id FROM captain_members WHERE state = 'active'`).all() as RawRow[]).flatMap(
      (row) => {
        const id = asStr(row.crew_thread_id);
        return id === null ? [] : [id];
      },
    );

  const promoteTx = db.transaction(
    (input: {
      readonly threadId: string;
      readonly scopeKind: CaptainScopeKind;
      readonly featureId: string | null;
      readonly maxConcurrency: number;
      readonly now: number;
    }): CaptainRecord => {
      const featureId = input.scopeKind === "feature" ? input.featureId : null;
      if (input.scopeKind === "feature" && (featureId === null || featureId.trim().length === 0)) {
        throw new RpcError("invalid", "Feature Captain requires a featureId.");
      }
      const existingMember = getMember(input.threadId);
      if (existingMember !== undefined && existingMember.state === "active") {
        throw new RpcError(
          "blocked",
          `Thread ${input.threadId} is already an active crew member of ${existingMember.captainThreadId}.`,
        );
      }
      if (input.scopeKind === "feature" && featureId !== null) {
        const conflict = getActiveCaptainForFeature(featureId);
        if (conflict !== undefined && conflict.threadId !== input.threadId) {
          throw new RpcError(
            "conflict",
            `Feature ${featureId} already has an active captain (${conflict.threadId}). Use handoff instead.`,
          );
        }
      }
      const conc = Math.min(MAX_CAPTAIN_CONCURRENCY, Math.max(MIN_CAPTAIN_CONCURRENCY, Math.round(input.maxConcurrency)));
      upsertCaptainStmt.run(
        input.threadId,
        input.scopeKind,
        featureId,
        null,
        null,
        conc,
        input.now,
        input.now,
        input.now,
      );
      const record = getCaptain(input.threadId);
      if (record === undefined) throw new RpcError("unavailable", "Could not persist promoted captain.");
      return record;
    },
  );

  const demoteTx = db.transaction((threadId: string, now: number): CaptainRecord | undefined => {
    if (getCaptain(threadId) === undefined) return undefined;
    db.prepare(`UPDATE captains SET state = 'demoted', demoted_at = ?, updated_at = ? WHERE thread_id = ?`).run(now, now, threadId);
    db.prepare(
      `UPDATE captain_members SET state = 'released', released_at = ?, updated_at = ? WHERE captain_thread_id = ? AND state = 'active'`,
    ).run(now, now, threadId);
    return getCaptain(threadId);
  });

  const pause = (
    threadId: string,
    reason: string | null,
    options?: { readonly lastStoppedAt?: number | null; readonly now?: number },
  ): CaptainRecord | undefined => {
    const existing = getCaptain(threadId);
    if (existing === undefined || existing.state === "demoted") return existing;
    const now = options?.now ?? Date.now();
    const safeReason = reason === null ? null : reason.trim().slice(0, MAX_CAPTAIN_PAUSED_REASON_LENGTH) || null;
    const lastStoppedAt = options?.lastStoppedAt === undefined ? existing.lastStoppedAt : options.lastStoppedAt;
    db.prepare(`UPDATE captains SET state = 'paused', paused_reason = ?, last_stopped_at = ?, updated_at = ? WHERE thread_id = ?`).run(
      safeReason,
      lastStoppedAt,
      now,
      threadId,
    );
    return getCaptain(threadId);
  };

  const resumeTx = db.transaction((threadId: string, now: number): CaptainRecord | undefined => {
    const existing = getCaptain(threadId);
    if (existing === undefined || existing.state === "demoted") return existing;
    if (existing.scopeKind === "feature" && existing.featureId !== null) {
      const conflict = getActiveCaptainForFeature(existing.featureId);
      if (conflict !== undefined && conflict.threadId !== threadId) {
        throw new RpcError(
          "conflict",
          `Feature ${existing.featureId} already has another active captain (${conflict.threadId}).`,
        );
      }
    }
    db.prepare(
      `UPDATE captains SET state = 'active', paused_reason = NULL, last_stopped_at = NULL, breaker_reset_at = ?, updated_at = ? WHERE thread_id = ?`,
    ).run(now, now, threadId);
    db.prepare(`UPDATE captain_members SET retry_count = 0, updated_at = ? WHERE captain_thread_id = ? AND state = 'active'`).run(
      now,
      threadId,
    );
    return getCaptain(threadId);
  });

  const updateStatus = (threadId: string, statusText: string | null, now: number): CaptainRecord | undefined => {
    const existing = getCaptain(threadId);
    if (existing === undefined || existing.state === "demoted") return existing;
    const clipped = statusText === null ? null : statusText.trim().slice(0, MAX_CAPTAIN_STATUS_LENGTH) || null;
    db.prepare(`UPDATE captains SET status_text = ?, status_updated_at = ?, updated_at = ? WHERE thread_id = ?`).run(
      clipped,
      clipped === null ? null : now,
      now,
      threadId,
    );
    return getCaptain(threadId);
  };

  const addOrAdoptMember = (input: {
    readonly captainThreadId: string;
    readonly crewThreadId: string;
    readonly origin: CaptainMemberOrigin;
    readonly now: number;
  }): CaptainMemberRecord => {
    db.prepare(
      `INSERT INTO captain_members (
         crew_thread_id, captain_thread_id, origin, epoch, state, retry_count, assigned_at, released_at, updated_at
       ) VALUES (?, ?, ?, 1, 'active', 0, ?, NULL, ?)
       ON CONFLICT(crew_thread_id) DO UPDATE SET
         captain_thread_id = excluded.captain_thread_id,
         origin = excluded.origin,
         epoch = captain_members.epoch + 1,
         state = 'active',
         retry_count = 0,
         assigned_at = excluded.assigned_at,
         released_at = NULL,
         updated_at = excluded.updated_at`,
    ).run(input.crewThreadId, input.captainThreadId, input.origin, input.now, input.now);
    const member = getMember(input.crewThreadId);
    if (member === undefined) throw new RpcError("unavailable", "Could not persist captain crew member.");
    return member;
  };

  const setMemberOrigin = (crewThreadId: string, origin: CaptainMemberOrigin, now: number): boolean =>
    db.prepare(`UPDATE captain_members SET origin = ?, updated_at = ? WHERE crew_thread_id = ?`).run(origin, now, crewThreadId)
      .changes > 0;

  const setMemberState = (crewThreadId: string, state: CaptainMemberState, now: number): boolean => {
    const releasedAt = state === "released" || state === "archived" ? now : null;
    return (
      db
        .prepare(`UPDATE captain_members SET state = ?, released_at = COALESCE(?, released_at), updated_at = ? WHERE crew_thread_id = ?`)
        .run(state, releasedAt, now, crewThreadId).changes > 0
    );
  };

  const incrementRetryCount = (crewThreadId: string, now: number): number => {
    db.prepare(`UPDATE captain_members SET retry_count = retry_count + 1, updated_at = ? WHERE crew_thread_id = ? AND state = 'active'`).run(
      now,
      crewThreadId,
    );
    return getMember(crewThreadId)?.retryCount ?? 0;
  };

  const enqueueInbox: CaptainStore["enqueueInbox"] = (input) => {
    const expectedPrefix = `${input.captainThreadId}:${input.crewThreadId}:e${input.crewEpoch}:`;
    if (!input.dedupeKey.startsWith(expectedPrefix)) {
      throw new RpcError("invalid", `Captain inbox dedupe_key must start with "${expectedPrefix}".`);
    }
    const res = db
      .prepare(
        `INSERT OR IGNORE INTO captain_inbox (
           captain_thread_id, crew_thread_id, crew_epoch, kind, dedupe_key, payload_json, occurred_at, claimed_at, claim_token, delivered_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL)`,
      )
      .run(
        input.captainThreadId,
        input.crewThreadId,
        input.crewEpoch,
        input.kind,
        input.dedupeKey,
        input.payloadJson,
        input.occurredAt,
      );
    return { inserted: res.changes > 0, id: res.changes > 0 ? Number(res.lastInsertRowid) : null };
  };

  const listInbox: CaptainStore["listInbox"] = (captainThreadId, options) => {
    const clauses = ["captain_thread_id = ?"];
    const params: unknown[] = [captainThreadId];
    if (options?.onlyUndelivered === true) clauses.push("delivered_at IS NULL");
    if (options?.crewThreadId !== undefined) {
      clauses.push("crew_thread_id = ?");
      params.push(options.crewThreadId);
    }
    const limit = Math.min(200, Math.max(1, options?.limit ?? 50));
    params.push(limit);
    const rows = db
      .prepare(`SELECT * FROM captain_inbox WHERE ${clauses.join(" AND ")} ORDER BY occurred_at DESC, id DESC LIMIT ?`)
      .all(...params) as RawRow[];
    return collectValidRows(rows, limit, decodeInboxRow);
  };

  const countUndelivered = (captainThreadId: string): number =>
    (db.prepare(`SELECT COUNT(*) AS count FROM captain_inbox WHERE captain_thread_id = ? AND delivered_at IS NULL`).get(captainThreadId) as
      | { count: number }
      | undefined)?.count ?? 0;

  const claimPendingTx = db.transaction(
    (captainThreadId: string, claimToken: string, now: number, staleBefore: number): CaptainInboxRecord[] => {
      db.prepare(
        `UPDATE captain_inbox SET claimed_at = ?, claim_token = ?
          WHERE id IN (
            SELECT id FROM captain_inbox
             WHERE captain_thread_id = ?
               AND delivered_at IS NULL
               AND (claimed_at IS NULL OR claimed_at < ?)
             ORDER BY occurred_at ASC, id ASC
             LIMIT 200
          )`,
      ).run(now, claimToken, captainThreadId, staleBefore);
      const rows = db
        .prepare(`SELECT * FROM captain_inbox WHERE captain_thread_id = ? AND delivered_at IS NULL AND claim_token = ? ORDER BY occurred_at ASC, id ASC`)
        .all(captainThreadId, claimToken) as RawRow[];
      return collectValidRows(rows, 200, decodeInboxRow);
    },
  );

  const markDelivered = (claimToken: string, deliveredAt: number): number =>
    db
      .prepare(`UPDATE captain_inbox SET delivered_at = ?, claimed_at = NULL, claim_token = NULL WHERE claim_token = ? AND delivered_at IS NULL`)
      .run(deliveredAt, claimToken).changes;

  const releaseClaim = (claimToken: string): number =>
    db
      .prepare(`UPDATE captain_inbox SET claimed_at = NULL, claim_token = NULL WHERE claim_token = ? AND delivered_at IS NULL`)
      .run(claimToken).changes;

  const dropUndeliveredForCrew = (crewThreadId: string): number =>
    db.prepare(`DELETE FROM captain_inbox WHERE crew_thread_id = ? AND delivered_at IS NULL`).run(crewThreadId).changes;

  const appendWakeLog: CaptainStore["appendWakeLog"] = (input) => {
    const detail = input.detail == null ? null : input.detail.trim().slice(0, MAX_CAPTAIN_WAKE_DETAIL) || null;
    const res = db
      .prepare(`INSERT INTO captain_wake_log (captain_thread_id, batch_size, triggered_at, outcome, detail) VALUES (?, ?, ?, ?, ?)`)
      .run(input.captainThreadId, input.batchSize, input.triggeredAt, input.outcome, detail);
    return {
      id: Number(res.lastInsertRowid),
      captainThreadId: input.captainThreadId,
      batchSize: input.batchSize,
      triggeredAt: input.triggeredAt,
      outcome: input.outcome,
      detail,
    };
  };

  const countWakesSince = (
    captainThreadId: string,
    sinceMs: number,
    outcomes: readonly CaptainWakeOutcome[] = ["sent", "queued"],
  ): number => {
    if (outcomes.length === 0) return 0;
    const row = db
      .prepare(
        `SELECT COUNT(*) AS count FROM captain_wake_log
          WHERE captain_thread_id = ? AND triggered_at >= ? AND outcome IN (${outcomes.map(() => "?").join(", ")})`,
      )
      .get(captainThreadId, sinceMs, ...outcomes) as { count: number } | undefined;
    return row?.count ?? 0;
  };

  const listWakeLogs = (captainThreadId?: string, limit = 50): CaptainWakeLogRecord[] => {
    const capped = Math.min(MAX_CAPTAIN_WAKE_LOGS, Math.max(1, limit));
    const rows =
      captainThreadId === undefined
        ? (db.prepare(`SELECT * FROM captain_wake_log ORDER BY triggered_at DESC, id DESC LIMIT ?`).all(capped) as RawRow[])
        : (db
            .prepare(`SELECT * FROM captain_wake_log WHERE captain_thread_id = ? ORDER BY triggered_at DESC, id DESC LIMIT ?`)
            .all(captainThreadId, capped) as RawRow[]);
    return collectValidRows(rows, capped, decodeWakeLogRow);
  };

  const handoffTx = db.transaction(
    (input: {
      readonly oldCaptainId: string;
      readonly newCaptainId: string;
      readonly now: number;
    }): { readonly newCaptain: CaptainRecord; readonly spawnedCrewIds: string[] } => {
      if (input.oldCaptainId === input.newCaptainId) {
        throw new RpcError("invalid", "Cannot hand off a captain to itself.");
      }
      const oldCaptain = getCaptain(input.oldCaptainId);
      if (oldCaptain === undefined || oldCaptain.state === "demoted") {
        throw new RpcError("not-found", `No active or paused captain ${input.oldCaptainId}.`);
      }
      const existingMember = getMember(input.newCaptainId);
      if (existingMember !== undefined && existingMember.state === "active") {
        throw new RpcError("blocked", `Target thread ${input.newCaptainId} is an active crew member and cannot become captain.`);
      }
      const existingTarget = getCaptain(input.newCaptainId);
      if (existingTarget !== undefined && existingTarget.state !== "demoted") {
        throw new RpcError("conflict", `Target thread ${input.newCaptainId} is already a captain (${existingTarget.state}).`);
      }

      // Demote old FIRST so Feature Captain's captains_active_feature_idx is freed before inserting new.
      db.prepare(`UPDATE captains SET state = 'demoted', demoted_at = ?, updated_at = ? WHERE thread_id = ?`).run(
        input.now,
        input.now,
        input.oldCaptainId,
      );
      upsertCaptainStmt.run(
        input.newCaptainId,
        oldCaptain.scopeKind,
        oldCaptain.featureId,
        oldCaptain.statusText,
        oldCaptain.statusUpdatedAt,
        oldCaptain.maxConcurrency,
        input.now,
        input.now,
        input.now,
      );

      const spawnedCrewIds = listMembers(input.oldCaptainId, ["active"])
        .filter((member) => member.origin === "spawned")
        .map((member) => member.crewThreadId);
      db.prepare(`UPDATE captain_members SET captain_thread_id = ?, updated_at = ? WHERE captain_thread_id = ? AND state = 'active'`).run(
        input.newCaptainId,
        input.now,
        input.oldCaptainId,
      );

      const undelivered = db
        .prepare(`SELECT id, dedupe_key FROM captain_inbox WHERE captain_thread_id = ? AND delivered_at IS NULL`)
        .all(input.oldCaptainId) as { id: number; dedupe_key: string }[];
      const updateInboxStmt = db.prepare(
        `UPDATE OR IGNORE captain_inbox SET captain_thread_id = ?, dedupe_key = ?, claimed_at = NULL, claim_token = NULL WHERE id = ?`,
      );
      const deleteInboxStmt = db.prepare(`DELETE FROM captain_inbox WHERE id = ?`);
      for (const row of undelivered) {
        const nextKey = rewriteCaptainDedupeKeyPrefix(row.dedupe_key, input.oldCaptainId, input.newCaptainId);
        if (updateInboxStmt.run(input.newCaptainId, nextKey, row.id).changes === 0) {
          deleteInboxStmt.run(row.id);
        }
      }

      const newCaptain = getCaptain(input.newCaptainId);
      if (newCaptain === undefined) throw new RpcError("unavailable", "Handoff failed to create new captain record.");
      return { newCaptain, spawnedCrewIds };
    },
  );

  return {
    getCaptain,
    listCaptains,
    getActiveCaptainForFeature,
    promote: (input) => promoteTx(input),
    demote: (threadId, now) => demoteTx(threadId, now),
    pause,
    resume: (threadId, now) => resumeTx(threadId, now),
    updateStatus,
    getMember,
    getActiveMemberOf,
    listMembers,
    listActiveCrewIds,
    addOrAdoptMember,
    setMemberOrigin,
    setMemberState,
    incrementRetryCount,
    enqueueInbox,
    listInbox,
    countUndelivered,
    claimPending: (captainThreadId, claimToken, now, staleBefore) =>
      claimPendingTx(captainThreadId, claimToken, now, staleBefore),
    markDelivered,
    releaseClaim,
    dropUndeliveredForCrew,
    appendWakeLog,
    countWakesSince,
    listWakeLogs,
    handoffTransaction: (input) => handoffTx(input),
  };
}
