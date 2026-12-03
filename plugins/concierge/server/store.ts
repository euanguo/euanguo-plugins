import { randomUUID } from "node:crypto";
import { buildFrontDeskSeed } from "../lib/domain/context-seed.ts";
import {
  classifyLocalOnlyMemory,
  detectSensitiveContent,
} from "../lib/domain/sensitive-filter.ts";
import { SOUL_TEMPLATES } from "../lib/domain/soul-templates.ts";
import type {
  AgentActivity,
  AgentDetailDto,
  AgentExchangeDto,
  AgentSectionDto,
  AgentSummaryDto,
  ApprovalRequestDto,
  AutonomyLevel,
  AutonomyPolicyDto,
  BriefingActionDto,
  BriefingHorizon,
  BriefingItemDto,
  BriefingStatus,
  ChatEntryDto,
  ChatEntryKind,
  ChatViewMode,
  ConciergeSettingsDto,
  DataSourceDto,
  DataSourceKind,
  DecisionLogDto,
  HumanTaskDto,
  HumanTaskKind,
  HumanTaskStatus,
  MemoryBlockDto,
  PermissionMode,
  PreflightStatus,
  RoutineDto,
  SoulRevisionDto,
  TodaySnapshotDto,
  WorkerTaskDto,
  WorkspaceOverviewDto,
} from "../lib/schemas/concierge.ts";
import { type SqlDatabase, withTransaction } from "./db.ts";

export class ConciergeStoreError extends Error {
  readonly code: "NOT_FOUND" | "CONFLICT" | "SENSITIVE_REJECTED" | "LIMIT_EXCEEDED" | "VALIDATION";
  constructor(
    code: ConciergeStoreError["code"],
    message: string,
  ) {
    super(message);
    this.code = code;
  }
}

function slugify(name: string): string {
  const base = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
  return base || `agent-${randomUUID().slice(0, 6)}`;
}

function parseJsonArray<T>(raw: string | null | undefined): T[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

export interface AgentContextSyncSnapshot {
  readonly agent: AgentSummaryDto;
  readonly seed: string;
}

export interface WorkerSyncSnapshot {
  readonly agentId: string;
  readonly taskId: string;
  readonly title: string;
  readonly kind: string;
}

export function createConciergeStore(db: SqlDatabase) {
  const agentContextCache = new Map<string, AgentContextSyncSnapshot>();
  const rootThreadToAgentId = new Map<string, string>();
  const workerThreadCache = new Map<string, WorkerSyncSnapshot>();

  function getGlobalSettings(): ConciergeSettingsDto {
    const row = db
      .prepare("SELECT * FROM concierge_settings WHERE id = 1")
      .get() as Record<string, unknown> | undefined;

    if (!row) {
      const now = Date.now();
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
      db.prepare(
        `INSERT OR IGNORE INTO concierge_settings (id, timezone, updated_at) VALUES (1, ?, ?)`,
      ).run(tz, now);
      return getGlobalSettings();
    }

    return {
      locale: (row.locale as ConciergeSettingsDto["locale"]) ?? "auto",
      defaultFrontDeskProvider: (row.default_front_desk_provider as string | null) ?? null,
      defaultFrontDeskModel: (row.default_front_desk_model as string | null) ?? null,
      defaultFrontDeskReasoning: (row.default_front_desk_reasoning as string | null) ?? null,
      defaultWorkerProvider: (row.default_worker_provider as string | null) ?? null,
      defaultWorkerModel: (row.default_worker_model as string | null) ?? null,
      defaultWorkerReasoning: (row.default_worker_reasoning as string | null) ?? null,
      respectQuietHours: Boolean(row.respect_quiet_hours),
      quietStartMinute: Number(row.quiet_start_minute ?? 1380),
      quietEndMinute: Number(row.quiet_end_minute ?? 450),
      timezone: String(row.timezone ?? "UTC"),
      dailyAutonomyBudget: Number(row.daily_autonomy_budget ?? 40),
      globalPaused: Boolean(row.global_paused),
      costGuardedProviders: parseJsonArray<string>(
        row.cost_guarded_providers_json as string | null,
      ),
      fallbackChain: parseJsonArray<{
        providerId: string;
        model: string;
        reasoning: string | null;
      }>(row.fallback_chain_json as string | null),
      resetAtTokens: Number(row.reset_at_tokens ?? 128000),
      ownerName: String(row.owner_name ?? ""),
    };
  }

  function updateGlobalSettings(
    patch: Partial<ConciergeSettingsDto>,
  ): ConciergeSettingsDto {
    const current = getGlobalSettings();
    const next: ConciergeSettingsDto = { ...current, ...patch };
    db.prepare(
      `UPDATE concierge_settings SET
        locale = ?,
        default_front_desk_provider = ?,
        default_front_desk_model = ?,
        default_front_desk_reasoning = ?,
        default_worker_provider = ?,
        default_worker_model = ?,
        default_worker_reasoning = ?,
        respect_quiet_hours = ?,
        quiet_start_minute = ?,
        quiet_end_minute = ?,
        timezone = ?,
        daily_autonomy_budget = ?,
        global_paused = ?,
        cost_guarded_providers_json = ?,
        fallback_chain_json = ?,
        reset_at_tokens = ?,
        owner_name = ?,
        updated_at = ?
      WHERE id = 1`,
    ).run(
      next.locale,
      next.defaultFrontDeskProvider,
      next.defaultFrontDeskModel,
      next.defaultFrontDeskReasoning,
      next.defaultWorkerProvider,
      next.defaultWorkerModel,
      next.defaultWorkerReasoning,
      next.respectQuietHours ? 1 : 0,
      next.quietStartMinute,
      next.quietEndMinute,
      next.timezone,
      next.dailyAutonomyBudget,
      next.globalPaused ? 1 : 0,
      JSON.stringify(next.costGuardedProviders),
      JSON.stringify(next.fallbackChain),
      next.resetAtTokens,
      next.ownerName,
      Date.now(),
    );
    return getGlobalSettings();
  }

  function setEmergencyPause(paused: boolean): ConciergeSettingsDto {
    return updateGlobalSettings({ globalPaused: paused });
  }

  function listSections(): AgentSectionDto[] {
    const rows = db
      .prepare("SELECT * FROM agent_sections ORDER BY sort_order ASC, created_at ASC")
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      sortOrder: Number(r.sort_order),
      collapsed: Boolean(r.collapsed),
    }));
  }

  function saveSection(input: {
    id?: string;
    name: string;
    sortOrder?: number;
    collapsed?: boolean;
  }): AgentSectionDto {
    const id = input.id ?? `sec_${randomUUID().slice(0, 8)}`;
    const now = Date.now();
    const existing = db
      .prepare("SELECT * FROM agent_sections WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    if (existing) {
      db.prepare(
        "UPDATE agent_sections SET name = ?, sort_order = ?, collapsed = ? WHERE id = ?",
      ).run(
        input.name.trim(),
        input.sortOrder ?? Number(existing.sort_order),
        input.collapsed !== undefined
          ? Number(input.collapsed)
          : Number(existing.collapsed),
        id,
      );
    } else {
      const countRow = db
        .prepare("SELECT COUNT(*) AS cnt FROM agent_sections")
        .get() as { cnt: number };
      db.prepare(
        "INSERT INTO agent_sections (id, name, sort_order, collapsed, created_at) VALUES (?, ?, ?, ?, ?)",
      ).run(
        id,
        input.name.trim(),
        input.sortOrder ?? Number(countRow.cnt),
        input.collapsed ? 1 : 0,
        now,
      );
    }
    const row = db
      .prepare("SELECT * FROM agent_sections WHERE id = ?")
      .get(id) as Record<string, unknown>;
    return {
      id: String(row.id),
      name: String(row.name),
      sortOrder: Number(row.sort_order),
      collapsed: Boolean(row.collapsed),
    };
  }

  function mapAgentRow(row: Record<string, unknown>): AgentSummaryDto {
    const agentId = String(row.id);
    const pendingApprovals = Number(
      (
        db
          .prepare(
            "SELECT COUNT(*) AS cnt FROM approval_requests WHERE agent_id = ? AND status = 'pending'",
          )
          .get(agentId) as { cnt: number }
      ).cnt,
    );
    const pendingHumanTasks = Number(
      (
        db
          .prepare(
            "SELECT COUNT(*) AS cnt FROM human_tasks WHERE agent_id = ? AND status IN ('pending','returned')",
          )
          .get(agentId) as { cnt: number }
      ).cnt,
    );
    const activeWorkers = Number(
      (
        db
          .prepare(
            "SELECT COUNT(*) AS cnt FROM worker_tasks WHERE agent_id = ? AND status IN ('queued','running','waiting')",
          )
          .get(agentId) as { cnt: number }
      ).cnt,
    );

    return {
      id: agentId,
      slug: String(row.slug),
      name: String(row.name),
      roleTitle: String(row.role_title),
      avatarColor: String(row.avatar_color),
      avatarEmoji: String(row.avatar_emoji),
      sectionId: (row.section_id as string | null) ?? null,
      pinned: Boolean(row.pinned),
      archived: Boolean(row.archived),
      paused: Boolean(row.paused),
      autonomyLevel: row.autonomy_level as AutonomyLevel,
      frontDeskProvider: (row.front_desk_provider as string | null) ?? null,
      frontDeskModel: (row.front_desk_model as string | null) ?? null,
      frontDeskReasoning: (row.front_desk_reasoning as string | null) ?? null,
      workerProvider: (row.worker_provider as string | null) ?? null,
      workerModel: (row.worker_model as string | null) ?? null,
      workerReasoning: (row.worker_reasoning as string | null) ?? null,
      rootThreadId: (row.root_thread_id as string | null) ?? null,
      preferredChatMode: (row.preferred_chat_mode as ChatViewMode) ?? "native",
      activity: (row.activity as AgentActivity) ?? "idle",
      unreadCount: Number(row.unread_count ?? 0),
      pendingApprovals,
      pendingHumanTasks,
      activeWorkers,
      lastMessagePreview: (row.last_message_preview as string | null) ?? null,
      lastActivityAt: Number(row.last_activity_at),
      revision: Number(row.revision ?? 0),
    };
  }

  function listAgents(includeArchived = false): AgentSummaryDto[] {
    const rows = (
      includeArchived
        ? db
            .prepare(
              "SELECT * FROM agents ORDER BY pinned DESC, last_activity_at DESC",
            )
            .all()
        : db
            .prepare(
              "SELECT * FROM agents WHERE archived = 0 ORDER BY pinned DESC, last_activity_at DESC",
            )
            .all()
    ) as Array<Record<string, unknown>>;
    return rows.map(mapAgentRow);
  }

  function getAgentSummary(agentId: string): AgentSummaryDto | null {
    const row = db
      .prepare("SELECT * FROM agents WHERE id = ?")
      .get(agentId) as Record<string, unknown> | undefined;
    return row ? mapAgentRow(row) : null;
  }

  function findAgentByRootThreadId(threadId: string): AgentSummaryDto | null {
    const row = db
      .prepare("SELECT * FROM agents WHERE root_thread_id = ?")
      .get(threadId) as Record<string, unknown> | undefined;
    return row ? mapAgentRow(row) : null;
  }

  function findAgentByIdentifier(identifier: string): AgentSummaryDto | null {
    const q = identifier.trim();
    if (!q) return null;
    const byId = db.prepare("SELECT * FROM agents WHERE id = ?").get(q) as
      | Record<string, unknown>
      | undefined;
    if (byId) return mapAgentRow(byId);

    const bySlugOrName = db
      .prepare(
        `SELECT * FROM agents
         WHERE LOWER(slug) = LOWER(?) OR LOWER(name) = LOWER(?)
         ORDER BY archived ASC, pinned DESC
         LIMIT 1`,
      )
      .get(q, q) as Record<string, unknown> | undefined;
    return bySlugOrName ? mapAgentRow(bySlugOrName) : null;
  }

  function listSoulRevisions(agentId: string): SoulRevisionDto[] {
    const rows = db
      .prepare(
        "SELECT * FROM agent_soul_revisions WHERE agent_id = ? ORDER BY version DESC",
      )
      .all(agentId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      agentId: String(r.agent_id),
      version: Number(r.version),
      title: String(r.title),
      instructions: String(r.instructions),
      sourceKind: r.source_kind as SoulRevisionDto["sourceKind"],
      diffNote: (r.diff_note as string | null) ?? null,
      isActive: Boolean(r.is_active),
      createdAt: Number(r.created_at),
    }));
  }

  function listMemoryBlocks(agentId: string): MemoryBlockDto[] {
    const rows = db
      .prepare(
        "SELECT * FROM agent_memory_blocks WHERE agent_id = ? ORDER BY pinned DESC, updated_at DESC",
      )
      .all(agentId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      agentId: String(r.agent_id),
      key: String(r.key),
      title: String(r.title),
      body: String(r.body),
      pinned: Boolean(r.pinned),
      active: Boolean(r.active),
      localOnly: Boolean(r.local_only),
      source: r.source as MemoryBlockDto["source"],
      revision: Number(r.revision),
      updatedAt: Number(r.updated_at),
    }));
  }

  function listChatEntries(agentId: string, limit = 120): ChatEntryDto[] {
    const rows = db
      .prepare(
        `SELECT * FROM (
           SELECT * FROM chat_entries WHERE agent_id = ? ORDER BY seq DESC LIMIT ?
         ) ORDER BY seq ASC`,
      )
      .all(agentId, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      agentId: String(r.agent_id),
      seq: Number(r.seq),
      kind: r.kind as ChatEntryKind,
      senderLabel: String(r.sender_label),
      body: String(r.body),
      payloadJson: (r.payload_json as string | null) ?? null,
      linkedThreadId: (r.linked_thread_id as string | null) ?? null,
      starred: Boolean(r.starred),
      createdAt: Number(r.created_at),
    }));
  }

  function mapWorkerTaskRow(r: Record<string, unknown>): WorkerTaskDto {
    return {
      id: String(r.id),
      agentId: String(r.agent_id),
      title: String(r.title),
      kind: String(r.kind),
      prompt: String(r.prompt ?? ""),
      status: r.status as WorkerTaskDto["status"],
      providerId: (r.provider_id as string | null) ?? null,
      model: (r.model as string | null) ?? null,
      reasoning: (r.reasoning as string | null) ?? null,
      permissionMode: (r.permission_mode as WorkerTaskDto["permissionMode"]) ?? null,
      cwd: (r.cwd as string | null) ?? null,
      threadId: (r.thread_id as string | null) ?? null,
      summary: (r.summary as string | null) ?? null,
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
    };
  }

  function listWorkerTasks(agentId?: string): WorkerTaskDto[] {
    const rows = (
      agentId
        ? db
            .prepare(
              "SELECT * FROM worker_tasks WHERE agent_id = ? ORDER BY updated_at DESC LIMIT 60",
            )
            .all(agentId)
        : db
            .prepare("SELECT * FROM worker_tasks ORDER BY updated_at DESC LIMIT 80")
            .all()
    ) as Array<Record<string, unknown>>;
    return rows.map(mapWorkerTaskRow);
  }

  function getWorkerTask(taskId: string): WorkerTaskDto | null {
    const row = db
      .prepare("SELECT * FROM worker_tasks WHERE id = ?")
      .get(taskId) as Record<string, unknown> | undefined;
    return row ? mapWorkerTaskRow(row) : null;
  }

  function findWorkerTaskByThreadId(threadId: string): WorkerTaskDto | null {
    const row = db
      .prepare("SELECT * FROM worker_tasks WHERE thread_id = ?")
      .get(threadId) as Record<string, unknown> | undefined;
    return row ? mapWorkerTaskRow(row) : null;
  }

  function syncWorkerCacheEntry(task: WorkerTaskDto): void {
    for (const [tid, entry] of workerThreadCache.entries()) {
      if (entry.taskId === task.id && tid !== task.threadId) {
        workerThreadCache.delete(tid);
      }
    }
    const isTerminal =
      task.status === "done" || task.status === "failed" || task.status === "stopped";
    if (task.threadId && !isTerminal) {
      workerThreadCache.set(task.threadId, {
        agentId: task.agentId,
        taskId: task.id,
        title: task.title,
        kind: task.kind,
      });
    } else if (task.threadId && isTerminal) {
      workerThreadCache.delete(task.threadId);
    }
  }

  function createWorkerTask(input: {
    agentId: string;
    title: string;
    prompt: string;
    kind?: string;
    status?: WorkerTaskDto["status"];
    providerId?: string | null;
    model?: string | null;
    reasoning?: string | null;
    permissionMode?: PermissionMode | null;
    cwd?: string | null;
    threadId?: string | null;
    summary?: string | null;
  }): WorkerTaskDto {
    const id = `wtk_${randomUUID().slice(0, 8)}`;
    const now = Date.now();
    db.prepare(
      `INSERT INTO worker_tasks
       (id, agent_id, title, kind, prompt, status, provider_id, model, reasoning, permission_mode, cwd, thread_id, summary, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      input.agentId,
      input.title.trim(),
      input.kind ?? "general",
      input.prompt,
      input.status ?? "queued",
      input.providerId ?? null,
      input.model ?? null,
      input.reasoning ?? null,
      input.permissionMode ?? null,
      input.cwd ?? null,
      input.threadId ?? null,
      input.summary ?? null,
      now,
      now,
    );
    const created = getWorkerTask(id);
    if (!created) throw new ConciergeStoreError("NOT_FOUND", "Worker task not created");
    syncWorkerCacheEntry(created);
    refreshContextCacheForAgent(input.agentId);
    return created;
  }

  function updateWorkerTask(
    taskId: string,
    patch: Partial<{
      status: WorkerTaskDto["status"];
      providerId: string | null;
      model: string | null;
      reasoning: string | null;
      permissionMode: PermissionMode | null;
      threadId: string | null;
      summary: string | null;
    }>,
  ): WorkerTaskDto {
    const existing = getWorkerTask(taskId);
    if (!existing) throw new ConciergeStoreError("NOT_FOUND", "Worker task not found");
    const next = { ...existing, ...patch };
    const now = Date.now();
    db.prepare(
      `UPDATE worker_tasks SET
         status = ?, provider_id = ?, model = ?, reasoning = ?,
         permission_mode = ?, thread_id = ?, summary = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      next.status,
      next.providerId,
      next.model,
      next.reasoning,
      next.permissionMode,
      next.threadId,
      next.summary,
      now,
      taskId,
    );
    const updated = getWorkerTask(taskId);
    if (!updated) throw new ConciergeStoreError("NOT_FOUND", "Updated worker task missing");
    syncWorkerCacheEntry(updated);
    refreshContextCacheForAgent(updated.agentId);
    return updated;
  }

  function countRunningWorkersForAgent(agentId: string): number {
    const row = db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM worker_tasks
         WHERE agent_id = ? AND status IN ('running','waiting')`,
      )
      .get(agentId) as { cnt: number };
    return Number(row.cnt ?? 0);
  }

  function getNextQueuedWorkerForAgent(agentId: string): WorkerTaskDto | null {
    const row = db
      .prepare(
        `SELECT * FROM worker_tasks
         WHERE agent_id = ? AND status = 'queued'
         ORDER BY created_at ASC LIMIT 1`,
      )
      .get(agentId) as Record<string, unknown> | undefined;
    return row ? mapWorkerTaskRow(row) : null;
  }

  function listStaleRunningWorkers(olderThanMs: number): WorkerTaskDto[] {
    const cutoff = Date.now() - Math.max(1_000, olderThanMs);
    const rows = db
      .prepare(
        `SELECT * FROM worker_tasks
         WHERE status IN ('running','waiting')
           AND thread_id IS NOT NULL
           AND updated_at < ?
         ORDER BY updated_at ASC LIMIT 40`,
      )
      .all(cutoff) as Array<Record<string, unknown>>;
    return rows.map(mapWorkerTaskRow);
  }

  function mapExchangeRow(r: Record<string, unknown>): AgentExchangeDto {
    return {
      id: String(r.id),
      fromAgentId: String(r.from_agent_id),
      fromAgentName: String(r.from_agent_name ?? r.from_agent_id),
      toAgentId: String(r.to_agent_id),
      toAgentName: String(r.to_agent_name ?? r.to_agent_id),
      question: String(r.question),
      answer: (r.answer as string | null) ?? null,
      depth: Number(r.depth),
      tainted: Boolean(r.tainted),
      status: r.status as AgentExchangeDto["status"],
      threadId: (r.thread_id as string | null) ?? null,
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
    };
  }

  function listAgentExchanges(agentId?: string, limit = 40): AgentExchangeDto[] {
    const sql = agentId
      ? `SELECT e.*, af.name AS from_agent_name, at.name AS to_agent_name
         FROM agent_exchanges e
         JOIN agents af ON af.id = e.from_agent_id
         JOIN agents at ON at.id = e.to_agent_id
         WHERE e.from_agent_id = ? OR e.to_agent_id = ?
         ORDER BY e.updated_at DESC LIMIT ?`
      : `SELECT e.*, af.name AS from_agent_name, at.name AS to_agent_name
         FROM agent_exchanges e
         JOIN agents af ON af.id = e.from_agent_id
         JOIN agents at ON at.id = e.to_agent_id
         ORDER BY e.updated_at DESC LIMIT ?`;
    const rows = (
      agentId
        ? db.prepare(sql).all(agentId, agentId, limit)
        : db.prepare(sql).all(limit)
    ) as Array<Record<string, unknown>>;
    return rows.map(mapExchangeRow);
  }

  function getAgentExchange(exchangeId: string): AgentExchangeDto | null {
    const row = db
      .prepare(
        `SELECT e.*, af.name AS from_agent_name, at.name AS to_agent_name
         FROM agent_exchanges e
         JOIN agents af ON af.id = e.from_agent_id
         JOIN agents at ON at.id = e.to_agent_id
         WHERE e.id = ?`,
      )
      .get(exchangeId) as Record<string, unknown> | undefined;
    return row ? mapExchangeRow(row) : null;
  }

  function findAgentExchangeByThreadId(threadId: string): AgentExchangeDto | null {
    const row = db
      .prepare(
        `SELECT e.*, af.name AS from_agent_name, at.name AS to_agent_name
         FROM agent_exchanges e
         JOIN agents af ON af.id = e.from_agent_id
         JOIN agents at ON at.id = e.to_agent_id
         WHERE e.thread_id = ?`,
      )
      .get(threadId) as Record<string, unknown> | undefined;
    return row ? mapExchangeRow(row) : null;
  }

  function createAgentExchange(input: {
    fromAgentId: string;
    toAgentId: string;
    question: string;
    depth: number;
    tainted: boolean;
    status?: AgentExchangeDto["status"];
    threadId?: string | null;
    answer?: string | null;
  }): AgentExchangeDto {
    const id = `exg_${randomUUID().slice(0, 8)}`;
    const now = Date.now();
    db.prepare(
      `INSERT INTO agent_exchanges
       (id, from_agent_id, to_agent_id, question, answer, depth, tainted, status, thread_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      input.fromAgentId,
      input.toAgentId,
      input.question.trim(),
      input.answer ?? null,
      input.depth,
      input.tainted ? 1 : 0,
      input.status ?? "open",
      input.threadId ?? null,
      now,
      now,
    );
    const created = getAgentExchange(id);
    if (!created) throw new ConciergeStoreError("NOT_FOUND", "Exchange not created");
    return created;
  }

  function updateAgentExchange(
    exchangeId: string,
    patch: Partial<{
      status: AgentExchangeDto["status"];
      answer: string | null;
      threadId: string | null;
    }>,
  ): AgentExchangeDto {
    const existing = getAgentExchange(exchangeId);
    if (!existing) throw new ConciergeStoreError("NOT_FOUND", "Exchange not found");
    const next = { ...existing, ...patch };
    const now = Date.now();
    db.prepare(
      `UPDATE agent_exchanges SET status = ?, answer = ?, thread_id = ?, updated_at = ? WHERE id = ?`,
    ).run(next.status, next.answer, next.threadId, now, exchangeId);
    const updated = getAgentExchange(exchangeId);
    if (!updated) throw new ConciergeStoreError("NOT_FOUND", "Updated exchange missing");
    return updated;
  }

  function countRecentExchangesBetween(
    fromAgentId: string,
    toAgentId: string,
    sinceMs: number,
  ): number {
    const row = db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM agent_exchanges
         WHERE ((from_agent_id = ? AND to_agent_id = ?) OR (from_agent_id = ? AND to_agent_id = ?))
           AND created_at >= ?`,
      )
      .get(fromAgentId, toAgentId, toAgentId, fromAgentId, sinceMs) as {
      cnt: number;
    };
    return Number(row.cnt ?? 0);
  }

  function getActiveExchangeContextForAgent(agentId: string): {
    maxDepth: number;
    tainted: boolean;
  } {
    const row = db
      .prepare(
        `SELECT COALESCE(MAX(depth), 0) AS max_depth, COALESCE(MAX(tainted), 0) AS any_tainted
         FROM agent_exchanges
         WHERE to_agent_id = ? AND status = 'open'`,
      )
      .get(agentId) as { max_depth: number; any_tainted: number };
    return {
      maxDepth: Number(row.max_depth ?? 0),
      tainted: Boolean(row.any_tainted),
    };
  }

  function listRoutines(agentId?: string): RoutineDto[] {
    const sql = agentId
      ? `SELECT r.*, a.name AS agent_name FROM routines r JOIN agents a ON a.id = r.agent_id WHERE r.agent_id = ? ORDER BY r.updated_at DESC`
      : `SELECT r.*, a.name AS agent_name FROM routines r JOIN agents a ON a.id = r.agent_id ORDER BY r.enabled DESC, r.updated_at DESC`;
    const rows = (
      agentId ? db.prepare(sql).all(agentId) : db.prepare(sql).all()
    ) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      agentId: String(r.agent_id),
      agentName: String(r.agent_name),
      title: String(r.title),
      cron: String(r.cron),
      timezone: String(r.timezone),
      prompt: String(r.prompt),
      enabled: Boolean(r.enabled),
      lastStatus: r.last_status as RoutineDto["lastStatus"],
      lastRunAt: (r.last_run_at as number | null) ?? null,
      nextRunAt: (r.next_run_at as number | null) ?? null,
      consecutiveFailures: Number(r.consecutive_failures ?? 0),
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
    }));
  }

  function refreshContextCacheForAgent(agentId: string): void {
    for (const [tid, mappedAgentId] of rootThreadToAgentId.entries()) {
      if (mappedAgentId === agentId) {
        rootThreadToAgentId.delete(tid);
      }
    }
    const agent = getAgentSummary(agentId);
    if (!agent) {
      agentContextCache.delete(agentId);
      return;
    }
    const settings = getGlobalSettings();
    const activeSoul =
      listSoulRevisions(agentId).find((s) => s.isActive) ?? null;
    const memories = listMemoryBlocks(agentId);
    const openTasks = listWorkerTasks(agentId);
    const recentEntries = listChatEntries(agentId, 20);
    const seed = buildFrontDeskSeed({
      agent,
      activeSoul,
      memoryBlocks: memories,
      openTasks,
      recentEntries,
      ownerName: settings.ownerName,
    });
    agentContextCache.set(agentId, { agent, seed });
    if (agent.rootThreadId) {
      rootThreadToAgentId.set(agent.rootThreadId, agentId);
    }
  }

  function refreshAllContextCache(): void {
    agentContextCache.clear();
    rootThreadToAgentId.clear();
    workerThreadCache.clear();
    for (const agent of listAgents(true)) {
      refreshContextCacheForAgent(agent.id);
    }
    for (const task of listWorkerTasks()) {
      syncWorkerCacheEntry(task);
    }
  }

  function getSyncContextByAgentId(
    agentId: string,
  ): AgentContextSyncSnapshot | null {
    const cached = agentContextCache.get(agentId);
    if (cached) return cached;
    refreshContextCacheForAgent(agentId);
    return agentContextCache.get(agentId) ?? null;
  }

  function getSyncContextByThreadId(
    threadId: string,
  ): AgentContextSyncSnapshot | null {
    const mappedId = rootThreadToAgentId.get(threadId);
    if (mappedId) {
      return agentContextCache.get(mappedId) ?? getSyncContextByAgentId(mappedId);
    }
    const agent = findAgentByRootThreadId(threadId);
    if (!agent) return null;
    refreshContextCacheForAgent(agent.id);
    return agentContextCache.get(agent.id) ?? null;
  }

  function getSyncWorkerContextByThreadId(
    threadId: string,
  ): WorkerSyncSnapshot | null {
    const cached = workerThreadCache.get(threadId);
    if (cached) return cached;
    const task = findWorkerTaskByThreadId(threadId);
    if (!task) return null;
    syncWorkerCacheEntry(task);
    return {
      agentId: task.agentId,
      taskId: task.id,
      title: task.title,
      kind: task.kind,
    };
  }

  function saveSoulRevision(input: {
    agentId: string;
    title: string;
    instructions: string;
    sourceKind: SoulRevisionDto["sourceKind"];
    diffNote?: string | null;
  }): SoulRevisionDto {
    return withTransaction(db, () => {
      const maxRow = db
        .prepare(
          "SELECT COALESCE(MAX(version), 0) AS max_ver FROM agent_soul_revisions WHERE agent_id = ?",
        )
        .get(input.agentId) as { max_ver: number };
      const version = Number(maxRow.max_ver) + 1;
      const id = `soul_${randomUUID().slice(0, 8)}`;
      const now = Date.now();
      db.prepare(
        "UPDATE agent_soul_revisions SET is_active = 0 WHERE agent_id = ?",
      ).run(input.agentId);
      db.prepare(
        `INSERT INTO agent_soul_revisions
         (id, agent_id, version, title, instructions, source_kind, diff_note, is_active, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      ).run(
        id,
        input.agentId,
        version,
        input.title.trim(),
        input.instructions.trim(),
        input.sourceKind,
        input.diffNote ?? null,
        now,
      );
      refreshContextCacheForAgent(input.agentId);
      const created = listSoulRevisions(input.agentId).find((s) => s.id === id);
      if (!created) throw new ConciergeStoreError("NOT_FOUND", "Soul revision not created");
      return created;
    });
  }

  function rollbackSoulRevision(
    agentId: string,
    revisionId: string,
  ): SoulRevisionDto {
    const target = listSoulRevisions(agentId).find((r) => r.id === revisionId);
    if (!target) {
      throw new ConciergeStoreError("NOT_FOUND", "Target soul revision not found");
    }
    return saveSoulRevision({
      agentId,
      title: target.title,
      instructions: target.instructions,
      sourceKind: "rollback",
      diffNote: `Restored from v${target.version}`,
    });
  }

  function upsertMemoryBlock(input: {
    agentId: string;
    key?: string;
    title: string;
    body: string;
    pinned?: boolean;
    active?: boolean;
    source?: MemoryBlockDto["source"];
  }): MemoryBlockDto {
    const sensitive = detectSensitiveContent(`${input.title}\n${input.body}`);
    if (sensitive.length > 0) {
      throw new ConciergeStoreError(
        "SENSITIVE_REJECTED",
        `Refused sensitive content (${sensitive.map((s) => s.kind).join(", ")}) in memory block.`,
      );
    }

    const existingBlocks = listMemoryBlocks(input.agentId);
    const key =
      input.key?.trim() || slugify(input.title).slice(0, 48);
    const existing = existingBlocks.find((m) => m.key === key);
    if (!existing && existingBlocks.length >= 32) {
      throw new ConciergeStoreError(
        "LIMIT_EXCEEDED",
        "Maximum of 32 curated memory blocks reached for this agent.",
      );
    }

    const now = Date.now();
    const localOnly = classifyLocalOnlyMemory(`${input.title} ${input.body}`);
    const id = existing?.id ?? `mem_${randomUUID().slice(0, 8)}`;

    if (existing) {
      db.prepare(
        `UPDATE agent_memory_blocks
         SET title = ?, body = ?, pinned = ?, active = ?, local_only = ?, source = ?, revision = revision + 1, updated_at = ?
         WHERE id = ?`,
      ).run(
        input.title.trim(),
        input.body.trim(),
        input.pinned !== undefined ? Number(input.pinned) : Number(existing.pinned),
        input.active !== undefined ? Number(input.active) : Number(existing.active),
        localOnly ? 1 : 0,
        input.source ?? existing.source,
        now,
        id,
      );
    } else {
      db.prepare(
        `INSERT INTO agent_memory_blocks
         (id, agent_id, key, title, body, pinned, active, local_only, source, revision, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
      ).run(
        id,
        input.agentId,
        key,
        input.title.trim(),
        input.body.trim(),
        input.pinned ? 1 : 0,
        input.active === false ? 0 : 1,
        localOnly ? 1 : 0,
        input.source ?? "user",
        now,
        now,
      );
    }
    refreshContextCacheForAgent(input.agentId);
    const saved = listMemoryBlocks(input.agentId).find((m) => m.id === id);
    if (!saved) throw new ConciergeStoreError("NOT_FOUND", "Memory block not found");
    return saved;
  }

  function deleteMemoryBlock(agentId: string, memoryId: string): void {
    db.prepare(
      "DELETE FROM agent_memory_blocks WHERE id = ? AND agent_id = ?",
    ).run(memoryId, agentId);
    refreshContextCacheForAgent(agentId);
  }

  function createAgent(input: {
    name: string;
    roleTitle: string;
    avatarEmoji?: string;
    avatarColor?: string;
    sectionId?: string | null;
    autonomyLevel?: AutonomyLevel;
    frontDeskProvider?: string | null;
    frontDeskModel?: string | null;
    frontDeskReasoning?: string | null;
    workerProvider?: string | null;
    workerModel?: string | null;
    workerReasoning?: string | null;
    preferredChatMode?: ChatViewMode;
    instructions: string;
    templateId?: string;
  }): AgentSummaryDto {
    return withTransaction(db, () => {
      const now = Date.now();
      const id = `agt_${randomUUID().slice(0, 8)}`;
      const baseSlug = slugify(input.name);
      let slug = baseSlug;
      let idx = 2;
      while (db.prepare("SELECT 1 FROM agents WHERE slug = ?").get(slug)) {
        slug = `${baseSlug}-${idx}`;
        idx += 1;
      }

      db.prepare(
        `INSERT INTO agents (
          id, slug, name, role_title, avatar_color, avatar_emoji, section_id,
          autonomy_level, front_desk_provider, front_desk_model, front_desk_reasoning,
          worker_provider, worker_model, worker_reasoning, preferred_chat_mode,
          last_activity_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        slug,
        input.name.trim(),
        input.roleTitle.trim(),
        input.avatarColor ?? "#4f6d7a",
        input.avatarEmoji ?? "🧭",
        input.sectionId ?? null,
        input.autonomyLevel ?? "L1",
        input.frontDeskProvider ?? null,
        input.frontDeskModel ?? null,
        input.frontDeskReasoning ?? null,
        input.workerProvider ?? null,
        input.workerModel ?? null,
        input.workerReasoning ?? null,
        input.preferredChatMode ?? "native",
        now,
        now,
        now,
      );

      saveSoulRevision({
        agentId: id,
        title: "Initial Soul",
        instructions: input.instructions,
        sourceKind: input.templateId ? "template" : "manual",
        diffNote: input.templateId ? `Template: ${input.templateId}` : null,
      });

      const created = getAgentSummary(id);
      if (!created) throw new ConciergeStoreError("NOT_FOUND", "Created agent missing");
      return created;
    });
  }

  function updateAgent(
    agentId: string,
    patch: Partial<{
      name: string;
      roleTitle: string;
      avatarEmoji: string;
      avatarColor: string;
      sectionId: string | null;
      pinned: boolean;
      archived: boolean;
      paused: boolean;
      autonomyLevel: AutonomyLevel;
      frontDeskProvider: string | null;
      frontDeskModel: string | null;
      frontDeskReasoning: string | null;
      workerProvider: string | null;
      workerModel: string | null;
      workerReasoning: string | null;
      rootThreadId: string | null;
      preferredChatMode: ChatViewMode;
      activity: AgentActivity;
    }>,
  ): AgentSummaryDto {
    const existing = getAgentSummary(agentId);
    if (!existing) throw new ConciergeStoreError("NOT_FOUND", "Agent not found");

    const next = { ...existing, ...patch };
    if (patch.paused === true && patch.activity === undefined) {
      next.activity = "paused";
    } else if (
      patch.paused === false &&
      patch.activity === undefined &&
      existing.activity === "paused"
    ) {
      next.activity = "idle";
    }
    const now = Date.now();
    db.prepare(
      `UPDATE agents SET
        name = ?, role_title = ?, avatar_emoji = ?, avatar_color = ?,
        section_id = ?, pinned = ?, archived = ?, paused = ?,
        autonomy_level = ?, front_desk_provider = ?, front_desk_model = ?,
        front_desk_reasoning = ?, worker_provider = ?, worker_model = ?,
        worker_reasoning = ?, root_thread_id = ?, preferred_chat_mode = ?,
        activity = ?, revision = revision + 1, updated_at = ?
      WHERE id = ?`,
    ).run(
      next.name,
      next.roleTitle,
      next.avatarEmoji,
      next.avatarColor,
      next.sectionId,
      next.pinned ? 1 : 0,
      next.archived ? 1 : 0,
      next.paused ? 1 : 0,
      next.autonomyLevel,
      next.frontDeskProvider,
      next.frontDeskModel,
      next.frontDeskReasoning,
      next.workerProvider,
      next.workerModel,
      next.workerReasoning,
      next.rootThreadId,
      next.preferredChatMode,
      next.activity,
      now,
      agentId,
    );
    refreshContextCacheForAgent(agentId);
    const updated = getAgentSummary(agentId);
    if (!updated) throw new ConciergeStoreError("NOT_FOUND", "Updated agent missing");
    return updated;
  }

  function deleteAgent(agentId: string): void {
    agentContextCache.delete(agentId);
    for (const [tid, mappedId] of rootThreadToAgentId.entries()) {
      if (mappedId === agentId) rootThreadToAgentId.delete(tid);
    }
    for (const [tid, entry] of workerThreadCache.entries()) {
      if (entry.agentId === agentId) workerThreadCache.delete(tid);
    }
    db.prepare("DELETE FROM agents WHERE id = ?").run(agentId);
  }

  function appendChatEntry(input: {
    agentId: string;
    kind: ChatEntryKind;
    senderLabel: string;
    body: string;
    payloadJson?: string | null;
    linkedThreadId?: string | null;
    incrementUnread?: boolean;
  }): ChatEntryDto {
    return withTransaction(db, () => {
      const seqRow = db
        .prepare(
          "SELECT COALESCE(MAX(seq), 0) AS max_seq FROM chat_entries WHERE agent_id = ?",
        )
        .get(input.agentId) as { max_seq: number };
      const seq = Number(seqRow.max_seq) + 1;
      const id = `msg_${randomUUID().slice(0, 8)}`;
      const now = Date.now();
      db.prepare(
        `INSERT INTO chat_entries (id, agent_id, seq, kind, sender_label, body, payload_json, linked_thread_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        input.agentId,
        seq,
        input.kind,
        input.senderLabel,
        input.body,
        input.payloadJson ?? null,
        input.linkedThreadId ?? null,
        now,
      );

      const preview = input.body.replace(/\s+/g, " ").trim().slice(0, 140);
      db.prepare(
        `UPDATE agents SET
           last_message_preview = ?,
           last_activity_at = ?,
           unread_count = unread_count + ?,
           updated_at = ?
         WHERE id = ?`,
      ).run(
        preview || null,
        now,
        input.incrementUnread ? 1 : 0,
        now,
        input.agentId,
      );
      refreshContextCacheForAgent(input.agentId);
      return {
        id,
        agentId: input.agentId,
        seq,
        kind: input.kind,
        senderLabel: input.senderLabel,
        body: input.body,
        payloadJson: input.payloadJson ?? null,
        linkedThreadId: input.linkedThreadId ?? null,
        starred: false,
        createdAt: now,
      };
    });
  }

  function hasRecentUserEntry(
    agentId: string,
    text: string,
    withinMs = 5_000,
  ): boolean {
    const normalized = text.trim();
    if (!normalized) return false;
    const row = db
      .prepare(
        `SELECT body, created_at FROM chat_entries
         WHERE agent_id = ? AND kind = 'user'
         ORDER BY seq DESC
         LIMIT 1`,
      )
      .get(agentId) as { body: string; created_at: number } | undefined;
    if (!row) return false;
    return (
      row.body.trim() === normalized &&
      Date.now() - Number(row.created_at) <= withinMs
    );
  }

  function markAgentRead(agentId: string): void {
    db.prepare("UPDATE agents SET unread_count = 0 WHERE id = ?").run(agentId);
  }

  function getAgentDetail(agentId: string): AgentDetailDto {
    const agent = getAgentSummary(agentId);
    if (!agent) throw new ConciergeStoreError("NOT_FOUND", "Agent not found");
    const soulRevisions = listSoulRevisions(agentId);
    const activeSoul = soulRevisions.find((s) => s.isActive) ?? null;
    return {
      agent,
      activeSoul,
      soulRevisions,
      memoryBlocks: listMemoryBlocks(agentId),
      chatEntries: listChatEntries(agentId),
      workerTasks: listWorkerTasks(agentId),
      routines: listRoutines(agentId),
      approvals: listApprovals("all").filter((a) => a.agentId === agentId),
      humanTasks: listHumanTasks(true).filter((t) => t.agentId === agentId),
      exchanges: listAgentExchanges(agentId, 30),
      autonomyPolicy: getAutonomyPolicy(agentId),
    };
  }

  function mapApprovalRow(r: Record<string, unknown>): ApprovalRequestDto {
    return {
      id: String(r.id),
      agentId: String(r.agent_id),
      agentName: String(r.agent_name),
      taskId: (r.task_id as string | null) ?? null,
      threadId: (r.thread_id as string | null) ?? null,
      interactionId: (r.interaction_id as string | null) ?? null,
      autonomyLevel: r.autonomy_level as AutonomyLevel,
      title: String(r.title),
      actionSummary: String(r.action_summary),
      riskSummary: String(r.risk_summary),
      reviewerVerdict: (r.reviewer_verdict as string | null) ?? null,
      status: r.status as ApprovalRequestDto["status"],
      decisionNote: (r.decision_note as string | null) ?? null,
      expiresAt: Number(r.expires_at),
      createdAt: Number(r.created_at),
      decidedAt: (r.decided_at as number | null) ?? null,
      revision: Number(r.revision),
    };
  }

  function listApprovals(statusFilter?: "pending" | "all"): ApprovalRequestDto[] {
    const sql =
      statusFilter === "pending"
        ? `SELECT r.*, a.name AS agent_name FROM approval_requests r JOIN agents a ON a.id = r.agent_id WHERE r.status = 'pending' ORDER BY r.created_at DESC`
        : `SELECT r.*, a.name AS agent_name FROM approval_requests r JOIN agents a ON a.id = r.agent_id ORDER BY r.created_at DESC LIMIT 80`;
    const rows = db.prepare(sql).all() as Array<Record<string, unknown>>;
    return rows.map(mapApprovalRow);
  }

  function getApprovalRequest(approvalId: string): ApprovalRequestDto | null {
    const row = db
      .prepare(
        `SELECT r.*, a.name AS agent_name FROM approval_requests r JOIN agents a ON a.id = r.agent_id WHERE r.id = ?`,
      )
      .get(approvalId) as Record<string, unknown> | undefined;
    return row ? mapApprovalRow(row) : null;
  }

  function findPendingApprovalByInteractionId(
    interactionId: string,
  ): ApprovalRequestDto | null {
    const row = db
      .prepare(
        `SELECT r.*, a.name AS agent_name FROM approval_requests r JOIN agents a ON a.id = r.agent_id WHERE r.interaction_id = ? AND r.status = 'pending' LIMIT 1`,
      )
      .get(interactionId) as Record<string, unknown> | undefined;
    return row ? mapApprovalRow(row) : null;
  }

  function getAutonomyPolicy(agentId: string): AutonomyPolicyDto {
    const row = db
      .prepare("SELECT * FROM autonomy_policies WHERE agent_id = ?")
      .get(agentId) as Record<string, unknown> | undefined;
    if (!row) {
      return {
        agentId,
        alwaysAllow: [],
        denyUnlessAsked: [],
        alwaysDeny: [],
        dailyBudgetOverride: null,
        updatedAt: 0,
      };
    }
    return {
      agentId: String(row.agent_id),
      alwaysAllow: parseJsonArray<string>(row.always_allow_json as string | null),
      denyUnlessAsked: parseJsonArray<string>(
        row.deny_unless_asked_json as string | null,
      ),
      alwaysDeny: parseJsonArray<string>(row.always_deny_json as string | null),
      dailyBudgetOverride: (row.daily_budget_override as number | null) ?? null,
      updatedAt: Number(row.updated_at),
    };
  }

  function saveAutonomyPolicy(input: {
    agentId: string;
    alwaysAllow?: string[];
    denyUnlessAsked?: string[];
    alwaysDeny?: string[];
    dailyBudgetOverride?: number | null;
  }): AutonomyPolicyDto {
    const existing = getAutonomyPolicy(input.agentId);
    const next: AutonomyPolicyDto = {
      agentId: input.agentId,
      alwaysAllow: (input.alwaysAllow ?? existing.alwaysAllow)
        .map((s) => s.trim())
        .filter(Boolean),
      denyUnlessAsked: (input.denyUnlessAsked ?? existing.denyUnlessAsked)
        .map((s) => s.trim())
        .filter(Boolean),
      alwaysDeny: (input.alwaysDeny ?? existing.alwaysDeny)
        .map((s) => s.trim())
        .filter(Boolean),
      dailyBudgetOverride:
        input.dailyBudgetOverride !== undefined
          ? input.dailyBudgetOverride
          : existing.dailyBudgetOverride,
      updatedAt: Date.now(),
    };
    db.prepare(
      `INSERT INTO autonomy_policies
       (agent_id, always_allow_json, deny_unless_asked_json, always_deny_json, daily_budget_override, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(agent_id) DO UPDATE SET
         always_allow_json = excluded.always_allow_json,
         deny_unless_asked_json = excluded.deny_unless_asked_json,
         always_deny_json = excluded.always_deny_json,
         daily_budget_override = excluded.daily_budget_override,
         updated_at = excluded.updated_at`,
    ).run(
      next.agentId,
      JSON.stringify(next.alwaysAllow),
      JSON.stringify(next.denyUnlessAsked),
      JSON.stringify(next.alwaysDeny),
      next.dailyBudgetOverride,
      next.updatedAt,
    );
    return getAutonomyPolicy(input.agentId);
  }

  function createApprovalRequest(input: {
    agentId: string;
    taskId?: string | null;
    threadId?: string | null;
    interactionId?: string | null;
    autonomyLevel: AutonomyLevel;
    title: string;
    actionSummary: string;
    riskSummary: string;
    reviewerVerdict?: string | null;
    ttlMs?: number;
  }): ApprovalRequestDto {
    const id = `apr_${randomUUID().slice(0, 8)}`;
    const now = Date.now();
    const expiresAt = now + (input.ttlMs ?? 24 * 60 * 60 * 1000);
    db.prepare(
      `INSERT INTO approval_requests
       (id, agent_id, task_id, thread_id, interaction_id, autonomy_level, title, action_summary, risk_summary, reviewer_verdict, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      input.agentId,
      input.taskId ?? null,
      input.threadId ?? null,
      input.interactionId ?? null,
      input.autonomyLevel,
      input.title,
      input.actionSummary,
      input.riskSummary,
      input.reviewerVerdict ?? null,
      expiresAt,
      now,
    );
    const created = getApprovalRequest(id);
    if (!created) throw new ConciergeStoreError("NOT_FOUND", "Approval not created");
    return created;
  }

  function decideApproval(input: {
    approvalId: string;
    expectedRevision: number;
    choice: "approved" | "denied";
    note?: string | null;
  }): ApprovalRequestDto {
    return withTransaction(db, () => {
      const existing = listApprovals("all").find((a) => a.id === input.approvalId);
      if (!existing) {
        throw new ConciergeStoreError("NOT_FOUND", "Approval request not found");
      }
      if (existing.revision !== input.expectedRevision) {
        throw new ConciergeStoreError("CONFLICT", "Approval revision mismatch");
      }
      if (existing.status !== "pending") {
        throw new ConciergeStoreError("CONFLICT", "Approval already decided");
      }
      const now = Date.now();
      const updated = db
        .prepare(
          `UPDATE approval_requests
           SET status = ?, decision_note = ?, decided_at = ?, revision = revision + 1
           WHERE id = ? AND revision = ? AND status = 'pending'`,
        )
        .run(
          input.choice,
          input.note?.trim() || null,
          now,
          input.approvalId,
          input.expectedRevision,
        );
      if (updated.changes === 0) {
        throw new ConciergeStoreError("CONFLICT", "Approval update lost race");
      }
      db.prepare(
        `INSERT INTO decision_log (id, agent_id, approval_id, autonomy_level, outcome, title, reason, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        `dec_${randomUUID().slice(0, 8)}`,
        existing.agentId,
        existing.id,
        existing.autonomyLevel,
        input.choice,
        existing.title,
        input.note?.trim() || existing.actionSummary,
        now,
      );
      const result = listApprovals("all").find((a) => a.id === input.approvalId);
      if (!result) throw new ConciergeStoreError("NOT_FOUND", "Updated approval missing");
      return result;
    });
  }

  function recordDecisionLog(input: {
    agentId: string;
    approvalId?: string | null;
    autonomyLevel: AutonomyLevel;
    outcome: DecisionLogDto["outcome"];
    title: string;
    reason: string;
  }): DecisionLogDto {
    const id = `dec_${randomUUID().slice(0, 8)}`;
    const now = Date.now();
    db.prepare(
      `INSERT INTO decision_log (id, agent_id, approval_id, autonomy_level, outcome, title, reason, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      input.agentId,
      input.approvalId ?? null,
      input.autonomyLevel,
      input.outcome,
      input.title.trim(),
      input.reason.trim(),
      now,
    );
    const agent = getAgentSummary(input.agentId);
    return {
      id,
      agentId: input.agentId,
      agentName: agent?.name ?? input.agentId,
      approvalId: input.approvalId ?? null,
      autonomyLevel: input.autonomyLevel,
      outcome: input.outcome,
      title: input.title.trim(),
      reason: input.reason.trim(),
      createdAt: now,
    };
  }

  function countTodayDecisions(agentId?: string): number {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    const startOfDay = d.getTime();
    const row = (
      agentId
        ? db
            .prepare(
              "SELECT COUNT(*) AS cnt FROM decision_log WHERE agent_id = ? AND created_at >= ?",
            )
            .get(agentId, startOfDay)
        : db
            .prepare("SELECT COUNT(*) AS cnt FROM decision_log WHERE created_at >= ?")
            .get(startOfDay)
    ) as { cnt: number };
    return Number(row.cnt ?? 0);
  }

  function listDecisionLog(limit = 40): DecisionLogDto[] {
    const rows = db
      .prepare(
        `SELECT d.*, a.name AS agent_name
         FROM decision_log d
         JOIN agents a ON a.id = d.agent_id
         ORDER BY d.created_at DESC LIMIT ?`,
      )
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      agentId: String(r.agent_id),
      agentName: String(r.agent_name),
      approvalId: (r.approval_id as string | null) ?? null,
      autonomyLevel: r.autonomy_level as AutonomyLevel,
      outcome: r.outcome as DecisionLogDto["outcome"],
      title: String(r.title),
      reason: String(r.reason),
      createdAt: Number(r.created_at),
    }));
  }

  function mapHumanTaskRow(r: Record<string, unknown>): HumanTaskDto {
    return {
      id: String(r.id),
      agentId: (r.agent_id as string | null) ?? null,
      agentName: (r.agent_name as string | null) ?? null,
      threadId: (r.thread_id as string | null) ?? null,
      workerTaskId: (r.worker_task_id as string | null) ?? null,
      kind: r.kind as HumanTaskKind,
      blocking: Boolean(r.blocking),
      title: String(r.title),
      stepsMarkdown: String(r.steps_markdown ?? ""),
      actionUrl: (r.action_url as string | null) ?? null,
      expectedEnvVars: parseJsonArray<string>(
        r.expected_env_vars_json as string | null,
      ),
      agentCapabilityHint: (r.agent_capability_hint as string | null) ?? null,
      status: r.status as HumanTaskStatus,
      snoozedUntil: (r.snoozed_until as number | null) ?? null,
      resolutionNote: (r.resolution_note as string | null) ?? null,
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
      revision: Number(r.revision),
    };
  }

  function listHumanTasks(includeDone = false): HumanTaskDto[] {
    const sql = includeDone
      ? `SELECT h.*, a.name AS agent_name FROM human_tasks h LEFT JOIN agents a ON a.id = h.agent_id ORDER BY h.blocking DESC, h.updated_at DESC`
      : `SELECT h.*, a.name AS agent_name FROM human_tasks h LEFT JOIN agents a ON a.id = h.agent_id WHERE h.status <> 'done' ORDER BY h.blocking DESC, h.updated_at DESC`;
    const rows = db.prepare(sql).all() as Array<Record<string, unknown>>;
    return rows.map(mapHumanTaskRow);
  }

  function getHumanTask(taskId: string): HumanTaskDto | null {
    const row = db
      .prepare(
        `SELECT h.*, a.name AS agent_name FROM human_tasks h LEFT JOIN agents a ON a.id = h.agent_id WHERE h.id = ?`,
      )
      .get(taskId) as Record<string, unknown> | undefined;
    return row ? mapHumanTaskRow(row) : null;
  }

  function findHumanTaskByWorkerTaskId(workerTaskId: string): HumanTaskDto | null {
    const row = db
      .prepare(
        `SELECT h.*, a.name AS agent_name FROM human_tasks h LEFT JOIN agents a ON a.id = h.agent_id WHERE h.worker_task_id = ? LIMIT 1`,
      )
      .get(workerTaskId) as Record<string, unknown> | undefined;
    return row ? mapHumanTaskRow(row) : null;
  }

  function createHumanTask(input: {
    agentId?: string | null;
    threadId?: string | null;
    kind: HumanTaskKind;
    blocking?: boolean;
    title: string;
    stepsMarkdown?: string;
    actionUrl?: string | null;
    expectedEnvVars?: string[];
    agentCapabilityHint?: string | null;
  }): HumanTaskDto {
    const sensitive = detectSensitiveContent(
      `${input.title}\n${input.stepsMarkdown ?? ""}`,
    );
    if (sensitive.length > 0) {
      throw new ConciergeStoreError(
        "SENSITIVE_REJECTED",
        "Sensitive credentials detected. Keep secrets out of task descriptions and use expectedEnvVars.",
      );
    }
    const id = `ht_${randomUUID().slice(0, 8)}`;
    const now = Date.now();
    db.prepare(
      `INSERT INTO human_tasks
       (id, agent_id, thread_id, kind, blocking, title, steps_markdown, action_url, expected_env_vars_json, agent_capability_hint, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      input.agentId ?? null,
      input.threadId ?? null,
      input.kind,
      input.blocking ? 1 : 0,
      input.title.trim(),
      input.stepsMarkdown ?? "",
      input.actionUrl ?? null,
      JSON.stringify(input.expectedEnvVars ?? []),
      input.agentCapabilityHint ?? null,
      now,
      now,
    );
    const created = listHumanTasks(true).find((h) => h.id === id);
    if (!created) throw new ConciergeStoreError("NOT_FOUND", "Human task not created");
    return created;
  }

  function updateHumanTaskStatus(input: {
    taskId: string;
    expectedRevision: number;
    status: HumanTaskStatus;
    snoozedUntil?: number | null;
    resolutionNote?: string | null;
    workerTaskId?: string | null;
  }): HumanTaskDto {
    if (input.resolutionNote) {
      const sensitive = detectSensitiveContent(input.resolutionNote);
      if (sensitive.length > 0) {
        throw new ConciergeStoreError(
          "SENSITIVE_REJECTED",
          "Do not paste API keys or passwords into notes; configure them via local environment variables instead.",
        );
      }
    }
    const existing = getHumanTask(input.taskId);
    if (!existing) {
      throw new ConciergeStoreError("NOT_FOUND", "Human task missing");
    }
    const now = Date.now();
    const res = db
      .prepare(
        `UPDATE human_tasks
         SET status = ?, snoozed_until = ?, resolution_note = ?, worker_task_id = ?, updated_at = ?, revision = revision + 1
         WHERE id = ? AND revision = ?`,
      )
      .run(
        input.status,
        input.snoozedUntil ?? null,
        input.resolutionNote?.trim() || null,
        input.workerTaskId !== undefined ? input.workerTaskId : existing.workerTaskId,
        now,
        input.taskId,
        input.expectedRevision,
      );
    if (res.changes === 0) {
      throw new ConciergeStoreError("CONFLICT", "Human task revision mismatch or missing");
    }
    const updated = getHumanTask(input.taskId);
    if (!updated) throw new ConciergeStoreError("NOT_FOUND", "Human task missing");
    return updated;
  }

  function linkHumanTaskWorker(taskId: string, workerTaskId: string): HumanTaskDto {
    const now = Date.now();
    db.prepare(
      "UPDATE human_tasks SET worker_task_id = ?, updated_at = ?, revision = revision + 1 WHERE id = ?",
    ).run(workerTaskId, now, taskId);
    const updated = getHumanTask(taskId);
    if (!updated) throw new ConciergeStoreError("NOT_FOUND", "Human task missing");
    return updated;
  }

  function listDataSources(): DataSourceDto[] {
    const rows = db
      .prepare("SELECT * FROM data_sources ORDER BY created_at DESC")
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      kind: r.kind as DataSourceKind,
      target: String(r.target),
      agentId: (r.agent_id as string | null) ?? null,
      pollMinutes: Number(r.poll_minutes),
      enabled: Boolean(r.enabled),
      readOnly: Boolean(r.read_only),
      preflightStatus: r.preflight_status as PreflightStatus,
      preflightMessage: (r.preflight_message as string | null) ?? null,
      lastSyncAt: (r.last_sync_at as number | null) ?? null,
      lastError: (r.last_error as string | null) ?? null,
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
    }));
  }

  function saveDataSource(input: {
    id?: string;
    name: string;
    kind: DataSourceKind;
    target: string;
    agentId?: string | null;
    pollMinutes?: number;
    enabled?: boolean;
    readOnly?: boolean;
    preflightStatus?: PreflightStatus;
    preflightMessage?: string | null;
  }): DataSourceDto {
    const id = input.id ?? `src_${randomUUID().slice(0, 8)}`;
    const now = Date.now();
    const existing = listDataSources().find((s) => s.id === id);
    if (existing) {
      db.prepare(
        `UPDATE data_sources SET
          name = ?, kind = ?, target = ?, agent_id = ?, poll_minutes = ?,
          enabled = ?, read_only = ?, preflight_status = ?, preflight_message = ?, updated_at = ?
         WHERE id = ?`,
      ).run(
        input.name.trim(),
        input.kind,
        input.target.trim(),
        input.agentId ?? existing.agentId,
        input.pollMinutes ?? existing.pollMinutes,
        input.enabled !== undefined ? Number(input.enabled) : Number(existing.enabled),
        input.readOnly !== undefined ? Number(input.readOnly) : Number(existing.readOnly),
        input.preflightStatus ?? existing.preflightStatus,
        input.preflightMessage ?? existing.preflightMessage,
        now,
        id,
      );
    } else {
      db.prepare(
        `INSERT INTO data_sources
         (id, name, kind, target, agent_id, poll_minutes, enabled, read_only, preflight_status, preflight_message, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        input.name.trim(),
        input.kind,
        input.target.trim(),
        input.agentId ?? null,
        input.pollMinutes ?? 30,
        input.enabled ? 1 : 0,
        input.readOnly === false ? 0 : 1,
        input.preflightStatus ?? "untested",
        input.preflightMessage ?? null,
        now,
        now,
      );
    }
    const saved = listDataSources().find((s) => s.id === id);
    if (!saved) throw new ConciergeStoreError("NOT_FOUND", "Data source missing");
    return saved;
  }

  function getDataSource(sourceId: string): DataSourceDto | null {
    return listDataSources().find((s) => s.id === sourceId) ?? null;
  }

  function updateDataSourceSyncState(
    sourceId: string,
    patch: {
      preflightStatus?: PreflightStatus;
      preflightMessage?: string | null;
      lastSyncAt?: number | null;
      lastError?: string | null;
    },
  ): DataSourceDto {
    const existing = getDataSource(sourceId);
    if (!existing) throw new ConciergeStoreError("NOT_FOUND", "Data source not found");
    const now = Date.now();
    db.prepare(
      `UPDATE data_sources SET
         preflight_status = ?, preflight_message = ?, last_sync_at = ?, last_error = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      patch.preflightStatus ?? existing.preflightStatus,
      patch.preflightMessage !== undefined
        ? patch.preflightMessage
        : existing.preflightMessage,
      patch.lastSyncAt !== undefined ? patch.lastSyncAt : existing.lastSyncAt,
      patch.lastError !== undefined ? patch.lastError : existing.lastError,
      now,
      sourceId,
    );
    const updated = getDataSource(sourceId);
    if (!updated) throw new ConciergeStoreError("NOT_FOUND", "Updated source missing");
    return updated;
  }

  function listDueDataSources(nowMs: number): DataSourceDto[] {
    return listDataSources().filter((s) => {
      if (!s.enabled || s.preflightStatus !== "passed") return false;
      if (s.lastSyncAt === null) return true;
      return s.lastSyncAt + s.pollMinutes * 60_000 <= nowMs;
    });
  }

  function deleteDataSource(sourceId: string): void {
    db.prepare("DELETE FROM data_sources WHERE id = ?").run(sourceId);
  }

  function getSourceCursor(sourceId: string): {
    sourceId: string;
    cursor: string | null;
    etag: string | null;
    lastModified: string | null;
    seen: string[];
    updatedAt: number;
  } | null {
    const row = db
      .prepare("SELECT * FROM source_cursors WHERE source_id = ?")
      .get(sourceId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      sourceId: String(row.source_id),
      cursor: (row.cursor as string | null) ?? null,
      etag: (row.etag as string | null) ?? null,
      lastModified: (row.last_modified as string | null) ?? null,
      seen: parseJsonArray<string>(row.seen_json as string | null),
      updatedAt: Number(row.updated_at),
    };
  }

  function saveSourceCursor(
    sourceId: string,
    patch: {
      cursor?: string | null;
      etag?: string | null;
      lastModified?: string | null;
      seen?: string[];
    },
  ): void {
    const existing = getSourceCursor(sourceId);
    const seen = Array.from(new Set(patch.seen ?? existing?.seen ?? [])).slice(-500);
    const cursor = patch.cursor !== undefined ? patch.cursor : (existing?.cursor ?? null);
    const etag = patch.etag !== undefined ? patch.etag : (existing?.etag ?? null);
    const lastModified =
      patch.lastModified !== undefined
        ? patch.lastModified
        : (existing?.lastModified ?? null);
    const now = Date.now();
    db.prepare(
      `INSERT INTO source_cursors (source_id, cursor, etag, last_modified, seen_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(source_id) DO UPDATE SET
         cursor = excluded.cursor,
         etag = excluded.etag,
         last_modified = excluded.last_modified,
         seen_json = excluded.seen_json,
         updated_at = excluded.updated_at`,
    ).run(sourceId, cursor, etag, lastModified, JSON.stringify(seen), now);
  }

  function getBriefingItem(itemId: string): BriefingItemDto | null {
    return listBriefingItems().find((b) => b.id === itemId) ?? null;
  }

  function listBriefingItems(horizon?: BriefingHorizon): BriefingItemDto[] {
    const sql = horizon
      ? "SELECT * FROM briefing_items WHERE horizon = ? AND status <> 'dismissed' ORDER BY updated_at DESC LIMIT 80"
      : "SELECT * FROM briefing_items WHERE status <> 'dismissed' ORDER BY updated_at DESC LIMIT 120";
    const rows = (
      horizon ? db.prepare(sql).all(horizon) : db.prepare(sql).all()
    ) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      sourceId: (r.source_id as string | null) ?? null,
      sourceKind: r.source_kind as BriefingItemDto["sourceKind"],
      agentId: (r.agent_id as string | null) ?? null,
      horizon: r.horizon as BriefingHorizon,
      status: r.status as BriefingStatus,
      dedupeKey: String(r.dedupe_key),
      title: String(r.title),
      summary: String(r.summary),
      sourceUrl: (r.source_url as string | null) ?? null,
      draftReply: (r.draft_reply as string | null) ?? null,
      actions: parseJsonArray<BriefingActionDto>(r.actions_json as string | null),
      snoozedUntil: (r.snoozed_until as number | null) ?? null,
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
    }));
  }

  function upsertBriefingItem(input: {
    sourceId?: string | null;
    sourceKind?: BriefingItemDto["sourceKind"];
    agentId?: string | null;
    horizon: BriefingHorizon;
    dedupeKey: string;
    title: string;
    summary: string;
    sourceUrl?: string | null;
    draftReply?: string | null;
    actions?: BriefingActionDto[];
  }): BriefingItemDto {
    const now = Date.now();
    const existing = db
      .prepare("SELECT id FROM briefing_items WHERE dedupe_key = ?")
      .get(input.dedupeKey) as { id: string } | undefined;
    const id = existing?.id ?? `brf_${randomUUID().slice(0, 8)}`;

    db.prepare(
      `INSERT INTO briefing_items
       (id, source_id, source_kind, agent_id, horizon, status, dedupe_key, title, summary, source_url, draft_reply, actions_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(dedupe_key) DO UPDATE SET
         horizon = excluded.horizon,
         title = excluded.title,
         summary = excluded.summary,
         source_url = excluded.source_url,
         draft_reply = excluded.draft_reply,
         actions_json = excluded.actions_json,
         updated_at = excluded.updated_at`,
    ).run(
      id,
      input.sourceId ?? null,
      input.sourceKind ?? "system",
      input.agentId ?? null,
      input.horizon,
      input.dedupeKey,
      input.title.trim(),
      input.summary.trim(),
      input.sourceUrl ?? null,
      input.draftReply ?? null,
      JSON.stringify(input.actions ?? []),
      now,
      now,
    );

    const saved = listBriefingItems().find((b) => b.id === id);
    if (!saved) throw new ConciergeStoreError("NOT_FOUND", "Briefing item missing");
    return saved;
  }

  function updateBriefingStatus(
    itemId: string,
    status: BriefingStatus,
    snoozedUntil?: number | null,
  ): void {
    db.prepare(
      "UPDATE briefing_items SET status = ?, snoozed_until = ?, updated_at = ? WHERE id = ?",
    ).run(status, snoozedUntil ?? null, Date.now(), itemId);
  }

  function saveRoutine(input: {
    id?: string;
    agentId: string;
    title: string;
    cron: string;
    timezone?: string;
    prompt: string;
    enabled?: boolean;
    nextRunAt?: number | null;
  }): RoutineDto {
    const id = input.id ?? `rtn_${randomUUID().slice(0, 8)}`;
    const now = Date.now();
    const tz = input.timezone ?? getGlobalSettings().timezone;
    const existing = db
      .prepare("SELECT id, next_run_at FROM routines WHERE id = ?")
      .get(id) as { id: string; next_run_at: number | null } | undefined;
    if (existing) {
      db.prepare(
        `UPDATE routines SET title = ?, cron = ?, timezone = ?, prompt = ?, enabled = ?, next_run_at = ?, updated_at = ? WHERE id = ?`,
      ).run(
        input.title.trim(),
        input.cron.trim(),
        tz,
        input.prompt.trim(),
        input.enabled !== undefined ? Number(input.enabled) : 1,
        input.nextRunAt !== undefined ? input.nextRunAt : existing.next_run_at,
        now,
        id,
      );
    } else {
      db.prepare(
        `INSERT INTO routines (id, agent_id, title, cron, timezone, prompt, enabled, next_run_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        input.agentId,
        input.title.trim(),
        input.cron.trim(),
        tz,
        input.prompt.trim(),
        input.enabled === false ? 0 : 1,
        input.nextRunAt ?? null,
        now,
        now,
      );
    }
    const saved = listRoutines().find((r) => r.id === id);
    if (!saved) throw new ConciergeStoreError("NOT_FOUND", "Routine missing");
    return saved;
  }

  function getRoutine(routineId: string): RoutineDto | null {
    return listRoutines().find((r) => r.id === routineId) ?? null;
  }

  function toggleRoutine(
    routineId: string,
    enabled: boolean,
    nextRunAt?: number | null,
  ): RoutineDto {
    if (nextRunAt !== undefined) {
      db.prepare(
        "UPDATE routines SET enabled = ?, next_run_at = ?, updated_at = ? WHERE id = ?",
      ).run(enabled ? 1 : 0, nextRunAt, Date.now(), routineId);
    } else {
      db.prepare(
        "UPDATE routines SET enabled = ?, updated_at = ? WHERE id = ?",
      ).run(enabled ? 1 : 0, Date.now(), routineId);
    }
    const saved = getRoutine(routineId);
    if (!saved) throw new ConciergeStoreError("NOT_FOUND", "Routine not found");
    return saved;
  }

  function deleteRoutine(routineId: string): void {
    db.prepare("DELETE FROM routines WHERE id = ?").run(routineId);
  }

  function updateRoutineRunState(
    routineId: string,
    patch: {
      lastStatus?: RoutineDto["lastStatus"];
      lastRunAt?: number | null;
      nextRunAt?: number | null;
      consecutiveFailures?: number;
      enabled?: boolean;
    },
  ): RoutineDto {
    const existing = getRoutine(routineId);
    if (!existing) throw new ConciergeStoreError("NOT_FOUND", "Routine not found");
    const now = Date.now();
    db.prepare(
      `UPDATE routines SET
         last_status = ?, last_run_at = ?, next_run_at = ?, consecutive_failures = ?, enabled = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      patch.lastStatus ?? existing.lastStatus,
      patch.lastRunAt !== undefined ? patch.lastRunAt : existing.lastRunAt,
      patch.nextRunAt !== undefined ? patch.nextRunAt : existing.nextRunAt,
      patch.consecutiveFailures !== undefined
        ? patch.consecutiveFailures
        : existing.consecutiveFailures,
      patch.enabled !== undefined ? Number(patch.enabled) : Number(existing.enabled),
      now,
      routineId,
    );
    const updated = getRoutine(routineId);
    if (!updated) throw new ConciergeStoreError("NOT_FOUND", "Updated routine missing");
    return updated;
  }

  function listDueRoutines(nowMs: number): RoutineDto[] {
    return listRoutines().filter(
      (r) => r.enabled && (r.nextRunAt === null || r.nextRunAt <= nowMs),
    );
  }

  function isConciergeOwnedThread(threadId: string): boolean {
    if (findAgentByRootThreadId(threadId)) return true;
    if (findWorkerTaskByThreadId(threadId)) return true;
    if (findAgentExchangeByThreadId(threadId)) return true;
    return false;
  }

  function getTodaySnapshot(): TodaySnapshotDto {
    const settings = getGlobalSettings();
    const approvals = listApprovals("pending");
    const humanTasks = listHumanTasks(false);
    const briefings = listBriefingItems().filter(
      (b) => b.status === "open" && (b.horizon === "now" || b.horizon === "next"),
    );
    const recentDecisions = listDecisionLog(25);
    const agents = listAgents(false);
    const workers = listWorkerTasks();

    return {
      globalPaused: settings.globalPaused,
      approvals,
      humanTasks,
      briefings,
      recentDecisions,
      counts: {
        pendingApprovals: approvals.length,
        blockingHumanTasks: humanTasks.filter(
          (t) => t.blocking && t.status !== "done",
        ).length,
        openHumanTasks: humanTasks.length,
        nowBriefings: briefings.filter((b) => b.horizon === "now").length,
        activeAgents: agents.filter(
          (a) => a.activity === "working" || a.activity === "waiting",
        ).length,
        runningWorkers: workers.filter(
          (w) => w.status === "queued" || w.status === "running",
        ).length,
      },
    };
  }

  function getWorkspaceOverview(): WorkspaceOverviewDto {
    return {
      sections: listSections(),
      agents: listAgents(true),
      settings: getGlobalSettings(),
      todayCounts: getTodaySnapshot().counts,
    };
  }

  function ensureDefaultSeed(): void {
    getGlobalSettings();
    const existingAgents = listAgents(true);
    if (existingAgents.length > 0) {
      refreshAllContextCache();
      return;
    }

    withTransaction(db, () => {
      const personalSec = saveSection({
        id: "sec_personal",
        name: "个人生活 / Personal",
        sortOrder: 0,
      });
      saveSection({
        id: "sec_work",
        name: "工作与研究 / Work",
        sortOrder: 1,
      });

      const chiefTpl = SOUL_TEMPLATES[0];
      if (chiefTpl) {
        const chief = createAgent({
          name: chiefTpl.name.zh,
          roleTitle: chiefTpl.roleTitle.zh,
          avatarEmoji: chiefTpl.avatarEmoji,
          avatarColor: chiefTpl.avatarColor,
          sectionId: personalSec.id,
          autonomyLevel: chiefTpl.defaultAutonomy,
          instructions: chiefTpl.instructions.zh,
          templateId: chiefTpl.id,
        });
        for (const mem of chiefTpl.starterMemories) {
          upsertMemoryBlock({
            agentId: chief.id,
            key: mem.key,
            title: mem.title.zh,
            body: mem.body.zh,
            pinned: mem.pinned,
            source: "user",
          });
        }
        appendChatEntry({
          agentId: chief.id,
          kind: "system_notice",
          senderLabel: "Concierge",
          body: "幕僚台已就绪（默认原生线程视图）。支持全量已配置 BB Provider，并可随时切换原生线程与对话流。",
          incrementUnread: false,
        });
      }
    });
    refreshAllContextCache();
  }

  return {
    getGlobalSettings,
    updateGlobalSettings,
    setEmergencyPause,
    listSections,
    saveSection,
    listAgents,
    getAgentSummary,
    findAgentByRootThreadId,
    findAgentByIdentifier,
    getAgentDetail,
    createAgent,
    updateAgent,
    deleteAgent,
    listSoulRevisions,
    saveSoulRevision,
    rollbackSoulRevision,
    listMemoryBlocks,
    upsertMemoryBlock,
    deleteMemoryBlock,
    listChatEntries,
    appendChatEntry,
    hasRecentUserEntry,
    markAgentRead,
    listWorkerTasks,
    getWorkerTask,
    findWorkerTaskByThreadId,
    createWorkerTask,
    updateWorkerTask,
    countRunningWorkersForAgent,
    getNextQueuedWorkerForAgent,
    listStaleRunningWorkers,
    listAgentExchanges,
    getAgentExchange,
    findAgentExchangeByThreadId,
    createAgentExchange,
    updateAgentExchange,
    countRecentExchangesBetween,
    getActiveExchangeContextForAgent,
    listRoutines,
    getRoutine,
    saveRoutine,
    toggleRoutine,
    deleteRoutine,
    updateRoutineRunState,
    listDueRoutines,
    listApprovals,
    getApprovalRequest,
    findPendingApprovalByInteractionId,
    createApprovalRequest,
    decideApproval,
    getAutonomyPolicy,
    saveAutonomyPolicy,
    recordDecisionLog,
    countTodayDecisions,
    listDecisionLog,
    listHumanTasks,
    getHumanTask,
    findHumanTaskByWorkerTaskId,
    createHumanTask,
    updateHumanTaskStatus,
    linkHumanTaskWorker,
    listDataSources,
    getDataSource,
    saveDataSource,
    updateDataSourceSyncState,
    listDueDataSources,
    deleteDataSource,
    getSourceCursor,
    saveSourceCursor,
    listBriefingItems,
    getBriefingItem,
    upsertBriefingItem,
    updateBriefingStatus,
    getTodaySnapshot,
    getWorkspaceOverview,
    ensureDefaultSeed,
    refreshContextCacheForAgent,
    isConciergeOwnedThread,
    getSyncContextByAgentId,
    getSyncContextByThreadId,
    getSyncWorkerContextByThreadId,
  };
}

export type ConciergeStore = ReturnType<typeof createConciergeStore>;
