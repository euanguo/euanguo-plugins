import { randomBytes } from "node:crypto";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

const MAX_SYMLINK_DEPTH = 16;

function getErrnoCode(err: unknown): string | undefined {
  if (typeof err === "object" && err !== null && "code" in err) {
    const code = (err as { code?: unknown }).code;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}

/** Resolves canonical path casing on case-insensitive filesystems (APFS/NTFS). */
export function resolveNativeRealPath(targetPath: string): string {
  return typeof realpathSync.native === "function"
    ? realpathSync.native(targetPath)
    : realpathSync(targetPath);
}

/**
 * Resolves `targetPath` via `realpathSync.native` (when available), walking upward when trailing leaf
 * segments do not yet exist and safely resolving dangling symlinks.
 */
function resolveRealAllowingMissingLeaf(targetPath: string, depth = 0): string {
  if (depth > MAX_SYMLINK_DEPTH) {
    throw new Error(`Symlink resolution exceeded depth limit (${MAX_SYMLINK_DEPTH})`);
  }
  let current = path.resolve(targetPath);
  const missingParts: string[] = [];

  while (true) {
    try {
      const stat = lstatSync(current);
      if (stat.isSymbolicLink()) {
        try {
          const resolved = resolveNativeRealPath(current);
          return missingParts.length > 0 ? path.join(resolved, ...missingParts) : resolved;
        } catch (err) {
          if (getErrnoCode(err) !== "ENOENT") {
            throw err;
          }
          const linkTarget = readlinkSync(current);
          const next = path.resolve(path.dirname(current), linkTarget);
          const resolved = resolveRealAllowingMissingLeaf(next, depth + 1);
          return missingParts.length > 0 ? path.join(resolved, ...missingParts) : resolved;
        }
      }
      const resolved = resolveNativeRealPath(current);
      return missingParts.length > 0 ? path.join(resolved, ...missingParts) : resolved;
    } catch (err) {
      if (getErrnoCode(err) !== "ENOENT") {
        throw err;
      }
      const parent = path.dirname(current);
      if (parent === current) {
        return path.join(current, ...missingParts);
      }
      missingParts.unshift(path.basename(current));
      current = parent;
    }
  }
}

export interface IsInsideRootOptions {
  readonly nocase?: boolean;
}

/**
 * Returns true iff `candidate` resolves inside (or equal to) `root` after
 * realpath resolution. Handles missing leaf targets, case-insensitive roots
 * on macOS/Windows, and fails closed on errors or dangling symlink escapes.
 */
export function isInsideRoot(
  root: string,
  candidate: string,
  options?: IsInsideRootOptions,
): boolean {
  try {
    const realRoot = resolveRealAllowingMissingLeaf(root);
    const realCandidate = resolveRealAllowingMissingLeaf(candidate);
    const nocase =
      options?.nocase ?? (process.platform === "darwin" || process.platform === "win32");
    const cmpRoot = nocase ? realRoot.toLowerCase() : realRoot;
    const cmpCandidate = nocase ? realCandidate.toLowerCase() : realCandidate;
    const rel = path.relative(cmpRoot, cmpCandidate);
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
  } catch {
    return false;
  }
}

export interface WriteFileAtomicOptions {
  readonly mode?: number;
}

/** Writes `content` to a same-directory temp file and atomically renames it over `filePath`. */
export function writeFileAtomic(
  filePath: string,
  content: string | Uint8Array,
  options?: WriteFileAtomicOptions,
): void {
  const absPath = path.resolve(filePath);
  const dir = path.dirname(absPath);
  mkdirSync(dir, { recursive: true });
  const tmpName = `.${path.basename(absPath)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  const tmpPath = path.join(dir, tmpName);
  try {
    if (options?.mode !== undefined) {
      writeFileSync(tmpPath, content, { flag: "wx", mode: options.mode });
      chmodSync(tmpPath, options.mode);
    } else {
      writeFileSync(tmpPath, content, { flag: "wx" });
    }
    renameSync(tmpPath, absPath);
  } catch (err) {
    rmSync(tmpPath, { force: true });
    throw err;
  }
}

function assertSecureDir(dirPath: string, label: string): void {
  const stat = lstatSync(dirPath);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`${label} is not a real directory: ${dirPath}`);
  }
  if (typeof process.getuid === "function" && stat.uid !== process.getuid()) {
    throw new Error(`${label} is not owned by current uid: ${dirPath}`);
  }
  if ((stat.mode & 0o777) !== 0o700) {
    throw new Error(`${label} must have mode 0700: ${dirPath}`);
  }
}

/**
 * Creates or reuses an empty hooks directory (`<baseDir>/empty-hooks`) for
 * `git -c core.hooksPath=<dir>`. Fails closed if base or child is a symlink,
 * wrong owner, non-0700 mode, or non-empty.
 */
export function ensureEmptyHooksDir(baseDir: string): string {
  const resolvedBase = path.resolve(baseDir);
  try {
    assertSecureDir(resolvedBase, "Hooks base directory");
  } catch (err) {
    if (getErrnoCode(err) !== "ENOENT") {
      throw err;
    }
    mkdirSync(resolvedBase, { recursive: true, mode: 0o700 });
    chmodSync(resolvedBase, 0o700);
    assertSecureDir(resolvedBase, "Hooks base directory");
  }
  const hooksDir = path.join(resolvedBase, "empty-hooks");
  try {
    assertSecureDir(hooksDir, "Hooks directory");
  } catch (err) {
    if (getErrnoCode(err) !== "ENOENT") {
      throw err;
    }
    mkdirSync(hooksDir, { mode: 0o700 });
    chmodSync(hooksDir, 0o700);
    assertSecureDir(hooksDir, "Hooks directory");
  }
  const entries = readdirSync(hooksDir);
  if (entries.length > 0) {
    throw new Error(`Empty hooks directory is unexpectedly non-empty: ${hooksDir}`);
  }
  return hooksDir;
}
