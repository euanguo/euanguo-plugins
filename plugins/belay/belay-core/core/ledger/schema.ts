/** Local SQLite ledger schema version (PRAGMA user_version). */
export const BELAY_LOCAL_SCHEMA_VERSION = 8;

/** Clean single-baseline v8 DDL (5 minimal primitives; zero legacy migrations). */
export const BELAY_SCHEMA_V1_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS belay_sessions (
    session_id TEXT PRIMARY KEY,
    repo_path TEXT NOT NULL,
    target_branch TEXT NOT NULL,
    title TEXT NOT NULL,
    status TEXT NOT NULL,
    base_sha TEXT,
    checkpoint_sha TEXT,
    wave_base_sha TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_belay_sessions_repo_branch
   ON belay_sessions(repo_path, target_branch, updated_at DESC)`,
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
  `CREATE TABLE IF NOT EXISTS belay_acceptance_scenarios (
    session_id TEXT NOT NULL,
    scenario_id TEXT NOT NULL,
    repo_path TEXT NOT NULL,
    title TEXT NOT NULL,
    expected_producer TEXT NOT NULL,
    required_checks_json TEXT NOT NULL,
    seam TEXT,
    catches_json TEXT,
    misses_json TEXT,
    benchmark_requirement_json TEXT,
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
    tree_content_digest TEXT,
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
    tree_content_digest TEXT,
    commands_json TEXT NOT NULL,
    commands_digest TEXT NOT NULL,
    results_json TEXT NOT NULL,
    job_id TEXT,
    log_path TEXT,
    notified_at INTEGER,
    terminal_handled_at INTEGER,
    started_at INTEGER NOT NULL,
    finished_at INTEGER,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY(session_id) REFERENCES belay_sessions(session_id) ON DELETE CASCADE
  )`,
  `CREATE INDEX IF NOT EXISTS idx_belay_gate_ledgers_session
   ON belay_gate_ledgers(session_id, updated_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_belay_gate_ledgers_fresh
   ON belay_gate_ledgers(repo_path, tier, head_sha, tree_fingerprint_digest, commands_digest, status)`,
  `CREATE INDEX IF NOT EXISTS idx_belay_gate_ledgers_fresh_content
   ON belay_gate_ledgers(repo_path, tier, head_sha, tree_content_digest, commands_digest, status)`,
  `CREATE INDEX IF NOT EXISTS idx_belay_gate_ledgers_fresh_tree
   ON belay_gate_ledgers(repo_path, tier, tree_content_digest, commands_digest, status)`,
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
    tree_content_digest TEXT,
    min_blocking_severity TEXT NOT NULL DEFAULT 'P1',
    mode TEXT NOT NULL DEFAULT 'review',
    diff_scope TEXT NOT NULL DEFAULT 'wave' CHECK(diff_scope IN ('wave', 'session', 'explicit')),
    target_finding_keys_json TEXT,
    allow_auto_close_disproved_p1 INTEGER NOT NULL DEFAULT 0,
    required_seats_json TEXT NOT NULL,
    intent TEXT,
    rubric_version TEXT NOT NULL,
    soft_timeout_min INTEGER NOT NULL,
    hard_timeout_min INTEGER NOT NULL,
    summary TEXT,
    notified_at INTEGER,
    terminal_handled_at INTEGER,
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
    vendor_family TEXT,
    lens TEXT NOT NULL DEFAULT 'general',
    guidance_trust TEXT NOT NULL DEFAULT 'trusted',
    instructions_digest TEXT,
    skill_names_json TEXT,
    nonce_hash TEXT CHECK(nonce_hash IS NULL OR length(nonce_hash) = 64),
    verdict TEXT,
    summary TEXT,
    findings_json TEXT,
    closures_json TEXT,
    disproofs_json TEXT,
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
    raised_by_lenses_json TEXT NOT NULL DEFAULT '["general"]',
    corroborated_count INTEGER NOT NULL DEFAULT 1,
    dispute_count INTEGER NOT NULL DEFAULT 0,
    dispute_reason TEXT,
    disputed_at INTEGER,
    closure_proof TEXT,
    closed_by TEXT,
    closed_in_round_id TEXT,
    resolution_kind TEXT,
    disproof_evidence_json TEXT,
    disproved_by_json TEXT,
    disprove_attempts INTEGER NOT NULL DEFAULT 0,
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
    reversibility TEXT CHECK(reversibility IS NULL OR reversibility IN ('two_way', 'one_way')),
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
    session_id TEXT NOT NULL,
    scope TEXT NOT NULL DEFAULT 'loop',
    state_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(session_id, scope),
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

export function applyBelaySchema(exec: (sql: string) => void): void {
  for (const statement of BELAY_SCHEMA_V1_STATEMENTS) {
    exec(statement);
  }
}
