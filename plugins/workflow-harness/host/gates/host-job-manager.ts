import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { sha256Hex } from "../support/hash.ts";
import { ensureDetachedRunner } from "./detached-runner-source.ts";
import {
  captureProcessStartTime, createDoneExclusive, defaultJobsDataDir, isManifestIdentityTrusted,
  jobPaths, MAX_JOB_LOGS, MAX_JOBS, pruneJobFiles, pruneJobLogs, readDone, readManifest,
  sleepSync, terminateManifestProcesses, writeCancelSentinel, writeManifest,
  type JobManifest,
} from "./detached-job-store.ts";
import {
  disposeDetachedJobState, hasWatchedJob, pollDetachedJob, registerWatchedJob,
  releaseDetachedJobLease, rememberJobLocation, resolveJobDataDir, stopDetachedJobWatcher,
  type HostJobOptions, type HostJobSnapshot,
} from "./detached-job-watcher.ts";

export type { HostJobStatusValue } from "./detached-job-store.ts";
export type {
  HostJobOptions, HostJobProgressEvent, HostJobSnapshot, WorkerLeaseLike,
} from "./detached-job-watcher.ts";

/**
 * Detached host jobs for work that outlives one RPC and survives plugin reload.
 *
 * Commands run in a content-addressed detached worker process; this module
 * owns the disk protocol (manifest + O_EXCL done marker), cancel handshake,
 * watcher/lease wiring, and bounded artifact pruning.
 */

const DEFAULT_JOB_TIMEOUT_SEC = 60 * 60;
const MAX_JOB_TIMEOUT_SEC = 6 * 60 * 60;
const CANCEL_WAIT_MS = 500;
const CANCEL_POLL_STEP_MS = 50;

export interface HostJobStartInput {
  readonly repoPath: string;
  readonly runId: string;
  readonly nodeExecId: string;
  readonly kind: "project_gates" | "custom";
  readonly payload: Readonly<Record<string, unknown>>;
}

const reportedTerminalCancels = new Set<string>();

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

function parseCustomCommand(payload: Readonly<Record<string, unknown>>): string {
  const raw = Reflect.get(payload, "command");
  if (typeof raw !== "string" || raw.trim().length === 0 || raw.length > 1000) {
    throw new Error("INVALID_JOB_PAYLOAD: command must be a non-empty string");
  }
  return raw.trim();
}

function parseTimeoutSec(payload: Readonly<Record<string, unknown>>): number {
  const raw = Reflect.get(payload, "timeoutSec");
  if (raw === undefined) return DEFAULT_JOB_TIMEOUT_SEC;
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw <= 0) {
    throw new Error("INVALID_JOB_PAYLOAD: timeoutSec must be a positive integer");
  }
  return Math.min(MAX_JOB_TIMEOUT_SEC, raw);
}

function internalJobId(input: HostJobStartInput, now: number): string {
  return `job_${sha256Hex(`${input.runId}:${input.nodeExecId}:${now}:${randomUUID()}`).slice(0, 24)}`;
}

export function hostJobStart(
  input: HostJobStartInput,
  options: HostJobOptions = {},
): { jobId: string } {
  const clock = options.now ?? Date.now;
  if (!path.isAbsolute(input.repoPath)) {
    throw new Error(`INVALID_REPO_PATH: ${input.repoPath}`);
  }
  const commands = input.kind === "project_gates" ? parseCommands(input.payload) : [parseCustomCommand(input.payload)];
  const timeoutSec = parseTimeoutSec(input.payload);
  const now = clock();
  const targetDataDir = options.hostDataDir ?? defaultJobsDataDir();
  mkdirSync(path.join(targetDataDir, "jobs"), { recursive: true });
  mkdirSync(path.join(targetDataDir, "job-logs"), { recursive: true });
  pruneJobFiles(targetDataDir, MAX_JOBS - 1);
  pruneJobLogs(targetDataDir, MAX_JOB_LOGS - 1);
  const jobId = internalJobId(input, now);
  rememberJobLocation(jobId, targetDataDir);
  const paths = jobPaths(targetDataDir, jobId);
  const manifest: JobManifest = {
    version: 1,
    jobId,
    runId: input.runId,
    nodeExecId: input.nodeExecId,
    repoPath: input.repoPath,
    pid: null,
    pgid: null,
    startToken: randomUUID(),
    startedAt: now,
    heartbeatAt: now,
    processStartTime: null,
    commands,
    commandResults: [],
    currentIndex: 0,
    progressPct: 0,
    logPath: paths.logPath,
    timeoutSec,
    outputTail: "",
    finishedAt: null,
    timedOut: false,
  };
  writeManifest(manifest, targetDataDir);
  const runnerPath = ensureDetachedRunner(targetDataDir);
  const child = spawn(process.execPath, [runnerPath, paths.manifestPath], {
    cwd: input.repoPath,
    detached: true,
    stdio: "ignore",
    env: {
      ...process.env,
      CI: "1",
      WORKFLOW_HARNESS_HOST: "1",
      ...(process.versions["electron"] ? { ELECTRON_RUN_AS_NODE: "1" } : {}),
    },
  });
  child.unref();
  child.on("error", () => {
    if (readDone(targetDataDir, jobId) === null) {
      createDoneExclusive(targetDataDir, jobId, {
        version: 1, jobId, status: "failed", exitCode: null, timedOut: false,
        finishedAt: clock(), outputTail: "detached worker failed to spawn",
        logPath: paths.logPath, commandResults: [], startedAt: now,
      });
    }
  });
  manifest.pid = child.pid ?? null;
  manifest.processStartTime = child.pid ? captureProcessStartTime(child.pid) : null;
  manifest.heartbeatAt = clock();
  const onDisk = readManifest(targetDataDir, jobId);
  if (onDisk === null || onDisk.pid === null) {
    writeManifest(manifest, targetDataDir);
  } else {
    manifest.pgid = onDisk.pgid;
    manifest.processStartTime = onDisk.processStartTime ?? manifest.processStartTime;
    manifest.heartbeatAt = onDisk.heartbeatAt;
  }

  registerWatchedJob({
    jobId,
    dataDir: targetDataDir,
    runId: input.runId,
    nodeExecId: input.nodeExecId,
    commands,
    startedAt: now,
    timeoutSec,
    logPath: paths.logPath,
    options,
    manifest,
  });
  options.onProgress?.({
    jobId,
    runId: input.runId,
    nodeExecId: input.nodeExecId,
    phase: "started",
    at: now,
  });
  return { jobId };
}

export function hostJobPoll(
  input: { readonly jobId: string },
  options: HostJobOptions = {},
): HostJobSnapshot {
  return pollDetachedJob(input, options);
}

export function hostJobCancel(
  input: { readonly jobId: string },
  options: Pick<HostJobOptions, "hostDataDir" | "now"> = {},
): { cancelled: boolean } {
  const jobId = input.jobId;
  const clock = options.now ?? Date.now;
  const dataDir = resolveJobDataDir(jobId, options.hostDataDir);
  const existingDone = readDone(dataDir, jobId);
  if (existingDone !== null) {
    stopDetachedJobWatcher(jobId);
    releaseDetachedJobLease(jobId);
    if (existingDone.status === "cancelled" && !reportedTerminalCancels.has(jobId)) {
      reportedTerminalCancels.add(jobId);
      return { cancelled: true };
    }
    return { cancelled: false };
  }
  const manifest = readManifest(dataDir, jobId);
  if (manifest === null) {
    if (!hasWatchedJob(jobId)) throw new Error(`UNKNOWN_JOB: ${jobId}`);
    const created = createDoneExclusive(dataDir, jobId, {
      version: 1, jobId, status: "cancelled", exitCode: null, timedOut: false,
      finishedAt: clock(), outputTail: "", logPath: null, commandResults: [], startedAt: null,
    });
    stopDetachedJobWatcher(jobId);
    releaseDetachedJobLease(jobId);
    return { cancelled: created };
  }
  writeCancelSentinel(dataDir, jobId, { requestedAt: clock(), reason: "hostJobCancel" });
  const deadline = Date.now() + CANCEL_WAIT_MS;
  for (;;) {
    const done = readDone(dataDir, jobId);
    if (done !== null) {
      const cancelled = done.status === "cancelled";
      if (cancelled) reportedTerminalCancels.add(jobId);
      stopDetachedJobWatcher(jobId);
      releaseDetachedJobLease(jobId);
      return { cancelled };
    }
    if (Date.now() >= deadline) break;
    sleepSync(CANCEL_POLL_STEP_MS);
  }
  const latest = readManifest(dataDir, jobId) ?? manifest;
  if (isManifestIdentityTrusted(latest, clock())) {
    terminateManifestProcesses(latest);
  }
  const created = createDoneExclusive(dataDir, jobId, {
    version: 1,
    jobId,
    status: "cancelled",
    exitCode: null,
    timedOut: false,
    finishedAt: clock(),
    outputTail: latest.outputTail ?? "",
    logPath: latest.logPath ?? null,
    commandResults: latest.commandResults ?? [],
    startedAt: latest.startedAt ?? null,
  });
  const finalDone = readDone(dataDir, jobId);
  stopDetachedJobWatcher(jobId);
  releaseDetachedJobLease(jobId);
  if (!created && finalDone !== null) {
    const cancelled = finalDone.status === "cancelled";
    if (cancelled) reportedTerminalCancels.add(jobId);
    return { cancelled };
  }
  if (created) {
    reportedTerminalCancels.add(jobId);
    return { cancelled: true };
  }
  return { cancelled: false };
}

export async function disposeAllJobs(): Promise<void> {
  await disposeDetachedJobState();
  reportedTerminalCancels.clear();
}
