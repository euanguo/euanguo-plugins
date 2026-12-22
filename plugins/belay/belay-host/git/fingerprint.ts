import {
  chmodSync,
  type Dirent,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  type ArtifactFingerprint,
  ArtifactFingerprintSchema,
  EMPTY_SUBMODULE_DIGEST,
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
  /**
   * Whether to scan `.gitignore`d files for `ignoredDigest` (default `true` for
   * backwards compatibility with producer drift checks; set `false` when callers
   * only need tracked/untracked canonical tree anchors).
   */
  readonly includeIgnored?: boolean;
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

/** Canonical digest of an empty ignored-entry list (`hashCanonicalJson([])`). */
const EMPTY_IGNORED_DIGEST = EMPTY_SUBMODULE_DIGEST;

/** Standard dependency/toolchain cache directories never hashed byte-for-byte in `ignoredDigest`. */
const HEAVY_IGNORED_CACHE_SEGMENTS = new Set([
  "node_modules",
  ".pnpm-store",
  ".bun",
  ".yarn",
  "target",
  ".gradle",
  "Pods",
  ".venv",
  "venv",
  "__pycache__",
  ".expo",
  ".next",
  ".nuxt",
  ".turbo",
  ".cache",
  ".vite",
  ".parcel-cache",
  ".svelte-kit",
]);

const MAX_IGNORED_FILES = 1024;
const MAX_IGNORED_TOTAL_BYTES = 16 * 1024 * 1024;
const MAX_SINGLE_IGNORED_FILE_BYTES = 2 * 1024 * 1024;

function hasHeavyCacheSegment(relPath: string): boolean {
  return relPath.split("/").some((segment) => HEAVY_IGNORED_CACHE_SEGMENTS.has(segment));
}

function hashIgnoredFileBounded(
  realRoot: string,
  relPath: string,
  budget: { files: number; bytes: number; truncated: boolean },
): string | null {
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
    if (stat.isSymbolicLink()) return `symlink:${readlinkSync(absPath)}`;
    if (stat.isDirectory()) return "directory";
    if (!stat.isFile()) return `special:${stat.mode}`;
    if (!isInsideRoot(realRoot, absPath)) {
      throw new Error(`Path escapes repository root: ${relPath}`);
    }
    budget.files += 1;
    if (
      stat.size > MAX_SINGLE_IGNORED_FILE_BYTES ||
      budget.bytes + stat.size > MAX_IGNORED_TOTAL_BYTES
    ) {
      return `stat:${stat.size}:${Math.trunc(stat.mtimeMs)}`;
    }
    budget.bytes += stat.size;
    return hashFileSha256(absPath);
  } catch (err) {
    if (getErrnoCode(err) === "ENOENT") return null;
    throw err;
  }
}

function collectIgnoredEntries(
  realRoot: string,
  relDir: string,
  exclusions: readonly NormalizedExclusion[],
  entries: Array<readonly [string, string | null]>,
  budget: { files: number; bytes: number; truncated: boolean },
): void {
  if (budget.truncated) return;
  if (hasHeavyCacheSegment(relDir)) {
    entries.push([relDir, "cache-dir"]);
    return;
  }
  const absDir = path.resolve(realRoot, relDir);
  if (!isInsideRoot(realRoot, absDir)) return;
  let dirEntries: Dirent[];
  try {
    dirEntries = readdirSync(absDir, { withFileTypes: true });
  } catch {
    return;
  }
  const names = dirEntries
    .map((entry) => ({ name: String(entry.name), entry }))
    .sort((a, b) => compareCodePoints(a.name, b.name));
  for (const { name, entry } of names) {
    if (name === ".git") continue;
    const childRel = relDir.length > 0 ? `${relDir}/${name}` : name;
    if (entry.isDirectory()) {
      if (
        isExcluded(childRel, exclusions) &&
        exclusions.some(
          (ex) => ex.isDir && (childRel === ex.path || childRel.startsWith(`${ex.path}/`)),
        )
      ) {
        continue;
      }
      collectIgnoredEntries(realRoot, childRel, exclusions, entries, budget);
      if (budget.truncated) return;
      continue;
    }
    if (isExcluded(childRel, exclusions)) continue;
    if (budget.files >= MAX_IGNORED_FILES) {
      entries.push([childRel, "budget-exceeded"]);
      budget.truncated = true;
      return;
    }
    entries.push([childRel, hashIgnoredFileBounded(realRoot, childRel, budget)]);
  }
}

async function captureIgnoredDigest(
  repoRoot: string,
  excludeIgnoredPaths: readonly string[] | undefined,
): Promise<string> {
  const ignoredRes = await runGit({
    cwd: repoRoot,
    subcommand: "ls-files",
    args: ["--others", "--ignored", "--exclude-standard", "--directory", "-z"],
  });
  const exclusions = normalizeExclusions(repoRoot, excludeIgnoredPaths);
  const rawEntries = ignoredRes.stdout.split("\0").filter((entry) => entry.length > 0);
  rawEntries.sort(compareCodePoints);
  const entries: Array<readonly [string, string | null]> = [];
  const budget = { files: 0, bytes: 0, truncated: false };
  for (const raw of rawEntries) {
    const isDirEntry = raw.endsWith("/");
    const relPath = normalizeRepoRelPath(raw);
    if (relPath.length === 0) continue;
    if (isDirEntry) {
      if (
        isExcluded(relPath, exclusions) &&
        exclusions.some(
          (ex) => ex.isDir && (relPath === ex.path || relPath.startsWith(`${ex.path}/`)),
        )
      ) {
        continue;
      }
      collectIgnoredEntries(repoRoot, relPath, exclusions, entries, budget);
      if (budget.truncated) break;
    } else {
      if (isExcluded(relPath, exclusions)) continue;
      if (budget.files >= MAX_IGNORED_FILES) {
        entries.push([relPath, "budget-exceeded"]);
        budget.truncated = true;
        break;
      }
      entries.push([relPath, hashIgnoredFileBounded(repoRoot, relPath, budget)]);
    }
  }
  entries.sort((a, b) => compareCodePoints(a[0], b[0]));
  return hashCanonicalJson(entries);
}

/** Empty tree object SHA (`git hash-object -t tree /dev/null`). */
const EMPTY_TREE_SHA = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

/** Git discovers submodule dirtiness only when ignoreSubmodules is explicitly disabled. */
const SUBMODULE_CONFIG_OVERRIDES: readonly (readonly [string, string])[] = [
  ["diff.ignoreSubmodules", "none"],
];

interface SubmoduleStateRecord {
  readonly path: string;
  /** Working-tree submodule HEAD (never the superproject index gitlink). */
  readonly headSha: string | null;
  readonly initialized: boolean;
  readonly statusExitCode: number;
  readonly diffExitCode: number;
  readonly status: string;
  readonly diff: string;
  readonly untrackedDigest: string;
}

/** Deterministic Unicode code-point order (never locale-dependent `localeCompare`). */
function compareCodePoints(a: string, b: string): number {
  const left = [...a];
  const right = [...b];
  const shared = Math.min(left.length, right.length);
  for (let index = 0; index < shared; index += 1) {
    const delta = (left[index]?.codePointAt(0) ?? 0) - (right[index]?.codePointAt(0) ?? 0);
    if (delta !== 0) return delta < 0 ? -1 : 1;
  }
  return left.length - right.length;
}

/** Git's alternate-objects list treats `:` as a separator; quote paths containing it. */
function quoteAlternateObjectsPath(dir: string): string {
  if (!dir.includes(":") && !dir.includes('"') && !dir.includes("\\")) return dir;
  return `"${dir.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

/**
 * Deterministically hashes submodule state from the **working tree** (submodule HEAD + dirty
 * tracked diff + untracked bytes) under `diff.ignoreSubmodules=none`, so an unstaged submodule
 * pointer move keeps `treeContentDigest` stable across dirty tree → commit.
 */
async function captureSubmoduleDigest(
  repoRoot: string,
  configOverrides: readonly (readonly [string, string])[],
): Promise<string> {
  const stageRes = await runGit({
    cwd: repoRoot,
    subcommand: "ls-files",
    args: ["--stage", "-z"],
  });
  const records: SubmoduleStateRecord[] = [];
  for (const entry of stageRes.stdout.split("\0")) {
    if (entry.length === 0) continue;
    const tabIdx = entry.indexOf("\t");
    if (tabIdx === -1) continue;
    const meta = entry.slice(0, tabIdx).split(" ");
    if (meta[0] !== "160000") continue;
    const relPath = normalizeRepoRelPath(entry.slice(tabIdx + 1));
    if (relPath.length === 0) continue;
    const absPath = path.resolve(repoRoot, relPath);
    let isDirectory = false;
    try {
      isDirectory = lstatSync(absPath).isDirectory();
    } catch (err) {
      if (getErrnoCode(err) !== "ENOENT") throw err;
    }
    if (!isDirectory) {
      records.push({
        path: relPath,
        headSha: null,
        initialized: false,
        statusExitCode: 0,
        diffExitCode: 0,
        status: "",
        diff: "",
        untrackedDigest: hashCanonicalJson([]),
      });
      continue;
    }
    const headRes = await runGit({
      cwd: absPath,
      subcommand: "rev-parse",
      args: ["--verify", "--quiet", "HEAD"],
      allowNonZeroExit: true,
    });
    const workingHead =
      headRes.exitCode === 0 && headRes.stdout.trim().length > 0
        ? headRes.stdout.trim().toLowerCase()
        : null;
    const statusRes = await runGit({
      cwd: absPath,
      subcommand: "status",
      args: ["--porcelain=v1", "-z", "-uall"],
      configOverrides,
      allowNonZeroExit: true,
    });
    const diffRes = await runGit({
      cwd: absPath,
      subcommand: "diff",
      args: ["--no-color", "--binary", "HEAD", "--"],
      configOverrides,
      allowNonZeroExit: true,
    });
    const untrackedRes = await runGit({
      cwd: absPath,
      subcommand: "ls-files",
      args: ["--others", "--exclude-standard", "-z"],
      allowNonZeroExit: true,
    });
    records.push({
      path: relPath,
      headSha: workingHead,
      initialized: true,
      statusExitCode: statusRes.exitCode,
      diffExitCode: diffRes.exitCode,
      status: statusRes.stdout,
      diff: diffRes.stdout,
      untrackedDigest: hashPathList(absPath, splitNullPaths(untrackedRes.stdout)),
    });
  }
  if (records.length === 0) return EMPTY_SUBMODULE_DIGEST;
  records.sort((a, b) => compareCodePoints(a.path, b.path));
  return hashCanonicalJson(records);
}

/**
 * Content-addressed tree SHA of the on-disk working tree (tracked + non-ignored untracked),
 * computed from a brand-new temp index and isolated object directory so the real
 * `.git/index`, `.git/objects`, `.git/ORIG_HEAD`, and reflogs receive ZERO writes.
 */
async function captureWorktreeTreeSha(input: {
  readonly repoRoot: string;
  readonly headSha: string | null;
  readonly treeSha: string | null;
  readonly dirty: boolean;
  readonly configOverrides: readonly (readonly [string, string])[];
}): Promise<string> {
  if (!input.dirty) {
    return input.headSha !== null && input.treeSha !== null ? input.treeSha : EMPTY_TREE_SHA;
  }
  let tempRoot: string | null = null;
  try {
    const objectsRes = await runGit({
      cwd: input.repoRoot,
      subcommand: "rev-parse",
      args: ["--git-path", "objects"],
    });
    const realObjectsDir = path.resolve(input.repoRoot, objectsRes.stdout.trim());
    tempRoot = mkdtempSync(path.join(tmpdir(), "belay-tree-"));
    chmodSync(tempRoot, 0o700);
    const tempObjects = path.join(tempRoot, "objects");
    mkdirSync(tempObjects, { recursive: true });
    const extraEnv = {
      GIT_INDEX_FILE: path.join(tempRoot, "index"),
      GIT_OBJECT_DIRECTORY: tempObjects,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: quoteAlternateObjectsPath(realObjectsDir),
    };
    // Fresh empty index (no `reset`): stages the entire working tree without touching .git/.
    await runGit({
      cwd: input.repoRoot,
      subcommand: "add",
      args: ["-A", "--", "."],
      configOverrides: input.configOverrides,
      extraEnv,
    });
    const treeRes = await runGit({
      cwd: input.repoRoot,
      subcommand: "write-tree",
      configOverrides: input.configOverrides,
      extraEnv,
    });
    return treeRes.stdout.trim().toLowerCase();
  } finally {
    if (tempRoot !== null) {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  }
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
  // Anchor the fingerprint to the full repository root even when a subdirectory is passed.
  const main = await resolveMainRepositoryRoot(realRoot);
  const repoRoot = main.repoRoot;
  const headSha = await readHeadSha(repoRoot);
  const treeSha = headSha === null ? null : await readTreeSha(repoRoot);
  const configOverrides: readonly (readonly [string, string])[] = [
    ...SUBMODULE_CONFIG_OVERRIDES,
    ...(options?.configOverrides ?? []),
  ];
  const gitConfig = { configOverrides };

  const statusRes = await runGit({
    cwd: repoRoot,
    subcommand: "status",
    args: ["--porcelain=v1", "-z", "-uall"],
    ...gitConfig,
  });

  let diffDigestInput: unknown;
  if (headSha !== null) {
    const diffRes = await runGit({
      cwd: repoRoot,
      subcommand: "diff",
      args: ["--no-color", "--binary", "HEAD", "--"],
      ...gitConfig,
    });
    diffDigestInput = { status: statusRes.stdout, diff: diffRes.stdout };
  } else {
    const cachedRes = await runGit({
      cwd: repoRoot,
      subcommand: "diff",
      args: ["--no-color", "--binary", "--cached", "--"],
      ...gitConfig,
    });
    const worktreeRes = await runGit({
      cwd: repoRoot,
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
    cwd: repoRoot,
    subcommand: "ls-files",
    args: ["--others", "--exclude-standard", "-z"],
  });
  const untrackedDigest = hashPathList(repoRoot, splitNullPaths(untrackedRes.stdout));

  const ignoredDigest =
    options?.includeIgnored === false
      ? EMPTY_IGNORED_DIGEST
      : await captureIgnoredDigest(repoRoot, options?.excludeIgnoredPaths);

  const branch = await readCurrentBranch(repoRoot);
  const localConfigRes = await runGit({
    cwd: repoRoot,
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

  const dirty = statusRes.stdout.length > 0;
  const [submoduleDigest, worktreeTreeSha] = await Promise.all([
    captureSubmoduleDigest(repoRoot, configOverrides),
    captureWorktreeTreeSha({
      repoRoot,
      headSha,
      treeSha,
      dirty,
      configOverrides,
    }),
  ]);

  return ArtifactFingerprintSchema.parse({
    headSha,
    treeSha,
    statusDigest: hashCanonicalJson(diffDigestInput),
    untrackedDigest,
    ignoredDigest,
    gitMetaDigest,
    dirty,
    worktreeTreeSha,
    submoduleDigest,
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
  const fp = await captureArtifactFingerprint(repoRoot, {
    configOverrides,
    includeIgnored: false,
  });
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
