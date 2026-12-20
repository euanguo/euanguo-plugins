import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  unlinkSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { BELAY_BRANDING } from "../../belay-core/domain/index.ts";
import { resolveMainRepositoryRoot } from "../git/inspect.ts";
import { runGit } from "../git/run-git.ts";
import { isInsideRoot, writeFileAtomic } from "../support/fs-safe.ts";
import { sha256Hex } from "../support/hash.ts";

/**
 * Deterministic sibling workspace paths under
 * `<mainRepoParent>/.belay-workspaces/<repoSlug>/<kind>` with `realpathSync`
 * confinement and safe label sanitization.
 */

const SAFE_SEGMENT_RE = /^[A-Za-z0-9._-]+$/u;
const MAX_SEGMENT_LEN = 64;
const MAX_REGISTERED_ROOTS = 64;

export type WorkspaceKind = "worktrees" | "review-snapshots";

export interface RegisteredWorktree {
  readonly path: string;
  readonly realPath: string;
  readonly branch: string | null;
  readonly headSha: string | null;
  readonly detached: boolean;
  readonly bare: boolean;
}

function tryRealpath(target: string): string {
  try {
    return realpathSync(target);
  } catch {
    return path.resolve(target);
  }
}

function defaultWorkspaceCacheDir(hostDataDir: string, kind: WorkspaceKind): string {
  const override = process.env.BELAY_WORKSPACE_ROOT?.trim();
  if (override !== undefined && override.length > 0) {
    return path.join(tryRealpath(override), kind);
  }
  const home = os.homedir();
  let base: string;
  if (process.platform === "darwin") {
    base = path.join(home, "Library", "Caches", BELAY_BRANDING.id);
  } else if (process.platform === "win32") {
    base = path.join(process.env.LOCALAPPDATA?.trim() || os.tmpdir(), BELAY_BRANDING.id);
  } else {
    base = path.join(
      process.env.XDG_CACHE_HOME?.trim() || path.join(home, ".cache"),
      BELAY_BRANDING.id,
    );
  }
  return path.join(tryRealpath(base), sha256Hex(path.resolve(hostDataDir)).slice(0, 12), kind);
}

/** Stable path/branch segment: safe identifiers pass through; unsafe strings are hashed. */
export function sanitizeSegment(raw: string): string {
  const trimmed = raw.trim();
  if (
    trimmed.length > 0 &&
    trimmed.length <= MAX_SEGMENT_LEN &&
    SAFE_SEGMENT_RE.test(trimmed) &&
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
  const prefix = cleaned.length > 0 ? cleaned : "item";
  return `${prefix}-${sha256Hex(trimmed).slice(0, 8)}`;
}

export function managedBranchFor(sessionId: string, label: string): string {
  return `${BELAY_BRANDING.id}/${sanitizeSegment(sessionId)}/${sanitizeSegment(label)}`;
}

export function isManagedWorktreeBranch(branch: string): boolean {
  const trimmed = branch.trim();
  const prefix = `${BELAY_BRANDING.id}/`;
  if (!trimmed.startsWith(prefix) || trimmed.includes("..") || trimmed.endsWith(".lock")) {
    return false;
  }
  const segments = trimmed.split("/");
  return (
    segments.length >= 3 &&
    segments.every((segment) => segment.length > 0 && SAFE_SEGMENT_RE.test(segment))
  );
}

/** Resolves the workspace root beside the main repo root (or `BELAY_WORKSPACE_ROOT` / cache). */
export async function resolveWorkspaceRootForRepo(input: {
  readonly repoPath: string;
  readonly hostDataDir: string;
  readonly kind: WorkspaceKind;
}): Promise<string> {
  const override = process.env.BELAY_WORKSPACE_ROOT?.trim();
  if (override !== undefined && override.length > 0) {
    const dir = path.join(tryRealpath(override), input.kind);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return realpathSync(dir);
  }
  const main = await resolveMainRepositoryRoot(input.repoPath);
  const primaryRepoRoot =
    path.basename(main.commonGitDir) === ".git" ? path.dirname(main.commonGitDir) : main.repoRoot;
  const repoSlug = sanitizeSegment(path.basename(primaryRepoRoot));
  const parent = path.dirname(primaryRepoRoot);
  if (parent !== primaryRepoRoot) {
    const candidate = path.join(parent, BELAY_BRANDING.workspaceSiblingDir, repoSlug, input.kind);
    try {
      mkdirSync(candidate, { recursive: true, mode: 0o700 });
      return realpathSync(candidate);
    } catch {
      /* fall back to OS cache if sibling parent is read-only */
    }
  }
  const fallback = defaultWorkspaceCacheDir(input.hostDataDir, input.kind);
  mkdirSync(fallback, { recursive: true, mode: 0o700 });
  return realpathSync(fallback);
}

function rootRegistryPath(hostDataDir: string): string {
  return path.join(path.resolve(hostDataDir), "workspace-roots.json");
}

function readRegistry(hostDataDir: string): Record<string, string[]> {
  try {
    const raw = JSON.parse(readFileSync(rootRegistryPath(hostDataDir), "utf8")) as Record<
      string,
      unknown
    >;
    const out: Record<string, string[]> = {};
    for (const key of ["worktrees", "review-snapshots"] as const) {
      const val = raw[key];
      if (Array.isArray(val)) {
        out[key] = val.filter((x): x is string => typeof x === "string" && x.trim().length > 0);
      }
    }
    return out;
  } catch {
    return {};
  }
}

function tryLstat(target: string): ReturnType<typeof lstatSync> | null {
  try {
    return lstatSync(target);
  } catch (err) {
    const code =
      typeof err === "object" && err !== null && "code" in err
        ? (err as { code?: unknown }).code
        : undefined;
    if (code === "ENOENT") return null;
    throw err;
  }
}

export function registerWorkspaceRoot(
  hostDataDir: string,
  kind: WorkspaceKind,
  root: string,
): void {
  const registryPath = rootRegistryPath(hostDataDir);
  mkdirSync(path.dirname(registryPath), { recursive: true, mode: 0o700 });
  const lockPath = `${registryPath}.lock`;
  let lockFd: number | null = null;
  const deadline = Date.now() + 2_000;
  while (lockFd === null) {
    try {
      lockFd = openSync(lockPath, "wx", 0o600);
    } catch {
      try {
        if (Date.now() - statSync(lockPath).mtimeMs > 10_000) unlinkSync(lockPath);
      } catch {
        /* ignore */
      }
      if (Date.now() >= deadline) break;
    }
  }
  try {
    const data = readRegistry(hostDataDir);
    const resolved = tryRealpath(root);
    data[kind] = [...new Set([...(data[kind] ?? []), resolved])].slice(-MAX_REGISTERED_ROOTS);
    writeFileAtomic(registryPath, `${JSON.stringify(data)}\n`, { mode: 0o600 });
  } finally {
    if (lockFd !== null) {
      try {
        closeSync(lockFd);
      } catch {
        /* best effort */
      }
      try {
        unlinkSync(lockPath);
      } catch {
        /* best effort */
      }
    }
  }
}

export function knownWorkspaceRoots(hostDataDir: string, kind: WorkspaceKind): string[] {
  const registered = readRegistry(hostDataDir)[kind] ?? [];
  const candidates = [
    defaultWorkspaceCacheDir(hostDataDir, kind),
    path.join(path.resolve(hostDataDir), kind),
    ...registered,
  ];
  return [...new Set(candidates.map((dir) => tryRealpath(dir)))];
}

export function resolveManagedWorktreePath(root: string, sessionId: string, label: string): string {
  const realRoot = tryRealpath(root);
  const target = path.resolve(realRoot, sanitizeSegment(sessionId), sanitizeSegment(label));
  if (target === realRoot || !target.startsWith(`${realRoot}${path.sep}`)) {
    throw new Error(`WORKTREE_PATH_ESCAPE: ${target} is outside ${realRoot}`);
  }
  return target;
}

/**
 * Verifies that `candidate` is strictly inside a known workspace root and that
 * neither the leaf nor its parent directory inside the root is a symlink.
 */
export function assertContainedNonSymlinkPath(input: {
  readonly hostDataDir: string;
  readonly kind: WorkspaceKind;
  readonly candidate: string;
  readonly directChildOnly?: boolean;
  readonly errorPrefix: string;
}): { readonly resolved: string; readonly matchedRoot: string } {
  const roots = knownWorkspaceRoots(input.hostDataDir, input.kind);
  const absCandidate = path.resolve(input.candidate);

  const absStat = tryLstat(absCandidate);
  if (absStat?.isSymbolicLink()) {
    throw new Error(`${input.errorPrefix}_SYMLINK_ESCAPE: refusing symlink ${absCandidate}`);
  }

  for (const root of roots) {
    if (!existsSync(root)) continue;
    const realRoot = tryRealpath(root);
    const relLex = path.relative(realRoot, absCandidate);
    if (relLex === "" || relLex.startsWith("..") || path.isAbsolute(relLex)) {
      continue;
    }
    if (!isInsideRoot(realRoot, absCandidate)) {
      throw new Error(`${input.errorPrefix}_SYMLINK_ESCAPE: ${absCandidate} escapes ${realRoot}`);
    }
    const parts = relLex.split(path.sep).filter((p) => p.length > 0);
    if (input.directChildOnly && parts.length !== 1) {
      throw new Error(
        `${input.errorPrefix}_OUTSIDE_ROOT: ${absCandidate} must be a direct child of ${realRoot}`,
      );
    }
    let cursor = realRoot;
    for (const part of parts) {
      cursor = path.join(cursor, part);
      if (tryLstat(cursor)?.isSymbolicLink()) {
        throw new Error(`${input.errorPrefix}_SYMLINK_ESCAPE: symlink segment ${cursor}`);
      }
    }
    return { resolved: absCandidate, matchedRoot: realRoot };
  }

  throw new Error(
    `${input.errorPrefix}_OUTSIDE_ROOT: ${absCandidate} is not under any known ${input.kind} root`,
  );
}

/** Parses `git worktree list --porcelain`, keeping detached worktrees visible. */
export async function listRegisteredWorktrees(cwd: string): Promise<RegisteredWorktree[]> {
  const result = await runGit({
    cwd,
    subcommand: "worktree",
    args: ["list", "--porcelain"],
    timeoutMs: 60_000,
    allowNonZeroExit: true,
  });
  if (result.exitCode !== 0) return [];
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
      realPath: tryRealpath(resolved),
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

export function pruneEmptySessionDirectory(hostDataDir: string, worktreePath: string): void {
  const sessionDir = path.dirname(path.resolve(worktreePath));
  try {
    const roots = knownWorkspaceRoots(hostDataDir, "worktrees");
    if (!roots.some((root) => sessionDir !== root && isInsideRoot(root, sessionDir))) {
      return;
    }
    if (!existsSync(sessionDir) || readdirSync(sessionDir).length !== 0) {
      return;
    }
    rmSync(sessionDir, { recursive: false, force: true });
  } catch {
    /* cosmetic cleanup only */
  }
}
