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
    startedAt: job.startedAt,
    ...(job.progressPct === null ? {} : { progressPct: job.progressPct }),
    ...(job.finishedAt === null ? {} : { finishedAt: job.finishedAt }),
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

  for (const [index, command] of job.commands.entries()) {
    job.progressPct = Math.min(
      100,
      Math.round((index / job.commands.length) * 100),
    );
    const result = await runShellCommand({
      command,
      cwd: job.repoPath,
      timeoutMs: job.timeoutSec * 1000,
      signal: job.controller.signal,
      onOutput: (tail) => {
        job.outputTail = appendBounded(accumulated, tail, MAX_OUTPUT_TAIL);
        const now = clock();
        if (now - lastEmit >= PROGRESS_THROTTLE_MS) {
          lastEmit = now;
          emit({
            jobId: job.jobId,
            runId: job.runId,
            nodeExecId: job.nodeExecId,
            phase: "output",
            at: now,
            outputTail: job.outputTail,
          });
        }
      },
    });
    accumulated = appendBounded(
      accumulated,
      `\n$ ${command}\n${result.outputTail}\n`,
      MAX_OUTPUT_TAIL,
    );
    job.outputTail = accumulated;
    aborted = aborted || result.aborted;
    if (result.exitCode !== 0 || result.timedOut) {
      exitCode = result.timedOut ? 124 : result.exitCode;
      job.exitCode = exitCode;
      job.status = aborted ? "cancelled" : "failed";
      job.finishedAt = clock();
      job.progressPct = aborted ? job.progressPct : 100;
      emit({
        jobId: job.jobId,
        runId: job.runId,
        nodeExecId: job.nodeExecId,
        phase: "finished",
        at: job.finishedAt,
        outputTail: job.outputTail,
        exitCode,
      });
      return;
    }
    if (aborted) break;
  }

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

  const job: JobState = {
    jobId: internalJobId(input, now),
    runId: input.runId,
    nodeExecId: input.nodeExecId,
    repoPath: input.repoPath,
    commands,
    timeoutSec: parseTimeoutSec(input.payload),
    ...(openspec === undefined ? {} : { openspec }),
    controller: new AbortController(),
    startedAt: now,
    status: "running",
    finishedAt: null,
    exitCode: null,
    progressPct: 0,
    outputTail: "",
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
