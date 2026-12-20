import { spawnSync } from "node:child_process";
import {
  closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync,
  unlinkSync, writeSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import type { GateCommandResult } from "../../lib/domain-types.ts";
import { writeFileAtomic } from "../support/fs-safe.ts";

/** Disk protocol for detached gate jobs: manifest, sentinels, done marker, identity. */

export type HostJobStatusValue = "running" | "succeeded" | "failed" | "cancelled";

export const MAX_JOBS = 64;
export const MAX_JOB_LOGS = 64;
export const HEARTBEAT_FRESH_MS = 15_000;
export const TERMINATE_GRACE_MS = 3_000;

export interface JobManifest {
  version: 1;
  jobId: string;
  runId: string;
  nodeExecId: string;
  repoPath: string;
  pid: number | null;
  pgid: number | null;
  startToken: string;
  startedAt: number;
  heartbeatAt: number;
  processStartTime: string | null;
  commands: string[];
  commandResults: GateCommandResult[];
  currentIndex: number;
  progressPct: number;
  logPath: string | null;
  timeoutSec: number;
  outputTail: string;
  finishedAt?: number | null;
  timedOut?: boolean;
}

export interface JobDone {
  version?: number;
  jobId?: string;
  status: HostJobStatusValue;
  exitCode: number | null;
  timedOut?: boolean;
  finishedAt?: number;
  outputTail?: string;
  logPath?: string | null;
  commandResults?: GateCommandResult[];
  startedAt?: number | null;
}

export interface JobPaths {
  readonly dataDir: string;
  readonly jobsDir: string;
  readonly manifestPath: string;
  readonly donePath: string;
  readonly cancelPath: string;
  readonly alivePath: string;
  readonly logPath: string;
}

export function defaultJobsDataDir(): string {
  return path.join(os.tmpdir(), "wh-jobs-ephemeral");
}

export function jobPaths(hostDataDir: string, jobId: string): JobPaths {
  const jobsDir = path.join(hostDataDir, "jobs");
  return {
    dataDir: hostDataDir,
    jobsDir,
    manifestPath: path.join(jobsDir, `${jobId}.json`),
    donePath: path.join(jobsDir, `${jobId}.done.json`),
    cancelPath: path.join(jobsDir, `${jobId}.cancel`),
    alivePath: path.join(jobsDir, `${jobId}.alive`),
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

export function readManifest(hostDataDir: string, jobId: string): JobManifest | null {
  const value = readJson<JobManifest>(jobPaths(hostDataDir, jobId).manifestPath);
  return value && typeof value === "object" && typeof value.jobId === "string" ? value : null;
}

export function readDone(hostDataDir: string, jobId: string): JobDone | null {
  const value = readJson<JobDone>(jobPaths(hostDataDir, jobId).donePath);
  return value && typeof value === "object" && typeof value.status === "string" ? value : null;
}

export function writeManifest(manifest: JobManifest, hostDataDir: string): void {
  mkdirSync(jobPaths(hostDataDir, manifest.jobId).jobsDir, { recursive: true });
  writeFileAtomic(jobPaths(hostDataDir, manifest.jobId).manifestPath, JSON.stringify(manifest));
}

/** Atomic O_EXCL terminal marker: first writer wins, cancel/finish can never clobber each other. */
export function createDoneExclusive(hostDataDir: string, jobId: string, done: JobDone): boolean {
  const paths = jobPaths(hostDataDir, jobId);
  mkdirSync(paths.jobsDir, { recursive: true });
  let fd: number | null = null;
  try {
    fd = openSync(paths.donePath, "wx");
    writeSync(fd, JSON.stringify(done));
    return true;
  } catch {
    return false;
  } finally {
    if (fd !== null) {
      try { closeSync(fd); } catch { /* best effort */ }
    }
  }
}

export function writeCancelSentinel(hostDataDir: string, jobId: string, payload: Readonly<Record<string, unknown>>): void {
  const paths = jobPaths(hostDataDir, jobId);
  mkdirSync(paths.jobsDir, { recursive: true });
  writeFileAtomic(paths.cancelPath, JSON.stringify(payload));
}

export function sleepSync(ms: number): void {
  if (ms <= 0) return;
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export function captureProcessStartTime(pid: number): string | null {
  if (process.platform === "win32" || !Number.isInteger(pid) || pid <= 0) return null;
  try {
    const result = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], {
      encoding: "utf8",
      timeout: 2_000,
    });
    const text = result.status === 0 && typeof result.stdout === "string" ? result.stdout.trim() : "";
    return text.length > 0 ? text : null;
  } catch {
    return null;
  }
}

export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Trust a PID via recorded start time when available; fall back to heartbeat freshness when absent. */
export function isManifestIdentityTrusted(manifest: JobManifest, now: number): boolean {
  const pid = manifest.pid;
  if (pid === null || !Number.isInteger(pid) || pid <= 0) return false;
  if (manifest.processStartTime !== null) {
    return captureProcessStartTime(pid) === manifest.processStartTime;
  }
  return now - manifest.heartbeatAt <= HEARTBEAT_FRESH_MS;
}

export function isManifestProcessAlive(manifest: JobManifest, now: number): boolean {
  if (!isManifestIdentityTrusted(manifest, now)) return false;
  return manifest.pid !== null && isPidAlive(manifest.pid);
}

function signalTarget(target: number, signal: NodeJS.Signals): void {
  if (target <= 0) return;
  if (process.platform === "win32") {
    try {
      spawnSync("taskkill", ["/PID", String(target), "/T", "/F"], { stdio: "ignore" });
    } catch { /* best effort */ }
    return;
  }
  try {
    process.kill(-target, signal);
    return;
  } catch { /* fall through to direct pid */ }
  try { process.kill(target, signal); } catch { /* already gone */ }
}

/** Signal the active command group and the detached runner; schedule SIGKILL after 3s. */
export function terminateManifestProcesses(manifest: JobManifest): void {
  const targets = [...new Set([manifest.pgid, manifest.pid].filter((pid): pid is number => typeof pid === "number" && pid > 0))];
  if (targets.length === 0) return;
  for (const target of targets) signalTarget(target, "SIGTERM");
  if (process.platform === "win32") return;
  const timer = setTimeout(() => {
    for (const target of targets) signalTarget(target, "SIGKILL");
  }, TERMINATE_GRACE_MS);
  (timer as { unref?: () => void }).unref?.();
}

function mtimeOf(filePath: string): number {
  try { return statSync(filePath).mtimeMs; } catch { return 0; }
}

/** Keep manifests + done/cancel/alive markers aligned to MAX_JOBS. */
export function pruneJobFiles(hostDataDir: string, keep = MAX_JOBS): void {
  const jobsDir = path.join(hostDataDir, "jobs");
  let names: string[];
  try { names = readdirSync(jobsDir); } catch { return; }
  const byJob = new Map<string, { mtime: number; files: string[] }>();
  for (const name of names) {
    let jobId: string | null = null;
    if (name.endsWith(".done.json")) jobId = name.slice(0, -".done.json".length);
    else if (name.endsWith(".cancel")) jobId = name.slice(0, -".cancel".length);
    else if (name.endsWith(".alive")) jobId = name.slice(0, -".alive".length);
    else if (name.endsWith(".json")) jobId = name.slice(0, -".json".length);
    if (!jobId || jobId.startsWith(".")) continue;
    const full = path.join(jobsDir, name);
    const entry = byJob.get(jobId) ?? { mtime: 0, files: [] };
    entry.mtime = Math.max(entry.mtime, mtimeOf(full));
    entry.files.push(full);
    byJob.set(jobId, entry);
  }
  if (byJob.size <= keep) return;
  const ordered = [...byJob.entries()].sort((a, b) => b[1].mtime - a[1].mtime);
  for (const [, entry] of ordered.slice(keep)) {
    for (const file of entry.files) {
      try { unlinkSync(file); } catch { /* best effort */ }
    }
  }
}

export function pruneJobLogs(hostDataDir: string, keep = MAX_JOB_LOGS): void {
  const dir = path.join(hostDataDir, "job-logs");
  let names: string[];
  try { names = readdirSync(dir).filter((name) => name.endsWith(".log")); } catch { return; }
  if (names.length <= keep) return;
  const rows = names.map((name) => {
    const full = path.join(dir, name);
    return { full, mtime: mtimeOf(full) };
  }).sort((a, b) => b.mtime - a.mtime || a.full.localeCompare(b.full));
  for (const row of rows.slice(keep)) {
    try { unlinkSync(row.full); } catch { /* best effort */ }
  }
}

/** Remove stale files for a single job id (used when terminal marker was created). */
export function removeCancelAndAlive(hostDataDir: string, jobId: string): void {
  const paths = jobPaths(hostDataDir, jobId);
  for (const file of [paths.cancelPath, paths.alivePath]) {
    try { if (existsSync(file)) unlinkSync(file); } catch { /* best effort */ }
  }
}

export function removeJobArtifacts(hostDataDir: string, jobId: string): void {
  const paths = jobPaths(hostDataDir, jobId);
  for (const file of [paths.manifestPath, paths.donePath, paths.cancelPath, paths.alivePath]) {
    try { rmSync(file, { force: true }); } catch { /* best effort */ }
  }
}
