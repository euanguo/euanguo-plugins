import type { BbPluginApi } from "@get-bb/plugin-sdk";

export type SqlDatabase = ReturnType<BbPluginApi["storage"]["database"]>;

export const CONCIERGE_MIGRATIONS: string[] = [
  `CREATE TABLE IF NOT EXISTS concierge_settings (
    id                         INTEGER PRIMARY KEY CHECK (id = 1),
    locale                     TEXT NOT NULL DEFAULT 'auto',
    default_front_desk_provider TEXT,
    default_front_desk_model   TEXT,
    default_front_desk_reasoning TEXT,
    default_worker_provider    TEXT,
    default_worker_model       TEXT,
    default_worker_reasoning   TEXT,
    respect_quiet_hours        INTEGER NOT NULL DEFAULT 1,
    quiet_start_minute         INTEGER NOT NULL DEFAULT 1380,
    quiet_end_minute           INTEGER NOT NULL DEFAULT 450,
    timezone                   TEXT NOT NULL DEFAULT 'UTC',
    daily_autonomy_budget      INTEGER NOT NULL DEFAULT 40,
    global_paused              INTEGER NOT NULL DEFAULT 0,
    cost_guarded_providers_json TEXT NOT NULL DEFAULT '["antigravity-cli"]',
    fallback_chain_json        TEXT NOT NULL DEFAULT '[]',
    reset_at_tokens            INTEGER NOT NULL DEFAULT 128000,
    owner_name                 TEXT NOT NULL DEFAULT '',
    updated_at                 INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS agent_sections (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    collapsed  INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS agents (
    id                   TEXT PRIMARY KEY,
    slug                 TEXT NOT NULL UNIQUE,
    name                 TEXT NOT NULL,
    role_title           TEXT NOT NULL,
    avatar_color         TEXT NOT NULL DEFAULT '#4f6d7a',
    avatar_emoji         TEXT NOT NULL DEFAULT '🧭',
    section_id           TEXT REFERENCES agent_sections(id) ON DELETE SET NULL,
    pinned               INTEGER NOT NULL DEFAULT 0,
    archived             INTEGER NOT NULL DEFAULT 0,
    paused               INTEGER NOT NULL DEFAULT 0,
    autonomy_level       TEXT NOT NULL DEFAULT 'L1' CHECK (autonomy_level IN ('L0','L1','L2','L3')),
    front_desk_provider  TEXT,
    front_desk_model     TEXT,
    front_desk_reasoning TEXT,
    worker_provider      TEXT,
    worker_model         TEXT,
    worker_reasoning     TEXT,
    root_thread_id       TEXT UNIQUE,
    preferred_chat_mode  TEXT NOT NULL DEFAULT 'im' CHECK (preferred_chat_mode IN ('im','native')),
    activity             TEXT NOT NULL DEFAULT 'idle' CHECK (activity IN ('idle','working','waiting','error','paused')),
    unread_count         INTEGER NOT NULL DEFAULT 0,
    last_message_preview TEXT,
    last_activity_at     INTEGER NOT NULL,
    revision             INTEGER NOT NULL DEFAULT 0,
    created_at           INTEGER NOT NULL,
    updated_at           INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_agents_section ON agents(section_id, pinned DESC, last_activity_at DESC);

  CREATE TABLE IF NOT EXISTS agent_soul_revisions (
    id           TEXT PRIMARY KEY,
    agent_id     TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    version      INTEGER NOT NULL,
    title        TEXT NOT NULL,
    instructions TEXT NOT NULL,
    source_kind  TEXT NOT NULL CHECK (source_kind IN ('template','interview','manual','rollback')),
    diff_note    TEXT,
    is_active    INTEGER NOT NULL DEFAULT 0,
    created_at   INTEGER NOT NULL,
    UNIQUE(agent_id, version)
  );
  CREATE INDEX IF NOT EXISTS idx_soul_agent_active ON agent_soul_revisions(agent_id, is_active DESC, version DESC);

  CREATE TABLE IF NOT EXISTS agent_memory_blocks (
    id         TEXT PRIMARY KEY,
    agent_id   TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    key        TEXT NOT NULL,
    title      TEXT NOT NULL,
    body       TEXT NOT NULL,
    pinned     INTEGER NOT NULL DEFAULT 0,
    active     INTEGER NOT NULL DEFAULT 1,
    local_only INTEGER NOT NULL DEFAULT 0,
    source     TEXT NOT NULL DEFAULT 'user' CHECK (source IN ('user','assistant','interview')),
    revision   INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE(agent_id, key)
  );
  CREATE INDEX IF NOT EXISTS idx_memory_agent ON agent_memory_blocks(agent_id, active DESC, pinned DESC, updated_at DESC);

  CREATE TABLE IF NOT EXISTS chat_entries (
    id               TEXT PRIMARY KEY,
    agent_id         TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    seq              INTEGER NOT NULL,
    kind             TEXT NOT NULL,
    sender_label     TEXT NOT NULL,
    body             TEXT NOT NULL,
    payload_json     TEXT,
    linked_thread_id TEXT,
    starred          INTEGER NOT NULL DEFAULT 0,
    created_at       INTEGER NOT NULL,
    UNIQUE(agent_id, seq)
  );
  CREATE INDEX IF NOT EXISTS idx_chat_agent_seq ON chat_entries(agent_id, seq DESC);

  CREATE TABLE IF NOT EXISTS worker_tasks (
    id              TEXT PRIMARY KEY,
    agent_id        TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    title           TEXT NOT NULL,
    kind            TEXT NOT NULL DEFAULT 'general',
    status          TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','waiting','done','failed','stopped')),
    provider_id     TEXT,
    model           TEXT,
    permission_mode TEXT,
    thread_id       TEXT UNIQUE,
    summary         TEXT,
    created_at      INTEGER NOT NULL,
    updated_at      INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_worker_agent_status ON worker_tasks(agent_id, status, updated_at DESC);

  CREATE TABLE IF NOT EXISTS agent_exchanges (
    id            TEXT PRIMARY KEY,
    from_agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    to_agent_id   TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    question      TEXT NOT NULL,
    answer        TEXT,
    depth         INTEGER NOT NULL DEFAULT 1,
    tainted       INTEGER NOT NULL DEFAULT 0,
    status        TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','answered','escalated','expired')),
    created_at    INTEGER NOT NULL,
    updated_at    INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS matters (
    id         TEXT PRIMARY KEY,
    agent_id   TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    matter_key TEXT NOT NULL,
    title      TEXT NOT NULL,
    status     TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
    updated_at INTEGER NOT NULL,
    UNIQUE(agent_id, matter_key)
  );

  CREATE TABLE IF NOT EXISTS routines (
    id                   TEXT PRIMARY KEY,
    agent_id             TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    title                TEXT NOT NULL,
    cron                 TEXT NOT NULL,
    timezone             TEXT NOT NULL DEFAULT 'UTC',
    prompt               TEXT NOT NULL,
    enabled              INTEGER NOT NULL DEFAULT 1,
    last_status          TEXT NOT NULL DEFAULT 'idle' CHECK (last_status IN ('idle','running','ok','quiet','failed')),
    last_run_at          INTEGER,
    next_run_at          INTEGER,
    consecutive_failures INTEGER NOT NULL DEFAULT 0,
    created_at           INTEGER NOT NULL,
    updated_at           INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS autonomy_policies (
    agent_id              TEXT PRIMARY KEY REFERENCES agents(id) ON DELETE CASCADE,
    always_allow_json     TEXT NOT NULL DEFAULT '[]',
    deny_unless_asked_json TEXT NOT NULL DEFAULT '[]',
    always_deny_json      TEXT NOT NULL DEFAULT '[]',
    daily_budget_override INTEGER,
    updated_at            INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS approval_requests (
    id               TEXT PRIMARY KEY,
    agent_id         TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    task_id          TEXT REFERENCES worker_tasks(id) ON DELETE SET NULL,
    thread_id        TEXT,
    autonomy_level   TEXT NOT NULL,
    title            TEXT NOT NULL,
    action_summary   TEXT NOT NULL,
    risk_summary     TEXT NOT NULL,
    reviewer_verdict TEXT,
    status           TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','denied','expired')),
    decision_note    TEXT,
    expires_at       INTEGER NOT NULL,
    created_at       INTEGER NOT NULL,
    decided_at       INTEGER,
    revision         INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_approval_status ON approval_requests(status, expires_at);

  CREATE TABLE IF NOT EXISTS decision_log (
    id             TEXT PRIMARY KEY,
    agent_id       TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    approval_id    TEXT REFERENCES approval_requests(id) ON DELETE SET NULL,
    autonomy_level TEXT NOT NULL,
    outcome        TEXT NOT NULL CHECK (outcome IN ('allowed','approved','denied','expired','blocked')),
    title          TEXT NOT NULL,
    reason         TEXT NOT NULL,
    created_at     INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_decision_created ON decision_log(created_at DESC);

  CREATE TABLE IF NOT EXISTS human_tasks (
    id                    TEXT PRIMARY KEY,
    agent_id              TEXT REFERENCES agents(id) ON DELETE SET NULL,
    thread_id             TEXT,
    kind                  TEXT NOT NULL CHECK (kind IN ('access','setup','payment','review','communicate','physical')),
    blocking              INTEGER NOT NULL DEFAULT 0,
    title                 TEXT NOT NULL,
    steps_markdown        TEXT NOT NULL DEFAULT '',
    action_url            TEXT,
    expected_env_vars_json TEXT NOT NULL DEFAULT '[]',
    agent_capability_hint TEXT,
    status                TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','snoozed','delegated_to_agent','done','returned')),
    snoozed_until         INTEGER,
    resolution_note       TEXT,
    created_at            INTEGER NOT NULL,
    updated_at            INTEGER NOT NULL,
    revision              INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_human_tasks_status ON human_tasks(status, blocking DESC, updated_at DESC);

  CREATE TABLE IF NOT EXISTS data_sources (
    id                TEXT PRIMARY KEY,
    name              TEXT NOT NULL,
    kind              TEXT NOT NULL CHECK (kind IN ('rss','calendar','email','notion','local_vault','mcp_cli')),
    target            TEXT NOT NULL,
    agent_id          TEXT REFERENCES agents(id) ON DELETE SET NULL,
    poll_minutes      INTEGER NOT NULL DEFAULT 30,
    enabled           INTEGER NOT NULL DEFAULT 0,
    read_only         INTEGER NOT NULL DEFAULT 1,
    preflight_status  TEXT NOT NULL DEFAULT 'untested' CHECK (preflight_status IN ('untested','passed','failed')),
    preflight_message TEXT,
    last_sync_at      INTEGER,
    last_error        TEXT,
    created_at        INTEGER NOT NULL,
    updated_at        INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS briefing_items (
    id            TEXT PRIMARY KEY,
    source_id     TEXT REFERENCES data_sources(id) ON DELETE SET NULL,
    source_kind   TEXT NOT NULL DEFAULT 'system',
    agent_id      TEXT REFERENCES agents(id) ON DELETE SET NULL,
    horizon       TEXT NOT NULL CHECK (horizon IN ('now','next','later','nice_to_know')),
    status        TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','snoozed','done','dismissed')),
    dedupe_key    TEXT NOT NULL UNIQUE,
    title         TEXT NOT NULL,
    summary       TEXT NOT NULL,
    source_url    TEXT,
    draft_reply   TEXT,
    actions_json  TEXT NOT NULL DEFAULT '[]',
    snoozed_until INTEGER,
    created_at    INTEGER NOT NULL,
    updated_at    INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_briefings_horizon ON briefing_items(status, horizon, updated_at DESC);

  CREATE TABLE IF NOT EXISTS source_cursors (
    source_id  TEXT PRIMARY KEY REFERENCES data_sources(id) ON DELETE CASCADE,
    cursor     TEXT,
    etag       TEXT,
    seen_json  TEXT NOT NULL DEFAULT '[]',
    updated_at INTEGER NOT NULL
  );`,
  `ALTER TABLE worker_tasks ADD COLUMN prompt TEXT NOT NULL DEFAULT '';
  ALTER TABLE worker_tasks ADD COLUMN reasoning TEXT;
  ALTER TABLE worker_tasks ADD COLUMN cwd TEXT;
  ALTER TABLE agent_exchanges ADD COLUMN thread_id TEXT;`,
  `ALTER TABLE approval_requests ADD COLUMN interaction_id TEXT;
  ALTER TABLE human_tasks ADD COLUMN worker_task_id TEXT;
  ALTER TABLE source_cursors ADD COLUMN last_modified TEXT;`,
  `UPDATE agents SET preferred_chat_mode = 'native' WHERE preferred_chat_mode = 'im';`,
  `ALTER TABLE agents ADD COLUMN avatar_config_json TEXT;
  ALTER TABLE routines ADD COLUMN schedule_kind TEXT NOT NULL DEFAULT 'cron';
  ALTER TABLE routines ADD COLUMN run_once_at INTEGER;

  CREATE TABLE agent_soul_revisions_v4 (
    id           TEXT PRIMARY KEY,
    agent_id     TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    version      INTEGER NOT NULL,
    title        TEXT NOT NULL,
    instructions TEXT NOT NULL,
    source_kind  TEXT NOT NULL CHECK (source_kind IN ('template','interview','manual','rollback','lesson')),
    diff_note    TEXT,
    is_active    INTEGER NOT NULL DEFAULT 0,
    created_at   INTEGER NOT NULL,
    UNIQUE(agent_id, version)
  );
  INSERT INTO agent_soul_revisions_v4 SELECT id, agent_id, version, title, instructions, source_kind, diff_note, is_active, created_at FROM agent_soul_revisions;
  DROP TABLE agent_soul_revisions;
  ALTER TABLE agent_soul_revisions_v4 RENAME TO agent_soul_revisions;
  CREATE INDEX IF NOT EXISTS idx_soul_agent_active ON agent_soul_revisions(agent_id, is_active DESC, version DESC);

  CREATE TABLE agent_memory_blocks_v4 (
    id         TEXT PRIMARY KEY,
    agent_id   TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    key        TEXT NOT NULL,
    title      TEXT NOT NULL,
    body       TEXT NOT NULL,
    pinned     INTEGER NOT NULL DEFAULT 0,
    active     INTEGER NOT NULL DEFAULT 1,
    local_only INTEGER NOT NULL DEFAULT 0,
    source     TEXT NOT NULL DEFAULT 'user' CHECK (source IN ('user','assistant','interview','lesson')),
    revision   INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE(agent_id, key)
  );
  INSERT INTO agent_memory_blocks_v4 SELECT id, agent_id, key, title, body, pinned, active, local_only, source, revision, created_at, updated_at FROM agent_memory_blocks;
  DROP TABLE agent_memory_blocks;
  ALTER TABLE agent_memory_blocks_v4 RENAME TO agent_memory_blocks;
  CREATE INDEX IF NOT EXISTS idx_memory_agent ON agent_memory_blocks(agent_id, active DESC, pinned DESC, updated_at DESC);

  CREATE TABLE IF NOT EXISTS usage_events (
    id            TEXT PRIMARY KEY,
    agent_id      TEXT REFERENCES agents(id) ON DELETE SET NULL,
    thread_id     TEXT NOT NULL,
    provider_id   TEXT NOT NULL DEFAULT '',
    model         TEXT NOT NULL DEFAULT '',
    source_kind   TEXT NOT NULL DEFAULT 'chat',
    input_tokens  INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    total_tokens  INTEGER NOT NULL DEFAULT 0,
    cost_usd_cents REAL NOT NULL DEFAULT 0,
    created_at    INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_usage_events_created ON usage_events(created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_usage_events_agent ON usage_events(agent_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS thread_usage_watermarks (
    thread_id           TEXT PRIMARY KEY,
    last_total_tokens   INTEGER NOT NULL DEFAULT 0,
    last_cost_usd_cents REAL NOT NULL DEFAULT 0,
    updated_at          INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS channels (
    id            TEXT PRIMARY KEY,
    slug          TEXT NOT NULL UNIQUE,
    name          TEXT NOT NULL,
    topic         TEXT NOT NULL DEFAULT '',
    lead_agent_id TEXT REFERENCES agents(id) ON DELETE SET NULL,
    cover_seed    TEXT NOT NULL,
    archived      INTEGER NOT NULL DEFAULT 0,
    created_at    INTEGER NOT NULL,
    updated_at    INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS channel_members (
    channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    agent_id   TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    role       TEXT NOT NULL DEFAULT 'member',
    joined_at  INTEGER NOT NULL,
    PRIMARY KEY (channel_id, agent_id)
  );

  CREATE TABLE IF NOT EXISTS channel_projections (
    channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    agent_id   TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    thread_id  TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (channel_id, agent_id)
  );
  CREATE INDEX IF NOT EXISTS idx_channel_projections_thread ON channel_projections(thread_id);

  CREATE TABLE IF NOT EXISTS channel_messages (
    id              TEXT PRIMARY KEY,
    channel_id      TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    seq             INTEGER NOT NULL,
    sender_kind     TEXT NOT NULL,
    sender_agent_id TEXT REFERENCES agents(id) ON DELETE SET NULL,
    sender_label    TEXT NOT NULL,
    body            TEXT NOT NULL,
    task_id         TEXT,
    created_at      INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_channel_messages_channel_seq ON channel_messages(channel_id, seq);

  CREATE TABLE IF NOT EXISTS channel_tasks (
    id                   TEXT PRIMARY KEY,
    channel_id           TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    assignee_agent_id    TEXT REFERENCES agents(id) ON DELETE SET NULL,
    created_by_agent_id  TEXT REFERENCES agents(id) ON DELETE SET NULL,
    title                TEXT NOT NULL,
    prompt               TEXT NOT NULL,
    status               TEXT NOT NULL DEFAULT 'todo',
    summary              TEXT,
    projection_thread_id TEXT,
    created_at           INTEGER NOT NULL,
    updated_at           INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_channel_tasks_channel ON channel_tasks(channel_id, updated_at DESC);

  CREATE TABLE IF NOT EXISTS lesson_proposals (
    id               TEXT PRIMARY KEY,
    agent_id         TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    source_kind      TEXT NOT NULL,
    source_ref_id    TEXT,
    target_kind      TEXT NOT NULL,
    title            TEXT NOT NULL,
    rationale        TEXT NOT NULL,
    proposed_content TEXT NOT NULL,
    status           TEXT NOT NULL DEFAULT 'pending',
    created_at       INTEGER NOT NULL,
    decided_at       INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_lesson_proposals_agent ON lesson_proposals(agent_id, status, created_at DESC);`,
  `ALTER TABLE concierge_settings ADD COLUMN default_host_id TEXT;
  ALTER TABLE agents ADD COLUMN host_id TEXT;
  ALTER TABLE agents ADD COLUMN last_memory_review_seq INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE agents ADD COLUMN last_memory_review_at INTEGER;
  ALTER TABLE routines ADD COLUMN quiet_when_ok INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE channels ADD COLUMN default_topology TEXT NOT NULL DEFAULT 'free';

  CREATE TABLE IF NOT EXISTS channel_topology_runs (
    id                 TEXT PRIMARY KEY,
    channel_id         TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    topology           TEXT NOT NULL,
    topic              TEXT NOT NULL,
    steps_json         TEXT NOT NULL,
    current_step_index INTEGER NOT NULL DEFAULT 0,
    status             TEXT NOT NULL DEFAULT 'running',
    created_at         INTEGER NOT NULL,
    updated_at         INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_channel_topology_runs_channel ON channel_topology_runs(channel_id, updated_at DESC);`,
  // Added after the antigravity-pro rename: only rewrites the untouched default value.
  `UPDATE concierge_settings
    SET cost_guarded_providers_json = '["antigravity-cli","antigravity-pro"]'
    WHERE id = 1 AND cost_guarded_providers_json = '["antigravity-cli"]';`,
];

const txDepth = new WeakMap<object, number>();

export function withTransaction<T>(db: SqlDatabase, fn: () => T): T {
  const depth = txDepth.get(db as object) ?? 0;
  const spName = `concierge_sp_${depth}`;
  txDepth.set(db as object, depth + 1);

  if (depth === 0) {
    db.exec("BEGIN IMMEDIATE");
  } else {
    db.exec(`SAVEPOINT ${spName}`);
  }

  try {
    const result = fn();
    if (depth === 0) {
      db.exec("COMMIT");
    } else {
      db.exec(`RELEASE SAVEPOINT ${spName}`);
    }
    return result;
  } catch (err) {
    try {
      if (depth === 0) {
        db.exec("ROLLBACK");
      } else {
        db.exec(`ROLLBACK TO SAVEPOINT ${spName}`);
        db.exec(`RELEASE SAVEPOINT ${spName}`);
      }
    } catch {
      // Ignore rollback errors after original failure
    }
    throw err;
  } finally {
    if (depth === 0) {
      txDepth.delete(db as object);
    } else {
      txDepth.set(db as object, depth);
    }
  }
}
