import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import type {
  HostJobCancelInput,
  HostJobCommand,
  HostJobSnapshot,
  HostJobStartInput,
  HostJobStatusInput,
} from "../../belay-core/ports/index.ts";
import { sha256Hex } from "../support/hash.ts";
import {
  captureProcessStartTime,
  createDoneExclusive,
  defaultJobsDataDir,
  isJobIdentityTrusted,
  type JobMeta,
  jobPaths,
  MAX_JOB_LOGS,
  MAX_JOBS,
  pruneJobFiles,
  pruneJobLogs,
  readJobDone,
  readJobMeta,
  readJobProgress,
  terminateJobProcesses,
  writeCancelSentinel,
  writeJobMeta,
  writeJobPid,
  writeJobProgress,
} from "./detached-job-store.ts";
import { JobWatcherRegistry } from "./detached-job-watcher.ts";
import { ensureDetachedRunner } from "./detached-runner-source.ts";

const DEFAULT_TIMEOUT_SEC = 60 * 60;
const MAX_TIMEOUT_SEC = 6 * 60 * 60;
const MAX_COMMANDS_PER_JOB = 32;
const MAX_COMMAND_LEN = 1_000;
const CANCEL_WAIT_MS = 600;
const CANCEL_POLL_STEP_MS = 40;
const DEFAULT_WAIT_POLL_MS = 50;

const TERMINAL_STATUSES = new Set(["passed", "failed", "cancelled", "timed_out"]);

export interface HostJobManagerOptions {
  readonly hostDataDir?: string;
  readonly now?: () => number;
}

export interface WaitForCompletionInput {
  readonly jobId: string;
  readonly hostDataDir?: string;
  readonly timeoutMs?: number;
  readonly pollIntervalMs?: number;
}

function validateCommands(commands: readonly HostJobCommand[]): HostJobCommand[] {
  if (commands.length === 0) {
    throw new Error("INVALID_JOB_COMMANDS: commands must be non-empty");
  }
  if (commands.length > MAX_COMMANDS_PER_JOB) {
    throw new Error(`INVALID_JOB_COMMANDS: at most ${MAX_COMMANDS_PER_JOB} commands per job`);
  }
  const normalized: HostJobCommand[] = [];
  for (const cmd of commands) {
    if (typeof cmd === "string") {
      const trimmed = cmd.trim();
      if (trimmed.length === 0 || trimmed.length > MAX_COMMAND_LEN) {
        throw new Error("INVALID_JOB_COMMANDS: command string length is invalid");
      }
      normalized.push(trimmed);
      continue;
    }
    if (!Array.isArray(cmd) || cmd.length === 0) {
      throw new Error("INVALID_JOB_COMMANDS: argv command must be a non-empty array");
    }
    const argv: string[] = [];
    for (const part of cmd) {
      if (typeof part !== "string" || part.length === 0) {
        throw new Error("INVALID_JOB_COMMANDS: argv entries must be non-empty strings");
      }
      argv.push(part);
    }
    normalized.push(argv);
  }
  return normalized;
}

function sleepAsync(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function createJobId(ledgerId: string, now: number): string {
  return `job_${sha256Hex(`${ledgerId}:${now}:${randomUUID()}`).slice(0, 24)}`;
}

/**
 * Manages detached gate runner jobs with atomic `O_EXCL` completion markers,
 * PID-identity verification, `.cancel` sentinels, and non-destructive `dispose()`.
 */
export class HostJobManager {
  private readonly defaultDataDir: string;
  private readonly now: () => number;
  private readonly watchers: JobWatcherRegistry;
  private readonly reportedTerminalCancels = new Set<string>();

  constructor(options: HostJobManagerOptions = {}) {
    this.defaultDataDir = options.hostDataDir ?? defaultJobsDataDir();
    this.now = options.now ?? Date.now;
    this.watchers = new JobWatcherRegistry(this.now);
  }

  start(input: HostJobStartInput): { readonly jobId: string } {
    if (!path.isAbsolute(input.repoPath)) {
      throw new Error(`INVALID_REPO_PATH: ${input.repoPath}`);
    }
    const commands = validateCommands(input.commands);
    const timeoutSec =
      input.timeoutSec !== undefined
        ? Math.min(MAX_TIMEOUT_SEC, Math.max(1, Math.trunc(input.timeoutSec)))
        : DEFAULT_TIMEOUT_SEC;

    const targetDir = input.hostDataDir ?? this.defaultDataDir;
    mkdirSync(path.join(targetDir, "jobs"), { recursive: true });
    mkdirSync(path.join(targetDir, "job-logs"), { recursive: true });
    pruneJobFiles(targetDir, MAX_JOBS - 1);
    pruneJobLogs(targetDir, MAX_JOB_LOGS - 1);

    const startedAt = this.now();
    const jobId = createJobId(input.ledgerId, startedAt);
    this.watchers.rememberLocation(jobId, targetDir);
    const paths = jobPaths(targetDir, jobId);

    const meta: JobMeta = {
      version: 1,
      jobId,
      ledgerId: input.ledgerId,
      repoPath: input.repoPath,
      pid: null,
      pgid: null,
      startToken: randomUUID(),
      startedAt,
      processStartTime: null,
      commands,
      logPath: paths.logPath,
      timeoutSec,
      finishedAt: null,
      timedOut: false,
    };
    writeJobMeta(targetDir, meta);
    writeJobProgress(targetDir, {
      version: 1,
      jobId,
      ledgerId: input.ledgerId,
      heartbeatAt: startedAt,
      currentIndex: 0,
      progressPct: 0,
      outputTail: "",
      commandResults: [],
    });

    const runnerPath = ensureDetachedRunner(targetDir);
    const runnerEnv: NodeJS.ProcessEnv = {
      ...process.env,
      CI: "1",
      BELAY_HOST: "1",
    };
    delete runnerEnv.BELAY_SEAT_TOKEN;
    delete runnerEnv.BELAY_SEAT_TOKEN_FILE;
    const child = spawn(process.execPath, [runnerPath, paths.metaPath], {
      cwd: input.repoPath,
      detached: true,
      stdio: "ignore",
      env: runnerEnv,
    });
    child.unref();
    child.on("error", () => {
      if (readJobDone(targetDir, jobId) === null) {
        createDoneExclusive(targetDir, jobId, {
          version: 1,
          jobId,
          ledgerId: input.ledgerId,
          status: "failed",
          exitCode: null,
          timedOut: false,
          startedAt,
          finishedAt: this.now(),
          outputTail: "detached worker failed to spawn",
          logPath: paths.logPath,
          commandResults: [],
        });
      }
    });

    const pid = child.pid ?? null;
    const processStartTime = pid !== null ? captureProcessStartTime(pid) : null;
    writeJobPid(targetDir, jobId, pid, processStartTime);

    this.watchers.register({
      jobId,
      dataDir: targetDir,
      ledgerId: input.ledgerId,
      ...(input.onProgress !== undefined ? { onProgress: input.onProgress } : {}),
    });
    input.onProgress?.({
      jobId,
      ledgerId: input.ledgerId,
      phase: "started",
      at: startedAt,
      progressPct: 0,
    });
    return { jobId };
  }

  status(input: HostJobStatusInput): HostJobSnapshot {
    const dataDir = this.watchers.resolveLocation(
      input.jobId,
      input.hostDataDir,
      this.defaultDataDir,
    );
    return this.watchers.poll({
      jobId: input.jobId,
      dataDir,
      ...(input.onProgress !== undefined ? { onProgress: input.onProgress } : {}),
    });
  }

  async cancel(input: HostJobCancelInput): Promise<{ readonly cancelled: boolean }> {
    const dataDir = this.watchers.resolveLocation(
      input.jobId,
      input.hostDataDir,
      this.defaultDataDir,
    );
    const existingDone = readJobDone(dataDir, input.jobId);
    if (existingDone !== null) {
      this.watchers.stop(input.jobId);
      if (existingDone.status === "cancelled" && !this.reportedTerminalCancels.has(input.jobId)) {
        this.reportedTerminalCancels.add(input.jobId);
        return { cancelled: true };
      }
      return { cancelled: false };
    }

    const meta = readJobMeta(dataDir, input.jobId);
    if (meta === null) {
      if (!this.watchers.has(input.jobId)) {
        throw new Error(`UNKNOWN_JOB: ${input.jobId}`);
      }
      const created = createDoneExclusive(dataDir, input.jobId, {
        version: 1,
        jobId: input.jobId,
        status: "cancelled",
        exitCode: null,
        timedOut: false,
        startedAt: null,
        finishedAt: this.now(),
        outputTail: "",
        logPath: null,
        commandResults: [],
      });
      this.watchers.stop(input.jobId);
      return { cancelled: created };
    }

    writeCancelSentinel(dataDir, input.jobId, { requestedAt: this.now(), reason: "hostJobCancel" });
    const deadline = Date.now() + CANCEL_WAIT_MS;
    while (Date.now() < deadline) {
      const done = readJobDone(dataDir, input.jobId);
      if (done !== null) {
        const cancelled = done.status === "cancelled";
        if (cancelled) this.reportedTerminalCancels.add(input.jobId);
        this.watchers.stop(input.jobId);
        return { cancelled };
      }
      await sleepAsync(CANCEL_POLL_STEP_MS);
    }

    const latestMeta = readJobMeta(dataDir, input.jobId) ?? meta;
    const latestProgress = readJobProgress(dataDir, input.jobId);
    if (isJobIdentityTrusted(latestMeta, latestProgress, this.now())) {
      terminateJobProcesses(latestMeta);
    }
    const created = createDoneExclusive(dataDir, input.jobId, {
      version: 1,
      jobId: input.jobId,
      ledgerId: latestMeta.ledgerId,
      status: "cancelled",
      exitCode: null,
      timedOut: false,
      startedAt: latestMeta.startedAt,
      finishedAt: this.now(),
      outputTail: latestProgress?.outputTail ?? "",
      logPath: latestMeta.logPath,
      commandResults: latestProgress?.commandResults ?? [],
    });
    const finalDone = readJobDone(dataDir, input.jobId);
    this.watchers.stop(input.jobId);
    if (created || finalDone?.status === "cancelled") {
      this.reportedTerminalCancels.add(input.jobId);
      return { cancelled: true };
    }
    return { cancelled: false };
  }

  async waitForCompletion(input: WaitForCompletionInput): Promise<HostJobSnapshot> {
    const pollMs = Math.max(10, input.pollIntervalMs ?? DEFAULT_WAIT_POLL_MS);
    const timeoutMs = input.timeoutMs ?? 30_000;
    const deadline = Date.now() + timeoutMs;

    while (true) {
      const snapshot = this.status({
        jobId: input.jobId,
        ...(input.hostDataDir !== undefined ? { hostDataDir: input.hostDataDir } : {}),
      });
      if (TERMINAL_STATUSES.has(snapshot.status)) {
        return snapshot;
      }
      if (Date.now() >= deadline) {
        throw new Error(`JOB_WAIT_TIMEOUT: ${input.jobId} still ${snapshot.status}`);
      }
      await sleepAsync(pollMs);
    }
  }

  /**
   * Detaches all in-process watchers and timers WITHOUT killing detached child processes.
   * A new `HostJobManager` instance pointing at the same `hostDataDir` can observe completion.
   */
  dispose(): void {
    this.watchers.detachAll();
    this.reportedTerminalCancels.clear();
  }
}

export function createHostJobManager(options: HostJobManagerOptions = {}): HostJobManager {
  return new HostJobManager(options);
}
