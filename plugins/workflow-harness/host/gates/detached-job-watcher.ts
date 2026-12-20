import type { GateCommandResult } from "../../lib/domain-types.ts";
import {
  createDoneExclusive, defaultJobsDataDir, isManifestProcessAlive, readDone, readManifest,
  type HostJobStatusValue, type JobDone, type JobManifest,
} from "./detached-job-store.ts";

/** In-process watchers + ref-counted host worker lease for detached jobs. */

const MAX_OUTPUT_TAIL = 200_000;
const WATCH_INTERVAL_MS = 250;

export interface HostJobProgressEvent {
  readonly jobId: string;
  readonly runId: string;
  readonly nodeExecId: string;
  readonly phase: "started" | "output" | "finished";
  readonly at: number;
  readonly outputTail?: string;
  readonly exitCode?: number | null;
  readonly status?: HostJobStatusValue;
  readonly timedOut?: boolean;
  readonly commandResults?: readonly GateCommandResult[];
  readonly logPath?: string;
}

export interface WorkerLeaseLike {
  dispose(): Promise<void>;
}

export interface HostJobOptions {
  readonly onProgress?: (event: HostJobProgressEvent) => void;
  readonly now?: () => number;
  readonly hostDataDir?: string;
  readonly retainWorker?: () => WorkerLeaseLike;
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
  readonly timedOut?: boolean;
  readonly commandResults?: GateCommandResult[];
}

export interface WatchedJobInit {
  readonly jobId: string;
  readonly dataDir: string;
  readonly runId: string;
  readonly nodeExecId: string;
  readonly commands: readonly string[];
  readonly startedAt: number;
  readonly timeoutSec: number;
  readonly logPath: string | null;
  readonly options: HostJobOptions;
  readonly manifest: JobManifest;
}

interface WatchedJob extends Omit<WatchedJobInit, "options" | "manifest"> {
  timer: ReturnType<typeof setInterval> | null;
  options: HostJobOptions;
  manifest: JobManifest | null;
  lastOutputTail: string;
  lastOutputEmit: number;
}

const watched = new Map<string, WatchedJob>();
const jobLocations = new Map<string, string>();
const leaseHolders = new Set<string>();
let leaseRetain: (() => WorkerLeaseLike) | null = null;
let lease: WorkerLeaseLike | null = null;

export function rememberJobLocation(jobId: string, hostDataDir?: string): void {
  if (hostDataDir) jobLocations.set(jobId, hostDataDir);
}

export function resolveJobDataDir(jobId: string, hostDataDir?: string): string {
  if (hostDataDir) {
    jobLocations.set(jobId, hostDataDir);
    return hostDataDir;
  }
  return jobLocations.get(jobId) ?? defaultJobsDataDir();
}

function acquireLease(jobId: string, retain?: () => WorkerLeaseLike): void {
  if (retain) leaseRetain = retain;
  if (leaseHolders.has(jobId)) {
    if (lease === null && leaseRetain !== null) {
      try { lease = leaseRetain(); } catch { lease = null; }
    }
    return;
  }
  leaseHolders.add(jobId);
  if (lease === null && leaseRetain !== null) {
    try { lease = leaseRetain(); } catch { lease = null; }
  }
}

export function releaseDetachedJobLease(jobId: string): void {
  if (!leaseHolders.delete(jobId)) return;
  if (leaseHolders.size > 0) return;
  const current = lease;
  lease = null;
  leaseRetain = null;
  if (current) void Promise.resolve(current.dispose()).catch(() => undefined);
}

function releaseAllLeases(): void {
  leaseHolders.clear();
  const current = lease;
  lease = null;
  leaseRetain = null;
  if (current) void Promise.resolve(current.dispose()).catch(() => undefined);
}

function snapshotFrom(jobId: string, done: JobDone | null, manifest: JobManifest | null): HostJobSnapshot {
  const status: HostJobStatusValue = done?.status ?? (manifest !== null ? "running" : "failed");
  const exitCode = done !== null ? done.exitCode : null;
  const outputTail = (done?.outputTail ?? manifest?.outputTail ?? "").slice(-MAX_OUTPUT_TAIL);
  const logPath = done?.logPath ?? manifest?.logPath ?? null;
  const doneStartedAt = typeof done?.startedAt === "number" ? done.startedAt : null;
  const startedAt = doneStartedAt ?? manifest?.startedAt ?? 0;
  const finishedAtRaw = done?.finishedAt ?? manifest?.finishedAt ?? null;
  const finishedAt = typeof finishedAtRaw === "number" ? finishedAtRaw : undefined;
  const timedOut = done?.timedOut ?? manifest?.timedOut;
  const commandResults = done?.commandResults ?? manifest?.commandResults;
  const progressPct = status === "running"
    ? (manifest?.progressPct ?? 0)
    : status === "cancelled" ? (manifest?.progressPct ?? 0) : 100;
  return {
    jobId,
    status,
    progressPct,
    exitCode,
    outputTail,
    startedAt,
    ...(logPath !== null && logPath.length > 0 ? { logPath } : {}),
    ...(finishedAt === undefined ? {} : { finishedAt }),
    ...(typeof timedOut === "boolean" ? { timedOut } : {}),
    ...(Array.isArray(commandResults) ? { commandResults: [...commandResults] } : {}),
  };
}

export function hasWatchedJob(jobId: string): boolean {
  return watched.has(jobId);
}

export function stopDetachedJobWatcher(jobId: string): void {
  const job = watched.get(jobId);
  if (!job) return;
  if (job.timer !== null) clearInterval(job.timer);
  job.timer = null;
  watched.delete(jobId);
}

function finishWatched(job: WatchedJob, done: JobDone, manifest: JobManifest | null, now: number): void {
  stopDetachedJobWatcher(job.jobId);
  releaseDetachedJobLease(job.jobId);
  job.manifest = manifest;
  const snap = snapshotFrom(job.jobId, done, manifest);
  job.options.onProgress?.({
    jobId: job.jobId,
    runId: job.runId,
    nodeExecId: job.nodeExecId,
    phase: "finished",
    at: done.finishedAt ?? now,
    outputTail: snap.outputTail,
    exitCode: snap.exitCode,
    status: snap.status,
    ...(snap.timedOut === undefined ? {} : { timedOut: snap.timedOut }),
    ...(snap.commandResults === undefined ? {} : { commandResults: snap.commandResults }),
    ...(snap.logPath === undefined ? {} : { logPath: snap.logPath }),
  });
}

function markUnexpectedExit(jobId: string, dataDir: string, manifest: JobManifest, now: number): JobDone | null {
  const outputTail = `${manifest.outputTail ?? ""}\n[detached worker exited unexpectedly]`.slice(-MAX_OUTPUT_TAIL);
  createDoneExclusive(dataDir, jobId, {
    version: 1,
    jobId,
    status: "failed",
    exitCode: null,
    timedOut: false,
    finishedAt: now,
    outputTail,
    logPath: manifest.logPath,
    commandResults: manifest.commandResults,
    startedAt: manifest.startedAt,
  });
  return readDone(dataDir, jobId);
}

function syntheticManifest(jobId: string, runId: string, nodeExecId: string, now: number): JobManifest {
  return {
    version: 1, jobId, runId, nodeExecId, repoPath: "", pid: null, pgid: null,
    startToken: "", startedAt: now, heartbeatAt: now, processStartTime: null,
    commands: [], commandResults: [], currentIndex: 0, progressPct: 0,
    logPath: null, timeoutSec: 3600, outputTail: "",
  };
}

function tickWatcher(jobId: string): void {
  const job = watched.get(jobId);
  if (!job) return;
  const clock = job.options.now ?? Date.now;
  const now = clock();
  const done = readDone(job.dataDir, jobId);
  const manifest = readManifest(job.dataDir, jobId);
  if (done !== null) {
    finishWatched(job, done, manifest, now);
    return;
  }
  if (manifest === null) {
    const fallback = syntheticManifest(jobId, job.runId, job.nodeExecId, now);
    const failed = markUnexpectedExit(jobId, job.dataDir, fallback, now);
    if (failed !== null) finishWatched(job, failed, null, now);
    return;
  }
  job.manifest = manifest;
  if (!isManifestProcessAlive(manifest, now)) {
    const raced = readDone(job.dataDir, jobId);
    const settled = raced ?? markUnexpectedExit(jobId, job.dataDir, manifest, now);
    if (settled !== null) finishWatched(job, settled, manifest, now);
    return;
  }
  const tail = manifest.outputTail ?? "";
  if (tail !== job.lastOutputTail && now - job.lastOutputEmit >= WATCH_INTERVAL_MS) {
    job.lastOutputTail = tail;
    job.lastOutputEmit = now;
    job.options.onProgress?.({
      jobId, runId: job.runId, nodeExecId: job.nodeExecId,
      phase: "output", at: now, outputTail: tail,
    });
  }
}

function startWatcher(job: WatchedJob): void {
  if (job.timer !== null) return;
  job.timer = setInterval(() => tickWatcher(job.jobId), WATCH_INTERVAL_MS);
  (job.timer as { unref?: () => void }).unref?.();
}

export function registerWatchedJob(init: WatchedJobInit): void {
  const job: WatchedJob = {
    ...init,
    timer: null,
    manifest: init.manifest,
    lastOutputTail: init.manifest.outputTail ?? "",
    lastOutputEmit: 0,
  };
  watched.set(init.jobId, job);
  acquireLease(init.jobId, init.options.retainWorker);
  startWatcher(job);
}

export function pollDetachedJob(
  input: { readonly jobId: string },
  options: HostJobOptions = {},
): HostJobSnapshot {
  const jobId = input.jobId;
  const clock = options.now ?? Date.now;
  const now = clock();
  const dataDir = resolveJobDataDir(jobId, options.hostDataDir);
  const done = readDone(dataDir, jobId);
  const manifest = readManifest(dataDir, jobId);
  if (done !== null) {
    stopDetachedJobWatcher(jobId);
    releaseDetachedJobLease(jobId);
    return snapshotFrom(jobId, done, manifest);
  }
  if (manifest === null) {
    if (!watched.has(jobId)) throw new Error(`UNKNOWN_JOB: ${jobId}`);
    const failed = markUnexpectedExit(jobId, dataDir, syntheticManifest(jobId, "", "", now), now);
    stopDetachedJobWatcher(jobId);
    releaseDetachedJobLease(jobId);
    return snapshotFrom(jobId, failed, null);
  }
  const existing = watched.get(jobId);
  if (existing === undefined) {
    const job: WatchedJob = {
      jobId, dataDir, runId: manifest.runId, nodeExecId: manifest.nodeExecId,
      commands: manifest.commands, startedAt: manifest.startedAt, timeoutSec: manifest.timeoutSec,
      logPath: manifest.logPath, timer: null, options, manifest,
      lastOutputTail: manifest.outputTail ?? "", lastOutputEmit: now,
    };
    watched.set(jobId, job);
    acquireLease(jobId, options.retainWorker);
    startWatcher(job);
  } else {
    existing.options = { ...existing.options, ...options };
    if (options.retainWorker) acquireLease(jobId, options.retainWorker);
  }
  if (!isManifestProcessAlive(manifest, now)) {
    const raced = readDone(dataDir, jobId);
    if (raced !== null) {
      stopDetachedJobWatcher(jobId);
      releaseDetachedJobLease(jobId);
      return snapshotFrom(jobId, raced, manifest);
    }
    const settled = markUnexpectedExit(jobId, dataDir, manifest, now);
    stopDetachedJobWatcher(jobId);
    releaseDetachedJobLease(jobId);
    return snapshotFrom(jobId, settled, manifest);
  }
  return snapshotFrom(jobId, null, manifest);
}

export async function disposeDetachedJobState(): Promise<void> {
  for (const jobId of [...watched.keys()]) stopDetachedJobWatcher(jobId);
  releaseAllLeases();
}
