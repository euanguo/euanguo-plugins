import { randomUUID } from "node:crypto";
import type { ForgottenFactEntry } from "../lib/domain/memory.ts";
import type {
  StewardAssigneeKind,
  StewardAvatarSpec,
  StewardChatKind,
  StewardChatRecord,
  StewardChatStatus,
  StewardFirstRunState,
  StewardFollowUpMode,
  StewardItemDecision,
  StewardItemEventKind,
  StewardItemEventRecord,
  StewardItemLink,
  StewardItemRecord,
  StewardItemState,
  StewardLocale,
  StewardNowSummary,
  StewardPermissionMode,
  StewardRecord,
  StewardScheduleKind,
  StewardScheduleRecord,
  StewardSettings,
} from "../lib/domain/types.ts";

export interface SqlStatementLike {
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
  run(...params: unknown[]): { changes: number | bigint; lastInsertRowid?: number | bigint };
}

export interface SqlDatabaseLike {
  prepare(sql: string): SqlStatementLike;
  exec(sql: string): void;
}

/**
 * Append-only SQLite migration list for Steward (`v1`, finalized pre-install).
 * Never edit or reorder statements after first live install because
 * `bb.storage.migrate` hashes every statement by index.
 */
export const STEWARD_MIGRATIONS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS stewards (
    id TEXT PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    tagline TEXT NOT NULL DEFAULT '',
    folder_name TEXT,
    sort_order REAL NOT NULL DEFAULT 0,
    avatar_json TEXT NOT NULL DEFAULT '{}',
    host_id TEXT,
    home_environment_id TEXT,
    home_path TEXT,
    project_id TEXT,
    provider_id TEXT NOT NULL,
    model TEXT NOT NULL,
    reasoning_level TEXT NOT NULL DEFAULT 'high',
    service_tier TEXT,
    permission_mode TEXT NOT NULL DEFAULT 'auto',
    follow_up_mode TEXT NOT NULL DEFAULT 'steer',
    first_run_state TEXT NOT NULL DEFAULT 'pending',
    forgotten_memories_json TEXT NOT NULL DEFAULT '[]',
    paused INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS steward_chats (
    id TEXT PRIMARY KEY,
    steward_id TEXT NOT NULL REFERENCES stewards(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    thread_id TEXT,
    parent_chat_id TEXT REFERENCES steward_chats(id) ON DELETE SET NULL,
    project_id TEXT,
    item_uid TEXT,
    schedule_id TEXT,
    worktree_env_id TEXT,
    branch_name TEXT,
    pr_url TEXT,
    status TEXT NOT NULL DEFAULT 'idle',
    is_owner_only INTEGER NOT NULL DEFAULT 1,
    last_active_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_steward_chats_steward_kind_active
    ON steward_chats (steward_id, kind, last_active_at DESC)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_steward_chats_thread_id_unique
    ON steward_chats (thread_id)
    WHERE thread_id IS NOT NULL`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_steward_chats_one_home
    ON steward_chats (steward_id)
    WHERE kind = 'home'`,
  `CREATE INDEX IF NOT EXISTS idx_steward_chats_idle_reap
    ON steward_chats (kind, status, last_active_at)`,
  `CREATE TABLE IF NOT EXISTS steward_items (
    uid TEXT PRIMARY KEY,
    steward_id TEXT NOT NULL REFERENCES stewards(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    state TEXT NOT NULL,
    status_note TEXT NOT NULL DEFAULT '',
    wait_reason TEXT,
    wait_target_json TEXT,
    decisions_json TEXT NOT NULL DEFAULT '[]',
    pending_interaction_id TEXT,
    assignee_kind TEXT NOT NULL DEFAULT 'owner',
    assignee_steward_id TEXT REFERENCES stewards(id) ON DELETE SET NULL,
    snoozed_until INTEGER,
    origin_chat_id TEXT REFERENCES steward_chats(id) ON DELETE SET NULL,
    links_json TEXT NOT NULL DEFAULT '[]',
    asked_by TEXT,
    version INTEGER NOT NULL DEFAULT 1,
    seen_event_id TEXT,
    closed_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_steward_items_steward_state_updated
    ON steward_items (steward_id, state, updated_at DESC)`,
  `CREATE TABLE IF NOT EXISTS steward_item_events (
    id TEXT PRIMARY KEY,
    item_uid TEXT NOT NULL REFERENCES steward_items(uid) ON DELETE CASCADE,
    steward_id TEXT NOT NULL REFERENCES stewards(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    actor TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    meta_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_steward_item_events_item_created
    ON steward_item_events (item_uid, created_at ASC)`,
  `CREATE TABLE IF NOT EXISTS steward_schedules (
    id TEXT PRIMARY KEY,
    steward_id TEXT NOT NULL REFERENCES stewards(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    name TEXT NOT NULL,
    prompt TEXT NOT NULL DEFAULT '',
    cron_expr TEXT,
    timezone TEXT,
    run_at INTEGER,
    item_uid TEXT REFERENCES steward_items(uid) ON DELETE SET NULL,
    running_chat_id TEXT REFERENCES steward_chats(id) ON DELETE SET NULL,
    event_spec_json TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    last_run_at INTEGER,
    next_run_at INTEGER,
    last_status TEXT,
    last_error TEXT,
    state_json TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_steward_schedules_enabled_next
    ON steward_schedules (enabled, next_run_at)`,
  `CREATE INDEX IF NOT EXISTS idx_steward_schedules_steward
    ON steward_schedules (steward_id)`,
  // v2_bound_project_and_schedule_lease (append-only; indices 0..12 are immutable v1)
  `ALTER TABLE stewards ADD COLUMN bound_project_id TEXT`,
  `ALTER TABLE steward_schedules ADD COLUMN lease_until INTEGER`,
  // v3_global_settings_and_channels (append-only; indices 0..14 are immutable v1+v2)
  `ALTER TABLE steward_schedules ADD COLUMN quiet_when_ok INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE stewards ADD COLUMN avatar_symbol TEXT`,
  `ALTER TABLE stewards ADD COLUMN avatar_color TEXT`,
  `CREATE TABLE IF NOT EXISTS steward_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    locale TEXT NOT NULL DEFAULT 'auto',
    global_paused INTEGER NOT NULL DEFAULT 0,
    quiet_hours_start TEXT,
    quiet_hours_end TEXT,
    default_host_id TEXT,
    updated_at TEXT NOT NULL
  )`,
  `INSERT OR IGNORE INTO steward_settings (id, locale, global_paused, quiet_hours_start, quiet_hours_end, default_host_id, updated_at)
    VALUES (1, 'auto', 0, NULL, NULL, NULL, '1970-01-01T00:00:00.000Z')`,
  `CREATE TABLE IF NOT EXISTS steward_channels (
    id TEXT PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    topology TEXT NOT NULL DEFAULT 'free',
    lead_steward_id TEXT REFERENCES stewards(id) ON DELETE SET NULL,
    max_turns INTEGER NOT NULL DEFAULT 6,
    paused INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS steward_channel_members (
    channel_id TEXT NOT NULL REFERENCES steward_channels(id) ON DELETE CASCADE,
    steward_id TEXT NOT NULL REFERENCES stewards(id) ON DELETE CASCADE,
    role_label TEXT NOT NULL DEFAULT '',
    position INTEGER NOT NULL DEFAULT 0,
    added_at TEXT NOT NULL,
    PRIMARY KEY (channel_id, steward_id)
  )`,
  `CREATE TABLE IF NOT EXISTS steward_channel_projections (
    channel_id TEXT NOT NULL REFERENCES steward_channels(id) ON DELETE CASCADE,
    steward_id TEXT NOT NULL REFERENCES stewards(id) ON DELETE CASCADE,
    thread_id TEXT UNIQUE,
    status TEXT NOT NULL DEFAULT 'idle',
    last_synced_seq INTEGER NOT NULL DEFAULT 0,
    last_activity_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (channel_id, steward_id)
  )`,
  `CREATE TABLE IF NOT EXISTS steward_channel_messages (
    id TEXT PRIMARY KEY,
    channel_id TEXT NOT NULL REFERENCES steward_channels(id) ON DELETE CASCADE,
    seq INTEGER NOT NULL,
    sender_kind TEXT NOT NULL,
    sender_steward_id TEXT REFERENCES stewards(id) ON DELETE SET NULL,
    body TEXT NOT NULL,
    mentions_json TEXT NOT NULL DEFAULT '[]',
    run_id TEXT,
    step_index INTEGER,
    handoff_item_uid TEXT,
    created_at TEXT NOT NULL,
    UNIQUE (channel_id, seq)
  )`,
  `CREATE TABLE IF NOT EXISTS steward_channel_runs (
    id TEXT PRIMARY KEY,
    channel_id TEXT NOT NULL REFERENCES steward_channels(id) ON DELETE CASCADE,
    topology TEXT NOT NULL,
    status TEXT NOT NULL,
    current_step INTEGER NOT NULL DEFAULT 0,
    total_steps INTEGER NOT NULL DEFAULT 0,
    active_steward_id TEXT REFERENCES stewards(id) ON DELETE SET NULL,
    steps_json TEXT NOT NULL DEFAULT '[]',
    summary TEXT,
    error_message TEXT,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    updated_at TEXT NOT NULL
  )`,
  `ALTER TABLE steward_items ADD COLUMN channel_id TEXT REFERENCES steward_channels(id) ON DELETE SET NULL`,
  `CREATE INDEX IF NOT EXISTS idx_steward_items_channel_id ON steward_items (channel_id)`,
  `CREATE INDEX IF NOT EXISTS idx_steward_channel_members_channel_pos ON steward_channel_members (channel_id, position)`,
  `CREATE INDEX IF NOT EXISTS idx_steward_channel_runs_channel_status ON steward_channel_runs (channel_id, status)`,
  `CREATE INDEX IF NOT EXISTS idx_steward_channel_projections_steward ON steward_channel_projections (steward_id)`,
  `CREATE INDEX IF NOT EXISTS idx_steward_channel_projections_status_activity ON steward_channel_projections (status, last_activity_at)`,
  `CREATE INDEX IF NOT EXISTS idx_steward_channel_runs_channel_started ON steward_channel_runs (channel_id, started_at DESC)`,
];

export const STEWARD_V1_MIGRATION_COUNT = 13;

function safeJsonParse<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== "string" || raw.length === 0) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function asNullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asNullableNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function mapStewardRow(row: Record<string, unknown>): StewardRecord {
  const rawAvatar = safeJsonParse<unknown>(row.avatar_json, {});
  const parsedAvatar: StewardAvatarSpec =
    rawAvatar && typeof rawAvatar === "object" && !Array.isArray(rawAvatar)
      ? (rawAvatar as StewardAvatarSpec)
      : {};
  const avatarSymbolCol = asNullableString(row.avatar_symbol);
  const avatarColorCol = asNullableString(row.avatar_color);
  const avatar: StewardAvatarSpec =
    Object.keys(parsedAvatar).length > 0
      ? parsedAvatar
      : avatarSymbolCol
        ? {
            kind: "symbol",
            glyph: avatarSymbolCol,
            ...(avatarColorCol ? { color: avatarColorCol, tone: avatarColorCol } : {}),
          }
        : {};
  const avatarSymbol = avatarSymbolCol ?? (avatar.glyph?.trim() || null);
  const avatarColor =
    avatarColorCol ?? (avatar.color?.trim() || avatar.tone?.trim() || null);
  return {
    id: String(row.id),
    slug: String(row.slug),
    name: String(row.name),
    tagline: String(row.tagline ?? ""),
    folderName: asNullableString(row.folder_name),
    sortOrder: Number(row.sort_order ?? 0),
    avatar,
    avatarSpec: avatar,
    avatarSymbol,
    avatarColor,
    hostId: asNullableString(row.host_id),
    homeEnvironmentId: asNullableString(row.home_environment_id),
    homePath: asNullableString(row.home_path),
    projectId: asNullableString(row.project_id),
    boundProjectId: asNullableString(row.bound_project_id),
    providerId: String(row.provider_id),
    model: String(row.model),
    reasoningLevel: String(row.reasoning_level ?? "high"),
    serviceTier: asNullableString(row.service_tier),
    permissionMode: String(row.permission_mode ?? "auto") as StewardPermissionMode,
    followUpMode: String(row.follow_up_mode ?? "steer") as StewardFollowUpMode,
    firstRunState: String(row.first_run_state ?? "pending") as StewardFirstRunState,
    paused: Number(row.paused ?? 0) !== 0,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

function mapChatRow(row: Record<string, unknown>): StewardChatRecord {
  return {
    id: String(row.id),
    stewardId: String(row.steward_id),
    kind: String(row.kind) as StewardChatKind,
    title: String(row.title),
    threadId: asNullableString(row.thread_id),
    parentChatId: asNullableString(row.parent_chat_id),
    projectId: asNullableString(row.project_id),
    itemUid: asNullableString(row.item_uid),
    scheduleId: asNullableString(row.schedule_id),
    worktreeEnvId: asNullableString(row.worktree_env_id),
    branchName: asNullableString(row.branch_name),
    prUrl: asNullableString(row.pr_url),
    status: String(row.status ?? "idle") as StewardChatStatus,
    isOwnerOnly: Number(row.is_owner_only ?? 1) !== 0,
    lastActiveAt: Number(row.last_active_at),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

export function mapItemRow(row: Record<string, unknown>): StewardItemRecord {
  const seenEventId = asNullableString(row.seen_event_id);
  const latestEventId = asNullableString(row.latest_event_id);
  return {
    uid: String(row.uid),
    stewardId: String(row.steward_id),
    title: String(row.title),
    description: String(row.description ?? ""),
    state: String(row.state) as StewardItemState,
    statusNote: String(row.status_note ?? ""),
    waitReason: asNullableString(row.wait_reason),
    waitTarget: row.wait_target_json
      ? safeJsonParse<Record<string, unknown> | null>(row.wait_target_json, null)
      : null,
    decisions: safeJsonParse<StewardItemDecision[]>(row.decisions_json, []),
    pendingInteractionId: asNullableString(row.pending_interaction_id),
    assigneeKind: String(row.assignee_kind ?? "owner") as StewardAssigneeKind,
    assigneeStewardId: asNullableString(row.assignee_steward_id),
    snoozedUntil: asNullableNumber(row.snoozed_until),
    originChatId: asNullableString(row.origin_chat_id),
    channelId: asNullableString(row.channel_id),
    links: safeJsonParse<StewardItemLink[]>(row.links_json, []),
    askedBy: asNullableString(row.asked_by),
    version: Number(row.version ?? 1),
    seenEventId,
    latestEventId,
    hasUnseen: latestEventId !== null && seenEventId !== latestEventId,
    closedAt: asNullableNumber(row.closed_at),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

function mapItemEventRow(row: Record<string, unknown>): StewardItemEventRecord {
  return {
    id: String(row.id),
    itemUid: String(row.item_uid),
    stewardId: String(row.steward_id),
    kind: String(row.kind),
    actor: String(row.actor),
    body: String(row.body ?? ""),
    meta: safeJsonParse<Record<string, unknown>>(row.meta_json, {}),
    createdAt: Number(row.created_at),
  };
}

function mapScheduleRow(row: Record<string, unknown>): StewardScheduleRecord {
  return {
    id: String(row.id),
    stewardId: String(row.steward_id),
    kind: String(row.kind) as StewardScheduleKind,
    name: String(row.name),
    prompt: String(row.prompt ?? ""),
    cronExpr: asNullableString(row.cron_expr),
    timezone: asNullableString(row.timezone),
    runAt: asNullableNumber(row.run_at),
    itemUid: asNullableString(row.item_uid),
    runningChatId: asNullableString(row.running_chat_id),
    eventSpec: row.event_spec_json
      ? safeJsonParse<Record<string, unknown> | null>(row.event_spec_json, null)
      : null,
    enabled: Number(row.enabled ?? 1) !== 0,
    quietWhenOk: Number(row.quiet_when_ok ?? 0) !== 0,
    lastRunAt: asNullableNumber(row.last_run_at),
    nextRunAt: asNullableNumber(row.next_run_at),
    lastStatus: asNullableString(row.last_status),
    lastError: asNullableString(row.last_error),
    state: safeJsonParse<Record<string, unknown>>(row.state_json, {}),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

export interface CreateStewardInput {
  readonly id?: string;
  readonly slug: string;
  readonly name: string;
  readonly tagline?: string;
  readonly folderName?: string | null;
  readonly sortOrder?: number;
  readonly avatar?: StewardAvatarSpec;
  readonly hostId?: string | null;
  readonly homeEnvironmentId?: string | null;
  readonly homePath?: string | null;
  readonly projectId?: string | null;
  readonly boundProjectId?: string | null;
  readonly providerId: string;
  readonly model: string;
  readonly reasoningLevel?: string;
  readonly serviceTier?: string | null;
  readonly permissionMode?: StewardPermissionMode;
  readonly followUpMode?: StewardFollowUpMode;
  readonly firstRunState?: StewardFirstRunState;
  readonly paused?: boolean;
}

export interface UpdateStewardPatch {
  readonly name?: string;
  readonly tagline?: string;
  readonly folderName?: string | null;
  readonly sortOrder?: number;
  readonly avatar?: StewardAvatarSpec;
  readonly hostId?: string | null;
  readonly homeEnvironmentId?: string | null;
  readonly homePath?: string | null;
  readonly projectId?: string | null;
  readonly boundProjectId?: string | null;
  readonly providerId?: string;
  readonly model?: string;
  readonly reasoningLevel?: string;
  readonly serviceTier?: string | null;
  readonly permissionMode?: StewardPermissionMode;
  readonly followUpMode?: StewardFollowUpMode;
  readonly firstRunState?: StewardFirstRunState;
  readonly paused?: boolean;
}

export interface CreateChatInput {
  readonly id?: string;
  readonly stewardId: string;
  readonly kind: StewardChatKind;
  readonly title: string;
  readonly threadId?: string | null;
  readonly parentChatId?: string | null;
  readonly projectId?: string | null;
  readonly itemUid?: string | null;
  readonly scheduleId?: string | null;
  readonly worktreeEnvId?: string | null;
  readonly branchName?: string | null;
  readonly prUrl?: string | null;
  readonly status?: StewardChatStatus;
  readonly isOwnerOnly?: boolean;
  readonly lastActiveAt?: number;
}

export interface UpdateChatPatch {
  readonly title?: string;
  readonly threadId?: string | null;
  readonly projectId?: string | null;
  readonly itemUid?: string | null;
  readonly scheduleId?: string | null;
  readonly status?: StewardChatStatus;
  readonly isOwnerOnly?: boolean;
  readonly lastActiveAt?: number;
  readonly worktreeEnvId?: string | null;
  readonly branchName?: string | null;
  readonly prUrl?: string | null;
}

export interface CreateItemInput {
  readonly uid?: string;
  readonly stewardId: string;
  readonly title: string;
  readonly description?: string;
  readonly state?: StewardItemState;
  readonly statusNote?: string;
  readonly waitReason?: string | null;
  readonly waitTarget?: Record<string, unknown> | null;
  readonly decisions?: readonly StewardItemDecision[];
  readonly pendingInteractionId?: string | null;
  readonly assigneeKind?: StewardAssigneeKind;
  readonly assigneeStewardId?: string | null;
  readonly snoozedUntil?: number | null;
  readonly originChatId?: string | null;
  readonly channelId?: string | null;
  readonly links?: readonly StewardItemLink[];
  readonly askedBy?: string | null;
  readonly closedAt?: number | null;
}

export interface UpdateItemPatch {
  readonly stewardId?: string;
  readonly title?: string;
  readonly description?: string;
  readonly state?: StewardItemState;
  readonly statusNote?: string;
  readonly waitReason?: string | null;
  readonly waitTarget?: Record<string, unknown> | null;
  readonly decisions?: readonly StewardItemDecision[];
  readonly pendingInteractionId?: string | null;
  readonly assigneeKind?: StewardAssigneeKind;
  readonly assigneeStewardId?: string | null;
  readonly snoozedUntil?: number | null;
  readonly originChatId?: string | null;
  readonly channelId?: string | null;
  readonly links?: readonly StewardItemLink[];
  readonly askedBy?: string | null;
  readonly seenEventId?: string | null;
  readonly closedAt?: number | null;
}

export interface AppendItemEventInput {
  readonly id?: string;
  readonly itemUid: string;
  readonly stewardId: string;
  readonly kind: StewardItemEventKind | string;
  readonly actor: string;
  readonly body?: string;
  readonly meta?: Record<string, unknown>;
}

export interface CreateScheduleInput {
  readonly id?: string;
  readonly stewardId: string;
  readonly kind: StewardScheduleKind;
  readonly name: string;
  readonly prompt?: string;
  readonly cronExpr?: string | null;
  readonly timezone?: string | null;
  readonly runAt?: number | null;
  readonly itemUid?: string | null;
  readonly runningChatId?: string | null;
  readonly eventSpec?: Record<string, unknown> | null;
  readonly enabled?: boolean;
  readonly quietWhenOk?: boolean;
  readonly nextRunAt?: number | null;
  readonly state?: Record<string, unknown>;
}

export interface UpdateSchedulePatch {
  readonly name?: string;
  readonly prompt?: string;
  readonly cronExpr?: string | null;
  readonly timezone?: string | null;
  readonly runAt?: number | null;
  readonly itemUid?: string | null;
  readonly runningChatId?: string | null;
  readonly eventSpec?: Record<string, unknown> | null;
  readonly enabled?: boolean;
  readonly quietWhenOk?: boolean;
  readonly lastRunAt?: number | null;
  readonly nextRunAt?: number | null;
  readonly lastStatus?: string | null;
  readonly lastError?: string | null;
  readonly state?: Record<string, unknown>;
}

export type ItemCasUpdateResult =
  | { readonly status: "updated"; readonly item: StewardItemRecord }
  | { readonly status: "not_found" }
  | { readonly status: "conflict"; readonly current: StewardItemRecord };

export function createStewardId(
  prefix: "stw" | "cht" | "itm" | "evt" | "sch" | "chn" | "cmsg" | "crun",
): string {
  return `${prefix}_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
}

export function createStewardStore(db: SqlDatabaseLike, now: () => number = () => Date.now()) {
  const listStewards = (): StewardRecord[] => {
    const rows = db
      .prepare("SELECT * FROM stewards ORDER BY sort_order ASC, created_at ASC")
      .all() as Record<string, unknown>[];
    return rows.map(mapStewardRow);
  };

  const getSteward = (id: string): StewardRecord | null => {
    const row = db
      .prepare("SELECT * FROM stewards WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapStewardRow(row) : null;
  };

  const getStewardBySlug = (slug: string): StewardRecord | null => {
    const row = db
      .prepare("SELECT * FROM stewards WHERE slug = ?")
      .get(slug) as Record<string, unknown> | undefined;
    return row ? mapStewardRow(row) : null;
  };

  const createUniqueSlug = (baseSlug: string): string => {
    let candidate = baseSlug;
    let suffix = 2;
    while (getStewardBySlug(candidate) !== null) {
      candidate = `${baseSlug}-${suffix}`;
      suffix += 1;
    }
    return candidate;
  };

  const insertSteward = (input: CreateStewardInput): StewardRecord => {
    const ts = now();
    const id = input.id ?? createStewardId("stw");
    const slug = createUniqueSlug(input.slug);
    db.prepare(
      `INSERT INTO stewards (
        id, slug, name, tagline, folder_name, sort_order, avatar_json,
        avatar_symbol, avatar_color,
        host_id, home_environment_id, home_path, project_id, bound_project_id,
        provider_id, model, reasoning_level, service_tier,
        permission_mode, follow_up_mode, first_run_state, forgotten_memories_json,
        paused, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      slug,
      input.name,
      input.tagline ?? "",
      input.folderName ?? null,
      input.sortOrder ?? ts,
      JSON.stringify(input.avatar ?? {}),
      input.avatar?.glyph?.trim() || null,
      input.avatar?.color?.trim() || input.avatar?.tone?.trim() || null,
      input.hostId ?? null,
      input.homeEnvironmentId ?? null,
      input.homePath ?? null,
      input.projectId ?? null,
      input.boundProjectId ?? null,
      input.providerId,
      input.model,
      input.reasoningLevel ?? "high",
      input.serviceTier ?? null,
      input.permissionMode ?? "auto",
      input.followUpMode ?? "steer",
      input.firstRunState ?? "pending",
      "[]",
      input.paused ? 1 : 0,
      ts,
      ts,
    );
    const created = getSteward(id);
    if (!created) throw new Error(`Failed to reload created steward ${id}`);
    return created;
  };

  const updateSteward = (id: string, patch: UpdateStewardPatch): StewardRecord | null => {
    const current = getSteward(id);
    if (!current) return null;
    const ts = now();
    const nextAvatar = patch.avatar ?? current.avatar;
    db.prepare(
      `UPDATE stewards SET
        name = ?, tagline = ?, folder_name = ?, sort_order = ?, avatar_json = ?,
        avatar_symbol = ?, avatar_color = ?,
        host_id = ?, home_environment_id = ?, home_path = ?, project_id = ?, bound_project_id = ?,
        provider_id = ?, model = ?, reasoning_level = ?, service_tier = ?,
        permission_mode = ?, follow_up_mode = ?, first_run_state = ?, paused = ?,
        updated_at = ?
       WHERE id = ?`,
    ).run(
      patch.name ?? current.name,
      patch.tagline ?? current.tagline,
      patch.folderName !== undefined ? patch.folderName : current.folderName,
      patch.sortOrder ?? current.sortOrder,
      JSON.stringify(nextAvatar),
      nextAvatar.glyph?.trim() || null,
      nextAvatar.color?.trim() || nextAvatar.tone?.trim() || null,
      patch.hostId !== undefined ? patch.hostId : current.hostId,
      patch.homeEnvironmentId !== undefined ? patch.homeEnvironmentId : current.homeEnvironmentId,
      patch.homePath !== undefined ? patch.homePath : current.homePath,
      patch.projectId !== undefined ? patch.projectId : current.projectId,
      patch.boundProjectId !== undefined ? patch.boundProjectId : current.boundProjectId,
      patch.providerId ?? current.providerId,
      patch.model ?? current.model,
      patch.reasoningLevel ?? current.reasoningLevel,
      patch.serviceTier !== undefined ? patch.serviceTier : current.serviceTier,
      patch.permissionMode ?? current.permissionMode,
      patch.followUpMode ?? current.followUpMode,
      patch.firstRunState ?? current.firstRunState,
      patch.paused !== undefined ? (patch.paused ? 1 : 0) : (current.paused ? 1 : 0),
      ts,
      id,
    );
    return getSteward(id);
  };

  const getForgottenMemories = (stewardId: string): ForgottenFactEntry[] => {
    const row = db
      .prepare("SELECT forgotten_memories_json FROM stewards WHERE id = ?")
      .get(stewardId) as { forgotten_memories_json?: unknown } | undefined;
    if (!row) return [];
    const parsed = safeJsonParse<unknown>(row.forgotten_memories_json, []);
    if (!Array.isArray(parsed)) return [];
    const valid: ForgottenFactEntry[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const obj = item as { normalized?: unknown; coreTerms?: unknown; forgottenAt?: unknown };
      if (
        typeof obj.normalized === "string" &&
        obj.normalized.length > 0 &&
        Array.isArray(obj.coreTerms) &&
        typeof obj.forgottenAt === "number"
      ) {
        valid.push({
          normalized: obj.normalized,
          coreTerms: obj.coreTerms.filter((t): t is string => typeof t === "string"),
          forgottenAt: obj.forgottenAt,
        });
      }
    }
    return valid;
  };

  const setForgottenMemories = (
    stewardId: string,
    entries: readonly ForgottenFactEntry[],
  ): void => {
    db.prepare("UPDATE stewards SET forgotten_memories_json = ?, updated_at = ? WHERE id = ?").run(
      JSON.stringify(entries),
      now(),
      stewardId,
    );
  };

  const deleteSteward = (id: string): boolean => {
    const result = db.prepare("DELETE FROM stewards WHERE id = ?").run(id);
    return Number(result.changes) > 0;
  };

  const listChats = (stewardId: string, kind?: StewardChatKind): StewardChatRecord[] => {
    const rows = kind
      ? (db
          .prepare(
            "SELECT * FROM steward_chats WHERE steward_id = ? AND kind = ? ORDER BY last_active_at DESC",
          )
          .all(stewardId, kind) as Record<string, unknown>[])
      : (db
          .prepare(
            "SELECT * FROM steward_chats WHERE steward_id = ? ORDER BY CASE WHEN kind = 'home' THEN 0 ELSE 1 END, last_active_at DESC",
          )
          .all(stewardId) as Record<string, unknown>[]);
    return rows.map(mapChatRow);
  };

  const getChat = (id: string): StewardChatRecord | null => {
    const row = db
      .prepare("SELECT * FROM steward_chats WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapChatRow(row) : null;
  };

  const getHomeChat = (stewardId: string): StewardChatRecord | null => {
    const row = db
      .prepare(
        "SELECT * FROM steward_chats WHERE steward_id = ? AND kind = 'home' ORDER BY created_at ASC LIMIT 1",
      )
      .get(stewardId) as Record<string, unknown> | undefined;
    return row ? mapChatRow(row) : null;
  };

  const getChatByThreadId = (threadId: string): StewardChatRecord | null => {
    const row = db
      .prepare("SELECT * FROM steward_chats WHERE thread_id = ? LIMIT 1")
      .get(threadId) as Record<string, unknown> | undefined;
    return row ? mapChatRow(row) : null;
  };

  const listIdleHiddenChats = (cutoffMs: number): StewardChatRecord[] => {
    const rows = db
      .prepare(
        `SELECT * FROM steward_chats
         WHERE kind IN ('home', 'topic', 'schedule')
           AND thread_id IS NOT NULL
           AND status = 'idle'
           AND last_active_at <= ?
         ORDER BY last_active_at ASC`,
      )
      .all(cutoffMs) as Record<string, unknown>[];
    return rows.map(mapChatRow);
  };

  const insertChat = (input: CreateChatInput): StewardChatRecord => {
    const ts = now();
    const id = input.id ?? createStewardId("cht");
    db.prepare(
      `INSERT INTO steward_chats (
        id, steward_id, kind, title, thread_id, parent_chat_id,
        project_id, item_uid, schedule_id,
        worktree_env_id, branch_name, pr_url, status, is_owner_only,
        last_active_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      input.stewardId,
      input.kind,
      input.title,
      input.threadId ?? null,
      input.parentChatId ?? null,
      input.projectId ?? null,
      input.itemUid ?? null,
      input.scheduleId ?? null,
      input.worktreeEnvId ?? null,
      input.branchName ?? null,
      input.prUrl ?? null,
      input.status ?? "idle",
      input.isOwnerOnly === false ? 0 : 1,
      input.lastActiveAt ?? ts,
      ts,
      ts,
    );
    const created = getChat(id);
    if (!created) throw new Error(`Failed to reload created chat ${id}`);
    return created;
  };

  const updateChat = (id: string, patch: UpdateChatPatch): StewardChatRecord | null => {
    const current = getChat(id);
    if (!current) return null;
    const ts = now();
    db.prepare(
      `UPDATE steward_chats SET
        title = ?, thread_id = ?, project_id = ?, item_uid = ?, schedule_id = ?,
        status = ?, is_owner_only = ?,
        last_active_at = ?, worktree_env_id = ?, branch_name = ?, pr_url = ?,
        updated_at = ?
       WHERE id = ?`,
    ).run(
      patch.title ?? current.title,
      patch.threadId !== undefined ? patch.threadId : current.threadId,
      patch.projectId !== undefined ? patch.projectId : current.projectId,
      patch.itemUid !== undefined ? patch.itemUid : current.itemUid,
      patch.scheduleId !== undefined ? patch.scheduleId : current.scheduleId,
      patch.status ?? current.status,
      patch.isOwnerOnly !== undefined
        ? (patch.isOwnerOnly ? 1 : 0)
        : (current.isOwnerOnly ? 1 : 0),
      patch.lastActiveAt ?? current.lastActiveAt,
      patch.worktreeEnvId !== undefined ? patch.worktreeEnvId : current.worktreeEnvId,
      patch.branchName !== undefined ? patch.branchName : current.branchName,
      patch.prUrl !== undefined ? patch.prUrl : current.prUrl,
      ts,
      id,
    );
    return getChat(id);
  };

  const clearThreadId = (threadId: string): StewardChatRecord | null => {
    const current = getChatByThreadId(threadId);
    if (!current) return null;
    return updateChat(current.id, {
      threadId: null,
      status: current.kind === "worker" ? "archived" : "idle",
    });
  };

  const ITEM_SELECT_WITH_LATEST_EVENT = `SELECT i.*,
    (SELECT e.id FROM steward_item_events e
     WHERE e.item_uid = i.uid
     ORDER BY e.created_at DESC, e.rowid DESC LIMIT 1) AS latest_event_id
    FROM steward_items i`;

  const getItem = (uid: string): StewardItemRecord | null => {
    const row = db
      .prepare(`${ITEM_SELECT_WITH_LATEST_EVENT} WHERE i.uid = ? LIMIT 1`)
      .get(uid) as Record<string, unknown> | undefined;
    return row ? mapItemRow(row) : null;
  };

  const listItems = (
    stewardId: string,
    options?: {
      readonly state?: StewardItemState;
      readonly query?: string;
      readonly channelId?: string;
      readonly limit?: number;
    },
  ): StewardItemRecord[] => {
    const clauses = ["i.steward_id = ?"];
    const params: unknown[] = [stewardId];
    if (options?.state) {
      clauses.push("i.state = ?");
      params.push(options.state);
    }
    if (options?.channelId) {
      clauses.push("i.channel_id = ?");
      params.push(options.channelId);
    }
    if (options?.query?.trim()) {
      const pattern = `%${options.query.trim().toLowerCase()}%`;
      clauses.push("(LOWER(i.title) LIKE ? OR LOWER(i.description) LIKE ? OR LOWER(i.status_note) LIKE ?)");
      params.push(pattern, pattern, pattern);
    }
    let sql = `${ITEM_SELECT_WITH_LATEST_EVENT} WHERE ${clauses.join(" AND ")} ORDER BY i.updated_at DESC`;
    if (options?.limit !== undefined && options.limit > 0) {
      sql += " LIMIT ?";
      params.push(Math.floor(options.limit));
    }
    const rows = db.prepare(sql).all(...params) as Record<string, unknown>[];
    return rows.map(mapItemRow);
  };

  const insertItem = (input: CreateItemInput): StewardItemRecord => {
    const ts = now();
    const uid = input.uid ?? createStewardId("itm");
    const state = input.state ?? "planned";
    const closedAt =
      input.closedAt !== undefined
        ? input.closedAt
        : state === "done" || state === "canceled"
          ? ts
          : null;
    db.prepare(
      `INSERT INTO steward_items (
        uid, steward_id, title, description, state, status_note,
        wait_reason, wait_target_json, decisions_json, pending_interaction_id,
        assignee_kind, assignee_steward_id, snoozed_until, origin_chat_id, channel_id,
        links_json, asked_by, version, seen_event_id, closed_at,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, NULL, ?, ?, ?)`,
    ).run(
      uid,
      input.stewardId,
      input.title,
      input.description ?? "",
      state,
      input.statusNote ?? "",
      input.waitReason ?? null,
      input.waitTarget !== undefined && input.waitTarget !== null
        ? JSON.stringify(input.waitTarget)
        : null,
      JSON.stringify(input.decisions ?? []),
      input.pendingInteractionId ?? null,
      input.assigneeKind ?? "owner",
      input.assigneeStewardId ?? null,
      input.snoozedUntil ?? null,
      input.originChatId ?? null,
      input.channelId ?? null,
      JSON.stringify(input.links ?? []),
      input.askedBy ?? null,
      closedAt,
      ts,
      ts,
    );
    const created = getItem(uid);
    if (!created) throw new Error(`Failed to reload created item ${uid}`);
    return created;
  };

  const updateItemCas = (
    uid: string,
    expectedVersion: number | undefined,
    patch: UpdateItemPatch,
  ): ItemCasUpdateResult => {
    const current = getItem(uid);
    if (!current) return { status: "not_found" };
    if (expectedVersion !== undefined && current.version !== expectedVersion) {
      return { status: "conflict", current };
    }
    const targetVersion = expectedVersion ?? current.version;
    const ts = now();
    const result = db
      .prepare(
        `UPDATE steward_items SET
          steward_id = ?, title = ?, description = ?, state = ?, status_note = ?,
          wait_reason = ?, wait_target_json = ?, decisions_json = ?, pending_interaction_id = ?,
          assignee_kind = ?, assignee_steward_id = ?, snoozed_until = ?, origin_chat_id = ?, channel_id = ?,
          links_json = ?, asked_by = ?, seen_event_id = ?, closed_at = ?,
          version = version + 1, updated_at = ?
         WHERE uid = ? AND version = ?`,
      )
      .run(
        patch.stewardId ?? current.stewardId,
        patch.title ?? current.title,
        patch.description ?? current.description,
        patch.state ?? current.state,
        patch.statusNote ?? current.statusNote,
        patch.waitReason !== undefined ? patch.waitReason : current.waitReason,
        patch.waitTarget !== undefined
          ? patch.waitTarget !== null
            ? JSON.stringify(patch.waitTarget)
            : null
          : current.waitTarget !== null
            ? JSON.stringify(current.waitTarget)
            : null,
        JSON.stringify(patch.decisions ?? current.decisions),
        patch.pendingInteractionId !== undefined
          ? patch.pendingInteractionId
          : current.pendingInteractionId,
        patch.assigneeKind ?? current.assigneeKind,
        patch.assigneeStewardId !== undefined
          ? patch.assigneeStewardId
          : current.assigneeStewardId,
        patch.snoozedUntil !== undefined ? patch.snoozedUntil : current.snoozedUntil,
        patch.originChatId !== undefined ? patch.originChatId : current.originChatId,
        patch.channelId !== undefined ? patch.channelId : (current.channelId ?? null),
        JSON.stringify(patch.links ?? current.links),
        patch.askedBy !== undefined ? patch.askedBy : current.askedBy,
        patch.seenEventId !== undefined ? patch.seenEventId : current.seenEventId,
        patch.closedAt !== undefined ? patch.closedAt : current.closedAt,
        ts,
        uid,
        targetVersion,
      );
    if (Number(result.changes) === 0) {
      const latest = getItem(uid);
      if (!latest) return { status: "not_found" };
      return { status: "conflict", current: latest };
    }
    const updated = getItem(uid);
    if (!updated) return { status: "not_found" };
    return { status: "updated", item: updated };
  };

  const appendItemEvent = (input: AppendItemEventInput): StewardItemEventRecord => {
    const id = input.id ?? createStewardId("evt");
    const ts = now();
    db.prepare(
      `INSERT INTO steward_item_events (
        id, item_uid, steward_id, kind, actor, body, meta_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      input.itemUid,
      input.stewardId,
      input.kind,
      input.actor,
      input.body ?? "",
      JSON.stringify(input.meta ?? {}),
      ts,
    );
    const row = db
      .prepare("SELECT * FROM steward_item_events WHERE id = ? LIMIT 1")
      .get(id) as Record<string, unknown> | undefined;
    if (!row) throw new Error(`Failed to reload created item event ${id}`);
    return mapItemEventRow(row);
  };

  const listItemEvents = (itemUid: string): StewardItemEventRecord[] => {
    const rows = db
      .prepare(
        "SELECT * FROM steward_item_events WHERE item_uid = ? ORDER BY created_at ASC",
      )
      .all(itemUid) as Record<string, unknown>[];
    return rows.map(mapItemEventRow);
  };

  const reassignItemEventsSteward = (itemUid: string, targetStewardId: string): number => {
    const result = db
      .prepare("UPDATE steward_item_events SET steward_id = ? WHERE item_uid = ?")
      .run(targetStewardId, itemUid);
    return Number(result.changes);
  };

  const markItemsSeen = (stewardId: string, itemUids?: readonly string[]): number => {
    const items = itemUids && itemUids.length > 0
      ? itemUids
          .map((uid) => getItem(uid))
          .filter((item): item is StewardItemRecord => item !== null && item.stewardId === stewardId)
      : listItems(stewardId);
    let updated = 0;
    for (const item of items) {
      if (!item.latestEventId || item.latestEventId === item.seenEventId) continue;
      // Preserve updated_at so viewing items never resets the 7-day stale timer or ordering.
      const result = db
        .prepare("UPDATE steward_items SET seen_event_id = ? WHERE uid = ?")
        .run(item.latestEventId, item.uid);
      updated += Number(result.changes);
    }
    return updated;
  };

  const clearScheduleItemUid = (itemUid: string, stewardId: string): number => {
    const result = db
      .prepare("UPDATE steward_schedules SET item_uid = NULL, updated_at = ? WHERE item_uid = ? AND steward_id = ?")
      .run(now(), itemUid, stewardId);
    return Number(result.changes);
  };

  const getSchedule = (id: string): StewardScheduleRecord | null => {
    const row = db
      .prepare("SELECT * FROM steward_schedules WHERE id = ? LIMIT 1")
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapScheduleRow(row) : null;
  };

  const listSchedules = (
    stewardId: string,
    kind?: StewardScheduleKind,
  ): StewardScheduleRecord[] => {
    const rows = kind
      ? (db
          .prepare(
            "SELECT * FROM steward_schedules WHERE steward_id = ? AND kind = ? ORDER BY created_at ASC",
          )
          .all(stewardId, kind) as Record<string, unknown>[])
      : (db
          .prepare(
            "SELECT * FROM steward_schedules WHERE steward_id = ? ORDER BY created_at ASC",
          )
          .all(stewardId) as Record<string, unknown>[]);
    return rows.map(mapScheduleRow);
  };

  const insertSchedule = (input: CreateScheduleInput): StewardScheduleRecord => {
    const id = input.id ?? createStewardId("sch");
    const ts = now();
    db.prepare(
      `INSERT INTO steward_schedules (
        id, steward_id, kind, name, prompt, cron_expr, timezone, run_at,
        item_uid, running_chat_id, event_spec_json, enabled, quiet_when_ok,
        last_run_at, next_run_at, last_status, last_error, state_json,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL, NULL, ?, ?, ?)`,
    ).run(
      id,
      input.stewardId,
      input.kind,
      input.name,
      input.prompt ?? "",
      input.cronExpr ?? null,
      input.timezone ?? null,
      input.runAt ?? null,
      input.itemUid ?? null,
      input.runningChatId ?? null,
      input.eventSpec !== undefined && input.eventSpec !== null
        ? JSON.stringify(input.eventSpec)
        : null,
      input.enabled === false ? 0 : 1,
      input.quietWhenOk ? 1 : 0,
      input.nextRunAt ?? input.runAt ?? null,
      JSON.stringify(input.state ?? {}),
      ts,
      ts,
    );
    const created = getSchedule(id);
    if (!created) throw new Error(`Failed to reload created schedule ${id}`);
    return created;
  };

  const updateSchedule = (
    id: string,
    patch: UpdateSchedulePatch,
  ): StewardScheduleRecord | null => {
    const current = getSchedule(id);
    if (!current) return null;
    const ts = now();
    db.prepare(
      `UPDATE steward_schedules SET
        name = ?, prompt = ?, cron_expr = ?, timezone = ?, run_at = ?,
        item_uid = ?, running_chat_id = ?, event_spec_json = ?, enabled = ?, quiet_when_ok = ?,
        last_run_at = ?, next_run_at = ?, last_status = ?, last_error = ?, state_json = ?,
        updated_at = ?
       WHERE id = ?`,
    ).run(
      patch.name ?? current.name,
      patch.prompt ?? current.prompt,
      patch.cronExpr !== undefined ? patch.cronExpr : current.cronExpr,
      patch.timezone !== undefined ? patch.timezone : current.timezone,
      patch.runAt !== undefined ? patch.runAt : current.runAt,
      patch.itemUid !== undefined ? patch.itemUid : current.itemUid,
      patch.runningChatId !== undefined ? patch.runningChatId : current.runningChatId,
      patch.eventSpec !== undefined
        ? patch.eventSpec !== null
          ? JSON.stringify(patch.eventSpec)
          : null
        : current.eventSpec !== null
          ? JSON.stringify(current.eventSpec)
          : null,
      patch.enabled !== undefined
        ? patch.enabled
          ? 1
          : 0
        : current.enabled
          ? 1
          : 0,
      patch.quietWhenOk !== undefined
        ? patch.quietWhenOk
          ? 1
          : 0
        : current.quietWhenOk
          ? 1
          : 0,
      patch.lastRunAt !== undefined ? patch.lastRunAt : current.lastRunAt,
      patch.nextRunAt !== undefined ? patch.nextRunAt : current.nextRunAt,
      patch.lastStatus !== undefined ? patch.lastStatus : current.lastStatus,
      patch.lastError !== undefined ? patch.lastError : current.lastError,
      JSON.stringify(patch.state ?? current.state),
      ts,
      id,
    );
    return getSchedule(id);
  };

  const deleteSchedule = (id: string): boolean => {
    const result = db.prepare("DELETE FROM steward_schedules WHERE id = ?").run(id);
    return Number(result.changes) > 0;
  };

  const listDueSchedules = (nowMs: number): StewardScheduleRecord[] => {
    const rows = db
      .prepare(
        `SELECT s.* FROM steward_schedules s
         JOIN stewards st ON st.id = s.steward_id
         WHERE s.enabled = 1
           AND st.paused = 0
           AND (s.lease_until IS NULL OR s.lease_until <= ?)
           AND (
             (s.kind IN ('cron', 'once') AND s.next_run_at IS NOT NULL AND s.next_run_at <= ?)
             OR (s.kind IN ('watch_pr', 'event_wait') AND (s.next_run_at IS NULL OR s.next_run_at <= ?))
           )
         ORDER BY COALESCE(s.next_run_at, 0) ASC, s.created_at ASC`,
      )
      .all(nowMs, nowMs, nowMs) as Record<string, unknown>[];
    return rows.map(mapScheduleRow);
  };

  const acquireScheduleLease = (id: string, nowMs: number, leaseMs: number): boolean => {
    const leaseUntil = nowMs + Math.max(1_000, leaseMs);
    const result = db
      .prepare(
        `UPDATE steward_schedules
         SET lease_until = ?, updated_at = ?
         WHERE id = ?
           AND (lease_until IS NULL OR lease_until <= ?)`,
      )
      .run(leaseUntil, nowMs, id, nowMs);
    return Number(result.changes) > 0;
  };

  const releaseScheduleLease = (id: string, expectedLeaseUntil?: number): boolean => {
    const result =
      expectedLeaseUntil !== undefined
        ? db
            .prepare(
              "UPDATE steward_schedules SET lease_until = NULL WHERE id = ? AND lease_until = ?",
            )
            .run(id, expectedLeaseUntil)
        : db.prepare("UPDATE steward_schedules SET lease_until = NULL WHERE id = ?").run(id);
    return Number(result.changes) > 0;
  };

  const ensureSettingsRow = (): Record<string, unknown> => {
    const existing = db
      .prepare("SELECT * FROM steward_settings WHERE id = 1")
      .get() as Record<string, unknown> | undefined;
    if (existing) return existing;
    const iso = new Date(now()).toISOString();
    db.prepare(
      `INSERT OR IGNORE INTO steward_settings (
        id, locale, global_paused, quiet_hours_start, quiet_hours_end, default_host_id, updated_at
      ) VALUES (1, 'auto', 0, NULL, NULL, NULL, ?)`,
    ).run(iso);
    const created = db
      .prepare("SELECT * FROM steward_settings WHERE id = 1")
      .get() as Record<string, unknown> | undefined;
    if (!created) throw new Error("Failed to initialize steward_settings row.");
    return created;
  };

  const mapSettingsRow = (row: Record<string, unknown>): StewardSettings => ({
    locale: String(row.locale ?? "auto") as StewardLocale,
    globalPaused: Number(row.global_paused ?? 0) !== 0,
    quietHoursStart: asNullableString(row.quiet_hours_start),
    quietHoursEnd: asNullableString(row.quiet_hours_end),
    defaultHostId: asNullableString(row.default_host_id),
    updatedAt: String(row.updated_at ?? ""),
  });

  const getSettings = (): StewardSettings => mapSettingsRow(ensureSettingsRow());

  const updateSettings = (patch: {
    readonly locale?: StewardLocale;
    readonly globalPaused?: boolean;
    readonly quietHoursStart?: string | null;
    readonly quietHoursEnd?: string | null;
    readonly defaultHostId?: string | null;
  }): StewardSettings => {
    const current = getSettings();
    const updatedAt = new Date(now()).toISOString();
    db.prepare(
      `UPDATE steward_settings SET
        locale = ?, global_paused = ?, quiet_hours_start = ?, quiet_hours_end = ?,
        default_host_id = ?, updated_at = ?
       WHERE id = 1`,
    ).run(
      patch.locale ?? current.locale,
      patch.globalPaused !== undefined
        ? patch.globalPaused
          ? 1
          : 0
        : current.globalPaused
          ? 1
          : 0,
      patch.quietHoursStart !== undefined ? patch.quietHoursStart : current.quietHoursStart,
      patch.quietHoursEnd !== undefined ? patch.quietHoursEnd : current.quietHoursEnd,
      patch.defaultHostId !== undefined ? patch.defaultHostId : current.defaultHostId,
      updatedAt,
    );
    return getSettings();
  };

  const listAllItems = (options?: {
    readonly stewardId?: string;
    readonly states?: readonly StewardItemState[];
    readonly query?: string;
    readonly channelId?: string;
    readonly limit?: number;
  }): StewardItemRecord[] => {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (options?.stewardId) {
      clauses.push("i.steward_id = ?");
      params.push(options.stewardId);
    }
    if (options?.channelId) {
      clauses.push("i.channel_id = ?");
      params.push(options.channelId);
    }
    if (options?.states && options.states.length > 0) {
      clauses.push(`i.state IN (${options.states.map(() => "?").join(", ")})`);
      params.push(...options.states);
    }
    if (options?.query?.trim()) {
      const pattern = `%${options.query.trim().toLowerCase()}%`;
      clauses.push(
        "(LOWER(i.title) LIKE ? OR LOWER(i.description) LIKE ? OR LOWER(i.status_note) LIKE ?)",
      );
      params.push(pattern, pattern, pattern);
    }
    let sql = `${ITEM_SELECT_WITH_LATEST_EVENT}${
      clauses.length > 0 ? ` WHERE ${clauses.join(" AND ")}` : ""
    } ORDER BY i.updated_at DESC`;
    if (options?.limit !== undefined && options.limit > 0) {
      sql += " LIMIT ?";
      params.push(Math.floor(options.limit));
    }
    const rows = db.prepare(sql).all(...params) as Record<string, unknown>[];
    return rows.map(mapItemRow);
  };

  const getGlobalInboxCounts = (): {
    readonly needsYouCount: number;
    readonly activeCount: number;
    readonly closedCount: number;
    readonly unseenTotal: number;
  } => {
    const row = db
      .prepare(
        `SELECT
          SUM(CASE WHEN state = 'needs_you' THEN 1 ELSE 0 END) AS needs_you,
          SUM(CASE WHEN state IN ('planned', 'working', 'waiting') THEN 1 ELSE 0 END) AS active,
          SUM(CASE WHEN state IN ('done', 'canceled') THEN 1 ELSE 0 END) AS closed
         FROM steward_items`,
      )
      .get() as Record<string, unknown> | undefined;
    const unseenRow = db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM steward_items i
         WHERE (SELECT e.id FROM steward_item_events e
                WHERE e.item_uid = i.uid
                ORDER BY e.created_at DESC, e.rowid DESC LIMIT 1) IS NOT NULL
           AND (i.seen_event_id IS NULL OR i.seen_event_id != (
                SELECT e.id FROM steward_item_events e
                WHERE e.item_uid = i.uid
                ORDER BY e.created_at DESC, e.rowid DESC LIMIT 1))`,
      )
      .get() as { cnt?: number } | undefined;
    return {
      needsYouCount: Number(row?.needs_you ?? 0),
      activeCount: Number(row?.active ?? 0),
      closedCount: Number(row?.closed ?? 0),
      unseenTotal: Number(unseenRow?.cnt ?? 0),
    };
  };

  const listAllSchedules = (): StewardScheduleRecord[] => {
    const rows = db
      .prepare(
        `SELECT * FROM steward_schedules
         ORDER BY COALESCE(next_run_at, 9223372036854775807) ASC, created_at ASC`,
      )
      .all() as Record<string, unknown>[];
    return rows.map(mapScheduleRow);
  };

  const countNeedsYouItems = (): number => {
    const row = db
      .prepare("SELECT COUNT(*) AS cnt FROM steward_items WHERE state = 'needs_you'")
      .get() as { cnt?: number } | undefined;
    return Number(row?.cnt ?? 0);
  };

  const countActiveWorkers = (): number => {
    const row = db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM steward_chats WHERE kind = 'worker' AND status = 'active'",
      )
      .get() as { cnt?: number } | undefined;
    return Number(row?.cnt ?? 0);
  };

  const countEnabledSchedules = (): number => {
    const row = db
      .prepare("SELECT COUNT(*) AS cnt FROM steward_schedules WHERE enabled = 1")
      .get() as { cnt?: number } | undefined;
    return Number(row?.cnt ?? 0);
  };

  const getStewardItemStats = (
    cutoffMs: number,
  ): Array<{
    readonly stewardId: string;
    readonly itemsCreated: number;
    readonly itemsDone: number;
    readonly itemsNeedsYou: number;
  }> => {
    const rows = db
      .prepare(
        `SELECT
          steward_id,
          SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS items_created,
          SUM(CASE WHEN state = 'done' AND COALESCE(closed_at, updated_at) >= ? THEN 1 ELSE 0 END) AS items_done,
          SUM(CASE WHEN state = 'needs_you' THEN 1 ELSE 0 END) AS items_needs_you
         FROM steward_items
         GROUP BY steward_id`,
      )
      .all(cutoffMs, cutoffMs) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      stewardId: String(row.steward_id),
      itemsCreated: Number(row.items_created ?? 0),
      itemsDone: Number(row.items_done ?? 0),
      itemsNeedsYou: Number(row.items_needs_you ?? 0),
    }));
  };

  const summarizeNow = (stewardId: string): StewardNowSummary => {
    const ts = now();
    const stateCounts = db
      .prepare(
        `SELECT state, COUNT(*) AS cnt
         FROM steward_items
         WHERE steward_id = ?
           AND (snoozed_until IS NULL OR snoozed_until <= ?)
         GROUP BY state`,
      )
      .all(stewardId, ts) as Array<{ state: string; cnt: number }>;
    const counts = new Map<string, number>();
    for (const row of stateCounts) {
      counts.set(String(row.state), Number(row.cnt));
    }
    const activeChatRow = db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM steward_chats WHERE steward_id = ? AND status = 'active'",
      )
      .get(stewardId) as { cnt: number } | undefined;
    const unseenRow = db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM steward_items i
         WHERE i.steward_id = ?
           AND (SELECT e.id FROM steward_item_events e
                WHERE e.item_uid = i.uid
                ORDER BY e.created_at DESC, e.rowid DESC LIMIT 1) IS NOT NULL
           AND (i.seen_event_id IS NULL OR i.seen_event_id != (
                SELECT e.id FROM steward_item_events e
                WHERE e.item_uid = i.uid
                ORDER BY e.created_at DESC, e.rowid DESC LIMIT 1))`,
      )
      .get(stewardId) as { cnt: number } | undefined;

    const needsYouCount = counts.get("needs_you") ?? 0;
    const workingCount = counts.get("working") ?? 0;
    const waitingCount = counts.get("waiting") ?? 0;
    const plannedCount = counts.get("planned") ?? 0;
    const activeChatCount = Number(activeChatRow?.cnt ?? 0);
    const unseenCount = Number(unseenRow?.cnt ?? 0);

    let headline = "All clear";
    if (needsYouCount > 0) {
      headline = `${needsYouCount} item${needsYouCount === 1 ? "" : "s"} need you`;
    } else if (workingCount > 0 || activeChatCount > 0) {
      headline = `${Math.max(workingCount, activeChatCount)} active`;
    } else if (waitingCount > 0) {
      headline = `${waitingCount} waiting`;
    } else if (plannedCount > 0) {
      headline = `${plannedCount} planned`;
    }

    return {
      needsYouCount,
      workingCount,
      waitingCount,
      plannedCount,
      activeChatCount,
      unseenCount,
      headline,
    };
  };

  return {
    listStewards,
    getSteward,
    getStewardBySlug,
    createUniqueSlug,
    insertSteward,
    updateSteward,
    getForgottenMemories,
    setForgottenMemories,
    deleteSteward,
    listChats,
    getChat,
    getHomeChat,
    getChatByThreadId,
    listIdleHiddenChats,
    insertChat,
    updateChat,
    clearThreadId,
    getItem,
    listItems,
    insertItem,
    updateItemCas,
    appendItemEvent,
    listItemEvents,
    reassignItemEventsSteward,
    markItemsSeen,
    clearScheduleItemUid,
    getSchedule,
    listSchedules,
    insertSchedule,
    updateSchedule,
    deleteSchedule,
    listDueSchedules,
    acquireScheduleLease,
    releaseScheduleLease,
    summarizeNow,
    getSettings,
    updateSettings,
    listAllItems,
    getGlobalInboxCounts,
    listAllSchedules,
    countNeedsYouItems,
    countActiveWorkers,
    countEnabledSchedules,
    getStewardItemStats,
  };
}

export type StewardStore = ReturnType<typeof createStewardStore>;
