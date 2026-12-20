import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { isInsideRoot, resolveRealPathWithAncestor } from "../support/fs-safe.ts";
import { sha256Hex } from "../support/hash.ts";
import { runGit } from "../git/run-git.ts";
/**
 * Path and branch identity for harness-owned worktrees and review snapshots.
 * BB refuses `unmanaged` thread workspaces under BB-managed storage (`~/.bb/`,
 * `$BB_DATA_DIR`, or `plugins/<id>/host-data`). By default (`repo_sibling`),
 * unmanaged workspace roots anchor beside the main git repository root via
 * `git --git-common-dir` (`<mainRepoParent>/.wh-workspaces/<repo>/<kind>`),
 * falling back to OS user cache if the parent is unreadable or inside BB storage.
 */
export const MANAGED_BRANCH_ROOT = "wh";
export const DEFAULT_SIBLING_DIR = ".wh-workspaces";
const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/u;
const MAX_SEGMENT_LENGTH = 64;
const MAX_REGISTERED_ROOTS = 64;
const BB_PLUGIN_DATA_RE = /(?:^|[\\/])plugins[\\/][^\\/]+[\\/](?:host-data|files)(?:[\\/]|$)/u;
export type UnmanagedWorkspaceKind = "worktrees" | "review-snapshots";
export interface WorkspaceRootPreference {
  readonly mode?: "repo_sibling" | "cache" | "custom" | undefined;
  readonly siblingDirName?: string | undefined;
  readonly customRoot?: string | null | undefined;
}
function defaultOsCacheBase(): string {
  const override = process.env["WH_WORKSPACE_ROOT"]?.trim();
  if (override) return resolveRealPathWithAncestor(override);
  const home = os.homedir();
  if (process.platform === "darwin") return resolveRealPathWithAncestor(path.join(home, "Library", "Caches", "bb-workflow-harness"));
  if (process.platform === "win32") return resolveRealPathWithAncestor(path.join(process.env["LOCALAPPDATA"]?.trim() || os.tmpdir(), "bb-workflow-harness"));
  return resolveRealPathWithAncestor(path.join(process.env["XDG_CACHE_HOME"]?.trim() || path.join(home, ".cache"), "bb-workflow-harness"));
}
/** True when `candidate` lies inside BB-managed storage that BB rejects for `unmanaged` workspaces. */
export function isInsideBbManagedStorage(candidate: string): boolean {
  const resolved = path.resolve(candidate);
  const real = resolveRealPathWithAncestor(resolved);
  const bbDataEnv = process.env["BB_DATA_DIR"]?.trim();
  for (const root of [path.join(os.homedir(), ".bb"), ...(bbDataEnv ? [bbDataEnv] : [])]) {
    if (isInsideRoot(root, resolved) || isInsideRoot(root, real)) return true;
  }
  return BB_PLUGIN_DATA_RE.test(resolved) || BB_PLUGIN_DATA_RE.test(real);
}
/** Resolve a fallback cache workspace root guaranteed outside BB-managed storage. */
export function resolveUnmanagedWorkspaceRoot(hostDataDir: string, kind: UnmanagedWorkspaceKind): string {
  const resolved = path.resolve(hostDataDir);
  const override = process.env["WH_WORKSPACE_ROOT"]?.trim();
  if (override || isInsideBbManagedStorage(resolved)) {
    if (override && isInsideBbManagedStorage(override)) throw new Error(`WORKSPACE_ROOT_INVALID: WH_WORKSPACE_ROOT cannot be inside BB-managed storage (${override})`);
    return path.join(defaultOsCacheBase(), sha256Hex(resolved).slice(0, 12), kind);
  }
  return path.join(resolved, kind);
}
export function worktreeRoot(hostDataDir: string): string { return resolveUnmanagedWorkspaceRoot(hostDataDir, "worktrees"); }
export function reviewSnapshotRoot(hostDataDir: string): string { return resolveUnmanagedWorkspaceRoot(hostDataDir, "review-snapshots"); }
/** Resolve the primary repository root (not a worktree dir) using `commonDir`. */
export function resolveMainRepositoryRoot(repoRoot: string, commonDir: string | null | undefined): string {
  if (commonDir && commonDir.trim().length > 0) {
    const absCommon = path.resolve(repoRoot, commonDir.trim());
    const anchored = path.basename(absCommon) === ".git" ? path.dirname(absCommon) : absCommon;
    return resolveRealPathWithAncestor(anchored);
  }
  return resolveRealPathWithAncestor(path.resolve(repoRoot));
}
/** Resolve unmanaged workspace root honoring `WH_WORKSPACE_ROOT` and `repo_sibling | cache | custom`. */
export function resolveWorkspaceRootForRepo(input: {
  readonly hostDataDir: string; readonly kind: UnmanagedWorkspaceKind;
  readonly repoRoot: string; readonly commonDir?: string | null | undefined;
  readonly preference?: WorkspaceRootPreference | undefined;
}): string {
  const override = process.env["WH_WORKSPACE_ROOT"]?.trim();
  if (override) return resolveUnmanagedWorkspaceRoot(input.hostDataDir, input.kind);
  const mode = input.preference?.mode ?? "repo_sibling";
  const mainRepoRoot = resolveMainRepositoryRoot(input.repoRoot, input.commonDir);
  const repoSlug = sanitizeSegment(path.basename(mainRepoRoot));
  if (mode === "custom") {
    const custom = input.preference?.customRoot?.trim() ?? "";
    if (!custom || !path.isAbsolute(custom) || isInsideBbManagedStorage(custom)) {
      throw new Error("WORKSPACE_ROOT_INVALID: custom workspace root must be an absolute path outside BB-managed storage");
    }
    return path.join(resolveRealPathWithAncestor(custom), repoSlug, input.kind);
  }
  if (mode === "repo_sibling") {
    const mainParent = path.dirname(mainRepoRoot);
    const dirName = sanitizeSegment(input.preference?.siblingDirName?.trim() || DEFAULT_SIBLING_DIR);
    if (mainParent !== mainRepoRoot && !isInsideBbManagedStorage(mainParent)) {
      const candidate = path.join(mainParent, dirName, repoSlug, input.kind);
      try { mkdirSync(candidate, { recursive: true, mode: 0o700 }); return candidate; } catch { /* fall back to cache */ }
    }
  }
  return resolveUnmanagedWorkspaceRoot(input.hostDataDir, input.kind);
}
const rootRegistryPath = (hostDataDir: string): string => path.join(path.resolve(hostDataDir), "unmanaged-roots.json");
export function readRegisteredWorkspaceRoots(hostDataDir: string, kind: UnmanagedWorkspaceKind): string[] {
  try {
    const raw = JSON.parse(readFileSync(rootRegistryPath(hostDataDir), "utf8")) as Record<string, unknown>;
    const list = raw[kind];
    return Array.isArray(list) ? list.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map((item) => path.resolve(item)) : [];
  } catch { return []; }
}
export function registerWorkspaceRoot(hostDataDir: string, kind: UnmanagedWorkspaceKind, root: string): void {
  try {
    const resolvedHost = path.resolve(hostDataDir);
    mkdirSync(resolvedHost, { recursive: true });
    let data: Record<string, string[]> = {};
    try {
      const parsed = JSON.parse(readFileSync(rootRegistryPath(resolvedHost), "utf8")) as Record<string, unknown>;
      for (const key of ["worktrees", "review-snapshots"] as const) {
        if (Array.isArray(parsed[key])) data[key] = parsed[key].filter((x): x is string => typeof x === "string");
      }
    } catch { data = {}; }
    const next = [...new Set([...(data[kind] ?? []), path.resolve(root)])].slice(-MAX_REGISTERED_ROOTS);
    data[kind] = next;
    const target = rootRegistryPath(resolvedHost);
    const tmp = `${target}.${process.pid}.${Date.now().toString(36)}.tmp`;
    writeFileSync(tmp, JSON.stringify(data), "utf8");
    renameSync(tmp, target);
  } catch { /* best effort */ }
}
export function knownWorkspaceRoots(hostDataDir: string, kind: UnmanagedWorkspaceKind): string[] {
  return [...new Set([resolveUnmanagedWorkspaceRoot(hostDataDir, kind), path.join(path.resolve(hostDataDir), kind), ...readRegisteredWorkspaceRoots(hostDataDir, kind)])];
}
/** Stable path/branch segment: safe names pass through, anything else is hashed. */
export function sanitizeSegment(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length > 0 && trimmed.length <= MAX_SEGMENT_LENGTH && SAFE_SEGMENT.test(trimmed) && trimmed !== "." && trimmed !== ".." && !trimmed.endsWith(".lock")) return trimmed;
  const cleaned = trimmed.replace(/[^A-Za-z0-9._-]+/gu, "-").replace(/-+/gu, "-").replace(/^[.-]+|[.-]+$/gu, "").slice(0, 40);
  return `${cleaned.length > 0 ? cleaned : "item"}-${sha256Hex(trimmed).slice(0, 8)}`;
}
export function managedBranchFor(runId: string, itemKey: string): string { return `${MANAGED_BRANCH_ROOT}/${sanitizeSegment(runId)}/${sanitizeSegment(itemKey)}`; }
/** True when a branch belongs to a harness worktree (`wh/<run>/<item>...`). */
export function isManagedWorktreeBranch(branch: string): boolean {
  const trimmed = branch.trim();
  if (!trimmed.startsWith(`${MANAGED_BRANCH_ROOT}/`) || trimmed.includes("..") || trimmed.endsWith(".lock")) return false;
  const segments = trimmed.split("/");
  return segments.length >= 3 && segments.every((segment) => segment.length > 0 && SAFE_SEGMENT.test(segment));
}
export function resolveManagedWorktreePath(hostDataDir: string, runId: string, itemKey: string, rootOverride?: string): string {
  const root = rootOverride ? path.resolve(rootOverride) : worktreeRoot(hostDataDir);
  const target = path.resolve(root, sanitizeSegment(runId), sanitizeSegment(itemKey));
  if (target === root || !target.startsWith(`${root}${path.sep}`)) throw new Error(`WORKTREE_PATH_ESCAPE: ${target} is outside ${root}`);
  return target;
}
/** Fail-closed containment check for any caller-supplied worktree path. */
export function assertManagedWorktreePath(hostDataDir: string, candidate: string): string {
  const roots = knownWorkspaceRoots(hostDataDir, "worktrees");
  if (!roots.some((root) => isInsideRoot(root, candidate))) throw new Error(`WORKTREE_OUTSIDE_ROOT: ${candidate} is not under ${roots[0]}`);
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
    if (!knownWorkspaceRoots(hostDataDir, "worktrees").some((root) => isInsideRoot(root, runDirectory))) return;
    if (!existsSync(runDirectory) || readdirSync(runDirectory).length !== 0) return;
    rmSync(runDirectory, { recursive: false, force: true });
  } catch { /* cosmetic */ }
}
