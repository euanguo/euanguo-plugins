import {
  STEWARD_CHANNEL_TOPOLOGIES,
  type ChannelDetail,
  type ChannelMemberView,
  type ChannelMessage,
  type ChannelMessageSenderKind,
  type ChannelProjectionRecord,
  type ChannelRecord,
  type ChannelRun,
  type ChannelRunStatus,
  type ChannelRunStep,
  type ChannelTopology,
  type StewardAvatarSpec,
  type StewardItemRecord,
} from "../../lib/domain/types.ts";
import { createStewardId, mapItemRow, type SqlDatabaseLike } from "../db.ts";

export interface ChannelMemberInput {
  readonly stewardId: string;
  readonly roleLabel?: string;
  readonly position?: number;
}

export interface InsertChannelInput {
  readonly id?: string;
  readonly slug: string;
  readonly name: string;
  readonly description?: string;
  readonly topology?: ChannelTopology;
  readonly leadStewardId?: string | null;
  readonly maxTurns?: number;
  readonly paused?: boolean;
  readonly members: readonly ChannelMemberInput[];
}

export interface UpdateChannelPatch {
  readonly name?: string;
  readonly description?: string;
  readonly topology?: ChannelTopology;
  readonly leadStewardId?: string | null;
  readonly maxTurns?: number;
  readonly paused?: boolean;
}

export interface ChannelProjectionPatch {
  readonly threadId?: string | null;
  readonly status?: string;
  readonly lastSyncedSeq?: number;
  readonly lastActivityAt?: number | null;
}

export interface AppendChannelMessageInput {
  readonly id?: string;
  readonly channelId: string;
  readonly senderKind: ChannelMessageSenderKind;
  readonly senderStewardId?: string | null;
  readonly body: string;
  readonly mentions?: readonly string[];
  readonly runId?: string | null;
  readonly stepIndex?: number | null;
  readonly handoffItemUid?: string | null;
}

export interface InsertChannelRunInput {
  readonly id?: string;
  readonly channelId: string;
  readonly topology: ChannelTopology;
  readonly status?: ChannelRunStatus;
  readonly currentStep?: number;
  readonly totalSteps: number;
  readonly activeStewardId?: string | null;
  readonly steps: readonly ChannelRunStep[];
  readonly summary?: string | null;
  readonly errorMessage?: string | null;
  readonly startedAt?: number;
  readonly finishedAt?: number | null;
}

export interface UpdateChannelRunPatch {
  readonly status?: ChannelRunStatus;
  readonly currentStep?: number;
  readonly totalSteps?: number;
  readonly activeStewardId?: string | null;
  readonly steps?: readonly ChannelRunStep[];
  readonly summary?: string | null;
  readonly errorMessage?: string | null;
  readonly finishedAt?: number | null;
  readonly updatedAt?: number;
}

function toIso(ms: number): string {
  return new Date(ms).toISOString();
}

function parseTime(raw: unknown, fallback = 0): number {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "string" && raw.length > 0) {
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) return parsed;
    const numeric = Number(raw);
    if (Number.isFinite(numeric)) return numeric;
  }
  return fallback;
}

function parseNullableTime(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const parsed = parseTime(raw, Number.NaN);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseStringArray(raw: unknown): string[] {
  if (typeof raw !== "string" || raw.length === 0) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((entry): entry is string => typeof entry === "string");
  } catch {
    return [];
  }
}

function parseAvatar(raw: unknown): StewardAvatarSpec {
  if (typeof raw !== "string" || raw.length === 0) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as StewardAvatarSpec)
      : {};
  } catch {
    return {};
  }
}

function parseSteps(raw: unknown): ChannelRunStep[] {
  if (typeof raw !== "string" || raw.length === 0) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry): entry is ChannelRunStep =>
        Boolean(entry) && typeof entry === "object" && typeof (entry as { stewardId?: unknown }).stewardId === "string",
    );
  } catch {
    return [];
  }
}

function mapChannelRow(row: Record<string, unknown>): ChannelRecord {
  const rawTopology = String(row.topology ?? "free");
  const topology: ChannelTopology = (
    STEWARD_CHANNEL_TOPOLOGIES as readonly string[]
  ).includes(rawTopology)
    ? (rawTopology as ChannelTopology)
    : "free";
  return {
    id: String(row.id),
    slug: String(row.slug),
    name: String(row.name),
    description: String(row.description ?? ""),
    topology,
    leadStewardId:
      typeof row.lead_steward_id === "string" && row.lead_steward_id.length > 0
        ? row.lead_steward_id
        : null,
    maxTurns: (() => {
      const raw = Number(row.max_turns ?? 6);
      return Math.min(12, Math.max(1, Number.isFinite(raw) ? Math.floor(raw) : 6));
    })(),
    paused: Number(row.paused ?? 0) !== 0,
    createdAt: parseTime(row.created_at),
    updatedAt: parseTime(row.updated_at),
  };
}

function mapProjectionRow(row: Record<string, unknown>): ChannelProjectionRecord {
  return {
    channelId: String(row.channel_id),
    stewardId: String(row.steward_id),
    threadId:
      typeof row.thread_id === "string" && row.thread_id.length > 0 ? row.thread_id : null,
    status: String(row.status ?? "idle"),
    lastSyncedSeq: Number(row.last_synced_seq ?? 0),
    lastActivityAt: parseNullableTime(row.last_activity_at),
    createdAt: parseTime(row.created_at),
    updatedAt: parseTime(row.updated_at),
  };
}

function mapMessageRow(row: Record<string, unknown>): ChannelMessage {
  return {
    id: String(row.id),
    channelId: String(row.channel_id),
    seq: Number(row.seq),
    senderKind: String(row.sender_kind) as ChannelMessageSenderKind,
    senderStewardId:
      typeof row.sender_steward_id === "string" && row.sender_steward_id.length > 0
        ? row.sender_steward_id
        : null,
    senderName:
      typeof row.sender_name === "string" && row.sender_name.length > 0
        ? row.sender_name
        : null,
    senderSlug:
      typeof row.sender_slug === "string" && row.sender_slug.length > 0
        ? row.sender_slug
        : null,
    body: String(row.body ?? ""),
    mentions: parseStringArray(row.mentions_json),
    runId: typeof row.run_id === "string" && row.run_id.length > 0 ? row.run_id : null,
    stepIndex:
      typeof row.step_index === "number" && Number.isFinite(row.step_index)
        ? row.step_index
        : null,
    handoffItemUid:
      typeof row.handoff_item_uid === "string" && row.handoff_item_uid.length > 0
        ? row.handoff_item_uid
        : null,
    createdAt: parseTime(row.created_at),
  };
}

function mapRunRow(row: Record<string, unknown>): ChannelRun {
  const rawTopology = String(row.topology ?? "free");
  const topology: ChannelTopology = (
    STEWARD_CHANNEL_TOPOLOGIES as readonly string[]
  ).includes(rawTopology)
    ? (rawTopology as ChannelTopology)
    : "free";
  return {
    id: String(row.id),
    channelId: String(row.channel_id),
    topology,
    status: String(row.status ?? "running") as ChannelRunStatus,
    currentStep: Number(row.current_step ?? 0),
    totalSteps: Number(row.total_steps ?? 0),
    activeStewardId:
      typeof row.active_steward_id === "string" && row.active_steward_id.length > 0
        ? row.active_steward_id
        : null,
    steps: parseSteps(row.steps_json),
    summary: typeof row.summary === "string" ? row.summary : null,
    errorMessage: typeof row.error_message === "string" ? row.error_message : null,
    startedAt: parseTime(row.started_at),
    finishedAt: parseNullableTime(row.finished_at),
    updatedAt: parseTime(row.updated_at),
  };
}

export function createStewardChannelStore(
  db: SqlDatabaseLike,
  now: () => number = () => Date.now(),
) {
  const getChannel = (id: string): ChannelRecord | null => {
    const row = db
      .prepare("SELECT * FROM steward_channels WHERE id = ? LIMIT 1")
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapChannelRow(row) : null;
  };

  const getChannelBySlug = (slug: string): ChannelRecord | null => {
    const row = db
      .prepare("SELECT * FROM steward_channels WHERE slug = ? LIMIT 1")
      .get(slug) as Record<string, unknown> | undefined;
    return row ? mapChannelRow(row) : null;
  };

  const createUniqueSlug = (baseSlug: string): string => {
    const base = baseSlug.trim() || "channel";
    let candidate = base;
    let suffix = 2;
    while (getChannelBySlug(candidate) !== null) {
      candidate = `${base}-${suffix}`;
      suffix += 1;
    }
    return candidate;
  };

  const listChannels = (): ChannelRecord[] => {
    const rows = db
      .prepare("SELECT * FROM steward_channels ORDER BY updated_at DESC, created_at DESC")
      .all() as Record<string, unknown>[];
    return rows.map(mapChannelRow);
  };

  const listChannelMembers = (channelId: string): ChannelMemberView[] => {
    const rows = db
      .prepare(
        `SELECT cm.channel_id, cm.steward_id, cm.role_label, cm.position, cm.added_at,
                s.name AS steward_name, s.slug AS steward_slug, s.avatar_json AS steward_avatar_json
         FROM steward_channel_members cm
         JOIN stewards s ON s.id = cm.steward_id
         WHERE cm.channel_id = ?
         ORDER BY cm.position ASC, cm.added_at ASC, cm.steward_id ASC`,
      )
      .all(channelId) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      stewardId: String(row.steward_id),
      stewardName: String(row.steward_name ?? row.steward_id),
      stewardSlug: String(row.steward_slug ?? row.steward_id),
      stewardAvatar: parseAvatar(row.steward_avatar_json),
      roleLabel: String(row.role_label ?? ""),
      position: Number(row.position ?? 0),
      addedAt: parseTime(row.added_at),
    }));
  };

  const insertChannel = (input: InsertChannelInput): ChannelRecord => {
    const id = input.id ?? createStewardId("chn");
    const ts = now();
    const iso = toIso(ts);
    try {
      db.prepare(
        `INSERT INTO steward_channels (
          id, slug, name, description, topology, lead_steward_id, max_turns, paused, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        input.slug,
        input.name.trim(),
        (input.description ?? "").trim(),
        input.topology ?? "free",
        input.leadStewardId ?? null,
        Math.min(12, Math.max(1, input.maxTurns ?? 6)),
        input.paused ? 1 : 0,
        iso,
        iso,
      );
      const seen = new Set<string>();
      for (let i = 0; i < input.members.length; i += 1) {
        const member = input.members[i];
        if (!member || seen.has(member.stewardId)) continue;
        seen.add(member.stewardId);
        db.prepare(
          `INSERT INTO steward_channel_members (
            channel_id, steward_id, role_label, position, added_at
          ) VALUES (?, ?, ?, ?, ?)`,
        ).run(
          id,
          member.stewardId,
          (member.roleLabel ?? "").trim(),
          member.position ?? i,
          iso,
        );
      }
      const created = getChannel(id);
      if (!created) throw new Error(`Failed to reload created channel ${id}`);
      return created;
    } catch (error) {
      db.prepare("DELETE FROM steward_channels WHERE id = ?").run(id);
      throw error;
    }
  };

  const updateChannel = (
    id: string,
    patch: UpdateChannelPatch,
  ): ChannelRecord | null => {
    const current = getChannel(id);
    if (!current) return null;
    const iso = toIso(now());
    db.prepare(
      `UPDATE steward_channels SET
        name = ?, description = ?, topology = ?, lead_steward_id = ?,
        max_turns = ?, paused = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      patch.name ?? current.name,
      patch.description !== undefined ? patch.description.trim() : current.description,
      patch.topology ?? current.topology,
      patch.leadStewardId !== undefined ? patch.leadStewardId : current.leadStewardId,
      patch.maxTurns !== undefined
        ? Math.min(12, Math.max(1, patch.maxTurns))
        : current.maxTurns,
      patch.paused !== undefined
        ? patch.paused
          ? 1
          : 0
        : current.paused
          ? 1
          : 0,
      iso,
      id,
    );
    return getChannel(id);
  };

  const replaceChannelMembers = (
    channelId: string,
    members: readonly ChannelMemberInput[],
  ): void => {
    const iso = toIso(now());
    db.exec("BEGIN");
    try {
      db.prepare("DELETE FROM steward_channel_members WHERE channel_id = ?").run(channelId);
      const seen = new Set<string>();
      for (let i = 0; i < members.length; i += 1) {
        const member = members[i];
        if (!member || seen.has(member.stewardId)) continue;
        seen.add(member.stewardId);
        db.prepare(
          `INSERT INTO steward_channel_members (
            channel_id, steward_id, role_label, position, added_at
          ) VALUES (?, ?, ?, ?, ?)`,
        ).run(
          channelId,
          member.stewardId,
          (member.roleLabel ?? "").trim(),
          member.position ?? i,
          iso,
        );
      }
      db.prepare("UPDATE steward_channels SET updated_at = ? WHERE id = ?").run(iso, channelId);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  };

  const listChannelIdsForSteward = (stewardId: string): string[] => {
    const rows = db
      .prepare(
        "SELECT channel_id FROM steward_channel_members WHERE steward_id = ? ORDER BY channel_id ASC",
      )
      .all(stewardId) as Array<{ channel_id?: string }>;
    return rows
      .map((row) => row.channel_id)
      .filter((channelId): channelId is string => typeof channelId === "string");
  };

  const deleteChannel = (id: string): boolean => {
    const result = db.prepare("DELETE FROM steward_channels WHERE id = ?").run(id);
    return Number(result.changes) > 0;
  };

  const getChannelProjection = (
    channelId: string,
    stewardId: string,
  ): ChannelProjectionRecord | null => {
    const row = db
      .prepare(
        "SELECT * FROM steward_channel_projections WHERE channel_id = ? AND steward_id = ? LIMIT 1",
      )
      .get(channelId, stewardId) as Record<string, unknown> | undefined;
    return row ? mapProjectionRow(row) : null;
  };

  const findChannelProjectionByThreadId = (
    threadId: string,
  ): ChannelProjectionRecord | null => {
    const row = db
      .prepare("SELECT * FROM steward_channel_projections WHERE thread_id = ? LIMIT 1")
      .get(threadId) as Record<string, unknown> | undefined;
    return row ? mapProjectionRow(row) : null;
  };

  const listChannelProjections = (channelId?: string): ChannelProjectionRecord[] => {
    const rows = channelId
      ? (db
          .prepare(
            "SELECT * FROM steward_channel_projections WHERE channel_id = ? ORDER BY steward_id ASC",
          )
          .all(channelId) as Record<string, unknown>[])
      : (db
          .prepare("SELECT * FROM steward_channel_projections ORDER BY channel_id ASC, steward_id ASC")
          .all() as Record<string, unknown>[]);
    return rows.map(mapProjectionRow);
  };

  const listProjectionsForSteward = (stewardId: string): ChannelProjectionRecord[] => {
    const rows = db
      .prepare(
        "SELECT * FROM steward_channel_projections WHERE steward_id = ? ORDER BY channel_id ASC",
      )
      .all(stewardId) as Record<string, unknown>[];
    return rows.map(mapProjectionRow);
  };

  const upsertChannelProjection = (input: {
    readonly channelId: string;
    readonly stewardId: string;
    readonly threadId: string | null;
    readonly status?: string;
    readonly lastSyncedSeq?: number;
    readonly lastActivityAt?: number | null;
  }): ChannelProjectionRecord => {
    const ts = now();
    const iso = toIso(ts);
    const existing = getChannelProjection(input.channelId, input.stewardId);
    if (existing) {
      db.prepare(
        `UPDATE steward_channel_projections SET
          thread_id = ?, status = ?, last_synced_seq = ?, last_activity_at = ?, updated_at = ?
         WHERE channel_id = ? AND steward_id = ?`,
      ).run(
        input.threadId,
        input.status ?? existing.status,
        input.lastSyncedSeq ?? existing.lastSyncedSeq,
        input.lastActivityAt !== undefined
          ? input.lastActivityAt === null
            ? null
            : toIso(input.lastActivityAt)
          : existing.lastActivityAt === null
            ? null
            : toIso(existing.lastActivityAt),
        iso,
        input.channelId,
        input.stewardId,
      );
    } else {
      db.prepare(
        `INSERT INTO steward_channel_projections (
          channel_id, steward_id, thread_id, status, last_synced_seq, last_activity_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        input.channelId,
        input.stewardId,
        input.threadId,
        input.status ?? "idle",
        input.lastSyncedSeq ?? 0,
        input.lastActivityAt !== undefined
          ? input.lastActivityAt === null
            ? null
            : toIso(input.lastActivityAt)
          : null,
        iso,
        iso,
      );
    }
    const updated = getChannelProjection(input.channelId, input.stewardId);
    if (!updated) throw new Error("Failed to reload channel projection");
    return updated;
  };

  const updateChannelProjection = (
    channelId: string,
    stewardId: string,
    patch: ChannelProjectionPatch,
  ): ChannelProjectionRecord | null => {
    const current = getChannelProjection(channelId, stewardId);
    if (!current) return null;
    const iso = toIso(now());
    db.prepare(
      `UPDATE steward_channel_projections SET
        thread_id = ?, status = ?, last_synced_seq = ?, last_activity_at = ?, updated_at = ?
       WHERE channel_id = ? AND steward_id = ?`,
    ).run(
      patch.threadId !== undefined ? patch.threadId : current.threadId,
      patch.status ?? current.status,
      patch.lastSyncedSeq !== undefined ? patch.lastSyncedSeq : current.lastSyncedSeq,
      patch.lastActivityAt !== undefined
        ? patch.lastActivityAt === null
          ? null
          : toIso(patch.lastActivityAt)
        : current.lastActivityAt === null
          ? null
          : toIso(current.lastActivityAt),
      iso,
      channelId,
      stewardId,
    );
    return getChannelProjection(channelId, stewardId);
  };

  const deleteChannelProjection = (channelId: string, stewardId: string): boolean => {
    const result = db
      .prepare(
        "DELETE FROM steward_channel_projections WHERE channel_id = ? AND steward_id = ?",
      )
      .run(channelId, stewardId);
    return Number(result.changes) > 0;
  };

  const listIdleChannelProjections = (cutoffMs: number): ChannelProjectionRecord[] => {
    const rows = db
      .prepare(
        `SELECT * FROM steward_channel_projections
         WHERE thread_id IS NOT NULL AND status = 'idle'
         ORDER BY last_activity_at ASC`,
      )
      .all() as Record<string, unknown>[];
    return rows
      .map(mapProjectionRow)
      .filter(
        (projection) =>
          projection.lastActivityAt !== null && projection.lastActivityAt <= cutoffMs,
      );
  };

  const MESSAGE_SELECT = `SELECT m.*, s.name AS sender_name, s.slug AS sender_slug
    FROM steward_channel_messages m
    LEFT JOIN stewards s ON s.id = m.sender_steward_id`;

  const listChannelMessages = (channelId: string, limit = 120): ChannelMessage[] => {
    const safeLimit = Math.min(500, Math.max(1, Math.floor(limit)));
    const rows = db
      .prepare(
        `SELECT * FROM (
           ${MESSAGE_SELECT}
           WHERE m.channel_id = ?
           ORDER BY m.seq DESC LIMIT ?
         ) ORDER BY seq ASC`,
      )
      .all(channelId, safeLimit) as Record<string, unknown>[];
    return rows.map(mapMessageRow);
  };

  const getChannelMessage = (id: string): ChannelMessage | null => {
    const row = db
      .prepare(`${MESSAGE_SELECT} WHERE m.id = ? LIMIT 1`)
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapMessageRow(row) : null;
  };

  const updateChannelMessageHandoff = (
    id: string,
    handoffItemUid: string | null,
  ): ChannelMessage | null => {
    const current = getChannelMessage(id);
    if (!current) return null;
    db.prepare(
      "UPDATE steward_channel_messages SET handoff_item_uid = ? WHERE id = ?",
    ).run(handoffItemUid, id);
    db.prepare("UPDATE steward_channels SET updated_at = ? WHERE id = ?").run(
      toIso(now()),
      current.channelId,
    );
    return getChannelMessage(id);
  };

  const appendChannelMessage = (input: AppendChannelMessageInput): ChannelMessage => {
    const ts = now();
    const iso = toIso(ts);
    const id = input.id ?? createStewardId("cmsg");
    const seqRow = db
      .prepare(
        "SELECT COALESCE(MAX(seq), 0) AS max_seq FROM steward_channel_messages WHERE channel_id = ?",
      )
      .get(input.channelId) as { max_seq?: number } | undefined;
    const seq = Number(seqRow?.max_seq ?? 0) + 1;
    db.prepare(
      `INSERT INTO steward_channel_messages (
        id, channel_id, seq, sender_kind, sender_steward_id, body, mentions_json,
        run_id, step_index, handoff_item_uid, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      input.channelId,
      seq,
      input.senderKind,
      input.senderStewardId ?? null,
      input.body,
      JSON.stringify(input.mentions ?? []),
      input.runId ?? null,
      input.stepIndex ?? null,
      input.handoffItemUid ?? null,
      iso,
    );
    db.prepare("UPDATE steward_channels SET updated_at = ? WHERE id = ?").run(
      iso,
      input.channelId,
    );
    const created = getChannelMessage(id);
    if (!created) throw new Error(`Failed to reload channel message ${id}`);
    return created;
  };

  const getChannelRun = (id: string): ChannelRun | null => {
    const row = db
      .prepare("SELECT * FROM steward_channel_runs WHERE id = ? LIMIT 1")
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapRunRow(row) : null;
  };

  const insertChannelRun = (input: InsertChannelRunInput): ChannelRun => {
    const id = input.id ?? createStewardId("crun");
    const ts = input.startedAt ?? now();
    const iso = toIso(ts);
    db.prepare(
      `INSERT INTO steward_channel_runs (
        id, channel_id, topology, status, current_step, total_steps, active_steward_id,
        steps_json, summary, error_message, started_at, finished_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      input.channelId,
      input.topology,
      input.status ?? "running",
      input.currentStep ?? 0,
      input.totalSteps,
      input.activeStewardId ?? null,
      JSON.stringify(input.steps),
      input.summary ?? null,
      input.errorMessage ?? null,
      iso,
      input.finishedAt !== undefined
        ? input.finishedAt === null
          ? null
          : toIso(input.finishedAt)
        : null,
      iso,
    );
    const created = getChannelRun(id);
    if (!created) throw new Error(`Failed to reload channel run ${id}`);
    return created;
  };

  const updateChannelRun = (
    id: string,
    patch: UpdateChannelRunPatch,
  ): ChannelRun | null => {
    const current = getChannelRun(id);
    if (!current) return null;
    const iso = toIso(patch.updatedAt ?? now());
    db.prepare(
      `UPDATE steward_channel_runs SET
        status = ?, current_step = ?, total_steps = ?, active_steward_id = ?,
        steps_json = ?, summary = ?, error_message = ?, finished_at = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      patch.status ?? current.status,
      patch.currentStep !== undefined ? patch.currentStep : current.currentStep,
      patch.totalSteps !== undefined ? patch.totalSteps : current.totalSteps,
      patch.activeStewardId !== undefined
        ? patch.activeStewardId
        : current.activeStewardId,
      JSON.stringify(patch.steps ?? current.steps),
      patch.summary !== undefined ? patch.summary : current.summary,
      patch.errorMessage !== undefined ? patch.errorMessage : current.errorMessage,
      patch.finishedAt !== undefined
        ? patch.finishedAt === null
          ? null
          : toIso(patch.finishedAt)
        : current.finishedAt === null
          ? null
          : toIso(current.finishedAt),
      iso,
      id,
    );
    return getChannelRun(id);
  };

  const getActiveChannelRun = (channelId: string): ChannelRun | null => {
    const row = db
      .prepare(
        `SELECT * FROM steward_channel_runs
         WHERE channel_id = ? AND status = 'running'
         ORDER BY started_at DESC LIMIT 1`,
      )
      .get(channelId) as Record<string, unknown> | undefined;
    return row ? mapRunRow(row) : null;
  };

  const listChannelRuns = (channelId: string, limit = 20): ChannelRun[] => {
    const rows = db
      .prepare(
        `SELECT * FROM steward_channel_runs
         WHERE channel_id = ?
         ORDER BY started_at DESC LIMIT ?`,
      )
      .all(channelId, Math.max(1, Math.floor(limit))) as Record<string, unknown>[];
    return rows.map(mapRunRow);
  };

  const listActiveChannelRuns = (): ChannelRun[] => {
    const rows = db
      .prepare(
        "SELECT * FROM steward_channel_runs WHERE status = 'running' ORDER BY started_at ASC",
      )
      .all() as Record<string, unknown>[];
    return rows.map(mapRunRow);
  };

  const listChannelRunsSince = (cutoffMs: number): ChannelRun[] => {
    const rows = db
      .prepare("SELECT * FROM steward_channel_runs ORDER BY started_at ASC")
      .all() as Record<string, unknown>[];
    return rows.map(mapRunRow).filter((run) => run.startedAt >= cutoffMs);
  };

  const countChannels = (): number => {
    const row = db
      .prepare("SELECT COUNT(*) AS cnt FROM steward_channels")
      .get() as { cnt?: number } | undefined;
    return Number(row?.cnt ?? 0);
  };

  const countChannelMessagesByStewardSince = (
    cutoffMs: number,
  ): Map<string, number> => {
    const isoCutoff = toIso(cutoffMs);
    const rows = db
      .prepare(
        `SELECT sender_steward_id, COUNT(*) AS cnt
         FROM steward_channel_messages
         WHERE sender_kind = 'steward'
           AND sender_steward_id IS NOT NULL
           AND created_at >= ?
         GROUP BY sender_steward_id`,
      )
      .all(isoCutoff) as Array<{ sender_steward_id?: string; cnt?: number }>;
    const counts = new Map<string, number>();
    for (const row of rows) {
      if (typeof row.sender_steward_id === "string") {
        counts.set(row.sender_steward_id, Number(row.cnt ?? 0));
      }
    }
    return counts;
  };

  const listChannelHandoffItems = (channelId: string): StewardItemRecord[] => {
    const rows = db
      .prepare(
        `SELECT i.*,
          (SELECT e.id FROM steward_item_events e
           WHERE e.item_uid = i.uid
           ORDER BY e.created_at DESC, e.rowid DESC LIMIT 1) AS latest_event_id
         FROM steward_items i
         WHERE i.channel_id = ?
         ORDER BY i.updated_at DESC`,
      )
      .all(channelId) as Record<string, unknown>[];
    return rows.map(mapItemRow);
  };

  const buildChannelDetail = (channel: ChannelRecord, messageLimit = 80): ChannelDetail => {
    const members = listChannelMembers(channel.id);
    const projections = listChannelProjections(channel.id);
    const messages = listChannelMessages(channel.id, messageLimit);
    const handoffItems = listChannelHandoffItems(channel.id);
    const activeRun = getActiveChannelRun(channel.id);
    const recentRuns = listChannelRuns(channel.id, 10);
    const last = messages.length > 0 ? messages[messages.length - 1] : null;
    return {
      ...channel,
      members,
      projections,
      messages,
      handoffItems,
      activeRun,
      recentRuns,
      lastMessagePreview: last ? last.body.replace(/\s+/g, " ").trim().slice(0, 140) : null,
    };
  };

  return {
    getChannel,
    getChannelBySlug,
    createUniqueSlug,
    listChannels,
    listChannelMembers,
    insertChannel,
    updateChannel,
    replaceChannelMembers,
    listChannelIdsForSteward,
    deleteChannel,
    getChannelProjection,
    findChannelProjectionByThreadId,
    listChannelProjections,
    listProjectionsForSteward,
    upsertChannelProjection,
    updateChannelProjection,
    deleteChannelProjection,
    listIdleChannelProjections,
    listChannelMessages,
    getChannelMessage,
    updateChannelMessageHandoff,
    appendChannelMessage,
    getChannelRun,
    insertChannelRun,
    updateChannelRun,
    getActiveChannelRun,
    listChannelRuns,
    listActiveChannelRuns,
    listChannelRunsSince,
    countChannels,
    countChannelMessagesByStewardSince,
    listChannelHandoffItems,
    buildChannelDetail,
  };
}

export type StewardChannelStore = ReturnType<typeof createStewardChannelStore>;
