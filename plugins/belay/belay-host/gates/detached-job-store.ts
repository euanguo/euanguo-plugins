import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import type { GateCommandResult, GateStatus } from "../../belay-core/domain/index.ts";
import type { HostJobCommand } from "../../belay-core/ports/index.ts";
import { writeFileAtomic } from "../support/fs-safe.ts";

/**
 * Disk protocol for Belay detached gate jobs:
 * `<jobId>.meta.json`, `<jobId>.progress.json`, `<jobId>.log`,
 * `<jobId>.cancel`, and atomic `O_EXCL` `<jobId>.done.json`.
 */

export const MAX_JOBS = 64;
export const MAX_JOB_LOGS = 64;
const HEARTBEAT_FRESH_MS = 15_000;
const TERMINATE_GRACE_MS = 2_500;

const VALID_JOB_ID_RE = /^job_[a-f0-9]{12,64}$/u;
const TERMINAL_DONE_STATUSES = new Set<string>(["passed", "failed", "cancelled", "timed_out"]);

export interface JobMeta {
  version: 1;
  jobId: string;
  ledgerId: string;
  repoPath: string;
  pid: number | null;
  pgid: number | null;
  pgidStartTime?: string | null;
  startToken: string;
  startedAt: number;
  processStartTime: string | null;
  commands: readonly HostJobCommand[];
  logPath: string | null;
  timeoutSec: number;
  finishedAt: number | null;
  timedOut: boolean;
}

interface JobPidFile {
  readonly pid: number | null;
  readonly processStartTime: string | null;
}

interface JobRuntimeFile {
  readonly pid?: number | null;
  readonly pgid?: number | null;
  readonly pgidStartTime?: string | null;
  readonly processStartTime?: string | null;
  readonly finishedAt?: number | null;
  readonly timedOut?: boolean;
}

export interface JobProgressFile {
  version: 1;
  jobId: string;
  ledgerId: string;
  heartbeatAt: number;
  currentIndex: number;
  progressPct: number;
  outputTail: string;
  commandResults: GateCommandResult[];
}

export interface JobDone {
  version?: number;
  jobId?: string;
  ledgerId?: string;
  status: GateStatus;
  exitCode: number | null;
  timedOut?: boolean;
  startedAt?: number | null;
  finishedAt?: number;
  outputTail?: string;
  logPath?: string | null;
  commandResults?: GateCommandResult[];
}

export interface JobPaths {
  readonly jobsDir: string;
  readonly metaPath: string;
  readonly pidPath: string;
  readonly runtimePath: string;
  readonly progressPath: string;
  readonly donePath: string;
  readonly cancelPath: string;
  readonly logPath: string;
}

export function defaultJobsDataDir(): string {
  return path.join(os.tmpdir(), "belay-jobs-ephemeral");
}

export function jobPaths(hostDataDir: string, jobId: string): JobPaths {
  if (!VALID_JOB_ID_RE.test(jobId)) {
    throw new Error(`INVALID_JOB_ID: ${jobId}`);
  }
  const jobsDir = path.join(hostDataDir, "jobs");
  return {
    jobsDir,
    metaPath: path.join(jobsDir, `${jobId}.meta.json`),
    pidPath: path.join(jobsDir, `${jobId}.pid.json`),
    runtimePath: path.join(jobsDir, `${jobId}.runtime.json`),
    progressPath: path.join(jobsDir, `${jobId}.progress.json`),
    donePath: path.join(jobsDir, `${jobId}.done.json`),
    cancelPath: path.join(jobsDir, `${jobId}.cancel`),
    logPath: path.join(hostDataDir, "job-logs", `${jobId}.log`),
  };
}

function readJson<T>(filePath: string): T | null {
  try {
    return JSON.parse(readFileSync(filePath, "utf8")) as T;
  } catch {
    return null;
  }
}

export function readJobMeta(hostDataDir: string, jobId: string): JobMeta | null {
  const paths = jobPaths(hostDataDir, jobId);
  const value = readJson<JobMeta>(paths.metaPath);
  if (value === null || typeof value !== "object" || typeof value.jobId !== "string") {
    return null;
  }
  const pidInfo = readJson<JobPidFile>(paths.pidPath);
  const runtime = readJson<JobRuntimeFile>(paths.runtimePath);
  return {
    ...value,
    pid: runtime?.pid !== undefined ? runtime.pid : (pidInfo?.pid ?? value.pid ?? null),
    pgid: runtime?.pgid !== undefined ? runtime.pgid : (value.pgid ?? null),
    pgidStartTime:
      runtime?.pgidStartTime !== undefined ? runtime.pgidStartTime : (value.pgidStartTime ?? null),
    processStartTime:
      runtime?.processStartTime !== undefined
        ? runtime.processStartTime
        : (pidInfo?.processStartTime ?? value.processStartTime ?? null),
    finishedAt: runtime?.finishedAt !== undefined ? runtime.finishedAt : (value.finishedAt ?? null),
    timedOut: runtime?.timedOut !== undefined ? runtime.timedOut : Boolean(value.timedOut),
  };
}

export function writeJobPid(
  hostDataDir: string,
  jobId: string,
  pid: number | null,
  processStartTime: string | null,
): void {
  const paths = jobPaths(hostDataDir, jobId);
  mkdirSync(paths.jobsDir, { recursive: true });
  const payload: JobPidFile = { pid, processStartTime };
  writeFileAtomic(paths.pidPath, JSON.stringify(payload));
}

export function readJobProgress(hostDataDir: string, jobId: string): JobProgressFile | null {
  const value = readJson<JobProgressFile>(jobPaths(hostDataDir, jobId).progressPath);
  return value !== null && typeof value === "object" && typeof value.jobId === "string"
    ? value
    : null;
}

export function hasJobDoneFile(hostDataDir: string, jobId: string): boolean {
  try {
    lstatSync(jobPaths(hostDataDir, jobId).donePath);
    return true;
  } catch (err) {
    const code =
      typeof err === "object" && err !== null && "code" in err
        ? (err as { code?: unknown }).code
        : undefined;
    if (code === "ENOENT") return false;
    return true;
  }
}

export function readJobDone(hostDataDir: string, jobId: string): JobDone | null {
  const value = readJson<JobDone>(jobPaths(hostDataDir, jobId).donePath);
  return value !== null &&
    typeof value === "object" &&
    typeof value.status === "string" &&
    TERMINAL_DONE_STATUSES.has(value.status)
    ? value
    : null;
}

export function writeJobMeta(hostDataDir: string, meta: JobMeta): void {
  const paths = jobPaths(hostDataDir, meta.jobId);
  mkdirSync(paths.jobsDir, { recursive: true });
  writeFileAtomic(paths.metaPath, JSON.stringify(meta));
}

export function writeJobProgress(hostDataDir: string, progress: JobProgressFile): void {
  const paths = jobPaths(hostDataDir, progress.jobId);
  mkdirSync(paths.jobsDir, { recursive: true });
  writeFileAtomic(paths.progressPath, JSON.stringify(progress));
}

/**
 * Atomic `O_EXCL` + hard-link terminal marker: writes the full JSON payload to a
 * unique same-directory temp file (`wx`, mode `0600`), closes it, then publishes
 * via `linkSync` so readers never observe truncated JSON and the first writer wins.
 */
export function createDoneExclusive(hostDataDir: string, jobId: string, done: JobDone): boolean {
  const paths = jobPaths(hostDataDir, jobId);
  mkdirSync(paths.jobsDir, { recursive: true });
  const tmpPath = path.join(
    paths.jobsDir,
    `.${jobId}.done.${process.pid}.${randomBytes(6).toString("hex")}.tmp`,
  );
  const buf = Buffer.from(JSON.stringify(done), "utf8");
  let fd: number | null = null;
  try {
    fd = openSync(tmpPath, "wx", 0o600);
    let offset = 0;
    while (offset < buf.length) {
      offset += writeSync(fd, buf, offset, buf.length - offset);
    }
    closeSync(fd);
    fd = null;
    linkSync(tmpPath, paths.donePath);
    return true;
  } catch {
    return false;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        /* best effort */
      }
    }
    try {
      unlinkSync(tmpPath);
    } catch {
      /* best effort */
    }
  }
}

export function writeCancelSentinel(
  hostDataDir: string,
  jobId: string,
  payload: Readonly<Record<string, unknown>>,
): void {
  const paths = jobPaths(hostDataDir, jobId);
  mkdirSync(paths.jobsDir, { recursive: true });
  writeFileAtomic(paths.cancelPath, JSON.stringify(payload));
}

export function captureProcessStartTime(pid: number): string | null {
  if (process.platform === "win32" || !Number.isInteger(pid) || pid <= 0) {
    return null;
  }
  try {
    const result = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], {
      encoding: "utf8",
      timeout: 2_000,
    });
    const text =
      result.status === 0 && typeof result.stdout === "string" ? result.stdout.trim() : "";
    return text.length > 0 ? text : null;
  } catch {
    return null;
  }
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Verifies OS PID identity using recorded `ps -o lstart=` start time so recycled
 * PIDs are never mistaken for the original gate runner or wrongly killed.
 */
export function isJobIdentityTrusted(
  meta: JobMeta,
  progress: JobProgressFile | null,
  now: number,
): boolean {
  const pid = meta.pid;
  if (pid === null || !Number.isInteger(pid) || pid <= 0) return false;
  if (meta.processStartTime !== null) {
    return captureProcessStartTime(pid) === meta.processStartTime;
  }
  if (process.platform !== "win32") {
    return false;
  }
  const heartbeatAt = progress?.heartbeatAt ?? meta.startedAt;
  return now - heartbeatAt <= HEARTBEAT_FRESH_MS;
}

export function isJobProcessAlive(
  meta: JobMeta,
  progress: JobProgressFile | null,
  now: number,
): boolean {
  if (!isJobIdentityTrusted(meta, progress, now)) return false;
  return meta.pid !== null && isPidAlive(meta.pid);
}

function signalVerifiedRunner(meta: JobMeta, signal: NodeJS.Signals): void {
  if (meta.pid !== null && meta.pid > 0) {
    if (process.platform === "win32") {
      try {
        spawnSync("taskkill", ["/PID", String(meta.pid), "/T", "/F"], { stdio: "ignore" });
      } catch {
        /* best effort */
      }
      return;
    }
    try {
      process.kill(meta.pid, signal);
    } catch {
      /* already exited */
    }
  }
  if (
    process.platform !== "win32" &&
    meta.pgid !== null &&
    meta.pgid > 0 &&
    meta.pgidStartTime != null &&
    captureProcessStartTime(meta.pgid) === meta.pgidStartTime
  ) {
    try {
      process.kill(-meta.pgid, signal);
    } catch {
      /* already exited */
    }
  }
}

/** Signals the verified runner PID (and verified child pgid if start time matches); escalates to SIGKILL. */
export function terminateJobProcesses(meta: JobMeta): void {
  if (meta.pid === null || meta.pid <= 0) return;
  signalVerifiedRunner(meta, "SIGTERM");
  if (process.platform === "win32") return;
  const timer = setTimeout(() => {
    signalVerifiedRunner(meta, "SIGKILL");
  }, TERMINATE_GRACE_MS);
  timer.unref();
}

function mtimeOf(filePath: string): number {
  try {
    return statSync(filePath).mtimeMs;
  } catch {
    return 0;
  }
}

const JOB_SUFFIXES = [
  ".meta.json",
  ".pid.json",
  ".runtime.json",
  ".progress.json",
  ".done.json",
  ".cancel",
] as const;

function stripJobSuffix(name: string): string | null {
  for (const suffix of JOB_SUFFIXES) {
    if (name.endsWith(suffix)) {
      return name.slice(0, -suffix.length);
    }
  }
  return null;
}

export function pruneJobFiles(hostDataDir: string, keep = MAX_JOBS): void {
  const jobsDir = path.join(hostDataDir, "jobs");
  let names: string[];
  try {
    names = readdirSync(jobsDir);
  } catch {
    return;
  }
  const byJob = new Map<string, { mtime: number; files: string[]; hasDone: boolean }>();
  for (const name of names) {
    if (name.startsWith(".")) continue;
    const jobId = stripJobSuffix(name);
    if (jobId === null) continue;
    const full = path.join(jobsDir, name);
    const entry = byJob.get(jobId) ?? { mtime: 0, files: [], hasDone: false };
    entry.mtime = Math.max(entry.mtime, mtimeOf(full));
    entry.files.push(full);
    if (name.endsWith(".done.json")) entry.hasDone = true;
    byJob.set(jobId, entry);
  }
  const completed = [...byJob.entries()]
    .filter(([, entry]) => entry.hasDone)
    .sort((a, b) => b[1].mtime - a[1].mtime);
  if (completed.length <= keep) return;
  for (const [, entry] of completed.slice(keep)) {
    for (const file of entry.files) {
      try {
        unlinkSync(file);
      } catch {
        /* best effort */
      }
    }
  }
}

export function pruneJobLogs(hostDataDir: string, keep = MAX_JOB_LOGS): void {
  const dir = path.join(hostDataDir, "job-logs");
  const jobsDir = path.join(hostDataDir, "jobs");
  let names: string[];
  try {
    names = readdirSync(dir).filter((name) => name.endsWith(".log"));
  } catch {
    return;
  }
  const prunable = names.filter((name) => {
    const jobId = name.slice(0, -".log".length);
    const metaFile = path.join(jobsDir, `${jobId}.meta.json`);
    const doneFile = path.join(jobsDir, `${jobId}.done.json`);
    return !existsSync(metaFile) || existsSync(doneFile);
  });
  if (prunable.length <= keep) return;
  const rows = prunable
    .map((name) => {
      const full = path.join(dir, name);
      return { full, mtime: mtimeOf(full) };
    })
    .sort((a, b) => b.mtime - a.mtime || a.full.localeCompare(b.full));
  for (const row of rows.slice(keep)) {
    try {
      unlinkSync(row.full);
    } catch {
      /* best effort */
    }
  }
}
