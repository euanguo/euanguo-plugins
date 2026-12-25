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
  StewardItemEventRecord,
  StewardItemLink,
  StewardItemRecord,
  StewardItemState,
  StewardNowSummary,
  StewardPermissionMode,
  StewardRecord,
  StewardScheduleKind,
  StewardScheduleRecord,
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
];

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
  return {
    id: String(row.id),
    slug: String(row.slug),
    name: String(row.name),
    tagline: String(row.tagline ?? ""),
    folderName: asNullableString(row.folder_name),
    sortOrder: Number(row.sort_order ?? 0),
    avatar: safeJsonParse<StewardAvatarSpec>(row.avatar_json, {}),
    hostId: asNullableString(row.host_id),
    homeEnvironmentId: asNullableString(row.home_environment_id),
    homePath: asNullableString(row.home_path),
    projectId: asNullableString(row.project_id),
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

function mapItemRow(row: Record<string, unknown>): StewardItemRecord {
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
    links: safeJsonParse<StewardItemLink[]>(row.links_json, []),
    askedBy: asNullableString(row.asked_by),
    version: Number(row.version ?? 1),
    seenEventId: asNullableString(row.seen_event_id),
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

export function createStewardId(prefix: "stw" | "cht" | "itm" | "evt" | "sch"): string {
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
        host_id, home_environment_id, home_path, project_id,
        provider_id, model, reasoning_level, service_tier,
        permission_mode, follow_up_mode, first_run_state, forgotten_memories_json,
        paused, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      slug,
      input.name,
      input.tagline ?? "",
      input.folderName ?? null,
      input.sortOrder ?? ts,
      JSON.stringify(input.avatar ?? {}),
      input.hostId ?? null,
      input.homeEnvironmentId ?? null,
      input.homePath ?? null,
      input.projectId ?? null,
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
    db.prepare(
      `UPDATE stewards SET
        name = ?, tagline = ?, folder_name = ?, sort_order = ?, avatar_json = ?,
        host_id = ?, home_environment_id = ?, home_path = ?, project_id = ?,
        provider_id = ?, model = ?, reasoning_level = ?, service_tier = ?,
        permission_mode = ?, follow_up_mode = ?, first_run_state = ?, paused = ?,
        updated_at = ?
       WHERE id = ?`,
    ).run(
      patch.name ?? current.name,
      patch.tagline ?? current.tagline,
      patch.folderName !== undefined ? patch.folderName : current.folderName,
      patch.sortOrder ?? current.sortOrder,
      JSON.stringify(patch.avatar ?? current.avatar),
      patch.hostId !== undefined ? patch.hostId : current.hostId,
      patch.homeEnvironmentId !== undefined ? patch.homeEnvironmentId : current.homeEnvironmentId,
      patch.homePath !== undefined ? patch.homePath : current.homePath,
      patch.projectId !== undefined ? patch.projectId : current.projectId,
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
         WHERE kind IN ('home', 'topic')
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
    return updateChat(current.id, { threadId: null, status: "idle" });
  };

  const listItems = (stewardId: string): StewardItemRecord[] => {
    const rows = db
      .prepare(
        "SELECT * FROM steward_items WHERE steward_id = ? ORDER BY updated_at DESC",
      )
      .all(stewardId) as Record<string, unknown>[];
    return rows.map(mapItemRow);
  };

  const listItemEvents = (itemUid: string): StewardItemEventRecord[] => {
    const rows = db
      .prepare(
        "SELECT * FROM steward_item_events WHERE item_uid = ? ORDER BY created_at ASC",
      )
      .all(itemUid) as Record<string, unknown>[];
    return rows.map(mapItemEventRow);
  };

  const listSchedules = (stewardId: string): StewardScheduleRecord[] => {
    const rows = db
      .prepare(
        "SELECT * FROM steward_schedules WHERE steward_id = ? ORDER BY created_at ASC",
      )
      .all(stewardId) as Record<string, unknown>[];
    return rows.map(mapScheduleRow);
  };

  const summarizeNow = (stewardId: string): StewardNowSummary => {
    const stateCounts = db
      .prepare(
        "SELECT state, COUNT(*) AS cnt FROM steward_items WHERE steward_id = ? GROUP BY state",
      )
      .all(stewardId) as Array<{ state: string; cnt: number }>;
    const counts = new Map<string, number>();
    for (const row of stateCounts) {
      counts.set(String(row.state), Number(row.cnt));
    }
    const activeChatRow = db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM steward_chats WHERE steward_id = ? AND status = 'active'",
      )
      .get(stewardId) as { cnt: number } | undefined;

    const needsYouCount = counts.get("needs_you") ?? 0;
    const workingCount = counts.get("working") ?? 0;
    const waitingCount = counts.get("waiting") ?? 0;
    const plannedCount = counts.get("planned") ?? 0;
    const activeChatCount = Number(activeChatRow?.cnt ?? 0);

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
    listItems,
    listItemEvents,
    listSchedules,
    summarizeNow,
  };
}

export type StewardStore = ReturnType<typeof createStewardStore>;
