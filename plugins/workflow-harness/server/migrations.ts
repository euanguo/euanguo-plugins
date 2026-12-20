/**
 * Append-only schema migrations for the `5 + 1` orthogonal tables.
 * Statement index is the migration id, so never reorder or edit a shipped
 * statement: append new ones at the end.
 */
export const WORKFLOW_HARNESS_MIGRATIONS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS wh_runs (
     id TEXT PRIMARY KEY, project_id TEXT NOT NULL, project_key TEXT NOT NULL,
     host_id TEXT NOT NULL, environment_id TEXT NOT NULL, environment_path TEXT NOT NULL,
     base_branch TEXT NOT NULL, origin_thread_id TEXT, title TEXT NOT NULL,
     preset_id TEXT, preset_scope TEXT, graph_version INTEGER NOT NULL,
     graph_hash TEXT NOT NULL, graph_json TEXT NOT NULL, policy_snapshot_json TEXT NOT NULL,
     run_input_json TEXT NOT NULL DEFAULT '{}', status TEXT NOT NULL, base_sha TEXT,
     active_checkpoint_sha TEXT, active_duration_ms INTEGER NOT NULL DEFAULT 0,
     active_since INTEGER, spent_usd REAL NOT NULL DEFAULT 0, approved_graph_hash TEXT,
     last_parent_notice_key TEXT, openspec_archived_at INTEGER,
     created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_wh_runs_updated ON wh_runs(updated_at DESC)`,
  `CREATE TABLE IF NOT EXISTS wh_node_executions (
     id TEXT PRIMARY KEY, run_id TEXT NOT NULL, node_id TEXT NOT NULL,
     parent_exec_id TEXT, item_key TEXT, visit_index INTEGER NOT NULL,
     attempt INTEGER NOT NULL, fence INTEGER NOT NULL, status TEXT NOT NULL,
     route_to TEXT, thread_id TEXT, spawn_nonce TEXT, provider_id TEXT, model TEXT,
     vendor_family TEXT, quota_pool_key TEXT, workspace_mode TEXT, workspace_path TEXT,
     allowed_scope_json TEXT NOT NULL DEFAULT '[]', before_fingerprint_json TEXT,
     after_fingerprint_json TEXT, post_submit_hashes_json TEXT, snapshot_sha TEXT,
     reuse_count INTEGER NOT NULL DEFAULT 0, output_json TEXT, error_json TEXT,
     started_at INTEGER, finished_at INTEGER,
     UNIQUE(run_id, node_id, visit_index, attempt))`,
  `CREATE INDEX IF NOT EXISTS idx_wh_node_executions_run ON wh_node_executions(run_id)`,
  `CREATE TABLE IF NOT EXISTS wh_artifacts (
     id TEXT PRIMARY KEY, run_id TEXT NOT NULL, node_exec_id TEXT, kind TEXT NOT NULL,
     artifact_key TEXT NOT NULL, status TEXT NOT NULL, payload_json TEXT NOT NULL,
     created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_wh_artifacts_run ON wh_artifacts(run_id)`,
  `CREATE TABLE IF NOT EXISTS wh_events (
     seq INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL, node_exec_id TEXT,
     event_key TEXT NOT NULL, event_type TEXT NOT NULL, actor TEXT NOT NULL,
     payload_json TEXT NOT NULL, created_at INTEGER NOT NULL,
     UNIQUE(run_id, event_key))`,
  `CREATE INDEX IF NOT EXISTS idx_wh_events_run_seq ON wh_events(run_id, seq ASC)`,
  `CREATE TABLE IF NOT EXISTS wh_run_worktrees (
     id TEXT PRIMARY KEY, run_id TEXT NOT NULL, node_exec_id TEXT, item_key TEXT,
     path TEXT NOT NULL, branch TEXT NOT NULL, state TEXT NOT NULL, head_sha TEXT,
     created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_wh_run_worktrees_run ON wh_run_worktrees(run_id)`,
  `CREATE TABLE IF NOT EXISTS wh_config (
     key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at INTEGER NOT NULL)`,
  // Child fan-out seats share (node_id, visit_index, attempt) with their parent
  // row, so the attempt uniqueness is split into parent-only and child-only
  // partial indexes. Rebuild idempotently on databases that shipped the old
  // inline UNIQUE(run_id, node_id, visit_index, attempt).
  `DROP TABLE IF EXISTS wh_node_executions_next`,
  `CREATE TABLE wh_node_executions_next (
     id TEXT PRIMARY KEY, run_id TEXT NOT NULL, node_id TEXT NOT NULL,
     parent_exec_id TEXT, item_key TEXT, visit_index INTEGER NOT NULL,
     attempt INTEGER NOT NULL, fence INTEGER NOT NULL, status TEXT NOT NULL,
     route_to TEXT, thread_id TEXT, spawn_nonce TEXT, provider_id TEXT, model TEXT,
     vendor_family TEXT, quota_pool_key TEXT, workspace_mode TEXT, workspace_path TEXT,
     allowed_scope_json TEXT NOT NULL DEFAULT '[]', before_fingerprint_json TEXT,
     after_fingerprint_json TEXT, post_submit_hashes_json TEXT, snapshot_sha TEXT,
     reuse_count INTEGER NOT NULL DEFAULT 0, output_json TEXT, error_json TEXT,
     started_at INTEGER, finished_at INTEGER)`,
  `INSERT OR REPLACE INTO wh_node_executions_next
     (id, run_id, node_id, parent_exec_id, item_key, visit_index, attempt, fence,
      status, route_to, thread_id, spawn_nonce, provider_id, model, vendor_family,
      quota_pool_key, workspace_mode, workspace_path, allowed_scope_json,
      before_fingerprint_json, after_fingerprint_json, post_submit_hashes_json,
      snapshot_sha, reuse_count, output_json, error_json, started_at, finished_at)
   SELECT id, run_id, node_id, parent_exec_id, item_key, visit_index, attempt, fence,
      status, route_to, thread_id, spawn_nonce, provider_id, model, vendor_family,
      quota_pool_key, workspace_mode, workspace_path, allowed_scope_json,
      before_fingerprint_json, after_fingerprint_json, post_submit_hashes_json,
      snapshot_sha, reuse_count, output_json, error_json, started_at, finished_at
   FROM wh_node_executions`,
  `DROP TABLE IF EXISTS wh_node_executions`,
  `ALTER TABLE wh_node_executions_next RENAME TO wh_node_executions`,
  `CREATE INDEX IF NOT EXISTS idx_wh_node_executions_run ON wh_node_executions(run_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_wh_node_executions_parent
     ON wh_node_executions(run_id, node_id, visit_index, attempt)
     WHERE parent_exec_id IS NULL`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_wh_node_executions_child
     ON wh_node_executions(run_id, parent_exec_id, item_key)
     WHERE parent_exec_id IS NOT NULL`,
  // A stale seat is audit history, not a live seat: when the kernel cascades a
  // failed fan-out child to the next healthy model it keeps the failed row
  // (status `stale`, error intact) and inserts a replacement for the same item
  // (#P0-3). The live-seat uniqueness therefore excludes stale rows.
  `DROP INDEX IF EXISTS idx_wh_node_executions_child`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_wh_node_executions_child
     ON wh_node_executions(run_id, parent_exec_id, item_key)
     WHERE parent_exec_id IS NOT NULL AND status != 'stale'`,
  // v2 full replacement: drop legacy static-DAG tables while keeping `wh_config`
  // intact so existing capability profiles and policies survive migration.
  `DROP TABLE IF EXISTS wh_run_worktrees`,
  `DROP TABLE IF EXISTS wh_events`,
  `DROP TABLE IF EXISTS wh_artifacts`,
  `DROP TABLE IF EXISTS wh_node_executions`,
  `DROP TABLE IF EXISTS wh_runs`,
  `CREATE TABLE IF NOT EXISTS wh_sessions (
     id TEXT PRIMARY KEY, project_id TEXT NOT NULL, project_key TEXT NOT NULL,
     host_id TEXT NOT NULL, environment_id TEXT NOT NULL, repo_path TEXT NOT NULL,
     base_branch TEXT NOT NULL, base_sha TEXT, origin_thread_id TEXT,
     title TEXT NOT NULL, task TEXT NOT NULL DEFAULT '',
     playbook_id TEXT, playbook_scope TEXT, active_phase_id TEXT,
     status TEXT NOT NULL, checkpoint_sha TEXT,
     signoff_approved_at INTEGER, signoff_note TEXT,
     decisions_json TEXT NOT NULL DEFAULT '[]',
     created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_wh_sessions_updated ON wh_sessions(updated_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_wh_sessions_origin_thread ON wh_sessions(origin_thread_id)`,
  `CREATE TABLE IF NOT EXISTS wh_phase_states (
     session_id TEXT NOT NULL, phase_id TEXT NOT NULL, title TEXT NOT NULL,
     kind TEXT NOT NULL, status TEXT NOT NULL, visit_count INTEGER NOT NULL DEFAULT 0,
     note TEXT, optional INTEGER NOT NULL DEFAULT 0, skill_pack_id TEXT,
     require_gate_tier TEXT, require_zero_blocking INTEGER NOT NULL DEFAULT 0,
     require_human_signoff INTEGER NOT NULL DEFAULT 0,
     allow_multi_commit INTEGER NOT NULL DEFAULT 0,
     updated_at INTEGER NOT NULL,
     PRIMARY KEY(session_id, phase_id))`,
  `CREATE TABLE IF NOT EXISTS wh_gate_ledgers (
     id TEXT PRIMARY KEY, session_id TEXT NOT NULL, tier TEXT NOT NULL,
     status TEXT NOT NULL, commands_json TEXT NOT NULL, command_set_hash TEXT,
     tree_fingerprint_json TEXT, head_sha TEXT, exit_code INTEGER,
     timed_out INTEGER NOT NULL DEFAULT 0, duration_ms INTEGER NOT NULL DEFAULT 0,
     output_tail TEXT NOT NULL DEFAULT '', spill_path TEXT, job_id TEXT,
     created_at INTEGER NOT NULL, finished_at INTEGER)`,
  `CREATE INDEX IF NOT EXISTS idx_wh_gate_ledgers_session ON wh_gate_ledgers(session_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS wh_review_rounds (
     id TEXT PRIMARY KEY, session_id TEXT NOT NULL, status TEXT NOT NULL,
     diff_base_ref TEXT NOT NULL, min_blocking_severity TEXT NOT NULL,
     before_fingerprint_json TEXT, summary TEXT, spill_path TEXT,
     notified INTEGER NOT NULL DEFAULT 0,
     created_at INTEGER NOT NULL, finished_at INTEGER)`,
  `CREATE INDEX IF NOT EXISTS idx_wh_review_rounds_session ON wh_review_rounds(session_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS wh_review_seats (
     id TEXT PRIMARY KEY, round_id TEXT NOT NULL, session_id TEXT NOT NULL,
     seat_key TEXT NOT NULL, angle TEXT NOT NULL, fence INTEGER NOT NULL,
     status TEXT NOT NULL, thread_id TEXT, provider_id TEXT, model TEXT,
     vendor_family TEXT, degraded INTEGER NOT NULL DEFAULT 0,
     verdict_json TEXT, error TEXT,
     started_at INTEGER NOT NULL, finished_at INTEGER)`,
  `CREATE INDEX IF NOT EXISTS idx_wh_review_seats_round ON wh_review_seats(round_id)`,
  `CREATE INDEX IF NOT EXISTS idx_wh_review_seats_thread ON wh_review_seats(thread_id)`,
  `CREATE TABLE IF NOT EXISTS wh_findings (
     session_id TEXT NOT NULL, finding_key TEXT NOT NULL, chain_key TEXT NOT NULL,
     severity TEXT NOT NULL, status TEXT NOT NULL, title TEXT NOT NULL,
     detail TEXT NOT NULL, file TEXT, line INTEGER, proof TEXT,
     raised_by_json TEXT NOT NULL DEFAULT '[]',
     dispute_count INTEGER NOT NULL DEFAULT 0,
     dispute_reason TEXT, waive_reason TEXT, closed_by TEXT,
     updated_at INTEGER NOT NULL,
     PRIMARY KEY(session_id, finding_key))`,
  `CREATE INDEX IF NOT EXISTS idx_wh_findings_session ON wh_findings(session_id)`,
  `CREATE TABLE IF NOT EXISTS wh_session_worktrees (
     id TEXT PRIMARY KEY, session_id TEXT NOT NULL, label TEXT NOT NULL,
     path TEXT NOT NULL, branch TEXT NOT NULL, state TEXT NOT NULL,
     head_sha TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_wh_session_worktrees_session ON wh_session_worktrees(session_id)`,
  `CREATE TABLE IF NOT EXISTS wh_session_commits (
     id TEXT PRIMARY KEY, session_id TEXT NOT NULL, sha TEXT NOT NULL,
     message TEXT NOT NULL, paths_json TEXT NOT NULL DEFAULT '[]',
     gate_ledger_id TEXT, created_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_wh_session_commits_session ON wh_session_commits(session_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS wh_session_events (
     seq INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL,
     event_key TEXT NOT NULL, event_type TEXT NOT NULL, actor TEXT NOT NULL,
     payload_json TEXT NOT NULL, created_at INTEGER NOT NULL,
     UNIQUE(session_id, event_key))`,
  `CREATE INDEX IF NOT EXISTS idx_wh_session_events_session_seq ON wh_session_events(session_id, seq ASC)`,
  // v2 review rounds pin the actual reviewed checkout and a content-only
  // read-only digest (tracked + untracked working-tree content, independent of
  // HEAD/index changes such as a concurrent commit of identical bytes).
  `CREATE TABLE IF NOT EXISTS wh_review_round_meta (
     round_id TEXT PRIMARY KEY, repo_path TEXT, readonly_digest TEXT,
     profile_id TEXT, heterogeneity TEXT, skill_names_json TEXT)`,
  // Sidecar metadata for gate ledgers (append-only, avoids ALTER TABLE).
  `CREATE TABLE IF NOT EXISTS wh_gate_ledger_meta (
     ledger_id TEXT PRIMARY KEY, caller_thread_id TEXT, log_path TEXT)`,
  // [47] Pillar 3: Gate structured command evidence & reuse provenance.
  `CREATE TABLE IF NOT EXISTS wh_gate_ledger_evidence (
     ledger_id TEXT PRIMARY KEY,
     command_results_json TEXT,
     reused_from_ledger_id TEXT)`,
  // [48] Pillar 1: Native BB Environment backing for worktrees.
  `CREATE TABLE IF NOT EXISTS wh_worktree_meta (
     worktree_id TEXT PRIMARY KEY,
     environment_id TEXT,
     host_id TEXT,
     backing TEXT NOT NULL DEFAULT 'legacy_host')`,
  `CREATE INDEX IF NOT EXISTS idx_wh_worktree_meta_env ON wh_worktree_meta(environment_id)`,
  // [50] Pillar 4: Review round runtime config, snapshot, & content-tree incremental diff.
  `CREATE TABLE IF NOT EXISTS wh_review_round_runtime (
     round_id TEXT PRIMARY KEY,
     instructions TEXT,
     isolation_mode TEXT NOT NULL DEFAULT 'inplace',
     snapshot_path TEXT,
     snapshot_tree_sha TEXT,
     prev_round_id TEXT,
     prev_round_tree_sha TEXT,
     diff_spill_path TEXT,
     soft_timeout_min INTEGER,
     hard_timeout_min INTEGER,
     round_hard_cap_at INTEGER)`,
  // [51] Pillar 4: Per-seat persistent timeout state.
  `CREATE TABLE IF NOT EXISTS wh_review_seat_meta (
     seat_id TEXT PRIMARY KEY,
     soft_deadline_at INTEGER,
     hard_deadline_at INTEGER,
     nudged_at INTEGER,
     cascade_reason TEXT)`,
  // [52] Pillar 4: Finding symbol anchor metadata.
  `CREATE TABLE IF NOT EXISTS wh_finding_meta (
     session_id TEXT NOT NULL,
     finding_key TEXT NOT NULL,
     symbol_anchor TEXT,
     PRIMARY KEY(session_id, finding_key))`,
  // [53] Pillar 5 & 6: Session wave lineage & declared scope globs.
  `CREATE TABLE IF NOT EXISTS wh_session_lineage (
     session_id TEXT PRIMARY KEY,
     parent_session_id TEXT,
     wave_label TEXT,
     scope_globs_json TEXT NOT NULL DEFAULT '[]')`,
  `CREATE INDEX IF NOT EXISTS idx_wh_session_lineage_parent ON wh_session_lineage(parent_session_id)`,
  // [55] Pillar 6: Frozen sibling scope hashes for active parallel sessions on same repo.
  `CREATE TABLE IF NOT EXISTS wh_session_scope_hashes (
     session_id TEXT PRIMARY KEY,
     repo_path TEXT NOT NULL,
     hashes_json TEXT NOT NULL,
     updated_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_wh_session_scope_hashes_repo ON wh_session_scope_hashes(repo_path)` ];
