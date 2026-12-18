import { createHash } from "node:crypto";
import {
  closeSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  readlinkSync,
} from "node:fs";
import type { Dirent } from "node:fs";
import path from "node:path";

/**
 * Content hashing for the host physical layer.
 *
 * Fingerprints must notice one edited byte without reading a whole build tree
 * into memory: small files are hashed in full, large files are sampled with
 * size plus `mtime`/`ctime`, and symlinks hash their target instead of whatever
 * the link points at. Nothing here ever follows a symlink.
 */

const DEFAULT_FULL_HASH_LIMIT = 8 * 1024 * 1024;
const SAMPLE_BYTES = 256 * 1024;

/** Directories never walked by a tree digest; `.git` and dependencies are noise. */
export const DEFAULT_SKIP_DIR_NAMES: ReadonlySet<string> = new Set([
  ".git",
  "node_modules",
]);

export function sha256Hex(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

export function sha256Lines(lines: readonly string[]): string {
  return sha256Hex(lines.join("\n"));
}

export type FileDigestStrategy = "content" | "sampled" | "symlink";

export interface FileDigest {
  readonly sha256: string;
  readonly sizeBytes: number;
  readonly strategy: FileDigestStrategy;
}

function readSlice(absPath: string, start: number, length: number): Buffer {
  const fd = openSync(absPath, "r");
  try {
    const buffer = Buffer.alloc(length);
    const read = readSync(fd, buffer, 0, length, start);
    return buffer.subarray(0, read);
  } finally {
    closeSync(fd);
  }
}

/**
 * Hash one path without following symlinks. Returns `null` for anything that
 * is not a regular file or a symlink (missing files, directories, sockets).
 */
export function digestFile(
  absPath: string,
  options: { readonly maxFullBytes?: number } = {},
): FileDigest | null {
  let stats: ReturnType<typeof lstatSync>;
  try {
    stats = lstatSync(absPath);
  } catch {
    return null;
  }

  if (stats.isSymbolicLink()) {
    try {
      const target = readlinkSync(absPath);
      return {
        sha256: sha256Hex(`symlink:${target}`),
        sizeBytes: 0,
        strategy: "symlink",
      };
    } catch {
      return null;
    }
  }
  if (!stats.isFile()) return null;

  const limit = options.maxFullBytes ?? DEFAULT_FULL_HASH_LIMIT;
  if (stats.size <= limit) {
    try {
      return {
        sha256: sha256Hex(readFileSync(absPath)),
        sizeBytes: stats.size,
        strategy: "content",
      };
    } catch {
      return null;
    }
  }

  // Huge files: size + timestamps + head/tail digests. A middle edit changes
  // `ctime`, so a same-size rewrite cannot hide from the fingerprint.
  try {
    const head = sha256Hex(readSlice(absPath, 0, SAMPLE_BYTES));
    const tail = sha256Hex(
      readSlice(absPath, Math.max(0, stats.size - SAMPLE_BYTES), SAMPLE_BYTES),
    );
    const marker = [
      "sampled",
      String(stats.size),
      String(stats.mtimeMs),
      String(stats.ctimeMs),
      head,
      tail,
    ].join(":");
    return {
      sha256: sha256Hex(marker),
      sizeBytes: stats.size,
      strategy: "sampled",
    };
  } catch {
    return null;
  }
}

export interface TreeDigest {
  readonly digest: string;
  readonly entryCount: number;
}

/**
 * Stable recursive digest of a directory: sorted entries, relative paths,
 * per-file strategy, size, and content digest. Skipped directory names are
 * recorded so a newly appeared `node_modules` still moves the digest.
 */
export function hashTree(
  rootPath: string,
  options: {
    readonly skipDirNames?: ReadonlySet<string>;
    readonly maxFullBytes?: number;
  } = {},
): TreeDigest {
  const skip = options.skipDirNames ?? DEFAULT_SKIP_DIR_NAMES;
  const lines: string[] = [];

  const walk = (relativeDir: string): void => {
    const absoluteDir = relativeDir
      ? path.join(rootPath, relativeDir)
      : rootPath;
    let entries: Dirent[];
    try {
      entries = readdirSync(absoluteDir, { withFileTypes: true });
    } catch {
      lines.push(`unreadable-dir ${relativeDir || "."}`);
      return;
    }
    entries.sort((left, right) => left.name.localeCompare(right.name));

    for (const entry of entries) {
      const relativePath = relativeDir
        ? `${relativeDir}/${entry.name}`
        : entry.name;
      if (entry.isDirectory()) {
        if (skip.has(entry.name)) {
          lines.push(`dir-skipped ${relativePath}`);
          continue;
        }
        walk(relativePath);
        continue;
      }

      const absolutePath = path.join(rootPath, relativePath);
      const digest =
        options.maxFullBytes === undefined
          ? digestFile(absolutePath)
          : digestFile(absolutePath, { maxFullBytes: options.maxFullBytes });
      let mode = 0;
      try {
        mode = lstatSync(absolutePath).mode & 0o777;
      } catch {
        mode = 0;
      }
      lines.push(
        digest === null
          ? `entry-unreadable ${relativePath}`
          : `file ${relativePath} ${digest.strategy} ${mode.toString(8)} ${digest.sizeBytes} ${digest.sha256}`,
      );
    }
  };

  walk("");
  return { digest: sha256Lines(lines), entryCount: lines.length };
}

/** Directory listing helper that never follows directory symlinks. */
export function listRegularFiles(rootPath: string): string[] {
  const files: string[] = [];
  const walk = (relativeDir: string): void => {
    const absoluteDir = relativeDir
      ? path.join(rootPath, relativeDir)
      : rootPath;
    let entries: Dirent[];
    try {
      entries = readdirSync(absoluteDir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      const relativePath = relativeDir
        ? `${relativeDir}/${entry.name}`
        : entry.name;
      if (entry.isDirectory()) {
        walk(relativePath);
        continue;
      }
      if (entry.isFile() || entry.isSymbolicLink()) files.push(relativePath);
    }
  };
  walk("");
  return files;
}
