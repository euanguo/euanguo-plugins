import type {
  CommitRecord,
  GateCommandResult,
  GateLedgerRecord,
  GateStatus,
  GateTier,
  WorktreeRecord,
  WorktreeStatus,
} from "../../domain/index.ts";
import {
  CommitRecordSchema,
  GateCommandResultSchema,
  GateLedgerRecordSchema,
  WorktreeRecordSchema,
} from "../../domain/index.ts";
import type { HostJobCommand, SqlDatabaseLike } from "../../ports/index.ts";
import {
  nnum,
  nstr,
  num,
  parseJsonArray,
  parseJsonStringArray,
  type Row,
  str,
} from "./row-helpers.ts";

export interface StoredGateLedger extends GateLedgerRecord {
  readonly repoPath: string;
  readonly commands: readonly HostJobCommand[];
  readonly commandsDigest: string;
  readonly treeContentDigest: string | null;
  readonly startedAt: number;
  readonly updatedAt: number;
  /** Epoch ms at which a settle notification was atomically claimed (null = unclaimed). */
  readonly notifiedAt?: number | null;
  /** Epoch ms at which terminal side-effects (breaker feed) were atomically claimed. */
  readonly terminalHandledAt?: number | null;
}

export interface StoredCommitRecord extends CommitRecord {
  readonly branch: string;
}

export interface StoredWorktreeRecord extends WorktreeRecord {
  readonly label: string;
}

function parseCommands(raw: string): HostJobCommand[] {
  const out: HostJobCommand[] = [];
  for (const item of parseJsonArray(raw)) {
    if (typeof item === "string") {
      out.push(item);
    } else if (Array.isArray(item) && item.every((part) => typeof part === "string")) {
      out.push(item as string[]);
    }
  }
  return out;
}

function mapGateLedger(row: Row): StoredGateLedger {
  const startedAt = num(row, "started_at");
  const base = GateLedgerRecordSchema.parse({
    ledgerId: str(row, "ledger_id"),
    sessionId: str(row, "session_id"),
    tier: str(row, "tier"),
    status: str(row, "status"),
    jobId: nstr(row, "job_id"),
    headSha: nstr(row, "head_sha"),
    treeFingerprintDigest: nstr(row, "tree_fingerprint_digest"),
    commandResults: parseJsonArray(str(row, "results_json")).map((item) =>
      GateCommandResultSchema.parse(item),
    ),
    logPath: nstr(row, "log_path"),
    createdAt: startedAt,
    finishedAt: nnum(row, "finished_at"),
  });
  return {
    ...base,
    repoPath: str(row, "repo_path"),
    commands: parseCommands(str(row, "commands_json")),
    commandsDigest: str(row, "commands_digest"),
    treeContentDigest: nstr(row, "tree_content_digest"),
    startedAt,
    updatedAt: num(row, "updated_at"),
    notifiedAt: nnum(row, "notified_at"),
    terminalHandledAt: nnum(row, "terminal_handled_at"),
  };
}

function mapCommit(row: Row): StoredCommitRecord {
  const reversibility = nstr(row, "reversibility");
  const base = CommitRecordSchema.parse({
    commitId: str(row, "commit_id"),
    sessionId: str(row, "session_id"),
    repoPath: str(row, "repo_path"),
    sha: str(row, "commit_sha"),
    parentSha: nstr(row, "parent_sha"),
    message: str(row, "message"),
    paths: parseJsonStringArray(str(row, "paths_json")),
    gateLedgerId: nstr(row, "gate_ledger_id"),
    ...(reversibility !== null ? { reversibility } : {}),
    createdAt: num(row, "created_at"),
  });
  return {
    ...base,
    branch: str(row, "branch"),
  };
}

function mapWorktree(row: Row): StoredWorktreeRecord {
  const base = WorktreeRecordSchema.parse({
    worktreeId: str(row, "worktree_id"),
    sessionId: str(row, "session_id"),
    repoPath: str(row, "repo_path"),
    worktreePath: str(row, "worktree_path"),
    branch: str(row, "branch"),
    baseSha: str(row, "base_sha"),
    headSha: nstr(row, "head_sha"),
    status: str(row, "status"),
    createdAt: num(row, "created_at"),
    updatedAt: num(row, "updated_at"),
  });
  return {
    ...base,
    label: str(row, "label"),
  };
}

/** Pure driver-agnostic store for gate ledgers, local commits, and managed worktrees. */
export function createWorkspaceStore(db: SqlDatabaseLike) {
  function putGateLedger(record: StoredGateLedger): void {
    const valid = GateLedgerRecordSchema.parse({
      ledgerId: record.ledgerId,
      sessionId: record.sessionId,
      tier: record.tier,
      status: record.status,
      jobId: record.jobId,
      headSha: record.headSha,
      treeFingerprintDigest: record.treeFingerprintDigest,
      commandResults: record.commandResults,
      logPath: record.logPath,
      createdAt: record.startedAt,
      finishedAt: record.finishedAt,
    });
    db.prepare(
      `INSERT INTO belay_gate_ledgers
         (ledger_id, session_id, repo_path, tier, status, head_sha, tree_fingerprint_digest, tree_content_digest, commands_json, commands_digest, results_json, job_id, log_path, notified_at, terminal_handled_at, started_at, finished_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(ledger_id) DO UPDATE SET
         status = excluded.status,
         results_json = excluded.results_json,
         job_id = excluded.job_id,
         log_path = excluded.log_path,
         finished_at = excluded.finished_at,
         notified_at = COALESCE(excluded.notified_at, belay_gate_ledgers.notified_at),
         terminal_handled_at = COALESCE(belay_gate_ledgers.terminal_handled_at, excluded.terminal_handled_at),
         updated_at = excluded.updated_at`,
    ).run(
      valid.ledgerId,
      valid.sessionId,
      record.repoPath,
      valid.tier,
      valid.status,
      valid.headSha,
      valid.treeFingerprintDigest,
      record.treeContentDigest,
      JSON.stringify(record.commands),
      record.commandsDigest.toLowerCase(),
      JSON.stringify(valid.commandResults),
      valid.jobId,
      valid.logPath,
      record.notifiedAt ?? null,
      record.terminalHandledAt ?? null,
      record.startedAt,
      valid.finishedAt,
      record.updatedAt,
    );
  }

  function getGateLedger(ledgerId: string): StoredGateLedger | null {
    const row = db.prepare(`SELECT * FROM belay_gate_ledgers WHERE ledger_id = ?`).get(ledgerId);
    return row ? mapGateLedger(row as Row) : null;
  }

  function getLatestGateLedger(sessionId: string): StoredGateLedger | null {
    const row = db
      .prepare(
        `SELECT * FROM belay_gate_ledgers WHERE session_id = ? ORDER BY updated_at DESC LIMIT 1`,
      )
      .get(sessionId);
    return row ? mapGateLedger(row as Row) : null;
  }

  function listGateLedgers(sessionId: string): StoredGateLedger[] {
    const rows = db
      .prepare(
        `SELECT * FROM belay_gate_ledgers WHERE session_id = ? ORDER BY started_at DESC, rowid DESC`,
      )
      .all(sessionId);
    return (rows as Row[]).map(mapGateLedger);
  }

  function findFreshPassedGate(input: {
    readonly repoPath: string;
    readonly tier: GateTier;
    readonly headSha: string | null;
    readonly treeFingerprintDigest: string;
    readonly treeContentDigest?: string;
    readonly commandsDigest: string;
  }): StoredGateLedger | null {
    const cmdDigest = input.commandsDigest.toLowerCase();
    let row: unknown;
    if (input.treeContentDigest !== undefined) {
      // Content-addressed freshness: HEAD is deliberately excluded so a guarded commit of
      // already-tested bytes, equal-tree amend, or rebase never invalidates a passed gate.
      row = db
        .prepare(
          `SELECT * FROM belay_gate_ledgers
           WHERE repo_path = ? AND tier = ?
             AND lower(tree_content_digest) = ? AND lower(commands_digest) = ?
             AND status = 'passed'
           ORDER BY finished_at DESC, updated_at DESC LIMIT 1`,
        )
        .get(input.repoPath, input.tier, input.treeContentDigest.toLowerCase(), cmdDigest);
    } else {
      const digest = input.treeFingerprintDigest.toLowerCase();
      row =
        input.headSha === null
          ? db
              .prepare(
                `SELECT * FROM belay_gate_ledgers
                 WHERE repo_path = ? AND tier = ? AND head_sha IS NULL
                   AND lower(tree_fingerprint_digest) = ? AND lower(commands_digest) = ?
                   AND status = 'passed'
                 ORDER BY finished_at DESC, updated_at DESC LIMIT 1`,
              )
              .get(input.repoPath, input.tier, digest, cmdDigest)
          : db
              .prepare(
                `SELECT * FROM belay_gate_ledgers
                 WHERE repo_path = ? AND tier = ? AND lower(head_sha) = ?
                   AND lower(tree_fingerprint_digest) = ? AND lower(commands_digest) = ?
                   AND status = 'passed'
                 ORDER BY finished_at DESC, updated_at DESC LIMIT 1`,
              )
              .get(input.repoPath, input.tier, input.headSha.toLowerCase(), digest, cmdDigest);
    }
    return row ? mapGateLedger(row as Row) : null;
  }

  /** All still-running gate ledgers (oldest first) for startup crash/restart reconciliation. */
  function listRunningGateLedgers(): StoredGateLedger[] {
    const rows = db
      .prepare(
        `SELECT * FROM belay_gate_ledgers WHERE status = 'running' ORDER BY started_at ASC, rowid ASC`,
      )
      .all();
    return (rows as Row[]).map(mapGateLedger);
  }

  /** Atomically claims the settle-notification lock (`notified_at IS NULL`). */
  function markGateNotified(ledgerId: string, nowMs: number): boolean {
    const res = db
      .prepare(
        `UPDATE belay_gate_ledgers SET notified_at = ?
         WHERE ledger_id = ? AND notified_at IS NULL`,
      )
      .run(nowMs, ledgerId);
    return Number(res.changes) > 0;
  }

  /** Atomically claims terminal side-effects (breaker feed) exactly once per ledger. */
  function claimGateTerminalHandled(ledgerId: string, nowMs: number): boolean {
    const res = db
      .prepare(
        `UPDATE belay_gate_ledgers SET terminal_handled_at = ?
         WHERE ledger_id = ? AND terminal_handled_at IS NULL`,
      )
      .run(nowMs, ledgerId);
    return Number(res.changes) > 0;
  }

  /** Releases a claimed notification lock so a later reconcile pass can retry delivery. */
  function releaseGateNotified(ledgerId: string, expectedNotifiedAt: number): boolean {
    const res = db
      .prepare(
        `UPDATE belay_gate_ledgers SET notified_at = NULL
         WHERE ledger_id = ? AND notified_at = ?`,
      )
      .run(ledgerId, expectedNotifiedAt);
    return Number(res.changes) > 0;
  }

  function cancelGateLedger(ledgerId: string, finishedAt: number, updatedAt: number): boolean {
    const res = db
      .prepare(
        `UPDATE belay_gate_ledgers
         SET status = 'cancelled',
             finished_at = COALESCE(finished_at, ?),
             updated_at = ?
         WHERE ledger_id = ? AND status = 'running'`,
      )
      .run(finishedAt, updatedAt, ledgerId);
    return Number(res.changes) > 0;
  }

  function updateGateLedger(input: {
    readonly ledgerId: string;
    readonly status: GateStatus;
    readonly jobId?: string | null;
    readonly commandResults?: readonly GateCommandResult[];
    readonly logPath?: string | null;
    readonly finishedAt?: number | null;
    readonly updatedAt: number;
  }): boolean {
    const resultsJson =
      input.commandResults !== undefined ? JSON.stringify(input.commandResults) : null;
    const res = db
      .prepare(
        `UPDATE belay_gate_ledgers
         SET status = ?,
             job_id = COALESCE(?, job_id),
             results_json = COALESCE(?, results_json),
             log_path = COALESCE(?, log_path),
             finished_at = COALESCE(?, finished_at),
             updated_at = ?
         WHERE ledger_id = ?`,
      )
      .run(
        input.status,
        input.jobId ?? null,
        resultsJson,
        input.logPath ?? null,
        input.finishedAt ?? null,
        input.updatedAt,
        input.ledgerId,
      );
    return Number(res.changes) > 0;
  }

  function putCommit(record: StoredCommitRecord): void {
    const valid = CommitRecordSchema.parse({
      commitId: record.commitId,
      sessionId: record.sessionId,
      repoPath: record.repoPath,
      sha: record.sha,
      parentSha: record.parentSha,
      message: record.message,
      paths: record.paths,
      gateLedgerId: record.gateLedgerId,
      ...(record.reversibility !== undefined ? { reversibility: record.reversibility } : {}),
      createdAt: record.createdAt,
    });
    db.prepare(
      `INSERT INTO belay_commits
         (commit_id, session_id, repo_path, branch, commit_sha, parent_sha, message, paths_json, gate_ledger_id, reversibility, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      valid.commitId,
      valid.sessionId,
      valid.repoPath,
      record.branch,
      valid.sha,
      valid.parentSha,
      valid.message,
      JSON.stringify(valid.paths),
      valid.gateLedgerId,
      valid.reversibility ?? null,
      valid.createdAt,
    );
  }

  function listCommits(sessionId: string): StoredCommitRecord[] {
    const rows = db
      .prepare(`SELECT * FROM belay_commits WHERE session_id = ? ORDER BY created_at DESC`)
      .all(sessionId);
    return (rows as Row[]).map(mapCommit);
  }

  function putWorktree(record: StoredWorktreeRecord): void {
    const valid = WorktreeRecordSchema.parse({
      worktreeId: record.worktreeId,
      sessionId: record.sessionId,
      repoPath: record.repoPath,
      worktreePath: record.worktreePath,
      branch: record.branch,
      baseSha: record.baseSha,
      headSha: record.headSha,
      status: record.status,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    });
    db.prepare(
      `INSERT INTO belay_worktrees
         (worktree_id, session_id, repo_path, label, branch, worktree_path, base_sha, head_sha, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(worktree_id) DO UPDATE SET
         head_sha = excluded.head_sha,
         status = excluded.status,
         updated_at = excluded.updated_at`,
    ).run(
      valid.worktreeId,
      valid.sessionId,
      valid.repoPath,
      record.label,
      valid.branch,
      valid.worktreePath,
      valid.baseSha,
      valid.headSha,
      valid.status,
      valid.createdAt,
      valid.updatedAt,
    );
  }

  function getWorktree(worktreeId: string): StoredWorktreeRecord | null {
    const row = db.prepare(`SELECT * FROM belay_worktrees WHERE worktree_id = ?`).get(worktreeId);
    return row ? mapWorktree(row as Row) : null;
  }

  function listWorktrees(sessionId: string, status?: WorktreeStatus): StoredWorktreeRecord[] {
    const rows =
      status !== undefined
        ? db
            .prepare(
              `SELECT * FROM belay_worktrees WHERE session_id = ? AND status = ? ORDER BY created_at DESC`,
            )
            .all(sessionId, status)
        : db
            .prepare(`SELECT * FROM belay_worktrees WHERE session_id = ? ORDER BY created_at DESC`)
            .all(sessionId);
    return (rows as Row[]).map(mapWorktree);
  }

  function updateWorktreeStatus(input: {
    readonly worktreeId: string;
    readonly status: WorktreeStatus;
    readonly headSha?: string | null;
    readonly updatedAt: number;
  }): boolean {
    const res = db
      .prepare(
        `UPDATE belay_worktrees
         SET status = ?, head_sha = COALESCE(?, head_sha), updated_at = ?
         WHERE worktree_id = ?`,
      )
      .run(input.status, input.headSha ?? null, input.updatedAt, input.worktreeId);
    return Number(res.changes) > 0;
  }

  return {
    putGateLedger,
    getGateLedger,
    getLatestGateLedger,
    listGateLedgers,
    findFreshPassedGate,
    listRunningGateLedgers,
    claimGateTerminalHandled,
    markGateNotified,
    releaseGateNotified,
    cancelGateLedger,
    updateGateLedger,
    putCommit,
    listCommits,
    putWorktree,
    getWorktree,
    listWorktrees,
    updateWorktreeStatus,
  };
}

export type WorkspaceStore = ReturnType<typeof createWorkspaceStore>;
