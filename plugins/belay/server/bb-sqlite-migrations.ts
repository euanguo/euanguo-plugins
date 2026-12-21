import { createHash } from "node:crypto";
import type { SqlDatabaseLike } from "../belay-core/ports/index.ts";

/**
 * Frozen downstream v1 SQLite baseline (verbatim copy of the historical BB migration
 * snapshot). NEVER derive this from the mirrored `belay-core` schema: BB SDK
 * `bb.storage.migrate` validates statement hashes by index and requires strict
 * append-only evolution. Future waves append v2/v3/v4 statements below.
 */
export const BELAY_BB_V1_FROZEN_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS belay_sessions (
    session_id TEXT PRIMARY KEY,
    repo_path TEXT NOT NULL,
    target_branch TEXT NOT NULL,
    title TEXT NOT NULL,
    status TEXT NOT NULL,
    base_sha TEXT,
    checkpoint_sha TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_belay_sessions_repo_branch
   ON belay_sessions(repo_path, target_branch, updated_at DESC)`,
  `CREATE TABLE IF NOT EXISTS belay_acceptance_scenarios (
    session_id TEXT NOT NULL,
    scenario_id TEXT NOT NULL,
    repo_path TEXT NOT NULL,
    title TEXT NOT NULL,
    expected_producer TEXT NOT NULL,
    required_checks_json TEXT NOT NULL,
    verdict TEXT NOT NULL DEFAULT 'BLOCKED',
    last_receipt_digest TEXT,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(session_id, scenario_id),
    FOREIGN KEY(session_id) REFERENCES belay_sessions(session_id) ON DELETE CASCADE
  )`,
  `CREATE INDEX IF NOT EXISTS idx_belay_scenarios_session
   ON belay_acceptance_scenarios(session_id)`,
  `CREATE TABLE IF NOT EXISTS belay_evidence_receipts (
    receipt_digest TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    scenario_id TEXT NOT NULL,
    producer TEXT NOT NULL,
    candidate_sha TEXT NOT NULL,
    tree_fingerprint_digest TEXT NOT NULL,
    artifact_digest TEXT NOT NULL,
    control_passed INTEGER NOT NULL,
    verdict TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_belay_receipts_scenario
   ON belay_evidence_receipts(session_id, scenario_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS belay_debt_ledger (
    debt_id TEXT PRIMARY KEY,
    repo_path TEXT NOT NULL,
    target_branch TEXT NOT NULL,
    origin_session_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    scope_ref TEXT NOT NULL,
    reason TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    resolved_by TEXT,
    resolved_at INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS idx_belay_debt_repo_branch
   ON belay_debt_ledger(repo_path, target_branch, resolved_at)`,
  `CREATE TABLE IF NOT EXISTS belay_events (
    event_id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    event_type TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_belay_events_session
   ON belay_events(session_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS belay_gate_ledgers (
    ledger_id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    repo_path TEXT NOT NULL,
    tier TEXT NOT NULL,
    status TEXT NOT NULL,
    head_sha TEXT,
    tree_fingerprint_digest TEXT,
    commands_json TEXT NOT NULL,
    commands_digest TEXT NOT NULL,
    results_json TEXT NOT NULL,
    job_id TEXT,
    log_path TEXT,
    started_at INTEGER NOT NULL,
    finished_at INTEGER,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY(session_id) REFERENCES belay_sessions(session_id) ON DELETE CASCADE
  )`,
  `CREATE INDEX IF NOT EXISTS idx_belay_gate_ledgers_session
   ON belay_gate_ledgers(session_id, updated_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_belay_gate_ledgers_fresh
   ON belay_gate_ledgers(repo_path, tier, head_sha, tree_fingerprint_digest, commands_digest, status)`,
  `CREATE TABLE IF NOT EXISTS belay_review_rounds (
    round_id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    repo_path TEXT NOT NULL,
    status TEXT NOT NULL,
    isolation_mode TEXT NOT NULL,
    snapshot_path TEXT,
    snapshot_tree_sha TEXT,
    head_sha TEXT,
    tree_fingerprint_digest TEXT,
    required_seats_json TEXT NOT NULL,
    rubric_version TEXT NOT NULL,
    soft_timeout_min INTEGER NOT NULL,
    hard_timeout_min INTEGER NOT NULL,
    summary TEXT,
    created_at INTEGER NOT NULL,
    settled_at INTEGER,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY(session_id) REFERENCES belay_sessions(session_id) ON DELETE CASCADE
  )`,
  `CREATE INDEX IF NOT EXISTS idx_belay_review_rounds_session
   ON belay_review_rounds(session_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS belay_review_seats (
    round_id TEXT NOT NULL,
    seat_key TEXT NOT NULL,
    status TEXT NOT NULL,
    actor_id TEXT,
    provider_id TEXT NOT NULL,
    model TEXT NOT NULL,
    nonce_hash TEXT CHECK(nonce_hash IS NULL OR length(nonce_hash) = 64),
    verdict TEXT,
    summary TEXT,
    findings_json TEXT,
    closures_json TEXT,
    submitted_at INTEGER,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(round_id, seat_key),
    FOREIGN KEY(round_id) REFERENCES belay_review_rounds(round_id) ON DELETE CASCADE
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_belay_review_seats_nonce_hash
   ON belay_review_seats(nonce_hash) WHERE nonce_hash IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS belay_findings (
    finding_key TEXT NOT NULL,
    session_id TEXT NOT NULL,
    round_id TEXT NOT NULL,
    defect_class TEXT NOT NULL,
    severity TEXT NOT NULL,
    status TEXT NOT NULL,
    title TEXT NOT NULL,
    detail TEXT NOT NULL,
    file TEXT,
    line INTEGER,
    symbol TEXT,
    summary TEXT NOT NULL,
    evidence_json TEXT NOT NULL,
    reported_by_json TEXT NOT NULL,
    dispute_count INTEGER NOT NULL DEFAULT 0,
    dispute_reason TEXT,
    disputed_at INTEGER,
    closure_proof TEXT,
    closed_by TEXT,
    closed_in_round_id TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(session_id, finding_key),
    FOREIGN KEY(session_id) REFERENCES belay_sessions(session_id) ON DELETE CASCADE
  )`,
  `CREATE INDEX IF NOT EXISTS idx_belay_findings_session_status
   ON belay_findings(session_id, status, severity)`,
  `CREATE TABLE IF NOT EXISTS belay_commits (
    commit_id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    repo_path TEXT NOT NULL,
    branch TEXT NOT NULL,
    commit_sha TEXT NOT NULL,
    parent_sha TEXT,
    message TEXT NOT NULL,
    paths_json TEXT NOT NULL,
    gate_ledger_id TEXT,
    created_at INTEGER NOT NULL,
    FOREIGN KEY(session_id) REFERENCES belay_sessions(session_id) ON DELETE CASCADE
  )`,
  `CREATE INDEX IF NOT EXISTS idx_belay_commits_session
   ON belay_commits(session_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS belay_worktrees (
    worktree_id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    repo_path TEXT NOT NULL,
    label TEXT NOT NULL,
    branch TEXT NOT NULL,
    worktree_path TEXT NOT NULL,
    base_sha TEXT NOT NULL,
    head_sha TEXT,
    status TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY(session_id) REFERENCES belay_sessions(session_id) ON DELETE CASCADE
  )`,
  `CREATE INDEX IF NOT EXISTS idx_belay_worktrees_session_status
   ON belay_worktrees(session_id, status)`,
  `CREATE TABLE IF NOT EXISTS belay_loop_state (
    session_id TEXT PRIMARY KEY,
    state_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY(session_id) REFERENCES belay_sessions(session_id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS belay_repo_leases (
    canonical_repo_path TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    owner_pid INTEGER NOT NULL,
    process_start_time TEXT,
    delegation_token_hash TEXT,
    delegated_worktree_path TEXT,
    heartbeat_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  )`,
];

/** BB-specific metadata tables appended after the frozen v1 baseline. */
export const BELAY_BB_META_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS belay_bb_session_meta (
    session_id TEXT PRIMARY KEY,
    project_id TEXT,
    host_id TEXT,
    environment_id TEXT,
    origin_thread_id TEXT,
    playbook_id TEXT,
    signoff_json TEXT,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS belay_bb_kv (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS belay_bb_finding_waivers (
    session_id TEXT NOT NULL,
    finding_key TEXT NOT NULL,
    waived_severity TEXT NOT NULL DEFAULT 'P1',
    reason TEXT NOT NULL,
    waived_by TEXT NOT NULL DEFAULT 'verified_ui',
    waived_at INTEGER NOT NULL,
    PRIMARY KEY(session_id, finding_key)
  )`,
];

/** Wave E1b append-only schema v2: canonical tree content anchors, vendor family,
 * minBlockingSeverity persistence, and composite `belay_loop_state` scope key. */
export const BELAY_BB_V2_STATEMENTS: readonly string[] = [
  `ALTER TABLE belay_evidence_receipts ADD COLUMN tree_content_digest TEXT`,
  `ALTER TABLE belay_gate_ledgers ADD COLUMN tree_content_digest TEXT`,
  `CREATE INDEX IF NOT EXISTS idx_belay_gate_ledgers_fresh_content
   ON belay_gate_ledgers(repo_path, tier, head_sha, tree_content_digest, commands_digest, status)`,
  `ALTER TABLE belay_review_rounds ADD COLUMN tree_content_digest TEXT`,
  `ALTER TABLE belay_review_rounds ADD COLUMN min_blocking_severity TEXT NOT NULL DEFAULT 'P1'`,
  `ALTER TABLE belay_review_seats ADD COLUMN vendor_family TEXT`,
  `CREATE TABLE belay_loop_state_v2 (
    session_id TEXT NOT NULL,
    scope TEXT NOT NULL DEFAULT 'loop',
    state_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(session_id, scope),
    FOREIGN KEY(session_id) REFERENCES belay_sessions(session_id) ON DELETE CASCADE
  )`,
  `INSERT INTO belay_loop_state_v2 (session_id, scope, state_json, updated_at)
   SELECT session_id, 'loop', state_json, updated_at FROM belay_loop_state`,
  `DROP TABLE belay_loop_state`,
  `ALTER TABLE belay_loop_state_v2 RENAME TO belay_loop_state`,
];

/** Wave E2a append-only schema v3: round intent, seat lens/guidance trust,
 * skill names, and finding lens corroboration columns. */
export const BELAY_BB_V3_E2A_STATEMENTS: readonly string[] = [
  `ALTER TABLE belay_review_rounds ADD COLUMN intent TEXT`,
  `ALTER TABLE belay_review_seats ADD COLUMN lens TEXT NOT NULL DEFAULT 'general'`,
  `ALTER TABLE belay_review_seats ADD COLUMN guidance_trust TEXT NOT NULL DEFAULT 'trusted'`,
  `ALTER TABLE belay_review_seats ADD COLUMN instructions_digest TEXT`,
  `ALTER TABLE belay_review_seats ADD COLUMN skill_names_json TEXT`,
  `ALTER TABLE belay_findings ADD COLUMN raised_by_lenses_json TEXT NOT NULL DEFAULT '["general"]'`,
  `ALTER TABLE belay_findings ADD COLUMN corroborated_count INTEGER NOT NULL DEFAULT 1`,
];

/** Wave E2b append-only schema v4: disproof-round mode/targets, seat disproofs,
 * finding resolution/disproof evidence columns, and a closed-finding backfill. */
export const BELAY_BB_V4_E2B_STATEMENTS: readonly string[] = [
  `ALTER TABLE belay_review_rounds ADD COLUMN mode TEXT NOT NULL DEFAULT 'review'`,
  `ALTER TABLE belay_review_rounds ADD COLUMN target_finding_keys_json TEXT`,
  `ALTER TABLE belay_review_rounds ADD COLUMN allow_auto_close_disproved_p1 INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE belay_review_seats ADD COLUMN disproofs_json TEXT`,
  `ALTER TABLE belay_findings ADD COLUMN resolution_kind TEXT`,
  `ALTER TABLE belay_findings ADD COLUMN disproof_evidence_json TEXT`,
  `ALTER TABLE belay_findings ADD COLUMN disproved_by_json TEXT`,
  `ALTER TABLE belay_findings ADD COLUMN disprove_attempts INTEGER NOT NULL DEFAULT 0`,
  `UPDATE belay_findings
   SET resolution_kind = CASE
     WHEN EXISTS (
       SELECT 1 FROM belay_bb_finding_waivers w
       WHERE w.session_id = belay_findings.session_id
         AND w.finding_key = belay_findings.finding_key
     ) THEN 'ui_waiver'
     ELSE 'fixed_closure'
   END
   WHERE status = 'closed' AND resolution_kind IS NULL`,
];

/** Wave E3 append-only schema v5: immutable `belay_decisions` ledger, indexes, and triggers. */
export const BELAY_BB_V5_E3_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS belay_decisions (
    decision_id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    seq INTEGER NOT NULL CHECK(seq >= 1),
    kind TEXT NOT NULL CHECK(kind IN ('decision', 'experiment')),
    outcome TEXT NOT NULL CHECK(outcome IN ('accepted', 'rejected', 'reverted', 'blocked', 'open')),
    reversibility TEXT NOT NULL CHECK(reversibility IN ('two_way', 'one_way')),
    actor_kind TEXT NOT NULL CHECK(actor_kind IN ('agent', 'reviewer', 'ui_human', 'system')),
    title TEXT NOT NULL CHECK(length(trim(title)) BETWEEN 1 AND 120),
    rationale TEXT NOT NULL CHECK(length(trim(rationale)) BETWEEN 4 AND 600),
    evidence_ref_json TEXT,
    supersedes_id TEXT CHECK(supersedes_id IS NULL OR supersedes_id <> decision_id),
    head_sha TEXT CHECK(head_sha IS NULL OR length(head_sha) BETWEEN 7 AND 64),
    created_at INTEGER NOT NULL CHECK(created_at >= 0),
    UNIQUE(session_id, seq),
    UNIQUE(session_id, decision_id),
    FOREIGN KEY(session_id) REFERENCES belay_sessions(session_id) ON DELETE RESTRICT,
    FOREIGN KEY(session_id, supersedes_id) REFERENCES belay_decisions(session_id, decision_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_belay_decisions_session_seq
   ON belay_decisions(session_id, seq DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_belay_decisions_session_outcome
   ON belay_decisions(session_id, outcome, seq DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_belay_decisions_session_rev
   ON belay_decisions(session_id, reversibility, seq DESC)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_belay_decisions_supersedes_unique
   ON belay_decisions(session_id, supersedes_id) WHERE supersedes_id IS NOT NULL`,
  `CREATE TRIGGER IF NOT EXISTS trg_belay_decisions_no_update
   BEFORE UPDATE ON belay_decisions
   BEGIN SELECT RAISE(ABORT, 'DECISION_IMMUTABLE: belay_decisions is append-only'); END`,
  `CREATE TRIGGER IF NOT EXISTS trg_belay_decisions_no_delete
   BEFORE DELETE ON belay_decisions
   BEGIN SELECT RAISE(ABORT, 'DECISION_IMMUTABLE: belay_decisions is append-only'); END`,
];

/** Wave E4 append-only schema v6: scenario contract fields and commit reversibility. */
export const BELAY_BB_V6_E4_STATEMENTS: readonly string[] = [
  `ALTER TABLE belay_acceptance_scenarios ADD COLUMN seam TEXT`,
  `ALTER TABLE belay_acceptance_scenarios ADD COLUMN catches_json TEXT`,
  `ALTER TABLE belay_acceptance_scenarios ADD COLUMN misses_json TEXT`,
  `ALTER TABLE belay_acceptance_scenarios ADD COLUMN benchmark_requirement_json TEXT`,
  `ALTER TABLE belay_commits ADD COLUMN reversibility TEXT CHECK(reversibility IS NULL OR reversibility IN ('two_way', 'one_way'))`,
];

/**
 * Wave L4 append-only schema v7: long-horizon multi-wave state. Mirrors the upstream
 * `BELAY_LOCAL_SCHEMA_VERSION = 8` baseline column-for-column (`wave_base_sha`, review
 * `diff_scope`, and the atomic `notified_at` / `terminal_handled_at` delivery claims).
 */
export const BELAY_BB_V7_LONG_HORIZON_STATEMENTS: readonly string[] = [
  `ALTER TABLE belay_sessions ADD COLUMN wave_base_sha TEXT`,
  `UPDATE belay_sessions SET wave_base_sha = base_sha WHERE wave_base_sha IS NULL AND base_sha IS NOT NULL`,
  `ALTER TABLE belay_gate_ledgers ADD COLUMN notified_at INTEGER`,
  `ALTER TABLE belay_gate_ledgers ADD COLUMN terminal_handled_at INTEGER`,
  `CREATE INDEX IF NOT EXISTS idx_belay_gate_ledgers_fresh_tree
   ON belay_gate_ledgers(repo_path, tier, tree_content_digest, commands_digest, status)`,
  `ALTER TABLE belay_review_rounds ADD COLUMN diff_scope TEXT NOT NULL DEFAULT 'wave' CHECK(diff_scope IN ('wave', 'session', 'explicit'))`,
  `ALTER TABLE belay_review_rounds ADD COLUMN notified_at INTEGER`,
  `ALTER TABLE belay_review_rounds ADD COLUMN terminal_handled_at INTEGER`,
];

/** Complete ordered migration list: frozen v1 + BB metadata + append-only v2 + v3 + v4 + v5 + v6 + v7. */
export const BELAY_BB_MIGRATIONS: readonly string[] = [
  ...BELAY_BB_V1_FROZEN_STATEMENTS,
  ...BELAY_BB_META_STATEMENTS,
  ...BELAY_BB_V2_STATEMENTS,
  ...BELAY_BB_V3_E2A_STATEMENTS,
  ...BELAY_BB_V4_E2B_STATEMENTS,
  ...BELAY_BB_V5_E3_STATEMENTS,
  ...BELAY_BB_V6_E4_STATEMENTS,
  ...BELAY_BB_V7_LONG_HORIZON_STATEMENTS,
];

export interface BelayMigrationRecordRow {
  readonly idx: number;
  readonly sha256: string;
}

/**
 * Versioned local-SQLite migration runner used by the injected `options.db` path.
 * Tracks each applied statement by index + SHA-256 so repeated startup is
 * idempotent and any mutation of already-applied statements fails closed.
 */
export function applyBelayMigrationsToLocalDb(
  db: SqlDatabaseLike,
  statements: readonly string[] = BELAY_BB_MIGRATIONS,
): void {
  db.exec(
    `CREATE TABLE IF NOT EXISTS _belay_local_migrations (
      idx INTEGER PRIMARY KEY,
      sha256 TEXT NOT NULL,
      applied_at INTEGER NOT NULL
    )`,
  );
  const lookup = db.prepare(`SELECT sha256 FROM _belay_local_migrations WHERE idx = ?`);
  const insert = db.prepare(
    `INSERT INTO _belay_local_migrations (idx, sha256, applied_at) VALUES (?, ?, ?)`,
  );
  for (let idx = 0; idx < statements.length; idx += 1) {
    const statement = statements[idx];
    if (statement === undefined) continue;
    const sha256 = createHash("sha256").update(statement).digest("hex");
    const existing = lookup.get(idx) as { readonly sha256?: unknown } | undefined;
    if (existing !== undefined) {
      if (existing.sha256 !== sha256) {
        throw new Error(
          `Belay local migration hash mismatch at index ${idx}: expected ${String(existing.sha256)}, got ${sha256}.`,
        );
      }
      continue;
    }
    const apply = () => {
      db.exec(statement);
      insert.run(idx, sha256, Date.now());
    };
    if (typeof db.withTx === "function") {
      db.withTx(apply);
    } else {
      apply();
    }
  }
}
