import { chmodSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execa } from "execa";
import { BELAY_BRANDING, GitRefSchema } from "../../belay-core/domain/index.ts";
import { ensureEmptyHooksDir } from "../support/fs-safe.ts";

const ALLOWED_GIT_SUBCOMMANDS = [
  "status",
  "diff",
  "log",
  "show",
  "rev-parse",
  "ls-files",
  "ls-tree",
  "cat-file",
  "add",
  "commit",
  "reset",
  "checkout",
  "switch",
  "branch",
  "worktree",
  "stash",
  "apply",
  "write-tree",
  "commit-tree",
  "update-ref",
  "for-each-ref",
  "merge",
  "merge-base",
  "config",
  "symbolic-ref",
  "check-ignore",
  "hash-object",
  "rm",
  "mv",
] as const;

export type AllowedGitSubcommand = (typeof ALLOWED_GIT_SUBCOMMANDS)[number];

const ALLOWED_SUBCOMMAND_SET = new Set<string>(ALLOWED_GIT_SUBCOMMANDS);

const ENV_ALLOWLIST = ["PATH", "HOME", "TMPDIR", "LANG", "SystemRoot", "USER", "LOGNAME"] as const;

/** Only explicit isolated object/index overrides may bypass the scrubbed `GIT_*` environment. */
const EXTRA_ENV_ALLOWLIST = new Set([
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
]);

const FORBIDDEN_OPTION_EXACT = new Set([
  "-c",
  "-C",
  "--output",
  "--exec",
  "--upload-pack",
  "--receive-pack",
  "--ext-diff",
  "--config-env",
  "--git-dir",
  "--work-tree",
  "--exec-path",
  "--namespace",
  "--super-prefix",
  "--no-index",
]);

const FORBIDDEN_OPTION_PREFIXES = [
  "--output=",
  "--exec=",
  "--upload-pack=",
  "--receive-pack=",
  "--config-env=",
  "--git-dir=",
  "--work-tree=",
  "--exec-path=",
  "--namespace=",
  "--super-prefix=",
] as const;

const DEFAULT_GIT_TIMEOUT_MS = 30_000;
const MAX_GIT_BUFFER_BYTES = 64 * 1024 * 1024;

export type GitErrorCode =
  "GIT_SUBCOMMAND_FORBIDDEN" | "GIT_INVALID_REF" | "GIT_TIMEOUT" | "GIT_COMMAND_FAILED";

export class GitError extends Error {
  readonly code: GitErrorCode;
  readonly exitCode?: number;
  readonly stderr?: string;

  constructor(
    code: GitErrorCode,
    message: string,
    details?: { readonly exitCode?: number; readonly stderr?: string },
  ) {
    super(message);
    this.name = "GitError";
    this.code = code;
    if (details?.exitCode !== undefined) {
      this.exitCode = details.exitCode;
    }
    if (details?.stderr !== undefined) {
      this.stderr = details.stderr;
    }
  }
}

export interface GitInvocation {
  readonly cwd: string;
  readonly subcommand: AllowedGitSubcommand;
  readonly args?: readonly string[];
  readonly gitIndexFile?: string;
  readonly identity?: { readonly name: string; readonly email: string };
  readonly timeoutMs?: number;
  readonly allowNonZeroExit?: boolean;
  /** Extra internal `git -c key=value` overrides (never caller-supplied). */
  readonly configOverrides?: readonly (readonly [string, string])[];
  /** Explicit isolated env overrides (e.g. GIT_INDEX_FILE/GIT_OBJECT_DIRECTORY). */
  readonly extraEnv?: Readonly<Record<string, string>>;
}

export interface GitResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Validates a git ref against `GitRefSchema` to block option and traversal injection. */
export function assertValidGitRef(ref: string): string {
  const parsed = GitRefSchema.safeParse(ref);
  if (!parsed.success) {
    throw new GitError("GIT_INVALID_REF", `Unsafe or invalid git ref: ${ref}`);
  }
  return parsed.data;
}

function assertReadOnlyConfigArgs(args: readonly string[]): void {
  if (args.length === 0) {
    throw new GitError("GIT_SUBCOMMAND_FORBIDDEN", "git config requires --get or --list");
  }
  const first = args[0];
  if (first === "--list") {
    for (const flag of args.slice(1)) {
      if (flag !== "--local" && flag !== "--null" && flag !== "-z") {
        throw new GitError(
          "GIT_SUBCOMMAND_FORBIDDEN",
          `Disallowed git config --list flag: ${flag}`,
        );
      }
    }
    return;
  }
  if (first === "--get") {
    const rest = args.slice(1);
    const keyArgs = rest.filter((arg) => arg !== "--local" && arg !== "--null" && arg !== "-z");
    if (keyArgs.length !== 1) {
      throw new GitError(
        "GIT_SUBCOMMAND_FORBIDDEN",
        "git config --get accepts exactly one config key",
      );
    }
    const key = keyArgs[0] ?? "";
    if (key.length === 0 || key.startsWith("-")) {
      throw new GitError("GIT_SUBCOMMAND_FORBIDDEN", `Invalid git config --get key: ${key}`);
    }
    return;
  }
  throw new GitError(
    "GIT_SUBCOMMAND_FORBIDDEN",
    `Disallowed git config mode: ${first ?? "(empty)"}`,
  );
}

function assertAllowedExtraEnv(extraEnv: Readonly<Record<string, string>> | undefined): void {
  if (extraEnv === undefined) return;
  for (const key of Object.keys(extraEnv)) {
    if (!EXTRA_ENV_ALLOWLIST.has(key)) {
      throw new GitError(
        "GIT_SUBCOMMAND_FORBIDDEN",
        `Disallowed extraEnv key (would bypass GIT_* scrubbing): ${key}`,
      );
    }
  }
}

function assertSafeArgs(subcommand: AllowedGitSubcommand, args: readonly string[]): void {
  if (subcommand === "config") {
    assertReadOnlyConfigArgs(args);
    return;
  }
  for (const arg of args) {
    if (arg === "--") {
      break;
    }
    if (arg === "--git-dir" && subcommand === "rev-parse") {
      continue;
    }
    if (
      FORBIDDEN_OPTION_EXACT.has(arg) ||
      FORBIDDEN_OPTION_PREFIXES.some((prefix) => arg.startsWith(prefix))
    ) {
      throw new GitError("GIT_SUBCOMMAND_FORBIDDEN", `Disallowed git option before '--': ${arg}`);
    }
  }
}

function buildScrubbedEnv(invocation: GitInvocation): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of ENV_ALLOWLIST) {
    const value = process.env[key];
    if (value !== undefined) {
      env[key] = value;
    }
  }
  env.LC_MESSAGES = "C";
  env.LANGUAGE = "C";
  env.GIT_TERMINAL_PROMPT = "0";
  env.GIT_CONFIG_NOSYSTEM = "1";
  if (invocation.extraEnv !== undefined) {
    for (const [key, value] of Object.entries(invocation.extraEnv)) {
      env[key] = value;
    }
  }
  if (invocation.gitIndexFile !== undefined) {
    env.GIT_INDEX_FILE = path.resolve(invocation.gitIndexFile);
  }
  if (
    invocation.subcommand === "commit" ||
    invocation.subcommand === "commit-tree" ||
    invocation.subcommand === "merge" ||
    invocation.subcommand === "stash"
  ) {
    const name = invocation.identity?.name ?? BELAY_BRANDING.commitIdentityName;
    const email = invocation.identity?.email ?? BELAY_BRANDING.commitIdentityEmail;
    env.GIT_AUTHOR_NAME = name;
    env.GIT_AUTHOR_EMAIL = email;
    env.GIT_COMMITTER_NAME = name;
    env.GIT_COMMITTER_EMAIL = email;
  }
  return env;
}

const FILTER_CAPABLE_SUBCOMMANDS = new Set<AllowedGitSubcommand>([
  "diff",
  "status",
  "add",
  "checkout",
  "hash-object",
  "reset",
  "apply",
  "merge",
  "stash",
  "switch",
  "show",
]);

const FILTER_CONFIG_KEY_RE = /^(filter)\.(.+)\.(clean|smudge|process|required)$/iu;
const DIFF_CONFIG_KEY_RE = /^(diff)\.(.+)\.(textconv|command)$/iu;

let cachedHooksBaseDir: string | null = null;

function resolveEmptyHooksPath(): string {
  const uid = typeof process.getuid === "function" ? String(process.getuid()) : "user";
  if (cachedHooksBaseDir === null || !existsSync(cachedHooksBaseDir)) {
    const dir = mkdtempSync(path.join(tmpdir(), `belay-hooks-${uid}-`));
    chmodSync(dir, 0o700);
    cachedHooksBaseDir = dir;
    process.once("exit", () => {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        /* ignore cleanup failures on process exit */
      }
    });
  }
  return ensureEmptyHooksDir(cachedHooksBaseDir);
}

async function execGitRaw(
  cwd: string,
  argv: readonly string[],
  env: Record<string, string>,
  timeoutMs: number,
): Promise<{
  readonly timedOut: boolean;
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}> {
  const result = await execa("git", argv, {
    cwd: path.resolve(cwd),
    env,
    extendEnv: false,
    reject: false,
    timeout: timeoutMs,
    stripFinalNewline: false,
    buffer: true,
    maxBuffer: MAX_GIT_BUFFER_BYTES,
  });
  return {
    timedOut: result.timedOut,
    exitCode: result.exitCode ?? 1,
    stdout: typeof result.stdout === "string" ? result.stdout : "",
    stderr: typeof result.stderr === "string" ? result.stderr : "",
  };
}

async function readFilterAndDiffOverrides(
  cwd: string,
  basePrefixArgs: readonly string[],
  env: Record<string, string>,
  timeoutMs: number,
): Promise<string[]> {
  const res = await execGitRaw(
    cwd,
    [...basePrefixArgs, "config", "--list", "--null"],
    env,
    timeoutMs,
  );
  if (res.timedOut || res.exitCode !== 0 || res.stdout.length === 0) {
    return [];
  }
  const seenFilters = new Set<string>();
  const seenDiffs = new Set<string>();
  const overrides: string[] = [];
  for (const entry of res.stdout.split("\0")) {
    if (entry.length === 0) continue;
    const nlIdx = entry.indexOf("\n");
    const key = nlIdx === -1 ? entry : entry.slice(0, nlIdx);
    const filterMatch = FILTER_CONFIG_KEY_RE.exec(key);
    if (filterMatch?.[2] !== undefined) {
      const name = filterMatch[2];
      if (!seenFilters.has(name)) {
        seenFilters.add(name);
        overrides.push(
          "-c",
          `filter.${name}.clean=`,
          "-c",
          `filter.${name}.smudge=`,
          "-c",
          `filter.${name}.process=`,
          "-c",
          `filter.${name}.required=false`,
        );
      }
      continue;
    }
    const diffMatch = DIFF_CONFIG_KEY_RE.exec(key);
    if (diffMatch?.[2] !== undefined) {
      const name = diffMatch[2];
      if (!seenDiffs.has(name)) {
        seenDiffs.add(name);
        overrides.push("-c", `diff.${name}.textconv=`, "-c", `diff.${name}.command=`);
      }
    }
  }
  return overrides;
}

/**
 * Runs git with an explicit subcommand allowlist, zero caller global flags,
 * full `GIT_*` / `SSH_ASKPASS` environment scrubbing, and neutralized hooks,
 * diff drivers, textconv, and clean/smudge/process filters.
 */
export async function runGit(invocation: GitInvocation): Promise<GitResult> {
  const subcommand = invocation.subcommand as string;
  if (!ALLOWED_SUBCOMMAND_SET.has(subcommand)) {
    throw new GitError("GIT_SUBCOMMAND_FORBIDDEN", `Git subcommand is forbidden: ${subcommand}`);
  }
  const rawArgs = invocation.args ?? [];
  assertSafeArgs(invocation.subcommand, rawArgs);
  assertAllowedExtraEnv(invocation.extraEnv);

  const timeoutMs = invocation.timeoutMs ?? DEFAULT_GIT_TIMEOUT_MS;
  const emptyHooksDir = resolveEmptyHooksPath();
  const basePrefixArgs = [
    "-c",
    `core.hooksPath=${emptyHooksDir}`,
    "-c",
    "core.quotepath=false",
    "-c",
    "core.fsmonitor=false",
    "-c",
    "diff.external=",
    "-c",
    "protocol.file.allow=never",
  ];

  const env = buildScrubbedEnv(invocation);
  const dynamicOverrides = FILTER_CAPABLE_SUBCOMMANDS.has(invocation.subcommand)
    ? await readFilterAndDiffOverrides(invocation.cwd, basePrefixArgs, env, timeoutMs)
    : [];

  const subcommandFlags: string[] = [];
  if (invocation.subcommand === "diff" || invocation.subcommand === "show") {
    subcommandFlags.push("--no-ext-diff", "--no-textconv");
  }
  if (invocation.subcommand === "commit") {
    subcommandFlags.push("--no-verify", "--no-gpg-sign");
  }

  const extraConfigArgs = (invocation.configOverrides ?? []).flatMap(([key, value]) => [
    "-c",
    `${key}=${value}`,
  ]);
  const argv = [
    ...basePrefixArgs,
    ...dynamicOverrides,
    ...extraConfigArgs,
    invocation.subcommand,
    ...subcommandFlags,
    ...rawArgs,
  ];
  const result = await execGitRaw(invocation.cwd, argv, env, timeoutMs);

  if (result.timedOut) {
    throw new GitError(
      "GIT_TIMEOUT",
      `git ${invocation.subcommand} timed out after ${timeoutMs}ms`,
    );
  }
  if (result.exitCode !== 0 && !invocation.allowNonZeroExit) {
    throw new GitError(
      "GIT_COMMAND_FAILED",
      `git ${invocation.subcommand} failed (exit ${result.exitCode}): ${result.stderr.trim()}`,
      { exitCode: result.exitCode, stderr: result.stderr },
    );
  }
  return { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr };
}
