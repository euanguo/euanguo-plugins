import type { Dirent, Stats } from "node:fs";
import { chmodSync, existsSync, lstatSync, readdirSync, readlinkSync, realpathSync } from "node:fs";
import path from "node:path";
import { isInsideRoot } from "../support/fs-safe.ts";
import { hashCanonicalJson, hashFileSha256 } from "../support/hash.ts";

/**
 * Symlink-safe filesystem helpers for read-only review snapshots:
 * escape verification, deterministic content+mode digesting, and
 * `lstatSync`-guarded read-only/writable chmod transitions.
 */

export function assertNoSymlinkEscapes(snapshotPath: string): void {
  const realRoot = realpathSync(snapshotPath);
  const walk = (dir: string): void => {
    const entries = readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name === ".git" && dir === snapshotPath) continue;
      const abs = path.join(dir, entry.name);
      const stats = lstatSync(abs);
      if (stats.isSymbolicLink()) {
        const rawTarget = readlinkSync(abs);
        const lexTarget = path.resolve(path.dirname(abs), rawTarget);
        if (!isInsideRoot(realRoot, lexTarget)) {
          throw new Error(`SNAPSHOT_SYMLINK_ESCAPE: symlink '${abs}' escapes snapshot root`);
        }
        try {
          const realTarget = realpathSync(abs);
          if (!isInsideRoot(realRoot, realTarget)) {
            throw new Error(`SNAPSHOT_SYMLINK_ESCAPE: symlink '${abs}' resolves outside root`);
          }
        } catch (err) {
          const code =
            typeof err === "object" && err !== null && "code" in err
              ? (err as { code?: unknown }).code
              : undefined;
          if (code !== "ENOENT") throw err;
        }
        continue;
      }
      if (stats.isDirectory()) {
        walk(abs);
      }
    }
  };
  walk(snapshotPath);
}

export function computeSnapshotDigest(snapshotPath: string): string {
  const entries: Array<[string, number, string]> = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === ".git" && dir === snapshotPath) continue;
      const abs = path.join(dir, entry.name);
      const rel = path.relative(snapshotPath, abs).replaceAll(path.sep, "/");
      const stats = lstatSync(abs);
      if (stats.isSymbolicLink()) {
        entries.push([rel, stats.mode & 0o777, `symlink:${readlinkSync(abs)}`]);
      } else if (stats.isDirectory()) {
        walk(abs);
      } else if (stats.isFile()) {
        entries.push([rel, stats.mode & 0o777, hashFileSha256(abs)]);
      }
    }
  };
  walk(snapshotPath);
  entries.sort((a, b) => a[0].localeCompare(b[0]));
  return hashCanonicalJson(entries);
}

/** Converts files to read-only while preserving executable bits (`0o755` → `0o555`). */
export function applyReadonlyModes(snapshotPath: string): void {
  const walk = (dir: string): void => {
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const abs = path.join(dir, entry.name);
      let stats: Stats;
      try {
        stats = lstatSync(abs);
      } catch {
        continue;
      }
      if (stats.isSymbolicLink()) continue;
      if (stats.isDirectory()) {
        walk(abs);
        try {
          chmodSync(abs, (stats.mode & 0o555) | 0o500);
        } catch {
          /* best effort */
        }
      } else if (stats.isFile()) {
        try {
          chmodSync(abs, (stats.mode & 0o555) | 0o400);
        } catch {
          /* best effort */
        }
      }
    }
  };
  walk(snapshotPath);
  try {
    const rootStats = lstatSync(snapshotPath);
    if (!rootStats.isSymbolicLink() && rootStats.isDirectory()) {
      chmodSync(snapshotPath, (rootStats.mode & 0o555) | 0o500);
    }
  } catch {
    /* best effort */
  }
}

/** Restores writable bits top-down using `lstatSync` — NEVER chmods through symlinks. */
export function restoreWritableModes(snapshotPath: string): void {
  if (!existsSync(snapshotPath)) return;
  let rootStats: Stats;
  try {
    rootStats = lstatSync(snapshotPath);
  } catch {
    return;
  }
  if (rootStats.isSymbolicLink() || !rootStats.isDirectory()) return;
  try {
    chmodSync(snapshotPath, (rootStats.mode & 0o777) | 0o700);
  } catch {
    /* best effort */
  }

  const walk = (dir: string): void => {
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const abs = path.join(dir, entry.name);
      let stats: Stats;
      try {
        stats = lstatSync(abs);
      } catch {
        continue;
      }
      if (stats.isSymbolicLink()) continue;
      if (stats.isDirectory()) {
        try {
          chmodSync(abs, (stats.mode & 0o777) | 0o700);
        } catch {
          /* best effort */
        }
        walk(abs);
      } else if (stats.isFile()) {
        try {
          chmodSync(abs, (stats.mode & 0o777) | 0o600);
        } catch {
          /* best effort */
        }
      }
    }
  };
  walk(snapshotPath);
}
