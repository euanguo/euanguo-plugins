import { existsSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { isInsideRoot, resolveRealPathWithAncestor } from "../support/fs-safe.ts";
import { sha256Hex } from "../support/hash.ts";
import { runGit } from "../git/run-git.ts";

/**
 * Path and branch identity for harness-owned worktrees.
 *
 * Everything the host creates lives under `<hostDataDir>/worktrees/<run>/<item>`
 * on a `wh/<run>/<item>` branch. Containment is checked with real paths, so a
 * symlinked worktree root cannot be used to delete an unrelated directory.
 */

export const MANAGED_BRANCH_ROOT = "wh";
const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/u;
const MAX_SEGMENT_LENGTH = 64;

export function worktreeRoot(hostDataDir: string): string {
  return path.join(path.resolve(hostDataDir), "worktrees");
}

/** Stable path/branch segment: safe names pass through, anything else is hashed. */
export function sanitizeSegment(raw: string): string {
  const trimmed = raw.trim();
  if (
    trimmed.length > 0 &&
    trimmed.length <= MAX_SEGMENT_LENGTH &&
    SAFE_SEGMENT.test(trimmed) &&
    trimmed !== "." &&
    trimmed !== ".." &&
    !trimmed.endsWith(".lock")
  ) {
    return trimmed;
  }
  const cleaned = trimmed
    .replace(/[^A-Za-z0-9._-]+/gu, "-")
    .replace(/-+/gu, "-")
    .replace(/^[.-]+|[.-]+$/gu, "")
    .slice(0, 40);
  const base = cleaned.length > 0 ? cleaned : "item";
  return `${base}-${sha256Hex(trimmed).slice(0, 8)}`;
}

export function managedBranchFor(runId: string, itemKey: string): string {
  return `${MANAGED_BRANCH_ROOT}/${sanitizeSegment(runId)}/${sanitizeSegment(itemKey)}`;
}

/** True when a branch belongs to a harness worktree (`wh/<run>/<item>...`). */
export function isManagedWorktreeBranch(branch: string): boolean {
  const trimmed = branch.trim();
  if (!trimmed.startsWith(`${MANAGED_BRANCH_ROOT}/`)) return false;
  if (trimmed.includes("..") || trimmed.endsWith(".lock")) return false;
  const segments = trimmed.split("/");
  if (segments.length < 3) return false;
  return segments.every((segment) => segment.length > 0 && SAFE_SEGMENT.test(segment));
}

export function resolveManagedWorktreePath(
  hostDataDir: string,
  runId: string,
  itemKey: string,
): string {
  const root = worktreeRoot(hostDataDir);
  const target = path.resolve(root, sanitizeSegment(runId), sanitizeSegment(itemKey));
  if (target === root || !target.startsWith(`${root}${path.sep}`)) {
    throw new Error(`WORKTREE_PATH_ESCAPE: ${target} is outside ${root}`);
  }
  return target;
}

/** Fail-closed containment check for any caller-supplied worktree path. */
export function assertManagedWorktreePath(
  hostDataDir: string,
  candidate: string,
): string {
  const root = worktreeRoot(hostDataDir);
  if (!isInsideRoot(root, candidate)) {
    throw new Error(`WORKTREE_OUTSIDE_ROOT: ${candidate} is not under ${root}`);
  }
  return path.resolve(candidate);
}

export interface RegisteredWorktree {
  readonly path: string;
  readonly realPath: string;
  readonly branch: string | null;
  readonly headSha: string | null;
  readonly detached: boolean;
  readonly bare: boolean;
}

/** Parse `git worktree list --porcelain`, keeping detached worktrees visible. */
export async function listRegisteredWorktrees(
  cwd: string,
): Promise<RegisteredWorktree[]> {
  const result = await runGit({
    cwd,
    args: ["worktree", "list", "--porcelain"],
    timeoutMs: 60_000,
  });
  if (!result.ok) return [];

  const entries: RegisteredWorktree[] = [];
  let current: {
    path: string;
    branch: string | null;
    headSha: string | null;
    detached: boolean;
    bare: boolean;
  } | null = null;

  const flush = (): void => {
    if (current === null) return;
    const resolved = path.resolve(current.path);
    entries.push({
      path: resolved,
      realPath: resolveRealPathWithAncestor(resolved),
      branch: current.branch,
      headSha: current.headSha,
      detached: current.detached,
      bare: current.bare,
    });
    current = null;
  };

  for (const rawLine of result.stdout.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (line.length === 0) {
      flush();
      continue;
    }
    if (line.startsWith("worktree ")) {
      flush();
      current = {
        path: line.slice("worktree ".length),
        branch: null,
        headSha: null,
        detached: false,
        bare: false,
      };
      continue;
    }
    if (current === null) continue;
    if (line.startsWith("branch refs/heads/")) {
      current.branch = line.slice("branch refs/heads/".length);
    } else if (line.startsWith("HEAD ")) {
      current.headSha = line.slice("HEAD ".length).trim();
    } else if (line === "detached") {
      current.detached = true;
    } else if (line === "bare") {
      current.bare = true;
    }
  }
  flush();
  return entries;
}

/** Remove an empty run directory left behind after the last worktree is gone. */
export function pruneEmptyRunDirectory(
  hostDataDir: string,
  worktreePath: string,
): void {
  const runDirectory = path.dirname(path.resolve(worktreePath));
  try {
    if (!isInsideRoot(worktreeRoot(hostDataDir), runDirectory)) return;
    if (!existsSync(runDirectory)) return;
    if (readdirSync(runDirectory).length !== 0) return;
    rmSync(runDirectory, { recursive: false, force: true });
  } catch {
    // Pruning is cosmetic; cleanup already succeeded.
  }
}
