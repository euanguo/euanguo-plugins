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
];
