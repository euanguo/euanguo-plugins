import type { GateStatus, HostJobProgress } from "../../belay-core/domain/index.ts";
import type { HostJobSnapshot } from "../../belay-core/ports/index.ts";
import {
  createDoneExclusive,
  hasJobDoneFile,
  isJobProcessAlive,
  type JobDone,
  type JobMeta,
  type JobProgressFile,
  readJobDone,
  readJobMeta,
  readJobProgress,
} from "./detached-job-store.ts";

/**
 * Per-manager in-process watcher registry for detached gate jobs.
 *
 * Crucial invariant: `detachAll()` stops interval timers ONLY — it NEVER
 * terminates detached child processes, so gates survive parent shutdown.
 */

const MAX_OUTPUT_TAIL = 200_000;
const WATCH_INTERVAL_MS = 200;

interface WatchedEntry {
  readonly jobId: string;
  readonly dataDir: string;
  readonly ledgerId: string;
  timer: ReturnType<typeof setInterval> | null;
  onProgress?: (event: HostJobProgress) => void;
  lastOutputTail: string;
  lastOutputEmit: number;
}

function buildJobSnapshot(
  jobId: string,
  done: JobDone | null,
  meta: JobMeta | null,
  progress: JobProgressFile | null,
): HostJobSnapshot {
  const status: GateStatus = done?.status ?? (meta !== null ? "running" : "failed");
  const exitCode = done !== null ? done.exitCode : null;
  const outputTail = (done?.outputTail ?? progress?.outputTail ?? "").slice(-MAX_OUTPUT_TAIL);
  const logPath = done?.logPath ?? meta?.logPath ?? null;
  const startedAt =
    (typeof done?.startedAt === "number" ? done.startedAt : null) ?? meta?.startedAt ?? 0;
  const finishedAtRaw = done?.finishedAt ?? meta?.finishedAt ?? null;
  const finishedAt = typeof finishedAtRaw === "number" ? finishedAtRaw : undefined;
  const timedOut = done?.timedOut ?? meta?.timedOut ?? status === "timed_out";
  const commandResults = done?.commandResults ?? progress?.commandResults ?? [];
  let progressPct = 100;
  if (status === "running" || status === "cancelled") {
    progressPct = progress?.progressPct ?? 0;
  }
  return {
    jobId,
    ledgerId: done?.ledgerId ?? meta?.ledgerId ?? progress?.ledgerId ?? "",
    status,
    progressPct,
    exitCode,
    outputTail,
    startedAt,
    timedOut,
    commandResults: [...commandResults],
    ...(logPath !== null && logPath.length > 0 ? { logPath } : {}),
    ...(finishedAt !== undefined ? { finishedAt } : {}),
  };
}

function buildCorruptDone(jobId: string, meta: JobMeta | null, now: number): JobDone {
  return {
    version: 1,
    jobId,
    ledgerId: meta?.ledgerId ?? "",
    status: "failed",
    exitCode: null,
    timedOut: false,
    startedAt: meta?.startedAt ?? null,
    finishedAt: now,
    outputTail: "[corrupt .done.json marker]",
    logPath: meta?.logPath ?? null,
    commandResults: [],
  };
}

function markUnexpectedExit(
  dataDir: string,
  jobId: string,
  meta: JobMeta,
  progress: JobProgressFile | null,
  now: number,
): JobDone | null {
  const outputTail = `${progress?.outputTail ?? ""}\n[detached worker exited unexpectedly]`.slice(
    -MAX_OUTPUT_TAIL,
  );
  createDoneExclusive(dataDir, jobId, {
    version: 1,
    jobId,
    ledgerId: meta.ledgerId,
    status: "failed",
    exitCode: null,
    timedOut: false,
    startedAt: meta.startedAt,
    finishedAt: now,
    outputTail,
    logPath: meta.logPath,
    commandResults: progress?.commandResults ?? [],
  });
  return readJobDone(dataDir, jobId);
}

export class JobWatcherRegistry {
  private readonly watched = new Map<string, WatchedEntry>();
  private readonly locations = new Map<string, string>();
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  rememberLocation(jobId: string, dataDir: string): void {
    this.locations.set(jobId, dataDir);
  }

  resolveLocation(jobId: string, explicitDir: string | undefined, fallbackDir: string): string {
    if (explicitDir !== undefined) {
      this.locations.set(jobId, explicitDir);
      return explicitDir;
    }
    return this.locations.get(jobId) ?? fallbackDir;
  }

  has(jobId: string): boolean {
    return this.watched.has(jobId);
  }

  stop(jobId: string): void {
    const entry = this.watched.get(jobId);
    if (entry === undefined) return;
    if (entry.timer !== null) {
      clearInterval(entry.timer);
      entry.timer = null;
    }
    this.watched.delete(jobId);
  }

  register(input: {
    readonly jobId: string;
    readonly dataDir: string;
    readonly ledgerId: string;
    readonly initialOutputTail?: string;
    readonly onProgress?: (event: HostJobProgress) => void;
  }): void {
    this.stop(input.jobId);
    const entry: WatchedEntry = {
      jobId: input.jobId,
      dataDir: input.dataDir,
      ledgerId: input.ledgerId,
      timer: null,
      ...(input.onProgress !== undefined ? { onProgress: input.onProgress } : {}),
      lastOutputTail: input.initialOutputTail ?? "",
      lastOutputEmit: 0,
    };
    this.watched.set(input.jobId, entry);
    this.locations.set(input.jobId, input.dataDir);
    entry.timer = setInterval(() => this.tick(input.jobId), WATCH_INTERVAL_MS);
    entry.timer.unref();
  }

  private finish(
    entry: WatchedEntry,
    done: JobDone,
    meta: JobMeta | null,
    progress: JobProgressFile | null,
    at: number,
  ): void {
    this.stop(entry.jobId);
    const snap = buildJobSnapshot(entry.jobId, done, meta, progress);
    entry.onProgress?.({
      jobId: entry.jobId,
      ledgerId: snap.ledgerId,
      phase: "finished",
      at: done.finishedAt ?? at,
      progressPct: snap.progressPct,
      status: snap.status,
      exitCode: snap.exitCode,
      timedOut: snap.timedOut,
      outputTail: snap.outputTail,
      commandResults: [...snap.commandResults],
      ...(snap.logPath !== undefined ? { logPath: snap.logPath } : {}),
    });
  }

  private tick(jobId: string): void {
    const entry = this.watched.get(jobId);
    if (entry === undefined) return;
    const now = this.now();
    const done = readJobDone(entry.dataDir, jobId);
    const meta = readJobMeta(entry.dataDir, jobId);
    const progress = readJobProgress(entry.dataDir, jobId);

    if (done !== null) {
      this.finish(entry, done, meta, progress, now);
      return;
    }
    if (hasJobDoneFile(entry.dataDir, jobId)) {
      this.finish(entry, buildCorruptDone(jobId, meta, now), meta, progress, now);
      return;
    }
    if (meta === null) {
      const synthetic: JobMeta = {
        version: 1,
        jobId,
        ledgerId: entry.ledgerId,
        repoPath: "",
        pid: null,
        pgid: null,
        startToken: "",
        startedAt: now,
        processStartTime: null,
        commands: [],
        logPath: null,
        timeoutSec: 3600,
        finishedAt: null,
        timedOut: false,
      };
      const failed = markUnexpectedExit(entry.dataDir, jobId, synthetic, progress, now);
      if (failed !== null) {
        this.finish(entry, failed, null, progress, now);
      }
      return;
    }
    if (!isJobProcessAlive(meta, progress, now)) {
      const raced = readJobDone(entry.dataDir, jobId);
      const settled = raced ?? markUnexpectedExit(entry.dataDir, jobId, meta, progress, now);
      if (settled !== null) {
        this.finish(entry, settled, meta, progress, now);
      }
      return;
    }
    const tail = progress?.outputTail ?? "";
    if (tail !== entry.lastOutputTail && now - entry.lastOutputEmit >= WATCH_INTERVAL_MS) {
      entry.lastOutputTail = tail;
      entry.lastOutputEmit = now;
      entry.onProgress?.({
        jobId,
        ledgerId: meta.ledgerId,
        phase: "output",
        at: now,
        progressPct: progress?.progressPct ?? 0,
        outputTail: tail,
      });
    }
  }

  /** Polls a job directly from disk, registering a watcher if still running. */
  poll(input: {
    readonly jobId: string;
    readonly dataDir: string;
    readonly onProgress?: (event: HostJobProgress) => void;
  }): HostJobSnapshot {
    const now = this.now();
    const done = readJobDone(input.dataDir, input.jobId);
    const meta = readJobMeta(input.dataDir, input.jobId);
    const progress = readJobProgress(input.dataDir, input.jobId);

    if (done !== null) {
      this.stop(input.jobId);
      return buildJobSnapshot(input.jobId, done, meta, progress);
    }
    if (hasJobDoneFile(input.dataDir, input.jobId)) {
      this.stop(input.jobId);
      return buildJobSnapshot(
        input.jobId,
        buildCorruptDone(input.jobId, meta, now),
        meta,
        progress,
      );
    }
    if (meta === null) {
      if (!this.watched.has(input.jobId)) {
        throw new Error(`UNKNOWN_JOB: ${input.jobId}`);
      }
      const synthetic: JobMeta = {
        version: 1,
        jobId: input.jobId,
        ledgerId: "",
        repoPath: "",
        pid: null,
        pgid: null,
        startToken: "",
        startedAt: now,
        processStartTime: null,
        commands: [],
        logPath: null,
        timeoutSec: 3600,
        finishedAt: null,
        timedOut: false,
      };
      const failed = markUnexpectedExit(input.dataDir, input.jobId, synthetic, progress, now);
      this.stop(input.jobId);
      return buildJobSnapshot(input.jobId, failed, null, progress);
    }

    const existing = this.watched.get(input.jobId);
    if (existing === undefined) {
      this.register({
        jobId: input.jobId,
        dataDir: input.dataDir,
        ledgerId: meta.ledgerId,
        ...(progress?.outputTail !== undefined ? { initialOutputTail: progress.outputTail } : {}),
        ...(input.onProgress !== undefined ? { onProgress: input.onProgress } : {}),
      });
    } else if (input.onProgress !== undefined) {
      existing.onProgress = input.onProgress;
    }

    if (!isJobProcessAlive(meta, progress, now)) {
      const raced = readJobDone(input.dataDir, input.jobId);
      if (raced !== null) {
        this.stop(input.jobId);
        return buildJobSnapshot(input.jobId, raced, meta, progress);
      }
      const settled = markUnexpectedExit(input.dataDir, input.jobId, meta, progress, now);
      this.stop(input.jobId);
      return buildJobSnapshot(input.jobId, settled, meta, progress);
    }

    return buildJobSnapshot(input.jobId, null, meta, progress);
  }

  /** Stops all in-process watcher timers without killing any detached worker process. */
  detachAll(): void {
    for (const jobId of [...this.watched.keys()]) {
      this.stop(jobId);
    }
  }
}
