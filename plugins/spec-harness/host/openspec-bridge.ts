import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type {
  OpenSpecChangeInfo,
  SpecLocation,
  SpecStorageMode,
} from "../lib/schemas.ts";

const execFileAsync = promisify(execFile);

const SAFE_CHANGE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SAFE_PATH_SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const MAX_SINGLE_SPEC_READ_BYTES = 64 * 1024;
const MAX_TOTAL_SPEC_READ_BYTES = 256 * 1024;
const MAX_SPEC_READ_FILES = 64;
const MAX_DELTA_MERGE_FILE_BYTES = 8 * 1024 * 1024;
const MAX_ARCHIVE_COPY_FILE_BYTES = 64 * 1024 * 1024;
const O_NOFOLLOW = fsConstants.O_NOFOLLOW ?? 0;

export interface OpenSpecRootOptions {
  readonly cwd: string;
  readonly hostDataDir?: string | null;
  readonly projectKey?: string | null;
  readonly explicitRoot?: string | null;
  readonly storageMode?: SpecStorageMode | null;
  readonly externalSpecsBaseDir?: string | null;
}

export interface ResolvedOpenSpecRoot {
  readonly openspecRoot: string;
  readonly specLocation: SpecLocation;
  readonly isExternalSpec: boolean;
  readonly exists: boolean;
}

function safeLstat(targetPath: string) {
  try {
    return lstatSync(targetPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw err;
  }
}

function isNonSymlinkDir(targetPath: string): boolean {
  const st = safeLstat(targetPath);
  return st !== null && !st.isSymbolicLink() && st.isDirectory();
}

function isNonSymlinkFile(targetPath: string): boolean {
  const st = safeLstat(targetPath);
  return st !== null && !st.isSymbolicLink() && st.isFile();
}

function expandHomePath(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === "~") return os.homedir();
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return trimmed;
}

function assertSafeRootPath(candidate: string): string {
  if (!candidate || candidate.includes("\0") || /[\r\n]/.test(candidate)) {
    throw new Error("Invalid OpenSpec directory path (contains control characters or NUL).");
  }
  const resolved = path.resolve(candidate);
  if (path.parse(resolved).root === resolved) {
    throw new Error("Refusing to use filesystem root as OpenSpec directory.");
  }
  return resolved;
}

function resolveRealPathWithAncestor(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  const trailing: string[] = [];
  let cursor = resolved;
  while (safeLstat(cursor) === null) {
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    trailing.unshift(path.basename(cursor));
    cursor = parent;
  }
  // If cursor itself is a dangling symlink, realpathSync throws ENOENT — handle by resolving parent + basename
  let realBase: string;
  try {
    realBase = realpathSync(cursor);
  } catch {
    const parent = path.dirname(cursor);
    const parentReal = parent !== cursor && safeLstat(parent) !== null ? realpathSync(parent) : parent;
    realBase = path.join(parentReal, path.basename(cursor));
  }
  return trailing.length > 0 ? path.join(realBase, ...trailing) : realBase;
}

function isInsideDirectory(parentDir: string, childPath: string): boolean {
  const realParent = resolveRealPathWithAncestor(parentDir);
  const realChild = resolveRealPathWithAncestor(childPath);
  const rel = path.relative(realParent, realChild);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/**
 * Verifies with `lstatSync` (catching BOTH live AND dangling symlinks) that:
 * 1. `rootDir` itself is not a symlink (if it exists);
 * 2. `targetPath` lies inside `rootDir` lexically AND after realpath resolution;
 * 3. No existing path component from `rootDir` down to `targetPath` is a symlink.
 */
function assertNoSymlinkChainFrom(rootDir: string, targetPath: string, label: string): void {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(targetPath);

  const rootStat = safeLstat(resolvedRoot);
  if (rootStat?.isSymbolicLink()) {
    throw new Error(`Refusing symlinked OpenSpec root directory (${label}).`);
  }

  const rel = path.relative(resolvedRoot, resolvedTarget);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Refusing to access path outside OpenSpec root (${label}).`);
  }

  if (rel) {
    const parts = rel.split(path.sep).filter(Boolean);
    let cursor = resolvedRoot;
    for (const part of parts) {
      cursor = path.join(cursor, part);
      const st = safeLstat(cursor);
      if (st === null) break;
      if (st.isSymbolicLink()) {
        throw new Error(`Refusing symlink path component inside OpenSpec directory (${label}).`);
      }
    }
  }

  if (!isInsideDirectory(resolvedRoot, resolvedTarget)) {
    throw new Error(`Resolved path escapes OpenSpec root directory (${label}).`);
  }
}

/**
 * Creates directories step-by-step from `rootDir` to `targetDir`, rejecting any symlink
 * component (including dangling symlinks) before touching the filesystem.
 */
function ensureNonSymlinkDirChain(rootDir: string, targetDir: string, label: string): void {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(targetDir);
  assertNoSymlinkChainFrom(resolvedRoot, resolvedTarget, label);

  const rootStat = safeLstat(resolvedRoot);
  if (rootStat === null) {
    mkdirSync(resolvedRoot, { recursive: true });
  } else if (!rootStat.isDirectory()) {
    throw new Error(`Expected directory at OpenSpec root (${label}).`);
  }

  const rel = path.relative(resolvedRoot, resolvedTarget);
  if (!rel) return;
  const parts = rel.split(path.sep).filter(Boolean);
  let cursor = resolvedRoot;
  for (const part of parts) {
    cursor = path.join(cursor, part);
    const st = safeLstat(cursor);
    if (st === null) {
      mkdirSync(cursor);
    } else if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new Error(`Refusing non-directory or symlink component inside OpenSpec root (${label}).`);
    }
  }
}

/**
 * Atomically writes exact bytes under `rootDir` without ever following a symlink
 * (including dangling symlinks): writes to a sibling `O_CREAT|O_EXCL|O_NOFOLLOW` temp file
 * and renames into place after confirming target is not a symlink.
 */
function writeBytesNoFollowAtomic(
  rootDir: string,
  targetPath: string,
  bytes: Buffer,
  label: string,
  mode = 0o644,
): number {
  const resolvedTarget = path.resolve(targetPath);
  const parentDir = path.dirname(resolvedTarget);
  ensureNonSymlinkDirChain(rootDir, parentDir, label);
  assertNoSymlinkChainFrom(rootDir, resolvedTarget, label);

  const existing = safeLstat(resolvedTarget);
  if (existing !== null) {
    if (existing.isSymbolicLink()) {
      throw new Error(`Refusing to overwrite symlink (${label}).`);
    }
    if (!existing.isFile()) {
      throw new Error(`Refusing to overwrite non-file (${label}).`);
    }
  }

  const tmpName = `.sh-tmp-${process.pid}-${randomBytes(6).toString("hex")}`;
  const tmpPath = path.join(parentDir, tmpName);
  let fd: number | null = null;
  try {
    fd = openSync(
      tmpPath,
      fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | O_NOFOLLOW,
      mode,
    );
    let offset = 0;
    while (offset < bytes.length) {
      offset += writeSync(fd, bytes, offset, bytes.length - offset);
    }
    closeSync(fd);
    fd = null;

    // Re-verify target is still not a symlink or non-file immediately before atomic rename
    const targetBeforeRename = safeLstat(resolvedTarget);
    if (targetBeforeRename !== null) {
      if (targetBeforeRename.isSymbolicLink()) {
        throw new Error(`Refusing to overwrite symlink (${label}).`);
      }
      if (!targetBeforeRename.isFile()) {
        throw new Error(`Refusing to overwrite non-file (${label}).`);
      }
    }
    renameSync(tmpPath, resolvedTarget);
    return bytes.length;
  } catch (err) {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close failure
      }
    }
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      // Ignore cleanup failure
    }
    throw err;
  }
}

function writeFileNoFollowAtomic(
  rootDir: string,
  targetPath: string,
  content: string,
  label: string,
): number {
  return writeBytesNoFollowAtomic(rootDir, targetPath, Buffer.from(content, "utf8"), label);
}

/**
 * Reads an entire regular file under `rootDir` with kernel-level `O_NOFOLLOW` and a strict
 * Fail-Closed size guard. Never truncates silently — throws if the file exceeds `maxBytes`.
 */
function readExactBytesNoFollow(
  rootDir: string,
  filePath: string,
  maxBytes: number,
  label: string,
): Buffer {
  const resolvedTarget = path.resolve(filePath);
  assertNoSymlinkChainFrom(rootDir, resolvedTarget, label);
  const st = safeLstat(resolvedTarget);
  if (st === null) {
    throw new Error(`Expected regular file not found (${label}).`);
  }
  if (st.isSymbolicLink()) {
    throw new Error(`Refusing to read symlink file (${label}).`);
  }
  if (!st.isFile()) {
    throw new Error(`Refusing to read non-regular file (${label}).`);
  }

  let fd: number | null = null;
  try {
    fd = openSync(resolvedTarget, fsConstants.O_RDONLY | O_NOFOLLOW);
    const fdStat = fstatSync(fd);
    if (!fdStat.isFile()) {
      throw new Error(`Refusing to read non-regular file (${label}).`);
    }
    if (fdStat.size > maxBytes) {
      throw new Error(
        `File (${label}) exceeds maximum allowed size (${maxBytes} bytes); refusing silent truncation.`,
      );
    }

    const chunks: Buffer[] = [];
    let total = 0;
    const chunkBuf = Buffer.allocUnsafe(64 * 1024);
    while (true) {
      const n = readSync(fd, chunkBuf, 0, chunkBuf.length, null);
      if (n <= 0) break;
      total += n;
      if (total > maxBytes) {
        throw new Error(
          `File (${label}) exceeded maximum allowed size (${maxBytes} bytes) during read; refusing silent truncation.`,
        );
      }
      chunks.push(Buffer.from(chunkBuf.subarray(0, n)));
    }
    return Buffer.concat(chunks, total);
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close failure
      }
    }
  }
}

/**
 * Copies a file byte-for-byte without UTF-8 transcoding and without following symlinks,
 * preserving POSIX mode bits and failing closed above `maxBytes` (never silently truncating).
 */
function copyFileRawNoFollow(
  rootDir: string,
  srcPath: string,
  dstPath: string,
  label: string,
  maxBytes = MAX_ARCHIVE_COPY_FILE_BYTES,
): void {
  const resolvedSrc = path.resolve(srcPath);
  const resolvedDst = path.resolve(dstPath);
  assertNoSymlinkChainFrom(rootDir, resolvedSrc, label);
  const parentDir = path.dirname(resolvedDst);
  ensureNonSymlinkDirChain(rootDir, parentDir, label);
  assertNoSymlinkChainFrom(rootDir, resolvedDst, label);

  const existingDst = safeLstat(resolvedDst);
  if (existingDst !== null) {
    if (existingDst.isSymbolicLink() || !existingDst.isFile()) {
      throw new Error(`Refusing to overwrite symlink or non-file (${label}).`);
    }
  }

  const tmpName = `.sh-cp-${process.pid}-${randomBytes(6).toString("hex")}`;
  const tmpPath = path.join(parentDir, tmpName);
  let srcFd: number | null = null;
  let dstFd: number | null = null;
  try {
    srcFd = openSync(resolvedSrc, fsConstants.O_RDONLY | O_NOFOLLOW);
    const srcStat = fstatSync(srcFd);
    if (!srcStat.isFile()) {
      throw new Error(`Refusing to copy non-regular file (${label}).`);
    }
    if (srcStat.size > maxBytes) {
      throw new Error(
        `File (${label}) exceeds archive copy limit (${maxBytes} bytes); refusing silent truncation.`,
      );
    }
    const mode = srcStat.mode & 0o777 ? srcStat.mode & 0o777 : 0o644;
    dstFd = openSync(
      tmpPath,
      fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | O_NOFOLLOW,
      mode,
    );

    const chunkBuf = Buffer.allocUnsafe(64 * 1024);
    let copied = 0;
    while (true) {
      const n = readSync(srcFd, chunkBuf, 0, chunkBuf.length, null);
      if (n <= 0) break;
      copied += n;
      if (copied > maxBytes) {
        throw new Error(
          `File (${label}) exceeded archive copy limit (${maxBytes} bytes) during copy; refusing silent truncation.`,
        );
      }
      let off = 0;
      while (off < n) {
        off += writeSync(dstFd, chunkBuf, off, n - off);
      }
    }

    closeSync(srcFd);
    srcFd = null;
    closeSync(dstFd);
    dstFd = null;

    const dstBeforeRename = safeLstat(resolvedDst);
    if (dstBeforeRename !== null && (dstBeforeRename.isSymbolicLink() || !dstBeforeRename.isFile())) {
      throw new Error(`Refusing to overwrite symlink or non-file (${label}).`);
    }
    renameSync(tmpPath, resolvedDst);
  } catch (err) {
    if (srcFd !== null) {
      try {
        closeSync(srcFd);
      } catch {
        // Ignore close failure
      }
    }
    if (dstFd !== null) {
      try {
        closeSync(dstFd);
      } catch {
        // Ignore close failure
      }
    }
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      // Ignore cleanup failure
    }
    throw err;
  }
}

interface ReadByteBudget {
  remainingBytes: number;
  remainingFiles: number;
  truncated: boolean;
}

/**
 * Reads a regular file under `rootDir` with kernel-level `O_NOFOLLOW`, rejecting symlinks,
 * special devices, and oversized reads while tracking exact UTF-8 byte & file-count budgets.
 */
function readFileBoundedNoFollow(
  rootDir: string,
  filePath: string,
  budget: ReadByteBudget,
  label: string,
): string | null {
  const resolvedTarget = path.resolve(filePath);
  assertNoSymlinkChainFrom(rootDir, resolvedTarget, label);

  const st = safeLstat(resolvedTarget);
  if (st === null) return null;
  if (st.isSymbolicLink()) {
    throw new Error(`Refusing to read symlink file (${label}).`);
  }
  if (!st.isFile()) return null;

  if (budget.remainingBytes <= 0 || budget.remainingFiles <= 0) {
    budget.truncated = true;
    return null;
  }

  const maxToRead = Math.min(MAX_SINGLE_SPEC_READ_BYTES, budget.remainingBytes);
  let fd: number | null = null;
  try {
    fd = openSync(resolvedTarget, fsConstants.O_RDONLY | O_NOFOLLOW);
    const fdStat = fstatSync(fd);
    if (!fdStat.isFile()) {
      throw new Error(`Refusing to read non-regular file (${label}).`);
    }

    // Read up to maxToRead + 1 byte to detect truncation accurately without loading entire file
    const buf = Buffer.alloc(maxToRead + 1);
    let totalRead = 0;
    while (totalRead < buf.length) {
      const n = readSync(fd, buf, totalRead, buf.length - totalRead, null);
      if (n <= 0) break;
      totalRead += n;
    }

    budget.remainingFiles -= 1;
    const hitCap = totalRead > maxToRead;
    const sliceLen = hitCap ? maxToRead : totalRead;
    budget.remainingBytes = Math.max(0, budget.remainingBytes - sliceLen);

    let text = buf.subarray(0, sliceLen).toString("utf8");
    if (hitCap) {
      // Strip any trailing replacement character caused by slicing mid UTF-8 sequence
      text = text.replace(/\uFFFD+$/, "");
      budget.truncated = true;
      return `${text}\n\n... [truncated]`;
    }
    return text;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") return null;
    if (code === "ELOOP") {
      throw new Error(`Refusing to follow symlink (${label}).`);
    }
    throw err;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close failure
      }
    }
  }
}

export function sanitizeProjectSpecSlug(projectKey: string): string {
  const raw = projectKey.trim() || "project";
  const prefix =
    raw
      .replace(/[^A-Za-z0-9._-]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 40) || "project";
  const hash = createHash("sha256").update(raw).digest("hex").slice(0, 10);
  return `${prefix}_${hash}`;
}

export function assertValidChangeId(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes("..") || !SAFE_CHANGE_ID_RE.test(trimmed)) {
    throw new Error(
      `Invalid changeId "${raw}". Use 1–128 alphanumeric, '.', '_', or '-' characters (no slashes or '..').`,
    );
  }
  return trimmed;
}

function normalizeSafeChangeRelativePath(raw: string): string {
  const normalized = raw.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (
    !normalized ||
    normalized.startsWith("/") ||
    normalized.includes("\0") ||
    normalized.includes("..")
  ) {
    throw new Error(`Invalid OpenSpec relative file path "${raw}".`);
  }
  if (
    normalized === "proposal.md" ||
    normalized === "design.md" ||
    normalized === "tasks.md"
  ) {
    return normalized;
  }
  const parts = normalized.split("/");
  if (
    parts[0] === "specs" &&
    parts.length >= 2 &&
    parts.length <= 4 &&
    parts[parts.length - 1]?.endsWith(".md") &&
    parts.slice(1).every((seg) => SAFE_PATH_SEGMENT_RE.test(seg))
  ) {
    return normalized;
  }
  throw new Error(
    `Unsupported OpenSpec file "${raw}". Allowed: proposal.md, design.md, tasks.md, or specs/<capability>/spec.md.`,
  );
}

/**
 * Resolves the effective OpenSpec root directory with external-first priority
 * and seamless backward compatibility for repositories that already have `<cwd>/openspec/`.
 *
 * Resolution order:
 * 1. Explicit `explicitRoot` override:
 *    - `"repo"` / `"./openspec"` -> `<cwd>/openspec` (`in_repo`)
 *    - `"external"` -> managed external root (throws if hostDataDir/projectKey unavailable; NEVER falls back to `<cwd>/external`)
 *    - absolute or relative path -> resolved safely (`external_custom` or `in_repo`)
 * 2. When `storageMode === "repo"`, use `<cwd>/openspec`.
 * 3. Default (`storageMode === "external"`):
 *    a. If the managed external root already exists on disk, use it (`external_managed`).
 *    b. Else if `<cwd>/openspec` already exists on disk, keep reading/using it (`in_repo`, backward compat).
 *    c. Else default to `<externalBase>/<projectSlug>/openspec` (`external_managed`, zero repo intrusion).
 */
export function resolveEffectiveOpenSpecRoot(
  options: OpenSpecRootOptions,
): ResolvedOpenSpecRoot {
  const {
    cwd,
    hostDataDir,
    projectKey,
    explicitRoot,
    storageMode = "external",
    externalSpecsBaseDir,
  } = options;
  const localRepoRoot = path.resolve(cwd, "openspec");

  const trimmedExplicit = explicitRoot?.trim();
  const trimmedBase = externalSpecsBaseDir?.trim();
  const baseDir = trimmedBase
    ? assertSafeRootPath(expandHomePath(trimmedBase))
    : hostDataDir?.trim()
      ? assertSafeRootPath(path.join(hostDataDir.trim(), "spec-harness", "specs"))
      : null;

  const managedRoot =
    baseDir && projectKey?.trim()
      ? path.join(baseDir, sanitizeProjectSpecSlug(projectKey.trim()), "openspec")
      : null;

  if (trimmedExplicit) {
    if (trimmedExplicit === "repo" || trimmedExplicit === "./openspec") {
      return {
        openspecRoot: localRepoRoot,
        specLocation: "in_repo",
        isExternalSpec: false,
        exists: isNonSymlinkDir(localRepoRoot),
      };
    }
    if (trimmedExplicit === "external") {
      if (!managedRoot) {
        throw new Error(
          'Explicit openspecRoot "external" requires hostDataDir (or externalSpecsBaseDir) and projectKey so specs never leak into the target repository.',
        );
      }
      return {
        openspecRoot: managedRoot,
        specLocation: "external_managed",
        isExternalSpec: true,
        exists: isNonSymlinkDir(managedRoot),
      };
    }
    const expanded = expandHomePath(trimmedExplicit);
    const candidate = path.isAbsolute(expanded)
      ? assertSafeRootPath(expanded)
      : assertSafeRootPath(path.resolve(cwd, expanded));
    const isExternalSpec = !isInsideDirectory(cwd, candidate);
    const isManagedRoot =
      managedRoot !== null && path.resolve(candidate) === path.resolve(managedRoot);
    return {
      openspecRoot: candidate,
      specLocation: isExternalSpec
        ? isManagedRoot
          ? "external_managed"
          : "external_custom"
        : "in_repo",
      isExternalSpec,
      exists: isNonSymlinkDir(candidate),
    };
  }

  if (storageMode === "repo") {
    return {
      openspecRoot: localRepoRoot,
      specLocation: "in_repo",
      isExternalSpec: false,
      exists: isNonSymlinkDir(localRepoRoot),
    };
  }

  if (managedRoot && isNonSymlinkDir(managedRoot)) {
    return {
      openspecRoot: managedRoot,
      specLocation: "external_managed",
      isExternalSpec: true,
      exists: true,
    };
  }

  if (isNonSymlinkDir(localRepoRoot)) {
    return {
      openspecRoot: localRepoRoot,
      specLocation: "in_repo",
      isExternalSpec: false,
      exists: true,
    };
  }

  if (managedRoot) {
    return {
      openspecRoot: managedRoot,
      specLocation: "external_managed",
      isExternalSpec: true,
      exists: false,
    };
  }

  return {
    openspecRoot: localRepoRoot,
    specLocation: "in_repo",
    isExternalSpec: false,
    exists: isNonSymlinkDir(localRepoRoot),
  };
}

export function resolveOpenSpecRoot(
  cwd: string,
  explicitRoot?: string | null,
): string | null {
  if (explicitRoot?.trim()) {
    const expanded = expandHomePath(explicitRoot.trim());
    const candidate = path.isAbsolute(expanded)
      ? path.resolve(expanded)
      : path.resolve(cwd, expanded);
    if (isNonSymlinkDir(candidate)) return candidate;
  }
  const local = path.join(cwd, "openspec");
  if (isNonSymlinkDir(local)) {
    return local;
  }
  return null;
}

export async function probeOpenSpecCli(cwd: string): Promise<boolean> {
  const probeCwd = isNonSymlinkDir(cwd) ? cwd : os.tmpdir();
  try {
    await execFileAsync("openspec", ["--version"], {
      cwd: probeCwd,
      timeout: 5_000,
    });
    return true;
  } catch {
    return false;
  }
}

function parseProposalTitle(
  openspecRoot: string,
  proposalPath: string,
  fallback: string,
): string {
  try {
    const content = readFileBoundedNoFollow(
      openspecRoot,
      proposalPath,
      { remainingBytes: 16 * 1024, remainingFiles: 1, truncated: false },
      "proposal.md",
    );
    if (!content) return fallback;
    for (const line of content.split(/\r?\n/)) {
      const m = /^#\s+(.+)$/.exec(line.trim());
      if (m?.[1]?.trim()) return m[1].trim();
    }
  } catch {
    // Ignore unreadable or symlinked proposal
  }
  return fallback;
}

function parseTasksMarkdown(
  openspecRoot: string,
  tasksPath: string,
): {
  readonly total: number;
  readonly completed: number;
  readonly items: string[];
} {
  try {
    const content = readFileBoundedNoFollow(
      openspecRoot,
      tasksPath,
      { remainingBytes: 32 * 1024, remainingFiles: 1, truncated: false },
      "tasks.md",
    );
    if (!content) return { total: 0, completed: 0, items: [] };
    const items: string[] = [];
    let total = 0;
    let completed = 0;
    for (const line of content.split(/\r?\n/)) {
      const m = /^\s*[-*]\s+\[([ xX])\]\s+(.+)$/.exec(line);
      if (!m) continue;
      total += 1;
      const done = (m[1] ?? "").toLowerCase() === "x";
      if (done) completed += 1;
      const label = m[2]?.trim();
      if (label) items.push(label);
    }
    return { total, completed, items };
  } catch {
    return { total: 0, completed: 0, items: [] };
  }
}

function scanLocalChangesAtRoot(openspecRoot: string): OpenSpecChangeInfo[] {
  if (!isNonSymlinkDir(openspecRoot)) return [];
  const changesDir = path.join(openspecRoot, "changes");
  if (!isNonSymlinkDir(changesDir)) {
    return [];
  }

  const entries = readdirSync(changesDir, { withFileTypes: true });
  const changes: OpenSpecChangeInfo[] = [];

  for (const entry of entries) {
    if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
    if (entry.name === "archive" || entry.name.startsWith(".")) continue;
    const changePath = path.join(changesDir, entry.name);
    if (!isNonSymlinkDir(changePath)) continue;
    const proposalPath = path.join(changePath, "proposal.md");
    const designPath = path.join(changePath, "design.md");
    const specsPath = path.join(changePath, "specs");
    const tasksPath = path.join(changePath, "tasks.md");

    const tasks = parseTasksMarkdown(openspecRoot, tasksPath);
    changes.push({
      id: entry.name,
      title: parseProposalTitle(openspecRoot, proposalPath, entry.name),
      path: changePath,
      source: "local",
      hasProposal: isNonSymlinkFile(proposalPath),
      hasDesign: isNonSymlinkFile(designPath),
      hasSpecs: isNonSymlinkDir(specsPath),
      hasTasks: isNonSymlinkFile(tasksPath),
      tasksTotal: tasks.total,
      tasksCompleted: tasks.completed,
      taskItems: tasks.items,
    });
  }

  changes.sort((a, b) => a.id.localeCompare(b.id));
  return changes;
}

export function listOpenSpecChangesLocal(
  cwd: string,
  explicitRoot?: string | null,
): {
  readonly openspecRoot: string | null;
  readonly changes: OpenSpecChangeInfo[];
} {
  const openspecRoot = resolveOpenSpecRoot(cwd, explicitRoot);
  if (!openspecRoot) {
    return { openspecRoot: null, changes: [] };
  }
  return {
    openspecRoot,
    changes: scanLocalChangesAtRoot(openspecRoot),
  };
}

function resolveCliWorkingDirForRoot(openspecRoot: string): string | null {
  if (path.basename(openspecRoot) !== "openspec") return null;
  const parent = path.dirname(openspecRoot);
  return isNonSymlinkDir(parent) ? parent : null;
}

/**
 * Discovers active OpenSpec changes from the resolved external or in-repo root,
 * plus any OpenSpec Store entries when `openspec` CLI is available at that root.
 */
export async function listOpenSpecChangesUnified(
  cwdOrOptions: string | OpenSpecRootOptions,
  explicitRoot?: string | null,
): Promise<{
  readonly openspecRoot: string | null;
  readonly specLocation: SpecLocation;
  readonly isExternalSpec: boolean;
  readonly openspecExists: boolean;
  readonly changes: OpenSpecChangeInfo[];
}> {
  const opts: OpenSpecRootOptions =
    typeof cwdOrOptions === "string"
      ? { cwd: cwdOrOptions, explicitRoot, storageMode: explicitRoot ? "external" : "repo" }
      : cwdOrOptions;

  const resolved = resolveEffectiveOpenSpecRoot(opts);
  const localChanges = resolved.exists ? scanLocalChangesAtRoot(resolved.openspecRoot) : [];
  const byId = new Map<string, OpenSpecChangeInfo>(
    localChanges.map((c) => [c.id, c]),
  );

  const cliCwd = resolved.exists ? resolveCliWorkingDirForRoot(resolved.openspecRoot) : null;
  if (cliCwd && (await probeOpenSpecCli(cliCwd))) {
    try {
      const { stdout } = await execFileAsync("openspec", ["list", "--json"], {
        cwd: cliCwd,
        timeout: 15_000,
        maxBuffer: 2 * 1024 * 1024,
      });
      const parsed: unknown = JSON.parse(String(stdout));
      const rawItems = Array.isArray(parsed)
        ? parsed
        : parsed &&
            typeof parsed === "object" &&
            Array.isArray((parsed as { changes?: unknown }).changes)
          ? (parsed as { changes: unknown[] }).changes
          : [];
      for (const item of rawItems) {
        if (!item || typeof item !== "object") continue;
        const rec = item as Record<string, unknown>;
        const id = String(rec.name ?? rec.id ?? "").trim();
        if (!id || byId.has(id)) continue;
        const completed = Number(rec.completedTasks ?? 0);
        const total = Number(rec.totalTasks ?? 0);
        byId.set(id, {
          id,
          title: String(rec.title ?? id),
          path: String(rec.path ?? `openspec-store://${id}`),
          source: "store",
          hasProposal: true,
          hasDesign: true,
          hasSpecs: true,
          hasTasks: total > 0,
          tasksTotal: Number.isFinite(total) ? Math.max(0, total) : 0,
          tasksCompleted: Number.isFinite(completed) ? Math.max(0, completed) : 0,
          taskItems: [],
        });
      }
    } catch {
      // Fall back silently to direct filesystem scan when CLI output is unavailable
    }
  }

  const changes = Array.from(byId.values()).sort((a, b) => a.id.localeCompare(b.id));
  return {
    openspecRoot: resolved.openspecRoot,
    specLocation: resolved.specLocation,
    isExternalSpec: resolved.isExternalSpec,
    openspecExists: resolved.exists,
    changes,
  };
}

function ensureOpenSpecSkeleton(openspecRoot: string): void {
  ensureNonSymlinkDirChain(openspecRoot, path.join(openspecRoot, "changes"), "changes");
  ensureNonSymlinkDirChain(openspecRoot, path.join(openspecRoot, "specs"), "specs");
  const configPath = path.join(openspecRoot, "config.yaml");
  assertNoSymlinkChainFrom(openspecRoot, configPath, "config.yaml");
  if (safeLstat(configPath) === null) {
    writeFileNoFollowAtomic(openspecRoot, configPath, "schema: spec-driven\n", "config.yaml");
  }
}

function writeChangeMetadataYaml(
  openspecRoot: string,
  changePath: string,
  skipSpecs: boolean,
): void {
  const metaPath = path.join(changePath, ".openspec.yaml");
  const content = skipSpecs
    ? "schema: spec-driven\nskip_specs: true\n"
    : "schema: spec-driven\n";
  writeFileNoFollowAtomic(openspecRoot, metaPath, content, ".openspec.yaml");
}

export function createOpenSpecChange(
  options: OpenSpecRootOptions & {
    readonly changeId: string;
    readonly title?: string;
    readonly proposal?: string;
    readonly design?: string;
    readonly tasks?: string;
    readonly specFiles?: Readonly<Record<string, string>>;
    readonly overwrite?: boolean;
  },
): {
  readonly openspecRoot: string;
  readonly changePath: string;
  readonly specLocation: SpecLocation;
  readonly isExternalSpec: boolean;
  readonly createdFiles: string[];
} {
  const changeId = assertValidChangeId(options.changeId);
  const resolved = resolveEffectiveOpenSpecRoot(options);
  ensureOpenSpecSkeleton(resolved.openspecRoot);

  const changesRoot = path.join(resolved.openspecRoot, "changes");
  const changePath = path.join(changesRoot, changeId);
  assertNoSymlinkChainFrom(resolved.openspecRoot, changePath, `changes/${changeId}`);

  const existingStat = safeLstat(changePath);
  if (existingStat !== null) {
    if (existingStat.isSymbolicLink() || !existingStat.isDirectory()) {
      throw new Error(`Unsafe OpenSpec change path for "${changeId}".`);
    }
    if (!options.overwrite) {
      throw new Error(
        `OpenSpec change "${changeId}" already exists at ${changePath}. Pass overwrite=true or use spec.update to edit existing files.`,
      );
    }
  }
  ensureNonSymlinkDirChain(resolved.openspecRoot, changePath, `changes/${changeId}`);

  const displayTitle = options.title?.trim() || changeId;
  const proposalContent =
    options.proposal?.trim() ||
    [
      `# ${displayTitle}`,
      "",
      "## Why",
      `Deliver ${displayTitle} with clear acceptance criteria, bounded blast radius, and automated verification gates.`,
      "",
      "## What Changes",
      "- Outline concrete deliverables, touched modules, and contract boundaries.",
      "",
      "## Out of Scope",
      "- List explicit non-goals to prevent scope creep.",
      "",
    ].join("\n");

  const tasksContent =
    options.tasks?.trim() ||
    [
      `# Tasks: ${displayTitle}`,
      "",
      "- [ ] 1. Implement core changes and contracts",
      "- [ ] 2. Add unit and negative/boundary tests",
      "- [ ] 3. Verify all checks and gates pass",
      "",
    ].join("\n");

  const createdFiles: string[] = [];
  const writeRel = (relPath: string, content: string) => {
    const safeRel = normalizeSafeChangeRelativePath(relPath);
    const fullPath = path.join(changePath, safeRel);
    writeFileNoFollowAtomic(resolved.openspecRoot, fullPath, content, safeRel);
    createdFiles.push(safeRel);
  };

  const specEntries = options.specFiles ? Object.entries(options.specFiles) : [];
  // Emit .openspec.yaml with `skip_specs: true` when no delta specs are declared so
  // real `openspec validate --strict` and `openspec archive --yes` pass cleanly out of the box.
  writeChangeMetadataYaml(resolved.openspecRoot, changePath, specEntries.length === 0);

  writeRel("proposal.md", proposalContent);
  writeRel("tasks.md", tasksContent);
  if (options.design?.trim()) {
    writeRel("design.md", options.design);
  }
  for (const [key, content] of specEntries) {
    const normalizedKey = key.startsWith("specs/")
      ? key
      : key.endsWith(".md")
        ? `specs/${key}`
        : `specs/${key}/spec.md`;
    writeRel(normalizedKey, content);
  }

  return {
    openspecRoot: resolved.openspecRoot,
    changePath,
    specLocation: resolved.specLocation,
    isExternalSpec: resolved.isExternalSpec,
    createdFiles,
  };
}

function collectSpecMarkdownFiles(
  openspecRoot: string,
  baseDir: string,
  currentDir: string,
  out: Record<string, string>,
  budget: ReadByteBudget,
  depth = 0,
): void {
  if (depth > 4) return;
  if (budget.remainingBytes <= 0 || budget.remainingFiles <= 0) {
    budget.truncated = true;
    return;
  }
  if (!isNonSymlinkDir(currentDir)) return;
  assertNoSymlinkChainFrom(openspecRoot, currentDir, "specs");

  for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const full = path.join(currentDir, entry.name);
    const st = safeLstat(full);
    if (st === null || st.isSymbolicLink()) continue;
    if (st.isDirectory()) {
      collectSpecMarkdownFiles(openspecRoot, baseDir, full, out, budget, depth + 1);
    } else if (st.isFile() && entry.name.endsWith(".md")) {
      if (budget.remainingBytes <= 0 || budget.remainingFiles <= 0) {
        budget.truncated = true;
        return;
      }
      const rel = path.relative(baseDir, full).replace(/\\/g, "/");
      const content = readFileBoundedNoFollow(openspecRoot, full, budget, `specs/${rel}`);
      if (content !== null) {
        out[rel] = content;
      }
    }
  }
}

export function readOpenSpecChange(
  options: OpenSpecRootOptions & { readonly changeId: string },
): {
  readonly openspecRoot: string;
  readonly changePath: string;
  readonly specLocation: SpecLocation;
  readonly isExternalSpec: boolean;
  readonly exists: boolean;
  readonly files: {
    readonly proposal: string | null;
    readonly design: string | null;
    readonly tasks: string | null;
    readonly specs: Record<string, string>;
  };
  readonly truncated: boolean;
} {
  const changeId = assertValidChangeId(options.changeId);
  const resolved = resolveEffectiveOpenSpecRoot(options);
  const changePath = path.join(resolved.openspecRoot, "changes", changeId);

  if (safeLstat(resolved.openspecRoot) === null || safeLstat(changePath) === null) {
    return {
      openspecRoot: resolved.openspecRoot,
      changePath,
      specLocation: resolved.specLocation,
      isExternalSpec: resolved.isExternalSpec,
      exists: false,
      files: { proposal: null, design: null, tasks: null, specs: {} },
      truncated: false,
    };
  }

  // Strictly reject any symlink anywhere along openspecRoot -> changes -> changeId
  assertNoSymlinkChainFrom(resolved.openspecRoot, changePath, `changes/${changeId}`);
  if (!isNonSymlinkDir(changePath)) {
    return {
      openspecRoot: resolved.openspecRoot,
      changePath,
      specLocation: resolved.specLocation,
      isExternalSpec: resolved.isExternalSpec,
      exists: false,
      files: { proposal: null, design: null, tasks: null, specs: {} },
      truncated: false,
    };
  }

  const budget: ReadByteBudget = {
    remainingBytes: MAX_TOTAL_SPEC_READ_BYTES,
    remainingFiles: MAX_SPEC_READ_FILES,
    truncated: false,
  };
  const proposal = readFileBoundedNoFollow(
    resolved.openspecRoot,
    path.join(changePath, "proposal.md"),
    budget,
    "proposal.md",
  );
  const design = readFileBoundedNoFollow(
    resolved.openspecRoot,
    path.join(changePath, "design.md"),
    budget,
    "design.md",
  );
  const tasks = readFileBoundedNoFollow(
    resolved.openspecRoot,
    path.join(changePath, "tasks.md"),
    budget,
    "tasks.md",
  );
  const specs: Record<string, string> = {};
  const specsDir = path.join(changePath, "specs");
  if (safeLstat(specsDir) !== null) {
    assertNoSymlinkChainFrom(resolved.openspecRoot, specsDir, "specs");
    collectSpecMarkdownFiles(resolved.openspecRoot, specsDir, specsDir, specs, budget);
  }

  return {
    openspecRoot: resolved.openspecRoot,
    changePath,
    specLocation: resolved.specLocation,
    isExternalSpec: resolved.isExternalSpec,
    exists: true,
    files: { proposal, design, tasks, specs },
    truncated: budget.truncated,
  };
}

export function updateOpenSpecFile(
  options: OpenSpecRootOptions & {
    readonly changeId: string;
    readonly relativePath: string;
    readonly content: string;
  },
): {
  readonly openspecRoot: string;
  readonly filePath: string;
  readonly specLocation: SpecLocation;
  readonly isExternalSpec: boolean;
  readonly bytesWritten: number;
} {
  const changeId = assertValidChangeId(options.changeId);
  const safeRel = normalizeSafeChangeRelativePath(options.relativePath);
  const resolved = resolveEffectiveOpenSpecRoot(options);
  const changePath = path.join(resolved.openspecRoot, "changes", changeId);

  // Verify the entire chain from openspecRoot down to changePath BEFORE checking directory existence
  assertNoSymlinkChainFrom(resolved.openspecRoot, changePath, `changes/${changeId}`);
  if (!isNonSymlinkDir(changePath)) {
    throw new Error(
      `OpenSpec change "${changeId}" does not exist at ${changePath}. Create it first with spec.create.`,
    );
  }

  const filePath = path.join(changePath, safeRel);
  const bytesWritten = writeFileNoFollowAtomic(
    resolved.openspecRoot,
    filePath,
    options.content,
    safeRel,
  );

  // If a delta spec file was added/updated, clear `skip_specs: true` in .openspec.yaml so
  // `openspec validate --strict` validates the newly declared delta specs.
  if (safeRel.startsWith("specs/")) {
    const metaPath = path.join(changePath, ".openspec.yaml");
    if (isNonSymlinkFile(metaPath)) {
      const existingMeta = readFileBoundedNoFollow(
        resolved.openspecRoot,
        metaPath,
        { remainingBytes: 4096, remainingFiles: 1, truncated: false },
        ".openspec.yaml",
      );
      if (existingMeta && /^\s*skip_specs\s*:\s*true\s*$/m.test(existingMeta)) {
        writeChangeMetadataYaml(resolved.openspecRoot, changePath, false);
      }
    }
  }

  return {
    openspecRoot: resolved.openspecRoot,
    filePath,
    specLocation: resolved.specLocation,
    isExternalSpec: resolved.isExternalSpec,
    bytesWritten,
  };
}

function validateOpenSpecStructural(
  openspecRoot: string,
  changeId: string,
  isExternalSpec: boolean,
): {
  readonly passed: boolean;
  readonly exitCode: number;
  readonly output: string;
  readonly openspecRoot: string;
  readonly isExternalSpec: boolean;
} {
  const changes = scanLocalChangesAtRoot(openspecRoot);
  const found = changes.find((c) => c.id === changeId);
  if (!found) {
    return {
      passed: false,
      exitCode: 1,
      output: `OpenSpec change "${changeId}" does not exist under ${path.join(openspecRoot, "changes")}.`,
      openspecRoot,
      isExternalSpec,
    };
  }
  const missing: string[] = [];
  if (!found.hasProposal) missing.push("proposal.md");
  if (!found.hasTasks) missing.push("tasks.md");
  if (missing.length > 0) {
    return {
      passed: false,
      exitCode: 1,
      output: `Structural validation failed: missing ${missing.join(", ")} in ${found.path}.`,
      openspecRoot,
      isExternalSpec,
    };
  }
  const proposalText = (
    readFileBoundedNoFollow(
      openspecRoot,
      path.join(found.path, "proposal.md"),
      { remainingBytes: 64 * 1024, remainingFiles: 1, truncated: false },
      "proposal.md",
    ) ?? ""
  ).trim();
  const tasksText = (
    readFileBoundedNoFollow(
      openspecRoot,
      path.join(found.path, "tasks.md"),
      { remainingBytes: 64 * 1024, remainingFiles: 1, truncated: false },
      "tasks.md",
    ) ?? ""
  ).trim();
  if (!proposalText || !tasksText) {
    return {
      passed: false,
      exitCode: 1,
      output: `Structural validation failed: proposal.md and tasks.md must be non-empty in ${found.path}.`,
      openspecRoot,
      isExternalSpec,
    };
  }
  return {
    passed: true,
    exitCode: 0,
    output: `Structural OpenSpec validation passed for "${changeId}" at ${found.path}.`,
    openspecRoot,
    isExternalSpec,
  };
}

export async function runOpenSpecValidate(
  cwdOrOptions: string | OpenSpecRootOptions,
  changeIdRaw: string,
): Promise<{
  readonly passed: boolean;
  readonly exitCode: number;
  readonly output: string;
  readonly openspecRoot: string | null;
  readonly isExternalSpec: boolean;
}> {
  const changeId = assertValidChangeId(changeIdRaw);
  const opts: OpenSpecRootOptions =
    typeof cwdOrOptions === "string"
      ? { cwd: cwdOrOptions, storageMode: "repo" }
      : cwdOrOptions;
  const resolved = resolveEffectiveOpenSpecRoot(opts);
  const changePath = path.join(resolved.openspecRoot, "changes", changeId);
  if (safeLstat(resolved.openspecRoot) !== null) {
    assertNoSymlinkChainFrom(resolved.openspecRoot, changePath, `changes/${changeId}`);
  }
  const cliCwd = resolved.exists ? resolveCliWorkingDirForRoot(resolved.openspecRoot) : null;
  const cliOk = cliCwd ? await probeOpenSpecCli(cliCwd) : false;

  if (!cliOk || !cliCwd) {
    return validateOpenSpecStructural(
      resolved.openspecRoot,
      changeId,
      resolved.isExternalSpec,
    );
  }

  try {
    const { stdout, stderr } = await execFileAsync(
      "openspec",
      ["validate", changeId, "--strict"],
      {
        cwd: cliCwd,
        timeout: 60_000,
        maxBuffer: 4 * 1024 * 1024,
      },
    );
    return {
      passed: true,
      exitCode: 0,
      output: `${stdout}${stderr}`.trim() || "openspec validate --strict passed.",
      openspecRoot: resolved.openspecRoot,
      isExternalSpec: resolved.isExternalSpec,
    };
  } catch (err) {
    const e = err as {
      stdout?: string | Buffer;
      stderr?: string | Buffer;
      code?: number | string;
      message?: string;
    };
    return {
      passed: false,
      exitCode: typeof e.code === "number" ? e.code : 1,
      output: `${e.stdout ? String(e.stdout) : ""}\n${e.stderr ? String(e.stderr) : e.message ?? ""}`.trim(),
      openspecRoot: resolved.openspecRoot,
      isExternalSpec: resolved.isExternalSpec,
    };
  }
}

function assertSubtreeFreeOfSymlinks(
  openspecRoot: string,
  dir: string,
  depth = 0,
): void {
  if (depth > 8) {
    throw new Error(`OpenSpec directory nesting exceeds safe depth limit at ${dir}.`);
  }
  assertNoSymlinkChainFrom(openspecRoot, dir, "subtree");
  const st = safeLstat(dir);
  if (st === null || !st.isDirectory()) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const child = path.join(dir, entry.name);
    const childStat = safeLstat(child);
    if (childStat === null) continue;
    if (childStat.isSymbolicLink()) {
      throw new Error(`Refusing symlink entry inside OpenSpec change: ${entry.name}`);
    }
    if (childStat.isDirectory()) {
      assertSubtreeFreeOfSymlinks(openspecRoot, child, depth + 1);
    } else if (!childStat.isFile()) {
      throw new Error(`Refusing non-regular file inside OpenSpec change: ${entry.name}`);
    }
  }
}

export function copyTreeStrictPreservingHidden(
  openspecRoot: string,
  srcDir: string,
  dstDir: string,
  depth = 0,
  maxFileBytes = MAX_ARCHIVE_COPY_FILE_BYTES,
): void {
  if (depth > 8) {
    throw new Error(`OpenSpec copy nesting exceeds safe depth limit at ${srcDir}.`);
  }
  ensureNonSymlinkDirChain(openspecRoot, dstDir, "archive-copy");
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const st = safeLstat(srcPath);
    if (st === null) continue;
    if (st.isSymbolicLink()) {
      throw new Error(`Refusing symlink during archive copy: ${entry.name}`);
    }
    const dstPath = path.join(dstDir, entry.name);
    if (st.isDirectory()) {
      copyTreeStrictPreservingHidden(openspecRoot, srcPath, dstPath, depth + 1, maxFileBytes);
    } else if (st.isFile()) {
      copyFileRawNoFollow(openspecRoot, srcPath, dstPath, entry.name, maxFileBytes);
    } else {
      throw new Error(`Refusing non-regular file during archive copy: ${entry.name}`);
    }
  }
}

interface PlannedDeltaMerge {
  readonly dstPath: string;
  readonly label: string;
  readonly nextBytes: Buffer;
  readonly backupExisted: boolean;
  readonly backupBytes: Buffer | null;
}

function collectDeltaMergePlan(
  openspecRoot: string,
  srcDir: string,
  dstDir: string,
  changeId: string,
  datePrefix: string,
  plan: PlannedDeltaMerge[],
  depth = 0,
  maxFileBytes = MAX_DELTA_MERGE_FILE_BYTES,
): void {
  if (depth > 6) {
    throw new Error(`Delta specs directory nesting exceeds safe depth limit at ${srcDir}.`);
  }
  assertNoSymlinkChainFrom(openspecRoot, dstDir, "specs-target-dir");
  const dstDirStat = safeLstat(dstDir);
  if (dstDirStat !== null && (dstDirStat.isSymbolicLink() || !dstDirStat.isDirectory())) {
    throw new Error(`Refusing to merge delta specs into non-directory target: ${dstDir}`);
  }
  const st = safeLstat(srcDir);
  if (st === null || !st.isDirectory()) return;

  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const srcPath = path.join(srcDir, entry.name);
    const childStat = safeLstat(srcPath);
    if (childStat === null) continue;
    if (childStat.isSymbolicLink()) {
      throw new Error(`Refusing symlink in delta specs: ${entry.name}`);
    }
    const dstPath = path.join(dstDir, entry.name);
    assertNoSymlinkChainFrom(openspecRoot, dstPath, `specs/${entry.name}`);

    if (childStat.isDirectory()) {
      collectDeltaMergePlan(
        openspecRoot,
        srcPath,
        dstPath,
        changeId,
        datePrefix,
        plan,
        depth + 1,
        maxFileBytes,
      );
    } else if (childStat.isFile() && entry.name.endsWith(".md")) {
      const deltaBytes = readExactBytesNoFollow(
        openspecRoot,
        srcPath,
        maxFileBytes,
        `delta:${entry.name}`,
      );
      const deltaText = deltaBytes.toString("utf8");
      const existingStat = safeLstat(dstPath);
      if (existingStat === null) {
        plan.push({
          dstPath,
          label: `specs/${entry.name}`,
          nextBytes: deltaBytes,
          backupExisted: false,
          backupBytes: null,
        });
      } else {
        if (existingStat.isSymbolicLink() || !existingStat.isFile()) {
          throw new Error(`Refusing to merge delta into symlink or non-file: ${dstPath}`);
        }
        const existingBytes = readExactBytesNoFollow(
          openspecRoot,
          dstPath,
          maxFileBytes,
          `specs/${entry.name}`,
        );
        const existing = existingBytes.toString("utf8").trimEnd();
        const delta = deltaText.trim();
        if (delta && !existing.includes(delta)) {
          const mergedText = `${existing}\n\n<!-- Archived delta from ${changeId} (${datePrefix}) -->\n\n${delta}\n`;
          plan.push({
            dstPath,
            label: `specs/${entry.name}`,
            nextBytes: Buffer.from(mergedText, "utf8"),
            backupExisted: true,
            backupBytes: existingBytes,
          });
        }
      }
    }
  }
}

function rollbackAppliedDeltaMerges(
  openspecRoot: string,
  applied: readonly PlannedDeltaMerge[],
): void {
  for (let i = applied.length - 1; i >= 0; i -= 1) {
    const item = applied[i];
    if (!item) continue;
    try {
      if (item.backupExisted && item.backupBytes !== null) {
        writeBytesNoFollowAtomic(openspecRoot, item.dstPath, item.backupBytes, item.label);
      } else {
        rmSync(item.dstPath, { force: true });
      }
    } catch {
      // Best-effort rollback of prior canonical state
    }
  }
}

function findExistingArchivedChangeDir(
  openspecRoot: string,
  changeId: string,
): string | null {
  const archiveRoot = path.join(openspecRoot, "changes", "archive");
  try {
    assertNoSymlinkChainFrom(openspecRoot, archiveRoot, "changes/archive");
    if (!isNonSymlinkDir(archiveRoot)) return null;
    const suffix = `-${changeId}`;
    const entries = readdirSync(archiveRoot)
      .filter((name) => {
        if (!/^\d{4}-\d{2}-\d{2}-/.test(name)) return false;
        const body = name.slice(11);
        return body === changeId || new RegExp(`^${changeId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-\\d+$`).test(body);
      })
      .sort()
      .reverse();
    for (const name of entries) {
      if (!name.includes(suffix)) continue;
      const candidate = path.join(archiveRoot, name);
      assertNoSymlinkChainFrom(openspecRoot, candidate, `changes/archive/${name}`);
      if (isNonSymlinkDir(candidate)) {
        return candidate;
      }
    }
  } catch {
    return null;
  }
  return null;
}

function archiveOpenSpecNative(
  openspecRoot: string,
  changeId: string,
  isExternalSpec: boolean,
  options?: { readonly maxMergeFileBytes?: number; readonly allowAlreadyArchived?: boolean },
): {
  readonly passed: boolean;
  readonly exitCode: number;
  readonly output: string;
  readonly openspecRoot: string;
  readonly archivePath: string | null;
  readonly isExternalSpec: boolean;
  readonly alreadyArchived: boolean;
} {
  const changesDir = path.join(openspecRoot, "changes");
  const sourceDir = path.join(changesDir, changeId);
  const archiveRoot = path.join(changesDir, "archive");
  const canonicalSpecsRoot = path.join(openspecRoot, "specs");

  // 1. Validate ALL roots, subtrees, and canonical merge targets BEFORE mutating disk.
  assertNoSymlinkChainFrom(openspecRoot, sourceDir, `changes/${changeId}`);
  if (!isNonSymlinkDir(sourceDir)) {
    if (options?.allowAlreadyArchived) {
      const existingArchive = findExistingArchivedChangeDir(openspecRoot, changeId);
      if (existingArchive) {
        return {
          passed: true,
          exitCode: 0,
          output: `OpenSpec change "${changeId}" was already archived at ${existingArchive} (idempotent retry).`,
          openspecRoot,
          archivePath: existingArchive,
          isExternalSpec,
          alreadyArchived: true,
        };
      }
    }
    return {
      passed: false,
      exitCode: 1,
      output: `Cannot archive: OpenSpec change "${changeId}" not found at ${sourceDir}.`,
      openspecRoot,
      archivePath: null,
      isExternalSpec,
      alreadyArchived: false,
    };
  }
  assertSubtreeFreeOfSymlinks(openspecRoot, sourceDir);
  assertNoSymlinkChainFrom(openspecRoot, archiveRoot, "changes/archive");
  assertNoSymlinkChainFrom(openspecRoot, canonicalSpecsRoot, "specs");

  const datePrefix = new Date().toISOString().slice(0, 10);
  const deltaSpecsDir = path.join(sourceDir, "specs");
  const mergePlan: PlannedDeltaMerge[] = [];
  if (safeLstat(deltaSpecsDir) !== null) {
    assertNoSymlinkChainFrom(openspecRoot, deltaSpecsDir, `changes/${changeId}/specs`);
    collectDeltaMergePlan(
      openspecRoot,
      deltaSpecsDir,
      canonicalSpecsRoot,
      changeId,
      datePrefix,
      mergePlan,
      0,
      options?.maxMergeFileBytes ?? MAX_DELTA_MERGE_FILE_BYTES,
    );
  }

  ensureNonSymlinkDirChain(openspecRoot, archiveRoot, "changes/archive");
  let targetDir = path.join(archiveRoot, `${datePrefix}-${changeId}`);
  let suffix = 2;
  while (safeLstat(targetDir) !== null) {
    targetDir = path.join(archiveRoot, `${datePrefix}-${changeId}-${suffix}`);
    suffix += 1;
  }
  assertNoSymlinkChainFrom(openspecRoot, targetDir, "archive-target");

  // 2. Apply canonical delta merges first with full backup tracking; any failure rolls back
  //    every modified canonical file while leaving `sourceDir` completely untouched!
  const appliedMerges: PlannedDeltaMerge[] = [];
  try {
    for (const item of mergePlan) {
      writeBytesNoFollowAtomic(openspecRoot, item.dstPath, item.nextBytes, item.label);
      appliedMerges.push(item);
    }
  } catch (mergeErr) {
    rollbackAppliedDeltaMerges(openspecRoot, appliedMerges);
    throw mergeErr;
  }

  // 3. Move change folder into archive (atomic rename, or lossless binary EXDEV staged copy).
  //    If moving fails, roll back all canonical spec merges so the operation is all-or-nothing.
  try {
    try {
      renameSync(sourceDir, targetDir);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== "EXDEV") throw err;
      const stagingDir = path.join(
        archiveRoot,
        `.tmp-archive-${changeId}-${randomBytes(4).toString("hex")}`,
      );
      try {
        copyTreeStrictPreservingHidden(openspecRoot, sourceDir, stagingDir);
        renameSync(stagingDir, targetDir);
        rmSync(sourceDir, { recursive: true, force: true });
      } catch (copyErr) {
        try {
          rmSync(stagingDir, { recursive: true, force: true });
        } catch {
          // Ignore cleanup failure
        }
        throw copyErr;
      }
    }
  } catch (moveErr) {
    rollbackAppliedDeltaMerges(openspecRoot, appliedMerges);
    throw moveErr;
  }

  return {
    passed: true,
    exitCode: 0,
    output: `Archived OpenSpec change "${changeId}" to ${targetDir} (native archive).`,
    openspecRoot,
    archivePath: targetDir,
    isExternalSpec,
    alreadyArchived: false,
  };
}

export async function runOpenSpecArchive(
  cwdOrOptions: string | OpenSpecRootOptions,
  changeIdRaw: string,
  options?: { readonly allowAlreadyArchived?: boolean },
): Promise<{
  readonly passed: boolean;
  readonly exitCode: number;
  readonly output: string;
  readonly openspecRoot: string | null;
  readonly archivePath: string | null;
  readonly isExternalSpec: boolean;
  readonly alreadyArchived: boolean;
}> {
  const changeId = assertValidChangeId(changeIdRaw);
  const opts: OpenSpecRootOptions =
    typeof cwdOrOptions === "string"
      ? { cwd: cwdOrOptions, storageMode: "repo" }
      : cwdOrOptions;
  const resolved = resolveEffectiveOpenSpecRoot(opts);
  const sourceDir = path.join(resolved.openspecRoot, "changes", changeId);
  if (safeLstat(resolved.openspecRoot) !== null) {
    assertNoSymlinkChainFrom(resolved.openspecRoot, sourceDir, `changes/${changeId}`);
    if (isNonSymlinkDir(sourceDir)) {
      assertSubtreeFreeOfSymlinks(resolved.openspecRoot, sourceDir);
    }
    assertNoSymlinkChainFrom(
      resolved.openspecRoot,
      path.join(resolved.openspecRoot, "changes", "archive"),
      "changes/archive",
    );
    assertNoSymlinkChainFrom(
      resolved.openspecRoot,
      path.join(resolved.openspecRoot, "specs"),
      "specs",
    );
  }

  // Idempotent retry support (P1-8): if change was already archived on a prior attempt
  // whose localCommit failed, return passed=true cleanly without failing on missing sourceDir.
  if (options?.allowAlreadyArchived && !isNonSymlinkDir(sourceDir)) {
    const existingArchive = findExistingArchivedChangeDir(resolved.openspecRoot, changeId);
    if (existingArchive) {
      return {
        passed: true,
        exitCode: 0,
        output: `OpenSpec change "${changeId}" was already archived at ${existingArchive} (idempotent retry).`,
        openspecRoot: resolved.openspecRoot,
        archivePath: existingArchive,
        isExternalSpec: resolved.isExternalSpec,
        alreadyArchived: true,
      };
    }
  }

  const cliCwd = resolved.exists ? resolveCliWorkingDirForRoot(resolved.openspecRoot) : null;
  const cliOk = cliCwd ? await probeOpenSpecCli(cliCwd) : false;

  if (!cliOk || !cliCwd) {
    return archiveOpenSpecNative(
      resolved.openspecRoot,
      changeId,
      resolved.isExternalSpec,
      { allowAlreadyArchived: options?.allowAlreadyArchived },
    );
  }

  try {
    const { stdout, stderr } = await execFileAsync(
      "openspec",
      ["archive", changeId, "--yes"],
      {
        cwd: cliCwd,
        timeout: 90_000,
        maxBuffer: 4 * 1024 * 1024,
      },
    );
    return {
      passed: true,
      exitCode: 0,
      output: `${stdout}${stderr}`.trim() || `openspec archive ${changeId} succeeded.`,
      openspecRoot: resolved.openspecRoot,
      archivePath: path.join(resolved.openspecRoot, "changes", "archive"),
      isExternalSpec: resolved.isExternalSpec,
      alreadyArchived: false,
    };
  } catch (err) {
    const e = err as {
      stdout?: string | Buffer;
      stderr?: string | Buffer;
      code?: number | string;
      message?: string;
    };
    return {
      passed: false,
      exitCode: typeof e.code === "number" ? e.code : 1,
      output: `${e.stdout ? String(e.stdout) : ""}\n${e.stderr ? String(e.stderr) : e.message ?? ""}`.trim(),
      openspecRoot: resolved.openspecRoot,
      archivePath: null,
      isExternalSpec: resolved.isExternalSpec,
      alreadyArchived: false,
    };
  }
}
