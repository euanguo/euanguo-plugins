import { execFile } from "node:child_process";
import {
  chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { digestFile, hashTree, sha256Lines } from "../support/hash.ts";

/**
 * The only way this plugin is allowed to invoke git.
 *
 * Hardening is not advice to callers: every invocation injects the same
 * configuration before the caller's own arguments, so a repository can never
 * re-enable hooks, fsmonitor, or the untracked cache for a harness command.
 * `git push` is refused outright, and every call is bounded by an explicit
 * timeout plus an abort signal — no GNU `timeout` binary, no leaked child.
 */

const MAX_BUFFER_BYTES = 64 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 30_000;
const STALE_HOOKS_DIR_MS = 24 * 60 * 60 * 1000;
const FORBIDDEN_ARGUMENTS: ReadonlySet<string> = new Set(["push"]);


export interface GitInvocation {
  readonly cwd: string;
  readonly args: readonly string[];
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly env?: Readonly<Record<string, string>>;
}

export interface GitResult {
  readonly ok: boolean;
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
  readonly timedOut: boolean;
}

export interface GitDirectory {
  /** Per-worktree git directory (`.git/worktrees/<name>` for a linked worktree). */
  readonly gitDir: string;
  /** Shared `.git` directory that owns config, hooks, and info. */
  readonly commonDir: string;
  readonly repoRoot: string;
}

export interface GitMetadataSnapshot {
  readonly configDigest: string;
  readonly hooksDigest: string;
  readonly infoDigest: string;
  readonly attributesDigest: string;
  /** One digest over all four groups; this is what a tree fingerprint stores. */
  readonly digest: string;
  readonly capturedAt: number;
  readonly gitDir: string | null;
  readonly commonDir: string | null;
}

let hooksDirectory: string | null = null;

function pruneStaleHookDirectories(base: string, now: number): void {
  let entries: string[];
  try {
    entries = readdirSync(base);
  } catch {
    return;
  }
  for (const entry of entries) {
    const absolute = path.join(base, entry);
    try {
      const stats = lstatSync(absolute);
      if (now - stats.mtimeMs > STALE_HOOKS_DIR_MS) {
        rmSync(absolute, { recursive: true, force: true });
      }
    } catch {
      // A racing process removed it first; nothing to prune.
    }
  }
}

/**
 * A guaranteed-empty, owner-only hooks directory.
 *
 * `mkdtemp` guarantees the name did not exist, so nothing can have planted a
 * hook in it before git reads it. The directory is created once per process and
 * reused; stale siblings from crashed runs are pruned best-effort.
 */
export function emptyHooksDirectory(): string {
  if (hooksDirectory !== null) return hooksDirectory;
  const base = path.join(os.tmpdir(), "workflow-harness-empty-hooks");
  mkdirSync(base, { recursive: true, mode: 0o700 });
  chmodSync(base, 0o700);
  pruneStaleHookDirectories(base, Date.now());
  const fresh = mkdtempSync(path.join(base, "run-"));
  chmodSync(fresh, 0o700);
  if (readdirSync(fresh).length !== 0) {
    throw new Error(
      `workflow-harness hooks isolation: ${fresh} is not empty after creation`,
    );
  }
  hooksDirectory = fresh;
  return fresh;
}

export function gitEnvironment(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_PAGER: "cat",
    GIT_EDITOR: "true",
    GIT_MERGE_AUTOEDIT: "no",
  };
}

function assertAllowedArguments(args: readonly string[]): void {
  for (const arg of args) {
    if (FORBIDDEN_ARGUMENTS.has(arg.trim().toLowerCase())) {
      throw new Error(
        "workflow-harness host: git push is forbidden; the harness never touches a remote",
      );
    }
  }
}

export function runGit(invocation: GitInvocation): Promise<GitResult> {
  assertAllowedArguments(invocation.args);
  // Injected before caller args, so a repository config cannot re-enable any of
  // these for a harness command.
  const args = [
    "-c",
    "core.quotepath=false",
    "-c",
    `core.hooksPath=${emptyHooksDirectory()}`,
    "-c",
    "core.fsmonitor=false",
    "-c",
    "core.untrackedCache=false",
    "-c",
    "core.ignoreStat=false",
    "-c",
    "core.pager=cat",
    ...invocation.args,
  ];
  const options = {
    cwd: invocation.cwd,
    env: { ...gitEnvironment(), ...(invocation.env ?? {}) },
    encoding: "utf8" as const,
    maxBuffer: MAX_BUFFER_BYTES,
    timeout: invocation.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    killSignal: "SIGKILL" as const,
    windowsHide: true,
    ...(invocation.signal === undefined ? {} : { signal: invocation.signal }),
  };

  return new Promise<GitResult>((resolve, reject) => {
    execFile("git", args, options, (error, stdout, stderr) => {
      const aborted = invocation.signal?.aborted === true;
      if (aborted) {
        reject(new Error("workflow-harness host: git invocation aborted"));
        return;
      }
      if (error === null) {
        resolve({ ok: true, stdout, stderr, exitCode: 0, timedOut: false });
        return;
      }

      const failure = error as NodeJS.ErrnoException & {
        readonly killed?: boolean;
        readonly code?: string | number | null;
      };
      if (failure.code === "ENOENT") {
        reject(new Error("workflow-harness host: git executable not found"));
        return;
      }
      const timedOut = failure.killed === true;
      const exitCode =
        typeof failure.code === "number"
          ? failure.code
          : timedOut
            ? 124
            : 1;
      resolve({
        ok: false,
        stdout,
        stderr: stderr.length > 0 ? stderr : failure.message,
        exitCode,
        timedOut,
      });
    });
  });
}

export class GitCommandError extends Error {
  readonly exitCode: number;
  readonly stderr: string;

  constructor(label: string, result: GitResult) {
    super(`${label}: ${result.stderr.trim() || `exit ${result.exitCode}`}`);
    this.name = "GitCommandError";
    this.exitCode = result.exitCode;
    this.stderr = result.stderr;
  }
}

export async function requireGit(
  invocation: GitInvocation,
  label = "git",
): Promise<GitResult> {
  const result = await runGit(invocation);
  if (!result.ok) throw new GitCommandError(label, result);
  return result;
}

/** Resolve the git directories for a checkout or a linked worktree. */
export async function resolveGitDirectory(
  cwd: string,
): Promise<GitDirectory | null> {
  const gitDirResult = await runGit({
    cwd,
    args: ["rev-parse", "--absolute-git-dir"],
    timeoutMs: 15_000,
  });
  if (!gitDirResult.ok || gitDirResult.stdout.trim().length === 0) return null;

  const [commonResult, rootResult] = await Promise.all([
    runGit({ cwd, args: ["rev-parse", "--git-common-dir"], timeoutMs: 15_000 }),
    runGit({ cwd, args: ["rev-parse", "--show-toplevel"], timeoutMs: 15_000 }),
  ]);

  const gitDir = path.resolve(cwd, gitDirResult.stdout.trim());
  const rawCommon = commonResult.ok ? commonResult.stdout.trim() : "";
  const commonDir = rawCommon
    ? path.resolve(cwd, rawCommon)
    : path.dirname(gitDir);
  const repoRoot = rootResult.ok
    ? path.resolve(cwd, rootResult.stdout.trim())
    : cwd;
  return { gitDir, commonDir, repoRoot };
}

function digestFileOrMissing(absPath: string): string {
  const digest = digestFile(absPath);
  return digest === null ? "missing" : `${digest.sizeBytes}:${digest.sha256}`;
}

function digestDirectory(absPath: string): string {
  return hashTree(absPath, { skipDirNames: new Set<string>() }).digest;
}

/**
 * Snapshot the parts of `.git` a hostile repository can weaponize: config,
 * hooks, info, and `.gitattributes`. For a linked worktree the shared
 * `commonDir` is hashed and the per-worktree gitdir is resolved first.
 */
export async function snapshotGitMeta(
  cwd: string,
): Promise<GitMetadataSnapshot> {
  const directories = await resolveGitDirectory(cwd);
  const capturedAt = Date.now();
  if (directories === null) {
    return {
      configDigest: digestFileOrMissing(path.join(cwd, ".git", "config")),
      hooksDigest: "not-a-git-repository",
      infoDigest: "not-a-git-repository",
      attributesDigest: digestFileOrMissing(
        path.join(cwd, ".gitattributes"),
      ),
      digest: "not-a-git-repository",
      capturedAt,
      gitDir: null,
      commonDir: null,
    };
  }

  const configLines = [
    `config ${digestFileOrMissing(path.join(directories.commonDir, "config"))}`,
    `config.worktree ${digestFileOrMissing(
      path.join(directories.commonDir, "config.worktree"),
    )}`,
    `worktree-config.worktree ${digestFileOrMissing(
      path.join(directories.gitDir, "config.worktree"),
    )}`,
  ];
  const configDigest = sha256Lines(configLines);
  const hooksDigest = digestDirectory(
    path.join(directories.commonDir, "hooks"),
  );
  const infoDigest = digestDirectory(path.join(directories.commonDir, "info"));
  const attributesLines = [
    `repo ${digestFileOrMissing(path.join(directories.repoRoot, ".gitattributes"))}`,
    `worktree ${digestFileOrMissing(
      path.join(directories.gitDir, ".gitattributes"),
    )}`,
  ];
  const attributesDigest = sha256Lines(attributesLines);
  const digest = sha256Lines([
    `config ${configDigest}`,
    `hooks ${hooksDigest}`,
    `info ${infoDigest}`,
    `attributes ${attributesDigest}`,
  ]);

  return {
    configDigest,
    hooksDigest,
    infoDigest,
    attributesDigest,
    digest,
    capturedAt,
    gitDir: directories.gitDir,
    commonDir: directories.commonDir,
  };
}
