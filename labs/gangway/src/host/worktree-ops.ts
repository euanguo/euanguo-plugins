import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { experimental_killProcessesWithCwdUnder } from "@get-bb/plugin-sdk/host";
import {
  assertSafeId,
  assertSafeRefArg,
  GitExecError,
  resolveContainedRealPath,
  runGit,
  withRepoMutex,
} from "./git-exec.ts";
import { atomicWriteFile } from "./transfer-store.ts";

export interface ManagedWorktreeRecord {
  worktreeId: string;
  jobId: string | null;
  repoPath: string;
  worktreePath: string;
  refName: string | null;
  headSha: string | null;
  createdAtMs: number;
}

export function getWorktreesRoot(dataDir: string): string {
  return path.join(path.resolve(dataDir), "worktrees");
}

function getWorktreeMetaPath(dataDir: string, worktreeId: string): string {
  return path.join(getWorktreesRoot(dataDir), `${worktreeId}.meta.json`);
}

function canonicalPathOrSelf(targetPath: string): string {
  const abs = path.resolve(targetPath);
  try {
    return realpathSync(abs);
  } catch {
    return abs;
  }
}

export async function createIsolatedWorktree(
  dataDir: string,
  input: {
    readonly worktreeId: string;
    readonly jobId: string | null;
    readonly repoPath: string;
    readonly baseRef: string;
  },
  signal?: AbortSignal,
): Promise<ManagedWorktreeRecord> {
  const worktreeId = assertSafeId(input.worktreeId, "worktreeId");
  const repoPath = path.resolve(input.repoPath);
  const baseRef = assertSafeRefArg(input.baseRef, "baseRef");

  const root = getWorktreesRoot(dataDir);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const candidate = path.join(root, worktreeId);
  const { resolvedPath: worktreePath } = resolveContainedRealPath(root, candidate);
  if (existsSync(worktreePath)) {
    throw new GitExecError("GIT_FAILED", `WORKTREE_EXISTS: ${worktreePath} already exists.`);
  }

  return withRepoMutex(repoPath, async () => {
    const revRes = await runGit({
      cwd: repoPath,
      args: ["rev-parse", "--verify", `${baseRef}^{commit}`],
      ...(signal ? { signal } : {}),
    });
    const baseSha = revRes.stdout.trim();

    await runGit({
      cwd: repoPath,
      args: ["worktree", "add", "--detach", worktreePath, baseSha],
      timeoutMs: 180_000,
      retryIndexLock: true,
      ...(signal ? { signal } : {}),
    });

    const record: ManagedWorktreeRecord = {
      worktreeId,
      jobId: input.jobId,
      repoPath,
      worktreePath,
      refName: baseRef,
      headSha: baseSha,
      createdAtMs: Date.now(),
    };
    await atomicWriteFile(getWorktreeMetaPath(dataDir, worktreeId), JSON.stringify(record));
    return record;
  });
}

export async function removeIsolatedWorktree(
  dataDir: string,
  input: {
    readonly worktreeId: string;
    readonly repoPath: string;
    readonly worktreePath: string;
    readonly force?: boolean;
  },
  signal?: AbortSignal,
): Promise<{ worktreeId: string; removed: boolean; pruned: boolean }> {
  const worktreeId = assertSafeId(input.worktreeId, "worktreeId");
  const repoPath = path.resolve(input.repoPath);
  const root = getWorktreesRoot(dataDir);
  const { resolvedPath: safeWorktreePath } = resolveContainedRealPath(root, input.worktreePath);
  const force = input.force ?? true;

  if (existsSync(safeWorktreePath)) {
    await experimental_killProcessesWithCwdUnder({
      directories: [safeWorktreePath],
      graceMs: 1_500,
    }).catch(() => undefined);
  }

  return withRepoMutex(repoPath, async () => {
    const removeArgs = force
      ? ["worktree", "remove", "--force", safeWorktreePath]
      : ["worktree", "remove", safeWorktreePath];
    await runGit({
      cwd: repoPath,
      args: removeArgs,
      allowNonZeroExit: true,
      timeoutMs: 180_000,
      retryIndexLock: true,
      ...(signal ? { signal } : {}),
    });

    if (existsSync(safeWorktreePath) && force) {
      rmSync(safeWorktreePath, { recursive: true, force: true });
    }

    const pruneRes = await runGit({
      cwd: repoPath,
      args: ["worktree", "prune"],
      allowNonZeroExit: true,
      ...(signal ? { signal } : {}),
    });

    await fs.rm(getWorktreeMetaPath(dataDir, worktreeId), { force: true }).catch(() => undefined);

    return {
      worktreeId,
      removed: !existsSync(safeWorktreePath),
      pruned: pruneRes.exitCode === 0,
    };
  });
}

export function listManagedWorktrees(
  dataDir: string,
  input: { readonly repoPath?: string },
): { worktrees: ManagedWorktreeRecord[] } {
  const root = getWorktreesRoot(dataDir);
  if (!existsSync(root)) {
    return { worktrees: [] };
  }
  const filterRepoCanonical = input.repoPath ? canonicalPathOrSelf(input.repoPath) : null;
  const worktrees: ManagedWorktreeRecord[] = [];

  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return { worktrees: [] };
  }

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".meta.json")) continue;
    try {
      const raw = readFileSync(path.join(root, entry.name), "utf8");
      const rec = JSON.parse(raw) as ManagedWorktreeRecord;
      if (!rec || typeof rec.worktreeId !== "string" || typeof rec.worktreePath !== "string") {
        continue;
      }
      if (!existsSync(rec.worktreePath)) continue;
      if (filterRepoCanonical && canonicalPathOrSelf(rec.repoPath) !== filterRepoCanonical) {
        continue;
      }
      worktrees.push(rec);
    } catch {
      continue;
    }
  }

  return { worktrees: worktrees.slice(0, 500) };
}
