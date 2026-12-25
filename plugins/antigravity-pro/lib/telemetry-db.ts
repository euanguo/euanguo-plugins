import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { basename } from "node:path";

export type ThreadEventRow = Awaited<
  ReturnType<BbPluginApi["sdk"]["threads"]["events"]["list"]>
>[number];
import { BoundedMap } from "./runtime-primitives.ts";
import {
  createRateLimitedWarn,
  isExpectedDisconnectOrAbortError,
  isTransientLoopbackError,
  raceWithCallerSignal,
  retryIdempotentSdkRead,
} from "./rpc-errors.ts";
import {
  emptyPlanSnapshot,
  emptyThreadTelemetrySnapshot,
  emptyUsageTelemetry,
  extractPlanSummaryLine,
  parsePlanStepsInput,
  summarizePlanSteps,
  toThreadBadgeSummary,
  type ArtifactEntry,
  type ArtifactPreviewResult,
  type BbChildThreadEntry,
  type LocalThreadTelemetry,
  type MilestoneEntry,
  type PendingFeedback,
  type PlanStep,
  type ScheduleTimerEntry,
  type SkillLoadEntry,
  type ThreadBadgeSummary,
  type ThreadTelemetrySnapshot,
} from "./telemetry-contract.ts";

const MAX_THREAD_CURSORS = 120;
const EVENT_PAGE_LIMIT = "100";
const MAX_EVENT_PAGES = 100;
const SIDEBAR_QUICK_LIMIT = "100";
const MAX_CHILD_THREADS_FETCH = 20;
const HOST_CACHE_TTL_MS = 1_500;
const CHILD_THREAD_CACHE_TTL_MS = 5_000;
const MAX_MILESTONES = 120;
const MAX_EVENT_ARTIFACTS = 120;
const EVENT_TYPES_FULL = [
  "thread/identity",
  "thread/contextWindowUsage/updated",
  "thread/compacted",
  "thread/context/cleared",
  "turn/input/accepted",
  "item/started",
  "item/completed",
  "provider/error",
] as const;
const EVENT_TYPES_QUICK = EVENT_TYPES_FULL;

const BB_THREAD_ID_RE = /\bthr_[a-z0-9]{6,}\b/gi;
const TASK_ID_RE = /(?:[0-9a-f-]{36}\/)?(task-\d+)\b/i;
const SKILL_PATH_RE = /(?:^|[\\/])skills[\\/]([^\\/]+)[\\/]SKILL\.md$/i;
const BRAIN_REL_RE = /[\\/]\.gemini[\\/][^\\/]+[\\/]brain[\\/][^\\/]+[\\/](.+)$/i;

export interface HostTelemetryBridge {
  readThreadLocalTelemetry(args: {
    providerThreadId: string;
    hostId: string;
    signal?: AbortSignal;
  }): Promise<LocalThreadTelemetry>;
  readThreadArtifactPreview(args: {
    providerThreadId: string;
    hostId: string;
    relativePath: string;
    mode: "text" | "image";
    signal?: AbortSignal;
  }): Promise<ArtifactPreviewResult>;
}

interface ThreadFoldState {
  lastSeq: number;
  fullyScanned: boolean;
  providerThreadId: string | null;
  steps: PlanStep[];
  stepsSeq: number | null;
  stepsUpdatedAt: number | null;
  planUpdatedAt: number | null;
  modeReason: string | null;
  modeEnteredAt: number | null;
  planMarkdown: string | null;
  planSummary: string | null;
  planSeq: number | null;
  contextUsedTokens: number | null;
  contextWindowTokens: number | null;
  eventCompactionCount: number;
  artifacts: Map<string, ArtifactEntry>;
  lastFeedback: (PendingFeedback & { seq: number }) | null;
  lastUserInputAt: number | null;
  lastTurnId: string | null;
  skills: Map<string, SkillLoadEntry>;
  childThreads: Map<string, BbChildThreadEntry>;
  timers: Map<string, ScheduleTimerEntry>;
  milestones: MilestoneEntry[];
  seenMilestoneKeys: Set<string>;
}

interface HostLocalCacheEntry {
  fetchedAt: number;
  data: LocalThreadTelemetry;
}

interface ChildThreadMetaCache {
  fetchedAt: number;
  title: string | null;
  status: string | null;
}

function emptyFoldState(): ThreadFoldState {
  return {
    lastSeq: 0,
    fullyScanned: false,
    providerThreadId: null,
    steps: [],
    stepsSeq: null,
    stepsUpdatedAt: null,
    planUpdatedAt: null,
    modeReason: null,
    modeEnteredAt: null,
    planMarkdown: null,
    planSummary: null,
    planSeq: null,
    contextUsedTokens: null,
    contextWindowTokens: null,
    eventCompactionCount: 0,
    artifacts: new Map(),
    lastFeedback: null,
    lastUserInputAt: null,
    lastTurnId: null,
    skills: new Map(),
    childThreads: new Map(),
    timers: new Map(),
    milestones: [],
    seenMilestoneKeys: new Set(),
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function parseObjectOrJson(value: unknown): Record<string, unknown> | null {
  const rec = asRecord(value);
  if (rec) return rec;
  if (typeof value === "string") {
    try {
      return asRecord(JSON.parse(value));
    } catch {
      return null;
    }
  }
  return null;
}

function addMilestone(state: ThreadFoldState, entry: MilestoneEntry): void {
  if (state.seenMilestoneKeys.has(entry.id)) return;
  state.seenMilestoneKeys.add(entry.id);
  state.milestones.push(entry);
  if (state.milestones.length > MAX_MILESTONES) {
    state.milestones.splice(0, state.milestones.length - MAX_MILESTONES);
  }
}

function extractTurnId(scope: ThreadEventRow["scope"]): string | null {
  return scope.kind === "turn" ? scope.turnId : null;
}

function recordSkillPath(
  state: ThreadFoldState,
  filePath: string | null,
  seq: number,
): void {
  if (!filePath) return;
  const match = filePath.match(SKILL_PATH_RE);
  if (!match) return;
  const skillName = match[1];
  const existing = state.skills.get(skillName);
  if (existing) {
    existing.count += 1;
    if (existing.firstSeq === null || seq < existing.firstSeq) {
      existing.firstSeq = seq;
    }
  } else {
    state.skills.set(skillName, {
      name: skillName,
      path: filePath,
      count: 1,
      firstSeq: seq,
    });
  }
}

function upsertChildThread(
  state: ThreadFoldState,
  threadId: string,
): BbChildThreadEntry {
  const existing = state.childThreads.get(threadId);
  if (existing) return existing;
  const created: BbChildThreadEntry = {
    threadId,
    title: null,
    status: null,
    spawnCount: 0,
    waitCount: 0,
    waitTimeoutCount: 0,
    lastSummary: null,
    lastSeq: null,
  };
  state.childThreads.set(threadId, created);
  return created;
}

function extractBbThreadIds(text: string): string[] {
  const matches = text.match(BB_THREAD_ID_RE);
  if (!matches) return [];
  return [...new Set(matches)];
}

function foldItemIntoState(
  state: ThreadFoldState,
  row: ThreadEventRow,
  item: Record<string, unknown>,
  isCompleted: boolean,
): void {
  const itemType = nonEmptyString(item.type);
  const turnId = extractTurnId(row.scope);
  if (!itemType) return;

  if (itemType === "planSteps") {
    const parsed = parsePlanStepsInput(item.steps);
    if (parsed.length > 0) {
      state.steps = parsed;
      state.stepsSeq = row.seq;
      state.stepsUpdatedAt = row.createdAt;
    }
    return;
  }

  if (itemType === "fileRead") {
    recordSkillPath(state, nonEmptyString(item.path), row.seq);
    return;
  }

  if (itemType === "fileChange" && isCompleted) {
    const changes = Array.isArray(item.changes) ? item.changes : [];
    for (const rawChange of changes) {
      const change = asRecord(rawChange);
      const changePath = nonEmptyString(change?.path);
      if (!changePath) continue;
      const brainMatch = changePath.match(BRAIN_REL_RE);
      if (!brainMatch) continue;
      const rel = brainMatch[1].replace(/\\/g, "/");
      if (rel.startsWith(".") || rel.endsWith(".metadata.json")) continue;
      const name = basename(rel);
      const isImg = /\.(png|jpe?g|webp|gif)$/i.test(name);
      const kind: ArtifactEntry["kind"] = isImg
        ? "image"
        : name.includes("plan") && /\.mdx?$/i.test(name)
          ? "plan"
          : /\.mdx?$/i.test(name)
            ? "markdown"
            : "file";
      const prev = state.artifacts.get(name);
      state.artifacts.set(name, {
        id: prev?.id ?? `evt:${name}`,
        kind,
        name,
        relativePath: rel,
        hostPath: changePath,
        summary: prev?.summary ?? null,
        userFacing: prev?.userFacing ?? false,
        requestFeedback: prev?.requestFeedback ?? false,
        updatedAt: new Date(row.createdAt).toISOString(),
        sizeBytes: prev?.sizeBytes ?? null,
        inlineText: prev?.inlineText ?? null,
        seq: row.seq,
      });
    }
    return;
  }

  if (itemType === "contextCompaction" && isCompleted) {
    addMilestone(state, {
      id: `compact:${row.seq}`,
      kind: "compaction",
      title: "上下文压缩",
      detail: null,
      seq: row.seq,
      createdAt: row.createdAt,
      turnId,
    });
    return;
  }

  if (itemType !== "toolCall") return;

  const tool = nonEmptyString(item.tool);
  if (!tool) return;
  const args = parseObjectOrJson(item.arguments) ?? {};
  const resultText = typeof item.result === "string" ? item.result : "";
  const status = nonEmptyString(item.status);
  const itemId = nonEmptyString(item.id) ?? `seq:${row.seq}`;

  if (tool === "update_steps") {
    const parsed = parsePlanStepsInput(args.steps);
    if (parsed.length > 0) {
      state.steps = parsed;
      state.stepsSeq = row.seq;
      state.stepsUpdatedAt = row.createdAt;
    }
    return;
  }

  if (tool === "enter_plan_mode") {
    const reason = nonEmptyString(args.reason);
    if (reason) state.modeReason = reason;
    state.modeEnteredAt = row.createdAt;
    return;
  }

  if (tool === "exit_plan_mode") {
    const plan = nonEmptyString(args.plan);
    if (plan) {
      state.planMarkdown = plan;
      state.planSummary = extractPlanSummaryLine(plan);
      state.planUpdatedAt = row.createdAt;
      state.planSeq = row.seq;
      addMilestone(state, {
        id: `plan:${row.seq}`,
        kind: "plan",
        title: "制定执行方案",
        detail: state.planSummary,
        seq: row.seq,
        createdAt: row.createdAt,
        turnId,
      });
    }
    return;
  }

  if (tool === "read_file") {
    recordSkillPath(state, nonEmptyString(args.Path ?? args.path), row.seq);
    return;
  }

  if (tool === "write_file" || tool === "edit_file") {
    const pathVal = nonEmptyString(args.Path ?? args.path);
    const meta = parseObjectOrJson(args.ArtifactMetadata);
    if (pathVal && meta) {
      const name = basename(pathVal);
      const summary = nonEmptyString(meta.Summary);
      const userFacing = meta.UserFacing === true;
      const requestFeedback = meta.RequestFeedback === true;
      const brainMatch = pathVal.match(BRAIN_REL_RE);
      const rel = brainMatch ? brainMatch[1].replace(/\\/g, "/") : name;
      const kind: ArtifactEntry["kind"] = name.includes("plan") && /\.mdx?$/i.test(name)
        ? "plan"
        : /\.mdx?$/i.test(name)
          ? "markdown"
          : "file";
      state.artifacts.set(name, {
        id: `evt:${name}`,
        kind,
        name,
        relativePath: rel,
        hostPath: pathVal,
        summary,
        userFacing,
        requestFeedback,
        updatedAt: new Date(row.createdAt).toISOString(),
        sizeBytes: null,
        inlineText: typeof args.Content === "string" ? args.Content.slice(0, 64 * 1024) : null,
        seq: row.seq,
      });
      if (state.artifacts.size > MAX_EVENT_ARTIFACTS) {
        const firstKey = state.artifacts.keys().next().value;
        if (firstKey !== undefined) state.artifacts.delete(firstKey);
      }
      if (requestFeedback) {
        state.lastFeedback = {
          name,
          summary,
          hostPath: pathVal,
          relativePath: rel,
          updatedAt: new Date(row.createdAt).toISOString(),
          seq: row.seq,
        };
      }
      if (userFacing) {
        addMilestone(state, {
          id: `artifact:${name}:${row.seq}`,
          kind: "artifact",
          title: `产出 ${name}`,
          detail: summary,
          seq: row.seq,
          createdAt: row.createdAt,
          turnId,
        });
      }
    }
    return;
  }

  if (tool === "schedule") {
    const cron = nonEmptyString(args.CronExpression);
    const duration =
      typeof args.DurationSeconds === "number" && Number.isFinite(args.DurationSeconds)
        ? args.DurationSeconds
        : null;
    const prompt = nonEmptyString(args.Prompt);
    const kind: ScheduleTimerEntry["kind"] = cron ? "cron" : "oneshot";
    const label = cron ? `Cron (${cron})` : duration !== null ? `${duration}s 定时器` : "定时任务";
    const timerStatus: ScheduleTimerEntry["status"] =
      status === "failed" ? "failed" : "active";
    const taskMatch = resultText.match(TASK_ID_RE);
    const taskToken = taskMatch ? taskMatch[0] : nonEmptyString(args.TimerCondition);
    state.timers.set(itemId, {
      id: itemId,
      kind,
      label,
      prompt: prompt ? (prompt.length > 140 ? `${prompt.slice(0, 137)}...` : prompt) : null,
      status: timerStatus,
      detail: taskToken,
      seq: row.seq,
    });
    return;
  }

  if (tool === "manage_task" && isCompleted) {
    const action = nonEmptyString(args.Action);
    const taskId = nonEmptyString(args.TaskId);
    if (action === "kill" && taskId) {
      for (const timer of state.timers.values()) {
        if (
          timer.id === taskId ||
          timer.detail === taskId ||
          (timer.detail &&
            (taskId.endsWith(`/${timer.detail}`) || timer.detail.endsWith(`/${taskId}`)))
        ) {
          timer.status = "completed";
        }
      }
    }
    return;
  }

  if (tool === "bbtools_thread_spawn") {
    const summary = nonEmptyString(args.toolSummary);
    const ids = extractBbThreadIds(resultText);
    for (const cid of ids) {
      const child = upsertChildThread(state, cid);
      child.spawnCount += 1;
      child.lastSummary = summary ?? child.lastSummary;
      child.lastSeq = row.seq;
    }
    return;
  }

  if (
    tool === "bbtools_thread_wait" ||
    tool === "bbtools_thread_get" ||
    tool === "bbtools_thread_outline" ||
    tool === "bbtools_thread_stop" ||
    tool === "bbtools_thread_send"
  ) {
    const tid = nonEmptyString(args.threadId);
    if (!tid) return;
    const child = upsertChildThread(state, tid);
    const summary = nonEmptyString(args.toolSummary);
    if (summary) child.lastSummary = summary;
    child.lastSeq = row.seq;
    if (isCompleted && tool === "bbtools_thread_wait") {
      child.waitCount += 1;
      if (status === "failed" || /timeout|timed?\s*out/i.test(resultText)) {
        child.waitTimeoutCount += 1;
      }
    }
  }
}

export function foldThreadEventRow(
  state: ThreadFoldState,
  row: ThreadEventRow,
): void {
  if (row.seq <= state.lastSeq) return;
  state.lastSeq = row.seq;
  const turnId = extractTurnId(row.scope);
  if (turnId) state.lastTurnId = turnId;
  const data = asRecord(row.data);
  if (!data) return;

  switch (row.type) {
    case "thread/identity": {
      const pid = nonEmptyString(data.providerThreadId);
      if (pid) state.providerThreadId = pid;
      return;
    }
    case "thread/contextWindowUsage/updated": {
      const usage = asRecord(data.contextWindowUsage);
      if (usage) {
        if (typeof usage.usedTokens === "number" && Number.isFinite(usage.usedTokens)) {
          state.contextUsedTokens = Math.max(0, Math.round(usage.usedTokens));
        }
        if (
          typeof usage.modelContextWindow === "number" &&
          Number.isFinite(usage.modelContextWindow)
        ) {
          state.contextWindowTokens = Math.max(0, Math.round(usage.modelContextWindow));
        }
      }
      return;
    }
    case "thread/compacted": {
      state.eventCompactionCount += 1;
      addMilestone(state, {
        id: `compact:${row.seq}`,
        kind: "compaction",
        title: "上下文压缩完成",
        detail: null,
        seq: row.seq,
        createdAt: row.createdAt,
        turnId: extractTurnId(row.scope),
      });
      return;
    }
    case "thread/context/cleared": {
      state.steps = [];
      state.lastFeedback = null;
      return;
    }
    case "turn/input/accepted": {
      state.lastUserInputAt = row.createdAt;
      if (state.lastFeedback && row.seq > state.lastFeedback.seq) {
        state.lastFeedback = null;
      }
      return;
    }
    case "item/started":
    case "item/completed": {
      const item = asRecord(data.item);
      if (item) {
        foldItemIntoState(state, row, item, row.type === "item/completed");
      }
      return;
    }
    case "provider/error": {
      const message = nonEmptyString(data.message);
      addMilestone(state, {
        id: `error:${row.seq}`,
        kind: "retry",
        title: data.willRetry === true ? "API 重试异常" : "运行报错",
        detail: message ? (message.length > 120 ? `${message.slice(0, 117)}...` : message) : null,
        seq: row.seq,
        createdAt: row.createdAt,
        turnId: extractTurnId(row.scope),
      });
      return;
    }
  }
}

interface ThreadMeta {
  providerId: string | null;
  hostId: string | null;
  updatedAt: number | null;
  status: string | null;
}

interface FullFoldResult {
  state: ThreadFoldState;
  degraded: boolean;
}

export function createTelemetryService(options: {
  bb: BbPluginApi;
  providerId: string;
  hostBridge: HostTelemetryBridge | null;
  retryDelaysMs?: readonly number[];
  maxEventPages?: number;
}) {
  const { bb, providerId, hostBridge, retryDelaysMs } = options;
  const maxEventPages = options.maxEventPages ?? MAX_EVENT_PAGES;
  const warnTransient = createRateLimitedWarn(60_000, 200);
  const cursorCache = new BoundedMap<string, ThreadFoldState>(MAX_THREAD_CURSORS);
  const hostCache = new BoundedMap<string, HostLocalCacheEntry>(MAX_THREAD_CURSORS);
  const childMetaCache = new BoundedMap<string, ChildThreadMetaCache>(200);
  const inflightFullTelemetry = new Map<string, Promise<FullFoldResult>>();
  const inflightHostTelemetry = new Map<
    string,
    Promise<{ local: LocalThreadTelemetry | null; reachable: boolean }>
  >();
  const disposeController = new AbortController();

  async function resolveThreadMeta(
    threadId: string,
    signal?: AbortSignal,
  ): Promise<ThreadMeta | null> {
    let detail: any;
    try {
      detail = await retryIdempotentSdkRead(
        () => bb.sdk.threads.get({ threadId, include: "environment", signal }),
        {
          callerSignal: signal,
          disposeSignal: disposeController.signal,
          delaysMs: retryDelaysMs,
        },
      );
    } catch {
      return null;
    }
    const thread = detail?.thread ?? detail;
    if (!thread || typeof thread.providerId !== "string") return null;

    let hostId =
      typeof detail?.environment?.hostId === "string" && detail.environment.hostId.length > 0
        ? detail.environment.hostId
        : null;
    if (!hostId && typeof thread.environmentId === "string" && thread.environmentId.length > 0) {
      try {
        const envDetail: any = await retryIdempotentSdkRead(
          () =>
            bb.sdk.environments.get({
              environmentId: thread.environmentId,
              signal,
            }),
          {
            callerSignal: signal,
            disposeSignal: disposeController.signal,
            delaysMs: retryDelaysMs,
          },
        );
        const envObj = envDetail?.environment ?? envDetail;
        if (typeof envObj?.hostId === "string" && envObj.hostId.length > 0) {
          hostId = envObj.hostId;
        }
      } catch {
        hostId = null;
      }
    }

    return {
      providerId: thread.providerId,
      hostId,
      updatedAt: typeof thread.updatedAt === "number" ? thread.updatedAt : null,
      status: typeof thread.status === "string" ? thread.status : null,
    };
  }

  async function syncFoldStateFull(
    threadId: string,
    foldSignal: AbortSignal,
  ): Promise<FullFoldResult> {
    let state = cursorCache.get(threadId);
    if (!state) {
      state = emptyFoldState();
      cursorCache.set(threadId, state);
    } else {
      cursorCache.touch(threadId);
    }

    let reachedEnd = false;
    for (let page = 0; page < maxEventPages; page += 1) {
      if (foldSignal.aborted) {
        return { state, degraded: true };
      }
      let rows: ThreadEventRow[];
      try {
        rows = await retryIdempotentSdkRead(
          () =>
            bb.sdk.threads.events.list({
              threadId,
              ...(state.lastSeq > 0 ? { afterSeq: String(state.lastSeq) } : {}),
              types: [...EVENT_TYPES_FULL],
              order: "asc",
              limit: EVENT_PAGE_LIMIT,
              signal: foldSignal,
            }),
          {
            disposeSignal: foldSignal,
            delaysMs: retryDelaysMs,
          },
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (isExpectedDisconnectOrAbortError(error, foldSignal)) {
          // Preserve already-folded pages and lastSeq so the next scan resumes from the breakpoint.
          bb.log?.debug?.(
            `syncFoldStateFull degraded for ${threadId} at seq ${state.lastSeq}: ${message}`,
          );
          return { state, degraded: true };
        }
        if (isTransientLoopbackError(error)) {
          warnTransient(`telemetry:fold:${threadId}`, () => {
            bb.log?.warn?.(
              `syncFoldStateFull transient loopback retries exhausted for ${threadId} at seq ${state.lastSeq}: ${message}`,
            );
          });
          return { state, degraded: true };
        }
        throw error;
      }
      if (!rows.length) {
        reachedEnd = true;
        break;
      }
      const prevSeq = state.lastSeq;
      for (const row of rows) {
        foldThreadEventRow(state, row);
      }
      if (state.lastSeq <= prevSeq || rows.length < Number(EVENT_PAGE_LIMIT)) {
        reachedEnd = true;
        break;
      }
    }
    if (reachedEnd) {
      state.fullyScanned = true;
    }
    return { state, degraded: false };
  }

  function getOrStartFullFold(threadId: string): Promise<FullFoldResult> {
    const existing = inflightFullTelemetry.get(threadId);
    if (existing) return existing;
    const promise = syncFoldStateFull(threadId, disposeController.signal).finally(() => {
      if (inflightFullTelemetry.get(threadId) === promise) {
        inflightFullTelemetry.delete(threadId);
      }
    });
    // Prevent unhandled rejection if every waiting caller aborts early before a non-benign error settles.
    promise.catch(() => {});
    inflightFullTelemetry.set(threadId, promise);
    return promise;
  }

  async function syncFoldStateQuick(
    threadId: string,
    signal?: AbortSignal,
  ): Promise<ThreadFoldState> {
    const cached = cursorCache.get(threadId);
    if (cached && cached.fullyScanned) {
      cursorCache.touch(threadId);
      // Only fetch new deltas after lastSeq
      const rows = await bb.sdk.threads.events.list({
        threadId,
        ...(cached.lastSeq > 0 ? { afterSeq: String(cached.lastSeq) } : {}),
        types: [...EVENT_TYPES_QUICK],
        order: "asc",
        limit: SIDEBAR_QUICK_LIMIT,
        signal,
      });
      for (const row of rows) {
        foldThreadEventRow(cached, row);
      }
      return cached;
    }

    const quick = emptyFoldState();
    const rows = await bb.sdk.threads.events.list({
      threadId,
      types: [...EVENT_TYPES_QUICK],
      order: "desc",
      limit: SIDEBAR_QUICK_LIMIT,
      signal,
    });
    rows.sort((a, b) => a.seq - b.seq);
    for (const row of rows) {
      foldThreadEventRow(quick, row);
    }
    return quick;
  }

  async function readHostTelemetryCached(
    providerThreadId: string | null,
    hostId: string | null,
    signal?: AbortSignal,
  ): Promise<{ local: LocalThreadTelemetry | null; reachable: boolean }> {
    if (!hostBridge || !providerThreadId || !hostId) {
      return { local: null, reachable: false };
    }
    const cacheKey = `${hostId}::${providerThreadId}`;
    const cached = hostCache.get(cacheKey);
    const now = Date.now();
    if (cached && now - cached.fetchedAt < HOST_CACHE_TTL_MS) {
      hostCache.touch(cacheKey);
      return { local: cached.data, reachable: true };
    }
    let shared = inflightHostTelemetry.get(cacheKey);
    if (!shared) {
      const fetchedAt = Date.now();
      shared = (async () => {
        try {
          const local = await hostBridge.readThreadLocalTelemetry({
            providerThreadId,
            hostId,
            signal: disposeController.signal,
          });
          if (!disposeController.signal.aborted) {
            hostCache.set(cacheKey, { fetchedAt, data: local });
          }
          return { local, reachable: true };
        } catch {
          return { local: hostCache.get(cacheKey)?.data ?? cached?.data ?? null, reachable: false };
        }
      })().finally(() => {
        if (inflightHostTelemetry.get(cacheKey) === shared) {
          inflightHostTelemetry.delete(cacheKey);
        }
      });
      shared.catch(() => {});
      inflightHostTelemetry.set(cacheKey, shared);
    }
    return raceWithCallerSignal(shared, signal);
  }

  async function hydrateChildThreads(
    entries: BbChildThreadEntry[],
    signal?: AbortSignal,
  ): Promise<BbChildThreadEntry[]> {
    const sorted = [...entries]
      .sort((a, b) => (b.lastSeq ?? 0) - (a.lastSeq ?? 0))
      .slice(0, MAX_CHILD_THREADS_FETCH);
    const now = Date.now();

    await Promise.all(
      sorted.map(async (entry) => {
        const cached = childMetaCache.get(entry.threadId);
        if (cached && now - cached.fetchedAt < CHILD_THREAD_CACHE_TTL_MS) {
          entry.title = cached.title;
          entry.status = cached.status;
          return;
        }
        try {
          const res: any = await bb.sdk.threads.get({
            threadId: entry.threadId,
            signal,
          });
          const t = res?.thread ?? res;
          const title = nonEmptyString(t?.title);
          const status = nonEmptyString(t?.status);
          childMetaCache.set(entry.threadId, { fetchedAt: now, title, status });
          entry.title = title;
          entry.status = status;
        } catch {
          /* ignore unreachable child thread */
        }
      }),
    );

    return sorted;
  }

  function mergeArtifacts(
    fromEvents: Map<string, ArtifactEntry>,
    fromLocal: readonly ArtifactEntry[],
    planMarkdown: string | null,
    planSummary: string | null,
    planUpdatedAt: number | null,
    planSeq: number | null,
  ): ArtifactEntry[] {
    const merged = new Map<string, ArtifactEntry>();

    for (const [name, ev] of fromEvents.entries()) {
      merged.set(name, { ...ev });
    }

    for (const loc of fromLocal) {
      const prev = merged.get(loc.name);
      if (prev) {
        merged.set(loc.name, {
          ...prev,
          kind: loc.kind !== "file" ? loc.kind : prev.kind,
          relativePath: loc.relativePath ?? prev.relativePath,
          hostPath: loc.hostPath ?? prev.hostPath,
          summary: loc.summary ?? prev.summary,
          userFacing: loc.userFacing || prev.userFacing,
          requestFeedback: loc.requestFeedback || prev.requestFeedback,
          updatedAt: loc.updatedAt ?? prev.updatedAt,
          sizeBytes: loc.sizeBytes ?? prev.sizeBytes,
        });
      } else {
        merged.set(loc.name, { ...loc });
      }
    }

    if (planMarkdown && !merged.has("implementation_plan.md")) {
      merged.set("implementation-plan-inline", {
        id: "inline:exit_plan_mode",
        kind: "plan",
        name: "Execution Plan (exit_plan_mode)",
        relativePath: null,
        hostPath: null,
        summary: planSummary,
        userFacing: true,
        requestFeedback: false,
        updatedAt: planUpdatedAt ? new Date(planUpdatedAt).toISOString() : null,
        sizeBytes: Buffer.byteLength(planMarkdown, "utf8"),
        inlineText: planMarkdown,
        seq: planSeq,
      });
    }

    return [...merged.values()].sort((a, b) => {
      if (a.requestFeedback !== b.requestFeedback) return a.requestFeedback ? -1 : 1;
      if (a.userFacing !== b.userFacing) return a.userFacing ? -1 : 1;
      const ta = a.updatedAt ? Date.parse(a.updatedAt) : 0;
      const tb = b.updatedAt ? Date.parse(b.updatedAt) : 0;
      return (Number.isFinite(tb) ? tb : 0) - (Number.isFinite(ta) ? ta : 0);
    });
  }

  function mergeTelemetrySnapshot(args: {
    threadId: string;
    meta: { providerId: string | null; hostId: string | null; updatedAt: number | null; status: string | null };
    state: ThreadFoldState;
    local: LocalThreadTelemetry | null;
    reachable: boolean;
    childThreads: BbChildThreadEntry[];
  }): ThreadTelemetrySnapshot {
    const { threadId, meta, state, local, reachable, childThreads } = args;

    const localSteps = local?.planFallback.steps ?? [];
    const localStepsUpdatedAt = local?.planFallback.stepsUpdatedAt ?? null;
    const preferLocalSteps =
      localSteps.length > 0 &&
      (state.steps.length === 0 ||
        (localStepsUpdatedAt !== null &&
          (state.stepsUpdatedAt === null || localStepsUpdatedAt > state.stepsUpdatedAt + 1000)));
    const rawSteps = preferLocalSteps ? localSteps : state.steps;
    const planSummaryStats = summarizePlanSteps(rawSteps);

    const localPlan = local?.planFallback.planMarkdown ?? null;
    const localPlanUpdatedAt = local?.planFallback.planUpdatedAt ?? null;
    const preferLocalPlan =
      localPlan !== null &&
      (state.planMarkdown === null ||
        (localPlanUpdatedAt !== null &&
          (state.planUpdatedAt === null || localPlanUpdatedAt > state.planUpdatedAt + 1000)));
    const planMarkdown = preferLocalPlan ? localPlan : (state.planMarkdown ?? localPlan);
    const planSummary = extractPlanSummaryLine(planMarkdown);
    const modeReason = state.modeReason ?? local?.planFallback.modeReason ?? null;
    const effectivePlanUpdatedAt =
      (preferLocalSteps ? localStepsUpdatedAt : state.stepsUpdatedAt) ??
      (preferLocalPlan ? localPlanUpdatedAt : state.planUpdatedAt) ??
      null;

    const planSource: "events" | "transcript" | "none" =
      preferLocalSteps ||
      preferLocalPlan ||
      (state.steps.length === 0 && state.planMarkdown === null && state.modeReason === null && Boolean(modeReason))
        ? "transcript"
        : state.steps.length > 0 || state.planMarkdown !== null || state.modeReason !== null
          ? "events"
          : "none";

    const plan =
      planSummaryStats.total > 0 || planMarkdown || modeReason
        ? {
            ...planSummaryStats,
            modeReason,
            modeEnteredAt: state.modeEnteredAt,
            planMarkdown,
            planSummary,
            planUpdatedAt: effectivePlanUpdatedAt,
            planSeq: state.planSeq,
            stepsSeq: state.stepsSeq,
            source: planSource,
          }
        : emptyPlanSnapshot();

    const usage = local ? { ...local.usage } : emptyUsageTelemetry();
    usage.contextUsedTokens = state.contextUsedTokens;
    usage.contextWindowTokens = state.contextWindowTokens;
    usage.compactionCount = Math.max(usage.compactionCount, state.eventCompactionCount);

    // Clear activeRetry if the thread is no longer actively running (e.g., settled/failed/idle)
    if (meta.status !== "active" && meta.status !== "starting") {
      usage.activeRetry = null;
    }

    // Only surface recentCrash when the thread is in error state and crash occurred near thread update
    if (usage.recentCrashAt && meta.status === "error" && meta.updatedAt) {
      const crashMs = Date.parse(usage.recentCrashAt);
      if (!Number.isFinite(crashMs) || Math.abs(meta.updatedAt - crashMs) > 15 * 60 * 1000) {
        usage.recentCrashPath = null;
        usage.recentCrashAt = null;
      }
    } else if (meta.status !== "error") {
      usage.recentCrashPath = null;
      usage.recentCrashAt = null;
    }

    const artifacts = mergeArtifacts(
      state.artifacts,
      local?.artifacts ?? [],
      planMarkdown,
      planSummary,
      state.planUpdatedAt,
      state.planSeq,
    );

    let pendingFeedback: ThreadTelemetrySnapshot["pendingFeedback"] = state.lastFeedback
      ? {
          name: state.lastFeedback.name,
          summary: state.lastFeedback.summary,
          hostPath: state.lastFeedback.hostPath,
          relativePath: state.lastFeedback.relativePath,
          updatedAt: state.lastFeedback.updatedAt,
        }
      : null;

    if (!pendingFeedback) {
      const candidate = artifacts.find((art) => {
        if (!art.requestFeedback) return false;
        if (state.lastUserInputAt === null) return true;
        const artMs = art.updatedAt ? Date.parse(art.updatedAt) : Number.NaN;
        return Number.isFinite(artMs) && artMs > state.lastUserInputAt;
      });
      if (candidate) {
        pendingFeedback = {
          name: candidate.name,
          summary: candidate.summary,
          hostPath: candidate.hostPath,
          relativePath: candidate.relativePath,
          updatedAt: candidate.updatedAt,
        };
      }
    }

    const skills = [...state.skills.values()].sort(
      (a, b) => (a.firstSeq ?? 0) - (b.firstSeq ?? 0),
    );

    const timers = [...state.timers.values()]
      .map((timer) => ({ ...timer }))
      .sort((a, b) => (b.seq ?? 0) - (a.seq ?? 0));
    const localMessages = local?.messages ?? [];
    for (const timer of timers) {
      if (timer.status === "active" && timer.detail) {
        const taskSuffix = timer.detail.includes("/")
          ? timer.detail.split("/").pop()!
          : timer.detail;
        if (
          localMessages.some(
            (msg) =>
              msg.sender === timer.detail ||
              msg.sender.endsWith(`/${taskSuffix}`),
          )
        ) {
          timer.status = "completed";
        }
      }
      if (meta.status !== "active" && meta.status !== "starting") {
        if (timer.kind === "oneshot" && timer.status === "active") {
          timer.status = "completed";
        }
      }
    }

    const milestones = [...state.milestones].sort((a, b) => a.seq - b.seq);
    const parentRunning = meta.status === "active" || meta.status === "starting";
    const subagents = (local?.subagents ?? []).map((sub) => {
      if (
        !parentRunning &&
        !sub.killed &&
        !sub.notFullyIdle &&
        sub.state === "SUBAGENT_STATE_ALIVE"
      ) {
        return { ...sub, state: "IDLE" };
      }
      return { ...sub };
    });

    return {
      threadId,
      providerId: meta.providerId,
      providerThreadId: state.providerThreadId,
      hostId: meta.hostId,
      hostReachable: reachable,
      plan,
      usage,
      artifacts,
      pendingFeedback,
      skills,
      subagents,
      childThreads,
      timers,
      messages: local?.messages ?? [],
      milestones,
      turnModels: usage.model
        ? {
            ...(state.lastTurnId ? { [state.lastTurnId]: usage.model } : {}),
            latest: usage.model,
          }
        : {},
      updatedAt: Date.now(),
    };
  }

  function findCachedHostTelemetry(
    hostId: string | null,
    providerThreadId: string | null,
  ): HostLocalCacheEntry | null {
    if (!providerThreadId) return null;
    if (hostId) {
      return hostCache.get(`${hostId}::${providerThreadId}`) ?? null;
    }
    const suffix = `::${providerThreadId}`;
    for (const [key, entry] of hostCache.entries()) {
      if (key.endsWith(suffix)) return entry;
    }
    return null;
  }

  function buildFallbackSnapshot(
    threadId: string,
    meta: ThreadMeta | null,
    stateOverride?: ThreadFoldState,
  ): ThreadTelemetrySnapshot {
    const cachedState = stateOverride ?? cursorCache.get(threadId);
    if (!cachedState) {
      return emptyThreadTelemetrySnapshot(threadId, meta?.providerId ?? null);
    }
    const cachedHost = findCachedHostTelemetry(meta?.hostId ?? null, cachedState.providerThreadId);
    return mergeTelemetrySnapshot({
      threadId,
      meta: meta ?? {
        providerId,
        hostId: null,
        updatedAt: null,
        status: null,
      },
      state: cachedState,
      local: cachedHost?.data ?? null,
      reachable: cachedHost !== null,
      childThreads: [...cachedState.childThreads.values()],
    });
  }

  return {
    invalidateThread(threadId: string): void {
      // Preserve incremental cursor (`lastSeq`) while expiring cached host telemetry!
      const state = cursorCache.get(threadId);
      if (state?.providerThreadId) {
        for (const key of [...hostCache.keys()]) {
          if (key.endsWith(`::${state.providerThreadId}`)) {
            hostCache.delete(key);
          }
        }
      }
    },

    deleteThread(threadId: string): void {
      this.invalidateThread(threadId);
      cursorCache.delete(threadId);
      inflightFullTelemetry.delete(threadId);
    },

    clear(): void {
      cursorCache.clear();
      hostCache.clear();
      childMetaCache.clear();
      inflightFullTelemetry.clear();
      inflightHostTelemetry.clear();
    },

    dispose(): void {
      if (!disposeController.signal.aborted) {
        disposeController.abort();
      }
      this.clear();
    },

    async getThreadTelemetry(
      threadId: string,
      signal?: AbortSignal,
    ): Promise<ThreadTelemetrySnapshot> {
      let meta: ThreadMeta | null = null;
      try {
        meta = await resolveThreadMeta(threadId, signal);
        if (!meta || meta.providerId !== providerId) {
          if (signal?.aborted) {
            return buildFallbackSnapshot(threadId, meta);
          }
          return emptyThreadTelemetrySnapshot(threadId, meta?.providerId ?? null);
        }

        const { state, degraded } = await raceWithCallerSignal(
          getOrStartFullFold(threadId),
          signal,
        );
        if (degraded) {
          return buildFallbackSnapshot(threadId, meta, state);
        }
        const [{ local, reachable }, childThreads] = await Promise.all([
          readHostTelemetryCached(state.providerThreadId, meta.hostId, signal),
          hydrateChildThreads([...state.childThreads.values()], signal),
        ]);

        return mergeTelemetrySnapshot({
          threadId,
          meta,
          state,
          local,
          reachable,
          childThreads,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (
          isExpectedDisconnectOrAbortError(error, signal) ||
          isExpectedDisconnectOrAbortError(error, disposeController.signal)
        ) {
          bb.log?.debug?.(`getThreadTelemetry degraded for ${threadId}: ${message}`);
          return buildFallbackSnapshot(threadId, meta);
        }
        if (isTransientLoopbackError(error)) {
          warnTransient(`telemetry:get:${threadId}`, () => {
            bb.log?.warn?.(
              `getThreadTelemetry transient loopback retries exhausted for ${threadId}: ${message}`,
            );
          });
          return buildFallbackSnapshot(threadId, meta);
        }
        throw error;
      }
    },

    async listThreadsBadgeTelemetry(
      keys: readonly string[],
      signal?: AbortSignal,
    ): Promise<Record<string, ThreadBadgeSummary>> {
      const unique = [...new Set(keys)].slice(0, 200);
      const out: Record<string, ThreadBadgeSummary> = {};
      const CONCURRENCY = 4;

      for (let i = 0; i < unique.length; i += CONCURRENCY) {
        if (signal?.aborted) break;
        const batch = unique.slice(i, i + CONCURRENCY);
        await Promise.all(
          batch.map(async (threadId) => {
            try {
              const meta = await resolveThreadMeta(threadId, signal);
              if (!meta || meta.providerId !== providerId) return;
              const state = await syncFoldStateQuick(threadId, signal);
              const { local } = await readHostTelemetryCached(
                state.providerThreadId,
                meta.hostId,
                signal,
              );
              const snap = mergeTelemetrySnapshot({
                threadId,
                meta,
                state,
                local,
                reachable: local !== null,
                childThreads: [...state.childThreads.values()],
              });
              out[threadId] = toThreadBadgeSummary(snap);
            } catch {
              /* isolate single thread badge failure */
            }
          }),
        );
      }

      return out;
    },

    async getArtifactPreview(
      args: { threadId: string; relativePath: string; mode: "text" | "image" },
      signal?: AbortSignal,
    ): Promise<ArtifactPreviewResult> {
      const fail = (error: string): ArtifactPreviewResult => ({
        ok: false,
        mode: args.mode,
        relativePath: args.relativePath,
        hostPath: null,
        content: null,
        mimeType: null,
        truncated: false,
        error,
      });

      const meta = await resolveThreadMeta(args.threadId, signal);
      if (!meta || meta.providerId !== providerId || !meta.hostId || !hostBridge) {
        return fail("Thread host is unavailable.");
      }

      const cached = cursorCache.get(args.threadId);
      let providerThreadId = cached?.providerThreadId ?? null;
      if (!providerThreadId) {
        try {
          const identityEvents = await retryIdempotentSdkRead(
            () =>
              bb.sdk.threads.events.list({
                threadId: args.threadId,
                types: ["thread/identity"],
                order: "desc",
                limit: "1",
                signal,
              }),
            {
              callerSignal: signal,
              disposeSignal: disposeController.signal,
              delaysMs: retryDelaysMs,
            },
          );
          const firstData = asRecord(identityEvents[0]?.data);
          providerThreadId = nonEmptyString(firstData?.providerThreadId);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (
            isExpectedDisconnectOrAbortError(error, signal) ||
            isExpectedDisconnectOrAbortError(error, disposeController.signal)
          ) {
            bb.log?.debug?.(
              `getArtifactPreview events lookup degraded for ${args.threadId}: ${message}`,
            );
            return fail("Thread events temporarily unavailable.");
          }
          if (isTransientLoopbackError(error)) {
            warnTransient(`telemetry:preview:${args.threadId}`, () => {
              bb.log?.warn?.(
                `getArtifactPreview transient loopback retries exhausted for ${args.threadId}: ${message}`,
              );
            });
            return fail("Thread events temporarily unavailable.");
          }
          throw error;
        }
      }

      if (!providerThreadId) {
        return fail("Antigravity session identity not found.");
      }

      try {
        return await hostBridge.readThreadArtifactPreview({
          providerThreadId,
          hostId: meta.hostId,
          relativePath: args.relativePath,
          mode: args.mode,
          signal,
        });
      } catch (error) {
        return fail(
          error instanceof Error ? error.message : "Failed to read artifact preview.",
        );
      }
    },
  };
}
