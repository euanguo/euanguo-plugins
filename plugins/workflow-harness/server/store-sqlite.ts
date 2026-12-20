import type { BlockingSeverity, FindingState, GateLedgerRecord, GateTier, ReviewRoundRecord, ReviewRoundStatus, ReviewSeatRecord, SessionCommitRecord, SessionEventRecord, SessionPhaseView, SessionStatus, SessionWorktreeRecord, TreeFingerprint } from "../lib/domain-types.ts";
import { bool, mapCommit, mapEvent, mapFinding, mapGate, mapPhase, mapSeat, mapSession, mapWorktree, num, nnum, nstr, parseJson, str, type SessionRecord, type SqlRow as Row } from "./store-mappers.ts";
import { createSessionLineageStore, SESSION_SELECT } from "./store-lineage.ts";
/** Typed SQLite repository for v2 session, gate, review, finding, commit, and worktree tables. */
export type { SessionRecord } from "./store-mappers.ts";
export interface SqlStatementLike {
  get(...params: unknown[]): unknown; all(...params: unknown[]): unknown[];
  run(...params: unknown[]): { changes: number | bigint; lastInsertRowid?: number | bigint };
}
export interface SqlDatabaseLike { prepare(sql: string): SqlStatementLike; exec(sql: string): void; }
const GATE_SELECT = `SELECT g.*, m.caller_thread_id AS meta_caller_thread_id, m.log_path AS meta_log_path, e.command_results_json AS evidence_command_results_json, e.reused_from_ledger_id AS evidence_reused_from_ledger_id FROM wh_gate_ledgers g LEFT JOIN wh_gate_ledger_meta m ON m.ledger_id = g.id LEFT JOIN wh_gate_ledger_evidence e ON e.ledger_id = g.id`;
const ROUND_SELECT = `SELECT r.*, m.repo_path AS meta_repo_path, m.readonly_digest AS meta_readonly_digest, m.profile_id AS meta_profile_id, m.heterogeneity AS meta_heterogeneity, m.skill_names_json AS meta_skill_names_json, rt.instructions AS rt_instructions, rt.isolation_mode AS rt_isolation_mode, rt.snapshot_path AS rt_snapshot_path, rt.snapshot_tree_sha AS rt_snapshot_tree_sha, rt.prev_round_id AS rt_prev_round_id, rt.prev_round_tree_sha AS rt_prev_round_tree_sha, rt.diff_spill_path AS rt_diff_spill_path, rt.soft_timeout_min AS rt_soft_timeout_min, rt.hard_timeout_min AS rt_hard_timeout_min, rt.round_hard_cap_at AS rt_round_hard_cap_at FROM wh_review_rounds r LEFT JOIN wh_review_round_meta m ON m.round_id = r.id LEFT JOIN wh_review_round_runtime rt ON rt.round_id = r.id`;
const SEAT_SELECT = `SELECT s.*, sm.soft_deadline_at AS meta_soft_deadline_at, sm.hard_deadline_at AS meta_hard_deadline_at, sm.nudged_at AS meta_nudged_at, sm.cascade_reason AS meta_cascade_reason FROM wh_review_seats s LEFT JOIN wh_review_seat_meta sm ON sm.seat_id = s.id`;
const WORKTREE_SELECT = `SELECT w.*, wm.environment_id AS meta_environment_id, wm.host_id AS meta_host_id, wm.backing AS meta_backing FROM wh_session_worktrees w LEFT JOIN wh_worktree_meta wm ON wm.worktree_id = w.id`;
export interface ReviewRoundRuntimeInput {
  readonly instructions: string | null; readonly isolationMode: "snapshot" | "inplace";
  readonly snapshotPath: string | null; readonly snapshotTreeSha: string | null;
  readonly prevRoundId: string | null; readonly prevRoundTreeSha: string | null;
  readonly diffSpillPath: string | null; readonly softTimeoutMin: number | null;
  readonly hardTimeoutMin: number | null; readonly roundHardCapAt: number | null;
}
export function createWorkflowSqliteStore(db: SqlDatabaseLike) {
  function listSeatsForRound(roundId: string): ReviewSeatRecord[] {
    const rows = db.prepare(`${SEAT_SELECT} WHERE s.round_id = ? ORDER BY s.started_at ASC, s.seat_key ASC`).all(roundId) as Row[];
    return rows.map(mapSeat);
  }
  function putReviewRoundRuntime(roundId: string, runtime: ReviewRoundRuntimeInput): void {
    db.prepare(
      `INSERT INTO wh_review_round_runtime (round_id, instructions, isolation_mode, snapshot_path, snapshot_tree_sha, prev_round_id, prev_round_tree_sha, diff_spill_path, soft_timeout_min, hard_timeout_min, round_hard_cap_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(round_id) DO UPDATE SET instructions = excluded.instructions, isolation_mode = excluded.isolation_mode, snapshot_path = excluded.snapshot_path, snapshot_tree_sha = excluded.snapshot_tree_sha, prev_round_id = excluded.prev_round_id, prev_round_tree_sha = excluded.prev_round_tree_sha, diff_spill_path = excluded.diff_spill_path, soft_timeout_min = excluded.soft_timeout_min, hard_timeout_min = excluded.hard_timeout_min, round_hard_cap_at = excluded.round_hard_cap_at`,
    ).run(roundId, runtime.instructions, runtime.isolationMode, runtime.snapshotPath, runtime.snapshotTreeSha, runtime.prevRoundId, runtime.prevRoundTreeSha, runtime.diffSpillPath, runtime.softTimeoutMin, runtime.hardTimeoutMin, runtime.roundHardCapAt);
  }
  function mapRound(r: Row): ReviewRoundRecord {
    const id = str(r, "id");
    return {
      id, sessionId: str(r, "session_id"), status: str(r, "status") as ReviewRoundStatus,
      diffBaseRef: str(r, "diff_base_ref"), repoPath: nstr(r, "meta_repo_path"), profileId: nstr(r, "meta_profile_id"),
      heterogeneity: nstr(r, "meta_heterogeneity") as ReviewRoundRecord["heterogeneity"],
      skillNames: parseJson<string[] | null>(r["meta_skill_names_json"], null),
      minBlockingSeverity: str(r, "min_blocking_severity") as BlockingSeverity,
      beforeFingerprint: parseJson<TreeFingerprint | null>(r["before_fingerprint_json"], null),
      readonlyDigest: nstr(r, "meta_readonly_digest"), summary: nstr(r, "summary"), spillPath: nstr(r, "spill_path"),
      notified: bool(r, "notified"), createdAt: num(r, "created_at"), finishedAt: nnum(r, "finished_at"),
      instructions: nstr(r, "rt_instructions"), isolationMode: nstr(r, "rt_isolation_mode") as ReviewRoundRecord["isolationMode"],
      snapshotPath: nstr(r, "rt_snapshot_path"), snapshotTreeSha: nstr(r, "rt_snapshot_tree_sha"),
      prevRoundId: nstr(r, "rt_prev_round_id"), prevRoundTreeSha: nstr(r, "rt_prev_round_tree_sha"),
      diffSpillPath: nstr(r, "rt_diff_spill_path"), softTimeoutMin: nnum(r, "rt_soft_timeout_min"),
      hardTimeoutMin: nnum(r, "rt_hard_timeout_min"), roundHardCapAt: nnum(r, "rt_round_hard_cap_at"),
      seats: listSeatsForRound(id),
    };
  }
  return {
    ...createSessionLineageStore(db),
    getConfigSync(key: string): unknown {
      const row = db.prepare(`SELECT value_json FROM wh_config WHERE key = ?`).get(key) as Row | undefined;
      return row ? parseJson<unknown>(row["value_json"], null) : null;
    },
    setConfigSync(key: string, value: unknown, nowMs = Date.now()): void {
      db.prepare(
        `INSERT INTO wh_config (key, value_json, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      ).run(key, JSON.stringify(value), nowMs);
    },
    putSession(session: SessionRecord): void {
      db.prepare(
        `INSERT INTO wh_sessions (
           id, project_id, project_key, host_id, environment_id, repo_path, base_branch, base_sha,
           origin_thread_id, title, task, playbook_id, playbook_scope, active_phase_id, status,
           checkpoint_sha, signoff_approved_at, signoff_note, decisions_json, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           base_sha = excluded.base_sha, active_phase_id = excluded.active_phase_id,
           status = excluded.status, checkpoint_sha = excluded.checkpoint_sha,
           signoff_approved_at = excluded.signoff_approved_at, signoff_note = excluded.signoff_note,
           decisions_json = excluded.decisions_json, updated_at = excluded.updated_at`,
      ).run(
        session.sessionId, session.projectId, session.projectKey, session.hostId, session.environmentId,
        session.repoPath, session.baseBranch, session.baseSha, session.originThreadId, session.title,
        session.task, session.playbookId, session.playbookScope, session.activePhaseId, session.status,
        session.checkpointSha, session.signoffApprovedAt, session.signoffNote,
        JSON.stringify(session.decisions), session.createdAt, session.updatedAt,
      );
    },
    updateSessionHostId(sessionId: string, hostId: string, environmentId?: string): void {
      db.prepare(
        `UPDATE wh_sessions
         SET host_id = ?, environment_id = COALESCE(?, environment_id), updated_at = ?
         WHERE id = ?`,
      ).run(hostId, environmentId ?? null, Date.now(), sessionId);
    },
    rebindSessionOriginThread(sessionId: string, originThreadId: string, updatedAt: number): void {
      db.prepare(
        `UPDATE wh_sessions SET origin_thread_id = ?, updated_at = ? WHERE id = ?`,
      ).run(originThreadId, updatedAt, sessionId);
    },
    getSession(sessionId: string): SessionRecord | null {
      const row = db.prepare(`${SESSION_SELECT} WHERE s.id = ?`).get(sessionId) as Row | undefined;
      return row ? mapSession(row) : null;
    },
    findLatestSessionByThread(threadId: string): SessionRecord | null {
      const row = db.prepare(
        `${SESSION_SELECT} WHERE s.origin_thread_id = ? ORDER BY s.updated_at DESC LIMIT 1`,
      ).get(threadId) as Row | undefined;
      return row ? mapSession(row) : null;
    },
    findLatestSessionByThreadAndRepo(threadId: string, repoPath: string): SessionRecord | null {
      const row = db.prepare(
        `${SESSION_SELECT} WHERE s.origin_thread_id = ? AND s.repo_path = ? ORDER BY s.updated_at DESC LIMIT 1`,
      ).get(threadId, repoPath) as Row | undefined;
      return row ? mapSession(row) : null;
    },
    findLatestSessionByRepo(repoPath: string): SessionRecord | null {
      const row = db.prepare(
        `${SESSION_SELECT} WHERE s.repo_path = ? ORDER BY s.updated_at DESC LIMIT 1`,
      ).get(repoPath) as Row | undefined;
      return row ? mapSession(row) : null;
    },
    listActiveSessionsByThread(threadId: string, excludeSessionId?: string): SessionRecord[] {
      const rows = excludeSessionId
        ? db.prepare(
            `${SESSION_SELECT} WHERE s.origin_thread_id = ? AND s.id != ? AND s.status IN ('active', 'awaiting_signoff') ORDER BY s.updated_at DESC LIMIT 16`,
          ).all(threadId, excludeSessionId) as Row[]
        : db.prepare(
            `${SESSION_SELECT} WHERE s.origin_thread_id = ? AND s.status IN ('active', 'awaiting_signoff') ORDER BY s.updated_at DESC LIMIT 16`,
          ).all(threadId) as Row[];
      return rows.map(mapSession);
    },
    listSessions(filter?: { readonly projectId?: string; readonly status?: SessionStatus; readonly limit?: number }): SessionRecord[] {
      const clauses: string[] = [];
      const params: unknown[] = [];
      if (filter?.projectId) { clauses.push("s.project_id = ?"); params.push(filter.projectId); }
      if (filter?.status) { clauses.push("s.status = ?"); params.push(filter.status); }
      const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
      const limit = Math.min(200, Math.max(1, filter?.limit ?? 50));
      const rows = db.prepare(`${SESSION_SELECT} ${where} ORDER BY s.updated_at DESC LIMIT ?`).all(...params, limit) as Row[];
      return rows.map(mapSession);
    },
    countSessions(filter?: { readonly projectId?: string; readonly status?: SessionStatus }): number {
      const clauses: string[] = [];
      const params: unknown[] = [];
      if (filter?.projectId) { clauses.push("project_id = ?"); params.push(filter.projectId); }
      if (filter?.status) { clauses.push("status = ?"); params.push(filter.status); }
      const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
      const row = db.prepare(`SELECT COUNT(*) AS cnt FROM wh_sessions ${where}`).get(...params) as Row | undefined;
      return row ? num(row, "cnt") : 0;
    },
    putPhase(sessionId: string, phase: SessionPhaseView): void {
      db.prepare(
        `INSERT INTO wh_phase_states (
           session_id, phase_id, title, kind, status, visit_count, note, optional,
           skill_pack_id, require_gate_tier, require_zero_blocking, require_human_signoff,
           allow_multi_commit, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id, phase_id) DO UPDATE SET
           status = excluded.status, visit_count = excluded.visit_count,
           note = excluded.note, updated_at = excluded.updated_at`,
      ).run(
        sessionId, phase.phaseId, phase.title, phase.kind, phase.status, phase.visitCount,
        phase.note, phase.optional ? 1 : 0, phase.skillPackId, phase.requireGateTier,
        phase.requireZeroBlockingFindings ? 1 : 0, phase.requireHumanSignoff ? 1 : 0,
        phase.allowMultiCommit ? 1 : 0, phase.updatedAt,
      );
    },
    listPhases(sessionId: string): SessionPhaseView[] {
      const rows = db.prepare(`SELECT * FROM wh_phase_states WHERE session_id = ? ORDER BY rowid ASC`).all(sessionId) as Row[];
      return rows.map(mapPhase);
    },
    putGateLedger(entry: GateLedgerRecord): void {
      db.prepare(
        `INSERT INTO wh_gate_ledgers (
           id, session_id, tier, status, commands_json, command_set_hash, tree_fingerprint_json,
           head_sha, exit_code, timed_out, duration_ms, output_tail, spill_path, job_id, created_at, finished_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           status = excluded.status, tree_fingerprint_json = excluded.tree_fingerprint_json,
           head_sha = excluded.head_sha, exit_code = excluded.exit_code, timed_out = excluded.timed_out,
           duration_ms = excluded.duration_ms, output_tail = excluded.output_tail,
           spill_path = excluded.spill_path, job_id = excluded.job_id, finished_at = excluded.finished_at`,
      ).run(
        entry.id, entry.sessionId, entry.tier, entry.status, JSON.stringify(entry.commands),
        entry.commandSetHash, entry.treeFingerprint ? JSON.stringify(entry.treeFingerprint) : null,
        entry.headSha, entry.exitCode, entry.timedOut ? 1 : 0, entry.durationMs,
        entry.outputTail, entry.spillPath, entry.jobId, entry.createdAt, entry.finishedAt,
      );
      db.prepare(
        `INSERT INTO wh_gate_ledger_meta (ledger_id, caller_thread_id, log_path)
         VALUES (?, ?, ?)
         ON CONFLICT(ledger_id) DO UPDATE SET
           caller_thread_id = COALESCE(excluded.caller_thread_id, wh_gate_ledger_meta.caller_thread_id),
           log_path = COALESCE(excluded.log_path, wh_gate_ledger_meta.log_path)`,
      ).run(entry.id, entry.callerThreadId ?? null, entry.spillPath ?? null);
      db.prepare(
        `INSERT INTO wh_gate_ledger_evidence (ledger_id, command_results_json, reused_from_ledger_id)
         VALUES (?, ?, ?)
         ON CONFLICT(ledger_id) DO UPDATE SET
           command_results_json = COALESCE(excluded.command_results_json, wh_gate_ledger_evidence.command_results_json),
           reused_from_ledger_id = COALESCE(excluded.reused_from_ledger_id, wh_gate_ledger_evidence.reused_from_ledger_id)`,
      ).run(
        entry.id,
        entry.commandResults ? JSON.stringify(entry.commandResults) : null,
        entry.reusedFromLedgerId ?? null,
      );
    },
    getGateLedger(id: string): GateLedgerRecord | null {
      const row = db.prepare(`${GATE_SELECT} WHERE g.id = ?`).get(id) as Row | undefined;
      return row ? mapGate(row) : null;
    },
    listGateLedgers(sessionId: string, tier?: GateTier): GateLedgerRecord[] {
      const rows = tier
        ? db.prepare(`${GATE_SELECT} WHERE g.session_id = ? AND g.tier = ? ORDER BY g.created_at DESC LIMIT 100`).all(sessionId, tier) as Row[]
        : db.prepare(`${GATE_SELECT} WHERE g.session_id = ? ORDER BY g.created_at DESC LIMIT 100`).all(sessionId) as Row[];
      return rows.map(mapGate);
    },
    listRunningGateLedgers(): GateLedgerRecord[] {
      const rows = db.prepare(`${GATE_SELECT} WHERE g.status = 'running'`).all() as Row[];
      return rows.map(mapGate);
    },
    putReviewRound(round: Omit<ReviewRoundRecord, "seats">): void {
      db.prepare(
        `INSERT INTO wh_review_rounds (
           id, session_id, status, diff_base_ref, min_blocking_severity, before_fingerprint_json,
           summary, spill_path, notified, created_at, finished_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           status = excluded.status, summary = excluded.summary, spill_path = excluded.spill_path,
           notified = excluded.notified, finished_at = excluded.finished_at`,
      ).run(
        round.id, round.sessionId, round.status, round.diffBaseRef, round.minBlockingSeverity,
        round.beforeFingerprint ? JSON.stringify(round.beforeFingerprint) : null,
        round.summary, round.spillPath, round.notified ? 1 : 0, round.createdAt, round.finishedAt,
      );
      db.prepare(
        `INSERT INTO wh_review_round_meta (
           round_id, repo_path, readonly_digest, profile_id, heterogeneity, skill_names_json
         ) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(round_id) DO UPDATE SET
           repo_path = excluded.repo_path, readonly_digest = excluded.readonly_digest,
           profile_id = excluded.profile_id, heterogeneity = excluded.heterogeneity,
           skill_names_json = excluded.skill_names_json`,
      ).run(
        round.id, round.repoPath, round.readonlyDigest, round.profileId, round.heterogeneity,
        round.skillNames ? JSON.stringify(round.skillNames) : null,
      );
      const hasRuntime = round.instructions !== undefined || round.isolationMode !== undefined
        || round.snapshotPath !== undefined || round.snapshotTreeSha !== undefined
        || round.prevRoundId !== undefined || round.prevRoundTreeSha !== undefined
        || round.diffSpillPath !== undefined || round.softTimeoutMin !== undefined
        || round.hardTimeoutMin !== undefined || round.roundHardCapAt !== undefined;
      if (hasRuntime) {
        putReviewRoundRuntime(round.id, {
          instructions: round.instructions ?? null,
          isolationMode: round.isolationMode ?? "inplace",
          snapshotPath: round.snapshotPath ?? null,
          snapshotTreeSha: round.snapshotTreeSha ?? null,
          prevRoundId: round.prevRoundId ?? null,
          prevRoundTreeSha: round.prevRoundTreeSha ?? null,
          diffSpillPath: round.diffSpillPath ?? null,
          softTimeoutMin: round.softTimeoutMin ?? null,
          hardTimeoutMin: round.hardTimeoutMin ?? null,
          roundHardCapAt: round.roundHardCapAt ?? null,
        });
      }
    },
    putReviewRoundRuntime,
    getReviewRound(roundId: string): ReviewRoundRecord | null {
      const row = db.prepare(`${ROUND_SELECT} WHERE r.id = ?`).get(roundId) as Row | undefined;
      return row ? mapRound(row) : null;
    },
    listReviewRounds(sessionId: string): ReviewRoundRecord[] {
      const rows = db.prepare(`${ROUND_SELECT} WHERE r.session_id = ? ORDER BY r.created_at DESC LIMIT 64`).all(sessionId) as Row[];
      return rows.map(mapRound);
    },
    listRunningReviewRounds(): ReviewRoundRecord[] {
      const rows = db.prepare(`${ROUND_SELECT} WHERE r.status = 'running'`).all() as Row[];
      return rows.map(mapRound);
    },
    putReviewSeat(seat: ReviewSeatRecord): void {
      db.prepare(
        `INSERT INTO wh_review_seats (
           id, round_id, session_id, seat_key, angle, fence, status, thread_id,
           provider_id, model, vendor_family, degraded, verdict_json, error, started_at, finished_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           status = excluded.status, thread_id = excluded.thread_id,
           verdict_json = excluded.verdict_json, error = excluded.error, finished_at = excluded.finished_at`,
      ).run(
        seat.id, seat.roundId, seat.sessionId, seat.seatKey, seat.angle, seat.fence, seat.status,
        seat.threadId, seat.providerId, seat.model, seat.vendorFamily, seat.degraded ? 1 : 0,
        seat.verdict ? JSON.stringify(seat.verdict) : null, seat.error, seat.startedAt, seat.finishedAt,
      );
    },
    putReviewSeatMeta(meta: { readonly seatId: string; readonly softDeadlineAt: number | null; readonly hardDeadlineAt: number | null; readonly nudgedAt?: number | null; readonly cascadeReason?: string | null }): void {
      db.prepare(
        `INSERT INTO wh_review_seat_meta (seat_id, soft_deadline_at, hard_deadline_at, nudged_at, cascade_reason)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(seat_id) DO UPDATE SET
           soft_deadline_at = excluded.soft_deadline_at,
           hard_deadline_at = excluded.hard_deadline_at,
           nudged_at = COALESCE(excluded.nudged_at, wh_review_seat_meta.nudged_at),
           cascade_reason = COALESCE(excluded.cascade_reason, wh_review_seat_meta.cascade_reason)`,
      ).run(meta.seatId, meta.softDeadlineAt, meta.hardDeadlineAt, meta.nudgedAt ?? null, meta.cascadeReason ?? null);
    },
    findActiveSeatByThread(threadId: string): ReviewSeatRecord | null {
      const row = db.prepare(
        `${SEAT_SELECT} WHERE s.thread_id = ? AND s.status IN ('pending', 'running') ORDER BY s.started_at DESC LIMIT 1`,
      ).get(threadId) as Row | undefined;
      return row ? mapSeat(row) : null;
    },
    findAnySeatByThread(threadId: string): ReviewSeatRecord | null {
      const row = db.prepare(
        `${SEAT_SELECT} WHERE s.thread_id = ? ORDER BY s.started_at DESC LIMIT 1`,
      ).get(threadId) as Row | undefined;
      return row ? mapSeat(row) : null;
    },
    putFinding(sessionId: string, finding: FindingState): void {
      db.prepare(
        `INSERT INTO wh_findings (
           session_id, finding_key, chain_key, severity, status, title, detail, file, line,
           proof, raised_by_json, dispute_count, dispute_reason, waive_reason, closed_by, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id, finding_key) DO UPDATE SET
           chain_key = excluded.chain_key, severity = excluded.severity, status = excluded.status,
           title = excluded.title, detail = excluded.detail, file = excluded.file, line = excluded.line,
           proof = excluded.proof, raised_by_json = excluded.raised_by_json,
           dispute_count = excluded.dispute_count, dispute_reason = excluded.dispute_reason,
           waive_reason = excluded.waive_reason, closed_by = excluded.closed_by, updated_at = excluded.updated_at`,
      ).run(
        sessionId, finding.findingKey, finding.chainKey, finding.severity, finding.status,
        finding.title, finding.detail, finding.file, finding.line, finding.proof,
        JSON.stringify(finding.raisedBy), finding.disputeCount, finding.disputeReason ?? null,
        finding.waiveReason ?? null, finding.closedBy, finding.updatedAt,
      );
      const anchor = finding.symbolAnchor?.trim();
      if (anchor && anchor.length > 0) {
        db.prepare(`INSERT INTO wh_finding_meta (session_id, finding_key, symbol_anchor) VALUES (?, ?, ?) ON CONFLICT(session_id, finding_key) DO UPDATE SET symbol_anchor = excluded.symbol_anchor`).run(sessionId, finding.findingKey, anchor.slice(0, 160));
      }
    },
    listFindings(sessionId: string): FindingState[] {
      const rows = db.prepare(`SELECT f.*, fm.symbol_anchor AS meta_symbol_anchor FROM wh_findings f LEFT JOIN wh_finding_meta fm ON fm.session_id = f.session_id AND fm.finding_key = f.finding_key WHERE f.session_id = ? ORDER BY f.updated_at DESC`).all(sessionId) as Row[];
      return rows.map(mapFinding);
    },
    putWorktree(wt: SessionWorktreeRecord, hostId?: string | null): void {
      db.prepare(
        `INSERT INTO wh_session_worktrees (
           id, session_id, label, path, branch, state, head_sha, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           state = excluded.state, head_sha = excluded.head_sha, updated_at = excluded.updated_at`,
      ).run(wt.id, wt.sessionId, wt.label, wt.path, wt.branch, wt.state, wt.headSha, wt.createdAt, wt.updatedAt);
      db.prepare(`INSERT INTO wh_worktree_meta (worktree_id, environment_id, host_id, backing) VALUES (?, ?, ?, ?) ON CONFLICT(worktree_id) DO UPDATE SET environment_id = excluded.environment_id, host_id = COALESCE(excluded.host_id, wh_worktree_meta.host_id), backing = excluded.backing`).run(wt.id, wt.environmentId ?? null, hostId ?? null, wt.backing ?? "legacy_host");
    },
    listWorktrees(sessionId: string): SessionWorktreeRecord[] {
      const rows = db.prepare(`${WORKTREE_SELECT} WHERE w.session_id = ? ORDER BY w.created_at DESC`).all(sessionId) as Row[];
      return rows.map(mapWorktree);
    },
    findWorktreeByEnvironmentId(environmentId: string): SessionWorktreeRecord | null {
      const row = db.prepare(`${WORKTREE_SELECT} WHERE wm.environment_id = ? LIMIT 1`).get(environmentId) as Row | undefined;
      return row ? mapWorktree(row) : null;
    },
    listOpenWorktrees(): SessionWorktreeRecord[] {
      const rows = db.prepare(`${WORKTREE_SELECT} WHERE w.state IN ('creating', 'active', 'kept') ORDER BY w.updated_at DESC LIMIT 200`).all() as Row[];
      return rows.map(mapWorktree);
    },
    putCommit(commit: SessionCommitRecord): void {
      db.prepare(
        `INSERT INTO wh_session_commits (id, session_id, sha, message, paths_json, gate_ledger_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(commit.id, commit.sessionId, commit.sha, commit.message, JSON.stringify(commit.paths), commit.gateLedgerId, commit.createdAt);
    },
    listCommits(sessionId: string): SessionCommitRecord[] {
      const rows = db.prepare(`SELECT * FROM wh_session_commits WHERE session_id = ? ORDER BY created_at DESC LIMIT 128`).all(sessionId) as Row[];
      return rows.map(mapCommit);
    },
    appendEvent(input: {
      readonly sessionId: string; readonly eventKey: string; readonly eventType: string;
      readonly actor: string; readonly payload: Readonly<Record<string, unknown>>; readonly createdAt: number;
    }): boolean {
      const result = db.prepare(
        `INSERT OR IGNORE INTO wh_session_events (session_id, event_key, event_type, actor, payload_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(input.sessionId, input.eventKey, input.eventType, input.actor, JSON.stringify(input.payload), input.createdAt);
      return Number(result.changes) > 0;
    },
    listEvents(sessionId: string, limit = 100): SessionEventRecord[] {
      const rows = db.prepare(
        `SELECT * FROM (SELECT * FROM wh_session_events WHERE session_id = ? ORDER BY seq DESC LIMIT ?) ORDER BY seq ASC`,
      ).all(sessionId, limit) as Row[];
      return rows.map(mapEvent);
    },
  };
}
export type WorkflowSqliteStore = ReturnType<typeof createWorkflowSqliteStore>;
