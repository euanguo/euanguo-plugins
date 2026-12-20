import { existsSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { isInsideRoot, resolveRealPathWithAncestor } from "../support/fs-safe.ts";
import { sha256Hex } from "../support/hash.ts";
import { runGit } from "../git/run-git.ts";
/**
 * Path and branch identity for harness-owned worktrees and review snapshots.
 * BB refuses `unmanaged` thread workspaces under BB-managed storage (`~/.bb/`,
 * `$BB_DATA_DIR`, or `plugins/<id>/host-data`), so unmanaged workspace roots
 * resolve to an OS user cache directory outside BB storage (overridable via
 * `WH_WORKSPACE_ROOT`), while isolated temp dirs in tests stay self-contained.
 */
export const MANAGED_BRANCH_ROOT = "wh";
const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/u;
const MAX_SEGMENT_LENGTH = 64;
const BB_PLUGIN_DATA_RE = /(?:^|[\\/])plugins[\\/][^\\/]+[\\/](?:host-data|files)(?:[\\/]|$)/u;
function defaultOsCacheBase(): string {
  const override = process.env["WH_WORKSPACE_ROOT"]?.trim();
  if (override) return resolveRealPathWithAncestor(override);
  const home = os.homedir();
  if (process.platform === "darwin") return resolveRealPathWithAncestor(path.join(home, "Library", "Caches", "bb-workflow-harness"));
  if (process.platform === "win32") {
    const local = process.env["LOCALAPPDATA"]?.trim() || os.tmpdir();
    return resolveRealPathWithAncestor(path.join(local, "bb-workflow-harness"));
  }
  const xdg = process.env["XDG_CACHE_HOME"]?.trim() || path.join(home, ".cache");
  return resolveRealPathWithAncestor(path.join(xdg, "bb-workflow-harness"));
}
/** True when `candidate` lies inside BB-managed storage that BB rejects for `unmanaged` workspaces. */
export function isInsideBbManagedStorage(candidate: string): boolean {
  const resolved = path.resolve(candidate);
  const real = resolveRealPathWithAncestor(resolved);
  const bbDataEnv = process.env["BB_DATA_DIR"]?.trim();
  const managedRoots = [path.join(os.homedir(), ".bb"), ...(bbDataEnv ? [bbDataEnv] : [])];
  for (const root of managedRoots) {
    if (isInsideRoot(root, resolved) || isInsideRoot(root, real)) return true;
  }
  return BB_PLUGIN_DATA_RE.test(resolved) || BB_PLUGIN_DATA_RE.test(real);
}
/** Resolve a host workspace root guaranteed outside BB-managed storage. */
export function resolveUnmanagedWorkspaceRoot(hostDataDir: string, kind: "worktrees" | "review-snapshots"): string {
  const resolved = path.resolve(hostDataDir);
  const override = process.env["WH_WORKSPACE_ROOT"]?.trim();
  if (override || isInsideBbManagedStorage(resolved)) {
    return path.join(defaultOsCacheBase(), sha256Hex(resolved).slice(0, 12), kind);
  }
  return path.join(resolved, kind);
}
export function worktreeRoot(hostDataDir: string): string {
  return resolveUnmanagedWorkspaceRoot(hostDataDir, "worktrees");
}
export function reviewSnapshotRoot(hostDataDir: string): string {
  return resolveUnmanagedWorkspaceRoot(hostDataDir, "review-snapshots");
}
/** Stable path/branch segment: safe names pass through, anything else is hashed. */
export function sanitizeSegment(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length > 0 && trimmed.length <= MAX_SEGMENT_LENGTH && SAFE_SEGMENT.test(trimmed) && trimmed !== "." && trimmed !== ".." && !trimmed.endsWith(".lock")) {
    return trimmed;
  }
  const cleaned = trimmed.replace(/[^A-Za-z0-9._-]+/gu, "-").replace(/-+/gu, "-").replace(/^[.-]+|[.-]+$/gu, "").slice(0, 40);
  return `${cleaned.length > 0 ? cleaned : "item"}-${sha256Hex(trimmed).slice(0, 8)}`;
}
export function managedBranchFor(runId: string, itemKey: string): string {
  return `${MANAGED_BRANCH_ROOT}/${sanitizeSegment(runId)}/${sanitizeSegment(itemKey)}`;
}
/** True when a branch belongs to a harness worktree (`wh/<run>/<item>...`). */
export function isManagedWorktreeBranch(branch: string): boolean {
  const trimmed = branch.trim();
  if (!trimmed.startsWith(`${MANAGED_BRANCH_ROOT}/`) || trimmed.includes("..") || trimmed.endsWith(".lock")) return false;
  const segments = trimmed.split("/");
  return segments.length >= 3 && segments.every((segment) => segment.length > 0 && SAFE_SEGMENT.test(segment));
}
export function resolveManagedWorktreePath(hostDataDir: string, runId: string, itemKey: string): string {
  const root = worktreeRoot(hostDataDir);
  const target = path.resolve(root, sanitizeSegment(runId), sanitizeSegment(itemKey));
  if (target === root || !target.startsWith(`${root}${path.sep}`)) {
    throw new Error(`WORKTREE_PATH_ESCAPE: ${target} is outside ${root}`);
  }
  return target;
}
/** Fail-closed containment check for any caller-supplied worktree path. */
export function assertManagedWorktreePath(hostDataDir: string, candidate: string): string {
  const root = worktreeRoot(hostDataDir);
  const legacyRoot = path.join(path.resolve(hostDataDir), "worktrees");
  if (!isInsideRoot(root, candidate) && !isInsideRoot(legacyRoot, candidate)) {
    throw new Error(`WORKTREE_OUTSIDE_ROOT: ${candidate} is not under ${root}`);
  }
  return path.resolve(candidate);
}
export interface RegisteredWorktree {
  readonly path: string; readonly realPath: string; readonly branch: string | null;
  readonly headSha: string | null; readonly detached: boolean; readonly bare: boolean;
}
/** Parse `git worktree list --porcelain`, keeping detached worktrees visible. */
export async function listRegisteredWorktrees(cwd: string): Promise<RegisteredWorktree[]> {
  const result = await runGit({ cwd, args: ["worktree", "list", "--porcelain"], timeoutMs: 60_000 });
  if (!result.ok) return [];
  const entries: RegisteredWorktree[] = [];
  let current: { path: string; branch: string | null; headSha: string | null; detached: boolean; bare: boolean } | null = null;
  const flush = (): void => {
    if (current === null) return;
    const resolved = path.resolve(current.path);
    entries.push({ path: resolved, realPath: resolveRealPathWithAncestor(resolved), branch: current.branch, headSha: current.headSha, detached: current.detached, bare: current.bare });
    current = null;
  };
  for (const rawLine of result.stdout.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (line.length === 0) { flush(); continue; }
    if (line.startsWith("worktree ")) { flush(); current = { path: line.slice("worktree ".length), branch: null, headSha: null, detached: false, bare: false }; continue; }
    if (current === null) continue;
    if (line.startsWith("branch refs/heads/")) current.branch = line.slice("branch refs/heads/".length);
    else if (line.startsWith("HEAD ")) current.headSha = line.slice("HEAD ".length).trim();
    else if (line === "detached") current.detached = true;
    else if (line === "bare") current.bare = true;
  }
  flush();
  return entries;
}
/** Remove an empty run directory left behind after the last worktree is gone. */
export function pruneEmptyRunDirectory(hostDataDir: string, worktreePath: string): void {
  const runDirectory = path.dirname(path.resolve(worktreePath));
  try {
    const inCurrent = isInsideRoot(worktreeRoot(hostDataDir), runDirectory);
    const inLegacy = isInsideRoot(path.join(path.resolve(hostDataDir), "worktrees"), runDirectory);
    if (!inCurrent && !inLegacy) return;
    if (!existsSync(runDirectory) || readdirSync(runDirectory).length !== 0) return;
    rmSync(runDirectory, { recursive: false, force: true });
  } catch { /* cosmetic */ }
}
