import {
  closeSync,
  existsSync,
  fstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, extname, join, sep } from "node:path";
import { resolveAgyAppDataDir, type SqliteDatabaseClass } from "./agy-paths.ts";
import { resolveAntigravityProfileArgs } from "./cli.ts";
import { BoundedMap } from "./runtime-primitives.ts";
import {
  emptyLocalThreadTelemetry,
  emptyUsageTelemetry,
  parsePlanStepsInput,
  type ActiveRetryRecord,
  type AgentMessageEntry,
  type ArtifactEntry,
  type ArtifactPreviewResult,
  type CacheDropRecord,
  type CompactionCheckpointRecord,
  type LocalThreadTelemetry,
  type NativeSubagentEntry,
  type PlanStep,
} from "./telemetry-contract.ts";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_CRASH_RELATIVE_PATTERN = /^crashes\/crash_[A-Za-z0-9_.-]+\.log$/;
const TRANSCRIPT_CACHE_MAX_ENTRIES = 64;
const TRANSCRIPT_CHUNK_BYTES = 256 * 1024;
const TRANSCRIPT_MAX_SCAN_BYTES_PER_CALL = 32 * 1024 * 1024;
const MAX_LINE_BYTES = 2 * 1024 * 1024;
const MAX_TEXT_PREVIEW_BYTES = 512 * 1024;
const MAX_IMAGE_PREVIEW_BYTES = 5 * 1024 * 1024;
const MAX_SUBAGENTS = 40;
const MAX_MESSAGES = 30;
const MAX_STEP_OUTPUTS = 30;
const MAX_CHECKPOINTS = 30;
const MAX_CACHE_DROPS = 20;
const CACHE_DROP_THRESHOLD_PREV = 30_000;
const CACHE_DROP_RATIO = 0.3;

export interface ReadThreadLocalTelemetryOptions {
  appDataDir?: string;
  env?: NodeJS.ProcessEnv;
  home?: string;
  readSqliteSummaries?: boolean;
}

interface TranscriptScanState {
  ino: number;
  offset: number;
  partialLine: string;
  mtimeMs: number;
  model: string | null;
  stepsCount: number;
  lastInputTokens: number;
  lastCacheReadTokens: number;
  lastOutputTokens: number;
  totalInputTokens: number;
  totalCacheReadTokens: number;
  totalOutputTokens: number;
  prevStepCacheRead: number;
  compactionCount: number;
  checkpoints: CompactionCheckpointRecord[];
  cacheDrops: CacheDropRecord[];
  activeRetry: ActiveRetryRecord | null;
  retryCount: number;
  planSteps: PlanStep[];
  stepsUpdatedAt: number | null;
  modeReason: string | null;
  planMarkdown: string | null;
  planUpdatedAt: number | null;
  requestFeedbackByPath: Map<string, { summary: string | null; requestFeedback: boolean; userFacing: boolean }>;
}

const transcriptCache = new BoundedMap<string, TranscriptScanState>(
  TRANSCRIPT_CACHE_MAX_ENTRIES,
);

let sqliteClassPromise: Promise<SqliteDatabaseClass | null> | undefined;

async function getSqliteDatabaseClass(): Promise<SqliteDatabaseClass | null> {
  if (sqliteClassPromise === undefined) {
    sqliteClassPromise = import("node:sqlite")
      .then((mod) => (mod.DatabaseSync as unknown as SqliteDatabaseClass) ?? null)
      .catch(() => null);
  }
  return sqliteClassPromise;
}

export function resolveTelemetryAppDataDir(
  options?: Pick<ReadThreadLocalTelemetryOptions, "appDataDir" | "env" | "home">,
): string {
  if (options?.appDataDir) return options.appDataDir;
  const env = options?.env ?? process.env;
  return resolveAgyAppDataDir(
    resolveAntigravityProfileArgs(env),
    options?.home ?? homedir(),
  );
}

function emptyTranscriptScanState(ino: number, mtimeMs: number): TranscriptScanState {
  return {
    ino,
    offset: 0,
    partialLine: "",
    mtimeMs,
    model: null,
    stepsCount: 0,
    lastInputTokens: 0,
    lastCacheReadTokens: 0,
    lastOutputTokens: 0,
    totalInputTokens: 0,
    totalCacheReadTokens: 0,
    totalOutputTokens: 0,
    prevStepCacheRead: 0,
    compactionCount: 0,
    checkpoints: [],
    cacheDrops: [],
    activeRetry: null,
    retryCount: 0,
    planSteps: [],
    stepsUpdatedAt: null,
    modeReason: null,
    planMarkdown: null,
    planUpdatedAt: null,
    requestFeedbackByPath: new Map(),
  };
}

function nonNegativeInt(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return 0;
  return Math.round(value);
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function parseJsonObjectSafe(raw: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function parseMaybeJsonObject(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  if (typeof value === "string") {
    return parseJsonObjectSafe(value);
  }
  return null;
}

function unquoteJsonString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed === "string") return nonEmptyString(parsed);
    } catch {
      /* fallback to raw trimmed string */
    }
  }
  return trimmed;
}

function pushCapped<T>(arr: T[], item: T, limit: number): void {
  arr.push(item);
  if (arr.length > limit) {
    arr.splice(0, arr.length - limit);
  }
}

function consumeTranscriptLine(state: TranscriptScanState, rawLine: string): void {
  if (!rawLine || rawLine.length > MAX_LINE_BYTES) return;
  const entry = parseJsonObjectSafe(rawLine);
  if (!entry) return;
  const type = typeof entry.type === "string" ? entry.type : null;
  const stepIndex = nonNegativeInt(entry.step_index);
  const createdAt = nonEmptyString(entry.created_at);

  if (type === "PLANNER_RESPONSE") {
    state.activeRetry = null;
    const model = nonEmptyString(entry.model);
    if (model) state.model = model;

    const inputTokens = nonNegativeInt(entry.input_tokens);
    const cacheReadTokens = nonNegativeInt(entry.cache_read_tokens);
    const outputTokens = nonNegativeInt(entry.output_tokens);
    if (inputTokens > 0 || cacheReadTokens > 0 || outputTokens > 0) {
      if (
        state.prevStepCacheRead >= CACHE_DROP_THRESHOLD_PREV &&
        cacheReadTokens < state.prevStepCacheRead * CACHE_DROP_RATIO &&
        inputTokens > 0
      ) {
        pushCapped(
          state.cacheDrops,
          {
            stepIndex,
            prevCacheRead: state.prevStepCacheRead,
            nextCacheRead: cacheReadTokens,
            nextInput: inputTokens,
            createdAt,
          },
          MAX_CACHE_DROPS,
        );
      }
      state.prevStepCacheRead = cacheReadTokens;
      state.stepsCount += 1;
      state.lastInputTokens = inputTokens;
      state.lastCacheReadTokens = cacheReadTokens;
      state.lastOutputTokens = outputTokens;
      state.totalInputTokens += inputTokens;
      state.totalCacheReadTokens += cacheReadTokens;
      state.totalOutputTokens += outputTokens;
    }

    const toolCalls = Array.isArray(entry.tool_calls) ? entry.tool_calls : [];
    for (const tcRaw of toolCalls) {
      if (!tcRaw || typeof tcRaw !== "object" || Array.isArray(tcRaw)) continue;
      const tc = tcRaw as Record<string, unknown>;
      const name = nonEmptyString(tc.name ?? tc.tool_name);
      const args = parseMaybeJsonObject(tc.args ?? tc.arguments);
      if (!name || !args) continue;

      const parsedTs = createdAt ? Date.parse(createdAt) : Number.NaN;
      const eventMs = Number.isFinite(parsedTs) ? parsedTs : null;

      if (name === "update_steps") {
        const parsedSteps = parsePlanStepsInput(args.steps);
        if (parsedSteps.length > 0) {
          state.planSteps = parsedSteps;
          if (eventMs !== null) state.stepsUpdatedAt = eventMs;
        }
      } else if (name === "enter_plan_mode") {
        const reason = unquoteJsonString(args.reason);
        if (reason) state.modeReason = reason;
      } else if (name === "exit_plan_mode") {
        const plan = unquoteJsonString(args.plan);
        if (plan) {
          state.planMarkdown = plan;
          if (eventMs !== null) state.planUpdatedAt = eventMs;
        }
      } else if (name === "write_file" || name === "edit_file") {
        const meta = parseMaybeJsonObject(args.ArtifactMetadata);
        const pathVal = unquoteJsonString(args.Path);
        if (meta && pathVal) {
          const fileName = basename(pathVal);
          state.requestFeedbackByPath.set(fileName, {
            summary: nonEmptyString(meta.Summary),
            requestFeedback: meta.RequestFeedback === true,
            userFacing: meta.UserFacing === true,
          });
        }
      }
    }
    return;
  }

  if (type === "CHECKPOINT") {
    state.activeRetry = null;
    if (entry.status !== undefined && entry.status !== "DONE") return;
    state.compactionCount += 1;
    const before =
      nonNegativeInt(entry.input_tokens) + nonNegativeInt(entry.cache_read_tokens);
    const out = nonNegativeInt(entry.output_tokens);
    pushCapped(
      state.checkpoints,
      {
        stepIndex,
        beforeTokens: before > 0 ? before : null,
        outputTokens: out > 0 ? out : null,
        createdAt,
      },
      MAX_CHECKPOINTS,
    );
    return;
  }

  if (type === "ERROR_MESSAGE") {
    const errText = nonEmptyString(entry.error);
    if (!errText) return;
    const attemptMatch = errText.match(/attempt\s+(\d+)/i);
    const attempt = attemptMatch ? Math.max(1, Number.parseInt(attemptMatch[1], 10)) : 1;
    state.retryCount += 1;
    state.activeRetry = {
      attempt,
      error: errText.length > 220 ? `${errText.slice(0, 217)}...` : errText,
      createdAt,
      stepIndex,
    };
    return;
  }

  if (type === "USER_INPUT") {
    state.activeRetry = null;
  }
}

function scanTranscriptIncremental(
  cacheKey: string,
  transcriptPath: string,
): TranscriptScanState | null {
  if (!existsSync(transcriptPath)) return null;
  let fd: number | null = null;
  try {
    fd = openSync(transcriptPath, "r");
    const stat = fstatSync(fd);
    let state = transcriptCache.get(cacheKey);
    if (!state || state.ino !== stat.ino || stat.size < state.offset) {
      state = emptyTranscriptScanState(stat.ino, stat.mtimeMs);
      transcriptCache.set(cacheKey, state);
    } else {
      state.mtimeMs = stat.mtimeMs;
      transcriptCache.touch(cacheKey);
    }

    if (stat.size === state.offset) {
      return state;
    }

    let remaining = Math.min(
      stat.size - state.offset,
      TRANSCRIPT_MAX_SCAN_BYTES_PER_CALL,
    );
    const buf = Buffer.allocUnsafe(Math.min(TRANSCRIPT_CHUNK_BYTES, remaining));

    while (remaining > 0) {
      const toRead = Math.min(buf.length, remaining);
      const bytesRead = readSync(fd, buf, 0, toRead, state.offset);
      if (bytesRead <= 0) break;
      state.offset += bytesRead;
      remaining -= bytesRead;

      const chunkText = state.partialLine + buf.subarray(0, bytesRead).toString("utf8");
      const lines = chunkText.split(/\r?\n/);
      state.partialLine = lines.pop() ?? "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed) consumeTranscriptLine(state, trimmed);
      }
    }

    if (state.offset === stat.size && state.partialLine.trim()) {
      const maybeComplete = state.partialLine.trim();
      if (maybeComplete.endsWith("}")) {
        consumeTranscriptLine(state, maybeComplete);
        state.partialLine = "";
      }
    }

    return state;
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }
}

function readSmallJsonObject(filePath: string, maxBytes = 512 * 1024): Record<string, unknown> | null {
  try {
    const stat = statSync(filePath);
    if (!stat.isFile() || stat.size === 0 || stat.size > maxBytes) return null;
    return parseJsonObjectSafe(readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

function scanBrainArtifacts(
  brainDir: string,
  feedbackMap: Map<string, { summary: string | null; requestFeedback: boolean; userFacing: boolean }>,
): ArtifactEntry[] {
  const entries: ArtifactEntry[] = [];
  let dirEntries: string[];
  try {
    dirEntries = readdirSync(brainDir);
  } catch {
    return entries;
  }

  const entrySet = new Set(dirEntries);
  for (const name of dirEntries) {
    if (name.startsWith(".") || name.endsWith(".metadata.json")) continue;
    const fullPath = join(brainDir, name);
    let st;
    try {
      st = statSync(fullPath);
    } catch {
      continue;
    }
    if (!st.isFile()) continue;

    const ext = extname(name).toLowerCase();
    const isImage = ext === ".png" || ext === ".jpg" || ext === ".jpeg" || ext === ".webp" || ext === ".gif";
    const isMarkdown = ext === ".md" || ext === ".mdx";
    const metaName = `${name}.metadata.json`;
    const meta = entrySet.has(metaName) ? readSmallJsonObject(join(brainDir, metaName)) : null;
    const fb = feedbackMap.get(name);
    const userFacing =
      meta?.userFacing === true ||
      fb?.userFacing === true ||
      name === "implementation_plan.md" ||
      name === "walkthrough.md";
    const summary = nonEmptyString(meta?.summary) ?? fb?.summary ?? null;
    const updatedAt = nonEmptyString(meta?.updatedAt) ?? st.mtime.toISOString();
    const kind: ArtifactEntry["kind"] = isImage
      ? "image"
      : name.includes("plan") && isMarkdown
        ? "plan"
        : isMarkdown
          ? "markdown"
          : "file";

    entries.push({
      id: `local:${name}`,
      kind,
      name,
      relativePath: name,
      hostPath: fullPath,
      summary,
      userFacing,
      requestFeedback: fb?.requestFeedback === true,
      updatedAt,
      sizeBytes: st.size,
      inlineText: null,
      seq: null,
    });
  }

  const stepsDir = join(brainDir, ".system_generated", "steps");
  if (existsSync(stepsDir)) {
    try {
      const stepDirs = readdirSync(stepsDir)
        .filter((d) => /^\d+$/.test(d))
        .sort((a, b) => Number.parseInt(b, 10) - Number.parseInt(a, 10))
        .slice(0, MAX_STEP_OUTPUTS);
      for (const stepDir of stepDirs) {
        const outPath = join(stepsDir, stepDir, "output.txt");
        try {
          const st = statSync(outPath);
          if (!st.isFile()) continue;
          entries.push({
            id: `step-output:${stepDir}`,
            kind: "step-output",
            name: `step-${stepDir}/output.txt`,
            relativePath: `.system_generated/steps/${stepDir}/output.txt`,
            hostPath: outPath,
            summary: null,
            userFacing: false,
            requestFeedback: false,
            updatedAt: st.mtime.toISOString(),
            sizeBytes: st.size,
            inlineText: null,
            seq: null,
          });
        } catch {
          continue;
        }
      }
    } catch {
      /* ignore */
    }
  }

  entries.sort((a, b) => {
    if (a.userFacing !== b.userFacing) return a.userFacing ? -1 : 1;
    const ta = a.updatedAt ? Date.parse(a.updatedAt) : 0;
    const tb = b.updatedAt ? Date.parse(b.updatedAt) : 0;
    return (Number.isFinite(tb) ? tb : 0) - (Number.isFinite(ta) ? ta : 0);
  });
  return entries;
}

function scanSubagentFiles(brainDir: string): NativeSubagentEntry[] {
  const dir = join(brainDir, ".system_generated", "subagents");
  if (!existsSync(dir)) return [];
  const results: NativeSubagentEntry[] = [];
  let files: string[];
  try {
    files = readdirSync(dir).filter((f) => f.endsWith(".json")).slice(0, MAX_SUBAGENTS);
  } catch {
    return results;
  }

  for (const file of files) {
    const obj = readSmallJsonObject(join(dir, file));
    if (!obj) continue;
    const conversationId = nonEmptyString(obj.conversationId) ?? basename(file, ".json");
    const desc =
      obj.subagentDescriptor && typeof obj.subagentDescriptor === "object"
        ? (obj.subagentDescriptor as Record<string, unknown>)
        : null;
    const workspaceUris = Array.isArray(obj.workspaceUris)
      ? obj.workspaceUris.filter((u): u is string => typeof u === "string")
      : [];
    const spawnStepIndex =
      typeof obj.spawnStepIndex === "number" && Number.isInteger(obj.spawnStepIndex)
        ? obj.spawnStepIndex
        : null;

    const state = nonEmptyString(obj.state) ?? "UNKNOWN";
    results.push({
      conversationId,
      typeName: nonEmptyString(desc?.typeName),
      role: nonEmptyString(desc?.role),
      state,
      spawnStepIndex,
      title: null,
      stepCount: null,
      workspaceUris,
      notFullyIdle: false,
      killed: state === "SUBAGENT_STATE_KILLED" || state === "KILLED",
    });
  }
  return results;
}

async function enrichSubagentsFromSqlite(
  appDataDir: string,
  parentId: string,
  existing: NativeSubagentEntry[],
): Promise<NativeSubagentEntry[]> {
  const dbPath = join(appDataDir, "conversation_summaries.db");
  if (!existsSync(dbPath)) return existing;
  const Database = await getSqliteDatabaseClass();
  if (!Database) return existing;

  let db;
  try {
    db = new Database(dbPath, { readOnly: true });
    const rows = db
      .prepare(
        "SELECT conversation_id, title, step_count, not_fully_idle, killed, agent_name FROM conversation_summaries WHERE parent_conversation_id = ? LIMIT ?",
      )
      .all(parentId, MAX_SUBAGENTS);

    const byId = new Map<string, NativeSubagentEntry>();
    for (const item of existing) byId.set(item.conversationId, { ...item });

    for (const row of rows) {
      const cid = nonEmptyString(row?.conversation_id);
      if (!cid) continue;
      const prev = byId.get(cid);
      const stepCount =
        typeof row.step_count === "number" && Number.isFinite(row.step_count)
          ? Math.max(0, Math.round(row.step_count))
          : null;
      const notFullyIdle = row.not_fully_idle === 1 || row.not_fully_idle === true;
      const killed = row.killed === 1 || row.killed === true;
      const title = nonEmptyString(row.title);

      if (prev) {
        const isKilled =
          killed || prev.state === "SUBAGENT_STATE_KILLED" || prev.state === "KILLED";
        prev.title = prev.title ?? title;
        prev.stepCount = stepCount;
        prev.notFullyIdle = notFullyIdle;
        prev.killed = isKilled;
        prev.state = isKilled ? "KILLED" : notFullyIdle ? "SUBAGENT_STATE_ALIVE" : "IDLE";
      } else {
        byId.set(cid, {
          conversationId: cid,
          typeName: nonEmptyString(row.agent_name),
          role: title,
          state: killed ? "KILLED" : notFullyIdle ? "SUBAGENT_STATE_ALIVE" : "IDLE",
          spawnStepIndex: null,
          title,
          stepCount,
          workspaceUris: [],
          notFullyIdle,
          killed,
        });
      }
    }
    return [...byId.values()];
  } catch {
    return existing;
  } finally {
    try {
      db?.close();
    } catch {
      /* ignore */
    }
  }
}

function scanMessagesDir(brainDir: string): AgentMessageEntry[] {
  const dir = join(brainDir, ".system_generated", "messages");
  if (!existsSync(dir)) return [];
  const entries: AgentMessageEntry[] = [];
  let files: string[];
  try {
    files = readdirSync(dir).filter((f) => f.endsWith(".json"));
  } catch {
    return entries;
  }

  for (const file of files) {
    const obj = readSmallJsonObject(join(dir, file));
    if (!obj) continue;
    const id = nonEmptyString(obj.id) ?? basename(file, ".json");
    const sender = nonEmptyString(obj.sender) ?? "unknown";
    const renderDetails =
      obj.renderDetails && typeof obj.renderDetails === "object"
        ? (obj.renderDetails as Record<string, unknown>)
        : null;
    const title = nonEmptyString(renderDetails?.messageTitle);
    const content = typeof obj.content === "string" ? obj.content.trim() : "";
    const preview =
      content.length > 260 ? `${content.slice(0, 257)}...` : content;

    entries.push({
      id,
      sender,
      title,
      preview,
      timestamp: nonEmptyString(obj.timestamp),
      priority: nonEmptyString(obj.priority),
    });
  }

  entries.sort((a, b) => {
    const ta = a.timestamp ? Date.parse(a.timestamp) : 0;
    const tb = b.timestamp ? Date.parse(b.timestamp) : 0;
    return (Number.isFinite(tb) ? tb : 0) - (Number.isFinite(ta) ? ta : 0);
  });

  return entries.slice(0, MAX_MESSAGES);
}

function findRecentCrash(appDataDir: string): { path: string; at: string } | null {
  const crashesDir = join(appDataDir, "crashes");
  if (!existsSync(crashesDir)) return null;
  try {
    let latest: { path: string; mtimeMs: number } | null = null;
    for (const file of readdirSync(crashesDir)) {
      if (!file.startsWith("crash_") || !file.endsWith(".log")) continue;
      const full = join(crashesDir, file);
      const st = statSync(full);
      if (!st.isFile()) continue;
      if (!latest || st.mtimeMs > latest.mtimeMs) {
        latest = { path: `crashes/${file}`, mtimeMs: st.mtimeMs };
      }
    }
    if (!latest) return null;
    return { path: latest.path, at: new Date(latest.mtimeMs).toISOString() };
  } catch {
    return null;
  }
}

export async function readThreadLocalTelemetry(
  providerThreadId: string,
  options?: ReadThreadLocalTelemetryOptions,
): Promise<LocalThreadTelemetry> {
  const trimmedId = providerThreadId.trim();
  if (!UUID_PATTERN.test(trimmedId)) {
    return emptyLocalThreadTelemetry(null);
  }

  const appDataDir = resolveTelemetryAppDataDir(options);
  const brainDir = join(appDataDir, "brain", trimmedId);
  if (!existsSync(brainDir)) {
    return emptyLocalThreadTelemetry(trimmedId);
  }

  const transcriptPath = join(brainDir, ".system_generated", "logs", "transcript.jsonl");
  const scan = scanTranscriptIncremental(
    `${appDataDir}::${trimmedId}`,
    transcriptPath,
  );

  const usage = emptyUsageTelemetry();
  if (scan) {
    usage.model = scan.model;
    usage.stepsCount = scan.stepsCount;
    usage.lastInputTokens = scan.lastInputTokens;
    usage.lastCacheReadTokens = scan.lastCacheReadTokens;
    usage.lastOutputTokens = scan.lastOutputTokens;
    usage.totalInputTokens = scan.totalInputTokens;
    usage.totalCacheReadTokens = scan.totalCacheReadTokens;
    usage.totalOutputTokens = scan.totalOutputTokens;

    const lastDenom = scan.lastInputTokens + scan.lastCacheReadTokens;
    usage.lastCacheHitRate = lastDenom > 0 ? scan.lastCacheReadTokens / lastDenom : null;
    const totalDenom = scan.totalInputTokens + scan.totalCacheReadTokens;
    usage.overallCacheHitRate =
      totalDenom > 0 ? scan.totalCacheReadTokens / totalDenom : null;

    usage.compactionCount = scan.compactionCount;
    usage.checkpoints = [...scan.checkpoints];
    usage.cacheDrops = [...scan.cacheDrops];
    usage.activeRetry = scan.activeRetry;
    usage.retryCount = scan.retryCount;
  }

  const recentCrash = findRecentCrash(appDataDir);
  if (recentCrash) {
    usage.recentCrashPath = recentCrash.path;
    usage.recentCrashAt = recentCrash.at;
  }

  const feedbackMap = scan?.requestFeedbackByPath ?? new Map();
  const artifacts = scanBrainArtifacts(brainDir, feedbackMap);
  const rawSubagents = scanSubagentFiles(brainDir);
  const subagents =
    options?.readSqliteSummaries !== false
      ? await enrichSubagentsFromSqlite(appDataDir, trimmedId, rawSubagents)
      : rawSubagents;
  const messages = scanMessagesDir(brainDir);

  return {
    exists: true,
    providerThreadId: trimmedId,
    planFallback: {
      steps: scan ? [...scan.planSteps] : [],
      stepsUpdatedAt: scan?.stepsUpdatedAt ?? null,
      modeReason: scan?.modeReason ?? null,
      planMarkdown: scan?.planMarkdown ?? null,
      planUpdatedAt: scan?.planUpdatedAt ?? null,
    },
    usage,
    artifacts,
    subagents,
    messages,
    transcriptMtimeMs: scan?.mtimeMs ?? null,
  };
}

function imageMimeFromExtension(ext: string): string | null {
  switch (ext) {
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".webp":
      return "image/webp";
    case ".gif":
      return "image/gif";
    default:
      return null;
  }
}

export function readThreadArtifactPreview(
  providerThreadId: string,
  relativePath: string,
  mode: "text" | "image",
  options?: Pick<ReadThreadLocalTelemetryOptions, "appDataDir" | "env" | "home">,
): ArtifactPreviewResult {
  const baseFail = (error: string): ArtifactPreviewResult => ({
    ok: false,
    mode,
    relativePath,
    hostPath: null,
    content: null,
    mimeType: null,
    truncated: false,
    error,
  });

  const trimmedId = providerThreadId.trim();
  if (!UUID_PATTERN.test(trimmedId)) {
    return baseFail("Invalid session id.");
  }

  const cleanRel = relativePath.trim().replace(/\\/g, "/");
  if (!cleanRel || cleanRel.startsWith("/") || cleanRel.includes("\0")) {
    return baseFail("Invalid relative path.");
  }

  const appDataDir = resolveTelemetryAppDataDir(options);
  let allowedRootReal: string;
  let targetPath: string;
  if (SAFE_CRASH_RELATIVE_PATTERN.test(cleanRel) && mode === "text") {
    try {
      allowedRootReal = realpathSync(join(appDataDir, "crashes"));
      targetPath = realpathSync(join(appDataDir, cleanRel));
    } catch {
      return baseFail("Crash log not found.");
    }
  } else {
    const brainDir = join(appDataDir, "brain", trimmedId);
    try {
      allowedRootReal = realpathSync(brainDir);
      targetPath = realpathSync(join(brainDir, cleanRel));
    } catch {
      return baseFail("Artifact file not found.");
    }
  }

  if (
    targetPath !== allowedRootReal &&
    !targetPath.startsWith(`${allowedRootReal}${sep}`)
  ) {
    return baseFail("Path escapes allowed session directory.");
  }

  let st;
  try {
    st = statSync(targetPath);
  } catch {
    return baseFail("Unable to stat target file.");
  }
  if (!st.isFile()) {
    return baseFail("Target is not a regular file.");
  }

  if (mode === "image") {
    const mime = imageMimeFromExtension(extname(targetPath).toLowerCase());
    if (!mime) {
      return baseFail("Unsupported image extension.");
    }
    if (st.size > MAX_IMAGE_PREVIEW_BYTES) {
      return baseFail("Image exceeds preview size limit (5 MB).");
    }
    try {
      const base64 = readFileSync(targetPath).toString("base64");
      return {
        ok: true,
        mode: "image",
        relativePath: cleanRel,
        hostPath: targetPath,
        content: `data:${mime};base64,${base64}`,
        mimeType: mime,
        truncated: false,
        error: null,
      };
    } catch (error) {
      return baseFail(error instanceof Error ? error.message : "Failed to read image.");
    }
  }

  let fd: number | null = null;
  try {
    fd = openSync(targetPath, "r");
    const bytesToRead = Math.min(st.size, MAX_TEXT_PREVIEW_BYTES);
    const buf = Buffer.allocUnsafe(bytesToRead);
    const read = readSync(fd, buf, 0, bytesToRead, 0);
    return {
      ok: true,
      mode: "text",
      relativePath: cleanRel,
      hostPath: targetPath,
      content: buf.subarray(0, read).toString("utf8"),
      mimeType: "text/plain",
      truncated: st.size > MAX_TEXT_PREVIEW_BYTES,
      error: null,
    };
  } catch (error) {
    return baseFail(error instanceof Error ? error.message : "Failed to read file.");
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }
}

export function clearTelemetryLocalCache(): void {
  transcriptCache.clear();
}
