/**
 * Filesystem-first Git repository & worktree detector (zero writes, zero subprocesses).
 * Adapted cleanly from plugins/harbor/host/workspace-facts.ts.
 */
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import type {
  ObservedChildRepoFact,
  ObservedWorktreeFact,
} from "../lib/domain/project-identity.ts";

const MAX_WORKTREES = 200;
export const MAX_COMPOSITE_CHILD_REPOS = 12;
const MAX_CHILD_SCAN_DIRENTS = 128;
const SKIP_CHILD_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  ".next",
  ".turbo",
  ".venv",
  "__pycache__",
  "target",
]);
const GITDIR_LINE = /^\s*gitdir:\s*(.+?)\s*$/u;
const HEAD_REF = /^ref:\s*refs\/heads\/(.+?)\s*$/u;

export function parseGitDirFile(content: string): string | null {
  for (const line of content.split("\n")) {
    const match = GITDIR_LINE.exec(line);
    if (match !== null) return match[1] ?? null;
  }
  return null;
}

export function parseCommonDir(content: string, gitDir: string): string {
  const raw = content
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (raw === undefined) return path.resolve(gitDir, "..", "..");
  return path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(gitDir, raw);
}

export function parseHead(content: string): {
  branch: string | null;
  head: string | null;
} {
  const line = content
    .split("\n")
    .map((value) => value.trim())
    .find((value) => value.length > 0);
  if (line === undefined) return { branch: null, head: null };
  const ref = HEAD_REF.exec(line);
  if (ref !== null) return { branch: ref[1] ?? null, head: null };
  return { branch: null, head: /^[0-9a-f]{7,64}$/iu.test(line) ? line : null };
}

export function parseRemoteUrl(configText: string): string | null {
  let section: string | null = null;
  const byName = new Map<string, string>();
  for (const raw of configText.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("#") || line.startsWith(";")) continue;
    const header = /^\[remote\s+"(.*)"\]$/u.exec(line);
    if (header !== null) {
      section = header[1] ?? null;
      continue;
    }
    if (line.startsWith("[")) {
      section = null;
      continue;
    }
    if (section === null) continue;
    const assignment = /^url\s*=\s*(.+)$/u.exec(line);
    if (assignment === null) continue;
    const url = assignment[1];
    if (url !== undefined && !byName.has(section)) {
      byName.set(section, url.trim());
    }
  }
  return byName.get("origin") ?? [...byName.values()][0] ?? null;
}

async function readTextIfPresent(
  filePath: string,
  maxBytes = 1024 * 1024,
): Promise<string | null> {
  try {
    const info = await stat(filePath);
    if (!info.isFile() || info.size > maxBytes) return null;
    return await readFile(filePath, "utf8");
  } catch {
    return null;
  }
}

async function realPathOrNull(target: string): Promise<string | null> {
  try {
    return await realpath(target);
  } catch {
    return null;
  }
}

async function isDirectory(target: string): Promise<boolean> {
  try {
    return (await stat(target)).isDirectory();
  } catch {
    return false;
  }
}

async function listWorktrees(
  commonDir: string,
  repositoryRoot: string,
): Promise<ObservedWorktreeFact["worktrees"]> {
  const worktrees: Array<ObservedWorktreeFact["worktrees"][number]> = [];
  const mainPath =
    path.basename(commonDir) === ".git"
      ? path.dirname(commonDir)
      : repositoryRoot;

  if (mainPath !== null) {
    const resolvedMain = (await realPathOrNull(mainPath)) ?? mainPath;
    const head = await readTextIfPresent(path.join(commonDir, "HEAD"));
    const parsed = head === null ? { branch: null, head: null } : parseHead(head);
    worktrees.push({
      path: resolvedMain,
      branch: parsed.branch,
      head: parsed.head,
      detached: parsed.branch === null,
      prunable: !(await isDirectory(resolvedMain)),
    });
  }

  const linked: Array<ObservedWorktreeFact["worktrees"][number]> = [];
  const entries = await readdir(path.join(commonDir, "worktrees"), {
    withFileTypes: true,
  }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (linked.length >= MAX_WORKTREES) break;
    const entryDir = path.join(commonDir, "worktrees", entry.name);
    const gitdirText = await readTextIfPresent(path.join(entryDir, "gitdir"));
    if (gitdirText === null) continue;
    const gitFile = gitdirText
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line.length > 0);
    if (gitFile === undefined) continue;
    const worktreePath = path.dirname(path.resolve(entryDir, gitFile));
    const exists = await isDirectory(worktreePath);
    const resolvedPath = exists
      ? (await realPathOrNull(worktreePath)) ?? worktreePath
      : worktreePath;
    const head = await readTextIfPresent(path.join(entryDir, "HEAD"));
    const parsed = head === null ? { branch: null, head: null } : parseHead(head);
    linked.push({
      path: resolvedPath,
      branch: parsed.branch,
      head: parsed.head,
      detached: parsed.branch === null,
      prunable: !exists,
    });
  }

  linked.sort((left, right) => left.path.localeCompare(right.path));
  return [...worktrees, ...linked];
}

function unobservedFact(path_: string): ObservedWorktreeFact {
  return {
    path: path_,
    realPath: null,
    isDirectory: false,
    isMainWorktree: false,
    isLinkedWorktree: false,
    isNestedRepository: false,
    repositoryRoot: null,
    commonDir: null,
    remoteUrl: null,
    worktrees: [],
    childRepos: [],
    childReposTruncated: false,
  };
}

interface RepositoryLayout {
  readonly repositoryRoot: string;
  readonly commonDir: string;
  readonly isMainWorktree: boolean;
  readonly isLinkedWorktree: boolean;
  readonly isNestedRepository: boolean;
}

async function repositoryLayout(root: string): Promise<RepositoryLayout | null> {
  const dotGit = path.join(root, ".git");
  if (await isDirectory(dotGit)) {
    return {
      repositoryRoot: root,
      commonDir: (await realPathOrNull(dotGit)) ?? dotGit,
      isMainWorktree: true,
      isLinkedWorktree: false,
      isNestedRepository: false,
    };
  }
  const gitFileText = await readTextIfPresent(dotGit);
  const gitDir = gitFileText === null ? null : parseGitDirFile(gitFileText);
  if (gitDir === null) return null;

  const resolvedGitDir = path.resolve(root, gitDir);
  const commonText = await readTextIfPresent(
    path.join(resolvedGitDir, "commondir"),
  );
  if (commonText === null) {
    return {
      repositoryRoot: root,
      commonDir: (await realPathOrNull(resolvedGitDir)) ?? resolvedGitDir,
      isMainWorktree: false,
      isLinkedWorktree: false,
      isNestedRepository: true,
    };
  }
  const resolvedCommon = parseCommonDir(commonText, resolvedGitDir);
  return {
    repositoryRoot: root,
    commonDir: (await realPathOrNull(resolvedCommon)) ?? resolvedCommon,
    isMainWorktree: false,
    isLinkedWorktree: true,
    isNestedRepository: false,
  };
}

async function containingRepository(
  start: string,
): Promise<RepositoryLayout | null> {
  let current = path.dirname(start);
  for (let depth = 0; depth < 64; depth += 1) {
    const layout = await repositoryLayout(current);
    if (layout !== null) return layout;
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
  return null;
}

async function readRepositoryBranch(
  repoRoot: string,
  layout: RepositoryLayout,
): Promise<string | null> {
  if (!layout.isMainWorktree) {
    const dotGitText = await readTextIfPresent(path.join(repoRoot, ".git"));
    const gitDirRel = dotGitText === null ? null : parseGitDirFile(dotGitText);
    if (gitDirRel !== null) {
      const resolvedGitDir = path.resolve(repoRoot, gitDirRel);
      const linkedHead = await readTextIfPresent(
        path.join(resolvedGitDir, "HEAD"),
      );
      if (linkedHead !== null) {
        return parseHead(linkedHead).branch;
      }
    }
  }
  const commonHead = await readTextIfPresent(path.join(layout.commonDir, "HEAD"));
  return commonHead === null ? null : parseHead(commonHead).branch;
}

async function scanImmediateChildRepos(rootReal: string): Promise<{
  readonly childRepos: ObservedChildRepoFact[];
  readonly truncated: boolean;
}> {
  const rawDirents = await readdir(rootReal, { withFileTypes: true }).catch(
    () => [],
  );
  if (rawDirents.length === 0) {
    return { childRepos: [], truncated: false };
  }

  // Deterministic order: real directories first, then symlinks, sorted by name.
  const entries = rawDirents
    .filter(
      (entry) =>
        (entry.isDirectory() || entry.isSymbolicLink()) &&
        !entry.name.startsWith(".") &&
        !SKIP_CHILD_DIRS.has(entry.name),
    )
    .sort(
      (a, b) =>
        Number(a.isSymbolicLink()) - Number(b.isSymbolicLink()) ||
        a.name.localeCompare(b.name),
    )
    .slice(0, MAX_CHILD_SCAN_DIRENTS);

  const childRepos: ObservedChildRepoFact[] = [];
  const seenRealPaths = new Set<string>();

  for (const entry of entries) {
    const mountKind = entry.isSymbolicLink() ? "symlink" : "dir";
    const childPath = path.join(rootReal, entry.name);
    const childReal = await realPathOrNull(childPath);
    if (childReal === null || !(await isDirectory(childReal))) continue;
    if (seenRealPaths.has(childReal)) continue;

    // Strict depth-1 repo check only: never ascend above childReal so plain subfolders inside a repo aren't falsely flagged.
    const childLayout = await repositoryLayout(childReal);
    if (childLayout === null) continue;
    seenRealPaths.add(childReal);

    const [configText, branch] = await Promise.all([
      readTextIfPresent(path.join(childLayout.commonDir, "config")),
      readRepositoryBranch(childReal, childLayout),
    ]);

    childRepos.push({
      dirName: entry.name,
      path: childPath,
      realPath: childReal,
      mountKind,
      repositoryRoot: childLayout.repositoryRoot,
      commonDir: childLayout.commonDir,
      remoteUrl: configText === null ? null : parseRemoteUrl(configText),
      branch,
      isMainWorktree: childLayout.isMainWorktree,
      isLinkedWorktree: childLayout.isLinkedWorktree,
    });

    if (childRepos.length > MAX_COMPOSITE_CHILD_REPOS) {
      return { childRepos: [], truncated: true };
    }
  }

  return { childRepos, truncated: false };
}

async function observeOneWorkspaceFact(
  path_: string,
): Promise<ObservedWorktreeFact> {
  const unobserved = unobservedFact(path_);
  const real = await realPathOrNull(path_);
  if (real === null || !(await isDirectory(real))) return unobserved;

  const exactLayout = await repositoryLayout(real);
  const layout = exactLayout ?? (await containingRepository(real));
  if (layout === null) {
    const scanned = await scanImmediateChildRepos(real);
    return {
      ...unobserved,
      realPath: real,
      isDirectory: true,
      childRepos: scanned.childRepos,
      childReposTruncated: scanned.truncated,
    };
  }
  const config = await readTextIfPresent(path.join(layout.commonDir, "config"));
  return {
    path: path_,
    realPath: real,
    isDirectory: true,
    isMainWorktree: exactLayout?.isMainWorktree ?? false,
    isLinkedWorktree: exactLayout?.isLinkedWorktree ?? false,
    isNestedRepository: exactLayout?.isNestedRepository ?? false,
    repositoryRoot: layout.repositoryRoot,
    commonDir: layout.commonDir,
    remoteUrl: config === null ? null : parseRemoteUrl(config),
    worktrees: await listWorktrees(layout.commonDir, layout.repositoryRoot),
    childRepos: [],
    childReposTruncated: false,
  };
}

export async function resolveWorkspaceFacts(
  paths: readonly string[],
): Promise<ObservedWorktreeFact[]> {
  const unique = [
    ...new Set(
      paths.map((value) => value.trim()).filter((value) => value.length > 0),
    ),
  ];
  return Promise.all(
    unique.map(async (candidate) => {
      try {
        return await observeOneWorkspaceFact(candidate);
      } catch {
        return unobservedFact(candidate);
      }
    }),
  );
}
