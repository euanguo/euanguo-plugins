import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

/**
 * Filesystem containment for host-owned paths.
 *
 * Every path that arrives from an RPC caller is untrusted: a worktree path, a
 * preset id, a scope, or a snapshot entry could try to escape its root through
 * `..`, an absolute path, or a symlink planted earlier. These helpers resolve
 * the deepest existing ancestor before comparing, so a symlink anywhere along
 * the chain is checked even when the leaf does not exist yet.
 */

export function isSymlinkPath(targetPath: string): boolean {
  try {
    return lstatSync(targetPath).isSymbolicLink();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code !== "ENOENT";
  }
}

/** Resolve symlinks along the deepest existing ancestor and re-append the tail. */
export function resolveRealPathWithAncestor(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  const tail: string[] = [];
  let cursor = resolved;
  for (;;) {
    if (existsSync(cursor)) break;
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    tail.unshift(path.basename(cursor));
    cursor = parent;
  }
  const realBase = existsSync(cursor) ? realpathSync(cursor) : cursor;
  return tail.length > 0 ? path.join(realBase, ...tail) : realBase;
}

function isLexicallyInside(root: string, candidate: string): boolean {
  return candidate === root || candidate.startsWith(`${root}${path.sep}`);
}

/** True when a symlink appears on any segment below (or at) the root. */
export function hasSymlinkComponent(
  rootDir: string,
  candidatePath: string,
): boolean {
  const resolvedRoot = path.resolve(rootDir);
  if (isSymlinkPath(resolvedRoot)) return true;
  const resolvedCandidate = path.resolve(candidatePath);
  const relative = path.relative(resolvedRoot, resolvedCandidate);
  if (relative.length === 0) return false;
  if (relative.startsWith("..") || path.isAbsolute(relative)) return true;

  let cursor = resolvedRoot;
  for (const segment of relative.split(path.sep)) {
    if (segment.length === 0) continue;
    cursor = path.join(cursor, segment);
    if (isSymlinkPath(cursor)) return true;
  }
  return false;
}

/** Strict containment: inside the root, symlink free, real paths compared. */
export function isInsideRoot(root: string, candidate: string): boolean {
  const realRoot = resolveRealPathWithAncestor(root);
  const realCandidate = resolveRealPathWithAncestor(candidate);
  if (!isLexicallyInside(realRoot, realCandidate)) return false;
  if (realCandidate === realRoot) return false;
  return !hasSymlinkComponent(realRoot, realCandidate);
}

export function assertInsideRoot(
  root: string,
  candidate: string,
  errorCode: string,
): string {
  if (!isInsideRoot(root, candidate)) {
    throw new Error(`${errorCode}: ${candidate} is outside ${root}`);
  }
  return path.resolve(candidate);
}

/**
 * Normalize a repository-relative path or reject it. Absolute paths, Windows
 * drive prefixes, NUL bytes, and `..` segments are never legal here.
 */
export function safeRelativePath(raw: string): string | null {
  const trimmed = raw.trim().replace(/\\/gu, "/");
  if (trimmed.length === 0) return null;
  if (trimmed.startsWith("/")) return null;
  if (/^[A-Za-z]:/u.test(trimmed)) return null;
  if (trimmed.includes("\u0000")) return null;
  const segments = trimmed.split("/").filter((segment) => segment.length > 0);
  if (segments.length === 0) return null;
  if (segments.some((segment) => segment === ".." || segment === ".")) {
    return null;
  }
  return segments.join("/");
}

export function ensureDirectory(directory: string, mode = 0o700): string {
  mkdirSync(directory, { recursive: true, mode });
  return directory;
}

/** Write through a sibling temp file so a crash never leaves a torn snapshot. */
export function writeFileAtomic(
  absPath: string,
  data: string | Buffer,
  mode = 0o644,
): void {
  ensureDirectory(path.dirname(absPath));
  const tempPath = path.join(
    path.dirname(absPath),
    `.${path.basename(absPath)}.${process.pid}.${Date.now().toString(36)}.tmp`,
  );
  try {
    writeFileSync(tempPath, data, { mode });
    renameSync(tempPath, absPath);
  } catch (error) {
    rmSync(tempPath, { force: true });
    throw error;
  }
}

/** Read a file as UTF-8 text, refusing anything larger than `maxBytes`. */
export function readTextFileBounded(
  absPath: string,
  maxBytes: number,
): string | null {
  try {
    const stats = lstatSync(absPath);
    if (!stats.isFile() || stats.size > maxBytes) return null;
    return readFileSync(absPath, "utf8");
  } catch {
    return null;
  }
}
