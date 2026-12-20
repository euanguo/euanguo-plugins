import { closeSync, mkdirSync, openSync, readdirSync, statSync, unlinkSync, writeSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { sha256Hex } from "../support/hash.ts";
import { executeOpenSpecOp } from "../openspec/index.ts";
import { appendBounded, runShellCommand } from "./shell-run.ts";

/**
 * In-process host jobs for work that outlives one RPC.
 *
 * A 30-minute jumbo build cannot hold an RPC open, so `host_job` keeps the
 * child process, a bounded output ring buffer, and progress signals on the
 * host worker. Cancel and dispose kill the whole process group; finished jobs
 * are pruned so a long daemon session cannot grow without bound.
 */

const MAX_JOBS = 64;
const MAX_OUTPUT_TAIL = 200_000;
const MAX_JOB_LOGS = 40;
const MAX_JOB_LOG_BYTES = 10 * 1024 * 1024;
const PROGRESS_THROTTLE_MS = 250;
const DEFAULT_JOB_TIMEOUT_SEC = 60 * 60;
const MAX_JOB_TIMEOUT_SEC = 6 * 60 * 60;

export type HostJobStatusValue =
  | "running"
  | "succeeded"
  | "failed"
  | "cancelled";

export interface HostJobProgressEvent {
  readonly jobId: string;
  readonly runId: string;
  readonly nodeExecId: string;
  readonly phase: "started" | "output" | "finished";
  readonly at: number;
  readonly outputTail?: string;
  readonly exitCode?: number | null;
}

export interface HostJobStartInput {
  readonly repoPath: string;
  readonly runId: string;
  readonly nodeExecId: string;
  readonly kind: "project_gates" | "openspec" | "custom";
  readonly payload: Readonly<Record<string, unknown>>;
}

export interface HostJobStartOptions {
  readonly onProgress?: (event: HostJobProgressEvent) => void;
  readonly now?: () => number;
  readonly hostDataDir?: string;
}

export interface HostJobSnapshot {
  readonly jobId: string;
  readonly status: HostJobStatusValue;
  readonly progressPct?: number;
  readonly exitCode: number | null;
  readonly outputTail: string;
  readonly logPath?: string;
  readonly startedAt: number;
  readonly finishedAt?: number;
}

interface JobState {
  readonly jobId: string;
  readonly runId: string;
  readonly nodeExecId: string;
  readonly repoPath: string;
  readonly commands: readonly string[];
  readonly timeoutSec: number;
  readonly openspec?: {
    readonly op: "validate" | "archive";
    readonly changeId: string;
    readonly hostDataDir: string;
  };
  readonly controller: AbortController;
  readonly startedAt: number;
  status: HostJobStatusValue;
  finishedAt: number | null;
  exitCode: number | null;
  progressPct: number | null;
  outputTail: string;
  readonly logPath: string | null;
  readonly logWriter: ReturnType<typeof openJobLog>;
}

const jobs = new Map<string, JobState>();

function parseCommands(payload: Readonly<Record<string, unknown>>): string[] {
  const raw = Reflect.get(payload, "commands");
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error("INVALID_JOB_PAYLOAD: commands must be a non-empty array");
  }
  const commands: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") {
      throw new Error("INVALID_JOB_PAYLOAD: every command must be a string");
    }
    const trimmed = item.trim();
    if (trimmed.length === 0 || trimmed.length > 1000) {
      throw new Error("INVALID_JOB_PAYLOAD: command length is invalid");
    }
    commands.push(trimmed);
  }
  if (commands.length > 32) {
    throw new Error("INVALID_JOB_PAYLOAD: at most 32 commands may run per job");
  }
  return commands;
}

function parseTimeoutSec(payload: Readonly<Record<string, unknown>>): number {
  const raw = Reflect.get(payload, "timeoutSec");
  if (raw === undefined) return DEFAULT_JOB_TIMEOUT_SEC;
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw <= 0) {
    throw new Error("INVALID_JOB_PAYLOAD: timeoutSec must be a positive integer");
  }
  return Math.min(MAX_JOB_TIMEOUT_SEC, raw);
}

function pruneJobs(now: number): void {
  if (jobs.size < MAX_JOBS) return;
  const finished = [...jobs.values()]
    .filter((job) => job.status !== "running")
    .sort((left, right) => (left.finishedAt ?? 0) - (right.finishedAt ?? 0));
  const excess = jobs.size - MAX_JOBS + 1;
  for (const job of finished.slice(0, Math.max(0, excess))) {
    jobs.delete(job.jobId);
  }
  const stillOver = jobs.size > MAX_JOBS;
  if (stillOver) {
    for (const [jobId, job] of jobs) {
      if (job.status !== "running" && job.finishedAt !== null && now - job.finishedAt > 1_800_000) {
        jobs.delete(jobId);
      }
    }
  }
}

function snapshot(job: JobState): HostJobSnapshot {
  return {
    jobId: job.jobId,
    status: job.status,
    exitCode: job.exitCode,
    outputTail: job.outputTail,
    ...(job.logPath === null ? {} : { logPath: job.logPath }),
    startedAt: job.startedAt,
    ...(job.progressPct === null ? {} : { progressPct: job.progressPct }),
    ...(job.finishedAt === null ? {} : { finishedAt: job.finishedAt }),
  };
}

function openJobLog(hostDataDir: string | undefined, jobId: string) {
  let fd: number | null = null;
  let logPath: string | null = null;
  let bytes = 0;
  let capped = false;
  if (hostDataDir) {
    try {
      const dir = path.join(hostDataDir, "job-logs");
      mkdirSync(dir, { recursive: true });
      const files = readdirSync(dir).filter((n) => n.endsWith(".log")).map((n) => {
        const full = path.join(dir, n);
        let mtime = 0;
        try { mtime = statSync(full).mtimeMs; } catch { /* raced away */ }
        return { full, mtime };
      }).sort((a, b) => b.mtime - a.mtime || b.full.localeCompare(a.full));
      for (const stale of files.slice(Math.max(0, MAX_JOB_LOGS - 1))) {
        try { unlinkSync(stale.full); } catch { /* best effort */ }
      }
      logPath = path.join(dir, `${jobId}.log`);
      fd = openSync(logPath, "a");
    } catch { logPath = null; fd = null; }
  }
  return {
    logPath,
    write(chunk: string): void {
      if (fd === null || capped) return;
      const buf = Buffer.from(chunk, "utf8");
      try {
        if (bytes + buf.length > MAX_JOB_LOG_BYTES) {
          capped = true;
          const remain = Math.max(0, MAX_JOB_LOG_BYTES - bytes);
          let end = Math.min(remain, buf.length);
          while (end > 0 && end < buf.length && (buf[end]! & 0xc0) === 0x80) end -= 1;
          if (end < remain && end < buf.length && buf[end]! >= 0xc0) {
            const lead = buf[end]!;
            const seqLen = lead < 0xe0 ? 2 : lead < 0xf0 ? 3 : 4;
            if (end + seqLen <= remain) end += seqLen;
          }
          if (end > 0) writeSync(fd, buf.subarray(0, end));
          writeSync(fd, "\n... [log capped at 10 MB]\n");
          bytes = MAX_JOB_LOG_BYTES;
        } else {
          writeSync(fd, buf);
          bytes += buf.length;
        }
      } catch { /* best effort */ }
    },
    close(): void {
      if (fd === null) return;
      try { closeSync(fd); } catch { /* best effort */ }
      fd = null;
    },
  };
}

function internalJobId(input: HostJobStartInput, now: number): string {
  return `job_${sha256Hex(
    `${input.runId}:${input.nodeExecId}:${now}:${randomUUID()}`,
  ).slice(0, 24)}`;
}

async function executeJob(
  job: JobState,
  options: HostJobStartOptions,
  clock: () => number,
): Promise<void> {
  const emit = (event: HostJobProgressEvent): void => {
    options.onProgress?.(event);
  };
  let lastEmit = clock();
  let accumulated = "";
  let exitCode: number | null = 0;
  let aborted = false;

  if (job.openspec !== undefined) {
    try {
      const result = await executeOpenSpecOp(
        {
          repoPath: job.repoPath,
          op: job.openspec.op,
          changeId: job.openspec.changeId,
        } as never,
        { hostDataDir: job.openspec.hostDataDir },
      );
      job.outputTail = JSON.stringify(result).slice(0, MAX_OUTPUT_TAIL);
      job.status = result.ok ? "succeeded" : "failed";
      job.exitCode = result.ok ? 0 : 1;
    } catch (error) {
      job.outputTail = `openspec job failed: ${error instanceof Error ? error.message : String(error)}`.slice(0, MAX_OUTPUT_TAIL);
      job.status = "failed";
      job.exitCode = 1;
    }
    job.progressPct = 100;
    job.finishedAt = clock();
    emit({
      jobId: job.jobId,
      runId: job.runId,
      nodeExecId: job.nodeExecId,
      phase: "finished",
      at: job.finishedAt,
      outputTail: job.outputTail,
      exitCode: job.exitCode,
    });
    return;
  }

  const logWriter = job.logWriter;
  try {
    for (const [index, command] of job.commands.entries()) {
      job.progressPct = Math.min(100, Math.round((index / job.commands.length) * 100));
      logWriter.write(`\n$ ${command}\n`);
      const result = await runShellCommand({
        command, cwd: job.repoPath, timeoutMs: job.timeoutSec * 1000, signal: job.controller.signal,
        onChunk: (chunk) => logWriter.write(chunk),
        onOutput: (tail) => {
          job.outputTail = appendBounded(accumulated, tail, MAX_OUTPUT_TAIL);
          const now = clock();
          if (now - lastEmit >= PROGRESS_THROTTLE_MS) {
            lastEmit = now;
            emit({ jobId: job.jobId, runId: job.runId, nodeExecId: job.nodeExecId, phase: "output", at: now, outputTail: job.outputTail });
          }
        },
      });
      accumulated = appendBounded(accumulated, `\n$ ${command}\n${result.outputTail}\n`, MAX_OUTPUT_TAIL);
      job.outputTail = accumulated;
      aborted = aborted || result.aborted;
      if (result.exitCode !== 0 || result.timedOut) {
        exitCode = result.timedOut ? 124 : result.exitCode;
        job.exitCode = exitCode;
        job.status = aborted ? "cancelled" : "failed";
        job.finishedAt = clock();
        job.progressPct = aborted ? job.progressPct : 100;
        emit({ jobId: job.jobId, runId: job.runId, nodeExecId: job.nodeExecId, phase: "finished", at: job.finishedAt, outputTail: job.outputTail, exitCode });
        return;
      }
      if (aborted) break;
    }
  } finally { logWriter.close(); }

  job.progressPct = aborted ? job.progressPct : 100;
  job.status = aborted ? "cancelled" : "succeeded";
  job.exitCode = aborted ? null : 0;
  job.finishedAt = clock();
  emit({
    jobId: job.jobId,
    runId: job.runId,
    nodeExecId: job.nodeExecId,
    phase: "finished",
    at: job.finishedAt,
    outputTail: job.outputTail,
    exitCode: job.exitCode,
  });
}

export function hostJobStart(
  input: HostJobStartInput,
  options: HostJobStartOptions = {},
): { jobId: string } {
  const clock = options.now ?? Date.now;
  if (!path.isAbsolute(input.repoPath)) {
    throw new Error(`INVALID_REPO_PATH: ${input.repoPath}`);
  }

  let openspec: JobState["openspec"];
  if (input.kind === "openspec") {
    const op = Reflect.get(input.payload, "op");
    const changeId = Reflect.get(input.payload, "changeId");
    if (op !== "validate" && op !== "archive") {
      throw new Error("INVALID_JOB_PAYLOAD: openspec job op must be validate or archive");
    }
    if (typeof changeId !== "string" || changeId.trim().length === 0) {
      throw new Error("INVALID_JOB_PAYLOAD: openspec job needs a changeId");
    }
    if (options.hostDataDir === undefined) {
      throw new Error("OPENSPEC_HOST_DATA_MISSING: openspec jobs need a host data directory");
    }
    openspec = { op, changeId: changeId.trim(), hostDataDir: options.hostDataDir };
  }
  const commands =
    input.kind === "project_gates"
      ? parseCommands(input.payload)
      : input.kind === "openspec"
        ? []
        : [parseCustomCommand(input.payload)];
  const now = clock();
  pruneJobs(now);
  const jobId = internalJobId(input, now);
  const logWriter = openJobLog(input.kind === "project_gates" || input.kind === "custom" ? options.hostDataDir : undefined, jobId);

  const job: JobState = {
    jobId, runId: input.runId, nodeExecId: input.nodeExecId, repoPath: input.repoPath,
    commands, timeoutSec: parseTimeoutSec(input.payload),
    ...(openspec === undefined ? {} : { openspec }),
    controller: new AbortController(), startedAt: now, status: "running",
    finishedAt: null, exitCode: null, progressPct: 0, outputTail: "",
    logPath: logWriter.logPath, logWriter,
  };
  jobs.set(job.jobId, job);

  options.onProgress?.({
    jobId: job.jobId,
    runId: job.runId,
    nodeExecId: job.nodeExecId,
    phase: "started",
    at: now,
  });

  void executeJob(job, options, clock).catch(() => {
    job.status = "failed";
    job.exitCode = job.exitCode ?? 1;
    job.finishedAt = clock();
    options.onProgress?.({
      jobId: job.jobId,
      runId: job.runId,
      nodeExecId: job.nodeExecId,
      phase: "finished",
      at: job.finishedAt,
      exitCode: job.exitCode,
      outputTail: job.outputTail,
    });
  });

  return { jobId: job.jobId };
}

function parseCustomCommand(
  payload: Readonly<Record<string, unknown>>,
): string {
  const raw = Reflect.get(payload, "command");
  if (typeof raw !== "string" || raw.trim().length === 0 || raw.length > 1000) {
    throw new Error("INVALID_JOB_PAYLOAD: command must be a non-empty string");
  }
  return raw.trim();
}

export function hostJobPoll(input: { readonly jobId: string }): HostJobSnapshot {
  const job = jobs.get(input.jobId);
  if (job === undefined) {
    throw new Error(`UNKNOWN_JOB: ${input.jobId}`);
  }
  return snapshot(job);
}

export function hostJobCancel(input: {
  readonly jobId: string;
}): { cancelled: boolean } {
  const job = jobs.get(input.jobId);
  if (job === undefined) {
    throw new Error(`UNKNOWN_JOB: ${input.jobId}`);
  }
  if (job.status !== "running") return { cancelled: false };

  job.controller.abort();
  job.status = "cancelled";
  job.finishedAt = Date.now();
  job.progressPct = job.progressPct ?? 0;
  return { cancelled: true };
}

export async function disposeAllJobs(): Promise<void> {
  for (const job of jobs.values()) {
    job.controller.abort();
    job.status = "cancelled";
    job.finishedAt = job.finishedAt ?? Date.now();
  }
  jobs.clear();
}
