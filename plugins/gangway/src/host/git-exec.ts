import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import {
  chmodSync,
  closeSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { delayWithAbort } from "../shared/runtime-utils.ts";

const DEFAULT_GIT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_BUFFER_BYTES = 16 * 1024 * 1024;
const INDEX_LOCK_RETRY_DELAYS_MS = [50, 120, 250] as const;
const SAFE_ID_PATTERN = /^[a-zA-Z0-9._-]{1,128}$/;

const ENV_ALLOWLIST = [
  "PATH",
  "HOME",
  "TMPDIR",
  "TEMP",
  "TMP",
  "LANG",
  "SystemRoot",
  "USER",
  "LOGNAME",
  "PATHEXT",
  "APPDATA",
  "LOCALAPPDATA",
  "USERPROFILE",
  "XDG_CONFIG_HOME",
  "XDG_CACHE_HOME",
] as const;

let cachedEmptyHooksDir: string | null = null;

function resolveEmptyHooksDir(): string {
  if (cachedEmptyHooksDir !== null && existsSync(cachedEmptyHooksDir)) {
    return cachedEmptyHooksDir;
  }
  const dir = mkdtempSync(path.join(tmpdir(), "gangway-hooks-"));
  try {
    chmodSync(dir, 0o700);
  } catch {
    /* ignore chmod failures on filesystems without POSIX bits */
  }
  cachedEmptyHooksDir = dir;
  process.once("exit", () => {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore exit cleanup failures */
    }
  });
  return dir;
}

function buildScrubbedEnv(extraEnv?: Readonly<Record<string, string>>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ENV_ALLOWLIST) {
    const val = process.env[key];
    if (val !== undefined) {
      env[key] = val;
    }
  }
  env.LC_ALL = "C";
  env.LC_MESSAGES = "C";
  env.LANGUAGE = "C";
  env.LANG = "C";
  env.GIT_TERMINAL_PROMPT = "0";
  env.GIT_CONFIG_NOSYSTEM = "1";
  if (extraEnv) {
    for (const [k, v] of Object.entries(extraEnv)) {
      env[k] = v;
    }
  }
  return env;
}

export class GitExecError extends Error {
  readonly code: "GIT_TIMEOUT" | "GIT_ABORTED" | "GIT_FAILED" | "GIT_INVALID_ARG";
  readonly exitCode: number | null;
  readonly stderr: string;

  constructor(
    code: "GIT_TIMEOUT" | "GIT_ABORTED" | "GIT_FAILED" | "GIT_INVALID_ARG",
    message: string,
    exitCode: number | null = null,
    stderr = "",
  ) {
    super(message);
    this.name = "GitExecError";
    this.code = code;
    this.exitCode = exitCode;
    this.stderr = stderr;
  }
}

export interface GitRunOptions {
  readonly cwd: string;
  readonly args: readonly string[];
  readonly stdin?: string | Buffer;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly allowNonZeroExit?: boolean;
  readonly allowLocalBundle?: boolean;
  readonly maxBufferBytes?: number;
  readonly stopCaptureAtBytes?: number;
  readonly extraConfig?: readonly (readonly [string, string])[];
  readonly extraEnv?: Readonly<Record<string, string>>;
  readonly retryIndexLock?: boolean;
}

export interface GitBufferResult {
  readonly exitCode: number;
  readonly stdout: Buffer;
  readonly stderr: string;
  readonly captureTruncated: boolean;
}

export interface GitTextResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly captureTruncated: boolean;
}

export function isIndexLockError(stderr: string): boolean {
  return /index\.lock|Unable to create ['"]?[^'"]*\.lock['"]?|Another git process seems to be running/i.test(
    stderr,
  );
}

function delayWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  return delayWithAbort(ms, signal, () => new GitExecError("GIT_ABORTED", "Git operation aborted."));
}

/** Generate a collision-resistant suffix for temp files and scratch dirs. */
export function makeTempSuffix(): string {
  return `${process.pid}.${Date.now()}.${randomBytes(6).toString("hex")}`;
}

function buildGitArgv(options: GitRunOptions): string[] {
  const prefix = [
    "-c",
    "core.quotepath=false",
    "-c",
    "core.autocrlf=false",
    "-c",
    "core.fsmonitor=false",
    "-c",
    `core.hooksPath=${resolveEmptyHooksDir()}`,
    "-c",
    "diff.external=",
    "-c",
    `protocol.file.allow=${options.allowLocalBundle ? "user" : "never"}`,
  ];
  if (options.extraConfig) {
    for (const [key, value] of options.extraConfig) {
      prefix.push("-c", `${key}=${value}`);
    }
  }
  return [...prefix, ...options.args];
}

function runGitBufferOnce(options: GitRunOptions): Promise<GitBufferResult> {
  if (options.signal?.aborted) {
    return Promise.reject(new GitExecError("GIT_ABORTED", "Git operation aborted."));
  }

  const argv = buildGitArgv(options);
  const timeoutMs = options.timeoutMs ?? DEFAULT_GIT_TIMEOUT_MS;
  const maxBufferBytes = options.maxBufferBytes ?? DEFAULT_MAX_BUFFER_BYTES;
  const stopCaptureAtBytes = options.stopCaptureAtBytes;
  const env = buildScrubbedEnv(options.extraEnv);

  return new Promise((resolve, reject) => {
    const child = spawn("git", argv, {
      cwd: path.resolve(options.cwd),
      env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let captureTruncated = false;
    let settled = false;
    let timedOut = false;
    let aborted = false;
    let bufferOverflow = false;
    let killTimer: ReturnType<typeof setTimeout> | null = null;

    const killChild = () => {
      if (child.killed || child.exitCode !== null) return;
      try {
        child.kill("SIGTERM");
      } catch {
        /* ignore */
      }
      killTimer = setTimeout(() => {
        if (child.exitCode === null) {
          try {
            child.kill("SIGKILL");
          } catch {
            /* ignore */
          }
        }
      }, 250);
    };

    const cleanup = () => {
      clearTimeout(timeoutTimer);
      if (killTimer !== null) clearTimeout(killTimer);
      options.signal?.removeEventListener("abort", onAbort);
    };

    const onAbort = () => {
      if (settled) return;
      aborted = true;
      killChild();
    };

    const timeoutTimer = setTimeout(() => {
      if (settled) return;
      timedOut = true;
      killChild();
    }, timeoutMs);

    options.signal?.addEventListener("abort", onAbort, { once: true });

    child.stdout.on("data", (chunk: Buffer) => {
      if (captureTruncated) return;
      if (stopCaptureAtBytes !== undefined && stdoutBytes + chunk.length > stopCaptureAtBytes) {
        const remaining = stopCaptureAtBytes - stdoutBytes;
        if (remaining > 0) {
          stdoutChunks.push(chunk.subarray(0, remaining));
          stdoutBytes += remaining;
        }
        captureTruncated = true;
        killChild();
        return;
      }
      if (stdoutBytes + chunk.length > maxBufferBytes) {
        bufferOverflow = true;
        killChild();
        return;
      }
      stdoutChunks.push(chunk);
      stdoutBytes += chunk.length;
    });

    child.stderr.on("data", (chunk: Buffer) => {
      if (stderrBytes >= 256 * 1024) return;
      const keep = chunk.subarray(0, 256 * 1024 - stderrBytes);
      stderrChunks.push(keep);
      stderrBytes += keep.length;
    });

    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new GitExecError("GIT_FAILED", `Failed to spawn git: ${err.message}`));
    });

    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      cleanup();

      const stderr = Buffer.concat(stderrChunks).toString("utf8");
      if (aborted) {
        reject(new GitExecError("GIT_ABORTED", "Git operation aborted.", code, stderr));
        return;
      }
      if (timedOut) {
        reject(
          new GitExecError(
            "GIT_TIMEOUT",
            `git ${options.args[0] ?? ""} timed out after ${timeoutMs}ms`,
            code,
            stderr,
          ),
        );
        return;
      }
      if (bufferOverflow) {
        reject(
          new GitExecError(
            "GIT_FAILED",
            `git ${options.args[0] ?? ""} output exceeded ${maxBufferBytes} bytes`,
            code,
            stderr,
          ),
        );
        return;
      }

      const exitCode = code ?? 1;
      if (exitCode !== 0 && !options.allowNonZeroExit && !captureTruncated) {
        reject(
          new GitExecError(
            "GIT_FAILED",
            `git ${options.args[0] ?? ""} failed (exit ${exitCode}): ${stderr.trim()}`,
            exitCode,
            stderr,
          ),
        );
        return;
      }

      resolve({
        exitCode: captureTruncated ? 0 : exitCode,
        stdout: Buffer.concat(stdoutChunks),
        stderr,
        captureTruncated,
      });
    });

    child.stdin.on("error", () => {
      /* Child may exit early before consuming all stdin (e.g. truncated diff or empty input). */
    });
    if (options.stdin !== undefined) {
      child.stdin.end(options.stdin);
    } else {
      child.stdin.end();
    }
  });
}

export async function runGitBuffer(options: GitRunOptions): Promise<GitBufferResult> {
  const maxRetries = options.retryIndexLock ? INDEX_LOCK_RETRY_DELAYS_MS.length : 0;
  let attempt = 0;
  while (true) {
    try {
      const res = await runGitBufferOnce(options);
      if (
        res.exitCode !== 0 &&
        attempt < maxRetries &&
        isIndexLockError(res.stderr)
      ) {
        await delayWithSignal(INDEX_LOCK_RETRY_DELAYS_MS[attempt]!, options.signal);
        attempt += 1;
        continue;
      }
      return res;
    } catch (err) {
      if (
        err instanceof GitExecError &&
        err.code === "GIT_FAILED" &&
        attempt < maxRetries &&
        isIndexLockError(err.stderr)
      ) {
        await delayWithSignal(INDEX_LOCK_RETRY_DELAYS_MS[attempt]!, options.signal);
        attempt += 1;
        continue;
      }
      throw err;
    }
  }
}

export async function runGit(options: GitRunOptions): Promise<GitTextResult> {
  const res = await runGitBuffer(options);
  return {
    exitCode: res.exitCode,
    stdout: res.stdout.toString("utf8"),
    stderr: res.stderr,
    captureTruncated: res.captureTruncated,
  };
}

/**
 * Run a git command and count total stdout bytes by streaming chunks without
 * retaining stdout in RAM or writing temporary files to disk.
 */
export function runGitCountStdoutBytes(
  options: Omit<GitRunOptions, "maxBufferBytes" | "stopCaptureAtBytes" | "retryIndexLock">,
): Promise<{
  readonly exitCode: number;
  readonly stdoutBytes: number;
  readonly stderr: string;
}> {
  if (options.signal?.aborted) {
    return Promise.reject(new GitExecError("GIT_ABORTED", "Git operation aborted."));
  }

  const argv = buildGitArgv(options);
  const timeoutMs = options.timeoutMs ?? DEFAULT_GIT_TIMEOUT_MS;
  const env = buildScrubbedEnv(options.extraEnv);

  return new Promise((resolve, reject) => {
    const child = spawn("git", argv, {
      cwd: path.resolve(options.cwd),
      env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let settled = false;
    let timedOut = false;
    let aborted = false;
    let killTimer: ReturnType<typeof setTimeout> | null = null;

    const killChild = () => {
      if (child.killed || child.exitCode !== null) return;
      try {
        child.kill("SIGTERM");
      } catch {
        /* ignore */
      }
      killTimer = setTimeout(() => {
        if (child.exitCode === null) {
          try {
            child.kill("SIGKILL");
          } catch {
            /* ignore */
          }
        }
      }, 250);
    };

    const cleanup = () => {
      clearTimeout(timeoutTimer);
      if (killTimer !== null) clearTimeout(killTimer);
      options.signal?.removeEventListener("abort", onAbort);
    };

    const onAbort = () => {
      if (settled) return;
      aborted = true;
      killChild();
    };

    const timeoutTimer = setTimeout(() => {
      if (settled) return;
      timedOut = true;
      killChild();
    }, timeoutMs);

    options.signal?.addEventListener("abort", onAbort, { once: true });

    child.stdout.on("data", (chunk: Buffer) => {
      stdoutBytes += chunk.length;
    });

    child.stderr.on("data", (chunk: Buffer) => {
      if (stderrBytes >= 256 * 1024) return;
      const keep = chunk.subarray(0, 256 * 1024 - stderrBytes);
      stderrChunks.push(keep);
      stderrBytes += keep.length;
    });

    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new GitExecError("GIT_FAILED", `Failed to spawn git: ${err.message}`));
    });

    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      cleanup();

      const stderr = Buffer.concat(stderrChunks).toString("utf8");
      if (aborted) {
        reject(new GitExecError("GIT_ABORTED", "Git operation aborted.", code, stderr));
        return;
      }
      if (timedOut) {
        reject(
          new GitExecError(
            "GIT_TIMEOUT",
            `git ${options.args[0] ?? ""} timed out after ${timeoutMs}ms`,
            code,
            stderr,
          ),
        );
        return;
      }
      const exitCode = code ?? 1;
      if (exitCode !== 0 && !options.allowNonZeroExit) {
        reject(
          new GitExecError(
            "GIT_FAILED",
            `git ${options.args[0] ?? ""} failed (exit ${exitCode}): ${stderr.trim()}`,
            exitCode,
            stderr,
          ),
        );
        return;
      }
      resolve({ exitCode, stdoutBytes, stderr });
    });

    child.stdin.on("error", () => {
      /* Child may exit early before consuming stdin. */
    });
    if (options.stdin !== undefined) {
      child.stdin.end(options.stdin);
    } else {
      child.stdin.end();
    }
  });
}

/**
 * Batch-read git blob contents via a single `git cat-file --batch` subprocess
 * instead of spawning one `git cat-file blob` process per file.
 */
export async function runGitBatchBlobs(
  repoPath: string,
  oids: readonly string[],
  options: { readonly maxBufferBytes?: number; readonly signal?: AbortSignal } = {},
): Promise<Map<string, Buffer>> {
  const unique = [
    ...new Set(oids.map((s) => s.trim().toLowerCase()).filter((s) => /^[0-9a-f]{40,64}$/i.test(s))),
  ];
  const result = new Map<string, Buffer>();
  if (unique.length === 0) return result;

  const res = await runGitBuffer({
    cwd: repoPath,
    args: ["cat-file", "--batch"],
    stdin: `${unique.join("\n")}\n`,
    maxBufferBytes: options.maxBufferBytes ?? 64 * 1024 * 1024,
    allowNonZeroExit: true,
    ...(options.signal ? { signal: options.signal } : {}),
  });
  if (res.exitCode !== 0 || res.stdout.length === 0) return result;

  const buf = res.stdout;
  let offset = 0;
  while (offset < buf.length) {
    const nl = buf.indexOf(0x0a, offset);
    if (nl < 0) break;
    const header = buf.subarray(offset, nl).toString("utf8").trim();
    offset = nl + 1;
    if (!header) continue;
    if (header.endsWith(" missing") || header.endsWith(" ambiguous")) {
      continue;
    }
    const parts = header.split(" ");
    const oid = parts[0]?.toLowerCase() ?? "";
    const kind = parts[1] ?? "";
    const size = Number.parseInt(parts[2] ?? "", 10);
    if (!Number.isFinite(size) || size < 0 || offset + size > buf.length) {
      break;
    }
    if (kind === "blob" && oid) {
      result.set(oid, buf.subarray(offset, offset + size));
    }
    offset += size;
    if (offset < buf.length && buf[offset] === 0x0a) {
      offset += 1;
    }
  }
  return result;
}

/**
 * Per-repo in-process FIFO async mutex keyed by canonicalized path.
 * Serializes mutating git operations across concurrent RPCs in the worker.
 */
const repoMutexChains = new Map<string, Promise<unknown>>();

function canonicalMutexKey(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}

export async function withRepoMutex<T>(
  repoPath: string,
  fn: () => Promise<T>,
): Promise<T> {
  const key = canonicalMutexKey(repoPath);
  const previous = repoMutexChains.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => gate, () => gate);
  repoMutexChains.set(key, tail);

  await previous.catch(() => undefined);
  try {
    return await fn();
  } finally {
    release();
    if (repoMutexChains.get(key) === tail) {
      repoMutexChains.delete(key);
    }
  }
}

export function assertSafeId(id: string, label: string): string {
  if (!SAFE_ID_PATTERN.test(id) || id === "." || id === ".." || id.includes("..")) {
    throw new GitExecError("GIT_INVALID_ARG", `Invalid ${label}: contains unsafe characters.`);
  }
  return id;
}

export function assertSafeRefArg(ref: string, label = "ref"): string {
  if (
    typeof ref !== "string" ||
    ref.length === 0 ||
    ref.startsWith("-") ||
    /[\u0000-\u0020\u007f]/.test(ref)
  ) {
    throw new GitExecError("GIT_INVALID_ARG", `Unsafe ${label} argument: ${ref}`);
  }
  return ref;
}

export function isInsideDirectory(rootDir: string, candidatePath: string): boolean {
  const rel = path.relative(rootDir, candidatePath);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

export const BINARY_PROBE_BYTES = 8192;

/** Probe the first 8 KiB of a regular file for NUL bytes to detect binary content. */
export function fileHasNulInHead(absPath: string): boolean {
  let fd: number | null = null;
  try {
    const stat = lstatSync(absPath);
    if (!stat.isFile()) return false;
    fd = openSync(absPath, "r");
    const buf = Buffer.allocUnsafe(Math.min(stat.size, BINARY_PROBE_BYTES));
    const read = readSync(fd, buf, 0, buf.length, 0);
    return buf.subarray(0, read).includes(0);
  } catch {
    return false;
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

/**
 * Resolve the nearest existing ancestor of `targetPath` via `realpathSync`
 * and re-append trailing non-existent segments.
 */
export function realpathNearestExisting(targetPath: string): string | null {
  let cursor = path.resolve(targetPath);
  const tail: string[] = [];
  while (true) {
    let exists = false;
    try {
      lstatSync(cursor);
      exists = true;
    } catch {
      const parent = path.dirname(cursor);
      if (parent === cursor) return null;
      tail.unshift(path.basename(cursor));
      cursor = parent;
    }
    if (exists) {
      try {
        const realBase = realpathSync(cursor);
        return tail.length === 0 ? realBase : path.join(realBase, ...tail);
      } catch {
        // Reject existing entries whose target cannot be resolved (e.g. dangling symlinks).
        return null;
      }
    }
  }
}

const ALLOWED_ROOT_CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

function hasSafeAbsoluteSyntax(rawPath: string): boolean {
  if (typeof rawPath !== "string" || rawPath.length === 0) return false;
  if (ALLOWED_ROOT_CONTROL_CHAR_RE.test(rawPath)) return false;
  if (!path.isAbsolute(rawPath)) return false;
  const segments = rawPath.replace(/\\/g, "/").split("/");
  return !segments.includes("..");
}

/**
 * Verify `targetPath` resolves strictly inside one of `allowedRoots` after
 * canonicalizing both paths via `realpathNearestExisting` (preventing macOS
 * `/var` <-> `/private/var` and `/tmp` <-> `/private/tmp` lexical mismatches
 * while still rejecting `..`, control chars, and dangling/escaping symlinks).
 */
export function isRealPathWithinAllowedRoots(
  targetPath: string,
  allowedRoots: readonly string[],
): boolean {
  if (!hasSafeAbsoluteSyntax(targetPath)) return false;
  const resolvedTarget = realpathNearestExisting(targetPath);
  if (!resolvedTarget) return false;
  for (const rawRoot of allowedRoots) {
    const root = rawRoot.trim();
    if (!hasSafeAbsoluteSyntax(root)) continue;
    const resolvedRoot = realpathNearestExisting(root);
    if (!resolvedRoot) continue;
    if (isInsideDirectory(resolvedRoot, resolvedTarget)) {
      return true;
    }
  }
  return false;
}

/**
 * Ensure `candidatePath` (after resolving its nearest existing ancestor via
 * `realpathSync`) stays strictly anchored inside `rootDir`.
 */
export function resolveContainedRealPath(
  rootDir: string,
  candidatePath: string,
): { readonly realRoot: string; readonly resolvedPath: string } {
  const realRoot = realpathNearestExisting(rootDir);
  const resolvedPath = realpathNearestExisting(candidatePath);
  if (!realRoot || !resolvedPath) {
    throw new GitExecError(
      "GIT_INVALID_ARG",
      `PATH_OUTSIDE_ROOT: cannot resolve real path for ${candidatePath}`,
    );
  }
  if (!isInsideDirectory(realRoot, resolvedPath)) {
    throw new GitExecError(
      "GIT_INVALID_ARG",
      `PATH_OUTSIDE_ROOT: ${candidatePath} escapes ${rootDir}`,
    );
  }
  return { realRoot, resolvedPath };
}

/** Batch-verify candidate SHAs or refs using `git cat-file --batch-check`. */
export async function filterExistingCommitShas(
  repoPath: string,
  candidates: readonly string[],
  signal?: AbortSignal,
): Promise<string[]> {
  const unique = [...new Set(candidates.map((s) => s.trim()).filter((s) => /^[0-9a-f]{7,64}$/i.test(s)))];
  if (unique.length === 0) return [];
  const res = await runGit({
    cwd: repoPath,
    args: ["cat-file", "--batch-check=%(objectname) %(objecttype)"],
    stdin: `${unique.join("\n")}\n`,
    allowNonZeroExit: true,
    ...(signal ? { signal } : {}),
  });
  const commits: string[] = [];
  const seen = new Set<string>();
  for (const line of res.stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.endsWith(" missing")) continue;
    const spaceIdx = trimmed.indexOf(" ");
    if (spaceIdx <= 0) continue;
    const oid = trimmed.slice(0, spaceIdx);
    const kind = trimmed.slice(spaceIdx + 1);
    if (kind === "commit" && !seen.has(oid)) {
      seen.add(oid);
      commits.push(oid);
    }
  }
  return commits;
}

/** Slice a Buffer to <= maxBytes without splitting a multi-byte UTF-8 character. */
export function sliceUtf8Buffer(buf: Buffer, maxBytes: number): Buffer {
  if (buf.length <= maxBytes) return buf;
  let end = Math.max(0, maxBytes);
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) {
    end -= 1;
  }
  return buf.subarray(0, end);
}
