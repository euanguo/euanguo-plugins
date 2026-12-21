import type { SqlDatabaseLike } from "../../ports/index.ts";
import { nstr, num, type Row, str } from "./row-helpers.ts";

export type LoopStateScope = "loop" | "interactive";

export interface StoredLoopStateRow {
  readonly sessionId: string;
  readonly scope?: LoopStateScope;
  readonly stateJson: string;
  readonly updatedAt: number;
}

export interface StoredRepoLeaseRow {
  readonly canonicalRepoPath: string;
  readonly sessionId: string;
  readonly ownerPid: number;
  readonly processStartTime: string | null;
  readonly delegationTokenHash: string | null;
  readonly delegatedWorktreePath: string | null;
  readonly heartbeatAt: number;
  readonly expiresAt: number;
}

function mapLoopState(row: Row): StoredLoopStateRow {
  return {
    sessionId: str(row, "session_id"),
    scope: str(row, "scope") === "interactive" ? "interactive" : "loop",
    stateJson: str(row, "state_json"),
    updatedAt: num(row, "updated_at"),
  };
}

function mapRepoLease(row: Row): StoredRepoLeaseRow {
  return {
    canonicalRepoPath: str(row, "canonical_repo_path"),
    sessionId: str(row, "session_id"),
    ownerPid: num(row, "owner_pid"),
    processStartTime: nstr(row, "process_start_time"),
    delegationTokenHash: nstr(row, "delegation_token_hash"),
    delegatedWorktreePath: nstr(row, "delegated_worktree_path"),
    heartbeatAt: num(row, "heartbeat_at"),
    expiresAt: num(row, "expires_at"),
  };
}

/** Pure driver-agnostic store for Mode B loop state and repo/session write leases. */
export function createLoopStore(db: SqlDatabaseLike) {
  function getLoopState(
    sessionId: string,
    scope: LoopStateScope = "loop",
  ): StoredLoopStateRow | null {
    const row = db
      .prepare(`SELECT * FROM belay_loop_state WHERE session_id = ? AND scope = ?`)
      .get(sessionId, scope);
    return row ? mapLoopState(row as Row) : null;
  }

  function putLoopState(row: StoredLoopStateRow): void {
    const scope = row.scope ?? "loop";
    db.prepare(
      `INSERT INTO belay_loop_state (session_id, scope, state_json, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(session_id, scope) DO UPDATE SET
         state_json = excluded.state_json,
         updated_at = excluded.updated_at`,
    ).run(row.sessionId, scope, row.stateJson, row.updatedAt);
  }

  function getRepoLease(canonicalRepoPath: string): StoredRepoLeaseRow | null {
    const row = db
      .prepare(`SELECT * FROM belay_repo_leases WHERE canonical_repo_path = ?`)
      .get(canonicalRepoPath);
    return row ? mapRepoLease(row as Row) : null;
  }

  function putRepoLease(lease: StoredRepoLeaseRow): void {
    db.prepare(
      `INSERT INTO belay_repo_leases
         (canonical_repo_path, session_id, owner_pid, process_start_time, delegation_token_hash, delegated_worktree_path, heartbeat_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(canonical_repo_path) DO UPDATE SET
         session_id = excluded.session_id,
         owner_pid = excluded.owner_pid,
         process_start_time = excluded.process_start_time,
         delegation_token_hash = excluded.delegation_token_hash,
         delegated_worktree_path = excluded.delegated_worktree_path,
         heartbeat_at = excluded.heartbeat_at,
         expires_at = excluded.expires_at`,
    ).run(
      lease.canonicalRepoPath,
      lease.sessionId,
      lease.ownerPid,
      lease.processStartTime,
      lease.delegationTokenHash,
      lease.delegatedWorktreePath,
      lease.heartbeatAt,
      lease.expiresAt,
    );
  }

  function setRepoLeaseDelegation(input: {
    readonly canonicalRepoPath: string;
    readonly sessionId: string;
    readonly ownerPid: number;
    readonly processStartTime: string | null;
    readonly delegationTokenHash: string | null;
    readonly delegatedWorktreePath: string | null;
  }): boolean {
    const res = db
      .prepare(
        `UPDATE belay_repo_leases
         SET delegation_token_hash = ?, delegated_worktree_path = ?
         WHERE canonical_repo_path = ?
           AND session_id = ?
           AND owner_pid = ?
           AND process_start_time IS ?`,
      )
      .run(
        input.delegationTokenHash,
        input.delegatedWorktreePath,
        input.canonicalRepoPath,
        input.sessionId,
        input.ownerPid,
        input.processStartTime,
      );
    return Number(res.changes) > 0;
  }

  function heartbeatRepoLease(input: {
    readonly canonicalRepoPath: string;
    readonly sessionId: string;
    readonly ownerPid: number;
    readonly processStartTime: string | null;
    readonly heartbeatAt: number;
    readonly expiresAt: number;
  }): boolean {
    const res = db
      .prepare(
        `UPDATE belay_repo_leases
         SET heartbeat_at = ?, expires_at = ?
         WHERE canonical_repo_path = ?
           AND session_id = ?
           AND owner_pid = ?
           AND process_start_time IS ?`,
      )
      .run(
        input.heartbeatAt,
        input.expiresAt,
        input.canonicalRepoPath,
        input.sessionId,
        input.ownerPid,
        input.processStartTime,
      );
    return Number(res.changes) > 0;
  }

  function deleteRepoLease(input: {
    readonly canonicalRepoPath: string;
    readonly sessionId: string;
    readonly ownerPid: number;
    readonly processStartTime: string | null;
  }): boolean {
    const res = db
      .prepare(
        `DELETE FROM belay_repo_leases
         WHERE canonical_repo_path = ?
           AND session_id = ?
           AND owner_pid = ?
           AND process_start_time IS ?`,
      )
      .run(input.canonicalRepoPath, input.sessionId, input.ownerPid, input.processStartTime);
    return Number(res.changes) > 0;
  }

  function hasTable(tableName: string): boolean {
    const row = db
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`)
      .get(tableName);
    return row !== undefined;
  }

  return {
    getLoopState,
    putLoopState,
    getRepoLease,
    putRepoLease,
    setRepoLeaseDelegation,
    heartbeatRepoLease,
    deleteRepoLease,
    hasTable,
  };
}

export type LoopStore = ReturnType<typeof createLoopStore>;
