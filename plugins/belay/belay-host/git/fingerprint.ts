import { lstatSync, readlinkSync, realpathSync } from "node:fs";
import path from "node:path";
import {
  type ArtifactFingerprint,
  ArtifactFingerprintSchema,
  extractCanonicalTreeAnchor,
  type VerifyTreeInvariantInput,
  VerifyTreeInvariantInputSchema,
  type VerifyTreeInvariantResult,
  VerifyTreeInvariantResultSchema,
} from "../../belay-core/domain/index.ts";
import { isInsideRoot } from "../support/fs-safe.ts";
import { hashCanonicalJson, hashFileSha256 } from "../support/hash.ts";
import { normalizeRepoRelPath } from "../support/scope.ts";
import {
  readCurrentBranch,
  readHeadSha,
  readTreeSha,
  resolveMainRepositoryRoot,
} from "./inspect.ts";
import { runGit } from "./run-git.ts";

export interface CaptureFingerprintOptions {
  /** Repo-relative (or absolute inside repo) ignored paths to exclude from `ignoredDigest`. */
  readonly excludeIgnoredPaths?: readonly string[];
  /** Extra internal `git -c key=value` overrides (e.g. diff.ignoreSubmodules=none). */
  readonly configOverrides?: readonly (readonly [string, string])[];
}

function getErrnoCode(err: unknown): string | undefined {
  if (typeof err === "object" && err !== null && "code" in err) {
    const code = (err as { code?: unknown }).code;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}

function hashSingleRepoEntry(realRoot: string, relPath: string): string | null {
  const absPath = path.resolve(realRoot, relPath);
  const lexRel = path.relative(realRoot, absPath);
  if (
    lexRel.startsWith("..") ||
    path.isAbsolute(lexRel) ||
    !isInsideRoot(realRoot, path.dirname(absPath))
  ) {
    throw new Error(`Path escapes repository root: ${relPath}`);
  }
  try {
    const stat = lstatSync(absPath);
    if (stat.isSymbolicLink()) {
      return `symlink:${readlinkSync(absPath)}`;
    }
    if (stat.isDirectory()) {
      return "directory";
    }
    if (!stat.isFile()) {
      return `special:${stat.mode}`;
    }
    if (!isInsideRoot(realRoot, absPath)) {
      throw new Error(`Path escapes repository root: ${relPath}`);
    }
    return hashFileSha256(absPath);
  } catch (err) {
    if (getErrnoCode(err) === "ENOENT") {
      return null;
    }
    throw err;
  }
}

function splitNullPaths(raw: string): string[] {
  return raw
    .split("\0")
    .filter((entry) => entry.length > 0)
    .map((entry) => normalizeRepoRelPath(entry))
    .filter((entry) => entry.length > 0);
}

interface NormalizedExclusion {
  readonly path: string;
  readonly isDir: boolean;
}

function normalizeExclusions(
  realRoot: string,
  excludePaths: readonly string[] | undefined,
): NormalizedExclusion[] {
  if (!excludePaths || excludePaths.length === 0) {
    return [];
  }
  const normalized: NormalizedExclusion[] = [];
  for (const raw of excludePaths) {
    const isDir = raw.replaceAll("\\", "/").trim().endsWith("/");
    const candidate = path.isAbsolute(raw) ? path.relative(realRoot, raw) : raw;
    const rel = normalizeRepoRelPath(candidate);
    if (rel.length > 0 && !rel.startsWith("..")) {
      normalized.push({ path: rel, isDir });
    }
  }
  return normalized;
}

function isExcluded(relPath: string, exclusions: readonly NormalizedExclusion[]): boolean {
  for (const ex of exclusions) {
    if (ex.isDir) {
      if (relPath === ex.path || relPath.startsWith(`${ex.path}/`)) {
        return true;
      }
    } else if (relPath === ex.path) {
      return true;
    }
  }
  return false;
}

function hashPathList(realRoot: string, relPaths: readonly string[]): string {
  const sorted = [...new Set(relPaths)].sort();
  const entries = sorted.map((relPath) => [relPath, hashSingleRepoEntry(realRoot, relPath)]);
  return hashCanonicalJson(entries);
}

/** Hashes exact file contents (or symlink targets) for targeted repo-relative paths. */
export function captureScopedFileHashes(
  repoPath: string,
  relPaths: readonly string[],
): Record<string, string | null> {
  const realRoot = realpathSync(path.resolve(repoPath));
  const out: Record<string, string | null> = {};
  for (const rawPath of relPaths) {
    const relPath = normalizeRepoRelPath(rawPath);
    if (relPath.length === 0) continue;
    out[relPath] = hashSingleRepoEntry(realRoot, relPath);
  }
  return out;
}

/**
 * Captures a deterministic fingerprint of HEAD, tree, tracked diff/status,
 * untracked files, ignored files (optionally excluding declared output paths),
 * and local git metadata. Handles unborn/empty repositories cleanly.
 */
export async function captureArtifactFingerprint(
  repoPath: string,
  options?: CaptureFingerprintOptions,
): Promise<ArtifactFingerprint> {
  const realRoot = realpathSync(path.resolve(repoPath));
  const headSha = await readHeadSha(realRoot);
  const treeSha = headSha === null ? null : await readTreeSha(realRoot);
  const gitConfig =
    options?.configOverrides !== undefined ? { configOverrides: options.configOverrides } : {};

  const statusRes = await runGit({
    cwd: realRoot,
    subcommand: "status",
    args: ["--porcelain=v1", "-z", "-uall"],
    ...gitConfig,
  });

  let diffDigestInput: unknown;
  if (headSha !== null) {
    const diffRes = await runGit({
      cwd: realRoot,
      subcommand: "diff",
      args: ["--no-color", "--binary", "HEAD", "--"],
      ...gitConfig,
    });
    diffDigestInput = { status: statusRes.stdout, diff: diffRes.stdout };
  } else {
    const cachedRes = await runGit({
      cwd: realRoot,
      subcommand: "diff",
      args: ["--no-color", "--binary", "--cached", "--"],
      ...gitConfig,
    });
    const worktreeRes = await runGit({
      cwd: realRoot,
      subcommand: "diff",
      args: ["--no-color", "--binary", "--"],
      ...gitConfig,
    });
    diffDigestInput = {
      status: statusRes.stdout,
      cachedDiff: cachedRes.stdout,
      worktreeDiff: worktreeRes.stdout,
    };
  }

  const untrackedRes = await runGit({
    cwd: realRoot,
    subcommand: "ls-files",
    args: ["--others", "--exclude-standard", "-z"],
  });
  const untrackedDigest = hashPathList(realRoot, splitNullPaths(untrackedRes.stdout));

  const ignoredRes = await runGit({
    cwd: realRoot,
    subcommand: "ls-files",
    args: ["--others", "--ignored", "--exclude-standard", "-z"],
  });
  const exclusions = normalizeExclusions(realRoot, options?.excludeIgnoredPaths);
  const ignoredPaths = splitNullPaths(ignoredRes.stdout).filter((p) => !isExcluded(p, exclusions));
  const ignoredDigest = hashPathList(realRoot, ignoredPaths);

  const branch = await readCurrentBranch(realRoot);
  const localConfigRes = await runGit({
    cwd: realRoot,
    subcommand: "config",
    args: ["--list", "--local"],
    allowNonZeroExit: true,
  });
  const gitMetaDigest = hashCanonicalJson({
    branch,
    isUnborn: headSha === null,
    isDetached: headSha !== null && branch === null,
    localConfig: localConfigRes.exitCode === 0 ? localConfigRes.stdout : "",
  });

  return ArtifactFingerprintSchema.parse({
    headSha,
    treeSha,
    statusDigest: hashCanonicalJson(diffDigestInput),
    untrackedDigest,
    ignoredDigest,
    gitMetaDigest,
    dirty: statusRes.stdout.length > 0,
  });
}

/**
 * Proves a clean working tree matches an expected `HEAD^{tree}` SHA and
 * optional canonical tree content digest, independent of commit SHA rewrites.
 */
export async function verifyTreeInvariant(
  input: VerifyTreeInvariantInput,
): Promise<VerifyTreeInvariantResult> {
  const valid = VerifyTreeInvariantInputSchema.parse(input);
  const main = await resolveMainRepositoryRoot(valid.repoPath);
  const repoRoot = main.repoRoot;
  const configOverrides: readonly (readonly [string, string])[] = [
    ["diff.ignoreSubmodules", "none"],
  ];
  const statusRes = await runGit({
    cwd: repoRoot,
    subcommand: "status",
    args: ["--porcelain=v1", "-z", "-uall"],
    configOverrides,
  });
  const fp = await captureArtifactFingerprint(repoRoot, { configOverrides });
  const actualTreeContentDigest = hashCanonicalJson(extractCanonicalTreeAnchor(fp));
  const statusEntries = statusRes.stdout.split("\0").filter((entry) => entry.length > 0);
  const untrackedCount = statusEntries.filter((entry) => entry.startsWith("?? ")).length;
  const dirty = statusRes.stdout.length > 0;
  const flagsRes = await runGit({
    cwd: repoRoot,
    subcommand: "ls-files",
    args: ["-v", "-z"],
  });
  const hasHiddenIndexFlags = flagsRes.stdout.split("\0").some((entry) => {
    const tag = entry.charAt(0);
    return (tag >= "a" && tag <= "z") || tag === "S";
  });

  const reasons: string[] = [];
  if (fp.treeSha === null) {
    reasons.push("repository HEAD is unborn (no tree SHA)");
  } else if (fp.treeSha.toLowerCase() !== valid.expectedTreeSha.toLowerCase()) {
    reasons.push(`treeSha mismatch: expected ${valid.expectedTreeSha}, got ${fp.treeSha}`);
  }
  if (dirty) {
    reasons.push("working tree is dirty (staged, unstaged, or untracked changes present)");
  }
  if (untrackedCount > 0) {
    reasons.push(`working tree contains ${untrackedCount} non-ignored untracked file(s)`);
  }
  if (hasHiddenIndexFlags) {
    reasons.push("working tree has assume-unchanged or skip-worktree index flags");
  }
  if (
    valid.expectedTreeContentDigest !== undefined &&
    actualTreeContentDigest.toLowerCase() !== valid.expectedTreeContentDigest.toLowerCase()
  ) {
    reasons.push(
      `treeContentDigest mismatch: expected ${valid.expectedTreeContentDigest}, got ${actualTreeContentDigest}`,
    );
  }

  return VerifyTreeInvariantResultSchema.parse({
    ok: reasons.length === 0,
    expectedTreeSha: valid.expectedTreeSha,
    actualTreeSha: fp.treeSha,
    dirty,
    untrackedCount,
    actualTreeContentDigest,
    reasons,
  });
}
