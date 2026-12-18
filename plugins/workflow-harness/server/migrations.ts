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
     WHERE parent_exec_id IS NOT NULL AND status != 'stale'` ];
