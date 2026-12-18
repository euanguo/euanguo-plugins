import { existsSync, lstatSync } from "node:fs";
import path from "node:path";
import type { TreeFingerprint, WorkspaceMode } from "../../lib/domain-types.ts";
import { globMatches } from "../../lib/scope-glob.ts";
import {
  digestFile, hashTree, sha256Hex, sha256Lines,
} from "../support/hash.ts";
import {
  isInsideRoot, safeRelativePath, writeFileAtomic,
} from "../support/fs-safe.ts";
import { parseStatusRecords } from "./inspect.ts";
import { requireGit, resolveGitDirectory, runGit, snapshotGitMeta } from "./run-git.ts";

/**
 * Read-only tree locks and scoped integrity hashes.
 *
 * A fingerprint is honest about what it covers: a non-git directory is
 * rejected instead of hashed into a constant that would always match. Inside a
 * repository it covers status, the staged+unstaged diff, the content of every
 * untracked and ignored entry, `.git` metadata, and (when a run reads one) an
 * external spec root.
 */

const MAX_SCOPED_FILES = 100_000;
const SKIPPED_CONTENT_SEGMENTS: ReadonlySet<string> = new Set([
  ".git",
  "node_modules",
]);

export interface WorkspaceFingerprintOptions {
  readonly repoPath: string;
  readonly workspaceMode: WorkspaceMode;
  readonly scopes?: readonly string[] | undefined;
  /** External OpenSpec/spec root; hashed only when the caller provides one. */
  readonly externalSpecRoot?: string | undefined;
  readonly now?: (() => number) | undefined;
}

export interface ScopedHashFile {
  readonly path: string;
  readonly sha256: string;
  readonly sizeBytes: number;
}

export interface ScopedHashes {
  readonly files: ScopedHashFile[];
  readonly digest: string;
}

function isSkippedContentPath(relativePath: string): boolean {
  return relativePath
    .split("/")
    .some((segment) => SKIPPED_CONTENT_SEGMENTS.has(segment));
}

function hashRelativeFile(repoRoot: string, relativePath: string): string {
  if (isSkippedContentPath(relativePath)) return `skipped:${relativePath}`;
  const absolute = path.join(repoRoot, relativePath);
  const digest = digestFile(absolute);
  if (digest !== null) {
    return `${digest.strategy}:${digest.sizeBytes}:${digest.sha256}`;
  }
  // `--ignored=matching` collapses an ignored directory into one entry, so walk
  // it: otherwise an edit to a file under `build/` would not move the digest.
  try {
    if (lstatSync(absolute).isDirectory()) {
      return `dir:${hashTree(absolute).digest}`;
    }
  } catch {
    // Falls through to the missing marker below.
  }
  return `missing:${relativePath}`;
}

function matchesAnyScope(
  relativePath: string,
  scopes: readonly string[] | undefined,
): boolean {
  if (scopes === undefined || scopes.length === 0) return true;
  return scopes.some((scope) => globMatches(scope, relativePath));
}

/**
 * Fingerprint the tree. Non-git directories are refused: a lock that returns a
 * constant for "no repository" would pass every later comparison.
 */
export async function captureWorkspaceFingerprint(
  options: WorkspaceFingerprintOptions,
): Promise<TreeFingerprint> {
  const directories = await resolveGitDirectory(options.repoPath);
  if (directories === null) {
    throw new Error(
      "NON_GIT_DIRECTORY: captureWorkspaceFingerprint requires a git working tree",
    );
  }
  const repoRoot = directories.repoRoot;
  const capturedAt = (options.now ?? Date.now)();

  const [statusResult, headResult] = await Promise.all([
    requireGit(
      {
        cwd: repoRoot,
        args: [
          "status",
          "--porcelain=v1",
          "-z",
          "-uall",
          "--ignored=matching",
        ],
        timeoutMs: 120_000,
      },
      "git status",
    ),
    runGit({ cwd: repoRoot, args: ["rev-parse", "HEAD"] }),
  ]);
  const headSha = headResult.ok ? headResult.stdout.trim() : null;
  const diffArgs =
    headSha === null
      ? ["diff", "--no-ext-diff", "--cached", "--binary"]
      : ["diff", "--no-ext-diff", "--binary", "HEAD"];
  const diffResult = await runGit({
    cwd: repoRoot,
    args: diffArgs,
    timeoutMs: 120_000,
  });
  const unstagedResult =
    headSha === null
      ? await runGit({ cwd: repoRoot, args: ["diff", "--no-ext-diff"] })
      : null;

  const records = parseStatusRecords(statusResult.stdout);
  const untrackedLines: string[] = [];
  const ignoredLines: string[] = [];
  for (const record of records) {
    if (record.code === "??") {
      untrackedLines.push(
        `${record.path}=${hashRelativeFile(repoRoot, record.path)}`,
      );
    } else if (record.code === "!!") {
      ignoredLines.push(
        `${record.path}=${hashRelativeFile(repoRoot, record.path)}`,
      );
    }
  }
  untrackedLines.sort();
  ignoredLines.sort();

  const gitMeta = await snapshotGitMeta(repoRoot);
  // Ignored entries (`!!`) travel only through `ignoredDigest`: hashing the raw
  // porcelain stream here would make a `.gitignore`d WAL file or cache directory
  // look like a tree mutation to every read-only agent and gate ledger (#P0-1).
  const trackedStatus = records
    .filter((record) => record.code !== "!!")
    .map((record) => `${record.code} ${record.path}${record.previousPath === undefined ? "" : ` ${record.previousPath}`}`)
    .sort();
  // Mode and scopes are deliberately absent: the fingerprint describes the
  // tree, so a gate ledger captured under one workspace mode stays comparable
  // with the tree the MutationGate checks afterwards.
  const statusDigest = sha256Lines([
    `head ${headSha ?? "unborn"}`,
    `status ${sha256Lines(trackedStatus)}`,
    `diff ${sha256Hex(
      `${diffResult.stdout}\u0000${unstagedResult?.stdout ?? ""}`,
    )}`,
  ]);

  const fingerprint: {
    algorithm: "sha256";
    statusDigest: string;
    ignoredDigest: string;
    untrackedDigest: string;
    gitMetaDigest: string;
    externalSpecDigest?: string;
    entryCount: number;
    capturedAt: number;
  } = {
    algorithm: "sha256",
    statusDigest,
    ignoredDigest: sha256Lines(ignoredLines),
    untrackedDigest: sha256Lines(untrackedLines),
    gitMetaDigest: gitMeta.digest,
    entryCount: records.length,
    capturedAt,
  };

  if (options.externalSpecRoot !== undefined) {
    if (!existsSync(options.externalSpecRoot)) {
      throw new Error(
        `EXTERNAL_SPEC_ROOT_MISSING: ${options.externalSpecRoot}`,
      );
    }
    fingerprint.externalSpecDigest = hashTree(options.externalSpecRoot).digest;
  }

  return fingerprint;
}

/**
 * Hash every file the scopes cover, tracked files first and untracked additions
 * when asked. Missing files simply do not appear, so a frozen snapshot's
 * absence/presence difference is visible to the frontier comparison.
 */
export async function captureScopedFileHashes(options: {
  readonly repoPath: string;
  readonly scopes: readonly string[];
  readonly includeUntracked: boolean;
}): Promise<ScopedHashes> {
  const directories = await resolveGitDirectory(options.repoPath);
  if (directories === null) {
    throw new Error("NON_GIT_DIRECTORY: captureScopedFileHashes requires git");
  }
  const scopes = options.scopes
    .map((scope) => scope.trim())
    .filter((scope) => scope.length > 0);
  if (scopes.length === 0) {
    throw new Error("EMPTY_SCOPE: captureScopedFileHashes needs at least one scope");
  }

  const [trackedResult, untrackedResult] = await Promise.all([
    requireGit(
      { cwd: directories.repoRoot, args: ["ls-files", "-z"], timeoutMs: 60_000 },
      "git ls-files",
    ),
    options.includeUntracked
      ? runGit({
          cwd: directories.repoRoot,
          args: ["ls-files", "-z", "--others", "--exclude-standard"],
          timeoutMs: 60_000,
        })
      : Promise.resolve(null),
  ]);

  const candidates = new Set<string>();
  for (const raw of trackedResult.stdout.split("\u0000")) {
    const relative = safeRelativePath(raw);
    if (relative !== null) candidates.add(relative);
  }
  if (untrackedResult?.ok === true) {
    for (const raw of untrackedResult.stdout.split("\u0000")) {
      const relative = safeRelativePath(raw);
      if (relative !== null) candidates.add(relative);
    }
  }

  const files: ScopedHashFile[] = [];
  for (const relative of [...candidates].sort()) {
    if (!matchesAnyScope(relative, scopes)) continue;
    const digest = digestFile(path.join(directories.repoRoot, relative));
    if (digest === null) continue;
    files.push({
      path: relative,
      sha256: digest.sha256,
      sizeBytes: digest.sizeBytes,
    });
    if (files.length >= MAX_SCOPED_FILES) break;
  }

  return {
    files,
    digest: sha256Lines(files.map((file) => `${file.path}=${file.sha256}`)),
  };
}

/**
 * Scoped rollback: only paths present in the snapshot are written, and every
 * write is confined to the repository root with symlinked parents refused.
 */
export async function restoreScopedFiles(options: {
  readonly repoPath: string;
  readonly snapshot: readonly {
    readonly path: string;
    readonly sha256: string;
    readonly contentBase64: string;
  }[];
}): Promise<{ restored: string[]; skipped: string[] }> {
  const directories = await resolveGitDirectory(options.repoPath);
  if (directories === null) {
    throw new Error("NON_GIT_DIRECTORY: restoreScopedFiles requires git");
  }
  const restored: string[] = [];
  const skipped: string[] = [];

  for (const entry of options.snapshot) {
    const relative = safeRelativePath(entry.path);
    if (relative === null) {
      skipped.push(entry.path);
      continue;
    }
    // `.git` is never a restore target: metadata is guarded, not rewritable.
    if (relative.split("/").includes(".git")) {
      skipped.push(relative);
      continue;
    }
    const absolute = path.join(directories.repoRoot, relative);
    if (!isInsideRoot(directories.repoRoot, absolute)) {
      skipped.push(relative);
      continue;
    }

    let content: Buffer;
    try {
      content = Buffer.from(entry.contentBase64, "base64");
    } catch {
      skipped.push(relative);
      continue;
    }
    if (sha256Hex(content) !== entry.sha256) {
      skipped.push(relative);
      continue;
    }

    writeFileAtomic(absolute, content);
    restored.push(relative);
  }

  return { restored: restored.sort(), skipped: skipped.sort() };
}
